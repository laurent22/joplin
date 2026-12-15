import { EventEmitter } from 'events';
import { BrowserWindow } from 'electron';
import InteropService from '@joplin/lib/services/interop/InteropService';
import shim from '@joplin/lib/shim';

const mockNewBrowserWindow = jest.fn();
jest.mock('./services/bridge', () => ({
	__esModule: true,
	default: () => ({ newBrowserWindow: mockNewBrowserWindow }),
}));

// Generated JavaScript can be stale in a development checkout.
const InteropServiceHelper = jest.requireActual<typeof import('./InteropServiceHelper')>('./InteropServiceHelper.ts').default;

const makeWindow = (loadURL: jest.Mock) => {
	const window = new EventEmitter();
	let destroyed = false;
	return Object.assign(window, {
		webContents: new EventEmitter(),
		loadURL,
		isDestroyed: jest.fn(() => destroyed),
		destroy: jest.fn(() => {
			destroyed = true;
			window.emit('closed');
		}),
	});
};

describe('InteropServiceHelper', () => {
	beforeEach(() => {
		jest.spyOn(InteropService, 'instance').mockReturnValue({ export: jest.fn(async () => ({ warnings: [] as string[] })) } as unknown as InteropService);
		jest.spyOn(shim, 'fsDriver').mockReturnValue({ remove: jest.fn(async () => {}) } as unknown as ReturnType<typeof shim.fsDriver>);
	});

	afterEach(() => {
		jest.restoreAllMocks();
		mockNewBrowserWindow.mockReset();
	});

	it.each(['pdf', 'printer'])('settles %s when the window closes before loading', async target => {
		const window = makeWindow(jest.fn(() => new Promise<void>(() => {})));
		mockNewBrowserWindow.mockReturnValue(window as unknown as BrowserWindow);

		const exportPromise = target === 'pdf' ? InteropServiceHelper.exportNoteToPdf('note-id') : InteropServiceHelper.printNote('note-id');
		for (let i = 0; i < 100 && !window.listenerCount('closed'); i++) await Promise.resolve();
		expect(window.listenerCount('closed')).toBe(1);
		window.emit('closed');

		await expect(exportPromise).rejects.toThrow('Export window closed before printing completed');
		const fsDriver = shim.fsDriver();
		expect(fsDriver.remove).toHaveBeenCalledTimes(1);
	});

	it('settles when loadURL rejects', async () => {
		const window = makeWindow(jest.fn(async () => { throw new Error('Could not load export HTML'); }));
		mockNewBrowserWindow.mockReturnValue(window as unknown as BrowserWindow);

		await expect(InteropServiceHelper.exportNoteToPdf('note-id')).rejects.toThrow('Could not load export HTML');
		expect(window.destroy).toHaveBeenCalledTimes(1);
	});
});
