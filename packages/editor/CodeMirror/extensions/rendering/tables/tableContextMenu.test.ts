import { EditorView } from '@codemirror/view';
import { editorSettingsFacet, setEditorSettingsEffect } from '../../editorSettingsExtension';
import { getActiveCell } from './activeCellState';
import { cellEditor, cellElement, cleanupEditors, clickContextMenuItem, clickElement, createEditor, openCellByClick, openContextMenu, pressKey, simpleTable, type } from '../../../testing/tableTestUtils';

describe('tableContextMenu', () => {
	afterEach(cleanupEditors);

	test('should release the menu keyboard listener immediately when the table is rebuilt', async () => {
		const editor = await createEditor(simpleTable);
		const menu = openContextMenu(editor, 1, 0)!;
		const settings = editor.state.facet(editorSettingsFacet)!;
		// Changing any setting reconfigures the editor, which rebuilds the table widget.
		editor.dispatch({ effects: setEditorSettingsEffect.of({ ...settings, markdownMarkEnabled: !settings.markdownMarkEnabled }) });
		expect(menu.isConnected).toBe(false);

		const event = new KeyboardEvent('keydown', { key: 'ArrowDown', cancelable: true });
		window.dispatchEvent(event);
		expect(event.defaultPrevented).toBe(false);
	});

	test('should open the affected cell on structural edits and follow an active cell on deletions', async () => {
		const editor = await createEditor(simpleTable);
		clickContextMenuItem(editor, 1, 1, 'Move column left');
		expect(getActiveCell(editor.state)).toMatchObject({ row: 1, column: 0 });
		expect(cellEditor(editor)!.hasFocus).toBe(true);
		expect(cellEditor(editor)!.state.doc.toString()).toBe('y');

		clickContextMenuItem(editor, 1, 0, 'Delete column');
		expect(getActiveCell(editor.state)).toMatchObject({ row: 1, column: 0 });
		expect(cellEditor(editor)!.state.doc.toString()).toBe('x');
	});

	test('keyboard navigation should select, highlight, and activate items without moving the cell caret', async () => {
		const editor = await createEditor(simpleTable);
		const nested = openCellByClick(editor, 1, 0)!;
		nested.dispatch({ selection: { anchor: 1 } });

		const menu = openContextMenu(editor, 1, 0)!;
		expect(menu.getAttribute('aria-label')).toBe('Table actions');
		const items = [...menu.querySelectorAll<HTMLElement>('.cm-tw-ctx-item')];

		pressKey(nested, 'ArrowDown');
		expect(items[0].classList.contains('cm-tw-ctx-active')).toBe(true);
		expect(nested.state.selection.main.head).toBe(1);

		pressKey(nested, 'ArrowLeft');
		expect(items[0].classList.contains('cm-tw-ctx-active')).toBe(true);
		expect(nested.state.selection.main.head).toBe(1);

		// Wraps to last item ("Delete column"), highlighting column 0.
		pressKey(nested, 'ArrowUp');
		expect(items[items.length - 1].classList.contains('cm-tw-ctx-active')).toBe(true);
		expect(cellElement(editor, 0, 0).classList.contains('cm-tw-hl')).toBe(true);
		expect(cellElement(editor, 1, 0).classList.contains('cm-tw-hl')).toBe(true);

		const before = editor.state.doc.toString();
		pressKey(nested, 'Escape');
		expect(editor.dom.querySelector('.cm-tw-ctx')).toBeNull();
		expect(editor.dom.querySelector('.cm-tw-hl')).toBeNull();
		expect(editor.state.doc.toString()).toBe(before);

		openContextMenu(editor, 1, 0);
		pressKey(nested, 'ArrowDown');
		pressKey(nested, 'Enter');
		expect(editor.dom.querySelector('.cm-tw-ctx')).toBeNull();
		expect(editor.state.doc.lines).toBe(4);
	});

	test.each([
		{ label: 'clicking inside the active cell', close: (nested: EditorView) => clickElement(nested.contentDOM) },
		{ label: 'a document edit', close: (nested: EditorView) => type(nested, '!') },
		{ label: 'window blur', close: () => window.dispatchEvent(new Event('blur')) },
	])('should close on $label', async ({ close }) => {
		const editor = await createEditor(simpleTable);
		const nested = openCellByClick(editor, 1, 0)!;
		expect(openContextMenu(editor, 1, 0)).not.toBeNull();
		close(nested);
		expect(editor.dom.querySelector('.cm-tw-ctx')).toBeNull();
	});

	test('a menu item should wait for a click and ignore right-clicks', async () => {
		const editor = await createEditor(simpleTable);
		const before = editor.state.doc.toString();
		const menu = openContextMenu(editor, 1, 0)!;
		const items = menu.querySelectorAll<HTMLElement>('.cm-tw-ctx-item');
		const target = items[items.length - 1];

		target.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 2 }));
		const contextMenu = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
		target.dispatchEvent(contextMenu);

		expect(contextMenu.defaultPrevented).toBe(true);
		target.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
		expect(editor.state.doc.toString()).toBe(before);
		expect(editor.dom.querySelector('.cm-tw-ctx')).not.toBeNull();
	});
});
