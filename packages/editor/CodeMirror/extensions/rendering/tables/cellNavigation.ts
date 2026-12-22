import { EditorView } from '@codemirror/view';
import { adjacentCell } from '../../../utils/markdown/tableUtils';
import { getActiveCell } from './activeCellState';
import { exitTable, openCell, openCellOrAppendRow } from './tableEditing';
import { getActiveTable, tableAtBoundary } from './tableIndex';
import { getRenderedTables } from './tableDecorationField';
import { findTableContainer } from './tableDom';

export const handleCellEnter = (view: EditorView) => {
	const active = getActiveTable(view.state);
	if (!active) return false;
	const { session, table } = active;

	const target = { row: session.row + 1, column: session.column };
	return openCellOrAppendRow(view, table, target);
};

export const moveCellHorizontally = (root: EditorView, nested: EditorView, direction: -1 | 1) => {
	const sel = nested.state.selection.main;
	if (!sel.empty) return false;
	if (direction === -1 && sel.head > 0) return false;
	if (direction === 1 && sel.head < nested.state.doc.length) return false;

	const active = getActiveTable(root.state);
	if (!active) return false;
	const { session, table } = active;

	const target = adjacentCell(session, table.columnCount, direction);
	if (!target) return exitTable(root, table, 'before');
	if (target.row >= table.rows.length) return exitTable(root, table, 'after');

	return openCell(root, table, target, direction === 1 ? 0 : undefined);
};

export const moveCellVertically = (root: EditorView, nested: EditorView, direction: -1 | 1) => {
	const sel = nested.state.selection.main;
	if (!sel.empty) return false;
	const atBoundary = direction === -1
		? nested.moveToLineBoundary(sel, false, true).head === 0
		: nested.moveToLineBoundary(sel, true, true).head === nested.state.doc.length;
	if (!atBoundary) return false;

	const active = getActiveTable(root.state);
	if (!active) return false;
	const { session, table } = active;

	const targetRow = session.row + direction;
	if (targetRow < 0) return exitTable(root, table, 'before');
	if (targetRow >= table.rows.length) return exitTable(root, table, 'after');

	return openCell(root, table, { row: targetRow, column: session.column }, undefined);
};

type TableEntryDirection = 'left' | 'right' | 'up' | 'down';

// Arrow keys from the root editor enter an adjacent rendered table instead of
// skipping over its atomic block decoration.
export const enterTable = (view: EditorView, direction: TableEntryDirection) => {
	if (view.state.readOnly || getActiveCell(view.state)) return false;
	if (view.state.selection.ranges.length !== 1) return false;
	const sel = view.state.selection.main;
	if (!sel.empty) return false;

	const tables = getRenderedTables(view.state);

	const line = view.state.doc.lineAt(sel.head);
	const enteringForward = direction === 'right' || direction === 'down';
	const side = enteringForward ? 'from' : 'to';
	let table = tableAtBoundary(tables, sel.head, side);
	if (!table) {
		const boundary = enteringForward ? line.to : line.from;
		const adjacent = boundary + (enteringForward ? 1 : -1);
		if (adjacent < 0 || adjacent > view.state.doc.length) return false;
		const vertical = direction === 'up' || direction === 'down';
		const head = vertical ? view.moveToLineBoundary(sel, enteringForward, true).head : sel.head;
		if (head !== boundary) return false;
		table = tableAtBoundary(tables, adjacent, side);
	}

	if (!table) return false;

	const target = enteringForward
		? { row: 0, column: 0 }
		: { row: table.rows.length - 1, column: table.columnCount - 1 };
	return openCell(view, table, target, enteringForward ? 0 : undefined);
};

// Adds a line when pressing beyond a table at the document edge. Otherwise the caret can be drawn between cells.
export const exitAtDocumentEdge = (view: EditorView, event: MouseEvent) => {
	if (event.button !== 0 || event.target !== view.contentDOM || view.state.readOnly) return false;
	const tables = getRenderedTables(view.state);

	const tryExit = (side: 'before' | 'after') => {
		const before = side === 'before';
		const table = before ? tables[0] : tables[tables.length - 1];
		if (!table || (before ? table.from !== 0 : table.to !== view.state.doc.length)) return false;
		const rect = findTableContainer(view, table.from)?.getBoundingClientRect();
		if (!rect || (before ? event.clientY >= rect.top : event.clientY < rect.bottom)) return false;

		event.preventDefault();
		return exitTable(view, table, side);
	};
	return tryExit('before') || tryExit('after');
};
