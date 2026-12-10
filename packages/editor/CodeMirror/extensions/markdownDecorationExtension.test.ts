import { EditorSelection } from '@codemirror/state';
import createTestEditor from '../testing/createTestEditor';
import decoratorExtension from './markdownDecorationExtension';

jest.retryTimes(2);

describe('markdownDecorationExtension', () => {
	test.each([
		['# Heading\n\nOrdinary text', 'ATXHeading1', '# Heading'],
		['Heading\n=======\n\nOrdinary text', 'SetextHeading1', 'Heading'],
	])('keeps %s from setting the default line height', async (editorText, headingType, headingText) => {
		const editor = await createTestEditor(
			editorText,
			EditorSelection.cursor(editorText.length),
			[headingType],
			[decoratorExtension],
		);
		const heading = editor.contentDOM.querySelector('.cm-headerLine');
		const measureGuard = heading.querySelector<HTMLElement>('[aria-hidden="true"]');
		expect(heading.textContent).toBe(headingText);
		expect(measureGuard.style.display).toBe('none');
	});

	it('should highlight code blocks within tables', async () => {
		// Regression test for https://github.com/laurent22/joplin/issues/9477
		const editorText = `
left    | right
--------|-------
\`foo\` | bar  
		`;
		const editor = await createTestEditor(
			editorText,

			// Put the initial cursor at the start of "foo"
			EditorSelection.cursor(editorText.indexOf('foo')),

			['TableRow', 'InlineCode'],
			[decoratorExtension],
		);

		const codeBlock = editor.contentDOM.querySelector('.cm-inlineCode');

		expect(codeBlock.textContent).toBe('`foo`');
		expect(codeBlock.parentElement.classList.contains('.cm-tableRow'));
	});

	test.each([
		0,
		'before ++'.length + 1,
	])('should decorate ++insert++ spans when the caret is at %i', async cursorPos => {
		const editorText = 'before ++inserted++ after';
		const editor = await createTestEditor(
			editorText,
			EditorSelection.cursor(cursorPos),
			['Insert'],
			[decoratorExtension],
		);

		const insertSpan = editor.contentDOM.querySelector('.cm-insert');
		expect(insertSpan).not.toBeNull();
		expect(insertSpan?.textContent).toContain('inserted');
	});
});
