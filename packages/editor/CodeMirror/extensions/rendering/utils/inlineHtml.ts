import { SyntaxNodeRef } from '@lezer/common';
import htmlNodeInfo, { HtmlNodeInfo, HtmlSource } from '../../../utils/htmlNodeInfo';

const supportedInlineHtmlTags = ['sub', 'sup', 'strike', 'span'] as const;
export type InlineHtmlTagName = typeof supportedInlineHtmlTags[number];

const isMatchingTag = (tagName: string, info: HtmlNodeInfo) => {
	return info.tagName()?.toLowerCase() === tagName;
};
export const isMatchingOpeningTag = (tagName: string, info: HtmlNodeInfo) => {
	return isMatchingTag(tagName, info) && info.opening;
};
const isMatchingClosingTag = (tagName: string, info: HtmlNodeInfo) => {
	return isMatchingTag(tagName, info) && info.closing;
};

export const findClosingTag = (tagName: string, openingTag: SyntaxNodeRef, source: HtmlSource) => {
	const openingTagInfo = htmlNodeInfo(openingTag, source);
	// Self-closing?
	if (openingTagInfo.closing) {
		return openingTag;
	}

	let cursor = openingTag.node.nextSibling;
	let nestedTagCounter = 1;

	// Find the matching closing tag
	for (; !!cursor && nestedTagCounter > 0; cursor = cursor.nextSibling) {
		const info = htmlNodeInfo(cursor, source);
		if (info && isMatchingOpeningTag(tagName, info)) {
			nestedTagCounter ++;
		} else if (info && isMatchingClosingTag(tagName, info)) {
			nestedTagCounter --;
		}

		if (nestedTagCounter === 0) {
			break;
		}
	}

	return cursor;
};

const findOpeningTag = (tagName: string, closingTag: SyntaxNodeRef, source: HtmlSource) => {
	const closingTagInfo = htmlNodeInfo(closingTag, source);
	// Self-closing?
	if (closingTagInfo.opening) {
		return closingTag;
	}

	let cursor = closingTag.node.prevSibling;
	let nestedTagCounter = 1;

	// Find the matching opening tag
	for (; !!cursor && nestedTagCounter > 0; cursor = cursor.prevSibling) {
		const info = htmlNodeInfo(cursor, source);
		if (info && isMatchingClosingTag(tagName, info)) {
			nestedTagCounter ++;
		} else if (info && isMatchingOpeningTag(tagName, info)) {
			nestedTagCounter --;
		}

		if (nestedTagCounter === 0) {
			break;
		}
	}

	return cursor;
};

export const getMatchingTagRange = (tagName: string, node: SyntaxNodeRef, source: HtmlSource): [number, number] | null => {
	const info = htmlNodeInfo(node, source);
	if (!info || !isMatchingTag(tagName, info)) return null;

	if (info.opening && info.closing) {
		return null;
	}

	if (info.opening) {
		const closingTag = findClosingTag(tagName, node, source);
		if (!closingTag) return null;
		const content = source.sliceDoc(node.to, closingTag.from);
		if (!content.trim()) return null;
		return [node.from, closingTag.to];
	}

	if (info.closing) {
		const openingTag = findOpeningTag(tagName, node, source);
		if (!openingTag) return null;
		const content = source.sliceDoc(openingTag.to, node.from);
		if (!content.trim()) return null;
		return [openingTag.from, node.to];
	}

	return null;
};

export const spanColor = (info: HtmlNodeInfo) => {
	const styles = info.getAttr('style') ?? '';
	const colorMatch = styles.match(/color:\s*(#?[a-z0-9A-Z]+|rgba?\([0-9, ]+\))(;|$)/);
	return colorMatch?.[1];
};

// Resolves a supported opening or closing tag to its matched pair, for renderers that don't use the decoration extensions.
const inlineHtml = (node: SyntaxNodeRef, source: HtmlSource) => {
	if (node.name !== 'HTMLTag') return null;
	const info = htmlNodeInfo(node, source);
	const tagName = info?.tagName()?.toLowerCase();
	if (!supportedInlineHtmlTags.some(name => name === tagName)) return null;

	if (!getMatchingTagRange(tagName, node, source)) return null;
	const openingTag = info.opening ? node : findOpeningTag(tagName, node, source);
	const closingTag = info.opening ? findClosingTag(tagName, node, source) : node;
	return {
		tagName: tagName as InlineHtmlTagName,
		color: tagName === 'span' ? spanColor(htmlNodeInfo(openingTag, source)) : undefined,
		from: openingTag.from,
		to: closingTag.to,
		contentFrom: openingTag.to,
		contentTo: closingTag.from,
	};
};

export default inlineHtml;
