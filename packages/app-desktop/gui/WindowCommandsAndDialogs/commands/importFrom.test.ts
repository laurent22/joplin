import { runtime } from './importFrom';
import { setupDatabaseAndSynchronizer, switchClient } from '@joplin/lib/testing/test-utils';
import CommandService, { CommandContext } from '@joplin/lib/services/CommandService';
import InteropService from '@joplin/lib/services/interop/InteropService';
import { FileSystemItem, ImportModuleOutputFormat, ImportOptions } from '@joplin/lib/services/interop/types';
import { WindowControl } from '../utils/useWindowControl';

jest.mock('../../../services/bridge', () => ({
	__esModule: true,
	default: () => ({
		showErrorMessageBox: jest.fn().mockReturnValue(0),
	}),
}));

describe('importFrom', () => {
	beforeEach(async () => {
		await setupDatabaseAndSynchronizer(1);
		await switchClient(1);
		jest.spyOn(CommandService.instance(), 'execute').mockResolvedValue(undefined);
	});

	afterEach(() => {
		jest.restoreAllMocks();
	});

	test.each([
		['a report note', 'reportNoteId', false],
		['no report note', undefined, true],
	])('should open the dev tools after errors only when there is %s', async (_label, reportNoteId, expectDevTools) => {
		jest.spyOn(InteropService.instance(), 'import').mockImplementation(async (options: ImportOptions) => {
			options.onError(new Error('Import failed'));
			return { warnings: [], reportNoteId };
		});
		const dispatch = jest.fn();
		const context = { state: { selectedFolderId: '' }, dispatch } as unknown as CommandContext;

		await runtime({} as WindowControl).execute(context, {
			sourcePath: '/path/to/file.jex',
			sourceType: FileSystemItem.File,
			destinationFolderId: null,
			importFormat: 'jex',
			outputFormat: ImportModuleOutputFormat.Markdown,
		});

		const devToolsCalls = dispatch.mock.calls.filter(([action]) => action.type === 'NOTE_DEVTOOLS_SET');
		expect(devToolsCalls.length).toBe(expectDevTools ? 1 : 0);
	});
});
