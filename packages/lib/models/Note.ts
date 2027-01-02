import BaseModel, { DeleteOptions, ModelType } from '../BaseModel';
import BaseItem from './BaseItem';
import type FolderClass from './Folder';
import type ResourceClass from './Resource';
import type RevisionClass from './Revision';
import ItemChange from './ItemChange';
import Setting from './Setting';
import shim from '../shim';
import Database from '../database';
import time from '../time';
import markdownUtils from '../markdownUtils';
import { FolderEntity, NoteEntity, SyncItemEntity } from '../services/database/types';
import Tag from './Tag';
const { sprintf } = require('sprintf-js');
import syncDebugLog from '../services/synchronizer/syncDebugLog';
import { toFileProtocolPath, toForwardSlashes } from '../path-utils';
import { pregQuote, substrWithEllipsis } from '../string-utils';
import { _, _n } from '../locale';
import { pull, removeElement, unique } from '../ArrayUtils';
import { LoadOptions, SaveOptions } from './utils/types';
import ActionLogger from '../utils/ActionLogger';
import { getDisplayParentId, getTrashFolderId } from '../services/trash';
import { getCollator } from './utils/getCollator';
import isItemId from './utils/isItemId';
const urlUtils = require('../urlUtils.js');
import { hasWhiteboardFence, parseWhiteboard } from '../services/whiteboard/parse';
import { resolveFileRef, RefKind } from '../services/whiteboard/resolveRef';
const { isImageMimeType } = require('../resourceUtils');
import { MarkupToHtml } from '@joplin/renderer';
import { ALL_NOTES_FILTER_ID } from '../reserved-ids';
import NoteLockNote, { NoteLockNoteEntity } from '../services/noteLock/NoteLockNote';
import isNoteLockEnabled from '../services/noteLock/isNoteLockEnabled';
import { isValidNoteLockHeader } from '../services/e2ee/EncryptionService';
import { ShareType, StateShare } from '../services/share/reducer';
import { getEncryptionEnabled } from '../services/synchronizer/syncInfoUtils';

export interface PreviewsOrder {
	by: string;
	dir: string;
}

export interface DuplicateOptions {
	changes?: Partial<NoteEntity>;
	uniqueTitle?: string;
	duplicateResources?: boolean;
	ensureUniqueTitle?: boolean;
}

export interface PreviewsOptions {
	order?: PreviewsOrder[];
	conditions?: string[];
	conditionsParams?: (string | number | boolean)[];
	fields?: string[] | string;
	uncompletedTodosOnTop?: boolean;
	showCompletedTodos?: boolean;
	anywherePattern?: string;
	itemTypes?: string[];
	limit?: number;
	titlePattern?: string;
}

interface ByTitleAndParentOptions {
	title: string;
	whereParentIn: string[];
	fields: string[];
}

const getDirectlyPublishedNoteIds = (shares: StateShare[]) => {
	return shares
		.filter(share => share.type === ShareType.Note && !!share.note_id)
		.map(share => share.note_id);
};

export default class Note extends BaseItem {

	public static defaultIntevalBetweenNotes = 60 * 60 * 1000;
	public static updateGeolocationEnabled_ = true;
	private static geolocationUpdating_ = false;
	private static geolocationCache_: { timestamp: number; geo: { latitude: number; longitude: number; altitude: number } } = null;
	private static dueDateObjects_: Record<number, Date> = null;

	public static tableName() {
		return 'notes';
	}

	public static fieldToLabel(field: string) {
		const fieldsToLabels: Record<string, string> = {
			title: _('title'),
			user_updated_time: _('updated date'),
			user_created_time: _('created date'),
			order: _('custom order'),
			todo_due: _('due date'),
			todo_completed: _('completion date'),
		};

		return field in fieldsToLabels ? fieldsToLabels[field] : field;
	}

	public static async serializeForEdit(note: NoteEntity) {
		return this.replaceResourceInternalToExternalLinks(await super.serialize(note, ['title', 'body']));
	}

	public static async unserializeForEdit(content: string) {
		content += `\n\ntype_: ${BaseModel.TYPE_NOTE}`;
		const output = await super.unserialize(content);
		if (!output.title) output.title = '';
		if (!output.body) output.body = '';
		output.body = await this.replaceResourceExternalToInternalLinks(output.body);
		return output;
	}

	public static async serializeAllProps(note: NoteEntity) {
		const fieldNames = this.fieldNames();
		fieldNames.push('type_');
		pull(fieldNames, 'title', 'body');
		return super.serialize(note, fieldNames);
	}

	public static minimalSerializeForDisplay(note: NoteEntity) {
		const n = { ...note };

		const fieldNames = this.fieldNames();

		if (!n.is_locked) pull(fieldNames, 'is_locked');
		if (!n.extracted_resource_ids) pull(fieldNames, 'extracted_resource_ids');
		if (!n.is_conflict) pull(fieldNames, 'is_conflict');
		if (!Number(n.latitude)) pull(fieldNames, 'latitude');
		if (!Number(n.longitude)) pull(fieldNames, 'longitude');
		if (!Number(n.altitude)) pull(fieldNames, 'altitude');
		if (!n.author) pull(fieldNames, 'author');
		if (!n.source_url) pull(fieldNames, 'source_url');
		if (!n.is_todo) {
			pull(fieldNames, 'is_todo');
			pull(fieldNames, 'todo_due');
			pull(fieldNames, 'todo_completed');
		}
		if (!n.application_data) pull(fieldNames, 'application_data');

		pull(fieldNames, 'type_');
		pull(fieldNames, 'title');
		pull(fieldNames, 'body');
		pull(fieldNames, 'created_time');
		pull(fieldNames, 'updated_time');
		pull(fieldNames, 'order');

		return super.serialize(n, fieldNames);
	}

	public static defaultTitle(noteBody: string) {
		return this.defaultTitleFromBody(noteBody);
	}

	public static defaultTitleFromBody(body: string) {
		return markdownUtils.titleFromBody(body);
	}

	public static geolocationUrl(note: NoteEntity) {
		if (!('latitude' in note) || !('longitude' in note)) throw new Error('Latitude or longitude is missing');
		if (!Number(note.latitude) && !Number(note.longitude)) throw new Error(_('This note does not have geolocation information.'));
		return this.geoLocationUrlFromLatLong(note.latitude, note.longitude);
	}

	public static geoLocationUrlFromLatLong(lat: number, long: number) {
		return sprintf('https://www.openstreetmap.org/?lat=%s&lon=%s&zoom=20', lat, long);
	}

	public static modelType() {
		return BaseModel.TYPE_NOTE;
	}

	public static linkedItemIds(body: string): string[] {
		if (!body || body.length <= 32) return [];

		const links: { itemId: string }[] = urlUtils.extractResourceUrls(body);
		const itemIds = links.map(l => l.itemId);

		// Whiteboard cards reference notes/resources as bare `:/<id>` values
		// inside a jsoncanvas fence — outside markdown link syntax, so
		// extractResourceUrls doesn't find them. Walk the canvas separately
		// so association / orphan-reaping / sync see those refs.
		if (hasWhiteboardFence(body)) {
			const parsed = parseWhiteboard(body);
			if (parsed.hasCanvas) {
				for (const node of parsed.canvas.nodes) {
					if (node.type !== 'file') continue;
					const ref = resolveFileRef(node.file);
					if (ref.kind !== RefKind.External) itemIds.push(ref.id);
				}
			}
		}

		return unique(itemIds);
	}

	public static serializeExtractedResourceIds(resourceIds: string[]) {
		return unique(resourceIds.map(id => id.trim()).filter(id => !!isItemId(id))).join(',');
	}

