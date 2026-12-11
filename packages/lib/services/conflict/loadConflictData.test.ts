import { setupDatabaseAndSynchronizer, switchClient, simulateReadOnlyShareEnv } from '../../testing/test-utils';
import Note from '../../models/Note';
import Setting from '../../models/Setting';
import BaseItem from '../../models/BaseItem';
import loadConflictData, { ConflictDataStatus } from './loadConflictData';

// The remote version stays as the original note, and the conflict note is the copy of the local version
const createConflictNote = async (localBody: string, remoteBody = '', localTitle = 'Title', remoteTitle = 'Title') => {
	const original = await Note.save({ title: remoteTitle, body: remoteBody });
	return Note.save({ title: localTitle, body: localBody, is_conflict: 1, conflict_original_id: original.id });
};

describe('loadConflictData', () => {

	beforeEach(async () => {
		await setupDatabaseAndSynchronizer(1);
		await switchClient(1);
		Setting.setValue('featureFlag.conflictResolution', true);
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

});
