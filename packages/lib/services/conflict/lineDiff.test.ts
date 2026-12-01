import { lineDiff } from './lineDiff';

describe('lineDiff', () => {

	test.each([
		['identical texts', 'a\nb\n', 'a\nb\n', [{ type: 'same', text: 'a\nb\n' }]],
		['one changed line', 'a\nb\nc\n', 'a\nx\nc\n', [
			{ type: 'same', text: 'a\n' },
			{ type: 'removed', text: 'b\n' },
			{ type: 'added', text: 'x\n' },
			{ type: 'same', text: 'c\n' },
		]],
		['empty before', '', 'a\n', [{ type: 'added', text: 'a\n' }]],
	])('%s', (_label, before, after, expected) => {
		expect(lineDiff(before, after)).toEqual(expected);
	});

});