	public static unserializeExtractedResourceIds(serializedIds: string) {
		if (!serializedIds) return [];
		return unique(serializedIds.split(',').map(id => id.trim()).filter(id => !!isItemId(id)));
	}

	public static async linkedItems(body: string) {
		const itemIds = this.linkedItemIds(body);
		const r = await BaseItem.loadItemsByIds(itemIds);
		return r;
	}

	public static async linkedItemIdsByType(type: ModelType, body: string) {
		const items = await this.linkedItems(body);
		const output: string[] = [];

		for (let i = 0; i < items.length; i++) {
			const item = items[i];
			if (item.type_ === type) output.push(item.id);
		}

		return output;
	}

	public static async linkedResourceIds(body: string) {
		return this.linkedItemIdsByType(BaseModel.TYPE_RESOURCE, body);
	}

	public static async linkedNoteIds(body: string) {
		return this.linkedItemIdsByType(BaseModel.TYPE_NOTE, body);
	}

	public static async setLinkedNotes(noteId: string, body: string) {
		const otherItemIds = (await this.linkedItems(body)).filter(item => item.type_ !== BaseModel.TYPE_NOTE).map(item => item.id);
		// Keep missing IDs so we can find broken links
		const targetNoteIds = pull(this.linkedItemIds(body), ...otherItemIds);
		await this.db().transactionExecBatch([
			{ sql: 'DELETE FROM note_links WHERE note_id = ?', params: [noteId] },
			...targetNoteIds.map(id => Database.insertQuery('note_links', { note_id: noteId, target_note_id: id })),
		]);
	}

	// Files and notebooks downloaded after the note were saved as missing notes
	public static async removeLinksToOtherItems() {
		await this.db().exec(`
			DELETE FROM note_links
			WHERE target_note_id IN (SELECT id FROM resources)
			OR target_note_id IN (SELECT id FROM folders)
		`);
	}

	public static async replaceResourceInternalToExternalLinks(body: string, options: { useAbsolutePaths?: boolean } = null) {
		options = { useAbsolutePaths: false, ...options };

		// this.logger().debug('replaceResourceInternalToExternalLinks', 'options:', options, 'body:', body);

		const resourceIds = await this.linkedResourceIds(body);
		const Resource = this.getClass<typeof ResourceClass>('Resource');

		for (let i = 0; i < resourceIds.length; i++) {
			const id = resourceIds[i];
			const resource = await Resource.load(id);
			if (!resource) continue;

			const isImage = isImageMimeType(resource.mime);

			// We add a timestamp parameter for images, so that when they
			// change, the preview is updated inside the note. This is not
			// needed for other resources since they are simple links.
			const timestampParam = isImage ? `?t=${resource.updated_time}` : '';
			const resourcePath = options.useAbsolutePaths ? toFileProtocolPath(Resource.fullPath(resource)) + timestampParam : Resource.relativePath(resource);
			body = body.replace(new RegExp(`:/${id}`, 'gi'), markdownUtils.escapeLinkUrl(resourcePath));
		}

		// this.logger().debug('replaceResourceInternalToExternalLinks result', body);

		return body;
	}

	public static async replaceResourceExternalToInternalLinks(body: string, options: { useAbsolutePaths?: boolean } = null) {
		options = { useAbsolutePaths: false, ...options };

		const resourceDir = toForwardSlashes(Setting.value('resourceDir'));

		const pathsToTry = [];
		if (options.useAbsolutePaths) {
			pathsToTry.push(`file://${resourceDir}`);
			pathsToTry.push(`file:///${resourceDir}`);
			pathsToTry.push(`file://${shim.pathRelativeToCwd(resourceDir)}`);
			pathsToTry.push(`file:///${shim.pathRelativeToCwd(resourceDir)}`);
		} else {
			const Resource = this.getClass<typeof ResourceClass>('Resource');
			pathsToTry.push(Resource.baseRelativeDirectoryPath());
		}

		body = Note.replaceResourceExternalToInternalLinks_(pathsToTry, body);
		return body;
	}

	private static replaceResourceExternalToInternalLinks_(pathsToTry: string[], body: string) {
		// This is a moved to a separate function for the purpose of testing only

		// We support both the escaped and unescaped versions because both
		// of those paths are valid:
		//
		// [](file://C:/I like spaces in paths/abcdefg.jpg)
		// [](file://C:/I%20like%20spaces%20in%20paths/abcdefg.jpg)
		//
		// https://discourse.joplinapp.org/t/12986/4
		const temp = [];
		for (const p of pathsToTry) {
			temp.push(p);
			temp.push(encodeURI(p));
		}

		pathsToTry = temp;

		// this.logger().debug('replaceResourceExternalToInternalLinks', 'options:', options, 'pathsToTry:', pathsToTry);
		const Resource = this.getClass<typeof ResourceClass>('Resource');

		for (const basePath of pathsToTry) {
			const reStrings = [
				// Handles file://path/to/abcdefg.jpg?t=12345678
				`${pregQuote(`${basePath}/`)}[a-zA-Z0-9]{32}\\.[a-zA-Z0-9]+\\?t=[0-9]+`,
				// Handles file://path/to/abcdefg.jpg
				`${pregQuote(`${basePath}/`)}[a-zA-Z0-9]{32}\\.[a-zA-Z0-9]+`,
			];
			for (const reString of reStrings) {
				const re = new RegExp(reString, 'gi');
				body = body.replace(re, match => {
					const id = Resource.pathToId(match);
					return `:/${id}`;
				});
			}

			// Handles joplin://af0edffa4a60496bba1b0ba06b8fb39a
			body = body.replace(/\(joplin:\/\/([a-zA-Z0-9]{32})\)/g, '(:/$1)');
		}
		// this.logger().debug('replaceResourceExternalToInternalLinks result', body);

		return body;
	}

	public static new(parentId = '') {
		const output = super.new();
		output.parent_id = parentId;
		return output;
	}

	public static newTodo(parentId = '') {
		const output = this.new(parentId);
		output.is_todo = true;
		return output;
	}

	// Note: sort logic must be duplicated in previews().
	public static sortNotes(notes: NoteEntity[], orders: { by: string; dir: string }[], uncompletedTodosOnTop: boolean) {
		const noteOnTop = (note: NoteEntity) => {
			return uncompletedTodosOnTop && note.is_todo && !note.todo_completed;
		};

		const noteFieldComp = <T>(f1: T, f2: T) => {
			if (f1 === f2) return 0;
			return f1 < f2 ? -1 : +1;
		};

		// Makes the sort deterministic, so that if, for example, a and b have the
		// same updated_time, they aren't swapped every time a list is refreshed.
		const sortIdenticalNotes = (a: NoteEntity, b: NoteEntity) => {
			let r = null;
			r = noteFieldComp(a.user_updated_time, b.user_updated_time);
			if (r) return r;
			r = noteFieldComp(a.user_created_time, b.user_created_time);
			if (r) return r;

			const titleA = a.title ? a.title.toLowerCase() : '';
			const titleB = b.title ? b.title.toLowerCase() : '';
			r = noteFieldComp(titleA, titleB);
			if (r) return r;

			return noteFieldComp(a.id, b.id);
		};
		const collator = getCollator();

		return notes.sort((a: NoteEntity, b: NoteEntity) => {
			if (noteOnTop(a) && !noteOnTop(b)) return -1;
			if (!noteOnTop(a) && noteOnTop(b)) return +1;

			let r = 0;

			for (let i = 0; i < orders.length; i++) {
				const order = orders[i];
				let aProp: string | number | boolean = (a as Record<string, string | number | boolean>)[order.by];
				let bProp: string | number | boolean = (b as Record<string, string | number | boolean>)[order.by];
				if (typeof aProp === 'string') aProp = aProp.toLowerCase();
				if (typeof bProp === 'string') bProp = bProp.toLowerCase();

				if (order.by === 'title') {
					r = -1 * collator.compare(aProp as string, bProp as string);
				} else {
					if (aProp < bProp) r = +1;
					if (aProp > bProp) r = -1;
				}
				if (order.dir === 'ASC') r = -r;
				if (r !== 0) return r;
			}

			return sortIdenticalNotes(a, b);
		});
	}

