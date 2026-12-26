import { openSearchPanel, search } from '@codemirror/search';
import { EditorView } from '@codemirror/view';
import { blur, focus } from '@joplin/lib/utils/focusHandler';
import { editorSettingsFacet, setEditorSettingsEffect } from '../../editorSettingsExtension';
import { getActiveCell } from './activeCellState';
import { cellEditor, cellElement, cleanupEditors, clickContextMenuItem, clickElement, createEditor, openCellByClick, openContextMenu, simpleTable, type } from '../../../testing/tableTestUtils';

const pressFocused = (key: string, modifiers: KeyboardEventInit = {}) => {
	const event = new KeyboardEvent('keydown', { ...modifiers, key, bubbles: true, cancelable: true });
	document.activeElement!.dispatchEvent(event);
	return event;
};

const openFind = (editor: EditorView) => {
	// In jsdom, a second call is needed to focus the search input.
	openSearchPanel(editor);
	openSearchPanel(editor);
	return editor.dom.querySelector<HTMLInputElement>('.cm-search input');
};

const withTouchDevice = (run: ()=> void) => {
	const originalMatchMedia = window.matchMedia;
	// Activating an item creates a new cell editor, which needs addListener.
	window.matchMedia = query => ({
		matches: query === '(pointer: coarse)',
		addListener: () => {},
		removeListener: () => {},
	} as unknown as MediaQueryList);
	try {
		run();
	} finally {
		window.matchMedia = originalMatchMedia;
	}
};

