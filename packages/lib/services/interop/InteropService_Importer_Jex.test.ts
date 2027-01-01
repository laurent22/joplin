import { readdir, readFile, remove, writeFile } from 'fs-extra';
import { dirname } from 'path';
import { Header } from 'tar';
import { createTempDir, setupDatabaseAndSynchronizer, switchClient } from '../../testing/test-utils';
import Note from '../../models/Note';
import Setting from '../../models/Setting';
import InteropService from './InteropService';

interface ArchiveEntry {
	path: string;
	content?: string;
	linkTo?: string;
}

const noteId = '11111111111111111111111111111111';
const resourceId = '22222222222222222222222222222222';
const secret = 'SECRET';
const times = 'created_time: 2026-01-01T00:00:00.000Z\nupdated_time: 2026-01-01T00:00:00.000Z';

// The archive is created manually because it contains entries that cannot be created from a directory on all platforms
const createArchive = async (path: string, entries: ArchiveEntry[]) => {
	const blocks: Buffer[] = [];
	for (const { path, content = '', linkTo } of entries) {
		const header = Buffer.alloc(512);
		new Header({ path, mode: 0o644, size: content.length, type: linkTo ? 'SymbolicLink' : 'File', linkpath: linkTo }).encode(header, 0);
		const data = Buffer.alloc(Math.ceil(content.length / 512) * 512);
		data.write(content);
		blocks.push(header, data);
	}
	await writeFile(path, Buffer.concat([...blocks, Buffer.alloc(1024)]));
};

const noteEntry = { path: `${noteId}.md`, content: `Note\n\n[file](:/${resourceId})\n\nid: ${noteId}\nparent_id: \n${times}\ntype_: 1` };

const resourceEntry = (id: string, extension: string) => {
	return { path: `${resourceId}.md`, content: `file\n\nid: ${id}\nmime: text/plain\nfile_extension: ${extension}\nsize: 1\n${times}\ntype_: 4` };
};

const importedResourceContents = async () => {
	const resourceDir = Setting.value('resourceDir');
	const output: string[] = [];
	for (const file of await readdir(resourceDir)) output.push(await readFile(`${resourceDir}/${file}`, 'utf8'));
	return output;
};

describe('InteropService_Importer_Jex', () => {

	let archivePath = '';
	let secretPaths: string[] = [];

	beforeEach(async () => {
		await setupDatabaseAndSynchronizer(1);
		await switchClient(1);
		archivePath = `${await createTempDir()}/test.jex`;

		secretPaths = [
			// Relative to the directory the archive is extracted to
			`${Setting.value('tempDir')}/.jex-secret`,
			`${Setting.value('tempDir')}/jex-secret.txt`,
			// Relative to the directory the resource is copied to
			`${dirname(Setting.value('resourceDir'))}/jex-secret.txt`,
		];
		for (const path of secretPaths) await writeFile(path, secret);
	});

	afterEach(async () => {
		for (const path of secretPaths) await remove(path);
	});

	test('should import resources', async () => {
		await createArchive(archivePath, [noteEntry, resourceEntry(resourceId, 'txt'), { path: `resources/${resourceId}.txt`, content: 'test' }]);
		await InteropService.instance().import({ path: archivePath });

		expect(await Note.all()).toHaveLength(1);
		expect(await importedResourceContents()).toEqual(['test']);
	});

	test.each([
		['a linked resource directory and an empty ID', [
			resourceEntry('', 'jex-secret'),
			{ path: 'd/l0', linkTo: '..' },
			{ path: 'resources', linkTo: 'd/l0/..' },
		]],
		['a resource linked to a file outside the archive', [
			resourceEntry(resourceId, 'txt'),
			{ path: 'd/l0', linkTo: '..' },
			{ path: `resources/${resourceId}.txt`, linkTo: '../d/l0/../jex-secret.txt' },
		]],
		['a resource linked to a file in the profile', [
			resourceEntry(resourceId, 'txt'),
			{ path: 'jex-secret.txt', content: 'not secret' },
			{ path: `resources/${resourceId}.txt`, linkTo: '../jex-secret.txt' },
		]],
	])('should not import local files when the archive contains %s', async (_label, entries: ArchiveEntry[]) => {
		await createArchive(archivePath, [noteEntry, ...entries]);
		await InteropService.instance().import({ path: archivePath });

		expect(await Note.all()).toHaveLength(1);
		expect(await importedResourceContents()).toEqual([]);
	});

});