	public static previewFieldsWithDefaultValues(options: { includeTimestamps?: boolean } = null) {
		return Note.defaultValues(this.previewFields(options));
	}

	public static previewFields(options: { includeTimestamps?: boolean } = null) {
		options = { includeTimestamps: true, ...options };

		const output = ['id', 'title', 'is_todo', 'todo_completed', 'todo_due', 'parent_id', 'encryption_applied', 'is_locked', 'order', 'markup_language', 'is_conflict', 'conflict_original_id', 'is_shared', 'share_id', 'deleted_time'];

		if (options.includeTimestamps) {
			output.push('updated_time');
			output.push('user_updated_time');
			output.push('user_created_time');
		}

		return output;
	}

	public static previewFieldsSql(fields: string[] = null) {
		if (fields === null) fields = this.previewFields();
		const escaped = this.db().escapeFields(fields);
		return Array.isArray(escaped) ? escaped.join(',') : escaped;
	}

	public static async loadFolderNoteByField(folderId: string, field: string, value: string | number | boolean) {
		if (!folderId) throw new Error('folderId is undefined');

		const options: PreviewsOptions = {
			conditions: [`\`${field}\` = ?`],
			conditionsParams: [value],
			fields: '*',
		};

		const results = await this.previews(folderId, options);
		return results.length ? results[0] : null;
	}

	public static async previews(parentId: string, options: PreviewsOptions = null) {
		// Note: ordering logic must be duplicated in sortNotes(), which is used
		// to sort already loaded notes.

		if (!options) options = {};
		if (!('order' in options)) options.order = [{ by: 'user_updated_time', dir: 'DESC' }, { by: 'user_created_time', dir: 'DESC' }, { by: 'title', dir: 'DESC' }, { by: 'id', dir: 'DESC' }];
		if (!options.conditions) options.conditions = [];
		if (!options.conditionsParams) options.conditionsParams = [];
		if (!options.fields) options.fields = this.previewFields();
		if (!options.uncompletedTodosOnTop) options.uncompletedTodosOnTop = false;
		if (!('showCompletedTodos' in options)) options.showCompletedTodos = true;

		const autoAddedFields: string[] = [];
		if (Array.isArray(options.fields)) {
			options.fields = options.fields.slice();
			// These fields are required for the rest of the function to work
			if (!options.fields.includes('deleted_time')) {
				autoAddedFields.push('deleted_time');
				options.fields.push('deleted_time');
			}
			if (!options.fields.includes('parent_id')) {
				autoAddedFields.push('parent_id');
				options.fields.push('parent_id');
			}
			if (!options.fields.includes('id')) {
				autoAddedFields.push('id');
				options.fields.push('id');
			}
		}

		const Folder = BaseItem.getClass<typeof FolderClass>('Folder');

		const parentFolder: FolderEntity = await Folder.load(parentId, { fields: ['id', 'deleted_time'] });
		const parentInTrash = parentFolder ? !!parentFolder.deleted_time : false;
		const withinTrash = parentId === getTrashFolderId() || parentInTrash;

		// Conflicts are always displayed regardless of options, since otherwise
		// it's confusing to have conflicts but with an empty conflict folder.
		// For a similar reason we want to show all notes that have been deleted
		// in the trash.
		if (parentId === Folder.conflictFolderId() || withinTrash) options.showCompletedTodos = true;

		if (parentId === Folder.conflictFolderId()) {
			options.conditions.push('is_conflict = 1');
			options.conditions.push('deleted_time = 0');
		} else if (withinTrash) {
			options.conditions.push('deleted_time > 0');
		} else {
			options.conditions.push('is_conflict = 0');
			options.conditions.push('deleted_time = 0');
			if (parentId && parentId !== ALL_NOTES_FILTER_ID) {
				options.conditions.push('parent_id = ?');
				options.conditionsParams.push(parentId);
			}
		}

		if (options.anywherePattern) {
			const pattern = options.anywherePattern.replace(/\*/g, '%');
			options.conditions.push('(title LIKE ? OR body LIKE ?)');
			options.conditionsParams.push(pattern);
			options.conditionsParams.push(pattern);
		}

		let hasNotes = true;
		let hasTodos = true;
		if (options.itemTypes && options.itemTypes.length) {
			if (options.itemTypes.indexOf('note') < 0) {
				hasNotes = false;
			} else if (options.itemTypes.indexOf('todo') < 0) {
				hasTodos = false;
			}
		}

		if (!options.showCompletedTodos) {
			options.conditions.push('todo_completed <= 0');
		}

		if (!withinTrash && options.uncompletedTodosOnTop && hasTodos) {
			let cond = options.conditions.slice();
			cond.push('is_todo = 1');
			cond.push('(todo_completed <= 0 OR todo_completed IS NULL)');
			let tempOptions: PreviewsOptions = { ...options };
			tempOptions.conditions = cond;

			const uncompletedTodos = await this.search(tempOptions);
			this.handleTitleNaturalSorting(uncompletedTodos, tempOptions);

			cond = options.conditions.slice();
			if (hasNotes && hasTodos) {
				cond.push('(is_todo = 0 OR (is_todo = 1 AND todo_completed > 0))');
			} else {
				cond.push('(is_todo = 1 AND todo_completed > 0)');
			}

			tempOptions = { ...options };
			tempOptions.conditions = cond;
			if ('limit' in tempOptions) tempOptions.limit -= uncompletedTodos.length;
			const theRest = await this.search(tempOptions);
			this.handleTitleNaturalSorting(theRest, tempOptions);

			return uncompletedTodos.concat(theRest);
		}

		if (hasNotes && hasTodos) {
			// Nothing
		} else if (hasNotes) {
			options.conditions.push('is_todo = 0');
		} else if (hasTodos) {
			options.conditions.push('is_todo = 1');
		}

		let results = await this.search(options);
		this.handleTitleNaturalSorting(results, options);

		if (withinTrash) {
			const folderIds = results.map(n => n.parent_id).filter(id => !!id);
			const allFolders: FolderEntity[] = await Folder.byIds(folderIds, { fields: ['id', 'parent_id', 'deleted_time', 'title'] });

			// In the results, we only include notes that were originally at the
			// root (no parent), or that are inside a folder that has also been
			// deleted.
			results = results.filter(note => {
				const noteFolder = allFolders.find(f => f.id === note.parent_id);
				return getDisplayParentId(note, noteFolder) === parentId;
			});
		}

		if (autoAddedFields.length) {
			results = results.map(n => {
				n = { ...n };
				for (const field of autoAddedFields) {
					delete (n as Record<string, unknown>)[field];
				}
				return n;
			});
		}

		return results;
	}

	public static preview(noteId: string, options: { fields?: string | string[] | null; excludeConflicts?: boolean } = null) {
		if (!options) options = { fields: null };
		const excludeConflictsSql = options.excludeConflicts ? 'is_conflict = 0 AND' : '';
		const fieldsForSql = Array.isArray(options.fields) ? options.fields : null;
		return this.modelSelectOne(`SELECT ${this.previewFieldsSql(fieldsForSql)} FROM notes WHERE ${excludeConflictsSql} id = ?`, [noteId]);
	}