describe('tableContextMenu', () => {
	beforeAll(() => {
		// Not implemented by jsdom.
		HTMLElement.prototype.scrollIntoView = jest.fn();
	});

	afterEach(cleanupEditors);

	test('should return focus to the cell when the table is rebuilt', async () => {
		const editor = await createEditor(simpleTable);
		openCellByClick(editor, 1, 0);
		const menu = openContextMenu(editor, 1, 0)!;
		const settings = editor.state.facet(editorSettingsFacet)!;
		// Changing any setting reconfigures the editor, which rebuilds the table widget.
		editor.dispatch({ effects: setEditorSettingsEffect.of({ ...settings, markdownMarkEnabled: !settings.markdownMarkEnabled }) });
		expect(menu.isConnected).toBe(false);
		expect(cellEditor(editor)!.hasFocus).toBe(true);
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

	test('keyboard navigation should focus, highlight, and activate items without affecting the cell', async () => {
		const editor = await createEditor(simpleTable);
		const nested = openCellByClick(editor, 1, 0)!;
		nested.dispatch({ selection: { anchor: 1 } });

		const menu = openContextMenu(editor, 1, 0)!;
		expect(menu.getAttribute('aria-label')).toBe('Table actions');
		expect(document.activeElement).toBe(menu);
		const items = [...menu.querySelectorAll<HTMLElement>('.cm-tw-ctx-item')];

		pressFocused('ArrowDown');
		expect(document.activeElement).toBe(items[0]);

		// Keys that the menu doesn't use are blocked and leave it open.
		expect(pressFocused('a').defaultPrevented).toBe(true);
		expect(document.activeElement).toBe(items[0]);

		// Wraps to last item ("Delete column"), highlighting column 0.
		pressFocused('ArrowUp');
		expect(document.activeElement).toBe(items[items.length - 1]);
		expect(items[items.length - 1].classList.contains('-active')).toBe(true);
		expect(cellElement(editor, 0, 0).classList.contains('cm-tw-hl')).toBe(true);
		expect(cellElement(editor, 1, 0).classList.contains('cm-tw-hl')).toBe(true);

		const before = editor.state.doc.toString();
		pressFocused('Escape');
		expect(editor.dom.querySelector('.cm-tw-ctx')).toBeNull();
		expect(editor.dom.querySelector('.cm-tw-hl')).toBeNull();
		expect(editor.state.doc.toString()).toBe(before);
		expect(nested.hasFocus).toBe(true);
		expect(nested.state.selection.main.head).toBe(1);

		openContextMenu(editor, 1, 0);
		pressFocused('ArrowDown');
		pressFocused('Enter');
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
		expect(nested.hasFocus).toBe(true);
	});

	test('should highlight on hover while keeping focus in the cell editor on touch devices', async () => {
		const editor = await createEditor(simpleTable);
		const nested = openCellByClick(editor, 1, 0)!;
		withTouchDevice(() => {
			const menu = openContextMenu(editor, 1, 1)!;
			// "Delete column"
			const item = [...menu.querySelectorAll('.cm-tw-ctx-item')].pop()!;
			item.dispatchEvent(new MouseEvent('mouseenter'));
			expect(cellElement(editor, 0, 1).classList.contains('cm-tw-hl')).toBe(true);
			item.dispatchEvent(new MouseEvent('mouseleave'));
			expect(editor.dom.querySelector('.cm-tw-hl')).toBeNull();
			expect(nested.hasFocus).toBe(true);
		});
	});

	test.each([
		{ label: 'activate an item reached with the arrow keys', hover: false, navigate: true, expectedLines: 4, expectedCell: '' },
		{ label: 'activate a hovered item', hover: true, navigate: false, expectedLines: 4, expectedCell: '' },
		{ label: 'reach the cell when no item is active', hover: false, navigate: false, expectedLines: 3, expectedCell: '\nx' },
		{ label: 'reach the cell with Shift held over a hovered item', hover: true, navigate: false, shiftKey: true, expectedLines: 3, expectedCell: '\nx' },
	])('pressing Enter on a touch device should $label', async ({ hover, navigate, shiftKey, expectedLines, expectedCell }) => {
		const editor = await createEditor(simpleTable);
		openCellByClick(editor, 1, 0)!.dispatch({ selection: { anchor: 0 } });
		withTouchDevice(() => {
			const menu = openContextMenu(editor, 1, 0)!;
			// "Insert row above"
			const firstItem = menu.querySelector('.cm-tw-ctx-item')!;
			if (hover) firstItem.dispatchEvent(new MouseEvent('mouseenter'));
			if (navigate) {
				pressFocused('ArrowDown');
				expect(document.activeElement).toBe(firstItem);
			}
			pressFocused('Enter', { shiftKey });
			expect(menu.isConnected).toBe(false);
			expect(editor.state.doc.lines).toBe(expectedLines);
			expect(cellEditor(editor)!.state.doc.toString()).toBe(expectedCell);
			expect(cellEditor(editor)!.hasFocus).toBe(true);
		});
	});

	test.each([
		{ modifier: 'ctrlKey', key: 'Home' },
		{ modifier: 'metaKey', key: 'End' },
		{ modifier: 'altKey', key: 'ArrowDown' },
		{ modifier: 'shiftKey', key: 'Home' },
	])('on a touch device, $modifier with $key should leave focus in the cell', async ({ modifier, key }) => {
		const editor = await createEditor(simpleTable);
		const nested = openCellByClick(editor, 1, 0)!;
		withTouchDevice(() => {
			const menu = openContextMenu(editor, 1, 0)!;
			pressFocused(key, { [modifier]: true });
			expect(nested.hasFocus).toBe(true);
			pressFocused('ArrowDown');
			expect(document.activeElement).toBe(menu.querySelector('.cm-tw-ctx-item'));
		});
	});

	test('closing should not take focus back from another element', async () => {
		const editor = await createEditor(simpleTable);
		openCellByClick(editor, 1, 0);
		openContextMenu(editor, 1, 0);
		const input = document.createElement('input');
		document.body.appendChild(input);
		try {
			focus('tableContextMenu.test', input);
			expect(editor.dom.querySelector('.cm-tw-ctx')).toBeNull();
			expect(document.activeElement).toBe(input);
		} finally {
			input.remove();
		}
	});

	test('opening Find on a touch device should close the menu and not intercept its keys', async () => {
		const editor = await createEditor(simpleTable, { extensions: [search()] });
		openCellByClick(editor, 1, 0);
		withTouchDevice(() => {
			openContextMenu(editor, 1, 0);
			const searchInput = openFind(editor);
			expect(editor.dom.querySelector('.cm-tw-ctx')).toBeNull();
			expect(document.activeElement).toBe(searchInput);
			expect(pressFocused('Home').defaultPrevented).toBe(false);
			expect(document.activeElement).toBe(searchInput);
		});
	});

	test('on a touch device, opening the menu should only keep focus when it is in the editor', async () => {
		const editor = await createEditor(simpleTable, { extensions: [search()] });
		const searchInput = openFind(editor);
		expect(document.activeElement).toBe(searchInput);
		withTouchDevice(() => {
			const menu = openContextMenu(editor, 1, 0)!;
			expect(document.activeElement).toBe(menu);
		});
	});

	test('a long press on an inactive cell should keep the menu open when Android refocuses the root editor', async () => {
		const editor = await createEditor(`before\n\n${simpleTable}`);
		focus('tableContextMenu.test', editor);
		withTouchDevice(() => {
			const menu = openContextMenu(editor, 1, 1)!;
			blur('tableContextMenu.test', editor.contentDOM);
			focus('tableContextMenu.test', editor);
			expect(document.activeElement).toBe(editor.contentDOM);
			expect(menu.isConnected).toBe(true);
		});
	});

	test('on a touch device, keyboard navigation should still work when focus is in the root editor', async () => {
		const editor = await createEditor(`before\n\n${simpleTable}`);
		focus('tableContextMenu.test', editor);
		withTouchDevice(() => {
			const menu = openContextMenu(editor, 1, 0)!;
			expect(document.activeElement).toBe(editor.contentDOM);
			pressFocused('ArrowDown');
			expect(document.activeElement).toBe(menu.querySelector('.cm-tw-ctx-item'));
			pressFocused('Escape');
			expect(editor.dom.querySelector('.cm-tw-ctx')).toBeNull();
		});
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

	test('should clamp an oversized menu within the viewport', async () => {
		const editor = await createEditor(simpleTable);
		const origGetBoundingClientRect = HTMLElement.prototype.getBoundingClientRect;
		const spy = jest.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function(this: HTMLElement) {
			if (this.classList.contains('cm-tw-ctx')) {
				return new DOMRect(100, 100, window.innerWidth + 50, window.innerHeight + 50);
			}
			return origGetBoundingClientRect.call(this);
		});
		try {
			const menu = openContextMenu(editor, 1, 0)!;
			expect(menu.style.maxHeight).toBe(`${window.innerHeight - 8}px`);
			expect(menu.style.left).toBe('4px');
			expect(menu.style.top).toBe('4px');
		} finally {
			spy.mockRestore();
		}
	});

	test('should stay open when scrolled internally and close when scrolled outside', async () => {
		const editor = await createEditor(simpleTable);
		const menu = openContextMenu(editor, 1, 0)!;

		menu.dispatchEvent(new Event('scroll'));
		expect(menu.isConnected).toBe(true);

		editor.scrollDOM.dispatchEvent(new Event('scroll'));
		expect(menu.isConnected).toBe(false);

		const secondMenu = openContextMenu(editor, 1, 0)!;
		window.dispatchEvent(new Event('scroll'));
		expect(secondMenu.isConnected).toBe(false);
	});
});
