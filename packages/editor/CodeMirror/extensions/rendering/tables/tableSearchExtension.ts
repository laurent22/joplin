import { getSearchQuery, searchPanelOpen } from '@codemirror/search';
import { EditorState, Prec, StateField, Transaction } from '@codemirror/state';
import { EditorView, ViewPlugin, ViewUpdate } from '@codemirror/view';
import { cellAtPosition, TableSource, TextRange } from '../../../utils/markdown/tableUtils';
import { createCellCursor } from './activeCellState';
import { cellEditorPlugin } from './cellEditor';
import { getTables } from './tableIndex';
import { renderedMatchRanges } from './renderInlineMarkdown';
import { cellTextClass, findTableCell, tableContainerClass, tableContainers, tableSourceForContainer } from './tableDom';

const currentMatchClass = 'cm-tw-match-current';
// Find moves the selection to the next match both when navigating and after replacing one.
const isSearchNavigation = (tr: Transaction) => tr.isUserEvent('select.search') || tr.isUserEvent('input.replace');

const highlightName = 'joplin-table-search';
const fallbackClass = 'cm-tw-match-background';

const tableIntersecting = (state: EditorState, range: TextRange) =>
	getTables(state).find(table => range.from < table.to && range.to > table.from) ?? null;

// Track selections made by Find without running the search again.
const selectionIsMatch = StateField.define<boolean>({
	create: () => false,
	update(previous, tr) {
		const { main, ranges } = tr.newSelection;
		// Replacing only sets a selection when there's another match.
		if (tr.selection && isSearchNavigation(tr)) return ranges.length === 1 && !main.empty;
		if (!previous || tr.docChanged || !tr.newSelection.eq(tr.startState.selection)) return false;
		return getSearchQuery(tr.state).eq(getSearchQuery(tr.startState));
	},
});

// Matches that cross a cell's edge aren't highlighted. The current one is still outlined.
const collectMatches = (view: EditorView, activeCell: HTMLElement | null) => {
	const matches = new Map<HTMLElement, TextRange[]>();
	const query = getSearchQuery(view.state);
	if (!query.valid) return matches;
	for (const container of tableContainers(view)) {
		const table = tableSourceForContainer(view, container);
		const rows = container.querySelector('table')?.rows;
		if (!table || !rows) continue;
		// Scanning the whole note would slow down typing and scrolling in long notes.
		const cursor = query.getCursor(view.state, table.from, table.to);
		const cellContaining = createCellCursor(table);
		for (let result = cursor.next(); !result.done; result = cursor.next()) {
			const match = result.value;
			// Empty matches have no visible text to highlight.
			if (match.from === match.to) continue;
			const hit = cellContaining(match);
			if (!hit) continue;
			const cell = rows[hit.row]?.cells[hit.column];
			if (!cell || cell === activeCell) continue;
			let hits = matches.get(cell);
			if (!hits) {
				hits = [];
				matches.set(cell, hits);
			}
			hits.push({ from: match.from - hit.from, to: match.to - hit.from });
		}
	}
	return matches;
};

class MatchHighlights {
	private marked: HTMLElement[] = [];
	private ranges: Range[] = [];
	private outlined: HTMLElement | null = null;
	private lastCell: HTMLElement | null = null;
	private domChanged = true;

	public constructor(private view: EditorView) {}

	public docViewUpdate() {
		this.domChanged = true;
	}

	public refresh(update: ViewUpdate) {
		const { startState, state, view, transactions } = update;
		const cell = view.plugin(cellEditorPlugin)?.mountedCell ?? null;
		const open = searchPanelOpen(state);
		const wasOpen = searchPanelOpen(startState);
		const domChanged = this.domChanged;
		const cellChanged = cell !== this.lastCell;
		this.domChanged = false;
		this.lastCell = cell;
		if (open || wasOpen) {
			const queryChanged = !getSearchQuery(startState).eq(getSearchQuery(state));
			if (domChanged || cellChanged || queryChanged || open !== wasOpen) {
				this.clear();
				if (open) this.showMatches(cell);
			}
		}

		const { main } = state.selection;
		const table = state.field(selectionIsMatch) ? tableIntersecting(state, main) : null;
		const matchCell = table && (cell ?? this.cellForMatch(table, main));
		const outlined = open ? matchCell : null;
		if (outlined !== this.outlined) {
			this.outlined?.classList.remove(currentMatchClass);
			this.outlined = outlined;
			outlined?.classList.add(currentMatchClass);
		}

		const navigated = transactions.some(isSearchNavigation);
		const newlyRendered = !!table && !update.docChanged
			&& getTables(startState) !== getTables(state)
			&& !tableIntersecting(startState, main);
		// Find keeps focus, so the cell editor may not scroll itself into view.
		if (matchCell && (navigated || newlyRendered)) {
			matchCell.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
		}
	}

