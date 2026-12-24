import { EditorSelection } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { cursorDocStart, undo } from '@codemirror/commands';
import { closeSearchPanel, openSearchPanel, search, searchPanelOpen } from '@codemirror/search';
import { getActiveCell } from './activeCellState';
import { toggleBolded } from '../../../editorCommands/markdownCommands';
import { tableAddRow } from '../../../editorCommands/tableCommands';
import { editorSettingsFacet, setEditorSettingsEffect } from '../../editorSettingsExtension';
import { showLinkEditorEffect } from '../../../utils/handleLinkEditRequests';
import { EditorKeymap } from '../../../../types';
import { focus } from '@joplin/lib/utils/focusHandler';
import { cellEditor, cellElement, cellTextElement, cleanupEditors, clickElement, closeCell, createEditor, nextFrame, openCellByClick, pressKey, simpleTable, type } from '../../../testing/tableTestUtils';

describe('cellEditor', () => {
	afterEach(cleanupEditors);

	test.each(['Next paragraph', '# Heading | more'])(
		'should preserve the following block "%s" when opening and editing a table', async following => {
			const editor = await createEditor(`Intro\n\n${simpleTable}\n${following}`);
			expect(editor.dom.querySelectorAll('.cm-tw tr')).toHaveLength(2);
			const nested = openCellByClick(editor, 1, 0);
			expect(editor.state.doc.toString()).toBe(`Intro\n\n${simpleTable}\n${following}`);
			type(nested, 'longer');
			expect(getActiveCell(editor.state)?.tableTo).toBe(editor.state.doc.line(5).to);
			tableAddRow(editor);
			expect(editor.dom.querySelectorAll('.cm-tw tr')).toHaveLength(3);
			type(cellEditor(editor)!, 'z');
			expect(editor.state.doc.line(6).text).toBe('| z       |     |');
			expect(editor.state.doc.sliceString(editor.state.doc.line(6).to)).toBe(`\n\n${following}`);
		},
	);

	test('should keep all rows when editing a table with inconsistent outer pipes', async () => {
		const doc = '| A | B |\n|---|---|\nx | y\n| p | q |';
		const editor = await createEditor(doc);
		expect(editor.dom.querySelectorAll('.cm-tw tr')).toHaveLength(3);
		const nested = openCellByClick(editor, 0, 0);
		type(nested, '1');
		expect(editor.state.doc.toString()).toBe([
			'| A1  | B   |',
			'| --- | --- |',
			'| x   | y   |',
			'| p   | q   |',
		].join('\n'));
		expect(editor.dom.querySelectorAll('.cm-tw tr')).toHaveLength(3);
	});

	test('should leave the input and selection outside the widget when typing below the table', async () => {
		const doc = '| a | b |\n|---|---|\n| x | y |\n';
		const editor = await createEditor(doc);
		editor.dispatch({ selection: { anchor: doc.length } });
		editor.dispatch({ ...editor.state.replaceSelection('あ'), userEvent: 'input.type.compose' });
		expect(editor.state.doc.toString()).toBe(`${doc}あ`);
		expect(editor.state.selection.main.head).toBe(doc.length + 1);
		type(editor, ' more');
		expect(editor.state.doc.toString()).toBe(`${doc}あ more`);
		expect(editor.state.selection.main.head).toBe(editor.state.doc.length);
		expect(editor.dom.querySelectorAll('.cm-tw tr')).toHaveLength(2);
		expect(tableAddRow(editor)).toBe(false);
	});

	test('should keep a line in the root editor when composing a pipe below a table, until ordinary typing resumes', async () => {
		const doc = `${simpleTable}\n`;
		const editor = await createEditor(doc);
		editor.dispatch({ selection: { anchor: doc.length } });
		editor.dispatch({ ...editor.state.replaceSelection('あ|'), userEvent: 'input.type.compose.start' });
		expect(cellEditor(editor)).toBeNull();
		editor.dispatch({ ...editor.state.replaceSelection('い'), userEvent: 'input.type.compose' });
		expect(editor.state.doc.toString()).toBe(`${doc}あ|い`);
		expect(editor.dom.querySelectorAll('.cm-tw tr')).toHaveLength(2);
		expect(tableAddRow(editor)).toBe(false);

		type(editor, 'x');
		expect(editor.dom.querySelectorAll('.cm-tw tr')).toHaveLength(3);
		expect(cellEditor(editor)?.state.doc.toString()).toBe('いx');
	});

	test('should add a composed row to the table when the cursor leaves its line', async () => {
		const doc = `${simpleTable}\n\nAfter`;
		const editor = await createEditor(doc);
		const from = simpleTable.length + 1;
		editor.dispatch({ selection: { anchor: from } });
		editor.dispatch({ ...editor.state.replaceSelection('  | あ | い'), userEvent: 'input.type.compose' });
		editor.dispatch({ selection: { anchor: from + 2 } });
		// Force a decoration rebuild while the cursor is still on the composing line.
		const settings = editor.state.facet(editorSettingsFacet)!;
		editor.dispatch({ effects: setEditorSettingsEffect.of({ ...settings }) });
		expect(editor.dom.querySelectorAll('.cm-tw tr')).toHaveLength(2);

		editor.dispatch({ selection: { anchor: editor.state.doc.length } });
		expect(editor.dom.querySelectorAll('.cm-tw tr')).toHaveLength(3);
		expect(cellEditor(editor)).toBeNull();
	});

	test('should extend the table when a leading pipe follows indentation', async () => {
		const doc = '  | a | b |\n|---|---|\n';
		const editor = await createEditor(doc);
		editor.dispatch({ selection: { anchor: doc.length } });
		type(editor, '  | x | y');
		expect(editor.dom.querySelectorAll('.cm-tw tr')).toHaveLength(2);
		expect(cellTextElement(editor, 1, 1).textContent).toBe('y');
	});

	const wideRowSource = '| a | b |\n|---|---|\n| x | y | extra |\n| 1 | 2 |';
	test.each([
		{ row: 0, content: '', expected: '| a   | b   | !     |\n| --- | --- | ----- |\n| x   | y   | extra |\n| 1   | 2   |       |' },
		{ row: 1, content: 'extra', expected: '| a   | b   |        |\n| --- | --- | ------ |\n| x   | y   | extra! |\n| 1   | 2   |        |' },
	])('should render extra columns and normalize on first edit in row $row', async ({ row, content, expected }) => {
		const editor = await createEditor(wideRowSource);
		expect(editor.state.doc.toString()).toBe(wideRowSource);
		expect(cellTextElement(editor, 1, 2).textContent).toBe('extra');

		const nested = openCellByClick(editor, row, 2);
		expect(nested.state.doc.toString()).toBe(content);
		expect(editor.state.doc.toString()).toBe(wideRowSource);
		type(nested, '!');
		expect(editor.state.doc.toString()).toBe(expected);
		expect(cellEditor(editor)).toBe(nested);
	});

	test('should leave the source intact when navigating to a missing cell, until composition starts', async () => {
		const source = 'A|B|C\n---|---|---\nx|y';
		const editor = await createEditor(source);
		const previous = openCellByClick(editor, 1, 1);
		pressKey(previous, 'Tab');
		const nested = cellEditor(editor)!;
		expect(nested.state.doc.length).toBe(0);
		expect(editor.state.doc.toString()).toBe(source);
		const blur = jest.fn();
		nested.contentDOM.addEventListener('blur', blur);
		nested.dispatch({ ...nested.state.replaceSelection('1'), userEvent: 'input.type.compose' });
		expect(editor.state.doc.line(3).text).toBe('| x   | y   | 1   |');
		expect(cellEditor(editor)).toBe(nested);
		expect(nested.hasFocus).toBe(true);
		expect(blur).not.toHaveBeenCalled();
		undo(editor);
		expect(editor.state.doc.toString()).toBe(source);
		expect(nested.state.doc.length).toBe(0);
		type(nested, '2');
		expect(editor.state.doc.line(3).text).toBe('| x   | y   | 2   |');
	});

	test('should recalculate padding left by typed spaces in the previous cell when editing another column', async () => {
		const editor = await createEditor(simpleTable);
		const first = openCellByClick(editor, 1, 0);
		type(first, '    ');
		const padded = editor.state.doc.toString();
		expect(editor.state.doc.line(3).text).toBe('| x     | y   |');

		pressKey(first, 'Tab');
		const second = cellEditor(editor)!;
		expect(editor.state.doc.toString()).toBe(padded);
		type(second, '!');
		expect(editor.state.doc.toString()).toBe('| a   | b   |\n| --- | --- |\n| x   | y!  |');
		expect(editor.state.selection.main.head).toBe(editor.state.doc.toString().indexOf('!') + 1);
		undo(editor);
		expect(editor.state.doc.toString()).toBe(padded);
		expect(cellEditor(editor)!.state.doc.toString()).toBe('y');
	});

	test('should restore padding removed outside the active cell on the next edit', async () => {
		const editor = await createEditor(simpleTable);
		const nested = openCellByClick(editor, 1, 0);
		type(nested, 'yz');
		const { to } = getActiveCell(editor.state)!;
		editor.dispatch({ changes: { from: to, to: to + 1 } });
		expect(editor.state.doc.line(3).text).toBe('| xyz| y   |');
		type(cellEditor(editor)!, '!');
		expect(editor.state.doc.line(3).text).toBe('| xyz! | y   |');
	});

	test('should preserve extra columns when adding a row before opening a cell', async () => {
		const editor = await createEditor(wideRowSource);
		clickElement(cellElement(editor, 1, 0).querySelector('.cm-tw-ar')!);
		expect(editor.state.doc.line(3).text).toBe('| x   | y   | extra |');
		expect(editor.state.doc.line(4).text).toBe('|     |     |       |');
		expect(getActiveCell(editor.state)).toMatchObject({ row: 2, column: 0 });
	});

	test('should maintain alignment through growth, shrinkage and deletion', async () => {
		const editor = await createEditor('| width | b |\n| :-: | --- |\n| x | y |\n| abc | z |');
		const nested = openCellByClick(editor, 1, 0);
		for (const [text, expected] of [
			['longer than width', '|       width       | b   |\n| :---------------: | --- |\n| longer than width | y   |\n|        abc        | z   |'],
			['', '| width | b   |\n| :---: | --- |\n|       | y   |\n|  abc  | z   |'],
		]) {
			nested.dispatch({ selection: EditorSelection.range(0, nested.state.doc.length) });
			type(nested, text);
			expect(editor.state.doc.toString()).toBe(expected);
			expect(editor.state.selection.main.head).toBe(getActiveCell(editor.state)!.from + text.length);
			expect(cellEditor(editor)).toBe(nested);
		}
	});

	test('should preserve typed edge spaces', async () => {
		const editor = await createEditor('| wide header | b |\n| --- | --- |\n| x | y |');
		const nested = openCellByClick(editor, 1, 0);
		type(nested, ' ');
		type(nested, ' ');
		expect(editor.state.doc.toString()).toBe('| wide header | b   |\n| ----------- | --- |\n| x           | y   |');
		expect(nested.state.doc.toString()).toBe('x  ');
		expect(nested.state.selection.main.head).toBe(3);
		nested.dispatch({ selection: EditorSelection.cursor(0) });
		type(nested, '  ');
		expect(nested.state.doc.toString()).toBe('  x  ');
		const session = getActiveCell(editor.state)!;
		expect(editor.state.doc.sliceString(session.from, session.to)).toBe('  x  ');
		expect(editor.state.selection.main.head).toBe(session.from + 2);
		expect(cellEditor(editor)).toBe(nested);
	});

	test('should split the last cell without adding a row on Shift+Enter, and rejoin it on Backspace', async () => {
		const editor = await createEditor('| a | b |\n|---|---:|\n| x | ab |');
		const nested = openCellByClick(editor, 1, 1);
		nested.dispatch({ selection: EditorSelection.cursor(1) });
		pressKey(nested, 'Enter', { shiftKey: true });
		expect(nested.state.doc.toString()).toBe('a\nb');
		expect(editor.state.doc.toString()).toBe('| a   |      b |\n| --- | -----: |\n| x   | a<br>b |');
		expect(nested.state.selection.main.head).toBe(2);
		expect(editor.state.selection.main.head).toBe(getActiveCell(editor.state)!.from + 5);
		pressKey(nested, 'Backspace');
		expect(nested.state.doc.toString()).toBe('ab');
		expect(editor.state.doc.toString()).toBe('| a   |   b |\n| --- | --: |\n| x   |  ab |');
		expect(cellEditor(editor)).toBe(nested);
		pressKey(nested, 'Enter');
		expect(getActiveCell(editor.state)).toMatchObject({ row: 2, column: 1 });
	});

	test('should preserve empty lines at the end of a cell through navigation', async () => {
		const editor = await createEditor('| a | b |\n|---|---|\n|  | y |');
		const nested = openCellByClick(editor, 1, 0);
		pressKey(nested, 'Enter', { shiftKey: true });
		pressKey(nested, 'Enter', { shiftKey: true });
		expect(nested.state.doc.lines).toBe(3);
		expect(editor.state.doc.line(3).text).toBe('| <br><br> | y   |');
		pressKey(nested, 'Tab');
		pressKey(cellEditor(editor)!, 'Tab', { shiftKey: true });
		const reopened = cellEditor(editor)!;
		expect(reopened.state.selection.main.head).toBe(2);
		type(reopened, 'end');
		expect(editor.state.doc.line(3).text).toBe('| <br><br>end | y   |');
	});

	test('should map backward selections across breaks through formatting', async () => {
		const editor = await createEditor('| a | b |\n|---|---|\n| x<BR/>y<br />z | b |');
		const nested = openCellByClick(editor, 1, 0);
		nested.dispatch({ selection: EditorSelection.range(5, 2) });
		const from = getActiveCell(editor.state)!.from;
		expect(editor.state.selection.main).toMatchObject({ anchor: from + 14, head: from + 6 });
		toggleBolded(editor);
		expect(nested.state.doc.toString()).toBe('x\n**y\nz**');
		expect(editor.state.doc.line(3).text).toContain('x<BR/>**y<br />z**');
	});

	test('should encode multiline Markdown inserted from the root and sync the cell editor', async () => {
		const editor = await createEditor(simpleTable);
		const nested = openCellByClick(editor, 1, 0);
		editor.dispatch(editor.state.replaceSelection('\n\na|b\\|c\n'));

		expect(editor.state.doc.lines).toBe(3);
		expect(editor.state.doc.line(3).text).toBe('| x<br><br>a\\|b\\|c<br> | y   |');
		expect(editor.state.selection.main.head).toBe(getActiveCell(editor.state)!.to);
		expect(nested.state.doc.toString()).toBe('x\n\na\\|b\\|c\n');
		expect(nested.state.selection.main.head).toBe(nested.state.doc.length);
	});

	test('should respect escapes at selection boundaries and preserve existing breaks when replacing from the root', async () => {
		const editor = await createEditor('| a | b |\n|---|---|\n| x\\abc<BR/>z | y |');
		const nested = openCellByClick(editor, 1, 0);
		nested.dispatch({ selection: EditorSelection.range(2, 5) });
		editor.dispatch(editor.state.replaceSelection('|\nmore'));
		expect(editor.state.doc.line(3).text).toContain('x\\|<br>more<BR/>z');
		expect(nested.state.doc.toString()).toBe('x\\|\nmore\nz');
		expect(nested.state.selection.main.head).toBe(8);
	});

	test('should preserve consecutive breaks and escape pipes on paste', async () => {
		const editor = await createEditor(simpleTable);
		const nested = openCellByClick(editor, 1, 0);
		nested.dispatch({ ...nested.state.replaceSelection('\n\na|b<br>c'), userEvent: 'input.paste' });
		expect(nested.state.doc.toString()).toBe('x\n\na\\|b\nc');
		expect(editor.state.doc.line(3).text).toContain('x<br><br>a\\|b<br>c');
		nested.dispatch({ selection: EditorSelection.range(3, 1) });
		pressKey(nested, 'Enter', { shiftKey: true });
		expect(nested.state.doc.toString()).toBe('x\na\\|b\nc');
		expect(editor.state.doc.line(3).text).toContain('x<br>a\\|b<br>c');
	});

	test('should preserve every body row when deleting the first header through a root command', async () => {
		const editor = await createEditor('A|B\n---|---\nx|y');
		const nested = openCellByClick(editor, 0, 0);
		nested.dispatch({ selection: EditorSelection.range(0, 1) });
		editor.dispatch(editor.state.replaceSelection(''));
		expect(editor.state.doc.toString()).toBe('|     | B   |\n| --- | --- |\n| x   | y   |');
		expect(cellEditor(editor)).toBe(nested);
		expect(nested.state.doc.length).toBe(0);
	});

	test('closing a cell should not write to the document', async () => {
		const editor = await createEditor(simpleTable);
		const nested = openCellByClick(editor, 1, 0);
		type(nested, ' z ');
		const afterTyping = editor.state.doc.toString();

		closeCell(editor);
		expect(getActiveCell(editor.state)).toBeNull();
		expect(editor.state.doc.toString()).toBe(afterTyping);
		expect(editor.dom.querySelector('.cm-tw-editor')).toBeNull();

		// Edge spaces are layout again on re-entry. Internal spaces persist.
		const reopened = openCellByClick(editor, 1, 0);
		expect(reopened.state.doc.toString()).toBe('x z');
	});

	test('should switch cells at boundaries and exit at table edges with the left and right arrow keys', async () => {
		const editor = await createEditor('before\n\n| a | b |\n|---|---|\n| xy | z |\n\nafter');
		const first = openCellByClick(editor, 0, 0);
		pressKey(first, 'ArrowRight');
		expect(getActiveCell(editor.state)).toMatchObject({ row: 0, column: 1 });
		expect(cellEditor(editor)!.state.selection.main.head).toBe(0);

		pressKey(cellEditor(editor)!, 'ArrowRight');
		expect(getActiveCell(editor.state)).toMatchObject({ row: 0, column: 1 });
		expect(cellEditor(editor)!.state.selection.main.head).toBe(1);

		pressKey(cellEditor(editor)!, 'ArrowRight');
		expect(getActiveCell(editor.state)).toMatchObject({ row: 1, column: 0 });
		expect(cellEditor(editor)!.state.selection.main.head).toBe(0);

		pressKey(cellEditor(editor)!, 'ArrowLeft');
		expect(getActiveCell(editor.state)).toMatchObject({ row: 0, column: 1 });
		expect(cellEditor(editor)!.state.selection.main.head).toBe(1);

		cellEditor(editor)!.dispatch({ selection: EditorSelection.range(1, 0) });
		pressKey(cellEditor(editor)!, 'ArrowLeft');
		expect(getActiveCell(editor.state)).toMatchObject({ row: 0, column: 1 });

		const topLeft = openCellByClick(editor, 0, 0);
		topLeft.dispatch({ selection: EditorSelection.cursor(0) });
		pressKey(topLeft, 'ArrowLeft');
		expect(getActiveCell(editor.state)).toBeNull();
		expect(editor.hasFocus).toBe(true);
		expect(editor.state.doc.lineAt(editor.state.selection.main.head).number).toBe(2);

		const bottomRight = openCellByClick(editor, 1, 1);
		pressKey(bottomRight, 'ArrowRight');
		expect(getActiveCell(editor.state)).toBeNull();
		expect(editor.hasFocus).toBe(true);
		expect(editor.state.doc.lineAt(editor.state.selection.main.head).text).toBe('');
		expect(editor.state.doc.lines).toBe(7);
	});

	test('should move vertically between rows and respect multiline cells with the up and down arrow keys', async () => {
		const editor = await createEditor('before\n\n| a | b |\n|---|---|\n| x<br>y | z |\n\nafter');
		const multi = openCellByClick(editor, 1, 0);
		pressKey(multi, 'ArrowUp');
		expect(getActiveCell(editor.state)).toMatchObject({ row: 1, column: 0 });
		expect(multi.state.doc.lineAt(multi.state.selection.main.head).number).toBe(1);

		pressKey(multi, 'ArrowUp');
		expect(getActiveCell(editor.state)).toMatchObject({ row: 0, column: 0 });

		pressKey(cellEditor(editor)!, 'ArrowUp');
		expect(getActiveCell(editor.state)).toBeNull();
		expect(editor.hasFocus).toBe(true);
		expect(editor.state.doc.lineAt(editor.state.selection.main.head).number).toBe(2);

		const topRight = openCellByClick(editor, 0, 1);
		const scrollIntoView = jest.fn();
		cellElement(editor, 1, 1).scrollIntoView = scrollIntoView;
		pressKey(topRight, 'ArrowDown');
		expect(getActiveCell(editor.state)).toMatchObject({ row: 1, column: 1 });
		expect(scrollIntoView).toHaveBeenCalled();

		pressKey(cellEditor(editor)!, 'ArrowDown');
		expect(getActiveCell(editor.state)).toBeNull();
		expect(editor.hasFocus).toBe(true);
		expect(editor.state.selection.main.head).toBeGreaterThan(editor.state.doc.line(5).to);
	});

	// The exact doc match also checks the unpadded newline isn't encoded as cell content.
	test.each([
		{ label: 'padded', source: simpleTable, before: 'ArrowUp', after: 'ArrowDown' },
		{ label: 'unpadded', source: 'A|B\n---|---\nx|y', before: 'ArrowLeft', after: 'ArrowRight' },
	])('should insert a blank line when exiting a $label table with the arrow keys at the start or end of the document', async ({ source, before, after }) => {
		const editor = await createEditor(source);
		const topLeft = openCellByClick(editor, 0, 0);
		topLeft.dispatch({ selection: EditorSelection.cursor(0) });
		pressKey(topLeft, before);
		expect(getActiveCell(editor.state)).toBeNull();
		expect(editor.state.doc.toString()).toBe(`\n${source}`);
		expect(editor.state.selection.main.head).toBe(0);

		const bottomRight = openCellByClick(editor, 1, 1);
		pressKey(bottomRight, after);
		expect(getActiveCell(editor.state)).toBeNull();
		expect(editor.state.doc.toString()).toBe(`\n${source}\n`);
		expect(editor.state.selection.main.head).toBe(editor.state.doc.length);
	});

	const pressTablePadding = (editor: EditorView, clientY: number) => {
		const container = editor.dom.querySelector<HTMLElement>('.cm-tw')!;
		container.getBoundingClientRect = () => ({ top: 10, bottom: 120 }) as DOMRect;
		Object.defineProperty(container, 'clientHeight', { value: 100, configurable: true });
		container.querySelector('table')!.getBoundingClientRect = () => ({ top: 28, bottom: 92 }) as DOMRect;
		clickElement(container, { clientY });
	};

	const pressOutsideTable = (editor: EditorView, clientY: number) => {
		editor.dom.querySelector<HTMLElement>('.cm-tw')!.getBoundingClientRect = () => ({ top: 10, bottom: 100 }) as DOMRect;
		clickElement(editor.contentDOM, { clientY });
	};

	const press = { padding: pressTablePadding, outside: pressOutsideTable };
	const unpaddedTable = 'A|B\n---|---\nx|y';

	test.each([
		{ label: 'the top padding of a closed table', target: 'padding', clientY: 20, source: unpaddedTable, cell: null, atStart: true },
		{ label: 'the bottom padding with an open cell', target: 'padding', clientY: 100, source: unpaddedTable, cell: [1, 1], atStart: false },
		{ label: 'above a table with an open cell', target: 'outside', clientY: 5, source: simpleTable, cell: [0, 0], atStart: true },
		{ label: 'below a closed table', target: 'outside', clientY: 150, source: unpaddedTable, cell: null, atStart: false },
	] as const)('should exit the table and add a line when pressing $label', async ({ target, clientY, source, cell, atStart }) => {
		const editor = await createEditor(source);
		if (cell) openCellByClick(editor, cell[0], cell[1]);
		press[target](editor, clientY);
		expect(editor.state.doc.toString()).toBe(atStart ? `\n${source}` : `${source}\n`);
		expect(editor.state.selection.main.head).toBe(atStart ? 0 : editor.state.doc.length);
		expect(getActiveCell(editor.state)).toBeNull();
		expect(editor.hasFocus).toBe(true);
	});

	test.each<{ label: string; target: keyof typeof press; clientY: number; source: string; openCell?: boolean; readOnly?: boolean }>([
		{ label: 'side padding', target: 'padding', clientY: 50, source: simpleTable, openCell: true },
		{ label: 'horizontal scrollbar', target: 'padding', clientY: 115, source: simpleTable, openCell: true },
		{ label: 'top padding after a line', target: 'padding', clientY: 20, source: `\n${simpleTable}`, openCell: true },
		{ label: 'bottom padding before a line', target: 'padding', clientY: 100, source: `${simpleTable}\n`, openCell: true },
		{ label: 'top padding of a read-only table', target: 'padding', clientY: 20, source: simpleTable, readOnly: true },
		{ label: 'bottom padding of a read-only table', target: 'padding', clientY: 100, source: simpleTable, readOnly: true },
		{ label: 'table itself', target: 'outside', clientY: 50, source: simpleTable },
		{ label: 'area above a table preceded by a line', target: 'outside', clientY: 5, source: `\n${simpleTable}` },
		{ label: 'area below a table followed by a line', target: 'outside', clientY: 150, source: `${simpleTable}\n` },
	])('should not add a line when pressing the $label', async ({ target, clientY, source, openCell, readOnly }) => {
		const editor = await createEditor(source, { readOnly });
		const nested = openCell ? openCellByClick(editor, 0, 0) : null;
		press[target](editor, clientY);
		expect(editor.state.doc.toString()).toBe(source);
		if (nested) expect(nested.hasFocus).toBe(true);
	});

	test.each([
		{ side: 'above', lineNumber: 1, vertical: 'ArrowDown', horizontal: 'ArrowRight', exit: 'ArrowLeft', exitAt: 'to' as const, cell: { row: 0, column: 0 }, head: 0 },
		{ side: 'below', lineNumber: 5, vertical: 'ArrowUp', horizontal: 'ArrowLeft', exit: 'ArrowRight', exitAt: 'from' as const, cell: { row: 1, column: 1 }, head: 1 },
	])('should enter a table from $side with the arrow keys in the root editor', async ({ lineNumber, vertical, horizontal, exit, exitAt, cell, head }) => {
		const editor = await createEditor('before\n| a   | b   |\n| --- | --- |\n| x   | y   |\nafter');
		focus('cellEditor.test', editor);
		const line = editor.state.doc.line(lineNumber);
		editor.dispatch({ selection: EditorSelection.cursor(line.from + 2) });
		pressKey(editor, horizontal);
		expect(getActiveCell(editor.state)).toBeNull();

		pressKey(editor, vertical);
		expect(getActiveCell(editor.state)).toMatchObject(cell);
		expect(cellEditor(editor)!.state.selection.main.head).toBe(head);
		expect(cellEditor(editor)!.hasFocus).toBe(true);

		pressKey(cellEditor(editor)!, exit);
		expect(getActiveCell(editor.state)).toBeNull();
		expect(editor.state.selection.main.head).toBe(line[exitAt]);

		pressKey(editor, horizontal);
		expect(getActiveCell(editor.state)).toMatchObject(cell);
		expect(cellEditor(editor)!.state.selection.main.head).toBe(head);
	});

	const surrounded = `before\n${simpleTable}\nafter`;
	test.each([
		{ label: 'a table with a selection', doc: surrounded, selection: (lineEnd: number) => EditorSelection.range(0, lineEnd) },
		{ label: 'a table with Shift+Arrow', doc: surrounded, shiftKey: true },
		// On a wrapped line, moveToLineBoundary stops before line.to.
		{ label: 'a table from a wrapped line', doc: surrounded, selection: () => EditorSelection.cursor(0), wrapped: true },
		{ label: 'pipe text inside a fenced code block', doc: `\`\`\`\n${simpleTable}\n\`\`\``, expectedTags: ['FencedCode'] },
		{ label: 'a table when read-only', doc: surrounded, readOnly: true },
	])('arrow keys should not enter $label', async ({ doc, selection, shiftKey, wrapped, expectedTags, readOnly }) => {
		const editor = await createEditor(doc, { expectedTags, readOnly });
		focus('cellEditor.test', editor);
		const lineEnd = editor.state.doc.line(1).to;
		editor.dispatch({ selection: selection ? selection(lineEnd) : EditorSelection.cursor(lineEnd) });
		const spy = wrapped ? jest.spyOn(editor, 'moveToLineBoundary').mockReturnValue(EditorSelection.cursor(2)) : null;
		try {
			pressKey(editor, 'ArrowDown', { shiftKey });
			expect(getActiveCell(editor.state)).toBeNull();
		} finally {
			spy?.mockRestore();
		}
	});

	test.each([
		// Enter starts in the header to cover moving into the body without adding a row.
		{ key: 'Enter', start: 0, row: 6, column: 1, line: '|     | new |' },
		{ key: 'Tab', start: 1, row: 4, column: 1, line: '|     | new |' },
	])('should move through and append rows on repeated $key, keeping focus for immediate typing', async ({ key, start, row, column, line }) => {
		const editor = await createEditor(simpleTable);
		openCellByClick(editor, start, 1);
		for (let i = 0; i < 6; i++) {
			expect(cellEditor(editor)!.hasFocus).toBe(true);
			pressKey(cellEditor(editor)!, key, { repeat: i > 0 });
		}
		expect(getActiveCell(editor.state)).toMatchObject({ row, column });
		const nested = cellEditor(editor)!;
		expect(nested.hasFocus).toBe(true);
		type(nested, 'new');
		expect(editor.state.doc.line(row + 2).text).toBe(line);
	});

	test('should transfer focus from an external input to the cell editor when clicking a cell', async () => {
		const editor = await createEditor(simpleTable);
		const input = document.createElement('input');
		document.body.appendChild(input);
		focus('cellEditor.test', input);
		expect(document.activeElement).toBe(input);

		const nested = openCellByClick(editor, 1, 0);
		expect(nested!.hasFocus).toBe(true);
	});

	test.each(['tap', 'long press'])('a %s outside the table should keep root focus until selection closes the cell', async gesture => {
		const editor = await createEditor(`${simpleTable}\n\nafter`);
		const nested = openCellByClick(editor, 1, 0)!;
		expect(nested.hasFocus).toBe(true);

		const blur = jest.fn();
		editor.contentDOM.addEventListener('blur', blur);
		if (gesture === 'tap') {
			// CodeMirror skips mouse selection for the mousedown following a touch.
			editor.contentDOM.dispatchEvent(new TouchEvent('touchstart', { bubbles: true }));
			clickElement(editor.contentDOM);
		}
		focus('cellEditor.test', editor.contentDOM);

		// Clear JSDOM's default caret at the table start to simulate pending selection.
		document.getSelection()!.removeAllRanges();
		await nextFrame();
		expect(cellEditor(editor)).toBe(nested);
		expect(blur).not.toHaveBeenCalled();
		expect(editor.hasFocus).toBe(true);

		const { length } = editor.state.doc;
		editor.dispatch({ selection: EditorSelection.range(length - 5, length), userEvent: 'select' });
		expect(getActiveCell(editor.state)).toBeNull();
		expect(editor.hasFocus).toBe(true);
	});

	test('closing Find should return focus to the same cell editor', async () => {
		const editor = await createEditor(simpleTable, { extensions: [search()] });
		openCellByClick(editor, 1, 0);
		const nested = cellEditor(editor);
		openSearchPanel(editor);
		focus('cellEditor.test', editor.dom.querySelector('.cm-search input'));
		expect(cellEditor(editor)).toBe(nested);
		closeSearchPanel(editor);
		expect(cellEditor(editor)).toBe(nested);
		expect(cellEditor(editor)?.hasFocus).toBe(true);
	});

	test('pressing Escape in a cell should close Find and keep the cell focused', async () => {
		const editor = await createEditor(simpleTable, { extensions: [search()] });
		openSearchPanel(editor);
		openCellByClick(editor, 1, 0);
		const nested = cellEditor(editor)!;
		pressKey(nested, 'Escape');
		expect(searchPanelOpen(editor.state)).toBe(false);
		expect(cellEditor(editor)).toBe(nested);
		expect(nested.hasFocus).toBe(true);
	});

	test('a command that focuses the root and then edits it should leave the cursor where the command put it', async () => {
		const editor = await createEditor('| a | b |\n|---|---|\n| xy | y |');
		const nested = openCellByClick(editor, 1, 0);
		// The desktop link command returns focus from a prompt and edits the root immediately.
		const input = document.body.appendChild(document.createElement('input'));
		focus('cellEditor.test', input);
		focus('cellEditor.test', editor);
		const head = editor.state.selection.main.head;
		editor.dispatch({ changes: { from: head, insert: '[](https://x)' }, selection: EditorSelection.cursor(head + 1) });
		expect(nested.hasFocus).toBe(true);
		expect(nested.state.doc.toString()).toBe('xy[](https://x)');
		expect(nested.state.selection.main.head).toBe(3);
		expect(editor.state.selection.main.head).toBe(getActiveCell(editor.state)!.from + 3);
	});

	test('should trigger the root link editor on Mod-k when modifiers are handled by CodeMirror', async () => {
		let linkRequested = false;
		const trackLink = EditorView.updateListener.of(update => {
			if (update.transactions.some(tr => tr.effects.some(e => e.is(showLinkEditorEffect)))) {
				linkRequested = true;
			}
		});
		const editor = await createEditor(simpleTable, {
			settings: { ignoreModifiers: false },
			extensions: [trackLink],
		});
		const nested = openCellByClick(editor, 1, 0);
		pressKey(nested, 'k', { ctrlKey: true });
		expect(linkRequested).toBe(true);
	});

	test('cell editor should respect automatchBraces and Emacs keymap settings', async () => {
		const editor = await createEditor('| a | b |\n|---|---|\n| xy | z |', {
			settings: {
				automatchBraces: true,
				keymap: EditorKeymap.Emacs,
			},
		});
		const nested = openCellByClick(editor, 1, 0);
		nested.dispatch({ selection: EditorSelection.cursor(0) });
		pressKey(nested, 'e', { ctrlKey: true });
		expect(nested.state.selection.main.head).toBe(2);

		// JSDOM does not route synthetic text input through CM6's DOMObserver, so invoke closeBrackets' inputHandler directly.
		type(nested, ' ');
		const inputHandlers = nested.state.facet(EditorView.inputHandler);
		const handled = inputHandlers.some(handler => handler(nested, 3, 3, '`', () => nested.state.update({ changes: { from: 3, insert: '`' } })));
		expect(handled).toBe(true);
		expect(nested.state.doc.toString()).toBe('xy ``');
		expect(editor.state.doc.line(3).text).toBe('| xy `` | z   |');

		pressKey(nested, 'Backspace');
		expect(nested.state.doc.toString()).toBe('xy ');
		expect(editor.state.doc.line(3).text).toBe('| xy  | z   |');
	});

	test('should apply tabMovesFocus changes while a cell is mounted', async () => {
		const editor = await createEditor(simpleTable, {
			settings: { tabMovesFocus: true },
		});
		const nested = openCellByClick(editor, 1, 0);
		const settings = editor.state.facet(editorSettingsFacet)!;

		editor.dispatch({ effects: setEditorSettingsEffect.of({ ...settings, tabMovesFocus: false }) });
		pressKey(nested, 'Tab');
		expect(getActiveCell(editor.state)).toMatchObject({ row: 1, column: 1 });

		editor.dispatch({ effects: setEditorSettingsEffect.of({ ...settings, tabMovesFocus: true }) });
		const event = pressKey(cellEditor(editor)!, 'Tab', { shiftKey: true });
		expect(event.defaultPrevented).toBe(false);
		expect(getActiveCell(editor.state)).toMatchObject({ row: 1, column: 1 });
	});

	test.each([
		{ label: 'no tabindex', extensions: [], initial: null },
		{ label: 'a configured tabindex', extensions: [EditorView.contentAttributes.of({ tabindex: '0' })], initial: '0' },
	])('should remove root contentDOM from tab order while a cell is active and restore $label', async ({ extensions, initial }) => {
		const editor = await createEditor(simpleTable, { extensions });
		expect(editor.contentDOM.getAttribute('tabindex')).toBe(initial);

		const first = openCellByClick(editor, 1, 0);
		expect(editor.contentDOM.getAttribute('tabindex')).toBe('-1');

		pressKey(first, 'Tab');
		expect(editor.contentDOM.getAttribute('tabindex')).toBe('-1');

		closeCell(editor);
		expect(editor.contentDOM.getAttribute('tabindex')).toBe(initial);
	});

	const selectionSource = 'before\n\n| A | B |\n|---|---|\n| apple | pear |\n\nafter';

	test('should open the matching cell and preserve the selection when moving the root selection into and between cells', async () => {
		const editor = await createEditor(selectionSource);
		const appleFrom = selectionSource.indexOf('apple');
		editor.dispatch({ selection: EditorSelection.range(appleFrom, appleFrom + 5) });
		expect(getActiveCell(editor.state)).toMatchObject({ row: 1, column: 0 });
		const nestedState = cellEditor(editor)!.state;
		expect(nestedState.sliceDoc(nestedState.selection.main.from, nestedState.selection.main.to)).toBe('apple');

		editor.dispatch({ selection: EditorSelection.cursor(selectionSource.indexOf('pear') + 2) });
		expect(getActiveCell(editor.state)).toMatchObject({ row: 1, column: 1 });
		expect(cellEditor(editor)?.state.selection.main.head).toBe(2);
	});

	test.each([
		{ userEvent: 'select', anchor: selectionSource.indexOf('| A') },
		{ userEvent: 'select.pointer', anchor: selectionSource.lastIndexOf('|') + 1 },
	])('should keep a native $userEvent caret at table boundary $anchor without opening a cell', async ({ userEvent, anchor }) => {
		const editor = await createEditor(selectionSource);
		editor.dispatch({ selection: EditorSelection.cursor(selectionSource.lastIndexOf('|') + 2) });
		focus('cellEditor.test', editor);

		editor.dispatch({ selection: EditorSelection.cursor(anchor), userEvent });
		expect(editor.state.selection.main.head).toBe(anchor);
		expect(getActiveCell(editor.state)).toBeNull();
		expect(editor.hasFocus).toBe(true);

		openCellByClick(editor, 1, 1);
		expect(getActiveCell(editor.state)).toMatchObject({ row: 1, column: 1 });
	});

	test('should enter the first cell of a leading table when moving to the document start', async () => {
		const editor = await createEditor(`${simpleTable}\n\nafter`);
		editor.dispatch({ selection: EditorSelection.cursor(editor.state.doc.length) });
		cursorDocStart(editor);
		expect(getActiveCell(editor.state)).toMatchObject({ row: 0, column: 0 });
	});

	test('should close the cell without moving the cursor on a pointer selection after the table', async () => {
		const editor = await createEditor(selectionSource);
		openCellByClick(editor, 1, 1);
		const after = selectionSource.indexOf('after');
		editor.dispatch({ selection: EditorSelection.cursor(after), userEvent: 'select.pointer' });
		expect(getActiveCell(editor.state)).toBeNull();
		expect(cellEditor(editor)).toBeNull();
		expect(editor.state.selection.main.head).toBe(after);
	});

	test.each([
		{ label: 'open the matching header cell for a caret on the delimiter row', selection: () => EditorSelection.cursor(selectionSource.indexOf('---|---') + 5), expected: { row: 0, column: 1 } },
		{ label: 'open the first cell for a caret at the table start', selection: () => EditorSelection.cursor(selectionSource.indexOf('| A')), expected: { row: 0, column: 0 } },
		{ label: 'close the open cell when a selection spans the whole table', selection: () => EditorSelection.range(0, selectionSource.length), expected: null, openFirst: true },
	])('should $label', async ({ selection, expected, openFirst }) => {
		const editor = await createEditor(selectionSource);
		if (openFirst) openCellByClick(editor, 1, 0);
		editor.dispatch({ selection: selection() });
		const session = getActiveCell(editor.state);
		if (expected) expect(session).toMatchObject(expected);
		else expect(session).toBeNull();
	});

	test('should not reopen a closed cell on an unrelated effect', async () => {
		const editor = await createEditor(selectionSource);
		openCellByClick(editor, 1, 0);
		closeCell(editor);
		expect(getActiveCell(editor.state)).toBeNull();
		const settings = editor.state.facet(editorSettingsFacet)!;
		editor.dispatch({ effects: setEditorSettingsEffect.of({ ...settings }) });
		expect(getActiveCell(editor.state)).toBeNull();
	});

	test('should not steal focus from an external input when moving the root selection into a cell', async () => {
		const editor = await createEditor(selectionSource);
		const input = document.body.appendChild(document.createElement('input'));
		focus('cellEditor.test', input);
		editor.dispatch({ selection: EditorSelection.cursor(selectionSource.indexOf('apple') + 1) });
		expect(getActiveCell(editor.state)).toMatchObject({ row: 1, column: 0 });
		expect(document.activeElement).toBe(input);
	});

	test.each([
		['an inline link', '[label](https://example.com)', '', 'https://example.com'],
		['a reference link', '[label][ref]', '\n\n[ref]: https://example.com', 'https://example.com'],
		['a link with an escaped pipe', '[label](https://example.com/a\\|b)', '', 'https://example.com/a|b'],
		['an angle-bracketed link', '[label](<https://example.com>)', '', 'https://example.com'],
	])('ctrl/cmd-clicking %s in the cell editor should open it', async (_name, link, suffix, expected) => {
		const opened: string[] = [];
		const editor = await createEditor(`| ${link} | b |\n|---|---|\n| x | y |${suffix}`, { context: { openLink: url => opened.push(url) } });
		const nested = openCellByClick(editor, 0, 0)!;
		jest.spyOn(nested, 'posAtCoords').mockReturnValue(2);

		clickElement(nested.contentDOM);
		expect(opened).toEqual([]);

		const event = new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, ctrlKey: true });
		nested.contentDOM.dispatchEvent(event);
		expect(opened).toEqual([expected]);
		expect(event.defaultPrevented).toBe(true);
	});
});
