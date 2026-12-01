import { FolderEntity } from '../database/types';
import { PluginStates } from '../plugins/reducer';
import { MasterKeyEntity } from '../e2ee/types';
import { DecryptedNoteLockKey } from '../noteLock/NoteLockKey';
import type { OnChangedNote } from '../../import-enex-reimport';

export interface CustomImportContext {
	sourcePath: string;
	options: ImportOptions;
	warnings: string[];
}

export interface CustomExportContext {
	destPath: string;
	options: ExportOptions;
}

export enum ModuleType {
	Importer = 'importer',
	Exporter = 'exporter',
}

export enum FileSystemItem {
	File = 'file',
	Directory = 'directory',
}

export enum ImportModuleOutputFormat {
	Markdown = 'md',
	Html = 'html',
}

export enum ExportModuleOutputFormat {
	Enex = 'enex',
	Html = 'html',
	Jex = 'jex',
	Markdown = 'md',
	MarkdownFrontMatter = 'md_frontmatter',
	Memory = 'memory',
	Pdf = 'pdf',
	Raw = 'raw',
}

export interface ImportOptions {
	path?: string;
	format?: string;
	// modulePath?: string;
	destinationFolderId?: string;
	destinationFolder?: FolderEntity;
	outputFormat?: ImportModuleOutputFormat;

	// Only supported by some importers.
	// eslint-disable-next-line @typescript-eslint/no-explicit-any -- Importer/Exporter signatures share this options bag; the export side passes ExportProgressState here. Narrowing would force a discriminated union across both directions
	onProgress?: (progressState: any, progress?: any)=> void;
	onError?: (error: Error)=> void;
	domParser?: DOMParser;
	xmlSerializer?: XMLSerializer;

	defaultFolderTitle?: string;

	// Only supported by the ENEX importer. Imports full-page and article web clips as HTML notes when importing as Markdown.
	webClipsAsHtml?: boolean;

	// Only supported by the ENEX importer. Keeps text colours as HTML spans when importing as Markdown.
	keepColors?: boolean;

	// Only supported by the ENEX importer. Notebook for the import report note when there is no Joplin Cloud inbox.
	reportFolderId?: string;

	// Only supported by the ENEX importer. Updates the notes of an earlier import of the same files instead of importing them again.
	updateEarlierImport?: boolean;

	// Only supported by the ENEX importer. Asks what to do with a note changed since the earlier import. Without it, both versions are kept.
	onChangedNote?: OnChangedNote;

	// Called when a backup carries a note lock key. Return it decrypted to re-encrypt the imported
	// locked notes for this profile, or null to import them unchanged.
	onNoteLockKey?: (key: MasterKeyEntity)=> Promise<DecryptedNoteLockKey|null>;
}

export enum ExportProgressState {
	QueuingItems,
	Exporting,
	Closing,
}

export type OnExportProgressCallback = (status: ExportProgressState, progress: number)=> void;

export interface ExportOptions {
	format?: ExportModuleOutputFormat;
	path?: string;
	sourceFolderIds?: string[];
	sourceNoteIds?: string[];
	// modulePath?: string;
	target?: FileSystemItem;
	includeConflicts?: boolean;
	plugins?: PluginStates;
	customCss?: string;
	packIntoSingleFile?: boolean;
	shouldEmbedOnlyImages?: boolean;
	// The user chose to export without the locked notes, so they are left out without a warning.
	skipLockedNotes?: boolean;
	// Locked notes are left out with a warning unless this is set, so only an export the user confirmed writes them as
	// plain text, and the export commands plugins can run do not.
	decryptLockedNotes?: boolean;

	onProgress?: OnExportProgressCallback;
}

export interface ImportExportResult {
	warnings: string[];
	reportNoteId?: string;
}

// These are the fields that will be included in an exported Md+Front Matter note
export interface MdFrontMatterExport {
	'title'?: string;
	'source'?: string;
	'author'?: string;
	'latitude'?: number;
	'longitude'?: number;
	'altitude'?: number;
	'completed?'?: string;
	'due'?: string;
	'updated'?: string;
	'created'?: string;
	'tags'?: string[];
}
