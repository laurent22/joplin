import { syntaxTree } from '@codemirror/language';
import { EditorSelection } from '@codemirror/state';
import createTestEditor from '../../../testing/createTestEditor';
import referenceLinkStateField from '../referenceLinksStateField';
import getUrlAtPosition from './getUrlAtPosition';

describe('getUrlAtPosition', () => {
	test.each([
		{ label: 'a URL label', doc: '[https://a.com/x](https://b.com/y)', clickOn: 'a.com', expected: 'https://b.com/y' },
		{ label: 'the bracket before a URL label', doc: '[https://a.com/x](https://b.com/y)', clickOn: '[', expected: 'https://b.com/y' },
		{ label: 'the destination', doc: '[https://a.com/x](https://b.com/y)', clickOn: 'b.com', expected: 'https://b.com/y' },
		{ label: 'a formatted URL label', doc: '[**https://a.com/x**](https://b.com/y)', clickOn: 'a.com', expected: 'https://b.com/y' },
		{ label: 'a URL label of a reference link', doc: '[https://a.com/x][ref]\n\n[ref]: https://b.com/y', clickOn: 'a.com', expected: 'https://b.com/y' },
		{ label: 'a bracketed URL without a definition', doc: '[https://a.com/x]', clickOn: 'a.com', expected: 'https://a.com/x' },
		{ label: 'a bare URL', doc: 'See https://a.com/x', clickOn: 'a.com', expected: 'https://a.com/x' },
	])('should resolve $label', async ({ doc, clickOn, expected }) => {
		const editor = await createTestEditor(doc, EditorSelection.cursor(0), [], [referenceLinkStateField]);
		const position = doc.indexOf(clickOn) + 1;

		expect(getUrlAtPosition(position, syntaxTree(editor.state), editor.state)?.url).toBe(expected);
	});
});
