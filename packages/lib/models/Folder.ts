import { BaseItemEntity, defaultFolderIcon, FolderEntity, FolderIcon, NoteEntity, ResourceEntity } from '../services/database/types';
import BaseModel, { DeleteOptions, ModelType } from '../BaseModel';
import { FolderLoadOptions, SaveOptions } from './utils/types';
import time from '../time';
import { _ } from '../locale';
import Note from './Note';
import Database from '../database';
import BaseItem from './BaseItem';
import Resource from './Resource';
import { isRootSharedFolder, ShareType, StateShare } from '../services/share/reducer';
import Logger from '@joplin/utils/Logger';
import syncDebugLog from '../services/synchronizer/syncDebugLog';
import ResourceService from '../services/ResourceService';
import { LoadOptions } from './utils/types';
import ActionLogger from '../utils/ActionLogger';

import { getTrashFolder } from '../services/trash';
import getConflictFolderId from './utils/getConflictFolderId';
import getTrashFolderId from '../services/trash/getTrashFolderId';
import { getCollator } from './utils/getCollator';
import Setting from './Setting';
import { itemIsReadOnlySync, ItemSlice } from './utils/readOnly';
import ItemChange from './ItemChange';
import { substrWithEllipsis } from '../string-utils';
import { getEncryptionEnabled } from '../services/synchronizer/syncInfoUtils';

const logger = Logger.create('models/Folder');

export interface FolderEntityWithChildren extends FolderEntity {
	children?: FolderEntity[];
}

export interface SortFolderOptions {
	includeDeleted?: boolean;
}

const activeSharesToPublishedFolderRootIds = (activeShares: StateShare[]) => {
	const publishedFolderRootIds = activeShares
		.filter(share => share.type === ShareType.PublishedFolder && !!share.folder_id)
		.map(share => share.folder_id);

	return publishedFolderRootIds;
};

export default class Folder extends BaseItem {
	public static tableName() {
		return 'folders';
	}

	public static modelType() {
		return BaseModel.TYPE_FOLDER;
	}

	public static newFolder(): FolderEntity {
		return {
			id: null,
			title: '',
		};
	}

	public static fieldToLabel(field: string) {
		const fieldsToLabels: Record<string, string> = {
			title: _('title'),
			last_note_user_updated_time: _('updated date'),
		};

		return field in fieldsToLabels ? fieldsToLabels[field] : field;
	}

	public static async notes(parentId: string, options: LoadOptions = null) {
		options = {
			includeConflicts: false,
			...options,
		};

		const where = ['parent_id = ?'];
		if (!options.includeConflicts) {
			where.push('is_conflict = 0');
		}

		if (!options.includeDeleted) {
			where.push('deleted_time = 0');
		}

		return this.modelSelectAll(`SELECT ${this.selectFields(options)} FROM notes WHERE ${where.join(' AND ')}`, [parentId]);
	}

	public static async noteIds(parentId: string, options: LoadOptions = null) {
		const notes = await this.notes(parentId, {
			fields: ['id'],
			...options,
		});
		return notes.map(n => n.id);
	}

	public static async subFolderIds(parentId: string) {
		const rows = await this.db().selectAll('SELECT id FROM folders WHERE parent_id = ?', [parentId]);
		return rows.map((r: FolderEntity) => r.id);
	}

	public static async noteCount(parentId: string) {
		const r = await this.db().selectOne('SELECT count(*) as total FROM notes WHERE is_conflict = 0 AND parent_id = ?', [parentId]);
		return r ? r.total : 0;
	}

	// Returns a map of folder id → number of indexable notes (excluding trash
	// and conflicts). Folders with zero notes are omitted from the map.
	public static async noteCountsByFolderId() {
		const rows = await this.db().selectAll<{ parent_id: string; total: number }>(
			`SELECT parent_id, count(*) as total
			 FROM notes
			 WHERE is_conflict = 0 AND (deleted_time IS NULL OR deleted_time = 0)
			 GROUP BY parent_id`,
		);
		const counts: Record<string, number> = {};
		for (const r of rows) counts[r.parent_id] = r.total;
		return counts;
	}

	public static markNotesAsConflict(parentId: string) {
		const query = Database.updateQuery('notes', { is_conflict: 1 }, { parent_id: parentId });
		return this.db().exec(query);
	}

	public static byId(items: FolderEntity[], id: string) {
		if (id === getTrashFolderId()) return getTrashFolder();
		return super.byId(items, id);
	}

	public static async deleteAllByShareId(shareId: string, deleteOptions: DeleteOptions = null) {
		const tableNameToClasses: Record<string, typeof BaseItem> = {
			'folders': Folder,
			'notes': Note,
			'resources': Resource,
		};

		for (const tableName of ['folders', 'notes', 'resources']) {
			const ItemClass = tableNameToClasses[tableName];
			const rows = await this.db().selectAll(`SELECT id FROM ${tableName} WHERE share_id = ?`, [shareId]);
			const ids: string[] = rows.map(r => r.id);
			await ItemClass.batchDelete(ids, deleteOptions);
		}
	}

