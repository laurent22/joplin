import Note from '../../models/Note';
import { createTempDir, setupDatabaseAndSynchronizer, supportDir, switchClient } from '../../testing/test-utils';
import { ImportModuleOutputFormat, ImportOptions } from './types';
import InteropService from './InteropService';
import Folder from '../../models/Folder';
import { isRecoverableError } from '../../import-enex';
import Setting from '../../models/Setting';
import Resource from '../../models/Resource';
import shim from '../../shim';
import { basename } from '../../path-utils';

const importFolder = async (path: string, onError: ImportOptions['onError'] = null) => {
	const importOptions: ImportOptions = {
		path: path,
		format: 'enex',
		outputFormat: ImportModuleOutputFormat.Markdown,
		onError,
	};

	await InteropService.instance().import(importOptions);
};

const importTestFile = async (name: string, onError: ImportOptions['onError'] = null) => {
	const enexSampleBaseDir = `${supportDir}/../enex_to_md`;
	await importFolder(`${enexSampleBaseDir}/${name}`, onError);
};

const importResource = async (resourceXml: string) => {
	const enexPath = `${await createTempDir()}/test.enex`;
	await shim.fsDriver().writeFile(enexPath, `<?xml version="1.0" encoding="UTF-8"?>
<en-export>
	<note>
		<title>n</title>
		<content><![CDATA[<en-note>test</en-note>]]></content>
		<resource>
			${resourceXml}
			<mime>text/plain</mime>
		</resource>
	</note>
</en-export>`, 'utf8');

	await importFolder(enexPath, () => {});
};

describe('InteropService_Importer_EnexToMd', () => {
	beforeEach(async () => {
		await setupDatabaseAndSynchronizer(1);
		await switchClient(1);
	});

	it('should resolve cross-notebook links', async () => {
		await importTestFile('links/');

		const folders = await Folder.all({ order: [{ by: 'title', dir: 'ASC' }] });
		expect(folders).toMatchObject([
			{ title: 'notebook1', parent_id: '' },
			{ title: 'notebook2', parent_id: '' },
		]);

		const notes = await Note.all({ order: [{ by: 'title', dir: 'ASC' }] });
		expect(notes).toMatchObject([
			{ title: 'Example note', parent_id: folders[0].id },
			{ title: 'Note 2', parent_id: folders[0].id },
			{ title: 'Test', parent_id: folders[1].id },
			{ title: 'Test note', parent_id: folders[1].id },
			{ title: 'Testing', parent_id: folders[1].id },
		]);

		// Same-folder link (https:// link)
		expect(notes[1].body).toContain(`[Example note](:/${notes[0].id})`);
		// Cross-folder link (https:// link)
		expect(notes[1].body).toContain(`[Test](:/${notes[2].id})`);

		// Cross-folder link (https:// link)
		expect(notes[2].body).toContain(`[Example note](:/${notes[0].id})`);
		// Same-folder link (evernote:// link)
		expect(notes[2].body).toContain(`[Test note](:/${notes[3].id})`);
		expect(notes[4].body).toContain(`[Test](:/${notes[2].id})`);
	});

	it('should import notes even if the file contains unescaped ampersands', async () => {
		const errors: Error[] = [];
		await importTestFile('unescaped_ampersand.enex', error => errors.push(error));

		const notes = await Note.all({ order: [{ by: 'title', dir: 'ASC' }] });
		expect(notes.map(n => n.title)).toEqual([
			'Note after the bad one',
			'Unescaped ampersand',
		]);
		expect(notes[0].body).toContain('This note must still be imported');
		expect(notes[1].body).toContain('Mobilize & Measure');

		// Reported, but flagged so it's not presented as a failed import.
		expect(errors.length).toBe(2);
		expect(errors.every(isRecoverableError)).toBe(true);
	});

	it('should not use an invalid recognition objID as a resource ID', async () => {
		const outsidePath = `${Setting.value('tempDir')}/../outside_temp_dir.empty`;
		await shim.fsDriver().remove(outsidePath);

		const enexPath = `${await createTempDir()}/test.enex`;
		await shim.fsDriver().writeFile(enexPath, `<?xml version="1.0" encoding="UTF-8"?>
<en-export>
	<note>
		<title>n</title>
		<content><![CDATA[<en-note>test</en-note>]]></content>
		<resource>
			<data encoding="base64">====</data>
			<mime>text/plain</mime>
			<recognition><![CDATA[<recoIndex objID="../outside_temp_dir"/>]]></recognition>
		</resource>
	</note>
</en-export>`, 'utf8');

		await importFolder(enexPath, () => {});

		expect(await shim.fsDriver().exists(outsidePath)).toBe(false);
		const resources = await Resource.all();
		expect(resources.length).toBe(1);
		expect(resources[0].id).toMatch(/^[0-9a-f]{32}$/);
	});

	test.each([
		['create a file', (dir: string) => `<dataFilePath>${dir}/new.txt</dataFilePath><data encoding="base64">dGVzdA==</data>`],
		['modify a file', (dir: string) => `<dataFilePath>${dir}/existing.txt</dataFilePath><data encoding="base64">dGVzdA==</data>`],
		['read a file', (dir: string) => `<hasData>1</hasData><dataFilePath>${dir}/existing.txt</dataFilePath>`],
		['create a file using the resource ID', (dir: string) => `<id>${basename(dir)}/new</id><data encoding="base64">====</data>`],
	])('should not allow a resource element to %s', async (_label, resourceXml) => {
		const dir = await createTempDir();
		const secret = 'secret';
		const existingContent = Buffer.from(secret).toString('base64');
		await shim.fsDriver().writeFile(`${dir}/existing.txt`, existingContent, 'utf8');

		await importResource(resourceXml(dir));

		expect((await shim.fsDriver().readDirStats(dir)).map(s => s.path)).toEqual(['existing.txt']);
		expect(await shim.fsDriver().readFile(`${dir}/existing.txt`)).toBe(existingContent);

		const resources = await Resource.all();
		expect(resources).toHaveLength(1);
		expect(await shim.fsDriver().readFile(Resource.fullPath(resources[0]))).not.toBe(secret);
	});
});
