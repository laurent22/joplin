import { EditorView, ViewPlugin, ViewUpdate } from '@codemirror/view';
import { CellLocation, TableAction } from '../../../utils/markdown/tableUtils';
import { tableSourceForContainer } from './tableDom';
import { applyStructuralEdit } from './tableEditing';

const menuClass = 'cm-tw-ctx';
const highlightClass = 'cm-tw-hl';
const activeItemClass = 'cm-tw-ctx-active';
const modifierKeys = new Set(['Shift', 'Control', 'Alt', 'AltGraph', 'Meta']);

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
	close: ()=> void;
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

	public constructor(private view: EditorView) {}

	public update(update: ViewUpdate) {
		// Menu items capture row and column indices, which an edit can invalidate.
		if (update.docChanged || update.startState.readOnly !== update.state.readOnly) {
			this.close();
		}
	}

	public docViewUpdate() {
		// Rebuilding or unmounting the table widget removes the menu with it, but not its listeners.
		if (this.current && !this.current.menu.isConnected) this.close();
	}

	public destroy() {
		this.close();
	}

	public open(event: MouseEvent, container: HTMLElement, location: CellLocation) {
		event.preventDefault();
		this.close();

		const groups = menuGroups(this.view, container, location);
		if (!groups) return;

		const doc = container.ownerDocument;
		const win = doc.defaultView!;
		const menu = doc.createElement('div');
		menu.classList.add(menuClass);
		menu.setAttribute('role', 'menu');
		menu.setAttribute('aria-label', this.view.state.phrase('Table actions'));
		menu.oncontextmenu = (event) => event.preventDefault();
		menu.onmousedown = (event) => {
			event.preventDefault();
			event.stopPropagation();
		};
		menu.style.left = `${event.clientX}px`;
		menu.style.top = `${event.clientY}px`;

		const entries: MenuEntry[] = [];
		// Mouse hover and arrow keys share one active item.
		let activeIndex = -1;
		const setActive = (index: number) => {
			entries[activeIndex]?.element.classList.remove(activeItemClass);
			activeIndex = index;
			clearHighlight(container);
			if (index < 0) return;
			entries[index].element.classList.add(activeItemClass);
			highlight(container, location, entries[index].item.highlight);
		};
		const activate = (index: number) => {
			close();
			entries[index].item.action();
		};

		// The cell editor keeps focus, so menu keys are captured on the window before it sees them.
		// Other keys close the menu and keep their usual effect, such as typing in the cell.
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.isComposing || modifierKeys.has(event.key)) return;
			const last = entries.length - 1;
			let handled = true;
			if (event.key === 'ArrowDown') setActive(activeIndex >= last ? 0 : activeIndex + 1);
			else if (event.key === 'ArrowUp') setActive(activeIndex <= 0 ? last : activeIndex - 1);
			else if (event.key === 'Home') setActive(0);
			else if (event.key === 'End') setActive(last);
			else if ((event.key === 'Enter' || event.key === ' ') && activeIndex >= 0) activate(activeIndex);
			else if (event.key === 'Escape') close();
			// There are no submenus, but the arrows must not move the cell behind the menu.
			else handled = event.key === 'ArrowLeft' || event.key === 'ArrowRight';

			if (handled) {
				event.preventDefault();
				event.stopPropagation();
			} else {
				close();
			}
		};
		// Captured because the cell editor and "+" buttons stop mousedown propagation.
		const onMouseDown = (event: MouseEvent) => {
			if (!menu.contains(event.target as Node)) close();
		};
		const close = () => {
			if (this.current?.menu !== menu) return;
			this.current = null;
			clearHighlight(container);
			menu.remove();
			doc.removeEventListener('mousedown', onMouseDown, true);
			win.removeEventListener('scroll', close, true);
			win.removeEventListener('keydown', onKeyDown, true);
			win.removeEventListener('blur', close);
		};
		this.current = { menu, close };

		for (const [groupIndex, group] of groups.entries()) {
			if (groupIndex > 0) {
				const divider = doc.createElement('div');
				divider.classList.add('cm-tw-ctx-divider');
				divider.setAttribute('role', 'separator');
				menu.appendChild(divider);
			}
			for (const item of group) {
				const index = entries.length;
				const element = createItemElement(doc, item);
				element.onmouseenter = () => setActive(index);
				element.onmouseleave = () => setActive(-1);
				element.onclick = (event) => {
					event.stopPropagation();
					activate(index);
				};
				entries.push({ item, element });
				menu.appendChild(element);
			}
		}

		container.appendChild(menu);
		const menuRect = menu.getBoundingClientRect();
		if (menuRect.right > win.innerWidth) menu.style.left = `${win.innerWidth - menuRect.width - 4}px`;
		if (menuRect.bottom > win.innerHeight) menu.style.top = `${win.innerHeight - menuRect.height - 4}px`;
		win.addEventListener('keydown', onKeyDown, true);
		win.addEventListener('blur', close);
		doc.addEventListener('mousedown', onMouseDown, true);
		// Capture catches scrolling in any parent, not just the window.
		win.addEventListener('scroll', close, true);
	}

	private close() {
		this.current?.close();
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
		fontSize: '13px',
		'& .cm-tw-ctx-item': {
			display: 'flex',
			alignItems: 'center',
			gap: '10px',
			padding: '6px 14px',
			cursor: 'pointer',
			whiteSpace: 'nowrap',
			color: 'var(--joplin-color, #222)',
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
	provide: () => menuTheme,
});

export default tableContextMenu;
