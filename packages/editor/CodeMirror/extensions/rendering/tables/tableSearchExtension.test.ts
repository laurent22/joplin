import { focus } from '@joplin/lib/utils/focusHandler';
import { markdown as markdownLanguage } from '@codemirror/lang-markdown';
import { GFM as GithubFlavoredMarkdownExt } from '@lezer/markdown';
import { syntaxTreeAvailable } from '@codemirror/language';
import { EditorState } from '@codemirror/state';
import { redo, undo, undoDepth } from '@codemirror/commands';
import { closeSearchPanel, findNext, findPrevious, openSearchPanel, replaceNext, searchPanelOpen, SearchQuery, setSearchQuery } from '@codemirror/search';
import { EditorView } from '@codemirror/view';
import inlineRenderingExtensions from '../inlineRenderingExtensions';
import renderTables from '../renderTables';
import editorSettingsExtension from '../../editorSettingsExtension';
import searchExtension from '../../searchExtension';
import createEditorSettings from '../../../../testing/createEditorSettings';
import { cellEditor, cellElement, cleanupEditors, clickElement, createEditor, finishParsing, nextFrame, pressKey, trackEditor, type, withoutParseTimeout } from '../../../testing/tableTestUtils';
import { TextRange } from '../../../utils/markdown/tableUtils';
import waitFor from '@joplin/lib/testing/waitFor';

const searchFor = (editor: EditorView, search: string, replace?: string) => {
	openSearchPanel(editor);
	editor.dispatch({ effects: setSearchQuery.of(new SearchQuery({ search, replace })) });
};

const selected = (editor: EditorView) => {
	const { from, to } = editor.state.selection.main;
	return editor.state.sliceDoc(from, to);
};

const outlinedCells = (editor: EditorView) => [...editor.dom.querySelectorAll('.cm-tw-match-current')];

const unparsedMarkdown = `${'paragraph\n\n'.repeat(500)}| A | B |\n|---|---|\n| apple | pear |`;

const createUnparsedEditor = (readOnly = false) => {
	const editor = trackEditor(new EditorView({
		doc: unparsedMarkdown,
		extensions: [
			markdownLanguage({ extensions: [GithubFlavoredMarkdownExt] }),
			editorSettingsExtension(createEditorSettings(1)),
			...(readOnly ? [EditorState.readOnly.of(true)] : []),
			renderTables({ resolveImageSrc: async () => '', openLink: () => {} }),
		],
	}));
	document.body.appendChild(editor.dom);
	expect(syntaxTreeAvailable(editor.state, unparsedMarkdown.length)).toBe(false);
	return editor;
};

