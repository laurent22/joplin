import Setting from '../../models/Setting';
import Note from '../../models/Note';
import uuid from '../../uuid';
import { afterAllCleanUp, db, encryptionService, fileApi, revisionService, setupDatabaseAndSynchronizer, synchronizerStart, switchClient, withLogLevel } from '../../testing/test-utils';
import Revision from '../../models/Revision';
import BaseModel from '../../BaseModel';
import EncryptionService, { EncryptionMethod } from '../e2ee/EncryptionService';
import { MasterKeyEntity } from '../e2ee/types';
import { localSyncInfo, noteLockKeyConflict } from '../synchronizer/syncInfoUtils';
import NoteLockKey, { DecryptedNoteLockKey } from './NoteLockKey';
import NoteLockNote from './NoteLockNote';
import NoteLockService from './NoteLockService';
import NoteLockSession from './NoteLockSession';
import { confirmAndSkipNoteLockKeyMigration, finishNoteLockKeyMigration, migrateLockedNotes, notMigratedMessage, parkedNoteLockKeyInUse, reencryptLockedNotes, startNoteLockKeyMigration, startNoteLockReencrypt, withBackupExportRunning, withBackupImportRunning } from './NoteLockKeyMigration';
import eventManager, { EventName, NoteLockSessionChangeEvent } from '../../eventManager';
import shim from '../../shim';
import { LogLevel } from '@joplin/utils/Logger';
import { ExportModuleOutputFormat } from '../interop/types';

const localPassword = '111111';
const targetPassword = '222222';
const targetSyncMigrationId = '0123456789abcdef0123456789abcdef';

const generateKey = async (password: string): Promise<MasterKeyEntity> => ({ ...await encryptionService().generateMasterKey(password), id: uuid.create() });

const decryptKey = async (key: MasterKeyEntity, password: string): Promise<DecryptedNoteLockKey> => ({ id: key.id, plainText: await encryptionService().decryptMasterKeyContent(key, password) });

// Encrypts outside the session so the fixture can use a key the session would refuse.
const noteLockedWith = async (key: DecryptedNoteLockKey, body: string) => {
	const cipherText = await encryptionService().encryptString(body, { masterKeyId: key.id, decryptedMasterKey: key.plainText, isNoteLock: true });
	return Note.save({ title: body, body: cipherText, is_locked: 1 });
};

const bodyDecryptedWith = async (noteId: string, key: DecryptedNoteLockKey) => (await NoteLockNote.decryptBody(await Note.load(noteId), key)).body;

const storedBodies = async () => (await Note.all({ fields: ['id', 'body'] })).map(n => n.body).sort();

// Notes saved meanwhile use an older encryption method, as they would have before a newer one was released.
const withOlderMethod = async <T>(callback: ()=> Promise<T>) => {
	EncryptionService.instance().defaultEncryptionMethod_ = EncryptionMethod.SJCL1a;
	try {
		return await callback();
	} finally {
		EncryptionService.instance().defaultEncryptionMethod_ = EncryptionMethod.StringV1;
	}
};

const methodOf = async (cipherText: string) => (await EncryptionService.instance().decodeHeaderString(cipherText, true)).encryptionMethod;

