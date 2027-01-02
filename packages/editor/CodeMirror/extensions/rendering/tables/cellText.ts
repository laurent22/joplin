import { ChangeSet, EditorSelection, EditorState, SelectionRange, Text, Transaction } from '@codemirror/state';
import { findPipeEscapes, TextEdit, TextRange } from '../../../utils/markdown/tableUtils';

const cellBreak = '<br>';
export const cellBreakPattern = /<br[ \t]*\/?>/gi;

const decodeBreaks = (text: string) => {
	const changes = [];
	for (const match of text.matchAll(cellBreakPattern)) {
		changes.push({ from: match.index, to: match.index + match[0].length, insert: '\n' });
	}
	return changes;
};

const encodeBreaks = (text: string) => {
	const changes = [];
	for (const match of text.matchAll(/\n/g)) {
		changes.push({ from: match.index, to: match.index + 1, insert: cellBreak });
	}
	return changes;
};

export const cellEncodingChanges = (text: string) => [...findPipeEscapes(text), ...encodeBreaks(text)];

export const linkDestination = (source: string) => {
	const destination = source.replace(/\\\|/g, '|');
	return destination.startsWith('<') && destination.endsWith('>') ? destination.slice(1, -1) : destination;
};

// The nested editor keeps real line breaks locally. A tag can be spelled several ways, so
// map through the actual source instead of assuming a fixed width for every break.
export const cellText = (state: EditorState, range: TextRange) => {
	const source = state.doc.slice(range.from, range.to);
	const decode = (text: Text) => ChangeSet.of(decodeBreaks(text.toString()), text.length);
	const rootSelection = (decoding: ChangeSet) => (selection: SelectionRange) => {
		const encoding = decoding.invertedDesc;
		return EditorSelection.single(range.from + encoding.mapPos(selection.anchor), range.from + encoding.mapPos(selection.head));
	};
	const current = decode(source);
	return {
		get text() {
			return current.apply(source).toString();
		},
		toLocal: (pos: number, side: number) => current.mapPos(pos - range.from, side),
		rootSelection: rootSelection(current),
		// Map only the edited spans. Untouched <br/> and <BR> tags retain their spelling.
		encodeEdit: (tr: Transaction) => {
			const encoding = current.invertedDesc;
			const edits: TextEdit[] = [];
			tr.changes.iterChanges((from, to, _fromB, _toB, inserted) => {
				edits.push({ from: encoding.mapPos(from), to: encoding.mapPos(to), insert: inserted.toString().replace(/\n/g, cellBreak) });
			});
			const next = ChangeSet.of(edits, source.length).apply(source);
			const changes = edits.map(({ from, to, insert }) => ({ from: range.from + from, to: range.from + to, insert }));
			return { changes, length: next.length, rootSelection: rootSelection(decode(next)) };
		},
	};
};

export const cellTextFilter = EditorState.transactionFilter.of(tr => {
	if (!tr.docChanged) return tr;
	const text = tr.newDoc.toString();
	const fixes = [...findPipeEscapes(text), ...decodeBreaks(text)];
	return fixes.length ? [tr, { changes: fixes, sequential: true }] : tr;
});
