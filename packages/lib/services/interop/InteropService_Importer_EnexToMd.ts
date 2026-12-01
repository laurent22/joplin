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
import { EnexImportReport, saveImportReport } from '../../import-enex-report';
import { _ } from '../../locale';

const doImportEnex = async (destFolder: FolderEntity, sourcePath: string, options: ImportOptions, report: EnexImportReport, parentFolderId = '') => {
	if (!destFolder) {
		const folderTitle = await Folder.findUniqueItemTitle(filename(sourcePath), parentFolderId || null);
		destFolder = await Folder.save({ title: folderTitle, parent_id: parentFolderId });
	}

	return await importEnex(destFolder.id, sourcePath, { ...options, report });
};

const restoreCrossFolderLinks = async (noteIds: string[], noteTitlesToIds: Map<string, string[]>) => {
	const readNotes = async function*() {
		for (const id of noteIds) {
			const note = await Note.load(id, { fields: ['id', 'body', 'markup_language'] });
			yield { id: note.id, body: note.body, markup_language: note.markup_language };
		}
	};
	const titleToIds = (title: string) => noteTitlesToIds.get(title) ?? [];

	const { noteIdsWithUnresolvedLinks } = await restoreEnexNoteLinks(
		readNotes(),
		titleToIds,
	);
	return noteIdsWithUnresolvedLinks;
};

export const enexImporterExec = async (result: ImportExportResult, destinationFolder: FolderEntity, sourcePath: string, fileExtensions: string[], options: ImportOptions) => {
	sourcePath = rtrimSlashes(sourcePath);

	const report = new EnexImportReport();
	let unresolvedNoteIds: string[] = [];
	const reportFolderIds = [options.reportFolderId];

	if (await shim.fsDriver().isDirectory(sourcePath)) {
		const notesWithUnresolvedLinks = [];
		const importedFolderIds = new Set<string>();
		const noteTitlesToIds = new Map<string, string[]>();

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
				const importResult = await doImportEnex(null, fullPath, options, report, parentFolderId);
				notesWithUnresolvedLinks.push(...importResult.noteIdsWithUnresolvedLinks);
				importedFolderIds.add(importResult.parentFolderId);
				for (const [title, ids] of importResult.noteTitlesToIds) {
					noteTitlesToIds.set(title, [...(noteTitlesToIds.get(title) ?? []), ...ids]);
				}
			} catch (error) {
				report.addFailure(fullPath, error);
				result.warnings.push(`When importing "${fullPath}": ${error.message}`);
			}
		}

		unresolvedNoteIds = await restoreCrossFolderLinks(notesWithUnresolvedLinks, noteTitlesToIds);
		reportFolderIds.push(...importedFolderIds);
	} else {
		const importResult = await doImportEnex(destinationFolder, sourcePath, options, report);
		unresolvedNoteIds = importResult.noteIdsWithUnresolvedLinks;
		reportFolderIds.push(importResult.parentFolderId);
	}

	// byIds() returns the notes in no particular order, so this restores the import order
	const unresolvedNotes = await Note.byIds(unresolvedNoteIds, { fields: ['id', 'title'] });
	report.setUnresolvedLinks(unresolvedNotes.sort((a, b) => unresolvedNoteIds.indexOf(a.id) - unresolvedNoteIds.indexOf(b.id)));

	const reportNote = await saveImportReport(report, sourcePath, reportFolderIds);
	if (reportNote) {
		result.reportNoteId = reportNote.id;
		const reportFolder = await Folder.load(reportNote.parent_id);
		result.warnings.push(reportFolder
			? _('The import report was saved as the note "%s" in the notebook "%s".', reportNote.title, reportFolder.title)
			: _('The import report was saved as the note "%s".', reportNote.title));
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
