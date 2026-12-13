import { act, renderHook, waitFor } from '@testing-library/react';
import EditorPluginHandler from '@joplin/lib/services/plugins/EditorPluginHandler';
import { PluginStates } from '@joplin/lib/services/plugins/reducer';
import { ContainerType } from '@joplin/lib/services/plugins/WebviewController';
import { defaultWindowId } from '@joplin/lib/reducer';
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
			expect(test.result.current).toBe(true);
			await waitFor(() => expect(check).toHaveBeenCalledWith(expect.objectContaining({ noteId: 'note-1' })));
			expect(test.result.current).toBe(true);

			await act(async () => { firstCheck.resolve(); await firstCheck.promise; });
			await waitFor(() => expect(test.result.current).toBe(false));

			test.rerender({ ...props, effectiveNoteId: 'note-2' });
			expect(test.result.current).toBe(true);
			await waitFor(() => expect(check).toHaveBeenCalledWith(expect.objectContaining({ noteId: 'note-2' })));
			expect(test.result.current).toBe(true);

			await act(async () => { secondCheck.resolve(); await secondCheck.promise; });
			await waitFor(() => expect(test.result.current).toBe(false));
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
		expect(test.result.current).toBe(false);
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
			expect(test.result.current).toBe(true);

			await act(async () => { firstCheck.resolve(); await firstCheck.promise; });
			await waitFor(() => expect(check).toHaveBeenCalledWith(expect.objectContaining({ noteId: 'note-2' })));
			await waitFor(() => expect(test.result.current).toBe(false));
			test.unmount();
		} finally {
			check.mockRestore();
		}
	});
});
