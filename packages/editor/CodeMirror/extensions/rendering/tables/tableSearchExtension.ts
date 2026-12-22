import { syntaxTree } from '@codemirror/language';
import { searchPanelOpen, setSearchQuery } from '@codemirror/search';
import { EditorState, MapMode, StateField, Transaction } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, ViewUpdate } from '@codemirror/view';
import { cellAtPosition, CellLocation, TableSource, TextRange } from '../../../utils/markdown/tableUtils';
import { closeCellEffect, getActiveCell } from './activeCellState';
import { tableSourceAt } from './tableIndex';
import { readTableSource, tableTreeReady } from './tableSource';
import { cellElementAt, findTableContainer } from './tableDom';

const sourceLineClass = 'cm-tw-source';
const currentMatchClass = 'cm-tw-match-current';
const sourceLine = Decoration.line({ class: sourceLineClass });

type TableSearchState =
	| { type: 'pending' }
	| { type: 'revealed'; table: TableSource }
	| { type: 'outlined'; tableFrom: number; target: CellLocation }
	| null;

const revealedTable = (search: TableSearchState) => search?.type === 'revealed' ? search.table : null;

export const getRevealedTable = (state: EditorState) => revealedTable(state.field(tableSearchState, false) ?? null);

// Opening Find with a selection seeds the query from the selected text.
const isSearchNavigation = (tr: Transaction) => tr.isUserEvent('select.search')
	|| tr.isUserEvent('input.replace')
	|| (!tr.newSelection.main.empty && !searchPanelOpen(tr.startState) && searchPanelOpen(tr.state))
	// Retry a pending match when Lezer advances without changing the selection.
	|| (tr.startState.field(tableSearchState, false)?.type === 'pending'
	&& !tr.docChanged && !tr.selection
	&& searchPanelOpen(tr.state) === searchPanelOpen(tr.startState)
	&& syntaxTree(tr.state) !== syntaxTree(tr.startState));

const overlapsRange = (selection: TextRange, range: TextRange) => selection.from === selection.to
	? selection.from >= range.from && selection.from <= range.to
	: selection.from < range.to && selection.to > range.from;

const mapRevealedTable = (previous: TableSource, tr: Transaction) => {
	const selection = tr.newSelection.main;
	for (const [fromAssoc, toAssoc] of [[1, -1], [-1, 1]] as const) {
		const from = tr.changes.mapPos(previous.from, fromAssoc, MapMode.TrackDel);
		const to = tr.changes.mapPos(previous.to, toAssoc, MapMode.TrackDel);
		if (from === null || to === null || !overlapsRange(selection, { from, to })) continue;
		const table = readTableSource(tr.state.doc, { from, to });
		if (table) return table;
	}
	return null;
};

const resolveSearchTable = (tr: Transaction, revealed: TableSource | null) => {
	const { state } = tr;
	const selection = tr.newSelection.main;
	const positions = [selection.from];
	if (selection.to > selection.from) positions.push(selection.to - 1);
	for (const pos of positions) {
		const table = tableSourceAt(state, pos);
		if (table && overlapsRange(selection, table)) return table;
	}
	// During replacement the old table may still be readable before Lezer catches up.
	if (tr.docChanged) return revealed && mapRevealedTable(revealed, tr);
	return positions.every(pos => tableTreeReady(state, pos)) ? null : 'pending';
};

const tableSearchState = StateField.define<TableSearchState>({
	create: () => null,
	update(previous, tr) {
		if (getActiveCell(tr.state)) return null;
		const panelOpen = searchPanelOpen(tr.state);
		const selection = tr.newSelection.main;
		const revealed = revealedTable(previous);
		const navigating = isSearchNavigation(tr);

		if (panelOpen && revealed && !tr.docChanged) {
			// Keep the source visible while editing the query or moving within the table.
			if (overlapsRange(selection, revealed)) return previous;
			if (!navigating) return null;
		} else if (!revealed && !navigating) {
			if (tr.selection || tr.docChanged || panelOpen !== searchPanelOpen(tr.startState)) return null;
			if (!panelOpen && tr.effects.some(e => e.is(setSearchQuery))) return null;
			return previous;
		}

		if (!panelOpen && (tr.newSelection.ranges.length !== 1 || selection.empty || tr.isUserEvent('input.replace'))) return null;
		const table = resolveSearchTable(tr, revealed);
		if (table === 'pending') return { type: 'pending' };
		if (!table) return null;
		if (panelOpen) return { type: 'revealed', table };

		const target = cellAtPosition(table, Math.max(selection.from, table.from), 'header');
		return target ? { type: 'outlined', tableFrom: table.from, target } : null;
	},
	provide: field => [
		EditorView.decorations.compute([field, 'doc'], state => {
			const table = revealedTable(state.field(field));
			if (!table) return Decoration.none;
			const lines = [];
			for (let pos = table.from; pos <= table.to; pos = state.doc.lineAt(pos).to + 1) {
				lines.push(sourceLine.range(pos));
			}
			return Decoration.set(lines);
		}),
	],
});

// Close the active cell when searching with the panel open so the table can be revealed,
// and scroll the match into view when closing a revealed table changes its height.
const searchTableSync = EditorState.transactionExtender.of(tr => {
	const closingRevealed = searchPanelOpen(tr.state) ? null : getRevealedTable(tr.startState);
	if (closingRevealed) return { effects: EditorView.scrollIntoView(tr.newSelection.main) };
	if (isSearchNavigation(tr) && searchPanelOpen(tr.state) && getActiveCell(tr.startState)) {
		return { effects: closeCellEffect.of(null) };
	}
	return null;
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
	[`& .cm-line.${sourceLineClass}`]: {
		// A long row must not increase the wrapping width of surrounding paragraphs.
		contain: 'inline-size',
		whiteSpace: 'pre',
		overflowWrap: 'normal',
		wordBreak: 'normal',
	},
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
