import { EditorSelection, EditorState } from '@codemirror/state';
import createTestEditor from '../testing/createTestEditor';
import { cleanupEditors, trackEditor } from '../testing/tableTestUtils';
import { activeCellField } from '../extensions/rendering/tables/activeCellState';
import { tableIndexField, tableSourceAt } from '../extensions/rendering/tables/tableIndex';
import { openCell } from '../extensions/rendering/tables/tableEditing';
import { tableAddRow, tableDeleteRow, tableNextCell, tablePreviousCell } from './tableCommands';

describe('tableCommands', () => {
	const createEditor = async (...args: Parameters<typeof createTestEditor>) => trackEditor(await createTestEditor(...args));

	afterEach(cleanupEditors);

	const tableAtCursor = (state: EditorState) => tableSourceAt(state, state.selection.main.head);

	it('should navigate ragged rows in both directions and only append past the last cell', async () => {
		const doc = 'Intro\n\n| A | B |\n|---|---|\n| 1 |\n| x | y | z |';
		const editor = await createEditor(doc, EditorSelection.cursor(doc.indexOf('A')), ['Table']);
		for (const expected of ['B', '1', 'x', 'y', 'z']) {
			expect(tableNextCell(editor)).toBe(true);
			expect(editor.state.selection.main.head).toBe(doc.indexOf(expected));
		}
		for (const expected of ['y', 'x', '1', 'B', 'A']) {
			expect(tablePreviousCell(editor)).toBe(true);
			expect(editor.state.selection.main.head).toBe(doc.indexOf(expected));
		}
		expect(tablePreviousCell(editor)).toBe(false);
		expect(editor.state.doc.toString()).toBe(doc);

		editor.dispatch({ selection: { anchor: doc.indexOf('z') } });
		expect(tableNextCell(editor)).toBe(true);
		const table = tableAtCursor(editor.state)!;
		expect(table.rows).toHaveLength(4);
		expect(editor.state.selection.main.head).toBe(table.from + table.rows[3].cells[0].contentFrom);
	});

	it.each(['> | A | B |\n> |---|---|\n> | 1 | 2 |', '- | A | B |\n  |---|---|\n  | 1 | 2 |'])(
		'should leave nested table prefixes intact in %s', async doc => {
			const editor = await createEditor(doc, EditorSelection.cursor(doc.indexOf('A')), ['Table']);
			expect(tableDeleteRow(editor)).toBe(false);
			expect(editor.state.doc.toString()).toBe(doc);
		},
	);

	it.each([
		['top-level', '| A | B |\n|---|---|\n| 1 | 2 |'],
		['nested', '- | A | B |\n  |---|---|\n  | 1 | 2 |'],
	])('should leave multi-cell selections and multiple cursors in a %s table for indentation', async (_description, doc) => {
		const editor = await createEditor(doc, EditorSelection.cursor(0), ['Table'], [EditorState.allowMultipleSelections.of(true)]);
		for (const selection of [
			EditorSelection.single(0, doc.length),
			EditorSelection.single(doc.indexOf('A'), doc.indexOf('B') + 1),
			EditorSelection.single(doc.indexOf('2') + 1, doc.indexOf('B')),
			EditorSelection.create([EditorSelection.cursor(doc.indexOf('B')), EditorSelection.cursor(doc.indexOf('2'))]),
		]) {
			editor.dispatch({ selection });
			expect(tableNextCell(editor)).toBe(false);
			expect(tablePreviousCell(editor)).toBe(false);
			expect(editor.state.selection.eq(selection)).toBe(true);
		}
		expect(editor.state.doc.toString()).toBe(doc);
	});

	it.each([
		['top-level', '| Abc | B |\n|---|---|\n| 1 | 2 |'],
		['nested', '- | Abc | B |\n  |---|---|\n  | 1 | 2 |'],
	])('should navigate from text selected within one cell of a %s table', async (_description, doc) => {
		const editor = await createEditor(doc, EditorSelection.cursor(0), ['Table']);
		const from = doc.indexOf('Abc');
		for (const [anchor, head] of [[from, from + 3], [from + 3, from]]) {
			editor.dispatch({ selection: { anchor, head } });
			expect(tableNextCell(editor)).toBe(true);
			expect(editor.state.selection.eq(EditorSelection.single(doc.indexOf('B')))).toBe(true);
		}
		expect(editor.state.doc.toString()).toBe(doc);
	});

	it.each([
		['a blockquote', '> | A | B |\n> |---|---|\n> | 1 | 2 |'],
		['a list item', '- | A | B |\n  |---|---|\n  | 1 | 2 |'],
	])('should only navigate from the first pipe onwards in a body row in %s', async (_description, doc) => {
		const editor = await createEditor(doc, EditorSelection.cursor(0), ['Table']);
		const line = editor.state.doc.line(3);
		const firstPipe = line.from + line.text.indexOf('|');
		for (let anchor = line.from; anchor < firstPipe; anchor++) {
			editor.dispatch({ selection: { anchor } });
			expect(tableNextCell(editor)).toBe(false);
			expect(tablePreviousCell(editor)).toBe(false);
			expect(editor.state.selection.main.head).toBe(anchor);
		}
		const cellEnd = doc.indexOf('1') + 1;
		for (const selection of [EditorSelection.single(line.from, cellEnd), EditorSelection.single(cellEnd, line.from)]) {
			editor.dispatch({ selection });
			expect(tableNextCell(editor)).toBe(false);
			expect(tablePreviousCell(editor)).toBe(false);
			expect(editor.state.selection.eq(selection)).toBe(true);
		}
		editor.dispatch({ selection: { anchor: firstPipe } });
		expect(tableNextCell(editor)).toBe(true);
		expect(editor.state.selection.main.head).toBe(doc.indexOf('2'));
	});

	it.each([
		['a list item', '- | A | B |\n  |---|---|\n  | 1 | 2 |'],
		['an indented list paragraph', '- item\n\n\t| A | B |\n\t|---|---|\n\t| 1 | 2 |'],
		['a blockquote', '> | A | B |\n> |---|---|\n> | 1 | 2 |'],
		['a blockquote without outer pipes', '> A | B\n> ---|---\n> 1 | 2'],
		['a blockquote with text directly below', '> | A | B |\n> |---|---|\n> | 1 | 2 |\n> text'],
		// Lezer doesn't recognise doubly nested tables when the delimiter row has no spaces.
		['a nested blockquote', '> > | A | B |\n> > | --- | --- |\n> > | 1 | 2 |'],
		['a blockquote in a list item', '- > | A | B |\n  > | --- | --- |\n  > | 1 | 2 |'],
	])('should navigate a table in %s without changing it', async (_description, doc) => {
		// Cover both table lookups: with and without table rendering.
		for (const extensions of [[], [activeCellField, tableIndexField]]) {
			const editor = await createEditor(doc, EditorSelection.cursor(doc.indexOf('A')), ['Table'], extensions);
			// Tab stays in the last cell, and Shift-Tab in the first.
			for (const expected of ['B', '1', '2', '2']) {
				expect(tableNextCell(editor)).toBe(true);
				expect(editor.state.selection.main.head).toBe(doc.indexOf(expected));
			}
			for (const expected of ['1', 'B', 'A', 'A']) {
				expect(tablePreviousCell(editor)).toBe(true);
				expect(editor.state.selection.main.head).toBe(doc.indexOf(expected));
			}
			expect(editor.state.doc.toString()).toBe(doc);
		}
	});

	it('should navigate to a literal > in the first cell of a quoted row', async () => {
		const doc = '> A | B\n> ---|---\n>     > | 2';
		const editor = await createEditor(doc, EditorSelection.cursor(doc.indexOf('B')), ['Table']);
		expect(tableNextCell(editor)).toBe(true);
		expect(editor.state.selection.main.head).toBe(doc.lastIndexOf('>'));
	});

	it('should preserve an immediately following paragraph when promoting the first body row', async () => {
		const doc = '| A | B |\n|---|---|\n| 1 | 2 |\nNext paragraph';
		const editor = await createEditor(doc, EditorSelection.cursor(2), ['Table']);
		expect(tableDeleteRow(editor)).toBe(true);
		expect(editor.state.doc.toString()).toBe('| 1   | 2   |\n| --- | --- |\n\nNext paragraph');
	});

	it('should use the active cell session when the root selection is elsewhere in the table', async () => {
		const doc = '| A | B |\n|---|---|\n| 1 | 2 |\n| 3 | 4 |';
		const editor = await createEditor(doc, EditorSelection.cursor(0), ['Table'], [activeCellField, tableIndexField]);
		const source = tableSourceAt(editor.state, 0)!;
		expect(openCell(editor, source, { row: 2, column: 1 }, undefined)).toBe(true);
		editor.dispatch({ selection: { anchor: 0 } });
		expect(tableDeleteRow(editor)).toBe(true);
		expect(editor.state.doc.toString()).toBe('| A   | B   |\n| --- | --- |\n| 1   | 2   |');
	});

	it('should not modify a read-only editor', async () => {
		const doc = '| A | B |\n|---|---|\n| 1 | 2 |';
		const editor = await createEditor(doc, EditorSelection.cursor(doc.indexOf('A')), ['Table'], [EditorState.readOnly.of(true)]);
		expect(tableAddRow(editor)).toBe(false);
		expect(tableDeleteRow(editor)).toBe(false);
		editor.dispatch({ selection: { anchor: doc.indexOf('2') } });
		expect(tableNextCell(editor)).toBe(false);
		expect(editor.state.doc.toString()).toBe(doc);
	});
});
