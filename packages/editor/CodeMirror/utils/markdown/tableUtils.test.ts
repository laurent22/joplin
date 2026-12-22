import { CellLocation, cellAtOffset, cellAtPosition, ColumnAlignment, editTable, findPipeEscapes, generateTable, normalizeAfterEdit, resolveTableSource, serializeTable, TableAction, tableFromSource, TextEdit } from './tableUtils';

type EditTableCase = {
	action: TableAction;
	cell: CellLocation;
	expected: ReturnType<typeof editTable>;
};

type EditTableSourceCase = EditTableCase & {
	label: string;
	markdown: string;
};

describe('tableUtils', () => {

	const applyEdits = (text: string, edits: TextEdit[]) => {
		// Apply from the end, including edits sharing a position around an empty cell.
		for (const edit of [...edits].sort((a, b) => a.from - b.from).reverse()) {
			text = text.slice(0, edit.from) + edit.insert + text.slice(edit.to);
		}
		return text;
	};

	const parse = (text: string) => tableFromSource(resolveTableSource(text, 0)!);

	test('should pad cells and delimiters according to column alignment', () => {
		const table = parse('| left | center | right | none |\n|:--|:--:|--:|---|\n| a | a | a | a |\n| ab | ab | ab | ab |')!;
		expect(serializeTable(table)).toBe([
			'| left | center | right | none |',
			'| :--- | :----: | ----: | ---- |',
			'| a    |   a    |     a | a    |',
			'| ab   |   ab   |    ab | ab   |',
		].join('\n'));
	});

	test('should expand the header and shorter rows to the widest body row', () => {
		const text = '| a | b |\n|:--|--:|\n| x |\n| 1 | 2 | 3 | 4 |';
		const table = parse(text);
		expect(table.alignments).toEqual([ColumnAlignment.Left, ColumnAlignment.Right, ColumnAlignment.None, ColumnAlignment.None]);
		expect(serializeTable(table)).toBe([
			'| a   |   b |     |     |',
			'| :-- | --: | --- | --- |',
			'| x   |     |     |     |',
			'| 1   |   2 | 3   | 4   |',
		].join('\n'));
		expect(parse(serializeTable(table))).toEqual(table);
	});

	test.each([
		{ row: 0, column: 0, content: '', expected: '|     |   B |       |\n| :-: | --: | ----- |\n|  x  |     |       |\n|  1  |   2 | extra |' },
		{ row: 0, column: 2, content: ' missing ', expected: '|  A  |   B |  missing  |\n| :-: | --: | --------- |\n|  x  |     |           |\n|  1  |   2 | extra     |' },
		{ row: 1, column: 1, content: '  ', expected: '|  A  |   B |       |\n| :-: | --: | ----- |\n|  x  |     |       |\n|  1  |   2 | extra |' },
		{ row: 2, column: 0, content: 'test\\', expected: '|   A   |   B |       |\n| :---: | --: | ----- |\n|   x   |     |       |\n| test\\ |   2 | extra |' },
		{ row: 2, column: 1, content: ' right ', expected: '|  A  |       B |       |\n| :-: | ------: | ----- |\n|  x  |         |       |\n|  1  |  right  | extra |' },
	])('normalizeAfterEdit should change only layout around cell content at ($row, $column)', ({ row, column, content, expected }) => {
		const prefix = 'before\n\n';
		const text = 'A|B\n:-:|--:\nx|\n1|2|extra';
		const source = resolveTableSource(text, prefix.length)!;
		const line = source.rows[row];
		const cell = line.cells[column];
		const from = source.from + (cell?.contentFrom ?? line.lineTo);
		const to = source.from + (cell?.contentTo ?? line.lineTo);
		const { changes, activeFrom, tableTo } = normalizeAfterEdit(source, { row, column, from, to }, content);
		const edited = applyEdits(prefix + text, [{ from, to, insert: content }]);
		const result = applyEdits(edited, changes);
		expect(result).toBe(prefix + expected);
		expect(result.length).toBe(tableTo);
		expect(result.slice(activeFrom, activeFrom + content.length)).toBe(content);
		expect(changes.every(change => change.to <= from || change.from >= from + content.length)).toBe(true);
	});

	test('normalizeAfterEdit should remove only the excess padding when typing within the column width', () => {
		const source = resolveTableSource('| wide | b   |\n| ---- | --- |\n| x    | y   |', 0)!;
		const { contentFrom: from, contentTo: to } = source.rows[1].cells[0];
		const { changes } = normalizeAfterEdit(source, { row: 1, column: 0, from, to }, 'xy');
		expect(changes).toHaveLength(1);
		expect(changes[0].insert).toBe('');
		const edited = applyEdits(source.text, [{ from: to, to, insert: 'y' }]);
		expect(edited.slice(changes[0].from, changes[0].to)).toBe(' ');
	});

	const header = '| a   | b   |\n| --- | --- |';
	test.each<EditTableCase>([
		{ action: 'insertRowAbove', cell: { row: 1, column: 1 }, expected: { text: `${header}\n|     |     |\n| x   | y   |\n| z   | w   |`, opensCell: true, target: { row: 1, column: 1 } } },
		{ action: 'insertRowAbove', cell: { row: 0, column: 0 }, expected: null },
		{ action: 'insertRowBelow', cell: { row: 2, column: 0 }, expected: { text: `${header}\n| x   | y   |\n| z   | w   |\n|     |     |`, opensCell: true, target: { row: 3, column: 0 } } },
		{ action: 'insertColumnLeft', cell: { row: 1, column: 0 }, expected: { text: '|     | a   | b   |\n| --- | --- | --- |\n|     | x   | y   |\n|     | z   | w   |', opensCell: true, target: { row: 1, column: 0 } } },
		{ action: 'insertColumnRight', cell: { row: 1, column: 1 }, expected: { text: '| a   | b   |     |\n| --- | --- | --- |\n| x   | y   |     |\n| z   | w   |     |', opensCell: true, target: { row: 1, column: 2 } } },
		{ action: 'moveRowUp', cell: { row: 2, column: 0 }, expected: { text: `${header}\n| z   | w   |\n| x   | y   |`, opensCell: true, target: { row: 1, column: 0 } } },
		{ action: 'moveRowUp', cell: { row: 1, column: 0 }, expected: null },
		{ action: 'moveRowDown', cell: { row: 2, column: 0 }, expected: null },
		{ action: 'moveColumnLeft', cell: { row: 1, column: 1 }, expected: { text: '| b   | a   |\n| --- | --- |\n| y   | x   |\n| w   | z   |', opensCell: true, target: { row: 1, column: 0 } } },
		{ action: 'moveColumnRight', cell: { row: 1, column: 1 }, expected: null },
		{ action: 'deleteRow', cell: { row: 2, column: 1 }, expected: { text: `${header}\n| x   | y   |`, opensCell: false, target: { row: 1, column: 1 } } },
		{ action: 'deleteRow', cell: { row: 0, column: 1 }, expected: { text: '| x   | y   |\n| --- | --- |\n| z   | w   |', opensCell: false, target: { row: 0, column: 1 } } },
		{ action: 'deleteColumn', cell: { row: 1, column: 1 }, expected: { text: '| a   |\n| --- |\n| x   |\n| z   |', opensCell: false, target: { row: 1, column: 0 } } },
	])('editTable should handle $action at row $cell.row, column $cell.column', ({ action, cell, expected }) => {
		const source = resolveTableSource('| a | b |\n|---|---|\n| x | y |\n| z | w |', 0)!;
		expect(editTable(source, cell, action)).toEqual(expected);
	});

	test.each<EditTableSourceCase>([
		{ label: 'remove the table when deleting its only column', markdown: '| a |\n|---|\n| x |', cell: { row: 1, column: 0 }, action: 'deleteColumn', expected: { text: '', opensCell: false, target: null } },
		{ label: 'remove the table when deleting the header of a table with no body rows', markdown: '| a | b |\n|---|---|', cell: { row: 0, column: 1 }, action: 'deleteRow', expected: { text: '', opensCell: false, target: null } },
		{ label: 'keep column alignment when deleting the header', markdown: '| a | b |\n|:--|--:|\n| x | y |', cell: { row: 0, column: 1 }, action: 'deleteRow', expected: { text: '| x   |   y |\n| :-- | --: |', opensCell: false, target: { row: 0, column: 1 } } },
	])('editTable should $label', ({ markdown, cell, action, expected }) => {
		expect(editTable(resolveTableSource(markdown, 0)!, cell, action)).toEqual(expected);
	});

	test('should generate a valid table with the specified dimensions', () => {
		expect(generateTable(2, 3)).toBe('|     |     |     |\n| --- | --- | --- |\n|     |     |     |\n|     |     |     |');
		expect(generateTable(0, 2)).toBe('|     |     |\n| --- | --- |');
	});

	test.each([[1.5, 2], [2, 2.5], [0, 0], [-1, 2]])('generateTable should reject %p rows and %p columns', (rows, columns) => {
		expect(() => generateTable(rows, columns)).toThrow(RangeError);
	});

	test('cellAtPosition should use absolute positions and the actual width of each row', () => {
		const source = resolveTableSource('| long header | b |\n|---|---|\n| x |', 10)!;
		const separator = source.from + source.rows[0].cells[0].gapTo;
		expect(cellAtPosition(source, separator, 'ignore')).toEqual({ row: 0, column: 0 });
		expect(cellAtPosition(source, separator + 1, 'ignore')).toEqual({ row: 0, column: 1 });
		expect(cellAtPosition(source, source.to, 'ignore')).toEqual({ row: 1, column: 0 });
		expect(cellAtPosition(source, source.to + 1, 'ignore')).toBeNull();

		const markerOffset = source.delimiter.cells[1].contentFrom;
		expect(cellAtOffset(source, markerOffset, 'header')).toEqual({ row: 0, column: 1 });
		const marker = source.from + markerOffset;
		expect(cellAtPosition(source, marker, 'ignore')).toBeNull();
		expect(cellAtPosition(source, marker, 'header')).toEqual({ row: 0, column: 1 });
	});

	// resolveTableSource

	const bodyCellSlices = (text: string) => {
		const ranges = resolveTableSource(text, 0)!;
		return ranges.rows[1].cells.map(cell => [
			text.slice(cell.gapFrom, cell.gapTo),
			text.slice(cell.contentFrom, cell.contentTo),
			cell.contentFrom - cell.gapFrom,
		]);
	};

	test.each([
		{ label: 'padded cells', row: '|  a  |   b |', expected: [['  a  ', 'a', 2], ['   b ', 'b', 3]] },
		{ label: 'escaped pipes', row: '| a \\| b | c |', expected: [[' a \\| b ', 'a \\| b', 1], [' c ', 'c', 1]] },
		{ label: 'no outer pipes', row: 'a  |  b', expected: [['a  ', 'a', 0], ['  b', 'b', 2]] },
		{ label: 'an all-padding cell', row: '|    | b |', expected: [['    ', '', 1], [' b ', 'b', 1]] },
		{ label: 'a zero-width cell', row: '|| b |', expected: [['', '', 0], [' b ', 'b', 1]] },
		{ label: 'tabs as padding', row: '|\ta\t| b |', expected: [['\ta\t', 'a', 1], [' b ', 'b', 1]] },
	])('resolveTableSource should resolve gaps and content for $label', ({ row, expected }) => {
		expect(bodyCellSlices(`| h | i |\n|---|---|\n${row}`)).toEqual(expected);
	});

	test('resolveTableSource should use offsets relative to the table and leave missing cells absent', () => {
		const offset = 10;
		const text = '| a | b | c |\n|---|---|---|\n| x |';
		const ranges = resolveTableSource(text, offset)!;
		expect(ranges).toMatchObject({ from: offset, to: offset + text.length });
		expect(ranges.columnCount).toBe(3);
		expect(ranges.rows).toHaveLength(2);
		expect(ranges.rows[1].cells).toHaveLength(1);
		expect(ranges.rows[1]).toMatchObject({ lineFrom: text.indexOf('| x |'), lineTo: text.length });
		const gapFrom = text.indexOf(' x ');
		const contentFrom = text.indexOf('x');
		expect(ranges.rows[1].cells[0]).toEqual({ gapFrom, gapTo: gapFrom + ' x '.length, contentFrom, contentTo: contentFrom + 1 });
	});

	test.each([
		'',
		'| a | b |',
		'| a | b |\n| x | y |',
		'| a | b |\n|---|',
		'| a | b |\n|---|---|\n\n| 1 | 2 |',
	])('resolveTableSource should reject invalid tables: %j', (text) => {
		expect(resolveTableSource(text, 0)).toBeNull();
	});

	test.each([
		{ text: 'a|b', expected: 'a\\|b' },
		{ text: 'a\\|b', expected: 'a\\|b' },
		{ text: 'a\\\\|b', expected: 'a\\\\\\|b' },
	])('findPipeEscapes should escape only unescaped pipes in $text', ({ text, expected }) => {
		expect(applyEdits(text, findPipeEscapes(text))).toBe(expected);
	});
});
