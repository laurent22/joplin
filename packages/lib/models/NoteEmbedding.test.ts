import { setupDatabaseAndSynchronizer, switchClient, db } from '../testing/test-utils';
import Note from './Note';
import NoteEmbedding from './NoteEmbedding';

// These tests exercise the storage layer end-to-end against a real database with
// sqlite-vec loaded. Vectors are hand-crafted unit vectors so KNN ordering is
// deterministic — no embedding model required.

describe('NoteEmbedding', () => {

	beforeEach(async () => {
		await setupDatabaseAndSynchronizer(1);
		await switchClient(1);
		// note_embeddings_vec is skipped by test-utils table reset — clear it explicitly.
		await NoteEmbedding.clearAll();
	});

	const skipIfNoVec = () => {
		if (!db(1).sqliteVecAvailable()) {
			// eslint-disable-next-line no-console
			console.warn('Skipping NoteEmbedding vector test: sqlite-vec unavailable');
			return true;
		}
		return false;
	};

	const createNote = async (title = 'note') => Note.save({ title, body: 'body' });

	it('reports zero counts on an empty index', async () => {
		expect(await NoteEmbedding.distinctNoteIdCount()).toBe(0);
		expect(await NoteEmbedding.countByNoteId('note-1')).toBe(0);
		expect(await NoteEmbedding.byNoteId('note-1')).toEqual([]);
	});

	it('similaritySearch returns [] on a fresh profile (vec table not yet created)', async () => {
		if (skipIfNoVec()) return;
		// saveChunks creates the vec table lazily. Calling similaritySearch
		// before any save must not crash with "no such table".
		const results = await NoteEmbedding.similaritySearch([1, 0, 0, 0], { k: 5 });
		expect(results).toEqual([]);
	});

	it('clearAll is a no-op on a fresh profile (vec table not yet created)', async () => {
		if (skipIfNoVec()) return;
		await expect(NoteEmbedding.clearAll()).resolves.toBeUndefined();
	});

	it('saves and reads back chunks for a note', async () => {
		if (skipIfNoVec()) return;
		const note = await createNote('note-1');

		await NoteEmbedding.saveChunks(note.id, 'test-model-v1', [
			{ chunkIndex: 0, chunkText: 'first chunk', vector: [1, 0, 0, 0] },
			{ chunkIndex: 1, chunkText: 'second chunk', vector: [0, 1, 0, 0] },
		]);

		const rows = await NoteEmbedding.byNoteId(note.id);
		expect(rows.length).toBe(2);
		expect(rows[0].chunk_index).toBe(0);
		expect(rows[0].chunk_text).toBe('first chunk');
		expect(rows[0].model_id).toBe('test-model-v1');
		expect(rows[1].chunk_index).toBe(1);
		expect(rows[1].chunk_text).toBe('second chunk');

		expect(await NoteEmbedding.distinctNoteIdCount()).toBe(1);
		expect(await NoteEmbedding.countByNoteId(note.id)).toBe(2);
	});

	it('replaces existing chunks on subsequent saveChunks for the same note', async () => {
		if (skipIfNoVec()) return;
		const note = await createNote('note-1');

		await NoteEmbedding.saveChunks(note.id, 'm', [
			{ chunkIndex: 0, chunkText: 'old', vector: [1, 0, 0, 0] },
			{ chunkIndex: 1, chunkText: 'old', vector: [0, 1, 0, 0] },
		]);
		await NoteEmbedding.saveChunks(note.id, 'm', [
			{ chunkIndex: 0, chunkText: 'new', vector: [0, 0, 1, 0] },
		]);

		const rows = await NoteEmbedding.byNoteId(note.id);
		expect(rows.length).toBe(1);
		expect(rows[0].chunk_text).toBe('new');
	});

	it('similaritySearch returns chunks in distance order', async () => {
		if (skipIfNoVec()) return;
		const note = await createNote('note-1');

		await NoteEmbedding.saveChunks(note.id, 'm', [
			{ chunkIndex: 0, chunkText: 'aligned-with-x', vector: [1, 0, 0, 0] },
			{ chunkIndex: 1, chunkText: 'aligned-with-y', vector: [0, 1, 0, 0] },
			{ chunkIndex: 2, chunkText: 'aligned-with-z', vector: [0, 0, 1, 0] },
		]);

		const results = await NoteEmbedding.similaritySearch([0.9, 0.1, 0, 0], { k: 3 });
		expect(results.length).toBe(3);
		expect(results[0].chunkText).toBe('aligned-with-x');
		expect(results[1].chunkText).toBe('aligned-with-y');
		expect(results[2].chunkText).toBe('aligned-with-z');
		expect(results[0].distance).toBeLessThan(results[1].distance);
		expect(results[1].distance).toBeLessThan(results[2].distance);
	});

	it('similaritySearch respects the noteIds scope filter', async () => {
		if (skipIfNoVec()) return;
		const note1 = await createNote('note-1');
		const note2 = await createNote('note-2');

		await NoteEmbedding.saveChunks(note1.id, 'm', [
			{ chunkIndex: 0, chunkText: 'note-1 chunk', vector: [1, 0, 0, 0] },
		]);
		await NoteEmbedding.saveChunks(note2.id, 'm', [
			{ chunkIndex: 0, chunkText: 'note-2 chunk', vector: [0.95, 0.05, 0, 0] },
		]);

		const all = await NoteEmbedding.similaritySearch([1, 0, 0, 0], { k: 10 });
		expect(all.map(r => r.noteId).sort()).toEqual([note1.id, note2.id].sort());

		const scoped = await NoteEmbedding.similaritySearch([1, 0, 0, 0], { k: 10, noteIds: [note2.id] });
		expect(scoped.length).toBe(1);
		expect(scoped[0].noteId).toBe(note2.id);
	});

	it('similaritySearch returns [] when noteIds is an explicit empty array', async () => {
		if (skipIfNoVec()) return;
		const note = await createNote('note-1');

		await NoteEmbedding.saveChunks(note.id, 'm', [
			{ chunkIndex: 0, chunkText: 'something', vector: [1, 0, 0, 0] },
		]);

		// An empty noteIds means "search within zero notes" — not "no filter".
		const results = await NoteEmbedding.similaritySearch([1, 0, 0, 0], { k: 10, noteIds: [] });
		expect(results).toEqual([]);
	});

	it('deleteByNoteId removes only that note\'s chunks from both tables', async () => {
		if (skipIfNoVec()) return;
		const note1 = await createNote('note-1');
		const note2 = await createNote('note-2');

		await NoteEmbedding.saveChunks(note1.id, 'm', [
			{ chunkIndex: 0, chunkText: 'one', vector: [1, 0, 0, 0] },
		]);
		await NoteEmbedding.saveChunks(note2.id, 'm', [
			{ chunkIndex: 0, chunkText: 'two', vector: [0, 1, 0, 0] },
		]);

		await NoteEmbedding.deleteByNoteId(note1.id);

		expect(await NoteEmbedding.countByNoteId(note1.id)).toBe(0);
		expect(await NoteEmbedding.countByNoteId(note2.id)).toBe(1);

		// And the vec table is in sync: a search returns only note-2's chunk.
		const results = await NoteEmbedding.similaritySearch([1, 0, 0, 0], { k: 10 });
		expect(results.length).toBe(1);
		expect(results[0].noteId).toBe(note2.id);
	});

	it('clearAll wipes everything from both tables', async () => {
		if (skipIfNoVec()) return;
		const note1 = await createNote('note-1');
		const note2 = await createNote('note-2');

		await NoteEmbedding.saveChunks(note1.id, 'm', [
			{ chunkIndex: 0, chunkText: 'a', vector: [1, 0, 0, 0] },
		]);
		await NoteEmbedding.saveChunks(note2.id, 'm', [
			{ chunkIndex: 0, chunkText: 'b', vector: [0, 1, 0, 0] },
		]);

		await NoteEmbedding.clearAll();

		expect(await NoteEmbedding.distinctNoteIdCount()).toBe(0);
		const results = await NoteEmbedding.similaritySearch([1, 0, 0, 0], { k: 10 });
		expect(results.length).toBe(0);
	});

	it('rejects mismatched vector dimensions', async () => {
		if (skipIfNoVec()) return;
		const note = await createNote('note-1');

		await expect(
			NoteEmbedding.saveChunks(note.id, 'm', [
				{ chunkIndex: 0, chunkText: 'a', vector: [1, 0, 0, 0] },
				{ chunkIndex: 1, chunkText: 'b', vector: [1, 0, 0] },
			]),
		).rejects.toThrow(/dimension/);
	});

	test.each([
		{
			label: 'locked',
			mutate: async (id: string) => db(1).exec('UPDATE notes SET is_locked = 1 WHERE id = ?', [id]),
		},
		{
			label: 'trashed',
			mutate: async (id: string) => db(1).exec('UPDATE notes SET deleted_time = ? WHERE id = ?', [Date.now(), id]),
		},
		{
			label: 'conflict',
			mutate: async (id: string) => db(1).exec('UPDATE notes SET is_conflict = 1 WHERE id = ?', [id]),
		},
		{
			label: 'hard-deleted',
			mutate: async (id: string) => db(1).exec('DELETE FROM notes WHERE id = ?', [id]),
		},
	])('excludes $label notes from all read queries even before purge', async ({ mutate }) => {
		if (skipIfNoVec()) return;
		const visible = await createNote('visible');
		const hidden = await createNote('hidden');

		await NoteEmbedding.saveChunks(visible.id, 'm', [
			{ chunkIndex: 0, chunkText: 'visible chunk', vector: [0.9, 0.1, 0, 0] },
		]);
		await NoteEmbedding.saveChunks(hidden.id, 'm', [
			{ chunkIndex: 0, chunkText: 'secret chunk', vector: [1, 0, 0, 0] },
		]);

		await mutate(hidden.id);

		expect(await NoteEmbedding.distinctNoteIdCount()).toBe(1);
		expect((await NoteEmbedding.similaritySearch([1, 0, 0, 0], { k: 5 })).map(r => r.noteId)).toEqual([visible.id]);
		expect((await NoteEmbedding.similaritySearch([1, 0, 0, 0], { k: 5, noteIds: [hidden.id, visible.id] })).map(r => r.noteId)).toEqual([visible.id]);
		expect((await NoteEmbedding.chunksPage({ limit: 10 })).map(r => r.noteId)).toEqual([visible.id]);
		expect(await NoteEmbedding.chunksPage({ noteIds: [hidden.id], limit: 10 })).toEqual([]);
		expect(await NoteEmbedding.vectorsByNoteId(hidden.id)).toEqual([]);
	});

	it('escalates similaritySearch fetchSize when top-k slots are held by ineligible notes', async () => {
		if (skipIfNoVec()) return;
		for (let i = 0; i < 6; i++) {
			const locked = await createNote(`locked-${i}`);
			await NoteEmbedding.saveChunks(locked.id, 'm', [
				{ chunkIndex: 0, chunkText: `secret-${i}`, vector: [1, 0, 0, 0] },
			]);
			await db(1).exec('UPDATE notes SET is_locked = 1 WHERE id = ?', [locked.id]);
		}

		const visibleIds: string[] = [];
		for (let i = 0; i < 3; i++) {
			const note = await createNote(`visible-${i}`);
			visibleIds.push(note.id);
			await NoteEmbedding.saveChunks(note.id, 'm', [
				{ chunkIndex: 0, chunkText: `visible-${i}`, vector: [0.8, 0.6, 0, 0] },
			]);
		}

		const results = await NoteEmbedding.similaritySearch([1, 0, 0, 0], { k: 3 });
		expect(results.map(r => r.noteId).sort()).toEqual(visibleIds.sort());
	});

	it('deleteOrphanedOrIneligible removes stale rows across batch boundaries', async () => {
		if (skipIfNoVec()) return;
		const kept = await createNote('kept');
		await NoteEmbedding.saveChunks(kept.id, 'm', [
			{ chunkIndex: 0, chunkText: 'kept', vector: [0, 1, 0, 0] },
		]);

		// Create 505 stale chunks across the 500-row cleanup batch boundary.
		const locked = await createNote('locked-many-chunks');
		const chunks = Array.from({ length: 505 }, (_unused, i) => ({
			chunkIndex: i,
			chunkText: `stale-${i}`,
			vector: [1, 0, 0, 0],
		}));
		await NoteEmbedding.saveChunks(locked.id, 'm', chunks);
		await db(1).exec('UPDATE notes SET is_locked = 1 WHERE id = ?', [locked.id]);

		await NoteEmbedding.deleteOrphanedOrIneligible();

		expect(await NoteEmbedding.countByNoteId(locked.id)).toBe(0);
		expect(await NoteEmbedding.countByNoteId(kept.id)).toBe(1);
		expect((await NoteEmbedding.similaritySearch([1, 0, 0, 0], { k: 5 })).map(r => r.noteId)).toEqual([kept.id]);
	});

	it('handles and purges orphan vec0 rows without metadata', async () => {
		if (skipIfNoVec()) return;
		const kept = await createNote('kept');
		await NoteEmbedding.saveChunks(kept.id, 'm', [
			{ chunkIndex: 0, chunkText: 'kept', vector: [0, 1, 0, 0] },
		]);
		// Simulate crash-leftover orphan rows in note_embeddings_vec closer than kept.
		for (let rowid = 1000; rowid < 1005; rowid++) {
			await db(1).exec('INSERT INTO note_embeddings_vec(rowid, embedding) VALUES (?, ?)', [rowid, JSON.stringify([1, 0, 0, 0])]);
		}

		// Escalation must look past orphan vec0 rows even before cleanup runs.
		expect((await NoteEmbedding.similaritySearch([1, 0, 0, 0], { k: 1 })).map(r => r.noteId)).toEqual([kept.id]);

		await NoteEmbedding.deleteOrphanedOrIneligible();
		const orphanCount = await db(1).selectOne('SELECT COUNT(*) AS c FROM note_embeddings_vec WHERE rowid >= 1000') as { c: number };
		expect(orphanCount.c).toBe(0);
	});

	it('binds vectors to the exact metadata rowid under concurrent writes', async () => {
		if (skipIfNoVec()) return;
		const note = await createNote('concurrent');
		const chunks = [
			{ chunkIndex: 0, chunkText: 'chunk-0', vector: [1, 0, 0, 0] },
			{ chunkIndex: 1, chunkText: 'chunk-1', vector: [0, 1, 0, 0] },
			{ chunkIndex: 2, chunkText: 'chunk-2', vector: [0, 0, 1, 0] },
		];

		// Interleave Note.save() (and its fire-and-forget ItemChange writes) with saveChunks().
		await Promise.all([
			NoteEmbedding.saveChunks(note.id, 'm', chunks),
			createNote('other-1'),
			createNote('other-2'),
			createNote('other-3'),
		]);

		const vectors = await NoteEmbedding.vectorsByNoteId(note.id);
		expect(vectors).toHaveLength(3);
	});
});
