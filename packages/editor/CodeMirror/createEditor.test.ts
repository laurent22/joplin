/**
 * @jest-environment jsdom
 */

import createEditor from './createEditor';
import Setting from '@joplin/lib/models/Setting';
import { forceParsing } from '@codemirror/language';
import loadLanguages from './testing/loadLanguages';

import { expect, describe, it } from '@jest/globals';
import createEditorSettings from '../testing/createEditorSettings';
import { ContentScriptLoadOptions } from '../types';

const getMockContentScriptSource = (context: ContentScriptLoadOptions) => {
	return {
		sourceJs: `
			${context.contentScriptStartJs}
			exports.default = context => {
				context.postMessage(context.pluginId);
				return {};
			};
			${context.contentScriptEndJs}
		`,
	};
};

describe('createEditor', () => {
	beforeAll(() => {
		jest.useFakeTimers();

		for (const scriptContainer of document.querySelectorAll('#joplin-plugin-scripts-container')) {
			scriptContainer.remove();
		}
	});

	// This checks for a regression -- occasionally, when updating packages,
	// syntax highlighting in the CodeMirror editor stops working. This is usually
	// fixed by
	// 1. removing all `@codemirror/` and `@lezer/` dependencies from yarn.lock,
	// 2. upgrading all CodeMirror packages to the latest versions in package.json, and
	// 3. re-running `yarn install`.
	//
	// See https://github.com/laurent22/joplin/issues/7253
	it('should give headings a different style', async () => {
		const headerLineText = '# Testing...';
		const initialText = `${headerLineText}\nThis is a test.`;
		const editorSettings = createEditorSettings(Setting.THEME_LIGHT);

		await loadLanguages();
		const editor = createEditor(document.body, {
			initialText,
			initialNoteId: '',
			settings: editorSettings,
			onEvent: _event => {},
			onLogMessage: _message => {},
			onLocalize: input => input,
			onPasteFile: null,
			resolveImageSrc: src => Promise.resolve(src),
		});

		// Force the generation of the syntax tree now.
		forceParsing(editor.editor);

		const headerLine = document.body.querySelector('.cm-headerLine')!;
		expect(headerLine.textContent).toBe(headerLineText);
		expect(getComputedStyle(headerLine).fontSize).toBe('1.5em');

		// CodeMirror nests the tag that styles the header within .cm-headerLine:
		//  <div class='cm-headerLine'><span class='someclass'>Testing...</span></div>
		const headerLineContent = document.body.querySelectorAll('.cm-headerLine > span');
		expect(headerLineContent.length).toBeGreaterThanOrEqual(1);

		// Cleanup
		editor.remove();
	});

	test.each([
		Setting.THEME_LIGHT,
		Setting.THEME_DARK,
	])('should distinguish bold text within headings from the rest of the heading text (theme %i)', async themeId => {
		// Regression test for https://github.com/laurent22/joplin/issues/17440
		const initialText = '# Heading with **bold** text\n\nA paragraph with **bold** text.';
		const editorSettings = createEditorSettings(themeId);

		await loadLanguages();
		const editor = createEditor(document.body, {
			initialText,
			initialNoteId: '',
			settings: editorSettings,
			onEvent: _event => {},
			onLogMessage: _message => {},
			onLocalize: input => input,
			onPasteFile: null,
			resolveImageSrc: src => Promise.resolve(src),
		});

		// Force the generation of the syntax tree now.
		forceParsing(editor.editor);

		const headingLine = document.body.querySelector('.cm-headerLine')!;
		const findBoldSpan = (container: Element) => {
			return Array.from(container.querySelectorAll('.tok-strong')).find(span => {
				return span.textContent.includes('bold');
			});
		};

		const headingBold = findBoldSpan(headingLine)!;
		expect(headingBold).toBeDefined();

		// Headings are bold, so bold text within them must use a relative weight
		// that resolves heavier than the heading text itself (700 -> 900).
		expect(getComputedStyle(headingLine).fontWeight).toBe('bold');
		expect(getComputedStyle(headingBold).fontWeight).toBe('bolder');

		const paragraphLine = Array.from(document.body.querySelectorAll('.cm-line')).find(line => {
			return line.textContent.startsWith('A paragraph');
		})!;
		const paragraphBold = findBoldSpan(paragraphLine)!;
		expect(paragraphBold).toBeDefined();

		// Check the generated rule directly: getComputedStyle throws in jsdom for
		// non-heading spans, since their first class is the generated (non-ASCII)
		// theme class, which the selector engine can't handle while evaluating
		// the editor's :has() rule. Outside headings `bolder` resolves to the
		// same weight as `bold`, so regular bold text is unaffected.
		const boldRules: CSSStyleRule[] = [];
		for (const sheet of Array.from(document.styleSheets)) {
			for (const rule of Array.from(sheet.cssRules)) {
				if ('selectorText' in rule) boldRules.push(rule as CSSStyleRule);
			}
		}
		const strongRule = boldRules.find(rule => {
			const className = rule.selectorText.replace(/^\./, '');
			return paragraphBold.classList.contains(className) && rule.cssText.includes('font-weight');
		});
		expect(strongRule?.cssText).toContain('font-weight: bolder');

		// Cleanup
		editor.remove();
	});

	it('should support loading plugins', async () => {
		const initialText = '# Test\nThis is a test.';
		const editorSettings = createEditorSettings(Setting.THEME_LIGHT);

		const editor = createEditor(document.body, {
			initialText,
			initialNoteId: '',
			settings: editorSettings,
			onEvent: _event => {},
			onLogMessage: _message => {},
			onLocalize: input => input,
			onPasteFile: null,
			resolveImageSrc: src=>Promise.resolve(src),
		});

		const getContentScriptJs = jest.fn(async (context) => {
			return getMockContentScriptSource(context);
		});
		const postMessageHandler = jest.fn();

		const testPlugin1 = {
			pluginId: 'a.plugin.id',
			contentScriptId: 'a.plugin.id.contentScript',
			loadCssAsset: async (_name: string) => '* { color: red; }',
			contentScriptJs: getContentScriptJs,
			postMessageHandler,
		};
		const testPlugin2 = {
			pluginId: 'another.plugin.id',
			contentScriptId: 'another.plugin.id.contentScript',
			loadCssAsset: async (_name: string) => '...',
			contentScriptJs: getContentScriptJs,
			postMessageHandler,
		};

		// Should be able to load a plugin
		await editor.setContentScripts([
			testPlugin1,
		]);

		// Allow plugins to load
		await jest.runAllTimersAsync();

		// Because plugin loading is done by adding script elements to the document,
		// we test for the presence of these script elements, rather than waiting for
		// them to run.
		expect(document.querySelectorAll('#joplin-plugin-scripts-container script')).toHaveLength(1);

		// Only one script should be present.
		const scriptContainer = document.querySelector('#joplin-plugin-scripts-container');
		expect(scriptContainer.querySelectorAll('script')).toHaveLength(1);

		// Adding another plugin should add another script element
		await editor.setContentScripts([
			testPlugin2, testPlugin1,
		]);
		await jest.runAllTimersAsync();

		// There should now be script elements for each plugin
		expect(scriptContainer.querySelectorAll('script')).toHaveLength(2);

		// Removing the editor should remove the script container
		editor.remove();
		expect(document.querySelectorAll('#joplin-plugin-scripts-container script')).toHaveLength(0);
	});

	it('should support multiple content scripts from the same plugin', async () => {
		const initialText = '# Test\nThis is a test.';
		const editorSettings = createEditorSettings(Setting.THEME_LIGHT);

		const editor = createEditor(document.body, {
			initialText,
			initialNoteId: '',
			settings: editorSettings,
			onEvent: _event => {},
			onLogMessage: _message => {},
			onLocalize: input => input,
			onPasteFile: null,
			resolveImageSrc: src=>Promise.resolve(src),
		});

		const getContentScriptJs = jest.fn(async (context) => {
			return getMockContentScriptSource(context);
		});
		const postMessageHandler = jest.fn();

		const pluginId = 'a.plugin.id';
		const testPlugin1 = {
			pluginId,
			contentScriptId: 'a.plugin.id.contentScript',
			loadCssAsset: async (_name: string) => '',
			contentScriptJs: getContentScriptJs,
			postMessageHandler,
		};
		const testPlugin2 = {
			pluginId,
			contentScriptId: 'another.plugin.id.contentScript',
			loadCssAsset: async (_name: string) => '',
			contentScriptJs: getContentScriptJs,
			postMessageHandler,
		};

		await editor.setContentScripts([
			testPlugin1, testPlugin2,
		]);

		// Allows plugins to load
		await jest.runAllTimersAsync();

		// Should be one script container for each plugin
		expect(document.querySelectorAll('#joplin-plugin-scripts-container script')).toHaveLength(2);
	});

	it('should be possible to access the initial note ID', () => {
		const initialText = '# Test\nThis is a test.';
		const editorSettings = createEditorSettings(Setting.THEME_LIGHT);

		const editor = createEditor(document.body, {
			initialText,
			initialNoteId: 'Initial note ID',
			settings: editorSettings,
			onEvent: () => {},
			onLogMessage: () => {},
			onLocalize: input => input,
			onPasteFile: null,
			resolveImageSrc: src=>Promise.resolve(src),
		});
		const editorState = editor.editor.state;
		const idFacet = editor.joplinExtensions.noteIdFacet;
		expect(editorState.facet(idFacet)).toBe('Initial note ID');
	});
});
