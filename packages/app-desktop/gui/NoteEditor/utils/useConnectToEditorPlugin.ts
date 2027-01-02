import EditorPluginHandler, { OnSaveNoteCallback } from '@joplin/lib/services/plugins/EditorPluginHandler';
import PluginService from '@joplin/lib/services/plugins/PluginService';
import { useContext, useEffect, useMemo, useRef, useState } from 'react';
import { FormNote } from './types';
import { WindowIdContext } from '../../NewWindowOrIFrame';
import Logger from '@joplin/utils/Logger';
import { PluginEditorViewState, PluginStates } from '@joplin/lib/services/plugins/reducer';
import WebviewController, { ContainerType } from '@joplin/lib/services/plugins/WebviewController';
import useQueuedAsyncEffect from '@joplin/lib/hooks/useQueuedAsyncEffect';
import { OnSetFormNote } from './useFormNote';

const logger = Logger.create('useEditorPlugin');
const editorPluginActivationTimeoutMs = 3000;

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
	const currentNoteRef = useRef({ effectiveNoteId, formNote });
	currentNoteRef.current = { effectiveNoteId, formNote };
	const activeEditorViewRef = useRef(activeEditorView);
	activeEditorViewRef.current = activeEditorView;
	const preservedEditorViewRef = useRef<{ viewId: string; noteId: string }|null>(null);
	const formNoteId = formNote.id;
	const activationCheckKey = JSON.stringify([windowId, effectiveNoteId, noteIsLocked, loadedViewIdCacheKey]);
	// Returning to the same note starts a new check, even if its context key is unchanged.
	const noteVisit = useMemo(() => Symbol(effectiveNoteId), [effectiveNoteId]);
	const [lastCompletedActivationCheck, setLastCompletedActivationCheck] = useState<{ key: string; visit: symbol }|null>(null);
	// Hide the loaded note while its plugin check runs, without hiding the previous note
	// while the before-load save barrier or plugin startup is still in progress.
	const activationCheckPending = !disabled && !!effectiveNoteId && formNoteId === effectiveNoteId
		&& hasOpenEditorView && startupPluginsLoaded
		&& (lastCompletedActivationCheck?.key !== activationCheckKey || lastCompletedActivationCheck.visit !== noteVisit);

	const disabledRef = useRef(disabled);
	disabledRef.current = disabled;

	useQueuedAsyncEffect(async (event) => {
		// Keep the previous built-in editor available to the before-load save barrier.
		if (event.cancelled || !startupPluginsLoaded || disabled || (effectiveNoteId && formNoteId !== effectiveNoteId)) return;
		preservedEditorViewRef.current = null;
		logger.debug('Emitting activation check for views:', loadedViewIdCacheKey);

		let timedOut = false;
		let timeout: ReturnType<typeof setTimeout>;
		let check: Promise<void>;
		const loadedViewIds = JSON.parse(loadedViewIdCacheKey) as string[];
		try {
			check = editorPluginHandler.emitActivationCheck({
				parentWindowId: windowId,
				noteId: effectiveNoteId,
				noteIsLocked,
				isCancelled: () => disabledRef.current || event.cancelled,
			});
			await Promise.race([
				check,
				event.cancellationPromise,
				new Promise<void>(resolve => {
					timeout = setTimeout(() => {
						timedOut = true;
						resolve();
					}, editorPluginActivationTimeoutMs);
				}),
			]);
		} catch (error) {
			logger.warn('Editor plugin activation check failed:', error);
			timedOut = true;
		} finally {
			clearTimeout(timeout);
			if (timedOut && !event.cancelled && !disabledRef.current) {
				// A view from the previous note may still be active. Let the built-in editor
				// take over until a late plugin reply can activate the correct view. Keep
				// its iframe mounted so a late update can reach the existing webview.
				preservedEditorViewRef.current = activeEditorViewRef.current?.id
					? { viewId: activeEditorViewRef.current.id, noteId: effectiveNoteId } : null;
				for (const viewId of loadedViewIds) {
					const controller = PluginService.instance().viewControllerByViewId(viewId) as WebviewController;
					controller?.setActive(false);
				}
			}
			if (!event.cancelled && !disabledRef.current) setLastCompletedActivationCheck({ key: activationCheckKey, visit: noteVisit });
		}
		if (timedOut && check) {
			const resendAfterLateActivation = async () => {
				try {
					await check;
					if (event.cancelled || disabledRef.current) return;
					const currentNote = currentNoteRef.current;
					if (currentNote.effectiveNoteId !== effectiveNoteId || currentNote.formNote.id !== effectiveNoteId) return;
					const activeViewIds = loadedViewIds.filter(viewId => {
						const controller = PluginService.instance().viewControllerByViewId(viewId) as WebviewController;
						return controller?.active && controller.visible;
					});
					// The pre-timeout delivery may have been dropped while the view was inactive.
					editorPluginHandler.emitUpdate({ noteId: effectiveNoteId, newBody: currentNote.formNote.body }, activeViewIds, true);
				} catch (error) {
					logger.warn('Late editor plugin activation check failed:', error);
				}
			};
			void resendAfterLateActivation();
		}
		// It's important to re-run the activation check when the loaded view IDs change.
		// As such, `loadedViewIds` needs to be in the dependencies list:
	}, [activationCheckKey, noteVisit, loadedViewIdCacheKey, windowId, effectiveNoteId, noteIsLocked, formNoteId, editorPluginHandler, startupPluginsLoaded, disabled]);

	useEffect(() => {
		if (activeEditorView && !disabled) {
			editorPluginHandler.onEditorPluginShown(activeEditorView.id);
		}
	}, [activeEditorView, editorPluginHandler, disabled]);

	const formNoteBody = formNote.body;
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

	return {
		activationCheckPending,
		preservedEditorViewId: preservedEditorViewRef.current?.noteId === effectiveNoteId ? preservedEditorViewRef.current.viewId : null,
	};
};

export default useConnectToEditorPlugin;