	public static async batchDelete(folderIds: string[], options: DeleteOptions): Promise<void> {
		options = {
			deleteChildren: true,
			...options,
		};

		if (folderIds.includes(getTrashFolderId())) throw new Error('The trash folder cannot be deleted');

		const toTrash = !!options.toTrash;

		const folders: FolderEntity[] = await Folder.loadItemsByIds(folderIds);
		if (!folders.length) return; // noop

		const actionLogger = ActionLogger.from(options.sourceDescription);
		actionLogger.addDescription(`folder titles: ${JSON.stringify(folders.map(folder => folder.title))}`);
		options.sourceDescription = actionLogger;

		if (options.deleteChildren) {
			const childrenDeleteOptions: DeleteOptions = {
				disableReadOnlyCheck: options.disableReadOnlyCheck,
				trackDeleted: options.trackDeleted,
				sourceDescription: actionLogger,
				deleteChildren: true,
				toTrash,
			};

			for (const folderId of folderIds) {
				const noteIds = await Folder.noteIds(folderId);
				await Note.batchDelete(noteIds, childrenDeleteOptions);

				const subFolderIds = await Folder.subFolderIds(folderId);
				await Folder.batchDelete(subFolderIds, childrenDeleteOptions);
			}
		}

		if (toTrash) {
			for (const folderId of folderIds) {
				const newFolder: FolderEntity = { id: folderId, deleted_time: Date.now() };
				if ('toTrashParentId' in options) newFolder.parent_id = options.toTrashParentId;
				if (options.toTrashParentId === newFolder.id) throw new Error('Parent ID cannot be the same as ID');
				await this.save(newFolder);

				this.dispatch({
					type: 'FOLDER_DELETE',
					id: folderId,
				});
			}
		} else {
			await super.batchDelete(folderIds, options);

			for (const folderId of folderIds) {
				this.dispatch({
					type: 'FOLDER_DELETE',
					id: folderId,
				});
			}
		}
	}

	public static conflictFolderTitle() {
		return _('Conflicts');
	}

	public static conflictFolderId() {
		return getConflictFolderId();
	}

	public static conflictFolder(): FolderEntity {
		const now = Date.now();

		return {
			type_: this.TYPE_FOLDER,
			id: this.conflictFolderId(),
			parent_id: '',
			title: this.conflictFolderTitle(),
			updated_time: now,
			user_updated_time: now,
			share_id: '',
			is_shared: 0,
			deleted_time: 0,
		};
	}

	// Checks for invalid state -- whether startId or its parents is part of a cycle
	// in the folder graph (which should be a tree).
	private static checkForFolderHierarchyCycle_(
		idToFolder: Record<string, FolderEntity>,
		startId: string,
	) {
		let folderId = startId;
		const seenIds = new Set();
		for (; idToFolder[folderId]; folderId = idToFolder[folderId].parent_id) {
			if (seenIds.has(folderId)) {
				return true;
			}
			seenIds.add(folderId);
		}

		return false;
	}

	// Calculates note counts for all folders and adds the note_count attribute to each folder
	// Note: this only calculates the overall number of nodes for this folder and all its descendants
	public static async addNoteCounts(folders: FolderEntity[], includeCompletedTodos = true) {
		// This is old code so we keep it, but we should never ever add properties to objects from
		// the database. Eventually we should refactor this.
		interface FolderEntityWithNoteCount extends FolderEntity {
			note_count?: number;
		}

		const foldersById: Record<string, FolderEntityWithNoteCount> = {};
		for (const f of folders) {
			foldersById[f.id] = f;

			if (this.conflictFolderId() === f.id) {
				foldersById[f.id].note_count = await Note.conflictedCount();
			} else {
				foldersById[f.id].note_count = 0;
			}
		}

		const where = [
			'is_conflict = 0',
			'notes.deleted_time = 0',
		];
		if (!includeCompletedTodos) where.push('(notes.is_todo = 0 OR notes.todo_completed = 0)');

		const sql = `
			SELECT folders.id as folder_id, count(notes.parent_id) as note_count 
			FROM folders LEFT JOIN notes ON notes.parent_id = folders.id
			WHERE ${where.join(' AND ')}
			GROUP BY folders.id
		`;

		interface NoteCount {
			folder_id: string;
			note_count: number;
		}

		const noteCounts: NoteCount[] = await this.db().selectAll(sql);
		for (const noteCount of noteCounts) {
			let parentId = noteCount.folder_id;

			let i = 0;
			let checkedForCycle = false;
			do {
				// Handle invalid state, preventing infinite loops -- check whether the current
				// folder has itself as a parent.
				if (i++ > 100 && !checkedForCycle) {
					if (Folder.checkForFolderHierarchyCycle_(foldersById, parentId)) {
						logger.warn(`Invalid state: Folder ${parentId} has itself as a parent.`);
						break;
					}
					checkedForCycle = true;
				}

				const folder = foldersById[parentId];
				if (!folder) break; // https://github.com/laurent22/joplin/issues/2079
				folder.note_count = (folder.note_count || 0) + noteCount.note_count;

				// Should not happen anymore but just to be safe, add the check below
				// https://github.com/laurent22/joplin/issues/3334
				if (folder.id === folder.parent_id) break;

				parentId = folder.parent_id;
			} while (parentId);
		}
	}