	// eslint-disable-next-line @typescript-eslint/no-explicit-any -- search forwards to BaseItem.search which accepts arbitrary SearchOptions augmented with bodyPattern; tightening conflicts with the supertype
	public static async search(options: any = null): Promise<NoteEntity[]> {
		if (!options) options = {};
		if (!options.conditions) options.conditions = [];
		if (!options.conditionsParams) options.conditionsParams = [];

		if (options.bodyPattern) {
			const pattern = options.bodyPattern.replace(/\*/g, '%');
			options.conditions.push('body LIKE ?');
			options.conditionsParams.push(pattern);
		}

		return super.search(options);
	}

	public static conflictedNotes() {
		return this.modelSelectAll('SELECT * FROM notes WHERE is_conflict = 1 AND deleted_time = 0');
	}

	public static async titlesLike(pattern: string): Promise<string[]> {
		const rows = await this.db().selectAll<NoteEntity>(
			'SELECT title FROM notes WHERE title LIKE ? ESCAPE \'\\\'',
			[pattern],
		);
		return rows.map(row => row.title);
	}

	public static async conflictedCount() {
		const r = await this.db().selectOne('SELECT count(*) as total FROM notes WHERE is_conflict = 1 AND deleted_time = 0');
		return r && r.total ? r.total : 0;
	}

	public static async syncIneligibleConflictedCount() {
		const r = await this.db().selectOne('SELECT count(*) as total FROM notes WHERE is_conflict = 1 AND (conflict_original_id = \'\' OR share_id != \'\')');
		return r && r.total ? r.total : 0;
	}

	// Count of notes that are eligible for indexing (anything searchable):
	// not trashed, not in conflict, and not locked. Used by the AI status reporter as the
	// denominator in "N / total indexed".
	public static async indexableCount() {
		const r = await this.db().selectOne(
			'SELECT count(*) as total FROM notes WHERE (deleted_time IS NULL OR deleted_time = 0) AND (is_conflict IS NULL OR is_conflict = 0) AND is_locked = 0',
		);
		return r && r.total ? r.total : 0;
	}

	// Like the export of a notebook, the check includes its sub-notebooks.
	public static async hasLockedNoteInFolderTrees(folderIds: string[]) {
		if (!folderIds.length) return false;

		const result = await this.db().selectOne(`
			WITH RECURSIVE folder_tree(id) AS (
				SELECT id
				FROM folders
				WHERE id IN (${this.escapeIdsForSql(folderIds)})

				UNION

				SELECT folder.id
				FROM folders folder
				INNER JOIN folder_tree parent
					ON folder.parent_id = parent.id
				WHERE folder.deleted_time = 0
			)
			SELECT EXISTS (
				SELECT 1
				FROM notes note
				INNER JOIN folder_tree folder
					ON note.parent_id = folder.id
				WHERE note.is_locked = 1
					AND note.is_conflict = 0
					AND note.deleted_time = 0
				LIMIT 1
			) AS value
		`);

		return !!result.value;
	}

	// Trashed and conflict notes count too: their content still depends on the note lock key.
	public static async hasLockedNotes() {
		return !!(await this.db().selectOne('SELECT 1 FROM notes WHERE is_locked = 1 LIMIT 1'));
	}

	public static async lockedNoteIds() {
		const rows = await this.db().selectAll<{ id: string }>('SELECT id FROM notes WHERE is_locked = 1');
		return rows.map(row => row.id);
	}

	public static unconflictedNotes() {
		return this.modelSelectAll('SELECT * FROM notes WHERE is_conflict = 0');
	}

	public static async updatePublishedNotes(activeShares: StateShare[]) {
		const directlyPublishedNoteIds = getDirectlyPublishedNoteIds(activeShares);

		const loadUnpublishedNotesWithDirectShareFromServer = async (): Promise<NoteEntity[]> => {
			if (directlyPublishedNoteIds.length === 0) return [];

			return await this.db().selectAll(`
				SELECT id, parent_id, is_shared
				FROM notes
				WHERE is_shared = 0 AND id IN (${this.escapeIdsForSql(directlyPublishedNoteIds)})
					AND deleted_time = 0 AND is_conflict = 0
			`);
		};
		const unpublishedNotesInPublishedFolders: NoteEntity[] = await this.db().selectAll(`
			SELECT notes.id, notes.parent_id, notes.is_shared
			FROM notes
			JOIN folders ON notes.parent_id = folders.id
			WHERE notes.is_shared = 0 AND folders.is_shared = 1
				AND notes.is_conflict = 0
				AND notes.deleted_time = 0
				AND notes.encryption_applied = 0
				AND folders.encryption_applied = 0
		`);

		let notesToPublish = unpublishedNotesInPublishedFolders;
		// It's only safe to update which notes are published based on server state when E2EE is disabled:
		if (!getEncryptionEnabled()) {
			notesToPublish = notesToPublish.concat(await loadUnpublishedNotesWithDirectShareFromServer());
		}

		for (const note of notesToPublish) {
			await this.updateShareStatus(
				{ ...note, type_: BaseModel.TYPE_NOTE },
				true,
			);
		}
	}

	public static async updateNoLongerPublishedNotes(activeShares: StateShare[]) {
		const directlyPublishedNoteIds = new Set(getDirectlyPublishedNoteIds(activeShares));

		// Exclude notes in shared folders, since share participants don't have access to
		// the full list of published items:
		const andConditions = 'AND notes.share_id = \'\'';

		const publishedNotesInUnpublishedFolders: NoteEntity[] = await this.db().selectAll(`
			SELECT notes.id, notes.parent_id, notes.is_shared, notes.share_id
			FROM notes
			JOIN folders ON notes.parent_id = folders.id
			WHERE notes.is_shared = 1 AND folders.is_shared = 0
				${andConditions}
			UNION ALL -- Deleted notes
				SELECT id, parent_id, is_shared, share_id
				FROM notes
				WHERE is_shared = 1 AND deleted_time > 0
					${andConditions}
		`);

		for (const note of publishedNotesInUnpublishedFolders) {
			if (directlyPublishedNoteIds.has(note.id)) continue;
			await this.updateShareStatus({ ...note, type_: BaseModel.TYPE_NOTE }, false);
		}
	}

	public static async updateGeolocation(noteId: string): Promise<NoteEntity | null> {
		if (!Setting.value('trackLocation')) return null;
		if (!Note.updateGeolocationEnabled_) return null;

		const startWait = time.unixMs();
		while (true) {
			if (!this.geolocationUpdating_) break;
			this.logger().info('Waiting for geolocation update...');
			await time.sleep(1);
			if (startWait + 1000 * 20 < time.unixMs()) {
				this.logger().warn(`Failed to update geolocation for: timeout: ${noteId}`);
				return null;
			}
		}

		let geoData = null;
		if (this.geolocationCache_ && this.geolocationCache_.timestamp + 1000 * 60 * 10 > time.unixMs()) {
			geoData = { ...this.geolocationCache_ };
		} else {
			this.geolocationUpdating_ = true;

			this.logger().info('Fetching geolocation...');
			try {
				geoData = await shim.Geolocation.currentPosition();
			} catch (error) {
				this.logger().error(`Could not get lat/long for note ${noteId}: `, error);
				geoData = null;
			}

			this.geolocationUpdating_ = false;

			if (!geoData) return null;

			this.logger().info('Got lat/long');
			this.geolocationCache_ = geoData;
		}

		this.logger().info(`Updating lat/long of note ${noteId}`);

		const note = await Note.load(noteId);
		if (!note) return null; // Race condition - note has been deleted in the meantime

		note.longitude = geoData.coords.longitude;
		note.latitude = geoData.coords.latitude;
		note.altitude = geoData.coords.altitude;
		await Note.save(note, { ignoreProvisionalFlag: true });

		return note;
	}

