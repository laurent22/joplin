import { createTempDir, setupDatabaseAndSynchronizer, switchClient } from '@joplin/lib/testing/test-utils';
import { setupCommandForTesting, setupApplication } from './utils/testUtils';
import shim from '@joplin/lib/shim';
import Note from '@joplin/lib/models/Note';
import app from './app';
import { cliUtils } from './cli-utils';
const Command = require('./command-import');

describe('command-import', () => {

	beforeEach(async () => {
		await setupDatabaseAndSynchronizer(1);
		await switchClient(1);
		await setupApplication();
	});

	it('should reject --changed without --update', async () => {
		const path = `${await createTempDir()}/notes.enex`;
		await shim.fsDriver().writeFile(path, '<?xml version="1.0" encoding="UTF-8"?><en-export><note><title>Note</title><content><![CDATA[<en-note>Body</en-note>]]></content><created>20200101T000000Z</created></note></en-export>', 'utf8');
		jest.spyOn(app(), 'gui').mockReturnValue({ showConsole: jest.fn(), isDummy: () => true });
		const command = setupCommandForTesting(Command, jest.fn());

		await expect(command.action({ path, options: { changed: 'keep' } })).rejects.toThrow('--update');
		expect(await Note.all()).toEqual([]);

		await command.action({ path, options: { changed: 'keep', update: true } });
		expect((await Note.all()).length).toBe(1);
	});

	it('should warn when a re-import uses a different output format', async () => {
		const path = `${await createTempDir()}/notes.enex`;
		await shim.fsDriver().writeFile(path, '<?xml version="1.0" encoding="UTF-8"?><en-export><note><title>Note</title><content><![CDATA[<en-note>Body</en-note>]]></content><created>20200101T000000Z</created><updated>20200102T000000Z</updated><note-attributes><source>evernote</source></note-attributes></note></en-export>', 'utf8');
		jest.spyOn(app(), 'gui').mockReturnValue({ showConsole: jest.fn(), isDummy: () => true });
		const stdout = jest.fn();
		cliUtils.setStdout(stdout);
		const command = setupCommandForTesting(Command, stdout);

		await command.action({ path, options: { outputFormat: 'md' } });
		expect(stdout.mock.calls.flat().join('\n')).not.toContain('--output-format');

		await command.action({ path, options: { outputFormat: 'html', update: true } });
		expect(stdout.mock.calls.flat().join('\n')).toContain('--output-format');
		expect((await Note.all()).filter(n => n.title === 'Note').length).toBe(2);
	});
});
