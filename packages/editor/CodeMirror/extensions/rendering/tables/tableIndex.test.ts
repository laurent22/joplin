import { syntaxTreeAvailable } from '@codemirror/language';
import { markdown } from '@codemirror/lang-markdown';
import { GFM } from '@lezer/markdown';
import { EditorState } from '@codemirror/state';
import { closeCellEffect } from './activeCellState';
import { applySpec, createTableState, openCellInState, simpleTable, withoutParseTimeout } from '../../../testing/tableTestUtils';
import { getTables, tableIndexField, tableSourceAt } from './tableIndex';

const otherTable = '| c |\n|:-:|\n| z |';
const doc = `Before\n\n${simpleTable}\n\nBetween\n\n${otherTable}\n\nAfter`;

const applyEdit = (find: string, replacement: string) => {
	const before = createTableState(doc);
	const from = doc.indexOf(find);
	const after = withoutParseTimeout(() => applySpec(before, { changes: { from, to: from + find.length, insert: replacement } }));
	return { before: getTables(before), after: getTables(after), fresh: getTables(createTableState(after.doc.toString())) };
};

describe('tableIndex', () => {
	test.each([
		{ label: 'text is inserted before the tables', find: 'Before', replacement: 'Before, but longer', count: 2 },
		{ label: 'text is deleted before the tables', find: 'Before\n\n', replacement: '', count: 2 },
		{ label: 'a table is edited', find: 'x', replacement: 'long text', count: 2 },
		{ label: 'a row is added at the end of a table', find: '| x | y |', replacement: '| x | y |\n| 1 | 2 |', count: 2 },
		{ label: 'the next line becomes a row', find: '\n\nBetween', replacement: '\n| Between |', count: 2 },
		{ label: 'a table is deleted', find: simpleTable, replacement: '', count: 1 },
		{ label: 'a table stops being a table', find: '|---|---|', replacement: 'text', count: 1 },
		{ label: 'an unchanged table becomes part of a code block', find: 'Between', replacement: '```', count: 1 },
		{ label: 'a table is added', find: 'After', replacement: simpleTable, count: 3 },
	])('should match a newly built index when $label', ({ find, replacement, count }) => {
		const { after, fresh } = applyEdit(find, replacement);
		expect(after).toHaveLength(count);
		expect(after).toEqual(fresh);
	});

	test('should keep the same index when an edit does not affect any table', () => {
		const { before, after } = applyEdit('After', 'After!');
		expect(before).toHaveLength(2);
		expect(after).toBe(before);
	});

	test('should include a row added below an open cell once the cell closes', () => {
		const open = openCellInState(createTableState(simpleTable), 1, 0);
		const edited = withoutParseTimeout(() => applySpec(open, { changes: { from: simpleTable.length, insert: '\n| 1 | 2 |' } }));
		expect(getTables(edited)[0].rows).toHaveLength(2);
		const closed = applySpec(edited, { effects: closeCellEffect.of(null) });
		expect(getTables(closed)).toEqual(getTables(createTableState(closed.doc.toString())));
	});

	test('should only re-read the edited table', () => {
		const { before, after } = applyEdit('z', 'w');
		expect(after[0]).toBe(before[0]);
		expect(after[1]).not.toBe(before[1]);
	});

	// Without the index, as when table rendering is disabled, the table is read from the syntax tree.
	test.each([
		{ suffix: '', indexed: true },
		{ suffix: '\n\nAfter', indexed: true },
		{ suffix: '\nplain \\| text', indexed: false },
		{ suffix: '\n# Next | heading', indexed: true },
	])('tableSourceAt should recognize a complete table before parsing catches up with $suffix (indexed: $indexed)', ({ suffix, indexed }) => {
		const table = `| A | B |\n|---|---|\n| ${'x'.repeat(5000)} | 2 |`;
		const state = EditorState.create({ doc: table + suffix, extensions: [markdown({ extensions: [GFM] }), indexed ? tableIndexField : []] });
		expect(syntaxTreeAvailable(state, table.length)).toBe(false);
		expect(tableSourceAt(state, 0)?.to).toBe(table.length);
	});
});
