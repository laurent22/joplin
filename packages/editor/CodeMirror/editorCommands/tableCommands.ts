import { EditorView } from '@codemirror/view';
import { EditorState } from '@codemirror/state';
import { cellAtPosition, TableAction } from '../utils/markdown/tableUtils';
import { getActiveTable, tableSourceAt } from '../extensions/rendering/tables/tableIndex';
import { applyTableCommand, moveToAdjacentCell, openCellOrAppendRow } from '../extensions/rendering/tables/tableEditing';

const getCursorTableContext = (state: EditorState) => {
	const pos = state.selection.main.head;
	const source = tableSourceAt(state, pos);
	const cell = source && cellAtPosition(source, pos, 'ignore');
	return source && cell ? { source, cell } : null;
};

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
	const ctx = getCursorTableContext(view.state);
	if (!ctx) return false;
	const { source, cell } = ctx;

	const nextColumn = cell.column + direction;
	const inRow = nextColumn >= 0 && nextColumn < source.rows[cell.row].cells.length;
	const nextRow = inRow ? cell.row : cell.row + direction;
	if (nextRow < 0) return false;
	if (nextRow >= source.rows.length) return openCellOrAppendRow(view, source, { row: nextRow, column: 0 });

	const targetCells = source.rows[nextRow].cells;
	const targetCell = targetCells[inRow ? nextColumn : direction > 0 ? 0 : targetCells.length - 1];
	view.dispatch({ selection: { anchor: source.from + targetCell.contentFrom } });
	return true;
};

export const tableNextCell = (view: EditorView) => moveTableCursor(view, 1);
export const tablePreviousCell = (view: EditorView) => moveTableCursor(view, -1);
