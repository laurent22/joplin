import { ImportExportResult } from './types';

import InteropService_Importer_Base from './InteropService_Importer_Base';
import InteropService_Importer_Raw from './InteropService_Importer_Raw';
import { filename } from '../../path-utils';
import shim from '../../shim';
import Logger from '@joplin/utils/Logger';

const logger = Logger.create('InteropService_Importer_Jex');

export default class InteropService_Importer_Jex extends InteropService_Importer_Base {
	public async exec(result: ImportExportResult) {
		const tempDir = await this.temporaryDirectory_(true);

		try {
			await shim.fsDriver().tarExtract({
				strict: true,
				portable: true,
				file: this.sourcePath_,
				cwd: tempDir,
			});
		} catch (error) {
			error.message = `Could not decompress "${this.sourcePath_}". The file may be corrupted. Error was: ${error.message}`;
			throw error;
		}

		if (!('defaultFolderTitle' in this.options_)) this.options_.defaultFolderTitle = filename(this.sourcePath_);

		const importer = new InteropService_Importer_Raw();
		await importer.init(tempDir, this.options_);
		const cleanupTempDir = async () => {
			try {
				await shim.fsDriver().remove(tempDir);
			} catch (cleanupError) {
				logger.warn('Could not remove temporary JEX import directory:', tempDir, cleanupError);
			}
		};
		try {
			result = await importer.exec(result);
		} catch (importError) {
			await cleanupTempDir();
			throw importError;
		}

		await cleanupTempDir();

		return result;
	}
}
