import { EditorSelection, Extension } from '@codemirror/state';
import createTestEditor, { createFocusedTestEditor } from '../../../testing/createTestEditor';
import replaceBackslashEscapes from '../replaceBackslashEscapes';
import replaceBulletLists from '../replaceBulletLists';
import replaceFormatCharacters from '../replaceFormatCharacters';
import replaceInlineHtml from '../replaceInlineHtml';
import replaceLinks from '../replaceLinks';
import visibleEditorText from '../../../testing/visibleEditorText';
import backspaceOnce from '../../../testing/backspaceOnce';
import { focus } from '@joplin/lib/utils/focusHandler';
import { findNext, openSearchPanel, search, SearchQuery, searchPanelOpen, setSearchQuery } from '@codemirror/search';

jest.retryTimes(2);

interface TestCase {
	label: string;
	markdown: string;
	renderedText: string;
	selectionFrom: number;
	selectionTo: number;
	expectedSelectionFrom?: number;
	expectedSelectionTo?: number;
	expectedSyntaxTreeTags: string[];
	extensions: Extension[];
}

const testCases: TestCase[] = [
	{
		label: 'bold text',
		markdown: '**bold**\n',
		renderedText: 'bold',
		selectionFrom: 2,
		selectionTo: 6,
		expectedSelectionFrom: 0,
		expectedSelectionTo: 8,
		expectedSyntaxTreeTags: ['StrongEmphasis'],
		extensions: [replaceFormatCharacters],
	},
	{
		label: 'bold italic text',
		markdown: '***bold italic***\n',
		renderedText: 'bold italic',
		selectionFrom: 3,
		selectionTo: 14,
		expectedSelectionFrom: 0,
		expectedSelectionTo: 17,
		expectedSyntaxTreeTags: ['Emphasis', 'StrongEmphasis'],
		extensions: [replaceFormatCharacters],
	},
	{
		label: 'heading',
		markdown: '# Heading\n',
		renderedText: 'Heading',
		selectionFrom: 2,
		selectionTo: 9,
		expectedSelectionFrom: 0,
		expectedSyntaxTreeTags: ['ATXHeading1'],
		extensions: [replaceFormatCharacters],
	},
	{
		label: 'blockquote',
		markdown: '> Blockquote\n',
		renderedText: 'Blockquote',
		selectionFrom: 2,
		selectionTo: 12,
		expectedSelectionFrom: 0,
		expectedSyntaxTreeTags: ['Blockquote'],
		extensions: [replaceFormatCharacters],
	},
	{
		label: 'link',
		markdown: '[Joplin website](https://joplinapp.org)\n',
		renderedText: 'Joplin website',
		selectionFrom: 1,
		selectionTo: 15,
		expectedSelectionFrom: 0,
		expectedSelectionTo: 39,
		expectedSyntaxTreeTags: ['Link'],
		extensions: [replaceLinks],
	},
	{
		label: 'link with bold text',
		markdown: '[**Joplin website**](https://joplinapp.org)\n',
		renderedText: 'Joplin website',
		selectionFrom: 3,
		selectionTo: 17,
		expectedSelectionFrom: 0,
		expectedSelectionTo: 43,
		expectedSyntaxTreeTags: ['Link', 'StrongEmphasis'],
		extensions: [replaceFormatCharacters, replaceLinks],
	},
	{
		label: 'inline HTML',
		markdown: '<span style="color: red">red text</span>\n',
		renderedText: 'red text',
		selectionFrom: 25,
		selectionTo: 33,
		expectedSelectionFrom: 0,
		expectedSelectionTo: 40,
		expectedSyntaxTreeTags: ['HTMLTag'],
		extensions: [replaceInlineHtml],
	},
	{
		label: 'escaped asterisks',
		markdown: '\\*literal asterisk\\*\n',
		renderedText: '*literal asterisk*',
		selectionFrom: 1,
		selectionTo: 20,
		expectedSelectionFrom: 0,
		expectedSyntaxTreeTags: ['Escape'],
		extensions: [replaceBackslashEscapes],
	},
	{
		label: 'bullet list item',
		markdown: '- item\n',
		renderedText: '- item',
		selectionFrom: 2,
		selectionTo: 6,
		expectedSyntaxTreeTags: ['BulletList'],
		extensions: [replaceBulletLists],
	},
	{
		label: 'bullet list item with selected leading space',
		markdown: '- item\n',
		renderedText: '- item',
		selectionFrom: 1,
		selectionTo: 6,
		expectedSyntaxTreeTags: ['BulletList'],
		extensions: [replaceBulletLists],
	},
];

