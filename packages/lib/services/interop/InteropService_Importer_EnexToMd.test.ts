import Note from '../../models/Note';
import { createTempDir, setupDatabaseAndSynchronizer, supportDir, switchClient } from '../../testing/test-utils';
import { ImportModuleOutputFormat, ImportOptions } from './types';
import InteropService from './InteropService';
import Folder from '../../models/Folder';
import { isRecoverableError } from '../../import-enex';
import Setting from '../../models/Setting';
import Resource from '../../models/Resource';
import shim from '../../shim';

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

	it('should deduplicate shared resources across ENEX files in a directory import', async () => {
		const hash = '44444444444444444444444444444444';
		const dirPath = await createTempDir();
		const makeEnex = (title: string) => `<?xml version="1.0" encoding="UTF-8"?>
<en-export>
	<note>
		<title>${title}</title>
		<content><![CDATA[<en-note><en-media hash="${hash}" type="text/plain"/></en-note>]]></content>
		<resource>
			<data encoding="base64">aGVsbG8=</data>
			<mime>text/plain</mime>
			<recognition><![CDATA[<recoIndex objID="${hash}"/>]]></recognition>
		</resource>
	</note>
</en-export>`;

		await shim.fsDriver().writeFile(`${dirPath}/first.enex`, makeEnex('First'), 'utf8');
		await shim.fsDriver().writeFile(`${dirPath}/second.enex`, makeEnex('Second'), 'utf8');

		await importFolder(dirPath);

		const resources = await Resource.all();
		const notes = await Note.all({ order: [{ by: 'title', dir: 'ASC' }] });
		expect(resources.length).toBe(1);
		expect(resources[0].id).toMatch(/^[0-9a-f]{32}$/);
		expect(resources[0].id).not.toBe(hash);
		expect(notes.length).toBe(2);
		expect(notes[0].body).toContain(`:/${resources[0].id}`);
		expect(notes[1].body).toContain(`:/${resources[0].id}`);
	});
});
