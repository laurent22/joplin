import * as React from 'react';
import { useState, useEffect, useCallback, useRef, useMemo, useContext } from 'react';
import { NoteEntity } from '@joplin/lib/services/database/types';
import TinyMCE from './NoteBody/TinyMCE/TinyMCE';
import { connect } from 'react-redux';
import MultiNoteActions from '../MultiNoteActions';
import { htmlToMarkdown } from './utils';
import useSearchMarkers from './utils/useSearchMarkers';
import useNoteSearchBar from './utils/useNoteSearchBar';
import useMessageHandler from './utils/useMessageHandler';
import useWindowCommandHandler from './utils/useWindowCommandHandler';
import useDropHandler from './utils/useDropHandler';
import useMarkupToHtml from '../hooks/useMarkupToHtml';
import useFormNote, { OnLoadEvent, OnSetFormNote } from './utils/useFormNote';
import useEffectiveNoteId from './utils/useEffectiveNoteId';
import useFolder from './utils/useFolder';
import styles_ from './styles';
import { NoteEditorProps, FormNote, OnChangeEvent, AllAssetsOptions, NoteBodyEditorRef, NoteBodyEditorPropsAndRef, NoteBodyEditorType } from './utils/types';
import CommandService from '@joplin/lib/services/CommandService';
import Button, { ButtonLevel } from '../Button/Button';
import eventManager, { EventName, NoteLockNoteStateChangeEvent } from '@joplin/lib/eventManager';
import { AppState } from '../../app.reducer';
import ToolbarButtonUtils, { ToolbarButtonInfo } from '@joplin/lib/services/commands/ToolbarButtonUtils';
import { _, _n } from '@joplin/lib/locale';
import NoteTitleBar from './NoteTitle/NoteTitleBar';
import useConflictTitle, { ConflictStaleReason } from './utils/useConflictTitle';
import ConflictFooter from './ConflictFooter/ConflictFooter';
import ConflictBanner from './ConflictBanner/ConflictBanner';
import bridge from '../../services/bridge';
import finishConflictResolution, { CannotWriteReason, FinishStatus } from '@joplin/lib/services/conflict/finishConflictResolution';
import keepConflictCopy, { KeepStatus } from '@joplin/lib/services/conflict/keepConflictCopy';
import { conflictNoteIsResolvable } from '@joplin/lib/services/conflict/conflictIsResolvable';
import markupLanguageUtils from '@joplin/lib/utils/markupLanguageUtils';
import Setting from '@joplin/lib/models/Setting';
import stateToWhenClauseContext from '../../services/commands/stateToWhenClauseContext';
import ExternalEditWatcher from '@joplin/lib/services/ExternalEditWatcher';
import { itemIsReadOnly, noteIsLockedInShare } from '@joplin/lib/models/utils/readOnly';
import NoteLockSession from '@joplin/lib/services/noteLock/NoteLockSession';
import isNoteLockEnabled from '@joplin/lib/services/noteLock/isNoteLockEnabled';
import hasNoteLockKey from '../utils/hasNoteLockKey';
import NoteLockPanel from './NoteLockPanel/NoteLockPanel';
import { themeStyle } from '@joplin/lib/theme';
import { substrWithEllipsis } from '@joplin/lib/string-utils';
import NoteSearchBar from '../NoteSearchBar';
import Note from '@joplin/lib/models/Note';
import Folder from '@joplin/lib/models/Folder';
import getTrashFolderId from '@joplin/lib/services/trash/getTrashFolderId';
import NoteRevisionViewer from '../NoteRevisionViewer';
import { parseShareCache } from '@joplin/lib/services/share/reducer';
import useAsyncEffect from '@joplin/lib/hooks/useAsyncEffect';
import { ModelType } from '@joplin/lib/BaseModel';
import BaseItem from '@joplin/lib/models/BaseItem';
import { ErrorCode } from '@joplin/lib/errors';
import ItemChange from '@joplin/lib/models/ItemChange';
import PlainEditor from './NoteBody/PlainEditor/PlainEditor';
import CodeMirror6 from './NoteBody/CodeMirror/v6/CodeMirror';
import CodeMirror5 from './NoteBody/CodeMirror/v5/CodeMirror';
import WhiteboardEditor from './NoteBody/WhiteboardEditor/WhiteboardEditor';
import { hasWhiteboardFence } from '@joplin/lib/services/whiteboard/parse';
import { openItemById } from './utils/contextMenu';
import { MarkupLanguage } from '@joplin/renderer';
import useScrollWhenReadyOptions from './utils/useScrollWhenReadyOptions';
import useScheduleSaveCallbacks from './utils/useScheduleSaveCallbacks';
import WarningBanner from './WarningBanner/WarningBanner';
import UserWebview from '../../services/plugins/UserWebview';
import Logger from '@joplin/utils/Logger';
import usePluginEditorView from './utils/usePluginEditorView';
import { defaultWindowId, stateUtils } from '@joplin/lib/reducer';
import { WindowIdContext } from '../NewWindowOrIFrame';
import useResourceUnwatcher from './utils/useResourceUnwatcher';
import StatusBar from './StatusBar';
import useVisiblePluginEditorViewIds from '@joplin/lib/hooks/plugins/useVisiblePluginEditorViewIds';
import useConnectToEditorPlugin from './utils/useConnectToEditorPlugin';
import getResourceBaseUrl from './utils/getResourceBaseUrl';
import useInitialCursorLocation from './utils/useInitialCursorLocation';
import NotePositionService, { EditorCursorLocations } from '@joplin/lib/services/NotePositionService';
import { blur } from '@joplin/lib/utils/focusHandler';

const debounce = require('debounce');

const logger = Logger.create('NoteEditor');

const commands = [
	require('./commands/showRevisions'),
];

const toolbarButtonUtils = new ToolbarButtonUtils(CommandService.instance());

const onDragOver: React.DragEventHandler = event => event.preventDefault();
let editorIdCounter = 0;

const trashedConflictMessage = () => _('The note this conflict belongs to is in the trash. Restore it to finish resolving the conflict.');

