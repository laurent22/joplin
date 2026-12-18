import { isolateHistory } from '@codemirror/commands';
import { EditorView } from '@codemirror/view';
import { noteIdFacet } from '../extensions/selectedNoteIdExtension';

export enum ClipboardAction {
	Cut = 'cut',
	Copy = 'copy',
}

type OnWriteClipboard = (text: string)=> Promise<void>;
const cutOrCopyText = (onWriteClipboard: OnWriteClipboard, action: ClipboardAction) => async (view: EditorView) => {
	const state = view.state;
	const selections = state.selection.ranges.map(range => (
		state.sliceDoc(range.from, range.to)
	));
	const nonEmptySelections = selections.filter(s => !!s);

	const cutTransactions = [];
	if (nonEmptySelections.length > 0) {
		await onWriteClipboard(nonEmptySelections.join('\n'));

		cutTransactions.push(state.replaceSelection(''));
	} else {
		const selectedLine = state.doc.lineAt(state.selection.main.anchor);
		await onWriteClipboard(`${selectedLine.text}\n`);

		cutTransactions.push({
			changes: [{
				from: selectedLine.from,
				to: Math.min(selectedLine.to + 1, state.doc.length),
				insert: '',
			}],
		});
	}

	cutTransactions.push({
		annotations: [isolateHistory.of('full')],
		userEvent: 'delete.cut',
	});

	const isDocUnchanged = state.doc === view.state.doc;
	const isNoteUnchanged = state.facet(noteIdFacet) === view.state.facet(noteIdFacet);
	if (action === ClipboardAction.Cut && isDocUnchanged && isNoteUnchanged) {
		view.dispatch(...cutTransactions);
	}

	return true;
};

export default cutOrCopyText;