	// Folders that contain notes that have been modified recently go on top.
	// The remaining folders, that don't contain any notes are sorted by their own user_updated_time
	public static async orderByLastModified(folders: FolderEntity[], dir = 'DESC') {
		dir = dir.toUpperCase();
		const sql = 'select parent_id, max(user_updated_time) content_updated_time from notes where parent_id != \'\' group by parent_id';
		const rows = await this.db().selectAll(sql);

		const folderIdToTime: Record<string, number> = {};
		for (let i = 0; i < rows.length; i++) {
			const row = rows[i];
			folderIdToTime[row.parent_id] = row.content_updated_time;
		}

		const findFolderParent = (folderId: string) => {
			const folder = BaseModel.byId(folders, folderId);
			if (!folder) return null; // For the rare case of notes that are associated with a no longer existing folder
			if (!folder.parent_id) return null;
			for (let i = 0; i < folders.length; i++) {
				if (folders[i].id === folder.parent_id) return folders[i];
			}

			// In some rare cases, some folders may not have a parent, for example
			// if it has not been downloaded via sync yet.
			// https://github.com/laurent22/joplin/issues/2088
			return null;
		};

		const applyChildTimeToParent = (folderId: string, visitedIds: string[]) => {
			const parent = findFolderParent(folderId);
			if (!parent) return;
			if (visitedIds.includes(folderId)) return;

			if (folderIdToTime[parent.id] && folderIdToTime[parent.id] >= folderIdToTime[folderId]) {
				// Don't change so that parent has the same time as the last updated child
			} else {
				folderIdToTime[parent.id] = folderIdToTime[folderId];
			}

			applyChildTimeToParent(parent.id, [...visitedIds, folderId]);
		};

		for (const folderId in folderIdToTime) {
			if (!folderIdToTime.hasOwnProperty(folderId)) continue;
			applyChildTimeToParent(folderId, []);
		}

		const mod = dir === 'DESC' ? +1 : -1;
		const output = folders.slice();
		output.sort((a, b) => {
			const aTime = folderIdToTime[a.id] ? folderIdToTime[a.id] : a.user_updated_time;
			const bTime = folderIdToTime[b.id] ? folderIdToTime[b.id] : b.user_updated_time;

			if (aTime < bTime) return +1 * mod;
			if (aTime > bTime) return -1 * mod;

			return 0;
		});

		return output;
	}

	public static handleTitleNaturalSorting(items: FolderEntity[], options: { order?: { by: string; dir: string }[] }) {
		if (options.order?.length > 0 && options.order[0].by === 'title') {
			const collator = getCollator();
			items.sort((a, b) => ((options.order[0].dir === 'ASC') ? 1 : -1) * collator.compare(a.title, b.title));
		}
	}

	public static async all(options: FolderLoadOptions = null) {
		let output: FolderEntity[] = await super.all(options);
		if (options) {
			this.handleTitleNaturalSorting(output, options);
		}

		if (options && options.includeDeleted === false) {
			output = output.filter(f => !f.deleted_time);
		}

		if (options && options.includeTrash) {
			output.push(getTrashFolder());
		}

		if (options && options.includeConflictFolder) {
			const conflictCount = await Note.conflictedCount();
			if (conflictCount) output.unshift(this.conflictFolder());
		}

		return output;
	}

	public static async childrenIds(folderId: string, options: LoadOptions = null) {
		options = { ...options };

		const where = ['parent_id = ?'];

		if (!options.includeDeleted) {
			where.push('deleted_time = 0');
		}

		const folders = await this.db().selectAll(`SELECT id FROM folders WHERE ${where.join(' AND ')}`, [folderId]);

		let output: string[] = [];

		for (let i = 0; i < folders.length; i++) {
			const f = folders[i];
			output.push(f.id);
			const subChildrenIds = await this.childrenIds(f.id, options);
			output = output.concat(subChildrenIds);
		}

		return output;
	}

	public static async expandTree(folders: FolderEntity[], parentId: string) {
		const folderPath = await this.folderPath(folders, parentId);
		folderPath.pop(); // We don't expand the leaft notebook

		for (const folder of folderPath) {
			this.dispatch({
				type: 'FOLDER_SET_COLLAPSED',
				id: folder.id,
				collapsed: false,
			});
		}
	}

	public static async allChildrenFolders(folderId: string, { decryptedOnly = false }: { decryptedOnly?: boolean } = {}): Promise<FolderEntity[]> {
		const sql = `
			WITH RECURSIVE
				folders_cte(id, parent_id, share_id, encryption_applied) AS (
					SELECT id, parent_id, share_id, encryption_applied
						FROM folders
						WHERE parent_id = ? ${decryptedOnly ? 'AND folders.encryption_applied = 0' : ''}
					UNION ALL
						SELECT folders.id, folders.parent_id, folders.share_id, folders.encryption_applied
							FROM folders
							INNER JOIN folders_cte AS folders_cte ON (folders.parent_id = folders_cte.id)
							${decryptedOnly ? 'WHERE folders.encryption_applied = 0' : ''}
				)
				SELECT id, parent_id, share_id, encryption_applied FROM folders_cte;
		`;

		return this.db().selectAll(sql, [folderId]);
	}

	public static async rootSharedFolders(activeShares: StateShare[]): Promise<FolderEntity[]> {
		return this.removeDuplicateRootFolders(await this.db().selectAll('SELECT id, share_id, encryption_applied FROM folders WHERE parent_id = \'\' AND share_id != \'\''), activeShares);
	}

	public static async rootShareFoldersByKeyId(keyId: string): Promise<FolderEntity[]> {
		return this.db().selectAll('SELECT id, share_id, encryption_applied FROM folders WHERE master_key_id = ?', [keyId]);
	}