const directedTestCases = testCases.flatMap(testCase => [
	{
		...testCase,
		direction: 'forward',
		selection: EditorSelection.range(testCase.selectionFrom, testCase.selectionTo),
		expectedSelection: EditorSelection.range(testCase.expectedSelectionFrom ?? testCase.selectionFrom, testCase.expectedSelectionTo ?? testCase.selectionTo),
	},
	{
		...testCase,
		direction: 'backward',
		selection: EditorSelection.range(testCase.selectionTo, testCase.selectionFrom),
		expectedSelection: EditorSelection.range(testCase.expectedSelectionTo ?? testCase.selectionTo, testCase.expectedSelectionFrom ?? testCase.selectionFrom),
	},
]);

// Temporary CI diagnostic. Intermittently, `expect(textContent).toBe('red text')` fails with
// Expected: "red text" / Received: "red text" - visually identical but unequal, so the actual
// string differs by an invisible codepoint (e.g. char code 160/8203 where the healthy value has
// a normal space, 32). This logs the char codes on mismatch to identify it. Remove once diagnosed.
const expectTextContentToBe = (actual: string, expected: string) => {
	if (actual !== expected) {
		// eslint-disable-next-line no-console
		console.error('FLAKE_DIAGNOSTIC', JSON.stringify({
			expectedCodes: [...expected].map(character => character.charCodeAt(0)),
			actualCodes: [...actual].map(character => character.charCodeAt(0)),
		}));
	}
	expect(actual).toBe(expected);
};

