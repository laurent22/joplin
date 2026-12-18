import InteropServiceHelper from './InteropServiceHelper';
import bridge from './services/bridge';
import Note from '@joplin/lib/models/Note';
import Folder from '@joplin/lib/models/Folder';
import { unlockNoteLockSession } from '@joplin/lib/services/noteLock/noteLockPrompts';
import { ExportModule } from '@joplin/lib/services/interop/Module';
import { ExportModuleOutputFormat, FileSystemItem } from '@joplin/lib/services/interop/types';
import { Dispatch } from 'redux';
import { CommandContext } from '@joplin/lib/services/CommandService';
import { WindowControl } from './gui/WindowCommandsAndDialogs/utils/useWindowControl';
import { runtime as printRuntime } from './gui/WindowCommandsAndDialogs/commands/print';
import { runtime as exportPdfRuntime } from './gui/WindowCommandsAndDialogs/commands/exportPdf';

jest.mock('./services/bridge', () => ({ __esModule: true, default: jest.fn() }));
jest.mock('@joplin/lib/services/noteLock/isNoteLockEnabled', () => ({ __esModule: true, default: () => true }));
jest.mock('@joplin/lib/services/noteLock/noteLockPrompts', () => ({
	...jest.requireActual('@joplin/lib/services/noteLock/noteLockPrompts'),
	unlockNoteLockSession: jest.fn(),
}));