	// We need this function for this situation:
	//
	// - Folder is shared
	// - Subfolder is created in the shared folder
	// - Subfolder is moved to the root
	//
	// In that situation the subfolder will have "parent_id" = "" and so will be considered a "root
	// shared folder". However it is not - a "root shared folder" is one that has been explicitly
	// shared by the user.
	//
	// So we have this function to check for root folders that have the same "shared_id" - it
	// indicates that one of them was a child of the other. We remove the formerly children folders.
	private static removeDuplicateRootFolders(rootFolders: FolderEntity[], activeShares: StateShare[]) {
		const folderIdsToRemove: string[] = [];

		for (let i = 0; i < rootFolders.length - 1; i++) {
			const f1 = rootFolders[i];
			for (let j = i + 1; j < rootFolders.length; j++) {
				const f2 = rootFolders[j];

				if (f1.share_id === f2.share_id) {
					logger.info('Found two root folders with the same share_id:', f1, f2);
					const share = activeShares.find(s => s.id === f1.share_id);
					if (!share) {
						logger.warn('Could not find matching share object');
						continue;
					}

					if (share.folder_id === f1.id) {
						folderIdsToRemove.push(f2.id);
					} else if (share.folder_id === f2.id) {
						folderIdsToRemove.push(f1.id);
					} else {
						logger.warn('Could not find folder associated with share:', share);
					}
				}
			}
		}

		if (folderIdsToRemove.length) {
			logger.info('Removing folders from the list of root folders:', folderIdsToRemove);

			const newRootFolders: FolderEntity[] = [];

			for (const f of rootFolders) {
				if (!folderIdsToRemove.includes(f.id)) {
					newRootFolders.push(f);
				}
			}

			return newRootFolders;
		}

		return rootFolders;
	}

	public static async updateFolderShareIds(activeShares: StateShare[]): Promise<void> {
		// Get all the sub-folders of the shared folders, and set the share_id
		// property.
		const rootFolders = await this.rootSharedFolders(activeShares);

		let sharedFolderIds: string[] = [];

		const report = {
			shareUpdateCount: 0,
			unshareUpdateCount: 0,
		};

		for (const rootFolder of rootFolders) {
			const allChildren = await this.allChildrenFolders(rootFolder.id);

			// Hold off on updating children until the item has decrypted.
			// We can't be certain of the root's share_id until decryption has completed.
			if (!rootFolder.encryption_applied) {
				// Similarly, all parents of an item must be decrypted for the share_id to be safe to update
				// (since decryption authenticates parent_id):
				const decryptedChildren = await this.allChildrenFolders(rootFolder.id, { decryptedOnly: true });
				report.shareUpdateCount += decryptedChildren.length;

				for (const child of decryptedChildren) {
					if (child.share_id !== rootFolder.share_id) {
						await this.save({
							id: child.id,
							share_id: rootFolder.share_id,
							updated_time: Date.now(),
						}, { autoTimestamp: false });
					}
				}
			}

			sharedFolderIds.push(rootFolder.id);
			sharedFolderIds = sharedFolderIds.concat(allChildren.map(c => c.id));
		}

		// Now that we've set the share ID on all the sub-folders of the shared
		// folders, those that remain should not be shared anymore. For example,
		// if they've been moved out of a shared folder.
		// await this.unshareItems(ModelType.Folder, sharedFolderIds);

		const sql = ['SELECT id, parent_id FROM folders WHERE share_id != \'\''];
		if (sharedFolderIds.length) {
			sql.push(` AND id NOT IN (${Folder.escapeIdsForSql(sharedFolderIds)})`);
		}

		const foldersToUnshare: FolderEntity[] = await this.db().selectAll(sql.join(' '));

		report.unshareUpdateCount += foldersToUnshare.length;

		for (const item of foldersToUnshare) {
			await this.save({
				id: item.id,
				share_id: '',
				updated_time: Date.now(),
				parent_id: item.parent_id,
			}, {
				autoTimestamp: false,
				// Required, to handle the case where the item's share_id points
				// to a read-only share:
				disableReadOnlyCheck: true,
			});
		}

		logger.debug('updateFolderShareIds:', report);
	}

	public static async updateNoteShareIds() {
		// Find notes whose share_id differs from the desired value. Conflict
		// notes must remain outside the share so they can sync only between the
		// current user's devices.
		const rows = await this.db().selectAll(`
			SELECT
				notes.id,
				CASE WHEN notes.is_conflict = 1 THEN '' ELSE folders.share_id END AS share_id,
				notes.parent_id
			FROM notes
			LEFT JOIN folders ON notes.parent_id = folders.id
			WHERE notes.share_id != CASE WHEN notes.is_conflict = 1 THEN '' ELSE folders.share_id END
				-- Don't trust share_id until items have decrypted
				AND (notes.is_conflict = 1 OR folders.encryption_applied = 0)
				AND notes.encryption_applied = 0
		`);

		logger.debug('updateNoteShareIds: notes to update:', rows.length);

		for (const row of rows) {
			await Note.save({
				id: row.id,
				share_id: row.share_id || '',
				parent_id: row.parent_id,
				updated_time: Date.now(),
			}, {
				autoTimestamp: false,
				disableReadOnlyCheck: true,
			});
		}
	}

