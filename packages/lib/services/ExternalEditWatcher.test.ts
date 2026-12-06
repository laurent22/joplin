import { setupDatabaseAndSynchronizer, switchClient } from '../testing/test-utils';
import ExternalEditWatcher from './ExternalEditWatcher';
import { appendFile, readFile, utimes } from 'fs/promises';
import Note from '../models/Note';
import { msleep, Second } from '@joplin/utils/time';
import waitFor from '../testing/waitFor';
import { NoteEntity } from './database/types';
import { noteFilename } from './ExternalEditWatcher/utils';
import { basename } from '../path-utils';

const createAndWatchNotes = async (notes: NoteEntity[]) => {
	const watcher = new ExternalEditWatcher();
	const openedPaths: string[] = [];
	watcher.initialize(jest.fn(() => ({
		openItem: (filePath: string)=>{
			openedPaths.push(filePath);
		},
	})), jest.fn());

	const savedNotes = [];
	for (const note of notes) {
		const savedNote = await Note.save(note, { isNew: true });
		await watcher.openAndWatch(savedNote);
		savedNotes.push(savedNote);
	}

	expect(openedPaths).toHaveLength(savedNotes.length);

	return {
		notes: savedNotes,
		filePaths: openedPaths,
		watcher,
	};
};

const createAndWatchNote = async (note: NoteEntity) => {
	const { notes, filePaths, watcher } = await createAndWatchNotes([note]);

	return {
		note: notes[0],
		filePath: filePaths[0],
		watcher,
	};
};

