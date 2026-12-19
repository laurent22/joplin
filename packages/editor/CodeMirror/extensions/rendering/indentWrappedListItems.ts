import { ensureSyntaxTree } from '@codemirror/language';
import { StateEffect } from '@codemirror/state';
import { Decoration, DecorationSet, EditorView, ViewPlugin, ViewUpdate } from '@codemirror/view';

const refreshIndent = StateEffect.define<void>();

type ListPrefix = { from: number; to: number };
type MeasuredIndent = { from: number; width: number };

// A list marker is a CommonMark bullet or a one to nine digit ordered marker.
// Use the syntax tree to decide whether it is a list, then use only this line's
// prefix to find where its text begins. In particular, continuation lines and
// neighbouring list items must not affect the indent.
const listPrefixes = (view: EditorView): ListPrefix[] => {
	const prefixes: ListPrefix[] = [];
	const visitedLines = new Set<number>();
	for (const { from, to } of view.visibleRanges) {
		ensureSyntaxTree(view.state, to)?.iterate({
			from, to,
			enter: node => {
				if (node.name !== 'ListMark' || node.node.parent?.name !== 'ListItem') return;
				const line = view.state.doc.lineAt(node.from);
				if (visitedLines.has(line.from)) return;

				const beforeMarker = line.text.slice(0, node.from - line.from);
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

				visitedLines.add(line.from);
				prefixes.push({ from: line.from, to: node.from + prefixLength });
			},
		});
	}
	return prefixes;
};

// A DOM range measures the rendered prefix itself, including a bullet or
// checkbox widget. Caret coordinates at the start of the text are unsuitable:
// when a long first word wraps, that caret can already be on the next row.
const measurePrefix = (view: EditorView, { from, to }: ListPrefix): number => {
	const start = view.domAtPos(from);
	const end = view.domAtPos(to);
	const range = view.dom.ownerDocument.createRange();
	range.setStart(start.node, start.offset);
	range.setEnd(end.node, end.offset);

	const rects = Array.from(range.getClientRects()).filter(rect => rect.width > 0);
	if (!rects.length) return 0;
	const firstRow = rects.filter(rect => Math.abs(rect.top - rects[0].top) < 1);
	const left = Math.min(...firstRow.map(rect => rect.left));
	const right = Math.max(...firstRow.map(rect => rect.right));
	return Math.round((right - left) * 10) / 10;
};

const measureIndents = (view: EditorView): MeasuredIndent[] => listPrefixes(view).map(prefix => ({
	from: prefix.from,
	width: measurePrefix(view, prefix),
})).filter(({ width }) => width > 0);

const indentWrappedListItems = ViewPlugin.fromClass(class {
	public decorations: DecorationSet = Decoration.none;
	private measuredIndents = '';

	public constructor(view: EditorView) {
		this.scheduleMeasure(view);
	}

	public update(update: ViewUpdate) {
		if (update.docChanged) this.decorations = this.decorations.map(update.changes);
		if (update.docChanged || update.selectionSet || update.viewportChanged || update.geometryChanged) {
			this.scheduleMeasure(update.view);
		}
	}

	private scheduleMeasure(view: EditorView) {
		view.requestMeasure({
			key: this,
			read: () => measureIndents(view),
			write: (indents: MeasuredIndent[]) => {
				const signature = indents.map(({ from, width }) => `${from}:${width}`).join(',');
				if (signature === this.measuredIndents) return;
				this.measuredIndents = signature;
				this.decorations = Decoration.set(indents.map(({ from, width }) => Decoration.line({
					attributes: {
						// Chrome can move an entire first word after a list prefix to the
						// next visual row even with overflow-wrap: anywhere. break-all
						// lets it use the space still available beside the prefix.
						style: `margin-inline-start: ${width}px; text-indent: -${width}px; word-break: break-all`,
					},
				}).range(from)), true);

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

export default indentWrappedListItems;
