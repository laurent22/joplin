import { renderHook } from '@testing-library/react';
import shim from '@joplin/lib/shim';
import { PluginStates } from '@joplin/lib/services/plugins/reducer';
import InteropServiceHelper from '../../../InteropServiceHelper';

const mockShowErrorMessageBox = jest.fn();
jest.mock('../../../services/bridge', () => ({
	__esModule: true,
	default: () => ({ showErrorMessageBox: mockShowErrorMessageBox }),
}));

// Generated JavaScript can be stale in a development checkout.
const usePrintToCallback = jest.requireActual<typeof import('./usePrintToCallback')>('./usePrintToCallback.ts').default;

describe('usePrintToCallback', () => {
	afterEach(() => {
		jest.restoreAllMocks();
		mockShowErrorMessageBox.mockReset();
	});

	it('returns failure after notifying the user and allows another PDF export', async () => {
		jest.spyOn(console, 'error').mockImplementation(() => {});
		jest.spyOn(InteropServiceHelper, 'exportNoteToPdf')
			.mockRejectedValueOnce(new Error('PDF export failed'))
			.mockResolvedValueOnce(Buffer.from('pdf'));
		const writeFile = jest.fn(async () => {});
		jest.spyOn(shim, 'fsDriver').mockReturnValue({ writeFile } as unknown as ReturnType<typeof shim.fsDriver>);

		const { result } = renderHook(() => usePrintToCallback({ customCss: '', plugins: {} as PluginStates, editorNoteStatuses: {} }));
		const options = { noteId: 'note-id', path: 'note.pdf' };

		expect(await result.current('pdf', options)).toBe(false);
		expect(mockShowErrorMessageBox).toHaveBeenCalledWith('PDF export failed');
		expect(await result.current('pdf', options)).toBe(true);
		expect(writeFile).toHaveBeenCalledTimes(1);
	});
});
