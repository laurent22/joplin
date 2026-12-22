/** @jest-environment jsdom */
import { runPlugin, stopPlugin } from './startStopPlugin';

// A function declaration, since jest.mock() calls are hoisted above it
function mockMessenger() {
	return class {
		public remoteApi = {};
		public setIsChainedMessenger = jest.fn();
		public setLocalInterface = jest.fn();
		public closeConnection = jest.fn();
	};
}
jest.mock('../../../utils/ipc/WebViewToRNMessenger', () => mockMessenger());
jest.mock('@joplin/lib/utils/ipc/WindowMessenger', () => mockMessenger());

let pendingLoads: (()=> void)[] = [];

class MockXMLHttpRequest {
	public onload: ()=> void;
	public responseText = '';
	public open() {}
	public send() {
		pendingLoads.push(() => this.onload());
	}
}

const startPlugin = (pluginId: string) => runPlugin('', '/plugin/index.js', `channel-${pluginId}`, pluginId);

const finishLoading = () => {
	for (const onLoad of pendingLoads.splice(0)) onLoad();
};

describe('startStopPlugin', () => {
	beforeEach(() => {
		window.XMLHttpRequest = MockXMLHttpRequest as unknown as typeof XMLHttpRequest;
		document.body.innerHTML = '';
		pendingLoads = [];
	});

	test('should not start a plugin that was stopped while its script was loading', async () => {
		const running = startPlugin('a');
		await stopPlugin('a');
		finishLoading();
		await running;
		expect(document.querySelectorAll('iframe')).toHaveLength(0);
	});

	test('should start a plugin once if it was stopped and started again while its script was loading', async () => {
		const first = startPlugin('b');
		await stopPlugin('b');
		const second = startPlugin('b');
		finishLoading();
		await Promise.all([first, second]);
		expect(document.querySelectorAll('iframe')).toHaveLength(1);
	});
});
