import makeInlineReplaceExtension from './utils/makeInlineReplaceExtension';
import { Decoration } from '@codemirror/view';
import htmlNodeInfo, { HtmlNodeInfo } from '../../utils/htmlNodeInfo';
import { findClosingTag, getMatchingTagRange, InlineHtmlTagName, isMatchingOpeningTag, spanColor } from './utils/inlineHtml';
import { SyntaxNodeRef } from '@lezer/common';
import { EditorSelection, EditorState } from '@codemirror/state';
import makeHideReplaceExtension from './utils/makeHideReplaceExtension';

type OnRenderTagContent = (openingTag: HtmlNodeInfo)=> Decoration;
const createHtmlReplacementExtension = (tagName: string, onRenderContent: OnRenderTagContent) => {
	const selectionIntersectsRange = (selection: EditorSelection, from: number, to: number) => {
		const rangeContains = (point: number) => point >= from && point <= to;
		const selectionContains = (point: number) => point >= selection.main.from && point <= selection.main.to;
		return rangeContains(selection.main.from) || rangeContains(selection.main.to)
			|| selectionContains(from) || selectionContains(to);
	};

	const selectionTouchesTag = (node: SyntaxNodeRef, state: EditorState) => {
		const range = getMatchingTagRange(tagName, node, state);
		if (!range) return false;
		return selectionIntersectsRange(state.selection, range[0], range[1]);
	};

	const hideTags = makeHideReplaceExtension({
		getRevealStrategy: (node, state) => {
			return selectionTouchesTag(node, state);
		},
		shouldHide: (node, state) => {
			return !!getMatchingTagRange(tagName, node, state);
		},
		getSelectionOwner: (node, state) => {
			const range = getMatchingTagRange(tagName, node, state);
			return range ? { from: range[0], to: range[1] } : null;
		},
	});

	const styleContent = makeInlineReplaceExtension({
		getRevealStrategy: (node, state) => {
			return selectionTouchesTag(node, state);
		},
		createDecoration: (node, state) => {
			const info = htmlNodeInfo(node, state);
			if (!info || !isMatchingOpeningTag(tagName, info)) return null;
			if (!getMatchingTagRange(tagName, node, state)) return null;
			return onRenderContent(info);
		},
		getDecorationRange(node, state) {
			const closingTag = findClosingTag(tagName, node, state);

			if (closingTag) {
				return [node.to, closingTag.from];
			} else {
				return null;
			}
		},
	});

	return [hideTags, styleContent];
};


// Keyed by the tags table cells render, so the two cannot drift apart.
const tagDecorations: Record<InlineHtmlTagName, OnRenderTagContent> = {
	sub: () => Decoration.mark({ tagName: 'sub' }),
	sup: () => Decoration.mark({ tagName: 'sup' }),
	strike: () => Decoration.mark({ tagName: 'strike' }),
	span: (info) => {
		const color = spanColor(info);

		return Decoration.mark({
			attributes: {
				style: color ? `color: ${color};` : '',
			},
		});
	},
};

export default Object.entries(tagDecorations).flatMap(([tagName, render]) => createHtmlReplacementExtension(tagName, render));
