import { redo, undo } from '@codemirror/commands';
import { closeSearchPanel, openSearchPanel } from '@codemirror/search';
import { cellEditor, cleanupEditors, createEditor, nextFrame, openCellByClick, simpleTable, type, withoutParseTimeout } from '../../../testing/tableTestUtils';
import { applyStructuralEdit } from './tableEditing';

const createScrolledTables = async (markdown: string, offsets: number[]) => {
	const editor = await createEditor(markdown);
	const tables = () => [...editor.dom.querySelectorAll<HTMLElement>('.cm-tw')];
	for (const [i, offset] of offsets.entries()) tables()[i].scrollLeft = offset;
	return { editor, tables, scrollOffsets: () => tables().map(table => table.scrollLeft) };
};

describe('tableDom', () => {
	afterEach(cleanupEditors);

	test('should give identical tables distinct widgets so CodeMirror does not recycle their DOM', async () => {
		const editor = await createEditor(`${simpleTable}\n\n${simpleTable}`);
		const first = editor.lineBlockAt(0).widget!;
		const second = editor.lineBlockAt(editor.state.doc.length).widget!;
		// CodeMirror can recycle an equal widget's DOM when scrolling between tables.
		expect(first.eq(second)).toBe(false);
	});

	test('should preserve horizontal scroll independently for each table through structural edits, undo and redo', async () => {
		const editor = await createEditor(`${simpleTable}\n\n${simpleTable}`);
		const tables = () => editor.dom.querySelectorAll<HTMLElement>('.cm-tw');
		tables()[1].scrollLeft = 75;
		const insert = () => applyStructuralEdit(editor, tables()[0], { row: 1, column: 0 }, 'insertRowBelow');
		for (const [command, offset, rows] of [[insert, 120, 3], [undo, 60, 2], [redo, 0, 3]] as const) {
			tables()[0].scrollLeft = offset;
			withoutParseTimeout(() => command(editor));
			expect(tables()[0].querySelectorAll('tr')).toHaveLength(rows);
			expect(tables()[0].scrollLeft).toBe(offset);
			expect(tables()[1].scrollLeft).toBe(75);
		}
	});

	test('should keep each table\'s own horizontal scroll when editing both tables in one transaction', async () => {
		const { editor, tables, scrollOffsets } = await createScrolledTables(`${simpleTable}\n\n${simpleTable}`, [40, 90]);
		const x = simpleTable.indexOf('x');
		withoutParseTimeout(() => editor.dispatch({ changes: [{ from: x, insert: 'first ' }, { from: simpleTable.length + 2 + x, insert: 'second ' }] }));
		expect(tables()[0].textContent).toContain('first x');
		expect(tables()[1].textContent).toContain('second x');
		expect(scrollOffsets()).toEqual([40, 90]);
	});

	test('should preserve each table\'s horizontal scroll and height while the search panel shows source', async () => {
		const { editor, tables, scrollOffsets } = await createScrolledTables(`Intro\n\n${simpleTable}\n\n${simpleTable}`, [40, 90]);
		for (const table of tables()) Object.defineProperty(table, 'offsetHeight', { value: 500, configurable: true });

		openSearchPanel(editor);
		expect(tables()).toHaveLength(0);
		withoutParseTimeout(() => editor.dispatch({ changes: { from: 0, insert: 'Edited ' } }));
		closeSearchPanel(editor);
		expect(scrollOffsets()).toEqual([40, 90]);
		expect(editor.contentHeight).toBeGreaterThanOrEqual(1000);
	});

	test.each([
		{ edit: 'inserting a paragraph at the table start', searching: true, changes: { from: 7, insert: 'New paragraph\n\n' } },
		{ edit: 'inserting a paragraph at the table start', searching: false, changes: { from: 7, insert: 'New paragraph\n\n' } },
		{ edit: 'deleting the preceding newline', searching: true, changes: { from: 6, to: 7 } },
		{ edit: 'deleting the preceding newline', searching: false, changes: { from: 6, to: 7 } },
	])('should preserve table state after $edit (searching: $searching)', async ({ searching, changes }) => {
		const { editor, scrollOffsets } = await createScrolledTables(`Intro\n\n${simpleTable}\n\n${simpleTable}`, [40, 90]);

		if (searching) openSearchPanel(editor);
		withoutParseTimeout(() => editor.dispatch({ changes }));
		if (searching) closeSearchPanel(editor);
		expect(scrollOffsets()).toEqual([40, 90]);
	});

	test.each([true, false])('should not transfer state between tables when replacing both (searching: %s)', async searching => {
		const bothTables = `${simpleTable}\n\n${simpleTable}`;
		const { editor, scrollOffsets } = await createScrolledTables(`Intro\n\n${bothTables}`, [40, 90]);

		if (searching) openSearchPanel(editor);
		withoutParseTimeout(() => editor.dispatch({ changes: { from: 7, to: 7 + bothTables.length, insert: bothTables } }));
		if (searching) closeSearchPanel(editor);
		expect(scrollOffsets()).toEqual([40, 0]);
	});

	test('should not give a table pasted before another table its state', async () => {
		const { editor, scrollOffsets } = await createScrolledTables(`Intro\n\n${simpleTable}`, [40]);

		withoutParseTimeout(() => editor.dispatch({ changes: { from: 7, insert: `${simpleTable}\n\n` } }));
		expect(scrollOffsets()).toEqual([0, 40]);
	});

	test('should use the latest mounted height before resize callbacks for direct edits, undo and redo', async () => {
		const editor = await createEditor(simpleTable);
		const edit = () => editor.dispatch({ changes: { from: simpleTable.indexOf('x'), insert: 'more' }, userEvent: 'input.type' });
		let height = 9000;
		for (const command of [edit, undo, redo]) {
			height += 100;
			Object.defineProperty(editor.dom.querySelector('.cm-tw'), 'offsetHeight', { value: height, configurable: true });
			const before = editor.state.doc.toString();
			command(editor);
			expect(editor.state.doc.toString()).not.toBe(before);
			expect(editor.contentHeight).toBeGreaterThanOrEqual(height);
		}
	});

	test.each(['before', 'after'])('should keep the table height through normalization and consecutive edits when clicked %s the first measurement', async timing => {
		const editor = await createEditor(simpleTable);
		// JSDOM has no layout. Simulate a tall table before opening the cell.
		const table = editor.dom.querySelector('.cm-tw');
		Object.defineProperty(table, 'offsetHeight', { value: 9000, configurable: true });
		if (timing === 'after') {
			await nextFrame();
			// A lazy read of estimatedHeight must not mask a missing asynchronous measurement.
			Object.defineProperty(table, 'offsetHeight', { value: 0, configurable: true });
		}

		openCellByClick(editor, 1, 0);
		expect(editor.state.doc.toString()).toBe(simpleTable);
		for (const text of ['a', 'longer']) {
			type(cellEditor(editor)!, text);
			expect(cellEditor(editor)!.hasFocus).toBe(true);
			expect(editor.contentHeight).toBeGreaterThanOrEqual(9000);
		}
	});
});
