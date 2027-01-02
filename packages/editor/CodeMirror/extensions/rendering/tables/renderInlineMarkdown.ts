import { html } from '@codemirror/lang-html';
import { highlightingFor } from '@codemirror/language';
import { EditorState } from '@codemirror/state';
import { SyntaxNode } from '@lezer/common';
import { getStyleTags, highlightTree } from '@lezer/highlight';
import { MarkdownParser, parseCode, parser } from '@lezer/markdown';
import dompurify from 'dompurify';
import { EditorSettings } from '../../../../types';
import markdownExtensions from '../../../markdownExtensions';
import { TextRange } from '../../../utils/markdown/tableUtils';
import { editorSettingsFacet } from '../../editorSettingsExtension';
import { markdownMarkClass } from '../../markdownDecorationExtension';
import inlineHtml from '../utils/inlineHtml';
import { cellBreakPattern, linkDestination } from './cellText';

// A cell can close before the note's incremental parser reaches its edits.
// Parse just the cell with the same inline grammar as the nested editor.
const parsers = new WeakMap<EditorSettings, MarkdownParser>();
// Each tag is parsed separately, as in CodeMirror's Markdown language.
const htmlParser = html({ matchClosingTags: false }).language.parser;
const createParser = (settings: EditorSettings | null) => parser.configure([
	markdownExtensions(settings, true),
	parseCode({ htmlParser }),
]);
const defaultParser = createParser(null);
const cellParser = (settings: EditorSettings | null) => {
	if (!settings) return defaultParser;
	let configured = parsers.get(settings);
	if (!configured) {
		configured = createParser(settings);
		parsers.set(settings, configured);
	}
	return configured;
};

// These nodes have matching opening and closing markers as their outer children.
const wrappers = new Map<string, string>([
	['StrongEmphasis', 'strong'],
	['Emphasis', 'em'],
	['InlineCode', 'code'],
	['Strikethrough', 'del'],
	['Highlight', 'mark'],
	['Insert', 'ins'],
	['Link', 'a'],
]);

// Cell-relative Markdown ranges survive table realignment. A browser caret in a
// text node counts characters, while a caret in an element counts child nodes.
const sourceRanges = new WeakMap<Node, TextRange>();

// The innermost rendered element, such as a link, whose source contains each sorted match. Defaults to `parent`.
const createElementCursor = (parent: HTMLElement) => {
	const stack = [{ element: parent, next: parent.firstElementChild }];
	return (match: TextRange) => {
		while (stack.length > 1) {
			const source = sourceRanges.get(stack[stack.length - 1].element)!;
			if (source.from <= match.from && source.to >= match.to) break;
			stack.pop();
		}
		for (;;) {
			const frame = stack[stack.length - 1];
			while (frame.next) {
				const source = sourceRanges.get(frame.next);
				// Keep a sibling overlapping match.from in case a later match falls inside it.
				if (source && source.to > match.from) break;
				frame.next = frame.next.nextElementSibling;
			}
			const child = frame.next;
			const source = child && sourceRanges.get(child);
			if (!child || !source || source.from > match.from || source.to < match.to || !child.textContent) {
				return frame.element;
			}
			stack.push({ element: child as HTMLElement, next: child.firstElementChild });
		}
	};
};

// Both matches and rendered text nodes are in source order. Hidden markup has no text node.
export const renderedMatchRanges = (parent: HTMLElement, matches: TextRange[]) => {
	const doc = parent.ownerDocument;
	const walker = doc.createTreeWalker(parent, NodeFilter.SHOW_TEXT);
	const elementContaining = createElementCursor(parent);
	const ranges: Range[] = [];
	let node = walker.nextNode();
	const hiddenIn = new Set<HTMLElement>();
	for (const match of matches) {
		const before = ranges.length;
		while (node) {
			const source = sourceRanges.get(node);
			if (source && source.to > match.from) {
				// Escaped characters retain their leading backslash in the source range only.
				const start = source.to - node.nodeValue!.length;
				if (start >= match.to) break;
				const range = doc.createRange();
				range.setStart(node, Math.max(0, match.from - start));
				range.setEnd(node, Math.min(source.to, match.to) - start);
				ranges.push(range);
				if (source.to > match.to) break;
			}
			node = walker.nextNode();
		}
		if (before === ranges.length) hiddenIn.add(elementContaining(match));
	}
	return { ranges, hiddenIn };
};

export const cellOffsetAtPoint = (cell: HTMLElement, x: number, y: number) => {
	const doc = cell.ownerDocument;
	const caret = doc.caretPositionFromPoint?.(x, y);
	const range = caret ? null : doc.caretRangeFromPoint?.(x, y);
	const node = caret?.offsetNode ?? range?.startContainer;
	const offset = caret?.offset ?? range?.startOffset;
	if (!node || offset === undefined || !cell.contains(node)) return undefined;

	if (node.nodeType === Node.TEXT_NODE) {
		const source = sourceRanges.get(node);
		if (!source) return undefined;
		// A single escaped character spans both the backslash and the character.
		return offset === node.nodeValue!.length ? source.to : source.from + offset;
	}
	const next = node.childNodes[offset];
	return next ? sourceRanges.get(next)?.from : sourceRanges.get(node.lastChild ?? node)?.to;
};

const breakTag = new RegExp(`^${cellBreakPattern.source}$`, 'i');
const literalToken = new RegExp([cellBreakPattern.source, /\\\|/.source].join('|'), 'gi');

