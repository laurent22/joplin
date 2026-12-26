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
import { isHistoryTransaction } from 'prosemirror-history';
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

const isInRootParagraph = (selection: Selection) => {
	const { $from } = selection;
	return selection.empty && $from.depth === 1 && $from.parent.type === schema.nodes.paragraph;
};

const isInNonEmptyRootParagraph = (selection: Selection) => {
	return isInRootParagraph(selection) && selection.$from.parent.content.size > 0;
};

const isInMiddleOfParagraph = (selection: Selection) => {
	const { $from } = selection;
	return isInNonEmptyRootParagraph(selection) && $from.parentOffset > 0 &&
		$from.parentOffset < $from.parent.content.size;
};

// Match ProseMirror's iOS detection so an Enter keydown follows its iOS input path.
const isIos = typeof navigator !== 'undefined' && /Apple Computer/.test(navigator.vendor) &&
	(/Mobile\/\w+/.test(navigator.userAgent) || navigator.maxTouchPoints > 2);

// Keep double-hard-break -> paragraph conversion in a DOM handler to avoid
// the cursor issue described in https://github.com/laurent22/joplin/issues/12960.
const compositionEndedAt = new WeakMap<EditorView, number>();
const pendingViewByState = new WeakMap<EditorState, EditorView>();
const iosEnterKeydownByView = new WeakMap<EditorView, { position: number; at: number }>();
type PendingEnter = { position: number; storedMarks: EditorState['storedMarks']; removePrecedingBreak: boolean };
type EnterInputState = { pending: PendingEnter|null; recentHardBreakAt: number|null };
type EnterInputMeta = { pending: PendingEnter|null }|{ hardBreak: true }|{ clear: true };
const enterInputKey = new PluginKey<EnterInputState>('enterInput');
const shouldConvertDoubleHardBreak = (state: EditorState) => {
	return state.selection.empty && enterInputKey.getState(state)?.recentHardBreakAt === state.selection.from;
};
const trackEnter = (view: EditorView, removePrecedingBreak = false) => {
	view.dispatch(view.state.tr.setMeta(enterInputKey, { pending: {
		position: view.state.selection.from, storedMarks: view.state.storedMarks, removePrecedingBreak,
	} } satisfies EnterInputMeta));
	pendingViewByState.set(view.state, view);
};
const clearEnterInput = (view: EditorView) => {
	iosEnterKeydownByView.delete(view);
	const state = enterInputKey.getState(view.state);
	if (state && (state.pending || state.recentHardBreakAt !== null)) {
		view.dispatch(view.state.tr.setMeta(enterInputKey, { clear: true } satisfies EnterInputMeta));
	}
};
const handleEnterInput = new Plugin<EnterInputState>({
	key: enterInputKey,
	state: {
		init: () => ({ pending: null, recentHardBreakAt: null }),
		apply: (tr, value, oldState) => {
			const meta = tr.getMeta(enterInputKey) as EnterInputMeta|undefined;
			if (meta && 'clear' in meta) return { pending: null, recentHardBreakAt: null };
			if (meta && 'hardBreak' in meta) return { pending: null, recentHardBreakAt: tr.selection.from };
			if (meta && 'pending' in meta) return { ...value, pending: meta.pending };
			if (tr.docChanged) {
				let recentHardBreakAt: number|null = null;
				if (value.recentHardBreakAt !== null && tr.getMeta('addToHistory') === false &&
					!tr.getMeta('uiEvent') && !isHistoryTransaction(tr)) {
					const breakStart = tr.mapping.mapResult(value.recentHardBreakAt - 1, 1);
					const cursor = tr.mapping.mapResult(value.recentHardBreakAt, -1);
					if (!breakStart.deleted && !cursor.deleted && cursor.pos === breakStart.pos + 1 &&
						tr.selection.empty && tr.selection.from === cursor.pos &&
						tr.selection.$from.nodeBefore?.type === schema.nodes.hard_break) {
						recentHardBreakAt = cursor.pos;
					}
				}
				if (value.pending?.position === tr.selection.from - 1 && tr.selection.empty &&
					tr.selection.$from.nodeBefore?.type === schema.nodes.hard_break &&
					!tr.getMeta('uiEvent') && !isHistoryTransaction(tr)) {
					// The browser may insert a hard break directly, without running insertHardBreak.
					// Check the changed range rather than scanning the document.
					if (tr.steps.length === 1) {
						// StepMap exposes changed ranges through forEach, though it is not an array.
						// eslint-disable-next-line github/array-foreach
						tr.steps[0].getMap().forEach((oldStart, oldEnd, newStart, newEnd) => {
							if (oldStart === oldEnd && newStart === tr.selection.from - 1 && newEnd === tr.selection.from) {
								recentHardBreakAt = tr.selection.from;
							}
						});
					}
				}
				return { pending: null, recentHardBreakAt };
			}
			if (tr.selectionSet && !tr.selection.eq(oldState.selection)) return { ...value, recentHardBreakAt: null };
			return value;
		},
	},
	view: view => {
		const onCompositionEnd = (event: CompositionEvent) => { compositionEndedAt.set(view, event.timeStamp); };
		view.dom.addEventListener('compositionend', onCompositionEnd, true);
		return {
			update: (view, previousState) => {
				if (previousState.doc !== view.state.doc) iosEnterKeydownByView.delete(view);
				if (enterInputKey.getState(previousState)?.pending && enterInputKey.getState(view.state)?.pending) {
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
		handleDOMEvents: {
			keydown: (view, event) => {
				const lastCompositionEnd = compositionEndedAt.get(view);
				compositionEndedAt.delete(view);
				if (event.key !== 'Enter' && event.keyCode !== 13) {
					// Virtual keyboards can report an unknown key before insertParagraph.
					if (event.key && event.key !== 'Unidentified' && event.key !== 'Process' && event.keyCode !== 229) {
						clearEnterInput(view);
					}
					return false;
				}
				if (lastCompositionEnd !== undefined && Math.abs(event.timeStamp - lastCompositionEnd) < 500) return false;
				const commandResult = shouldConvertDoubleHardBreak(view.state) &&
					convertDoubleHardBreakToNewParagraph(view.state, view.dispatch);
				if (commandResult) {
					event.preventDefault();
					return true;
				}
				if (isIos && view.editable && !view.composing && !event.isComposing &&
					!event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey &&
					isInNonEmptyRootParagraph(view.state.selection)) {
					iosEnterKeydownByView.set(view, { position: view.state.selection.from, at: Date.now() });
					trackEnter(view);
					return false;
				}
				// Leave the browser action intact so beforeinput can handle this Enter.
				if (view.editable && 'onbeforeinput' in view.dom && !view.composing && !event.isComposing &&
					!event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey &&
					isInMiddleOfParagraph(view.state.selection)) {
					trackEnter(view);
					return true;
				}
				return false;
			},
			pointerdown: view => {
				clearEnterInput(view);
				return false;
			},
			beforeinput: (view, event) => {
				if (event.inputType !== 'insertParagraph') return false;
				if (event.isComposing || !view.editable || view.composing) return false;
				const iosEnterKeydown = iosEnterKeydownByView.get(view);
				iosEnterKeydownByView.delete(view);
				if (isIos && iosEnterKeydown?.position === view.state.selection.from &&
					Date.now() - iosEnterKeydown.at < 500) return false;
				if (!event.cancelable) {
					if (isInNonEmptyRootParagraph(view.state.selection)) trackEnter(view, shouldConvertDoubleHardBreak(view.state));
					return false;
				}
				if (shouldConvertDoubleHardBreak(view.state) && convertDoubleHardBreakToNewParagraph(view.state, view.dispatch)) {
					event.preventDefault();
					return true;
				}
				if (!isInNonEmptyRootParagraph(view.state.selection)) return false;
				const enterEvent = new KeyboardEvent('keydown', { key: 'Enter', cancelable: true });
				if (!view.someProp('handleKeyDown', handler => handler(view, enterEvent))) return false;
				if (enterInputKey.getState(view.state)?.pending) {
					view.dispatch(view.state.tr.setMeta(enterInputKey, { pending: null } satisfies EnterInputMeta));
				}
				event.preventDefault();
				return true;
			},
		},
	},
	appendTransaction: (transactions, oldState, newState) => {
		const pendingEnter = enterInputKey.getState(oldState)?.pending;
		if (!pendingEnter || !transactions.some(tr => tr.docChanged) ||
			transactions.some(tr => tr.getMeta('uiEvent') || isHistoryTransaction(tr))) return null;
		const originalSelection = TextSelection.create(oldState.doc, pendingEnter.position);
		const { $from } = originalSelection;
		if (!isInNonEmptyRootParagraph(originalSelection)) return null;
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
		if (!parsedContent || !(parsedContent.eq(before.content) ||
			($from.nodeBefore?.type === schema.nodes.hard_break && parsedContent.eq(before.content.cut(0, before.content.size - 1))))) return null;
		for (let i = 0; i < oldState.doc.childCount; i++) {
			if (i !== index && !oldState.doc.child(i).eq(newState.doc.child(i + (i > index ? 1 : 0)))) return null;
		}
		if (pendingEnter.removePrecedingBreak) {
			if ($from.nodeBefore?.type !== schema.nodes.hard_break) return null;
			return newState.tr.delete(pendingEnter.position - 1, pendingEnter.position);
		}

		const hardBreakTransaction = oldState.tr.setSelection(originalSelection);
		if (pendingEnter.storedMarks) hardBreakTransaction.setStoredMarks(pendingEnter.storedMarks);
		hardBreakTransaction.replaceSelectionWith(schema.nodes.hard_break.create());
		const from = $from.before();
		const tr = newState.tr.replaceWith(from, from + before.nodeSize + after.nodeSize, hardBreakTransaction.doc.child(index));
		tr.setSelection(TextSelection.create(tr.doc, hardBreakTransaction.selection.from));
		tr.setMeta(enterInputKey, { hardBreak: true } satisfies EnterInputMeta);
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
				.scrollIntoView()
				.setMeta(enterInputKey, { hardBreak: true } satisfies EnterInputMeta),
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
