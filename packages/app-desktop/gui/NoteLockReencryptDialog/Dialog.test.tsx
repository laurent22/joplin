import * as React from 'react';
import * as ReactDom from 'react-dom';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Provider } from 'react-redux';
import { createStore } from 'redux';
import shim from '@joplin/lib/shim';
import NoteLockReencryptDialog from './Dialog';
import { startNoteLockReencrypt } from '@joplin/lib/services/noteLock/NoteLockKeyMigration';

jest.mock('@joplin/lib/services/noteLock/NoteLockKeyMigration', () => ({
	startNoteLockReencrypt: jest.fn(),
}));

const decryptMock = jest.fn();
jest.mock('@joplin/lib/services/noteLock/NoteLockKey', () => ({
	__esModule: true,
	default: { instance: () => ({ decrypt: decryptMock }) },
}));

const isSynchronizingMock = jest.fn(() => false);
jest.mock('@joplin/lib/registry', () => ({
	reg: { syncTarget: () => ({ isSynchronizing: isSynchronizingMock }) },
}));

// Same jsdom setup as the migration dialog test.
shim.setReactDom(ReactDom);
(globalThis as unknown as { React: typeof React }).React = React;
HTMLDialogElement.prototype.showModal = function() { this.open = true; };
HTMLDialogElement.prototype.close = function() { this.open = false; };

const startMock = startNoteLockReencrypt as jest.Mock;

const renderDialog = (applyPendingSettings?: ()=> Promise<boolean>) => {
	const dispatch = jest.fn();
	const store = createStore(() => ({ noteLockBulkChangeRunning: false, noteLockBackupExportRunning: false }));
	render(<Provider store={store}><NoteLockReencryptDialog themeId={1} dispatch={dispatch} applyPendingSettings={applyPendingSettings}/></Provider>);
	fireEvent.change(screen.getByLabelText('Note lock password'), { target: { value: 'password' } });
	return dispatch;
};

describe('NoteLockReencryptDialog/Dialog', () => {
	beforeEach(() => {
		jest.clearAllMocks();
	});

	test('should start only once the re-encryption is confirmed, then close and go back to the note list', async () => {
		decryptMock.mockResolvedValue({});
		const showMessageBox = jest.spyOn(shim, 'showMessageBox').mockResolvedValueOnce(1).mockResolvedValueOnce(0);
		startMock.mockImplementation(async (_password: string, _dispatch: unknown, onStarted: ()=> void) => onStarted());
		const dispatch = renderDialog();

		fireEvent.click(screen.getByText('Re-encrypt notes'));
		await waitFor(() => expect(showMessageBox).toHaveBeenCalledTimes(1));
		expect(startMock).not.toHaveBeenCalled();

		fireEvent.click(screen.getByText('Re-encrypt notes'));
		await waitFor(() => expect(dispatch).toHaveBeenCalledWith({ type: 'DIALOG_CLOSE', name: 'noteLockReencrypt' }));
		expect(dispatch).toHaveBeenCalledWith({ type: 'NAV_BACK' });
		expect(showMessageBox.mock.calls[0][0]).toBe('Are you sure you want to re-encrypt your locked notes?');
		expect(startMock).toHaveBeenCalledWith('password', dispatch, expect.any(Function), false, false);
		showMessageBox.mockRestore();
	});

	test('should report a wrong password before asking, and stay open', async () => {
		const showMessageBox = jest.spyOn(shim, 'showMessageBox').mockResolvedValue(0);
		decryptMock.mockRejectedValue(Object.assign(new Error('bad'), { name: 'OperationError' }));
		const dispatch = renderDialog();

		fireEvent.click(screen.getByText('Re-encrypt notes'));

		expect((await screen.findByRole('alert')).textContent).toContain('Invalid password');
		expect(showMessageBox).not.toHaveBeenCalled();
		expect(startMock).not.toHaveBeenCalled();
		expect(dispatch).not.toHaveBeenCalled();
		showMessageBox.mockRestore();
	});

	test('should apply the pending setting changes before starting, and not start when they cannot be applied', async () => {
		decryptMock.mockResolvedValue({});
		const showMessageBox = jest.spyOn(shim, 'showMessageBox').mockResolvedValue(0);
		const applyPendingSettings = jest.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
		startMock.mockImplementation(async (_password: string, _dispatch: unknown, onStarted: ()=> void) => onStarted());
		renderDialog(applyPendingSettings);

		fireEvent.click(screen.getByText('Re-encrypt notes'));
		await waitFor(() => expect(applyPendingSettings).toHaveBeenCalledTimes(1));
		expect(startMock).not.toHaveBeenCalled();

		fireEvent.click(screen.getByText('Re-encrypt notes'));
		await waitFor(() => expect(startMock).toHaveBeenCalledTimes(1));
		expect(applyPendingSettings.mock.invocationCallOrder[1]).toBeLessThan(startMock.mock.invocationCallOrder[0]);
		showMessageBox.mockRestore();
	});

	test('should neither apply the pending setting changes nor start while a sync is running', async () => {
		decryptMock.mockResolvedValue({});
		const showMessageBox = jest.spyOn(shim, 'showMessageBox').mockResolvedValue(0);
		isSynchronizingMock.mockReturnValueOnce(true);
		const applyPendingSettings = jest.fn().mockResolvedValue(true);
		renderDialog(applyPendingSettings);

		fireEvent.click(screen.getByText('Re-encrypt notes'));

		expect((await screen.findByRole('alert')).textContent).toBe('Please wait until the current synchronisation has finished.');
		expect(applyPendingSettings).not.toHaveBeenCalled();
		expect(startMock).not.toHaveBeenCalled();
		showMessageBox.mockRestore();
	});
});
