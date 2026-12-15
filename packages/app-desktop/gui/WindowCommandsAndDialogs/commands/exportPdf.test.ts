import CommandService, { CommandContext } from '@joplin/lib/services/CommandService';
import Note from '@joplin/lib/models/Note';
import shim from '@joplin/lib/shim';
import InteropServiceHelper from '../../../InteropServiceHelper';
import { WindowControl } from '../utils/useWindowControl';

const mockShowSaveDialog = jest.fn();
const mockShowOpenDialog = jest.fn();
jest.mock('../../../services/bridge', () => ({
	__esModule: true,
	default: () => ({ showSaveDialog: mockShowSaveDialog, showOpenDialog: mockShowOpenDialog, showErrorMessageBox: jest.fn() }),
}));

// Generated JavaScript can be stale in a development checkout.
const { runtime } = jest.requireActual<typeof import('./exportPdf')>('./exportPdf.ts');

describe('exportPdf', () => {
	afterEach(() => {
		jest.restoreAllMocks();
		mockShowSaveDialog.mockReset();
		mockShowOpenDialog.mockReset();
	});

	it('keeps progress visible until the first export finishes', async () => {
		jest.spyOn(InteropServiceHelper, 'confirmLockedNoteExport').mockResolvedValue('export');
		jest.spyOn(InteropServiceHelper, 'defaultFilename').mockResolvedValue('note.pdf');
		jest.spyOn(Note, 'load').mockResolvedValue({ id: 'note-id' } as Note);
		mockShowSaveDialog.mockResolvedValue('note.pdf');

		const executeCommand = jest.fn(async (name: string) => name);
		jest.spyOn(CommandService, 'instance').mockReturnValue({ execute: executeCommand } as unknown as CommandService);

		let finishPrint: (success: boolean)=> void;
		const printTo = jest.fn(() => new Promise<boolean>(resolve => { finishPrint = resolve; }));
		const command = runtime({ printTo } as unknown as WindowControl);
		const context = { dispatch: jest.fn() } as unknown as CommandContext;

		const firstExport = command.execute(context, ['note-id']);
		for (let i = 0; i < 20 && !printTo.mock.calls.length; i++) await Promise.resolve();
		expect(printTo).toHaveBeenCalledTimes(1);

		await command.execute(context, ['note-id']);
		expect(mockShowSaveDialog).toHaveBeenCalledTimes(1);
		expect(executeCommand.mock.calls.filter(call => call[0] === 'hideModalMessage')).toHaveLength(0);

		finishPrint(true);
		await firstExport;
		expect(executeCommand.mock.calls.filter(call => call[0] === 'hideModalMessage')).toHaveLength(1);

		printTo.mockResolvedValueOnce(true);
		await command.execute(context, ['note-id']);
		expect(mockShowSaveDialog).toHaveBeenCalledTimes(2);
	});

	it('reports partial failure when an earlier note had warnings and a later note failed', async () => {
		jest.spyOn(InteropServiceHelper, 'confirmLockedNoteExport').mockResolvedValue('export');
		jest.spyOn(InteropServiceHelper, 'defaultFilename').mockResolvedValue('note.pdf');
		jest.spyOn(Note, 'load').mockImplementation(async id => ({ id }) as Note);
		jest.spyOn(shim, 'fsDriver').mockReturnValue({ findUniqueFilename: jest.fn(async path => path) } as unknown as ReturnType<typeof shim.fsDriver>);
		mockShowOpenDialog.mockResolvedValue(['/output']);

		const executeCommand = jest.fn(async (name: string, message?: string, close?: boolean) => ({ name, message, close }));
		jest.spyOn(CommandService, 'instance').mockReturnValue({ execute: executeCommand } as unknown as CommandService);
		const printTo = jest.fn(async (_target: string, options: Parameters<WindowControl['printTo']>[1]) => {
			if (options.noteId === 'first') {
				options.onWarnings?.(['Missing attachment']);
				return true;
			}
			return false;
		});

		await runtime({ printTo } as unknown as WindowControl).execute({ dispatch: jest.fn() } as unknown as CommandContext, ['first', 'second']);

		expect(printTo).toHaveBeenCalledTimes(2);
		const finalMessage = executeCommand.mock.calls[executeCommand.mock.calls.length - 1];
		expect(finalMessage[0]).toBe('showModalMessage');
		expect(finalMessage[1]).toContain('Export partially completed: 1 of 2 notes failed.');
		expect(finalMessage[1]).toContain('Missing attachment');
		expect(finalMessage[1]).not.toContain('Completed with warnings:');
		expect(finalMessage[2]).toBe(true);
	});
});
