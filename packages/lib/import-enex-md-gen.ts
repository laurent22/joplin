import markdownUtils from './markdownUtils';
import { ResourceEntity } from './services/database/types';
import { EnexConversionStats } from './import-enex-report';
import { htmlentities } from '@joplin/utils/html';
const stringPadding = require('string-padding');
const stringToStream = require('string-to-stream');
const resourceUtils = require('./resourceUtils.js');
const cssParser = require('@adobe/css-tools');

const BLOCK_OPEN = '[[BLOCK_OPEN]]';
const BLOCK_CLOSE = '[[BLOCK_CLOSE]]';
const NEWLINE = '[[NEWLINE]]';
const NEWLINE_MERGED = '[[MERGED]]';
const SPACE = '[[SPACE]]';

enum SectionType {
	Text = 'text',
	Tr = 'tr',
	Td = 'td',
	Table = 'table',
	Caption = 'caption',
	Hidden = 'hidden',
	Code = 'code',
}

interface Section {
	type: SectionType;
	parent: Section;
	// Mixed array: strings, nested Section/Hr objects, and tag fragments built during ENEX traversal
	// eslint-disable-next-line @typescript-eslint/no-explicit-any -- See above
	lines: any[];
	isHeader?: boolean;
}

interface ParserStateTag {
	name: string;
	visible: boolean;
	isCodeBlock: boolean;
	isHighlight: boolean;
}

enum ListTag {
	Ul = 'ul',
	Ol = 'ol',
	CheckboxList = 'checkboxList',
	TaskList = 'taskList',
}

interface ParserStateList {
	tag: ListTag;
	counter: number;
	startedText: boolean;
}

interface ParserState {
	inCode: boolean[];
	inPre: boolean;
	inQuote: boolean;
	lists: ParserStateList[];
	anchorAttributes: Record<string, string>[];
	spanAttributes: Record<string, string>[];
	tags: ParserStateTag[];
	currentCode?: string;
	enCrypt?: EnCrypt;
	// Depth inside an element whose content is replaced, such as a rich link
	skipDepth: number;
	inlineCodeDepth: number;
	// One entry per open span or font element, for those that got a coloured <span>
	colorSpans: (ColorSpan|null)[];
	emphasisOpeners: EmphasisOpener[];
}

interface EmphasisOpener {
	section: Section;
	index: number;
	marker: string;
}

interface ColorSpan {
	section: Section;
	index: number;
	tag: string;
	hasText: boolean;
}

interface EnCrypt {
	attributes: Record<string, string>;
	data: string;
}

// Keeps Evernote's encrypted text, which we cannot decrypt, readable and
// complete, so that it can still be decrypted later.
const enCryptToText = (enCrypt: EnCrypt) => {
	const lines = ['hint', 'cipher', 'length']
		.filter(name => enCrypt.attributes[name])
		.map(name => `${name}: ${enCrypt.attributes[name].replace(/\s+/g, ' ')}`);
	if (lines.length) lines.push('');
	lines.push(enCrypt.data.replace(/\s+/g, ''));
	return lines.join('\n');
};


export interface TaskDate {
	time: number;
	timeZone: string;
	withTime: boolean;
}

export interface ExtractedTask {
	title: string;
	completed: boolean;
	groupId: string;
	sortWeight?: string;
	flagged?: boolean;
	dueDate?: TaskDate;
	reminderDate?: TaskDate;
}

// In the task's own time zone, since a date-only due date is stored as the end of that day
const formatTaskDate = (date: TaskDate) => {
	const options: Intl.DateTimeFormatOptions = { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' };
	let format: Intl.DateTimeFormat;
	try {
		format = new Intl.DateTimeFormat('en-US', { ...options, timeZone: date.timeZone || undefined });
	} catch {
		// Unknown time zone
		format = new Intl.DateTimeFormat('en-US', options);
	}
	const parts = Object.fromEntries(format.formatToParts(date.time).map(p => [p.type, p.value]));
	const day = `${parts.year}-${parts.month}-${parts.day}`;
	return date.withTime ? `${day} ${parts.hour}:${parts.minute}` : day;
};

export const taskDetails = (task: ExtractedTask) => {
	const details = [];
	if (task.flagged) details.push('flagged');
	if (task.dueDate) details.push(`due ${formatTaskDate(task.dueDate)}`);
	if (task.reminderDate) details.push(`reminder ${formatTaskDate(task.reminderDate)}`);
	return details.length ? ` (${details.join(', ')})` : '';
};

interface EnexXmlToMdArrayResult {
	content: Section;
	resources: ResourceEntity[];
}

function processMdArrayNewLines(md: string[]): string {
	while (md.length && md[0] === BLOCK_OPEN) {
		md.shift();
	}

	while (md.length && md[md.length - 1] === BLOCK_CLOSE) {
		md.pop();
	}

	let temp = [];
	let last = '';
	for (let i = 0; i < md.length; i++) {
		const v = md[i];
		if (isNewLineBlock(last) && isNewLineBlock(v) && last === v) {
			// Skip it
		} else {
			temp.push(v);
		}
		last = v;
	}
	md = temp;

	temp = [];
	last = '';
	for (let i = 0; i < md.length; i++) {
		const v = md[i];
		if (last === BLOCK_CLOSE && v === BLOCK_OPEN) {
			temp.pop();
			temp.push(NEWLINE_MERGED);
		} else {
			temp.push(v);
		}
		last = v;
	}
	md = temp;

	temp = [];
	last = '';
	for (let i = 0; i < md.length; i++) {
		const v = md[i];
		if (last === NEWLINE && (v === NEWLINE_MERGED || v === BLOCK_CLOSE)) {
			// Skip it
		} else {
			temp.push(v);
		}
		last = v;
	}
	md = temp;

	// NEW!!!
	temp = [];
	last = '';
	for (let i = 0; i < md.length; i++) {
		const v = md[i];
		if (last === NEWLINE && (v === NEWLINE_MERGED || v === BLOCK_OPEN)) {
			// Skip it
		} else {
			temp.push(v);
		}
		last = v;
	}
	md = temp;

	if (md.length > 2) {
		if (md[md.length - 2] === NEWLINE_MERGED && md[md.length - 1] === NEWLINE) {
			md.pop();
		}
	}

	let output = '';
	let previous = '';
	let start = true;
	for (let i = 0; i < md.length; i++) {
		const v = md[i];
		let add = '';
		if (v === BLOCK_CLOSE || v === BLOCK_OPEN || v === NEWLINE || v === NEWLINE_MERGED) {
			add = '\n';
		} else if (v === SPACE) {
			if (previous === SPACE || previous === '\n' || start) {
				continue; // skip
			} else {
				add = ' ';
			}
		} else {
			add = v;
		}
		start = false;
		output += add;
		previous = add;
	}

	if (!output.trim().length) return '';

	// To simplify the result, we only allow up to one empty line between blocks of text
	const mergeMultipleNewLines = function(lines: string[]) {
		const output = [];
		let newlineCount = 0;
		for (let i = 0; i < lines.length; i++) {
			const line = lines[i];
			if (!line.trim()) {
				newlineCount++;
			} else {
				newlineCount = 0;
			}

			if (newlineCount >= 2) continue;

			output.push(line);
		}
		return output;
	};

	let lines = output.replace(/\\r/g, '').split('\n');
	lines = formatMdLayout(lines);
	lines = mergeMultipleNewLines(lines);
	return lines.join('\n');
}

// While the processMdArrayNewLines() function adds newlines in a way that's technically correct, the resulting Markdown can look messy.
// This is because while a "block" element should be surrounded by newlines, in practice, some should be surrounded by TWO new lines, while
// others by only ONE.
//
// For instance, this:
//
//     <li>one</li>
//     <li>two</li>
//     <li>three</li>
//
// should result in this:
//
//     - one
//     - two
//     - three
//
// While this:
//
//     <p>Some long paragraph</p><p>And another one</p><p>And the last paragraph</p>
//
// should result in this:
//
//     Some long paragraph
//
//     And another one
//
//     And the last paragraph
//
// So in one case, one newline between tags, and in another two newlines. In HTML this would be done via CSS, but in Markdown we need
// to add new lines. It's also important to get these newlines right because two blocks of text next to each others might be renderered
// differently than if there's a newlines between them. So the function below parses the almost final MD and add new lines depending
// on various rules.

const isHeading = function(line: string) {
	return !!line.match(/^#+\s/);
};

const isListItem = function(line: string) {
	return line && line.trim().indexOf('- ') === 0;
};

const isListContinuation = function(line: string) {
	return line && line.startsWith('  ') && !isListItem(line);
};

const isCodeLine = function(line: string) {
	return line && line.indexOf('\t') === 0;
};

const isTableLine = function(line: string) {
	return line.indexOf('| ') === 0;
};

const isPlainParagraph = function(line: string) {
	// Note: if a line is no longer than 80 characters, we don't consider it's a paragraph, which
	// means no newlines will be added before or after. This is to handle text that has been
	// written with "hard" new lines.
	// Colour spans don't count, as they're not visible
	if (!line || line.replace(/<\/?span[^>]*>/g, '').length < 80) return false;

	if (isListItem(line)) return false;
	if (isHeading(line)) return false;
	if (isCodeLine(line)) return false;
	if (isTableLine(line)) return false;

	return true;
};

function formatMdLayout(lines: string[]) {
	let previous = '';
	const newLines = [];
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];

		// Add a new line at the end of a list of items
		if (isListItem(previous) && line && !isListItem(line) && !isListContinuation(line)) {
			newLines.push('');

			// Add a new line at the beginning of a list of items
		} else if (isListItem(line) && previous && !isListItem(previous)) {
			newLines.push('');

			// Add a new line before a heading
		} else if (isHeading(line) && previous) {
			newLines.push('');

			// Add a new line after a heading
		} else if (isHeading(previous) && line) {
			newLines.push('');
		} else if (isCodeLine(line) && !isCodeLine(previous)) {
			newLines.push('');
		} else if (!isCodeLine(line) && isCodeLine(previous)) {
			newLines.push('');
		} else if (isTableLine(line) && !isTableLine(previous)) {
			newLines.push('');
		} else if (!isTableLine(line) && isTableLine(previous)) {
			newLines.push('');

			// Add a new line at beginning of paragraph
		} else if (isPlainParagraph(line) && previous) {
			newLines.push('');

			// Add a new line at end of paragraph
		} else if (isPlainParagraph(previous) && line) {
			newLines.push('');
		}

		newLines.push(line);
		previous = newLines[newLines.length - 1];
	}

	return newLines;
}

