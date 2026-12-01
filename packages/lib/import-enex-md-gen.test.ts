import { NoteEntity, ResourceEntity, ResourceOcrStatus, TagEntity } from './services/database/types';
import shim from './shim';

import { readFile, stat } from 'fs/promises';
import * as os from 'os';
import { filename } from './path-utils';
import { setupDatabaseAndSynchronizer, switchClient, expectNotThrow, supportDir, expectThrow } from './testing/test-utils';
const { enexXmlToMd } = require('./import-enex-md-gen.js');
import importEnex, { ImportOptions } from './import-enex';
import Note from './models/Note';
import Tag from './models/Tag';
import Resource from './models/Resource';
import Setting from './models/Setting';
import { MarkupToHtml } from '@joplin/renderer';
import { EnexImportReport, newConversionStats } from './import-enex-report';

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

			let actualMd = await enexXmlToMd(`<div>${html}</div>`, [], [], null, { keepColors: true });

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

		const note: NoteEntity = (await Note.all())[0];
		expect(note.title).toBe('Test Note for Export');
		expect(note.body).toBe([
			'    Hello, World.',
			'',
			'![snapshot-DAE9FC15-88E3-46CF-B744-DA9B1B56EB57.jpg](:/3d0f4d01abc02cf8c4dc1c796df8c4b2)',
		].join('\n'));
		expect(note.created_time).toBe(1375217524000);
		expect(note.updated_time).toBe(1376560800000);
		expect(note.latitude).toBe('33.88394692');
		expect(note.longitude).toBe('-117.91913551');
		expect(note.altitude).toBe('96.0000');
		expect(note.author).toBe('Brett Kelly');

		const tag: TagEntity = (await Tag.tagsByNoteId(note.id))[0];
		expect(tag.title).toBe('fake-tag');

		const resource: ResourceEntity = (await Resource.all())[0];
		expect(resource.id).toBe('3d0f4d01abc02cf8c4dc1c796df8c4b2');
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

	it('should detect the type of resources that have a generic mime type and no filename', async () => {
		await importEnexFile('resource_generic_mime_type.enex');
		const resource: ResourceEntity = (await Resource.all())[0];
		expect(resource.mime).toBe('image/png');
		expect((await Note.all())[0].body).toBe(`![](:/${resource.id})`);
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

	it('should delete temporary resource files after import', async () => {
		const tempFiles = async () => (await shim.fsDriver().readDirStats(Setting.value('tempDir'))).map(s => s.path);
		const before = await tempFiles();
		const errors: string[] = [];
		await importEnexFile('resource_temp_files.enex', { onError: error => errors.push(error.message) });
		expect(errors).toEqual([]);
		expect(await Note.count()).toBe(3);
		expect((await tempFiles()).filter(f => !before.includes(f))).toEqual([]);
	});

	it('should not save the encoded data of resources with an unsupported encoding', async () => {
		const errors: string[] = [];
		await importEnexFile('resource_unsupported_encoding.enex', { onError: error => errors.push(error.message) });
		expect(errors).toEqual(['Cannot decode resource with encoding: hex']);

		const resource: ResourceEntity = (await Resource.all())[0];
		expect(resource.title).toBe('hello.txt');
		expect(resource.size).toBe(0);
		expect(await readFile(Resource.fullPath(resource), 'utf-8')).toBe('');
		expect((await Note.all())[0].body).toBe(`Text\n\n[hello.txt](:/${resource.id})`);
	});

	it('should list resources that cannot be decoded in the import report', async () => {
		const report = new EnexImportReport();
		await importEnexFile('resource_unsupported_encoding.enex', { report });

		expect(report.isEmpty()).toBe(false);
		expect(report.toMarkdown()).toContain('Cannot decode resource with encoding: hex');
	});

	it('should keep the text recognised in images', async () => {
		await importEnexFile('resource_recognition.enex');
		const resources = await Resource.all();
		const image = resources.find(r => r.mime === 'image/png');
		const pdf = resources.find(r => r.mime === 'application/pdf');

		expect(image.id).toBe('e9dd2797018cad79186e03e8c5aec8dc');
		expect(image.ocr_text).toBe('Shop & Café');
		expect(image.ocr_status).toBe(ResourceOcrStatus.Done);
		expect(pdf.ocr_text).toBe('');
		expect(pdf.ocr_status).toBe(ResourceOcrStatus.Todo);
	});

	it('should use the timestamp of resources as their creation time', async () => {
		const importStart = Date.now();
		await importEnexFile('resource_timestamp.enex');
		const resources = await Resource.all();
		const withTimestamp = resources.find(r => r.mime === 'text/plain');
		const withoutTimestamp = resources.find(r => r.mime === 'image/png');

		expect(withTimestamp.created_time).toBe(Date.UTC(2018, 2, 6, 9, 11, 8));
		expect(withTimestamp.user_created_time).toBe(withTimestamp.created_time);
		expect(withTimestamp.updated_time).toBeGreaterThanOrEqual(importStart);
		expect(withoutTimestamp.created_time).toBeGreaterThanOrEqual(importStart);
	});

	it('should take the source URL of web clips from the clip if the note has none', async () => {
		await importEnexFile('web_clips.enex');
		const notes = await Note.all();
		const sourceUrl = (title: string) => notes.find(n => n.title === title).source_url;

		expect(sourceUrl('Article clip')).toBe('https://example.com/search?q=a%3Ab&page=2');
		expect(sourceUrl('Full page clip')).toBe('https://example.com/from-attributes');
		expect(sourceUrl('Plain note')).toBe('');
	});

	it.each([false, true])('should import full-page and article web clips as HTML if enabled: %s', async (webClipsAsHtml) => {
		await importEnexFile('web_clips.enex', { webClipsAsHtml });
		const notes = await Note.all();
		const noteByTitle = (title: string) => notes.find(n => n.title === title);
		const html = MarkupToHtml.MARKUP_LANGUAGE_HTML;
		const markdown = MarkupToHtml.MARKUP_LANGUAGE_MARKDOWN;

		expect(noteByTitle('Article clip').markup_language).toBe(webClipsAsHtml ? html : markdown);
		expect(noteByTitle('Full page clip').markup_language).toBe(webClipsAsHtml ? html : markdown);
		expect(noteByTitle('Simplified clip').markup_language).toBe(markdown);
		expect(noteByTitle('Plain note').markup_language).toBe(markdown);
		expect(noteByTitle('Article clip').body).toContain(`:/${noteByTitle('Plain note').id}`);
		if (webClipsAsHtml) expect(noteByTitle('Article clip').body).toContain('color:#336699">Left column</td>');
	});

	it('should only keep text colours if enabled', async () => {
		const html = await readExpectedFile('text_colors.html');
		expect(await enexXmlToMd(`<div>${html}</div>`, [], [], null, { keepColors: true })).toContain('<span style="color: #18a841">');
		expect(await enexXmlToMd(`<div>${html}</div>`, [])).not.toContain('<span');
	});

	it('should resolve note links', async () => {
		await importEnexFile('linked_notes.enex', { batchSize: 1 });
		const notes: NoteEntity[] = await Note.all();

		const note1 = notes.find(n => n.title === 'Note 1');
		const note2 = notes.find(n => n.title === 'Note 2');
		const note3 = notes.find(n => n.title === 'Note 3');
		const note4 = notes.find(n => n.title === 'Note 4');
		const note5 = notes.find(n => n.title === 'Note 5');

		expect(notes.length).toBe(7);
		expect(note1.body).toBe(`[Note 2](:/${note2.id})[Note 3](:/${note3.id})[Note 5](:/${note5.id})`);
		expect(note3.body).toBe('[Ambiguous note](evernote:///view/5223870/s49/9cd5e810-fa03-429a-8194-ab847f2f1ab2/c99d9e01-ca35-4c75-ba63-f0c0ef97787d/)');
		expect(note4.body).toBe('[Note 5](https://joplinapp.org)');
		expect(note2.body).toBe(`Testing\n[Note 5](:/${note5.id})`);
	});

	it('should import ENEX files that are not UTF-8', async () => {
		await importEnexFile('latin1_encoding.enex');
		const note = (await Note.all())[0];
		expect(note.title).toBe('Café');
		expect(note.body).toBe('Résumé');
		expect((await Tag.tagsByNoteId(note.id)).map(t => t.title)).toEqual(['Façade']);
	});

	it.each(['md', 'html'])('should save data URL images as resources (%s)', async (outputFormat) => {
		await importEnexFile('data_url_image.enex', { outputFormat });
		const resources = await Resource.all();
		expect(resources).toHaveLength(1);
		expect(resources[0].mime).toBe('image/png');
		expect(await readFile(Resource.fullPath(resources[0]))).toEqual(Buffer.from('iVBORw0KGgo=', 'base64'));

		const note = (await Note.all())[0];
		expect(note.body).not.toContain('data:');
		expect(note.body.split(`:/${resources[0].id}`)).toHaveLength(3);
	});

	it('should look up each tag only once per import', async () => {
		const loadByTitle = jest.spyOn(Tag, 'loadByTitle');
		await importEnexFile('shared_tags.enex');
		expect(loadByTitle.mock.calls.map(c => c[0])).toEqual(['one', 'two', 'One']);
		loadByTitle.mockRestore();

		expect((await Tag.all()).map(t => t.title).sort()).toEqual(['one', 'two']);
		const note3 = (await Note.all()).find(n => n.title === 'Note 3');
		expect((await Tag.tagsByNoteId(note3.id)).map(t => t.title).sort()).toEqual(['one', 'two']);
	});

	it.each([
		['by hash', { id: 'abc', mime: 'image/png', title: 'a.png' }],
		['without id', { mime: 'image/png', title: 'a.png' }],
	])('should resolve en-media resources %s', async (_label, resource: ResourceEntity) => {
		const md = await enexXmlToMd('<en-note><en-media hash="abc" type="image/png"/></en-note>', [resource], []);
		expect(md).toBe('![a.png](:/abc)');
	});

	it('should remove empty hidden divs from imported notes', async () => {
		const empty = await enexXmlToMd('<div style="display:none;--en-chs:&quot;metadata&quot;"> </div><div>Test content</div>', [], []);
		const withContent = await enexXmlToMd('<div style="display:none;">Important data</div><div>Visible text</div>', [], []);

		expect(empty).not.toContain('<div style="display: none;">');
		expect(empty).toContain('Test content');
		expect(withContent).toContain('<div style="display: none;">');
		expect(withContent).toContain('Important data');
	});

	it.each([
		['missing attachments', '<en-note><en-media hash="0123456789abcdef0123456789abcdef" type="image/png"/></en-note>', { missingResources: 1 }],
		['encrypted blocks', '<en-note><en-crypt hint="h" cipher="AES" length="128">RU5DMA==</en-crypt><en-crypt>QQ==</en-crypt></en-note>', { encryptedBlocks: 2 }],
		['unsupported tags', '<en-note><blink>a</blink><blink>b</blink><marquee>c</marquee></en-note>', { unsupportedTags: new Map([['blink', 2], ['marquee', 1]]) }],
	])('should count %s', async (_label, xml, expected) => {
		const stats = newConversionStats();
		await enexXmlToMd(xml, [], [], stats);
		expect(stats).toMatchObject(expected);
	});
});
