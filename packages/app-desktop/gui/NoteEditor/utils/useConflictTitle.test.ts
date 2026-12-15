import { act, renderHook, waitFor } from '@testing-library/react';
import Note from '@joplin/lib/models/Note';
import Setting from '@joplin/lib/models/Setting';
import { encryptionService, setupDatabaseAndSynchronizer, switchClient } from '@joplin/lib/testing/test-utils';
import EncryptionService from '@joplin/lib/services/e2ee/EncryptionService';
import NoteLockKey from '@joplin/lib/services/noteLock/NoteLockKey';
import NoteLockSession from '@joplin/lib/services/noteLock/NoteLockSession';
import NoteLockService from '@joplin/lib/services/noteLock/NoteLockService';
import BaseItem from '@joplin/lib/models/BaseItem';
import loadConflictData, { ConflictDataStatus } from '@joplin/lib/services/conflict/loadConflictData';
import useConflictTitle from './useConflictTitle';

describe('useConflictTitle', () => {
	beforeEach(async () => {
		await setupDatabaseAndSynchronizer(1);
		await switchClient(1);
		Setting.setValue('featureFlag.conflictResolution', true);
		Setting.setValue('featureFlag.noteLock', false);
		BaseItem.syncShareCache = null;
	});

	test('keeps the selected title of an unlocked conflict when the session changes', async () => {
		const original = await Note.save({ title: 'Remote', body: 'remote' });
		const conflict = await Note.save({ title: 'Local', body: 'local', is_conflict: 1, conflict_original_id: original.id });
		const hook = renderHook(({ unlocked, enabled }) => useConflictTitle(conflict.id, 0, unlocked, enabled), {
			initialProps: { unlocked: true, enabled: true },
		});
		await waitFor(() => expect(hook.result.current.conflictTitle).toBe('Local'));
		act(() => hook.result.current.setResolvedTitle('Local'));

		hook.rerender({ unlocked: false, enabled: true });
		expect(hook.result.current.conflictChecked).toBe(true);
		expect(hook.result.current.resolvedTitle).toBe('Local');
		await act(async () => {});
		expect(hook.result.current.resolvedTitle).toBe('Local');
		hook.rerender({ unlocked: false, enabled: false });
		expect(hook.result.current.resolvedTitle).toBe('Local');
		hook.unmount();
	});

	test('reloads a locked conflict after the session is unlocked', async () => {
		Setting.setValue('featureFlag.noteLock', true);
		NoteLockService.destroyInstance();
		NoteLockSession.destroyInstance();
		NoteLockKey.destroyInstance();
		EncryptionService.instance_ = encryptionService();
		await NoteLockKey.instance().create('123456');
		await NoteLockSession.instance().unlock('123456');
		const original = await Note.save({ title: 'Remote', body: 'remote', is_locked: 1 }, { useNoteLock: true });
		const conflict = await Note.save({ title: 'Local', body: 'local', is_locked: 1, is_conflict: 1, conflict_original_id: original.id }, { useNoteLock: true });
		expect((await loadConflictData(conflict.id)).status).toBe(ConflictDataStatus.Ok);
		const hook = renderHook(({ unlocked, enabled }) => useConflictTitle(conflict.id, 0, unlocked, enabled), {
			initialProps: { unlocked: true, enabled: true },
		});
		await waitFor(() => expect(hook.result.current.conflictTitle).toBe('Local'));

		act(() => NoteLockSession.instance().lock());
		hook.rerender({ unlocked: false, enabled: true });
		expect(hook.result.current.conflictChecked).toBe(false);
		await waitFor(() => expect(hook.result.current.conflictChecked).toBe(true));
		expect(hook.result.current.isConflictNote).toBe(false);

		await NoteLockSession.instance().unlock('123456');
		hook.rerender({ unlocked: true, enabled: true });
		await waitFor(() => expect(hook.result.current.conflictTitle).toBe('Local'));
		Setting.setValue('featureFlag.noteLock', false);
		hook.rerender({ unlocked: true, enabled: false });
		expect(hook.result.current.conflictChecked).toBe(false);
		await waitFor(() => expect(hook.result.current.conflictChecked).toBe(true));
		expect(hook.result.current.isConflictNote).toBe(false);
		hook.unmount();
	});
});
