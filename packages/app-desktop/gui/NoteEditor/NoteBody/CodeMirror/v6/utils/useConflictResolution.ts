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
	document: ConflictDocument;
	remoteUpdatedTime: number;
	loadCount: number;
	reloadCount: number;
	noteLockEnabled: boolean;
	noteLockSessionUnlocked: boolean;
}

const useConflictResolution = ({ noteId, inView, contentMarkupLanguage, editorRef, reloadCount, noteLockSessionUnlocked, noteLockEnabled }: Props) => {
	const [loaded, setLoaded] = useState<LoadedDocument|null>(null);
	const [installFailedFor, setInstallFailedFor] = useState<string|null>(null);
	const [installed, setInstalled] = useState<{ noteId: string; text: string }|null>(null);

	const conflictDocument = inView && loaded && loaded.noteId === noteId && loaded.reloadCount === reloadCount
		&& loaded.noteLockEnabled === noteLockEnabled && loaded.noteLockSessionUnlocked === noteLockSessionUnlocked ? loaded.document : null;

	const extension = useMemo(() => conflictResolutionExtension(), []);
	const installedRef = useRef(false);
	const loadCountRef = useRef(0);

	useEffect(() => {
		setInstallFailedFor(null);

		if (!inView) {
			setLoaded(null);
			return () => {};
		}

		let cancelled = false;

		const load = async () => {
			try {
				const note = await Note.load(noteId);
				if (cancelled) return;

				if (!conflictNoteIsResolvable(note)) {
					setLoaded(null);
					return;
				}

				const data = await loadConflictData(noteId);
				if (cancelled) return;

				if (data.status !== ConflictDataStatus.Ok) {
					setLoaded(null);
					setInstallFailedFor(noteId);
					return;
				}

				loadCountRef.current++;
				setLoaded({ noteId, document: buildConflictDocument(data.sections), remoteUpdatedTime: data.remoteUpdatedTime, loadCount: loadCountRef.current, reloadCount, noteLockEnabled, noteLockSessionUnlocked });
			} catch (error) {
				logger.warn('Could not load the conflict data for note', noteId, error);
				if (!cancelled) {
					setLoaded(null);
					setInstallFailedFor(noteId);
				}
			}
		};

		void load();

		return () => {
			cancelled = true;
		};
	}, [noteId, inView, contentMarkupLanguage, reloadCount, noteLockSessionUnlocked, noteLockEnabled]);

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
		conflictRemoteUpdatedTime: conflictDocument && installed?.noteId === noteId && installed.text === conflictDocument.text ? loaded.remoteUpdatedTime : 0,
		conflictInstallFailed: installFailedFor === noteId,
		conflictLoadCount: conflictDocument ? loaded.loadCount : 0,
	};
};

export default useConflictResolution;
