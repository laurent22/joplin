import { db, setupDatabaseAndSynchronizer, switchClient } from '../../../../testing/test-utils';
import Folder from '../../../../models/Folder';
import Note from '../../../../models/Note';
import Setting from '../../../../models/Setting';
import AiService from '../../AiService';
import EmbeddingIndexer from '../../EmbeddingIndexer';
import SearchService from '../../SearchService';
import TestEmbeddingProvider from '../../testing/TestEmbeddingProvider';
import semanticSearchNotes from './semanticSearchNotes';

interface SemanticSearchOutput {
	results: { note_id: string; title: string | null; chunk_text: string }[];
	total: number;
}

describe('semanticSearchNotes', () => {
	beforeEach(async () => {
		await setupDatabaseAndSynchronizer(1);
		await switchClient(1);
		AiService.instance().setEmbeddingProvider(new TestEmbeddingProvider({ dimension: 64 }));
	});

	afterEach(async () => {
		AiService.instance().setEmbeddingProvider(null);
		await EmbeddingIndexer.instance().stopRunInBackground();
	});

	const skipIfNoVec = () => {
		if (!db(1).sqliteVecAvailable()) {
			console.warn('Skipping semanticSearchNotes test: sqlite-vec unavailable');
			return true;
		}
		return false;
	};

	test.each([
		{
			label: 'locked (note lock flag on)',
			noteLockFlag: true,
			mutate: async (id: string) => db(1).exec('UPDATE notes SET is_locked = 1 WHERE id = ?', [id]),
		},
		{
			label: 'locked (note lock flag off)',
			noteLockFlag: false,
			mutate: async (id: string) => db(1).exec('UPDATE notes SET is_locked = 1 WHERE id = ?', [id]),
		},
		{
			label: 'trashed',
			noteLockFlag: true,
			mutate: async (id: string) => db(1).exec('UPDATE notes SET deleted_time = ? WHERE id = ?', [Date.now(), id]),
		},
		{
			label: 'conflict',
			noteLockFlag: true,
			mutate: async (id: string) => db(1).exec('UPDATE notes SET is_conflict = 1 WHERE id = ?', [id]),
		},
	])('excludes $label notes even before the indexer purges their vectors', async ({ noteLockFlag, mutate }) => {
		if (skipIfNoVec()) return;
		Setting.setValue('featureFlag.noteLock', noteLockFlag);

		const folder = await Folder.save({ title: 'F' });
		const visible = await Note.save({ title: 'Cats', body: 'cats and kittens play with yarn', parent_id: folder.id });
		const hidden = await Note.save({ title: 'Secret Cats', body: 'cats and kittens secret vault pin', parent_id: folder.id });

		await EmbeddingIndexer.instance().maintenance();
		await mutate(hidden.id);

		const output = await semanticSearchNotes.handler({ query: 'cats and kittens', relevance: 'loose' }, {}) as SemanticSearchOutput;
		expect(output.results.map(r => r.note_id)).toEqual([visible.id]);
		expect(output.total).toBe(1);
	});

	it('drops notes that become locked or deleted after SearchService returns hits', async () => {
		const folder = await Folder.save({ title: 'F' });
		const visible = await Note.save({ title: 'Visible', body: 'readable', parent_id: folder.id });
		const locked = await Note.save({ title: 'Locked', body: 'locked body', parent_id: folder.id, is_locked: 1 });

		const spy = jest.spyOn(SearchService.instance(), 'search').mockResolvedValue([
			{ noteId: locked.id, chunkIndex: 0, chunkText: 'stale secret plaintext', score: 0.99 },
			{ noteId: 'missing0000000000000000000000000', chunkIndex: 0, chunkText: 'deleted note plaintext', score: 0.98 },
			{ noteId: visible.id, chunkIndex: 0, chunkText: 'readable', score: 0.95 },
		]);

		try {
			const output = await semanticSearchNotes.handler({ query: 'anything' }, {}) as SemanticSearchOutput;
			expect(output.results.map(r => r.note_id)).toEqual([visible.id]);
			expect(output.total).toBe(1);
		} finally {
			spy.mockRestore();
		}
	});
});