	public static filter(note: NoteEntity) {
		if (!note) return note;

		const output = super.filter(note);
		if ('longitude' in output) output.longitude = Number(!output.longitude ? 0 : output.longitude).toFixed(8);
		if ('latitude' in output) output.latitude = Number(!output.latitude ? 0 : output.latitude).toFixed(8);
		if ('altitude' in output) output.altitude = Number(!output.altitude ? 0 : output.altitude).toFixed(4);
		return output;
	}

	public static async copyToFolder(noteId: string, folderId: string) {
		const Folder = this.getClass<typeof FolderClass>('Folder');
		if (folderId === Folder.conflictFolderId()) throw new Error(_('Cannot copy note to "%s" notebook', Folder.conflictFolderTitle()));

		return Note.duplicate(noteId, {
			changes: {
				parent_id: folderId,
				is_conflict: 0, // Also reset the conflict flag in case we're moving the note out of the conflict folder
				conflict_original_id: '', // Reset parent id as well.
			},
		});
	}

	public static async moveToFolder(noteId: string, folderId: string, saveOptions: SaveOptions|null = null) {
		const Folder = this.getClass<typeof FolderClass>('Folder');
		if (folderId === Folder.conflictFolderId()) throw new Error(_('Cannot move note to "%s" notebook', Folder.conflictFolderTitle()));

		const targetFolder = await Folder.load(folderId, {
			fields: ['id', 'share_id'],
		});

		// When moving a note to a different folder, the user timestamp is not
		// updated. However updated_time is updated so that the note can be
		// synced later on.
		//
		// We also reset deleted_time, so that if a deleted note is moved to
		// that folder it is restored. If it wasn't deleted, it does nothing.
		//
		// The share_id is also updated to match that of the parent, to give
		// immediate feedback when a locked note is moved into or out of a
		// share.

		const modifiedNote: NoteEntity = {
			id: noteId,
			parent_id: folderId,
			share_id: targetFolder?.share_id ?? '',
			is_conflict: 0,
			conflict_original_id: '',
			deleted_time: 0,
			updated_time: time.unixMs(),
		};

		return Note.save(modifiedNote, {
			autoTimestamp: false,
			...saveOptions,
			dispatchOptions: {
				...saveOptions?.dispatchOptions,
				noteMovedToFolder: true,
			},
		});
	}

	public static changeNoteType(note: NoteEntity, type: string) {
		if (!('is_todo' in note)) throw new Error('Missing "is_todo" property');

		const newIsTodo = type === 'todo' ? 1 : 0;

		if (Number(note.is_todo) === newIsTodo) return note;

		const output = { ...note };
		output.is_todo = newIsTodo;
		output.todo_due = 0;
		output.todo_completed = 0;

		return output;
	}

	public static toggleIsTodo(note: NoteEntity) {
		return this.changeNoteType(note, note.is_todo ? 'note' : 'todo');
	}

	public static toggleTodoCompleted(note: NoteEntity) {
		if (!('todo_completed' in note)) throw new Error('Missing "todo_completed" property');

		note = { ...note };
		if (note.todo_completed) {
			note.todo_completed = 0;
		} else {
			note.todo_completed = Date.now();
		}

		return note;
	}

	public static async duplicateMultipleNotes(noteIds: string[], options: DuplicateOptions = null) {
		// if options.uniqueTitle is true, a unique title for the duplicated file will be assigned.
		const ensureUniqueTitle = options && options.ensureUniqueTitle;

		for (const noteId of noteIds) {
			const noteOptions: DuplicateOptions = {};

			// If ensureUniqueTitle is truthy, set the original note's name as root for the unique title.
			if (ensureUniqueTitle) {
				const originalNote = await Note.load(noteId);
				noteOptions.uniqueTitle = originalNote.title;
			}

			await Note.duplicate(noteId, noteOptions);
		}
	}

	private static async duplicateNoteResources(noteBody: string): Promise<string> {
		const resourceIds = await this.linkedResourceIds(noteBody);
		let newBody: string = noteBody;
		const Resource = this.getClass<typeof ResourceClass>('Resource');

		for (const resourceId of resourceIds) {
			const newResource = await Resource.duplicateResource(resourceId);
			const regex = new RegExp(resourceId, 'gi');
			newBody = newBody.replace(regex, newResource.id);
		}

		return newBody;
	}

	public static async duplicate(noteId: string, options: DuplicateOptions = null) {
		const changes = options && options.changes;
		const uniqueTitle = options && options.uniqueTitle;
		const duplicateResources = options && !!options.duplicateResources;

		const originalNote: NoteEntity = await Note.load(noteId);
		if (!originalNote) throw new Error(`Unknown note: ${noteId}`);

		const newNote = { ...originalNote };
		const fieldsToReset: (keyof NoteEntity)[] = [
			'id',
			'created_time',
			'updated_time',
			'user_created_time',
			'user_updated_time',
			'is_shared',
		];

		for (const field of fieldsToReset) {
			delete newNote[field];
		}

		for (const n in changes) {
			if (!changes.hasOwnProperty(n)) continue;
			(newNote as Record<string, unknown>)[n] = (changes as Record<string, unknown>)[n];
		}

		if (uniqueTitle) {
			const title = await Note.findUniqueItemTitle(uniqueTitle);
			newNote.title = title;
		}

		if (duplicateResources) newNote.body = await this.duplicateNoteResources(newNote.body);

		const newNoteSaved = await this.save(newNote);
		const originalTags = await Tag.tagsByNoteId(noteId);
		for (const tagToAdd of originalTags) {
			await Tag.addNote(tagToAdd.id, newNoteSaved.id);
		}

		return this.save(newNoteSaved);
	}

	public static async noteIsOlderThan(noteId: string, date: number) {
		const n = await this.db().selectOne('SELECT updated_time FROM notes WHERE id = ?', [noteId]);
		if (!n) throw new Error(`No such note: ${noteId}`);
		return n.updated_time < date;
	}

	public static async load(id: string, options: LoadOptions = null): Promise<NoteEntity> {
		const note = await super.load(id, options);
		// A row still encrypted by sync has no note lock body to decrypt yet.
		if (isNoteLockEnabled() && !!options?.useNoteLock && note && !note.encryption_applied) return NoteLockNote.decryptBody(note, options.noteLockKey);
		return note;
	}

