import { CommandRuntime, CommandDeclaration, CommandContext } from '@joplin/lib/services/CommandService';
import shim from '@joplin/lib/shim';
import InteropServiceHelper from '../../../InteropServiceHelper';
import { _ } from '@joplin/lib/locale';
import Note from '@joplin/lib/models/Note';
import bridge from '../../../services/bridge';
import { WindowControl } from '../utils/useWindowControl';
import CommandService from '@joplin/lib/services/CommandService';
import { ExportModuleOutputFormat } from '@joplin/lib/services/interop/types';

let isExportingPdf = false;

export const declaration: CommandDeclaration = {
	name: 'exportPdf',
	label: () => `PDF - ${_('PDF File')}`,
};

export const runtime = (comp: WindowControl): CommandRuntime => {
	return {
		execute: async (context: CommandContext, noteIds: string[] = null) => {
			if (isExportingPdf) return;
			isExportingPdf = true;
			let progressVisible = false;
			try {
				noteIds = noteIds || context.state.selectedNoteIds;

				if (!noteIds.length) throw new Error('No notes selected for pdf export');

				const lockedNoteChoice = await InteropServiceHelper.confirmLockedNoteExport(context.dispatch, noteIds);
				if (lockedNoteChoice === 'cancel') return;
				if (lockedNoteChoice === 'skipLocked') {
					noteIds = (await Note.byIds(noteIds, { fields: ['id', 'is_locked'] })).filter(note => !note.is_locked).map(note => note.id);
					if (!noteIds.length) return;
				}

				let path = null;
				if (noteIds.length === 1) {
					path = await bridge().showSaveDialog({
						filters: [{ name: _('PDF File'), extensions: ['pdf'] }],
						defaultPath: await InteropServiceHelper.defaultFilename(noteIds[0], 'pdf'),
					});
				} else {
					path = await bridge().showOpenDialog({
						properties: ['openDirectory', 'createDirectory'],
					});
				}

				if (Array.isArray(path)) {
					if (path.length > 1) {
						throw new Error('Only one output directory can be selected');
					}

					path = path[0];
				}

				if (!path) return;

				await CommandService.instance().execute('showModalMessage', _('Exporting to "%s" as "%s" format. Please wait...', path, ExportModuleOutputFormat.Pdf));
				progressVisible = true;
				const warnings: string[] = [];
				let failedNoteCount = 0;

				for (let i = 0; i < noteIds.length; i++) {
					const note = await Note.load(noteIds[i]);

					let pdfPath = '';

					if (noteIds.length === 1) {
						pdfPath = path;
					} else {
						const n = await InteropServiceHelper.defaultFilename(note.id, 'pdf');
						pdfPath = await shim.fsDriver().findUniqueFilename(`${path}/${n}`);
					}

					const exported = await comp.printTo('pdf', {
						path: pdfPath,
						noteId: note.id,
						onWarnings: noteWarnings => { warnings.push(...noteWarnings); },
					});
					if (!exported) failedNoteCount++;
				}

				if (warnings.length || failedNoteCount) {
					const message = [
						failedNoteCount ? (
							failedNoteCount === noteIds.length ? _('Export failed.') : _('Export partially completed: %d of %d notes failed.', failedNoteCount, noteIds.length)
						) : _('Completed with warnings:'),
						...(warnings.length ? [
							'',
							_('If any files are reported missing, download all relevant attachments to this device and try again.'),
							'',
							...warnings,
						] : []),
					].join('\n');
					await CommandService.instance().execute('showModalMessage', message, true);
					progressVisible = false;
				}
			} catch (error) {
				console.error(error);
				if (progressVisible) {
					await CommandService.instance().execute('hideModalMessage');
					progressVisible = false;
				}
				bridge().showErrorMessageBox(error.message);
			} finally {
				try {
					if (progressVisible) await CommandService.instance().execute('hideModalMessage');
				} finally {
					isExportingPdf = false;
				}
			}
		},

		enabledCondition: 'someNotesSelected && (!noteLockContentUnavailable || !noteLockSessionUnlocked)',
	};
};
