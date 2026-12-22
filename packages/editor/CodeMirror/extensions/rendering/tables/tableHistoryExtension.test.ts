import { EditorSelection } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { historyKeymap, redo, undo } from '@codemirror/commands';
import { getActiveCell } from './activeCellState';
import { tableAddRow, tableDeleteColumn, tableDeleteRow } from '../../../editorCommands/tableCommands';
import { focus } from '@joplin/lib/utils/focusHandler';
import { cellEditor, cellElement, cellTextElement, cleanupEditors, clickContextMenuItem, clickElement, closeCell, createEditor, nextFrame, openCellByClick, pressKey, type, withoutParseTimeout } from '../../../testing/tableTestUtils';

describe('tableHistoryExtension', () => {
	afterEach(cleanupEditors);

	test('normalization shares the first edit’s undo step and leaves surrounding lines alone', async () => {
		const source = 'before\n\nA|B\n---|---\nx|y\n\nafter';
		const editor = await createEditor(source);
		const nested = openCellByClick(editor, 1, 1);
		expect(editor.state.doc.toString()).toBe(source);
		type(nested, '12345');
		const formatted = 'before\n\n| A   | B      |\n| --- | ------ |\n| x   | y12345 |\n\nafter';
		expect(editor.state.doc.toString()).toBe(formatted);
		undo(editor);
		expect(editor.state.doc.toString()).toBe(source);
		expect(cellEditor(editor)!.hasFocus).toBe(true);
		expect(cellEditor(editor)!.state.doc.toString()).toBe('y');
		redo(editor);
		expect(editor.state.doc.toString()).toBe(formatted);
		expect(cellEditor(editor)!.state.doc.toString()).toBe('y12345');
		expect(getActiveCell(editor.state)).toMatchObject({ row: 1, column: 1 });
		expect(cellEditor(editor)!.hasFocus).toBe(true);
	});

	test('context menu and hover mutations should open the affected cell, and undo should restore the original cell', async () => {
		const source = '| a   | b   |\n| --- | --- |\n| x   | y   |';
		const editor = await createEditor(source);
		openCellByClick(editor, 1, 1);
		clickContextMenuItem(editor, 1, 1, 'Insert row below');
		type(cellEditor(editor)!, 'q');
		expect(editor.state.doc.line(4).text).toBe('|     | q   |');

		clickElement(editor.dom.querySelector('.cm-tw-ac')!);
		expect(getActiveCell(editor.state)).toMatchObject({ row: 0, column: 1 });
		expect(editor.state.doc.line(1).text).toBe('| a   |     | b   |');

		undo(editor);
		undo(editor);
		undo(editor);
		expect(editor.state.doc.toString()).toBe(source);
		expect(getActiveCell(editor.state)).toMatchObject({ row: 1, column: 1 });
		expect(cellEditor(editor)!.hasFocus).toBe(true);
	});

	test.each([
		{ label: 'closing the cell', leave: closeCell },
		{ label: 'Tab', leave: (editor: EditorView) => pressKey(cellEditor(editor)!, 'Tab') },
	])('undo and redo refresh the rendered cell after $label', async ({ leave }) => {
		const editor = await createEditor('| a   | b   |\n| --- | --- |\n| abc | y   |');
		const rendered = () => cellTextElement(editor, 1, 0).textContent;
		const nested = openCellByClick(editor, 1, 0);
		type(nested, 'd');
		leave(editor);
		expect(rendered()).toBe('abcd');

		undo(editor);
		expect(editor.state.doc.line(3).text).toBe('| abc | y   |');
		expect(cellEditor(editor)!.state.doc.toString()).toBe('abc');
		expect(getActiveCell(editor.state)).toMatchObject({ row: 1, column: 0 });
		expect(cellEditor(editor)!.hasFocus).toBe(true);
		redo(editor);
		expect(editor.state.doc.line(3).text).toBe('| abcd | y   |');
		expect(cellEditor(editor)!.state.doc.toString()).toBe('abcd');
		closeCell(editor);
		expect(rendered()).toBe('abcd');
	});

	test.each([
		{ label: 'adding a row', command: tableAddRow, row: 2, column: 0 },
		{ label: 'deleting a column', command: tableDeleteColumn, row: 1, column: 0 },
	])('repeated keyboard undo and redo restore the selection and focus after $label', async ({ command, row, column }) => {
		const source = 'before\n\n| a   | b   |\n| --- | --- |\n| x   | cat |\n| z   | w   |\n\nafter';
		const editor = await createEditor(source);
		const nested = openCellByClick(editor, 1, 1);
		nested.dispatch({ selection: EditorSelection.range(2, 1) });
		const original = editor.state.selection;
		command(editor);
		const edited = editor.state.doc.toString();
		const inserted = editor.state.selection;
		expect(edited).not.toBe(source);
		for (let i = 0; i < 2; i++) {
			expect(cellEditor(editor)!.hasFocus).toBe(true);
			pressKey(cellEditor(editor)!, 'z', { ctrlKey: true });
			expect(editor.state.doc.toString()).toBe(source);
			expect(getActiveCell(editor.state)).toMatchObject({ row: 1, column: 1 });
			expect(editor.state.selection.eq(original)).toBe(true);
			expect(cellEditor(editor)!.state.selection.main).toMatchObject({ anchor: 2, head: 1 });
			expect(cellEditor(editor)!.hasFocus).toBe(true);
			pressKey(cellEditor(editor)!, 'y', { ctrlKey: true });
			expect(editor.state.doc.toString()).toBe(edited);
			expect(getActiveCell(editor.state)).toMatchObject({ row, column });
			expect(editor.state.selection.eq(inserted)).toBe(true);
			expect(cellEditor(editor)!.hasFocus).toBe(true);
		}
	});

	test('redo of a menu edit that separated the table from the next block scrolls to the edited cell', async () => {
		const scrolled: number[] = [];
		const source = 'before\n\n| a   | b   |\n| --- | --- |\n| x   | y   |\n| z   | w   |\n# after';
		const editor = await createEditor(source, {
			extensions: [EditorView.scrollHandler.of((_view, range) => {
				scrolled.push(range.head);
				return true;
			})],
		});
		Object.defineProperty(editor.scrollDOM, 'clientHeight', { value: 200, configurable: true });
		clickContextMenuItem(editor, 1, 1, 'Delete row');
		const edited = editor.state.doc.toString();
		expect(edited).toBe('before\n\n| a   | b   |\n| --- | --- |\n| z   | w   |\n\n# after');
		expect(getActiveCell(editor.state)).toBeNull();
		undo(editor);
		scrolled.length = 0;
		redo(editor);
		await nextFrame();
		expect(editor.state.doc.toString()).toBe(edited);
		expect(scrolled[scrolled.length - 1]).toBe(edited.indexOf('w'));
	});

	test('undo deletion of a whole table returns to its header and redo focuses the root', async () => {
		const editor = await createEditor('| a   | b   |\n| --- | --- |');
		openCellByClick(editor, 0, 1);
		tableDeleteRow(editor);
		expect(editor.state.doc.length).toBe(0);
		expect(editor.hasFocus).toBe(true);
		undo(editor);
		expect(getActiveCell(editor.state)).toMatchObject({ row: 0, column: 1 });
		expect(cellEditor(editor)!.hasFocus).toBe(true);
		pressKey(cellEditor(editor)!, 'y', { ctrlKey: true });
		expect(editor.state.doc.length).toBe(0);
		expect(editor.hasFocus).toBe(true);
	});

	test('a hover edit without an active cell keeps keyboard history working through the root', async () => {
		const source = 'before\n\n| a   | b   |\n| --- | --- |\n| x   | y   |';
		const editor = await createEditor(source, { extensions: [keymap.of(historyKeymap)] });
		clickElement(cellElement(editor, 1, 0).querySelector('.cm-tw-ar')!);
		pressKey(cellEditor(editor)!, 'z', { ctrlKey: true });
		expect(editor.state.doc.toString()).toBe(source);
		expect(editor.hasFocus).toBe(true);
		pressKey(editor, 'y', { ctrlKey: true });
		expect(getActiveCell(editor.state)).toMatchObject({ row: 2, column: 0 });
		expect(cellEditor(editor)!.hasFocus).toBe(true);
	});

	test('undoing a note edit from a cell returns focus to the root', async () => {
		const source = 'before\n\n| a   | b   |\n| --- | --- |\n| x   | y   |';
		const editor = await createEditor(source);
		withoutParseTimeout(() => type(editor, 'test'));
		pressKey(openCellByClick(editor, 1, 1), 'z', { ctrlKey: true });
		expect(editor.state.doc.toString()).toBe(source);
		expect(editor.hasFocus).toBe(true);
		expect(getActiveCell(editor.state)).toBeNull();
	});

	test('moving a row and undoing restores the cell even after switching cells', async () => {
		const editor = await createEditor('| a   | b   |\n| --- | --- |\n| x   | y   |\n| z   | w   |');
		openCellByClick(editor, 1, 1);
		clickContextMenuItem(editor, 1, 1, 'Move row down');
		expect(getActiveCell(editor.state)).toMatchObject({ row: 2, column: 1 });
		openCellByClick(editor, 0, 0);
		undo(editor);
		expect(getActiveCell(editor.state)).toMatchObject({ row: 1, column: 1 });
		expect(cellEditor(editor)!.state.doc.toString()).toBe('y');
		redo(editor);
		expect(getActiveCell(editor.state)).toMatchObject({ row: 2, column: 1 });
		expect(cellEditor(editor)!.state.doc.toString()).toBe('y');
	});

	test('history restores the edited cell without stealing focus from another field', async () => {
		const editor = await createEditor('| a   | b   |\n| --- | --- |\n| x   | y   |');
		openCellByClick(editor, 1, 1);
		tableAddRow(editor);
		const input = document.body.appendChild(document.createElement('input'));
		focus('tableHistoryExtension.test', input);
		undo(editor);
		expect(getActiveCell(editor.state)).toMatchObject({ row: 1, column: 1 });
		expect(document.activeElement).toBe(input);
	});
});
