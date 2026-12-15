import { act, renderHook, waitFor } from '@testing-library/react';
import Note from '@joplin/lib/models/Note';
import Setting from '@joplin/lib/models/Setting';
import { encryptionService, setupDatabaseAndSynchronizer, switchClient } from '@joplin/lib/testing/test-utils';
import CodeMirrorControl from '@joplin/editor/CodeMirror/CodeMirrorControl';
import EncryptionService from '@joplin/lib/services/e2ee/EncryptionService';
import NoteLockKey from '@joplin/lib/services/noteLock/NoteLockKey';
import NoteLockSession from '@joplin/lib/services/noteLock/NoteLockSession';
import NoteLockService from '@joplin/lib/services/noteLock/NoteLockService';
import BaseItem from '@joplin/lib/models/BaseItem';
import useConflictResolution from './useConflictResolution';

describe('useConflictResolution', () => {
	beforeEach(async () => {
		await setupDatabaseAndSynchronizer(1);
		await switchClient(1);
		Setting.setValue('featureFlag.conflictResolution', true);
		Setting.setValue('featureFlag.noteLock', false);
		BaseItem.syncShareCache = null;
	});

	test('holds the editor pending until a conflict is checked and keeps an unlocked merge on session changes', async () => {
		const original = await Note.save({ title: 'Remote', body: 'remote' });
		const conflict = await Note.save({ title: 'Local', body: 'local', is_conflict: 1, conflict_original_id: original.id });
		const editorRef = { current: null as CodeMirrorControl|null };
		const hook = renderHook(({ noteId, unlocked }) => useConflictResolution({
			noteId, inView: true, contentMarkupLanguage: 1, editorRef, reloadCount: 0,
			noteLockEnabled: true, noteLockSessionUnlocked: unlocked,
		}), { initialProps: { noteId: conflict.id, unlocked: true } });
		expect(hook.result.current.conflictPending).toBe(true);
		await waitFor(() => expect(hook.result.current.conflictContent).not.toBeNull());
		const content = hook.result.current.conflictContent;
		const loadCount = hook.result.current.conflictLoadCount;
		expect(hook.result.current.conflictPending).toBe(false);

		hook.rerender({ noteId: conflict.id, unlocked: false });
		expect(hook.result.current.conflictContent).toBe(content);
		await act(async () => {});
		expect(hook.result.current.conflictLoadCount).toBe(loadCount);

		const unavailable = await Note.save({ title: 'Unavailable', body: 'body', is_conflict: 1 });
		hook.rerender({ noteId: unavailable.id, unlocked: false });
		expect(hook.result.current.conflictPending).toBe(true);
		await waitFor(() => expect(hook.result.current.conflictPending).toBe(false));
		expect(hook.result.current.conflictContent).toBeNull();
		hook.unmount();
	});

	test('reloads a locked merge when the session locks and unlocks', async () => {
		Setting.setValue('featureFlag.noteLock', true);
		NoteLockService.destroyInstance();
		NoteLockSession.destroyInstance();
		NoteLockKey.destroyInstance();
		EncryptionService.instance_ = encryptionService();
		await NoteLockKey.instance().create('123456');
		await NoteLockSession.instance().unlock('123456');
		const original = await Note.save({ title: 'Remote', body: 'remote', is_locked: 1 }, { useNoteLock: true });
		const conflict = await Note.save({ title: 'Local', body: 'local', is_locked: 1, is_conflict: 1, conflict_original_id: original.id }, { useNoteLock: true });
		const editorRef = { current: null as CodeMirrorControl|null };
		const hook = renderHook(({ unlocked }) => useConflictResolution({
			noteId: conflict.id, inView: true, contentMarkupLanguage: 1, editorRef, reloadCount: 0,
			noteLockEnabled: true, noteLockSessionUnlocked: unlocked,
		}), { initialProps: { unlocked: true } });
		await waitFor(() => expect(hook.result.current.conflictContent).not.toBeNull());

		act(() => NoteLockSession.instance().lock());
		hook.rerender({ unlocked: false });
		expect(hook.result.current.conflictPending).toBe(true);
		await waitFor(() => expect(hook.result.current.conflictPending).toBe(false));
		expect(hook.result.current.conflictContent).toBeNull();

		await NoteLockSession.instance().unlock('123456');
		hook.rerender({ unlocked: true });
		await waitFor(() => expect(hook.result.current.conflictContent).not.toBeNull());
		hook.unmount();
	});
});
