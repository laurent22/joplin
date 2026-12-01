import uuid from './uuid';
import Note from './models/Note';
import Tag from './models/Tag';
import Resource from './models/Resource';
import Setting from './models/Setting';
import shim from './shim';
import { NoteEntity, ResourceEntity, ResourceOcrStatus, TagEntity } from './services/database/types';
import { enexXmlToMd, ExtractedTask, TaskDate } from './import-enex-md-gen';
import { EnexImportReport, newConversionStats } from './import-enex-report';
import { EnexReimportIndex, OnChangedNote, planReimport, updateNoteFromEnex } from './import-enex-reimport';
import { MarkupToHtml } from '@joplin/renderer';
import { fileExtension, friendlySafeFilename, safeFileExtension } from './path-utils';
import { extractUrls as extractUrlsFromHtml, htmlentitiesDecode } from '@joplin/utils/html';
import { extractUrls as extractUrlsFromMarkdown } from '@joplin/utils/markdown';
import moment from 'moment';
import { wrapError } from './errorUtils';
const { enexXmlToHtml } = require('./import-enex-html-gen.js');
const md5 = require('md5');
const { Base64Decode } = require('base64-stream');
import * as mime from './mime-utils';
import type * as FsExtra from 'fs-extra';
import Logger from '@joplin/utils/Logger';

let fs_: typeof FsExtra = null;
const fs = () => {
	fs_ ??= shim.requireDynamic('fs-extra');
	return fs_;
};

function dateToTimestamp(s: string, defaultValue: number = null): number {
	// Most dates seem to be in this format
	let m = moment(s, 'YYYYMMDDTHHmmssZ');

	// But sometimes they might be in this format eg. 20180306T91108 AMZ
	// https://github.com/laurent22/joplin/issues/557
	if (!m.isValid()) m = moment(s, 'YYYYMMDDThmmss AZ');

	if (!m.isValid()) {
		if (defaultValue !== null) return defaultValue;
		throw new Error(`Invalid date: ${s}`);
	}

	return m.toDate().getTime();
}

// Each <item> is one word on the image, with alternative readings in <t> weighted by "w"
const parseRecognition = (recognitionXml: string) => {
	const objIdMatch = recognitionXml.match(/objID="(.*?)"/);

	const words: string[] = [];
	for (const item of recognitionXml.split('</item>')) {
		let bestWord = '';
		let bestWeight = -1;
		for (const [, weight, word] of item.matchAll(/<t\b[^>]*?\bw="(\d+)"[^>]*>([^<]*)<\/t>/g)) {
			if (Number(weight) > bestWeight) {
				bestWeight = Number(weight);
				bestWord = word;
			}
		}
		if (bestWord.trim()) words.push(htmlentitiesDecode(bestWord.trim()));
	}

	return {
		objID: objIdMatch ? objIdMatch[1] : null,
		text: words.join(' '),
	};
};

const taskDate = (date: string, uiOption: string, timeZone: string): TaskDate => {
	const time = dateToTimestamp(date, 0);
	if (!time) return null;
	return { time, timeZone: timeZone ?? '', withTime: uiOption !== 'date_only' };
};

const taskFromFields = (fields: Record<string, string>): ExtractedTask => {
	return {
		title: fields.title ?? '',
		completed: fields.taskStatus === 'completed',
		groupId: fields.taskGroupNoteLevelID ?? '',
		// Evernote shows tasks ordered by this, not in the order they are exported
		sortWeight: fields.sortWeight ?? '',
		flagged: fields.taskFlag === 'true',
		dueDate: taskDate(fields.dueDate, fields.dueDateUIOption, fields.timeZone),
		reminderDate: taskDate(fields.reminderDate, fields.reminderDateUIOption, fields.reminderTimeZone),
	};
};

// The Evernote web clipper marks clips with properties such as `--en-clipped-content:article` in the style of the outer div
const webClipProperty = (bodyXml: string, name: string) => {
	const match = bodyXml.match(new RegExp(`--en-clipped-${name}:([^"]*)`));
	if (!match) return '';
	const value = htmlentitiesDecode(match[1]).split(';')[0].trim();
	try {
		return decodeURIComponent(value);
	} catch {
		return value;
	}
};

const logger = Logger.create('import-enex');

// Failing to delete a temporary file should not fail the import
const removeTempFile = async (path: string) => {
	try {
		await shim.fsDriver().remove(path);
	} catch (error) {
		logger.warn(`Could not delete temporary file ${path}:`, error);
	}
};

