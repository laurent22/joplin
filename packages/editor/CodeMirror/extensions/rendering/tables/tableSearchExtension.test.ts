import { blur, focus } from '@joplin/lib/utils/focusHandler';
import { markdown as markdownLanguage } from '@codemirror/lang-markdown';
import { GFM as GithubFlavoredMarkdownExt } from '@lezer/markdown';
import { syntaxTreeAvailable } from '@codemirror/language';
import { EditorState } from '@codemirror/state';
import { redo, undo, undoDepth } from '@codemirror/commands';
import { closeSearchPanel, findNext, findPrevious, openSearchPanel, replaceAll, replaceNext, searchPanelOpen, selectMatches, SearchQuery, setSearchQuery } from '@codemirror/search';
import { EditorView } from '@codemirror/view';
import inlineRenderingExtensions from '../inlineRenderingExtensions';
import renderTables from '../renderTables';
import editorSettingsExtension, { setEditorSettingsEffect } from '../../editorSettingsExtension';
import searchExtension from '../../searchExtension';
import createEditorSettings from '../../../../testing/createEditorSettings';
import visibleEditorText from '../../../testing/visibleEditorText';
import { cellEditor, cellElement, cleanupEditors, clickElement, createEditor, finishParsing, nextFrame, pressKey, trackEditor, type, withoutParseTimeout } from '../../../testing/tableTestUtils';

const searchFor = (editor: EditorView, search: string, replace?: string, regexp = false) => {
	openSearchPanel(editor);
	editor.dispatch({ effects: setSearchQuery.of(new SearchQuery({ search, replace, regexp })) });
};

const selected = (editor: EditorView) => {
	const { from, to } = editor.state.selection.main;
	return editor.state.sliceDoc(from, to);
};

const outlinedCells = (editor: EditorView) => [...editor.dom.querySelectorAll('.cm-tw-match-current')];
const tintedElements = (editor: EditorView) => [...editor.dom.querySelectorAll('.cm-tw-match-background')];
const searchInput = (editor: EditorView) => editor.dom.querySelector<HTMLInputElement>('.cm-search input')!;

const unparsedMarkdown = `${'paragraph\n\n'.repeat(500)}| A | B |\n|---|---|\n| apple | pineapple |`;

const createUnparsedEditor = (readOnly = false) => {
	const editor = trackEditor(new EditorView({
		doc: unparsedMarkdown,
		extensions: [
			markdownLanguage({ extensions: [GithubFlavoredMarkdownExt] }),
			editorSettingsExtension({ ...createEditorSettings(1), useExternalSearch: true }),
			...(readOnly ? [EditorState.readOnly.of(true)] : []),
			renderTables({ resolveImageSrc: async () => '', openLink: () => {} }),
		],
	}));
	document.body.appendChild(editor.dom);
	expect(syntaxTreeAvailable(editor.state, unparsedMarkdown.length)).toBe(false);
	return editor;
};

// jsdom provides DOM ranges but no Custom Highlight API.
const withHighlights = async (run: (ranges: ()=> Range[])=> Promise<void>) => {
	const css = Object.getOwnPropertyDescriptor(window, 'CSS');
	const highlight = Object.getOwnPropertyDescriptor(window, 'Highlight');
	const highlights = new Map<string, Set<Range>>();
	Object.defineProperty(window, 'CSS', { configurable: true, value: { ...window.CSS, highlights } });
	Object.defineProperty(window, 'Highlight', { configurable: true, value: Set });
	try {
		await run(() => [...highlights.get('joplin-table-search') ?? []]);
	} finally {
		if (css) Object.defineProperty(window, 'CSS', css);
		else Reflect.deleteProperty(window, 'CSS');
		if (highlight) Object.defineProperty(window, 'Highlight', highlight);
		else Reflect.deleteProperty(window, 'Highlight');
	}
};

