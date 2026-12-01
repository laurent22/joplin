import { setupDatabaseAndSynchronizer, switchClient } from './testing/test-utils';
import { EnexImportReport, newConversionStats, saveImportReport } from './import-enex-report';
import Folder from './models/Folder';
import Setting from './models/Setting';
import getTrashFolderId from './services/trash/getTrashFolderId';

const reportWithStats = (stats: Partial<ReturnType<typeof newConversionStats>>) => {
	const report = new EnexImportReport();
	report.addConversionStats({ id: 'id1', title: 'Title' }, { ...newConversionStats(), ...stats });
	return report;
};

describe('import-enex-report', () => {

	beforeEach(async () => {
		await setupDatabaseAndSynchronizer(1);
		await switchClient(1);
	});

	it('should be empty unless there is something to report', () => {
		expect(new EnexImportReport().isEmpty()).toBe(true);
		expect(reportWithStats({}).isEmpty()).toBe(true);

		const report = new EnexImportReport();
		report.markReimport();
		expect(report.isEmpty()).toBe(false);
		expect(report.toMarkdown()).toBe('Notes updated in place: 0\n\nNotes imported as new: 0');
	});

	it('should list the problems of an import', () => {
		const report = new EnexImportReport();
		report.addFailure('Broken note', new Error('Something failed'));
		report.addConversionStats({ id: 'id1', title: 'Title' }, { ...newConversionStats(), missingResources: 2, unsupportedTags: new Map([['blink', 1]]) });
		report.addConversionStats({ id: 'id2', title: 'a [b]' }, { ...newConversionStats(), encryptedBlocks: 1, unsupportedTags: new Map([['blink', 1]]) });
		report.addReimportOutcome('both', { id: 'id3', title: 'Edited' }, [{ id: 'id4', title: 'Copy' }]);
		report.addReimportOutcome('updated', { id: 'id5', title: 'Same' });

		const markdown = report.toMarkdown();
		expect(markdown).toContain('Broken note: Something failed');
		expect(markdown).toContain('[Title](:/id1): 2');
		expect(markdown).toContain('[a \\[b\\]](:/id2): 1');
		expect(markdown).toContain('`blink`: 2');
		expect(markdown).toMatch(/\[Edited\]\(:\/id3\).*\[Copy\]\(:\/id4\)/);
		expect(markdown).not.toContain('id5');
	});

	it.each([
		['an existing inbox', async () => (await Folder.save({ title: 'inbox' })).id, 'inbox'],
		['a missing inbox', async () => 'missing', 'candidate'],
		['a trashed inbox', async () => (await Folder.save({ title: 'inbox', deleted_time: Date.now() })).id, 'candidate'],
		['the virtual trash folder', async () => getTrashFolderId(), 'candidate'],
		['the virtual conflicts folder', async () => Folder.conflictFolderId(), 'candidate'],
	])('should save the report using %s', async (_label, createInbox, expectedFolderTitle) => {
		Setting.setValue('sync.10.inboxId', await createInbox());
		const candidate = await Folder.save({ title: 'candidate' });

		const report = new EnexImportReport();
		report.addFailure('x', new Error('y'));
		const note = await saveImportReport(report, '/path/to/file.enex', ['missing', candidate.id]);

		expect(note.title).toBe('Import report: file.enex');
		expect((await Folder.load(note.parent_id)).title).toBe(expectedFolderTitle);
	});

	it('should not save an empty report', async () => {
		expect(await saveImportReport(new EnexImportReport(), '/path/to/file.enex', [])).toBe(null);
	});

});