function isWhiteSpace(c: string): boolean {
	return c === '\n' || c === '\r' || c === '\v' || c === '\f' || c === '\t' || c === ' ';
}

// Like QString::simplified(), except that it preserves non-breaking spaces (which
// Evernote uses for indentation, etc.)
function simplifyString(s: string): string {
	let output = '';
	let previousWhite = false;
	for (let i = 0; i < s.length; i++) {
		const c = s[i];
		const isWhite = isWhiteSpace(c);
		if (previousWhite && isWhite) {
			// skip
		} else {
			output += c;
		}
		previousWhite = isWhite;
	}

	while (output.length && isWhiteSpace(output[0])) output = output.substr(1);
	while (output.length && isWhiteSpace(output[output.length - 1])) output = output.substr(0, output.length - 1);

	return output;
}

function collapseWhiteSpaceAndAppend(lines: string[], state: ParserState, text: string) {
	if (state.inCode.length) {
		lines.push(text);
	} else {
		// Remove all \n and \r from the left and right of the text
		while (text.length && (text[0] === '\n' || text[0] === '\r')) text = text.substr(1);
		while (text.length && (text[text.length - 1] === '\n' || text[text.length - 1] === '\r')) text = text.substr(0, text.length - 1);

		// Collapse all white spaces to just one. If there are spaces to the left and right of the string
		// also collapse them to just one space.
		const spaceLeft = text.length && text[0] === ' ';
		const spaceRight = text.length && text[text.length - 1] === ' ';
		text = simplifyString(text);

		if (!spaceLeft && !spaceRight && text === '') return lines;

		if (state.inQuote) {
			// Add a ">" at the beginning of the block then at the beginning of each lines. So it turns this:
			// "my quote\nsecond line" into this => "> my quote\n> second line"
			lines.push('> ');
			if (lines.indexOf('\r') >= 0) {
				text = text.replace(/\n\r/g, '\n\r> ');
			} else {
				text = text.replace(/\n/g, '\n> ');
			}
		}

		if (spaceLeft) lines.push(SPACE);
		lines.push(text);
		if (spaceRight) lines.push(SPACE);
	}

	return lines;
}

