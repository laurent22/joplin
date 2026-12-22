import { invertedEffects } from '@codemirror/commands';
import { EditorSelection, EditorState, StateEffect, Transaction } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { ActiveCellSession, cellScopedEdit, changesInCell, closeCellEffect, getActiveCell, isCellScopedEdit, openCellEffect, selectionInCell, StructuralEdit, structuralTableEdit } from './activeCellState';
import { resolveTableSource } from '../../../utils/markdown/tableUtils';

interface CellSnapshot {
	session: ActiveCellSession;
	selection: EditorSelection;
}

interface CellHistory {
	target: CellSnapshot | null;
	inverse: CellSnapshot | null;
	structural: StructuralEdit;
}

const snapshot = (state: EditorState) => {
	const session = getActiveCell(state);
	const selection = state.selection;
	if (!session || !selectionInCell(selection.main, session)) return null;
	return { session, selection };
};

// Store the cell on both sides of the edit and shift it by the table's offset instead of mapping each
// position. Mapping through a whole-table replacement can put the redo cursor after the inserted Markdown.
const restoreCell = StateEffect.define<CellHistory>({
	map(value, changes) {
		const shift = (cell: CellSnapshot | null) => {
			if (!cell) return null;
			const { session, selection } = cell;
			const tableFrom = changes.mapPos(session.tableFrom, 1);
			const delta = tableFrom - session.tableFrom;
			if (!delta) return cell;
			return {
				session: { ...session, tableFrom, tableTo: session.tableTo + delta, from: session.from + delta, to: session.to + delta },
				selection: EditorSelection.single(selection.main.anchor + delta, selection.main.head + delta),
			};
		};
		return { ...value, target: shift(value.target), inverse: shift(value.inverse) };
	},
});

const cellHistory = invertedEffects.of(tr => {
	if (!tr.docChanged) return [];
	const previous = tr.effects.filter(effect => effect.is(restoreCell));
	if (previous.length) {
		return previous.reverse().map(({ value: { target, inverse, structural } }) =>
			restoreCell.of({ target: inverse, inverse: target, structural }));
	}
	const structural = tr.annotation(structuralTableEdit) ?? false;
	const target = snapshot(tr.startState);
	if (!structural && !target) return [];
	const inverse = snapshot(tr.state);
	if (!structural) {
		if (!inverse) return [];
		if (!changesInCell(tr.changes, target.session) && !isCellScopedEdit(tr)) return [];
	}
	return [restoreCell.of({ target, inverse, structural })];
});

export const historySelection = StateEffect.define<EditorSelection>();

export const restoresCell = (tr: Transaction) => tr.effects.some(effect => effect.is(restoreCell));

// History skips transaction filters. An extender can still supply the scroll
// target before layout. The view synchronizes the selection after the update.
const restoreHistory = EditorState.transactionExtender.of(tr => {
	if (!tr.isUserEvent('undo') && !tr.isUserEvent('redo')) return null;
	// Grouped edits replay in reverse order, so the last restoreCell effect holds the final cell.
	const effect = [...tr.effects].reverse().find(effect => effect.is(restoreCell));
	if (!effect) return null;
	const { target, structural } = effect.value;
	const annotations = structuralTableEdit.of(structural);
	if (!target) {
		// A hover button or menu can edit the table while the root cursor is
		// far away. Keep the control's row visible without reopening a cell.
		const effects: StateEffect<unknown>[] = [closeCellEffect.of(null)];
		if (typeof structural === 'object') {
			tr.changes.iterChangedRanges((_from, _to, start, end) => {
				// Replacements may append a newline to separate the next block.
				const table = resolveTableSource(tr.newDoc.sliceString(start, end).trimEnd(), start);
				const rows = table?.rows;
				const row = rows?.[Math.min(structural.row, rows.length - 1)];
				const cell = row?.cells[Math.min(structural.column, row.cells.length - 1)];
				effects.push(EditorView.scrollIntoView(start + (cell?.contentFrom ?? 0)));
			});
		}
		return { annotations, effects };
	}

	const { session, selection } = target;
	if (session.tableTo > tr.newDoc.length) return null;
	return {
		annotations: structural ? annotations : [annotations, cellScopedEdit.of(true)],
		effects: [
			openCellEffect.of(session),
			historySelection.of(selection),
			EditorView.scrollIntoView(selection.main.head),
		],
	};
});

const tableHistoryExtension = [cellHistory, restoreHistory];

export default tableHistoryExtension;
