import { EditorView } from '@codemirror/view';
import { EditorState } from '@codemirror/state';
import { cellAtPosition, TableAction, TableSource } from '../utils/markdown/tableUtils';
import { getActiveTable, tableSourceAt } from '../extensions/rendering/tables/tableIndex';
import { nestedTableSourceAt } from '../extensions/rendering/tables/tableSource';
import { applyTableCommand, moveToAdjacentCell, openCellOrAppendRow } from '../extensions/rendering/tables/tableEditing';

const cursorContextIn = (state: EditorState, source: TableSource | null) => {
	const cell = source && cellAtPosition(source, state.selection.main.head, 'ignore');
	return source && cell ? { source, cell } : null;
};

const getCursorTableContext = (state: EditorState) =>
	cursorContextIn(state, tableSourceAt(state, state.selection.main.head));

const getNestedTableContext = (state: EditorState) =>
	cursorContextIn(state, nestedTableSourceAt(state, state.selection.main.head));

const getTableContext = (state: EditorState) => {
	const active = getActiveTable(state);
	return active ? { source: active.table, cell: active.session } : getCursorTableContext(state);
};

const tableCommand = (action: TableAction) => (view: EditorView) => {
	const ctx = getTableContext(view.state);
	if (!ctx) return false;
	// The add-row command starts editing in the first column of the new row.
	const cell = action === 'insertRowBelow' ? { row: ctx.cell.row, column: 0 } : ctx.cell;
	return applyTableCommand(view, ctx.source, cell, action);
};

export const tableAddRow = tableCommand('insertRowBelow');
export const tableAddColumn = tableCommand('insertColumnRight');
export const tableDeleteRow = tableCommand('deleteRow');
export const tableDeleteColumn = tableCommand('deleteColumn');

const moveTableCursor = (view: EditorView, direction: 1 | -1) => {
	const active = getActiveTable(view.state);
	if (active) return moveToAdjacentCell(view, direction, active);
	const { selection } = view.state;
	if (selection.ranges.length !== 1) return false;

	const topLevel = getCursorTableContext(view.state);
	const ctx = topLevel ?? getNestedTableContext(view.state);
	if (!ctx) return false;
	const { source, cell } = ctx;

	// Leave selections that extend beyond one cell for indentation.
	if (!topLevel && !nestedTableSourceAt(view.state, selection.main.anchor)) return false;
	const anchorCell = cellAtPosition(source, selection.main.anchor, 'ignore');
	if (anchorCell?.row !== cell.row || anchorCell.column !== cell.column) return false;

	const nextColumn = cell.column + direction;
	const inRow = nextColumn >= 0 && nextColumn < source.rows[cell.row].cells.length;
	const nextRow = inRow ? cell.row : cell.row + direction;
	// At either end of a nested table, handle the key so that it doesn't change the line's indentation.
	if (nextRow < 0) return !topLevel;
	if (nextRow >= source.rows.length) {
		// Appending a row would lose the list or blockquote prefixes.
		if (!topLevel) return true;
		return openCellOrAppendRow(view, source, { row: nextRow, column: 0 });
	}

	const targetCells = source.rows[nextRow].cells;
	const targetCell = targetCells[inRow ? nextColumn : direction > 0 ? 0 : targetCells.length - 1];
	view.dispatch({ selection: { anchor: source.from + targetCell.contentFrom } });
	return true;
};

export const tableNextCell = (view: EditorView) => moveTableCursor(view, 1);
export const tablePreviousCell = (view: EditorView) => moveTableCursor(view, -1);
