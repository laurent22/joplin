import { themeStyle } from '@joplin/lib/theme';
import themeToCss from '@joplin/lib/services/style/themeToCss';
import ExtendedWebView from '../ExtendedWebView';
import Setting from '@joplin/lib/models/Setting';
import { editorFont } from '../global-style';

import * as React from 'react';
import { useMemo, useCallback, useRef } from 'react';
import { NativeSyntheticEvent } from 'react-native';

import { EditorProps } from './types';
import { _ } from '@joplin/lib/locale';
import { WebViewErrorEvent } from 'react-native-webview/lib/RNCWebViewNativeComponent';
import Logger from '@joplin/utils/Logger';
import { OnMessageEvent } from '../ExtendedWebView/types';
import useWebViewSetup from '../../contentScripts/richTextEditorBundle/useWebViewSetup';
import CommandService from '@joplin/lib/services/CommandService';
import shim from '@joplin/lib/shim';
import { EditorEvent, EditorEventType } from '@joplin/editor/events';

const logger = Logger.create('RichTextEditor');

function useCss(themeId: number, editorCss: string, fontFamilyId: number): string {
	return useMemo(() => {
		const theme = themeStyle(themeId);
		const themeVariableCss = themeToCss(theme);
		const font = editorFont(fontFamilyId);
		const fontFamily = font ? `${font === 'monospace' ? font : JSON.stringify(font)}, sans-serif` : 'sans-serif';
		return `
			${themeVariableCss}
			${editorCss}

			:root {
				background-color: ${theme.backgroundColor};
				font-size: 13pt;
			}

			body {
				margin: 0;
				height: 100vh;
				/* Prefer 100% -- 100vw shows an unnecessary horizontal scrollbar in Google Chrome (desktop). */
				width: 100%;
				box-sizing: border-box;

				padding-left: 4px;
				padding-right: 4px;
				padding-bottom: 1px;
				padding-top: 10px;

				font-family: ${fontFamily} !important;
			}

			.RichTextEditor {
				/* Relatively positioning the editor container causes absolutely-positioned
				   elements to be positioned relative to Rich Text Editor's container,
				   rather than the body. This fixes an alignment issue involving button overlays. */
				position: relative;
			}
		`;
	}, [themeId, editorCss, fontFamilyId]);
}

function useHtml(initialCss: string): string {
	const cssRef = useRef(initialCss);
	cssRef.current = initialCss;

	return useMemo(() => `
		<!DOCTYPE html>
		<html>
			<head>
				<meta charset="UTF-8">
				<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1">
				<title>${_('Note editor')}</title>
			</head>
			<body>
				<div class="RichTextEditor" style="height:100%;" autocapitalize="on"></div>
			</body>
		</html>
	`, []);
}

const onPostMessage = async (message: string) => {
	try {
		await CommandService.instance().execute('openItem', message);
	} catch (error) {
		void shim.showErrorDialog(`postMessage failed: ${message}`);
	}
};

const RichTextEditor: React.FC<EditorProps> = props => {
	const webviewRef = props.webviewRef;
	const userScrolledRef = useRef(false);
	const onEditorEvent = useCallback((event: EditorEvent) => {
		// Restoring the position emits scrollend, so wait for a user gesture before saving it.
		if (event.kind === EditorEventType.Scroll && !userScrolledRef.current) return;
		props.onEditorEvent(event);
	}, [props.onEditorEvent]);
	const onScrollInput = useCallback(() => {
		userScrolledRef.current = true;
	}, []);

	const editorWebViewSetup = useWebViewSetup({
		parentElementClassName: 'RichTextEditor',
		onEditorEvent,
		initialText: props.initialText,
		noteId: props.noteId,
		settings: props.editorSettings,
		globalSearch: props.globalSearch,
		webviewRef,
		themeId: props.themeId,
		pluginStates: props.plugins,
		noteResources: props.noteResources,
		initialSelection: props.initialSelection,
		initialScroll: props.initialScroll,
		onPostMessage: onPostMessage,
		onAttachFile: props.onAttach,
	});

	props.editorRef.current = editorWebViewSetup.api;

	const injectedJavaScript = `
		window.onerror = (message, source, lineno) => {
			console.error(message);
			window.ReactNativeWebView.postMessage(
				"error: " + message + " in file://" + source + ", line " + lineno
			);
		};
		window.onunhandledrejection = (event) => {
			window.ReactNativeWebView.postMessage(
				"error: Unhandled promise rejection: " + event
			);
		};
		
		try {
			${editorWebViewSetup.pageSetup.js}
		} catch (e) {
			console.error('Setup error: ', e);
			window.ReactNativeWebView.postMessage("error:" + e.message + ": " + JSON.stringify(e))
		}

		true;
	`;

	const css = useCss(props.themeId, editorWebViewSetup.pageSetup.css, Setting.value('style.editor.fontFamily') as number);
	const html = useHtml(css);

	const onMessage = useCallback((event: OnMessageEvent) => {
		const data = event.nativeEvent.data;

		if (typeof data === 'string' && data.indexOf('error:') === 0) {
			logger.error('Rich Text Editor error', data);
			return;
		}

		editorWebViewSetup.webViewEventHandlers.onMessage(event);
	}, [editorWebViewSetup]);
	const onLoadEnd = useCallback(() => {
		editorWebViewSetup.webViewEventHandlers.onLoadEnd();
		props.onLoadEnd?.();
	}, [editorWebViewSetup, props.onLoadEnd]);

	const onError = useCallback((event: NativeSyntheticEvent<WebViewErrorEvent>) => {
		logger.error(`Load error: Code ${event.nativeEvent.code}: ${event.nativeEvent.description}`);
	}, []);

	return (
		<ExtendedWebView
			ref={webviewRef}
			webviewInstanceId='RichTextEditor'
			testID='RichTextEditor'
			scrollEnabled={true}
			html={html}
			injectedJavaScript={injectedJavaScript}
			css={css}
			hasPluginScripts={false}
			onMessage={onMessage}
			onLoadEnd={onLoadEnd}
			onError={onError}
			onScrollInput={onScrollInput}
		/>
	);
};

export default RichTextEditor;
