import { RefObject, useEffect, useMemo, useRef, useState } from 'react';
import CodeMirrorControl from '@joplin/editor/CodeMirror/CodeMirrorControl';
import conflictResolutionExtension, { setConflictRegions } from '@joplin/editor/CodeMirror/extensions/conflictResolutionExtension';
import loadConflictData, { ConflictDataStatus } from '@joplin/lib/services/conflict/loadConflictData';
import Note from '@joplin/lib/models/Note';
import { conflictNoteIsResolvable } from '@joplin/lib/services/conflict/conflictIsResolvable';
import buildConflictDocument, { ConflictDocument, ConflictRegionKind } from '@joplin/lib/services/conflict/buildConflictDocument';
import Logger from '@joplin/utils/Logger';

const logger = Logger.create('useConflictResolution');

interface Props {
	noteId: string;
	// False once another notebook is selected, though the note stays open
	inView: boolean;
	contentMarkupLanguage: number;
	editorRef: RefObject<CodeMirrorControl>;
	reloadCount: number;
	noteLockSessionUnlocked?: boolean;
	noteLockEnabled?: boolean;
}

interface LoadedDocument {
	noteId: string;
	document: ConflictDocument|null;
	remoteUpdatedTime: number;
	loadCount: number;
	reloadCount: number;
	contentMarkupLanguage: number;
	noteIsLocked: boolean;
	noteLockEnabled: boolean;
	noteLockSessionUnlocked: boolean;
}

const useConflictResolution = ({ noteId, inView, contentMarkupLanguage, editorRef, reloadCount, noteLockSessionUnlocked, noteLockEnabled }: Props) => {
	const [loaded, setLoaded] = useState<LoadedDocument|null>(null);
	const [installFailedFor, setInstallFailedFor] = useState<string|null>(null);
	const [installed, setInstalled] = useState<{ noteId: string; text: string }|null>(null);
	// Until the note has been checked, a session or flag change must still reload it:
	// it may turn out to be locked.
	const lockMayAffectNote = loaded?.noteId === noteId ? loaded.noteIsLocked : true;
	const relevantLockEnabled = lockMayAffectNote ? noteLockEnabled : null;
	const relevantSessionUnlocked = lockMayAffectNote ? noteLockSessionUnlocked : null;
	const lockSettingsRef = useRef({ noteLockEnabled, noteLockSessionUnlocked });
	lockSettingsRef.current = { noteLockEnabled, noteLockSessionUnlocked };

	const currentLoad = inView && loaded && loaded.noteId === noteId && loaded.reloadCount === reloadCount
		&& loaded.contentMarkupLanguage === contentMarkupLanguage
		&& (!loaded.noteIsLocked || (loaded.noteLockEnabled === noteLockEnabled && loaded.noteLockSessionUnlocked === noteLockSessionUnlocked)) ? loaded : null;
	const conflictDocument = currentLoad?.document ?? null;

	const extension = useMemo(() => conflictResolutionExtension(), []);
	const installedRef = useRef(false);
	const loadCountRef = useRef(0);

	useEffect(() => {
		if (!inView) {
			setLoaded(null);
			setInstallFailedFor(null);
			return () => {};
		}
		if (currentLoad) return () => {};
		setInstallFailedFor(null);

		let cancelled = false;
		const lockSettingsAtLoad = lockSettingsRef.current;
		const markLoaded = (noteIsLocked: boolean, document: ConflictDocument|null = null, remoteUpdatedTime = 0) => {
			if (cancelled) return;
			if (document) loadCountRef.current++;
			setLoaded({
				noteId, document, remoteUpdatedTime, loadCount: loadCountRef.current,
				reloadCount, contentMarkupLanguage, noteIsLocked,
				noteLockEnabled: lockSettingsAtLoad.noteLockEnabled,
				noteLockSessionUnlocked: lockSettingsAtLoad.noteLockSessionUnlocked,
			});
		};

		const load = async () => {
			let noteIsLocked = true;
			try {
				const note = await Note.load(noteId);
				if (cancelled) return;
				noteIsLocked = !!note?.is_locked;

				if (!conflictNoteIsResolvable(note)) {
					markLoaded(noteIsLocked);
					return;
				}

				const data = await loadConflictData(noteId);
				if (cancelled) return;

				if (data.status !== ConflictDataStatus.Ok) {
					markLoaded(noteIsLocked);
					setInstallFailedFor(noteId);
					return;
				}

				markLoaded(noteIsLocked, buildConflictDocument(data.sections), data.remoteUpdatedTime);
			} catch (error) {
				logger.warn('Could not load the conflict data for note', noteId, error);
				if (!cancelled) {
					markLoaded(noteIsLocked);
					setInstallFailedFor(noteId);
				}
			}
		};

		void load();

		return () => {
			cancelled = true;
		};
	}, [noteId, inView, contentMarkupLanguage, reloadCount, relevantLockEnabled, relevantSessionUnlocked, currentLoad]);

	useEffect(() => {
		setInstalled(null);

		if (!conflictDocument) {
			editorRef.current?.editor.dispatch({
				effects: setConflictRegions.of({ regions: [], forText: null }),
			});
			return () => {};
		}

		const install = () => {
			const control = editorRef.current;
			// The editor is created separately, so the ref may be empty on the first render.
			if (!control) return false;

			if (!installedRef.current) {
				control.addExtension(extension);
				installedRef.current = true;
			}

			if (control.editor.state.doc.toString() !== conflictDocument.text) return false;

			// The merge is not a user edit, so undo should not bring back the old body.
			control.clearHistory();

			control.editor.dispatch({
				effects: setConflictRegions.of({
					regions: conflictDocument.regions.map(region => ({
						from: region.from,
						to: region.to,
						localText: region.localText,
						addedByThem: region.kind === ConflictRegionKind.OnlyTheirs,
					})),
					forText: conflictDocument.text,
				}),
			});
			setInstalled({ noteId, text: conflictDocument.text });
			return true;
		};

		setInstallFailedFor(null);

		if (install()) return () => {};

		// The editor may not be ready yet, so retry until it is. Stop after a few tries
		// in case the document no longer matches.
		let attemptsLeft = 100;
		const interval = setInterval(() => {
			attemptsLeft--;
			const installedNow = install();
			if (installedNow || attemptsLeft <= 0) {
				clearInterval(interval);
				if (!installedNow) {
					logger.warn('Gave up installing the conflict regions for note', noteId);
					setInstallFailedFor(noteId);
				}
			}
		}, 50);
		return () => clearInterval(interval);
	}, [conflictDocument, extension, editorRef, noteId]);

	return {
		conflictContent: conflictDocument ? conflictDocument.text : null,
		conflictRemoteUpdatedTime: conflictDocument && installed?.noteId === noteId && installed.text === conflictDocument.text ? currentLoad.remoteUpdatedTime : 0,
		conflictInstallFailed: installFailedFor === noteId,
		conflictLoadCount: conflictDocument ? currentLoad.loadCount : 0,
		conflictPending: inView && !currentLoad,
	};
};

export default useConflictResolution;
