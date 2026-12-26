import { EditorSelection } from '@codemirror/state';
import { undo } from '@codemirror/commands';
import { getActiveCell } from './activeCellState';
import tableTransactionFilters from './tableTransactionFilters';
import { activeCellText, applySpec, createTableState, openCellInState, simpleTable } from '../../../testing/tableTestUtils';

const createState = (doc: string) => createTableState(doc, [tableTransactionFilters]);

describe('tableTransactionFilters', () => {
	test('should encode root edits before normalizing layout and keep both in one undo step', () => {
		let state = openCellInState(createState(simpleTable), 1, 0);
		const { from, to } = getActiveCell(state)!;
		state = applySpec(state, {
			changes: { from, to, insert: 'a|b\nc' },
			selection: EditorSelection.cursor(from + 5),
		});

		expect(state.doc.toString()).toBe([
			'| a         | b   |',
			'| --------- | --- |',
			'| a\\|b<br>c | y   |',
		].join('\n'));
		expect(activeCellText(state)).toBe('a\\|b<br>c');
		expect(state.selection.main.head).toBe(getActiveCell(state)!.to);

		let undone = state;
		undo({ state, dispatch: tr => { undone = tr.state; } });
		expect(undone.doc.toString()).toBe(simpleTable);
		expect(activeCellText(undone)).toBe('x');
	});

	test('should re-check pipe escaping across the whole cell when a backslash is inserted beside an escaped pipe', () => {
		let state = openCellInState(createState('| a   | b |\n|-----|---|\n| \\|x | y |'), 1, 0);
		const { from } = getActiveCell(state)!;
		// Inserting '\' before '\|' leaves the pipe unescaped unless the whole cell is re-checked.
		state = applySpec(state, {
			changes: { from, insert: '\\' },
			selection: EditorSelection.cursor(from + 1),
		});

		expect(activeCellText(state)).toBe('\\\\\\|x');
		expect(state.doc.toString()).toBe([
			'| a     | b   |',
			'| ----- | --- |',
			'| \\\\\\|x | y   |',
		].join('\n'));
	});

	test.each([
		{ offset: 0, expected: '| a | b |\n|---|---|\n| |xy | y |' },
		{ offset: 1, expected: '| a    | b   |\n| ---- | --- |\n| x\\|y | y   |' },
	])('should escape a pipe only inside the cell when the root selection is outside (offset $offset)', ({ offset, expected }) => {
		let state = openCellInState(createState('| a | b |\n|---|---|\n| xy | y |'), 1, 0);
		state = applySpec(state, { selection: EditorSelection.cursor(0) });
		const from = getActiveCell(state)!.from + offset;
		state = applySpec(state, { changes: { from, insert: '|' }, selection: EditorSelection.cursor(from + 1) });
		expect(state.doc.toString()).toBe(expected);
	});

	test('should leave root edits outside the active table literal', () => {
		const doc = `before\n\n${simpleTable}`;
		let state = openCellInState(createState(doc), 1, 0, doc.indexOf('|'));
		state = applySpec(state, { changes: { from: 0, insert: 'a|b\n' } });
		expect(state.doc.toString()).toBe(`a|b\n${doc}`);
	});
});
