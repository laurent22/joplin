import { StateField } from '@codemirror/state';
import { DecorationSet, EditorView } from '@codemirror/view';
import { adjacentCell, TextRange } from '../../../utils/markdown/tableUtils';
import { getActiveCell } from './activeCellState';
import { exitTable, getActiveTable, openCell, openCellOrAppendRow } from './tableEditing';
import { readTableSource } from './tableSource';
import { findTableDecoration } from './tableDecorationField';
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
export const enterTable = (view: EditorView, tableDecorations: StateField<DecorationSet>, direction: TableEntryDirection) => {
	if (view.state.readOnly || getActiveCell(view.state)) return false;
	if (view.state.selection.ranges.length !== 1) return false;
	const sel = view.state.selection.main;
	if (!sel.empty) return false;

	const decorations = view.state.field(tableDecorations, false);
	if (!decorations) return false;

	const line = view.state.doc.lineAt(sel.head);
	const enteringForward = direction === 'right' || direction === 'down';
	let match: TextRange | null = null;

	if (enteringForward) {
		match = findTableDecoration(decorations, sel.head, 'from');
		if (!match && line.to < view.state.doc.length) {
			const atBoundary = direction === 'right'
				? sel.head === line.to
				: view.moveToLineBoundary(sel, true, true).head === line.to;
			if (atBoundary) match = findTableDecoration(decorations, line.to + 1, 'from');
		}
	} else {
		match = findTableDecoration(decorations, sel.head, 'to');
		if (!match && line.from > 0) {
			const atBoundary = direction === 'left'
				? sel.head === line.from
				: view.moveToLineBoundary(sel, false, true).head === line.from;
			if (atBoundary) match = findTableDecoration(decorations, line.from - 1, 'to');
		}
	}

	if (!match) return false;
	const table = readTableSource(view.state.doc, match);
	if (!table) return false;

	const target = enteringForward
		? { row: 0, column: 0 }
		: { row: table.rows.length - 1, column: table.columnCount - 1 };
	return openCell(view, table, target, enteringForward ? 0 : undefined);
};

// A press above or below a table at the document edge would land on the table and open its
// first or last cell, leaving touch devices without arrow keys no way to add a line there.
export const exitAtDocumentEdge = (view: EditorView, tableDecorations: StateField<DecorationSet>, event: MouseEvent) => {
	if (event.button !== 0 || event.target !== view.contentDOM || view.state.readOnly) return false;
	const decorations = view.state.field(tableDecorations, false);
	if (!decorations) return false;

	const tryExit = (side: 'before' | 'after') => {
		const before = side === 'before';
		const match = findTableDecoration(decorations, before ? 0 : view.state.doc.length, before ? 'from' : 'to');
		if (!match) return false;
		const rect = findTableContainer(view, match.from)?.getBoundingClientRect();
		if (!rect || (before ? event.clientY >= rect.top : event.clientY < rect.bottom)) return false;

		event.preventDefault();
		return exitTable(view, match, side);
	};
	return tryExit('before') || tryExit('after');
};
