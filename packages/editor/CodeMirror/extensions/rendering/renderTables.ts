import { EditorView, keymap, ViewPlugin, WidgetType } from '@codemirror/view';
import { cellAtOffset, tableFromSource, TableSource } from '../../utils/markdown/tableUtils';
import { EditorSettings } from '../../../types';
import { RenderedContentContext } from './types';
import { editorSettingsFacet } from '../editorSettingsExtension';
import { activeCellField } from './tables/activeCellState';
import { applyStructuralEdit, exitTable, openCell } from './tables/tableEditing';
import tableTransactionFilters from './tables/tableTransactionFilters';
import tableHistoryExtension from './tables/tableHistoryExtension';
import tableSearchExtension from './tables/tableSearchExtension';
import { tableIndexField } from './tables/tableIndex';
import syncActiveCell from './tables/syncActiveCell';
import tableDecorationField from './tables/tableDecorationField';
import tableContextMenu from './tables/tableContextMenu';
import { activeCellClass, activeCellCoords, cellEditorPlugin } from './tables/cellEditor';
import { followLinkAt, isLinkClick, tableContextFacet } from './tables/tableLinks';
import { cellElementAt, cellTextClass, tableContainerClass, tableContainers, TableWidgetState, tableSourceForContainer } from './tables/tableDom';
import { enterTable, exitAtDocumentEdge } from './tables/cellNavigation';
import renderInlineMarkdown, { cellOffsetAtPoint } from './tables/renderInlineMarkdown';
import referenceLinkStateField from '../links/referenceLinksStateField';

const cellClass = 'cm-tw-c';
const headerCellClass = 'cm-tw-h';
const selectedTableClass = 'cm-tw-selected';

// Restores each rebuilt table's saved offset once its DOM is attached, before the
// active cell scrolls into view.
const tableScroll = ViewPlugin.fromClass(class {
	public rebuilt = new Map<TableWidgetState, HTMLElement>();

	public docViewUpdate() {
		for (const [state, container] of this.rebuilt) {
			if (state.scrollLeft) container.scrollLeft = state.scrollLeft;
		}
		this.rebuilt.clear();
	}
});

class TableWidget extends WidgetType {
	// Widgets that reuse a table DOM must also share its live state.
	private readonly widgetState: TableWidgetState;

	public constructor(
		private source: TableSource,
		private readOnly: boolean,
		private settings: EditorSettings | null,
		previous: WidgetType | undefined,
		private reuseActiveDOM: boolean,
	) {
		super();
		this.widgetState = previous instanceof TableWidget ? previous.widgetState : new TableWidgetState();
	}

	public eq(other: TableWidget) {
		// CodeMirror can recycle DOM between identical tables as they scroll in and out
		// of view. Its ResizeObserver must still write to this table's state.
		if (this.widgetState !== other.widgetState) return false;
		return this.source.text === other.source.text && this.readOnly === other.readOnly && this.settings === other.settings;
	}

	public updateDOM(dom: HTMLElement, _view: EditorView, previous: TableWidget) {
		return this.reuseActiveDOM && this.settings === previous.settings && this.widgetState === previous.widgetState && !!dom.querySelector(`.${activeCellClass}`);
	}

	public get estimatedHeight() {
		return this.widgetState.estimate;
	}

	public destroy(dom: HTMLElement) {
		this.widgetState.stopObserving(dom);
	}

	// CodeMirror passes a position relative to this widget. Prefer exact caret
	// coordinates, then use the rendered cell (e.g. after structural undo).
	public coordsAt(dom: HTMLElement, pos: number, side: number) {
		const caret = activeCellCoords(dom, pos, side);
		if (caret) return caret;

		// The Markdown delimiter has no DOM row. Use the corresponding header cell.
		const location = cellAtOffset(this.source, pos, 'header');
		if (!location) return null;
		return cellElementAt(dom, location)?.getBoundingClientRect() ?? null;
	}

