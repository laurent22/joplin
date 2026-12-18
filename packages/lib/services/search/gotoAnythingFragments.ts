import { mergeOverlappingIntervals } from '../../ArrayUtils';
import { nextWhitespaceIndex, removeDiacritics } from '../../string-utils';

const normalizeWithIndexMap = (body: string) => {
	let normalizedBody = '';
	const startMap: number[] = [];
	const endMap: number[] = [0];

	for (let i = 0; i < body.length; i++) {
		const normalizedChar = removeDiacritics(body[i]);
		for (let j = 0; j < normalizedChar.length; j++) {
			normalizedBody += normalizedChar[j];
			startMap.push(i);
			endMap.push(i + 1);
		}
	}

	return { normalizedBody, startMap, endMap };
};

const loadGotoAnythingFragments = (body: string, keywordRegexes: RegExp[], phraseRegex: RegExp | null) => {
	const indices: [number, number][] = [];
	const { normalizedBody, startMap, endMap } = normalizeWithIndexMap(body);

	const mapMatch = (match: RegExpMatchArray): [number, number] => {
		const start = match.index ?? 0;
		const end = start + match[0].length;
		return [startMap[start] ?? body.length, endMap[end] ?? body.length];
	};

	// Iterate over all matches in the body for each search keyword
	for (const keywordRegex of keywordRegexes) {
		for (const match of normalizedBody.matchAll(keywordRegex)) {
			const [matchStart, matchEnd] = mapMatch(match);
			// Populate 'indices' with [begin index, end index] of each note fragment
			// Begins at the regex matching index, ends at the next whitespace after seeking 15 characters to the right
			indices.push([matchStart, nextWhitespaceIndex(body, matchEnd + 15)]);
			if (indices.length > 20) break;
		}
	}

	// Merge multiple overlapping fragments into a single fragment to prevent repeated content
	// e.g. 'Joplin is a free, open source' and 'open source note taking application'
	// will result in 'Joplin is a free, open source note taking application'
	let mergedIndices = mergeOverlappingIntervals(indices, 3);

	// Otherwise earlier stray matches can push the exact phrase out of the snippet
	const phraseMatch = phraseRegex?.exec(normalizedBody);
	if (phraseMatch) {
		const [phraseStart, phraseEnd] = mapMatch(phraseMatch);
		const phraseIndices: [number, number] = [phraseStart, nextWhitespaceIndex(body, phraseEnd + 15)];
		const others = mergedIndices.filter(f => f[1] < phraseIndices[0] || f[0] > phraseIndices[1]);
		mergedIndices = [phraseIndices, ...others.slice(0, 2)];
	}

	let fragments = mergedIndices.map((f: [number, number]) => body.slice(f[0], f[1])).join(' ... ');
	// Add trailing ellipsis if the final fragment doesn't end where the note is ending
	if (mergedIndices.length && mergedIndices[mergedIndices.length - 1][1] !== body.length) fragments += ' ...';
	return fragments;
};

export default loadGotoAnythingFragments;
