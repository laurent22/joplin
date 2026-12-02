import { execCommand } from '@joplin/utils';
import { compareVersions } from 'compare-versions';
import { copy, createWriteStream, mkdtemp, pathExists, readdir, readJson, remove } from 'fs-extra';
import fetch from 'node-fetch';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { pipeline } from 'stream/promises';
import { fileSha256, githubOauthToken, rootDir } from './tool-utils';

// Keeps packages/app-desktop/build-win/signedBinaries in sync with the third-party binaries that
// electron-builder signs on CI, so that sign.js doesn't pay for an eSigner signature each time.
// Missing signed copies are rebuilt from the signatures in previous releases of the same series.
// See packages/app-desktop/build-win/signedBinaries/README.md

const appDir = `${rootDir}/packages/app-desktop`;
const signedBinariesDir = `${appDir}/build-win/signedBinaries`;
const maxReleasesToSearch = 3;

type InstallerType = 'x64' | 'arm64';

const installers: Record<InstallerType, { assetPattern: RegExp; appArchive: string }> = {
	x64: { assetPattern: /^Joplin-Setup-[\d.]+\.exe$/, appArchive: '$PLUGINSDIR/app-64.7z' },
	arm64: { assetPattern: /^Joplin-Setup-[\d.]+-arm64\.exe$/, appArchive: '$PLUGINSDIR/app-arm64.7z' },
};

interface VendorBinary {
	label: string;
	unsignedPath: string;
	hash: string;
	installer: InstallerType;
	pathInApp: string;
}

interface ReleaseAsset {
	id: number;
	name: string;
	state: string;
}

interface Release {
	tag_name: string;
	assets: ReleaseAsset[];
}

const vendorBinaries = async (): Promise<VendorBinary[]> => {
	const buildConfig = (await readJson(`${appDir}/package.json`)).build;
	const { getNsisElevatePath }: { getNsisElevatePath: (nsis: string | undefined, customBinary: unknown)=> Promise<string> } = require(require.resolve('app-builder-lib/out/toolsets/windows', { paths: [appDir] }));
	const elevatePath = await getNsisElevatePath(buildConfig.toolsets?.nsis, buildConfig.nsis?.customNsisBinary);
	const sevenZipBinDir = dirname(require.resolve('7zip-bin', { paths: [appDir] }));

	// No ia32 7za.exe: tools/copy7Zip.ts copies the 7za.exe of the runner's architecture, so the
	// ia32 app currently ships the x64 one.
	const binaries = [
		{ label: 'elevate.exe', unsignedPath: elevatePath, installer: 'x64' as InstallerType, pathInApp: 'resources/elevate.exe' },
		{ label: '7za.exe (x64)', unsignedPath: `${sevenZipBinDir}/win/x64/7za.exe`, installer: 'x64' as InstallerType, pathInApp: 'resources/build/7zip/7za.exe' },
		{ label: '7za.exe (arm64)', unsignedPath: `${sevenZipBinDir}/win/arm64/7za.exe`, installer: 'arm64' as InstallerType, pathInApp: 'resources/build/7zip/7za.exe' },
	];

	const output: VendorBinary[] = [];
	for (const binary of binaries) {
		output.push({ ...binary, hash: await fileSha256(binary.unsignedPath) as string });
	}
	return output;
};

const signedPath = (binary: VendorBinary) => `${signedBinariesDir}/${binary.hash}.exe`;

const commandExists = async (command: string) => {
	try {
		await execCommand(['which', command], { quiet: true });
		return true;
	} catch (error) {
		return false;
	}
};

const githubHeaders = () => ({
	'Authorization': `token ${githubOauthToken()}`,
	'User-Agent': 'Joplin Signed Binaries Updater',
});

// Releases of the same minor version are the most likely to have been built with the same
// third-party binaries. Drafts are included because they are often the most recent builds.
const releasesToSearch = async (version: string) => {
	const series = version.replace(/^v/, '').split('.').slice(0, 2).join('.');
	const response = await fetch('https://api.github.com/repos/laurent22/joplin/releases?per_page=100', { headers: githubHeaders() });
	if (!response.ok) throw new Error(`Cannot fetch releases: ${response.status} ${await response.text()}`);
	const releases: Release[] = await response.json();

	return releases
		.filter(release => release.tag_name.startsWith(`v${series}.`) && /^v\d+\.\d+\.\d+$/.test(release.tag_name))
		.sort((a, b) => compareVersions(b.tag_name.substring(1), a.tag_name.substring(1)))
		.slice(0, maxReleasesToSearch);
};

