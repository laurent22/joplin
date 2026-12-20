import { syntaxTreeAvailable } from '@codemirror/language';
import { markdown } from '@codemirror/lang-markdown';
import { GFM } from '@lezer/markdown';
import { Compartment, EditorSelection, EditorState } from '@codemirror/state';
import { closeCellEffect, getActiveCell, tableSourceAt } from './activeCellState';
import { setNoteIdEffect } from '../../selectedNoteIdExtension';
import { activeCellText, applySpec, createTableState, openCellInState, simpleTable } from '../../../testing/tableTestUtils';

const readOnly = new Compartment();
const createState = (doc: string) => createTableState(doc, [readOnly.of([])]);

// Types at the cursor the way input inside the active cell reaches the root document.
const typeAt = (state: EditorState, pos: number, text: string) => {
	state = applySpec(state, { selection: EditorSelection.cursor(pos) });
	return applySpec(state, { changes: { from: pos, insert: text }, selection: EditorSelection.cursor(pos + text.length), userEvent: 'input.type' });
};

describe('activeCellState', () => {
	test.each([
		{ label: 'start', atStart: true, insert: 'Q ', expected: '| Q x    | y |', text: 'Q x' },
		{ label: 'end', atStart: false, insert: ' Q', expected: '| x Q    | y |', text: 'x Q' },
	])('typing at the $label endpoint should extend the range and keep the padding', ({ atStart, insert, expected, text }) => {
		let state = openCellInState(createState('| a    | b |\n|------|---|\n| x    | y |'), 1, 0);
		const session = getActiveCell(state)!;
		state = typeAt(state, atStart ? session.from : session.to, insert);
		expect(state.doc.line(3).text).toBe(expected);
		expect(activeCellText(state)).toBe(text);
		expect(state.selection.main.head).toBe(atStart ? session.from + 2 : getActiveCell(state)!.to);
	});

	test('typing spaces into an empty cell should keep every space in the range', () => {
		let state = openCellInState(createState('| a | b |\n|---|---|\n|   | y |'), 1, 0);
		const session = getActiveCell(state)!;
		expect(session.from).toBe(session.to);
		state = typeAt(state, session.from, ' ');
		state = typeAt(state, getActiveCell(state)!.to, ' ');
		expect(state.doc.toString()).toBe('| a | b |\n|---|---|\n|     | y |');
		expect(activeCellText(state)).toBe('  ');
		expect(state.selection.main.head).toBe(getActiveCell(state)!.to);
	});

	test('replacing all cell text and deleting it should keep the session and the surrounding padding', () => {
		let state = openCellInState(createState('| a     | b |\n|-------|---|\n|  abc  | y |'), 1, 0);
		const { from, to } = getActiveCell(state)!;
		state = applySpec(state, { selection: EditorSelection.range(from, to) });
		state = applySpec(state, { changes: { from, to, insert: 'Z' }, selection: EditorSelection.cursor(from + 1), userEvent: 'input.type' });
		expect(state.doc.toString()).toBe('| a     | b |\n|-------|---|\n|  Z  | y |');
		expect(activeCellText(state)).toBe('Z');

		state = applySpec(state, { changes: { from, to: from + 1 }, selection: EditorSelection.cursor(from), userEvent: 'delete.backward' });
		expect(state.doc.toString()).toBe('| a     | b |\n|-------|---|\n|    | y |');
		expect(getActiveCell(state)).toMatchObject({ from, to: from });
		expect(state.selection.main).toMatchObject({ anchor: from, head: from });
	});

	test('edits before the table should map the session', () => {
		let state = openCellInState(createState('Intro\n\n| a | b |\n|---|---|\n| x | y |'), 1, 1, 7);
		state = applySpec(state, { changes: { from: 0, insert: 'More ' } });
		expect(getActiveCell(state)).toMatchObject({ tableFrom: 12, tableTo: state.doc.length, row: 1, column: 1 });
		expect(activeCellText(state)).toBe('y');
	});

	test.each([
		{ label: 'whitespace should shift the range', insert: ' ', expected: { shift: 1, text: 'x' } },
		{ label: 'content should end the session', insert: '!', expected: null },
	])('inserting $label at an endpoint from outside the cell', ({ insert, expected }) => {
		let state = openCellInState(createState(simpleTable), 1, 0);
		const { from } = getActiveCell(state)!;
		state = applySpec(state, { selection: EditorSelection.cursor(0) });
		state = applySpec(state, { changes: { from, insert } });
		const session = getActiveCell(state);
		expect(session && { shift: session.from - from, text: activeCellText(state) }).toEqual(expected);
	});

	test.each([
		{ label: 'the next cell merges into the active cell', spec: (s: EditorState) => {
			const { to } = getActiveCell(s)!;
			return { changes: { from: to, to: to + 2 } };
		} },
		{ label: 'the table is deleted', spec: (s: EditorState) => ({ changes: { from: 0, to: s.doc.length } }) },
		{ label: 'the cell is replaced from outside', spec: (s: EditorState) => {
			const from = s.doc.toString().indexOf('| x | y');
			return { changes: { from, to: from + '| x | y'.length, insert: '| z |' } };
		} },
		{ label: 'the note changes', spec: () => ({ effects: setNoteIdEffect.of('other') }) },
		{ label: 'the cell is closed', spec: () => ({ effects: closeCellEffect.of(null) }) },
		{ label: 'the editor becomes read-only', spec: () => ({ effects: readOnly.reconfigure(EditorState.readOnly.of(true)) }) },
		{ label: 'the selection leaves the table', spec: (s: EditorState) => ({ selection: EditorSelection.cursor(s.doc.toString().indexOf('After')) }) },
		{ label: 'an edit moves the selection outside the table', spec: (s: EditorState) => ({ changes: { from: s.doc.length, insert: '!' }, selection: EditorSelection.cursor(s.doc.length + 1) }) },
	])('the session should end when $label', ({ spec }) => {
		const state = openCellInState(createState('| a | b |\n|---|---|\n| x | y |\n\nAfter'), 1, 0);
		expect(getActiveCell(applySpec(state, spec(state)))).toBeNull();
	});

	test.each([
		'', '\n\nAfter', '\nplain \\| text', '\n# Next | heading',
	])('tableSourceAt recognizes a complete table before parsing catches up with %j', suffix => {
		const table = `| A | B |\n|---|---|\n| ${'x'.repeat(5000)} | 2 |`;
		const state = EditorState.create({ doc: table + suffix, extensions: [markdown({ extensions: [GFM] })] });
		expect(syntaxTreeAvailable(state, table.length)).toBe(false);
		expect(tableSourceAt(state, 0)?.to).toBe(table.length);
	});
});