// Block markers are escaped at the start of every text node, not only at the
// start of a line, since that isn't known yet. The extra escapes are harmless.
const escapeMdText = (text: string, inLink: boolean) => {
	return text
		.replace(/\\(?![\p{L}\p{N}])/gu, '\\\\')
		.replace(/[`*]/g, '\\$&')
		.replace(inLink ? /[[\]]/g : /\](?=[([:]|$)/g, '\\$&')
		.replace(/(?<=^[ \t]*)\[(?=[ xX]\])/gm, '\\[')
		.replace(/<(?=[a-zA-Z/!?]|$)/g, '\\<')
		.replace(/(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/gu, '\\_')
		.replace(/&(?=#?\w+;)/g, '\\&')
		.replace(/^([ \t]*)(#{1,6}(?=[ \t]|$)|\+(?=[ \t]|$)|[-=>]|~(?=~~))/gm, '$1\\$2')
		.replace(/^([ \t]*\d{1,9})([.)])(?=[ \t]|$)/gm, '$1\\$2');
};

// As a bare URL, these characters would cut the link short or be read as formatting
const isSafeBareUrl = (url: string) => !/[`*<\\&[\]]/.test(url);

function tagAttributeToMdText(attr: string): string {
	// HTML attributes may contain newlines so remove them.
	// https://github.com/laurent22/joplin/issues/1583
	if (!attr) return '';
	attr = attr.replace(/[\n\r]+/g, ' ');
	attr = attr.replace(/\]/g, '\\]');
	return attr;
}


export interface EnexXmlToMdOptions {
	keepColors?: boolean;
}

interface AddResourceOptions {
	alt?: string;
	width?: number;
	height?: number;
}

const addResourceTag = (lines: string[], src: string, mime: string, options: AddResourceOptions): string[] => {
	const alt = options.alt ? tagAttributeToMdText(options.alt) : '';

	if (resourceUtils.isImageMimeType(mime)) {
		if (!!options.width || !!options.height) {
			const attrs: Record<string, string> = { src };
			if (options.width) attrs.width = options.width.toString();
			if (options.height) attrs.height = options.height.toString();
			if (alt) attrs.alt = alt;

			const attrsHtml: string[] = [];
			for (const [key, value] of Object.entries(attrs)) {
				attrsHtml.push(`${key}="${htmlentities(value)}"`);
			}

			lines.push(`<img ${attrsHtml.join(' ')}/>`);
		} else {
			lines.push('![');
			lines.push(alt);
			lines.push(`](${markdownUtils.escapeLinkUrl(src)})`);
		}
	} else {
		lines.push('[');
		lines.push(alt);
		lines.push(`](${markdownUtils.escapeLinkUrl(src)})`);
	}

	return lines;
};

const altFromResource = (resource: ResourceEntity): string => {
	let alt = '';
	if (!alt) alt = resource.title;
	if (!alt) alt = resource.filename;
	return alt;
};

function isBlockTag(n: string) {
	return ['div', 'p', 'dl', 'dd', 'dt', 'center', 'address'].indexOf(n) >= 0;
}

function isStrongTag(n: string) {
	return n === 'strong' || n === 'b' || n === 'big';
}

function isStrikeTag(n: string) {
	return n === 'strike' || n === 's' || n === 'del';
}

function isEmTag(n: string) {
	return n === 'em' || n === 'i';
}

// Markdown has no syntax for these, so they are kept as HTML
function isInlineHtmlTag(n: string) {
	return n === 'u' || n === 'sup' || n === 'sub';
}

function isAnchor(n: string) {
	return n === 'a';
}

function isIgnoredEndTag(n: string) {
	return ['en-note', 'en-todo', 'body', 'html', 'br', 'hr', 'tbody', 'img', 'abbr', 'cite', 'thead', 'small', 'tt', 'colgroup', 'col', 'ins', 'caption', 'var', 'map', 'area'].indexOf(n) >= 0;
}

function isListTag(n: string) {
	return n === 'ol' || n === 'ul';
}

// Elements that don't require any special treatment beside adding a newline character
function isNewLineOnlyEndTag(n: string) {
	return ['div', 'p', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'dl', 'dd', 'dt', 'center', 'address'].indexOf(n) >= 0;
}

function isInlineCodeTag(n: string) {
	return ['samp', 'kbd'].indexOf(n) >= 0;
}

function isNewLineBlock(s: string) {
	return s === BLOCK_OPEN || s === BLOCK_CLOSE;
}

function attributeToLowerCase(node: { attributes?: Record<string, string> }) {
	if (!node.attributes) return {};
	const output: Record<string, string> = {};
	for (const n in node.attributes) {
		if (!node.attributes.hasOwnProperty(n)) continue;
		output[n.toLowerCase()] = node.attributes[n];
	}
	return output;
}

type SaxContext = { _parser?: { line: number; column: number } } | null;

function cssValue(context: SaxContext, style: string, propName: string | string[], preserveCase = false): string {
	if (!style) return null;

	const propNames = Array.isArray(propName) ? propName : [propName];

	try {
		const o = cssParser.parse(`pre {${style}}`);
		if (!o.stylesheet.rules.length) return null;

		for (const propName of propNames) {
			const prop = (o.stylesheet.rules[0].declarations as { property: string; value: string }[]).find(d => d.property.toLowerCase() === propName);
			if (prop && prop.value) return preserveCase ? prop.value.trim() : prop.value.trim().toLowerCase();
		}

		return null;
	} catch (error) {
		displaySaxWarning(context, `Invalid CSS value: ${error.message}`);
		return null;
	}
}

interface RichLink {
	href: string;
	title: string;
}

// Evernote shows a link with --en-richlink as a card. Its content is only a preview of the target.
const richLinkFromStyle = (context: SaxContext, style: string): RichLink|null => {
	if (cssValue(context, style, '--en-richlink') !== 'true') return null;
	const href = cssValue(context, style, '--en-href', true);
	if (!href) return null;
	const title = (cssValue(context, style, '--en-title', true) ?? '').replace(/^(["'])(.*)\1$/, '$2');
	return { href, title };
};

function isInvisibleBlock(context: SaxContext, attributes: { style?: string }) {
	const display = cssValue(context, attributes.style, 'display');
	return display && display.indexOf('none') === 0;
}

function trimBlockOpenAndClose(lines: string[]): string[] {
	const output = lines.slice();

	while (output.length && [BLOCK_OPEN, BLOCK_CLOSE, ''].includes(output[0])) {
		output.splice(0, 1);
	}

	while (output.length && [BLOCK_OPEN, BLOCK_CLOSE, ''].includes(output[output.length - 1])) {
		output.pop();
	}

	return output;
}

function isSpanWithStyle(attributes: Record<string, string> | undefined) {
	if (attributes) {
		if ('style' in attributes) {
			return true;
		} else {
			return false;
		}
	}
	return false;
}

function isSpanStyleBold(attributes: { style?: string }) {
	let style = attributes.style;
	if (!style) return false;

	style = style.replace(/\s+/g, '');
	if (style.includes('font-weight:bold') || style.includes('font-weight:700') || style.includes('font-weight:800') || style.includes('font-weight:900')) {
		return true;
	} else if (style.search(/font-family:.*,Bold.*;/) !== -1) {
		return true;
	} else {
		return false;
	}
}

function isSpanStyleItalic(attributes: { style?: string }) {
	let style = attributes.style;
	style = style.replace(/\s+/g, '');
	return (style.toLowerCase().includes('font-style:italic'));
}

const achromaticColorNames = ['black', 'white', 'gray', 'grey', 'silver', 'lightgray', 'lightgrey', 'darkgray', 'darkgrey', 'dimgray', 'dimgrey', 'gainsboro', 'whitesmoke', 'transparent', 'currentcolor', 'inherit', 'initial', 'unset', 'revert'];

// Web pages, and so web clips, set greys, black and white everywhere, which would only clutter the Markdown
const isVisibleColor = (value: string) => {
	const hex = value.match(/^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/);
	const rgb = value.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+)\s*)?\)$/);
	let channels: number[];
	let alpha = 1;
	if (hex) {
		const digits = hex[1].length <= 4 ? hex[1].replace(/./g, '$&$&') : hex[1];
		channels = [0, 2, 4].map(i => parseInt(digits.substring(i, i + 2), 16));
		if (digits.length === 8) alpha = parseInt(digits.substring(6), 16) / 255;
	} else if (rgb) {
		channels = rgb.slice(1, 4).map(Number);
		if (rgb[4] !== undefined) alpha = Number(rgb[4]);
	} else {
		return /^[a-z]+$/.test(value) && !achromaticColorNames.includes(value);
	}
	return alpha >= 0.5 && Math.max(...channels) - Math.min(...channels) >= 48;
};

