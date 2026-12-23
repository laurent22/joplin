
import { RefObject, useMemo } from 'react';
import { CommandValue, DropCommandValue, ScrollToTextValue } from '../../../utils/types';
import { NoteViewerControl } from '../../../../NoteTextViewer';
import { commandAttachFileToBody } from '../../../utils/resourceHandling';
import { _ } from '@joplin/lib/locale';
import dialogs from '../../../../dialogs';
import { EditorCommandType, UserEventSource } from '@joplin/editor/types';
import Logger from '@joplin/utils/Logger';
import CodeMirrorControl from '@joplin/editor/CodeMirror/CodeMirrorControl';
import { MarkupLanguage } from '@joplin/renderer';
import { focus } from '@joplin/lib/utils/focusHandler';
import { FocusElementOptions } from '../../../../../commands/focusElement';

const logger = Logger.create('CodeMirror 6 commands');

interface Props {
	webviewRef: RefObject<NoteViewerControl>;
	editorRef: RefObject<CodeMirrorControl>;
	editorContent: string;

	editorCutText(): Promise<void>;
	editorCopyText(): Promise<void>;
	editorPaste(): Promise<void>;
	selectionRange: { from: number; to: number };

	visiblePanes: string[];
	contentMarkupLanguage: MarkupLanguage;
	resolvingConflict: boolean;
}

const useEditorCommands = (props: Props) => {
	const editorRef = props.editorRef;

	return useMemo(() => {
		const selectedText = () => {
			if (!editorRef.current) return '';
			return editorRef.current.getSelection();
		};

		return {
			dropItems: async (cmd: DropCommandValue) => {
				let pos = cmd.pos && editorRef.current.editor.posAtCoords({ x: cmd.pos.clientX, y: cmd.pos.clientY });
				if (cmd.type === 'notes') {
					const text = cmd.markdownTags.join('\n');
					if ((pos ?? null) !== null) {
						editorRef.current.select(pos, pos);
					}

					editorRef.current.insertText(text, UserEventSource.Drop);
				} else if (cmd.type === 'files') {
					pos ??= props.selectionRange.from;
					if (props.resolvingConflict) {
						editorRef.current.select(pos, pos);
						const markup = await commandAttachFileToBody('', cmd.paths, {
							createFileURL: !!cmd.createFileURL,
							markupLanguage: props.contentMarkupLanguage,
						});
						if (markup) editorRef.current.insertText(markup, UserEventSource.Drop);
						return;
					}
					const newBody = await commandAttachFileToBody(props.editorContent, cmd.paths, {
						createFileURL: !!cmd.createFileURL,
						position: pos,
						markupLanguage: props.contentMarkupLanguage,
					});
					editorRef.current.updateBody(newBody);
				} else {
					logger.warn('CodeMirror: unsupported drop item: ', cmd);
				}
			},
			selectedText: () => {
				return selectedText();
			},
			selectedHtml: () => {
				return selectedText();
			},
			replaceSelection: (value: string) => {
				return editorRef.current.insertText(value);
			},
			textCopy: () => {
				return props.editorCopyText();
			},
			textCut: () => {
				return props.editorCutText();
			},
			textPaste: () => {
				return props.editorPaste();
			},
			textSelectAll: () => {
				return editorRef.current.execCommand(EditorCommandType.SelectAll);
			},
			textLink: async () => {
				const url = await dialogs.prompt(_('Insert Hyperlink'));
				focus('useEditorCommands::textLink', editorRef.current);
				if (url) {
					editorRef.current.wrapSelections('[', `](${url})`);
				}
			},
			insertText: (value: string) => editorRef.current.insertText(value),
			attachFile: async () => {
				if (props.resolvingConflict) {
					const markup = await commandAttachFileToBody('', null, { markupLanguage: props.contentMarkupLanguage });
					if (markup) editorRef.current.insertText(markup);
					return;
				}
				const newBody = await commandAttachFileToBody(
					props.editorContent, null, { position: props.selectionRange.from, markupLanguage: props.contentMarkupLanguage },
				);
				if (newBody) {
					editorRef.current.updateBody(newBody);
				}
			},
			textHorizontalRule: () => editorRef.current.execCommand(EditorCommandType.InsertHorizontalRule),
			'editor.execCommand': (value: CommandValue) => {
				if (!('args' in value)) value.args = [];

				const editorAsRecord = editorRef.current as unknown as Record<string, (...args: unknown[])=> unknown>;
				if (editorAsRecord[value.name]) {
					const result = editorAsRecord[value.name](...value.args);
					return result;
				} else if (editorRef.current.supportsCommand(value.name)) {
					const result = editorRef.current.execCommand(value.name, ...value.args);
					return result;
				} else {
					logger.warn('CodeMirror execCommand: unsupported command: ', value.name);
				}
			},
			'editor.focus': (options?: FocusElementOptions) => {
				if (props.visiblePanes.indexOf('editor') >= 0) {
					focus('useEditorCommands::editor.focus', editorRef.current.editor);
					if (options?.moveCursorToStart) {
						editorRef.current.editor.dispatch({
							selection: { anchor: 0 },
							scrollIntoView: true,
						});
					}
				} else {
					// If we just call focus() then the iframe is focused,
					// but not its content, such that scrolling up / down
					// with arrow keys fails
					props.webviewRef.current.send('focus');
				}
			},
			'viewer.focus': () => {
				if (props.visiblePanes.includes('viewer')) {
					const editorCursorLine = editorRef.current.getCursor().line;
					props.webviewRef.current.focusLine(editorCursorLine);
				} else {
					logger.info('Viewer not focused (not visible).');
				}
			},
			search: () => {
				return editorRef.current.execCommand(EditorCommandType.ShowSearch);
			},
			'editor.scrollToText': (value: ScrollToTextValue) => {
				value = {
					scrollStrategy: 'start',
					...value,
				};

				const valueToMarkdown = (value: ScrollToTextValue) => {
					const conv: Record<typeof value.element, (text: string)=> string> = {
						h1: text => `# ${text}`,
						h2: text => `## ${text}`,
						h3: text => `### ${text}`,
						h4: text => `#### ${text}`,
						h5: text => `##### ${text}`,
						strong: text => `**${text}**`,
						ul: text => `- ${text}`,
					};

					return conv[value.element](value.text);
				};

				return editorRef.current.scrollToText(valueToMarkdown(value), value.scrollStrategy);
			},
		};
	}, [
		props.visiblePanes, props.editorContent, props.editorCopyText, props.editorCutText, props.editorPaste, props.resolvingConflict,
		props.selectionRange,
		props.contentMarkupLanguage,
		props.webviewRef, editorRef,
	]);
};
export default useEditorCommands;
