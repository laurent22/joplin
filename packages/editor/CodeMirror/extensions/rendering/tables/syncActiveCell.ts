import { Annotation, EditorState, Transaction } from '@codemirror/state';
import { isolateHistory } from '@codemirror/commands';
import { setNoteIdEffect } from '../../selectedNoteIdExtension';
import { cellAtPosition } from '../../../utils/markdown/tableUtils';
import { closeCellEffect, createCellSession, getActiveCell, implicitCellOpen, openCellEffect, selectionInCell } from './activeCellState';
import { restoresCell } from './tableHistoryExtension';
import { tableContaining } from './tableIndex';
import { getRenderedTables } from './tableDecorationField';
import { cellSyncAnnotation } from './tableSource';

const isExplicitCellChange = (tr: Transaction) => tr.effects.some(effect =>
	effect.is(openCellEffect) || effect.is(closeCellEffect) || effect.is(setNoteIdEffect),
);

// Keep a single selection inside a rendered table attached to a cell editor.
const syncActiveCell = EditorState.transactionExtender.of(tr => {
	// History restores its own cell snapshot, which keeps typed edge spaces and the pre-normalization cell.
	if (tr.state.readOnly || tr.annotation(cellSyncAnnotation) || isExplicitCellChange(tr) || restoresCell(tr)) return null;
	if (tr.newSelection.ranges.length !== 1) return null;

	const sel = tr.newSelection.main;
	const table = tableContaining(getRenderedTables(tr.state), sel);
	if (!table) return null;

	// Opening a cell at the widget edge can interrupt a long press before contextmenu.
	// Keyboard moves like Ctrl+Home request scrolling and should still enter the table.
	const event = tr.annotation(Transaction.userEvent);
	const isNativeSelection = tr.selection && !tr.scrollIntoView && (event === 'select' || event === 'select.pointer');
	if (isNativeSelection && sel.empty && (sel.head === table.from || sel.head === table.to)) return null;

	const active = getActiveCell(tr.state);
	if (active && selectionInCell(sel, active)) return null;

	// Only activate when the selection/doc moved or the table newly became rendered,
	// so an unrelated effect does not reopen a closed cell.
	if (!tr.selection && !tr.docChanged) {
		const before = tableContaining(getRenderedTables(tr.startState), sel);
		if (before && !tr.startState.readOnly) return null;
	}

	const target = cellAtPosition(table, sel.from, sel.empty ? 'header' : 'ignore');
	const session = target && createCellSession(table, target);
	if (!session || (!sel.empty && !selectionInCell(sel, session))) {
		return active ? { effects: closeCellEffect.of(null) } : null;
	}

	const annotations: Annotation<unknown>[] = [implicitCellOpen.of(true)];
	if (!tr.isUserEvent('undo') && !tr.isUserEvent('redo')) {
		annotations.push(isolateHistory.of('after'));
	}
	return { effects: openCellEffect.of(session), annotations };
});

export default syncActiveCell;
