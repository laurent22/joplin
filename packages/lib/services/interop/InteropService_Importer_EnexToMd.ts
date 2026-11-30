import { ImportExportResult, ImportOptions } from './types';
import importEnex, { restoreEnexNoteLinks } from '../../import-enex';
import InteropService_Importer_Base from './InteropService_Importer_Base';
import Folder from '../../models/Folder';
import { FolderEntity } from '../database/types';
import { fileExtension, rtrimSlashes } from '../../path-utils';
import shim from '../../shim';
import { filename } from '../../path-utils';
import Note from '../../models/Note';
import Setting from '../../models/Setting';

const doImportEnex = async (destFolder: FolderEntity, sourcePath: string, options: ImportOptions, parentFolderId = '') => {
	if (!destFolder) {
		const folderTitle = await Folder.findUniqueItemTitle(filename(sourcePath), parentFolderId || null);
		destFolder = await Folder.save({ title: folderTitle, parent_id: parentFolderId });
	}

	return await importEnex(destFolder.id, sourcePath, options);
};

const restoreCrossFolderLinks = async (noteIds: string[], importedFolderIds: string[]) => {
	const readNotes = async function*() {
		for (const id of noteIds) {
			const note = await Note.load(id, { fields: ['id', 'body', 'markup_language'] });
			yield { id: note.id, body: note.body, markup_language: note.markup_language };
		}
	};
	const titleToIds = async (title: string) => {
		const notes = await Note.allByTitleAndParent({ title, whereParentIn: importedFolderIds, fields: ['id'] });
		return notes.map(n => n.id);
	};

	await restoreEnexNoteLinks(
		readNotes(),
		titleToIds,
	);
};

export const enexImporterExec = async (result: ImportExportResult, destinationFolder: FolderEntity, sourcePath: string, fileExtensions: string[], options: ImportOptions) => {
	sourcePath = rtrimSlashes(sourcePath);


	if (await shim.fsDriver().isDirectory(sourcePath)) {
		const notesWithUnresolvedLinks = [];
		const importedFolderIds = new Set<string>();

		// Subdirectories, such as notebook stacks, become parent notebooks. They are created only
		// once they turn out to contain a file to import.
		const folderIdsByDir = new Map<string, string>([['', '']]);
		const folderIdForDir = async (dir: string): Promise<string> => {
			if (folderIdsByDir.has(dir)) return folderIdsByDir.get(dir);
			const separatorIndex = dir.lastIndexOf('/');
			const parentId = await folderIdForDir(separatorIndex >= 0 ? dir.substring(0, separatorIndex) : '');
			const title = dir.substring(separatorIndex + 1);
			const folder = await Folder.save({ title: await Folder.findUniqueItemTitle(title, parentId || null), parent_id: parentId });
			folderIdsByDir.set(dir, folder.id);
			return folder.id;
		};

		const stats = await shim.fsDriver().readDirStats(sourcePath, { recursive: true });
		for (const stat of stats) {
			const fullPath = `${sourcePath}/${stat.path}`;
			if (stat.isDirectory() || !fileExtensions.includes(fileExtension(fullPath).toLowerCase())) continue;
			// Skips hidden directories and the "._" files that macOS adds to archives
			const pathParts = stat.path.split('/');
			if (pathParts.some(p => p.startsWith('.'))) continue;

			try {
				const parentFolderId = await folderIdForDir(pathParts.slice(0, -1).join('/'));
				const importResult = await doImportEnex(null, fullPath, options, parentFolderId);
				notesWithUnresolvedLinks.push(...importResult.noteIdsWithUnresolvedLinks);
				importedFolderIds.add(importResult.parentFolderId);
			} catch (error) {
				result.warnings.push(`When importing "${fullPath}": ${error.message}`);
			}
		}

		await restoreCrossFolderLinks(notesWithUnresolvedLinks, [...importedFolderIds]);
	} else {
		await doImportEnex(destinationFolder, sourcePath, options);
	}


	return result;
};

export default class InteropService_Importer_EnexToMd extends InteropService_Importer_Base {
	public async exec(result: ImportExportResult) {
		return enexImporterExec(
			result,
			this.options_.destinationFolder,
			this.sourcePath_,
			this.metadata().fileExtensions,
			{ ...this.options_, webClipsAsHtml: this.options_.webClipsAsHtml ?? Setting.value('import.enexWebClipsAsHtml') },
		);
	}

}