const captureScrolls = (run: (scrolled: Element[])=> void) => {
	const scrolled: Element[] = [];
	const original = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollIntoView');
	Object.defineProperty(Element.prototype, 'scrollIntoView', {
		configurable: true,
		value(this: Element) { scrolled.push(this); },
	});
	try {
		run(scrolled);
	} finally {
		if (original) Object.defineProperty(Element.prototype, 'scrollIntoView', original);
		else Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
	}
};

describe('tableSearchExtension', () => {
	afterEach(cleanupEditors);

	test('should activate the current cell as the Find query changes and keep focus in Find', () => withHighlights(async ranges => {
		const editor = await createEditor('Intro\n\n| A | B |\n|---|---|\n| **apple** | [apricot](url) |', {
			extensions: [searchExtension(() => {}, { ...createEditorSettings(1), useExternalSearch: false })],
		});
		openSearchPanel(editor);
		const input = searchInput(editor);
		focus('tableSearchExtension.test', input);
		editor.dispatch({ effects: setSearchQuery.of(new SearchQuery({ search: 'ap' })) });
		await nextFrame();
		expect(selected(cellEditor(editor)!)).toBe('ap');
		const activeMatch = () => editor.dom.querySelector('.cm-tw-active.cm-tw-match-current');
		expect(activeMatch()).toBe(cellElement(editor, 1, 0));
		expect(ranges().map(range => range.toString())).toEqual(['ap']);
		editor.dispatch({ effects: setSearchQuery.of(new SearchQuery({ search: 'apr' })) });
		await nextFrame();
		expect(selected(cellEditor(editor)!)).toBe('apr');
		expect(activeMatch()).toBe(cellElement(editor, 1, 1));
		expect(document.activeElement).toBe(input);
		closeSearchPanel(editor);
		expect(activeMatch()).toBeNull();
		expect(cellEditor(editor)!.hasFocus).toBe(true);
	}));

	test('should leave focus with external Find until it closes or the user clicks a cell', async () => {
		const settings = { ...createEditorSettings(1), useExternalSearch: true };
		const editor = await createEditor('| A | B |\n|---|---|\n| apple | pineapple |', {
			settings,
			extensions: [searchExtension(() => {}, settings)],
		});
		searchFor(editor, 'apple', 'pear');
		await nextFrame();
		expect(selected(cellEditor(editor)!)).toBe('apple');
		expect(cellEditor(editor)!.hasFocus).toBe(false);

		findNext(editor);
		expect(cellEditor(editor)!.state.doc.toString()).toBe('pineapple');
		expect(cellEditor(editor)!.hasFocus).toBe(false);
		replaceNext(editor);
		expect(cellEditor(editor)!.state.doc.toString()).toBe('apple');
		expect(cellEditor(editor)!.hasFocus).toBe(false);

		closeSearchPanel(editor);
		expect(cellEditor(editor)!.hasFocus).toBe(true);
		expect(selected(cellEditor(editor)!)).toBe('apple');

		blur('tableSearchExtension.test', cellEditor(editor)!.contentDOM);
		openSearchPanel(editor);
		expect(cellEditor(editor)!.hasFocus).toBe(false);
		clickElement(cellElement(editor, 1, 1));
		expect(searchPanelOpen(editor.state)).toBe(true);
		expect(cellEditor(editor)!.hasFocus).toBe(true);
		closeSearchPanel(editor);
		pressKey(cellEditor(editor)!, 'F3');
		expect(selected(cellEditor(editor)!)).toBe('apple');
		expect(cellEditor(editor)!.hasFocus).toBe(true);
	});

	test('should restore repeated highlights after navigating away from a cell', () => withHighlights(async ranges => {
		const editor = await createEditor('|A|B|\n|---|---|\n|**apple** apple|[apple](url)|');
		searchFor(editor, 'ppl');
		editor.dispatch({ effects: setEditorSettingsEffect.of(createEditorSettings(1)) });
		const highlightedIn = (column: number) => ranges()
			.filter(range => cellElement(editor, 1, column).contains(range.startContainer))
			.map(range => range.toString());
		expect(highlightedIn(0)).toEqual(['ppl', 'ppl']);
		findNext(editor);
		expect(highlightedIn(0)).toEqual([]);
		expect(highlightedIn(1)).toEqual(['ppl']);
		findNext(editor);
		findNext(editor);
		expect(highlightedIn(0)).toEqual(['ppl', 'ppl']);
		expect(highlightedIn(1)).toEqual([]);
		closeSearchPanel(editor);
		expect(ranges()).toHaveLength(0);
	}));

	test('should follow matches across the delimiter and ragged rows', () => withHighlights(async ranges => {
		const editor = await createEditor('Intro\n\n| A | B | hit1 |\n|---|---|---|\n| hit2 hit3 |\n| x | y | z |\n| hit4 | | hit5 |');
		searchFor(editor, 'hit[1-5]|---|[|]', undefined, true);
		expect(ranges().map(range => range.toString())).toEqual(['hit1', 'hit2', 'hit3', 'hit4', 'hit5']);
		expect(tintedElements(editor)).toEqual([]);
	}));

	test('should map matches across formatting, breaks and escaped pipes', () => withHighlights(async ranges => {
		const editor = await createEditor('|A|B|\n|---|---|\n|one **two**<br>three\\|four|[link](hidden)|');
		searchFor(editor, 'ne **two**<br>three\\|fo');
		expect(ranges().map(range => range.toString())).toEqual(['ne ', 'two', 'three', '|', 'fo']);
	}));

	test.each([
		{ label: 'a link destination that repeats the label', content: 'see [hidden](hidden)', search: 'hidden', selector: 'a', visible: ['hidden'] },
		{ label: 'a nested construct', content: '**one [two](hidden)**', search: 'hidden', selector: 'strong a' },
		{ label: 'a line break', content: 'one<br>two', search: '<br>', selector: null },
	])('should mark the innermost construct, or else the cell, when a match is hidden in $label', ({ content, search, selector, visible = [] }) => withHighlights(async ranges => {
		const editor = await createEditor(`| A | B |\n|---|---|\n| ${content} | other |`);
		const cell = cellElement(editor, 1, 0);
		searchFor(editor, search);
		const expected = selector ? cell.querySelector(selector) : cell;
		expect(expected).not.toBeNull();
		expect(tintedElements(editor)).toEqual([expected]);
		expect(ranges().map(range => range.toString())).toEqual(visible);
		closeSearchPanel(editor);
		expect(tintedElements(editor)).toEqual([]);
	}));

	test.each([
		{ label: 'repeated siblings', content: '**a** **b** **c**', search: '**', regexp: false, selectors: ['strong'] },
		{ label: 'nested siblings before a closing outer tag', content: '<sup>[a](u1) [b](u2)</sup>', search: 'u1|u2|</sup>', regexp: true, selectors: ['sup', 'a'] },
		{ label: 'a boundary-spanning match before an inner match', content: 'a<br>**foo**', search: '<br>\\*\\*|\\*\\*', regexp: true, selectors: [null, 'strong'] },
	])('should mark all containing constructs for $label', ({ content, search, regexp, selectors }) => withHighlights(async () => {
		const editor = await createEditor(`| A | B |\n|---|---|\n| ${content} | other |`);
		const cell = cellElement(editor, 1, 0);
		searchFor(editor, search, undefined, regexp);
		const expected = selectors.flatMap(selector => selector ? [...cell.querySelectorAll(selector)] : [cell]);
		expect(tintedElements(editor)).toEqual(expected);
	}));

	test('should keep highlights in other editors when replacing matches or destroying an editor', () => withHighlights(async ranges => {
		const first = await createEditor('|A|B|\n|---|---|\n|apple|pear|');
		const second = await createEditor('|A|B|\n|---|---|\n|orange|pear|');
		searchFor(first, 'apple', 'plum');
		searchFor(second, 'orange');
		expect(ranges().map(range => range.toString())).toEqual(['apple', 'orange']);
		replaceAll(first);
		expect(ranges().map(range => range.toString())).toEqual(['orange']);
		searchFor(first, 'plum');
		second.destroy();
		expect(ranges().map(range => range.toString())).toEqual(['plum']);
		closeSearchPanel(first);
	}));

	test('should sync Find visibility and selection marking in the active cell', async () => {
		const editor = await createEditor('| A | B |\n|---|---|\n| **apple** | pear |');
		searchFor(editor, 'pp');
		const input = searchInput(editor);
		focus('tableSearchExtension.test', input);
		findNext(editor);
		const nested = cellEditor(editor)!;
		const marked = () => nested.dom.querySelector('.cm-searchMatch-selected')?.textContent;
		expect(visibleEditorText(nested)).toBe('**apple**');
		expect(marked()).toBe('pp');

		blur('tableSearchExtension.test', input);
		closeSearchPanel(editor);
		expect(visibleEditorText(nested)).toBe('apple');
		expect(marked()).toBeUndefined();
		expect(selected(nested)).toBe('pp');
	});

	test('should navigate hidden Markdown matches within a cell without normalizing the table', async () => {
		const markdown = '|A|B|\n|---|---|\n|[link](apple)<br>apple|apple|\n|short|';
		const editor = await createEditor(markdown, { extensions: [inlineRenderingExtensions, EditorView.lineWrapping] });
		searchFor(editor, 'apple');
		findNext(editor);
		expect(selected(cellEditor(editor)!)).toBe('apple');
		expect(visibleEditorText(cellEditor(editor)!)).toContain('apple');
		expect(cellEditor(editor)!.state.selection.main.from).toBe('[link]('.length);
		findPrevious(editor);
		expect(cellElement(editor, 1, 1).contains(cellEditor(editor)!.dom)).toBe(true);
		findNext(editor);
		findNext(editor);
		expect(editor.state.selection.main.from).toBe(markdown.indexOf('<br>') + 4);
		expect(editor.state.doc.toString()).toBe(markdown);
		expect(undoDepth(editor.state)).toBe(0);
	});

	test('should keep a match on part of a line break selected when the cell takes focus', async () => {
		const markdown = '| A | B |\n|---|---|\n| one<br>two | br |';
		const editor = await createEditor(markdown);
		searchFor(editor, 'br');
		focus('tableSearchExtension.test', searchInput(editor));
		findNext(editor);
		closeSearchPanel(editor);
		expect(cellEditor(editor)!.hasFocus).toBe(true);
		const { main } = editor.state.selection;
		expect([main.from, main.to]).toEqual([markdown.indexOf('br'), markdown.indexOf('br') + 2]);

		pressKey(cellEditor(editor)!, 'F3');
		expect(editor.state.selection.main.from).toBe(markdown.lastIndexOf('br'));
		pressKey(cellEditor(editor)!, 'F3');
		expect(editor.state.selection.main.from).toBe(markdown.indexOf('br'));
		pressKey(cellEditor(editor)!, 'F3');
		expect(editor.state.selection.main.from).toBe(markdown.lastIndexOf('br'));
	});

	test('should search the whole document from inside the nested editor with closed-panel shortcuts', async () => {
		const editor = await createEditor('| A | B |\n|---|---|\n| apple | apple |\n\napple');
		searchFor(editor, 'apple');
		closeSearchPanel(editor);
		focus('tableSearchExtension.test', editor);
		findNext(editor);
		pressKey(cellEditor(editor)!, 'F3');
		expect(cellElement(editor, 1, 1).contains(cellEditor(editor)!.dom)).toBe(true);
		pressKey(cellEditor(editor)!, 'F3', { shiftKey: true });
		expect(cellElement(editor, 1, 0).contains(cellEditor(editor)!.dom)).toBe(true);
		pressKey(cellEditor(editor)!, 'F3', { shiftKey: true });
		expect(cellEditor(editor)).toBeNull();
		expect(editor.hasFocus).toBe(true);
		expect(selected(editor)).toBe('apple');
		expect(searchPanelOpen(editor.state)).toBe(false);
		findNext(editor);
		pressKey(cellEditor(editor)!, 'f', { ctrlKey: true });
		expect(searchPanelOpen(editor.state)).toBe(true);
		expect(selected(cellEditor(editor)!)).toBe('apple');
	});

	const selectMatchAtTableEdge = async (source: string) => {
		const editor = await createEditor(source);
		searchFor(editor, 'apple');
		closeSearchPanel(editor);
		findNext(editor);
		expect(editor.state.doc.toString()).toBe(source);
		expect(selected(cellEditor(editor)!)).toBe('apple');
		return editor;
	};

	test('should restore the selected match after undoing an edit at the start of an unpadded table', async () => {
		const source = 'apple|B\n---|---\nx|y';
		const editor = await selectMatchAtTableEdge(source);
		type(cellEditor(editor)!, 'pear');
		expect(cellEditor(editor)!.state.doc.toString()).toBe('pear');
		expect(cellEditor(editor)!.hasFocus).toBe(true);
		undo(editor);
		expect(editor.state.doc.toString()).toBe(source);
		expect(selected(cellEditor(editor)!)).toBe('apple');
		redo(editor);
		expect(cellEditor(editor)!.state.doc.toString()).toBe('pear');
		expect(cellEditor(editor)!.hasFocus).toBe(true);
	});

	test('should keep focus when deleting a match at the end of an unpadded table', async () => {
		const editor = await selectMatchAtTableEdge('A|B\n---|---\nx|apple');
		type(cellEditor(editor)!, '');
		expect(editor.state.doc.toString()).toBe('| A   | B   |\n| --- | --- |\n| x   |     |');
		expect(cellEditor(editor)!.hasFocus).toBe(true);
	});

	test('should fall back to tinting matching cells when the Custom Highlight API is unavailable', async () => {
		const editor = await createEditor('| A | B |\n|---|---|\n| [link](apple) | pear |\n\n| C | D |\n|---|---|\n| apple | plum |');
		const widgets = [...editor.dom.querySelectorAll('.cm-tw')];
		searchFor(editor, 'apple');
		const matches = tintedElements(editor);
		expect(matches).toEqual(widgets.map(widget => widget.querySelector('td')));
		closeSearchPanel(editor);
		expect(tintedElements(editor)).toEqual([]);
	});

	test.each([
		{ search: 'apple|', cells: [[1, 0]] },
		{ search: 'z*', cells: [] },
	])('should ignore empty matches of the regular expression $search', async ({ search, cells }) => {
		const editor = await createEditor('| A | B |\n|---|---|\n| apple | pear |');
		openSearchPanel(editor);
		editor.dispatch({ effects: setSearchQuery.of(new SearchQuery({ search, regexp: true })) });
		expect(tintedElements(editor)).toEqual(cells.map(([row, column]) => cellElement(editor, row, column)));
	});

	test.each([
		{ label: 'an editable match', readOnly: false, navigate: findNext },
		{ label: 'a read-only match', readOnly: true, navigate: findNext },
		{ label: 'the match after a replaced one', readOnly: false, navigate: replaceNext },
	])('should scroll to $label', async ({ readOnly, navigate }) => {
		const editor = await createEditor('| A | B |\n|---|---|\n| apple | apple |', { readOnly });
		searchFor(editor, 'apple', 'plum');
		const input = searchInput(editor);
		focus('tableSearchExtension.test', input);
		findNext(editor);

		captureScrolls(scrolled => {
			navigate(editor);
			expect(scrolled).toContain(cellElement(editor, 1, 1));
			expect(document.activeElement).toBe(input);
		});
	});

	test('should not outline or scroll on non-matching selections or table rebuilds while Find is open', async () => {
		const editor = await createEditor('Intro\n\n| A | B |\n|---|---|\n| apple | pear |');
		searchFor(editor, 'apple');
		captureScrolls(scrolled => {
			editor.dispatch({ selection: { anchor: 0, head: editor.state.doc.length } });
			expect(outlinedCells(editor)).toEqual([]);
			expect(scrolled).toEqual([]);

			clickElement(cellElement(editor, 1, 1));
			expect(outlinedCells(editor)).toEqual([]);
		});

		const readOnly = await createEditor('| A | B |\n|---|---|\n| apple | pear |', { readOnly: true });
		searchFor(readOnly, 'apple');
		findNext(readOnly);
		captureScrolls(scrolled => {
			readOnly.dispatch({ effects: setEditorSettingsEffect.of(createEditorSettings(1)) });
			expect(outlinedCells(readOnly)).toEqual([cellElement(readOnly, 1, 0)]);
			expect(scrolled).toEqual([]);
		});
	});

	test('should keep highlighting the other matches in the active cell', async () => {
		const editor = await createEditor('| A | B |\n|---|---|\n| apple **apple**<br>pineapple | apple |');
		searchFor(editor, 'apple');
		findNext(editor);
		const highlightedText = () => [...cellEditor(editor)!.dom.querySelectorAll('.cm-searchMatch')]
			.map(match => match.textContent);
		expect(highlightedText()).toEqual(['apple', 'apple', 'apple']);

		searchFor(editor, 'pine');
		expect(highlightedText()).toEqual(['pine']);
		closeSearchPanel(editor);
		expect(highlightedText()).toEqual([]);
	});

	test('should follow the next result without reformatting the table when replacing a match', async () => {
		const markdown = '|A|B|\n|---|---|\n|apple|apple|';
		const editor = await createEditor(markdown);
		searchFor(editor, 'apple', 'plum');
		findNext(editor);
		replaceNext(editor);
		expect(editor.state.doc.toString()).toBe(markdown.replace('apple', 'plum'));
		expect(selected(editor)).toBe('apple');
		expect(selected(cellEditor(editor)!)).toBe('apple');
		expect(outlinedCells(editor)).toEqual([cellElement(editor, 1, 1)]);
		expect(tintedElements(editor)).toEqual([]);
		closeSearchPanel(editor);
		expect(selected(cellEditor(editor)!)).toBe('apple');
	});

	test.each([
		{ label: 'a pipe', replace: 'a|b', expected: [['A', 'B', ''], ['a', 'b', 'mid'], ['apple', 'x', '']] },
		{ label: 'a line break', replace: 'a\\nb', expected: [['A', 'B'], ['a', ''], ['b', 'mid'], ['apple', 'x']] },
	])('should update the rendered cells when a replacement adds $label', async ({ replace, expected }) => {
		const editor = await createEditor('| A | B |\n|---|---|\n| apple | mid |\n| apple | x |');
		searchFor(editor, 'apple', replace);
		findNext(editor);
		const renderedCells = () => [...editor.dom.querySelectorAll<HTMLTableRowElement>('.cm-tw tr')]
			.map(row => [...row.cells].map(cell => cell.querySelector('.cm-tw-text')!.textContent));
		const original = renderedCells();
		const expectReplaced = () => {
			expect(renderedCells()).toEqual(expected);
			expect(selected(cellEditor(editor)!)).toBe('apple');
			expect(cellElement(editor, expected.length - 1, 0).contains(cellEditor(editor)!.dom)).toBe(true);
		};
		withoutParseTimeout(() => replaceNext(editor));
		expectReplaced();
		withoutParseTimeout(() => undo(editor));
		expect(renderedCells()).toEqual(original);
		withoutParseTimeout(() => redo(editor));
		expectReplaced();
	});

	const boundaryMarkdown = 'Intro\n\n| A | B |\n|---|---|\n| apple | pear |\n\nOutro';

	test.each([
		{ label: 'spans cells', query: 'apple \\| pear', match: 'apple | pear', cell: [1, 0] as const },
		{ label: 'ends outside the table', query: 'pear \\|\\n\\nOutro', match: 'pear |\n\nOutro', cell: [1, 1] as const },
		{ label: 'starts before the table', query: 'Intro\\n\\n\\| A', match: 'Intro\n\n| A', cell: [0, 0] as const },
		{ label: 'ends at the table start', query: 'Intro\\n\\n', match: 'Intro\n\n', cell: null },
		{ label: 'starts at the table end', query: '\\n\\nOutro', match: '\n\nOutro', cell: null },
	])('should keep a match that $label in the root selection and outline the first overlapping cell, if any', async ({ query, match, cell }) => {
		const editor = await createEditor(boundaryMarkdown);
		searchFor(editor, query, undefined, true);
		expect(tintedElements(editor)).toEqual([]);
		findNext(editor);
		expect(cellEditor(editor)).toBeNull();
		expect(selected(editor)).toBe(match);
		expect(outlinedCells(editor)).toEqual(cell ? [cellElement(editor, cell[0], cell[1])] : []);
		closeSearchPanel(editor);
		expect(outlinedCells(editor)).toEqual([]);
	});

	test('should outline the current read-only match while Find is open', async () => {
		const readOnly = await createEditor('| A | B |\n|---|---|\n| apple | apple |', { readOnly: true });
		searchFor(readOnly, 'apple');
		findNext(readOnly);
		expect(cellEditor(readOnly)).toBeNull();
		expect(selected(readOnly)).toBe('apple');
		expect(outlinedCells(readOnly)).toEqual([cellElement(readOnly, 1, 0)]);
		findNext(readOnly);
		expect(outlinedCells(readOnly)).toEqual([cellElement(readOnly, 1, 1)]);
		closeSearchPanel(readOnly);
		expect(outlinedCells(readOnly)).toEqual([]);
	});

	test.each([true, false])('should activate a match in a table once it is parsed and show secondary highlights only with Find open (open=%s)', open => {
		const editor = createUnparsedEditor();
		searchFor(editor, 'apple');
		if (!open) closeSearchPanel(editor);
		findNext(editor);
		expect(cellEditor(editor)).toBeNull();
		finishParsing(editor);
		expect(selected(cellEditor(editor)!)).toBe('apple');
		expect(cellEditor(editor)!.hasFocus).toBe(!open);
		expect(tintedElements(editor).includes(cellElement(editor, 1, 1))).toBe(open);
	});

	test('should outline a read-only match once the table is parsed', () => {
		const editor = createUnparsedEditor(true);
		searchFor(editor, 'apple');
		findNext(editor);
		expect(outlinedCells(editor)).toEqual([]);
		finishParsing(editor);
		expect(outlinedCells(editor)).toEqual([cellElement(editor, 1, 0)]);
	});

	test('should keep only the selection in the open cell when closing Find after selecting all matches', async () => {
		const editor = await createEditor('| A | B |\n|---|---|\n| apple | x |\n\napple', { extensions: [EditorState.allowMultipleSelections.of(true)] });
		searchFor(editor, 'apple');
		focus('tableSearchExtension.test', searchInput(editor));
		findNext(editor);
		selectMatches(editor);
		expect(editor.state.selection.ranges).toHaveLength(2);
		closeSearchPanel(editor);
		expect(cellEditor(editor)!.hasFocus).toBe(true);
		expect(editor.state.selection.ranges).toHaveLength(1);
		expect(selected(editor)).toBe('apple');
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