describe('makeInlineReplaceExtension', () => {
	beforeAll(() => {
		jest.useFakeTimers({ advanceTimers: true });
	});

	it('should keep Markdown rendered while unfocused and reveal selected syntax on focus', async () => {
		const editor = await createTestEditor('**bold**', EditorSelection.cursor(0), ['StrongEmphasis'], [replaceFormatCharacters]);
		const otherInput = document.createElement('input');
		document.body.append(editor.dom, otherInput);
		try {
			expect(visibleEditorText(editor)).toBe('bold');
			focus('makeInlineReplaceExtension.test', editor);
			await jest.runAllTimersAsync();
			expect(visibleEditorText(editor)).toBe('**bold**');
			focus('makeInlineReplaceExtension.test', otherInput);
			await jest.runAllTimersAsync();
			expect(visibleEditorText(editor)).toBe('bold');
			editor.dispatch({ selection: EditorSelection.range(0, 4) });
			expect(visibleEditorText(editor)).toBe('bold');
			focus('makeInlineReplaceExtension.test', editor);
			await jest.runAllTimersAsync();
			expect(visibleEditorText(editor)).toBe('**bold**');
		} finally {
			editor.destroy();
			otherInput.remove();
		}
	});

	it.each([
		{ markdown: '[label](https://example.com)', query: 'example', renderedText: 'label', tags: ['Link'], extensions: [replaceLinks] },
		{ markdown: '<span style="color: red">text</span>', query: 'color', renderedText: 'text', tags: ['HTMLTag'], extensions: [replaceInlineHtml] },
	])('should show a search match in hidden syntax for $markdown', async ({ markdown, query, renderedText, tags, extensions }) => {
		const matchFrom = markdown.indexOf(query);
		const editor = await createTestEditor(markdown, EditorSelection.range(matchFrom, matchFrom + query.length), tags, [...extensions, search()]);
		document.body.appendChild(editor.dom);
		try {
			expect(editor.hasFocus).toBe(false);
			expect(visibleEditorText(editor)).toBe(renderedText);
			openSearchPanel(editor);
			expect(searchPanelOpen(editor.state)).toBe(true);
			expect(editor.hasFocus).toBe(false);
			expect(visibleEditorText(editor)).toBe(markdown);
			editor.dispatch({ effects: setSearchQuery.of(new SearchQuery({ search: query })) });
			editor.dispatch({ selection: EditorSelection.cursor(markdown.length) });
			findNext(editor);
			expect(editor.state.selection.main.from).toBe(matchFrom);
			expect(editor.state.selection.main.to).toBe(matchFrom + query.length);
			expect(editor.hasFocus).toBe(false);
			expect(visibleEditorText(editor)).toBe(markdown);
		} finally {
			editor.destroy();
		}
	});

	it('should keep the old cursor line rendered while focusing an editor during a click', async () => {
		const editor = await createTestEditor('# Title', EditorSelection.cursor(0), ['ATXHeading1'], [replaceFormatCharacters]);
		document.body.appendChild(editor.dom);
		try {
			expect(editor.hasFocus).toBe(false);
			expect(visibleEditorText(editor)).toBe('Title');
			editor.dom.dispatchEvent(new MouseEvent('mousedown', { button: 0 }));
			focus('makeInlineReplaceExtension.test', editor);
			await jest.runAllTimersAsync();
			expect(editor.hasFocus).toBe(true);
			expect(visibleEditorText(editor)).toBe('Title');
			editor.dom.ownerDocument.dispatchEvent(new MouseEvent('mouseup', { button: 0 }));
			await jest.runAllTimersAsync();
			expect(visibleEditorText(editor)).toBe('# Title');
		} finally {
			editor.destroy();
		}
	});

	it.each(directedTestCases)('should include Markdown syntax for $label in a $direction mouse selection', async ({
		markdown, renderedText, selection, expectedSelection, expectedSyntaxTreeTags, extensions,
	}) => {
		const editor = await createFocusedTestEditor(
			markdown,
			EditorSelection.cursor(markdown.length),
			expectedSyntaxTreeTags,
			extensions,
		);

		try {
			editor.dom.dispatchEvent(new MouseEvent('mousedown', { button: 0 }));
			editor.dispatch({ selection, userEvent: 'select.pointer' });
			jest.runAllTimers();

			const initialSelection = {
				anchor: selection.anchor,
				head: selection.head,
			};
			expect(editor.state.selection.main).toMatchObject(initialSelection);
			expectTextContentToBe(visibleEditorText(editor), renderedText);

			editor.dom.ownerDocument.dispatchEvent(new MouseEvent('mouseup', { button: 0 }));
			await jest.runAllTimersAsync();

			expect(editor.state.selection.main).toMatchObject(expectedSelection);
			expectTextContentToBe(visibleEditorText(editor), markdown.trimEnd());
		} finally {
			editor.destroy();
		}
	});

	it('should update markdown decorations when the mouse is down and the document changes', async () => {
		const markdown = '**test**...';
		const initialSelection = EditorSelection.cursor(markdown.length);
		const editor = await createFocusedTestEditor(
			'**test**...',
			initialSelection,
			['StrongEmphasis'],
			[replaceFormatCharacters],
		);

		try {
			editor.dom.dispatchEvent(new MouseEvent('mousedown', { button: 0 }));
			editor.dispatch({ selection: initialSelection, userEvent: 'select.pointer' });
			jest.runAllTimers();

			expectTextContentToBe(visibleEditorText(editor), 'test...');

			backspaceOnce(editor);
			expectTextContentToBe(visibleEditorText(editor), 'test..');
			backspaceOnce(editor);
			expectTextContentToBe(visibleEditorText(editor), 'test.');
			backspaceOnce(editor);
			expectTextContentToBe(visibleEditorText(editor), '**test**');

			editor.dom.ownerDocument.dispatchEvent(new MouseEvent('mouseup', { button: 0 }));
			await jest.runAllTimersAsync();

			expectTextContentToBe(visibleEditorText(editor), '**test**');
		} finally {
			editor.destroy();
		}
	});
});