	private showMatches(activeCell: HTMLElement | null) {
		const win = this.view.dom.ownerDocument.defaultView;
		const registry = win?.CSS?.highlights;
		const Highlight = registry && win?.Highlight;
		let highlight = registry?.get(highlightName);
		for (const [cell, hits] of collectMatches(this.view, activeCell)) {
			const text = Highlight ? cell.querySelector<HTMLElement>(`.${cellTextClass}`) : null;
			if (!text) {
				this.tint([cell]);
				continue;
			}
			const { ranges, hiddenIn } = renderedMatchRanges(text, hits);
			this.tint([...hiddenIn].map(element => element === text ? cell : element));
			if (!ranges.length) continue;
			if (!highlight) {
				highlight = new Highlight();
				registry.set(highlightName, highlight);
			}
			for (const range of ranges) {
				highlight.add(range);
				this.ranges.push(range);
			}
		}
	}

	private tint(elements: HTMLElement[]) {
		for (const element of elements) {
			element.classList.add(fallbackClass);
			this.marked.push(element);
		}
	}

	private clear() {
		for (const element of this.marked) element.classList.remove(fallbackClass);
		this.marked = [];
		if (!this.ranges.length) return;
		// The registry is shared by every editor in this document.
		const registry = this.view.dom.ownerDocument.defaultView?.CSS?.highlights;
		const highlight = registry?.get(highlightName);
		if (highlight) {
			for (const range of this.ranges) highlight.delete(range);
			if (!highlight.size) registry?.delete(highlightName);
		}
		this.ranges = [];
	}

	private cellForMatch(table: TableSource, range: TextRange) {
		const target = cellAtPosition(table, Math.max(range.from, table.from), 'header');
		return target ? findTableCell(this.view, table.from, target) : null;
	}

	public destroy() {
		this.clear();
		this.outlined?.classList.remove(currentMatchClass);
		this.outlined = null;
		this.lastCell = null;
	}
}

const matchHighlights = ViewPlugin.fromClass(MatchHighlights, {
	// Run after the cell editor has refreshed the departing cell's rendered Markdown.
	provide: plugin => Prec.lowest(EditorView.updateListener.of(update => update.view.plugin(plugin)?.refresh(update))),
});

// Matches @codemirror/search's built-in match colours.
const matchStyle = (theme: '&light' | '&dark', backgroundColor: string) => ({
	[`${theme} .${cellTextClass}::highlight(${highlightName}), ${theme} .${cellTextClass} *::highlight(${highlightName})`]: { backgroundColor },
	// Separate from `::highlight()` so browsers without the API don't drop the fallback rule.
	// Scoped under the table container to outrank `.cm-tw-h` in `tableTheme`.
	[`${theme} .${tableContainerClass} .${fallbackClass}`]: { backgroundColor },
	// Highlighted text already has a solid background, which would hide the match tint.
	[`${theme} .${tableContainerClass} .${fallbackClass}.cm-highlighted`]: { backgroundColor, color: 'inherit' },
});

const searchTheme = EditorView.baseTheme({
	...matchStyle('&light', '#ffff0054'),
	...matchStyle('&dark', '#00ffff8a'),
	[`& .${currentMatchClass}:not(:focus-within)`]: {
		outline: '2px solid var(--joplin-color3, #0078ff)',
		outlineOffset: '-2px',
	},
});

const tableSearchExtension = [
	searchTheme,
	selectionIsMatch,
	matchHighlights,
];

export default tableSearchExtension;
