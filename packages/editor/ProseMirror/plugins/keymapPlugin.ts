import { buildKeymap as buildBaseKeymap } from 'prosemirror-example-setup';
import schema from '../schema';
import { keymap } from 'prosemirror-keymap';
import { baseKeymap, chainCommands, exitCode, liftEmptyBlock, newlineInCode } from 'prosemirror-commands';
import { liftListItem, sinkListItem, splitListItem } from 'prosemirror-schema-list';
import commands from '../commands/commands';
import { EditorCommandType } from '../../types';
import { Command, EditorState, Selection, TextSelection, Plugin, PluginKey } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import { DOMParser as ProseMirrorDomParser } from 'prosemirror-model';
import splitBlockAs from '../vendor/splitBlockAs';
import canReplaceSelectionWith from '../utils/canReplaceSelectionWith';

const splitBlockAsDefault = splitBlockAs();
const splitBlockAsParagraph = splitBlockAs(() => ({ type: schema.nodes.paragraph }));

const convertDoubleHardBreakToNewParagraph: Command = (state, dispatch) => {
	const { from, to } = state.selection;
	let foundHardBreak = false;
	let hardBreakFrom = -1;
	state.doc.nodesBetween(from - 1, to, (node, pos) => {
		if (node.type === schema.nodes.hard_break) {
			foundHardBreak = true;
			hardBreakFrom = pos;
		}
		return !foundHardBreak;
	});

	if (foundHardBreak) {
		const updatedSelection = TextSelection.create(state.doc, hardBreakFrom, to);
		const tr = state.tr.setSelection(updatedSelection);
		const splitBlockTransaction = splitBlockAsParagraph(updatedSelection, tr) || splitBlockAsDefault(updatedSelection, tr);

		if (splitBlockTransaction && dispatch) {
			dispatch(splitBlockTransaction);
		}

		return !!splitBlockTransaction;
	}

	return false;
};

const listItemTypes = [
	// Apply the list item keymap to all list item types
	// Ref: Default keymap in prosemirror-example-setup.
	schema.nodes.list_item, schema.nodes.task_list_item,
];

const isInEmptyListItem = (state: EditorState) => {
	const anchor = state.selection.$anchor;
	const selectionGrandparent = anchor.node(Math.max(0, anchor.depth - 1));
	const inList = listItemTypes.includes(selectionGrandparent?.type);

	return inList && anchor.parent.content.size === 0;
};

const isInEmptyParagraph = (state: EditorState) => {
	const selectionParent = state.selection.$anchor.parent;
	return state.selection.empty &&
		state.selection.$anchor.parent.type === schema.nodes.paragraph &&
		selectionParent.content.size === 0;
};

const isInMiddleOfParagraph = (selection: Selection) => {
	const { $from } = selection;
	return selection.empty && $from.depth === 1 && $from.parent.type === schema.nodes.paragraph &&
		$from.parentOffset > 0 && $from.parentOffset < $from.parent.content.size &&
		$from.nodeBefore?.type !== schema.nodes.hard_break;
};

