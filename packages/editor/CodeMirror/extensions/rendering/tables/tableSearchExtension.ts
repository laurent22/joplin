import { syntaxTree } from '@codemirror/language';
import { searchPanelOpen, setSearchQuery } from '@codemirror/search';
import { EditorState, StateField } from '@codemirror/state';
import { EditorView, ViewPlugin, ViewUpdate } from '@codemirror/view';
import { cellAtPosition, CellLocation } from '../../../utils/markdown/tableUtils';
import { getActiveCell } from './activeCellState';
import { getTables, tableContaining } from './tableIndex';
import { tableTreeReady } from './tableSource';
import { cellElementAt, findTableContainer } from './tableDom';

const currentMatchClass = 'cm-tw-match-current';

type TableSearchState =
	| { type: 'pending' }
	| { type: 'outlined'; tableFrom: number; target: CellLocation }
	| null;

const tableSearchState = StateField.define<TableSearchState>({
	create: () => null,
	update(previous, tr) {
		if (searchPanelOpen(tr.state) || getActiveCell(tr.state)) return null;

		const selection = tr.newSelection.main;
		if (tr.newSelection.ranges.length !== 1 || selection.empty) return null;

		const retry = previous?.type === 'pending' && !tr.docChanged && !tr.selection
			&& syntaxTree(tr.state) !== syntaxTree(tr.startState);
		if (!tr.isUserEvent('select.search') && !searchPanelOpen(tr.startState) && !retry) {
			if (tr.selection || tr.docChanged || tr.effects.some(e => e.is(setSearchQuery))) return null;
			return previous;
		}

		const table = getTables(tr.state).find(t => selection.from < t.to && selection.to > t.from);
		if (!table) return tableTreeReady(tr.state, selection.to - 1) ? null : { type: 'pending' };

		const target = cellAtPosition(table, Math.max(selection.from, table.from), 'header');
		return target ? { type: 'outlined', tableFrom: table.from, target } : null;
	},
});

// Switching between widgets and source changes table heights. CodeMirror anchors the block at the top of the
// viewport, which can move a cursor inside a tall table, or a match below one, out of view.
const searchTableSync = EditorState.transactionExtender.of(tr => {
	const panelOpen = searchPanelOpen(tr.state);
	if (panelOpen === searchPanelOpen(tr.startState)) return null;
	const selection = tr.newSelection.main;
	const tables = getTables(tr.state);
	const closingOnMatch = !panelOpen && !selection.empty && tables.length > 0;
	if (!closingOnMatch && !tableContaining(tables, selection)) return null;
	return { effects: EditorView.scrollIntoView(selection) };
});

// With the panel closed there is no source view. The nested editor handles
// editable matches. Outline the first cell for read-only or cross-cell matches.
const matchOutlinePlugin = ViewPlugin.fromClass(class {
	private cell: HTMLElement | null = null;

	public update(update: ViewUpdate) {
		if (update.startState.field(tableSearchState) !== update.state.field(tableSearchState)) this.clearCell();
		this.showMatch(update.view);
	}

	public docViewUpdate(view: EditorView) {
		this.showMatch(view);
	}

	private clearCell() {
		this.cell?.classList.remove(currentMatchClass);
		this.cell = null;
	}

	private showMatch(view: EditorView) {
		const search = view.state.field(tableSearchState);
		if (search?.type !== 'outlined' || this.cell?.isConnected) return;
		const { tableFrom, target } = search;
		const container = findTableContainer(view, tableFrom);
		const cell = container && cellElementAt(container, target);
		if (!cell) return;
		this.cell = cell;
		cell.classList.add(currentMatchClass);

		// CodeMirror handles vertical scrolling. Move only the table's own scroller.
		view.requestMeasure({
			key: this,
			read: () => {
				if (cell !== this.cell) return 0;
				const bounds = container.getBoundingClientRect();
				const rect = cell.getBoundingClientRect();
				const left = rect.left - bounds.left;
				const right = rect.right - bounds.right;
				if (left < 0 && right < 0) return Math.max(left, right);
				if (left > 0 && right > 0) return Math.min(left, right);
				return 0;
			},
			write: delta => {
				if (delta) container.scrollLeft += delta;
			},
		});
	}

	public destroy() {
		this.clearCell();
	}
});

const searchTheme = EditorView.theme({
	[`& .${currentMatchClass}`]: {
		outline: '2px solid var(--joplin-color3, #0078ff)',
		outlineOffset: '-2px',
	},
});

const tableSearchExtension = [
	searchTheme,
	tableSearchState,
	searchTableSync,
	matchOutlinePlugin,
];

export default tableSearchExtension;