	// Using useNoteLock on save is not mandatory for UI flows which may handle locked notes,
	// but as a general rule, for any usage where a gated load (the note contents are loaded
	// with useNoteLock: true) was used to originally populate the note contents, a full note
	// save should include useNoteLock: true, so that it will throw if the contents were not
	// loaded via a gated load, to prevent the possibility of the encrypted cipher being
	// changed directly. An ungated save including both is_locked and a body from a gated load
	// throws for the same reason. For partial saves, it usually does not need to be included.
	// Normally a partial save to the body is used for a controlled change, but if the data may
	// have been loaded via a gated load, a gated save should be used, and the isDecrypted flag
	// from the full note object must be passed to the save, so that the gated validation will
	// work correctly. For ungated partial saves which supply a body without the is_locked field,
	// if the original note is locked and the new body does not begin with a suitable encryption
	// header, it will be encrypted, as a fallback protection for code paths which have not been
	// handled correctly. Do not pass is_locked to an ungated partial save: it throws if
	// the lock state changes without the body, and bypasses these validations with the body.
	// In certain cases, it may be necessary to hardcode the isDecrypted flag to true
	// before calling a gated save, but caution should be used if doing so, because if the body
	// is ever not decrypted when doing so, it will cause the contents to be double encrypted,
	// causing the plain text to become inaccessible in UI, with no automatic remedy available.
	// It must also never be set to true without first checking that isNoteLockEnabled() is true,
	// as a note marked decrypted is refused when the feature is turned off before the save.
	public static async save(o: NoteEntity, options: SaveOptions = null): Promise<NoteEntity> {
		const isNew = this.isNew(o, options);

		// If true, this is a provisional note - it will be saved permanently
		// only if the user makes changes to it.
		const isProvisional = options && !!options.provisional;

		// If true, saving the note will not change the provisional flag of the
		// note. This is used for background processing that it not initiated by
		// the user. For example when setting the geolocation of a note.
		const ignoreProvisionalFlag = options && !!options.ignoreProvisionalFlag;

		const dispatchUpdateAction = options ? options.dispatchUpdateAction !== false : true;
		if (isNew && !o.source) o.source = Setting.value('appName');
		if (isNew && !o.source_application) o.source_application = Setting.value('appId');
		if (isNew && !('order' in o)) o.order = Date.now();
		if (isNew && !('deleted_time' in o)) o.deleted_time = 0;

		const changeSource = options && options.changeSource ? options.changeSource : null;

		// We only keep the previous note content for "old notes" (see Revision Service for more info)
		// In theory, we could simply save all the previous note contents, and let the revision service
		// decide what to keep and what to ignore, but in practice keeping the previous content is a bit
		// heavy - the note needs to be reloaded here, the JSON blob needs to be saved, etc.
		// So the check for old note here is basically an optimisation.

		// 2020-10-19: It's not ideal to reload the previous version of the note before saving it again
		// but it should be relatively fast anyway. This is so that code that listens to the NOTE_UPDATE_ONE
		// action can decide what to do based on the fields that have been modified.
		// This is necessary for example so that the folder list is not refreshed every time a note is changed.
		// Now it can look at the properties and refresh only if the "parent_id" property is changed.
		// Trying to fix: https://github.com/laurent22/joplin/issues/3893

		// 2025-09-22: Because we previously only stored the latest previous note contents, this meant that
		// the original note contents would be overwritten if save is called multiple times on a note, between
		// revision collections. In order to retain the original note contents at the point of the last revision
		// collection (which may not have created a revision due to the intervalBetweenRevisions restriction), we
		// now cache note ids for notes which were changed since the last collection, in order to determine whether
		// we should set beforeNoteJson to the current contents in the database, or the last value which was stored
		// in the item_changes table
		const oldNote = !isNew && o.id ? await Note.load(o.id) : null;
		let plainTextBodyToReturn: string = null;
		// With the feature turned off the note lock path below is skipped, so a decrypted body would be written over the
		// ciphertext. The stored row decides for a partial save, which may not carry the lock state.
		if (!isNoteLockEnabled() && (o as NoteLockNoteEntity).isDecrypted && (NoteLockNote.isLocked(o) || NoteLockNote.isLocked(oldNote))) {
			throw new Error('Locked notes cannot be saved while the note lock feature is turned off');
		}
		if (isNoteLockEnabled()) {
			if (!options?.useNoteLock && o.is_locked !== undefined && 'body' in o && !!(o as NoteLockNoteEntity).isDecrypted) throw new Error('Saves including both is_locked and body fields must be gated when the body was loaded using a gated load');
			if (!isNew && o.is_locked !== undefined && !!o.is_locked !== !!oldNote?.is_locked && !('body' in o)) throw new Error('Saves that change is_locked must include the body field');

			// A partial ungated save with a plaintext body goes through the note lock path too, as a
			// fallback so that a missed gate encrypts instead of leaking plaintext. Ciphertext bodies
			// pass through untouched.
			if (!!options?.useNoteLock || (o.is_locked === undefined && 'body' in o && !isValidNoteLockHeader(o.body))) {
				// The caller's note can be one the store has frozen, as when Note.duplicate saves it a second time.
				o = { ...o };
				if (o.is_locked === undefined && !isNew && oldNote) o.is_locked = oldNote.is_locked;
				// Callers use the returned note to update UI state, so it must carry the plaintext
				// body even though the encrypted one is what gets persisted.
				if (NoteLockNote.isLocked(o) && 'body' in o) plainTextBodyToReturn = o.body;
				await NoteLockNote.prepareForSave(o, this.linkedItemIds, this.serializeExtractedResourceIds, isNew, !!options?.useNoteLock, options?.noteLockKey);
				// The lock state, body and resource ids must land in the row together to keep it consistent.
				if (options && Array.isArray(options.fields)) {
					options.fields = options.fields.slice();
					for (const field of ['is_locked', 'body', 'extracted_resource_ids']) {
						if (!options.fields.includes(field)) options.fields.push(field);
					}
				}
			}
		}
		delete (o as Record<string, unknown>).isDecrypted;

		syncDebugLog.info('Save Note: P:', oldNote);

		let beforeNoteJson = null;
		// Only update the beforeNoteJson if encryption is not applied, to avoid creating a faulty revision if an encrypted profile
		// has just been downloaded from the sync target and save is invoked when the note has not yet been decrypted
		if (oldNote && !oldNote.encryption_applied) {
			const changedSinceCollection = this.revisionService().changedSinceCollection(o.id);
			// If the note is transitioning from is_locked 0 > 1, clear the beforeNoteJson to avoid creating
			// an unencrypted revision. After the transition has taken place, it is fine to populate it,
			// because the oldNote is an ungated full load which will include the data encrypted when locked
			if (isNoteLockEnabled() && NoteLockNote.isLocked(o) && !NoteLockNote.isLocked(oldNote)) {
				beforeNoteJson = null;
			} else if (changedSinceCollection) {
				beforeNoteJson = await ItemChange.oldNoteContent(o.id);
			} else {
				beforeNoteJson = JSON.stringify(oldNote);
			}
		}

		const changedFields = [];

		if (oldNote) {
			for (const field in o) {
				if (!o.hasOwnProperty(field)) continue;
				if ((o as Record<string, unknown>)[field] !== (oldNote as Record<string, unknown>)[field]) {
					changedFields.push(field);
				}
			}
		}

		syncDebugLog.info('Save Note: N:', o);

		let savedNote = await super.save(o, options);

		if (isNoteLockEnabled() && !!options?.useNoteLock && NoteLockNote.isLocking(o, oldNote)) {
			await ItemChange.waitForAllSaved();
			await this.revisionService().deleteUnencryptedHistoryForNote(savedNote.id, { sourceDescription: 'Note.save: note lock' });
		}

		void ItemChange.add(BaseModel.TYPE_NOTE, savedNote.id, isNew ? ItemChange.TYPE_CREATE : ItemChange.TYPE_UPDATE, {
			changeSource, changeId: options?.changeId, beforeChangeItemJson: beforeNoteJson,
		});

		if (dispatchUpdateAction) {
			// The UI requires share_id -- if a new note, it will always be the empty string in the database
			// until processed by the share service. At present, loading savedNote from the database in this case
			// breaks tests.
			if (!('share_id' in savedNote) && isNew) {
				savedNote.share_id = '';
			}
			// Ensures that any note added to the state has all the required
			// properties for the UI to work.
			if (!('deleted_time' in savedNote) || !('share_id' in savedNote)) {
				const fields = removeElement(unique(this.previewFields().concat(Object.keys(savedNote))), 'type_');
				savedNote = await this.load(savedNote.id, {
					fields,
				});
			}

			this.dispatch({
				type: 'NOTE_UPDATE_ONE',
				note: savedNote,
				provisional: isProvisional,
				ignoreProvisionalFlag: ignoreProvisionalFlag,
				changedFields: changedFields,
				changeId: options?.changeId,
				changeSource,
				...options?.dispatchOptions,
			});
		}

		if ('todo_due' in o || 'todo_completed' in o || 'is_todo' in o || 'is_conflict' in o) {
			this.dispatch({
				type: 'EVENT_NOTE_ALARM_FIELD_CHANGE',
				id: savedNote.id,
			});
		}

		if (plainTextBodyToReturn !== null) {
			savedNote = {
				...savedNote,
				body: plainTextBodyToReturn,
			};
		}

		if (isNoteLockEnabled() && !!options?.useNoteLock) {
			savedNote = {
				...savedNote,
				// Gated data keeps its marker, locked or not, so follow-up gated saves stay valid.
				isDecrypted: true,
			};
		}

		return savedNote;
	}