// Keep double-hard-break -> paragraph conversion in a DOM handler to avoid
// the cursor issue described in https://github.com/laurent22/joplin/issues/12960.
const compositionEndedAt = new WeakMap<EditorView, number>();
const pendingViewByState = new WeakMap<EditorState, EditorView>();
type PendingEnter = { position: number; storedMarks: EditorState['storedMarks']; convertToParagraph: boolean };
const enterInputKey = new PluginKey<PendingEnter|null>('enterInput');
const trackEnter = (view: EditorView, convertToParagraph = false) => {
	view.dispatch(view.state.tr.setMeta(enterInputKey, {
		position: view.state.selection.from, storedMarks: view.state.storedMarks, convertToParagraph,
	}));
	pendingViewByState.set(view.state, view);
};
const handleEnterInput = new Plugin<PendingEnter|null>({
	key: enterInputKey,
	state: {
		init: () => null,
		apply: (tr, pending) => {
			const value = tr.getMeta(enterInputKey);
			return value === undefined ? (tr.docChanged ? null : pending) : value;
		},
	},
	view: view => {
		const onCompositionEnd = (event: CompositionEvent) => { compositionEndedAt.set(view, event.timeStamp); };
		view.dom.addEventListener('compositionend', onCompositionEnd, true);
		return {
			update: (view, previousState) => {
				if (enterInputKey.getState(previousState) !== null && enterInputKey.getState(view.state) !== null) {
					pendingViewByState.set(view.state, view);
				}
			},
			destroy: () => {
				view.dom.removeEventListener('compositionend', onCompositionEnd, true);
				compositionEndedAt.delete(view);
			},
		};
	},
	props: {
		handleKeyDown: (view, event) => {
			const pendingEnter = enterInputKey.getState(view.state);
			return !!pendingEnter?.convertToParagraph && (event.key === 'Enter' || event.keyCode === 13) &&
				convertDoubleHardBreakToNewParagraph(view.state, view.dispatch);
		},
		handleDOMEvents: {
			keydown: (view, event) => {
				const lastCompositionEnd = compositionEndedAt.get(view);
				compositionEndedAt.delete(view);
				if (event.key === 'Enter' || event.keyCode === 13) {
					if (lastCompositionEnd !== undefined && Math.abs(event.timeStamp - lastCompositionEnd) < 500) return false;
					const commandResult = convertDoubleHardBreakToNewParagraph(view.state, view.dispatch);
					if (commandResult) {
						event.preventDefault();
						return true;
					}
					// Leave the browser action intact so beforeinput can handle this Enter.
					if (view.editable && 'onbeforeinput' in view.dom && !view.composing && !event.isComposing &&
						!event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey &&
						isInMiddleOfParagraph(view.state.selection)) {
						trackEnter(view);
						return true;
					}
				}
				return false;
			},
			beforeinput: (view, event) => {
				if (event.inputType !== 'insertParagraph' || event.isComposing ||
					!view.editable || view.composing) return false;
				if (convertDoubleHardBreakToNewParagraph(view.state, event.cancelable ? view.dispatch : undefined)) {
					if (event.cancelable) {
						event.preventDefault();
						return true;
					}
					trackEnter(view, true);
					return false;
				}
				if (!isInMiddleOfParagraph(view.state.selection)) return false;
				if (!event.cancelable) {
					trackEnter(view);
					return false;
				}
				const enterEvent = new KeyboardEvent('keydown', { key: 'Enter', cancelable: true });
				if (!view.someProp('handleKeyDown', handler => handler(view, enterEvent))) return false;
				if (enterInputKey.getState(view.state) !== null) view.dispatch(view.state.tr.setMeta(enterInputKey, null));
				event.preventDefault();
				return true;
			},
		},
	},
	appendTransaction: (transactions, oldState, newState) => {
		const pendingEnter = enterInputKey.getState(oldState);
		if (!pendingEnter || !transactions.some(tr => tr.docChanged) ||
			transactions.some(tr => tr.getMeta('uiEvent'))) return null;
		const originalSelection = TextSelection.create(oldState.doc, pendingEnter.position);
		const { $from } = originalSelection;
		if (pendingEnter.convertToParagraph) {
			if ($from.depth !== 1 || $from.parent.type !== schema.nodes.paragraph ||
				$from.nodeBefore?.type !== schema.nodes.hard_break) return null;
		} else if (!isInMiddleOfParagraph(originalSelection)) {
			return null;
		}
		if (newState.doc.childCount !== oldState.doc.childCount + 1) return null;

		const index = $from.index(0);
		const before = newState.doc.child(index);
		const after = newState.doc.child(index + 1);
		if (before.type !== schema.nodes.paragraph || after.type !== schema.nodes.paragraph ||
			!before.content.eq($from.parent.content.cut(0, $from.parentOffset)) ||
			!after.content.eq($from.parent.content.cut($from.parentOffset))) return null;
		const domParagraph = pendingViewByState.get(oldState)?.nodeDOM($from.before());
		if (!domParagraph) return null;
		const parsedParagraph = domParagraph.cloneNode(true);
		// ProseMirror ignores a final BR used for cursor placement after inline nodes.
		if (parsedParagraph.lastChild?.nodeName === 'BR') parsedParagraph.removeChild(parsedParagraph.lastChild);
		const parsedContent = ProseMirrorDomParser.fromSchema(schema).parse(parsedParagraph, { preserveWhitespace: true }).firstChild?.content;
		const beforeWithoutBreak = before.content.cut(0, before.content.size - 1);
		if (!parsedContent || !(parsedContent.eq(before.content) ||
			(pendingEnter.convertToParagraph && parsedContent.eq(beforeWithoutBreak)))) return null;
		for (let i = 0; i < oldState.doc.childCount; i++) {
			if (i !== index && !oldState.doc.child(i).eq(newState.doc.child(i + (i > index ? 1 : 0)))) return null;
		}

		if (pendingEnter.convertToParagraph) {
			const tr = newState.tr.delete(pendingEnter.position - 1, pendingEnter.position);
			tr.setSelection(TextSelection.create(tr.doc, pendingEnter.position + 1));
			return tr;
		}
		const hardBreakTransaction = oldState.tr.setSelection(originalSelection);
		if (pendingEnter.storedMarks) hardBreakTransaction.setStoredMarks(pendingEnter.storedMarks);
		hardBreakTransaction.replaceSelectionWith(schema.nodes.hard_break.create());
		const from = $from.before();
		const tr = newState.tr.replaceWith(from, from + before.nodeSize + after.nodeSize, hardBreakTransaction.doc.child(index));
		tr.setSelection(TextSelection.create(tr.doc, hardBreakTransaction.selection.from));
		return tr;
	},
});

