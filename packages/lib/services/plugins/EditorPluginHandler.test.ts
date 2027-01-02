import { runWithFakeTimers } from '../../testing/test-utils';
import EditorPluginHandler from './EditorPluginHandler';
import type PluginService from './PluginService';
import WebviewController, { ContainerType } from './WebviewController';
import type { PluginStore } from './ViewController';

describe('EditorPluginHandler', () => {
	it('redelivers an update dropped while the editor view is closed', async () => {
		await runWithFakeTimers(async () => {
			const views: Record<string, Record<string, unknown>> = {};
			const store = {
				getState: () => ({ pluginService: { plugins: { plugin: { views } } } }),
				dispatch: (action: { type: string; view?: Record<string, unknown>; id?: string; name?: string; value?: unknown }) => {
					if (action.type === 'PLUGIN_VIEW_ADD') views.view = action.view;
					if (action.type === 'PLUGIN_VIEW_PROP_SET') views[action.id][action.name] = action.value;
				},
			} as unknown as PluginStore;
			const view = new WebviewController('view', 'plugin', store, '.', ContainerType.Editor, 'window');
			const updates: { noteId: string; newBody: string }[] = [];
			view.onUpdate(event => updates.push(event));
			void view.setOpen(true);
			view.setActive(true);
			const pluginService = { viewControllerByViewId: () => view } as unknown as PluginService;
			const handler = new EditorPluginHandler(pluginService, jest.fn());
			const update = { noteId: 'note-b', newBody: 'Body B' };

			handler.emitUpdate(update, ['view']);
			void view.setOpen(false);
			await jest.advanceTimersByTimeAsync(200);
			expect(updates).toEqual([]);

			void view.setOpen(true);
			handler.emitUpdate(update, ['view']);
			await jest.advanceTimersByTimeAsync(200);
			expect(updates).toEqual([update]);

			handler.emitUpdate(update, ['view']);
			await jest.advanceTimersByTimeAsync(200);
			expect(updates).toEqual([update]);
		});
	});
});
