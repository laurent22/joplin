import { ensureSyntaxTree } from '@codemirror/language';
import { StateEffect } from '@codemirror/state';
import { Decoration, DecorationSet, EditorView, ViewPlugin, ViewUpdate } from '@codemirror/view';

const refreshIndent = StateEffect.define<void>();
const supportsHangingIndent = typeof CSS !== 'undefined' && CSS.supports('text-indent', '1px hanging');

type ListMarker = { from: number; to: number; taskMarkerTo?: number };
type ListPrefix = { from: number; markers: ListMarker[]; to: number };
type MeasuredIndent = { from: number; width: number; firstTokenFrom: number; firstTokenTo: number };

// A list marker is a CommonMark bullet or a one to nine digit ordered marker.
// Use the syntax tree to decide whether it is a list, then use only this line's
// prefix, including nested markers on the same line, to find where its text
// begins. Continuation lines and neighbouring items do not affect the indent.
const listPrefixes = (view: EditorView): ListPrefix[] => {
	const prefixes = new Map<number, ListPrefix>();
	for (const { from, to } of view.visibleRanges) {
		ensureSyntaxTree(view.state, to)?.iterate({
			from, to,
			enter: node => {
				if (node.name !== 'ListMark' || node.node.parent?.name !== 'ListItem') return;
				const line = view.state.doc.lineAt(node.from);
				const currentPrefix = prefixes.get(line.from);
				if (currentPrefix && node.from < currentPrefix.to) return;

				const beforeMarker = line.text.slice((currentPrefix?.to ?? line.from) - line.from, node.from - line.from);
				if (!/^(?:[ \t]|>[ \t]?)*$/.test(beforeMarker)) return;
				const afterMarker = line.text.slice(node.from - line.from);
				const prefix = afterMarker.match(/^(?:[-+*]|\d{1,9}[.)])[ \t]+/);
				if (!prefix) return;
				let prefixLength = prefix[0].length;
				const taskMarker = node.node.parent.getChild('Task')?.getChild('TaskMarker');
				if (taskMarker?.from === node.from + prefixLength) {
					const taskPrefix = afterMarker.slice(prefixLength).match(/^\[[ xX]\][ \t]+/);
					if (taskPrefix) prefixLength += taskPrefix[0].length;
				}

				const marker = { from: node.from, to: node.to, taskMarkerTo: taskMarker?.to };
				if (currentPrefix) {
					currentPrefix.markers.push(marker);
					currentPrefix.to = node.from + prefixLength;
				} else {
					prefixes.set(line.from, { from: line.from, markers: [marker], to: node.from + prefixLength });
				}
			},
		});
	}
	return [...prefixes.values()];
};

const measureIndents = (view: EditorView): MeasuredIndent[] => {
	let probe: HTMLSpanElement | undefined;
	const measureText = (text: string, style: CSSStyleDeclaration, monospace: boolean) => {
		if (!probe) {
			probe = view.dom.ownerDocument.createElement('span');
			probe.style.cssText = 'position: fixed; visibility: hidden; pointer-events: none; white-space: pre; width: max-content';
			view.dom.ownerDocument.body.appendChild(probe);
		}
		probe.style.font = style.font;
		if (monospace) probe.style.fontFamily = 'monospace';
		probe.style.letterSpacing = style.letterSpacing;
		probe.style.tabSize = style.tabSize;
		probe.textContent = text;
		return probe.getBoundingClientRect().width;
	};
	const measureVisibleText = (from: number, to: number) => {
		if (from === to) return 0;
		// Start in the first source character so a widget at the same
		// position, such as a plugin's drag handle, is never included.
		const firstCharacterEnd = view.domAtPos(from + 1);
		if (firstCharacterEnd.node.nodeType !== Node.TEXT_NODE || firstCharacterEnd.offset === 0) return null;
		const end = view.domAtPos(to);
		const range = view.dom.ownerDocument.createRange();
		range.setStart(firstCharacterEnd.node, firstCharacterEnd.offset - 1);
		range.setEnd(end.node, end.offset);
		return range.getBoundingClientRect().width;
	};

	try {
		return listPrefixes(view).map(prefix => {
			const lineText = view.state.doc.lineAt(prefix.from).text;
			// Tabs use the line's tab stops, which can differ from the prefix font.
			const monospacePrefix = !lineText.slice(0, prefix.to - prefix.from).includes('\t');
			const firstTokenFrom = prefix.to;
			const firstTokenTo = firstTokenFrom + (lineText.slice(firstTokenFrom - prefix.from).match(/^\S+/u)?.[0].length ?? 0);
			const domPosition = view.domAtPos(prefix.from);
			const lineElement = (domPosition.node instanceof Element ? domPosition.node : domPosition.node.parentElement)?.closest('.cm-line');
			if (!lineElement) return { from: prefix.from, width: 0, firstTokenFrom, firstTokenTo };
			const style = getComputedStyle(lineElement);
			const measureSource = (from: number, to: number) => {
				const source = lineText.slice(from - prefix.from, to - prefix.from);
				return monospacePrefix ? measureText(source, style, true) : measureVisibleText(from, to) ?? measureText(source, style, false);
			};

			// Locate each rendered marker by its source position. This excludes
			// widgets inserted before the list, such as a plugin's drag handle.
			const widgets = new Map<number, Element>();
			for (const widget of lineElement.querySelectorAll('.cm-ext-checkbox-toggle, .cm-bullet-list-marker')) {
				widgets.set(view.posAtDOM(widget), widget);
			}

			let width = 0;
			let sourceFrom = prefix.from;
			for (const marker of prefix.markers) {
				width += measureSource(sourceFrom, marker.from);
				const replacedTo = marker.taskMarkerTo ?? marker.to;
				const widget = widgets.get(marker.from);
				width += widget ? widget.getBoundingClientRect().width : measureSource(marker.from, replacedTo);
				sourceFrom = replacedTo;
			}
			width += measureSource(sourceFrom, prefix.to);

			return { from: prefix.from, width: Math.round(width * 10) / 10, firstTokenFrom, firstTokenTo };
		}).filter(({ width }) => width > 0);
	} finally {
		probe?.remove();
	}
};

