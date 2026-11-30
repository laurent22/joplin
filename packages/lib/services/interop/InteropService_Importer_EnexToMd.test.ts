import Note from '../../models/Note';
import { setupDatabaseAndSynchronizer, supportDir, switchClient } from '../../testing/test-utils';
import { ImportModuleOutputFormat, ImportOptions } from './types';
import InteropService from './InteropService';
import Folder from '../../models/Folder';
import { isRecoverableError } from '../../import-enex';
import Setting from '../../models/Setting';
import { MarkupToHtml } from '@joplin/renderer';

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
});