	public static async batchDelete(ids: string[], options: DeleteOptions = {}) {
		if (!ids.length) return;

		ids = ids.slice();

		const changeSource = options && options.changeSource ? options.changeSource : null;
		const changeType = options && options.toTrash ? ItemChange.TYPE_UPDATE : ItemChange.TYPE_DELETE;
		const toTrash = options && !!options.toTrash;

		while (ids.length) {
			const processIds = ids.splice(0, 50);

			const notes = await Note.byIds(processIds);
			const beforeChangeItems: Record<string, string | null> = {};
			for (const note of notes) {
				beforeChangeItems[note.id] = toTrash ? null : JSON.stringify(note);
			}

			if (toTrash) {
				const now = Date.now();

				const updateSql = [
					'deleted_time = ?',
					'updated_time = ?',
				];

				const params: (string|number)[] = [
					now,
					now,
				];

				if ('toTrashParentId' in options) {
					updateSql.push('parent_id = ?');
					params.push(options.toTrashParentId);
				}

				const sql = `
					UPDATE notes
					SET	${updateSql.join(', ')}						
					WHERE id IN (${this.escapeIdsForSql(processIds)})
				`;

				await this.db().exec({ sql, params });
			} else {
				// For now, we intentionally log only permanent batchDeletions.
				const actionLogger = ActionLogger.from(options.sourceDescription);
				const noteTitles = notes.map(note => note.title);
				actionLogger.addDescription(`titles: ${JSON.stringify(noteTitles)}`);

				await super.batchDelete(processIds, { ...options, sourceDescription: actionLogger });
				const Revision = this.getClass<typeof RevisionClass>('Revision');
				// No need to call additional logic in RevisionService, as new change events are already sent via the code below, and additional clearing
				// is not relevant for deleted notes
				await Revision.deleteHistoryForNote(processIds, { ...options, sourceDescription: actionLogger });
			}

			for (let i = 0; i < processIds.length; i++) {
				const id = processIds[i];
				void ItemChange.add(BaseModel.TYPE_NOTE, id, changeType, {
					changeSource, beforeChangeItemJson: beforeChangeItems[id],
				});

				this.dispatch({
					type: 'NOTE_DELETE',
					id: id,
					originalItem: notes[i],
				});
			}
		}
	}

	public static async permanentlyDeleteMessage(noteIds: string[]): Promise<string|null> {
		let msg = '';
		if (noteIds.length === 1) {
			const note = await Note.load(noteIds[0]);
			if (!note) return null;
			msg = _('Permanently delete note "%s"?', substrWithEllipsis(note.title, 0, 32));
		} else {
			msg = _n('Permanently delete this note?', 'Permanently delete these %d notes?', noteIds.length, noteIds.length);
		}
		return msg;
	}

	public static dueNotes() {
		return this.modelSelectAll('SELECT id, title, body, is_todo, todo_due, todo_completed, is_conflict FROM notes WHERE is_conflict = 0 AND is_todo = 1 AND todo_completed = 0 AND todo_due > ?', [time.unixMs()]);
	}

	public static needAlarm(note: NoteEntity) {
		return note.is_todo && !note.todo_completed && note.todo_due >= time.unixMs() && !note.is_conflict;
	}

	public static dueDateObject(note: NoteEntity) {
		if (!!note.is_todo && note.todo_due) {
			if (!this.dueDateObjects_) this.dueDateObjects_ = {};
			if (this.dueDateObjects_[note.todo_due]) return this.dueDateObjects_[note.todo_due];
			this.dueDateObjects_[note.todo_due] = new Date(note.todo_due);
			return this.dueDateObjects_[note.todo_due];
		}

		return null;
	}

	// Tells whether the conflict between the local and remote note can be ignored.
	public static mustHandleConflict(localNote: NoteEntity, remoteNote: NoteEntity) {
		// That shouldn't happen so throw an exception
		if (localNote.id !== remoteNote.id) throw new Error('Cannot handle conflict for two different notes');

		// For encrypted notes the conflict must always be handled
		if (localNote.encryption_cipher_text || remoteNote.encryption_cipher_text) return true;

		// Otherwise only handle the conflict if there's a different on the title or body
		if (localNote.title !== remoteNote.title) return true;
		if (localNote.body !== remoteNote.body) return true;

		return false;
	}

	public static markupLanguageToLabel(markupLanguageId: number) {
		if (markupLanguageId === MarkupToHtml.MARKUP_LANGUAGE_MARKDOWN) return 'Markdown';
		if (markupLanguageId === MarkupToHtml.MARKUP_LANGUAGE_HTML) return 'HTML';
		throw new Error(`Invalid markup language ID: ${markupLanguageId}`);
	}

	// When notes are sorted in "custom order", they are sorted by the "order" field first and,
	// in those cases, where the order field is the same for some notes, by created time.
	// Further sorting by todo completion status, if enabled, is handled separately.
	public static customOrderByColumns() {
		return [{ by: 'order', dir: 'DESC' }, { by: 'user_created_time', dir: 'DESC' }];
	}

	// Update the note "order" field without changing the user timestamps,
	// which is generally what we want.
	private static async updateNoteOrder_(note: NoteEntity, order: number) {
		return Note.save({ ...note, order: order,
			user_updated_time: note.user_updated_time,
			updated_time: time.unixMs() }, { autoTimestamp: false, dispatchUpdateAction: false });
	}