async function decodeBase64File(sourceFilePath: string, destFilePath: string) {
	// When something goes wrong with streams you can get an error "EBADF, Bad file descriptor"
	// with no strack trace to tell where the error happened.

	// Also note that this code is not great because there's a source and a destination stream
	// and while one stream might end, the other might throw an error or vice-versa. However
	// we can only throw one error from a promise. So before one stream
	// could end with resolve(), then another stream would get an error and call reject(), which
	// would be ignored. I don't think it's happening anymore, but something to keep in mind
	// anyway.

	return new Promise((resolve, reject) => {
		// Note: we manually handle closing the file so that we can
		// force flusing it before close. This is needed because
		// "end" might be called before the file has been flushed
		// to disk, thus resulting in the calling code to find a
		// file with size 0.

		const destFile = fs().openSync(destFilePath, 'w');
		const sourceStream = fs().createReadStream(sourceFilePath);
		const destStream = fs().createWriteStream(destFilePath, {
			fd: destFile,
			autoClose: false,
		});
		sourceStream.pipe(new Base64Decode()).pipe(destStream);

		// We wait for the destination stream "finish" event, not the source stream "end" event
		// because even if the source has finished sending data, the destination might not have
		// finished receiving it and writing it to disk.
		destStream.on('finish', () => {
			fs().fdatasyncSync(destFile);
			fs().closeSync(destFile);
			resolve(null);
		});

		sourceStream.on('error', (error: Error) => reject(error));
		destStream.on('error', (error: Error) => reject(error));
	});
}

function removeUndefinedProperties<T>(note: T): T {
	const output: Record<string, unknown> = {};
	for (const n in note) {
		if (!note.hasOwnProperty(n)) continue;
		const v = (note as Record<string, unknown>)[n];
		if (v === undefined || v === null) continue;
		output[n] = v;
	}
	return output as T;
}

interface ExtractedResource {
	hasData?: boolean;
	id?: string;
	size?: number;
	dataFilePath?: string;
	dataEncoding?: string;
	data?: string;
	filename?: string;
	sourceUrl?: string;
	mime?: string;
	title?: string;
	ocrText?: string;
	createdTime?: number;
}

interface ExtractedNote extends NoteEntity {
	resources?: ExtractedResource[];
	tasks: ExtractedTask[];
	tags?: string[];
	title?: string;
	bodyXml?: string;
	evernoteId?: string;
}

// Those are the notes that have been parsed and saved to Joplin. We don't keep
// in memory the whole `ExtractedNote` because it contains resource data, etc.
// We only keep what is needed to restore the note links.
interface SavedNote {
	id: string;
	body: string;
	markup_language: number;
}

// At this point we have the resource as it's been parsed from the XML, but
// additional processing needs to be done to get the final resource file, its
// size, MD5, etc.
const handleNoDataResource = async (resource: ExtractedResource, setId: boolean) => {
	if (setId) resource.id = md5(Date.now() + Math.random());
	if (resource.dataFilePath) await removeTempFile(resource.dataFilePath);
	resource.size = 0;
	resource.dataFilePath = `${Setting.value('tempDir')}/${resource.id}.empty`;
	await shim.fsDriver().writeFile(resource.dataFilePath, '');
};

async function processNoteResource(resource: ExtractedResource) {
	if (!resource.hasData) {
		// Some resources have no data, go figure, so we need a special case for this.
		await handleNoDataResource(resource, true);
	} else {
		// If encoding is not specified, it defaults to base64.
		// Source: enex.dtd: <!ATTLIST data encoding (base64) "base64">
		const dataEncoding = resource.dataEncoding ? resource.dataEncoding : 'base64';

		if (dataEncoding === 'base64') {
			const base64FilePath = resource.dataFilePath;
			resource.dataFilePath = `${base64FilePath}.decoded`;
			try {
				await decodeBase64File(base64FilePath, resource.dataFilePath);
			} finally {
				await removeTempFile(base64FilePath);
			}
		} else if (dataEncoding) {
			throw new Error(`Cannot decode resource with encoding: ${dataEncoding}`);
		}

		const stats = await shim.fsDriver().stat(resource.dataFilePath);
		resource.size = stats.size;

		// Still generic at this point if neither <mime> nor the filename tell the
		// type, in which case images would show up as attachments.
		if (resource.size && (!resource.mime || resource.mime === 'application/octet-stream')) {
			const detectedType = await shim.fileTypeFromFile(resource.dataFilePath);
			if (detectedType) resource.mime = detectedType.mime;
		}

		if (!resource.id) {
			// If no resource ID is present, the resource ID is actually the MD5
			// of the data. This ID will match the "hash" attribute of the
			// corresponding <en-media> tag. resourceId = md5(decodedData);
			resource.id = await shim.fsDriver().md5File(resource.dataFilePath);
		}

		if (!resource.id || !resource.size) {
			// Don't throw an error because it happens semi-frequently,
			// especially on notes that comes from the Evernote Web Clipper and
			// we can't do anything about it. Previously we would throw the
			// error "This resource was not added because it has no ID or no
			// content".
			await handleNoDataResource(resource, !resource.id);
		}
	}

	return resource;
}

