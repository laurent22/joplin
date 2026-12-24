import { EditorSelection, EditorState, Transaction } from '@codemirror/state';
import { normalizeAfterEdit } from '../../../utils/markdown/tableUtils';
import { getActiveTable } from './tableIndex';
import { cellSyncAnnotation, needsTableSeparator } from './tableSource';
import { cellEditSpec, changesInCell, closeCellEffect, getActiveCell, mapSession, openCellEffect, rangeInCell, structuralTableEdit } from './activeCellState';
import { cellEncodingChanges } from './cellText';

const resolveCellEdit = (tr: Transaction) => {
	// Find and Replace edits the Markdown source directly, without normalizing the table.
	if (tr.isUserEvent('input.replace')) return null;
	if (!tr.docChanged || tr.annotation(structuralTableEdit) || tr.effects.some(e => e.is(openCellEffect) || e.is(closeCellEffect))) return null;
	const session = getActiveCell(tr.startState);
	if (!session || !changesInCell(tr.changes, session)) return null;

	const active = mapSession(session, tr);
	return active && { session, active };
};

// Commands such as Paste as Markdown bypass the nested editor, which already encodes its edits.
const encodeCellContent = EditorState.transactionFilter.of(tr => {
	if (tr.annotation(cellSyncAnnotation)) return tr;
	const edit = resolveCellEdit(tr);
	if (!edit) return tr;
	const { active } = edit;

	// Inspect the whole edited cell because a backslash beside the insertion can escape a pipe.
	const fixes = cellEncodingChanges(tr.newDoc.sliceString(active.from, active.to));
	if (!fixes.length) return tr;
	const changes = fixes.map(({ from, to, insert }) => ({ from: active.from + from, to: active.from + to, insert }));
	return [tr, { changes, sequential: true }];
});

// Root commands and edits forwarded from the nested editor share this path. Append
// padding to the same transaction so the root history owns the entire edit.
const normalizeTableLayout = EditorState.transactionFilter.of(tr => {
	const edit = resolveCellEdit(tr);
	if (!edit) return tr;
	const { session, active } = edit;
	const selection = tr.newSelection.main;
	if (tr.newSelection.ranges.length !== 1 || !rangeInCell(selection, active)) return tr;

	const doc = tr.startState.doc;
	const source = getActiveTable(tr.startState)?.table;
	if (!source) return tr;
	const content = tr.newDoc.sliceString(active.from, active.to);
	// A root insert at an endpoint can fall outside the mapped range. Layout positions would then drift.
	if (content.length - (session.to - session.from) !== tr.newDoc.length - doc.length) return tr;

	const { changes, activeFrom, tableTo } = normalizeAfterEdit(source, session, content);
	if (!changes.length) return tr;
	if (needsTableSeparator(doc, source.to)) {
		changes.push({ from: active.tableTo, to: active.tableTo, insert: '\n' });
	}
	const shift = activeFrom - active.from;
	return [tr, {
		sequential: true,
		changes,
		selection: EditorSelection.single(selection.anchor + shift, selection.head + shift),
		...cellEditSpec({ from: activeFrom, to: active.to + shift, tableTo }),
	}];
});

// Separate filters let CodeMirror merge the encoding before layout runs, so layout sees the encoded
// text and mapped selection without mapping them by hand. Filters run in reverse order.
const tableTransactionFilters = [normalizeTableLayout, encodeCellContent];

export default tableTransactionFilters;
