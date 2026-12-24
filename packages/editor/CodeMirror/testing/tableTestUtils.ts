import createEditorSettings from '../../testing/createEditorSettings';
import editorSettingsExtension from '../extensions/editorSettingsExtension';
import { EditorSelection, EditorState, Extension, TransactionSpec } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { history } from '@codemirror/commands';
import { forceParsing } from '@codemirror/language';
import { markdown } from '@codemirror/lang-markdown';
import { GFM } from '@lezer/markdown';
import createTestEditor from './createTestEditor';
import forceFullParse from './forceFullParse';
import renderTables from '../extensions/rendering/renderTables';
import { RenderedContentContext } from '../extensions/rendering/types';
import { EditorSettings } from '../../types';
import { cellTextClass } from '../extensions/rendering/tables/tableDom';
import { activeCellField, closeCellEffect, createCellSession, getActiveCell, openCellEffect } from '../extensions/rendering/tables/activeCellState';
import { tableIndexField, tableSourceAt } from '../extensions/rendering/tables/tableIndex';

interface CreateEditorOptions {
	readOnly?: boolean;
	expectedTags?: string[];
	context?: Partial<RenderedContentContext>;
	settings?: Partial<EditorSettings>;
	extensions?: Extension[];
}

export const simpleTable = '| a | b |\n|---|---|\n| x | y |';

const activeEditors: EditorView[] = [];

export const trackEditor = (editor: EditorView) => {
	activeEditors.push(editor);
	return editor;
};

export const cleanupEditors = () => {
	while (activeEditors.length) activeEditors.pop()!.destroy();
	document.body.innerHTML = '';
};

export const createEditor = async (
	markdown: string,
	options: CreateEditorOptions = {},
) => {
	const settings = createEditorSettings(1);
	settings.inlineRenderingEnabled = true;
	Object.assign(settings, options.settings);
	const context: RenderedContentContext = {
		resolveImageSrc: async () => '',
		openLink: () => {},
		...options.context,
	};
	const editor = await createTestEditor(
		markdown,
		EditorSelection.cursor(0),
		options.expectedTags ?? ['TableHeader'],
		[
			history(),
			editorSettingsExtension(settings),
			...(options.readOnly ? [EditorState.readOnly.of(true)] : []),
			renderTables(context),
			...(options.extensions ?? []),
		],
	);
	document.body.appendChild(editor.dom);
	return trackEditor(editor);
};

export const nextFrame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));

export const cellElement = (editor: EditorView, row: number, column: number) => {
	return editor.dom.querySelector<HTMLElement>(`.cm-tw-c[data-row="${row}"][data-col="${column}"]`)!;
};

export const cellTextElement = (editor: EditorView, row: number, column: number) => {
	return cellElement(editor, row, column).querySelector<HTMLElement>(`.${cellTextClass}`)!;
};

export const cellEditor = (editor: EditorView) => {
	const dom = editor.dom.querySelector<HTMLElement>('.cm-tw-editor .cm-editor');
	return dom ? EditorView.findFromDOM(dom)! : null;
};

export const clickElement = (element: Element, init: MouseEventInit = {}) => {
	element.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, ...init }));
};

export const openContextMenu = (editor: EditorView, row: number, column: number) => {
	cellElement(editor, row, column).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
	return editor.dom.querySelector<HTMLElement>('.cm-tw-ctx');
};

export const clickContextMenuItem = (editor: EditorView, row: number, column: number, label: string) => {
	const menu = openContextMenu(editor, row, column)!;
	const item = [...menu.querySelectorAll<HTMLElement>('.cm-tw-ctx-item')].find(el => el.textContent?.includes(label))!;
	item.click();
};

// CodeMirror's default parsing time limits are too short when the test runner is under load.
export const finishParsing = (editor: EditorView) => {
	forceFullParse(editor.state);
	// Updates the view with the completed syntax tree.
	forceParsing(editor, editor.state.doc.length);
};

// CodeMirror parses for at most 20 ms per transaction, after which tables can disappear until parsing catches up.
// Freezing the clock prevents synchronous edits from reaching that limit.
export const withoutParseTimeout = <T> (action: ()=> T) => {
	const now = jest.spyOn(Date, 'now').mockReturnValue(Date.now());
	try {
		return action();
	} finally {
		now.mockRestore();
	}
};

export const openCellByClick = (editor: EditorView, row: number, column: number) => {
	clickElement(cellElement(editor, row, column));
	const nested = cellEditor(editor);
	if (nested) finishParsing(nested);
	return nested;
};

export const closeCell = (editor: EditorView) => {
	editor.dispatch({ effects: closeCellEffect.of(null) });
};

export const type = (nested: EditorView, text: string) => {
	nested.dispatch({ ...nested.state.replaceSelection(text), userEvent: 'input.type' });
};

export const pressKey = (nested: EditorView, key: string, init: KeyboardEventInit = {}) => {
	const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
	nested.contentDOM.dispatchEvent(event);
	return event;
};

export const createTableState = (doc: string, extensions: Extension[] = []) => withoutParseTimeout(() => EditorState.create({
	doc,
	extensions: [activeCellField, tableIndexField, markdown({ extensions: [GFM] }), history(), ...extensions],
}));

export const openCellInState = (state: EditorState, row: number, column: number, tableFrom = 0) => {
	const table = tableSourceAt(state, tableFrom);
	const session = table && createCellSession(table, { row, column });
	if (!session) throw new Error('No such cell');
	return state.update({
		effects: openCellEffect.of(session),
		selection: EditorSelection.cursor(session.to),
	}).state;
};

export const applySpec = (state: EditorState, spec: TransactionSpec) => state.update(spec).state;

export const activeCellText = (state: EditorState) => {
	const session = getActiveCell(state)!;
	return state.doc.sliceString(session.from, session.to);
};
