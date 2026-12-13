import EditorPluginHandler, { OnSaveNoteCallback } from '@joplin/lib/services/plugins/EditorPluginHandler';
import PluginService from '@joplin/lib/services/plugins/PluginService';
import { useContext, useEffect, useMemo, useRef, useState } from 'react';
import { FormNote } from './types';
import { WindowIdContext } from '../../NewWindowOrIFrame';
import Logger from '@joplin/utils/Logger';
import { PluginEditorViewState, PluginStates } from '@joplin/lib/services/plugins/reducer';
import { ContainerType } from '@joplin/lib/services/plugins/WebviewController';
import useQueuedAsyncEffect from '@joplin/lib/hooks/useQueuedAsyncEffect';
import { OnSetFormNote } from './useFormNote';

const logger = Logger.create('useEditorPlugin');

type OnScheduleSaveNote = (formNote: FormNote)=> Promise<void>;

interface Props {
	plugins: PluginStates;
	startupPluginsLoaded: boolean;
	formNote: FormNote;
	activeEditorView: PluginEditorViewState;
	setFormNote: OnSetFormNote;
	scheduleSaveNote: OnScheduleSaveNote;
	effectiveNoteId: string;
	noteIsLocked: boolean;
	shownEditorViewIds: string[];
	disabled: boolean;
}

const useEditorPluginHandler = (formNote: FormNote, setFormNote: OnSetFormNote, scheduleSaveNote: OnScheduleSaveNote) => {
	const formNoteRef = useRef(formNote);
	formNoteRef.current = formNote;
	const lastEditorPluginSaveRef = useRef<FormNote|null>(null);

	return useMemo(() => {
		const onSave: OnSaveNoteCallback = async (newContent) => {
			const changed = newContent.body !== formNoteRef.current.body || newContent.id !== formNoteRef.current.id;
			if (!changed) return;

			const differentId = newContent.id !== formNoteRef.current.id;
			const sameIdAsLastSave = newContent.id === lastEditorPluginSaveRef.current?.id;
			// Ensure that the note is being saved with the correct parent_id, title, etc.
			const sourceFormNote = differentId && sameIdAsLastSave ? lastEditorPluginSaveRef.current : formNoteRef.current;
			const newFormNote = {
				...sourceFormNote,
				id: newContent.id,
				body: newContent.body,
				hasChanged: true,
			};

			lastEditorPluginSaveRef.current = newFormNote;
			setFormNote(newFormNote);
			return scheduleSaveNote(newFormNote);
		};
		return new EditorPluginHandler(PluginService.instance(), onSave);
	}, [setFormNote, scheduleSaveNote]);
};

const useLoadedViewIdsCacheKey = (windowId: string, plugins: PluginStates) => {
	return useMemo(() => {
		const viewIds = [];
		let hasOpenEditorView = false;
		for (const plugin of Object.values(plugins)) {
			for (const view of Object.values(plugin.views)) {
				if (view.containerType === ContainerType.Editor && view.parentWindowId === windowId) {
					viewIds.push(view.id);
					hasOpenEditorView ||= view.opened;
				}
			}
		}
		// Create a string that can be easily checked for changes as an effect dependency
		return { loadedViewIdCacheKey: JSON.stringify(viewIds), hasOpenEditorView };
	}, [windowId, plugins]);
};

// Connects editor plugins to the current editor (handles editor plugin saving, loading).
const useConnectToEditorPlugin = ({
	plugins, startupPluginsLoaded, setFormNote, formNote, scheduleSaveNote, effectiveNoteId, noteIsLocked, activeEditorView, shownEditorViewIds, disabled,
}: Props) => {
	const windowId = useContext(WindowIdContext);
	const { loadedViewIdCacheKey, hasOpenEditorView } = useLoadedViewIdsCacheKey(windowId, plugins);
	const editorPluginHandler = useEditorPluginHandler(formNote, setFormNote, scheduleSaveNote);
	const activationCheckKey = JSON.stringify([windowId, effectiveNoteId, noteIsLocked, loadedViewIdCacheKey]);
	const [lastCompletedActivationCheckKey, setLastCompletedActivationCheckKey] = useState<string|null>(null);
	// A note can need a plugin editor even while no plugin view is active yet. Keep its body
	// hidden until the plugin has decided which editor to show for this note.
	const activationCheckPending = !disabled && !!effectiveNoteId && hasOpenEditorView
		&& (!startupPluginsLoaded || lastCompletedActivationCheckKey !== activationCheckKey);

	const disabledRef = useRef(disabled);
	disabledRef.current = disabled;

	useQueuedAsyncEffect(async (event) => {
		if (!startupPluginsLoaded || disabled) return;
		logger.debug('Emitting activation check for views:', loadedViewIdCacheKey);

		try {
			await editorPluginHandler.emitActivationCheck({
				parentWindowId: windowId,
				noteId: effectiveNoteId,
				noteIsLocked,
				isCancelled: () => disabledRef.current || event.cancelled,
			});
		} finally {
			if (!event.cancelled && !disabledRef.current) setLastCompletedActivationCheckKey(activationCheckKey);
		}
		// It's important to re-run the activation check when the loaded view IDs change.
		// As such, `loadedViewIds` needs to be in the dependencies list:
	}, [activationCheckKey, loadedViewIdCacheKey, windowId, effectiveNoteId, noteIsLocked, editorPluginHandler, startupPluginsLoaded, disabled]);

	useEffect(() => {
		if (activeEditorView && !disabled) {
			editorPluginHandler.onEditorPluginShown(activeEditorView.id);
		}
	}, [activeEditorView, editorPluginHandler, disabled]);

	const formNoteBody = formNote.body;
	const formNoteId = formNote.id;
	useEffect(() => {
		// Don't emit updates when formNote hasn't loaded the current note yet.
		// This can happen during note navigation when effectiveNoteId updates
		// immediately but formNote still contains the previous note's data.
		if (formNoteId !== effectiveNoteId) return;
		if (disabled) return;

		editorPluginHandler.emitUpdate({
			noteId: effectiveNoteId,
			newBody: formNoteBody,
		}, shownEditorViewIds);
	}, [effectiveNoteId, formNoteId, formNoteBody, editorPluginHandler, shownEditorViewIds, disabled]);

	return activationCheckPending;
};

export default useConnectToEditorPlugin;