const indentWrappedListItems = ViewPlugin.fromClass(class {
	public decorations: DecorationSet = Decoration.none;
	private measuredIndents: string|null = '';

	public constructor(view: EditorView) {
		this.scheduleMeasure(view);
	}

	public update(update: ViewUpdate) {
		if (update.docChanged) {
			this.decorations = this.decorations.map(update.changes);
			// Replacing a whole checklist line can discard its first-token mark
			// even when the measured prefix and token positions stay the same.
			this.measuredIndents = null;
		}
		if (update.docChanged || update.selectionSet || update.viewportChanged || update.geometryChanged) {
			this.scheduleMeasure(update.view);
		}
	}

	private scheduleMeasure(view: EditorView) {
		view.requestMeasure({
			key: this,
			read: () => measureIndents(view),
			write: (indents: MeasuredIndent[]) => {
				const signature = indents.map(({ from, width, firstTokenFrom, firstTokenTo }) => `${from}:${width}:${firstTokenFrom}:${firstTokenTo}`).join(',');
				if (signature === this.measuredIndents) return;
				this.measuredIndents = signature;
				this.decorations = Decoration.set(indents.flatMap(({ from, width, firstTokenFrom, firstTokenTo }) => {
					const ranges = [Decoration.line({
						attributes: {
							// A hanging indent keeps the line box and tab stops in place, so
							// drag handles and nested checkboxes stay at their usual positions.
							// Older WebViews still need the previous wrapping fallback.
							style: supportsHangingIndent
								? `text-indent: ${width}px hanging`
								: `margin-inline-start: ${width}px; text-indent: -${width}px`,
						},
					}).range(from)];
					// CommonMark list indentation uses character columns. Keep the
					// prefix's columns equal even when the editor body font is proportional.
					if (!view.state.doc.sliceString(from, firstTokenFrom).includes('\t')) {
						ranges.push(Decoration.mark({ attributes: { style: 'font-family: monospace' } }).range(from, firstTokenFrom));
					}
					// Let the first run break even though the prefix's space offers an
					// earlier break point. Later prose keeps the usual wrapping rules.
					if (firstTokenTo > firstTokenFrom) {
						ranges.push(Decoration.mark({ attributes: { style: 'word-break: break-all' } }).range(firstTokenFrom, firstTokenTo));
					}
					return ranges;
				}), true);

				// The measurement callback runs during a view update. Publish the
				// new decorations after that update has finished.
				queueMicrotask(() => {
					if (view.plugin(indentWrappedListItems) === this) {
						view.dispatch({ effects: refreshIndent.of() });
					}
				});
			},
		});
	}
}, { decorations: plugin => plugin.decorations });

export default [
	EditorView.theme({
		'& .cm-bullet-list-marker, & .cm-ext-checkbox-toggle': { fontFamily: 'monospace' },
	}),
	indentWrappedListItems,
];