	public static async updateResourceShareIds(resourceService: ResourceService) {
		// Updating the share_id property of the resources is complex because:
		//
		// The resource association to the note is done indirectly via the
		// ResourceService
		//
		// And a given resource can appear inside multiple notes. However, for
		// sharing we make the assumption that a resource can be part of only
		// one share (one-to-one relationship because "share_id" is part of the
		// "resources" table), which is usually the case. By copying and pasting
		// note content from one note to another it's however possible to have
		// the same resource in multiple shares (or in a non-shared and a shared
		// folder).
		//
		// So in this function we take this into account - if a shared resource
		// is part of multiple notes, we duplicate that resource so that each
		// note has its own instance. When such duplication happens, we need to
		// resume the process from the start (thus the loop) so that we deal
		// with the right note/resource associations.

		const isReadOnly = (type: ModelType, item: NoteEntity|ResourceEntity) => {
			return itemIsReadOnlySync(
				type,
				ItemChange.SOURCE_UNSPECIFIED,
				item as ItemSlice,
				Setting.value('sync.userId'),
				BaseItem.syncShareCache,
			);
		};

		interface Row {
			id: string;
			share_id: string;
			is_shared: number;
			resource_is_shared: number;
			resource_share_id: string;
		}

		for (let i = 0; i < 5; i++) {
			// Find all resources where share_id is different from parent note
			// share_id. Then update share_id on all these resources. Essentially it
			// makes it match the resource share_id to the note share_id. At the
			// same time we also process the is_shared property.

			const rows = (await this.db().selectAll(`
				SELECT
					r.id,
					n.share_id,
					n.is_shared,
					r.is_shared as resource_is_shared,
					r.share_id as resource_share_id
				FROM note_resources nr
				LEFT JOIN resources r ON nr.resource_id = r.id
				LEFT JOIN notes n ON nr.note_id = n.id
				WHERE (
					n.share_id != r.share_id
					OR n.is_shared != r.is_shared
				) AND nr.is_associated = 1 AND n.encryption_applied = 0
			`)) as Row[];

			if (!rows.length) return;

			logger.debug('updateResourceShareIds: resources to update:', rows.length);

			const resourceIds = rows.map(r => r.id);

			interface NoteResourceRow {
				resource_id: string;
				note_id: string;
				share_id: string;
			}

			// Now we check, for each resource, that it is associated with only
			// one note. If it is not, we create duplicate resources so that
			// each note has its own separate resource.

			// Order unshared items first: This makes conflicts less likely, since shared
			// items are more likely to be duplicated by multiple users.
			const orderingSql = 'ORDER BY is_shared ASC';

			const noteResourceAssociations = await this.db().selectAll(`
				SELECT
					resource_id,
					note_id,
					notes.share_id,
					(notes.share_id != '') AS is_shared
				FROM note_resources
				LEFT JOIN notes ON notes.id = note_resources.note_id
				WHERE resource_id IN (${this.escapeIdsForSql(resourceIds)})
				AND is_associated = 1
				${orderingSql}
			`) as NoteResourceRow[];

			const resourceIdToNotes: Record<string, NoteResourceRow[]> = {};

			for (const r of noteResourceAssociations) {
				if (!resourceIdToNotes[r.resource_id]) resourceIdToNotes[r.resource_id] = [];
				resourceIdToNotes[r.resource_id].push(r);
			}

			let hasCreatedResources = false;

			for (const [resourceId, rows] of Object.entries(resourceIdToNotes)) {
				if (rows.length <= 1) continue;

				for (let i = 0; i < rows.length - 1; i++) {
					const row = rows[i];
					const note: NoteEntity = await Note.load(row.note_id);
					if (!note) continue; // probably got deleted in the meantime?
					// Don't update read-only notes:
					if (isReadOnly(ModelType.Note, note)) continue;

					const newResource = await Resource.duplicateResource(resourceId, {
						// Ensure that the resource starts with the correct share_id and is_shared.
						// This reduces the number of resources to be processed in the next loop iteration
						// and seems to fix an issue related to resources not syncing with read-only shares.
						//
						// These properties are set directly in the "duplicateResource" call to prevent
						// race conditions.
						is_shared: note.is_shared,
						share_id: note.share_id,
					});

					logger.info(`updateResourceShareIds: Automatically created resource "${newResource.id}" to replace resource "${resourceId}" because it is shared and duplicate across notes:`, row);
					const regex = new RegExp(resourceId, 'gi');
					const newBody = note.body.replace(regex, newResource.id);
					await Note.save({
						id: note.id,
						body: newBody,
						parent_id: note.parent_id,
						updated_time: Date.now(),
					}, {
						autoTimestamp: false,
					});
					hasCreatedResources = true;
				}
			}

			// If we have created resources, we refresh the note/resource
			// associations using ResourceService and we resume the process.
			// Normally, if the user didn't create any new notes or resources in
			// the meantime, the second loop should find that each shared
			// resource is associated with only one note.

			if (hasCreatedResources) {
				await resourceService.indexNoteResources();
				continue;
			} else {
				// If all is good, we can set the share_id and is_shared
				// property of the resource.
				const now = Date.now();
				for (const row of rows) {
					const resource: ResourceEntity = {
						id: row.id,
						share_id: row.share_id || '',
						is_shared: row.is_shared,
						updated_time: now,
					};

					// When a resource becomes published or shared, we set
					// `blob_updated_time` to ensure that the resource content
					// is uploaded too during the next sync operation.
					//
					// This is necessary because Joplin Server needs to
					// associate `share_id` or `is_shared` with the resource
					// content for sharing to work. Otherwise the share
					// recipient will only get the resource metadata.
					if (row.is_shared !== row.resource_is_shared || row.share_id !== row.resource_share_id) {
						resource.blob_updated_time = now;
					}

					if (!isReadOnly(ModelType.Resource, resource)) {
						await Resource.save(resource, { autoTimestamp: false });
					}
				}
				return;
			}
		}

		throw new Error('Failed to update resource share IDs');
	}

