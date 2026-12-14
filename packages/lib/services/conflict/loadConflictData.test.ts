import { setupDatabaseAndSynchronizer, switchClient, simulateReadOnlyShareEnv, encryptionService } from '../../testing/test-utils';
import Note from '../../models/Note';
import Setting from '../../models/Setting';
import BaseItem from '../../models/BaseItem';
import loadConflictData, { ConflictDataStatus } from './loadConflictData';
import EncryptionService from '../e2ee/EncryptionService';
import NoteLockKey from '../noteLock/NoteLockKey';
import NoteLockSession from '../noteLock/NoteLockSession';
import NoteLockService from '../noteLock/NoteLockService';
import { conflictNoteIsResolvable } from './conflictIsResolvable';
import finishConflictResolution, { CannotWriteReason, FinishStatus } from './finishConflictResolution';

// The remote version stays as the original note, and the conflict note is the copy of the local version
const createConflictNote = async (localBody: string, remoteBody = '', localTitle = 'Title', remoteTitle = 'Title') => {
	const original = await Note.save({ title: remoteTitle, body: remoteBody });
	return Note.save({ title: localTitle, body: localBody, is_conflict: 1, conflict_original_id: original.id });
};

const createLockedConflictNote = async (localBody: string, remoteBody: string) => {
	const original = await Note.save({ title: 'Title', body: remoteBody, is_locked: 1 }, { useNoteLock: true });
	const conflict = await Note.save({ title: 'Title', body: localBody, is_locked: 1, is_conflict: 1, conflict_original_id: original.id }, { useNoteLock: true });
	return { original, conflict };
};

