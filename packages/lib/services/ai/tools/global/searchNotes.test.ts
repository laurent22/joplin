import { setupDatabaseAndSynchronizer, switchClient, db } from '../../../../testing/test-utils';
import Note from '../../../../models/Note';
import Setting from '../../../../models/Setting';
import searchNotes from './searchNotes';

describe('searchNotes', () => {
	beforeEach(async () => {
		await setupDatabaseAndSynchronizer(1);
		await switchClient(1);
	});

	test.each([
		{ mode: 'basic', ftsEnabled: 0, query: 'sharedterm', ciphertextTerm: 'cipherneedle' },
		{ mode: 'non-Latin', ftsEnabled: 1, query: '秘密', ciphertextTerm: '暗号' },
	])('excludes locked notes from $mode results and totals', async ({ ftsEnabled, query, ciphertextTerm }) => {
		Setting.setValue('db.ftsEnabled', ftsEnabled);

		const visible = await Note.save({ title: 'Visible', body: `# Heading\n\n${query} in a readable note` });
		const locked = await Note.save({ title: 'Locked', body: 'Original body' });
		await db().exec('UPDATE notes SET is_locked = 1, body = ? WHERE id = ?', [`JLD01${query}${ciphertextTerm}`, locked.id]);

		const output = await searchNotes.handler({ query, limit: 1 }, {}) as {
			results: { id: string; snippet: string; section: string; section_heading: string }[];
			total: number;
		};
		expect(output.total).toBe(1);
		expect(output.results).toEqual([expect.objectContaining({
			id: visible.id,
			snippet: expect.stringContaining(query),
			section: '1',
			section_heading: 'Heading',
		})]);

		expect(await searchNotes.handler({ query: ciphertextTerm }, {})).toEqual({ results: [], total: 0 });
	});
});