	public static async updateAllShareIds(resourceService: ResourceService, activeShares: StateShare[]) {
		await this.updateFolderShareIds(activeShares);
		await this.updateNoteShareIds();
		await this.updateResourceShareIds(resourceService);

		// Don't update note publication status here: Doing so can cause conflicts if updateAllShareIds
		// is called just before sync
		await this.updateFolderPublishStatus_(activeShares);
	}

	private static async updateFolderPublishStatus_(activeShares: StateShare[]) {
		const remotePublishedRootIds = activeSharesToPublishedFolderRootIds(activeShares);
		if (!remotePublishedRootIds.length) return;

		// Only update is_shared based on server state when E2EE is disabled:
		// - Why this is present: If Joplin crashes just after creating a share for the published item on the server,
		//   the item will be published, but won't be marked as such in the UI.
		// - Why this isn't always enabled if E2EE is enabled:
		//   - Since items with is_shared=0 are protected by E2EE, even if a server-side share exists, items are not
		//     accessible.
		//   - Updating is_shared for toplevel items based on server state is unsafe when E2EE is enabled, since the
		//     list of active shares is provided by the server and *must* be treated as untrusted.
		if (!getEncryptionEnabled()) {
			for (const folder of await this.loadItemsByIds(remotePublishedRootIds)) {
				await this.updateShareStatus(folder, true);
			}
		}

		let updatedFolders = true;
		let updatedFolderCount = 0;

		// maxIterations needs to be large to handle folder nesting:
		const maxIterations = 15;
		let iterations = 0;

		for (iterations = 0; iterations < maxIterations && updatedFolders; iterations++) {
			updatedFolders = false;

			// Process in batches to limit the number of duplicate updates if another client is also
			// setting is_shared=1 for these items (and a sync is ongoing).
			const limit = 100;
			const allUnpublishedFoldersInPublishedFolders = await this.modelSelectAll(`
				SELECT child.id, child.parent_id, child.is_shared FROM folders AS child
					JOIN folders AS parent ON parent.id = child.parent_id
					WHERE child.is_shared = 0 AND parent.is_shared = 1
						AND child.deleted_time = 0
						AND parent.encryption_applied = 0
						AND child.encryption_applied = 0
					LIMIT ${limit}
			`);

			for (const folder of allUnpublishedFoldersInPublishedFolders) {
				await this.updateShareStatus({ ...folder, type_: BaseModel.TYPE_FOLDER }, true);
				updatedFolders = true;
				updatedFolderCount ++;
			}
		}

		if (iterations === maxIterations) {
			logger.warn('Stopped updating published folders early, after', updatedFolderCount, 'folders');
		}
	}

	public static async updateNoLongerPublishedFolders(activeShares: StateShare[]) {
		const remotePublishedRootIds = new Set(activeSharesToPublishedFolderRootIds(activeShares));
		let unsharedFolders = true;
		while (unsharedFolders) {
			unsharedFolders = false;
			const fields = ['id', 'parent_id', 'is_shared', 'share_id'];
			const fieldsString = fields.join(', ');
			// For now, don't adjust is_shared for folders in the trash -- older Joplin versions will
			// immediately re-publish those folders on sync
			const allLocalToplevelPublishedFolders = await this.modelSelectAll(`
				SELECT ${fields.map(f => `child.${f}`).join(', ')} FROM folders AS child
					JOIN folders AS parent ON parent.id = child.parent_id
					WHERE child.is_shared = 1 AND parent.is_shared = 0
				UNION ALL -- Toplevel folders
					SELECT ${fieldsString} FROM folders
					WHERE is_shared = 1 AND parent_id = ''
			`);
			for (const folder of allLocalToplevelPublishedFolders) {
				if (remotePublishedRootIds.has(folder.id)) continue;
				// For now, exclude published folders within a share -- as of Sept 2026, share participants
				// can't accurately know whether a folder in the share is directly published:
				if (folder.share_id) continue;

				await this.updateShareStatus({ ...folder, type_: BaseModel.TYPE_FOLDER }, false);
				unsharedFolders = true;
			}
		}
	}

	// Clear the "share_id" property for the items that are associated with a
	// share that no longer exists.
	public static async updateNoLongerSharedItems(activeShareIds: string[]) {
		const tableNameToClasses: Record<string, typeof BaseItem> = {
			'folders': Folder,
			'notes': Note,
			'resources': Resource,
		};

		const report: Record<string, number> = {};

		for (const tableName of ['folders', 'notes', 'resources']) {
			const ItemClass = tableNameToClasses[tableName];
			const hasParentId = tableName !== 'resources';

			const fields = ['id'];
			if (hasParentId) fields.push('parent_id');

			const query = activeShareIds.length ? `
				SELECT ${this.db().escapeFields(fields)} FROM ${tableName}
				WHERE share_id != '' AND share_id NOT IN (${this.escapeIdsForSql(activeShareIds)})
			` : `
				SELECT ${this.db().escapeFields(fields)} FROM ${tableName}
				WHERE share_id != ''
			`;

			const rows = await this.db().selectAll(query);

			report[tableName] = rows.length;

			for (const row of rows) {
				const toSave: BaseItemEntity = {
					id: row.id,
					share_id: '',
					// Don't change the updated_time.
					// This prevents conflicts in the case where the item was unshared remotely.
					// See https://github.com/laurent22/joplin/issues/12648
					// updated_time: Date.now(),
				};

				if (hasParentId) {
					(toSave as FolderEntity|NoteEntity).parent_id = row.parent_id;
				}

				await ItemClass.save(toSave, { autoTimestamp: false });
			}
		}

		logger.debug('updateNoLongerSharedItems:', report);
	}

