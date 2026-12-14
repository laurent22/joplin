import { setupDatabaseAndSynchronizer, switchClient, encryptionService } from '../../testing/test-utils';
import Note from '../../models/Note';
import Folder from '../../models/Folder';
import Setting from '../../models/Setting';
import keepConflictCopy, { KeepStatus, titleForCopy } from './keepConflictCopy';
import { CannotWriteReason } from './finishConflictResolution';
import EncryptionService from '../e2ee/EncryptionService';
import NoteLockKey from '../noteLock/NoteLockKey';
import NoteLockSession from '../noteLock/NoteLockSession';
import NoteLockService from '../noteLock/NoteLockService';

const createConflict = async (title = 'Title') => {
	const folder = await Folder.save({ title: 'Notebook' });
	const original = await Note.save({ title, body: 'theirs', parent_id: folder.id });
	const conflictNote = await Note.save({ title, body: 'mine', is_conflict: 1, conflict_original_id: original.id });
	return { folder, original, conflictNote };
};

describe('keepConflictCopy', () => {

	beforeEach(async () => {
		await setupDatabaseAndSynchronizer(1);
		await switchClient(1);
		Setting.setValue('featureFlag.noteLock', false);
	});

	test.each([
		['no copy exists yet', [], 'Note (conflicted copy)'],
		['the first one is taken', ['Note (conflicted copy)'], 'Note (conflicted copy 2)'],
		['several are taken', ['Note (conflicted copy)', 'Note (conflicted copy 2)'], 'Note (conflicted copy 3)'],
		['a number was skipped', ['Note (conflicted copy)', 'Note (conflicted copy 5)'], 'Note (conflicted copy 6)'],
		['another note has copies', ['Other (conflicted copy)'], 'Note (conflicted copy)'],
	])('should name the copy when %s', (_name, taken, expected) => {
		expect(titleForCopy('Note', taken)).toBe(expected);
	});

	test('should not be confused by regular expression characters in the title', () => {
		expect(titleForCopy('A (b) [c]', ['A (b) [c] (conflicted copy)'])).toBe('A (b) [c] (conflicted copy 2)');
	});

	test('should keep the note beside the original and clear the conflict', async () => {
		const { folder, conflictNote } = await createConflict();

		const saveSpy = jest.spyOn(Note, 'save');
		const result = await keepConflictCopy(conflictNote.id);
		expect(saveSpy).toHaveBeenCalledWith(expect.objectContaining({ id: conflictNote.id }), expect.objectContaining({ useNoteLock: true }));
		saveSpy.mockRestore();
		const kept = await Note.load(conflictNote.id);

		expect(result.status).toBe(KeepStatus.Ok);
		expect(kept.title).toBe('Title (conflicted copy)');
		expect(kept.is_conflict).toBe(0);
		expect(kept.conflict_original_id).toBe('');
		expect(kept.parent_id).toBe(folder.id);
	});

	test('should keep a locked conflict encrypted after unlocking', async () => {
		Setting.setValue('featureFlag.noteLock', true);
		NoteLockService.destroyInstance();
		NoteLockSession.destroyInstance();
		NoteLockKey.destroyInstance();
		EncryptionService.instance_ = encryptionService();
		await NoteLockKey.instance().create('123456');
		await NoteLockSession.instance().unlock('123456');
		const folder = await Folder.save({ title: 'Notebook' });
		const original = await Note.save({ title: 'Title', body: 'theirs', is_locked: 1, parent_id: folder.id }, { useNoteLock: true });
		const conflictNote = await Note.save({ title: 'Title', body: 'mine', is_locked: 1, is_conflict: 1, conflict_original_id: original.id }, { useNoteLock: true });

		NoteLockSession.instance().lock();
		expect(await keepConflictCopy(conflictNote.id)).toMatchObject({ status: KeepStatus.CannotWrite, reason: CannotWriteReason.Locked });
		await NoteLockSession.instance().unlock('123456');
		expect((await keepConflictCopy(conflictNote.id)).status).toBe(KeepStatus.Ok);
		const kept = await Note.load(conflictNote.id);
		expect(kept.body).toMatch(/^JLD/);
		expect(kept.is_locked).toBe(1);
		expect(kept.is_conflict).toBe(0);
		expect((await Note.load(conflictNote.id, { useNoteLock: true })).body).toBe('mine');
	});

	test('should preserve a conflict note changed after the last read but before the update', async () => {
		const { conflictNote } = await createConflict();
		const db = Note.db();
		const selectOne = db.selectOne.bind(db);
		let changed = false;
		const selectSpy = jest.spyOn(db, 'selectOne').mockImplementation(async (sql, params) => {
			if (!changed && sql.startsWith('UPDATE `notes`') && sql.includes('RETURNING id')) {
				changed = true;
				await db.exec('UPDATE notes SET body = ? WHERE id = ?', ['concurrent edit', conflictNote.id]);
			}
			return selectOne(sql, params);
		});
		let result;
		try {
			result = await keepConflictCopy(conflictNote.id);
		} finally {
			selectSpy.mockRestore();
		}
		expect(changed).toBe(true);
		expect(result.status).toBe(KeepStatus.Unavailable);
		const preserved = await Note.load(conflictNote.id);
		expect(preserved.body).toBe('concurrent edit');
		expect(preserved.is_conflict).toBe(1);
	});

	test('should leave the original untouched', async () => {
		const { original, conflictNote } = await createConflict();

		await keepConflictCopy(conflictNote.id);
		const after = await Note.load(original.id);

		expect(after.body).toBe('theirs');
		expect(after.title).toBe('Title');
	});

	test('should number a second copy of the same note', async () => {
		const { conflictNote } = await createConflict();
		await keepConflictCopy(conflictNote.id);

		const { conflictNote: second } = await createConflict();
		const result = await keepConflictCopy(second.id);

		expect(result.title).toBe('Title (conflicted copy 2)');
	});

	test('should not reuse the title of a copy in the trash', async () => {
		const { conflictNote } = await createConflict();
		await keepConflictCopy(conflictNote.id);
		await Note.delete(conflictNote.id, { toTrash: true });

		const { conflictNote: second } = await createConflict();
		const result = await keepConflictCopy(second.id);

		expect(result.title).toBe('Title (conflicted copy 2)');
	});

	test('should not reuse a number when the title contains LIKE wildcards', async () => {
		// % and _ are wildcards, so the search has to treat them as ordinary characters
		const { conflictNote } = await createConflict('100% a_b');
		await Note.save({ title: '100% a_b (conflicted copy)' });

		const result = await keepConflictCopy(conflictNote.id);

		expect(result.title).toBe('100% a_b (conflicted copy 2)');
	});

	test('should report a note that is not a conflict', async () => {
		const note = await Note.save({ title: 'Plain' });
		expect((await keepConflictCopy(note.id)).status).toBe(KeepStatus.Unavailable);
	});

	test.each([
		['the original', false],
		['its notebook', true],
	])('should not keep the note when %s is in the trash', async (_name, trashFolder) => {
		const { folder, original, conflictNote } = await createConflict();
		if (trashFolder) {
			await Folder.delete(folder.id, { toTrash: true });
		} else {
			await Note.delete(original.id, { toTrash: true });
		}

		const result = await keepConflictCopy(conflictNote.id);

		expect(result.status).toBe(KeepStatus.CannotWrite);
		expect(result.reason).toBe(CannotWriteReason.Trashed);
		expect((await Note.load(conflictNote.id)).is_conflict).toBe(1);
	});

	test('should report a conflict whose original is gone', async () => {
		const { original, conflictNote } = await createConflict();
		await Note.delete(original.id, { toTrash: false });

		expect((await keepConflictCopy(conflictNote.id)).status).toBe(KeepStatus.Unavailable);
	});

});
