import shouldRelock from './shouldRelock';

describe('shouldRelock', () => {
	test.each([
		[null, 1_000_000, 0, false],
		[1_000_000, 1_000_000, 0, true],
		[1_000_000, 1_000_000 + 299_999, 300, false],
		[1_000_000, 1_000_000 + 300_000, 300, true],
		[1_000_000, 1_000_000 + 99_999_999, -1, false],
	])('backgroundedTime %s, now %s, timeout %s => %s', (backgroundedTime, now, timeoutSeconds, expected) => {
		expect(shouldRelock(backgroundedTime, now, timeoutSeconds)).toBe(expected);
	});
});