	public static async allAsTree(folders: FolderEntity[] = null, options: FolderLoadOptions & { includeNotes?: boolean } = null) {
		interface FolderWithNotes extends FolderEntity {
			notes?: NoteEntity[];
		}

		const all: FolderWithNotes[] = folders ? folders : await this.all(options);

		if (options && options.includeNotes) {
			for (const folder of all) {
				folder.notes = await Note.previews(folder.id);
			}
		}

		// https://stackoverflow.com/a/49387427/561309
		function getNestedChildren(models: FolderEntityWithChildren[], parentId: string) {
			const nestedTreeStructure = [];
			const length = models.length;

			for (let i = 0; i < length; i++) {
				const model = models[i];

				if (model.parent_id === parentId) {
					const children = getNestedChildren(models, model.id);

					if (children.length > 0) {
						model.children = children;
					}

					nestedTreeStructure.push(model);
				}
			}

			return nestedTreeStructure;
		}

		return getNestedChildren(all, '');
	}

	public static folderPath(folders: FolderEntity[], folderId: string) {
		const idToFolders: Record<string, FolderEntity> = {};
		for (let i = 0; i < folders.length; i++) {
			idToFolders[folders[i].id] = folders[i];
		}

		const path = [];
		while (folderId) {
			const folder = idToFolders[folderId];
			if (!folder) break; // Shouldn't happen
			path.push(folder);
			folderId = folder.parent_id;
		}

		path.reverse();

		return path;
	}

	public static folderPathString(folders: FolderEntity[], folderId: string, maxTotalLength = 80) {
		const path = this.folderPath(folders, folderId);

		let currentTotalLength = 0;
		for (let i = 0; i < path.length; i++) {
			currentTotalLength += path[i].title.length;
		}

		let pieceLength = maxTotalLength;
		if (currentTotalLength > maxTotalLength) {
			pieceLength = maxTotalLength / path.length;
		}

		const output = [];
		for (let i = 0; i < path.length; i++) {
			output.push(substrWithEllipsis(path[i].title, 0, pieceLength));
		}

		return output.join(' / ');
	}

	public static buildTree(folders: FolderEntity[]): FolderEntityWithChildren[] {
		const idToFolders: Record<string, FolderEntityWithChildren> = {};
		for (let i = 0; i < folders.length; i++) {
			idToFolders[folders[i].id] = { ...folders[i] };
			idToFolders[folders[i].id].children = [];
		}

		const rootFolders = [];
		for (const folderId in idToFolders) {
			if (!idToFolders.hasOwnProperty(folderId)) continue;

			const folder = idToFolders[folderId];
			if (!folder.parent_id) {
				rootFolders.push(folder);
			} else {
				if (!idToFolders[folder.parent_id]) {
					// It means the notebook is referring a folder that doesn't exist. In theory it shouldn't happen
					// but sometimes does - https://github.com/laurent22/joplin/issues/1068#issuecomment-450594708
					rootFolders.push(folder);
				} else {
					idToFolders[folder.parent_id].children.push(folder);
				}
			}
		}

		return rootFolders;
	}

	public static async sortFolderTree(folders: FolderEntityWithChildren[] = null, options: SortFolderOptions = null) {
		let output = folders ? folders : await this.allAsTree();

		const sortFoldersAlphabetically = (folders: FolderEntityWithChildren[]) => {
			const collator = getCollator();
			if (options && options.includeDeleted === false) folders = folders.filter(folder => !folder.deleted_time);

			folders.sort((a: FolderEntityWithChildren, b: FolderEntityWithChildren) => {
				if (a.parent_id === b.parent_id) {
					return collator.compare(a.title, b.title);
				}
				return 0;
			});
			return folders;
		};

		const sortFolders = (folders: FolderEntityWithChildren[]) => {
			for (let i = 0; i < folders.length; i++) {
				const folder = folders[i];
				if (folder.children) {
					folder.children = sortFoldersAlphabetically(folder.children);
					sortFolders(folder.children);
				}
			}
			return folders;
		};

		output = sortFolders(sortFoldersAlphabetically(output));
		return output;
	}

	public static async loadByTitleAndParent(title: string, parentId: string, options: LoadOptions = null): Promise<FolderEntity> {
		return await this.modelSelectOne(`SELECT ${this.selectFields(options)} FROM folders WHERE title = ? and parent_id = ?`, [title, parentId]);
	}

	public static load(id: string, options: LoadOptions = null): Promise<FolderEntity> {
		if (id === this.conflictFolderId()) return Promise.resolve(this.conflictFolder());
		if (id === getTrashFolderId()) return Promise.resolve(getTrashFolder());
		return super.load(id, options);
	}

	public static defaultFolder() {
		return this.modelSelectOne('SELECT * FROM folders WHERE deleted_time = 0 ORDER BY created_time DESC LIMIT 1');
	}

	public static async canNestUnder(folderId: string, targetFolderId: string) {
		if (folderId === targetFolderId) return false;

		const folder = await Folder.load(folderId);
		if (isRootSharedFolder(folder)) return false;

		const conflictFolderId = Folder.conflictFolderId();
		if (folderId === conflictFolderId || targetFolderId === conflictFolderId) return false;

		if (!targetFolderId) return true;

		while (true) {
			const folder = await Folder.load(targetFolderId);
			if (!folder.parent_id) break;
			if (folder.parent_id === folderId) return false;
			targetFolderId = folder.parent_id;
		}

		return true;
	}

