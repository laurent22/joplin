import Note from '../../models/Note';
import Folder from '../../models/Folder';
import Tag from '../../models/Tag';
import { createTempDir, setupDatabaseAndSynchronizer, switchClient } from '../../testing/test-utils';
import { ImportModuleOutputFormat, ImportOptions } from './types';
import InteropService from './InteropService';
import { NoteEntity } from '../database/types';
import { ImportProgressState } from '../../import-enex';
import { ChangedNoteAction, OnChangedNote } from '../../import-enex-reimport';
import shim from '../../shim';
import { dirname } from '@joplin/utils/path';
import { MarkupToHtml } from '@joplin/renderer';

interface EnexNote {
	title: string;
	body: string;
	created: string;
	updated?: string;
	tags?: string[];
}

// Duplicated from makeEnex in InteropService_Importer_EnexToMd.test.ts, with tags added. It always writes
// note attributes, as Evernote does, because notes imported without them don't count as Evernote notes.
const makeEnex = (notes: EnexNote[]) => {
	const noteXml = notes.map(n => `<note>
		<title>${n.title}</title>
		<content><![CDATA[<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE en-note SYSTEM "http://xml.evernote.com/pub/enml2.dtd"><en-note>${n.body}</en-note>]]></content>
		<created>${n.created}</created>
		${n.updated ? `<updated>${n.updated}</updated>` : ''}
		${(n.tags ?? []).map(t => `<tag>${t}</tag>`).join('')}
		<note-attributes><author>Author</author></note-attributes>
	</note>`);
	return `<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE en-export SYSTEM "http://xml.evernote.com/pub/evernote-export4.dtd"><en-export export-date="20200101T000000Z" application="Evernote" version="10">${noteXml.join('')}</en-export>`;
};

const writeEnex = async (path: string, notes: EnexNote[]) => {
	await shim.fsDriver().mkdir(dirname(path));
	await shim.fsDriver().writeFile(path, makeEnex(notes), 'utf8');
	return path;
};

const importEnex = (path: string, options: ImportOptions = {}) => {
	return InteropService.instance().import({ path, format: 'enex', outputFormat: ImportModuleOutputFormat.Markdown, ...options });
};

const reimportEnex = (path: string, options: ImportOptions = {}) => importEnex(path, { updateEarlierImport: true, ...options });

const isReport = (note: NoteEntity) => note.title.startsWith('Import report');

const notesByTitle = async (title: string) => (await Note.all()).filter(n => n.title === title);

const noteByTitle = async (title: string) => {
	const notes = await notesByTitle(title);
	expect(notes.length).toBe(1);
	return notes[0];
};

const link = (title: string) => `<a href="evernote:///view/1/s1/0000/0000/">${title}</a>`;

const created = '20200101T000000Z';
const updated = '20200102T000000Z';
const updatedTime = Date.UTC(2020, 0, 2);

