import { NoteEntity, ResourceEntity, TagEntity } from './services/database/types';
import shim from './shim';

import { readFile, stat } from 'fs/promises';
import * as os from 'os';
import { filename } from './path-utils';
import { setupDatabaseAndSynchronizer, switchClient, expectNotThrow, supportDir, expectThrow, createTempDir } from './testing/test-utils';
const { enexXmlToMd } = require('./import-enex-md-gen.js');
import importEnex, { ImportOptions } from './import-enex';
import Note from './models/Note';
import Tag from './models/Tag';
import Resource from './models/Resource';

const enexSampleBaseDir = `${supportDir}/../enex_to_md`;

const importEnexFile = async (filename: string, options: ImportOptions = null) => {
	const filePath = `${enexSampleBaseDir}/${filename}`;
	await importEnex('', filePath, options);
};

const readExpectedFile = async (filename: string) => {
	const filePath = `${enexSampleBaseDir}/${filename}`;
	return readFile(filePath, 'utf8');
};

describe('import-enex-md-gen', () => {

	beforeEach(async () => {
		await setupDatabaseAndSynchronizer(1);
		await switchClient(1);
	});

	it('should convert ENEX content to Markdown', async () => {
		const files = await shim.fsDriver().readDirStats(enexSampleBaseDir);
		for (let i = 0; i < files.length; i++) {
			const htmlFilename = files[i].path;
			if (htmlFilename.indexOf('.html') < 0) continue;

			const htmlPath = `${enexSampleBaseDir}/${htmlFilename}`;
			const mdPath = `${enexSampleBaseDir}/${filename(htmlFilename)}.md`;

			// if (htmlFilename !== 'highlight.html') continue;

			const html = await shim.fsDriver().readFile(htmlPath);
			let expectedMd = await shim.fsDriver().readFile(mdPath);

			let actualMd = await enexXmlToMd(`<div>${html}</div>`, []);

			if (os.EOL === '\r\n') {
				expectedMd = expectedMd.replace(/\r\n/g, '\n');
				actualMd = actualMd.replace(/\r\n/g, '\n');
			}

			if (actualMd !== expectedMd) {
				const result = [];

				result.push('');
				result.push(`Error converting file: ${htmlFilename}`);
				result.push('--------------------------------- Got:');
				result.push(actualMd.split('\n').map((l: string) => `"${l}"`).join('\n'));
				result.push('--------------------------------- Expected:');
				result.push(expectedMd.split('\n').map((l: string) => `"${l}"`).join('\n'));
				result.push('--------------------------------------------');
				result.push('');

				// eslint-disable-next-line no-console
				console.info(result.join('\n'));

				expect(false).toBe(true);
				// return;
			} else {
				expect(true).toBe(true);
			}
		}
	});

	it('should import ENEX metadata', async () => {
		await importEnexFile('sample-enex.xml');

		const resource: ResourceEntity = (await Resource.all())[0];
		expect(resource.id).toMatch(/^[0-9a-f]{32}$/);
		expect(resource.id).not.toBe('3d0f4d01abc02cf8c4dc1c796df8c4b2');

		const note: NoteEntity = (await Note.all())[0];
		expect(note.title).toBe('Test Note for Export');
		expect(note.body).toBe([
			'    Hello, World.',
			'',
			`![snapshot-DAE9FC15-88E3-46CF-B744-DA9B1B56EB57.jpg](:/${resource.id})`,
		].join('\n'));
		expect(note.created_time).toBe(1375217524000);
		expect(note.updated_time).toBe(1376560800000);
		expect(note.latitude).toBe('33.88394692');
		expect(note.longitude).toBe('-117.91913551');
		expect(note.altitude).toBe('96.0000');
		expect(note.author).toBe('Brett Kelly');

		const tag: TagEntity = (await Tag.tagsByNoteId(note.id))[0];
		expect(tag.title).toBe('fake-tag');

		const s = await stat(Resource.fullPath(resource));
		expect(s.size).toBe(277);
	});

	it('should handle invalid dates', async () => {
		await importEnexFile('invalid_date.enex');
		const note: NoteEntity = (await Note.all())[0];
		expect(note.created_time).toBe(1521822724000); // 20180323T163204Z
		expect(note.updated_time).toBe(1521822724000); // Because this date was invalid, it is set to the created time instead
	});

	it('should handle empty resources', async () => {
		await expectNotThrow(() => importEnexFile('empty_resource.enex'));
		const all = await Resource.all();
		expect(all.length).toBe(1);
		expect(all[0].size).toBe(0);
	});

	it('should handle tasks', async () => {
		await importEnexFile('tasks.enex');
		const expectedMd = await shim.fsDriver().readFile(`${enexSampleBaseDir}/tasks.md`);
		const note: NoteEntity = (await Note.all())[0];
		expect(note.body).toEqual(expectedMd);
	});

	it('should handle empty note content', async () => {
		await importEnexFile('empty_content.enex');
		const all = await Note.all();
		expect(all.length).toBe(1);
		expect(all[0].title).toBe('China and the case for stimulus.');
		expect(all[0].body).toBe('');
	});

	it('should handle invalid mime types', async () => {
		// This is to handle the case where a resource has an invalid mime type,
		// but that type can be determined from the filename. For example, in
		// this thread, the ENEX file contains a "file.zip" file with a mime
		// type "application/octet-stream", which can later cause problems to
		// open the file.
		// https://discourse.joplinapp.org/t/importing-a-note-with-a-zip-file/12123?u=laurent
		await importEnexFile('WithInvalidMime.enex');
		const all = await Resource.all();
		expect(all.length).toBe(1);
		expect(all[0].mime).toBe('application/zip');
	});

	// Disabled for now because the ENEX parser has become so error-tolerant
	// that it's no longer possible to generate a note that would generate a
	// failure.

	// it('should keep importing notes when one of them is corrupted', async () => {
	// 	const filePath = `${enexSampleBaseDir}/ImportTestCorrupt.enex`;
	// 	const errors: any[] = [];
	// 	const consoleSpy = jest.spyOn(console, 'warn').mockImplementation(jest.fn());
	// 	await importEnex('', filePath, {
	// 		onError: (error: any) => errors.push(error),
	// 	});
	// 	consoleSpy.mockRestore();
	// 	const notes:NoteEntity[] = await Note.all();
	// 	expect(notes.length).toBe(2);
	// 	expect(notes.find(n => n.title === 'Note 1')).toBeTruthy();
	// 	expect(notes.find(n => n.title === 'Note 3')).toBeTruthy();

	// 	// Check that an error was recorded and that it includes the title
	// 	// of the note, so that it can be found back by the user
	// 	expect(errors.length).toBe(1);
	// 	expect(errors[0].message.includes('Note 2')).toBe(true);
	// });

	it('should throw an error and stop if the outer XML is invalid', async () => {
		await expectThrow(async () => importEnexFile('invalid_html.enex'));
	});

	it('should import images with sizes', async () => {
		await importEnexFile('images_with_and_without_size.enex');
		let expected = await readExpectedFile('images_with_and_without_size.md');

		const note: NoteEntity = (await Note.all())[0];

		const all: ResourceEntity[] = await Resource.all();

		expect(all.length).toBe(2);

		const svgResource = all.find(r => r.mime === 'image/svg+xml');
		const pngResource = all.find(r => r.mime === 'image/png');

		expected = expected.replace(/RESOURCE_ID_1/, pngResource.id);
		expected = expected.replace(/RESOURCE_ID_2/, svgResource.id);

		expect(note.body).toBe(expected);
		const filePath = `${enexSampleBaseDir}/invalid_html.enex`;
		await expectThrow(async () => importEnex('', filePath));
	});

	it('should set resource extension correctly', async () => {
		// Handle case where the resource has a certain extension, eg. "mscz"
		// and a mime type that doesn't really match (application/zip). In that
		// case we want to make sure that the file is not converted to a .zip
		// file. Fixes https://discourse.joplinapp.org/t/import-issue-evernote-enex-containing-musescore-file-mscz/31394/1
		await importEnexFile('invalid_resource_mime_type.enex');
		const resource: ResourceEntity = (await Resource.all())[0];
		expect(resource.file_extension).toBe('mscz');
		expect(resource.mime).toBe('application/zip');
		expect(Resource.fullPath(resource).endsWith('.mscz')).toBe(true);
	});

	it('should handle resources without encoding', async () => {
		// Handle case where the resource has a certain extension, eg. "mscz"
		// and a mime type that doesn't really match (application/zip). In that
		// case we want to make sure that the file is not converted to a .zip
		// file. Fixes https://discourse.joplinapp.org/t/import-issue-evernote-enex-containing-musescore-file-mscz/31394/1
		await importEnexFile('resource_with_missing_encoding.enex');
		const resource = (await Resource.all())[0];
		const resourcePath = Resource.fullPath(resource);
		const content = await readFile(resourcePath, 'utf-8');
		expect(content).toBe('{ "test": 123 }');
	});

	it('should sanitize resource filenames with slashes', async () => {
		await importEnexFile('resource_filename_with_slashes.enex');
		const resource: ResourceEntity = (await Resource.all())[0];
		expect(resource.filename).toBe('house_500.jpg.png');
		expect(resource.file_extension).toBe('png');

		// However we keep the title as it is
		expect(resource.title).toBe('app_images/resizable/961b875f-24ac-402f-9b76-37e2d4f03a6c/house_500.jpg.png');
	});

	it('should sanitize resource filenames with colons', async () => {
		await importEnexFile('resource_filename_with_colons.enex');
		const resource: ResourceEntity = (await Resource.all())[0];
		expect(resource.filename).toBe('08.06.2014165855');
		expect(resource.file_extension).toBe('2014165855');
		expect(resource.title).toBe('08.06.2014 16:58:55');
	});

	it('should resolve note links', async () => {
		await importEnexFile('linked_notes.enex', { batchSize: 1 });
		const notes: NoteEntity[] = await Note.all();

		const note1 = notes.find(n => n.title === 'Note 1');
		const note2 = notes.find(n => n.title === 'Note 2');
		const note3 = notes.find(n => n.title === 'Note 3');
		const note4 = notes.find(n => n.title === 'Note 4');

		expect(notes.length).toBe(7);
		expect(note1.body).toBe(`[Note 2](:/${note2.id})[Note 3](:/${note3.id})`);
		expect(note3.body).toBe('[Ambiguous note](evernote:///view/5223870/s49/9cd5e810-fa03-429a-8194-ab847f2f1ab2/c99d9e01-ca35-4c75-ba63-f0c0ef97787d/)');
		expect(note4.body).toBe('[Note 5](https://joplinapp.org)');
	});

	it('should remove empty hidden divs from imported notes', async () => {
		const empty = await enexXmlToMd('<div style="display:none;--en-chs:&quot;metadata&quot;"> </div><div>Test content</div>', [], []);
		const withContent = await enexXmlToMd('<div style="display:none;">Important data</div><div>Visible text</div>', [], []);

		expect(empty).not.toContain('<div style="display: none;">');
		expect(empty).toContain('Test content');
		expect(withContent).toContain('<div style="display: none;">');
		expect(withContent).toContain('Important data');
	});

	test.each(['md', 'html'])('should match uppercase resource hashes (%s)', async (outputFormat) => {
		const hash = 'ABCDEF0123456789ABCDEF0123456789';
		const filePath = `${await createTempDir()}/test.enex`;
		await shim.fsDriver().writeFile(filePath, `<?xml version="1.0" encoding="UTF-8"?>
<en-export>
	<note>
		<title>n</title>
		<content><![CDATA[<en-note><div>before</div><en-media hash="${hash}" type="text/plain"/><div>after</div></en-note>]]></content>
		<resource>
			<data encoding="base64">aGVsbG8=</data>
			<mime>text/plain</mime>
			<recognition><![CDATA[<recoIndex objID="${hash}"/>]]></recognition>
		</resource>
	</note>
</en-export>`, 'utf8');

		await importEnex('', filePath, { outputFormat });

		const resource: ResourceEntity = (await Resource.all())[0];
		const note: NoteEntity = (await Note.all())[0];
		const resourceIndex = note.body.indexOf(`:/${resource.id}`);
		expect(resource.id).toMatch(/^[0-9a-f]{32}$/);
		expect(resource.id).not.toBe(hash.toLowerCase());
		expect(resourceIndex).toBeGreaterThan(note.body.indexOf('before'));
		expect(resourceIndex).toBeLessThan(note.body.indexOf('after'));
	});

	test.each(['md', 'html'])('should generate a new ID for resources matched by content MD5 (%s)', async (outputFormat) => {
		// MD5 of "hello"
		const contentMd5 = '5d41402abc4b2a76b9719d911017c592';
		const filePath = `${await createTempDir()}/md5.enex`;
		await shim.fsDriver().writeFile(filePath, `<?xml version="1.0" encoding="UTF-8"?>
<en-export>
	<note>
		<title>n</title>
		<content><![CDATA[<en-note><div>before</div><en-media hash="${contentMd5}" type="text/plain"/><div>after</div></en-note>]]></content>
		<resource>
			<data encoding="base64">aGVsbG8=</data>
			<mime>text/plain</mime>
		</resource>
	</note>
</en-export>`, 'utf8');

		await importEnex('', filePath, { outputFormat });

		const resources: ResourceEntity[] = await Resource.all();
		const note: NoteEntity = (await Note.all())[0];
		expect(resources.length).toBe(1);
		expect(resources[0].id).toMatch(/^[0-9a-f]{32}$/);
		expect(resources[0].id).not.toBe(contentMd5);
		expect(note.body).toContain(`:/${resources[0].id}`);
		expect(note.body).not.toContain(`:/${contentMd5}`);
	});

	it('should deduplicate identical resources within a single ENEX import', async () => {
		const hash = '11111111111111111111111111111111';
		const filePath = `${await createTempDir()}/dup.enex`;
		await shim.fsDriver().writeFile(filePath, `<?xml version="1.0" encoding="UTF-8"?>
<en-export>
	<note>
		<title>Note A</title>
		<content><![CDATA[<en-note><en-media hash="${hash}" type="text/plain"/><en-media hash="${hash}" type="text/plain"/></en-note>]]></content>
		<resource>
			<data encoding="base64">aGVsbG8=</data>
			<mime>text/plain</mime>
			<recognition><![CDATA[<recoIndex objID="${hash}"/>]]></recognition>
		</resource>
		<resource>
			<data encoding="base64">aGVsbG8=</data>
			<mime>text/plain</mime>
			<recognition><![CDATA[<recoIndex objID="${hash}"/>]]></recognition>
		</resource>
	</note>
	<note>
		<title>Note B</title>
		<content><![CDATA[<en-note><en-media hash="${hash}" type="text/plain"/></en-note>]]></content>
		<resource>
			<data encoding="base64">aGVsbG8=</data>
			<mime>text/plain</mime>
			<recognition><![CDATA[<recoIndex objID="${hash}"/>]]></recognition>
		</resource>
	</note>
</en-export>`, 'utf8');

		await importEnex('', filePath);

		const resources: ResourceEntity[] = await Resource.all();
		const notes: NoteEntity[] = await Note.all({ order: [{ by: 'title', dir: 'ASC' }] });
		expect(resources.length).toBe(1);
		expect(resources[0].id).not.toBe(hash);
		expect(notes.length).toBe(2);
		expect(notes[0].body).toContain(`:/${resources[0].id}`);
		expect(notes[1].body).toContain(`:/${resources[0].id}`);
	});

	it('should create distinct resources when importing the same ENEX file twice', async () => {
		const hash = '22222222222222222222222222222222';
		const filePath = `${await createTempDir()}/twice.enex`;
		await shim.fsDriver().writeFile(filePath, `<?xml version="1.0" encoding="UTF-8"?>
<en-export>
	<note>
		<title>Repeated</title>
		<content><![CDATA[<en-note><en-media hash="${hash}" type="text/plain"/></en-note>]]></content>
		<resource>
			<data encoding="base64">aGVsbG8=</data>
			<mime>text/plain</mime>
			<recognition><![CDATA[<recoIndex objID="${hash}"/>]]></recognition>
		</resource>
	</note>
</en-export>`, 'utf8');

		await importEnex('', filePath);
		await importEnex('', filePath);

		const resources: ResourceEntity[] = await Resource.all();
		const notes: NoteEntity[] = await Note.all();
		expect(resources.length).toBe(2);
		expect(notes.length).toBe(2);
		expect(resources[0].id).not.toBe(resources[1].id);
		expect(resources[0].id).not.toBe(hash);
		expect(resources[1].id).not.toBe(hash);

		const linkedIds = notes.map(n => {
			const match = n.body.match(/:\/([0-9a-f]{32})/);
			return match ? match[1] : null;
		}).sort();
		expect(linkedIds).toEqual(resources.map(r => r.id).sort());
	});

	it('should never reuse or overwrite an existing profile resource matching the Evernote hash', async () => {
		const objId = '33333333333333333333333333333333';
		const contentMd5 = '5d41402abc4b2a76b9719d911017c592'; // MD5 of "hello"

		for (const existingId of [objId, contentMd5]) {
			const existingResource: ResourceEntity = {
				id: existingId,
				title: `Existing ${existingId}`,
				mime: 'text/plain',
				file_extension: 'txt',
				size: 16,
			};
			await shim.fsDriver().writeFile(Resource.fullPath(existingResource), 'original content', 'utf8');
			await Resource.save(existingResource, { isNew: true });
		}

		const filePath = `${await createTempDir()}/existing.enex`;
		await shim.fsDriver().writeFile(filePath, `<?xml version="1.0" encoding="UTF-8"?>
<en-export>
	<note>
		<title>With ObjID</title>
		<content><![CDATA[<en-note><en-media hash="${objId}" type="text/plain"/></en-note>]]></content>
		<resource>
			<data encoding="base64">aW1wb3J0ZWQtMQ==</data>
			<mime>text/plain</mime>
			<recognition><![CDATA[<recoIndex objID="${objId}"/>]]></recognition>
		</resource>
	</note>
	<note>
		<title>With MD5</title>
		<content><![CDATA[<en-note><en-media hash="${contentMd5}" type="text/plain"/></en-note>]]></content>
		<resource>
			<data encoding="base64">aGVsbG8=</data>
			<mime>text/plain</mime>
		</resource>
	</note>
</en-export>`, 'utf8');

		await importEnex('', filePath);

		const resources: ResourceEntity[] = await Resource.all();
		expect(resources.length).toBe(4);

		// Existing resources remain intact.
		const existingObj = await Resource.load(objId);
		expect(existingObj.title).toBe(`Existing ${objId}`);
		expect(await readFile(Resource.fullPath(existingObj), 'utf8')).toBe('original content');

		const existingMd5 = await Resource.load(contentMd5);
		expect(existingMd5.title).toBe(`Existing ${contentMd5}`);
		expect(await readFile(Resource.fullPath(existingMd5), 'utf8')).toBe('original content');

		// Imported notes point to the new resources with imported content.
		const notes: NoteEntity[] = await Note.all({ order: [{ by: 'title', dir: 'ASC' }] });
		const noteMd5 = notes.find(n => n.title === 'With MD5');
		const noteObj = notes.find(n => n.title === 'With ObjID');

		const objMatch = noteObj.body.match(/:\/([0-9a-f]{32})/);
		const md5Match = noteMd5.body.match(/:\/([0-9a-f]{32})/);
		expect(objMatch).toBeTruthy();
		expect(md5Match).toBeTruthy();
		expect(objMatch[1]).not.toBe(objId);
		expect(md5Match[1]).not.toBe(contentMd5);
		expect(await readFile(Resource.fullPath(await Resource.load(objMatch[1])), 'utf8')).toBe('imported-1');
		expect(await readFile(Resource.fullPath(await Resource.load(md5Match[1])), 'utf8')).toBe('hello');
	});
});