	// This method will disable the NOTE_UPDATE_ONE action to prevent a lot
	// of unnecessary updates, so it's the caller's responsibility to update
	// the UI once the call is finished. This is done by listening to the
	// NOTE_IS_INSERTING_NOTES action in the application middleware.
	public static async insertNotesAt(folderId: string, noteIds: string[], index: number, uncompletedTodosOnTop: boolean, showCompletedTodos: boolean) {
		if (!noteIds.length) return;

		const defer = () => {
			this.dispatch({
				type: 'NOTE_IS_INSERTING_NOTES',
				value: false,
			});
		};

		this.dispatch({
			type: 'NOTE_IS_INSERTING_NOTES',
			value: true,
		});

		try {
			const getSortedNotes = async (folderId: string) => {
				const noteSql = `
					SELECT id, \`order\`, user_created_time, user_updated_time,
						is_todo, todo_completed, title
					FROM notes
					WHERE
						is_conflict = 0
						AND deleted_time = 0
						${showCompletedTodos ? '' : 'AND todo_completed = 0'}
					AND parent_id = ?
				`;
				const notes_raw: NoteEntity[] = await this.modelSelectAll(noteSql, [folderId]);
				return await this.sortNotes(notes_raw, this.customOrderByColumns(), uncompletedTodosOnTop);
			};

			let notes = await getSortedNotes(folderId);

			// If the target index is the same as the source note index, exit now
			for (let i = 0; i < notes.length; i++) {
				const note = notes[i];
				if (note.id === noteIds[0] && index === i) return defer();
			}

			// If some of the target notes have order = 0, set the order field to a reasonable
			// value to avoid moving the note. Using "smallest value / 2" (vs, for example,
			// subtracting a constant) ensures items remain in their current position at the
			// end, without ever reaching 0.
			let hasSetOrder = false;
			let previousOrder = 0;
			for (let i = 0; i < notes.length; i++) {
				const note = notes[i];
				if (!note.order) {
					const newOrder = previousOrder ? previousOrder / 2 : note.user_created_time;
					const updatedNote = await this.updateNoteOrder_(note, newOrder);
					notes[i] = updatedNote;
					hasSetOrder = true;
				}
				previousOrder = notes[i].order;
			}

			if (hasSetOrder) notes = await getSortedNotes(folderId);

			// If uncompletedTodosOnTop, then we should only consider the existing
			// order of same-completion-window notes. A completed todo or non-todo
			// dragged into the uncompleted list should end up at the start of the
			// completed/non-todo list, and an uncompleted todo dragged into the
			// completed/non-todo list should end up at the end of the uncompleted
			// list.
			// To make this determination we need to know the completion status of the
			// item we are dropping. We apply several simplifications:
			//  - We only care about completion status if uncompletedTodosOnTop
			//  - We only care about completion status / position if the item being
			//     moved is already in the current list; not if it is dropped from
			//     another notebook.
			//  - We only care about the completion status of the first item being
			//     moved. If a moving selection includes both uncompleted and
			//     completed/non-todo items, then the completed/non-todo items will
			//     not get "correct" position (although even defining a "more correct"
			//     outcome in such a case might be challenging).
			let relevantExistingNoteCount = notes.length;
			let firstRelevantNoteIndex = 0;
			let lastRelevantNoteIndex = notes.length - 1;
			if (uncompletedTodosOnTop) {
				const uncompletedTest = (n: NoteEntity) => !(n.todo_completed || !n.is_todo);
				const targetNoteInNotebook = notes.find(n => n.id === noteIds[0]);
				if (targetNoteInNotebook) {
					const targetUncompleted = uncompletedTest(targetNoteInNotebook);
					const noteFilterCondition = targetUncompleted ? (n: NoteEntity) => uncompletedTest(n) : (n: NoteEntity) => !uncompletedTest(n);
					relevantExistingNoteCount = notes.filter(noteFilterCondition).length;
					firstRelevantNoteIndex = notes.findIndex(noteFilterCondition);
					lastRelevantNoteIndex = notes.map(noteFilterCondition).lastIndexOf(true);
				}
			}

			// Find the order value for the first note to be inserted,
			// and the increment between the order values of each inserted notes.
			let newOrder = 0;
			let intervalBetweenNotes = 0;

			if (!relevantExistingNoteCount) { // If there's no (relevant) notes in the target notebook
				newOrder = Date.now();
				intervalBetweenNotes = this.defaultIntevalBetweenNotes;
			} else if (index > lastRelevantNoteIndex) { // Insert at the end (of relevant group)
				intervalBetweenNotes = notes[lastRelevantNoteIndex].order / (noteIds.length + 1);
				newOrder = notes[lastRelevantNoteIndex].order - intervalBetweenNotes;
			} else if (index <= firstRelevantNoteIndex) { // Insert at the beginning (of relevant group)
				const firstNoteOrder = notes[firstRelevantNoteIndex].order;
				if (firstNoteOrder >= Date.now()) {
					intervalBetweenNotes = this.defaultIntevalBetweenNotes;
					newOrder = firstNoteOrder + this.defaultIntevalBetweenNotes;
				} else {
					intervalBetweenNotes = (Date.now() - firstNoteOrder) / (noteIds.length + 1);
					newOrder = firstNoteOrder + intervalBetweenNotes * noteIds.length;
				}
			} else { // Normal insert
				let noteBefore = notes[index - 1];
				let noteAfter = notes[index];

				if (noteBefore.order === noteAfter.order) {
					let previousOrder = noteBefore.order;
					for (let i = index; i >= 0; i--) {
						const n = notes[i];
						if (n.order <= previousOrder) {
							const o = previousOrder + this.defaultIntevalBetweenNotes;
							const updatedNote = await this.updateNoteOrder_(n, o);
							notes[i] = { ...n, ...updatedNote };
							previousOrder = o;
						} else {
							previousOrder = n.order;
						}
					}

					noteBefore = notes[index - 1];
					noteAfter = notes[index];
				}

				intervalBetweenNotes = (noteBefore.order - noteAfter.order) / (noteIds.length + 1);
				newOrder = noteAfter.order + intervalBetweenNotes * noteIds.length;
			}

			// Set the order value for all the notes to be inserted
			for (const noteId of noteIds) {
				const note = await Note.load(noteId);
				if (!note) throw new Error(`No such note: ${noteId}`);

				await this.updateNoteOrder_({
					id: noteId,
					parent_id: folderId,
					user_updated_time: note.user_updated_time,
				}, newOrder);

				newOrder -= intervalBetweenNotes;
			}
		} finally {
			defer();
		}
	}

	public static handleTitleNaturalSorting(items: NoteEntity[], options: { order?: { by: string; dir: string }[] }) {
		if (options.order.length > 0 && options.order[0].by === 'title') {
			const collator = getCollator();
			items.sort((a, b) => ((options.order[0].dir === 'ASC') ? 1 : -1) * collator.compare(a.title, b.title));
		}
	}

	public static async createConflictNote(sourceNote: NoteEntity, changeSource: number, includeConflictOriginalId = true): Promise<NoteEntity> {
		const conflictNote = { ...sourceNote };
		delete conflictNote.id;
		delete conflictNote.is_shared;
		delete conflictNote.share_id;
		conflictNote.is_conflict = 1;
		conflictNote.conflict_original_id = includeConflictOriginalId ? sourceNote.id : '';
		return await Note.save(conflictNote, { autoTimestamp: false, changeSource: changeSource });
	}

	public static async setBaseConflictNoteId(syncTarget: number, noteId: string, conflictNoteId: string) {
		const sql = 'UPDATE sync_items SET base_conflict_note_id = ? WHERE item_id = ? AND item_type = ? AND sync_target = ?';
		await this.db().exec(sql, [conflictNoteId, noteId, this.TYPE_NOTE, syncTarget]);
	}

	public static async syncBaseContent(syncTarget: number, noteId: string): Promise<SyncItemEntity> {
		return BaseItem.syncItem(syncTarget, noteId, { fields: ['base_body', 'base_title'] });
	}

	public static async getNextOrderValue(folderId: string) {
		const reverse = Setting.value('notes.sortOrder.reverse');
		if (reverse) {
			const folder = await this.modelSelectOne('SELECT MAX(`order`) as `order` FROM notes WHERE parent_id = ?', [folderId]);
			return Number(folder.order ?? 0) + this.defaultIntevalBetweenNotes;
		} else {
			const folder = await this.modelSelectOne('SELECT MIN(`order`) as `order` FROM notes WHERE parent_id = ?', [folderId]);
			return Number(folder.order ?? 0) - this.defaultIntevalBetweenNotes;
		}
	}

	public static async allByTitleAndParent({ title, whereParentIn: parentIds, fields }: ByTitleAndParentOptions) {
		// Avoids invalid SQL when parentIds is empty:
		if (parentIds.length === 0) return [];

		const sql = `
			SELECT ${this.db().escapeFieldsToString(fields)}
			FROM \`${this.tableName()}\`
			WHERE
				\`title\` = ?
				AND \`parent_id\` IN (${this.escapeIdsForSql(parentIds)})
		`;
		return this.modelSelectAll<NoteEntity>(sql, [title]);
	}
}
