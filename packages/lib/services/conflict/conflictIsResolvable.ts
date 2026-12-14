import { NoteEntity } from '../database/types';
import { MarkupLanguage } from '@joplin/renderer';
import Note from '../../models/Note';
import BaseItem from '../../models/BaseItem';
import Setting from '../../models/Setting';
import ItemChange from '../../models/ItemChange';
import { ModelType } from '../../BaseModel';
import { itemIsReadOnlySync } from '../../models/utils/readOnly';
import isConflictResolutionEnabled from './isConflictResolutionEnabled';
import isNoteLockEnabled from '../noteLock/isNoteLockEnabled';
import NoteLockKey, { DecryptedNoteLockKey } from '../noteLock/NoteLockKey';
import NoteLockSession from '../noteLock/NoteLockSession';
import NoteLockNote, { NoteLockNoteEntity } from '../noteLock/NoteLockNote';
import { isValidNoteLockHeader } from '../e2ee/EncryptionService';

const isMarkdown = (note: NoteEntity) => {
	return !note.markup_language || note.markup_language === MarkupLanguage.Markdown;
};

const isReadOnlyShare = (note: NoteEntity) => {
	const shareCache = BaseItem.syncShareCache;
	// itemIsReadOnlySync throws without a share state
	if (!shareCache) return false;

	return itemIsReadOnlySync(
		ModelType.Note,
		ItemChange.SOURCE_UNSPECIFIED,
		{ id: note.id, share_id: note.share_id, deleted_time: note.deleted_time },
		Setting.value('sync.userId'),
		shareCache,
		// The trash is checked separately, so only share permission matters
		true,
	);
};

export const conflictNoteIsResolvable = (note: NoteEntity|null|undefined, original: NoteEntity|null = null) => {
	// A folder conflict marks the note without linking an original
	if (!note || !note.is_conflict || !note.conflict_original_id) return false;
	if (!isConflictResolutionEnabled()) return false;
	if (note.encryption_applied || original?.encryption_applied) return false;
	if (note.is_locked || original?.is_locked) {
		if (!isNoteLockEnabled() || !NoteLockKey.instance().load()) return false;
		if (original && (!note.is_locked || !original.is_locked)) return false;
	}
	if (!isMarkdown(note)) return false;
	return true;
};

// A conflict can only be compared when both stored bodies are note lock ciphers
// encrypted with the current profile key. The early UI check cannot do this:
// note list entries do not include their bodies.
export const decryptLockedConflict = async (note: NoteEntity, original: NoteEntity): Promise<{ note: NoteLockNoteEntity; original: NoteLockNoteEntity; key: DecryptedNoteLockKey }|null> => {
	if (!isNoteLockEnabled() || !NoteLockKey.instance().load() || !note.is_locked || !original.is_locked) return null;
	if (!isValidNoteLockHeader(note.body) || !isValidNoteLockHeader(original.body)) return null;
	const session = NoteLockSession.instance();
	if (!session.isUnlocked()) return null;
	try {
		const key = session.decryptedKey();
		const [decryptedNote, decryptedOriginal] = await Promise.all([
			NoteLockNote.decryptBody(note, key),
			NoteLockNote.decryptBody(original, key),
		]);
		if (!session.isUnlocked() || session.decryptedKey().id !== key.id) return null;
		return { note: decryptedNote, original: decryptedOriginal, key };
	} catch {
		return null;
	}
};

export default async (note: NoteEntity|null|undefined): Promise<{ resolvable: boolean; original: NoteEntity|null; note: NoteEntity|null }> => {
	if (!conflictNoteIsResolvable(note)) return { resolvable: false, original: null, note: null };

	const original = await Note.load(note.conflict_original_id);
	if (!original) return { resolvable: false, original: null, note: null };

	if (!conflictNoteIsResolvable(note, original)) return { resolvable: false, original, note: null };
	if (!isMarkdown(original)) return { resolvable: false, original, note: null };
	if (original.deleted_time) return { resolvable: false, original, note: null };
	if (isReadOnlyShare(original)) return { resolvable: false, original, note: null };
	if (note.is_locked) {
		const decrypted = await decryptLockedConflict(note, original);
		if (!decrypted) return { resolvable: false, original, note: null };
		return { resolvable: true, original: decrypted.original, note: decrypted.note };
	}

	return { resolvable: true, original, note };
};
