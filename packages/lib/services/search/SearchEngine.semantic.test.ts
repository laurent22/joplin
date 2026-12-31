import Note from '../../models/Note';
import { setUpSemanticSearch, tearDownSemanticSearch, updateSearchIndex } from '../../testing/ai/semanticSearch';
import { db, setupDatabaseAndSynchronizer, switchClient } from '../../testing/test-utils';
import SearchEngine, { SearchType } from './SearchEngine';

describe('SearchEngine.semantic', () => {
	let engine: SearchEngine = null;

	beforeEach(async () => {
		await setupDatabaseAndSynchronizer(1);
		await switchClient(1);

		await setUpSemanticSearch();
		engine = SearchEngine.instance();
	});

	afterEach(async () => {
		await tearDownSemanticSearch();
	});

	it('should include semantic results in general search output', async () => {
		await Note.save({ title: 'test', body: 'letter letter letter' });

		await updateSearchIndex();

		const rows = await engine.search('letters letter letter');
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({ searchType: [SearchType.Semantic] });
	});

	it('should not use semantic search when the user has specified a field to search in', async () => {
		await Note.save({ title: 'test', body: 'letter' });

		await updateSearchIndex();

		const rows = await engine.search('body:letters letter letter');
		expect(rows).toHaveLength(0);
	});

	it('should not use semantic search when searching for an item ID-like pattern', async () => {
		const testUuid = '5d17d3649e0449209db61fdbf6b27d14';
		await Note.save({ title: 'test', body: testUuid });

		await updateSearchIndex();

		expect(await engine.search(testUuid)).toHaveLength(1);
		expect(await engine.search(testUuid.replace(/.$/, 'a'))).toHaveLength(0);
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
	])('should exclude $label notes from semantic search even before re-indexing', async ({ mutate }) => {
		const note = await Note.save({ title: 'test', body: 'letter letter letter' });

		await updateSearchIndex();
		await mutate(note.id);

		const rows = await engine.search('letters letter letter', { searchType: SearchType.Semantic });
		expect(rows).toHaveLength(0);
	});
});
