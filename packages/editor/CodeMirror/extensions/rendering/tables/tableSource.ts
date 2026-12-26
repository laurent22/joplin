import { syntaxTree, syntaxTreeAvailable } from '@codemirror/language';
import { Annotation, EditorState, StateField, Text } from '@codemirror/state';
import { SyntaxNode } from '@lezer/common';
import { resolveTableSource, TextRange } from '../../../utils/markdown/tableUtils';

// Marks root transactions forwarded from the cell editor, so they are not echoed back.
export const cellSyncAnnotation = Annotation.define<boolean>();

interface PendingLine {
	to: number;
	composing: boolean;
}

// Replacing the line under an IME removes its DOM, which can corrupt CodeMirror's view. CodeMirror doesn't
// send a final composition transaction, so the line stays pending until the next edit or the cursor leaves.
export const pendingLineField = StateField.define<PendingLine | null>({
	create: () => null,
	update(previous, tr) {
		if (tr.annotation(cellSyncAnnotation)) return tr.docChanged ? null : previous;
		const lineEnd = tr.newDoc.lineAt(tr.newSelection.main.head).to;
		if (tr.isUserEvent('input.type')) {
			return { to: lineEnd, composing: tr.isUserEvent('input.type.compose') };
		}
		if (!previous) return null;
		const previousEnd = tr.newDoc.lineAt(tr.changes.mapPos(previous.to, -1)).to;
		if (previousEnd !== lineEnd) return null;
		return tr.docChanged ? { to: lineEnd, composing: false } : previous;
	},
});

const isParsedThroughNextLine = (state: EditorState, pos: number) => {
	const { doc } = state;
	const line = doc.lineAt(pos);
	const through = line.number < doc.lines ? doc.line(line.number + 1).to : doc.length;
	// Check the length too: ensureSyntaxTree calls elsewhere advance the shared parse without updating this state's tree.
	return syntaxTree(state).length >= through && syntaxTreeAvailable(state, through);
};

// Lezer parses a leaf block to its end in one step, so a Table node in a partial tree is already complete.
const tableNodeAt = (state: EditorState, pos: number) => {
	let node: SyntaxNode | null = syntaxTree(state).resolve(state.doc.lineAt(pos).to, -1);
	while (node && node.name !== 'Table') node = node.parent;
	return node;
};

// Lezer and markdown-it absorb following lines without pipes as rows; deliberately require at
// least one pipe so plain text typed below a table stays outside the widget.
const tableRowsEnd = (delimiter: SyntaxNode, composingEnd: number | null) => {
	let to = delimiter.to;
	for (let row = delimiter.nextSibling; row; row = row.nextSibling) {
		// Blockquote markers appear between the rows of a quoted table.
		if (row.name === 'QuoteMark') continue;
		if (row.name !== 'TableRow' || row.to === composingEnd || !row.getChild('TableDelimiter')) break;
		to = row.to;
	}
	return to;
};

export const getTableRange = (state: EditorState, node: SyntaxNode) => {
	// Rewriting a nested table would lose its list or blockquote prefixes.
	if (node.parent?.name !== 'Document') return null;
	const delimiter = node.getChild('TableDelimiter');
	if (!delimiter) return null;
	const { doc } = state;
	const pending = state.field(pendingLineField, false);
	// A delimiter row is valid from its first dash, so wait for the cursor to leave before replacing it.
	if (pending?.to === delimiter.to) return null;
	const composingEnd = pending?.composing ? pending.to : null;
	if (composingEnd === doc.lineAt(node.from).to) return null;
	const to = tableRowsEnd(delimiter, composingEnd);
	if (doc.lineAt(to).to !== to) return null;
	return { from: doc.lineAt(node.from).from, to };
};

export const findTableRange = (state: EditorState, pos: number) => {
	if (pos < 0 || pos > state.doc.length) return null;
	const node = tableNodeAt(state, pos);
	const range = node && getTableRange(state, node);
	return range && pos >= range.from && pos <= range.to ? range : null;
};

// For cursor navigation only: `text` doesn't match the document, so it must not be used to rewrite the table.
export const nestedTableSourceAt = (state: EditorState, pos: number) => {
	const node = tableNodeAt(state, pos);
	const delimiter = node?.getChild('TableDelimiter');
	if (!delimiter || node.parent?.name === 'Document') return null;
	const row = node.childBefore(state.doc.lineAt(pos).to);
	if (row?.name === 'TableRow' && pos < row.from) return null;
	const to = tableRowsEnd(delimiter, null);
	// Replace blockquote markers with spaces so that cell offsets still match the document.
	let maskedText = '';
	let from = node.from;
	for (const mark of node.getChildren('QuoteMark')) {
		if (mark.from >= to) break;
		maskedText += state.doc.sliceString(from, mark.from) + ' '.repeat(mark.to - mark.from);
		from = mark.to;
	}
	maskedText += state.doc.sliceString(from, to);
	return resolveTableSource(maskedText, node.from);
};

export const tableTreeReady = (state: EditorState, pos: number) => {
	if (pos < 0 || pos > state.doc.length) return true;
	return !!tableNodeAt(state, pos) || isParsedThroughNextLine(state, pos);
};

// A blank line keeps the parser from absorbing the following block as table rows.
export const needsTableSeparator = (doc: Text, tableTo: number) =>
	tableTo < doc.length && /\S/.test(doc.lineAt(tableTo + 1).text);

export const readTableSource = (doc: Text, { from, to }: TextRange) => {
	if (from < 0 || to > doc.length || from >= to || doc.lineAt(from).from !== from || doc.lineAt(to).to !== to) return null;
	return resolveTableSource(doc.sliceString(from, to), from);
};
