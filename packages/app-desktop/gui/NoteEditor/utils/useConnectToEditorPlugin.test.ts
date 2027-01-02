import { act, renderHook, waitFor } from '@testing-library/react';
import EditorPluginHandler from '@joplin/lib/services/plugins/EditorPluginHandler';
import PluginService from '@joplin/lib/services/plugins/PluginService';
import { PluginEditorViewState, PluginStates } from '@joplin/lib/services/plugins/reducer';
import WebviewController, { ContainerType } from '@joplin/lib/services/plugins/WebviewController';
import { defaultWindowId } from '@joplin/lib/reducer';
import { runWithFakeTimers } from '@joplin/lib/testing/test-utils';
import useConnectToEditorPlugin from './useConnectToEditorPlugin';
import { FormNote } from './types';

const deferred = () => {
	let resolve: ()=> void;
	const promise = new Promise<void>(resolvePromise => {
		resolve = resolvePromise;
	});
	return { promise, resolve: resolve! };
};

const pluginStates = (opened = true): PluginStates => ({
	plugin: {
		id: 'plugin',
		contentScripts: {},
		views: {
			view: {
				id: 'view',
				type: 'webview',
				containerType: ContainerType.Editor,
				parentWindowId: defaultWindowId,
				editorTypeId: 'plugin-view',
				buttons: [],
				opened,
				active: false,
			},
		},
	},
});

const makeProps = (): Parameters<typeof useConnectToEditorPlugin>[0] => ({
	plugins: pluginStates(),
	startupPluginsLoaded: true,
	formNote: { id: 'note-1', body: '' } as FormNote,
	activeEditorView: null,
	setFormNote: jest.fn(),
	scheduleSaveNote: jest.fn(async () => {}),
	effectiveNoteId: 'note-1',
	noteIsLocked: false,
	shownEditorViewIds: [],
	disabled: false,
});

