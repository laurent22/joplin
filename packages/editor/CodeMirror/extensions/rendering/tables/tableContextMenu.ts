import { Prec } from '@codemirror/state';
import { EditorView, ViewPlugin, ViewUpdate } from '@codemirror/view';
import { focus } from '@joplin/lib/utils/focusHandler';
import { CellLocation, TableAction } from '../../../utils/markdown/tableUtils';
import { isTouchDevice, tableSourceForContainer } from './tableDom';
import { applyStructuralEdit } from './tableEditing';

const menuClass = 'cm-tw-ctx';
const highlightClass = 'cm-tw-hl';
const activeItemClass = '-active';
const navigationKeys = ['ArrowDown', 'ArrowUp', 'Home', 'End', 'Escape'];

type HighlightAxis = 'row' | 'column';

interface MenuItem {
	icon: string;
	label: string;
	action: ()=> void;
	highlight: HighlightAxis | null;
	danger: boolean;
}

interface OpenMenu {
	menu: HTMLElement;
	container: HTMLElement;
	removeListeners: ()=> void;
}

interface MenuEntry {
	item: MenuItem;
	element: HTMLElement;
}

const clearHighlight = (container: HTMLElement) => {
	for (const el of container.querySelectorAll(`.${highlightClass}`)) {
		el.classList.remove(highlightClass);
	}
};

const highlight = (container: HTMLElement, location: CellLocation, axis: HighlightAxis | null) => {
	if (!axis) return;
	const selector = axis === 'row' ? `[data-row="${location.row}"]` : `[data-col="${location.column}"]`;
	for (const cell of container.querySelectorAll(selector)) {
		cell.classList.add(highlightClass);
	}
};

const createItemElement = (doc: Document, item: MenuItem) => {
	const div = doc.createElement('div');
	div.classList.add('cm-tw-ctx-item');
	div.setAttribute('role', 'menuitem');
	div.tabIndex = -1;
	if (item.danger) div.classList.add('cm-tw-ctx-danger');
	const icon = doc.createElement('span');
	icon.classList.add('cm-tw-ctx-icon');
	icon.setAttribute('aria-hidden', 'true');
	icon.textContent = item.icon;
	div.append(icon, item.label);
	return div;
};

const menuGroups = (view: EditorView, container: HTMLElement, { row: r, column: c }: CellLocation) => {
	// Dimensions come from the current source, not the snapshot the widget was built from.
	const current = tableSourceForContainer(view, container);
	if (!current) return null;

	// Localised via the CodeMirror phrase table. Each string below must
	// also exist as a _() entry in the host's localisation table (desktop:
	// gui/NoteEditor/NoteBody/CodeMirror/v6/utils/localisation.ts).
	const _ = (text: string) => view.state.phrase(text);
	const cols = current.columnCount;
	const bodyRows = current.rows.length - 1;

	const edit = (action: TableAction) => () => applyStructuralEdit(view, container, { row: r, column: c }, action);

	const insertGroup: MenuItem[] = [];
	if (r > 0) insertGroup.push({ icon: '⤒', label: _('Insert row above'), action: edit('insertRowAbove'), highlight: null, danger: false });
	insertGroup.push(
		{ icon: '⤓', label: _('Insert row below'), action: edit('insertRowBelow'), highlight: null, danger: false },
		{ icon: '⇤', label: _('Insert column left'), action: edit('insertColumnLeft'), highlight: null, danger: false },
		{ icon: '⇥', label: _('Insert column right'), action: edit('insertColumnRight'), highlight: null, danger: false },
	);

	const moveGroup: MenuItem[] = [];
	if (r > 1) moveGroup.push({ icon: '↑', label: _('Move row up'), action: edit('moveRowUp'), highlight: 'row', danger: false });
	if (r > 0 && r < bodyRows) moveGroup.push({ icon: '↓', label: _('Move row down'), action: edit('moveRowDown'), highlight: 'row', danger: false });
	if (c > 0) moveGroup.push({ icon: '←', label: _('Move column left'), action: edit('moveColumnLeft'), highlight: 'column', danger: false });
	if (c < cols - 1) moveGroup.push({ icon: '→', label: _('Move column right'), action: edit('moveColumnRight'), highlight: 'column', danger: false });

	const deleteGroup: MenuItem[] = [
		{
			icon: '✕',
			label: _('Delete row'),
			danger: true,
			action: edit('deleteRow'),
			highlight: 'row',
		},
		{
			icon: '✕',
			label: _('Delete column'),
			danger: true,
			action: edit('deleteColumn'),
			highlight: 'column',
		},
	];

	return [insertGroup, moveGroup, deleteGroup].filter(group => group.length);
};

