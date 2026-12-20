import { Annotation, ChangeSet, EditorState, MapMode, StateEffect, StateField, Transaction } from '@codemirror/state';
import { CellLocation, TableSource, TextRange } from '../../../utils/markdown/tableUtils';
import { setNoteIdEffect } from '../../selectedNoteIdExtension';
import { cellSyncAnnotation, findTableRange, readActiveTable, readTableSource } from './tableSource';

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

export const createCellSession = (table: TableSource, target: CellLocation) => {
	const cell = sessionCell(table, target);
	if (!cell) return null;
	return {
		tableFrom: table.from,
		tableTo: table.to,
		row: target.row,
		column: target.column,
		from: cell.contentFrom,
		to: cell.contentTo,
		opening: {},
	};
};

// Carries post-change coordinates, so it is never mapped.
export const openCellEffect = StateEffect.define<ActiveCellSession>();
export const closeCellEffect = StateEffect.define<null>();
// The cell editor knows its edits belong to the cell, so it states the exact new range.
// Normalization keeps the table start fixed and supplies the new end before any separator.
type CellRange = TextRange & { tableTo: number | null };
export const cellRangeEffect = StateEffect.define<CellRange>();
// Marks non-structural edits whose changes outside the active cell only adjust padding,
// delimiters, or a trailing table separator.
export const cellScopedEdit = Annotation.define<boolean>();
export const isCellScopedEdit = (tr: Transaction) => !!tr.annotation(cellScopedEdit);
// Marks cells opened automatically when the selection lands inside a rendered table.
export const implicitCellOpen = Annotation.define<boolean>();
// Marks whole-table replacements, which old ranges are never mapped through. The value can be the cell a
// hover button or menu acted on, used as the scroll target when no cell was open.
export type StructuralEdit = boolean | CellLocation;
export const structuralTableEdit = Annotation.define<StructuralEdit>();

const isLayout = (text: string) => /^[ \t]*$/.test(text);

const isSessionValid = (state: EditorState, session: ActiveCellSession) => {
	const { doc } = state;
	const table = readActiveTable(doc, session);
	const cell = table && sessionCell(table, session);
	if (!cell || session.from > session.to || session.from < cell.gapFrom || session.to > cell.gapTo) return false;
	return isLayout(doc.sliceString(cell.gapFrom, session.from)) && isLayout(doc.sliceString(session.to, cell.gapTo));
};

export const selectionInCell = (range: TextRange, session: ActiveCellSession) => {
	return range.from >= session.from && range.to <= session.to;
};

export const changesInCell = (changes: ChangeSet, session: ActiveCellSession) => {
	let inside = true;
	changes.iterChangedRanges((from, to) => {
		if (from < session.from || to > session.to) inside = false;
	});
	return inside;
};

export const mapSession = (session: ActiveCellSession, tr: Transaction) => {
	let explicitRange: CellRange | null = null;
	for (const effect of tr.effects) {
		if (effect.is(cellRangeEffect)) explicitRange = effect.value;
	}

	if (explicitRange && explicitRange.tableTo !== null) {
		const { from, to, tableTo } = explicitRange;
		return { ...session, from, to, tableTo };
	}

	let inside = true;
	let coversCellFromOutside = false;
	if (!explicitRange) {
		tr.changes.iterChangedRanges((from, to) => {
			if (from >= session.from && to <= session.to) return;
			inside = false;
			coversCellFromOutside ||= from <= session.from && to >= session.to;
		});
	}
	if (coversCellFromOutside) return null;

	// Without outer pipes or padding, editing a cell can also
	// replace the first or last character of the table.
	const tableFrom = tr.changes.mapPos(session.tableFrom, inside && session.from === session.tableFrom ? -1 : 1, MapMode.TrackDel);
	const tableTo = tr.changes.mapPos(session.tableTo, inside && session.to === session.tableTo ? 1 : -1, MapMode.TrackDel);
	if (tableFrom === null || tableTo === null) return null;

	if (explicitRange) return { ...session, tableFrom, tableTo, from: explicitRange.from, to: explicitRange.to };

	// A root edit belongs to the cell only when it acts on a selection inside it
	// (formatting, undo, redo). Otherwise the endpoints map inward.
	if (inside && selectionInCell(tr.startState.selection.main, session)) {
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

export const tableRangeAt = (state: EditorState, pos: number) => {
	const session = getActiveCell(state);
	if (session && pos >= session.tableFrom && pos <= session.tableTo) {
		return { from: session.tableFrom, to: session.tableTo };
	}
	return findTableRange(state, pos);
};

export const tableSourceAt = (state: EditorState, pos: number) => {
	const range = tableRangeAt(state, pos);
	return range && readTableSource(state.doc, range);
};
