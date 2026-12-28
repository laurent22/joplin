import { useCallback, useRef } from 'react';
import InteropServiceHelper from '../../../InteropServiceHelper';
import Setting from '@joplin/lib/models/Setting';
import shim from '@joplin/lib/shim';
import { PluginStates } from '@joplin/lib/services/plugins/reducer';
import { msleep } from '@joplin/utils/time';
import { _ } from '@joplin/lib/locale';

let isPrinting = false;

interface Props {
	customCss: string;
	plugins: PluginStates;
	editorNoteStatuses: Record<string, string>;
}

interface PrintOptions {
	path?: string;
	noteId: string;
	onWarnings?: (warnings: string[])=> void;
}

export type PrintCallback = (target: string, options: PrintOptions)=> Promise<true|string>;

const usePrintToCallback = (props: Props): PrintCallback => {
	const noteStatusesRef = useRef(props.editorNoteStatuses);
	noteStatusesRef.current = props.editorNoteStatuses;

	const waitForNoteToSaved = useCallback(async (noteId: string) => {
		while (noteId && noteStatusesRef.current[noteId] === 'saving') {
			// eslint-disable-next-line no-console -- Old code from before rule was applied
			console.info('Waiting for note to be saved...', noteStatusesRef.current);
			await msleep(100);
		}
	}, []);

	return useCallback(async (target, options) => {
		// Concurrent print calls are disallowed to avoid incorrect settings being restored upon completion
		if (isPrinting) {
			// eslint-disable-next-line no-console -- Old code from before rule was applied
			console.info(`Printing ${options.path ?? options.noteId} to ${target} disallowed, already printing.`);
			return _('Another print or PDF export is already in progress.');
		}

		isPrinting = true;
		try {
			// Need to wait for save because the interop service reloads the note from the database
			await waitForNoteToSaved(options.noteId);

			if (target === 'pdf') {
				let warnings: string[] = [];
				const pdfData = await InteropServiceHelper.exportNoteToPdf(options.noteId, {
					printBackground: true,
					pageSize: Setting.value('export.pdfPageSize'),
					landscape: Setting.value('export.pdfPageOrientation') === 'landscape',
					customCss: props.customCss,
					plugins: props.plugins,
				}, htmlWarnings => { warnings = htmlWarnings; });
				await shim.fsDriver().writeFile(options.path, pdfData as unknown as string, 'buffer');
				options.onWarnings?.(warnings);
				return true;
			} else if (target === 'printer') {
				await InteropServiceHelper.printNote(options.noteId, {
					printBackground: true,
					customCss: props.customCss,
				});
				return true;
			}
			return _('Unsupported print target: %s', target);
		} catch (error) {
			console.error(error);
			return error instanceof Error ? error.message : String(error);
		} finally {
			isPrinting = false;
		}
	}, [props.plugins, waitForNoteToSaved, props.customCss]);
};

export default usePrintToCallback;
