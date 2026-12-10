import { StyleProp, ViewStyle } from 'react-native';
import { WebViewErrorEvent, WebViewSharedProps } from 'react-native-webview/lib/WebViewTypes';

export interface WebViewControl {
	// Evaluate the given [script] in the context of the page.
	// Unlike react-native-webview/WebView, this does not need to return true.
	injectJS(script: string): void;

	// message must be convertible to JSON
	postMessage(message: unknown): void;
}

export type OnMessageEvent = { nativeEvent: { data: string } };

export type OnMessageCallback = (event: OnMessageEvent)=> void;
export type OnErrorCallback = (event: WebViewErrorEvent)=> void;
export type OnLoadCallback = ()=> void;

export interface Props {
	// A name to be associated with the WebView (e.g. NoteEditor)
	// This name should be unique.
	webviewInstanceId: string;
	testID?: string;
	hasPluginScripts?: boolean;

	// Forwarded to RN WebView
	scrollEnabled?: boolean;
	allowFileAccessFromJs?: boolean;
	mixedContentMode?: 'never'|'always';

	// If HTML is still being loaded, [html] should be an empty string.
	html: string;
	css?: string;

	// Initial javascript. Must evaluate to true.
	injectedJavaScript: string;

	style?: StyleProp<ViewStyle>;
	onMessage: OnMessageCallback;
	onError?: OnErrorCallback;
	onLoadStart?: OnLoadCallback;
	onLoadEnd?: OnLoadCallback;
	onScroll?: WebViewSharedProps['onScroll'];
	onScrollInput?: ()=> void;

	// Defaults to the resource directory
	baseDirectory?: string;

	// On iOS, the WebView can only read files inside this directory, which must contain
	// `baseDirectory`. Defaults to `baseDirectory`.
	readAccessDirectory?: string;
}

export const scrollInputMessage = 'extended-webview-scroll-input';
export const scrollInputScript = `
	if (!window.joplinScrollInputTracked) {
		window.joplinScrollInputTracked = true;
		let scrollInputReported = false;
		const reportScrollInput = () => {
			window.joplinUserScrollInput = true;
			if (scrollInputReported) return;
			scrollInputReported = true;
			window.ReactNativeWebView.postMessage('${scrollInputMessage}');
		};
		window.addEventListener('touchmove', reportScrollInput, { passive: true, capture: true });
		window.addEventListener('wheel', reportScrollInput, { passive: true, capture: true });
		window.addEventListener('pointermove', event => {
			if (event.buttons) reportScrollInput();
		}, { passive: true, capture: true });
		window.addEventListener('keydown', event => {
			if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(event.key)) reportScrollInput();
		}, true);
	}
`;
