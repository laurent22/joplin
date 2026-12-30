import { getSearchState } from 'prosemirror-search';
import { TextSelection } from 'prosemirror-state';
import { EditorCommandType } from '../../types';
import commands from '../commands/commands';
import createTestEditor, { withMockedEditorScroll } from '../testing/createTestEditor';
import searchExtension, { scrollSearchSelectionIntoView } from './searchPlugin';

const searchState = {
	useRegex: false,
	caseSensitive: false,
	searchText: '',
	replaceText: '',
	dialogVisible: true,
};

describe('searchPlugin', () => {
	test('typing a query selects and scrolls to its match', () => {
		const extension = searchExtension(jest.fn());
		const editor = createTestEditor({ html: '<p>First Match2</p><p>Second Match2</p>', plugins: extension.plugin });
		withMockedEditorScroll(editor, window.innerHeight + 190, window.innerHeight + 200, ({ scrollSpy }) => {
			document.getSelection()?.removeAllRanges();
			extension.updateState(editor, searchState, 'test');
			expect(scrollSpy).not.toHaveBeenCalled();

			extension.updateState(editor, { ...searchState, searchText: 'Match' }, 'test');
			const firstMatchStart = editor.state.selection.from;
			expect(editor.state.doc.textBetween(editor.state.selection.from, editor.state.selection.to)).toBe('Match');
			expect(scrollSpy).toHaveBeenCalledWith(0, 216);

			scrollSpy.mockClear();
			extension.updateState(editor, { ...searchState, searchText: 'Match2' }, 'test');
			expect(editor.state.selection.from).toBe(firstMatchStart);
			expect(editor.state.doc.textBetween(editor.state.selection.from, editor.state.selection.to)).toBe('Match2');
			expect(scrollSpy).toHaveBeenCalledWith(0, 216);

			scrollSpy.mockClear();
			extension.updateState(editor, { ...searchState, searchText: 'Match2', replaceText: 'Other' }, 'test');
			expect(scrollSpy).not.toHaveBeenCalled();
		});
	});

	test.each([
		{ name: 'ShowSearch', command: EditorCommandType.ShowSearch },
		{ name: 'ToggleSearch', command: EditorCommandType.ToggleSearch },
	])('$name keeps the scroll position when search opens', ({ command }) => {
		const extension = searchExtension(jest.fn());
		const editor = createTestEditor({ html: '<p>Earlier</p><p>Target</p>', plugins: extension.plugin });
		withMockedEditorScroll(editor, window.innerHeight + 190, window.innerHeight + 200, ({ coordsSpy, scrollSpy }) => {
			document.getSelection()?.removeAllRanges();
			extension.updateState(editor, { ...searchState, searchText: 'Target', dialogVisible: false }, 'test');
			expect(scrollSpy).not.toHaveBeenCalled();

			commands[command](editor.state, editor.dispatch, editor);
			expect(editor.state.selection.from).toBe(1);
			expect(scrollSpy).not.toHaveBeenCalled();
			expect(coordsSpy).not.toHaveBeenCalled();
		});
	});

	test('opening search with a term does not scroll until the term changes', () => {
		const extension = searchExtension(jest.fn());
		const editor = createTestEditor({ html: '<p>Targeted</p>', plugins: extension.plugin });
		withMockedEditorScroll(editor, window.innerHeight + 190, window.innerHeight + 200, ({ scrollSpy }) => {
			document.getSelection()?.removeAllRanges();
			extension.updateState(editor, { ...searchState, searchText: 'Target' }, 'test');
			expect(editor.state.selection.from).toBe(1);
			expect(scrollSpy).not.toHaveBeenCalled();

			extension.updateState(editor, { ...searchState, searchText: 'Targeted' }, 'test');
			expect(editor.state.doc.textBetween(editor.state.selection.from, editor.state.selection.to)).toBe('Targeted');
			expect(scrollSpy).toHaveBeenCalledWith(0, 216);
		});
	});

	test('typing a query wraps to a match before the cursor', () => {
		const extension = searchExtension(jest.fn());
		const editor = createTestEditor({ html: '<p>First match</p><p>Last paragraph</p>', plugins: extension.plugin });
		withMockedEditorScroll(editor, 100, 120, () => {
			extension.updateState(editor, searchState, 'test');
			editor.dispatch(editor.state.tr.setSelection(TextSelection.atEnd(editor.state.doc)));
			extension.updateState(editor, { ...searchState, searchText: 'First' }, 'test');
			expect(editor.state.doc.textBetween(editor.state.selection.from, editor.state.selection.to)).toBe('First');
			expect(getSearchState(editor.state).query.search).toBe('First');
		});
	});

	test('scrolls within the visible viewport when a keyboard reduces its height', () => {
		const editor = createTestEditor({ html: '<p>Target</p>' });
		withMockedEditorScroll(editor, 300, 320, ({ scrollSpy }) => {
			const previousViewport = Object.getOwnPropertyDescriptor(window, 'visualViewport');
			Object.defineProperty(window, 'visualViewport', { configurable: true, value: { offsetTop: 0, height: 200 } });
			try {
				scrollSearchSelectionIntoView(editor);
				expect(scrollSpy).toHaveBeenCalledWith(0, 136);
			} finally {
				if (previousViewport) {
					Object.defineProperty(window, 'visualViewport', previousViewport);
				} else {
					Reflect.deleteProperty(window, 'visualViewport');
				}
			}
		});
	});
});
