import { isValidSecurityIssue, mergeSecurityIssues, repoManifestSecurityIssues, securityIssuesFromManifests } from './securityIssues';
import { PluginManifest } from './types';

const issue = { versions: ['>=1.0.0'], url: 'https://github.com/example/plugin/issues/1' };

describe('securityIssues', () => {

	test.each([
		[issue, true],
		[{ ...issue, url: 'http://github.com/example/plugin/issues/1' }, false],
		[{ ...issue, url: 'javascript:alert(1)' }, false],
		[{ ...issue, versions: [] as string[] }, false],
		[{ ...issue, versions: ['1.2'] }, false],
		[{ versions: ['*'] }, false],
		[null, false],
	])('should validate a security issue (%j)', (value, expected) => {
		expect(isValidSecurityIssue(value)).toBe(expected);
	});

	test('should drop invalid issues when reading the manifests', () => {
		const manifests = [
			{ id: 'a', _security_issues: [issue, { ...issue, url: 'http://example.com' }] },
			{ id: 'b', _security_issues: [{ ...issue, url: 'http://example.com' }] },
			{ id: 'c' },
			{ id: 'd', _security_issues: 'invalid' },
		] as unknown as PluginManifest[];
		expect(securityIssuesFromManifests(manifests)).toEqual({ a: [issue] });
		expect(repoManifestSecurityIssues(manifests[3])).toEqual([]);
	});

	test('should not remove issues when merging from a mirror', () => {
		const otherIssue = { versions: ['*'], url: 'https://github.com/example/plugin/issues/2' };
		const closedIssue = { ...issue, versions: ['>=1.0.0 <1.0.2'] };
		expect(mergeSecurityIssues({ a: [issue] }, { a: [otherIssue], b: [issue] })).toEqual({ a: [issue, otherIssue], b: [issue] });
		expect(mergeSecurityIssues({ a: [issue] }, {})).toEqual({ a: [issue] });
		expect(mergeSecurityIssues({ a: [issue, otherIssue] }, { a: [closedIssue] })).toEqual({ a: [otherIssue, closedIssue] });
	});
});
