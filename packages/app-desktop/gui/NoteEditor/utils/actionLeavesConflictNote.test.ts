import { AppState, createAppDefaultState, createAppDefaultWindowState } from '../../../app.reducer';
import actionLeavesConflictNote from './actionLeavesConflictNote';

const makeState = (hasUnsavedChanges: boolean): AppState => ({
	...createAppDefaultState({}),
	activeConflictHasUnsavedChanges: hasUnsavedChanges,
	selectedNoteIds: ['conflictNote'],
});

describe('actionLeavesConflictNote', () => {
	test.each([
		[{ type: 'NOTE_SELECT', id: 'otherNote' }, true],
		[{ type: 'NOTE_SELECT', id: 'conflictNote' }, false],
		[{ type: 'NOTE_SELECT_TOGGLE', id: 'otherNote' }, true],
		[{ type: 'NOTE_SELECT_EXTEND', id: 'conflictNote' }, false],
		[{ type: 'NOTE_SELECT_ALL' }, true],
		[{ type: 'FOLDER_SELECT', id: 'otherFolder' }, true],
		[{ type: 'SEARCH_UPDATE' }, true],
		[{ type: 'NAV_GO', routeName: 'Config' }, true],
		[{ type: 'NAV_GO', routeName: 'Main' }, false],
		[{ type: 'LAYOUT_MOVE_MODE_SET', value: true }, true],
		[{ type: 'NOTE_UPDATE_ONE' }, false],
	])('should ask before %j when the conflict has changes', (action, expected) => {
		expect(!!actionLeavesConflictNote(makeState(true), action)).toBe(expected);
	});

	test('should not ask when the conflict has no changes', () => {
		expect(actionLeavesConflictNote(makeState(false), { type: 'NOTE_SELECT', id: 'otherNote' })).toBe(null);
	});

	test('should ask about the main window when leaving its screen from a secondary window', () => {
		const state: AppState = {
			...makeState(false),
			windowId: 'secondary',
			backgroundWindows: {
				default: { ...createAppDefaultWindowState(), windowId: 'default', activeConflictHasUnsavedChanges: true },
			},
		};

		expect(actionLeavesConflictNote(state, { type: 'NAV_GO', routeName: 'Config' })).toBe('default');
		expect(actionLeavesConflictNote(state, { type: 'NOTE_SELECT', id: 'otherNote' })).toBe(null);
	});
});
