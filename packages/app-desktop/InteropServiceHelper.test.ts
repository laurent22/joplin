import InteropServiceHelper from './InteropServiceHelper';
import bridge from './services/bridge';
import Note from '@joplin/lib/models/Note';
import Folder from '@joplin/lib/models/Folder';
import { unlockNoteLockSession } from '@joplin/lib/services/noteLock/noteLockPrompts';
import { Dispatch } from 'redux';

jest.mock('./InteropServiceHelper', () => jest.requireActual('./InteropServiceHelper.ts'));
jest.mock('./services/bridge', () => ({ __esModule: true, default: jest.fn() }));
jest.mock('@joplin/lib/services/noteLock/isNoteLockEnabled', () => ({ __esModule: true, default: () => true }));
jest.mock('@joplin/lib/services/noteLock/noteLockPrompts', () => ({
	...jest.requireActual('@joplin/lib/services/noteLock/noteLockPrompts'),
	unlockNoteLockSession: jest.fn(),
}));

describe('InteropServiceHelper', () => {
	const dispatch: Dispatch = jest.fn();
	const showMessageBox = jest.fn().mockReturnValue(1);

	beforeEach(() => {
		jest.clearAllMocks();
		jest.mocked(bridge).mockReturnValue({ showMessageBox } as unknown as ReturnType<typeof bridge>);
		jest.mocked(unlockNoteLockSession).mockResolvedValue(true);
		jest.spyOn(Note, 'byIds').mockResolvedValue([{ is_locked: 1 }] as Awaited<ReturnType<typeof Note.byIds>>);
		jest.spyOn(Note, 'hasLockedNoteInFolderTrees').mockResolvedValue(true);
	});

	afterEach(() => {
		jest.restoreAllMocks();
	});

	test('direct single-note export unlocks without showing the choice dialog', async () => {
		const result = await InteropServiceHelper.confirmLockedNoteExport(dispatch, ['note'], null, true);

		expect(result).toBe('export');
		expect(unlockNoteLockSession).toHaveBeenCalledTimes(1);
		expect(showMessageBox).not.toHaveBeenCalled();
	});

	test('cancelling the unlock cancels the direct single-note export', async () => {
		jest.mocked(unlockNoteLockSession).mockResolvedValue(false);

		const result = await InteropServiceHelper.confirmLockedNoteExport(dispatch, ['note'], null, true);

		expect(result).toBe('cancel');
		expect(showMessageBox).not.toHaveBeenCalled();
	});

	test('notebook export keeps the choice dialog even for one locked note', async () => {
		const result = await InteropServiceHelper.confirmLockedNoteExport(dispatch, null, ['folder'], true);

		expect(result).toBe('skipLocked');
		expect(showMessageBox).toHaveBeenCalledTimes(1);
		expect(unlockNoteLockSession).not.toHaveBeenCalled();
	});

	test('all-notes export keeps the choice dialog', async () => {
		jest.spyOn(Folder, 'childrenIds').mockResolvedValue(['folder']);

		const result = await InteropServiceHelper.confirmLockedNoteExport(dispatch, null, null, true);

		expect(result).toBe('skipLocked');
		expect(showMessageBox).toHaveBeenCalledTimes(1);
		expect(unlockNoteLockSession).not.toHaveBeenCalled();
	});

	test('single-note export without the direct UI option keeps the choice dialog', async () => {
		const result = await InteropServiceHelper.confirmLockedNoteExport(dispatch, ['note']);

		expect(result).toBe('skipLocked');
		expect(showMessageBox).toHaveBeenCalledTimes(1);
		expect(unlockNoteLockSession).not.toHaveBeenCalled();
	});

	test('exporting multiple selected notes keeps the choice dialog', async () => {
		const result = await InteropServiceHelper.confirmLockedNoteExport(dispatch, ['note-1', 'note-2'], null, true);

		expect(result).toBe('skipLocked');
		expect(showMessageBox).toHaveBeenCalledTimes(1);
		expect(unlockNoteLockSession).not.toHaveBeenCalled();
	});
});
