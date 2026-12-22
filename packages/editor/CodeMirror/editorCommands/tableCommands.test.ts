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

	it('should wrap between rows in both directions and only append past the last cell', async () => {
		const doc = 'Intro\n\n| A | B |\n|---|---|\n| x | y |';
		const editor = await createEditor(doc, EditorSelection.cursor(doc.indexOf('A')), ['Table']);
		expect(tablePreviousCell(editor)).toBe(false);
		expect(tableNextCell(editor)).toBe(true);
		expect(editor.state.selection.main.head).toBe(doc.indexOf('B'));
		expect(tableNextCell(editor)).toBe(true);
		expect(editor.state.selection.main.head).toBe(doc.indexOf('x'));
		expect(tablePreviousCell(editor)).toBe(true);
		expect(editor.state.selection.main.head).toBe(doc.indexOf('B'));
		expect(editor.state.doc.toString()).toBe(doc);

		editor.dispatch({ selection: { anchor: doc.indexOf('y') } });
		expect(tableNextCell(editor)).toBe(true);
		const table = tableAtCursor(editor.state)!;
		expect(table.rows).toHaveLength(3);
		expect(editor.state.selection.main.head).toBe(table.from + table.rows[2].cells[0].contentFrom);
	});

	it('should navigate across ragged rows in both directions', async () => {
		const doc = '| A | B |\n|---|---|\n| 1 |\n| x | y | z |';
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
	});

	it.each(['> | A | B |\n> |---|---|\n> | 1 | 2 |', '- | A | B |\n  |---|---|\n  | 1 | 2 |'])(
		'should leave nested table prefixes intact in %s', async doc => {
			const editor = await createEditor(doc, EditorSelection.cursor(doc.indexOf('A')), ['Table']);
			expect(tableDeleteRow(editor)).toBe(false);
			expect(editor.state.doc.toString()).toBe(doc);
		},
	);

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
