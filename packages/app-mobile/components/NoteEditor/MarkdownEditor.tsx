import { themeStyle } from '@joplin/lib/theme';
import themeToCss from '@joplin/lib/services/style/themeToCss';
import ExtendedWebView from '../ExtendedWebView';

import * as React from 'react';
import { useMemo, useCallback, useEffect, useRef } from 'react';
import { NativeSyntheticEvent, Platform } from 'react-native';

import { EditorProps } from './types';
import { _ } from '@joplin/lib/locale';
import { WebViewErrorEvent } from 'react-native-webview/lib/RNCWebViewNativeComponent';
import { WebViewSharedProps } from 'react-native-webview/lib/WebViewTypes';
import { EditorEvent, EditorEventType } from '@joplin/editor/events';
import Logger from '@joplin/utils/Logger';
import { OnMessageEvent } from '../ExtendedWebView/types';
import useWebViewSetup from '../../contentScripts/markdownEditorBundle/useWebViewSetup';

const logger = Logger.create('MarkdownEditor');

function useCss(themeId: number): string {
	return useMemo(() => {
		const theme = themeStyle(themeId);
		const themeVariableCss = themeToCss(theme);
		return `
			${themeVariableCss}

			:root {
				background-color: ${theme.backgroundColor};
			}

			body {
				margin: 0;
				/* Prefer 100% -- 100vw shows an unnecessary horizontal scrollbar in Google Chrome (desktop). */
				width: 100%;
				padding: 0;

				font-size: 13pt;
			}

			body > .CodeMirror {
				padding-left: 1px;
				padding-right: 1px;
				padding-bottom: 1px;
				padding-top: 10px;
				/* Padding contributes to the height */
				box-sizing: border-box;

				/* Tapping anywhere in an empty note should focus the editor. This style ensures that the
				   editor wrapper is large enough for this to happen. */
				min-height: 100vh;
			}

			* {
				scrollbar-width: thin;
				scrollbar-color: rgba(100, 100, 100, 0.7) rgba(0, 0, 0, 0.1);
			}

			@supports selector(::-webkit-scrollbar) {
				*::-webkit-scrollbar {
					width: 7px;
					height: 7px;
				}

				*::-webkit-scrollbar-corner {
					background: none;
				}

				*::-webkit-scrollbar-track {
					border: none;
				}

				*::-webkit-scrollbar-thumb {
					background: rgba(100, 100, 100, 0.3);
					border-radius: 5px;
				}

				*::-webkit-scrollbar-track:hover {
					background: rgba(0, 0, 0, 0.1);
				}

				*::-webkit-scrollbar-thumb:hover {
					background: rgba(100, 100, 100, 0.7);
				}

				* {
					scrollbar-width: unset;
					scrollbar-color: unset;
				}
			}
		`;
	}, [themeId]);
}

function useHtml(): string {
	return useMemo(() => `
		<!DOCTYPE html>
		<html>
			<head>
				<meta charset="UTF-8">
				<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1">
				<title>${_('Note editor')}</title>
				<style>
					/* For better scrolling on iOS (working scrollbar) we use external, rather than internal,
						scrolling. */
					.cm-scroller {
						overflow: none;
					}
				</style>
			</head>
			<body>
				<div class="CodeMirror" autocapitalize="on"></div>
			</body>
		</html>
	`, []);
}

