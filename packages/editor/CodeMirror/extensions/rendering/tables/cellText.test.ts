import { EditorSelection, EditorState } from '@codemirror/state';
import { cellText } from './cellText';

describe('cellText', () => {
	test('should decode variable-width break tags, map positions, and preserve untouched tag spellings on edit', () => {
		const doc = '| a<BR />b<br/>c |';
		const state = EditorState.create({ doc });
		const range = { from: 2, to: doc.length - 2 };
		const view = cellText(state, range);

		expect(view.text).toBe('a\nb\nc');
		// Root offsets after `<BR />` (length 6) and `<br/>` (length 5) map to after `\n` locally.
		expect(view.toLocal(range.from + 7, 1)).toBe(2);
		expect(view.toLocal(range.from + 13, 1)).toBe(4);
		expect(view.rootSelection(EditorSelection.range(2, 4)).main).toMatchObject({
			anchor: range.from + 7,
			head: range.from + 13,
		});

		const nested = EditorState.create({ doc: view.text });
		const tr = nested.update({
			changes: { from: 2, to: 3, insert: 'X\nY' },
			selection: EditorSelection.cursor(5),
		});
		const { changes, length, rootSelection } = view.encodeEdit(tr);
		const updated = state.update({ changes }).state;

		expect(updated.doc.toString()).toBe('| a<BR />X<br>Y<br/>c |');
		expect(length).toBe('a<BR />X<br>Y<br/>c'.length);
		// Cursor at end of 'X\nY' (local 5) maps just before the preserved `<br/>`.
		expect(rootSelection(tr.newSelection.main).main).toMatchObject({
			anchor: range.from + 'a<BR />X<br>Y'.length,
			head: range.from + 'a<BR />X<br>Y'.length,
		});
	});
});
