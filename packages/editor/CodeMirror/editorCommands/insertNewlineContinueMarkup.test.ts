import { forceParsing, syntaxTree } from '@codemirror/language';
import { EditorSelection } from '@codemirror/state';
import createTestEditor from '../testing/createTestEditor';
import pressReleaseKey from '../testing/pressReleaseKey';
import { keymap } from '@codemirror/view';
import insertNewlineContinueMarkup from './insertNewlineContinueMarkup';

describe('insertNewlineContinueMarkup', () => {
	jest.retryTimes(2);

	it.each([
		{ // Should continue bulleted lists
			before: [
				'- Testing',
				'- Test',
			],
			afterEnterPress: [
				'- Testing',
				'- Test',
				'- ',
			],
		},
		{ // Should preserve the space after an empty checklist marker
			before: ['- [ ] Test'],
			cursorPosition: 6,
			expectedTaskMarkers: 2,
			afterEnterPress: ['- [ ] ', '- [ ] Test'],
		},
		{ // Should keep the checked state with the text when splitting at its start
			before: ['- [x] Test'],
			cursorPosition: 6,
			expectedTaskMarkers: 2,
			afterEnterPress: ['- [ ] ', '- [x] Test'],
		},
		{
			before: ['- [x]     Buy'],
			cursorPosition: 10,
			expectedTaskMarkers: 2,
			afterEnterPress: ['- [ ] ', '- [x] Buy'],
		},
		{
			before: ['- [x] Test'],
			cursorPosition: 8,
			expectedTaskMarkers: 2,
			afterEnterPress: ['- [x] Te', '- [ ] st'],
		},
		{
			before: ['- Test'],
			cursorPosition: 2,
			expectedListItems: 2,
			afterEnterPress: ['- ', '- Test'],
		},
		{
			before: ['1. Test'],
			cursorPosition: 3,
			expectedSyntaxTreeTags: ['OrderedList'],
			expectedListItems: 2,
			afterEnterPress: ['1. ', '2. Test'],
		},
		{
			// Should continue bulleted lists separated by blank lines
			before: [
				'- Testing',
				'',
				'- Test',
			],
			afterEnterPress: [
				'- Testing',
				'',
				// Note: This is our reason for forking the indentation logic. See
				// https://github.com/laurent22/joplin/issues/10226
				'- Test',
				'- ',
			],
		},
		{
			// Should allow creating non-tight lists
			before: [
				'- Testing',
				'- ',
			],
			afterEnterPress: [
				'- Testing',
				'',
				'- ',
			],
		},
		{ // Should continue nested numbered lists
			before: [
				'- Testing',
				'\t1. Test',
				'\t2. Test 2',
			],
			afterEnterPress: [
				'- Testing',
				'\t1. Test',
				'\t2. Test 2',
				'\t3. ',
			],
		},
		{ // Continue an ordered list nested on the same source line
			before: ['1. 1. First'],
			afterEnterPress: ['1. 1. First', '   2. '],
			expectedSyntaxTreeTags: ['OrderedList'],
		},
		{ // Continue a checklist nested on the same source line
			before: ['- - [ ] First'],
			afterEnterPress: ['- - [ ] First', '  - [ ] '],
		},
		{ // A tab before the marker should not add a space to the next item's indent
			before: [
				'- - [ ] First',
				'\t  - [ ] Second',
			],
			afterEnterPress: [
				'- - [ ] First',
				'\t  - [ ] Second',
				'\t  - [ ] ',
			],
		},
		{ // Keep the mixed tab and space indentation of a deeper checklist
			before: [
				'- - [ ] First',
				'\t  - [ ] Second',
				'\t   - [ ] Third',
			],
			afterEnterPress: [
				'- - [ ] First',
				'\t  - [ ] Second',
				'\t   - [ ] Third',
				'\t   - [ ] ',
			],
		},
		{
			before: [
				'- Parent',
				'\t- Child',
			],
			afterEnterPress: [
				'- Parent',
				'\t- Child',
				'\t- ',
			],
		},
		{ // Should continue nested bulleted lists
			before: [
				'- Testing',
				'\t- Test',
				'\t- Test 2',
				'\t- ',
			],
			afterEnterPress: [
				'- Testing',
				'\t- Test',
				'\t- Test 2',
				' ',
				'\t- ',
			],
			afterEnterPressTwice: [
				'- Testing',
				'\t- Test',
				'\t- Test 2',
				' ',
				'- ',
			],
		},
		{ // Should end lists
			before: [
				'- Testing',
				'- Test',
				'- ',
			],
			afterEnterPress: [
				'- Testing',
				'- Test',
				'',
				'- ',
			],
			afterEnterPressTwice: [
				'- Testing',
				'- Test',
				'',
				'',
			],
		},

	])('pressing enter should correctly end or continue lists (case %#)', async ({ before, cursorPosition, expectedSyntaxTreeTags, expectedTaskMarkers, expectedListItems, afterEnterPress, afterEnterPressTwice }) => {
		const initialDocText = before.join('\n');
		const editor = await createTestEditor(
			initialDocText,
			EditorSelection.cursor(cursorPosition ?? initialDocText.length),
			expectedSyntaxTreeTags ?? ['BulletList'],
			[
				keymap.of([
					{ key: 'Enter', run: insertNewlineContinueMarkup },
				]),
			],
			false,
		);

		const pressEnter = () => {
			pressReleaseKey(editor, { key: 'Enter', code: 'Enter', typesText: '\n' });
		};

		pressEnter();
		expect(editor.state.doc.toString()).toBe(afterEnterPress.join('\n'));
		if (expectedTaskMarkers !== undefined || expectedListItems !== undefined) {
			forceParsing(editor, editor.state.doc.length);
			if (expectedTaskMarkers !== undefined) expect(syntaxTree(editor.state).toString().match(/TaskMarker/g)).toHaveLength(expectedTaskMarkers);
			if (expectedListItems !== undefined) expect(syntaxTree(editor.state).toString().match(/ListItem/g)).toHaveLength(expectedListItems);
		}

		if (afterEnterPressTwice) {
			pressEnter();
			expect(editor.state.doc.toString()).toBe(afterEnterPressTwice.join('\n'));
		}
	});
});
