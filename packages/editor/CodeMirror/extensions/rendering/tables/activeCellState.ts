import { Annotation, ChangeSet, EditorState, MapMode, StateEffect, StateField, Transaction } from '@codemirror/state';
import { CellLocation, TableSource, TextRange } from '../../../utils/markdown/tableUtils';
import { setNoteIdEffect } from '../../selectedNoteIdExtension';
import { cellSyncAnnotation, readTableSource } from './tableSource';

// All positions are absolute offsets into the root document. [from, to] is the editable range:
// the cell's text, including any edge spaces typed during this session.
export interface ActiveCellSession {
	tableFrom: number;
	tableTo: number;
	row: number;
	column: number;
	from: number;
	to: number;
	// Unique to this opening of a cell. Compared by identity.
	opening: object;
}

// A missing cell has no Markdown yet. Its first edit is anchored at the end of the row.
const sessionCell = (table: TableSource, { row, column }: CellLocation) => {
	const line = table.rows[row];
	if (!line || column < 0 || column >= table.columnCount) return null;
	const end = line.lineTo;
	return line.cells[column] ?? { gapFrom: end, gapTo: end, contentFrom: end, contentTo: end };
};

const cellContentRange = (table: TableSource, target: CellLocation) => {
	const cell = sessionCell(table, target);
	return cell && { from: table.from + cell.contentFrom, to: table.from + cell.contentTo };
};

// Search matches arrive in source order, so each row and cell only needs to be passed once.
export const createCellCursor = (table: TableSource) => {
	let row = 0;
	let column = 0;
	return (range: TextRange) => {
		const offset = range.from - table.from;
		while (row < table.rows.length && offset > table.rows[row].lineTo) {
			row++;
			column = 0;
		}
		const line = table.rows[row];
		// The delimiter row has no rendered cells.
		if (!line || offset < line.lineFrom) return null;
		while (column < line.cells.length && offset > line.cells[column].gapTo) column++;
		if (column === line.cells.length) return null;
		const content = cellContentRange(table, { row, column });
		return content && rangeInCell(range, content) ? { row, column, ...content } : null;
	};
};

export const createCellSession = (table: TableSource, target: CellLocation) => {
	const range = cellContentRange(table, target);
	if (!range) return null;
	return {
		tableFrom: table.from,
		tableTo: table.to,
		row: target.row,
		column: target.column,
		...range,
		opening: {},
	};
};

// Carries post-change coordinates, so it is never mapped.
export const openCellEffect = StateEffect.define<ActiveCellSession>();
export const closeCellEffect = StateEffect.define<null>();
// States the exact post-edit range of the cell and the end of its table, before any separator.
// The table start stays fixed. When layout normalization appends a second range, the last one wins.
type CellRange = TextRange & { tableTo: number };
const cellRangeEffect = StateEffect.define<CellRange>();
// Marks non-structural edits whose changes outside the active cell only adjust padding,
// delimiters, or a trailing table separator.
export const cellScopedEdit = Annotation.define<boolean>();
export const isCellScopedEdit = (tr: Transaction) => !!tr.annotation(cellScopedEdit);
export const cellEditSpec = (range: CellRange) => ({
	effects: cellRangeEffect.of(range),
	annotations: cellScopedEdit.of(true),
});
// Marks cells opened automatically when the selection lands inside a rendered table.
export const implicitCellOpen = Annotation.define<boolean>();
// Marks whole-table replacements, which old ranges are never mapped through. The value can be the cell a
// hover button or menu acted on, used as the scroll target when no cell was open.
export type StructuralEdit = boolean | CellLocation;
export const structuralTableEdit = Annotation.define<StructuralEdit>();

const isLayout = (text: string) => /^[ \t]*$/.test(text);

const isSessionValid = (state: EditorState, session: ActiveCellSession) => {
	// The index depends on the active cell, so it can't be used here.
	const table = readTableSource(state.doc, { from: session.tableFrom, to: session.tableTo });
	const cell = table && sessionCell(table, session);
	if (!cell) return false;
	const from = session.from - table.from;
	const to = session.to - table.from;
	if (from > to || from < cell.gapFrom || to > cell.gapTo) return false;
	return isLayout(table.text.slice(cell.gapFrom, from)) && isLayout(table.text.slice(to, cell.gapTo));
};

export const rangeInCell = (range: TextRange, cell: TextRange) => {
	return range.from >= cell.from && range.to <= cell.to;
};

export const changesInCell = (changes: ChangeSet, session: ActiveCellSession) => {
	let inside = true;
	changes.iterChangedRanges((from, to) => {
		inside &&= rangeInCell({ from, to }, session);
	});
	return inside;
};

export const mapSession = (session: ActiveCellSession, tr: Transaction) => {
	let explicitRange: CellRange | null = null;
	for (const effect of tr.effects) {
		if (effect.is(cellRangeEffect)) explicitRange = effect.value;
	}

	if (explicitRange) {
		const { from, to, tableTo } = explicitRange;
		return { ...session, from, to, tableTo };
	}

	let inside = true;
	let coversCellFromOutside = false;
	tr.changes.iterChangedRanges((from, to) => {
		if (rangeInCell({ from, to }, session)) return;
		inside = false;
		coversCellFromOutside ||= from <= session.from && to >= session.to;
	});
	if (coversCellFromOutside) return null;

	// Without outer pipes or padding, editing a cell can also
	// replace the first or last character of the table.
	const tableFrom = tr.changes.mapPos(session.tableFrom, inside && session.from === session.tableFrom ? -1 : 1, MapMode.TrackDel);
	const tableTo = tr.changes.mapPos(session.tableTo, inside && session.to === session.tableTo ? 1 : -1, MapMode.TrackDel);
	if (tableFrom === null || tableTo === null) return null;

	// A root edit belongs to the cell only when it acts on a selection inside it
	// (formatting, undo, redo). Otherwise the endpoints map inward.
	if (inside && rangeInCell(tr.startState.selection.main, session)) {
		return { ...session, tableFrom, tableTo, from: tr.changes.mapPos(session.from, -1), to: tr.changes.mapPos(session.to, 1) };
	}

	const from = tr.changes.mapPos(session.from, 1);
	const to = tr.changes.mapPos(session.to, -1);
	return to < from ? null : { ...session, tableFrom, tableTo, from, to };
};

export const activeCellField = StateField.define<ActiveCellSession | null>({
	create: () => null,
	update(session, tr) {
		let explicit: ActiveCellSession | null | undefined;
		for (const effect of tr.effects) {
			if (effect.is(openCellEffect)) explicit = effect.value;
			else if (effect.is(closeCellEffect) || effect.is(setNoteIdEffect)) explicit = null;
		}

		if (explicit !== undefined) {
			session = explicit;
		} else {
			if (session && tr.docChanged) {
				session = tr.annotation(structuralTableEdit) ? null : mapSession(session, tr);
			}
			if (session && tr.selection && !tr.annotation(cellSyncAnnotation)) {
				// The session ends once the selection leaves the table. A selection elsewhere in the
				// table (for example at the widget boundary after a root focus) keeps it.
				const selection = tr.state.selection.main;
				if (selection.from < session.tableFrom || selection.to > session.tableTo) session = null;
			}
		}

		if (session && (tr.state.readOnly || ((tr.docChanged || explicit) && !isSessionValid(tr.state, session)))) {
			session = null;
		}
		return session;
	},
});

export const getActiveCell = (state: EditorState) => state.field(activeCellField, false) ?? null;
