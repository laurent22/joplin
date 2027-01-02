import { EditorSelection } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { historyKeymap, isolateHistory, redo, undo } from '@codemirror/commands';
import { getActiveCell } from './activeCellState';
import { tableAddRow, tableDeleteColumn, tableDeleteRow } from '../../../editorCommands/tableCommands';
import { focus } from '@joplin/lib/utils/focusHandler';
import { cellEditor, cellElement, cellTextElement, cleanupEditors, clickContextMenuItem, closeCell, createEditor, nextFrame, openCellByClick, pressKey, type, withoutParseTimeout } from '../../../testing/tableTestUtils';

describe('tableHistoryExtension', () => {
	afterEach(cleanupEditors);

	test('should normalize in the first edit’s undo step and leave surrounding lines alone', async () => {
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

		editor.dom.querySelector<HTMLButtonElement>('button[aria-label="Insert column right"]')!.click();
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
	])('should refresh the rendered cell on undo and redo after $label', async ({ leave }) => {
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
	])('should restore the selection and focus on repeated keyboard undo and redo after $label', async ({ command, row, column }) => {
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

	test('should scroll to the edited cell on redo of a menu edit that separated the table from the next block', async () => {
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

	test('should return to the header on undo of a whole table deletion and focus the root on redo', async () => {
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

	test('should keep keyboard history working through the root after a hover edit without an active cell', async () => {
		const source = 'before\n\n| a   | b   |\n| --- | --- |\n| x   | y   |';
		const editor = await createEditor(source, { extensions: [keymap.of(historyKeymap)] });
		const button = cellElement(editor, 1, 0).querySelector<HTMLButtonElement>('button[aria-label="Insert row below"]')!;
		button.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
		expect(editor.state.doc.toString()).toBe(source);
		button.click();
		pressKey(cellEditor(editor)!, 'z', { ctrlKey: true });
		expect(editor.state.doc.toString()).toBe(source);
		expect(editor.hasFocus).toBe(true);
		pressKey(editor, 'y', { ctrlKey: true });
		expect(getActiveCell(editor.state)).toMatchObject({ row: 2, column: 0 });
		expect(cellEditor(editor)!.hasFocus).toBe(true);
	});

	test('should return focus to the root when undoing a note edit from a cell', async () => {
		const source = 'before\n\n| a   | b   |\n| --- | --- |\n| x   | y   |';
		const editor = await createEditor(source);
		withoutParseTimeout(() => type(editor, 'test'));
		pressKey(openCellByClick(editor, 1, 1), 'z', { ctrlKey: true });
		expect(editor.state.doc.toString()).toBe(source);
		expect(editor.hasFocus).toBe(true);
		expect(getActiveCell(editor.state)).toBeNull();
	});

	test('should return focus to the root when undoing the pipe that turned a line into a table row', async () => {
		const source = '| a   | b   |\n| --- | --- |\n| x   | y   |\n';
		const editor = await createEditor(source);
		editor.dispatch({ selection: EditorSelection.cursor(source.length) });
		withoutParseTimeout(() => {
			type(editor, 'a');
			// Undo only the pipe, as when there is a pause before typing it.
			editor.dispatch({ annotations: isolateHistory.of('full') });
			type(editor, '|');
		});
		expect(getActiveCell(editor.state)).toMatchObject({ row: 2, column: 0 });
		expect(cellEditor(editor)!.hasFocus).toBe(true);

		withoutParseTimeout(() => pressKey(cellEditor(editor)!, 'z', { ctrlKey: true }));
		expect(editor.state.doc.toString()).toBe(`${source}a`);
		expect(getActiveCell(editor.state)).toBeNull();
		expect(cellElement(editor, 2, 0)).toBeNull();
		expect(editor.hasFocus).toBe(true);
		expect(editor.state.selection.main.head).toBe(source.length + 1);
	});

	test('should restore the cell when undoing a row move, even after switching cells', async () => {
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

	test('should restore the edited cell on undo without stealing focus from another field', async () => {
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
