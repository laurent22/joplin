import { Plugin, TextSelection } from 'prosemirror-state';
import { history, redo, undo } from 'prosemirror-history';
import { Decoration, DecorationSet } from 'prosemirror-view';
import createTestEditor from '../testing/createTestEditor';
import keymapExtension from './keymapPlugin';
import { onResourceDownloaded } from './imagePlugin';

const pressEnter = (view: ReturnType<typeof createTestEditor>) => {
	const event = new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true, cancelable: true });
	view.dom.dispatchEvent(event);
	return event;
};

const insertParagraph = (view: ReturnType<typeof createTestEditor>, isComposing = false) => {
	const event = new InputEvent('beforeinput', {
		bubbles: true, cancelable: true, inputType: 'insertParagraph', isComposing,
	});
	view.dom.dispatchEvent(event);
	return event;
};

const applyNativeParagraphSplit = (view: ReturnType<typeof createTestEditor>) => {
	const paragraph = view.dom.querySelector('p');
	paragraph.textContent = 'New';
	const remainder = document.createElement('p');
	remainder.textContent = 'Existing';
	paragraph.after(remainder);
	(view as typeof view & { domObserver: { flush(): void } }).domObserver.flush();
};

describe('keymapPlugin', () => {
	it('uses the existing hard-break command for Enter in the middle of a paragraph', () => {
		const view = createTestEditor({ html: '<p>NewExisting</p>', plugins: keymapExtension });
		view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 4)));

		expect(pressEnter(view).defaultPrevented).toBe(false);
		expect(view.state.doc.firstChild.textContent).toBe('NewExisting');
		expect(insertParagraph(view).defaultPrevented).toBe(true);
		expect(view.state.doc.childCount).toBe(1);
		expect(view.state.doc.firstChild.toJSON().content).toEqual([
			{ type: 'text', text: 'New' },
			{ type: 'hard_break' },
			{ type: 'text', text: 'Existing' },
		]);
		expect(view.state.selection.from).toBe(5);
		view.destroy();
	});

	it('handles mobile input without a keydown event', () => {
		const view = createTestEditor({ html: '<p>NewExisting</p>', plugins: keymapExtension });
		view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 4)));
		expect(insertParagraph(view).defaultPrevented).toBe(true);
		expect(view.state.doc.firstChild.child(1).type.name).toBe('hard_break');
		view.destroy();
	});

	it('handles a native paragraph split when beforeinput is missing', () => {
		const view = createTestEditor({ html: '<p>NewExisting</p>', plugins: keymapExtension });
		view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 4)));
		expect(pressEnter(view).defaultPrevented).toBe(false);
		applyNativeParagraphSplit(view);
		expect(view.state.doc.childCount).toBe(1);
		expect(view.state.doc.firstChild.toJSON().content).toEqual([
			{ type: 'text', text: 'New' },
			{ type: 'hard_break' },
			{ type: 'text', text: 'Existing' },
		]);
		view.destroy();
	});

	it('uses the Enter position after a selection-only update', () => {
		const view = createTestEditor({ html: '<p>NewExisting</p>', plugins: keymapExtension });
		view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 4)));
		pressEnter(view);
		view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 8)));
		const paragraph = view.dom.querySelector('p');
		paragraph.textContent = 'New';
		const remainder = document.createElement('p');
		remainder.textContent = 'Existing';
		paragraph.after(remainder);
		view.dispatch(view.state.tr.split(4));
		expect(view.state.doc.childCount).toBe(1);
		expect(view.state.doc.firstChild.toJSON().content).toEqual([
			{ type: 'text', text: 'New' },
			{ type: 'hard_break' },
			{ type: 'text', text: 'Existing' },
		]);
		expect(view.state.selection.from).toBe(5);
		view.destroy();
	});

	it('preserves stored marks when correcting a native split', () => {
		const view = createTestEditor({ html: '<p>NewExisting</p>', plugins: keymapExtension });
		view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 4)));
		view.dispatch(view.state.tr.setStoredMarks([view.state.schema.marks.strong.create()]));
		pressEnter(view);
		view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 8)));
		const paragraph = view.dom.querySelector('p');
		paragraph.textContent = 'New';
		const remainder = document.createElement('p');
		remainder.textContent = 'Existing';
		paragraph.after(remainder);
		view.dispatch(view.state.tr.split(4));
		expect(view.state.doc.childCount).toBe(1);
		expect(view.state.doc.firstChild.child(1).marks[0].type).toBe(view.state.schema.marks.strong);
		view.destroy();
	});

	it('preserves whitespace before the split', () => {
		const view = createTestEditor({ html: '<p>New Existing</p>', plugins: keymapExtension });
		view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 5)));
		pressEnter(view);
		const paragraph = view.dom.querySelector('p');
		paragraph.textContent = 'New ';
		const remainder = document.createElement('p');
		remainder.textContent = 'Existing';
		paragraph.after(remainder);
		view.dispatch(view.state.tr.split(5));
		expect(view.state.doc.childCount).toBe(1);
		expect(view.state.doc.firstChild.toJSON().content).toEqual([
			{ type: 'text', text: 'New ' },
			{ type: 'hard_break' },
			{ type: 'text', text: 'Existing' },
		]);
		view.destroy();
	});

	it('ignores ProseMirror trailing breaks after inline content', () => {
		const view = createTestEditor({ html: '<p>New<img src="/image.png">Existing</p>', plugins: keymapExtension });
		view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 5)));
		pressEnter(view);
		const paragraph = view.dom.querySelector('p');
		paragraph.innerHTML = 'New<img src="/image.png"><br class="ProseMirror-trailingBreak">';
		const remainder = document.createElement('p');
		remainder.textContent = 'Existing';
		paragraph.after(remainder);
		view.dispatch(view.state.tr.split(5));
		expect(view.state.doc.childCount).toBe(1);
		expect(view.state.doc.firstChild.child(2).type.name).toBe('hard_break');
		view.destroy();
	});

	it('does not rewrite a command-created split after keydown', () => {
		const view = createTestEditor({ html: '<p>NewExisting</p>', plugins: keymapExtension });
		view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 4)));
		pressEnter(view);
		view.dispatch(view.state.tr.split(4));
		expect(view.state.doc.childCount).toBe(2);
		view.destroy();
	});

	it('recognizes the split with a root widget in the DOM', () => {
		const widget = new Plugin({ props: {
			decorations: state => DecorationSet.create(state.doc, [
				Decoration.widget(0, () => document.createElement('span')),
			]),
		} });
		const view = createTestEditor({ html: '<p>NewExisting</p>', plugins: [widget, keymapExtension] });
		view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 4)));
		expect(view.dom.children.length).toBe(2);
		pressEnter(view);
		const paragraph = view.dom.querySelector('p');
		paragraph.textContent = 'New';
		const remainder = document.createElement('p');
		remainder.textContent = 'Existing';
		paragraph.after(remainder);
		view.dispatch(view.state.tr.split(4));
		expect(view.state.doc.childCount).toBe(1);
		expect(view.state.doc.firstChild.child(1).type.name).toBe('hard_break');
		view.destroy();
	});

	it('recognizes Enter when a keyboard omits the key name', () => {
		const view = createTestEditor({ html: '<p>NewExisting</p>', plugins: keymapExtension });
		view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 4)));
		const event = new KeyboardEvent('keydown', { key: 'Unidentified', bubbles: true, cancelable: true });
		Object.defineProperty(event, 'keyCode', { value: 13 });
		view.dom.dispatchEvent(event);
		expect(event.defaultPrevented).toBe(false);
		expect(view.state.doc.firstChild.textContent).toBe('NewExisting');
		expect(insertParagraph(view).defaultPrevented).toBe(true);
		expect(view.state.doc.firstChild.child(1).type.name).toBe('hard_break');
		view.destroy();
	});

	it('runs earlier Enter handlers before inserting a hard break', () => {
		const handleKeyDown = jest.fn(() => false);
		const view = createTestEditor({
			html: '<p>NewExisting</p>',
			plugins: [new Plugin({ props: { handleKeyDown } }), keymapExtension],
		});
		view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 4)));
		expect(pressEnter(view).defaultPrevented).toBe(false);
		expect(handleKeyDown).not.toHaveBeenCalled();
		insertParagraph(view);
		expect(handleKeyDown).toHaveBeenCalledTimes(1);
		expect(view.state.doc.firstChild.child(1).type.name).toBe('hard_break');
		view.destroy();
	});

	it('inserts a hard break at the start of a nonempty paragraph with no keydown', () => {
		const view = createTestEditor({ html: '<p>Existing</p>', plugins: keymapExtension });
		view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1)));
		expect(insertParagraph(view).defaultPrevented).toBe(true);
		expect(view.state.doc.childCount).toBe(1);
		expect(view.state.doc.firstChild.toJSON().content).toEqual([
			{ type: 'hard_break' }, { type: 'text', text: 'Existing' },
		]);
		expect(insertParagraph(view).defaultPrevented).toBe(true);
		expect(view.state.doc.childCount).toBe(2);
		expect(view.state.doc.child(0).content.size).toBe(0);
		expect(view.state.doc.child(1).textContent).toBe('Existing');
		view.destroy();
	});

	it('inserts a hard break at the end of a nonempty paragraph with no keydown', () => {
		const view = createTestEditor({ html: '<p>Existing</p>', plugins: keymapExtension });
		view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 9)));
		expect(insertParagraph(view).defaultPrevented).toBe(true);
		expect(view.state.doc.firstChild.toJSON().content).toEqual([
			{ type: 'text', text: 'Existing' }, { type: 'hard_break' },
		]);
		view.destroy();
	});

	it.each([1, 9])('corrects a native split at a nonempty paragraph edge (position %s)', position => {
		const view = createTestEditor({ html: '<p>Existing</p>', plugins: keymapExtension });
		view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, position)));
		view.dom.dispatchEvent(new InputEvent('beforeinput', {
			bubbles: true, cancelable: false, inputType: 'insertParagraph',
		}));
		const paragraph = view.dom.querySelector('p');
		paragraph.textContent = position === 1 ? '' : 'Existing';
		const remainder = document.createElement('p');
		remainder.textContent = position === 1 ? 'Existing' : '';
		paragraph.after(remainder);
		(view as typeof view & { domObserver: { flush(): void } }).domObserver.flush();
		expect(view.state.doc.childCount).toBe(1);
		expect(view.state.doc.firstChild.toJSON().content).toEqual(position === 1 ? [
			{ type: 'hard_break' }, { type: 'text', text: 'Existing' },
		] : [
			{ type: 'text', text: 'Existing' }, { type: 'hard_break' },
		]);
		view.destroy();
	});

	it.each([1, 4, 9])('inserts only one hard break per Enter on iOS (position %s)', async position => {
		jest.resetModules();
		jest.useFakeTimers();
		const userAgentMock = jest.spyOn(navigator, 'userAgent', 'get').mockReturnValue(
			'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148',
		);
		try {
			// ProseMirror detects iOS when first imported, so load new copies of all modules
			const { TextSelection } = await import('prosemirror-state');
			const { default: createTestEditor } = await import('../testing/createTestEditor');
			const { default: keymapExtension } = await import('./keymapPlugin');

			const view = createTestEditor({ html: '<p>Existing</p>', plugins: keymapExtension });
			view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, position)));
			expect(pressEnter(view).defaultPrevented).toBe(false);
			expect(insertParagraph(view).defaultPrevented).toBe(false);
			// On iOS, ProseMirror handles Enter again after 200ms if it doesn't detect a DOM change
			jest.advanceTimersByTime(300);

			const textBefore = 'Existing'.slice(0, position - 1);
			const textAfter = 'Existing'.slice(position - 1);
			const expectSingleHardBreak = (view: ReturnType<typeof createTestEditor>) => {
				expect(view.state.doc.childCount).toBe(1);
				expect(view.state.doc.firstChild.textBetween(0, view.state.doc.firstChild.content.size, '', '\n'))
					.toBe(`${textBefore}\n${textAfter}`);
			};
			expectSingleHardBreak(view);
			view.destroy();

			const beforeInputOnlyView = createTestEditor({ html: '<p>Existing</p>', plugins: keymapExtension });
			beforeInputOnlyView.dispatch(beforeInputOnlyView.state.tr.setSelection(TextSelection.create(beforeInputOnlyView.state.doc, position)));
			expect(insertParagraph(beforeInputOnlyView).defaultPrevented).toBe(true);
			jest.advanceTimersByTime(300);
			expectSingleHardBreak(beforeInputOnlyView);
			beforeInputOnlyView.destroy();

			const nativeSplitView = createTestEditor({ html: '<p>Existing</p>', plugins: keymapExtension });
			nativeSplitView.dispatch(nativeSplitView.state.tr.setSelection(TextSelection.create(nativeSplitView.state.doc, position)));
			expect(pressEnter(nativeSplitView).defaultPrevented).toBe(false);
			expect(insertParagraph(nativeSplitView).defaultPrevented).toBe(false);
			const paragraph = nativeSplitView.dom.querySelector('p');
			paragraph.textContent = textBefore;
			const remainder = document.createElement('p');
			remainder.textContent = textAfter;
			paragraph.after(remainder);
			(nativeSplitView as typeof nativeSplitView & { domObserver: { flush(): void } }).domObserver.flush();
			jest.advanceTimersByTime(300);
			expectSingleHardBreak(nativeSplitView);
			nativeSplitView.destroy();
		} finally {
			userAgentMock.mockRestore();
			jest.useRealTimers();
			jest.resetModules();
		}
	});

	it('leaves Enter in an empty paragraph to the existing handling', () => {
		const view = createTestEditor({ html: '<p></p>', plugins: keymapExtension });
		expect(insertParagraph(view).defaultPrevented).toBe(false);
		view.destroy();
	});

	it('leaves composition input to the browser', () => {
		const view = createTestEditor({ html: '<p>NewExisting</p>', plugins: keymapExtension });
		view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 4)));
		expect(insertParagraph(view, true).defaultPrevented).toBe(false);
		view.destroy();
	});

	it('lets ProseMirror handle Enter immediately after composition ends', () => {
		const view = createTestEditor({ html: '<p>NewExisting</p>', plugins: keymapExtension });
		view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 4)));
		view.dom.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
		expect(pressEnter(view).defaultPrevented).toBe(true);
		view.destroy();
	});

	it('does not keep a composition guard after another keydown', () => {
		const view = createTestEditor({ html: '<p>NewExisting</p>', plugins: keymapExtension });
		view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 4)));
		view.dom.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
		view.dom.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true, cancelable: true }));
		expect(pressEnter(view).defaultPrevented).toBe(false);
		view.destroy();
	});

	it('preserves the second Enter paragraph conversion', () => {
		const view = createTestEditor({ html: '<p>NewExisting</p>', plugins: keymapExtension });
		view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 4)));
		insertParagraph(view);
		expect(pressEnter(view).defaultPrevented).toBe(true);
		expect(view.state.doc.childCount).toBe(2);
		expect(view.state.doc.child(0).textContent).toBe('New');
		expect(view.state.doc.child(1).textContent).toBe('Existing');
		view.destroy();
	});

	it.each([true, false])('preserves consecutive Enter when an image downloads before the cursor: %s', imageBeforeCursor => {
		const view = createTestEditor({ html: '<p>NewExisting</p>', plugins: keymapExtension });
		const image = view.state.schema.nodes.image.create({
			isPlaceholder: true, notDownloaded: true, isImage: true,
			resourceId: 'resource', placeholderSrc: '/placeholder.png', placeholderAlt: '',
		});
		view.dispatch(view.state.tr.insert(imageBeforeCursor ? 1 : view.state.doc.firstChild.nodeSize - 1, image));
		view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, imageBeforeCursor ? 5 : 4)));
		insertParagraph(view);
		onResourceDownloaded(view, 'resource', '/downloaded.png');
		expect(view.state.doc.firstChild.child(imageBeforeCursor ? 0 : 3).attrs.src).toBe('/downloaded.png');
		expect(pressEnter(view).defaultPrevented).toBe(true);
		expect(view.state.doc.childCount).toBe(2);
		expect(view.state.doc.child(0).textContent).toBe('New');
		expect(view.state.doc.child(1).textContent).toBe('Existing');
		view.destroy();
	});

	it('does not preserve consecutive Enter when a background edit replaces the break', () => {
		const view = createTestEditor({ html: '<p>NewExisting</p>', plugins: keymapExtension });
		view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 4)));
		insertParagraph(view);
		view.dispatch(view.state.tr.replaceWith(4, 5, view.state.schema.nodes.hard_break.create())
			.setMeta('addToHistory', false));
		expect(pressEnter(view).defaultPrevented).toBe(false);
		expect(insertParagraph(view).defaultPrevented).toBe(true);
		expect(view.state.doc.childCount).toBe(1);
		view.destroy();
	});

	it('converts a second Enter sent only as beforeinput', () => {
		const view = createTestEditor({ html: '<p>NewExisting</p>', plugins: keymapExtension });
		view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 4)));
		insertParagraph(view);
		expect(insertParagraph(view).defaultPrevented).toBe(true);
		expect(view.state.doc.childCount).toBe(2);
		expect(view.state.doc.child(0).textContent).toBe('New');
		expect(view.state.doc.child(1).textContent).toBe('Existing');
		view.destroy();
	});

	it('converts a second Enter after a native split correction', () => {
		const view = createTestEditor({ html: '<p>NewExisting</p>', plugins: keymapExtension });
		view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 4)));
		pressEnter(view);
		applyNativeParagraphSplit(view);
		expect(pressEnter(view).defaultPrevented).toBe(true);
		expect(view.state.doc.childCount).toBe(2);
		view.destroy();
	});

	it('converts a second Enter after a browser-inserted hard break', () => {
		const view = createTestEditor({ html: '<p>NewExisting</p>', plugins: keymapExtension });
		view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 4)));
		pressEnter(view);
		const tr = view.state.tr.insert(4, view.state.schema.nodes.hard_break.create());
		tr.setSelection(TextSelection.create(tr.doc, 5));
		view.dispatch(tr);
		expect(pressEnter(view).defaultPrevented).toBe(true);
		expect(view.state.doc.childCount).toBe(2);
		expect(view.state.doc.child(0).textContent).toBe('New');
		expect(view.state.doc.child(1).textContent).toBe('Existing');
		view.destroy();
	});

	it('converts a second Enter after a native break with no keydown event', () => {
		const view = createTestEditor({ html: '<p>NewExisting</p>', plugins: keymapExtension });
		view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 4)));
		view.dom.dispatchEvent(new InputEvent('beforeinput', {
			bubbles: true, cancelable: false, inputType: 'insertParagraph',
		}));
		const tr = view.state.tr.insert(4, view.state.schema.nodes.hard_break.create());
		tr.setSelection(TextSelection.create(tr.doc, 5));
		view.dispatch(tr);
		expect(insertParagraph(view).defaultPrevented).toBe(true);
		expect(view.state.doc.childCount).toBe(2);
		view.destroy();
	});

	it('leaves an uncancelable second Enter to form a native paragraph', () => {
		const view = createTestEditor({ html: '<p>NewExisting</p>', plugins: keymapExtension });
		view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 4)));
		const nativeEnter = () => view.dom.dispatchEvent(new InputEvent('beforeinput', {
			bubbles: true, cancelable: false, inputType: 'insertParagraph',
		}));
		nativeEnter();
		const firstEnter = view.state.tr.insert(4, view.state.schema.nodes.hard_break.create());
		firstEnter.setSelection(TextSelection.create(firstEnter.doc, 5));
		view.dispatch(firstEnter);
		nativeEnter();
		const paragraph = view.dom.querySelector('p');
		paragraph.innerHTML = 'New<br>';
		const remainder = document.createElement('p');
		remainder.textContent = 'Existing';
		paragraph.after(remainder);
		view.dispatch(view.state.tr.split(5));
		expect(view.state.doc.childCount).toBe(2);
		view.destroy();
	});

	it.each(['paste', 'redo'])('does not treat a %s as the first Enter', source => {
		const view = createTestEditor({ html: '<p>NewExisting</p>', plugins: [keymapExtension, history()] });
		view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 4)));
		if (source === 'paste') {
			view.dispatch(view.state.tr.insert(4, view.state.schema.nodes.hard_break.create())
				.setMeta('uiEvent', 'paste'));
		} else {
			insertParagraph(view);
			expect(undo(view.state, view.dispatch)).toBe(true);
			expect(redo(view.state, view.dispatch)).toBe(true);
		}
		expect(pressEnter(view).defaultPrevented).toBe(false);
		expect(insertParagraph(view).defaultPrevented).toBe(true);
		expect(view.state.doc.childCount).toBe(1);
		view.destroy();
	});

	it.each(['another key', 'pointer action'])('does not treat Enter after %s as a consecutive Enter', action => {
		const view = createTestEditor({ html: '<p>NewExisting</p>', plugins: keymapExtension });
		view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 4)));
		insertParagraph(view);
		if (action === 'another key') {
			view.dom.dispatchEvent(new KeyboardEvent('keydown', { key: 'Shift', bubbles: true }));
		} else {
			view.dom.dispatchEvent(new Event('pointerdown', { bubbles: true }));
		}
		expect(pressEnter(view).defaultPrevented).toBe(false);
		expect(insertParagraph(view).defaultPrevented).toBe(true);
		expect(view.state.doc.childCount).toBe(1);
		view.destroy();
	});

	it('keeps a consecutive Enter when the virtual keyboard reports an unknown key', () => {
		const view = createTestEditor({ html: '<p>NewExisting</p>', plugins: keymapExtension });
		view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 4)));
		insertParagraph(view);
		view.dom.dispatchEvent(new KeyboardEvent('keydown', { key: 'Unidentified', bubbles: true }));
		expect(insertParagraph(view).defaultPrevented).toBe(true);
		expect(view.state.doc.childCount).toBe(2);
		view.destroy();
	});

	it('converts a second Enter at the end of a paragraph', () => {
		const view = createTestEditor({ html: '<p>New</p>', plugins: keymapExtension });
		view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 4)));
		pressEnter(view);
		expect(pressEnter(view).defaultPrevented).toBe(true);
		expect(view.state.doc.childCount).toBe(2);
		view.destroy();
	});

	it.each([true, false])('inserts a hard break at the start of an existing line (keydown: %s)', withKeyDown => {
		const view = createTestEditor({ html: '<p>New<br>Existing</p>', plugins: keymapExtension });
		view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 5)));
		if (withKeyDown) expect(pressEnter(view).defaultPrevented).toBe(false);
		expect(insertParagraph(view).defaultPrevented).toBe(true);
		expect(view.state.doc.childCount).toBe(1);
		expect(view.state.doc.firstChild.toJSON().content).toEqual([
			{ type: 'text', text: 'New' },
			{ type: 'hard_break' },
			{ type: 'hard_break' },
			{ type: 'text', text: 'Existing' },
		]);
		view.destroy();
	});

	it('inserts a hard break after moving back to a newly created line start', () => {
		const view = createTestEditor({ html: '<p>NewExisting</p>', plugins: keymapExtension });
		view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 4)));
		insertParagraph(view);
		view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 8)));
		view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 5)));
		expect(insertParagraph(view).defaultPrevented).toBe(true);
		expect(view.state.doc.childCount).toBe(1);
		expect(view.state.doc.firstChild.toJSON().content).toEqual([
			{ type: 'text', text: 'New' },
			{ type: 'hard_break' },
			{ type: 'hard_break' },
			{ type: 'text', text: 'Existing' },
		]);
		view.destroy();
	});

	it('corrects a native split at the start of an existing line', () => {
		const view = createTestEditor({ html: '<p>New<br>Existing</p>', plugins: keymapExtension });
		view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 5)));
		pressEnter(view);
		const paragraph = view.dom.querySelector('p');
		paragraph.innerHTML = 'New<br>';
		const remainder = document.createElement('p');
		remainder.textContent = 'Existing';
		paragraph.after(remainder);
		view.dispatch(view.state.tr.split(5));
		expect(view.state.doc.childCount).toBe(1);
		expect(view.state.doc.firstChild.toJSON().content).toEqual([
			{ type: 'text', text: 'New' },
			{ type: 'hard_break' },
			{ type: 'hard_break' },
			{ type: 'text', text: 'Existing' },
		]);
		view.destroy();
	});

	it('undoes the hard break in one step', () => {
		const view = createTestEditor({ html: '<p>NewExisting</p>', plugins: [keymapExtension, history()] });
		view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 4)));
		insertParagraph(view);
		expect(undo(view.state, view.dispatch)).toBe(true);
		expect(view.state.doc.firstChild.textContent).toBe('NewExisting');
		view.destroy();
	});

	it('undoes a native paragraph split correction in one step', () => {
		const view = createTestEditor({ html: '<p>NewExisting</p>', plugins: [keymapExtension, history()] });
		view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 4)));
		pressEnter(view);
		applyNativeParagraphSplit(view);
		expect(undo(view.state, view.dispatch)).toBe(true);
		expect(view.state.doc.childCount).toBe(1);
		expect(view.state.doc.firstChild.textContent).toBe('NewExisting');
		view.destroy();
	});
});
