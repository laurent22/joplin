import addFormattingClasses from './addFormattingClasses';
import replaceBackslashEscapes from './replaceBackslashEscapes';
import replaceFormatCharacters from './replaceFormatCharacters';
import replaceInlineHtml from './replaceInlineHtml';
import replaceLinks from './replaceLinks';

export default [
	replaceFormatCharacters,
	replaceLinks,
	replaceBackslashEscapes,
	addFormattingClasses,
	replaceInlineHtml,
];