	public toDOM(view: EditorView) {
		// Use the owning document/window instead of globals so that
		// the widget works correctly in separate Electron windows.
		const doc = view.dom.ownerDocument;

		const table = tableFromSource(this.source);
		const numCols = table.header.cells.length;
		const numBodyRows = table.body.length;

		const container = doc.createElement('div');
		container.classList.add(tableContainerClass);

		const tableEl = doc.createElement('table');

		const mkCell = (text: string, r: number, c: number, isHdr: boolean) => {
			const el = doc.createElement(isHdr ? 'th' : 'td');
			el.classList.add(cellClass);
			if (isHdr) el.classList.add(headerCellClass);
			el.dataset.row = String(r);
			el.dataset.col = String(c);

			// Shows rendered inline markdown. The active cell hides it behind the cell editor.
			const textDiv = doc.createElement('div');
			textDiv.classList.add(cellTextClass);
			textDiv.contentEditable = 'false';
			renderInlineMarkdown(textDiv, text, view.state);
			el.appendChild(textDiv);

			el.onmousedown = (e) => {
				if (e.button !== 0) return;
				const offset = cellOffsetAtPoint(textDiv, e.clientX, e.clientY);
				const source = tableSourceForContainer(view, container);
				const range = source?.rows[r]?.cells[c];
				if (isLinkClick(view, e) && range && offset !== undefined && followLinkAt(view, source.from + range.contentFrom + offset)) {
					e.preventDefault();
					return;
				}
				if (this.readOnly) return;
				e.preventDefault();
				if (source) openCell(view, source, { row: r, column: c }, offset);
			};
			if (!this.readOnly) {
				el.oncontextmenu = (e) => view.plugin(tableContextMenu)?.open(e, container, { row: r, column: c });
			}

			return el;
		};

		const mkAddBtn = (kind: 'ac' | 'ar', title: string, anchorCell: HTMLElement, onClick: ()=> void) => {
			const wrapper = doc.createElement('span');
			wrapper.contentEditable = 'false';
			wrapper.classList.add(`cm-tw-${kind}-wrap`);
			const btn = doc.createElement('button');
			btn.classList.add(`cm-tw-${kind}`);
			btn.textContent = '+';
			btn.title = title;
			btn.setAttribute('aria-label', title);
			btn.tabIndex = -1;
			btn.onmousedown = (e) => {
				if (e.button !== 0) return;
				e.preventDefault();
				e.stopPropagation();
			};
			btn.onclick = (e) => {
				e.stopPropagation();
				onClick();
			};
			wrapper.appendChild(btn);
			anchorCell.appendChild(wrapper);
		};

		const mkAddColBtn = (afterCol: number, anchorCell: HTMLElement) => {
			mkAddBtn('ac', view.state.phrase('Insert column right'), anchorCell, () => {
				applyStructuralEdit(view, container, { row: 0, column: afterCol }, 'insertColumnRight');
			});
		};

		const mkAddRowBtn = (afterRow: number, anchorCell: HTMLElement) => {
			mkAddBtn('ar', view.state.phrase('Insert row below'), anchorCell, () => {
				applyStructuralEdit(view, container, { row: afterRow, column: 0 }, 'insertRowBelow');
			});
		};

		const thead = doc.createElement('thead');
		const headerTr = doc.createElement('tr');
		for (let c = 0; c < numCols; c++) {
			const cell = mkCell(table.header.cells[c].content, 0, c, true);
			if (!this.readOnly) mkAddColBtn(c, cell);
			if (!this.readOnly && c === 0) mkAddRowBtn(0, cell);
			headerTr.appendChild(cell);
		}
		thead.appendChild(headerTr);
		tableEl.appendChild(thead);

		const tbody = doc.createElement('tbody');
		for (let r = 0; r < numBodyRows; r++) {
			const tr = doc.createElement('tr');
			for (let c = 0; c < numCols; c++) {
				const cell = mkCell(table.body[r].cells[c].content, r + 1, c, false);
				if (!this.readOnly && c === 0) mkAddRowBtn(r + 1, cell);
				tr.appendChild(cell);
			}
			tbody.appendChild(tr);
		}
		tableEl.appendChild(tbody);
		container.appendChild(tableEl);

		this.widgetState.observe(container);
		view.plugin(tableScroll)?.rebuilt.set(this.widgetState, container);

		container.addEventListener('mousedown', (e) => {
			// Keep scrollbar and right clicks from moving the root caret onto the widget.
			if (e.target === container || e.button === 2) e.preventDefault();
			if (e.button !== 0) return;
			if (e.target === container) {
				if (view.state.readOnly) return;
				// Use the vertical padding as a touch target, excluding the horizontal scrollbar.
				const rect = tableEl.getBoundingClientRect();
				const range = tableSourceForContainer(view, container);
				if (!range) return;
				if (range.from === 0 && e.clientY < rect.top) {
					exitTable(view, range, 'before');
				} else if (range.to === view.state.doc.length && e.clientY >= rect.bottom &&
					e.clientY < container.getBoundingClientRect().top + container.clientHeight) {
					exitTable(view, range, 'after');
				}
			}
		});

		return container;
	}