function NoteEditorContent(props: NoteEditorProps) {
	const [showRevisions, setShowRevisions] = useState(false);
	const [titleHasBeenManuallyChanged, setTitleHasBeenManuallyChanged] = useState(false);
	const [isReadOnlyItem, setIsReadOnlyItem] = useState<boolean>(false);
	const [reloadInProgress, setReloadInProgress] = useState(false);

	const editorRef = useRef<NoteBodyEditorRef|null>(null);
	const titleInputRef = useRef<HTMLInputElement|null>(null);
	const isMountedRef = useRef(true);
	const noteSearchBarRef = useRef(null);
	const conflictFinishingRef = useRef(false);
	const [conflictReloadCount, setConflictReloadCount] = useState(0);
	const [conflictInstallFailed, setConflictInstallFailed] = useState(false);
	const [conflictMerge, setConflictMerge] = useState({ requestKey: '', updatedTime: 0 });

	// Should be constant and unique to this instance of the editor.
	const editorId = useMemo(() => {
		return `editor-${editorIdCounter++}`;
	}, []);

	const setFormNoteRef = useRef<OnSetFormNote>(null);
	const formNoteRef = useRef<FormNote>(null);
	const { saveNoteIfWillChange, scheduleSaveNote } = useScheduleSaveCallbacks({
		setFormNote: setFormNoteRef, formNote: formNoteRef, dispatch: props.dispatch, editorRef, editorId,
		editorNoteReloadTimeRequest: props.editorNoteReloadTimeRequest,
	});
	const formNote_beforeLoad = useCallback(async (event: OnLoadEvent) => {
		await saveNoteIfWillChange(event.formNote);
		// The lock must wait for the pending saves of the note being left: a locked note's save
		// needs the unlocked session to encrypt, so locking first would drop the last edits.
		// The note being left may have no form note at all (unlock or cannot-decrypt overlay).
		if (isNoteLockEnabled() && Setting.value('noteLock.lockOnNoteSwitch')) {
			await event.formNote.saveActionQueue?.waitForAllDone();
			NoteLockSession.instance().lock();
		}
		setShowRevisions(false);
	}, [saveNoteIfWillChange]);

	const formNote_afterLoad = useCallback(async (event: OnLoadEvent) => {
		setTitleHasBeenManuallyChanged(!!event.formNote?.title);
	}, []);

	const effectiveNoteId = useEffectiveNoteId(props);
	// Keep a new note visible through its first visit, even after typing clears its provisional flag.
	const newNoteVisitIdRef = useRef<string|null>(null);
	if (props.isProvisional && effectiveNoteId) newNoteVisitIdRef.current = effectiveNoteId;
	else if (newNoteVisitIdRef.current !== effectiveNoteId) newNoteVisitIdRef.current = null;
	const conflictRequestKey = `${effectiveNoteId}:${conflictReloadCount}:${props.noteLockEnabled}:${props.noteLockSessionUnlocked}`;
	const conflictMergeUpdatedTime = conflictMerge.requestKey === conflictRequestKey ? conflictMerge.updatedTime : 0;
	const onConflictMergeLoaded = useCallback((updatedTime: number) => {
		setConflictMerge({ requestKey: conflictRequestKey, updatedTime });
	}, [conflictRequestKey]);
	const { conflictTitle, resolvedTitle, setResolvedTitle, hasTitleConflict, isConflictNote: noteHasConflict, conflictChecked, remoteUpdatedTime, originalIsStale, staleReason, reloadConflict } = useConflictTitle(effectiveNoteId, conflictMergeUpdatedTime, props.noteLockSessionUnlocked, props.noteLockEnabled);

	// The resolution UI needs the Markdown editor, so it replaces plugin editors and whiteboards
	const conflictRestrictsEditor = props.conflictIsInView && (!conflictChecked || noteHasConflict);
	const conflictBlocksPlugins = props.conflictIsInView && conflictChecked && noteHasConflict;
	// The merge extension needs CodeMirror 6. Plain text is kept to preserve safe mode.
	const bodyEditor = conflictRestrictsEditor && props.bodyEditor !== NoteBodyEditorType.PlainText ? NoteBodyEditorType.CodeMirror6 : props.bodyEditor;
	// The resolution UI needs only editor
	const noteVisiblePanes = conflictRestrictsEditor ? ['editor'] : props.noteVisiblePanes;
	const { editorPlugin, editorView } = usePluginEditorView(props.plugins, conflictRestrictsEditor);
	// Retain the last webview while a timed-out activation check shows the built-in editor.
	const lastPluginEditorRef = useRef<ReturnType<typeof usePluginEditorView>>(null);
	if (editorPlugin && editorView) lastPluginEditorRef.current = { editorPlugin, editorView };
	const builtInEditorVisible = !editorPlugin;
	const windowId = useContext(WindowIdContext);
	const onDecryptFailedChange = useCallback((value: boolean) => {
		props.dispatch({ type: 'SET_ACTIVE_NOTE_IS_UNDECRYPTABLE', value, windowId });
	}, [props.dispatch, windowId]);
	const onReloadInProgressChange = useCallback((value: boolean) => {
		if (value) {
			// TinyMCE edits inside its own document. Blurring only the outer window does
			// not reliably stop input when the editor is in a secondary window.
			editorRef.current?.blurEditor?.();

			// Blur only the window whose editor is being refreshed. A secondary window
			// can refresh in response to a change saved by the main editor; blurring the
			// global document here would incorrectly interrupt typing in the main window.
			const editorWindowActiveElement = containerRef.current?.ownerDocument?.activeElement;
			if (editorWindowActiveElement) {
				blur('NoteEditor::reloadEditorWindow', editorWindowActiveElement);
			}
		}
		setReloadInProgress(value);
		if (!value) {
			// TinyMCE can report onWillChange before a reload, then have its delayed
			// onChange rejected while the reload is in progress. Since no save is queued
			// in that case, clear the saving status when the reload completes.
			props.dispatch({
				type: 'EDITOR_NOTE_STATUS_REMOVE',
				id: effectiveNoteId,
			});
		}
	}, [effectiveNoteId, props.dispatch]);

	const { formNote, setFormNote, isNewNote, resourceInfos, decryptFailed, loadBlocked } = useFormNote({
		noteId: effectiveNoteId,
		isProvisional: props.isProvisional,
		titleInputRef: titleInputRef,
		editorRef: editorRef,
		onBeforeLoad: formNote_beforeLoad,
		onAfterLoad: formNote_afterLoad,
		builtInEditorVisible,
		editorId,
		noteLockSessionUnlocked: props.noteLockSessionUnlocked,
		noteLockEnabled: props.noteLockEnabled,
		onDecryptFailedChange,
		onReloadInProgressChange,
		editorNoteReloadTimeRequest: props.editorNoteReloadTimeRequest,
	});
	setFormNoteRef.current = setFormNote;
	formNoteRef.current = { ...formNote };

	useEffect(() => {
		if (!isNoteLockEnabled()) return () => {};
		// Pending scheduled saves read the lock state from the form note, so it must follow an
		// enable/disable triggered outside the editor (note list menu, another window) immediately.
		const onLockStateChange = (event: NoteLockNoteStateChangeEvent) => {
			if (formNoteRef.current.id !== event.noteId) return;
			// Enabling requires an unlocked session, so capture the key the same way a decrypt
			// does - a pending save can then still encrypt if the session locks before it runs.
			const noteLockKey = event.isLocked && NoteLockSession.instance().isUnlocked() ? NoteLockSession.instance().decryptedKey() : null;
			// The form note came from a gated load, so the marker stays true even when disabling.
			const newFormNote = { ...formNoteRef.current, is_locked: event.isLocked ? 1 : 0, noteLockKey, isDecrypted: true };
			setFormNote(newFormNote);
			void scheduleSaveNote(newFormNote);
		};
		eventManager.on(EventName.NoteLockNoteStateChange, onLockStateChange);
		return () => {
			eventManager.off(EventName.NoteLockNoteStateChange, onLockStateChange);
		};
	}, [setFormNote, scheduleSaveNote]);

	useAsyncEffect(async () => {
		if (!isNoteLockEnabled() || props.noteLockSessionUnlocked) return;
		const lockedFormNote = formNoteRef.current;
		if (!lockedFormNote?.is_locked || !lockedFormNote.hasChanged) return;
		// The panel replaces the editor only once the edits are written, so flush them the same way
		// a note switch does before locking.
		await saveNoteIfWillChange(lockedFormNote);
		// The editor dispatches its pending change when it unmounts, which would be saved over the
		// flushed one - clearing the change id makes onFieldChange drop it, as a note switch does.
		setFormNote(prev => ({ ...prev, bodyWillChangeId: 0 }));
		await lockedFormNote.saveActionQueue?.waitForAllDone();
	}, [props.noteLockSessionUnlocked, saveNoteIfWillChange]);

	const formNoteFolder = useFolder({ folderId: formNote.parent_id });

	const isConflictNote = conflictRestrictsEditor
		&& bodyEditor === NoteBodyEditorType.CodeMirror6;

	const onConflictReload = useCallback(() => {
		setConflictInstallFailed(false);
		reloadConflict();
		setConflictReloadCount(count => count + 1);
	}, [reloadConflict]);

	// Shown when the change is already known, and again if a new one appears after saving.
	const askToReloadConflict = useCallback(() => {
		if (staleReason === ConflictStaleReason.Trashed) {
			bridge().showMessageBox(trashedConflictMessage(), { buttons: [_('OK')] });
			return;
		}

		const choice = bridge().showMessageBox(
			_('This note changed while you were resolving it. Reload to see the latest changes.'),
			{ buttons: [_('Reload'), _('Cancel')], defaultId: 0, cancelId: 1 },
		);
		if (choice === 0) onConflictReload();
	}, [onConflictReload, staleReason]);

	const nextConflictAfter = useCallback((resolvedNoteId: string) => {
		const at = props.notes.findIndex(note => note.id === resolvedNoteId);
		const isNext = (note: NoteEntity) => note.is_conflict && note.id !== resolvedNoteId;

		const after = props.notes.slice(at + 1).find(isNext);
		return (after ?? props.notes.find(isNext))?.id ?? '';
	}, [props.notes]);

	const onKeepBoth = useCallback(async () => {
		if (conflictFinishingRef.current) return;
		conflictFinishingRef.current = true;

		try {
			const note = formNoteRef.current;
			if (!bridge().showConfirmMessageBox(_('Keep both versions as separate notes?'), { buttons: [_('Keep both'), _('Cancel')] })) return;

			await note.saveActionQueue?.waitForAllDone();

			const result = await keepConflictCopy(note.id);

			if (result.status !== KeepStatus.Ok) {
				logger.warn('Could not keep the conflict note', note.id, result.status, result.reason, result.errorMessage);
				bridge().showErrorMessageBox(result.reason === CannotWriteReason.Trashed
					? trashedConflictMessage()
					: _('This note could not be kept. It may have been deleted or changed elsewhere.'));
				return;
			}

			// The note kept is no longer a conflict, so the editor moves on to the
			// next one, or to the kept note when that was the last
			props.dispatch({ type: 'NOTE_SELECT', id: nextConflictAfter(result.noteId) || result.noteId });
		} catch (error) {
			logger.error('Could not keep the conflict note', error);
			bridge().showErrorMessageBox(error.message);
		} finally {
			conflictFinishingRef.current = false;
		}
	}, [nextConflictAfter, props.dispatch]);

	const onGoToConflict = useCallback((direction: 'previous'|'next') => {
		editorRef.current?.goToConflict?.(direction);
	}, []);

	const onConflictFinish = useCallback(async () => {
		// The awaits allow another click to start before the first one finishes.
		if (conflictFinishingRef.current) return;
		conflictFinishingRef.current = true;

		try {
			if (conflictInstallFailed) {
				bridge().showErrorMessageBox(_('This conflict could not be loaded, so it cannot be saved. Reload the note and try again.'));
				return;
			}

			if (!conflictMergeUpdatedTime || !conflictChecked || !noteHasConflict) return;

			const note = formNoteRef.current;

			// A pending save would land after the note is deleted and bring it back
			await note.saveActionQueue?.waitForAllDone();

			// A half-resolved merge is never saved, so only the editor has it
			const body = await editorRef.current?.content();
			if (formNoteRef.current.id !== note.id) {
				bridge().showErrorMessageBox(_('The note changed while finishing. Please try again.'));
				return;
			}
			if (body === undefined || body === null) {
				logger.warn('Could not read the resolved body for note', note.id);
				bridge().showErrorMessageBox(_('The resolved note could not be read. Please try again.'));
				return;
			}

			const resolved = {
				title: hasTitleConflict ? resolvedTitle : note.title,
				body,
				remoteUpdatedTime,
			};

			if (originalIsStale) {
				askToReloadConflict();
				return;
			}

			if (!bridge().showConfirmMessageBox(_('Finish resolving this conflict?'), { buttons: [_('Finish'), _('Cancel')] })) return;

			const result = await finishConflictResolution(note.id, resolved);

			if (result.status === FinishStatus.OriginalChanged) {
				askToReloadConflict();
				return;
			}

			if (result.status === FinishStatus.Partial) {
				logger.warn('The resolved note was saved but conflict cleanup did not complete', note.id, result.errorMessage);
				bridge().showErrorMessageBox(_('The resolved note was saved, but conflict cleanup did not complete. Check whether the conflict copy remains before trying again.'));
				if (result.conflictNoteExists === false) {
					props.dispatch({ type: 'NOTE_SELECT', id: nextConflictAfter(note.id) || result.originalId });
				} else {
					onConflictReload();
				}
				return;
			}

			if (result.status === FinishStatus.CannotWrite) {
				logger.warn('Could not write the resolved note', note.id, result.reason, result.errorMessage);
				bridge().showErrorMessageBox(result.reason === CannotWriteReason.Trashed
					? trashedConflictMessage()
					: _('This note cannot be updated, so the conflict was left as it is. It may be read-only, locked or encrypted.'));
				return;
			}

			if (result.status !== FinishStatus.Ok) {
				logger.warn('Could not finish the conflict resolution for note', note.id, result.status);
				bridge().showErrorMessageBox(_('The conflict could not be resolved. The note may have been deleted or changed elsewhere.'));
				return;
			}

			// Move on to the next conflict so the user can keep working, falling back to
			// the note that kept the resolved content when this was the last one
			props.dispatch({ type: 'NOTE_SELECT', id: nextConflictAfter(note.id) || result.originalId });
		} catch (error) {
			logger.error('Could not finish the conflict resolution', error);
			bridge().showErrorMessageBox(error.message);
		} finally {
			conflictFinishingRef.current = false;
		}
	}, [hasTitleConflict, resolvedTitle, remoteUpdatedTime, originalIsStale, askToReloadConflict, onConflictReload, conflictInstallFailed, conflictMergeUpdatedTime, conflictChecked, noteHasConflict, nextConflictAfter, props.dispatch]);

	const shownEditorViewIds = useVisiblePluginEditorViewIds(props.plugins, windowId, conflictRestrictsEditor);
	const { activationCheckPending: editorPluginActivationPending, preservedEditorViewId } = useConnectToEditorPlugin({
		startupPluginsLoaded: props.startupPluginsLoaded,
		setFormNote,
		scheduleSaveNote,
		formNote,
		effectiveNoteId,
		noteIsLocked: isNoteLockEnabled() && !!props.notes.find(n => n.id === effectiveNoteId)?.is_locked,
		shownEditorViewIds,
		activeEditorView: editorView,
		plugins: props.plugins,
		disabled: conflictBlocksPlugins,
	});

	const {
		localSearch,
		onChange: localSearch_change,
		onNext: localSearch_next,
		onPrevious: localSearch_previous,
		onClose: localSearch_close,
		setResultCount: setLocalSearchResultCount,
		showLocalSearch,
		setShowLocalSearch,
		searchMarkers: localSearchMarkerOptions,
	} = useNoteSearchBar({ noteSearchBarRef });

	// If the note has been modified in another editor, wait for it to be saved
	// before loading it in this editor.
	// const waitingToSaveNote = props.noteId && formNote.id !== props.noteId && props.editorNoteStatuses[props.noteId] === 'saving';

	const styles = styles_(props);

	const whiteBackgroundNoteRendering = formNote.markup_language === MarkupLanguage.Html;

	const markupToHtml = useMarkupToHtml({
		themeId: props.themeId,
		whiteBackgroundNoteRendering,
		customCss: props.customCss,
		plugins: props.plugins,
		scrollbarSize: props.scrollbarSize,
		baseFontFamily: props.viewerFontFamily,
	});

	const allAssets = useCallback(async (markupLanguage: number, options: AllAssetsOptions = null) => {
		options = {
			contentMaxWidthTarget: '',
			...options,
		};

		const theme = themeStyle(options.themeId ? options.themeId : props.themeId);

		const markupToHtml = markupLanguageUtils.newMarkupToHtml(props.plugins, {
			resourceBaseUrl: getResourceBaseUrl(),
			customCss: props.customCss,
		});

		return markupToHtml.allAssets(markupLanguage, theme, {
			contentMaxWidth: props.contentMaxWidth,
			contentMaxWidthTarget: options.contentMaxWidthTarget,
			scrollbarSize: props.scrollbarSize,
			baseFontFamily: props.viewerFontFamily,
			whiteBackgroundNoteRendering: options.whiteBackgroundNoteRendering,
		});
	}, [props.plugins, props.themeId, props.scrollbarSize, props.viewerFontFamily, props.customCss, props.contentMaxWidth]);

	const handleProvisionalFlag = useCallback(() => {
		if (props.isProvisional) {
			props.dispatch({
				type: 'NOTE_PROVISIONAL_FLAG_CLEAR',
				id: formNote.id,
			});
		}
	}, [props.isProvisional, formNote.id, props.dispatch]);

	const scheduleNoteListResort = useMemo(() => {
		return debounce(() => {
			// Although the note list will update automatically, it may take some time. This
			// forces an immediate update.
			props.dispatch({ type: 'NOTE_SORT' });
		}, 100);
	}, [props.dispatch]);

	useEffect(() => {
		props.onTitleChange?.(formNote.title);
	}, [formNote.title, props.onTitleChange]);

	const onFieldChange = useCallback(async (field: string, value: string, changeId = 0) => {
		if (reloadInProgress) return;
		if (!isMountedRef.current) {
			// When the component is unmounted, various actions can happen which can
			// trigger onChange events, for example the textarea might be cleared.
			// We need to ignore these events, otherwise the note is going to be saved
			// with an invalid body.
			logger.debug('Skipping change event because the component is unmounted');
			return;
		}
		handleProvisionalFlag();

		const change = field === 'body' ? {
			body: value,
		} : {
			title: value,
		};

		const newNote = {
			...formNote,
			...change,
			bodyWillChangeId: 0,
			bodyChangeId: 0,
			hasChanged: true,
		};

		if (field === 'title') {
			setTitleHasBeenManuallyChanged(true);
		}

		if (isNewNote && !titleHasBeenManuallyChanged && field === 'body') {
			// TODO: Handle HTML/Markdown format
			newNote.title = Note.defaultTitle(value);
		}

		if (changeId !== null && field === 'body' && formNote.bodyWillChangeId !== changeId) {
			// Note was changed, but another note was loaded before save - skipping
			// The previously loaded note, that was modified, will be saved via saveNoteIfWillChange()
		} else {
			setFormNote(newNote);
			await scheduleSaveNote(newNote);
		}

		if (field === 'title') {
			// Scheduling a resort needs to be:
			// - called after scheduleSaveNote so that the new note title is used for sorting
			// - debounced because many calls to scheduleSaveNote can resolve at once
			scheduleNoteListResort();
		}
	}, [reloadInProgress, handleProvisionalFlag, formNote, setFormNote, isNewNote, titleHasBeenManuallyChanged, scheduleNoteListResort, scheduleSaveNote]);

	const onDrop = useDropHandler({ editorRef });

	const onBodyChange = useCallback((event: OnChangeEvent) => onFieldChange('body', event.content, event.changeId), [onFieldChange]);

	const onTitleChange = useCallback((event: React.ChangeEvent<HTMLInputElement>) => onFieldChange('title', event.target.value), [onFieldChange]);

	const containerRef = useRef<HTMLDivElement>(null);
	const pluginEditorViewIdRef = useRef<string|null>(null);
	// The plugin editor is not displayed while the revision viewer is shown
	pluginEditorViewIdRef.current = showRevisions ? null : (editorView?.id ?? null);
	useWindowCommandHandler({
		dispatch: props.dispatch,
		setShowLocalSearch,
		noteSearchBarRef,
		editorRef,
		titleInputRef,
		onBodyChange,
		containerRef,
		pluginEditorViewIdRef,
	});

	// const onTitleKeydown = useCallback((event:any) => {
	// 	const keyCode = event.keyCode;

	// 	if (keyCode === 9) {
	// 		// TAB
	// 		event.preventDefault();

	// 		if (event.shiftKey) {
	// 			CommandService.instance().execute('focusElement', 'noteList');
	// 		} else {
	// 			CommandService.instance().execute('focusElement', 'noteBody');
	// 		}
	// 	}
	// }, [props.dispatch]);

	const shareCache = useMemo(() => {
		return parseShareCache(props.shareCacheSetting);
	}, [props.shareCacheSetting]);

	// The list row covers a form whose refresh was skipped for unsaved edits, the form covers a window whose list no longer holds the note.
	const lockedInShare = noteIsLockedInShare(formNote) || noteIsLockedInShare(props.notes.find(n => n.id === formNote.id));
	const isReadOnly = isReadOnlyItem || lockedInShare;

	useAsyncEffect(async event => {
		if (!formNote.id) return;

		try {
			const result = await itemIsReadOnly(BaseItem, ModelType.Note, ItemChange.SOURCE_UNSPECIFIED, formNote.id, props.syncUserId, shareCache);
			if (event.cancelled) return;
			setIsReadOnlyItem(result);
		} catch (error) {
			if (error.code === ErrorCode.NotFound) {
				// Can happen if the note has been deleted but a render is
				// triggered anyway. It can be ignored.
			} else {
				throw error;
			}
		}
	}, [formNote.id, formNote.deleted_time, props.syncUserId, shareCache]);

	const onBodyWillChange = useCallback((event: { changeId: number }) => {
		handleProvisionalFlag();

		setFormNote(prev => {
			return {
				...prev,
				bodyWillChangeId: event.changeId,
				hasChanged: true,
			};
		});

		props.dispatch({
			type: 'EDITOR_NOTE_STATUS_SET',
			id: formNote.id,
			status: 'saving',
		});
	}, [formNote, setFormNote, handleProvisionalFlag, props.dispatch]);

	const { scrollWhenReadyRef, clearScrollWhenReady } = useScrollWhenReadyOptions({
		noteId: formNote.id,
		selectedNoteHash: props.selectedNoteHash,
		editorRef,
		editorName: bodyEditor,
	});
	const onMessage = useMessageHandler(scrollWhenReadyRef, clearScrollWhenReady, windowId, editorRef, setLocalSearchResultCount, props.dispatch, formNote, htmlToMarkdown, markupToHtml);

	useResourceUnwatcher({ noteId: formNote.id, windowId });

	const externalEditWatcher_noteChange = useCallback((event: { id: string; note: NoteEntity }) => {
		if (event.id === formNote.id) {
			const newFormNote = {
				...formNote,
				title: event.note.title,
				body: event.note.body,
			};

			setFormNote(newFormNote);
		}
	}, [formNote, setFormNote]);

	const onNotePropertyChange = useCallback((event: { note: NoteEntity }) => {
		setFormNote(formNote => {
			if (formNote.id !== event.note.id) return formNote;

			const newFormNote: FormNote = { ...formNote };

			const noteAsRecord = event.note as unknown as Record<string, unknown>;
			for (const key in noteAsRecord) {
				if (key === 'id') continue;
				(newFormNote as unknown as Record<string, unknown>)[key] = noteAsRecord[key];
			}

			return newFormNote;
		});
	}, [setFormNote]);

	useEffect(() => {
		eventManager.on(EventName.AlarmChange, onNotePropertyChange);
		ExternalEditWatcher.instance().on('noteChange', externalEditWatcher_noteChange);

		return () => {
			eventManager.off(EventName.AlarmChange, onNotePropertyChange);
			ExternalEditWatcher.instance().off('noteChange', externalEditWatcher_noteChange);
		};
	}, [externalEditWatcher_noteChange, onNotePropertyChange]);

	useEffect(() => {
		const dependencies = {
			setShowRevisions,
			isInFocusedDocument: () => {
				return containerRef.current?.ownerDocument?.hasFocus();
			},
		};

		const registeredCommands = CommandService.instance().componentRegisterCommands(
			dependencies,
			commands,
			true,
		);

		return () => {
			registeredCommands.deregister();
		};
	}, [setShowRevisions]);

	const onScroll = useCallback((event: { percent: number }) => {
		const noteId = formNoteRef.current.id;
		NotePositionService.instance().updateScrollPosition(noteId, windowId, event.percent);
	}, [windowId]);

	const onCursorMotion = useCallback((location: EditorCursorLocations) => {
		const noteId = formNoteRef.current.id;
		NotePositionService.instance().updateCursorPosition(noteId, windowId, location);
	}, [windowId]);

	function renderNoNotes(rootStyle: React.CSSProperties) {
		const emptyDivStyle = {
			backgroundColor: 'black',
			opacity: 0.1,
			...rootStyle,
		};
		return <div style={emptyDivStyle} ref={containerRef}></div>;
	}

	const searchMarkers = useSearchMarkers({
		showLocalSearch,
		localSearchMarkerOptions,
		noteId: props.noteId,
		searchResults: props.searchResults,
		searchId: props.selectedSearchId,
		searches: props.searches,
		highlightedWords: props.highlightedWords,
		noteTitle: formNote.title,
	});
	const initialCursorLocation = useInitialCursorLocation({
		noteId: props.noteId,
	});

	const markupLanguage = formNote.markup_language;
	const editorProps: NoteBodyEditorPropsAndRef = {
		ref: editorRef,
		contentKey: formNote.id,
		style: styles.tinyMCE,
		whiteBackgroundNoteRendering,
		onChange: onBodyChange,
		onWillChange: onBodyWillChange,
		onMessage: onMessage,
		content: formNote.body,
		contentMarkupLanguage: markupLanguage,
		contentOriginalCss: formNote.originalCss,
		editorNoteReloadTimeRequest: props.editorNoteReloadTimeRequest,
		initialCursorLocation,
		resourceInfos: resourceInfos,
		resourceDirectory: Setting.value('resourceDir'),
		htmlToMarkdown: htmlToMarkdown,
		markupToHtml: markupToHtml,
		allAssets: allAssets,
		disabled: isReadOnly || reloadInProgress,
		themeId: props.themeId,
		dispatch: props.dispatch,
		noteToolbar: null,
		onScroll: onScroll,
		onCursorMotion,
		setLocalSearchResultCount: setLocalSearchResultCount,
		setLocalSearch: localSearch_change,
		setShowLocalSearch,
		useLocalSearch: showLocalSearch,
		searchMarkers: searchMarkers,
		visiblePanes: noteVisiblePanes || ['editor', 'viewer'],
		keyboardMode: Setting.value('editor.keyboardMode'),
		enableTextPatterns: Setting.value('editor.enableTextPatterns'),
		tabMovesFocus: props.tabMovesFocus,
		locale: Setting.value('locale'),
		onDrop: onDrop,
		noteToolbarButtonInfos: props.toolbarButtonInfos,
		plugins: props.plugins,
		// KaTeX isn't supported in HTML notes
		mathEnabled: markupLanguage === MarkupLanguage.Markdown && Setting.value('markdown.plugin.katex'),
		fontSize: Setting.value('style.editor.fontSize'),
		contentMaxWidth: props.contentMaxWidth,
		scrollbarSize: props.scrollbarSize,
		baseFontFamily: props.viewerFontFamily,
		isSafeMode: props.isSafeMode,
		useCustomPdfViewer: props.useCustomPdfViewer,
		// We need it to identify the context for which media is rendered.
		// It is currently used to remember pdf scroll position for each attachments of each note uniquely.
		// Use the form note object to ensure the editor is associated with the loaded form note until onBeforeLoad
		// has flushed any pending changes from it.
		noteId: formNote.id,
		watchedNoteFiles: props.watchedNoteFiles,
		enableHtmlToMarkdownBanner: props.enableHtmlToMarkdownBanner,
		showNoteLinkIcon: props.showNoteLinkIcon,
		conflictReloadCount,
		conflictIsInView: isConflictNote,
		noteLockSessionUnlocked: props.noteLockSessionUnlocked,
		noteLockEnabled: props.noteLockEnabled,
		onConflictInstallFailed: setConflictInstallFailed,
		onConflictMergeLoaded,
	};

	let editor = null;

	const noteHasWhiteboardFence = markupLanguage === MarkupLanguage.Markdown
		&& hasWhiteboardFence(formNote.body);

	const useWhiteboardEditor = builtInEditorVisible
		&& noteHasWhiteboardFence
		&& !conflictRestrictsEditor
		&& !props.whiteboardForceMarkdown?.[formNote.id];

	// Mirror "active note is a whiteboard" to redux so the NoteToolbar can
	// show the editor toggle. We can't compute this from the redux note list
	// because note bodies aren't in the preview fields.
	useEffect(() => {
		props.dispatch({ type: 'WHITEBOARD_ACTIVE_NOTE_SET', value: noteHasWhiteboardFence && !conflictRestrictsEditor, windowId });
	}, [noteHasWhiteboardFence, conflictRestrictsEditor, windowId, props.dispatch]);

	useEffect(() => {
		props.dispatch({ type: 'CONFLICT_UI_ACTIVE_NOTE_SET', value: conflictBlocksPlugins, windowId });
	}, [conflictBlocksPlugins, windowId, props.dispatch]);

	useEffect(() => {
		if (!conflictBlocksPlugins) return;
		const noteId = formNote.id;
		if (!props.watchedNoteFiles.includes(noteId)) return;
		void ExternalEditWatcher.instance().stopWatching(noteId);
	}, [conflictBlocksPlugins, formNote.id, props.watchedNoteFiles]);

	if (useWhiteboardEditor) {
		editor = <WhiteboardEditor key={formNote.id} {...editorProps}/>;
	} else if (builtInEditorVisible) {
		if (bodyEditor === 'TinyMCE') {
			editor = <TinyMCE {...editorProps}/>;
		} else if (bodyEditor === 'PlainText') {
			editor = <PlainEditor {...editorProps}/>;
		} else if (bodyEditor === 'CodeMirror5') {
			editor = <CodeMirror5 {...editorProps}/>;
		} else if (bodyEditor === 'CodeMirror6') {
			editor = <CodeMirror6 {...editorProps}/>;
		} else {
			throw new Error(`Invalid editor: ${bodyEditor}`);
		}
	}

	const noteRevisionViewer_onBack = useCallback(() => {
		setShowRevisions(false);
	}, []);

	const onBannerConvertItToMarkdown = useCallback(async (event: React.MouseEvent<HTMLAnchorElement>) => {
		event.preventDefault();
		if (!props.selectedNoteIds || props.selectedNoteIds.length === 0) return;
		await CommandService.instance().execute('convertNoteToMarkdown', props.selectedNoteIds[0]);
	}, [props.selectedNoteIds]);

	const onHideBannerConvertItToMarkdown = async (event: React.MouseEvent<HTMLAnchorElement>) => {
		event.preventDefault();
		Setting.setValue('editor.enableHtmlToMarkdownBanner', false);
	};

	const onBannerResourceClick = useCallback(async (event: React.MouseEvent<HTMLAnchorElement>) => {
		event.preventDefault();
		const resourceId = event.currentTarget.getAttribute('data-resource-id');
		await openItemById(resourceId, props.dispatch);
	}, [props.dispatch]);

	if (showRevisions) {
		const theme = themeStyle(props.themeId);

		const revStyle: React.CSSProperties = {
			// ...props.style,
			display: 'inline-flex',
			padding: theme.margin,
			verticalAlign: 'top',
			boxSizing: 'border-box',
			flex: 1,
			overflowX: 'scroll',
		};

		return (
			<div style={revStyle} ref={containerRef}>
				<NoteRevisionViewer customCss={props.customCss} noteId={isNoteLockEnabled() ? effectiveNoteId : formNote.id} onBack={noteRevisionViewer_onBack} />
			</div>
		);
	}

	if (props.selectedNoteIds.length > 1) {
		return <MultiNoteActions
			themeId={props.themeId}
			selectedNoteIds={props.selectedNoteIds}
			notes={props.notes}
			dispatch={props.dispatch}
			watchedNoteFiles={props.watchedNoteFiles}
			plugins={props.plugins}
			inConflictFolder={props.selectedFolderId === Folder.conflictFolderId()}
			customCss={props.customCss}
		/>;
	}

	function renderSearchBar() {
		if (!showLocalSearch) return false;

		const theme = themeStyle(props.themeId);

		return (
			<NoteSearchBar
				ref={noteSearchBarRef}
				themeId={props.themeId}
				style={{
					display: 'flex',
					height: 35,
					borderTop: `1px solid ${theme.dividerColor}`,
				}}
				query={localSearch.query}
				searching={localSearch.searching}
				resultCount={localSearch.resultCount}
				selectedIndex={localSearch.selectedIndex}
				onChange={localSearch_change}
				onNext={localSearch_next}
				onPrevious={localSearch_previous}
				onClose={localSearch_close}
				visiblePanes={noteVisiblePanes}
				editorType={bodyEditor}
			/>
		);
	}

	function renderResourceWatchingNotification() {
		if (!Object.keys(props.watchedResources).length) return null;
		const resourceTitles = Object.keys(props.watchedResources).map(id => (props.watchedResources[id] as { title: string }).title);
		return (
			<div style={styles.resourceWatchBanner}>
				<p style={styles.resourceWatchBannerLine}>{_('The following attachments are being watched for changes:')} <strong>{resourceTitles.join(', ')}</strong></p>
				<p style={{ ...styles.resourceWatchBannerLine, marginBottom: 0 }}>{_('The attachments will no longer be watched when you switch to a different note.')}</p>
			</div>
		);
	}

	const renderResourceInSearchResultsNotification = () => {
		const resourceResults = props.searchResults.filter(r => r.id === props.noteId && r.item_type === ModelType.Resource);
		if (!resourceResults.length) return null;

		const renderResource = (id: string, title: string) => {
			return <li key={id}><a data-resource-id={id} onClick={onBannerResourceClick} href="#">{title}</a></li>;
		};

		return (
			<div style={styles.resourceWatchBanner}>
				<p style={styles.resourceWatchBannerLine}>{_n('The following attachment matches your search query:', 'The following attachments match your search query:', resourceResults.length)}</p>
				<ul>
					{resourceResults.map(r => renderResource(r.item_id, r.title))}
				</ul>
			</div>
		);
	};

	function renderSearchInfo() {
		const theme = themeStyle(props.themeId);
		if (formNoteFolder && ['Search', 'Tag', 'SmartFilter'].includes(props.notesParentType)) {
			return (
				<div style={{ paddingTop: 10, paddingBottom: 10, paddingLeft: theme.editorPaddingLeft }}>
					<Button
						iconName="icon-notebooks"
						level={ButtonLevel.Primary}
						title={_('In: %s', substrWithEllipsis(formNoteFolder.title, 0, 100))}
						onClick={() => {
							props.dispatch({
								type: 'FOLDER_AND_NOTE_SELECT',
								folderId: formNoteFolder.id,
								noteId: formNote.id,
							});
						}}
					/>
					<div style={{ flex: 1 }}></div>
				</div>
			);
		} else {
			return null;
		}
	}

	const renderPluginEditor = () => {
		const pluginEditor = editorPlugin && editorView ? { editorPlugin, editorView }
			: lastPluginEditorRef.current?.editorView?.id === preservedEditorViewId ? lastPluginEditorRef.current : null;
		if (!pluginEditor?.editorPlugin || !pluginEditor.editorView) return null;

		const html = props.pluginHtmlContents[pluginEditor.editorPlugin.id]?.[pluginEditor.editorView.id] ?? '';

		return <UserWebview
			key={pluginEditor.editorView.id}
			viewId={pluginEditor.editorView.id}
			themeId={props.themeId}
			html={html}
			scripts={pluginEditor.editorView.scripts}
			pluginId={pluginEditor.editorPlugin.id}
			borderBottom={true}
			fitToContent={false}
			hidden={!editorPlugin}
		/>;
	};

	// A locked note has no form note while the session is locked (see loadNoteForForm), so the
	// panel is driven by the note metadata. A loaded form note stays mounted on lock only if it
	// has unsaved changes, so they are not thrown away.
	const backButtonInfo = props.toolbarButtonInfos.find((item): item is ToolbarButtonInfo => item.type === 'button' && item.name === 'historyBackward');
	const lockedNoteMetadata = isNoteLockEnabled() && effectiveNoteId ? props.notes.find(n => n.id === effectiveNoteId) : null;
	if (lockedNoteMetadata?.is_locked) {
		// The session is unlocked but the note content failed to decrypt (e.g. it was encrypted
		// prior to a password reset) - locking the session again shows the regular unlock panel.
		if (decryptFailed && props.noteLockSessionUnlocked) {
			return (
				<div style={styles.root} ref={containerRef}>
					<NoteLockPanel
						noteTitle={lockedNoteMetadata.title}
						hasNoteLockKey={props.hasNoteLockKey}
						dispatch={props.dispatch}
						onBack={backButtonInfo?.onClick}
						canGoBack={backButtonInfo?.enabled}
						undecryptable={true}
						lockedInShare={noteIsLockedInShare(lockedNoteMetadata)}
					/>
				</div>
			);
		}
		const formNoteLoaded = formNote.id === effectiveNoteId;
		const showLockPanel = formNoteLoaded
			? !props.noteLockSessionUnlocked && !formNote.hasChanged
			: !props.noteLockSessionUnlocked || loadBlocked;
		if (showLockPanel) {
			return (
				<div style={styles.root} ref={containerRef}>
					<NoteLockPanel
						noteTitle={lockedNoteMetadata.title}
						hasNoteLockKey={props.hasNoteLockKey}
						dispatch={props.dispatch}
						onBack={backButtonInfo?.onClick}
						canGoBack={backButtonInfo?.enabled}
						migrationRunning={props.noteLockMigrationRunning}
						lockedInShare={noteIsLockedInShare(lockedNoteMetadata)}
					/>
				</div>
			);
		}
	}

	if ((!editorPlugin && reloadInProgress) || formNote.encryption_applied || !formNote.id || !effectiveNoteId) {
		return renderNoNotes(styles.root);
	}

	const theme = themeStyle(props.themeId);

	function renderConvertHtmlToMarkdown(): React.ReactNode {
		if (!props.enableHtmlToMarkdownBanner) return null;

		const note = props.notes.find(n => n.id === props.selectedNoteIds[0]);
		if (!note) return null;
		if (note.markup_language !== MarkupLanguage.Html) return null;
		if (isNoteLockEnabled() && note.is_locked && !props.noteLockSessionUnlocked) return null;

		return (
			<div style={styles.resourceWatchBanner}>
				<p style={styles.resourceWatchBannerLine}>
					{_('This note is in HTML format. Convert it to Markdown to edit it more easily.')}
					&nbsp;
					<a href="#" style={styles.resourceWatchBannerAction} onClick={onBannerConvertItToMarkdown}>{`${_('Convert it')}`}</a>
					{' / '}
					<a href="#" style={styles.resourceWatchBannerAction} onClick={onHideBannerConvertItToMarkdown}>{_('Don\'t show this message again')}</a>
				</p>
			</div>
		);
	}

	// Keep both editors mounted so pending saves and plugin messages can complete.
	return (
		<div style={styles.root} onDragOver={onDragOver} onDrop={onDrop} ref={containerRef}>
			<div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
				<ConflictBanner visible={originalIsStale} reason={staleReason} loadFailed={conflictInstallFailed} onReload={onConflictReload}/>
				{renderConvertHtmlToMarkdown()}
				{renderResourceWatchingNotification()}
				{renderResourceInSearchResultsNotification()}
				<NoteTitleBar
					titleInputRef={titleInputRef}
					themeId={props.themeId}
					isProvisional={props.isProvisional}
					noteIsTodo={formNote.is_todo}
					noteTitle={formNote.title}
					noteUserUpdatedTime={formNote.user_updated_time}
					onTitleChange={onTitleChange}
					disabled={isReadOnly || reloadInProgress}
					isConflictNote={isConflictNote}
					conflictTitle={hasTitleConflict ? conflictTitle : undefined}
					resolvedTitle={resolvedTitle}
					onResolvedTitleChange={setResolvedTitle}
				/>
				{renderSearchInfo()}
				<div className={`note-editor-content ${editorPluginActivationPending && newNoteVisitIdRef.current !== effectiveNoteId ? '-hidden' : ''}`} style={{ display: 'flex', flex: 1, paddingLeft: theme.editorPaddingLeft, maxHeight: '100%', minHeight: '0' }}>
					{editor}
					{renderPluginEditor()}
				</div>
				<div style={{ display: 'flex', flexDirection: 'row', alignItems: 'center' }}>
					{renderSearchBar()}
				</div>
				{isConflictNote ? <ConflictFooter onFinish={onConflictFinish} onKeepBoth={onKeepBoth} onGoToConflict={onGoToConflict} disabled={isReadOnly} finishDisabled={!conflictMergeUpdatedTime || !conflictChecked || !noteHasConflict}/> : null}
				<StatusBar
					noteId={formNote.id}
					setTagsToolbarButtonInfo={props.setTagsToolbarButtonInfo}
					selectedNoteTags={props.selectedNoteTags}
				/>
				<WarningBanner bodyEditor={bodyEditor} lockedInShare={lockedInShare}/>
			</div>
		</div>
	);
}

