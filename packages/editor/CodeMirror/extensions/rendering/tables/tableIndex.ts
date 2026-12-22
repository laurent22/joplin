import { syntaxTree } from '@codemirror/language';
import { EditorState, StateField, Transaction } from '@codemirror/state';
import { TableSource, TextRange } from '../../../utils/markdown/tableUtils';
import { getActiveCell } from './activeCellState';
import { composingLineEnd, findTableRange, getTableRange, readTableSource, tableTreeReady } from './tableSource';

type ReadTable = (range: TextRange)=> TableSource | null;

const buildIndex = (state: EditorState, read: ReadTable) => {
	const tables: TableSource[] = [];
	// The mapped range remains available while the parser catches up.
	const session = getActiveCell(state);
	const active = session && read({ from: session.tableFrom, to: session.tableTo });
	if (active) tables.push(active);
	syntaxTree(state).iterate({
		enter: node => {
			// Nested tables aren't rendered (see getTableRange), so only top-level blocks are visited.
			if (node.name === 'Document') return true;
			if (node.name !== 'Table') return false;
			if (active && node.from <= active.to && node.to >= active.from) return false;
			const range = getTableRange(state, node.node);
			const source = range && read(range);
			if (source) tables.push(source);
			return false;
		},
	});
	return tables.sort((a, b) => a.from - b.from);
};

// An open cell keeps its table's mapped range, which can differ from the parsed one. Return to the
// parsed range on close, unless the parser is still behind: the table would briefly disappear.
const releasesTable = (tr: Transaction) => {
	const before = getActiveCell(tr.startState);
	return !!before && getActiveCell(tr.state)?.tableFrom !== before.tableFrom && tableTreeReady(tr.state, before.tableFrom);
};

// Every editable table that has been parsed so far, in document order. Unchanged tables keep their
// identity, and so does the array when no table changed.
export const tableIndexField = StateField.define<readonly TableSource[]>({
	create: state => buildIndex(state, range => readTableSource(state.doc, range)),
	update(previous, tr) {
		const treeChanged = syntaxTree(tr.state) !== syntaxTree(tr.startState);
		// The field is missing from the start state when table editing has just been enabled.
		const compositionChanged = tr.startState.field(composingLineEnd, false) !== tr.state.field(composingLineEnd);
		if (!tr.docChanged && !treeChanged && !compositionChanged && !releasesTable(tr)) return previous;

		const unchanged = new Map<number, TableSource>();
		for (const table of previous) {
			if (tr.changes.touchesRange(table.from, table.to)) continue;
			const from = tr.changes.mapPos(table.from);
			unchanged.set(from, from === table.from ? table : { ...table, from, to: from + table.text.length });
		}
		const tables = buildIndex(tr.state, range => {
			const table = unchanged.get(range.from);
			return table?.to === range.to ? table : readTableSource(tr.state.doc, range);
		});
		const same = tables.length === previous.length && tables.every((table, i) => table === previous[i]);
		return same ? previous : tables;
	},
	provide: () => composingLineEnd,
});

// Shared so that callers can compare the result by identity.
const noTables: readonly TableSource[] = [];

export const getTables = (state: EditorState) => state.field(tableIndexField, false) ?? noTables;

export const tableContaining = (tables: readonly TableSource[], { from, to }: TextRange) =>
	tables.find(table => table.from <= from && to <= table.to) ?? null;

export const tableAtBoundary = (tables: readonly TableSource[], pos: number, side: 'from' | 'to') =>
	tables.find(table => table[side] === pos);

export const getActiveTable = (state: EditorState) => {
	const session = getActiveCell(state);
	if (!session) return null;
	const table = getTables(state).find(({ from, to }) => from === session.tableFrom && to === session.tableTo);
	return table ? { session, table } : null;
};

export const tableSourceAt = (state: EditorState, pos: number) => {
	const tables = state.field(tableIndexField, false);
	if (tables) return tableContaining(tables, { from: pos, to: pos });
	// Table commands also work when table rendering, and so the index, is disabled.
	const range = findTableRange(state, pos);
	return range && readTableSource(state.doc, range);
};