	// Mousemove reaches the root so modifierKeyCssExtension can track Ctrl/Cmd over the table.
	public ignoreEvent(event: Event) { return event.type !== 'mousemove'; }
}

const tableTheme = EditorView.theme({
	[`& .${tableContainerClass}`]: {
		position: 'relative',
		display: 'block',
		width: '100%',
		maxWidth: '100%',
		overflowX: 'auto',
		contain: 'inline-size',
		outline: 'none',
		padding: '18px 14px',
		boxSizing: 'border-box',
	},
	[`& .${tableContainerClass} table`]: {
		borderCollapse: 'collapse',
		tableLayout: 'auto',
	},
	// Selection halo when the document selection covers the whole table.
	[`& .${tableContainerClass}.${selectedTableClass}`]: {
		backgroundColor: 'var(--joplin-selected-color, rgba(0,120,255,0.18))',
		borderRadius: '4px',
	},
	[`& .${cellTextClass} a[href]`]: {
		textDecoration: 'underline',
	},
	[`&.-ctrl-or-cmd-pressed .${cellTextClass} a[href]`]: {
		cursor: 'pointer',
	},

	[`& .${cellClass}`]: {
		border: '1px solid var(--joplin-divider-color, #ddd)',
		padding: '6px 10px',
		// Narrow columns wrap down to this width, then the table scrolls horizontally instead.
		minWidth: '5em',
		// The root editor's line wrapping lets text break inside words, which would let columns collapse.
		wordBreak: 'normal',
		overflowWrap: 'normal',
		verticalAlign: 'top',
		lineHeight: '1.5',
		fontSize: 'inherit',
		fontFamily: 'inherit',
		position: 'relative',
	},
	// Keep empty cells clickable and preserve whitespace in rendered Markdown.
	// Matches the nested editor's lineWrapping white-space so text wraps the same when a cell opens.
	// minHeight must match the cell's lineHeight: the nested editor's empty line is one full line box.
	[`& .${cellTextClass}`]: {
		minHeight: '1.5em',
		cursor: 'text',
		whiteSpace: 'break-spaces',
	},
	[`& .${cellClass}:focus-within`]: {
		boxShadow: 'inset 0 0 0 2px var(--joplin-color3, #0078ff)',
	},
	[`& .${headerCellClass}`]: {
		fontWeight: 'bold',
		backgroundColor: 'var(--joplin-background-color3, #f0f0f0)',
	},

	['& .cm-tw-ac-wrap']: {
		position: 'absolute',
		top: '50%',
		right: '-12px',
		transform: 'translateY(-50%)',
		zIndex: '30',
		display: 'none',
	},
	['& .cm-tw-ar-wrap']: {
		position: 'absolute',
		bottom: '-12px',
		left: '50%',
		transform: 'translateX(-50%)',
		zIndex: '30',
		display: 'none',
	},
	// Show add buttons on hover for pointer devices, and on focus for touch devices so
	// tapping an unfocused cell cannot accidentally hit an invisible "+" button.
	'@media (hover: hover)': {
		[`.${cellClass}:hover > .cm-tw-ac-wrap`]: {
			display: 'block',
		},
		[`.${cellClass}:hover > .cm-tw-ar-wrap`]: {
			display: 'block',
		},
	},
	'@media (hover: none)': {
		[`.${cellClass}:focus-within > .cm-tw-ac-wrap`]: {
			display: 'block',
		},
		[`.${cellClass}:focus-within > .cm-tw-ar-wrap`]: {
			display: 'block',
		},
	},
	['& .cm-tw-ac, & .cm-tw-ar']: {
		width: '22px',
		height: '22px',
		lineHeight: '20px',
		fontSize: '16px',
		fontWeight: 'bold',
		border: '1px solid var(--joplin-divider-color, #ccc)',
		borderRadius: '50%',
		backgroundColor: 'var(--joplin-background-color, #fff)',
		color: 'var(--joplin-color3, #0078ff)',
		cursor: 'pointer',
		padding: '0',
		textAlign: 'center',
		'&:hover': {
			backgroundColor: 'var(--joplin-color3, #0078ff)',
			color: 'var(--joplin-background-color, #fff)',
			borderColor: 'var(--joplin-color3, #0078ff)',
		},
	},
});

