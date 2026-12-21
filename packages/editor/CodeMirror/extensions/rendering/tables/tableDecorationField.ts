import { Decoration, DecorationSet, EditorView, WidgetType } from '@codemirror/view';
import { Annotation, EditorState, Range, StateField, Transaction } from '@codemirror/state';
import { isolateHistory } from '@codemirror/commands';
import { syntaxTree } from '@codemirror/language';
import { editorSettingsFacet } from '../../editorSettingsExtension';
import { setNoteIdEffect } from '../../selectedNoteIdExtension';
import { cellAtPosition, TableSource, TextRange } from '../../../utils/markdown/tableUtils';
import { closeCellEffect, createCellSession, getActiveCell, implicitCellOpen, isCellScopedEdit, openCellEffect, selectionInCell, structuralTableEdit } from './activeCellState';
import { getRevealedTable } from './tableSearchExtension';
import { restoresCell } from './tableHistoryExtension';
import { cellSyncAnnotation, composingLineEnd, getTableRange, readActiveTable, readTableSource } from './tableSource';

type CreateTableWidget = (source: TableSource, state: EditorState, previous: WidgetType | undefined, reuseActiveDOM: boolean)=> WidgetType;

const buildDecorations = (state: EditorState, createWidget: CreateTableWidget, previous: DecorationSet, activeWidget: WidgetType | undefined) => {
	const ranges: Range<Decoration>[] = [];
	const revealed = getRevealedTable(state);
	const addTable = (source: TableSource, reuseDOM: boolean) => {
		// Even a whole-table replacement can reuse the previous measurement.
		const prev = reuseDOM ? activeWidget : findTableDecoration(previous, source.from, 'from')?.value.spec.widget;
		const widget = createWidget(source, state, prev, reuseDOM);
		ranges.push(Decoration.replace({ widget, block: true }).range(source.from, source.to));
	};

	// The mapped range remains available while the parser catches up.
	const session = getActiveCell(state);
	const active = session && readActiveTable(state.doc, session);
	if (active) addTable(active, !!activeWidget);
	syntaxTree(state).iterate({
		enter: node => {
			// Nested tables aren't rendered (see getTableRange), so only top-level blocks are visited.
			if (node.name === 'Document') return true;
			if (node.name !== 'Table') return false;
			if (active && node.from <= active.to && node.to >= active.from) return false;
			const range = getTableRange(state, node.node);
			if (range && range.from === revealed?.from) return false;
			const source = range && readTableSource(state.doc, range);
			if (source) addTable(source, false);
			return false;
		},
	});
	return Decoration.set(ranges, true);
};

export const findTableDecoration = (decorations: DecorationSet, pos: number, side: 'from' | 'to') => {
	let found: Range<Decoration> | null = null;
	decorations.between(pos, pos, (from, to, value) => {
		if (side === 'from' ? from === pos : to === pos) found = value.range(from, to);
	});
	return found as Range<Decoration> | null;
};

const tableDecorationContaining = (decorations: DecorationSet, from: number, to: number) => {
	let found: TextRange | null = null;
	decorations.between(from, to, (decFrom, decTo) => {
		if (decFrom <= from && to <= decTo) found = { from: decFrom, to: decTo };
	});
	return found as TextRange | null;
};

const isExplicitCellChange = (tr: Transaction) => tr.effects.some(effect =>
	effect.is(openCellEffect) || effect.is(closeCellEffect) || effect.is(setNoteIdEffect),
);

// Keep a single selection inside a rendered table attached to a cell editor.
const syncActiveCell = (tableDecorations: StateField<DecorationSet>) => EditorState.transactionExtender.of(tr => {
	// History restores its own cell snapshot, which keeps typed edge spaces and the pre-normalization cell.
	if (tr.state.readOnly || tr.annotation(cellSyncAnnotation) || isExplicitCellChange(tr) || restoresCell(tr)) return null;
	if (tr.newSelection.ranges.length !== 1) return null;

	const sel = tr.newSelection.main;
	const afterDecorations = tr.state.field(tableDecorations, false);
	const after = afterDecorations && tableDecorationContaining(afterDecorations, sel.from, sel.to);
	if (!after) return null;

	// A long press can place the native caret at the widget edge before contextmenu.
	// Ignore it, since opening a cell would take focus away from the gesture.
	if (tr.selection && sel.empty && (sel.head === after.from || sel.head === after.to)) {
		const event = tr.annotation(Transaction.userEvent);
		// Keyboard moves such as Ctrl+Home scroll into view and should still enter the table.
		if (!tr.docChanged && !tr.effects.length && !tr.scrollIntoView && (event === 'select' || event === 'select.pointer')) return null;
	}

	const active = getActiveCell(tr.state);
	if (active && selectionInCell(sel, active)) return null;

	// Only activate when the selection/doc moved or the table newly became rendered,
	// so an unrelated effect does not reopen a cell closed with Escape.
	if (!tr.selection && !tr.docChanged) {
		const beforeDecorations = tr.startState.field(tableDecorations, false);
		const before = beforeDecorations && tableDecorationContaining(beforeDecorations, sel.from, sel.to);
		if (before && !tr.startState.readOnly) return null;
	}

	const table = readTableSource(tr.newDoc, after);
	if (!table) return null;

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

// The active table keeps its DOM (and the focused cell editor inside it) when every change
// is inside the active cell or entirely outside the table.
const canReuseActiveDOM = (tr: Transaction) => {
	const before = getActiveCell(tr.startState);
	const after = getActiveCell(tr.state);
	if (!before || !after || tr.annotation(structuralTableEdit)) return false;
	if (before.opening !== after.opening && tr.changes.mapPos(before.tableFrom, 1) !== after.tableFrom) return false;
	// Padding and delimiter changes leave the rendered cells intact, including on undo.
	if (before.opening === after.opening && isCellScopedEdit(tr)) return true;

	let safe = true;
	tr.changes.iterChangedRanges((fromA, toA) => {
		const inCell = fromA >= before.from && toA <= before.to;
		const outsideTable = toA < before.tableFrom || fromA > before.tableTo;
		if (!inCell && !outsideTable) safe = false;
	});
	return safe;
};

const tableDecorationField = (createWidget: CreateTableWidget) => StateField.define<DecorationSet>({
	create: state => buildDecorations(state, createWidget, Decoration.none, undefined),
	update(decorations, tr) {
		const treeChanged = syntaxTree(tr.state) !== syntaxTree(tr.startState);
		const readOnlyChanged = tr.startState.readOnly !== tr.state.readOnly;
		const settingsChanged = tr.startState.facet(editorSettingsFacet) !== tr.state.facet(editorSettingsFacet);
		const revealChanged = getRevealedTable(tr.state) !== getRevealedTable(tr.startState);
		const compositionChanged = tr.startState.field(composingLineEnd) !== tr.state.field(composingLineEnd);
		if (!revealChanged && !tr.docChanged && !treeChanged && !readOnlyChanged && !settingsChanged && !compositionChanged) return decorations;

		// An unpadded first cell can start at the widget boundary. Inserting
		// padding there moves the mapped decoration past the table start.
		const before = getActiveCell(tr.startState);
		const activeWidget = before && canReuseActiveDOM(tr)
			? findTableDecoration(decorations, before.tableFrom, 'from')?.value.spec.widget
			: undefined;
		return buildDecorations(tr.state, createWidget, decorations.map(tr.changes), activeWidget);
	},
	provide: f => [
		composingLineEnd,
		EditorView.decorations.from(f),
		EditorView.atomicRanges.of(view => view.state.field(f)),
		syncActiveCell(f),
	],
});

export default tableDecorationField;
