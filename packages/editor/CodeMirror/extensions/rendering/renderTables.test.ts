import { cellElement, cellTextElement, cleanupEditors, clickElement, createEditor, openCellByClick, openContextMenu, withoutParseTimeout } from '../../testing/tableTestUtils';
import { getActiveCell } from './tables/activeCellState';
import modifierKeyCssExtension from '../modifierKeyCssExtension';

describe('renderTables', () => {
	afterEach(() => {
		jest.restoreAllMocks();
		Reflect.deleteProperty(document, 'caretPositionFromPoint');
		cleanupEditors();
	});

	test('table editing controls should be hidden and cells should not open when read-only', async () => {
		const editor = await createEditor('| A | B |\n|---|---|\n| C | D |', { readOnly: true });
		expect(editor.dom.querySelector('.cm-tw-ac-wrap, .cm-tw-ar-wrap')).toBeNull();

		expect(openContextMenu(editor, 0, 0)).toBeNull();

		clickElement(cellElement(editor, 1, 0));
		expect(getActiveCell(editor.state)).toBeNull();
	});

	test.each([
		['an inline link', '[label](https://example.com)', '', 'https://example.com'],
		['a reference link', '[label][ref]', '\n\n[ref]: https://example.com', 'https://example.com'],
		['a heading link', '[label](#target)', '\n\n# Target', null],
		['a footnote', '[^1]', '\n\n[^1]: Note', null],
	])('ctrl/cmd-clicking %s in a rendered cell should follow it', async (_name, link, suffix, external) => {
		const opened: string[] = [];
		const editor = await createEditor(`before\n\n| ${link} | b |\n|---|---|\n| x | y |${suffix}`, { context: { openLink: url => opened.push(url) } });
		const offsetNode = document.createTreeWalker(cellTextElement(editor, 0, 0), NodeFilter.SHOW_TEXT).nextNode();
		Object.assign(document, { caretPositionFromPoint: () => ({ offsetNode, offset: 1 }) });

		clickElement(cellElement(editor, 0, 0), { ctrlKey: true });
		expect(opened).toEqual(external ? [external] : []);
		const line = editor.state.doc.lineAt(editor.state.selection.main.head).number;
		expect(line).toBe(external ? 1 : editor.state.doc.lines);
		expect(getActiveCell(editor.state)).toBeNull();

		clickElement(cellElement(editor, 0, 0));
		expect(opened).toHaveLength(external ? 1 : 0);
		expect(getActiveCell(editor.state)).toMatchObject({ row: 0, column: 0 });
	});

	test('ctrl/cmd mousemove over a link in a rendered cell should toggle the modifier class', async () => {
		const editor = await createEditor('| [label](https://example.com) | b |\n|---|---|\n| x | y |', { extensions: [modifierKeyCssExtension] });
		const anchor = cellTextElement(editor, 0, 0).querySelector<HTMLAnchorElement>('a[href]')!;
		const pressed = () => editor.dom.classList.contains('-ctrl-or-cmd-pressed');

		anchor.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
		expect(pressed()).toBe(false);

		anchor.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, ctrlKey: true }));
		expect(pressed()).toBe(true);

		anchor.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
		expect(pressed()).toBe(false);
	});

	test('rendered cell coordinates should respect escaped pipes, padding and the delimiter row', async () => {
		const source = '| a | b |\n| --- | --- |\n| x\\|y |   |';
		const editor = await createEditor(source);
		const header = new DOMRect(100, 20, 80, 30);
		const first = new DOMRect(20, 50, 80, 30);
		const second = new DOMRect(100, 50, 80, 30);
		jest.spyOn(cellElement(editor, 0, 1), 'getBoundingClientRect').mockReturnValue(header);
		jest.spyOn(cellElement(editor, 1, 0), 'getBoundingClientRect').mockReturnValue(first);
		jest.spyOn(cellElement(editor, 1, 1), 'getBoundingClientRect').mockReturnValue(second);
		expect(editor.coordsAtPos(source.indexOf('b'))).toMatchObject({ left: header.left, top: header.top });
		expect(editor.coordsAtPos(source.lastIndexOf('---'))).toMatchObject({ left: header.left, top: header.top });
		expect(editor.coordsAtPos(source.indexOf('y'))).toMatchObject({ left: first.left, top: first.top });
		expect(editor.coordsAtPos(source.lastIndexOf('   '))).toMatchObject({ left: second.left, top: second.top });
	});

	test('root coordinates inside the open cell should come from the cell editor', async () => {
		const editor = await createEditor('| a | b |\n|---|---|\n| xyz | y |');
		const nested = openCellByClick(editor, 1, 0);
		const caret = { left: 10, right: 10, top: 200, bottom: 220 };
		jest.spyOn(nested, 'coordsAtPos').mockImplementation(pos => pos === 3 ? caret : null);
		expect(editor.coordsAtPos(editor.state.selection.main.head)).toEqual(caret);
	});

	test('should update the selection highlight when an edit shifts a table and selects it', async () => {
		const editor = await createEditor('| a | b |\n|---|---|\n| 1 | 2 |');
		const container = () => editor.dom.querySelector<HTMLElement>('.cm-tw')!;
		expect(container().classList.contains('cm-tw-selected')).toBe(false);

		const prefix = 'Added paragraph before the table\n\n';
		withoutParseTimeout(() => editor.dispatch({
			changes: { from: 0, insert: prefix },
			selection: { anchor: 0, head: prefix.length + editor.state.doc.length },
		}));
		expect(container().classList.contains('cm-tw-selected')).toBe(true);

		editor.dispatch({ selection: { anchor: 0 } });
		expect(container().classList.contains('cm-tw-selected')).toBe(false);
	});
});