interface ConnectProps {
	windowId: string;
}

const mapStateToProps = (state: AppState, ownProps: ConnectProps) => {
	const whenClauseContext = stateToWhenClauseContext(state, { windowId: ownProps.windowId });
	const windowState = stateUtils.windowStateById(state, ownProps.windowId);
	const noteId = stateUtils.selectedNoteId(windowState);

	const selectedNote = stateUtils
		.allWindowStates(state)
		.map(windowNotes => windowNotes.notes.find(n => n.id === noteId))
		.find(note => !!note);
	// "All notes" filter leaves the previous folder id in place
	const inConflictFolder = windowState.notesParentType === 'Folder'
		&& windowState.selectedFolderId === Folder.conflictFolderId();
	const conflictResolutionEnabled = !!state.settings['featureFlag.conflictResolution'];
	const noteIsConflict = conflictResolutionEnabled && (selectedNote
		? conflictNoteIsResolvable(selectedNote)
		: inConflictFolder);

	// A conflict stays listed in the trash once deleted
	const inTrash = windowState.notesParentType === 'Folder'
		&& windowState.selectedFolderId === getTrashFolderId();
	// A secondary window opens in the note's own notebook, not the conflicts folder
	const isSecondaryWindow = ownProps.windowId !== defaultWindowId;
	const conflictIsInView = noteIsConflict && (isSecondaryWindow || inConflictFolder || inTrash);

	let bodyEditor = windowState.editorCodeView ? NoteBodyEditorType.CodeMirror6 : NoteBodyEditorType.TinyMce;
	if (state.settings.isSafeMode) {
		bodyEditor = NoteBodyEditorType.PlainText;
	} else if (windowState.editorCodeView && state.settings['editor.legacyMarkdown']) {
		bodyEditor = NoteBodyEditorType.CodeMirror5;
	}

	const mainWindowState = stateUtils.windowStateById(state, defaultWindowId);

	return {
		noteId,
		bodyEditor,
		conflictIsInView,
		isProvisional: state.provisionalNoteIds.includes(noteId),
		notes: windowState.notes,
		selectedNoteIds: windowState.selectedNoteIds,
		selectedFolderId: windowState.selectedFolderId,
		editorNoteStatuses: state.editorNoteStatuses,
		themeId: state.settings.theme,
		watchedNoteFiles: state.watchedNoteFiles,
		notesParentType: windowState.notesParentType,
		selectedNoteTags: windowState.selectedNoteTags,
		selectedNoteHash: windowState.selectedNoteHash,
		searches: state.searches,
		selectedSearchId: windowState.selectedSearchId,
		customCss: state.customViewerCss,
		noteVisiblePanes: windowState.noteVisiblePanes,
		watchedResources: windowState.watchedResources,
		// For now, only the main window has search UI. Show the same search markers in all
		// windows:
		highlightedWords: mainWindowState.highlightedWords,
		plugins: state.pluginService.plugins,
		pluginHtmlContents: state.pluginService.pluginHtmlContents,
		toolbarButtonInfos: toolbarButtonUtils.commandsToToolbarButtons([
			'historyBackward',
			'historyForward',
			'toggleEditors',
			'toggleExternalEditing',
		], whenClauseContext),
		setTagsToolbarButtonInfo: toolbarButtonUtils.commandsToToolbarButtons([
			'setTags',
		], whenClauseContext)[0] as ToolbarButtonInfo,
		contentMaxWidth: state.settings['style.editor.contentMaxWidth'],
		scrollbarSize: state.settings['style.scrollbarSize'],
		viewerFontFamily: state.settings['style.viewer.fontFamily'],
		tabMovesFocus: state.settings['editor.tabMovesFocus'],
		isSafeMode: state.settings.isSafeMode,
		useCustomPdfViewer: false,
		syncUserId: state.settings['sync.userId'],
		shareCacheSetting: state.settings['sync.shareCache'],
		searchResults: state.searchResults,
		enableHtmlToMarkdownBanner: state.settings['editor.enableHtmlToMarkdownBanner'],
		enableInEditorRendering: state.settings['editor.inlineRendering'],
		showNoteLinkIcon: state.settings['notes.showNoteLinkIcon'],
		whiteboardForceMarkdown: windowState.whiteboardForceMarkdown ?? {},
		noteLockSessionUnlocked: state.noteLockSessionUnlocked,
		noteLockEnabled: state.settings['featureFlag.noteLock'],
		hasNoteLockKey: hasNoteLockKey(state.settings['syncInfoCache']),
		noteLockMigrationRunning: !!state.noteLockMigrationStatus?.running,
		editorNoteReloadTimeRequest: windowState.windowEditorNoteReloadTimeRequest,
	};
};

export default connect(mapStateToProps)(NoteEditorContent);