const renderInlineMarkdown = (parent: HTMLElement, text: string, state: EditorState) => {
	parent.replaceChildren();
	if (!text) return;
	const doc = parent.ownerDocument;
	const tree = cellParser(state.facet(editorSettingsFacet)).parse(text);
	const source = { sliceDoc: (from: number, to: number) => text.slice(from, to) };

	const appendText = (target: HTMLElement, from: number, to: number) => {
		if (from === to) return;
		const node = target.appendChild(doc.createTextNode(text.slice(from, to)));
		sourceRanges.set(node, { from, to });
	};

	// Highlight only source that stays visible. Walk the tree once on demand,
	// including nested HTML and TeX tokens and inherited styles such as links.
	type Highlight = { from: number; to: number; classes: string };
	let highlights: Highlight[] | undefined;
	let nextHighlight = 0;
	const appendHighlighted = (target: HTMLElement, from: number, to: number) => {
		if (from === to) return;
		if (!highlights) {
			const ranges: Highlight[] = [];
			highlightTree(tree, { style: tags => highlightingFor(state, tags) }, (from, to, classes) => {
				ranges.push({ from, to, classes });
			});
			highlights = ranges;
		}

		// Literal segments are emitted in source order. A highlight can span
		// multiple segments, e.g. a link label containing a table break.
		let pos = from;
		while (nextHighlight < highlights.length) {
			const range = highlights[nextHighlight];
			if (range.from >= to) break;
			if (range.to <= to) nextHighlight++;
			if (range.to <= pos) continue;
			const start = Math.max(pos, range.from);
			appendText(target, pos, start);
			pos = Math.min(to, range.to);
			const span = target.appendChild(doc.createElement('span'));
			span.className = range.classes;
			sourceRanges.set(span, { from: start, to: pos });
			appendText(span, start, pos);
			if (pos === to) break;
		}
		appendText(target, pos, to);
	};

	// Decode table tokens before applying styles so highlighting cannot split
	// a break tag or escaped pipe. Code spans already have their own styling.
	const appendLiteral = (target: HTMLElement, from: number, to: number, writeText: (target: HTMLElement, from: number, to: number)=> void) => {
		let pos = from;
		for (const match of text.slice(from, to).matchAll(literalToken)) {
			const start = from + match.index;
			writeText(target, pos, start);
			pos = start + match[0].length;
			const token = match[0] === '\\|' ? doc.createTextNode('|') : doc.createElement('br');
			sourceRanges.set(target.appendChild(token), { from: start, to: pos });
		}
		writeText(target, pos, to);
	};

	const renderSource = (target: HTMLElement, node: SyntaxNode) => {
		const className = markdownMarkClass(node.name);
		if (className && !breakTag.test(text.slice(node.from, node.to))) {
			target = target.appendChild(doc.createElement('span'));
			target.className = className;
			sourceRanges.set(target, { from: node.from, to: node.to });
		}
		appendLiteral(target, node.from, node.to, appendHighlighted);
	};

	// Only create known elements. Unsupported HTML stays in text nodes.
	const render = (target: HTMLElement, node: SyntaxNode) => {
		if (node.name === 'Document' || node.name === 'Paragraph') {
			renderChildren(target, node, node.from, node.to);
			return;
		}
		if (node.name === 'Escape') {
			const escaped = target.appendChild(doc.createTextNode(text.slice(node.from + 1, node.to)));
			sourceRanges.set(escaped, { from: node.from, to: node.to });
			return;
		}

		const wrapper = wrappers.get(node.name);
		if (!wrapper || !node.firstChild || !node.lastChild) {
			renderSource(target, node);
			return;
		}
		const element = doc.createElement(wrapper);
		const from = node.firstChild.to;
		let to = node.lastChild.from;
		if (node.name === 'Link') {
			// A URL can itself be the label. Only use the destination after ']'.
			const close = node.getChildren('LinkMark')[1];
			const url = close && node.getChildren('URL').find(child => child.from >= close.to);
			if (!url || close.from === from) {
				renderSource(target, node);
				return;
			}
			to = close.from;
			const href = linkDestination(text.slice(url.from, url.to));
			if (dompurify.isValidAttribute('a', 'href', href)) element.setAttribute('href', href);
		}

		const style = getStyleTags(node);
		const classes = style && highlightingFor(state, style.tags);
		if (classes) element.className = classes;
		const markClass = markdownMarkClass(node.name);
		if (markClass) element.classList.add(markClass);
		if (node.name === 'InlineCode') {
			appendLiteral(element, from, to, appendText);
		} else {
			renderChildren(element, node, from, to);
		}
		sourceRanges.set(target.appendChild(element), { from: node.from, to: node.to });
	};

	// Lezer leaves plain text in the gaps between syntax nodes.
	const renderChildren = (target: HTMLElement, node: SyntaxNode, from: number, to: number) => {
		let pos = from;
		// Tags are paired per tag name, so crossing pairs are possible. Only the outer one can become an element.
		const openContentEnds: number[] = [];
		for (let child = node.firstChild; child && child.from < to; child = child.nextSibling) {
			if (child.from < from) continue;
			appendText(target, pos, child.from);
			const pair = inlineHtml(child, source);
			const limit = openContentEnds.length ? openContentEnds[openContentEnds.length - 1] : to;
			if (pair && child.from === pair.from && pair.to <= limit) {
				const element = doc.createElement(pair.tagName);
				if (pair.color) element.style.color = pair.color;
				sourceRanges.set(element, { from: pair.from, to: pair.to });
				target = target.appendChild(element);
				openContentEnds.push(pair.contentTo);
			} else if (pair && openContentEnds.length && child.from === openContentEnds[openContentEnds.length - 1]) {
				openContentEnds.pop();
				target = target.parentElement!;
			} else {
				render(target, child);
			}
			pos = child.to;
		}
		appendText(target, pos, to);
	};

	render(parent, tree.topNode);
};

export default renderInlineMarkdown;
