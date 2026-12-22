import validatePluginFileSize, { maxPluginFileSize } from './validatePluginFileSize';

describe('validatePluginFileSize', () => {
	test.each([
		[0, false],
		[maxPluginFileSize, false],
		[maxPluginFileSize + 1, true],
		[109380498, true],
	])('size %d should throw: %s', (size, shouldThrow) => {
		if (shouldThrow) {
			expect(() => validatePluginFileSize(size)).toThrow('exceeds the maximum allowed size');
		} else {
			expect(() => validatePluginFileSize(size)).not.toThrow();
		}
	});
});
