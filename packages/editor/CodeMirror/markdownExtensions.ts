import { html } from '@codemirror/lang-html';
import { markdown } from '@codemirror/lang-markdown';
import lookUpLanguage from './utils/markdown/codeBlockLanguages/lookUpLanguage';
import { Autolink, Strikethrough, GFM as GitHubFlavoredMarkdownExtension } from '@lezer/markdown';
import markdownMathExtension, { inlineMathConfig } from './extensions/markdownMathExtension';
import markdownHighlightExtension, { markdownInsertExtension } from './extensions/markdownHighlightExtension';
import markdownFrontMatterExtension from './extensions/markdownFrontMatterExtension';
import { EditorSettings } from '../types';

export const markdownOpeningBrackets = '`([{\'"‘“（《「『【〔〖〘〚'.split('');

const markdownExtensions = (settings: EditorSettings | null, inlineOnly: boolean) => [
	// Table cell lines are separated by <br> in the note, so block syntax is treated as literal text.
	inlineOnly ? [
		Autolink, Strikethrough,
		{ remove: [
			'LinkReference', 'IndentedCode', 'FencedCode', 'Blockquote', 'HorizontalRule',
			'BulletList', 'OrderedList', 'ATXHeading', 'HTMLBlock', 'SetextHeading',
		] },
	] : [GitHubFlavoredMarkdownExtension, markdownFrontMatterExtension],
	settings?.markdownMarkEnabled ? markdownHighlightExtension : [],
	settings?.markdownInsertEnabled ? markdownInsertExtension : [],
	settings?.katexEnabled ? (inlineOnly ? inlineMathConfig : markdownMathExtension) : [],
];

// The main editor and the table cell editor supply their own keymaps.
export const markdownLanguageExtension = (settings: EditorSettings, inlineOnly: boolean) => {
	return markdown({
		extensions: markdownExtensions(settings, inlineOnly),
		codeLanguages: lookUpLanguage,
		addKeymap: false,
		...(!settings.autocompleteMarkup && {
			completeHTMLTags: false,
			htmlTagLanguage: html({ matchClosingTags: false, autoCloseTags: false }),
		}),
	});
};

export default markdownExtensions;