const colorStyle = (context: SaxContext, attributes: Record<string, string>) => {
	const color = cssValue(context, attributes.style, 'color') ?? attributes.color?.trim().toLowerCase();
	const backgroundColor = cssValue(context, attributes.style, 'background-color');
	// A background is only readable with the text colour it was chosen for, which may well be white
	if (backgroundColor && isVisibleColor(backgroundColor) && color && /^(#[0-9a-f]{3,8}|rgba?\([\d\s.,]+\)|[a-z]+)$/.test(color)) {
		return `color: ${color}; background-color: ${backgroundColor}`;
	}
	return color && isVisibleColor(color) ? `color: ${color}` : '';
};

function displaySaxWarning(context: SaxContext, message: string) {
	const line = [];
	const parser = context ? context._parser : null;
	if (parser) {
		line.push(`Line ${parser.line}:${parser.column}`);
	}
	line.push(message);
	console.warn(line.join(': '));
}

function isCodeBlock(context: SaxContext, nodeName: string, attributes: { style?: string }) {
	if (nodeName === 'code') return true;

	if (attributes && attributes.style) {
		// Yes, this property sometimes appears as -en-codeblock, sometimes as
		// --en-codeblock. Would be too easy to import ENEX data otherwise.
		// https://github.com/laurent22/joplin/issues/4965
		const enCodeBlock = cssValue(context, attributes.style, [
			'-en-codeblock',
			'--en-codeblock',
			'-evernote-codeblock',
			'--evernote-codeblock',
		]);

		if (enCodeBlock && enCodeBlock.toLowerCase() === 'true') return true;
	}
	return false;
}

function isHighlight(context: SaxContext, _nodeName: string, attributes: { style?: string }) {
	if (attributes && attributes.style) {
		// Evernote uses various inconsistent CSS prefixes: so far I've found
		// "--en", "-en", "-evernote", so I'm guessing "--evernote" probably
		// exists too.

		const enHighlight = cssValue(context, attributes.style, [
			'-evernote-highlight',
			'--evernote-highlight',
			'-en-highlight',
			'--en-highlight',
		]);

		// Value can be any colour or "true". I guess if it's set at all it
		// should be highlighted but just in case handle case where it's
		// "false".

		if (enHighlight && enHighlight.toLowerCase() !== 'false') return true;
	}
	return false;
}

// Resources that no <en-media> tag resolves stay in remainingResources and are added as attachments
const createEnMediaResolver = (resources: ResourceEntity[]) => {
	const remainingResources = resources.slice();

	const removeRemainingResource = (id: string) => {
		for (let i = 0; i < remainingResources.length; i++) {
			const r = remainingResources[i];
			if (r.id === id) {
				remainingResources.splice(i, 1);
			}
		}
	};

	const resolveEnMedia = (hash: string) => {
		const resource = resources.find(r => r.id === hash);
		if (resource) {
			removeRemainingResource(resource.id);
			return resource;
		}

		// This is a bit of a hack. Notes sometime have resources attached to it, but those <resource> tags don't contain
		// an "objID" tag, making it impossible to reference the resource. However, in this case the content of the note
		// will contain a corresponding <en-media/> tag, which has the ID in the "hash" attribute. All this information
		// has been collected above so we now set the resource ID to the hash attribute of the en-media tags. Here's an
		// example of note that shows this problem:

		//	<?xml version="1.0" encoding="UTF-8"?>
		//	<!DOCTYPE en-export SYSTEM "http://xml.evernote.com/pub/evernote-export2.dtd">
		//	<en-export export-date="20161221T203133Z" application="Evernote/Windows" version="6.x">
		//		<note>
		//			<title>Command</title>
		//			<content>
		//				<![CDATA[
		//					<?xml version="1.0" encoding="UTF-8"?>
		//					<!DOCTYPE en-note SYSTEM "http://xml.evernote.com/pub/enml2.dtd">
		//					<en-note>
		//						<en-media alt="your QR code" hash="216a16a1bbe007fba4ccf60b118b4ccc" type="image/png"></en-media>
		//					</en-note>
		//				]]>
		//			</content>
		//			<created>20160921T203424Z</created>
		//			<updated>20160921T203438Z</updated>
		//			<note-attributes>
		//				<reminder-order>20160902T140445Z</reminder-order>
		//				<reminder-done-time>20160924T101120Z</reminder-done-time>
		//			</note-attributes>
		//			<resource>
		//				<data encoding="base64">........</data>
		//				<mime>image/png</mime>
		//				<width>150</width>
		//				<height>150</height>
		//			</resource>
		//		</note>
		//	</en-export>

		// Note that there's also the case of resources with no ID where the ID is actually the MD5 of the content.
		// This is handled in import-enex.js

		const index = remainingResources.findIndex(r => !r.id);
		if (index < 0) return null;
		const [idLessResource] = remainingResources.splice(index, 1);
		return { ...idLessResource, id: hash };
	};

	return { remainingResources, resolveEnMedia };
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- stream is a node Readable; sax-stream consumes it and reuses the underlying handle
function enexXmlToMdArray(stream: any, resources: ResourceEntity[], tasks: ExtractedTask[], stats: EnexConversionStats, mdOptions: EnexXmlToMdOptions): Promise<EnexXmlToMdArrayResult> {
	const { remainingResources, resolveEnMedia } = createEnMediaResolver(resources);

	return new Promise((resolve) => {
		const state: ParserState = {
			inCode: [],
			inPre: false,
			inQuote: false,
			lists: [],
			anchorAttributes: [],
			spanAttributes: [],
			tags: [],
			skipDepth: 0,
			inlineCodeDepth: 0,
			colorSpans: [],
			emphasisOpeners: [],
		};

		const options = {};
		const strict = false;
		const saxStream = require('@joplin/fork-sax').createStream(strict, options);

		let section: Section = {
			type: SectionType.Text,
			lines: [],
			parent: null,
		};

		saxStream.on('error', (e: Error) => {
			console.warn(e);
		});

		const unwrapInnerText = (text: string) => {
			const lines = text.split('\n');

			let output = '';

			for (let i = 0; i < lines.length; i++) {
				const line = lines[i];
				const nextLine = i < lines.length - 1 ? lines[i + 1] : '';

				if (!line) {
					output += '\n';
					continue;
				}

				if (nextLine) {
					output += `${line} `;
				} else {
					output += line;
				}
			}

			return output;
		};

		// The colour is dropped when the element held no text, or blocks, which a span can't wrap in Markdown
		const closeColorSpan = () => {
			const colorSpan = state.colorSpans.pop();
			if (!colorSpan || colorSpan.section.lines[colorSpan.index] !== colorSpan.tag) return;
			const content = colorSpan.section.lines.slice(colorSpan.index + 1);
			if (colorSpan.hasText && colorSpan.section === section && content.every(l => typeof l === 'string' && ![BLOCK_OPEN, BLOCK_CLOSE, NEWLINE, NEWLINE_MERGED].includes(l))) {
				section.lines.push('</span>');
			} else {
				colorSpan.section.lines.splice(colorSpan.index, 1);
			}
		};

		const openEmphasis = (marker: string) => {
			state.emphasisOpeners.push({ section, index: section.lines.length, marker });
			section.lines.push(marker);
		};

		// Markdown ignores emphasis markers with whitespace on the inside, as in "**bold **", so the whitespace is moved outside
		const closeEmphasis = (marker: string) => {
			const opener = state.emphasisOpeners[state.emphasisOpeners.length - 1];
			const lines = section.lines;
			if (!opener || opener.marker !== marker || opener.section !== section || lines[opener.index] !== marker) {
				lines.push(marker);
				return;
			}
			state.emphasisOpeners.pop();

			const isBlank = (l: string) => l === SPACE || (typeof l === 'string' && !l.trim());
			const trailing: string[] = [];
			while (lines.length > opener.index + 1 && isBlank(lines[lines.length - 1])) trailing.unshift(lines.pop());
			if (lines.length === opener.index + 1) {
				lines.pop();
				if (trailing.length && !isBlank(lines[lines.length - 1])) lines.push(SPACE);
				return;
			}
			const last = lines[lines.length - 1];
			const lastText = typeof last === 'string' ? last.match(/^([\s\S]*?)(\s+)$/) : null;
			if (lastText) {
				lines[lines.length - 1] = lastText[1];
				trailing.unshift(lastText[2]);
			}

			let leadingCount = 0;
			while (isBlank(lines[opener.index + 1 + leadingCount])) leadingCount++;
			const leading = lines.splice(opener.index + 1, leadingCount);
			const first = lines[opener.index + 1];
			const firstText = typeof first === 'string' ? first.match(/^(\s+)([\s\S]*)$/) : null;
			if (firstText) {
				lines[opener.index + 1] = firstText[2];
				leading.push(firstText[1]);
			}
			lines.splice(opener.index, 0, ...leading);

			lines.push(marker, ...trailing);
		};

		saxStream.on('text', (text: string) => {
			if (state.skipDepth) return;
			if (state.enCrypt) {
				state.enCrypt.data += text;
				return;
			}
			if (['table', 'tr', 'tbody'].indexOf(section.type) >= 0) return;

			const currentList = state.lists && state.lists.length ? state.lists[state.lists.length - 1] : null;
			if ((currentList) && (currentList.tag === ListTag.TaskList)) {
				// skip text on task lists
				return;
			}

			// Indentation between blocks would otherwise keep them from merging and add blank lines
			const last = section.lines[section.lines.length - 1];
			if (!state.inPre && !state.inCode.length && (last === BLOCK_OPEN || last === BLOCK_CLOSE) && [...text].every(isWhiteSpace)) return;

			text = !state.inPre ? unwrapInnerText(text) : text;
			if (!state.inCode.length && !state.inlineCodeDepth) text = escapeMdText(text, !!state.anchorAttributes.length);
			if (text.trim()) {
				for (const colorSpan of state.colorSpans) {
					if (colorSpan) colorSpan.hasText = true;
				}
			}
			section.lines = collapseWhiteSpaceAndAppend(section.lines, state, text);
		});

		saxStream.on('opentag', function(node: { name: string; attributes?: Record<string, string> }) {
			if (state.skipDepth) {
				state.skipDepth++;
				return;
			}
			const nodeAttributes = attributeToLowerCase(node);
			const n = node.name.toLowerCase();
			const isVisible = !isInvisibleBlock(this, nodeAttributes);
			const tagInfo: ParserStateTag = {
				name: n,
				visible: isVisible,
				isCodeBlock: isCodeBlock(this, n, nodeAttributes),
				isHighlight: isHighlight(this, n, nodeAttributes),
			};

			state.tags.push(tagInfo);

			const currentList = state.lists && state.lists.length ? state.lists[state.lists.length - 1] : null;

			// Kind of a hack: If we are inside a list, at the beginning of an item (when a "- " or "1. " has been added
			// but no other text yet), if the current tag is eg. a <div> or any other block tag, we skip it, so that a new line
			// does not get created. It is to handle list4.html test case.
			// https://github.com/laurent22/joplin/issues/832
			if (currentList) {
				if (!currentList.startedText && isBlockTag(n)) return;
				currentList.startedText = true;
			}

			// Note that the order of if/else blocks is important. In
			// particular table-related blocks should always be on top and
			// take priority over, in particular, hidden blocks. This is so
			// that a block that is both table-related and hidden is simply
			// handled as table-related. This is to ensure that the table
			// structure is valid.

			if (n === 'en-note') {
				// Start of note
			} else if (n === 'table') {
				const newSection: Section = {
					type: SectionType.Table,
					lines: [],
					parent: section,
				};
				section.lines.push(newSection);
				section = newSection;
			} else if (n === 'tbody' || n === 'thead') {
				// Ignore it
			} else if (n === 'tr') {
				// Note: Even if we encounter tags in the wrong place, we
				// create the sections anyway so that the data is imported.
				// Invalid HTML like would most likely be from clipped
				// pages which would look like a mess in Evernote. So it
				// will look like a mess in Joplin too but at least the
				// data will be there.
				//
				// Also if we simply skip the section, it will cause an
				// error in drawTable() later on.
				//
				// https://discourse.joplinapp.org/t/not-all-notes-imported-from-evernote/13056/12?u=laurent
				if (section.type !== 'table') {
					displaySaxWarning(this, 'Found a <tr> tag outside of a table');
					// return;
				}

				const newSection: Section = {
					type: SectionType.Tr,
					lines: [],
					parent: section,
					isHeader: false,
				};

				section.lines.push(newSection);
				section = newSection;
			} else if (n === 'td' || n === 'th') {
				if (section.type !== 'tr') {
					displaySaxWarning(this, 'Found a <td> tag outside of a <tr>');
					// return;
				}

				if (n === 'th') section.isHeader = true;

				const newSection: Section = {
					type: SectionType.Td,
					lines: [],
					parent: section,
				};

				section.lines.push(newSection);
				section = newSection;
			} else if (n === 'caption') {
				if (section.type !== 'table') {
					displaySaxWarning(this, 'Found a <caption> tag outside of a <table>');
				}

				const newSection: Section = {
					type: SectionType.Caption,
					lines: [],
					parent: section,
				};

				section.lines.push(newSection);
				section = newSection;
			} else if (!isVisible) {
				const newSection: Section = {
					type: SectionType.Hidden,
					lines: [],
					parent: section,
				};
				section.lines.push(newSection);
				section = newSection;
			} else if (tagInfo.isCodeBlock) {
				state.inCode.push(true);
				state.currentCode = '';

				const newSection: Section = {
					type: SectionType.Code,
					lines: [],
					parent: section,
				};

				section.lines.push(newSection);
				section = newSection;
			} else if (isBlockTag(n)) {
				const isTodosList = cssValue(this, nodeAttributes.style, '--en-task-group') === 'true';
				const richLink = richLinkFromStyle(this, nodeAttributes.style);
				if (isTodosList) {
					const todoGroup = cssValue(this, nodeAttributes.style, '--en-id');
					section.lines.push(BLOCK_OPEN);
					for (const t of tasks) {
						if (t.groupId === todoGroup) {
							section.lines.push(`- [${t.completed ? 'x' : ' '}] ${escapeMdText(t.title, false)}${taskDetails(t)}\n`);
						}
					}
					tagInfo.name = ListTag.TaskList;
					state.lists.push({ tag: ListTag.TaskList, counter: 1, startedText: false });
				} else if (richLink) {
					section.lines.push(BLOCK_OPEN);
					// Spaces and parentheses would end the link target early
					const href = richLink.href.replace(/\s/g, c => encodeURIComponent(c)).replace(/\(/g, '%28').replace(/\)/g, '%29');
					section.lines.push(richLink.title ? `[${escapeMdText(richLink.title, true)}](${href})` : href);
					state.skipDepth = 1;
				} else {
					section.lines.push(BLOCK_OPEN);
				}
			} else if (isListTag(n)) {
				section.lines.push(BLOCK_OPEN);
				const isCheckboxList = cssValue(this, nodeAttributes.style, '--en-todo') === 'true';
				const tag = isCheckboxList ? ListTag.CheckboxList : n as ListTag;
				state.lists.push({ tag: tag, counter: 1, startedText: false });
			} else if (n === 'li') {
				section.lines.push(BLOCK_OPEN);
				if (!state.lists.length) {
					displaySaxWarning(this, 'Found <li> tag without being inside a list');
					return;
				}

				const container = state.lists[state.lists.length - 1];
				container.startedText = false;

				const indent = '    '.repeat(state.lists.length - 1);

				if (container.tag === ListTag.CheckboxList) {
					const x = cssValue(this, nodeAttributes.style, '--en-checked') === 'true' ? 'X' : ' ';
					section.lines.push(`${indent}- [${x}] `);
				} else if (container.tag === ListTag.Ul) {
					section.lines.push(`${indent}- `);
				} else {
					section.lines.push(`${indent + container.counter}. `);
					container.counter++;
				}
			} else if (tagInfo.isHighlight) {
				openEmphasis('==');
			} else if (isStrongTag(n)) {
				openEmphasis('**');
			} else if (isStrikeTag(n)) {
				section.lines.push('<s>');
			} else if (isInlineHtmlTag(n)) {
				section.lines.push(`<${n}>`);
			} else if (isInlineCodeTag(n)) {
				section.lines.push('`');
				state.inlineCodeDepth++;
			} else if (n === 'q') {
				section.lines.push('"');
			} else if (n === 'img') {
				// Many (most?) img tags don't have no source associated,
				// especially when they were imported from HTML
				if (nodeAttributes.src) {
					section.lines = addResourceTag(section.lines, nodeAttributes.src, 'image/png', {
						width: nodeAttributes.width ? Number(nodeAttributes.width) : 0,
						height: nodeAttributes.height ? Number(nodeAttributes.height) : 0,
						alt: nodeAttributes.alt ? nodeAttributes.alt : '',
					});
				}
			} else if (isAnchor(n)) {
				state.anchorAttributes.push(nodeAttributes);
				// Need to add the '[' via this function to make sure that links within code blocks
				// are handled correctly.
				collapseWhiteSpaceAndAppend(section.lines, state, '[');
			} else if (isEmTag(n)) {
				openEmphasis('*');
			} else if (n === 'en-todo') {
				const x = nodeAttributes.checked && nodeAttributes.checked.toLowerCase() === 'true' ? 'X' : ' ';
				section.lines.push(`- [${x}] `);
			} else if (n === 'hr') {
				// Needs to be surrounded by new lines so that it's properly rendered as a line when converting to HTML
				section.lines.push(NEWLINE);
				section.lines.push('* * *');
				section.lines.push(NEWLINE);
				section.lines.push(NEWLINE);
			} else if (n === 'h1') {
				section.lines.push(BLOCK_OPEN);
				section.lines.push('# ');
			} else if (n === 'h2') {
				section.lines.push(BLOCK_OPEN);
				section.lines.push('## ');
			} else if (n === 'h3') {
				section.lines.push(BLOCK_OPEN);
				section.lines.push('### ');
			} else if (n === 'h4') {
				section.lines.push(BLOCK_OPEN);
				section.lines.push('#### ');
			} else if (n === 'h5') {
				section.lines.push(BLOCK_OPEN);
				section.lines.push('##### ');
			} else if (n === 'h6') {
				section.lines.push(BLOCK_OPEN);
				section.lines.push('###### ');
			} else if (n === 'blockquote') {
				section.lines.push(BLOCK_OPEN);
				state.inQuote = true;
			} else if (n === 'pre') {
				section.lines.push(BLOCK_OPEN);
				state.inPre = true;
			} else if (n === 'br') {
				if (state.lists.length) {
					const indent = '    '.repeat(state.lists.length - 1);
					section.lines.push(NEWLINE);
					section.lines.push(`${indent}  `);
				} else {
					section.lines.push(NEWLINE);
				}
			} else if (n === 'en-crypt') {
				if (stats) stats.encryptedBlocks++;
				state.enCrypt = { attributes: nodeAttributes, data: '' };
			} else if (n === 'en-media') {
				const hash = nodeAttributes.hash;

				const resource = resolveEnMedia(hash);

				// If the resource does not appear among the note's resources, it
				// means it's an attachment. It will be appended along with the
				// other remaining resources at the bottom of the markdown text.
				if (resource && !!resource.id) {
					section.lines = addResourceTag(section.lines, `:/${resource.id}`, resource.mime, {
						alt: nodeAttributes.alt ? nodeAttributes.alt : altFromResource(resource),
						width: nodeAttributes.width ? Number(nodeAttributes.width) : 0,
						height: nodeAttributes.height ? Number(nodeAttributes.height) : 0,
					});
				} else if (stats) {
					stats.missingResources++;
				}
			} else if (n === 'span' || n === 'font') {
				if (n === 'span') state.spanAttributes.push(nodeAttributes);
				if (n === 'span' && isSpanWithStyle(nodeAttributes)) {
					// Found style(s) in span tag
					if (isSpanStyleBold(nodeAttributes)) {
						// Applying style found in span tag: bold'
						openEmphasis('**');
					}
					if (isSpanStyleItalic(nodeAttributes)) {
						// Applying style found in span tag: italic'
						openEmphasis('*');
					}
				}
				const style = mdOptions.keepColors && !state.inCode.length && !state.inlineCodeDepth && !state.anchorAttributes.length ? colorStyle(this, nodeAttributes) : '';
				const tag = style ? `<span style="${style}">` : '';
				state.colorSpans.push(tag ? { section, index: section.lines.length, tag, hasText: false } : null);
				if (tag) section.lines.push(tag);
			} else if (['cite', 'abbr', 'small', 'tt', 'colgroup', 'col', 'ins', 'caption', 'var', 'map', 'area'].indexOf(n) >= 0) {
				// Inline tags that can be ignored in Markdown
			} else {
				if (stats) stats.unsupportedTags.set(n, (stats.unsupportedTags.get(n) ?? 0) + 1);
			}
		});

		saxStream.on('closetag', (n: string) => {
			if (state.skipDepth > 1) {
				state.skipDepth--;
				return;
			}
			state.skipDepth = 0;
			n = n ? n.toLowerCase() : n;

			const poppedTag = state.tags.pop();

			if (n === 'en-note') {
				// End of note
			} else if (!poppedTag.visible) {
				if (section && section.parent) section = section.parent;
			} else if (poppedTag.isHighlight) {
				closeEmphasis('==');
			} else if (poppedTag.isCodeBlock) {
				state.inCode.pop();

				if (!state.inCode.length) {
					// When a codeblock is wrapped in <pre><code>, it will have
					// extra empty lines added by the "pre" logic, but since we
					// are in a codeblock we should actually trim those.
					const codeLines = trimBlockOpenAndClose(processMdArrayNewLines(section.lines).split('\n'));
					section.lines = [];
					if (codeLines.length > 1) {
						section.lines.push('\n\n```\n');
						for (let i = 0; i < codeLines.length; i++) {
							if (i > 0) section.lines.push('\n');
							section.lines.push(codeLines[i]);
						}
						section.lines.push('\n```\n\n');
					} else {
						section.lines.push(`\`${markdownUtils.escapeInlineCode(codeLines.join(''))}\``);
					}

					if (section && section.parent) section = section.parent;
				}
			} else if (isNewLineOnlyEndTag(n)) {
				if (poppedTag.name === ListTag.TaskList) {
					state.lists.pop();
				}
				section.lines.push(BLOCK_CLOSE);
			} else if (n === 'td' || n === 'th') {
				if (section && section.parent) section = section.parent;
			} else if (n === 'tr' || n === 'caption') {
				if (section && section.parent) section = section.parent;
			} else if (n === 'table') {
				if (section && section.parent) section = section.parent;
			} else if (n === 'font') {
				closeColorSpan();
			} else if (isIgnoredEndTag(n)) {
				// Skip
			} else if (isListTag(n)) {
				section.lines.push(BLOCK_CLOSE);
				state.lists.pop();
			} else if (isStrongTag(n)) {
				closeEmphasis('**');
			} else if (isStrikeTag(n)) {
				section.lines.push('</s>');
			} else if (isInlineHtmlTag(n)) {
				section.lines.push(`</${n}>`);
			} else if (isInlineCodeTag(n)) {
				section.lines.push('`');
				if (state.inlineCodeDepth) state.inlineCodeDepth--;
			} else if (isEmTag(n)) {
				closeEmphasis('*');
			} else if (n === 'q') {
				section.lines.push('"');
			} else if (n === 'blockquote') {
				section.lines.push(BLOCK_OPEN);
				state.inQuote = false;
			} else if (n === 'pre') {
				state.inPre = false;
				section.lines.push(BLOCK_CLOSE);
			} else if (isAnchor(n)) {
				const attributes = state.anchorAttributes.pop();
				const url = attributes && attributes.href ? attributes.href : '';

				if (section.lines.length < 1) throw new Error('Invalid anchor tag closing'); // Sanity check, but normally not possible

				// When closing the anchor tag, check if there's is any text content. If not
				// put the URL as is (don't wrap it in [](url)). The markdown parser, using
				// GitHub flavour, will turn this URL into a link. This is to generate slightly
				// cleaner markdown.

				// Need to loop on the previous tags so as to skip the special ones, which are not relevant for the below algorithm.
				let previous = null;
				for (let i = section.lines.length - 1; i >= 0; i--) {
					previous = section.lines[i];
					if ([BLOCK_OPEN, BLOCK_CLOSE, NEWLINE, NEWLINE_MERGED, SPACE].indexOf(previous) >= 0 || !previous) {
						continue;
					} else {
						break;
					}
				}

				if (previous === '[') {
					// We have a link that had some content but, after parsing, nothing is left. The content was most likely
					// something that shows up via CSS and which we cannot support. For example:
					//
					// <a onclick="return vote()" href="vote?id=17045576">
					//    <div class="votearrow" title="upvote"></div>
					// </a>
					//
					// In the case above the arrow is displayed via CSS.
					// It is useless to display the full URL since often it is not relevant for a note (for example
					// it's interactive bits) and it's not user-generated content such as a URL that would appear in a comment.
					// So in this case, we still want to preserve the information but display it in a discreet way as a simple [L].

					// Need to pop everything inside the current [] because it can only be special chars that we don't want (they would create unnecessary newlines)
					for (let i = section.lines.length - 1; i >= 0; i--) {
						if (section.lines[i] !== '[') {
							section.lines.pop();
						} else {
							break;
						}
					}

					if (!url) {
						// If there's no URL and no content, pop the [ and don't save any content.
						section.lines.pop();
					} else {
						section.lines.push('(L)');
						section.lines.push(`](${url})`);
					}
				} else if (!previous || (section.lines[section.lines.length - 2] === '[' && (previous === url || (previous === escapeMdText(url, true) && isSafeBareUrl(url))))) {
					section.lines.pop();
					section.lines.pop();
					section.lines.push(url);
				} else {
					// Need to remove any new line character between the current ']' and the previous '['
					// otherwise it won't render properly.
					let allSpaces = true;
					for (let i = section.lines.length - 1; i >= 0; i--) {
						const c = section.lines[i];
						if (c === '[') {
							break;
						} else {
							if (c === BLOCK_CLOSE || c === BLOCK_OPEN || c === NEWLINE) {
								section.lines[i] = SPACE;
							} else {
								if (!isWhiteSpace(c)) allSpaces = false;
							}
						}
					}

					if (allSpaces) {
						for (let i = section.lines.length - 1; i >= 0; i--) {
							const c = section.lines.pop();
							if (c === '[') break;
						}
						section.lines.push(url);
					} else {
						// Eg. converts:
						//     [ Sign in   ](https://example.com)
						// to:
						//     [Sign in](https://example.com)
						const trimTextStartAndEndSpaces = function(lines: string[]) {
							let firstBracketIndex = 0;
							let foundFirstNonWhite = false;
							for (let i = lines.length - 1; i >= 0; i--) {
								const l = lines[i];
								if (!foundFirstNonWhite && (l === SPACE || l === ' ' || !l)) {
									lines.pop();
								} else {
									foundFirstNonWhite = true;
								}

								if (l === '[') {
									firstBracketIndex = i;
									break;
								}
							}

							for (let i = firstBracketIndex + 1; i < lines.length; i++) {
								const l = lines[i];
								if (l === SPACE || l === ' ' || !l) {
									lines.splice(i, 1);
								} else {
									break;
								}
							}

							return lines;
						};

						section.lines = trimTextStartAndEndSpaces(section.lines);

						section.lines.push(`](${url})`);
					}
				}
			} else if (n === 'en-crypt') {
				section.lines.push(`\n\n\`\`\`evernote-encrypted\n${enCryptToText(state.enCrypt)}\n\`\`\`\n\n`);
				state.enCrypt = null;
			} else if (n === 'en-media') {
				// Skip
			} else if (n === 'span') {
				closeColorSpan();
				const attributes = state.spanAttributes.pop();
				if (isSpanWithStyle(attributes)) {
					if (isSpanStyleItalic(attributes)) {
						// Applying style found in span tag (closing): italic'
						closeEmphasis('*');
					}
					if (isSpanStyleBold(attributes)) {
						// Applying style found in span tag (closing): bold'
						closeEmphasis('**');
					}
				}
			}
		});

		saxStream.on('attribute', () => {});

		saxStream.on('end', () => {
			resolve({
				content: section,
				resources: remainingResources,
			} as EnexXmlToMdArrayResult);
		});

		stream.pipe(saxStream);
	});
}

function tableHasSubTables(table: Section) {
	for (let trIndex = 0; trIndex < table.lines.length; trIndex++) {
		const tr = table.lines[trIndex];
		if (!tr || !tr.lines) continue;

		for (let tdIndex = 0; tdIndex < tr.lines.length; tdIndex++) {
			const td = tr.lines[tdIndex];

			// We are inside a CAPTION, not a TD
			if (typeof td === 'string') continue;

			for (let i = 0; i < td.lines.length; i++) {
				if (typeof td.lines[i] === 'object') return true;
			}
		}
	}
	return false;
}

// Markdown tables don't support tables within tables, which is common in notes that are complete web pages, for example when imported
// via Web Clipper. So to handle this, we render all the outer tables as regular text (as if replacing all the <table>, <tr> and <td>
// elements by <div>) and only the inner ones, those that don't contain any other tables, are rendered as actual tables. This is generally
// the required behaviour since the outer tables are usually for layout and the inner ones are the content.
function drawTable(table: Section) {
	// | First Header  | Second Header |
	// | ------------- | ------------- |
	// | Content Cell  | Content Cell  |
	// | Content Cell  | Content Cell  |

	// There must be at least 3 dashes separating each header cell.
	// https://gist.github.com/IanWang/28965e13cdafdef4e11dc91f578d160d#tables

	const flatRender = tableHasSubTables(table); // Render the table has regular text
	let lines = [];
	lines.push(BLOCK_OPEN);
	let headerDone = false;
	let caption = null;
	for (let trIndex = 0; trIndex < table.lines.length; trIndex++) {
		const tr = table.lines[trIndex];

		if (tr.type === 'caption') {
			caption = tr;
			continue;
		}

		if (typeof tr === 'string') {
			// A <TABLE> tag should only have <TR> tags as direct children.
			// However certain Evernote notes can contain other random tags
			// such as empty DIVs. In that case we just skip the content.
			// See test "table_with_invalid_content.html".
			continue;
		}

		const isHeader = tr.isHeader;
		const line = [];
		const headerLine = [];
		let emptyHeader = null;
		for (let tdIndex = 0; tdIndex < tr.lines.length; tdIndex++) {
			const td = tr.lines[tdIndex];

			if (typeof td === 'string') {
				// Same comment as above the <TR> tags.
				continue;
			}

			if (flatRender) {
				line.push(BLOCK_OPEN);

				// eslint-disable-next-line @typescript-eslint/no-explicit-any -- Mixed array of cell text fragments and recursive table render output; built up during table cell processing
				let currentCells: any[] = [];

				const renderCurrentCells = () => {
					if (!currentCells.length) return;
					const cellText = processMdArrayNewLines(currentCells);
					line.push(cellText);
					currentCells = [];
				};

				// In here, recursively render the tables
				for (let i = 0; i < td.lines.length; i++) {
					const c = td.lines[i];
					if (typeof c === 'object' && ['table', 'td', 'tr', 'th', 'caption'].indexOf(c.type) >= 0) {
						// This is a table
						renderCurrentCells();
						currentCells = currentCells.concat(drawTable(c));
					} else {
						// This is plain text
						// currentCells.push(c);
						currentCells = currentCells.concat(renderLine(c));
					}
				}

				renderCurrentCells();

				line.push(BLOCK_CLOSE);
			} else {
				// Regular table rendering

				// A cell in a Markdown table cannot have actual new lines so replace
				// them with <br>, which are supported by the markdown renderers.
				let cellText = processMdArrayNewLines(td.lines);
				let lines = cellText.split('\n');
				lines = postProcessMarkdown(lines);
				cellText = lines.join('\n').replace(/\n+/g, '<br>');

				// Inside tables cells, "|" needs to be escaped
				cellText = cellText.replace(/\|/g, '\\|');

				// Previously the width of the cell was as big as the content since it looks nicer, however that often doesn't work
				// since the content can be very long, resulting in unreadable markdown. So no solution is perfect but making it a
				// width of 3 is a bit better. Note that 3 is the minimum width of a cell - below this, it won't be rendered by
				// markdown parsers.
				const width = 3;
				line.push(stringPadding(cellText, width, ' ', stringPadding.RIGHT));

				if (!headerDone) {
					if (!isHeader) {
						if (!emptyHeader) emptyHeader = [];
						const h = stringPadding(' ', width, ' ', stringPadding.RIGHT);
						emptyHeader.push(h);
					}
					headerLine.push('-'.repeat(width));
				}
			}
		}

		if (flatRender) {
			headerDone = true;
			lines.push(BLOCK_OPEN);
			lines = lines.concat(line);
			lines.push(BLOCK_CLOSE);
		} else {
			if (emptyHeader) {
				lines.push(`| ${emptyHeader.join(' | ')} |`);
				lines.push(`| ${headerLine.join(' | ')} |`);
				headerDone = true;
			}

			lines.push(`| ${line.join(' | ')} |`);

			if (!headerDone) {
				lines.push(`| ${headerLine.join(' | ')} |`);
				headerDone = true;
			}
		}
	}

	lines.push(BLOCK_CLOSE);

	if (caption) {
		const captionLines = renderLines(caption.lines);
		lines = lines.concat(captionLines);
	}

	return flatRender ? lines : lines.join(`<<<<:D>>>>${NEWLINE}<<<<:D>>>>`).split('<<<<:D>>>>');
}

function postProcessMarkdown(lines: string[]) {
	// After importing HTML, the resulting Markdown often has empty lines at the beginning and end due to
	// block start/end or elements that were ignored, etc. If these white spaces were intended it's not really
	// possible to detect it, so simply trim them all so that the result is more deterministic and can be
	// easily unit tested.
	const trimEmptyLines = function(lines: string[]) {
		while (lines.length) {
			if (!lines[0].trim()) {
				lines.splice(0, 1);
			} else {
				break;
			}
		}

		while (lines.length) {
			if (!lines[lines.length - 1].trim()) {
				lines.pop();
			} else {
				break;
			}
		}

		return lines;
	};

	function cleanUpSpaces(lines: string[]) {
		const output = [];

		for (let i = 0; i < lines.length; i++) {
			let line = lines[i];

			if (line.length) {
				// eg. "    -   Some list item" => "    - Some list item"
				// Note that spaces before the "-" are preserved
				line = line.replace(/^(\s+|)-\s+/, '$1- ');

				// eg "Some text     " => "Some text"
				line = line.replace(/^(.*?)\s+$/, '$1');
			}

			output.push(line);
		}

		return output;
	}

	lines = trimEmptyLines(lines);
	lines = cleanUpSpaces(lines);

	return lines;
}

// A "line" can be some Markdown text, or it can be a section, like a table,
// etc. so this function returns an array of strings.
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- line is either a string or one of various Section subtypes built during ENEX traversal
function renderLine(line: any) {
	if (typeof line === 'object' && line.type === 'table') {
		// A table
		const table = line;
		return drawTable(table);
	} else if (typeof line === 'object' && line.type === 'code') {
		return line.lines;
	} else if (typeof line === 'object' && line.type === 'hidden') {
		// ENEX notes sometimes have hidden tags. We could strip off these
		// sections but in the spirit of preserving all data we wrap them in
		// a hidden tag too.
		const rendered = renderLines(line.lines);
		const content = rendered.join('').replace(/\[\[NEWLINE\]\]|\[\[BLOCK_OPEN\]\]|\[\[BLOCK_CLOSE\]\]|\[\[SPACE\]\]|\[\[MERGED\]\]/g, '').replace(/\s+/g, '');
		if (!content) return [];

		let hiddenLines = ['<div style="display: none;">'];
		hiddenLines = hiddenLines.concat(rendered);
		hiddenLines.push('</div>');

		// We need to add two new lines after the HTML block, or the Markdown
		// after that will not render.
		// https://github.com/markdown-it/markdown-it/issues/746
		hiddenLines.push(NEWLINE);
		hiddenLines.push(NEWLINE);
		return hiddenLines;
	} else if (typeof line === 'object') {
		console.warn('Unhandled object type:', line);
		return line.lines;
	} else {
		// an actual line
		return [line];
	}
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- See renderLine above
function renderLines(lines: any[]) {
	let mdLines: string[] = [];
	for (let i = 0; i < lines.length; i++) {
		const renderedLines = renderLine(lines[i]);
		mdLines = mdLines.concat(renderedLines);
	}
	return mdLines;
}

async function enexXmlToMd(xmlString: string, resources: ResourceEntity[], tasks: ExtractedTask[], stats: EnexConversionStats = null, options: EnexXmlToMdOptions = {}) {
	const stream = stringToStream(xmlString);
	const result = await enexXmlToMdArray(stream, resources, tasks, stats, options);

	let mdLines = renderLines(result.content.lines);

	let firstAttachment = true;
	for (let i = 0; i < result.resources.length; i++) {
		const r = result.resources[i];
		if (firstAttachment) mdLines.push(NEWLINE);
		mdLines.push(NEWLINE);
		mdLines = addResourceTag(mdLines, `:/${r.id}`, r.mime, {
			alt: altFromResource(r),
		});
		firstAttachment = false;
	}

	let output = processMdArrayNewLines(mdLines).split('\n');

	output = postProcessMarkdown(output);

	return output.join('\n');
}

export { enexXmlToMd, processMdArrayNewLines, NEWLINE, cssValue, richLinkFromStyle, createEnMediaResolver, EnCrypt, enCryptToText };