// Images embedded as data URLs would otherwise end up in the note body as is.
const extractDataUrlImages = async (bodyXml: string, resources: ExtractedResource[]) => {
	const urls = new Map<string, string>();
	for (const [, dataUrl] of bodyXml.matchAll(/<img\b[^>]*?\ssrc\s*=\s*["'](data:[^"']*)/gi)) {
		const match = dataUrl.match(/^data:(image\/[\w.+-]+)[^,]*;base64,/i);
		if (!match || urls.has(dataUrl)) continue;

		const resource: ExtractedResource = {
			mime: match[1].toLowerCase(),
			dataFilePath: `${Setting.value('tempDir')}/${md5(Date.now() + Math.random())}`,
		};
		resources.push(resource);
		await shim.fsDriver().writeFile(resource.dataFilePath, dataUrl.substring(match[0].length), 'base64');
		resource.id = await shim.fsDriver().md5File(resource.dataFilePath);
		resource.size = (await shim.fsDriver().stat(resource.dataFilePath)).size;
		urls.set(dataUrl, `:/${resource.id}`);
	}

	for (const [dataUrl, url] of urls) bodyXml = bodyXml.split(dataUrl).join(url);
	return bodyXml;
};

async function saveNoteResources(note: ExtractedNote) {
	let resourcesCreated = 0;
	for (let i = 0; i < note.resources.length; i++) {
		const resource = note.resources[i];

		const toSave: ResourceEntity & Partial<Pick<ExtractedResource, 'dataFilePath' | 'dataEncoding' | 'hasData' | 'ocrText' | 'createdTime'>> = { ...resource };
		delete toSave.dataFilePath;
		delete toSave.dataEncoding;
		delete toSave.hasData;
		delete toSave.ocrText;
		delete toSave.createdTime;
		if (resource.createdTime) {
			toSave.created_time = resource.createdTime;
			toSave.user_created_time = resource.createdTime;
		}
		toSave.file_extension = resource.filename ? safeFileExtension(fileExtension(resource.filename)) : '';

		// ENEX resource filenames can contain slashes, which may confuse other
		// parts of the app, which expect this `filename` field to be safe.
		// Fixes https://github.com/laurent22/joplin/issues/8823
		toSave.filename = toSave.filename ? friendlySafeFilename(toSave.filename, 255, true) : '';

		// The same resource sometimes appear twice in the same enex (exact same ID and file).
		// In that case, just skip it - it means two different notes might be linked to the
		// same resource.
		const existingResource = await Resource.load(toSave.id);
		if (existingResource) continue;

		// Evernote's recognition data can make images searchable without running OCR again. PDFs
		// are left to Joplin's OCR, since Evernote doesn't include their full text.
		if (resource.ocrText && resource.mime?.startsWith('image/')) {
			toSave.ocr_text = resource.ocrText;
			toSave.ocr_status = ResourceOcrStatus.Done;
		}

		await shim.fsDriver().move(resource.dataFilePath, Resource.fullPath(toSave));
		await Resource.save(toSave, { isNew: true });
		resourcesCreated++;
	}
	return resourcesCreated;
}

async function saveNoteTags(note: ExtractedNote, tagsByTitle: Map<string, TagEntity>) {
	let notesTagged = 0;
	for (let i = 0; i < note.tags.length; i++) {
		const tagTitle = note.tags[i];

		let tag = tagsByTitle.get(tagTitle) ?? await Tag.loadByTitle(tagTitle);
		if (!tag) tag = await Tag.save({ title: tagTitle });
		tagsByTitle.set(tagTitle, tag);

		await Tag.addNote(tag.id, note.id);

		notesTagged++;
	}
	return notesTagged;
}

export interface ImportProgressState {
	loaded: number;
	created: number;
	updated: number;
	skipped: number;
	resourcesCreated: number;
	notesTagged: number;
}

export interface ImportOptions {
	onProgress?: (progressState: ImportProgressState)=> void;
	onError?: (error: Error)=> void;
	outputFormat?: string;
	webClipsAsHtml?: boolean;
	keepColors?: boolean;
	batchSize?: number;
	reportFolderId?: string;
	report?: EnexImportReport;
	updateEarlierImport?: boolean;
	onChangedNote?: OnChangedNote;
	reimportIndex?: EnexReimportIndex;
}

async function saveNoteToStorage(note: ExtractedNote, tagsByTitle: Map<string, TagEntity>, isUpdate = false) {
	note = Note.filter(note) as ExtractedNote;

	const result = {
		resourcesCreated: 0,
		notesTagged: 0,
	};

	const resourcesCreated = await saveNoteResources(note);
	result.resourcesCreated += resourcesCreated;

	const notesTagged = await saveNoteTags(note, tagsByTitle);
	result.notesTagged += notesTagged;

	if (isUpdate) {
		await updateNoteFromEnex(note.id, note);
	} else {
		await Note.save(note, {
			isNew: true,
			autoTimestamp: false,
		});
	}

	return result;
}

interface Node {
	name: string;
	attributes: Record<string, string>;
}

interface SaxParser {
	line: number;
	column: number;
	resume: ()=> SaxParser;
}

const preProcessFile = async (filePath: string): Promise<string> => {
	// Disabled pre-processing for now because it runs out of memory:
	// https://github.com/laurent22/joplin/issues/5543
	//
	// It could be fixed by not loading the whole file in memory, but there are
	// other issues because people import 1GB+ files so pre-processing
	// everything means creating a new copy of that file, and that has its own
	// problems.

	return filePath;

	// const content: string = await shim.fsDriver().readFile(filePath, 'utf8');

	// // The note content in an ENEX file is wrapped in a CDATA block so it means
	// // that any "]]>" inside the note must be somehow escaped, or else the CDATA
	// // block would be closed at the wrong point.
	// //
	// // The problem is that Evernote appears to encode "]]>" as "]]<![CDATA[>]]>"
	// // instead of the more sensible "]]&gt;", or perhaps they have nothing in
	// // place to properly escape data imported from their web clipper. In any
	// // case it results in invalid XML that Evernote cannot even import back.
	// //
	// // Handling that invalid XML with SAX would also be very tricky, so instead
	// // we add a pre-processing step that converts this tags to just "&gt;". It
	// // should be safe to do so because such content can only be within the body
	// // of a note - and ">" or "&gt;" is equivalent.
	// //
	// // Ref: https://discourse.joplinapp.org/t/20470/4
	// const newContent = content.replace(/<!\[CDATA\[>\]\]>/g, '&gt;');
	// if (content === newContent) return filePath;
	// const newFilePath = `${Setting.value('tempDir')}/${md5(Date.now() + Math.random())}.enex`;
	// await shim.fsDriver().writeFile(newFilePath, newContent, 'utf8');
	// return newFilePath;
};

// The SAX parser always decodes UTF-8, but some older exports declare another
// encoding in the XML declaration.
const declaredEncoding = async (filePath: string) => {
	const fd = await fs().open(filePath, 'r');
	try {
		const { buffer, bytesRead } = await fs().read(fd, Buffer.alloc(512), 0, 512, 0);
		const match = buffer.toString('latin1', 0, bytesRead).match(/<\?xml[^>]*?\sencoding\s*=\s*["']([^"']+)["']/);
		return match ? match[1] : '';
	} finally {
		await fs().close(fd);
	}
};

const createFileStream = (filePath: string, encoding: string) => {
	const fileStream = fs().createReadStream(filePath);

	let decoder: TextDecoder;
	try {
		decoder = new TextDecoder(encoding || 'utf-8');
	} catch (error) {
		logger.warn(`Unsupported encoding "${encoding}", reading the file as UTF-8`, error);
		return fileStream;
	}
	if (decoder.encoding === 'utf-8') return fileStream;

	const { Transform } = shim.requireDynamic('stream');
	const decodingStream = new Transform({
		transform(chunk: Buffer, _encoding: string, callback: (error: Error, data: string)=> void) {
			callback(null, decoder.decode(chunk, { stream: true }));
		},
		flush(callback: (error: Error, data: string)=> void) {
			callback(null, decoder.decode());
		},
	});
	fileStream.on('error', (error: Error) => decodingStream.destroy(error));
	return fileStream.pipe(decodingStream);
};

// Evernote doesn't escape "&" in the "evernote.caption" fields. The parser
// recovers from this on its own, but in strict mode it's fatal, so one stray
// character would prevent the whole file from being imported.
const recoverableParsingErrors = [
	'Invalid character in entity name',
	'Invalid character entity',
];

const isRecoverableParsingError = (error: Error) => {
	return recoverableParsingErrors.some(m => error.message.includes(m));
};

// An error the importer recovered from - the import still completed.
export interface RecoverableError extends Error {
	recoverable?: boolean;
}

export const isRecoverableError = (error: Error | string) => {
	return typeof error !== 'string' && !!(error as RecoverableError).recoverable;
};

const noteRef = (note: NoteEntity) => ({ id: note.id, title: note.title });

const isEvernoteUrl = (url: string) => {
	url = url.toLowerCase();
	return url.startsWith('evernote://') || url.startsWith('https://share.evernote.com/note/') || /^https:\/\/(www\.)?evernote\.com\/shard\/s\d+\/nl\//.test(url);
};

type NoteId = string;
type OnLoadNoteIdsByTitle = (title: string)=> NoteId[]|Promise<NoteId[]>;

export const restoreEnexNoteLinks = async (notes: AsyncIterable<SavedNote>, noteTitlesToIds: OnLoadNoteIdsByTitle) => {
	// --------------------------------------------------------
	// Convert the Evernote note links to Joplin note links. If
	// we don't find a matching note, or if there are multiple
	// matching notes, we leave the Evernote links as is.
	// --------------------------------------------------------

	const noteIdsWithUnresolvedLinks = [];
	for await (const note of notes) {
		const links = note.markup_language === MarkupToHtml.MARKUP_LANGUAGE_HTML ?
			extractUrlsFromHtml(note.body) :
			extractUrlsFromMarkdown(note.body);

		let noteChanged = false;
		let hasUnresolvedLink = false;

		for (const link of links) {
			if (!isEvernoteUrl(link.url)) continue;

			const matchingNoteIds = await noteTitlesToIds(link.title);
			if (matchingNoteIds.length === 1) {
				note.body = note.body.replace(link.url, `:/${matchingNoteIds[0]}`);
				noteChanged = true;
			} else {
				hasUnresolvedLink = true;
			}
		}

		if (noteChanged) {
			await Note.save({
				id: note.id,
				body: note.body,
				updated_time: Date.now(),
			}, {
				autoTimestamp: false,
			});
		}

		if (hasUnresolvedLink) {
			noteIdsWithUnresolvedLinks.push(note.id);
		}
	}

	return { noteIdsWithUnresolvedLinks };
};

interface ParseNotesResult {
	savedNotes: SavedNote[];
	noteTitlesToIds: Map<string, string[]>;
}

const parseNotes = async (parentFolderId: string, filePath: string, importOptions: ImportOptions = null): Promise<ParseNotesResult> => {
	const reportError = (what: string, error: Error) => {
		if (!isRecoverableError(error)) importOptions.report?.addFailure(what, error);
	};

	// eslint-disable-next-line @typescript-eslint/no-explicit-any -- sax event handlers receive heterogeneous payloads (Node, Tag, string, Error); wrapped here so any throw is funnelled to onError
	function handleSaxStreamEvent(fn: (...args: any[])=> void) {
		// eslint-disable-next-line @typescript-eslint/no-explicit-any -- See above
		return function(this: { _parser?: unknown }, ...args: any[]) {
			// Pass the parser to the wrapped function for debugging purposes
			if (this._parser) (fn as unknown as { _parser?: unknown })._parser = this._parser;

			try {
				fn.call(this, ...args);
			} catch (error) {
				reportError(filePath, error);
				if (importOptions.onError) {
					importOptions.onError(error);
				} else {
					console.error(error);
				}
			}
		};
	}

	const fileToProcess = await preProcessFile(filePath);
	const needToDeleteFileToProcess = fileToProcess !== filePath;
	const encoding = await declaredEncoding(fileToProcess);

	return new Promise((resolve, reject) => {
		const progressState = {
			loaded: 0,
			created: 0,
			updated: 0,
			skipped: 0,
			resourcesCreated: 0,
			notesTagged: 0,
		};

		const stream = createFileStream(fileToProcess, encoding);

		const options = {};
		const strict = true;
		const saxStream = require('@joplin/fork-sax').createStream(strict, options);

		const nodes: Node[] = []; // LIFO list of nodes so that we know in which node we are in the onText event
		let note: ExtractedNote = null;
		let noteAttributes: Record<string, string> = null;
		let noteResource: ExtractedResource = null;
		let noteTaskFields: Record<string, string> = null;
		let noteTaskReminderFields: Record<string, string> = null;
		let noteResourceAttributes: Record<string, string> = null;
		let noteResourceRecognitionXml: string = null;
		const notes: ExtractedNote[] = [];
		let processingNotes = false;
		const savedNotes: SavedNote[] = [];
		const createdNoteIds: string[] = [];
		const noteTitlesToIds = new Map<string, string[]>();
		const tagsByTitle = new Map<string, TagEntity>();

		const addNoteTitleId = (title: string, id: string) => {
			if (!noteTitlesToIds.has(title)) noteTitlesToIds.set(title, []);
			// The same note can appear twice in a re-import and then update the same existing note
			if (!noteTitlesToIds.get(title).includes(id)) noteTitlesToIds.get(title).push(id);
		};

		const createErrorWithNoteTitle = (fnThis: { _parser?: SaxParser } | null, error: Error) => {
			const line = [];

			const parser = fnThis ? fnThis._parser : null;
			if (parser) {
				line.push(`Line ${parser.line}:${parser.column}`);
			}

			if (note && note.title) {
				line.push(`"${note.title}"`);
			}

			line.push(error.message);

			error.message = line.join(': ');

			return error;
		};

		stream.on('error', function(error: Error) {
			reportError(filePath, error);
			importOptions.onError(createErrorWithNoteTitle(this as { _parser?: SaxParser }, error));
		});

		function currentNodeName() {
			if (!nodes.length) return null;
			return nodes[nodes.length - 1].name;
		}

		function currentNodeAttributes() {
			if (!nodes.length) return {};
			return nodes[nodes.length - 1].attributes;
		}

		async function processNotes() {
			if (processingNotes) return false;

			processingNotes = true;
			stream.pause();

			while (notes.length) {
				const note = notes.shift();

				try {
					for (let i = 0; i < note.resources.length; i++) {
						let resource = note.resources[i];

						try {
							resource = await processNoteResource(resource);
						} catch (error) {
							reportError(note.title, error);
							importOptions.onError(createErrorWithNoteTitle(null, error));
							// Otherwise the still encoded data would be saved as the attachment
							await handleNoDataResource(resource, !resource.id);
							continue;
						}

						note.resources[i] = resource;
					}

					// --------------------------------------------------------
					// Convert the ENEX body to either Markdown or HTML
					// --------------------------------------------------------

					// Data URL images are not passed to the converters, which would
					// otherwise append them again as attachments
					const enexResources = note.resources.slice();
					const bodyXml = await extractDataUrlImages(note.bodyXml, note.resources);
					if (!note.source_url) note.source_url = webClipProperty(bodyXml, 'source-url');
					// Converting these to Markdown would lose the layout of the page
					const isPageClip = ['article', 'fullPage'].includes(webClipProperty(bodyXml, 'content'));
					const outputHtml = importOptions.outputFormat === 'html' || (importOptions.webClipsAsHtml && isPageClip);
					const stats = newConversionStats();
					const body: string = outputHtml ?
						await enexXmlToHtml(bodyXml, enexResources, note.tasks, stats) :
						await enexXmlToMd(bodyXml, enexResources, note.tasks, stats, { keepColors: importOptions.keepColors });
					delete note.bodyXml;

					// --------------------------------------------------------
					// Finish setting up the note
					// --------------------------------------------------------

					note.id = uuid.create();
					note.markup_language = outputHtml ?
						MarkupToHtml.MARKUP_LANGUAGE_HTML :
						MarkupToHtml.MARKUP_LANGUAGE_MARKDOWN;

					note.parent_id = parentFolderId;
					note.body = body;

					// If the created timestamp was invalid, it would be
					// set to zero, so set it to the current date here
					if (!note.created_time) note.created_time = Date.now();

					// Notes in enex files always have a created timestamp
					// but not always an updated timestamp (it the note has
					// never been modified). For sync we require an
					// updated_time property, so set it to create_time in
					// that case
					if (!note.updated_time) note.updated_time = note.created_time;

					const plan = importOptions.reimportIndex ? await planReimport(
						importOptions.reimportIndex.match(note.title ?? '', note.created_time, note.updated_time, note.markup_language),
						note,
						importOptions.onChangedNote,
					) : null;

					if (plan?.kind === 'skip') {
						importOptions.report?.addReimportOutcome(plan.outcome, noteRef(plan.existing));
						if (plan.outcome !== 'trashed') addNoteTitleId(note.title, plan.existing.id);
						progressState.skipped++;
						importOptions.onProgress(progressState);
						continue;
					}

					if (plan?.kind === 'update') note.id = plan.existing.id;

					const result = await saveNoteToStorage(note, tagsByTitle, plan?.kind === 'update');

					importOptions.report?.addConversionStats({ id: note.id, title: note.title }, stats);
					if (plan?.outcome) importOptions.report?.addReimportOutcome(plan.outcome, noteRef(note), plan.kind === 'create' ? plan.related.map(noteRef) : []);
					if (plan?.kind === 'update' && plan.duplicates.length) importOptions.report?.addReimportOutcome('duplicates', noteRef(note), plan.duplicates.map(noteRef));

					createdNoteIds.push(note.id);
					addNoteTitleId(note.title, note.id);
					savedNotes.push({
						id: note.id,
						body: note.body,
						markup_language: note.markup_language,
					});

					if (plan?.kind === 'update') {
						progressState.updated++;
					} else {
						progressState.created++;
						importOptions.report?.addNewNote();
					}
					progressState.resourcesCreated += result.resourcesCreated;
					progressState.notesTagged += result.notesTagged;
					importOptions.onProgress(progressState);
				} catch (error) {
					const newError = wrapError(`Error on note "${note.title}"`, error);
					importOptions.report?.addFailure(note.title, newError);
					importOptions.onError(createErrorWithNoteTitle(null, newError));
				} finally {
					// Saved resources have been moved out of tempDir, so this only deletes the files of duplicate resources and failed notes
					for (const resource of note.resources) {
						if (resource.dataFilePath) await removeTempFile(resource.dataFilePath);
					}
				}
			}

			stream.resume();
			processingNotes = false;
			return true;
		}

		saxStream.on('error', function(error: RecoverableError) {
			const parser = (this as { _parser?: SaxParser })._parser;
			const canRecover = !!parser && isRecoverableParsingError(error);

			// So that the caller can log it without reporting a failed import.
			error.recoverable = canRecover;

			reportError(filePath, error);
			importOptions.onError(createErrorWithNoteTitle(this as { _parser?: SaxParser }, error));

			if (canRecover) {
				// Node disconnects the source stream whenever the destination
				// emits "error", so without piping it again the rest of the file
				// - and the "end" event - would never be received.
				parser.resume();
				stream.pipe(saxStream);
				return;
			}

			// We need to reject the promise here, or parsing will get stuck
			// ("end" handler will never be called).
			// https://github.com/laurent22/joplin/issues/8699
			reject(error);
		});

		saxStream.on('text', handleSaxStreamEvent(function(text: string) {
			const n = currentNodeName();

			if (noteAttributes) {
				noteAttributes[n] = text;
			} else if (noteResourceAttributes) {
				noteResourceAttributes[n] = text;
			} else if (noteResource) {
				if (n === 'data') {
					if (!noteResource.dataEncoding) {
						const attr = currentNodeAttributes();
						noteResource.dataEncoding = attr.encoding;
					}

					if (!noteResource.dataFilePath) {
						noteResource.dataFilePath = `${Setting.value('tempDir')}/${md5(Date.now() + Math.random())}.base64`;
					}

					noteResource.hasData = true;

					fs().appendFileSync(noteResource.dataFilePath, text);
				} else {
					const r = noteResource as unknown as Record<string, string>;
					if (!(n in r)) r[n] = '';
					r[n] += text;
				}
			} else if (noteTaskReminderFields) {
				noteTaskReminderFields[n] = text;
			} else if (noteTaskFields) {
				noteTaskFields[n] = text;
			} else if (note) {
				if (n === 'title') {
					note.title = text;
				} else if (n === 'created') {
					note.created_time = dateToTimestamp(text, 0);
				} else if (n === 'updated') {
					note.updated_time = dateToTimestamp(text, 0);
				} else if (n === 'tag') {
					note.tags.push(text);
				} else if (n === 'note') {
					// Ignore - white space between the opening tag <note> and the first sub-tag
				} else if (n === 'content') {
					// Ignore - white space between the opening tag <content> and the <![CDATA[< block where the content actually is
				} else {
					console.warn(createErrorWithNoteTitle(this, new Error(`Unsupported note tag: ${n}`)));
				}
			}
		}));

		saxStream.on('opentag', handleSaxStreamEvent((node: Node) => {
			const n = node.name.toLowerCase();
			nodes.push(node);

			if (n === 'note') {
				note = {
					resources: [],
					tasks: [],
					tags: [],
					bodyXml: '',
				};
			} else if (n === 'resource-attributes') {
				noteResourceAttributes = {};
			} else if (n === 'recognition') {
				if (noteResource) noteResourceRecognitionXml = '';
			} else if (n === 'note-attributes') {
				noteAttributes = {};
			} else if (n === 'resource') {
				noteResource = {
					hasData: false,
				};
			} else if (n === 'task') {
				noteTaskFields = {};
			} else if (n === 'reminder') {
				if (noteTaskFields) noteTaskReminderFields = {};
			}
		}));

		saxStream.on('cdata', handleSaxStreamEvent((data: string) => {
			const n = currentNodeName();

			if (noteResourceRecognitionXml !== null) {
				// Large CDATA blocks arrive in several chunks
				noteResourceRecognitionXml += data;
			} else if (note) {
				if (n === 'content') {
					note.bodyXml += data;
				}
			}
		}));

		saxStream.on('closetag', handleSaxStreamEvent(function(n: string) {
			nodes.pop();

			if (n === 'note') {
				note = removeUndefinedProperties(note);
				note.tasks.sort((a, b) => a.sortWeight < b.sortWeight ? -1 : a.sortWeight > b.sortWeight ? 1 : 0);

				progressState.loaded++;
				importOptions.onProgress(progressState);

				notes.push(note);

				if (notes.length >= importOptions.batchSize) {
					// eslint-disable-next-line promise/prefer-await-to-then -- Old code before rule was applied
					processNotes().catch(error => {
						reportError(filePath, error);
						importOptions.onError(createErrorWithNoteTitle(this as { _parser?: SaxParser }, error));
					});
				}
				note = null;
			} else if (n === 'recognition' && noteResource) {
				const recognition = parseRecognition(noteResourceRecognitionXml);
				noteResource.id = recognition.objID;
				noteResource.ocrText = recognition.text;
				noteResourceRecognitionXml = null;
			} else if (n === 'resource-attributes') {
				noteResource.filename = noteResourceAttributes['file-name'];
				if (noteResourceAttributes['source-url']) noteResource.sourceUrl = noteResourceAttributes['source-url'];
				noteResource.createdTime = dateToTimestamp(noteResourceAttributes.timestamp, 0);
				noteResourceAttributes = null;
			} else if (n === 'note-attributes') {
				note.latitude = noteAttributes.latitude as unknown as number;
				note.longitude = noteAttributes.longitude as unknown as number;
				note.altitude = noteAttributes.altitude as unknown as number;
				note.author = noteAttributes.author ? noteAttributes.author.trim() : '';
				note.is_todo = (noteAttributes['reminder-order'] !== '0' && !!noteAttributes['reminder-order']) ? 1 : 0;
				note.todo_due = dateToTimestamp(noteAttributes['reminder-time'], 0);
				note.todo_completed = dateToTimestamp(noteAttributes['reminder-done-time'], 0);
				note.order = dateToTimestamp(noteAttributes['reminder-order'], 0);
				note.source = noteAttributes.source ? `evernote.${noteAttributes.source.trim()}` : 'evernote';
				note.source_url = noteAttributes['source-url'] ? noteAttributes['source-url'].trim() : '';

				noteAttributes = null;
			} else if (n === 'reminder' && noteTaskReminderFields) {
				noteTaskFields.reminderDate = noteTaskReminderFields.reminderDate;
				noteTaskFields.reminderDateUIOption = noteTaskReminderFields.reminderDateUIOption;
				noteTaskFields.reminderTimeZone = noteTaskReminderFields.timeZone;
				noteTaskReminderFields = null;
			} else if (n === 'task') {
				note.tasks.push(taskFromFields(noteTaskFields));
				noteTaskFields = null;
			} else if (n === 'resource') {
				let mimeType = noteResource.mime ? noteResource.mime.trim() : '';

				// Evernote sometimes gives an invalid or generic
				// "application/octet-stream" mime type for files that could
				// have a valid mime type, based on the extension. So in
				// general, we trust the filename more than the provided mime
				// type.
				// https://discourse.joplinapp.org/t/importing-a-note-with-a-zip-file/12123
				if (noteResource.filename) {
					const mimeTypeFromFile = mime.fromFilename(noteResource.filename);
					if (mimeTypeFromFile && mimeTypeFromFile !== mimeType) {
						// Don't print statement by default because it would show up in test units
						// console.info(`Invalid mime type "${mimeType}" for resource "${noteResource.filename}". Using "${mimeTypeFromFile}" instead.`);
						mimeType = mimeTypeFromFile;
					}
				}

				note.resources.push({
					id: noteResource.id,
					dataFilePath: noteResource.dataFilePath,
					dataEncoding: noteResource.dataEncoding,
					mime: mimeType,
					title: noteResource.filename ? noteResource.filename.trim() : '',
					filename: noteResource.filename ? noteResource.filename.trim() : '',
					hasData: noteResource.hasData,
					ocrText: noteResource.ocrText,
					createdTime: noteResource.createdTime,
				});

				noteResource = null;
			}
		}));

		saxStream.on('end', handleSaxStreamEvent(() => {
			// Wait till there is no more notes to process.
			const iid = shim.setInterval(() => {
				// eslint-disable-next-line promise/prefer-await-to-then -- Old code before rule was applied
				void processNotes().then(allDone => {
					if (allDone) {
						shim.clearTimeout(iid);
						if (needToDeleteFileToProcess) void shim.fsDriver().remove(fileToProcess);
						resolve({
							savedNotes,
							noteTitlesToIds,
						});
					}
				});
			}, 1000);
		}));

		stream.pipe(saxStream);
	});
};

export default async function importEnex(parentFolderId: string, filePath: string, importOptions: ImportOptions = null) {
	if (!importOptions) importOptions = {};
	if (!('onProgress' in importOptions)) importOptions.onProgress = function() {};
	if (!('onError' in importOptions)) importOptions.onError = function() {};
	if (!('batchSize' in importOptions)) importOptions.batchSize = 10;
	if (importOptions.updateEarlierImport && !importOptions.reimportIndex) importOptions.reimportIndex = await EnexReimportIndex.create();

	const result = await parseNotes(parentFolderId, filePath, importOptions);

	const noteIterator = (async function*() {
		for (const note of result.savedNotes) {
			yield note;
		}
	})();
	const titleToIds = (title: string) => result.noteTitlesToIds.get(title) ?? [];

	const { noteIdsWithUnresolvedLinks } = await restoreEnexNoteLinks(
		noteIterator,
		titleToIds,
	);
	return { noteIdsWithUnresolvedLinks, parentFolderId, noteTitlesToIds: result.noteTitlesToIds };
}
