import loadGotoAnythingFragments from '@joplin/lib/services/search/gotoAnythingFragments';
import { escapeRegExp } from '@joplin/lib/string-utils';

describe('gotoAnythingFragments', () => {
	test('should keep snippets aligned when normalization expands ligatures', () => {
		const body = 'Jeg kan godt lide æbler og pærer og blåbær. Opskrift på æblekage med kanel';
		const keywordRegexes = [new RegExp(escapeRegExp('opskrift'), 'ig')];

		const fragments = loadGotoAnythingFragments(body, keywordRegexes, null);

		expect(fragments).toBe('Opskrift på æblekage med ...');
	});

	test('should map matches back through œ and ǆ expansions', () => {
		const body = 'Un œuf et un ǆin. The recipe is in the notebook';
		const keywordRegexes = [new RegExp(escapeRegExp('recipe'), 'ig')];

		const fragments = loadGotoAnythingFragments(body, keywordRegexes, null);

		expect(fragments).toBe('recipe is in the notebook');
	});
});
