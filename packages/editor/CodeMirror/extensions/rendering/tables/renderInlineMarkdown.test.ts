import { editorSettingsFacet, setEditorSettingsEffect } from '../../editorSettingsExtension';
import { EditorSelection, EditorState } from '@codemirror/state';
import { syntaxHighlighting } from '@codemirror/language';
import { classHighlighter } from '@lezer/highlight';
import createTheme from '../../../theme';
import createEditorSettings from '../../../../testing/createEditorSettings';
import visibleEditorText from '../../../testing/visibleEditorText';
import { getActiveCell } from './activeCellState';
import renderInlineMarkdown from './renderInlineMarkdown';
import { cellElement, cellTextElement, cleanupEditors, closeCell, createEditor, openCellByClick, type } from '../../../testing/tableTestUtils';

describe('renderInlineMarkdown', () => {
	const render = (source: string, state = EditorState.create()) => {
		const div = document.createElement('div');
		renderInlineMarkdown(div, source, state);
		return div;
	};
	afterEach(() => {
		Reflect.deleteProperty(document, 'caretPositionFromPoint');
		Reflect.deleteProperty(document, 'caretRangeFromPoint');
		cleanupEditors();
	});

	test.each([
		{ input: '*italic*', expected: 'italic', selector: 'em' },
		{ input: '`code`', expected: 'code', selector: 'code' },
		{ input: 'a **b** c', expected: 'a b c', selector: 'strong', formatted: 'b' },
		{ input: 'a \\| b', expected: 'a | b' },
		{ input: '**[label](https://example.com)**', expected: 'label', selector: 'strong a[href="https://example.com"]' },
		{ input: '**~~strike~~**', expected: 'strike', selector: 'strong del' },
		{ input: '`**not bold**`', expected: '**not bold**', selector: 'code' },
		{ input: '``a`b``', expected: 'a`b', selector: 'code' },
		{ input: '`a\\|b`', expected: 'a|b', selector: 'code' },
		{ input: '`a<br/>b`', expected: 'a\nb', selector: 'code' },
		{ input: '\\*literal\\*', expected: '*literal*' },
		{ input: '[a](https://example.com/a(b) "title")', expected: 'a', selector: 'a[href="https://example.com/a(b)"]' },
		{ input: '[www.example.com](url)', expected: 'www.example.com', selector: 'a[href="url"]' },
		{ input: '[a][ref]', expected: '[a][ref]' },
		{ input: 'line1<br>line2', expected: 'line1\nline2' },
	])('should render $input', ({ input, expected, selector, formatted }) => {
		const div = render(input);
		// textContent omits line breaks from <br> elements.
		for (const br of div.querySelectorAll('br')) br.replaceWith('\n');
		expect(div.textContent).toBe(expected);
		if (selector) expect(div.querySelector(selector)?.textContent).toBe(formatted ?? expected);
	});

	test.each([
		['H<sub>2</sub>O and x<SUP>2</SUP>', 'H2O and x2', 'sub', 'sup'],
		['<strike>**old** <sup>2</sup></strike>', 'old 2', 'strike strong', 'strike sup'],
		['*<sub>a<sub>b</sub>c</sub>*', 'abc', 'em sub sub'],
		['<sup>a<br>b\\|c</sup>', 'ab|c', 'sup br'],
	])('should render supported inline HTML in %s', (source, expected, ...selectors) => {
		const div = render(source);
		expect(div.textContent).toBe(expected);
		for (const selector of selectors) expect(div.querySelector(selector)).not.toBeNull();
	});

	test('should render only the outer pair when HTML tags cross', () => {
		const div = render('<sup><sub>x</sup></sub>');
		expect(div.querySelector('sup')?.textContent).toBe('<sub>x');
		expect(div.querySelector('sub')).toBeNull();
		expect(div.textContent).toBe('<sub>x</sub>');
	});

	test('should apply only the supported color from inline HTML', () => {
		const div = render('<span onclick="test()" style="position:fixed; color: red;">**red**</span><sup id="test">2</sup>');
		expect(div.querySelector('strong')?.textContent).toBe('red');
		expect(div.querySelector<HTMLElement>('[style]')?.style.color).toBe('red');
		expect(div.querySelector('sup')?.textContent).toBe('2');
		expect(div.querySelector('[onclick], [id], [style*="position"]')).toBeNull();
	});

	test.each(['<sup>x', '<sub></sub>', '<strike> </strike>', '<sup />', '<sup>x</sub>'])(
		'should keep incomplete or empty HTML visible in %s', source => {
			const div = render(source, EditorState.create({ extensions: syntaxHighlighting(classHighlighter) }));
			expect(div.textContent).toBe(source);
			expect(div.querySelector('sup, sub, strike')).toBeNull();
			expect(div.querySelector('.cm-htmlTag')).not.toBeNull();
		},
	);

	test('should not let raw HTML through', () => {
		const div = render('<script>alert(1)</script>');
		expect(div.querySelector('script')).toBeNull();
		expect(div.textContent).toBe('<script>alert(1)</script>');
	});

	test.each([
		'[click](javascript:alert(1))',
		'[click](JavaScript:alert(1))',
		'[click](data:text/html,<script>alert(1)</script>)',
		'[click](vbscript:msgbox)',
	])('should strip dangerous href schemes: %s', (input) => {
		const div = render(input);
		expect(div.textContent).toBe('click');
		expect(div.querySelector('a[href]')).toBeNull();
		expect(div.querySelector('script')).toBeNull();
	});

	test.each([
		'mailto:test@example.com',
		'/relative/path',
		':/abc1234567890def',
	])('should produce anchors for safe URLs: %s', url => {
		const div = render(`[label](${url})`);
		const a = div.querySelector('a');
		expect(a).not.toBeNull();
		expect(a!.getAttribute('href')).toBe(url);
	});

	test('should highlight literal Markdown alongside rendered markup with the active editor theme', () => {
		const settings = createEditorSettings(1);
		settings.markdownInsertEnabled = false;
		const state = EditorState.create({ extensions: [
			editorSettingsFacet.of(settings), createTheme(settings.themeData), syntaxHighlighting(classHighlighter),
		] });
		const source = '++insert++ [label] https://example.com [^1] $x+2$ <small title="test">2</small>';
		const div = render(`**bold** ${source}`, state);
		expect(div.textContent).toBe(`bold ${source}`);
		expect(div.querySelector('strong.tok-strong')?.textContent).toBe('bold');
		expect(div.querySelector('ins, a, small')).toBeNull();
		expect(div.querySelector('.tok-link.tok-meta')?.textContent).toBe('[');
		expect([...div.querySelectorAll('.tok-link')].map(el => el.textContent).join('')).toBe('[label][^1]');
		expect(div.querySelector('.cm-url .tok-url')?.textContent).toBe('https://example.com');
		expect(div.querySelector('.cm-inlineMath')?.textContent).toBe('$x+2$');
		expect(div.querySelector('.cm-inlineMath .tok-number')?.textContent).toBe('2');
		expect(div.querySelector('.cm-htmlTag .tok-typeName')?.textContent).toBe('small');
		expect(div.querySelector('.cm-htmlTag .tok-string')?.textContent).toBe('"test"');
	});

	test('should preserve table breaks and escaped pipes inside highlighted source', () => {
		const state = EditorState.create({ extensions: syntaxHighlighting(classHighlighter) });
		const div = render('[a\\|b<BR />c] <br> [d]', state);
		expect(div.textContent).toBe('[a|bc]  [d]');
		expect(div.querySelectorAll('br')).toHaveLength(2);
		expect(div.querySelector('.tok-link')?.textContent).toBe('[');
	});

	// JSDOM has no layout. Supply the DOM caret a browser would return before the
	// cell is replaced, then check both selections after focus.
	test.each([
		{ source: 'x<sup>ab^c</sup>', selector: 'sup', offset: 2 },
		{ source: '^plain', selector: '.cm-tw-text', offset: 0 },
		{ source: 'same [**sa^me**](url) same', selector: 'strong', offset: 2 },
		{ source: '**bold^** end', selector: 'strong', offset: 4 },
		{ source: 'a<BR />`b\\|cd^e`', selector: 'code', offset: 2 },
	])('should place the caret from a rendered cell for $source', async ({ source, selector, offset }) => {
		const text = source.replace('^', '');
		const editor = await createEditor(`| A | B |\n|---|---|\n| x | ${text} |`);
		const offsetNode = cellElement(editor, 1, 1).querySelector(selector)!.lastChild!;
		Object.assign(document, { caretPositionFromPoint: () => ({ offsetNode, offset }) });
		const nested = openCellByClick(editor, 1, 1);
		expect(editor.state.selection.main.head).toBe(getActiveCell(editor.state)!.from + source.indexOf('^'));
		expect(nested.state.selection.main.head).toBe(source.replace('<BR />', '\n').indexOf('^'));
		type(nested, 'x');
		expect(editor.state.doc.toString()).toContain(source.replace('^', 'x'));
	});

	test('should map clicks in highlighted text', async () => {
		const editor = await createEditor('| a | b |\n|---|---|\n| **bold** [cat] | y |', {
			extensions: [syntaxHighlighting(classHighlighter)],
		});
		const offsetNode = cellTextElement(editor, 1, 0).querySelector('.tok-link:not(.tok-meta)')!.firstChild;
		Object.assign(document, { caretPositionFromPoint: () => ({ offsetNode, offset: 2 }) });
		const nested = openCellByClick(editor, 1, 0);
		expect(nested.state.selection.main.head).toBe('**bold** [ca'.length);
	});

	test('should accept a range at an element boundary and ignore hits in another cell', async () => {
		const editor = await createEditor('| A | B |\n|---|---|\n| **one**<br>two | other |');
		const range = document.createRange();
		range.setStart(cellTextElement(editor, 1, 0), 2);
		Object.assign(document, { caretRangeFromPoint: () => range });
		const nested = openCellByClick(editor, 1, 0);
		expect(nested.state.selection.main.head).toBe('**one**\n'.length);
		range.setStart(cellTextElement(editor, 0, 0).firstChild!, 0);
		const other = openCellByClick(editor, 1, 1);
		expect(other.state.selection.main.head).toBe('other'.length);
	});

	test('should preview inline Markdown and reveal the formatting at the cursor', async () => {
		const text = '**bold** and [link](url) end';
		const source = `| a | b |\n|---|---|\n| ${text} | y |`;
		const editor = await createEditor(source);
		const nested = openCellByClick(editor, 1, 0);
		expect(nested.state.doc.toString()).toBe(text);
		expect(cellElement(editor, 1, 0).classList.contains('cm-tw-active')).toBe(true);
		expect(editor.state.doc.toString()).toBe(source);
		expect(editor.state.selection.main.head).toBe(getActiveCell(editor.state)!.to);
		expect(visibleEditorText(nested)).toBe('bold and link end');
		nested.dispatch({ selection: EditorSelection.cursor(3) });
		expect(visibleEditorText(nested)).toBe('**bold** and link end');
		nested.dispatch({ selection: EditorSelection.cursor(text.indexOf('link')) });
		expect(visibleEditorText(nested)).toBe('bold and [link](url) end');
		type(nested, 'b');
		expect(editor.state.doc.toString()).toContain('**bold** and [blink](url) end');
	});

	test.each([true, false])('should use Markdown decorations in static and active cells (inline preview = %s)', async preview => {
		const text = '~~strike~~ ==mark== ++insert++ `code` [link](url) end';
		const editor = await createEditor(`| a | b |\n|---|---|\n| ${text} | y |`, { settings: { inlineRenderingEnabled: preview } });
		const cell = cellElement(editor, 1, 0);
		expect(cell.querySelector('del.cm-strike')?.textContent).toBe('strike');
		expect(cell.querySelector('mark.cm-highlighted')?.textContent).toBe('mark');
		expect(cell.querySelector('ins.cm-insert')?.textContent).toBe('insert');
		expect(cell.querySelector('code.cm-inlineCode')?.textContent).toBe('code');
		expect(getComputedStyle(cell.querySelector('a')!).textDecoration).toBe('underline');

		const nested = openCellByClick(editor, 1, 0);
		expect(visibleEditorText(nested)).toBe(preview ? 'strike mark insert code link end' : text);
		expect(nested.contentDOM.querySelector('.cm-strike')).not.toBeNull();
		expect(nested.contentDOM.querySelector('.cm-highlighted')).not.toBeNull();
		expect(nested.contentDOM.querySelector('.cm-insert')).not.toBeNull();
		expect(nested.contentDOM.querySelector('.cm-inlineCode')).not.toBeNull();
	});

	test('should render the same inline HTML in the static cell and nested editor', async () => {
		const source = 'x<sup>2</sup> <span style="color: red;"><sub>old</sub></span> end';
		const editor = await createEditor(`| a | b |\n|---|---|\n| ${source} | y |`);
		const staticCell = () => cellTextElement(editor, 1, 0);
		const checkFormatting = (root: HTMLElement) => {
			expect(root.querySelector('sup')?.textContent).toBe('2');
			expect(root.querySelector('sub')?.textContent).toBe('old');
			expect(root.querySelector<HTMLElement>('span[style*="color"]')?.style.color).toBe('red');
		};

		checkFormatting(staticCell());
		const nested = openCellByClick(editor, 1, 0);
		checkFormatting(nested.contentDOM);
		expect(visibleEditorText(nested)).toBe('x2 old end');
		type(nested, '!');
		closeCell(editor);
		checkFormatting(staticCell());
		expect(staticCell().textContent).toBe('x2 old end!');
	});

	test.each([
		{ label: 'no cell is open', openCell: false },
		{ label: 'another cell is open', openCell: true },
	])('should refresh static formatting when Markdown settings change while $label', async ({ openCell }) => {
		const editor = await createEditor('| a | b |\n|---|---|\n| ==mark== | y |');
		if (openCell) openCellByClick(editor, 1, 1);
		const cell = () => cellTextElement(editor, 1, 0);
		expect(cell().querySelector('mark')?.textContent).toBe('mark');
		const settings = editor.state.facet(editorSettingsFacet)!;
		editor.dispatch({ effects: setEditorSettingsEffect.of({ ...settings, markdownMarkEnabled: false }) });
		expect(cell().textContent).toBe('==mark==');
	});

	test('should keep block markers literal while previewing inline formatting', async () => {
		const editor = await createEditor('| a | b |\n|---|---|\n| # **title**<br>> quote<br>- [ ] item | y |');
		const nested = openCellByClick(editor, 1, 0);
		expect(visibleEditorText(nested)).toBe('# title> quote- [ ] item');
	});
});
