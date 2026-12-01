import { setupDatabaseAndSynchronizer, switchClient, supportDir } from './testing/test-utils';
import shim from './shim';
import { enexXmlToHtml } from './import-enex-html-gen';
import { ExtractedTask } from './import-enex-md-gen';
import { NoteEntity, ResourceEntity } from './services/database/types';
import importEnex from './import-enex';
import Note from './models/Note';
import { newConversionStats } from './import-enex-report';

interface CompareOutputOptions {
	testName: string;
	resources?: ResourceEntity[];
	tasks?: ExtractedTask[];
}

const fileWithPath = (filename: string) =>
	`${supportDir}/../enex_to_html/${filename}`;

const audioResource: ResourceEntity = {
	filename: 'audio test',
	id: '9168ee833d03c5ea7c730ac6673978c1',
	mime: 'audio/x-m4a',
	size: 82011,
	title: 'audio test',
};

// Tests the importer for a single note, checking that the result of
// processing the given `.enex` input file matches the contents of the given
// `.html` file.
//
// Note that this does not test the importing of an entire exported `.enex`
// archive, but rather a single node of such a file. Thus, the test data files
// (e.g. `./enex_to_html/code1.enex`) correspond to the contents of a single
// `<note>...</note>` node in an `.enex` file already extracted from
// `<content><![CDATA[...]]</content>`.
const compareOutputToExpected = (options: CompareOutputOptions) => {
	const resources = options.resources ?? [];

	const inputFile = fileWithPath(`${options.testName}.enex`);
	const outputFile = fileWithPath(`${options.testName}.html`);
	const testTitle = `should convert from Enex to Html: ${options.testName}`;

	// eslint-disable-next-line jest/require-top-level-describe
	it(testTitle, (async () => {
		const enexInput = await shim.fsDriver().readFile(inputFile);
		const expectedOutput = await shim.fsDriver().readFile(outputFile);
		const actualOutput = (await enexXmlToHtml(enexInput, resources, options.tasks ?? [])).trim();
		expect(actualOutput).toEqual(expectedOutput);
	}));
};

describe('import-enex-html-gen', () => {
	beforeEach(async () => {
		await setupDatabaseAndSynchronizer(1);
		await switchClient(1);
	});

	compareOutputToExpected({
		testName: 'checkbox-list',
	});

	compareOutputToExpected({
		testName: 'checklist',
	});

	compareOutputToExpected({
		testName: 'svg',
	});

	compareOutputToExpected({
		testName: 'rich-link',
	});

	compareOutputToExpected({
		testName: 'evernote-attributes',
	});

	compareOutputToExpected({
		testName: 'en-media--image',
		resources: [{
			filename: '',
			id: '89ce7da62c6b2832929a6964237e98e9', // Mock id
			mime: 'image/jpeg',
			size: 50347,
			title: '',
		}],
	});

	compareOutputToExpected({
		testName: 'en-media--audio',
		resources: [audioResource],
	});

	compareOutputToExpected({
		testName: 'attachment',
		resources: [{
			filename: 'attachment-1',
			id: '21ca2b948f222a38802940ec7e2e5de3',
			mime: 'application/pdf', // Any non-image/non-audio mime type will do
			size: 1000,
		}],
	});

	compareOutputToExpected({
		testName: 'attachment-image',
		resources: [{
			filename: 'attachment-image',
			id: 'e2d4887c5a32ab1686276c7c5ae733ef',
			mime: 'image/jpeg', // Any non-image/non-audio mime type will do
			width: '1.125in', // Not part of ResourceEntity; preserved as fixture data
		} as ResourceEntity],
	});

	compareOutputToExpected({
		testName: 'quoted-attributes',
	});

	compareOutputToExpected({
		testName: 'attachment-unreferenced',
		resources: [{
			filename: 'document.pdf',
			id: '21ca2b948f222a38802940ec7e2e5de3',
			mime: 'application/pdf',
			size: 1000,
		}],
	});

	compareOutputToExpected({
		testName: 'en-crypt',
	});

	compareOutputToExpected({
		testName: 'task-group',
		tasks: [
			{ title: 'Done <task>', completed: true, groupId: 'group-1' },
			{ title: 'Open task', completed: false, groupId: 'group-1' },
			{ title: 'Other group', completed: false, groupId: 'group-2' },
		],
	});

	it('should import Evernote tasks in HTML mode', async () => {
		await importEnex('', `${supportDir}/../enex_to_md/tasks.enex`, { outputFormat: 'html' });
		const note: NoteEntity = (await Note.all())[0];
		expect(note.body).toContain('Clara</li>');
		expect(note.body).toContain('Jeff</li>');
		expect(note.body.indexOf('Bob')).toBeLessThan(note.body.indexOf('Clara'));
		expect(note.body).toContain('Flagged task (flagged, due 2023-07-28)</li>');
		expect(note.body).not.toContain('Content not supported');
	});

	it.each([
		['by hash', { id: 'abc', mime: 'image/png', title: 'a.png' }],
		['without id', { mime: 'image/png', title: 'a.png' }],
	])('should resolve en-media resources %s', async (_label, resource: ResourceEntity) => {
		const html = await enexXmlToHtml('<en-note><en-media hash="abc" type="image/png"/></en-note>', [resource], []);
		expect(html.match(/:\/abc/g)).toHaveLength(1);
	});

	// it('fails when not given a matching resource', (async () => {
	// 	// To test the promise-unexpectedly-resolved case, add `audioResource` to the array.
	// 	const resources = [];
	// 	const inputFile = fileWithPath('en-media--image.enex');
	// 	const enexInput = await shim.fsDriver().readFile(inputFile);
	// 	const promisedOutput = enexXmlToHtml(enexInput, resources);

	// 	promisedOutput.then(() => {
	// 		// Promise should not be resolved
	// 		expect(false).toEqual(true);
	// 	}, (reason) => {
	// 		expect(reason)
	// 			.toBe('Hash with no associated resource: 89ce7da62c6b2832929a6964237e98e9');
	// 	});
	// }));

	it.each([
		['missing attachments', '<en-note><en-media hash="0123456789abcdef0123456789abcdef" type="image/png"/></en-note>', { missingResources: 1 }],
		['encrypted blocks', '<en-note><en-crypt hint="h" cipher="AES" length="128">RU5DMA==</en-crypt><en-crypt>QQ==</en-crypt></en-note>', { encryptedBlocks: 2 }],
	])('should count %s', async (_label, xml, expected) => {
		const stats = newConversionStats();
		await enexXmlToHtml(xml, [], [], stats);
		expect(stats).toMatchObject(expected);
	});

});
