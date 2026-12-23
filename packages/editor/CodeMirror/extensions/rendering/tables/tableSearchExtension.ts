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

// On mobile, the editor is as tall as the note and the window scrolls instead of scrollDOM.
const visibleBounds = (view: EditorView) => {
	const scrollerTop = view.scrollDOM.getBoundingClientRect().top;
	return {
		top: Math.max(scrollerTop, 0),
		bottom: Math.min(scrollerTop + view.scrollDOM.clientHeight, view.dom.ownerDocument.defaultView!.innerHeight),
		windowScrolled: scrollerTop < 0,
	};
};

// A scroll snapshot stores a pixel offset into the top block, which no longer matches once a table switches
// between widget and source. Table rows can be located in both.
const preserveTopLine = (view: EditorView) => {
	const { top, windowScrolled } = visibleBounds(view);
	const topBlock = view.lineBlockAtHeight(top - view.documentTop);
	const table = tableContaining(getTables(view.state), { from: topBlock.from, to: topBlock.from });
	for (const row of table?.rows ?? []) {
		const pos = table.from + row.cells[0].contentFrom;
		if (pos < topBlock.from) continue;
		const coords = view.coordsAtPos(pos);
		if (!coords || coords.bottom <= top) continue;
		// Rows and source lines differ in height, so keeping a partly hidden row's offset could skip a row on each toggle.
		return EditorView.scrollIntoView(pos, { y: 'start', yMargin: Math.max(coords.top - top, 0) });
	}
	if (!windowScrolled) return view.scrollSnapshot();
	// Snapshots only restore scrollDOM's position.
	const blockTop = view.coordsAtPos(topBlock.from)?.top ?? top;
	return EditorView.scrollIntoView(topBlock.from, { y: 'start', yMargin: blockTop - top });
};

// Keeps the cursor's line where it is on screen, or the top visible line if the cursor's line starts off screen.
const preserveScroll = (view: EditorView, cursor: number) => {
	// A rendered table is a single line block, so its start can be far from the cursor.
	const inTable = tableContaining(getTables(view.state), { from: cursor, to: cursor });
	const anchor = inTable ? cursor : view.lineBlockAt(cursor).from;
	// scrollIntoView positions the text, which can start lower than its line block. Using the block's top would
	// move the line slightly each time.
	const text = view.coordsAtPos(anchor);
	if (!text) return preserveTopLine(view);
	const { top, bottom } = visibleBounds(view);
	// CodeMirror limits yMargin to the editor's height, so it can't position a long wrapped line that starts far above.
	if (text.top < top || text.top >= bottom) return preserveTopLine(view);
	return EditorView.scrollIntoView(anchor, { y: 'start', yMargin: text.top - top });
};

// Switching between widgets and source changes table heights, which can move the cursor or a match out of view.
// CodeMirror's own scroll anchor is also lost if the document becomes too short for the scroll position.
const searchTableSync = () => {
	// Transaction extenders can't access the view. Create one instance per editor, since all users of an instance share this.
	let view: EditorView | null = null;
	return [
		ViewPlugin.define(editor => {
			view = editor;
			return { destroy: () => { view = null; } };
		}),
		EditorState.transactionExtender.of(tr => {
			const panelOpen = searchPanelOpen(tr.state);
			if (panelOpen === searchPanelOpen(tr.startState)) return null;
			if (!getTables(tr.state).length) return null;
			const selection = tr.newSelection.main;
			const closingOnMatch = !panelOpen && !selection.empty;
			if (closingOnMatch) return { effects: EditorView.scrollIntoView(selection) };
			// The view's layout only describes the document before the transaction.
			if (!view || view.state !== tr.startState || tr.docChanged) return null;
			return { effects: preserveScroll(view, selection.head) };
		}),
	];
};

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

const tableSearchExtension = () => [
	searchTheme,
	tableSearchState,
	searchTableSync(),
	matchOutlinePlugin,
];

export default tableSearchExtension;