describe('tableSearchExtension', () => {
	afterEach(cleanupEditors);

	test('should reveal the matching table when typing in the search panel', async () => {
		const editor = await createEditor('| A | B |\n|---|---|\n| apple | pear |', {
			extensions: [searchExtension(() => {}, createEditorSettings(1))],
		});
		searchFor(editor, 'pear');
		await waitFor(() => {
			expect(editor.dom.querySelector('.cm-tw')).toBeNull();
			expect(editor.dom.querySelector('.cm-searchMatch-selected')?.textContent).toBe('pear');
			expect(selected(editor)).toBe('pear');
		});
	});

	test('should reveal all Markdown matches without stealing search focus or normalizing the table', async () => {
		const markdown = '|A|B|\n|---|---|\n|[link](apple)<br>apple|apple|\n|short|';
		const editor = await createEditor(markdown, { extensions: [inlineRenderingExtensions, EditorView.lineWrapping] });
		searchFor(editor, 'apple');
		const input = editor.dom.querySelector<HTMLInputElement>('.cm-search input')!;
		focus('tableSearchExtension.test', input);
		findNext(editor);
		expect(cellEditor(editor)).toBeNull();
		expect(editor.dom.querySelector('.cm-tw')).toBeNull();
		const lines = [...editor.dom.querySelectorAll('.cm-tw-source')];
		expect(lines.map(line => line.textContent).join('\n')).toBe(markdown);
		expect(editor.dom.querySelectorAll('.cm-searchMatch')).toHaveLength(3);
		expect(document.activeElement).toBe(input);
		findNext(editor);
		expect(editor.state.selection.main.from).toBe(markdown.indexOf('<br>') + 4);
		findNext(editor);
		expect(editor.state.selection.main.from).toBe(markdown.lastIndexOf('apple'));
		expect(document.activeElement).toBe(input);
		expect(editor.state.doc.toString()).toBe(markdown);
		expect(undoDepth(editor.state)).toBe(0);

		closeSearchPanel(editor);
		expect(editor.dom.querySelector('.cm-tw-source')).toBeNull();
		const nested = cellEditor(editor)!;
		expect(cellElement(editor, 1, 1).contains(nested.dom)).toBe(true);
		expect(nested.hasFocus).toBe(true);
		expect(selected(nested)).toBe('apple');
		expect(selected(editor)).toBe('apple');
		type(nested, 'pear');
		expect(cellEditor(editor)!.state.doc.toString()).toBe('pear');
		undo(editor);
		expect(editor.state.doc.toString()).toBe(markdown);
	});

	test('should keep the cell editor open when finding another match in the same cell', async () => {
		const editor = await createEditor('| A | B |\n|---|---|\n| apple apple | pear |');
		searchFor(editor, 'apple');
		closeSearchPanel(editor);
		findNext(editor);
		const nested = cellEditor(editor)!;
		findNext(editor);
		expect(cellEditor(editor)).toBe(nested);
		expect(nested.state.selection.main.from).toBe(6);
		expect(selected(nested)).toBe('apple');
	});

	test('should search the whole document from inside the nested editor with closed-panel shortcuts', async () => {
		const editor = await createEditor('| A | B |\n|---|---|\n| apple | apple |\n\napple');
		searchFor(editor, 'apple');
		closeSearchPanel(editor);
		focus('tableSearchExtension.test', editor);
		findNext(editor);
		const first = cellEditor(editor)!;
		expect(first.hasFocus).toBe(true);
		expect(selected(first)).toBe('apple');
		pressKey(first, 'F3');
		expect(cellElement(editor, 1, 1).contains(cellEditor(editor)!.dom)).toBe(true);
		pressKey(cellEditor(editor)!, 'G', { ctrlKey: true, shiftKey: true, keyCode: 71 });
		expect(editor.state.selection.main.from).toBe(editor.state.doc.toString().indexOf('apple'));
		expect(cellElement(editor, 1, 0).contains(cellEditor(editor)!.dom)).toBe(true);
		pressKey(cellEditor(editor)!, 'g', { ctrlKey: true });
		pressKey(cellEditor(editor)!, 'F3');
		expect(cellEditor(editor)).toBeNull();
		expect(editor.hasFocus).toBe(true);
		expect(selected(editor)).toBe('apple');
		expect(searchPanelOpen(editor.state)).toBe(false);
		findPrevious(editor);
		pressKey(cellEditor(editor)!, 'f', { ctrlKey: true });
		expect(searchPanelOpen(editor.state)).toBe(true);
		expect(editor.dom.querySelector('.cm-tw')).toBeNull();
		expect(editor.dom.querySelector('.cm-searchMatch-selected')?.textContent).toBe('apple');
		expect(cellEditor(editor)).toBeNull();
	});

	test.each([
		{ source: 'apple|B\n---|---\nx|y', replacement: 'pear', expected: '| pear | B   |\n| ---- | --- |\n| x    | y   |' },
		{ source: 'A|B\n---|---\nx|apple', replacement: 'pear', expected: '| A   | B    |\n| --- | ---- |\n| x   | pear |' },
		{ source: '|A|B|\n|---|---|\n|x|y|apple|', replacement: 'pear', expected: '| A   | B   |      |\n| --- | --- | ---- |\n| x   | y   | pear |' },
		{ source: 'A|B\n---|---\napple|y', replacement: '', expected: '| A   | B   |\n| --- | --- |\n|     | y   |' },
		{ source: 'A|B\n---|---\nx|apple', replacement: '', expected: '| A   | B   |\n| --- | --- |\n| x   |     |' },
		{ source: 'A|B\n---|---\napple|y', replacement: 'x\\', expected: '| A   | B   |\n| --- | --- |\n| x\\  | y   |' },
	])('should preserve boundaries and focus on the first edit of a search match at an unpadded table edge in $source with "$replacement"', async ({ source, replacement, expected }) => {
		const editor = await createEditor(source);
		searchFor(editor, 'apple');
		closeSearchPanel(editor);
		focus('tableSearchExtension.test', editor);
		findNext(editor);
		const nested = cellEditor(editor)!;
		const blur = jest.fn();
		nested.contentDOM.addEventListener('blur', blur);
		expect(editor.state.doc.toString()).toBe(source);
		expect(selected(nested)).toBe('apple');
		expect(undoDepth(editor.state)).toBe(0);
		type(nested, replacement);
		expect(editor.state.doc.toString()).toBe(expected);
		expect(nested.state.doc.toString()).toBe(replacement);
		expect(nested.hasFocus).toBe(true);
		expect(blur).not.toHaveBeenCalled();
		undo(editor);
		expect(editor.state.doc.toString()).toBe(source);
		expect(selected(cellEditor(editor)!)).toBe('apple');
		redo(editor);
		expect(editor.state.doc.toString()).toBe(expected);
		expect(cellEditor(editor)!.state.doc.toString()).toBe(replacement);
		expect(cellEditor(editor)!.hasFocus).toBe(true);
	});

	test('should only reveal the current table and leave surrounding paragraphs wrapped', async () => {
		const markdown = 'Intro\n\n| A | B |\n|---|---|\n| apple | pear |\n\nBetween\n\n| C | D |\n|---|---|\n| apple | plum |\n\napple';
		const editor = await createEditor(markdown, { extensions: [EditorView.lineWrapping] });
		searchFor(editor, 'apple');
		expect(editor.dom.querySelectorAll('.cm-tw')).toHaveLength(2);
		findNext(editor);
		expect(editor.dom.querySelectorAll('.cm-tw')).toHaveLength(1);
		expect(editor.dom.querySelector('.cm-tw-source')?.textContent).toBe('| A | B |');
		expect(editor.dom.querySelectorAll('.cm-tw-source')).toHaveLength(3);
		expect(editor.dom.querySelector('.cm-line')?.classList.contains('cm-tw-source')).toBe(false);
		editor.dispatch({ effects: setSearchQuery.of(new SearchQuery({ search: 'app' })) });
		expect(editor.dom.querySelector('.cm-tw-source')?.textContent).toBe('| A | B |');
		findNext(editor);
		expect(editor.dom.querySelector('.cm-tw-source')?.textContent).toBe('| C | D |');
		findNext(editor);
		expect(editor.dom.querySelectorAll('.cm-tw')).toHaveLength(2);
		expect(editor.dom.querySelector('.cm-tw-source')).toBeNull();
	});

	test('should follow the next result without reformatting the table when replacing a match', async () => {
		const markdown = '|A|B|\n|---|---|\n|apple|apple|';
		const editor = await createEditor(markdown);
		searchFor(editor, 'apple', 'plum');
		findNext(editor);
		replaceNext(editor);
		expect(editor.state.doc.toString()).toBe(markdown.replace('apple', 'plum'));
		expect(selected(editor)).toBe('apple');
		expect(editor.dom.querySelector('.cm-tw')).toBeNull();
		closeSearchPanel(editor);
		expect(selected(cellEditor(editor)!)).toBe('apple');
	});

	test('should keep cross-cell results in the root selection', async () => {
		const markdown = '| A | B |\n|---|---|\n| apple | pear |';
		const editor = await createEditor(markdown);
		searchFor(editor, 'apple');
		findNext(editor);
		expect(editor.dom.querySelector('.cm-tw')).toBeNull();
		searchFor(editor, 'apple | pear');
		findNext(editor);
		expect(cellEditor(editor)).toBeNull();
		expect(selected(editor)).toBe('apple | pear');
		expect(editor.dom.querySelector('.cm-searchMatch-selected')?.textContent).toBe('apple | pear');
		closeSearchPanel(editor);
		expect(editor.dom.querySelector('.cm-tw')).not.toBeNull();
		expect(cellEditor(editor)).toBeNull();
		expect(outlinedCells(editor)).toEqual([cellElement(editor, 1, 0)]);
	});

	const boundaryMarkdown = 'Intro\n\n| A | B |\n|---|---|\n| apple | pear |\n\nOutro';

	test.each([
		{ label: 'ends outside', query: 'pear |\n\nOutro', refined: 'pear |\n\nOut', cell: [1, 1] as const },
		{ label: 'starts before', query: 'Intro\n\n| A', refined: 'Intro\n\n|', cell: [0, 0] as const },
	])('should reveal the table and keep it revealed for a multiline match that $label it', async ({ query, refined, cell: [row, col] }) => {
		const editor = await createEditor(boundaryMarkdown);
		searchFor(editor, query);
		findNext(editor);
		expect(editor.dom.querySelector('.cm-tw')).toBeNull();
		expect(editor.dom.querySelectorAll('.cm-tw-source')).toHaveLength(3);
		editor.dispatch({ effects: setSearchQuery.of(new SearchQuery({ search: refined })) });
		expect(editor.dom.querySelector('.cm-tw')).toBeNull();
		closeSearchPanel(editor);
		expect(outlinedCells(editor)).toEqual([cellElement(editor, row, col)]);
	});

	test.each([
		{ side: 'before', query: 'Intro\n\n' },
		{ side: 'after', query: '\n\nOutro' },
	])('should not reveal or outline the table for a match immediately $side it', async ({ query }) => {
		const editor = await createEditor(boundaryMarkdown);
		searchFor(editor, query);
		findNext(editor);
		expect(selected(editor)).toBe(query);
		expect(editor.dom.querySelector('.cm-tw')).not.toBeNull();
		expect(editor.dom.querySelector('.cm-tw-source')).toBeNull();
		closeSearchPanel(editor);
		expect(outlinedCells(editor)).toEqual([]);
	});

	test.each([false, true])('should scroll the revealed table match into view when closing the search panel (readOnly=%s)', async readOnly => {
		const scrolled: TextRange[] = [];
		const editor = await createEditor('| A | B |\n|---|---|\n| apple | pear |', {
			readOnly,
			extensions: [EditorView.scrollHandler.of((_view, range) => {
				scrolled.push({ from: range.from, to: range.to });
				return true;
			})],
		});
		Object.defineProperty(editor.scrollDOM, 'clientHeight', { value: 200, configurable: true });
		searchFor(editor, 'pear');
		findNext(editor);
		await nextFrame();
		scrolled.length = 0;
		const { from, to } = editor.state.selection.main;
		closeSearchPanel(editor);
		await nextFrame();
		expect(scrolled).toEqual([{ from, to }]);
	});

	test('should reveal source in read-only search and fall back to an outline with the panel closed', async () => {
		const readOnly = await createEditor('| A | B |\n|---|---|\n| apple | apple |', { readOnly: true });
		searchFor(readOnly, 'apple');
		findNext(readOnly);
		expect(cellEditor(readOnly)).toBeNull();
		expect(selected(readOnly)).toBe('apple');
		expect(readOnly.dom.querySelectorAll('.cm-searchMatch')).toHaveLength(2);
		closeSearchPanel(readOnly);
		expect(outlinedCells(readOnly)).toEqual([cellElement(readOnly, 1, 0)]);
		findNext(readOnly);
		expect(outlinedCells(readOnly)).toEqual([cellElement(readOnly, 1, 1)]);
		readOnly.dispatch({ effects: setSearchQuery.of(new SearchQuery({ search: 'A' })) });
		expect(outlinedCells(readOnly)).toEqual([]);
		findNext(readOnly);
		expect(outlinedCells(readOnly)).toEqual([cellElement(readOnly, 0, 0)]);
		readOnly.dispatch({ selection: { anchor: 0 } });
		expect(readOnly.dom.querySelector('.cm-tw-match-current')).toBeNull();
	});

	test('should render the revealed table again when a cell in another table is opened with the search panel open', async () => {
		const editor = await createEditor('| A | B |\n|---|---|\n| apple | pear |\n\n|C|D|\n|---|---|\n|x|y|');
		searchFor(editor, 'apple');
		findNext(editor);
		expect(editor.dom.querySelectorAll('.cm-tw-source')).toHaveLength(3);
		clickElement(cellElement(editor, 1, 0));
		expect(cellEditor(editor)).not.toBeNull();
		expect(editor.dom.querySelector('.cm-tw-source')).toBeNull();
		expect(editor.dom.querySelectorAll('.cm-tw')).toHaveLength(2);
	});

	test('should cancel the pending match when moving away before an unparsed table is parsed', () => {
		const editor = createUnparsedEditor();
		searchFor(editor, 'apple');
		findNext(editor);
		editor.dispatch({ selection: { anchor: unparsedMarkdown.indexOf('pear') } });
		finishParsing(editor);
		expect(editor.dom.querySelector('.cm-tw-source')).toBeNull();
		expect(editor.dom.querySelector('.cm-tw')).not.toBeNull();
	});

	test.each([
		{ label: 'reveal the matching table as source with the search panel open', readOnly: false, closePanel: false, check: (editor: EditorView) => {
			expect(editor.dom.querySelector('.cm-tw')).toBeNull();
			expect(editor.dom.querySelectorAll('.cm-tw-source')).toHaveLength(3);
		} },
		{ label: 'activate the matching cell with the search panel closed', readOnly: false, closePanel: true, check: (editor: EditorView) => {
			expect(selected(cellEditor(editor)!)).toBe('apple');
		} },
		{ label: 'outline the matching cell of a read-only table with the search panel closed', readOnly: true, closePanel: true, check: (editor: EditorView) => {
			expect(outlinedCells(editor)).toEqual([cellElement(editor, 1, 0)]);
		} },
	])('should $label once an unparsed table is parsed', ({ readOnly, closePanel, check }) => {
		const editor = createUnparsedEditor(readOnly);
		searchFor(editor, 'apple');
		if (closePanel) closeSearchPanel(editor);
		findNext(editor);
		expect(cellEditor(editor)).toBeNull();
		expect(editor.dom.querySelector('.cm-tw-source, .cm-tw-match-current')).toBeNull();
		finishParsing(editor);
		check(editor);
	});

	test('should activate the affected cell when undoing and redoing a search-panel replace', async () => {
		const markdown = 'Intro\n\n| A | B |\n|---|---|\n| apple | pear |';
		const editor = await createEditor(markdown);
		searchFor(editor, 'apple', 'plum');
		findNext(editor);
		withoutParseTimeout(() => replaceNext(editor));
		closeSearchPanel(editor);
		editor.dispatch({ selection: { anchor: 0 } });
		expect(cellEditor(editor)).toBeNull();

		withoutParseTimeout(() => undo(editor));
		expect(editor.state.doc.toString()).toBe(markdown);
		expect(cellEditor(editor)?.state.doc.toString()).toBe('apple');
		expect(cellElement(editor, 1, 0).contains(cellEditor(editor)!.dom)).toBe(true);
		expect(cellEditor(editor)!.hasFocus).toBe(true);

		// Redoing while another cell is active switches to the affected cell.
		clickElement(cellElement(editor, 1, 1));
		withoutParseTimeout(() => redo(editor));
		expect(editor.state.doc.toString()).toBe(markdown.replace('apple', 'plum'));
		expect(cellEditor(editor)?.state.doc.toString()).toBe('plum');
		expect(cellElement(editor, 1, 0).contains(cellEditor(editor)!.dom)).toBe(true);
	});
});
