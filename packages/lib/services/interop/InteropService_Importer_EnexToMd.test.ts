import Note from '../../models/Note';
import { createTempDir, setupDatabaseAndSynchronizer, supportDir, switchClient } from '../../testing/test-utils';
import { ImportModuleOutputFormat, ImportOptions } from './types';
import InteropService from './InteropService';
import Folder from '../../models/Folder';
import { isRecoverableError } from '../../import-enex';
import Setting from '../../models/Setting';
import { MarkupToHtml } from '@joplin/renderer';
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

interface EnexNote {
	title: string;
	body: string;
	created: string;
	updated?: string;
	source?: string;
}

const makeEnex = (notes: EnexNote[]) => {
	const noteXml = notes.map(n => `<note>
		<title>${n.title}</title>
		<content><![CDATA[<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE en-note SYSTEM "http://xml.evernote.com/pub/enml2.dtd"><en-note>${n.body}</en-note>]]></content>
		<created>${n.created}</created>
		${n.updated ? `<updated>${n.updated}</updated>` : ''}
		${n.source ? `<note-attributes><source-url>${n.source}</source-url></note-attributes>` : ''}
	</note>`);
	return `<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE en-export SYSTEM "http://xml.evernote.com/pub/evernote-export4.dtd"><en-export export-date="20200101T000000Z" application="Evernote" version="10">${noteXml.join('')}</en-export>`;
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

	it('should import subdirectories as parent notebooks', async () => {
		const errors: Error[] = [];
		await importTestFile('stacks', error => errors.push(error));
		expect(errors).toEqual([]);

		const folders = await Folder.all();
		const folderByTitle = (title: string) => folders.find(f => f.title === title);
		expect(folders.map(f => f.title).sort()).toEqual(['Notebook A', 'Notebook B', 'Stack', 'Sub', 'Top']);
		expect(folderByTitle('Top').parent_id).toBe('');
		expect(folderByTitle('Stack').parent_id).toBe('');
		expect(folderByTitle('Notebook A').parent_id).toBe(folderByTitle('Stack').id);
		expect(folderByTitle('Sub').parent_id).toBe(folderByTitle('Stack').id);
		expect(folderByTitle('Notebook B').parent_id).toBe(folderByTitle('Sub').id);

		const notes = await Note.all();
		expect(notes.find(n => n.title === 'Note B').parent_id).toBe(folderByTitle('Notebook B').id);
	});

	it('should import web clips as HTML if the setting is enabled', async () => {
		Setting.setValue('import.enexWebClipsAsHtml', true);
		await importTestFile('web_clips.enex');

		const notes = await Note.all();
		expect(notes.find(n => n.title === 'Article clip').markup_language).toBe(MarkupToHtml.MARKUP_LANGUAGE_HTML);
		expect(notes.find(n => n.title === 'Plain note').markup_language).toBe(MarkupToHtml.MARKUP_LANGUAGE_MARKDOWN);
	});

	it.each([false, true])('should keep text colours in Markdown if the setting is enabled: %s', async (keepColors) => {
		Setting.setValue('import.enexKeepTextColors', keepColors);
		await importTestFile('web_clips.enex');

		const body = (await Note.all()).find(n => n.title === 'Plain note').body;
		expect(body).toBe(keepColors ? 'Plain <span style="color: #cc0000">content</span>' : 'Plain content');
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

	it('should create no report for a clean import', async () => {
		const result = await InteropService.instance().import({ path: `${supportDir}/../enex_to_md/web_clips.enex`, format: 'enex' });

		expect((await Note.all()).some(n => n.title.startsWith('Import report'))).toBe(false);
		expect(result.reportNoteId).toBeUndefined();
		expect(result.warnings).toEqual([]);
	});

	it('should create a report for a note with a missing attachment', async () => {
		const dir = await createTempDir();
		const path = `${dir}/missing.enex`;
		await shim.fsDriver().writeFile(path, makeEnex([{
			title: 'Needs attachment',
			body: '<en-media hash="0123456789abcdef0123456789abcdef" type="image/png"/>',
			created: '20200101T000000Z',
		}]), 'utf8');
		const folder = await Folder.save({ title: 'Report folder' });

		const result = await InteropService.instance().import({ path, format: 'enex', reportFolderId: folder.id });

		const imported = (await Note.all()).find(n => n.title === 'Needs attachment');
		const report = await Note.load(result.reportNoteId);
		expect(report.parent_id).toBe(folder.id);
		expect(report.title).toBe('Import report: missing.enex');
		expect(report.body).toContain(`[Needs attachment](:/${imported.id})`);
		expect(result.warnings).toEqual(['The import report was saved as the note "Import report: missing.enex" in the notebook "Report folder".']);
	});

	it('should list unresolved note links in import order', async () => {
		const dir = await createTempDir();
		const path = `${dir}/unresolved.enex`;
		const titles = ['E', 'A', 'D', 'B', 'C'].map(t => `Links ${t}`);
		await shim.fsDriver().writeFile(path, makeEnex(titles.map(title => ({
			title,
			body: '<div><a href="evernote:///view/1/s1/aaaa/aaaa/">Missing note</a></div>',
			created: '20200101T000000Z',
		}))), 'utf8');

		const result = await InteropService.instance().import({ path, format: 'enex' });

		const reportBody = (await Note.load(result.reportNoteId)).body;
		const positions = titles.map(t => reportBody.indexOf(`[${t}]`));
		expect(positions.every(p => p >= 0)).toBe(true);
		expect(positions).toEqual([...positions].sort((a, b) => a - b));
	});
});
