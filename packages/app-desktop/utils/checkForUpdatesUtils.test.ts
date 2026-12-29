import { extractVersionInfo, Release, Platform, Architecture, GitHubRelease, handleReleaseResponseError, filterUnsupportedReleases, isReleaseSupported } from './checkForUpdatesUtils';
import { releases1, releases2 } from './checkForUpdatesUtilsTestData';

describe('checkForUpdatesUtils', () => {

	it('should extract version info and return the non-arm64 version', async () => {
		const testCases: [GitHubRelease[], Platform, Architecture, boolean, Release][] = [
			[
				releases1,
				'darwin',
				'x64',
				false,
				{
					downloadUrl: 'https://objects.joplinusercontent.com/v2.12.4/Joplin-2.12.4.dmg',
					prerelease: true,
					pageUrl: 'https://github.com/laurent22/joplin/releases/tag/v2.12.4',
					version: '2.12.4',
					notes: '',
				},
			],

			[
				releases1,
				'darwin',
				'arm64',
				false,
				{
					downloadUrl: 'https://objects.joplinusercontent.com/v2.12.4/Joplin-2.12.4-arm64.dmg',
					prerelease: true,
					pageUrl: 'https://github.com/laurent22/joplin/releases/tag/v2.12.4',
					version: '2.12.4',
					notes: '',
				},
			],

			// Case where we are on macOS ARM64, but no ARM64 version is
			// available. In that case, we default to the regular DMG version.
			[
				releases2,
				'darwin',
				'arm64',
				false,
				{
					downloadUrl: 'https://objects.joplinusercontent.com/v2.12.4/Joplin-2.12.4.dmg',
					prerelease: true,
					pageUrl: 'https://github.com/laurent22/joplin/releases/tag/v2.12.4',
					version: '2.12.4',
					notes: '',
				},
			],

			[
				releases1,
				'linux',
				'x64',
				false,
				{
					downloadUrl: 'https://objects.joplinusercontent.com/v2.12.4/Joplin-2.12.4.AppImage',
					prerelease: true,
					pageUrl: 'https://github.com/laurent22/joplin/releases/tag/v2.12.4',
					version: '2.12.4',
					notes: '',
				},
			],

			[
				releases1,
				'win32',
				'x64',
				true,
				{
					downloadUrl: 'https://objects.joplinusercontent.com/v2.12.4/JoplinPortable.exe',
					prerelease: true,
					pageUrl: 'https://github.com/laurent22/joplin/releases/tag/v2.12.4',
					version: '2.12.4',
					notes: '',
				},
			],

			[
				releases1,
				'win32',
				'x64',
				false,
				{
					downloadUrl: 'https://objects.joplinusercontent.com/v2.12.4/Joplin-Setup-2.12.4.exe',
					prerelease: true,
					pageUrl: 'https://github.com/laurent22/joplin/releases/tag/v2.12.4',
					version: '2.12.4',
					notes: '',
				},
			],
		];

		for (const [releases, platform, arch, portable, expected] of testCases) {
			const actual = extractVersionInfo(releases, platform, arch, portable, {
				includePreReleases: true,
			});

			expect(actual.downloadUrl).toBe(expected.downloadUrl);
			expect(actual.prerelease).toBe(expected.prerelease);
			expect(actual.pageUrl).toBe(expected.pageUrl);
			expect(actual.version).toBe(expected.version);
		}
	});

	it('macOS should match both .DMG and .dmg extensions', () => {
		// A .DMG may be used to prevent older versions of Joplin from downloading an incompatible
		// release. Ensure that newer versions of Joplin can download these releases.
		const releaseDataWithExtension = (extension: string) => {
			const downloadURL = `https://github.com/laurent22/joplin/releases/download/v2.12.4/Joplin-2.12.4${extension}`;
			const releaseData: GitHubRelease = {
				prerelease: false,
				body: 'this is a test',
				tag_name: 'v2.12.4',
				assets: [
					{
						name: `Joplin-2.12.4${extension}`,
						browser_download_url: downloadURL,
					},
				],
				html_url: 'https://github.com/laurent22/joplin/releases/tag/v2.12.4',
			};

			return releaseData;
		};

		const releaseData = releaseDataWithExtension('-arm64.DMG');
		const releaseInfo = extractVersionInfo([releaseData], 'darwin', 'arm64', false, { });

		// Should match, with uppercase .DMG
		expect(releaseInfo).toMatchObject({
			version: '2.12.4',
			downloadUrl: 'https://objects.joplinusercontent.com/v2.12.4/Joplin-2.12.4-arm64.DMG',
			pageUrl: releaseData.html_url,
			prerelease: releaseData.prerelease,
		});

		// Should not match when the extension is invalid
		expect(
			extractVersionInfo([releaseDataWithExtension('-arm64.dmG')], 'darwin', 'arm64', false, { }),
		).toMatchObject({
			version: '2.12.4',
			downloadUrl: null,
			pageUrl: releaseData.html_url,
			prerelease: releaseData.prerelease,
		});
	});

	test.each([
		[403, '{"message":"API rate limit exceeded"}', 'rate limit has been exceeded', 'rate limit error for 403 with rate limit JSON'],
		[429, 'Rate Limit reached', 'rate limit has been exceeded', 'rate limit error for 429 with rate limit text'],
		[403, 'Rate LIMIT exceeded', 'rate limit has been exceeded', 'case-insensitive rate limit detection'],
		[500, 'Internal Server Error', 'Error 500', 'generic error for non-rate-limit status'],
		[403, 'Forbidden', 'Error 403', 'generic error for 403 without rate limit text'],
	])('should throw expected error for %s (%s)', (status, body, expectedError, _description) => {
		expect(() => handleReleaseResponseError(status, body)).toThrow(expectedError);
	});

	const makeRelease = (version: string, supportedPlatformsAssetName: string|null): GitHubRelease => ({
		tag_name: `v${version}`,
		prerelease: false,
		body: '',
		html_url: `https://example.com/${version}`,
		assets: supportedPlatformsAssetName ? [{ name: supportedPlatformsAssetName, browser_download_url: '' }] : [],
	});
	const macOs12AndNewer = 'supported-platforms_darwin-min12.0.0-Ax64-Aarm64_win32-min10.0.0-Ax64-Aia32-Aarm64_linux.json';
	const macOs13AndNewer = 'supported-platforms_darwin-min13.0.0-Ax64-Aarm64_win32-min10.0.0-Ax64-Aarm64_linux.json';

	test.each([
		['OS version is new enough', macOs12AndNewer, 'darwin', 'arm64', '12.7.6', true],
		['OS version is too old', macOs13AndNewer, 'darwin', 'x64', '12.7.6', false],
		['OS version has a build number', macOs12AndNewer, 'win32', 'ia32', '10.0.19045', true],
		['architecture is not listed', macOs13AndNewer, 'win32', 'ia32', '10.0.19045', false],
		['platform has no requirements', macOs12AndNewer, 'linux', 'arm64', '6.8.0', true],
		['platform is not listed', 'supported-platforms_darwin2-min12.0.0_linux.json', 'darwin', 'arm64', '15.0.0', false],
		['platform has no architecture requirements', 'supported-platforms_darwin-min12.0.0.json', 'darwin', 'arm64', '12.7.6', true],
		['requirement is not recognised', 'supported-platforms_linux-Ax64-minGLIBC9.0.json', 'linux', 'x64', '6.8.0', true],
		['minimum OS version is invalid', 'supported-platforms_darwin-minInvalid-Ax64.json', 'darwin', 'x64', '12.7.6', true],
		['name has no platform information', 'supported-platforms.json', 'darwin', 'arm64', '15.0.0', false],
		['asset is missing', null, 'darwin', 'arm64', '12.7.6', true],
	] as const)('isReleaseSupported should return the expected result when the %s (%s, %s %s %s)', (_description, assetName, platform, arch, osVersion, expected) => {
		expect(isReleaseSupported(makeRelease('3.8.0', assetName), { platform, arch, osVersion })).toBe(expected);
	});

	test('filterUnsupportedReleases should keep all supported releases, including when support is dropped mid-series', () => {
		const releases = [
			makeRelease('3.8.2', macOs13AndNewer),
			makeRelease('3.7.11', null),
			makeRelease('3.8.1', macOs12AndNewer),
		];
		const { supportedReleases, unsupportedReleases } = filterUnsupportedReleases(releases, { platform: 'darwin', arch: 'x64', osVersion: '12.7.6' });

		expect(supportedReleases.map(r => r.tag_name)).toEqual(['v3.7.11', 'v3.8.1']);
		expect(unsupportedReleases.map(r => r.tag_name)).toEqual(['v3.8.2']);
	});
});
