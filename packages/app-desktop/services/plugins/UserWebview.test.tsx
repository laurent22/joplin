import * as React from 'react';
import { act, render } from '@testing-library/react';
import PostMessageService, { MessageParticipant, ResponderComponentType } from '@joplin/lib/services/PostMessageService';
import { defaultWindowId } from '@joplin/lib/reducer';
import UserWebview from './UserWebview';

jest.mock('./hooks/useThemeCss', () => () => '');
jest.mock('./hooks/useScriptLoader', () => () => {});

describe('UserWebview', () => {
	test('keeps a hidden editor iframe mounted and able to receive plugin messages', async () => {
		const props: React.ComponentProps<typeof UserWebview> = {
			viewId: 'editor-view', pluginId: 'plugin', themeId: 1, html: '<div></div>', scripts: [],
		};
		const test = render(<UserWebview {...props}/>);
		const iframe = test.container.querySelector('iframe');

		act(() => {
			window.dispatchEvent(new MessageEvent('message', {
				data: { target: 'postMessageService.registerViewMessageHandler' },
				source: iframe.contentWindow,
			}));
		});

		test.rerender(<UserWebview {...props} isHidden={true}/>);
		expect(test.container.querySelector('iframe')).toBe(iframe);
		expect(iframe.style.visibility).toBe('hidden');

		const postMessage = jest.spyOn(iframe.contentWindow, 'postMessage');
		await act(async () => {
			await PostMessageService.instance().postMessage({
				pluginId: 'plugin', windowId: defaultWindowId, contentScriptId: '', viewId: props.viewId,
				from: MessageParticipant.Plugin, to: MessageParticipant.UserWebview,
				id: 'message-1', content: { noteId: 'B' },
			});
		});
		expect(postMessage).toHaveBeenCalledWith({
			target: 'webview', name: 'postMessageService.plugin_message', args: { message: { noteId: 'B' } },
		}, '*');

		test.rerender(<UserWebview {...props} isHidden={false}/>);
		expect(test.container.querySelector('iframe')).toBe(iframe);
		expect(iframe.style.visibility).toBe('');
		postMessage.mockRestore();
		test.unmount();
		PostMessageService.instance().unregisterViewMessageHandler(ResponderComponentType.UserWebview, props.viewId);
	});
});