const syncSelectionHighlight = (view: EditorView) => {
	const sel = view.state.selection.main;
	if (sel.empty) {
		for (const table of view.contentDOM.querySelectorAll(`.${selectedTableClass}`)) {
			table.classList.remove(selectedTableClass);
		}
		return;
	}

	for (const c of tableContainers(view)) {
		const range = tableSourceForContainer(view, c);
		if (!range) continue;
		const covered = sel.from <= range.from && sel.to >= range.to;
		c.classList.toggle(selectedTableClass, covered);
	}
};

// View plugin that tags table widget containers with a class when the
// document selection fully covers their range, so they visually pick up
// the selection halo (drag-select, Ctrl+A, etc.) like other text would.
// Runs after docView.update so posAtDOM and newly mounted widgets match view.state.
// docViewUpdate only fires on redraws, so selection-only updates need the listener.
const selectionHighlight = [
	ViewPlugin.fromClass(class {
		public constructor(view: EditorView) { syncSelectionHighlight(view); }
		public docViewUpdate(view: EditorView) { syncSelectionHighlight(view); }
	}),
	EditorView.updateListener.of(update => {
		if (update.selectionSet) syncSelectionHighlight(update.view);
	}),
];

// The root editor owns undo history. Layout changes join the cell edit's transaction so they
// undo together, and typing keeps the widget DOM and nested editor mounted to avoid breaking IME composition.
const renderTables = (context: RenderedContentContext) => {
	const decorations = tableDecorationField((source, state, previous, reuseActiveDOM) => new TableWidget(source, state.readOnly, state.facet(editorSettingsFacet), previous, reuseActiveDOM));
	return [
		tableTheme,
		activeCellField,
		tableIndexField,
		tableTransactionFilters,
		tableHistoryExtension,
		decorations,
		syncActiveCell,
		tableScroll,
		tableContextFacet.of(context),
		referenceLinkStateField,
		cellEditorPlugin,
		// After cellEditorPlugin, so that its update listener runs last.
		tableContextMenu,
		tableSearchExtension,
		selectionHighlight,
		EditorView.domEventHandlers({
			mousedown: (event, view) => exitAtDocumentEdge(view, event),
		}),
		keymap.of([
			{ key: 'ArrowLeft', run: view => enterTable(view, 'left') },
			{ key: 'ArrowRight', run: view => enterTable(view, 'right') },
			{ key: 'ArrowUp', run: view => enterTable(view, 'up') },
			{ key: 'ArrowDown', run: view => enterTable(view, 'down') },
		]),
	];
};

export default renderTables;