describe('ExternalEditWatcher', () => {
	beforeEach(async () => {
		await setupDatabaseAndSynchronizer(0);
		await switchClient(0);
		jest.useRealTimers();
	});

	test('should handle rapid changes to a file', async () => {
		const { filePath, watcher, note } = await createAndWatchNote({
			title: 'Testing',
			body: 'test',
		});

		try {
			await appendFile(filePath, '1');
			// Change the note several times, with a brief delay between each:
			await msleep(10);
			await appendFile(filePath, '2');
			await msleep(10);
			await appendFile(filePath, '3');
			await msleep(10);
			await appendFile(filePath, '4');

			// Should detect both changes
			await waitFor(async () => {
				expect(await Note.load(note.id)).toMatchObject({
					title: 'Testing',
					body: 'test1234',
				});
			});
		} finally {
			await watcher.stopWatchingAll();
		}
	});

	test('should detect changes made to different files', async () => {
		const { filePaths, watcher, notes } = await createAndWatchNotes([
			{ title: 'Test 1', body: 'Test' },
			{ title: 'Test 2', body: 'Test' },
		]);

		try {
			await appendFile(filePaths[0], ' (updated 1)');
			await appendFile(filePaths[1], ' (updated 2)');

			await waitFor(async () => {
				expect(await Note.load(notes[0].id)).toMatchObject({
					title: 'Test 1',
					body: 'Test (updated 1)',
				});
				expect(await Note.load(notes[1].id)).toMatchObject({
					title: 'Test 2',
					body: 'Test (updated 2)',
				});
			});
		} finally {
			await watcher.stopWatchingAll();
		}
	});

	// In some cases, multiple "update" events are received when Joplin updates an external
	// editor's temporary file. If an update event doesn't change the temp file's content (e.g.
	// if the update event only adjusts the timestamp), Joplin should ignore the event to avoid
	// overwriting the note with old content.
	// See #16350.
	test('should ignore change events that don\'t change the file\'s content', async () => {
		const { filePaths, watcher, notes } = await createAndWatchNotes([
			{ title: 'Test', body: 'Initial content' },
		]);
		try {
			// Apply an edit and wait to ensure that the initial watcher events
			// have been processed.
			await appendFile(filePaths[0], ' (updated)');
			await waitFor(async () => {
				expect(await Note.load(notes[0].id)).toMatchObject({
					title: 'Test',
					body: 'Initial content (updated)',
				});
			});

			await Note.save({ id: notes[0].id, body: 'Out-of-sync' });
			expect(await readFile(filePaths[0], 'utf-8')).toContain('Initial content');

			// Updating the file without changing its content should not overwrite the new content
			// in the note:
			await utimes(filePaths[0], new Date(new Date().getTime() + Second), new Date(new Date().getTime() + Second));

			// Should be unchanged after a brief delay
			await msleep(200);
			// ...and after any pending change events are applied
			await watcher.stopWatching(notes[0].id);
			expect(await Note.load(notes[0].id)).toMatchObject({ body: 'Out-of-sync' });
		} finally {
			await watcher.stopWatchingAll();
		}
	});

	test.each([
		['Project plan', 'Project_plan_abc1234.md'],
		['Project\u00A0plan\u3000v2', 'Project_plan_v2_abc1234.md'],
		['', 'Untitled_abc1234.md'],
		['../../etc/passwd', '_.._etc_passwd_abc1234.md'],
		['a<b>c:"d"|e?*\\f\tg', 'a_b_c__d__e___f_g_abc1234.md'],
		['.hidden', 'hidden_abc1234.md'],
		['...', 'Untitled_abc1234.md'],
		['Ends with dot. ', 'Ends_with_dot_abc1234.md'],
		['CON', '____abc1234.md'],
		['aux.notes', '_aux.notes_abc1234.md'],
		['Console.log', 'Console.log_abc1234.md'],
		['Plan\u202E draft', 'Plan_draft_abc1234.md'],
		['\u{1F600}'.repeat(60), `${'\u{1F600}'.repeat(50)}_abc1234.md`],
	])('should build a safe filename from the note title %j', (title, expected) => {
		expect(noteFilename(title, 'abc1234')).toBe(expected);
	});

	test('should keep the same file when the note is renamed', async () => {
		const { filePath, watcher, note } = await createAndWatchNote({ title: 'Meeting notes [draft]', body: 'Notes' });

		try {
			expect(basename(filePath)).toBe(`Meeting_notes_[draft]_${note.id.substring(0, 7)}.md`);

			const renamedNote = await Note.save({ id: note.id, title: 'Meeting notes v2' });
			await watcher.updateNoteFile(await Note.load(renamedNote.id));
			expect(await readFile(filePath, 'utf-8')).toContain('Meeting notes v2');
			expect(watcher.watchedFiles()).toEqual([filePath]);
		} finally {
			await watcher.stopWatchingAll();
		}
	});

	test('should use the full id when two watched notes share the same short id', async () => {
		const { filePaths, watcher, notes } = await createAndWatchNotes([
			{ id: `abcdef0${'1'.repeat(25)}`, title: 'Same', body: 'One' },
			{ id: `abcdef0${'2'.repeat(25)}`, title: 'Same', body: 'Two' },
		]);

		try {
			expect(basename(filePaths[0])).toBe('Same_abcdef0.md');
			expect(basename(filePaths[1])).toBe(`Same_${notes[1].id}.md`);

			await appendFile(filePaths[1], ' (updated)');
			await waitFor(async () => {
				expect(await Note.load(notes[1].id)).toMatchObject({ body: 'Two (updated)' });
			});
			expect(await Note.load(notes[0].id)).toMatchObject({ body: 'One' });
		} finally {
			await watcher.stopWatchingAll();
		}
	});

	test('should save an edit made before the initial scan of a file that is not the first watched one', async () => {
		const { filePaths, watcher, notes } = await createAndWatchNotes([
			{ title: 'Test 1', body: 'One' },
			{ title: 'Test 2', body: 'Two' },
		]);

		try {
			await appendFile(filePaths[1], ' (updated)');
			await waitFor(async () => {
				expect(await Note.load(notes[1].id)).toMatchObject({ body: 'Two (updated)' });
			});
		} finally {
			await watcher.stopWatchingAll();
		}
	});

	test('should save an edit made right after Joplin updated the file', async () => {
		const { filePath, watcher, note } = await createAndWatchNote({ title: 'Test', body: 'Initial' });

		try {
			const updatedNote = await Note.save({ id: note.id, body: 'From sync' });
			await watcher.updateNoteFile(await Note.load(updatedNote.id));
			// Both writes may be reported as a single change event
			await appendFile(filePath, ' (updated)');
			await waitFor(async () => {
				expect(await Note.load(note.id)).toMatchObject({ body: 'From sync (updated)' });
			});
		} finally {
			await watcher.stopWatchingAll();
		}
	});
});