describe('NoteLockKeyMigration', () => {

	let targetKey: MasterKeyEntity;
	let decryptedTargetKey: DecryptedNoteLockKey;
	let decryptedLocalKey: DecryptedNoteLockKey;

	beforeEach(async () => {
		await setupDatabaseAndSynchronizer(1);
		await switchClient(1);
		NoteLockService.destroyInstance();
		NoteLockSession.destroyInstance();
		NoteLockKey.destroyInstance();
		EncryptionService.instance_ = encryptionService();
		Setting.setValue('featureFlag.noteLock', true);
		Setting.setValue('noteLock.parkedKeyUsed', false);

		await NoteLockKey.instance().create(localPassword);
		await NoteLockSession.instance().unlock(localPassword);
		decryptedLocalKey = await NoteLockKey.instance().decrypt(localPassword);
		targetKey = await generateKey(targetPassword);
		decryptedTargetKey = await decryptKey(targetKey, targetPassword);
		Setting.setValue('noteLock.conflictNoteLockKey', { noteLockKey: { ...targetKey, syncMigrationId: targetSyncMigrationId } });
	});

	afterAll(async () => {
		await afterAllCleanUp();
	});

	it('should re-encrypt the notes locked with the local key and report the rest', async () => {
		const note1 = await Note.save({ title: 'one', body: 'one', is_locked: 1 }, { useNoteLock: true });
		const note2 = await Note.save({ title: 'two', body: 'two', is_locked: 1 }, { useNoteLock: true });
		const staleKey = await generateKey('333333');
		const staleNote = await noteLockedWith(await decryptKey(staleKey, '333333'), 'stale');
		const corruptCipherText = (await Note.load(note1.id)).body;
		const corruptNote = await Note.save({ title: 'corrupt', body: `${corruptCipherText.slice(0, -8)}xxxxxxxx`, is_locked: 1 });
		await Note.save({ title: 'plain', body: 'plain' });
		const localKeyBefore = NoteLockKey.instance().load();

		const result = await withLogLevel(LogLevel.Error, () => migrateLockedNotes(localPassword, targetPassword));

		expect(result).toEqual({ migrated: 2, skipped: 1, failed: 1, awaitingDecryption: 0, failedRevisions: 0 });
		expect(await bodyDecryptedWith(note1.id, decryptedTargetKey)).toBe('one');
		expect(await bodyDecryptedWith(note2.id, decryptedTargetKey)).toBe('two');
		expect((await Note.load(staleNote.id)).body).toBe(staleNote.body);
		expect((await Note.load(corruptNote.id)).body).toBe(corruptNote.body);
		expect((await Note.load(note1.id)).is_locked).toBe(1);
		// Nothing is adopted until the user finishes, so an interrupted migration loses no key.
		expect(NoteLockKey.instance().load()).toEqual(localKeyBefore);
		expect(noteLockKeyConflict()).toEqual({ noteLockKey: { ...targetKey, syncMigrationId: targetSyncMigrationId } });
	});

	it('should re-encrypt the history of locked notes and keep the migration open while some of it fails', async () => {
		const note = await Note.save({ title: 'one', body: 'one', is_locked: 1 }, { useNoteLock: true });
		const revision = await revisionService().createNoteRevision_(await Note.load(note.id), null, true);
		const cipherText = Revision.applyTextPatch('', revision.body_diff);
		await Revision.save({ ...revision, id: undefined, item_updated_time: revision.item_updated_time + 1, body_diff: Revision.createTextPatch('', `${cipherText.slice(0, -8)}xxxxxxxx`) });
		const dispatch = jest.fn();

		await withLogLevel(LogLevel.Error, () => startNoteLockKeyMigration(localPassword, targetPassword, dispatch, jest.fn(), false));

		const status = dispatch.mock.calls[dispatch.mock.calls.length - 1][0].value;
		expect(status).toEqual({ running: false, failed: 0, skipped: 0, awaitingDecryption: 0, failedRevisions: 1, reencrypt: false });
		expect(notMigratedMessage(status)).toBe('1 note history version of a locked note could not be migrated.');
		expect(noteLockKeyConflict()).not.toBeNull();
		const migratedRevision = await Revision.load(revision.id);
		expect(migratedRevision.updated_time).toBe(revision.updated_time + 1);
		const migratedDiff = migratedRevision.body_diff;
		expect(await NoteLockService.withDecryptedKey(scoped => scoped.decryptString(Revision.applyTextPatch('', migratedDiff)), decryptedTargetKey)).toBe('one');

		// A retry leaves the history already under the target key alone.
		expect(await withLogLevel(LogLevel.Error, () => migrateLockedNotes(localPassword, targetPassword))).toMatchObject({ failedRevisions: 1 });
		expect((await Revision.load(revision.id)).body_diff).toBe(migratedDiff);
	});

	it('should skip history removed by the revision service while the migration runs', async () => {
		const note = await Note.save({ title: 'one', body: 'one', is_locked: 1 }, { useNoteLock: true });
		const revision = await revisionService().createNoteRevision_(await Note.load(note.id), null, true);
		const spy = jest.spyOn(Revision, 'lockedRevisionIds').mockResolvedValue(['removed-revision-id', revision.id]);
		try {
			expect(await migrateLockedNotes(localPassword, targetPassword)).toMatchObject({ migrated: 1, failedRevisions: 0 });
		} finally {
			spy.mockRestore();
		}
	});

	it('should count history under another key as skipped, like notes', async () => {
		const staleKey = await decryptKey(await generateKey('333333'), '333333');
		const staleNote = await noteLockedWith(staleKey, 'stale');
		await revisionService().createNoteRevision_(await Note.load(staleNote.id), null, true);

		expect(await migrateLockedNotes(localPassword, targetPassword)).toMatchObject({ skipped: 2, failedRevisions: 0 });
	});

	it('should count history still encrypted by sync as waiting, not failed', async () => {
		const note = await Note.save({ title: 'one', body: 'one', is_locked: 1 }, { useNoteLock: true });
		const revision = await revisionService().createNoteRevision_(await Note.load(note.id), null, true);
		await db().exec('UPDATE revisions SET encryption_applied = 1 WHERE id = ?', [revision.id]);

		expect(await migrateLockedNotes(localPassword, targetPassword)).toMatchObject({ awaitingDecryption: 1, failedRevisions: 0 });
	});

	it('should save the parked key flag before the first item is re-encrypted', async () => {
		await Note.save({ title: 'one', body: 'one', is_locked: 1 }, { useNoteLock: true });
		const save = Note.save.bind(Note);
		let flagOnDisk = null;
		const spy = jest.spyOn(Note, 'save').mockImplementation(async (note, options) => {
			if (options?.noteLockKey) flagOnDisk = (await db().selectOne('SELECT value FROM settings WHERE key = ?', ['noteLock.parkedKeyUsed']))?.value;
			return save(note, options);
		});
		try {
			await migrateLockedNotes(localPassword, targetPassword);
		} finally {
			spy.mockRestore();
		}
		expect(flagOnDisk).toBe('1');
	});

	it('should try saving the parked key flag again before the next item when saving it failed', async () => {
		await Note.save({ title: 'one', body: 'one', is_locked: 1 }, { useNoteLock: true });
		await Note.save({ title: 'two', body: 'two', is_locked: 1 }, { useNoteLock: true });
		const saveAll = jest.spyOn(Setting, 'saveAll').mockRejectedValueOnce(new Error('disk full'));
		try {
			expect(await withLogLevel(LogLevel.Error, () => migrateLockedNotes(localPassword, targetPassword))).toMatchObject({ migrated: 1, failed: 1 });
			expect(saveAll).toHaveBeenCalledTimes(2);
		} finally {
			saveAll.mockRestore();
		}
		expect((await db().selectOne('SELECT value FROM settings WHERE key = ?', ['noteLock.parkedKeyUsed']))?.value).toBe('1');
	});

	it('should treat the parked key as in use only once a migration moves something to it, until it is adopted', async () => {
		await Note.save({ title: 'one', body: 'one', is_locked: 1 }, { useNoteLock: true });
		expect(parkedNoteLockKeyInUse()).toBe(false);

		await migrateLockedNotes(localPassword, targetPassword);
		expect(parkedNoteLockKeyInUse()).toBe(true);

		finishNoteLockKeyMigration();
		expect(parkedNoteLockKeyInUse()).toBe(false);
		expect(Setting.value('noteLock.parkedKeyUsed')).toBe(false);
	});

	it('should treat the parked key as in use when only note history uses it', async () => {
		const note = await Note.save({ title: 'one', body: 'one', is_locked: 1 }, { useNoteLock: true });
		await revisionService().createNoteRevision_(await Note.load(note.id), null, true);
		await migrateLockedNotes(localPassword, targetPassword);
		await db().exec('DELETE FROM notes WHERE id = ?', [note.id]);

		expect(parkedNoteLockKeyInUse()).toBe(true);
	});

	it('should leave notes already under the target key alone on retry', async () => {
		await Note.save({ title: 'one', body: 'one', is_locked: 1 }, { useNoteLock: true });
		const staleKey = await generateKey('333333');
		await noteLockedWith(await decryptKey(staleKey, '333333'), 'stale');
		await migrateLockedNotes(localPassword, targetPassword);
		const bodiesAfterFirstRun = await storedBodies();

		expect(await migrateLockedNotes(localPassword, targetPassword)).toEqual({ migrated: 0, skipped: 1, failed: 0, awaitingDecryption: 0, failedRevisions: 0 });
		expect(await storedBodies()).toEqual(bodiesAfterFirstRun);
	});

	test.each([
		['local', 'wrong', targetPassword],
		['target', localPassword, 'wrong'],
	])('should not touch any note when the %s password is wrong', async (_which, local, target) => {
		await Note.save({ title: 'one', body: 'one', is_locked: 1 }, { useNoteLock: true });
		const bodiesBefore = await storedBodies();

		await expect(migrateLockedNotes(local, target)).rejects.toThrow();
		expect(await storedBodies()).toEqual(bodiesBefore);
	});

	it('should fail closed when note lock is disabled', async () => {
		await Note.save({ title: 'one', body: 'one', is_locked: 1 }, { useNoteLock: true });
		const bodiesBefore = await storedBodies();
		Setting.setValue('featureFlag.noteLock', false);

		await expect(migrateLockedNotes(localPassword, targetPassword)).rejects.toThrow('not enabled');
		expect(await storedBodies()).toEqual(bodiesBefore);
	});

	it('should adopt the target key and lineage, clear the flags and lock the session on finish', async () => {
		Setting.setValue('noteLock.passwordReset', true);
		expect(NoteLockSession.instance().isUnlocked()).toBe(true);
		const events: NoteLockSessionChangeEvent[] = [];
		const listener = (event: NoteLockSessionChangeEvent) => events.push(event);
		eventManager.on(EventName.NoteLockSessionChange, listener);

		try {
			finishNoteLockKeyMigration();

			// The lock is announced right away rather than on the next session check, so the UI follows.
			expect(events).toEqual([{ unlocked: false }]);
			expect(NoteLockKey.instance().load()).toEqual({ ...targetKey, syncMigrationId: targetSyncMigrationId });
			expect(localSyncInfo().noteLockKey.syncMigrationId).toBe(targetSyncMigrationId);
			expect(noteLockKeyConflict()).toBeNull();
			expect(Setting.value('noteLock.passwordReset')).toBe(false);
			await NoteLockSession.instance().unlock(targetPassword);
			expect(NoteLockSession.instance().isUnlocked()).toBe(true);
		} finally {
			eventManager.off(EventName.NoteLockSessionChange, listener);
		}
	});

	test.each([
		['Yes', 0, true],
		['No', 1, false],
	])('should skip the migration only when Yes is chosen in the warning (answer: %s)', async (_answer, response, skipped) => {
		const showMessageBox = jest.spyOn(shim, 'showMessageBox').mockResolvedValue(response);
		const dispatch = jest.fn();

		expect(await confirmAndSkipNoteLockKeyMigration(dispatch)).toBe(skipped);

		expect(showMessageBox.mock.calls[0][0]).toContain('JEX backup');
		expect(showMessageBox.mock.calls[0][1].buttons).toEqual(['Yes', 'No']);
		expect(NoteLockKey.instance().load().id).toBe(skipped ? targetKey.id : decryptedLocalKey.id);
		expect(dispatch).toHaveBeenCalledTimes(skipped ? 1 : 0);
		showMessageBox.mockRestore();
	});

	it('should report a background run that starts once the passwords are accepted', async () => {
		const note = await Note.save({ title: 'one', body: 'one', is_locked: 1 }, { useNoteLock: true });
		const dispatch = jest.fn();
		const onStarted = jest.fn();

		await expect(startNoteLockKeyMigration(localPassword, 'wrong', dispatch, onStarted, false)).rejects.toThrow();
		expect(onStarted).not.toHaveBeenCalled();
		expect(dispatch).not.toHaveBeenCalled();

		const corruptNote = await Note.save({ title: 'corrupt', body: `${(await Note.load(note.id)).body.slice(0, -8)}xxxxxxxx`, is_locked: 1 });
		await withLogLevel(LogLevel.Error, () => startNoteLockKeyMigration(localPassword, targetPassword, dispatch, onStarted, false));
		expect(onStarted).toHaveBeenCalledTimes(1);
		expect(dispatch.mock.calls).toEqual([
			[{ type: 'NOTE_LOCK_MIGRATION_STATUS_SET', value: { running: true, failed: 0, skipped: 0, awaitingDecryption: 0, failedRevisions: 0, reencrypt: false } }],
			[{ type: 'NOTE_LOCK_MIGRATION_STATUS_SET', value: { running: false, failed: 1, skipped: 0, awaitingDecryption: 0, failedRevisions: 0, reencrypt: false } }],
		]);
		expect(noteLockKeyConflict()).not.toBeNull();

		await Note.delete(corruptNote.id);
		dispatch.mockClear();
		await startNoteLockKeyMigration(localPassword, targetPassword, dispatch, onStarted, false);
		expect(dispatch).toHaveBeenLastCalledWith({ type: 'NOTE_LOCK_MIGRATION_STATUS_SET', value: { running: false, failed: 0, skipped: 0, awaitingDecryption: 0, failedRevisions: 0, reencrypt: false } });
		expect(NoteLockKey.instance().load()).toEqual({ ...targetKey, syncMigrationId: targetSyncMigrationId });
		expect(await bodyDecryptedWith(note.id, decryptedTargetKey)).toBe('one');
	});

	it('should not start while a bulk note lock change or a backup export or import is running', async () => {
		const note = await Note.save({ title: 'one', body: 'one', is_locked: 1 }, { useNoteLock: true });
		const bodyBefore = (await Note.load(note.id)).body;
		const dispatch = jest.fn();

		await expect(startNoteLockKeyMigration(localPassword, targetPassword, dispatch, jest.fn(), true)).rejects.toThrow('Please wait until the current note lock change has finished.');
		// Checked where the run starts, after the passwords, so a wrong password is still reported first.
		await expect(startNoteLockKeyMigration(localPassword, 'wrong', dispatch, jest.fn(), true)).rejects.not.toThrow('Please wait until the current note lock change has finished.');
		await expect(startNoteLockKeyMigration(localPassword, targetPassword, dispatch, jest.fn(), false, true)).rejects.toThrow('Please wait until the current export has finished.');
		// A backup that starts while the passwords are checked is caught at the start of the run itself.
		await withBackupExportRunning(ExportModuleOutputFormat.Jex, async () => {
			await expect(startNoteLockKeyMigration(localPassword, targetPassword, dispatch, jest.fn(), false, false)).rejects.toThrow('Please wait until the current export has finished.');
		});
		await withBackupImportRunning(ExportModuleOutputFormat.Raw, async () => {
			await expect(startNoteLockKeyMigration(localPassword, targetPassword, dispatch, jest.fn(), false, false)).rejects.toThrow('Please wait until the current import has finished.');
		});
		expect(dispatch).not.toHaveBeenCalled();
		expect((await Note.load(note.id)).body).toBe(bodyBefore);
	});

	it('should cancel a run with a popup when the feature flag is turned off during it', async () => {
		await Note.save({ title: 'one', body: 'one', is_locked: 1 }, { useNoteLock: true });
		const dispatch = jest.fn();
		const showErrorDialog = jest.spyOn(shim, 'showErrorDialog').mockResolvedValue();
		const save = Note.save.bind(Note);
		const saveSpy = jest.spyOn(Note, 'save').mockImplementation((o, options) => {
			Setting.setValue('featureFlag.noteLock', false);
			return save(o, options);
		});

		try {
			await withLogLevel(LogLevel.Error, () => startNoteLockKeyMigration(localPassword, targetPassword, dispatch, jest.fn(), false));

			expect(dispatch).toHaveBeenLastCalledWith({ type: 'NOTE_LOCK_MIGRATION_STATUS_SET', value: null });
			expect(showErrorDialog).toHaveBeenCalledWith('The migration of your locked notes was cancelled because the note lock feature was turned off.');
			expect(noteLockKeyConflict()).not.toBeNull();
		} finally {
			saveSpy.mockRestore();
			showErrorDialog.mockRestore();
		}
	});

	it('should keep locked notes closed and refuse a password reset only while a run goes', async () => {
		await Note.save({ title: 'one', body: 'one', is_locked: 1 }, { useNoteLock: true });
		let unlockDuringRun: Promise<Error> = null;
		let resetDuringRun: Promise<Error> = null;
		await migrateLockedNotes(localPassword, targetPassword, () => {
			expect(NoteLockSession.instance().isUnlocked()).toBe(false);
			unlockDuringRun = NoteLockSession.instance().unlock(localPassword).then((): Error => null, (error: Error) => error);
			resetDuringRun = NoteLockSession.instance().reset('333333').then((): Error => null, (error: Error) => error);
		});

		expect((await unlockDuringRun)?.message).toContain('while a migration is in progress');
		expect((await resetDuringRun)?.message).toContain('cannot be reset while a migration is in progress');
		await NoteLockSession.instance().unlock(localPassword);
		expect(NoteLockSession.instance().isUnlocked()).toBe(true);
	});

	it('should refuse to migrate or finish without a parked key', async () => {
		Setting.setValue('noteLock.conflictNoteLockKey', {});

		await expect(migrateLockedNotes(localPassword, targetPassword)).rejects.toThrow('No note lock key conflict');
		expect(() => finishNoteLockKeyMigration()).toThrow('No note lock key conflict');
		expect(NoteLockKey.instance().load().id).toBe(decryptedLocalKey.id);
	});
	it('should keep the date a note was last changed by the user', async () => {
		const note = await Note.save({ title: 'one', body: 'one', is_locked: 1 }, { useNoteLock: true });
		await db().exec('UPDATE notes SET user_updated_time = 1000, updated_time = 1000 WHERE id = ?', [note.id]);

		expect(await migrateLockedNotes(localPassword, targetPassword)).toEqual({ migrated: 1, skipped: 0, failed: 0, awaitingDecryption: 0, failedRevisions: 0 });

		const migrated = await Note.load(note.id);
		expect(migrated.user_updated_time).toBe(1000);
		// Still moves, so the re-encrypted note is synced.
		expect(migrated.updated_time).toBeGreaterThan(1000);
	});

	it('should leave a note still waiting for sync decryption for a retry and not finish the migration', async () => {
		const waiting = await Note.save({ title: 'waiting', body: 'waiting', is_locked: 1 }, { useNoteLock: true });
		// What sync leaves until the decryption worker has run: is_locked stays readable, the body is not there yet.
		await db().exec('UPDATE notes SET encryption_applied = 1, body = \'\' WHERE id = ?', [waiting.id]);
		const dispatch = jest.fn();

		await startNoteLockKeyMigration(localPassword, targetPassword, dispatch, jest.fn(), false);

		const status = { running: false, failed: 0, skipped: 0, awaitingDecryption: 1, failedRevisions: 0, reencrypt: false };
		expect(dispatch).toHaveBeenLastCalledWith({ type: 'NOTE_LOCK_MIGRATION_STATUS_SET', value: status });
		expect(noteLockKeyConflict()).not.toBeNull();
		expect(notMigratedMessage(status)).toBe('1 locked item is still waiting to be decrypted and was not migrated yet.');
	});

	it('should re-encrypt only the notes and history still on an older encryption method', async () => {
		Setting.setValue('noteLock.conflictNoteLockKey', {});
		const { oldNote, revision } = await withOlderMethod(async () => {
			const oldNote = await Note.save({ title: 'old', body: 'old', is_locked: 1 }, { useNoteLock: true });
			return { oldNote, revision: await revisionService().createNoteRevision_(await Note.load(oldNote.id), null, true) };
		});
		const currentNote = await Note.save({ title: 'current', body: 'current', is_locked: 1 }, { useNoteLock: true });
		const currentBody = (await Note.load(currentNote.id)).body;
		await noteLockedWith(await decryptKey(await generateKey('333333'), '333333'), 'stale');
		const dispatch = jest.fn();

		await startNoteLockReencrypt(localPassword, dispatch, jest.fn(), false);

		expect(dispatch).toHaveBeenLastCalledWith({ type: 'NOTE_LOCK_MIGRATION_STATUS_SET', value: { running: false, failed: 0, skipped: 1, awaitingDecryption: 0, failedRevisions: 0, reencrypt: true } });
		expect(await methodOf((await Note.load(oldNote.id)).body)).toBe(EncryptionMethod.StringV1);
		expect(await bodyDecryptedWith(oldNote.id, decryptedLocalKey)).toBe('old');
		const revisionBody = Revision.applyTextPatch('', (await Revision.load(revision.id)).body_diff);
		expect(await methodOf(revisionBody)).toBe(EncryptionMethod.StringV1);
		expect(await NoteLockService.withDecryptedKey(scoped => scoped.decryptString(revisionBody), decryptedLocalKey)).toBe('old');
		expect((await Note.load(currentNote.id)).body).toBe(currentBody);
		expect(NoteLockKey.instance().load().id).toBe(decryptedLocalKey.id);
		expect(Setting.value('noteLock.parkedKeyUsed')).toBe(false);
	});

	it('should not let the note history bring back the older encryption method after a re-encryption', async () => {
		Setting.setValue('noteLock.conflictNoteLockKey', {});
		const note = await withOlderMethod(() => Note.save({ title: 'old', body: 'old', is_locked: 1 }, { useNoteLock: true }));
		// Old enough for the history to keep a copy of the note as it was before its next change.
		await db().exec('UPDATE notes SET updated_time = 1000, user_updated_time = 1000 WHERE id = ?', [note.id]);
		await revisionService().collectRevisions();

		await reencryptLockedNotes(localPassword);
		await revisionService().collectRevisions();

		const revisions = await Revision.allByType(BaseModel.TYPE_NOTE, note.id);
		expect(revisions.length).toBe(1);
		expect(await methodOf(Revision.applyTextPatch('', revisions[0].body_diff))).toBe(EncryptionMethod.StringV1);
	});

	it('should not re-encrypt while a note lock key migration is needed', async () => {
		await expect(reencryptLockedNotes(localPassword)).rejects.toThrow('while a migration is in progress');
	});

	it('should not re-encrypt when a sync parks a key while the password is checked', async () => {
		Setting.setValue('noteLock.conflictNoteLockKey', {});
		const noteLockKey = NoteLockKey.instance();
		const decrypt = noteLockKey.decrypt.bind(noteLockKey);
		jest.spyOn(noteLockKey, 'decrypt').mockImplementation(async (password: string) => {
			const key = await decrypt(password);
			Setting.setValue('noteLock.conflictNoteLockKey', { noteLockKey: { ...targetKey, syncMigrationId: targetSyncMigrationId } });
			return key;
		});

		await expect(reencryptLockedNotes(localPassword)).rejects.toThrow('while a migration is in progress');
	});

	it('should not start while a sync is running', async () => {
		Setting.setValue('noteLock.conflictNoteLockKey', {});
		let release: ()=> void;
		const held = new Promise<void>(resolve => { release = resolve; });
		const initialize = jest.spyOn(fileApi(), 'initialize').mockReturnValue(held);
		const sync = synchronizerStart();
		try {
			await expect(reencryptLockedNotes(localPassword)).rejects.toThrow('Please wait until the current synchronisation has finished.');
		} finally {
			release();
			await sync;
			initialize.mockRestore();
		}
		expect(NoteLockSession.instance().isMigrating()).toBe(false);
	});

});
