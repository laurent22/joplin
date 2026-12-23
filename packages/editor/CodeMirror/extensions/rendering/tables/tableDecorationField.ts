import { searchPanelOpen } from '@codemirror/search';
import { Decoration, DecorationSet, EditorView, WidgetType } from '@codemirror/view';
import { EditorState, StateField, Transaction } from '@codemirror/state';
import { editorSettingsFacet } from '../../editorSettingsExtension';
import { TableSource } from '../../../utils/markdown/tableUtils';
import { getActiveCell, isCellScopedEdit, structuralTableEdit } from './activeCellState';
import { getTables } from './tableIndex';

type CreateTableWidget = (source: TableSource, state: EditorState, previous: WidgetType | undefined, reuseActiveDOM: boolean)=> WidgetType;

export const getRenderedTables = (state: EditorState) => searchPanelOpen(state) ? [] : getTables(state);

const sourceLineClass = 'cm-tw-source';
const sourceLine = Decoration.line({ class: sourceLineClass });

const sourceTheme = EditorView.theme({
	[`& .cm-line.${sourceLineClass}`]: {
		// A long row must not increase the wrapping width of surrounding paragraphs.
		contain: 'inline-size',
		whiteSpace: 'pre',
		overflowWrap: 'normal',
		wordBreak: 'normal',
	},
});

const findTableWidget = (decorations: DecorationSet, tableFrom: number) => {
	let found: WidgetType | undefined;
	decorations.between(tableFrom, tableFrom, (from, _to, value) => {
		if (from === tableFrom) found = value.spec.widget;
	});
	return found;
};

const buildDecorations = (state: EditorState, createWidget: CreateTableWidget, previous: DecorationSet, activeWidget: WidgetType | undefined) => {
	if (searchPanelOpen(state)) {
		const lines = [];
		for (const table of getTables(state)) {
			for (let pos = table.from; pos <= table.to; pos = state.doc.lineAt(pos).to + 1) {
				lines.push(sourceLine.range(pos));
			}
		}
		return Decoration.set(lines);
	}

	const activeFrom = getActiveCell(state)?.tableFrom;
	return Decoration.set(getTables(state).map(source => {
		const reuseDOM = !!activeWidget && source.from === activeFrom;
		// Even a whole-table replacement can reuse the previous measurement.
		const prev = reuseDOM ? activeWidget : findTableWidget(previous, source.from);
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
		const tablesChanged = getTables(tr.state) !== getTables(tr.startState);
		const readOnlyChanged = tr.startState.readOnly !== tr.state.readOnly;
		const settingsChanged = tr.startState.facet(editorSettingsFacet) !== tr.state.facet(editorSettingsFacet);
		const panelChanged = searchPanelOpen(tr.state) !== searchPanelOpen(tr.startState);
		if (!tablesChanged && !panelChanged && !readOnlyChanged && !settingsChanged) return decorations;

		// An unpadded first cell can start at the widget boundary. Inserting
		// padding there moves the mapped decoration past the table start.
		const before = getActiveCell(tr.startState);
		const activeWidget = before && canReuseActiveDOM(tr)
			? findTableWidget(decorations, before.tableFrom)
			: undefined;
		return buildDecorations(tr.state, createWidget, decorations.map(tr.changes), activeWidget);
	},
	provide: f => [
		sourceTheme,
		EditorView.decorations.from(f),
		EditorView.atomicRanges.of(view => view.state.field(f)),
	],
});

export default tableDecorationField;
