import { fileExtension } from '@joplin/lib/path-utils';
import * as semver from 'semver';

export interface CheckForUpdateOptions {
	includePreReleases?: boolean;
}

export interface GitHubReleaseAsset {
	name: string;
	browser_download_url: string;
	url?: string;
}

export interface GitHubRelease {
	id?: string;
	tag_name: string;
	prerelease: boolean;
	body: string;
	assets: GitHubReleaseAsset[];
	html_url: string;
}

export interface Release {
	version: string;
	prerelease: boolean;
	downloadUrl: string;
	notes: string;
	pageUrl: string;
}

export type Platform = typeof process.platform;

export type Architecture = typeof process.arch;

function getMajorMinorTagName(tagName: string) {
	const s = tagName.split('.');
	s.pop();
	return s.join('.');
}

export const extractVersionInfo = (releases: GitHubRelease[], platform: Platform, arch: Architecture, portable: boolean, options: CheckForUpdateOptions) => {
	options = { includePreReleases: false, ...options };

	if (!releases.length) throw new Error('Cannot get latest release info (JSON)');

	let release = null;

	if (options.includePreReleases) {
		release = releases[0];
	} else {
		for (const r of releases) {
			if (!r.prerelease) {
				release = r;
				break;
			}
		}
	}

	if (!release) throw new Error('Could not get tag name');

	const version = release.tag_name.substr(1);

	// We concatenate all the release notes of the major/minor versions
	// corresponding to the latest version. For example, if the latest version
	// is 1.8.3, we concatenate all the 1.8.x versions. This is so that no
	// matter from which version you upgrade, you always see the full changes,
	// with the latest changes being on top.

	const fullReleaseNotes = [];
	const majorMinorTagName = getMajorMinorTagName(release.tag_name);

	for (const release of releases) {
		if (getMajorMinorTagName(release.tag_name) === majorMinorTagName) {
			fullReleaseNotes.push(release.body.trim());
		}
	}

	let foundAsset: GitHubReleaseAsset = null;

	if (platform === 'win32' && portable) {
		foundAsset = release.assets.find(asset => {
			return asset.name === 'JoplinPortable.exe';
		});
	}

	if (!foundAsset && platform === 'win32') {
		foundAsset = release.assets.find(asset => {
			return !!asset.name.match(/^Joplin-Setup-[\d.]+\.exe$/);
		});
	}

	const arm64DMGPattern = /arm64\.(dmg|DMG)$/;
	if (platform === 'darwin' && arch === 'arm64') {
		foundAsset = release.assets.find(asset => {
			return asset.name.match(arm64DMGPattern);
		});
	}

	if (!foundAsset && platform === 'darwin') {
		foundAsset = release.assets.find(asset => {
			return fileExtension(asset.name) === 'dmg' && !asset.name.match(arm64DMGPattern);
		});
	}
	if (platform === 'linux') {
		foundAsset = release.assets.find(asset => {
			return fileExtension(asset.name) === 'AppImage';
		});
	}

	let downloadUrl: string = null;

	if (foundAsset) {
		downloadUrl = foundAsset.browser_download_url.replace('github.com/laurent22/joplin/releases/download', 'objects.joplinusercontent.com');
		downloadUrl.concat('?source=DesktopApp&type=Update');
	}

	function cleanUpReleaseNotes(releaseNotes: string[]) {
		const lines = releaseNotes.join('\n\n* * *\n\n').split('\n');
		const output = [];
		for (const line of lines) {
			const r = line
				.replace(/\(#.* by .*\)/g, '') // Removes issue numbers and names - (#3157 by [@user](https://github.com/user))
				.replace(/\([0-9a-z]{7}\)/g, '') // Removes commits - "sync state or data (a6caa35)"
				.replace(/\(#[0-9]+\)/g, '') // Removes issue numbers - "(#4727)"
				.replace(/ {2}/g, ' ')
				.trim();

			output.push(r);
		}
		return output.join('\n');
	}

	const output: Release = {
		version: version,
		downloadUrl: downloadUrl,
		notes: cleanUpReleaseNotes(fullReleaseNotes),
		pageUrl: release.html_url,
		prerelease: release.prerelease,
	};

	return output;
};

export const supportedPlatformsAssetName = 'supported-platforms.json';

export interface PlatformRequirements {
	minOsVersion?: string;
	arch?: Architecture[];
}

// Published as a release asset. Releases without it are assumed to support every platform.
export type SupportedPlatforms = Partial<Record<Platform, PlatformRequirements>>;

export interface SystemInfo {
	platform: Platform;
	arch: Architecture;
	// From process.getSystemVersion(): the macOS version (e.g. 13.6.1) rather than the Darwin version.
	osVersion: string;
}

export const currentSystemInfo = (): SystemInfo => ({
	platform: process.platform,
	arch: process.arch,
	osVersion: process.getSystemVersion(),
});

export const isPlatformSupported = (supportedPlatforms: SupportedPlatforms, { platform, arch, osVersion }: SystemInfo) => {
	const platformInfo = supportedPlatforms[platform];
	if (!platformInfo) return false;
	if (platformInfo.arch && !platformInfo.arch.includes(arch)) return false;
	if (platformInfo.minOsVersion) {
		// semver.coerce: Robustness, to handle the case where the platform osVersion is not valid semver (e.g. something like 11.1.2.3.4-test).
		if (semver.gt(semver.coerce(platformInfo.minOsVersion), semver.coerce(osVersion))) {
			return false;
		}
	}
	return true;
};

type FetchJson = (url: string)=> Promise<unknown>;

const fetchSupportedPlatforms = async (release: GitHubRelease, fetchJson: FetchJson) => {
	const asset = release.assets.find(asset => asset.name === supportedPlatformsAssetName);
	if (!asset) return null;

	const data = await fetchJson(asset.browser_download_url);
	if (!data || typeof data !== 'object') throw new Error(`Invalid ${supportedPlatformsAssetName} in release ${release.tag_name}`);
	return data as SupportedPlatforms;
};

interface FilterUnsupportedReleasesOptions {
	includePreReleases: boolean;
	currentVersion: string;
	systemInfo: SystemInfo;
	fetchJson: FetchJson;
}

// Only removes releases newer than the latest supported one, so that users on a platform dropped by a
// newer version are still offered updates (e.g. security fixes) to an older release branch.
export const filterUnsupportedReleases = async (releases: GitHubRelease[], { includePreReleases, currentVersion, systemInfo, fetchJson }: FilterUnsupportedReleasesOptions) => {
	const candidates = releases
		.filter(release => includePreReleases || !release.prerelease)
		.sort((a, b) => semver.rcompare(a.tag_name, b.tag_name));

	const getMajorMinorFromRelease = (release: GitHubRelease) => getMajorMinorTagName(release.tag_name ?? '');
	type MajorMinorTag = string;
	const unsupportedSeries = new Set<MajorMinorTag>();
	for (const release of candidates) {
		const majorMinor = getMajorMinorFromRelease(release);
		if (unsupportedSeries.has(majorMinor)) continue;
		if (semver.lte(release.tag_name, currentVersion)) break;

		const supportedPlatforms = await fetchSupportedPlatforms(release, fetchJson);
		if (!supportedPlatforms || isPlatformSupported(supportedPlatforms, systemInfo)) break;
		unsupportedSeries.add(majorMinor);
	}

	return {
		supportedReleases: releases.filter(release => !unsupportedSeries.has(getMajorMinorFromRelease(release))),
		unsupportedReleases: releases.filter(release => unsupportedSeries.has(getMajorMinorFromRelease(release))),
	};
};

export const handleReleaseResponseError = (status: number, responseText: string): never => {
	if ((status === 403 || status === 429) && responseText.toLowerCase().includes('rate limit')) {
		throw new Error('Could not check for updates. The server rate limit has been exceeded — this is a temporary issue, please try again later.');
	}

	throw new Error(`Could not check for updates. Please try again later (Error ${status}).`);
};
