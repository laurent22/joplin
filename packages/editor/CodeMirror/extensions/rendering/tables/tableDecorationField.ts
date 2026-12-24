import { Decoration, DecorationSet, EditorView, WidgetType } from '@codemirror/view';
import { ChangeDesc, EditorState, MapMode, StateField, Transaction } from '@codemirror/state';
import { editorSettingsFacet } from '../../editorSettingsExtension';
import { TableSource } from '../../../utils/markdown/tableUtils';
import { getActiveCell, isCellScopedEdit, structuralTableEdit } from './activeCellState';
import { getTables } from './tableIndex';

type CreateTableWidget = (source: TableSource, state: EditorState, previous: WidgetType | undefined, reuseActiveDOM: boolean)=> WidgetType;

const findTableWidget = (decorations: DecorationSet, tableFrom: number) => {
	let found: WidgetType | undefined;
	decorations.between(tableFrom, tableFrom, (from, _to, value) => {
		if (from === tableFrom) found = value.spec.widget;
	});
	return found;
};

// Decorations mapped by CodeMirror stay behind when text is inserted at the table start.
const mapTableWidgets = (decorations: DecorationSet, changes: ChangeDesc, state: EditorState) => {
	const tableStarts = new Set(getTables(state).map(table => table.from));
	const widgets = new Map<number, WidgetType>();
	for (const cursor = decorations.iter(); cursor.value; cursor.next()) {
		const widget = cursor.value.spec.widget;
		// A table deleted inside a larger replacement must not pass its state to another table.
		if (changes.mapPos(cursor.from, 1, MapMode.TrackDel) === null) continue;
		const before = changes.mapPos(cursor.from, -1);
		const after = changes.mapPos(cursor.from, 1);
		widgets.set(tableStarts.has(after) ? after : before, widget);
	}
	return widgets;
};

const buildDecorations = (state: EditorState, createWidget: CreateTableWidget, previous: Map<number, WidgetType>, activeWidget: WidgetType | undefined) => {
	const activeFrom = getActiveCell(state)?.tableFrom;
	return Decoration.set(getTables(state).map(source => {
		const reuseDOM = !!activeWidget && source.from === activeFrom;
		// Even a whole-table replacement can reuse the previous measurement.
		const prev = reuseDOM ? activeWidget : previous.get(source.from);
		const widget = createWidget(source, state, prev, reuseDOM);
		return Decoration.replace({ widget, block: true }).range(source.from, source.to);
	}));
};

// The active table keeps its DOM (and the focused cell editor inside it) when every change
// is inside the active cell or entirely outside the table.
const canReuseActiveDOM = (tr: Transaction) => {
	const before = getActiveCell(tr.startState);
	const after = getActiveCell(tr.state);
	if (!before || !after || tr.annotation(structuralTableEdit)) return false;
	if (before.opening !== after.opening) return !tr.docChanged && before.tableFrom === after.tableFrom;
	// Replacements aren't escaped, so a pipe or line break can change the table's structure.
	if (tr.isUserEvent('input.replace')) return false;
	// Padding and delimiter changes leave the rendered cells intact, including on undo.
	if (isCellScopedEdit(tr)) return true;

	let safe = true;
	tr.changes.iterChangedRanges((fromA, toA) => {
		const inCell = fromA >= before.from && toA <= before.to;
		const outsideTable = toA < before.tableFrom || fromA > before.tableTo;
		if (!inCell && !outsideTable) safe = false;
	});
	return safe;
};

const tableDecorationField = (createWidget: CreateTableWidget) => StateField.define<DecorationSet>({
	create: state => buildDecorations(state, createWidget, new Map(), undefined),
	update(decorations, tr) {
		const tablesChanged = getTables(tr.state) !== getTables(tr.startState);
		const readOnlyChanged = tr.startState.readOnly !== tr.state.readOnly;
		const settingsChanged = tr.startState.facet(editorSettingsFacet) !== tr.state.facet(editorSettingsFacet);
		if (!tablesChanged && !readOnlyChanged && !settingsChanged) return decorations;

		// An unpadded first cell can start at the widget boundary. Inserting
		// padding there moves the mapped decoration past the table start.
		const before = getActiveCell(tr.startState);
		const activeWidget = before && canReuseActiveDOM(tr)
			? findTableWidget(decorations, before.tableFrom)
			: undefined;
		return buildDecorations(tr.state, createWidget, mapTableWidgets(decorations, tr.changes, tr.state), activeWidget);
	},
	provide: f => [
		EditorView.decorations.from(f),
		EditorView.atomicRanges.of(view => view.state.field(f)),
	],
});

export default tableDecorationField;
