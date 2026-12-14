import Note from '../../models/Note';
import Logger from '@joplin/utils/Logger';
import { decryptLockedConflict } from './conflictIsResolvable';
import { NoteLockNoteEntity } from '../noteLock/NoteLockNote';
import { StaleSaveError } from '../../BaseModel';

const logger = Logger.create('finishConflictResolution');

export enum FinishStatus {
	Ok = 'ok',
	Unavailable = 'unavailable',
	OriginalChanged = 'originalChanged',
	CannotWrite = 'cannotWrite',
	Partial = 'partial',
}

export enum CannotWriteReason {
	Encrypted = 'encrypted',
	Locked = 'locked',
	Trashed = 'trashed',
	SaveFailed = 'saveFailed',
}

export interface FinishResult {
	status: FinishStatus;
	originalId: string;
	conflictNoteExists?: boolean|null;
	reason?: CannotWriteReason;
	errorMessage?: string;
}

interface Options {
	title: string;
	body: string;
	remoteUpdatedTime: number;
}

// Saves to the original note so it keeps its id and sync data. The conflict
// note is deleted only after the save succeeds, so the user's work is safe.
export default async (conflictNoteId: string, options: Options): Promise<FinishResult> => {
	const note = await Note.load(conflictNoteId);
	if (!note || !note.is_conflict || !note.conflict_original_id) {
		return { status: FinishStatus.Unavailable, originalId: '' };
	}

	const original = await Note.load(note.conflict_original_id);
	if (!original) return { status: FinishStatus.Unavailable, originalId: '' };

	if (note.encryption_applied || original.encryption_applied) {
		return { status: FinishStatus.CannotWrite, originalId: original.id, reason: CannotWriteReason.Encrypted };
	}
	if (original.deleted_time) {
		return { status: FinishStatus.CannotWrite, originalId: original.id, reason: CannotWriteReason.Trashed };
	}

	// Based on what the merge used, not when the conflict was created. A previous
	// sync is already part of that merge.
	if (original.updated_time > options.remoteUpdatedTime) {
		return { status: FinishStatus.OriginalChanged, originalId: original.id };
	}
	const decrypted = note.is_locked || original.is_locked ? await decryptLockedConflict(note, original) : null;
	if ((note.is_locked || original.is_locked) && !decrypted) {
		return { status: FinishStatus.CannotWrite, originalId: original.id, reason: CannotWriteReason.Locked };
	}

	try {
		// Gated saves require the marker from a gated load, including for unlocked notes.
		const gatedOriginal: NoteLockNoteEntity = decrypted?.original ?? await Note.load(original.id, { useNoteLock: true });
		if (!gatedOriginal) return { status: FinishStatus.Unavailable, originalId: original.id };
		if (!!gatedOriginal.is_locked !== !!original.is_locked || gatedOriginal.updated_time > options.remoteUpdatedTime) {
			return { status: FinishStatus.OriginalChanged, originalId: original.id };
		}
		const currentOriginal = await Note.load(original.id);
		if (!currentOriginal) return { status: FinishStatus.Unavailable, originalId: original.id };
		if (currentOriginal.updated_time > options.remoteUpdatedTime || currentOriginal.is_locked !== original.is_locked
			|| currentOriginal.body !== original.body || currentOriginal.title !== original.title) {
			return { status: FinishStatus.OriginalChanged, originalId: original.id };
		}
		const toSave: NoteLockNoteEntity = {
			id: original.id,
			title: options.title,
			body: options.body,
			is_locked: gatedOriginal.is_locked,
			isDecrypted: gatedOriginal.isDecrypted,
		};
		await Note.save(toSave, {
			useNoteLock: true,
			noteLockKey: decrypted?.key,
			expectedValues: {
				updated_time: original.updated_time,
				body: original.body,
				title: original.title,
				is_locked: original.is_locked,
				encryption_applied: original.encryption_applied,
				deleted_time: original.deleted_time,
			},
		});
	} catch (error) {
		if (error instanceof StaleSaveError) return { status: FinishStatus.OriginalChanged, originalId: original.id };
		// A read-only or shared note throws here
		logger.warn('Could not save the resolved note', original.id, error);
		return { status: FinishStatus.CannotWrite, originalId: original.id, reason: CannotWriteReason.SaveFailed, errorMessage: error.message };
	}

	// Permanently, not to the trash: it only ever existed on this device.
	// The original has already been saved, so a failed or stale delete is a
	// partial resolution and must never be reported as a completed one.
	try {
		await Note.delete(conflictNoteId, {
			sourceDescription: 'finishConflictResolution',
			expectedValues: {
				updated_time: note.updated_time,
				body: note.body,
				title: note.title,
				is_locked: note.is_locked,
				is_conflict: note.is_conflict,
				conflict_original_id: note.conflict_original_id,
				parent_id: note.parent_id,
				encryption_applied: note.encryption_applied,
				deleted_time: note.deleted_time,
			},
		});
	} catch (error) {
		logger.warn('Resolved note was saved but the conflict note could not be deleted or cleaned up', conflictNoteId, error);
		let conflictNoteExists: boolean|null = null;
		try {
			conflictNoteExists = !!await Note.load(conflictNoteId);
		} catch (loadError) {
			logger.warn('Could not check whether the conflict note still exists', conflictNoteId, loadError);
		}
		return { status: FinishStatus.Partial, originalId: original.id, conflictNoteExists, errorMessage: error.message };
	}

	return { status: FinishStatus.Ok, originalId: original.id };
};