describe('InteropService_Importer_EnexReimport', () => {
	beforeEach(async () => {
		await setupDatabaseAndSynchronizer(1);
		await switchClient(1);
	});

	it('updates notes from an earlier import in place', async () => {
		const olderFolder = await Folder.save({ title: 'Older import' });
		const older = await Note.save({
			title: 'Older note',
			body: 'Old conversion',
			parent_id: olderFolder.id,
			source: 'evernote.mobile.android',
			created_time: Date.UTC(2020, 0, 1),
			updated_time: updatedTime,
			user_created_time: Date.UTC(2020, 0, 1),
			user_updated_time: updatedTime,
		}, { autoTimestamp: false });
		const path = await writeEnex(`${await createTempDir()}/notes.enex`, [{ title: 'Imported note', body: 'First', created: '20200103T000000Z', updated: '20200104T000000Z', tags: ['enex1'] }]);
		await importEnex(path);
		const imported = await noteByTitle('Imported note');
		await Tag.addNoteTagByTitle(imported.id, 'joplin-tag');

		await writeEnex(path, [
			{ title: 'Older note', body: 'New conversion', created, updated },
			{ title: 'Imported note', body: 'Second', created: '20200103T000000Z', updated: '20200104T000000Z', tags: ['enex1', 'enex2'] },
		]);
		let progress: ImportProgressState = null;
		await reimportEnex(path, { onProgress: (state: ImportProgressState) => progress = { ...state } });

		const olderAfter = await Note.load(older.id);
		expect(olderAfter).toMatchObject({ parent_id: olderFolder.id, user_updated_time: updatedTime });
		expect(olderAfter.body).toContain('New conversion');
		expect(olderAfter.updated_time).toBeGreaterThan(older.updated_time);

		const importedAfter = await Note.load(imported.id);
		expect(importedAfter).toMatchObject({ parent_id: imported.parent_id, user_updated_time: imported.user_updated_time });
		expect(importedAfter.body).toContain('Second');
		expect(importedAfter.updated_time).toBeGreaterThan(imported.updated_time);
		expect((await Tag.tagsByNoteId(imported.id)).map(t => t.title).sort()).toEqual(['enex1', 'enex2', 'joplin-tag']);

		expect((await Note.all()).filter(n => !isReport(n)).length).toBe(2);
		expect(progress).toMatchObject({ created: 0, updated: 2, skipped: 0 });
	});

	test.each<[ChangedNoteAction, string, number]>([
		['keep', 'Edited in Joplin', 1],
		['overwrite', 'Second version', 1],
		['both', 'Edited in Joplin', 2],
	])('asks about notes changed in Joplin: %s', async (action, expectedBody, expectedCount) => {
		const path = await writeEnex(`${await createTempDir()}/notes.enex`, [{ title: 'Edited', body: 'First version', created, updated }]);
		await importEnex(path);
		const original = await noteByTitle('Edited');
		await Note.save({ id: original.id, body: 'Edited in Joplin' });

		await writeEnex(path, [{ title: 'Edited', body: 'Second version', created, updated }]);
		const calls: NoteEntity[][] = [];
		const onChangedNote: OnChangedNote = async (existing, incoming) => {
			calls.push([existing, incoming]);
			return action;
		};
		const result = await reimportEnex(path, { onChangedNote });

		expect(calls.length).toBe(1);
		expect(calls[0][0]).toMatchObject({ id: original.id, body: 'Edited in Joplin' });
		expect(calls[0][1].body).toContain('Second version');

		const originalAfter = await Note.load(original.id);
		expect(originalAfter.body).toContain(expectedBody);
		const notes = await notesByTitle('Edited');
		expect(notes.length).toBe(expectedCount);
		const report = await Note.load(result.reportNoteId);
		expect(report.body).toContain(`(:/${original.id})`);

		if (action === 'overwrite') expect(originalAfter.user_updated_time).toBe(updatedTime);
		if (action === 'both') {
			const copy = notes.find(n => n.id !== original.id);
			expect(copy.body).toContain('Second version');
			expect(copy.parent_id).not.toBe(original.parent_id);
			expect(await Folder.load(copy.parent_id)).toBeTruthy();
			expect(report.body).toMatch(new RegExp(`:/${copy.id}.*:/${original.id}`));
		}
	});

	it('does not add a copy on every re-import after keep both', async () => {
		const path = await writeEnex(`${await createTempDir()}/notes.enex`, [{ title: 'Edited', body: 'First version', created, updated }]);
		await importEnex(path);
		const original = await noteByTitle('Edited');
		await Note.save({ id: original.id, body: 'Edited in Joplin' });

		await writeEnex(path, [{ title: 'Edited', body: 'Second version', created, updated: '20200103T000000Z' }]);
		await reimportEnex(path);
		const copy = (await notesByTitle('Edited')).find(n => n.id !== original.id);
		expect(copy.body).toContain('Second version');

		await writeEnex(path, [{ title: 'Edited', body: 'Third version', created, updated: '20200103T000000Z' }]);
		const onChangedNote = jest.fn<Promise<ChangedNoteAction>, []>(async () => 'both');
		await reimportEnex(path, { onChangedNote });

		expect(onChangedNote).not.toHaveBeenCalled();
		expect((await notesByTitle('Edited')).length).toBe(2);
		expect((await Note.load(original.id)).body).toBe('Edited in Joplin');
		expect((await Note.load(copy.id)).body).toContain('Third version');
	});

	it('does not add a copy on every re-import of a note imported twice', async () => {
		const path = await writeEnex(`${await createTempDir()}/notes.enex`, [{ title: 'Twice', body: 'First version', created, updated }]);
		await importEnex(path);
		await importEnex(path);
		const [first, second] = (await notesByTitle('Twice')).sort((a, b) => a.id < b.id ? -1 : 1);

		await writeEnex(path, [{ title: 'Twice', body: 'Second version', created, updated }]);
		await reimportEnex(path);
		const result = await reimportEnex(path);

		expect((await notesByTitle('Twice')).length).toBe(2);
		expect((await Note.load(first.id)).body).toContain('Second version');
		expect((await Note.load(second.id)).body).toContain('First version');
		const report = await Note.load(result.reportNoteId);
		expect(report.body).toMatch(new RegExp(`:/${first.id}.*:/${second.id}`));
		expect(report.body).toContain('Notes imported as new: 0');
	});

	it('asks about notes converted to Markdown in Joplin', async () => {
		const path = await writeEnex(`${await createTempDir()}/notes.enex`, [{ title: 'Converted', body: 'First version', created, updated }]);
		await importEnex(path, { outputFormat: ImportModuleOutputFormat.Html });
		const original = await noteByTitle('Converted');
		// As convertNoteToMarkdown saves it, which keeps user_updated_time
		await Note.save({ id: original.id, body: 'Converted', markup_language: MarkupToHtml.MARKUP_LANGUAGE_MARKDOWN, updated_time: Date.now() }, { autoTimestamp: false });

		const onChangedNote = jest.fn<Promise<ChangedNoteAction>, []>(async () => 'keep');
		await reimportEnex(path, { outputFormat: ImportModuleOutputFormat.Html, onChangedNote });

		expect(onChangedNote).toHaveBeenCalledTimes(1);
		expect(await Note.load(original.id)).toMatchObject({ body: 'Converted', markup_language: MarkupToHtml.MARKUP_LANGUAGE_MARKDOWN, user_updated_time: updatedTime });
	});

	it('leaves trashed and locked notes alone', async () => {
		const dir = await createTempDir();
		const firstVersion = [
			{ title: 'Trashed', body: 'First version', created, updated },
			{ title: 'Duplicate', body: 'First version', created, updated },
			{ title: 'Locked', body: 'First version', created, updated },
		];
		const path = await writeEnex(`${dir}/notes.enex`, firstVersion);
		await importEnex(path);
		await importEnex(await writeEnex(`${dir}/duplicate.enex`, [firstVersion[1]]));
		const trashed = await noteByTitle('Trashed');
		await Note.delete(trashed.id, { toTrash: true });
		const [trashedDuplicate, liveDuplicate] = await notesByTitle('Duplicate');
		await Note.delete(trashedDuplicate.id, { toTrash: true });
		const locked = await noteByTitle('Locked');
		await Note.save({ id: locked.id, is_locked: 1 });

		await writeEnex(path, firstVersion.map(n => ({ ...n, body: 'Second version' })));
		let progress: ImportProgressState = null;
		const result = await reimportEnex(path, { onProgress: (state: ImportProgressState) => progress = { ...state } });

		const trashedAfter = await noteByTitle('Trashed');
		expect(trashedAfter.deleted_time).toBeGreaterThan(0);
		expect(trashedAfter.body).toContain('First version');
		expect((await Note.load(trashedDuplicate.id)).deleted_time).toBeGreaterThan(0);
		expect((await Note.load(trashedDuplicate.id)).body).toContain('First version');
		expect((await Note.load(liveDuplicate.id)).body).toContain('Second version');
		expect(await Note.load(locked.id)).toMatchObject({ is_locked: 1, body: locked.body });
		expect((await Note.all()).filter(n => !isReport(n)).length).toBe(4);
		expect(progress).toMatchObject({ created: 0, updated: 1, skipped: 2 });

		const report = await Note.load(result.reportNoteId);
		expect(report.body).toContain(`(:/${trashed.id})`);
		expect(report.body).toContain(`(:/${locked.id})`);
	});

	it('imports notes without a match and reports possibly renamed notes', async () => {
		const path = await writeEnex(`${await createTempDir()}/notes.enex`, [{ title: 'Original', body: 'First version', created, updated }]);
		await importEnex(path);
		const renamed = await noteByTitle('Original');
		await Note.save({ id: renamed.id, title: 'Renamed' });

		const result = await reimportEnex(path);

		const imported = await noteByTitle('Original');
		expect(imported.id).not.toBe(renamed.id);
		expect((await Note.load(renamed.id)).title).toBe('Renamed');
		const report = await Note.load(result.reportNoteId);
		expect(report.body).toMatch(new RegExp(`:/${imported.id}.*:/${renamed.id}`));
		expect(report.body).toContain('Notes imported as new: 1');

		const plainResult = await importEnex(path);

		expect((await notesByTitle('Original')).length).toBe(2);
		expect(plainResult.reportNoteId).toBeUndefined();
	});

	test.each([
		['a single file', false],
		['a directory', true],
	])('resolves links to updated notes in other notebooks: %s', async (_label, isDirectory) => {
		const dir = await createTempDir();
		const notes = (version: string) => [
			{ title: 'Target', body: version, created, updated },
			{ title: 'Linker', body: `${version} ${link('Target')}`, created: '20200105T000000Z', updated: '20200106T000000Z' },
		];
		const write = async (version: string) => {
			if (!isDirectory) return writeEnex(`${dir}/notes.enex`, notes(version));
			await writeEnex(`${dir}/a.enex`, notes(version).slice(0, 1));
			await writeEnex(`${dir}/b.enex`, notes(version).slice(1));
			return dir;
		};
		await importEnex(await write('First'));
		const target = await noteByTitle('Target');
		const otherFolder = await Folder.save({ title: 'Other' });
		await Note.moveToFolder(target.id, otherFolder.id);

		await reimportEnex(await write('Second'));

		const linker = await noteByTitle('Linker');
		expect(linker.body).toContain('Second');
		expect(linker.body).toContain(`[Target](:/${target.id})`);
		expect((await noteByTitle('Target')).parent_id).toBe(otherFolder.id);
	});

	it('resolves links to notes of an earlier directory import when re-importing one file', async () => {
		const dir = await createTempDir();
		await writeEnex(`${dir}/a.enex`, [{ title: 'Target', body: 'Target', created, updated }]);
		const linkerPath = await writeEnex(`${dir}/b.enex`, [{ title: 'Linker', body: `Linker ${link('Target')}`, created: '20200105T000000Z', updated: '20200106T000000Z' }]);
		await importEnex(dir);
		const target = await noteByTitle('Target');
		expect((await noteByTitle('Linker')).body).toContain(`[Target](:/${target.id})`);

		const result = await reimportEnex(linkerPath);

		expect((await noteByTitle('Linker')).body).toContain(`[Target](:/${target.id})`);
		expect((await Note.load(result.reportNoteId)).body).not.toContain('Unresolved');
	});

	it('removes the empty notebooks a re-import created', async () => {
		const dir = await createTempDir();
		await writeEnex(`${dir}/Stack/a.enex`, [{ title: 'A', body: 'A', created, updated }]);
		await writeEnex(`${dir}/b.enex`, [{ title: 'B', body: 'B', created: '20200103T000000Z', updated }]);
		await importEnex(dir);
		const foldersBefore = await Folder.all();

		await writeEnex(`${dir}/b.enex`, [{ title: 'B', body: 'B', created: '20200103T000000Z', updated }, { title: 'New', body: 'New', created: '20200104T000000Z' }]);
		await reimportEnex(dir);

		const folders = await Folder.all();
		const newNote = await noteByTitle('New');
		const newNoteFolder = folders.find(f => f.id === newNote.parent_id);
		expect(newNoteFolder.title).toBe('b (1)');
		expect(folders.map(f => f.id).sort()).toEqual([...foldersBefore.map(f => f.id), newNoteFolder.id].sort());

		const plainDir = await createTempDir();
		await writeEnex(`${plainDir}/empty.enex`, []);
		await importEnex(plainDir);
		expect((await Folder.all()).map(f => f.title)).toContain('empty');
	});

	it('never deletes notes when removing an empty notebook', async () => {
		const path = await writeEnex(`${await createTempDir()}/notes.enex`, [{ title: 'Note', body: 'First version', created, updated }]);
		await importEnex(path);
		// A note that arrives, for example by sync, after the notebook was found empty
		let arrivedNoteId = '';
		jest.spyOn(Folder, 'noteCount').mockImplementation(async (parentId: string) => {
			arrivedNoteId = (await Note.save({ title: 'Arrived', parent_id: parentId })).id;
			return 0;
		});

		try {
			await reimportEnex(path);
		} finally {
			jest.restoreAllMocks();
		}

		expect(await Note.load(arrivedNoteId)).toBeTruthy();
	});

	it('saves the report in an existing notebook after removing empty notebooks', async () => {
		const path = await writeEnex(`${await createTempDir()}/notes.enex`, [{ title: 'Note', body: 'First version', created, updated }]);
		await importEnex(path);
		const importFolder = await Folder.load((await noteByTitle('Note')).parent_id);
		const trashedFolder = await Folder.save({ title: 'Trashed', deleted_time: Date.now() });

		await writeEnex(path, [{ title: 'Note', body: 'Second version', created, updated }]);
		const result = await reimportEnex(path, { reportFolderId: trashedFolder.id });

		expect((await Folder.all()).map(f => f.id).sort()).toEqual([importFolder.id, trashedFolder.id].sort());
		expect((await Note.load(result.reportNoteId)).parent_id).toBe(importFolder.id);
	});

	test.each([
		['in one file', false],
		['in two subdirectories', true],
	])('handles the same note twice in one re-import: %s', async (_label, isDirectory) => {
		const dir = await createTempDir();
		const notes = (version: string) => [
			{ title: 'Note', body: version, created, updated },
			{ title: 'Linker', body: `${version} ${link('Note')}`, created: '20200105T000000Z', updated: '20200106T000000Z' },
		];
		await importEnex(await writeEnex(`${dir}/first.enex`, notes('First')));
		const note = await noteByTitle('Note');

		const reimportDir = await createTempDir();
		const [secondNote, secondLinker] = notes('Second');
		if (isDirectory) {
			await writeEnex(`${reimportDir}/x/notes.enex`, [secondNote]);
			await writeEnex(`${reimportDir}/y/notes.enex`, [secondNote]);
			await writeEnex(`${reimportDir}/links.enex`, [secondLinker]);
		} else {
			await writeEnex(`${reimportDir}/notes.enex`, [secondNote, secondNote, secondLinker]);
		}
		const errors: Error[] = [];
		await reimportEnex(isDirectory ? reimportDir : `${reimportDir}/notes.enex`, { onError: error => errors.push(error) });

		expect(errors).toEqual([]);
		expect((await noteByTitle('Note')).id).toBe(note.id);
		expect((await noteByTitle('Note')).body).toContain('Second');
		expect((await noteByTitle('Linker')).body).toContain(`[Note](:/${note.id})`);
	});
});
