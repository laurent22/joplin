import CommandService, { CommandContext } from '@joplin/lib/services/CommandService';
import Note from '@joplin/lib/models/Note';
import InteropServiceHelper from '../../../InteropServiceHelper';
import { WindowControl } from '../utils/useWindowControl';

const mockShowSaveDialog = jest.fn();
jest.mock('../../../services/bridge', () => ({
	__esModule: true,
	default: () => ({ showSaveDialog: mockShowSaveDialog, showErrorMessageBox: jest.fn() }),
}));

// Generated JavaScript can be stale in a development checkout.
const { runtime } = jest.requireActual<typeof import('./exportPdf')>('./exportPdf.ts');

describe('exportPdf', () => {
	afterEach(() => {
		jest.restoreAllMocks();
		mockShowSaveDialog.mockReset();
	});

	it('keeps progress visible until the first export finishes', async () => {
		jest.spyOn(InteropServiceHelper, 'confirmLockedNoteExport').mockResolvedValue('export');
		jest.spyOn(InteropServiceHelper, 'defaultFilename').mockResolvedValue('note.pdf');
		jest.spyOn(Note, 'load').mockResolvedValue({ id: 'note-id' } as Note);
		mockShowSaveDialog.mockResolvedValue('note.pdf');

		const executeCommand = jest.fn(async (name: string) => name);
		jest.spyOn(CommandService, 'instance').mockReturnValue({ execute: executeCommand } as unknown as CommandService);

		let finishPrint: ()=> void;
		const printTo = jest.fn(() => new Promise<void>(resolve => { finishPrint = resolve; }));
		const command = runtime({ printTo } as unknown as WindowControl);
		const context = { dispatch: jest.fn() } as unknown as CommandContext;

		const firstExport = command.execute(context, ['note-id']);
		for (let i = 0; i < 20 && !printTo.mock.calls.length; i++) await Promise.resolve();
		expect(printTo).toHaveBeenCalledTimes(1);

		await command.execute(context, ['note-id']);
		expect(mockShowSaveDialog).toHaveBeenCalledTimes(1);
		expect(executeCommand.mock.calls.filter(call => call[0] === 'hideModalMessage')).toHaveLength(0);

		finishPrint();
		await firstExport;
		expect(executeCommand.mock.calls.filter(call => call[0] === 'hideModalMessage')).toHaveLength(1);

		printTo.mockResolvedValueOnce();
		await command.execute(context, ['note-id']);
		expect(mockShowSaveDialog).toHaveBeenCalledTimes(2);
	});
});
