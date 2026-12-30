import { EditorView } from '@codemirror/view';
import { EditorSelection } from '@codemirror/state';
import cutOrCopyText, { ClipboardAction } from './cutOrCopyText';

const createEditor = () => new EditorView({
	doc: 'Hello\nWorld',
	selection: EditorSelection.range(0, 5),
});

describe('cutOrCopyText', () => {
	test.each([
		{ action: ClipboardAction.Cut, expectedDoc: '\nWorld' },
		{ action: ClipboardAction.Copy, expectedDoc: 'Hello\nWorld' },
	])('should write the selection to the clipboard ($action)', async ({ action, expectedDoc }) => {
		const editor = createEditor();
		const onWriteClipboard = jest.fn(async () => {});

		await cutOrCopyText(onWriteClipboard, action)(editor);

		expect(onWriteClipboard).toHaveBeenCalledWith('Hello');
		expect(editor.state.doc.toString()).toBe(expectedDoc);
	});

	test('should not cut if the document changes while writing to the clipboard', async () => {
		const editor = createEditor();
		const onWriteClipboard = async () => {
			editor.dispatch({ changes: { from: 0, insert: 'Edited: ' } });
		};

		await cutOrCopyText(onWriteClipboard, ClipboardAction.Cut)(editor);

		expect(editor.state.doc.toString()).toBe('Edited: Hello\nWorld');
	});
});
