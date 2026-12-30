import { describe, test, expect } from '@jest/globals';
import commonParentDirectory from './commonParentDirectory';

describe('commonParentDirectory', () => {
	test.each([
		['/app/cache/plugin.jpl', '/app', '/app'],
		['/app/cache/plugin.jpl', '/app/resources-abc', '/app'],
		['/app/cache/plugin.jpl/', '/app/cache/plugin.jpl', '/app/cache/plugin.jpl'],
		['/app/cache', '/app/cache-other', '/app'],
		['/a/b', '/c/d', '/'],
	])('should find the common parent of %s and %s', (path1, path2, expected) => {
		expect(commonParentDirectory(path1, path2)).toBe(expected);
	});
});
