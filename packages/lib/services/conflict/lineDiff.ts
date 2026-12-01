import { diffLines } from 'diff';

export interface LineDiffPart {
	type: 'same' | 'added' | 'removed';
	text: string;
}

// Prevents very large texts from blocking the UI, as in wordDiff.ts
const diffTimeoutMs = 3000;

export const lineDiff = (before: string, after: string) => {
	const changes = diffLines(before, after, { timeout: diffTimeoutMs });
	if (!changes) return null;

	return changes.map((change): LineDiffPart => {
		return {
			type: change.added ? 'added' : change.removed ? 'removed' : 'same',
			text: change.value,
		};
	});
};