describe('useConnectToEditorPlugin', () => {
	it('waits for the activation check on each note before showing its editor', async () => {
		const firstCheck = deferred();
		const secondCheck = deferred();
		const check = jest.spyOn(EditorPluginHandler.prototype, 'emitActivationCheck').mockImplementation(async ({ noteId }) => {
			await (noteId === 'note-1' ? firstCheck.promise : secondCheck.promise);
		});

		try {
			const props = makeProps();
			const test = renderHook(nextProps => useConnectToEditorPlugin(nextProps), { initialProps: props });
			expect(test.result.current.activationCheckPending).toBe(true);
			await waitFor(() => expect(check).toHaveBeenCalledWith(expect.objectContaining({ noteId: 'note-1' })));
			expect(test.result.current.activationCheckPending).toBe(true);

			await act(async () => { firstCheck.resolve(); await firstCheck.promise; });
			await waitFor(() => expect(test.result.current.activationCheckPending).toBe(false));

			test.rerender({ ...props, effectiveNoteId: 'note-2' });
			expect(test.result.current.activationCheckPending).toBe(false);
			// Wait for the before-load save before checking the next note.
			expect(check).toHaveBeenCalledTimes(1);
			test.rerender({ ...props, effectiveNoteId: 'note-2', formNote: { ...props.formNote, id: 'note-2' } });
			await waitFor(() => expect(check).toHaveBeenCalledWith(expect.objectContaining({ noteId: 'note-2' })));
			expect(test.result.current.activationCheckPending).toBe(true);

			await act(async () => { secondCheck.resolve(); await secondCheck.promise; });
			await waitFor(() => expect(test.result.current.activationCheckPending).toBe(false));
			test.unmount();
		} finally {
			check.mockRestore();
		}
	});

	it('does not wait for a closed plugin editor', () => {
		const props = makeProps();
		const test = renderHook(nextProps => useConnectToEditorPlugin(nextProps), {
			initialProps: { ...props, plugins: pluginStates(false) },
		});
		expect(test.result.current.activationCheckPending).toBe(false);
		test.unmount();
	});

	it('does not hide a note while plugins are still loading', () => {
		const test = renderHook(nextProps => useConnectToEditorPlugin(nextProps), {
			initialProps: { ...makeProps(), startupPluginsLoaded: false },
		});
		expect(test.result.current.activationCheckPending).toBe(false);
		test.unmount();
	});

	it('cancels a check for a note that has been left', async () => {
		const firstCheck = deferred();
		const check = jest.spyOn(EditorPluginHandler.prototype, 'emitActivationCheck').mockImplementation(async ({ noteId }) => {
			if (noteId === 'note-1') await firstCheck.promise;
		});

		try {
			const props = makeProps();
			const test = renderHook(nextProps => useConnectToEditorPlugin(nextProps), { initialProps: props });
			await waitFor(() => expect(check).toHaveBeenCalledTimes(1));

			test.rerender({ ...props, effectiveNoteId: 'note-2' });
			expect(check.mock.calls[0][0].isCancelled()).toBe(true);
			expect(test.result.current.activationCheckPending).toBe(false);
			test.rerender({ ...props, effectiveNoteId: 'note-2', formNote: { ...props.formNote, id: 'note-2' } });

			await waitFor(() => expect(check).toHaveBeenCalledWith(expect.objectContaining({ noteId: 'note-2' })));
			await waitFor(() => expect(test.result.current.activationCheckPending).toBe(false));
			firstCheck.resolve();
			await act(async () => { await firstCheck.promise; });
			test.unmount();
		} finally {
			check.mockRestore();
		}
	});

	it('falls back to the built-in editor when a plugin does not answer', async () => {
		await runWithFakeTimers(async () => {
			const lateReply = deferred();
			const setActive = jest.fn();
			const check = jest.spyOn(EditorPluginHandler.prototype, 'emitActivationCheck').mockImplementation(async ({ isCancelled }) => {
				await lateReply.promise;
				if (!isCancelled()) setActive(true);
			});
			const controller = jest.spyOn(PluginService.instance(), 'viewControllerByViewId').mockReturnValue({ setActive } as unknown as WebviewController);

			try {
				const test = renderHook(nextProps => useConnectToEditorPlugin(nextProps), { initialProps: makeProps() });
				expect(test.result.current.activationCheckPending).toBe(true);
				await act(async () => { await jest.advanceTimersByTimeAsync(200); });
				expect(check).toHaveBeenCalledTimes(1);

				await act(async () => { await jest.advanceTimersByTimeAsync(3000); });
				expect(setActive).toHaveBeenCalledWith(false);
				expect(test.result.current.activationCheckPending).toBe(false);
				expect(check.mock.calls[0][0].isCancelled()).toBe(false);

				lateReply.resolve();
				await act(async () => { await lateReply.promise; });
				expect(setActive).toHaveBeenLastCalledWith(true);
				test.unmount();
			} finally {
				controller.mockRestore();
				check.mockRestore();
			}
		});
	});

	it('keeps the timed-out webview and resends the current note after a late activation', async () => {
		await runWithFakeTimers(async () => {
			const lateReply = deferred();
			const controllerState = {
				active: true,
				visible: true,
				setActive: jest.fn((active: boolean) => { controllerState.active = active; }),
				onNoteSaveRequested: jest.fn(),
				emitUpdate: jest.fn(),
			};
			const check = jest.spyOn(EditorPluginHandler.prototype, 'emitActivationCheck').mockImplementation(async () => {
				await lateReply.promise;
				controllerState.setActive(true);
			});
			const controller = jest.spyOn(PluginService.instance(), 'viewControllerByViewId').mockReturnValue(controllerState as unknown as WebviewController);

			try {
				const props = makeProps();
				props.activeEditorView = props.plugins.plugin.views.view as PluginEditorViewState;
				props.shownEditorViewIds = ['view'];
				props.formNote = { ...props.formNote, body: 'Note B' };
				const test = renderHook(nextProps => useConnectToEditorPlugin(nextProps), { initialProps: props });
				await act(async () => { await jest.advanceTimersByTimeAsync(200); });
				expect(controllerState.emitUpdate).toHaveBeenCalledWith({ noteId: 'note-1', newBody: 'Note B' });

				await act(async () => { await jest.advanceTimersByTimeAsync(3000); });
				expect(controllerState.setActive).toHaveBeenCalledWith(false);
				expect(test.result.current.activationCheckPending).toBe(false);
				expect(test.result.current.preservedEditorViewId).toBe('view');
				test.rerender({
					...props,
					activeEditorView: null,
					shownEditorViewIds: [],
					formNote: { ...props.formNote, body: 'Note B edited during fallback' },
				});

				lateReply.resolve();
				await act(async () => { await lateReply.promise; });
				await act(async () => { await jest.advanceTimersByTimeAsync(200); });
				expect(controllerState.emitUpdate).toHaveBeenCalledTimes(2);
				expect(controllerState.emitUpdate).toHaveBeenLastCalledWith({ noteId: 'note-1', newBody: 'Note B edited during fallback' });
				test.rerender({ ...props, effectiveNoteId: 'note-2' });
				expect(test.result.current.preservedEditorViewId).toBeNull();
				test.unmount();
			} finally {
				controller.mockRestore();
				check.mockRestore();
			}
		});
	});

	it('does not mark an update delivered to a closed view after late activation', async () => {
		await runWithFakeTimers(async () => {
			const lateReply = deferred();
			const controllerState = {
				active: false,
				visible: false,
				setActive: jest.fn((active: boolean) => { controllerState.active = active; }),
				onNoteSaveRequested: jest.fn(),
				emitUpdate: jest.fn(),
			};
			const check = jest.spyOn(EditorPluginHandler.prototype, 'emitActivationCheck').mockImplementation(async () => {
				await lateReply.promise;
				controllerState.setActive(true);
			});
			const controller = jest.spyOn(PluginService.instance(), 'viewControllerByViewId').mockReturnValue(controllerState as unknown as WebviewController);

			try {
				const props = makeProps();
				props.plugins = pluginStates(false);
				props.formNote = { ...props.formNote, body: 'Note B' };
				const test = renderHook(nextProps => useConnectToEditorPlugin(nextProps), { initialProps: props });
				await act(async () => { await jest.advanceTimersByTimeAsync(3200); });
				expect(controllerState.setActive).toHaveBeenCalledWith(false);

				lateReply.resolve();
				await act(async () => { await lateReply.promise; });
				await act(async () => { await jest.advanceTimersByTimeAsync(200); });
				expect(controllerState.emitUpdate).not.toHaveBeenCalled();

				controllerState.visible = true;
				const reopenedPlugins = pluginStates();
				test.rerender({
					...props,
					plugins: reopenedPlugins,
					activeEditorView: reopenedPlugins.plugin.views.view as PluginEditorViewState,
					shownEditorViewIds: ['view'],
				});
				await act(async () => { await jest.advanceTimersByTimeAsync(200); });
				expect(controllerState.emitUpdate).toHaveBeenCalledWith({ noteId: 'note-1', newBody: 'Note B' });
				test.unmount();
			} finally {
				controller.mockRestore();
				check.mockRestore();
			}
		});
	});

	it('starts a fresh check when returning to a note whose previous check timed out', async () => {
		await runWithFakeTimers(async () => {
			const firstAReply = deferred();
			const bReply = deferred();
			const secondAReply = deferred();
			let aCheckCount = 0;
			const check = jest.spyOn(EditorPluginHandler.prototype, 'emitActivationCheck').mockImplementation(({ noteId }) => {
				if (noteId === 'note-1') return ++aCheckCount === 1 ? firstAReply.promise : secondAReply.promise;
				return bReply.promise;
			});
			const setActive = jest.fn();
			const controller = jest.spyOn(PluginService.instance(), 'viewControllerByViewId').mockReturnValue({ setActive } as unknown as WebviewController);

			try {
				const props = makeProps();
				const test = renderHook(nextProps => useConnectToEditorPlugin(nextProps), { initialProps: props });
				await act(async () => { await jest.advanceTimersByTimeAsync(200); });
				await act(async () => { await jest.advanceTimersByTimeAsync(3000); });
				expect(test.result.current.activationCheckPending).toBe(false);
				expect(setActive).toHaveBeenCalledTimes(1);

				test.rerender({ ...props, effectiveNoteId: 'note-2', formNote: { ...props.formNote, id: 'note-2' } });
				await act(async () => { await jest.advanceTimersByTimeAsync(200); });
				expect(check).toHaveBeenCalledTimes(2);
				expect(test.result.current.activationCheckPending).toBe(true);

				test.rerender(props);
				expect(test.result.current.activationCheckPending).toBe(true);
				expect(check.mock.calls[1][0].isCancelled()).toBe(true);

				await act(async () => { await jest.advanceTimersByTimeAsync(200); });
				expect(setActive).toHaveBeenCalledTimes(1);
				expect(check).toHaveBeenCalledTimes(3);
				expect(test.result.current.activationCheckPending).toBe(true);

				await act(async () => { await jest.advanceTimersByTimeAsync(3000); });
				expect(setActive).toHaveBeenCalledTimes(2);
				expect(test.result.current.activationCheckPending).toBe(false);

				firstAReply.resolve();
				bReply.resolve();
				secondAReply.resolve();
				await act(async () => { await Promise.all([firstAReply.promise, bReply.promise, secondAReply.promise]); });
				test.unmount();
			} finally {
				controller.mockRestore();
				check.mockRestore();
			}
		});
	});
});