describe('loadConflictData', () => {

	beforeEach(async () => {
		await setupDatabaseAndSynchronizer(1);
		await switchClient(1);
		Setting.setValue('featureFlag.conflictResolution', true);
		Setting.setValue('featureFlag.noteLock', false);
		BaseItem.syncShareCache = null;
	});

	test('should report a conflict section when both sides changed the same line', async () => {
		const note = await createConflictNote('one\nMINE', 'one\nTHEIRS');

		const data = await loadConflictData(note.id);

		expect(data.status).toBe(ConflictDataStatus.Ok);
		const conflict = data.sections.find(s => s.type === 'conflict');
		expect(conflict).toBeTruthy();
		expect(conflict.localText).toBe('MINE');
		expect(conflict.remoteText).toBe('THEIRS');
	});

	test('should show unchanged sections without treating differences as auto-merged', async () => {
		const note = await createConflictNote('same\nMINE', 'same\nTHEIRS');

		const data = await loadConflictData(note.id);

		expect(data.status).toBe(ConflictDataStatus.Ok);
		expect(data.sections.filter(s => s.type === 'unchanged').length).toBeGreaterThan(0);
		expect(data.sections.some(s => s.type === 'conflict')).toBe(true);
		expect(data.sections.some(s => s.type === 'auto-merged')).toBe(false);
	});

	test('should report the title versions and whether they differ', async () => {
		const note = await createConflictNote('body', 'body', 'My title', 'Their title');

		const data = await loadConflictData(note.id);

		expect(data.localTitle).toBe('My title');
		expect(data.remoteTitle).toBe('Their title');
		expect(data.titleConflict).toBe(true);
	});

	test('should not flag a title conflict when both titles match', async () => {
		const note = await createConflictNote('body', 'body', 'Same', 'Same');

		const data = await loadConflictData(note.id);

		expect(data.titleConflict).toBe(false);
	});

	test('should recompute on demand when the original changes', async () => {
		const note = await createConflictNote('one\ntwo', 'one\ntwo');

		const before = await loadConflictData(note.id);
		expect(before.sections.every(s => s.type === 'unchanged')).toBe(true);

		await Note.save({ id: note.conflict_original_id, body: 'one\nTWO' });

		const after = await loadConflictData(note.id);
		expect(after.sections.some(s => s.type === 'conflict')).toBe(true);
	});

	test('should be unavailable when the feature flag is off', async () => {
		Setting.setValue('featureFlag.conflictResolution', false);
		const note = await createConflictNote('one\ntwo', 'one\nTWO');

		const data = await loadConflictData(note.id);

		expect(data.status).toBe(ConflictDataStatus.Unavailable);
		expect(data.sections).toEqual([]);
	});

	test('should be available for a conflict that arrived through sync', async () => {
		const note = await createConflictNote('mine', 'theirs');

		const data = await loadConflictData(note.id);

		expect(data.status).toBe(ConflictDataStatus.Ok);
		expect(data.remoteUpdatedTime).toBeGreaterThan(0);
		expect(data.sections.some(section => section.type === 'conflict')).toBe(true);
	});

	test('should be unavailable when the original is in the trash', async () => {
		const note = await createConflictNote('mine', 'theirs');

		expect((await loadConflictData(note.id)).status).toBe(ConflictDataStatus.Ok);

		await Note.delete(note.conflict_original_id, { toTrash: true });

		expect((await loadConflictData(note.id)).status).toBe(ConflictDataStatus.Unavailable);
	});

	test('should be unavailable when the original is a read-only share', async () => {
		const original = await Note.save({ title: 'Title', body: 'theirs', share_id: 'share1' }, { disableReadOnlyCheck: true });
		const note = await Note.save({ title: 'Title', body: 'mine', is_conflict: 1, conflict_original_id: original.id });

		expect((await loadConflictData(note.id)).status).toBe(ConflictDataStatus.Ok);

		simulateReadOnlyShareEnv('share1');

		expect((await loadConflictData(note.id)).status).toBe(ConflictDataStatus.Unavailable);
	});

	test('should still be available when the note is not shared', async () => {
		const note = await createConflictNote('mine', 'theirs');
		simulateReadOnlyShareEnv('share1');

		expect((await loadConflictData(note.id)).status).toBe(ConflictDataStatus.Ok);
	});

	test('should be unavailable when the note does not exist', async () => {
		const data = await loadConflictData('7a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d');

		expect(data.status).toBe(ConflictDataStatus.Unavailable);
	});

	test.each([
		['encrypted', { encryption_applied: 1 }],
		['locked', { is_locked: 1, body: 'body' }],
	])('should be unavailable when the note is %s', async (_label, fields) => {
		const note = await createConflictNote('body', 'other');
		await Note.save({ id: note.id, ...fields });

		const data = await loadConflictData(note.id);

		expect(data.status).toBe(ConflictDataStatus.Unavailable);
	});

	test('should compare decrypted locked notes after unlocking and save the resolution encrypted', async () => {
		Setting.setValue('featureFlag.noteLock', true);
		NoteLockService.destroyInstance();
		NoteLockSession.destroyInstance();
		NoteLockKey.destroyInstance();
		EncryptionService.instance_ = encryptionService();
		await NoteLockKey.instance().create('123456');
		await NoteLockSession.instance().unlock('123456');
		const { original, conflict } = await createLockedConflictNote('same\nMINE', 'same\nTHEIRS');
		const remoteUpdatedTime = (await Note.load(original.id)).updated_time;

		NoteLockSession.instance().lock();
		expect(conflictNoteIsResolvable(await Note.load(conflict.id))).toBe(true);
		expect((await loadConflictData(conflict.id)).status).toBe(ConflictDataStatus.Unavailable);
		expect(await finishConflictResolution(conflict.id, { title: 'Resolved', body: 'same\nRESOLVED', remoteUpdatedTime })).toMatchObject({ status: FinishStatus.CannotWrite, reason: CannotWriteReason.Locked });
		expect(await Note.load(conflict.id)).toBeTruthy();

		await NoteLockSession.instance().unlock('123456');
		const data = await loadConflictData(conflict.id);
		expect(data.status).toBe(ConflictDataStatus.Ok);
		expect(data.sections.some(section => section.type === 'conflict' && section.localText === 'MINE' && section.remoteText === 'THEIRS')).toBe(true);
		expect(data.sections.some(section => JSON.stringify(section).includes('JLD01'))).toBe(false);

		const result = await finishConflictResolution(conflict.id, { title: 'Resolved', body: 'same\nRESOLVED', remoteUpdatedTime });
		expect(result.status).toBe(FinishStatus.Ok);
		expect((await Note.load(original.id)).body).toMatch(/^JLD/);
		expect((await Note.load(original.id, { useNoteLock: true })).body).toBe('same\nRESOLVED');
		expect(await Note.load(conflict.id)).toBeFalsy();
	});

	test('should opt out for an invalid cipher, missing key, or only one locked side', async () => {
		Setting.setValue('featureFlag.noteLock', true);
		NoteLockService.destroyInstance();
		NoteLockSession.destroyInstance();
		NoteLockKey.destroyInstance();
		EncryptionService.instance_ = encryptionService();
		const withoutKey = await createConflictNote('plain', 'plain');
		await Note.save({ id: withoutKey.id, is_locked: 1, body: 'plain' });
		expect(conflictNoteIsResolvable(await Note.load(withoutKey.id))).toBe(false);
		expect((await loadConflictData(withoutKey.id)).status).toBe(ConflictDataStatus.Unavailable);

		await NoteLockKey.instance().create('123456');
		await NoteLockSession.instance().unlock('123456');
		const { original, conflict } = await createLockedConflictNote('mine', 'theirs');
		await Note.save({ id: original.id, is_locked: 1, body: 'not a note lock cipher' });
		expect((await loadConflictData(conflict.id)).status).toBe(ConflictDataStatus.Unavailable);

		await Note.save({ id: original.id, is_locked: 0, body: 'plain' });
		expect((await loadConflictData(conflict.id)).status).toBe(ConflictDataStatus.Unavailable);
	});

	test('should opt out when the profile key cannot decrypt a locked side', async () => {
		Setting.setValue('featureFlag.noteLock', true);
		NoteLockService.destroyInstance();
		NoteLockSession.destroyInstance();
		NoteLockKey.destroyInstance();
		EncryptionService.instance_ = encryptionService();
		await NoteLockKey.instance().create('123456');
		await NoteLockSession.instance().unlock('123456');
		const original = await Note.save({ title: 'Title', body: 'theirs', is_locked: 1 }, { useNoteLock: true });
		await NoteLockSession.instance().reset('new password');
		await NoteLockSession.instance().unlock('new password');
		const conflict = await Note.save({ title: 'Title', body: 'mine', is_locked: 1, is_conflict: 1, conflict_original_id: original.id }, { useNoteLock: true });
		expect((await Note.load(conflict.id, { useNoteLock: true })).body).toBe('mine');
		expect((await loadConflictData(conflict.id)).status).toBe(ConflictDataStatus.Unavailable);
	});

	test('should recheck the feature flag and both stored ciphers after a reload', async () => {
		Setting.setValue('featureFlag.noteLock', true);
		NoteLockService.destroyInstance();
		NoteLockSession.destroyInstance();
		NoteLockKey.destroyInstance();
		EncryptionService.instance_ = encryptionService();
		await NoteLockKey.instance().create('123456');
		await NoteLockSession.instance().unlock('123456');
		const { original, conflict } = await createLockedConflictNote('mine', 'theirs');
		const originalCipher = (await Note.load(original.id)).body;

		expect((await loadConflictData(conflict.id)).status).toBe(ConflictDataStatus.Ok);
		Setting.setValue('featureFlag.noteLock', false);
		expect((await loadConflictData(conflict.id)).status).toBe(ConflictDataStatus.Unavailable);
		Setting.setValue('featureFlag.noteLock', true);
		expect((await loadConflictData(conflict.id)).status).toBe(ConflictDataStatus.Ok);

		await Note.save({ id: original.id, is_locked: 0, body: 'plain' });
		expect((await loadConflictData(conflict.id)).status).toBe(ConflictDataStatus.Unavailable);
		await Note.save({ id: original.id, is_locked: 1, body: originalCipher });
		expect((await loadConflictData(conflict.id)).status).toBe(ConflictDataStatus.Ok);
		await Note.save({ id: original.id, is_locked: 1, body: 'not a cipher' });
		expect((await loadConflictData(conflict.id)).status).toBe(ConflictDataStatus.Unavailable);
		await Note.save({ id: original.id, is_locked: 1, body: originalCipher });
		expect((await loadConflictData(conflict.id)).status).toBe(ConflictDataStatus.Ok);

		await Note.save({ id: conflict.id, is_locked: 1, body: 'not a cipher' });
		expect((await loadConflictData(conflict.id)).status).toBe(ConflictDataStatus.Unavailable);
	});

});
