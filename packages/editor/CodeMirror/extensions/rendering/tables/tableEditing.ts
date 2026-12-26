import { EditorSelection } from '@codemirror/state';
import { isolateHistory } from '@codemirror/commands';
import { EditorView } from '@codemirror/view';
import { focus } from '@joplin/lib/utils/focusHandler';
import {
	adjacentCell, CellLocation, editTable, resolveTableSource,
	TableAction, TableSource,
	TextRange,
} from '../../../utils/markdown/tableUtils';
import { closeCellEffect, createCellSession, getActiveCell, openCellEffect, structuralTableEdit } from './activeCellState';
import { getActiveTable } from './tableIndex';
import { needsTableSeparator } from './tableSource';
import { tableSourceForContainer } from './tableDom';

const cursorFor = ({ from, to }: TextRange, offset: number | undefined) => {
	return EditorSelection.cursor(offset === undefined ? to : Math.min(from + offset, to));
};

export const openCell = (view: EditorView, table: TableSource, target: CellLocation, offset: number | undefined) => {
	if (view.state.readOnly) return false;

	const session = createCellSession(table, target);
	if (!session) return false;
	view.dispatch({
		selection: cursorFor(session, offset),
		effects: openCellEffect.of(session),
		// Consecutive cells can touch the same padding. Keep their history separate.
		annotations: isolateHistory.of('after'),
		scrollIntoView: false,
	});
	return true;
};

export const exitTable = (view: EditorView, table: TextRange, side: 'before' | 'after') => {
	const before = side === 'before';
	const boundary = before ? table.from : table.to;
	const atEdge = boundary === (before ? 0 : view.state.doc.length);
	if (atEdge && view.state.readOnly) return true;

	view.dispatch({
		changes: atEdge ? { from: boundary, insert: '\n' } : undefined,
		annotations: atEdge ? isolateHistory.of('full') : undefined,
		selection: EditorSelection.cursor(before ? Math.max(0, boundary - 1) : boundary + 1),
		effects: closeCellEffect.of(null),
		scrollIntoView: true,
	});
	// A tap on the padding can start outside either editor.
	if (!view.hasFocus) focus('tableEditing', view);
	return true;
};

interface Replacement {
	text: string;
	// Where to put the root cursor. Null leaves the selection to be mapped.
	target: CellLocation | null;
	// Explicitly opens the target, or closes the cell if there is none. Otherwise syncActiveCell decides.
	updateActiveCell: boolean;
	origin: CellLocation | null;
}

const replaceTable = (view: EditorView, source: TableSource, { text, target, updateActiveCell, origin }: Replacement) => {
	if (view.state.readOnly) return false;
	const insert = text && needsTableSeparator(view.state.doc, source.to) ? `${text}\n` : text;
	const ranges = target && resolveTableSource(text, source.from);
	const session = ranges && target ? createCellSession(ranges, target) : null;
	if (target && !session) return false;

	view.dispatch({
		changes: { from: source.from, to: source.to, insert },
		selection: session ? EditorSelection.cursor(session.to) : undefined,
		effects: updateActiveCell ? (session ? openCellEffect.of(session) : closeCellEffect.of(null)) : undefined,
		annotations: [structuralTableEdit.of(origin ?? target ?? true), isolateHistory.of('full')],
		userEvent: 'input.table',
		scrollIntoView: false,
	});
	// After the dispatch closes the cell, since focusing the root would otherwise return to it.
	if (updateActiveCell && !session) focus('tableEditing', view);
	return true;
};

export const applyStructuralEdit = (view: EditorView, container: HTMLElement, origin: CellLocation, action: TableAction) => {
	const source = tableSourceForContainer(view, container);
	if (!source) return;
	const edit = editTable(source, origin, action);
	if (!edit) return;
	// Insertions and moves open the target cell. Deletions only follow an active editor.
	const target = edit.opensCell || getActiveCell(view.state) ? edit.target : null;
	replaceTable(view, source, { text: edit.text, target, origin, updateActiveCell: true });
};

// Commands move the root cursor and follow it with the cell editor if active.
export const applyTableCommand = (view: EditorView, source: TableSource, cell: CellLocation, action: TableAction) => {
	const edit = editTable(source, cell, action);
	return !!edit && replaceTable(view, source, { text: edit.text, target: edit.target, origin: null, updateActiveCell: !!getActiveCell(view.state) });
};

export const openCellOrAppendRow = (view: EditorView, table: TableSource, target: CellLocation) => {
	if (target.row < table.rows.length) return openCell(view, table, target, undefined);
	return applyTableCommand(view, table, { row: target.row - 1, column: target.column }, 'insertRowBelow');
};

export const moveToAdjacentCell = (view: EditorView, direction: 1 | -1, active: ReturnType<typeof getActiveTable>) => {
	if (!active) return false;
	const { session, table } = active;

	const target = adjacentCell(session, table.columnCount, direction);
	if (!target) return true;
	return openCellOrAppendRow(view, table, target);
};
