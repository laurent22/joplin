import { CommandRuntime, CommandDeclaration, CommandContext } from '@joplin/lib/services/CommandService';
import { _ } from '@joplin/lib/locale';
import { WindowControl } from '../utils/useWindowControl';
import bridge from '../../../services/bridge';
import InteropServiceHelper from '../../../InteropServiceHelper';

export const declaration: CommandDeclaration = {
	name: 'print',
	label: () => _('Print'),
	iconName: 'fa-file',
};

export const runtime = (comp: WindowControl): CommandRuntime => {
	return {
		execute: async (context: CommandContext, noteIds: string[] = null) => {
			noteIds = noteIds || context.state.selectedNoteIds;

			try {
				if (noteIds.length !== 1) throw new Error(_('Only one note can be printed at a time.'));
				if (await InteropServiceHelper.confirmLockedNoteExport(context.dispatch, noteIds, null, !context.isFromPlugin) !== 'export') return;
				const result = await comp.printTo('printer', { noteId: noteIds[0] });
				if (result !== true) bridge().showErrorMessageBox(result);
			} catch (error) {
				bridge().showErrorMessageBox(error.message);
			}
		},
		enabledCondition: 'someNotesSelected && !noteLockContentUnavailable',
	};
};
