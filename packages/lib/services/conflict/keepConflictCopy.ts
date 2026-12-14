import Note from '../../models/Note';
import Folder from '../../models/Folder';
import Logger from '@joplin/utils/Logger';
import { CannotWriteReason } from './finishConflictResolution';
import isNoteLockEnabled from '../noteLock/isNoteLockEnabled';
import NoteLockKey, { DecryptedNoteLockKey } from '../noteLock/NoteLockKey';
import NoteLockSession from '../noteLock/NoteLockSession';
import { isValidNoteLockHeader } from '../e2ee/EncryptionService';
import { NoteLockNoteEntity } from '../noteLock/NoteLockNote';
import { StaleSaveError } from '../../BaseModel';

const logger = Logger.create('keepConflictCopy');

export enum KeepStatus {
	Ok = 'ok',
	Unavailable = 'unavailable',
	CannotWrite = 'cannotWrite',
}

export interface KeepResult {
	status: KeepStatus;
	noteId: string;
	title?: string;
	reason?: CannotWriteReason;
	errorMessage?: string;
}

const suffix = 'conflicted copy';

// Escape % and _ so they don't affect the search
const escapeForLike = (text: string) => text.replace(/[\\%_]/g, match => `\\${match}`);

// Uses "Title (conflicted copy)", then "Title (conflicted copy 2)", etc.
// The highest number is used, so titles are never reused
export const titleForCopy = (originalTitle: string, taken: string[]) => {
	const first = `${originalTitle} (${suffix})`;
	if (!taken.includes(first)) return first;

	// Compared as plain strings, so a title containing regex characters is safe
	const prefix = `${originalTitle} (${suffix} `;
	let highest = 1;
	for (const title of taken) {
		if (!title.startsWith(prefix) || !title.endsWith(')')) continue;
		const number = Number(title.slice(prefix.length, -1));
		if (Number.isInteger(number)) highest = Math.max(highest, number);
	}

	return `${originalTitle} (${suffix} ${highest + 1})`;
};

// Keeps the conflict note without changing the original
export default async (conflictNoteId: string): Promise<KeepResult> => {
	const note = await Note.load(conflictNoteId);
	if (!note || !note.is_conflict || !note.conflict_original_id) {
		return { status: KeepStatus.Unavailable, noteId: '' };
	}

	const original = await Note.load(note.conflict_original_id);
	if (!original) return { status: KeepStatus.Unavailable, noteId: '' };

	const folder = await Folder.load(original.parent_id);
	if (!folder) return { status: KeepStatus.Unavailable, noteId: '' };
	if (original.deleted_time || folder.deleted_time) {
		return { status: KeepStatus.CannotWrite, noteId: conflictNoteId, reason: CannotWriteReason.Trashed };
	}
	if (note.encryption_applied) {
		return { status: KeepStatus.CannotWrite, noteId: conflictNoteId, reason: CannotWriteReason.Encrypted };
	}
	if (note.is_locked && (!isNoteLockEnabled() || !NoteLockKey.instance().load() || !isValidNoteLockHeader(note.body) || !NoteLockSession.instance().isUnlocked())) {
		return { status: KeepStatus.CannotWrite, noteId: conflictNoteId, reason: CannotWriteReason.Locked };
	}

	const baseTitle = note.title ?? '';
	const taken = await Note.titlesLike(`${escapeForLike(baseTitle)} (${suffix}%`);
	const title = titleForCopy(baseTitle, taken);

	let gatedNote: NoteLockNoteEntity;
	let noteLockKey: DecryptedNoteLockKey|null = null;
	try {
		noteLockKey = note.is_locked ? NoteLockSession.instance().decryptedKey() : null;
		gatedNote = await Note.load(note.id, { useNoteLock: true, noteLockKey });
		if (!gatedNote || !!gatedNote.is_locked !== !!note.is_locked) {
			return { status: KeepStatus.CannotWrite, noteId: conflictNoteId, reason: CannotWriteReason.Locked };
		}
		if (noteLockKey && (!NoteLockSession.instance().isUnlocked() || NoteLockSession.instance().decryptedKey().id !== noteLockKey.id)) {
			return { status: KeepStatus.CannotWrite, noteId: conflictNoteId, reason: CannotWriteReason.Locked };
		}
	} catch (error) {
		logger.warn('Could not load the conflict note through the note lock gate', conflictNoteId, error);
		return { status: KeepStatus.CannotWrite, noteId: conflictNoteId, reason: note.is_locked ? CannotWriteReason.Locked : CannotWriteReason.SaveFailed, errorMessage: error.message };
	}

	try {
		const currentNote = await Note.load(note.id);
		if (!currentNote || currentNote.updated_time !== gatedNote.updated_time || currentNote.body !== note.body
			|| currentNote.is_locked !== note.is_locked || !currentNote.is_conflict || currentNote.conflict_original_id !== note.conflict_original_id) {
			return { status: KeepStatus.Unavailable, noteId: conflictNoteId };
		}
		await Note.save({
			id: note.id,
			title,
			parent_id: original.parent_id,
			is_conflict: 0,
			conflict_original_id: '',
			body: gatedNote.body,
			is_locked: gatedNote.is_locked,
			isDecrypted: gatedNote.isDecrypted,
		} as NoteLockNoteEntity, {
			useNoteLock: true,
			noteLockKey,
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
		if (error instanceof StaleSaveError) return { status: KeepStatus.Unavailable, noteId: conflictNoteId };
		logger.warn('Could not keep the conflict note', conflictNoteId, error);
		return { status: KeepStatus.CannotWrite, noteId: conflictNoteId, reason: CannotWriteReason.SaveFailed, errorMessage: error.message };
	}

	return { status: KeepStatus.Ok, noteId: note.id, title };
};
