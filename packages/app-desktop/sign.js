/* eslint-disable no-console */

const { execSync } = require('child_process');
const { createHash } = require('crypto');
const { chdir, cwd } = require('process');
const { copySync, mkdirpSync, moveSync, pathExists } = require('fs-extra');
const { readdirSync, readFileSync, writeFileSync } = require('fs');
const { dirname } = require('path');

const signToolName = 'CodeSignTool.bat';

const getTempDir = () => {
	if (process.env.RUNNER_TEMP) return process.env.RUNNER_TEMP;
	if (process.env.GITHUB_WORKSPACE) return process.env.GITHUB_WORKSPACE;

	const output = `${dirname(dirname(__dirname))}/temp`;
	mkdirpSync(output);
	return output;
};

const tempDir = getTempDir();

// Each signature is billed, so third-party binaries that are identical from one build to the next
// (elevate.exe, 7za.exe) are signed once and committed here, named after the SHA-256 of the
// unsigned file. See build-win/signedBinaries/README.md.
const committedSignedDir = `${__dirname}/build-win/signedBinaries`;
const runSignedDir = `${tempDir}/signedBinariesCache`;

const fileSha256 = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');

const findSignedCopy = async (hash) => {
	for (const dir of [committedSignedDir, runSignedDir]) {
		const path = `${dir}/${hash}.exe`;
		if (await pathExists(path)) return path;
	}
	return null;
};

const downloadSignTool = async () => {
	const signToolUrl = 'https://www.ssl.com/download/codesigntool-for-windows/';
	const downloadDir = `${tempDir}/signToolDownloadTemp`;
	const extractDir = `${tempDir}/signToolExtractTemp`;

	if (await pathExists(`${extractDir}/${signToolName}`)) {
		console.info('sign.js: Sign tool has already been downloaded - skipping');
		return extractDir;
	}

	mkdirpSync(downloadDir);
	mkdirpSync(extractDir);

	const response = await fetch(signToolUrl);
	if (!response.ok) throw new Error(`sign.js: HTTP error ${response.status}: ${response.statusText}`);

	const zipPath = `${downloadDir}/codeSignTool.zip`;

	const buffer = Buffer.from(await response.arrayBuffer());
	writeFileSync(zipPath, buffer);

	console.info('sign.js: Downloaded sign tool zip:', readdirSync(downloadDir));

	mkdirpSync(extractDir);

	// Expand-Archive broke on the GitHub runner after a PowerShell/.NET update, and it doesn't return a
	// non-zero exit code on failure. The tar.exe bundled with Windows can extract zip files.
	execSync(
		`"%SystemRoot%\\System32\\tar.exe" -xf "${zipPath}" -C "${extractDir}"`,
		{ stdio: 'inherit' },
	);

	console.info('sign.js: Extracted sign tool zip:', readdirSync(extractDir));

	if (!(await pathExists(`${extractDir}/${signToolName}`))) throw new Error(`sign.js: ${signToolName} not found after extracting ${zipPath}`);

	return extractDir;
};

exports.default = async (configuration) => {
	const inputFilePath = configuration.path;

	const {
		SSL_ESIGNER_USER_NAME,
		SSL_ESIGNER_USER_PASSWORD,
		SSL_ESIGNER_CREDENTIAL_ID,
		SSL_ESIGNER_USER_TOTP,
		SIGN_APPLICATION,
	} = process.env;

	console.info('sign.js: File to sign:', inputFilePath);

	console.info('sign.js: Using temp dir:', tempDir);

	if (SIGN_APPLICATION !== '1') {
		console.info('sign.js: SIGN_APPLICATION != 1 - not signing application');
		return;
	}

	console.info('sign.js: SIGN_APPLICATION = 1 - signing application');

	const inputHash = fileSha256(inputFilePath);
	const signedCopy = await findSignedCopy(inputHash);
	if (signedCopy) {
		console.info('sign.js: Using already signed copy:', signedCopy);
		copySync(signedCopy, inputFilePath, { overwrite: true });
		return;
	}

	console.info('sign.js: No signed copy for SHA-256', inputHash, '- signing with eSigner');

	const signToolDir = await downloadSignTool();
	const signToolOutDir = `${tempDir}/signedToolOutDir`;
	mkdirpSync(signToolOutDir);

	const previousDir = cwd();
	chdir(signToolDir);

	try {
		const cmd = [
			`${signToolName} sign`,
			`-input_file_path="${inputFilePath}"`,
			`-output_dir_path="${signToolOutDir}"`,
			`-credential_id="${SSL_ESIGNER_CREDENTIAL_ID}"`,
			`-username="${SSL_ESIGNER_USER_NAME}"`,
			`-password="${SSL_ESIGNER_USER_PASSWORD}"`,
			`-totp_secret="${SSL_ESIGNER_USER_TOTP}"`,
		];

		execSync(cmd.join(' '));

		const createdFiles = readdirSync(signToolOutDir);
		console.info('sign.js: Created files:', createdFiles);

		moveSync(`${signToolOutDir}/${createdFiles[0]}`, inputFilePath, { overwrite: true });

		mkdirpSync(runSignedDir);
		copySync(inputFilePath, `${runSignedDir}/${inputHash}.exe`);
	} catch (error) {
		console.error('sign.js: Could not sign file:', error);
		process.exit(1);
	} finally {
		chdir(previousDir);
	}
};
