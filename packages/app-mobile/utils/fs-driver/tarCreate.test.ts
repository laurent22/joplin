import shim from '@joplin/lib/shim';
import { createTempDir } from '@joplin/lib/testing/test-utils';
import { dirname, join } from 'path';
import { randomBytes } from 'crypto';
import { mkdirp, readFile, remove, writeFile } from 'fs-extra';
import tarCreate from './tarCreate';
import tarExtract from './tarExtract';
import { chunkSize } from './constants';

describe('tarCreate', () => {
	let tempDir: string;

	beforeEach(async () => {
		tempDir = await createTempDir();

		// tarCreate opens files with the React Native "rw" mode, which Node doesn't support.
		const fsDriver = shim.fsDriver();
		const originalOpen = fsDriver.open.bind(fsDriver);
		jest.spyOn(fsDriver, 'open').mockImplementation((path, mode) => originalOpen(path, mode === 'rw' ? 'r' : mode));
	});

	afterEach(async () => {
		jest.restoreAllMocks();
		await remove(tempDir);
	});

	// Uses our tarExtract, then node-tar
	test.each([
		['tarExtract', tarExtract],
		['node-tar', (options: { cwd: string; file: string }) => shim.fsDriver().tarExtract(options)],
	])('should create archives that can be extracted with %s', async (_name, extract) => {
		const files: Record<string, Buffer> = {
			'small.txt': Buffer.from('Test✅'),
			'a/b/á.bin': randomBytes(513),
			'one-chunk.bin': randomBytes(chunkSize),
			'several-chunks.bin': randomBytes(chunkSize * 3 + 17),
		};
		const sourceDir = join(tempDir, 'source');
		for (const [path, content] of Object.entries(files)) {
			await mkdirp(dirname(join(sourceDir, path)));
			await writeFile(join(sourceDir, path), content);
		}

		const tarPath = join(tempDir, 'test.tar');
		await tarCreate({ cwd: sourceDir, file: tarPath }, Object.keys(files));

		const outputDir = join(tempDir, 'dest');
		await mkdirp(outputDir);
		await extract({ cwd: outputDir, file: tarPath });

		for (const [path, content] of Object.entries(files)) {
			expect((await readFile(join(outputDir, path))).equals(content)).toBe(true);
		}
	});
});