const insertHardBreak: Command = (state, dispatch) => {
	// Avoid adding hard breaks at the beginning of list items
	if (isInEmptyListItem(state)) return false;
	// Avoid adding hard breaks at the beginning of paragraphs -- certain input rules
	// only work when the cursor is at the beginning of a paragraph. If a paragraph
	// starts with a hard break, it may incorrectly appear to the user that the cursor is at the
	// start of a paragraph, leading to unexpected behavior related to input rules.
	if (isInEmptyParagraph(state)) return false;
	if (!canReplaceSelectionWith(state.selection, schema.nodes.hard_break)) return false;

	if (dispatch) {
		const hardBreak = schema.nodes.hard_break.create();

		// Default to inserting a hard break. See https://github.com/ProseMirror/prosemirror-example-setup/blob/8c11be6850604081dceda8f36e08d2426875e19a/src/keymap.ts#L77C26-L77C39
		dispatch(
			state.tr.replaceSelectionWith(hardBreak)
				.scrollIntoView(),
		);
	}
	return true;
};

const keymapExtension = [
	listItemTypes.map(itemType => keymap({
		'Enter': splitListItem(itemType),
		'Mod-[': liftListItem(itemType),
		'Mod-]': sinkListItem(itemType),
	})),
	handleEnterInput,
	keymap({
		'Enter': chainCommands(
			newlineInCode,
			exitCode,
			liftEmptyBlock,
			insertHardBreak,
		),
	}),
	keymap({
		'Mod-k': commands[EditorCommandType.EditLink],
		'Mod-i': commands[EditorCommandType.ToggleItalicized],
		'Mod-`': commands[EditorCommandType.ToggleCode],
		'Mod-f': commands[EditorCommandType.ToggleSearch],
	}),
	keymap(buildBaseKeymap(schema)),
	keymap(baseKeymap),
].flat();

export default keymapExtension;
