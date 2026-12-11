import { AppState } from '../../../app.reducer';
import { _ } from '@joplin/lib/locale';

interface Action {
	type: string;
	id?: string;
	ids?: string[];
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

	if (action.type === 'NOTE_SELECT') {
		const ids = action.ids ?? [action.id];
		return !(ids.length === 1 && state.selectedNoteIds.length === 1 && ids[0] === state.selectedNoteIds[0]);
	}

	return action.type.startsWith('NOTE_SELECT_') || leavingActions.includes(action.type);
};

export const discardConflictChangesMessage = () => _('You have unsaved changes. Leaving now will discard them.');
export const discardConflictChangesButtons = () => [_('Discard changes'), _('Cancel')];

export default actionLeavesConflictNote;
