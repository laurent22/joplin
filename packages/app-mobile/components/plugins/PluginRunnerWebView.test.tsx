import * as React from 'react';
import { mockMobilePlatform, setupDatabaseAndSynchronizer, switchClient } from '@joplin/lib/testing/test-utils';
import { AppState } from '../../utils/types';
import { Store } from 'redux';
import createMockReduxStore from '../../utils/testing/createMockReduxStore';
import setupGlobalStore from '../../utils/testing/setupGlobalStore';
import PluginRunnerWebView from './PluginRunnerWebView';
import TestProviderStack from '../testing/TestProviderStack';
import { act, render, screen, waitFor } from '../../utils/testing/testingLibrary';
import createTestPlugin from '@joplin/lib/testing/plugins/createTestPlugin';
import getWebViewDomById from '../../utils/testing/getWebViewDomById';
import Setting from '@joplin/lib/models/Setting';
import PluginService from '@joplin/lib/services/plugins/PluginService';
import CommandService from '@joplin/lib/services/CommandService';
import { MobilePlatform } from '@joplin/lib/shim';
import Clipboard from '@react-native-clipboard/clipboard';

let store: Store<AppState>;

interface WrapperProps { }

const WrappedPluginRunnerWebView: React.FC<WrapperProps> = _props => {
	return <TestProviderStack store={store}>
		<PluginRunnerWebView/>
	</TestProviderStack>;
};

const defaultManifestProperties = {
	manifest_version: 1,
	version: '0.1.0',
	app_min_version: '2.3.4',
	platforms: ['desktop', 'mobile'],
	name: 'Some plugin name',
};

type PluginSlice = { manifest: { id: string } };
const waitForPluginToLoad = (plugin: PluginSlice) => {
	return waitFor(async () => {
		expect(PluginService.instance().pluginById(plugin.manifest.id)).toBeTruthy();
	});
};

const webViewId = 'joplin__PluginDialogWebView';
const getUserWebViewDom = () => getWebViewDomById(webViewId);

describe('PluginRunnerWebView', () => {
	beforeEach(async () => {
		await setupDatabaseAndSynchronizer(0);
		await switchClient(0);

		store = createMockReduxStore();
		setupGlobalStore(store);
		Setting.setValue('plugins.pluginSupportEnabled', true);
	});

	test('should load a plugin that shows a dialog', async () => {
		const testPlugin = await createTestPlugin({
			...defaultManifestProperties,
			id: 'org.joplinapp.dialog-test',
		}, {
			onStart: `
				const dialogs = joplin.views.dialogs;
				const dialogHandle = await dialogs.create('test-dialog');
				await dialogs.setHtml(
					dialogHandle,
					'<h1>Test!</h1>',
				);
				await joplin.views.dialogs.open(dialogHandle)
			`,
		});
		render(<WrappedPluginRunnerWebView/>);
		await waitForPluginToLoad(testPlugin);

		// Should show the dialog
		await waitFor(async () => {
			const dom = await getUserWebViewDom();
			expect(dom.querySelector('h1').textContent).toBe('Test!');
		});
	});

	test('should load a plugin that adds a panel', async () => {
		const testPlugin = await createTestPlugin({
			...defaultManifestProperties,
			id: 'org.joplinapp.panel-test',
		}, {
			onStart: `
				const panels = joplin.views.panels;
				const handle = await panels.create('test-panel');
				await panels.setHtml(
					handle,
					'<h1>Panel content</h1><p>Test</p>',
				);

				const commands = joplin.commands;
				await commands.register({
					name: 'hideTestPanel',
					label: 'Hide the test plugin panel',
					execute: async () => {
						await panels.hide(handle);
					},
				});

				await commands.register({
					name: 'showTestPanel',
					execute: async () => {
						await panels.show(handle);
					},
				});
			`,
		});
		render(<WrappedPluginRunnerWebView/>);
		await waitForPluginToLoad(testPlugin);

		act(() => {
			store.dispatch({ type: 'SET_PLUGIN_PANELS_DIALOG_VISIBLE', visible: true });
		});

		const expectPanelVisible = async () => {
			const dom = await getUserWebViewDom();
			await waitFor(async () => {
				expect(dom.querySelector('h1').textContent).toBe('Panel content');
			});
		};
		await expectPanelVisible();

		// Should hide the panel
		await act(() => CommandService.instance().execute('hideTestPanel'));
		await waitFor(() => {
			expect(screen.queryByTestId('webViewId')).toBeNull();
		});

		// Should show the panel again
		await act(() => CommandService.instance().execute('showTestPanel'));
		await expectPanelVisible();
	});

	test.each([
		{ platform: MobilePlatform.Android, expectedResult: 'Test', expectedClipboard: 'Test' },
		// Clipboard access is denied on iOS. The App Store guidelines prohibit exposing "native platform APIs" to plugins
		// without permission from Apple (section 4.7, accessed December 15, 2026).
		{ platform: MobilePlatform.Ios, expectedResult: expect.stringContaining('Not available on iOS'), expectedClipboard: '' },
	])('plugins should only be able to access the clipboard on supported platforms ($platform)', async ({ platform, expectedResult, expectedClipboard }) => {
		let clipboardText = '';
		const setStringMock = jest
			.mocked(Clipboard.setString)
			.mockImplementation(text => { clipboardText = text; });
		const getStringMock = jest
			.mocked(Clipboard.getString)
			.mockImplementation(async () => clipboardText);

		const { reset } = mockMobilePlatform(platform);
		try {
			// PluginService and CommandService keep their state between tests
			const commandName = `testClipboard_${platform}`;
			await createTestPlugin({
				...defaultManifestProperties,
				id: `org.joplinapp.clipboard-test-${platform}`,
			}, {
				onStart: `
					await joplin.commands.register({
						name: ${JSON.stringify(commandName)},
						label: 'Test clipboard',
						execute: async () => {
							try {
								await joplin.clipboard.writeText('Test');
								return await joplin.clipboard.readText();
							} catch (error) {
								return \`Error: \${error}\`;
							}
						},
					});
				`,
			});
			render(<WrappedPluginRunnerWebView/>);
			await waitFor(() => {
				expect(CommandService.instance().commandNames()).toContain(commandName);
			});

			const result = await act(() => CommandService.instance().execute(commandName));
			expect(result).toEqual(expectedResult);
			expect(clipboardText).toBe(expectedClipboard);
		} finally {
			reset();
			getStringMock.mockReset();
			setStringMock.mockReset();
		}
	});
});
