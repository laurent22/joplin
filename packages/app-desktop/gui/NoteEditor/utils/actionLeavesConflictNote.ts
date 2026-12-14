import { AppState } from '../../../app.reducer';
import { _ } from '@joplin/lib/locale';
import { defaultWindowId } from '@joplin/lib/reducer';

interface Action {
	type: string;
	id?: string;
	ids?: string[];
	routeName?: string;
	value?: boolean;
}

const leavingActions = [
	'FOLDER_SELECT',
	'FOLDER_SELECT_ADD',
	'FOLDER_SELECT_REMOVE',
	'FOLDER_AND_NOTE_SELECT',
	'TAG_SELECT',
	'SMART_FILTER_SELECT',
	'SEARCH_UPDATE',
	'SEARCH_SELECT',
	'HISTORY_BACKWARD',
	'HISTORY_FORWARD',
];

const actionLeavesConflictNote = (state: AppState, action: Action) => {
	if (!state.activeConflictHasUnsavedChanges) return false;

	if (action.type.startsWith('NOTE_SELECT')) {
		const ids = action.ids ?? [action.id];
		return !(ids.length === 1 && state.selectedNoteIds.length === 1 && ids[0] === state.selectedNoteIds[0]);
	}

	const inMainWindow = state.windowId === defaultWindowId;
	if (action.type === 'NAV_GO') return inMainWindow && action.routeName !== 'Main';
	if (action.type === 'LAYOUT_MOVE_MODE_SET') return inMainWindow && !!action.value;

	return leavingActions.includes(action.type);
};

export const discardConflictChangesMessage = () => _('You have unsaved changes. Leaving now will discard them.');
export const discardConflictChangesButtons = () => [_('Discard changes'), _('Cancel')];

export default actionLeavesConflictNote;
