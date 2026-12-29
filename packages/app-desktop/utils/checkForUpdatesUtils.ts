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

// The requirements are in the asset's name, so that they can be read from the release list without additional requests.
// For example: supported-platforms_darwin-min12.0.0-Ax64-Aarm64_win32-min10.0.0-Ax64-Aia32-Aarm64_linux.json
const supportedPlatformsAssetPrefix = 'supported-platforms';

interface PlatformRequirements {
	minOsVersion?: string;
	arch?: Architecture[];
}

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

// `parts` is what follows the platform name, e.g. ['min12.0.0', 'Ax64', 'Aarm64']. Unknown parts are ignored:
// Otherwise, adding a new type of requirement would block updates for everyone on the platform.
const parsePlatformRequirements = (parts: string[]) => {
	const requirements: PlatformRequirements = {};
	for (const part of parts) {
		if (/^min\d/.test(part)) {
			const version = semver.coerce(part.substring(3));
			// Joplin currently only supports comparing versions that can be interpreted as semver
			if (version) {
				requirements.minOsVersion = version.toString();
			}
		} else if (part.startsWith('A')) {
			requirements.arch ??= [];
			requirements.arch.push(part.substring(1) as Architecture);
		}
	}
	return requirements;
};

const requirementsFromAssetName = (assetName: string, platform: Platform) => {
	const segments = assetName.replace(/\.json$/, '').split('_').slice(1).map(segment => segment.split('-'));
	const platformSegment = segments.find(([name]) => name === platform);
	return platformSegment ? parsePlatformRequirements(platformSegment.slice(1)) : null;
};

const meetsRequirements = (requirements: PlatformRequirements, { arch, osVersion }: SystemInfo) => {
	if (requirements.arch && !requirements.arch.includes(arch)) return false;
	if (requirements.minOsVersion) {
		// semver.coerce: Robustness, to handle the case where the platform osVersion is not valid semver (e.g. something like 11.1.2.3.4-test).
		if (semver.gt(semver.coerce(requirements.minOsVersion), semver.coerce(osVersion))) {
			return false;
		}
	}
	return true;
};

// Releases without the asset are assumed to support every platform. Platforms not listed in the asset's name are
// unsupported, so renaming a platform's segment prevents older clients from being offered a release.
export const isReleaseSupported = (release: GitHubRelease, systemInfo: SystemInfo) => {
	return release.assets
		.filter(asset => asset.name.startsWith(supportedPlatformsAssetPrefix))
		.every(asset => {
			const requirements = requirementsFromAssetName(asset.name, systemInfo.platform);
			return !!requirements && meetsRequirements(requirements, systemInfo);
		});
};

export const filterUnsupportedReleases = (releases: GitHubRelease[], systemInfo: SystemInfo) => ({
	supportedReleases: releases.filter(release => isReleaseSupported(release, systemInfo)),
	unsupportedReleases: releases.filter(release => !isReleaseSupported(release, systemInfo)),
});

export const handleReleaseResponseError = (status: number, responseText: string): never => {
	if ((status === 403 || status === 429) && responseText.toLowerCase().includes('rate limit')) {
		throw new Error('Could not check for updates. The server rate limit has been exceeded — this is a temporary issue, please try again later.');
	}

	throw new Error(`Could not check for updates. Please try again later (Error ${status}).`);
};
