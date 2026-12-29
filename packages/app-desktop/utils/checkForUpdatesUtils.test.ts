import { extractVersionInfo, Release, Platform, Architecture, GitHubRelease, handleReleaseResponseError, isPlatformSupported, SupportedPlatforms, supportedPlatformsAssetName, filterUnsupportedReleases } from './checkForUpdatesUtils';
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

	const macOs13Only: SupportedPlatforms = {
		darwin: { minOsVersion: '13.0.0', arch: ['x64', 'arm64'] },
		win32: { minOsVersion: '10.0.0', arch: ['x64', 'arm64'] },
		linux: {},
	};

	test.each([
		['darwin', 'arm64', '13.6.1', true],
		['darwin', 'x64', '12.7.6', false],
		['win32', 'ia32', '10.0.19045', false],
		['win32', 'x64', '10.0.22631', true],
		['linux', 'ia32', '6.8.0', true],
	] as const)('isPlatformSupported should return the expected result for %s %s %s', (platform, arch, osVersion, expected) => {
		expect(isPlatformSupported(macOs13Only, { platform, arch, osVersion })).toBe(expected);
	});

	const macOs12AndNewer: SupportedPlatforms = {
		...macOs13Only,
		darwin: { minOsVersion: '12.0.0', arch: ['x64', 'arm64'] },
	};

	const dataUrlPrefix = 'data:application/json,';
	const makeRelease = (version: string, supportedPlatforms: SupportedPlatforms|null, prerelease = false): GitHubRelease => ({
		tag_name: `v${version}`,
		prerelease,
		body: '',
		html_url: `https://example.com/${version}`,
		assets: supportedPlatforms ? [{ name: supportedPlatformsAssetName, browser_download_url: `${dataUrlPrefix}${JSON.stringify(supportedPlatforms)}` }] : [],
	});
	const singleUnsupportedSeries = [
		makeRelease('3.8.2', macOs13Only, true),
		makeRelease('3.7.11', null),
		makeRelease('3.8.1', macOs13Only),
		makeRelease('3.8.0', macOs13Only),
		makeRelease('3.7.10', null),
	];
	const droppedMidSeries = [
		makeRelease('3.9.0', macOs13Only),
		makeRelease('3.8.2', macOs13Only),
		makeRelease('3.8.1', macOs12AndNewer),
		makeRelease('3.7.11', macOs12AndNewer),
	];

	test.each([
		{ description: 'stable releases only', releases: singleUnsupportedSeries, osVersion: '12.7.6', currentVersion: '3.7.10', includePreReleases: false, expectedUnsupported: ['v3.8.2', 'v3.8.1', 'v3.8.0'], expectedFetches: 1 },
		{ description: 'including pre-releases', releases: singleUnsupportedSeries, osVersion: '12.7.6', currentVersion: '3.7.10', includePreReleases: true, expectedUnsupported: ['v3.8.2', 'v3.8.1', 'v3.8.0'], expectedFetches: 1 },
		{ description: 'current version is in the unsupported series', releases: singleUnsupportedSeries, osVersion: '12.7.6', currentVersion: '3.8.0', includePreReleases: false, expectedUnsupported: ['v3.8.2', 'v3.8.1', 'v3.8.0'], expectedFetches: 1 },
		{ description: 'latest release is supported', releases: singleUnsupportedSeries, osVersion: '13.6.1', currentVersion: '3.7.10', includePreReleases: true, expectedUnsupported: [], expectedFetches: 1 },
		// 3.8.1 supports macOS 12, but is skipped because support is only checked for the latest release in each series
		{ description: 'multiple unsupported series, with support dropped mid-series', releases: droppedMidSeries, osVersion: '12.7.6', currentVersion: '3.7.10', includePreReleases: false, expectedUnsupported: ['v3.9.0', 'v3.8.2', 'v3.8.1'], expectedFetches: 3 },
	])('filterUnsupportedReleases should skip each minor series that has an unsupported latest release ($description)', async ({ releases, osVersion, currentVersion, includePreReleases, expectedUnsupported, expectedFetches }) => {
		const fetchJson = jest.fn(async (url: string) => JSON.parse(url.substring(dataUrlPrefix.length)));
		const { supportedReleases, unsupportedReleases } = await filterUnsupportedReleases(releases, {
			includePreReleases,
			currentVersion,
			systemInfo: { platform: 'darwin', arch: 'x64', osVersion },
			fetchJson,
		});

		expect(unsupportedReleases.map(r => r.tag_name)).toEqual(expectedUnsupported);
		expect(supportedReleases.map(r => r.tag_name)).toEqual(releases.map(r => r.tag_name).filter(tag => !expectedUnsupported.includes(tag)));
		// At most one request per minor series, stopping at the first supported release or the current version
		expect(fetchJson).toHaveBeenCalledTimes(expectedFetches);
	});
});