class TableContextMenu {
	private current: OpenMenu | null = null;
	private restoreFocusAfterUpdate = false;

	public constructor(private view: EditorView) {}

	public update(update: ViewUpdate) {
		// Menu items capture row and column indices, which an edit can invalidate.
		if (update.docChanged || update.startState.readOnly !== update.state.readOnly) {
			this.closeDuringUpdate();
		}
	}

	public docViewUpdate() {
		// Rebuilding or unmounting the table widget removes the menu with it, but not its listeners.
		if (this.current && !this.current.menu.isConnected) this.closeDuringUpdate();
	}

	public afterUpdate() {
		if (!this.restoreFocusAfterUpdate) return;
		this.restoreFocusAfterUpdate = false;
		this.restoreFocus();
	}

	public destroy() {
		this.close();
	}

	public open(event: MouseEvent, container: HTMLElement, location: CellLocation) {
		event.preventDefault();
		this.dismiss();

		const groups = menuGroups(this.view, container, location);
		if (!groups) return;

		const doc = container.ownerDocument;
		const win = doc.defaultView!;
		const menu = doc.createElement('div');
		menu.classList.add(menuClass);
		menu.setAttribute('role', 'menu');
		menu.tabIndex = -1;
		menu.setAttribute('aria-label', this.view.state.phrase('Table actions'));
		menu.oncontextmenu = (event) => event.preventDefault();
		menu.onmousedown = (event) => {
			event.preventDefault();
			event.stopPropagation();
		};
		menu.style.left = `${event.clientX}px`;
		menu.style.top = `${event.clientY}px`;

		const entries: MenuEntry[] = [];
		// On touch devices, taking focus from the editor would hide the on-screen keyboard and let a long press select cell text.
		let keepEditorFocus = isTouchDevice(this.view) && this.view.contentDOM.contains(doc.activeElement);
		const focusElement = (element: HTMLElement) => {
			// Focusing must not scroll, since scrolling outside the menu closes it.
			if (!keepEditorFocus) focus('tableContextMenu', element, { preventScroll: true });
		};
		// Tracked separately from DOM focus, which can stay in the editor on touch devices.
		let activeEntry: MenuEntry | null = null;
		const setActiveEntry = (entry: MenuEntry | null) => {
			activeEntry?.element.classList.remove(activeItemClass);
			clearHighlight(container);
			activeEntry = entry;
			if (entry) {
				entry.element.classList.add(activeItemClass);
				highlight(container, location, entry.item.highlight);
			}
			focusElement(entry?.element ?? menu);
		};
		const activate = ({ item }: MenuEntry) => {
			this.dismiss();
			item.action();
		};

		// The menu is modal, so keys it doesn't use are ignored instead of reaching the editor.
		const onMenuKeyDown = (event: KeyboardEvent) => {
			event.preventDefault();
			event.stopPropagation();
			const last = entries.length - 1;
			const activeIndex = entries.indexOf(activeEntry);
			if (event.key === 'ArrowDown') setActiveEntry(entries[activeIndex >= last ? 0 : activeIndex + 1]);
			else if (event.key === 'ArrowUp') setActiveEntry(entries[activeIndex <= 0 ? last : activeIndex - 1]);
			else if (event.key === 'Home') setActiveEntry(entries[0]);
			else if (event.key === 'End') setActiveEntry(entries[last]);
			else if ((event.key === 'Enter' || event.key === ' ') && activeEntry) activate(activeEntry);
			else if (event.key === 'Escape') this.dismiss();
			// Not done in setActiveEntry, since hovering would then move the menu under the pointer.
			if (menu.isConnected) activeEntry?.element.scrollIntoView({ block: 'nearest' });
		};
		menu.onkeydown = onMenuKeyDown;

		// Touch devices can have a hardware keyboard. The first key meant for the menu moves focus to it from the editor.
		const onEditorKeyDown = (event: KeyboardEvent) => {
			if (!keepEditorFocus || event.isComposing) return;
			if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
			const activatesItem = activeEntry && ['Enter', ' '].includes(event.key);
			if (!activatesItem && !navigationKeys.includes(event.key)) return;
			keepEditorFocus = false;
			onMenuKeyDown(event);
		};

		const onDismiss = () => this.dismiss();
		const onOutsideInteraction = (event: Event) => {
			// Android can blur and refocus the root editor between contextmenu and touchend.
			if (keepEditorFocus && event.type === 'focusin' && event.target === this.view.contentDOM) return;
			if (!(event.target instanceof win.Node && menu.contains(event.target))) this.dismiss();
		};

		for (const [groupIndex, group] of groups.entries()) {
			if (groupIndex > 0) {
				const divider = doc.createElement('div');
				divider.classList.add('cm-tw-ctx-divider');
				divider.setAttribute('role', 'separator');
				menu.appendChild(divider);
			}
			for (const item of group) {
				const element = createItemElement(doc, item);
				const entry = { item, element };
				element.onmouseenter = () => setActiveEntry(entry);
				element.onmouseleave = () => setActiveEntry(null);
				element.onclick = (event) => {
					event.stopPropagation();
					activate(entry);
				};
				entries.push(entry);
				menu.appendChild(element);
			}
		}

		const margin = 4;
		menu.style.maxHeight = `${Math.max(0, win.innerHeight - margin * 2)}px`;
		container.appendChild(menu);
		const menuRect = menu.getBoundingClientRect();
		if (menuRect.right > win.innerWidth - margin) {
			menu.style.left = `${Math.max(margin, win.innerWidth - menuRect.width - margin)}px`;
		}
		if (menuRect.bottom > win.innerHeight - margin) {
			menu.style.top = `${Math.max(margin, win.innerHeight - menuRect.height - margin)}px`;
		}
		focusElement(menu);

		win.addEventListener('keydown', onEditorKeyDown, true);
		win.addEventListener('blur', onDismiss);
		doc.addEventListener('focusin', onOutsideInteraction, true);
		// Captured because the cell editor and "+" buttons stop mousedown propagation.
		doc.addEventListener('mousedown', onOutsideInteraction, true);
		// Capture catches scrolling in any parent, while ignoring internal menu scrolling.
		win.addEventListener('scroll', onOutsideInteraction, true);
		this.current = {
			menu,
			container,
			removeListeners: () => {
				win.removeEventListener('keydown', onEditorKeyDown, true);
				win.removeEventListener('blur', onDismiss);
				doc.removeEventListener('focusin', onOutsideInteraction, true);
				doc.removeEventListener('mousedown', onOutsideInteraction, true);
				win.removeEventListener('scroll', onOutsideInteraction, true);
			},
		};
	}