	public static async moveToFolder(folderId: string, targetFolderId: string) {
		if (!(await this.canNestUnder(folderId, targetFolderId))) throw new Error(_('Cannot move notebook to this location'));

		const original = await this.load(folderId);
		const modifiedFolder: FolderEntity = {
			id: folderId,
			parent_id: targetFolderId,

			// When moving a note to a different folder, the user timestamp is not updated.
			// However updated_time is updated so that the note can be synced later on.
			updated_time: time.unixMs(),
			share_id: original.share_id,
		};

		const wasShared = !!modifiedFolder.share_id;
		const movedToTopLevel = original.parent_id !== '' && targetFolderId === '';
		if (wasShared && movedToTopLevel) {
			// When a shared subfolder is converted to a toplevel folder, clear its share_id
			// as soon as possible. Without this, modifiedFolder would be incorrectly treated
			// as a root shared folder by some logic.
			// Since the folder's children aren't toplevel, they won't be considered root
			// shared folders and are updated later.
			modifiedFolder.share_id = '';
		}

		return Folder.save(modifiedFolder, { autoTimestamp: false });
	}

	// These "duplicateCheck" and "reservedTitleCheck" should only be done when a user is
	// manually creating a folder. They shouldn't be done for example when the folders
	// are being synced to avoid any strange side-effects. Technically it's possible to
	// have folders and notes with duplicate titles (or no title), or with reserved words.
	public static async save(o: FolderEntity, options: SaveOptions & { duplicateCheck?: boolean; reservedTitleCheck?: boolean; stripLeftSlashes?: boolean } = null) {
		if (!options) options = {};

		if (options.userSideValidation === true) {
			if (!('duplicateCheck' in options)) options.duplicateCheck = true;
			if (!('reservedTitleCheck' in options)) options.reservedTitleCheck = true;
			if (!('stripLeftSlashes' in options)) options.stripLeftSlashes = true;

			if (o.id && o.parent_id && o.id === o.parent_id) {
				throw new Error('Parent ID cannot be the same as ID');
			}
		}

		if (options.stripLeftSlashes === true && o.title) {
			while (o.title.length && (o.title[0] === '/' || o.title[0] === '\\')) {
				o.title = o.title.substr(1);
			}
		}

		// We allow folders with duplicate titles so that folders with the same title can exist under different parent folder. For example:
		//
		// PHP
		//     Code samples
		//     Doc
		// Java
		//     My project
		//     Doc

		// if (options.duplicateCheck === true && o.title) {
		// 	let existingFolder = await Folder.loadByTitle(o.title);
		// 	if (existingFolder && existingFolder.id != o.id) throw new Error(_('A notebook with this title already exists: "%s"', o.title));
		// }

		if (options.reservedTitleCheck === true && o.title) {
			if (o.title === Folder.conflictFolderTitle()) throw new Error(_('Notebooks cannot be named "%s", which is a reserved title.', o.title));
		}

		syncDebugLog.info('Folder Save:', o);

		let savedFolder: FolderEntity = await super.save(o, options);

		// Ensures that any folder added to the state has all the required
		// properties, in particular "share_id" and "parent_id', which are
		// required in various parts of the code.
		if (!('share_id' in savedFolder) || !('parent_id' in savedFolder) || !('deleted_time' in savedFolder)) {
			savedFolder = await this.load(savedFolder.id);
		}

		this.dispatch({
			type: 'FOLDER_UPDATE_ONE',
			item: savedFolder,
		});

		return savedFolder;
	}

	public static async trashItemsOlderThan(ttl: number) {
		const cutOffTime = Date.now() - ttl;

		const getItemIds = async (table: string, cutOffTime: number): Promise<string[]> => {
			const items = await this.db().selectAll(`SELECT id from ${table} WHERE deleted_time > 0 AND deleted_time < ?`, [cutOffTime]);
			return items.map(i => i.id);
		};

		return {
			noteIds: await getItemIds('notes', cutOffTime),
			folderIds: await getItemIds('folders', cutOffTime),
		};
	}

	public static serializeIcon(icon: FolderIcon): string {
		return icon ? JSON.stringify(icon) : '';
	}

	public static unserializeIcon(icon: string): FolderIcon {
		if (!icon) return null;
		return {
			...defaultFolderIcon(),
			...JSON.parse(icon),
		};
	}

	public static shouldShowFolderIcons(folders: FolderEntity[]) {
		// If at least one of the folder has an icon, then we display icons for all
		// folders (those without one will get the default icon). This is so that
		// visual alignment is correct for all folders, otherwise the folder tree
		// looks messy.
		return !!folders.find(f => !!f.icon);
	}

	public static getRealFolders(folders: FolderEntity[]) {
		// returns all folders other than trash folder and deleted folders
		const trashFolderId = getTrashFolderId();
		return folders.filter((folder) => folder.id !== trashFolderId && folder.deleted_time === 0);
	}

	public static atLeastOneRealFolderExists(folders: FolderEntity[]) {
		// returns true if at least one folder exists other than trash folder and deleted folders
		return this.getRealFolders(folders).length > 0;
	}

	public static async getValidActiveFolder() {
		const folderId = Setting.value('activeFolderId');
		if (!folderId) return null;

		// Use super.load because the local load function returns folders which do not actually exist in the db, such as the trash
		const folder = await super.load(folderId);
		if (!folder || !!folder.deleted_time) {
			const defaultFolder = await Folder.defaultFolder();
			if (!defaultFolder) return null;
			return defaultFolder;
		}

		return folder;
	}

}