describe('InteropServiceHelper', () => {
	const dispatch: Dispatch = jest.fn();
	const showMessageBox = jest.fn();
	const showSaveDialog = jest.fn();
	const showOpenDialog = jest.fn();
	const htmlFileModule = {
		format: ExportModuleOutputFormat.Html,
		target: FileSystemItem.File,
		description: 'HTML File',
		fileExtensions: ['html'],
	} as unknown as ExportModule;
	const htmlDirectoryModule = {
		format: ExportModuleOutputFormat.Html,
		target: FileSystemItem.Directory,
	} as unknown as ExportModule;

	beforeEach(() => {
		jest.clearAllMocks();
		showMessageBox.mockReset().mockReturnValue(1);
		showSaveDialog.mockReset().mockResolvedValue(null);
		showOpenDialog.mockReset().mockResolvedValue(null);
		jest.mocked(bridge).mockReturnValue({ showMessageBox, showSaveDialog, showOpenDialog } as unknown as ReturnType<typeof bridge>);
		jest.mocked(unlockNoteLockSession).mockResolvedValue(true);
		jest.spyOn(Note, 'byIds').mockResolvedValue([{ is_locked: 1 }] as Awaited<ReturnType<typeof Note.byIds>>);
		jest.spyOn(Note, 'hasLockedNoteInFolderTrees').mockResolvedValue(true);
		jest.spyOn(InteropServiceHelper, 'defaultFilename').mockResolvedValue('note.html');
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

	test.each([
		{ scope: 'notebook', noteIds: null, folderIds: ['folder'], directSingleNote: true },
		{ scope: 'all notes', noteIds: null, folderIds: null, directSingleNote: true },
		{ scope: 'single note without direct UI', noteIds: ['note'], folderIds: null, directSingleNote: false },
		{ scope: 'multiple selected notes', noteIds: ['note-1', 'note-2'], folderIds: null, directSingleNote: true },
	])('$scope export keeps the choice dialog', async ({ noteIds, folderIds, directSingleNote }) => {
		if (!noteIds && !folderIds) jest.spyOn(Folder, 'childrenIds').mockResolvedValue(['folder']);
		const result = await InteropServiceHelper.confirmLockedNoteExport(dispatch, noteIds, folderIds, directSingleNote);

		expect(result).toBe('skipLocked');
		expect(showMessageBox).toHaveBeenCalledTimes(1);
		expect(unlockNoteLockSession).not.toHaveBeenCalled();
	});

	test.each([
		{ command: 'print', runtime: printRuntime, source: 'UI selection', noteIds: null, isFromPlugin: false, choiceExpected: false },
		{ command: 'print', runtime: printRuntime, source: 'plugin selection', noteIds: null, isFromPlugin: true, choiceExpected: true },
		{ command: 'print', runtime: printRuntime, source: 'plugin note ID', noteIds: ['note'], isFromPlugin: true, choiceExpected: true },
		{ command: 'PDF export', runtime: exportPdfRuntime, source: 'UI selection', noteIds: null, isFromPlugin: false, choiceExpected: false },
		{ command: 'PDF export', runtime: exportPdfRuntime, source: 'note list menu', noteIds: ['note'], isFromPlugin: false, choiceExpected: false },
		{ command: 'PDF export', runtime: exportPdfRuntime, source: 'Export all menu', noteIds: null, isFromPlugin: false, requireLockedNoteChoice: true, choiceExpected: true },
		{ command: 'PDF export', runtime: exportPdfRuntime, source: 'plugin selection', noteIds: null, isFromPlugin: true, choiceExpected: true },
		{ command: 'PDF export', runtime: exportPdfRuntime, source: 'plugin note ID', noteIds: ['note'], isFromPlugin: true, choiceExpected: true },
	])('$command handles a locked note from the $source', async ({ runtime, noteIds, isFromPlugin, requireLockedNoteChoice, choiceExpected }) => {
		const context = { state: { selectedNoteIds: ['note'] }, dispatch, isFromPlugin } as unknown as CommandContext;
		const printTo = jest.fn();
		const control = { printTo } as unknown as WindowControl;

		await runtime(control).execute(context, noteIds, requireLockedNoteChoice);

		expect(showMessageBox).toHaveBeenCalledTimes(choiceExpected ? 1 : 0);
		expect(unlockNoteLockSession).toHaveBeenCalledTimes(choiceExpected ? 0 : 1);
		if (choiceExpected) expect(printTo).not.toHaveBeenCalled();
	});

	test('shows the choice and unlock prompts before the file picker', async () => {
		const order: string[] = [];
		showMessageBox.mockImplementation(() => { order.push('choice'); return 0; });
		jest.mocked(unlockNoteLockSession).mockImplementation(async () => { order.push('unlock'); return true; });
		showSaveDialog.mockImplementation(async () => { order.push('file picker'); return null; });

		await InteropServiceHelper.export(dispatch, htmlFileModule, { sourceNoteIds: ['note'] });

		expect(order).toEqual(['choice', 'unlock', 'file picker']);
	});

	test('shows the direct single-note unlock before the file picker', async () => {
		const order: string[] = [];
		jest.mocked(unlockNoteLockSession).mockImplementation(async () => { order.push('unlock'); return true; });
		showSaveDialog.mockImplementation(async () => { order.push('file picker'); return null; });

		await InteropServiceHelper.export(dispatch, htmlFileModule, { sourceNoteIds: ['note'], isDirectSingleNoteExport: true });

		expect(order).toEqual(['unlock', 'file picker']);
		expect(showMessageBox).not.toHaveBeenCalled();
	});

	test('does not open the file picker when the user cancels unlocking', async () => {
		jest.mocked(unlockNoteLockSession).mockResolvedValue(false);

		await InteropServiceHelper.export(dispatch, htmlFileModule, { sourceNoteIds: ['note'], isDirectSingleNoteExport: true });

		expect(showSaveDialog).not.toHaveBeenCalled();
	});

	test('does not open the file picker when the user cancels the choice dialog', async () => {
		showMessageBox.mockReturnValue(2);

		await InteropServiceHelper.export(dispatch, htmlFileModule, { sourceNoteIds: ['note'] });

		expect(showSaveDialog).not.toHaveBeenCalled();
	});

	test('shows the notebook choice before the directory picker', async () => {
		const order: string[] = [];
		showMessageBox.mockImplementation(() => { order.push('choice'); return 1; });
		showOpenDialog.mockImplementation(async () => { order.push('directory picker'); return null; });

		await InteropServiceHelper.export(dispatch, htmlDirectoryModule, { sourceFolderIds: ['folder'] });

		expect(order).toEqual(['choice', 'directory picker']);
	});
});