const MarkdownEditor: React.FC<EditorProps> = props => {
	const webviewRef = props.webviewRef;
	const restoringScrollRef = useRef(!!props.initialMarkdownScroll && !props.noteHash);
	const userScrolledRef = useRef(false);
	const activeScrollSourceRef = useRef(props.initialMarkdownScroll?.source === 'editor' && props.initialMarkdownScroll.fraction > 0
		|| props.initialMarkdownScroll?.source === 'webview' && props.initialMarkdownScroll.scrollTop > 0
		? props.initialMarkdownScroll.source : undefined);
	const activeRef = useRef(true);
	useEffect(() => {
		activeRef.current = true;
		return () => {
			activeRef.current = false;
		};
	}, []);
	useEffect(() => {
		if (props.noteHash) {
			restoringScrollRef.current = false;
		}
	}, [props.noteHash]);
	const onEditorEvent = useCallback((event: EditorEvent) => {
		if (event.kind === EditorEventType.Scroll) {
			if (!activeRef.current || restoringScrollRef.current || Platform.OS !== 'web') return;
			if (event.fraction === 0 && activeScrollSourceRef.current !== 'editor') return;
			activeScrollSourceRef.current = 'editor';
		}
		props.onEditorEvent(event);
	}, [props.onEditorEvent]);

	const editorWebViewSetup = useWebViewSetup({
		initialSelection: props.initialSelection,
		initialMarkdownScroll: props.initialMarkdownScroll,
		noteHash: props.noteHash,
		globalSearch: props.globalSearch,
		onEditorEvent,
		onAttachFile: props.onAttach,
		editorOptions: {
			parentElementOrClassName: 'CodeMirror',
			initialText: props.initialText,
			initialNoteId: props.noteId,
			settings: props.editorSettings,
		},
		webviewRef,
		pluginStates: props.plugins,
	});

	props.editorRef.current = editorWebViewSetup.api.mainEditor;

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

	const css = useCss(props.themeId);
	const html = useHtml();

	const onMessage = useCallback((event: OnMessageEvent) => {
		const data = event.nativeEvent.data;
		if (data === 'markdown-scroll-restored') {
			restoringScrollRef.current = false;
			return;
		}

		if (typeof data === 'string' && data.indexOf('error:') === 0) {
			restoringScrollRef.current = false;
			logger.error('CodeMirror error', data);
			return;
		}

		editorWebViewSetup.webViewEventHandlers.onMessage(event);
	}, [editorWebViewSetup]);
	const onLoadEnd = useCallback(() => {
		if (!activeRef.current) return;
		editorWebViewSetup.webViewEventHandlers.onLoadEnd();
		props.onLoadEnd?.();
	}, [editorWebViewSetup, props.onLoadEnd]);

	const onError = useCallback((event: NativeSyntheticEvent<WebViewErrorEvent>) => {
		if (!activeRef.current) return;
		restoringScrollRef.current = false;
		logger.error(`Load error: Code ${event.nativeEvent.code}: ${event.nativeEvent.description}`);
	}, []);
	const onScroll = useCallback<NonNullable<WebViewSharedProps['onScroll']>>((event) => {
		if (!activeRef.current || restoringScrollRef.current || (Platform.OS !== 'web' && !userScrolledRef.current)) return;
		const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
		const maxScroll = contentSize.height - layoutMeasurement.height;
		if (maxScroll > 0) {
			const scrollTop = Math.max(0, Math.min(maxScroll, contentOffset.y));
			if (Platform.OS === 'web') {
				if (scrollTop === 0 && activeScrollSourceRef.current !== 'webview') return;
				activeScrollSourceRef.current = 'webview';
			}
			props.onEditorEvent({
				kind: EditorEventType.Scroll,
				fraction: scrollTop / maxScroll,
				webViewScrollTop: scrollTop,
			});
		}
	}, [props.onEditorEvent]);
	const onScrollInput = useCallback(() => {
		userScrolledRef.current = true;
		restoringScrollRef.current = false;
	}, []);
	const onProgrammaticScroll = useCallback(() => {
		webviewRef.current?.injectJS('window.joplinUserScrollInput = true;');
		onScrollInput();
	}, [webviewRef, onScrollInput]);
	useEffect(() => {
		if (!props.programmaticScrollRef) return undefined;
		props.programmaticScrollRef.current = onProgrammaticScroll;
		return () => {
			props.programmaticScrollRef.current = null;
		};
	}, [props.programmaticScrollRef, onProgrammaticScroll]);

	return (
		<ExtendedWebView
			ref={webviewRef}
			webviewInstanceId='MarkdownEditor'
			testID='MarkdownEditor'
			scrollEnabled={true}
			html={html}
			injectedJavaScript={injectedJavaScript}
			css={css}
			hasPluginScripts={editorWebViewSetup.hasPlugins}
			onMessage={onMessage}
			onLoadEnd={onLoadEnd}
			onError={onError}
			onScroll={onScroll}
			onScrollInput={onScrollInput}
		/>
	);
};

export default MarkdownEditor;