	private close() {
		const current = this.current;
		if (!current) return false;
		this.current = null;
		current.removeListeners();
		clearHighlight(current.container);
		current.menu.remove();
		return true;
	}

	private dismiss() {
		if (this.close()) this.restoreFocus();
	}

	// Focusing a cell can dispatch, which CodeMirror rejects until the update is done.
	private closeDuringUpdate() {
		if (this.close()) this.restoreFocusAfterUpdate = true;
	}

	private restoreFocus() {
		// Removing the focused menu moves focus to the body. Otherwise, something else has taken focus.
		const doc = this.view.dom.ownerDocument;
		if (doc.activeElement === doc.body) focus('tableContextMenu', this.view);
	}
}

const menuTheme = EditorView.theme({
	[`& .${highlightClass}`]: {
		backgroundColor: 'var(--joplin-selected-color, rgba(0,120,255,0.12)) !important',
	},
	[`& .${menuClass}`]: {
		position: 'fixed',
		backgroundColor: 'var(--joplin-background-color, #fff)',
		border: '1px solid var(--joplin-divider-color, #ccc)',
		borderRadius: '6px',
		boxShadow: '0 4px 16px rgba(0,0,0,0.18)',
		zIndex: '100',
		minWidth: '190px',
		padding: '4px 0',
		boxSizing: 'border-box',
		overflowY: 'auto',
		overscrollBehavior: 'contain',
		outline: 'none',
		fontSize: '13px',
		'& .cm-tw-ctx-item': {
			display: 'flex',
			alignItems: 'center',
			gap: '10px',
			padding: '6px 14px',
			cursor: 'pointer',
			whiteSpace: 'nowrap',
			color: 'var(--joplin-color, #222)',
			'&:focus': {
				outline: 'none',
			},
			[`&.${activeItemClass}`]: {
				backgroundColor: 'var(--joplin-background-color-hover3, #f0f0f0)',
			},
		},
		'& .cm-tw-ctx-icon': {
			flex: '0 0 auto',
			width: '16px',
			textAlign: 'center',
			fontSize: '14px',
			lineHeight: '1',
			opacity: '0.75',
		},
		'& .cm-tw-ctx-danger': {
			color: 'var(--joplin-destructive-color, #d3392c)',
		},
		'& .cm-tw-ctx-divider': {
			height: '1px',
			margin: '4px 0',
			backgroundColor: 'var(--joplin-divider-color, #ddd)',
		},
	},
});

const tableContextMenu = ViewPlugin.fromClass(TableContextMenu, {
	provide: plugin => [
		menuTheme,
		// Runs after the cell editor's own listener, so that focus returns to a remounted cell.
		Prec.lowest(EditorView.updateListener.of(update => update.view.plugin(plugin)?.afterUpdate())),
	],
});

export default tableContextMenu;