// Draft assets can only be downloaded through the API, which redirects to a signed URL that
// rejects the Authorization header.
const downloadAsset = async (asset: ReleaseAsset, targetPath: string) => {
	const apiResponse = await fetch(`https://api.github.com/repos/laurent22/joplin/releases/assets/${asset.id}`, {
		headers: { ...githubHeaders(), 'Accept': 'application/octet-stream' },
		redirect: 'manual',
	});
	const location = apiResponse.headers.get('location');
	const response = location ? await fetch(location) : apiResponse;
	if (!response.ok) throw new Error(`Cannot download ${asset.name}: ${response.status}`);
	await pipeline(response.body, createWriteStream(targetPath));
};

// Attaches the signature of the released binary to the unsigned original. If it verifies, the
// signature was made for exactly this file.
const rebuildSignedBinary = async (releasedPath: string, binary: VendorBinary, workDir: string) => {
	const signaturePath = `${workDir}/signature.der`;
	const candidatePath = `${workDir}/candidate.exe`;
	await remove(signaturePath);
	await remove(candidatePath);

	try {
		await execCommand(['osslsigncode', 'extract-signature', '-in', releasedPath, '-out', signaturePath], { quiet: true });
		await execCommand(['osslsigncode', 'attach-signature', '-sigin', signaturePath, '-in', binary.unsignedPath, '-out', candidatePath], { quiet: true });
		const verifyOutput = await execCommand(['osslsigncode', 'verify', '-in', candidatePath], { quiet: true });
		if (!/^Signature verification: ok$/m.test(verifyOutput) || !verifyOutput.includes('CN=Joplin')) return false;
	} catch (error) {
		return false;
	}

	await copy(candidatePath, signedPath(binary));
	return true;
};

const removeUnusedSignedBinaries = async (binaries: VendorBinary[]) => {
	const usedFilenames = binaries.map(binary => `${binary.hash}.exe`);
	for (const filename of await readdir(signedBinariesDir)) {
		if (!filename.endsWith('.exe') || usedFilenames.includes(filename)) continue;
		console.info(`updateSignedBinaries: Removing unused ${filename}`);
		await remove(`${signedBinariesDir}/${filename}`);
	}
};

const updateSignedBinaries = async (version: string) => {
	const binaries = await vendorBinaries();
	await removeUnusedSignedBinaries(binaries);

	let missing: VendorBinary[] = [];
	for (const binary of binaries) {
		if (!(await pathExists(signedPath(binary)))) missing.push(binary);
	}

	if (!missing.length) {
		console.info('updateSignedBinaries: All third-party binaries have a signed copy');
		return;
	}

	console.info(`updateSignedBinaries: No signed copy for: ${missing.map(binary => binary.label).join(', ')}`);

	for (const command of ['7z', 'osslsigncode']) {
		if (!(await commandExists(command))) {
			console.warn(`updateSignedBinaries: "${command}" is not installed - CI will sign the missing binaries`);
			return;
		}
	}

	const workDir = await mkdtemp(join(tmpdir(), 'joplin-signed-binaries-'));

	try {
		for (const release of await releasesToSearch(version)) {
			for (const installerType of Object.keys(installers) as InstallerType[]) {
				const binariesToFind = missing.filter(binary => binary.installer === installerType);
				if (!binariesToFind.length) continue;

				const installer = installers[installerType];
				const asset = release.assets.find(asset => installer.assetPattern.test(asset.name) && asset.state === 'uploaded');
				if (!asset) continue;

				console.info(`updateSignedBinaries: Looking in ${release.tag_name}/${asset.name}...`);

				const releaseDir = `${workDir}/${release.tag_name}-${installerType}`;
				const installerPath = `${workDir}/${asset.name}`;
				const extractedAppDir = `${releaseDir}/app`;
				await downloadAsset(asset, installerPath);
				await execCommand(['7z', 'x', '-y', `-o${releaseDir}`, installerPath, installer.appArchive], { quiet: true });
				await remove(installerPath);
				await execCommand(['7z', 'x', '-y', `-o${extractedAppDir}`, `${releaseDir}/${installer.appArchive}`, ...binariesToFind.map(binary => binary.pathInApp)], { quiet: true });

				for (const binary of binariesToFind) {
					const releasedPath = `${extractedAppDir}/${binary.pathInApp}`;
					if (!(await pathExists(releasedPath))) continue;
					if (await rebuildSignedBinary(releasedPath, binary, workDir)) {
						console.info(`updateSignedBinaries: Added ${binary.label} from ${release.tag_name}: ${binary.hash}.exe`);
						missing = missing.filter(b => b !== binary);
					}
				}

				await remove(releaseDir);
			}

			if (!missing.length) break;
		}
	} finally {
		await remove(workDir);
	}

	if (missing.length) {
		console.info(`updateSignedBinaries: No release has a signed copy of: ${missing.map(binary => binary.label).join(', ')} - CI will sign them, and the next release will add them`);
	}
};

export default updateSignedBinaries;

if (require.main === module) {
	void (async () => {
		try {
			const { version } = await readJson(`${appDir}/package.json`);
			await updateSignedBinaries(version);
		} catch (error) {
			console.error(error);
			process.exit(1);
		}
	})();
}
