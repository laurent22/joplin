import { useCallback, useEffect, useRef, useState } from 'react';
import loadConflictData, { ConflictDataStatus } from '@joplin/lib/services/conflict/loadConflictData';
import { conflictNoteIsResolvable } from '@joplin/lib/services/conflict/conflictIsResolvable';
import Note from '@joplin/lib/models/Note';
import eventManager, { EventName, ItemChangeEvent } from '@joplin/lib/eventManager';
import { ModelType } from '@joplin/lib/BaseModel';
import Logger from '@joplin/utils/Logger';

const logger = Logger.create('useConflictTitle');

interface ConflictTitles {
	conflictTitle: string;
	remoteTitle: string;
}

export enum ConflictStaleReason {
	// The original was edited or synced while the user was resolving
	Changed = 'changed',
	// It is in the trash, so nothing can be written back to it
	Trashed = 'trashed',
}

const useConflictTitle = (noteId: string, mergeUpdatedTime = 0, noteLockSessionUnlocked = false, noteLockEnabled = false) => {
	const [titles, setTitles] = useState<ConflictTitles|null>(null);
	const [reloadCount, setReloadCount] = useState(0);
	const [remoteUpdatedTime, setRemoteUpdatedTime] = useState(0);
	const [isConflict, setIsConflict] = useState(false);
	const [resolvedTitle, setResolvedTitle] = useState<string|null>(null);
	const [loadedNoteId, setLoadedNoteId] = useState<string|null>(null);
	const [loadedReloadCount, setLoadedReloadCount] = useState(-1);
	const [loadedNoteLockEnabled, setLoadedNoteLockEnabled] = useState(false);
	const [loadedSessionUnlocked, setLoadedSessionUnlocked] = useState(false);
	const [loadedNoteIsLocked, setLoadedNoteIsLocked] = useState(false);
	const [originalIsStale, setOriginalIsStale] = useState(false);
	const [staleReason, setStaleReason] = useState(ConflictStaleReason.Changed);
	const [originalId, setOriginalId] = useState<string|null>(null);
	const oldestUpdatedTime = mergeUpdatedTime ? Math.min(mergeUpdatedTime, remoteUpdatedTime) : remoteUpdatedTime;
	const oldestUpdatedTimeRef = useRef(oldestUpdatedTime);
	oldestUpdatedTimeRef.current = oldestUpdatedTime;

	// Before the first load, a lock change may matter because this note may be locked.
	const lockMayAffectNote = loadedNoteId === noteId ? loadedNoteIsLocked : true;
	const relevantLockEnabled = lockMayAffectNote ? noteLockEnabled : null;
	const relevantSessionUnlocked = lockMayAffectNote ? noteLockSessionUnlocked : null;
	const lockSettingsRef = useRef({ noteLockEnabled, noteLockSessionUnlocked });
	lockSettingsRef.current = { noteLockEnabled, noteLockSessionUnlocked };
	const loaded = loadedNoteId === noteId && loadedReloadCount === reloadCount
		&& (!loadedNoteIsLocked || (loadedNoteLockEnabled === noteLockEnabled && loadedSessionUnlocked === noteLockSessionUnlocked));
	const active = loaded ? titles : null;

	useEffect(() => {
		if (loaded) return () => {};
		let cancelled = false;
		const lockSettingsAtLoad = lockSettingsRef.current;
		const markLoaded = (noteIsLocked: boolean) => {
			if (cancelled) return;
			setLoadedNoteId(noteId);
			setLoadedReloadCount(reloadCount);
			setLoadedNoteIsLocked(noteIsLocked);
			setLoadedNoteLockEnabled(lockSettingsAtLoad.noteLockEnabled);
			setLoadedSessionUnlocked(lockSettingsAtLoad.noteLockSessionUnlocked);
		};

		const load = async () => {
			let noteIsLocked = true;
			try {
				const note = await Note.load(noteId);
				if (cancelled) return;
				noteIsLocked = !!note?.is_locked;

				setOriginalIsStale(false);
				setStaleReason(ConflictStaleReason.Changed);
				setOriginalId(note?.conflict_original_id ?? null);

				if (!conflictNoteIsResolvable(note)) {
					setTitles(null);
					setIsConflict(false);
					markLoaded(noteIsLocked);
					return;
				}

				const data = await loadConflictData(noteId);
				if (cancelled) return;

				setIsConflict(data.status === ConflictDataStatus.Ok);
				setRemoteUpdatedTime(data.remoteUpdatedTime);

				if (data.status !== ConflictDataStatus.Ok || !data.titleConflict) {
					setTitles(null);
					markLoaded(noteIsLocked);
					return;
				}

				setTitles({ conflictTitle: data.localTitle, remoteTitle: data.remoteTitle });
				// The incoming title is kept unless the user chooses otherwise.
				setResolvedTitle(data.remoteTitle);
				markLoaded(noteIsLocked);
			} catch (error) {
				logger.warn('Could not load the conflict titles for note', noteId, error);
				if (!cancelled) {
					setTitles(null);
					setIsConflict(false);
					markLoaded(noteIsLocked);
				}
			}
		};

		void load();

		return () => {
			cancelled = true;
		};
	}, [noteId, reloadCount, relevantLockEnabled, relevantSessionUnlocked, loaded]);

	const checkOriginal = useCallback(async () => {
		if (!originalId) return;
		try {
			const original = await Note.load(originalId);
			// A deleted original is handled by the finish step, which reports it properly
			if (!original) return;

			if (original.deleted_time) {
				setStaleReason(ConflictStaleReason.Trashed);
				setOriginalIsStale(true);
				return;
			}

			setStaleReason(ConflictStaleReason.Changed);
			setOriginalIsStale(original.updated_time > oldestUpdatedTimeRef.current);
		} catch (error) {
			logger.warn('Could not check whether the original note changed', originalId, error);
		}
	}, [originalId]);

	useEffect(() => {
		if (!loaded || !isConflict || !originalId) return () => {};

		const onItemChange = (event: ItemChangeEvent) => {
			if (event.itemType !== ModelType.Note || event.itemId !== originalId) return;
			void checkOriginal();
		};
		const onSyncComplete = () => {
			void checkOriginal();
		};

		eventManager.on(EventName.ItemChange, onItemChange);
		eventManager.on(EventName.SyncComplete, onSyncComplete);
		void checkOriginal();
		return () => {
			eventManager.off(EventName.ItemChange, onItemChange);
			eventManager.off(EventName.SyncComplete, onSyncComplete);
		};
	}, [loaded, isConflict, originalId, checkOriginal, oldestUpdatedTime]);

	return {
		conflictTitle: active ? active.conflictTitle : null,
		resolvedTitle: active ? (resolvedTitle ?? active.remoteTitle) : null,
		setResolvedTitle,
		hasTitleConflict: !!active,
		isConflictNote: loaded && isConflict,
		conflictChecked: loaded,
		remoteUpdatedTime: oldestUpdatedTime,
		originalIsStale: loaded && isConflict && originalIsStale,
		staleReason,
		reloadConflict: () => setReloadCount(count => count + 1),
	};
};

export default useConflictTitle;
