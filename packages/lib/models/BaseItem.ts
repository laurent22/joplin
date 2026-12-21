import { ModelType, DeleteOptions } from '../BaseModel';
import { BaseItemEntity, DeletedItemEntity, NoteEntity, SyncItemEntity } from '../services/database/types';
import Setting from './Setting';
import BaseModel from '../BaseModel';
import time from '../time';
import markdownUtils from '../markdownUtils';
import { _ } from '../locale';
import Database from '../database';
import ItemChange from './ItemChange';
import ShareService from '../services/share/ShareService';
import type EncryptionService from '../services/e2ee/EncryptionService';
import type RevisionService from '../services/RevisionService';
import itemCanBeEncrypted from './utils/itemCanBeEncrypted';
import checkPlaintextUploadConfirmed, { PlaintextUploadConfirmations } from './utils/checkPlaintextUploadConfirmed';
import { getEncryptionEnabled } from '../services/synchronizer/syncInfoUtils';
import JoplinError from '../JoplinError';
import { LoadOptions, SaveOptions } from './utils/types';
import { State as ShareState, ShareUserStatus } from '../services/share/reducer';
import { checkIfItemCanBeAddedToFolder, checkIfItemCanBeChanged, checkIfItemsCanBeChanged, needsShareReadOnlyChecks } from './utils/readOnly';
import { checkObjectHasProperties } from '@joplin/utils/object';

const { sprintf } = require('sprintf-js');
import moment = require('moment');
import { ErrorCode } from '../errors';
import mustConfirmPlaintextUploads from '../services/synchronizer/utils/mustConfirmPlaintextUploads';
import { unique } from '../ArrayUtils';

export interface ItemsThatNeedDecryptionResult {
	hasMore: boolean;
	items: BaseItemEntity[];
}

export interface ItemThatNeedSync {
	id: string;
	sync_time: number;
	remote_item_updated_time: number;
	type_: ModelType;
	updated_time: number;
	encryption_applied: number;
	share_id: string;
}

export interface ItemsThatNeedSyncResult {
	hasMore: boolean;
	items: ItemThatNeedSync[];
	neverSyncedItemIds: string[];
}

export interface RemoteItemMetadata {
	item_id: string;
	updated_time: number;
	sync_time: number;
}

export interface EncryptedItemsStats {
	encrypted: number;
	total: number;
}

export interface SyncItemBaseVersion {
	base_body: string;
	base_title: string;
	base_conflict_note_id: string;
}

export interface UnserializeAndValidateOptions {
	content: string;
	itemPath: string;
}

export default class BaseItem extends BaseModel {

	public static encryptionService_: EncryptionService = null;
	public static revisionService_: RevisionService = null;
	public static shareService_: ShareService = null;
	private static syncShareCache_: ShareState | null = null;

	// Also update:
	// - itemsThatNeedSync()
	// - syncedItems()

	// eslint-disable-next-line @typescript-eslint/no-explicit-any -- classRef is loaded lazily by loadClass(); the entries grow a classRef field that's a typeof Folder/Note/Tag/... discriminated by type
	public static syncItemDefinitions_: any[] = [
		{ type: BaseModel.TYPE_NOTE, className: 'Note' },
		{ type: BaseModel.TYPE_FOLDER, className: 'Folder' },
		{ type: BaseModel.TYPE_RESOURCE, className: 'Resource' },
		{ type: BaseModel.TYPE_TAG, className: 'Tag' },
		{ type: BaseModel.TYPE_NOTE_TAG, className: 'NoteTag' },
		{ type: BaseModel.TYPE_MASTER_KEY, className: 'MasterKey' },
		{ type: BaseModel.TYPE_REVISION, className: 'Revision' },
	];

	public static SYNC_ITEM_LOCATION_LOCAL = 1;
	public static SYNC_ITEM_LOCATION_REMOTE = 2;


	public static useUuid() {
		return true;
	}

	public static encryptionSupported() {
		return true;
	}

	// eslint-disable-next-line @typescript-eslint/no-explicit-any -- classRef is a typeof BaseItem subclass (Folder/Note/Tag/...); see syncItemDefinitions_
	public static loadClass(className: string, classRef: any) {
		for (let i = 0; i < BaseItem.syncItemDefinitions_.length; i++) {
			if (BaseItem.syncItemDefinitions_[i].className === className) {
				BaseItem.syncItemDefinitions_[i].classRef = classRef;
				return;
			}
		}

		throw new Error(`Invalid class name: ${className}`);
	}

	public static get syncShareCache(): ShareState {
		return this.syncShareCache_;
	}

	public static set syncShareCache(v: ShareState) {
		this.syncShareCache_ = v;
	}

	public static async findUniqueItemTitle(title: string, parentId: string = null) {
		let counter = 1;
		let titleToTry = title;
		while (true) {
			let item = null;

			if (parentId !== null) {
				item = await this.loadByFields({
					title: titleToTry,
					parent_id: parentId,
				});
			} else {
				item = await this.loadByField('title', titleToTry);
			}

			if (!item) return titleToTry;
			titleToTry = `${title} (${counter})`;
			counter++;
			if (counter >= 100) titleToTry = `${title} (${new Date().getTime()})`;
			if (counter >= 1000) throw new Error('Cannot find unique title');
		}
	}

	// Need to dynamically load the classes like this to avoid circular dependencies
	public static getClass<T extends typeof BaseItem>(name: string): T {
		for (let i = 0; i < BaseItem.syncItemDefinitions_.length; i++) {
			if (BaseItem.syncItemDefinitions_[i].className === name) {
				const classRef = BaseItem.syncItemDefinitions_[i].classRef;
				if (!classRef) throw new Error(`Class has not been loaded: ${name}`);
				return BaseItem.syncItemDefinitions_[i].classRef;
			}
		}

		throw new Error(`Invalid class name: ${name}`);
	}

	public static getClassByItemType(itemType: ModelType) {
		for (let i = 0; i < BaseItem.syncItemDefinitions_.length; i++) {
			if (BaseItem.syncItemDefinitions_[i].type === itemType) {
				return BaseItem.syncItemDefinitions_[i].classRef;
			}
		}

		throw new Error(`Invalid item type: ${itemType}`);
	}

	public static async syncedCount(syncTarget: number) {
		const ItemClass = this.itemClass(this.modelType());
		const itemType = ItemClass.modelType();
		// The fact that we don't check if the item_id still exist in the corresponding item table, means
		// that the returned number might be inaccurate (for example if a sync operation was cancelled)
		const sql = 'SELECT count(*) as total FROM sync_items WHERE sync_target = ? AND item_type = ?';
		const r = await this.db().selectOne(sql, [syncTarget, itemType]);
		return r.total;
	}

	// eslint-disable-next-line @typescript-eslint/no-explicit-any -- Accepts an id string or any entity with `id`; BaseItemEntity.id is optional which conflicts with `{ id: string }`
	public static systemPath(itemOrId: any, extension: string = null) {
		if (extension === null) extension = 'md';

		if (typeof itemOrId === 'string') return `${itemOrId}.${extension}`;
		else return `${itemOrId.id}.${extension}`;
	}

	public static isSystemPath(path: string) {
		// 1b175bb38bba47baac22b0b47f778113.md
		if (!path || !path.length) return false;
		const parts = path.split('/');
		const last = parts[parts.length - 1];
		const p = last.split('.');
		if (p.length !== 2) return false;
		return p[0].length === 32 && p[1] === 'md';
	}

	// eslint-disable-next-line @typescript-eslint/no-explicit-any -- item is either a number (ModelType) or any BaseItemEntity subclass
	public static itemClass(item: any): typeof BaseItem {
		if (!item) throw new Error('Item cannot be null');

		if (typeof item === 'object') {
			if (!('type_' in item)) throw new Error('Item does not have a type_ property');
			return this.itemClass(item.type_);
		} else {
			for (let i = 0; i < BaseItem.syncItemDefinitions_.length; i++) {
				const d = BaseItem.syncItemDefinitions_[i];
				if (Number(item) === d.type) return this.getClass(d.className);
			}
			throw new JoplinError(`Unknown type: ${item}`, 'unknownItemType');
		}
	}

	// Returns the IDs of the items that have been synced at least once
	public static async syncedItemIds(syncTarget: number) {
		if (!syncTarget) throw new Error('No syncTarget specified');
		const temp = await this.db().selectAll('SELECT item_id FROM sync_items WHERE sync_time > 0 AND sync_target = ?', [syncTarget]);
		const output = [];
		for (let i = 0; i < temp.length; i++) {
			output.push(temp[i].item_id);
		}
		return output;
	}

	public static async remoteItemMetadata(syncTarget: number): Promise<Map<string, RemoteItemMetadata>> {
		if (!syncTarget) throw new Error('No syncTarget specified');
		const temp = await this.db().selectAll('SELECT item_id, remote_item_updated_time, sync_time FROM sync_items WHERE sync_time > 0 AND sync_target = ?', [syncTarget]);
		const output = new Map<string, RemoteItemMetadata>();
		for (let i = 0; i < temp.length; i++) {
			const metadata: RemoteItemMetadata = {
				item_id: temp[i].item_id,
				updated_time: temp[i].remote_item_updated_time,
				sync_time: temp[i].sync_time,
			};
			output.set(temp[i].item_id, metadata);
		}
		return output;
	}

	public static async syncItem(syncTarget: number, itemId: string, options: LoadOptions = null): Promise<SyncItemEntity> {
		options = {
			fields: '*',
			...options,
		};
		return await this.db().selectOne(`SELECT ${this.db().escapeFieldsToString(options.fields)} FROM sync_items WHERE sync_target = ? AND item_id = ?`, [syncTarget, itemId]);
	}

	public static async allSyncItems(syncTarget: number) {
		const output = await this.db().selectAll('SELECT * FROM sync_items WHERE sync_target = ?', [syncTarget]);
		return output;
	}

	public static pathToId(path: string): string {
		const p = path.split('/');
		const s = p[p.length - 1].split('.');
		const name = s[0];
		if (!name) return name;
		const parts = name.split('-');
		return parts[parts.length - 1];
	}

	public static loadItemByPath(path: string) {
		return this.loadItemById(this.pathToId(path));
	}

	public static async loadItemById(id: string, options: LoadOptions = null) {
		const classes = this.syncItemClassNames();
		for (let i = 0; i < classes.length; i++) {
			const item = await this.getClass(classes[i]).load(id, options);
			if (item) return item;
		}
		return null;
	}

	public static async loadItemsByIds(ids: string[]) {
		if (!ids.length) return [];

		const classes = this.syncItemClassNames();

		// eslint-disable-next-line @typescript-eslint/no-explicit-any -- Mixed array of per-class entities (Folder/Note/Tag/...); downstream callers narrow on `type_` to discriminate
		let output: any[] = [];
		for (let i = 0; i < classes.length; i++) {
			const ItemClass = this.getClass(classes[i]);
			const sql = `SELECT * FROM ${ItemClass.tableName()} WHERE id IN (${this.escapeIdsForSql(ids)})`;
			const models = await ItemClass.modelSelectAll(sql);
			output = output.concat(models);
		}
		return output;
	}

	public static async loadItemsByIdsOrFail(ids: string[]) {
		const items = await this.loadItemsByIds(ids);
		if (items.length < ids.length) {
			for (let i = 0; i < ids.length; i++) {
				if (items[i]?.id !== ids[i]) {
					throw new Error(`No such item: ${ids[i]}`);
				}
			}
		}
		return items;
	}

	// eslint-disable-next-line @typescript-eslint/no-explicit-any -- Return type is the per-itemType entity (NoteEntity/FolderEntity/...); downstream callers like ItemUploader narrow further with required-id slices that BaseItemEntity doesn't satisfy
	public static async loadItemsByTypeAndIds(itemType: ModelType, ids: string[], options: LoadOptions = null): Promise<any[]> {
		if (!ids.length) return [];

		const fields = options && options.fields ? options.fields : [];
		const ItemClass = this.getClassByItemType(itemType);
		const fieldsSql = fields.length ? this.db().escapeFields(fields) : '*';
		const sql = `SELECT ${fieldsSql} FROM ${ItemClass.tableName()} WHERE id IN (${this.escapeIdsForSql(ids)})`;
		return ItemClass.modelSelectAll(sql);
	}

	public static async loadItemByTypeAndId(itemType: ModelType, id: string, options: LoadOptions = null) {
		const result = await this.loadItemsByTypeAndIds(itemType, [id], options);
		return result.length ? result[0] : null;
	}

	public static loadItemByField(itemType: number, field: string, value: string | number | boolean) {
		const ItemClass = this.itemClass(itemType);
		return ItemClass.loadByField(field, value);
	}

	public static loadItem(itemType: ModelType, id: string, options: LoadOptions = null) {
		if (!options) options = {};
		const ItemClass = this.itemClass(itemType);
		return ItemClass.load(id, options);
	}

	public static deleteItem(itemType: ModelType, id: string, options: DeleteOptions) {
		const ItemClass = this.itemClass(itemType);
		return ItemClass.delete(id, options);
	}

	public static async delete(id: string, options?: DeleteOptions) {
		return this.batchDelete([id], options);
	}

	public static async batchDelete(ids: string[], options: DeleteOptions) {
		if (!options) options = { sourceDescription: '' };
		let trackDeleted = true;
		if (options && options.trackDeleted !== null && options.trackDeleted !== undefined) trackDeleted = options.trackDeleted;

		const syncIneligibleConflictNoteIds = new Set<string>();
		if (this.modelType() === BaseModel.TYPE_NOTE) {
			const conflictNotes = await this.db().selectAll(`SELECT id, conflict_original_id, share_id FROM notes WHERE id IN (${this.escapeIdsForSql(ids)}) AND is_conflict = 1`);
			for (const n of conflictNotes as NoteEntity[]) {
				if (!n.conflict_original_id || n.share_id) syncIneligibleConflictNoteIds.add(n.id);
			}
		}

		if (needsShareReadOnlyChecks(this.modelType(), options.changeSource, this.syncShareCache, options.disableReadOnlyCheck)) {
			const previousItems = await this.loadItemsByTypeAndIds(this.modelType(), ids, { fields: ['share_id', 'id'] });
			checkIfItemsCanBeChanged(this.modelType(), options.changeSource, previousItems, this.syncShareCache);
		}

		await super.batchDelete(ids, options);

		if (trackDeleted) {
			const syncTargetIds = Setting.enumOptionValues('sync.target');
			const queries = [];
			const now = time.unixMs();
			for (let i = 0; i < ids.length; i++) {
				if (syncIneligibleConflictNoteIds.has(ids[i])) continue;

				// For each deleted item, for each sync target, we need to add an entry in deleted_items.
				// That way, each target can later delete the remote item.
				for (let j = 0; j < syncTargetIds.length; j++) {
					queries.push({
						sql: 'INSERT INTO deleted_items (item_type, item_id, deleted_time, sync_target) VALUES (?, ?, ?, ?)',
						params: [this.modelType(), ids[i], now, syncTargetIds[j]],
					});
				}
			}
			await this.db().transactionExecBatch(queries);
		}
	}

	// Note: Currently, once a deleted_items entry has been processed, it is removed from the database. In practice it means that
	// the following case will not work as expected:
	// - Client 1 creates a note and sync with target 1 and 2
	// - Client 2 sync with target 1
	// - Client 2 deletes note and sync with target 1
	// - Client 1 syncs with target 1 only (note is deleted from local machine, as expected)
	// - Client 1 syncs with target 2 only => the note is *not* deleted from target 2 because no information
	//   that it was previously deleted exist (deleted_items entry has been deleted).
	// The solution would be to permanently store the list of deleted items on each client.
	public static deletedItems(syncTarget: number): Promise<DeletedItemEntity[]> {
		return this.db().selectAll('SELECT * FROM deleted_items WHERE sync_target = ?', [syncTarget]);
	}

	public static async deletedItemCount(syncTarget: number) {
		const r = await this.db().selectOne('SELECT count(*) as total FROM deleted_items WHERE sync_target = ?', [syncTarget]);
		return r['total'];
	}

	public static async allItemsInTrash() {
		const noteRows = await this.db().selectAll('SELECT id FROM notes WHERE deleted_time != 0');
		const folderRows = await this.db().selectAll('SELECT id FROM folders WHERE deleted_time != 0');
		return {
			noteIds: noteRows.map(r => r.id),
			folderIds: folderRows.map(r => r.id),
		};
	}

	public static async remoteDeletedItems(syncTarget: number, itemIds: string[]) {
		if (itemIds.length === 0) return;

		await this.db().exec(
			`DELETE FROM deleted_items WHERE item_id IN (${this.escapeIdsForSql(itemIds)}) AND sync_target = ?`,
			[syncTarget],
		);
	}

	// eslint-disable-next-line @typescript-eslint/no-explicit-any -- propValue is the raw entity value (string|number|null|object for diffs); the function reassigns it through coercions then calls .replace on it
	public static serialize_format(propName: string, propValue: any) {
		if (['created_time', 'updated_time', 'sync_time', 'user_updated_time', 'user_created_time'].indexOf(propName) >= 0) {
			if (!propValue) return '';
			propValue = `${moment.unix(propValue / 1000).utc().format('YYYY-MM-DDTHH:mm:ss.SSS')}Z`;
		} else if (['title_diff', 'body_diff'].indexOf(propName) >= 0) {
			if (!propValue) return '';
			propValue = JSON.stringify(propValue);
		} else if (propValue === null || propValue === undefined) {
			propValue = '';
		} else {
			propValue = `${propValue}`;
		}

		if (propName === 'body') return propValue;

		return propValue
			.replace(/\\n/g, '\\\\n')
			.replace(/\\r/g, '\\\\r')
			.replace(/\n/g, '\\n')
			.replace(/\r/g, '\\r');
	}

	// eslint-disable-next-line @typescript-eslint/no-explicit-any -- See serialize_format; propValue is reassigned through coercions
	public static unserialize_format(type: ModelType, propName: string, propValue: any) {
		if (propName[propName.length - 1] === '_') return propValue; // Private property

		const ItemClass = this.itemClass(type);

		if (['title_diff', 'body_diff'].indexOf(propName) >= 0) {
			if (!propValue) return '';
			propValue = JSON.parse(propValue);
		} else if (['longitude', 'latitude', 'altitude'].indexOf(propName) >= 0) {
			const places = (propName === 'altitude') ? 4 : 8;
			propValue = Number(propValue).toFixed(places);
		} else {
			if (['created_time', 'updated_time', 'user_created_time', 'user_updated_time'].indexOf(propName) >= 0) {
				propValue = (!propValue) ? '0' : moment(propValue, 'YYYY-MM-DDTHH:mm:ss.SSSZ').format('x');
			}
			propValue = Database.formatValue(ItemClass.fieldType(propName), propValue);
		}

		if (propName === 'body') return propValue;

		return typeof propValue === 'string' ? propValue
			.replace(/\\n/g, '\n')
			.replace(/\\r/g, '\r')
			.replace(/\\\n/g, '\\n')
			.replace(/\\\r/g, '\\r')
			: propValue;
	}

	// eslint-disable-next-line @typescript-eslint/no-explicit-any -- item is a BaseItemEntity subclass plus type_; shownKeys is a heterogeneous list of property names
	public static async serialize(item: any, shownKeys: any[] = null) {
		if (shownKeys === null) {
			shownKeys = this.itemClass(item).fieldNames();
			shownKeys.push('type_');
		}

		item = this.filter(item);

		const output: Record<string, unknown> = {};

		if ('title' in item && shownKeys.indexOf('title') >= 0) {
			output.title = item.title;
		}

		if ('body' in item && shownKeys.indexOf('body') >= 0) {
			output.body = item.body;
		}

		const outputProps: string[] = [];
		output.props = outputProps;

		for (let i = 0; i < shownKeys.length; i++) {
			let key = shownKeys[i];
			if (key === 'title' || key === 'body') continue;

			let value = null;
			if (typeof key === 'function') {
				const r = await key();
				key = r.key;
				value = r.value;
			} else {
				value = this.serialize_format(key, item[key]);
			}

			outputProps.push(`${key}: ${value}`);
		}

		const temp = [];

		if (typeof output.title === 'string') temp.push(output.title);
		if (output.body) temp.push(output.body);
		if (outputProps.length) temp.push(outputProps.join('\n'));

		return temp.join('\n\n');
	}

	public static encryptionService() {
		if (!this.encryptionService_) throw new Error('BaseItem.encryptionService_ is not set!!');
		return this.encryptionService_;
	}

	public static revisionService() {
		if (!this.revisionService_) throw new Error('BaseItem.revisionService_ is not set!!');
		return this.revisionService_;
	}

	protected static shareService() {
		if (!this.shareService_) throw new Error('BaseItem.shareService_ is not set!!');
		return this.shareService_;
	}

	protected static plaintextUploadConfirmationExemptFields(): string[] {
		// Deleting an item can change deleted_time, updated_time, and user_updated_time
		return ['deleted_time', 'updated_time', 'user_updated_time'];
	}

	public static async plaintextUploadRevealsNothingNew(local: BaseItemEntity, remote: BaseItemEntity) {
		if (remote.encryption_applied) return false;
		const exemptFields = this.plaintextUploadConfirmationExemptFields();
		const nonExemptFields = [...this.fieldNames().filter(field => !exemptFields.includes(field)), 'type_'];
		return await this.serialize(local, nonExemptFields) === await this.serialize(remote, nonExemptFields);
	}

	public static async serializeForSync(item: BaseItemEntity, confirmedPlaintextUploads: PlaintextUploadConfirmations = null): Promise<string> {
		const ItemClass = this.itemClass(item);
		const shownKeys = ItemClass.fieldNames();
		shownKeys.push('type_');

		const share = item.share_id ? await this.shareService().shareById(item.share_id) : null;
		const serialized = await ItemClass.serialize(item, shownKeys);

		if (!getEncryptionEnabled() || !ItemClass.encryptionSupported() || !itemCanBeEncrypted(item, share)) {
			// Normally not possible since itemsThatNeedSync should only return decrypted items
			if (item.encryption_applied) throw new JoplinError('Item is encrypted but encryption is currently disabled', 'cannotSyncEncrypted');
			if (mustConfirmPlaintextUploads() && ItemClass.encryptionSupported()) {
				checkPlaintextUploadConfirmed(item, confirmedPlaintextUploads);
			}
			return serialized;
		}

		if (item.encryption_applied) {
			const e = new Error('Trying to encrypt item that is already encrypted') as Error & { code: string };
			e.code = 'cannotEncryptEncrypted';
			throw e;
		}

		let cipherText = null;

		try {
			cipherText = await this.encryptionService().encryptString(serialized, {
				masterKeyId: share && share.master_key_id ? share.master_key_id : '',
			});
		} catch (error) {
			if (error.code === 'masterKeyNotLoaded' && error.masterKeyId) {
				this.dispatch?.({
					type: 'MASTERKEY_ADD_NOT_LOADED',
					id: error.masterKeyId,
				});
			}

			const msg = [`Could not encrypt item ${item.id}`];
			if (error && error.message) msg.push(error.message);
			const newError = new Error(msg.join(': '));
			newError.stack = error.stack;
			throw newError;
		}

		// List of keys that won't be encrypted - mostly foreign keys required to link items
		// with each others and timestamp required for synchronisation.
		const keepKeys = ['id', 'note_id', 'tag_id', 'parent_id', 'share_id', 'updated_time', 'deleted_time', 'type_', 'is_locked', 'extracted_resource_ids'];
		const reducedItem: Record<string, unknown> = {};

		for (let i = 0; i < keepKeys.length; i++) {
			const n = keepKeys[i];
			if (!item.hasOwnProperty(n)) continue;
			reducedItem[n] = (item as unknown as Record<string, unknown>)[n];
		}

		reducedItem.encryption_applied = 1;
		reducedItem.encryption_cipher_text = cipherText;
		return ItemClass.serialize(reducedItem);
	}

	// eslint-disable-next-line @typescript-eslint/no-explicit-any -- item is a BaseItemEntity subclass with encryption_cipher_text/encryption_applied; saved back via ItemClass.save which is per-subclass
	public static async decrypt(item: any) {
		if (!item.encryption_cipher_text) throw new Error(`Item is not encrypted: ${item.id}`);

		const ItemClass = this.itemClass(item);
		const plainText = await this.encryptionService().decryptString(item.encryption_cipher_text);

		// Note: decryption does not count has a change, so don't update any timestamp
		const plainItem = await ItemClass.unserialize(plainText);
		plainItem.updated_time = item.updated_time;
		plainItem.encryption_cipher_text = '';
		plainItem.encryption_applied = 0;

		if (plainItem.id !== item.id) {
			throw new JoplinError(`Item has wrong ID: Expected ${JSON.stringify(item.id)}, but was ${JSON.stringify(plainItem.id)}`, ErrorCode.MalformedItem);
		}

		const saved = await ItemClass.save(plainItem, { autoTimestamp: false, changeSource: ItemChange.SOURCE_DECRYPTION });

		// First point where a downloaded note has a readable body to record as the base
		if (plainItem.type_ === BaseModel.TYPE_NOTE) {
			await this.saveSyncBaseContent(Setting.value('sync.target'), plainItem.id, plainItem.body ?? '', plainItem.title ?? '');
		}

		return saved;
	}

	public static async unserialize(content: string) {
		const lines = content.split('\n');
		// eslint-disable-next-line @typescript-eslint/no-explicit-any -- output is built piece by piece into a BaseItemEntity subclass; each property goes through unserialize_format and is assigned dynamically
		let output: any = {};
		let body: string[] = [];

		for (let i = lines.length - 1; i >= 0; i--) {
			let line = lines[i];

			line = line.trim();

			// Props are separated from the body by a single blank line
			if (line === '') {
				body = lines.slice(0, i);
				break;
			}

			const p = line.indexOf(':');
			if (p < 0) throw new Error(`Invalid property format: ${line}: ${content}`);
			const key = line.substr(0, p).trim();
			const value = line.substr(p + 1).trim();
			output[key] = value;
		}

		if (!output.type_) throw new Error(`Missing required property: type_: ${content}`);
		output.type_ = Number(output.type_);

		if (body.length) {
			const title = body.splice(0, 2);
			output.title = title[0];
		}

		if (output.type_ === BaseModel.TYPE_NOTE) output.body = body.join('\n');

		const ItemClass = this.itemClass(output.type_);
		output = ItemClass.removeUnknownFields(output);

		// Joplin Server re-serialises a missing is_locked as an empty value. Drop it so that sync still sees it as not set.
		if (output.is_locked === '') delete output.is_locked;

		// Reject any field that could be used to escape the resource directory
		// when concatenated into a file path (resourceFullPath uses raw string
		// concat on id and file_extension). The id format is universally a 32
		// char hex string; the extension must not contain path separators.
		// Throws a malformedItem JoplinError so the sync loop can log+skip the
		// item rather than abort the whole batch.
		if ('id' in output && output.id !== '' && !/^[a-fA-F0-9]{32}$/.test(output.id)) {
			throw new JoplinError(`Invalid item ID format: ${JSON.stringify(output.id)}`, 'malformedItem');
		}
		if ('file_extension' in output && /[/\\]|\.\./.test(output.file_extension)) {
			throw new JoplinError(`Invalid file extension: ${JSON.stringify(output.file_extension)}`, 'malformedItem');
		}

		for (const n in output) {
			if (!output.hasOwnProperty(n)) continue;
			output[n] = await this.unserialize_format(output.type_, n, output[n]);
		}

		if (output.encryption_cipher_text && ItemClass.hasField('is_shared')) {
			// With E2EE, whether the item is published (is_shared=1) must come from the E2EE ciphertext.
			// Otherwise, the attacker controls is_shared on the item until the item is
			// decrypted successfully. (is_shared propagates from folders to sub-folders/notes.)
			output.is_shared = 0;
		}

		return output;
	}

	public static async unserializeAndValidate({ content, itemPath }: UnserializeAndValidateOptions) {
		const unserialized = await this.unserialize(content);

		const expectedId = this.pathToId(itemPath);
		if (expectedId !== unserialized.id) {
			throw new JoplinError(
				`Item at ${JSON.stringify(itemPath)} has invalid content. Expected ID ${JSON.stringify(expectedId)}, but was ${JSON.stringify(unserialized.id)}.`,
				ErrorCode.MalformedItem,
			);
		}

		return unserialized;
	}

	public static async encryptedItemsStats(): Promise<EncryptedItemsStats> {
		const classNames = this.encryptableItemClassNames();
		let encryptedCount = 0;
		let totalCount = 0;

		for (let i = 0; i < classNames.length; i++) {
			const ItemClass = this.getClass(classNames[i]);
			encryptedCount += await ItemClass.count({ where: 'encryption_applied = 1' });
			totalCount += await ItemClass.count();
		}

		return {
			encrypted: encryptedCount,
			total: totalCount,
		};
	}

	public static async encryptedItemsCount() {
		const classNames = this.encryptableItemClassNames();
		let output = 0;

		for (let i = 0; i < classNames.length; i++) {
			const className = classNames[i];
			const ItemClass = this.getClass(className);
			const count = await ItemClass.count({ where: 'encryption_applied = 1' });
			output += count;
		}

		return output;
	}

	public static async hasEncryptedItems() {
		const classNames = this.encryptableItemClassNames();

		for (let i = 0; i < classNames.length; i++) {
			const className = classNames[i];
			const ItemClass = this.getClass(className);

			const count = await ItemClass.count({ where: 'encryption_applied = 1' });
			if (count) return true;
		}

		return false;
	}

	public static async itemsThatNeedDecryption(exclusions: string[] = [], limit = 100): Promise<ItemsThatNeedDecryptionResult> {
		const classNames = this.encryptableItemClassNames();

		for (let i = 0; i < classNames.length; i++) {
			const className = classNames[i];
			const ItemClass = this.getClass(className);

			let whereSql = ['encryption_applied = 1'];

			if (className === 'Resource') {
				const blobDownloadedButEncryptedSql = 'encryption_blob_encrypted = 1 AND id IN (SELECT resource_id FROM resource_local_states WHERE fetch_status = 2))';
				whereSql = [`(encryption_applied = 1 OR (${blobDownloadedButEncryptedSql})`];
			}

			if (exclusions.length) {
				whereSql.push(`id NOT IN (${this.escapeIdsForSql(exclusions)})`);
			}

			const sql = sprintf(
				`
				SELECT *
				FROM %s
				WHERE %s
				LIMIT %d
				`,
				this.db().escapeField(ItemClass.tableName()),
				whereSql.join(' AND '),
				limit,
			);

			const items = await ItemClass.modelSelectAll(sql);

			if (i >= classNames.length - 1) {
				return { hasMore: items.length >= limit, items: items };
			} else {
				if (items.length) return { hasMore: true, items: items };
			}
		}

		throw new Error('Unreachable');
	}

	public static async itemHasBeenSynced(itemId: string): Promise<boolean> {
		const r = await this.db().selectOne('SELECT item_id FROM sync_items WHERE item_id = ?', [itemId]);
		return !!r;
	}

	public static async itemsThatNeedSync(syncTarget: number, limit = 100, cancelling: ()=> boolean = () => false): Promise<ItemsThatNeedSyncResult> {
		const cancelledResult = (): ItemsThatNeedSyncResult => ({ hasMore: false, items: [], neverSyncedItemIds: [] });
		if (cancelling()) return cancelledResult();

		// Although we keep the master keys in the database, we no longer sync them
		const classNames = this.syncItemClassNames().filter(n => n !== 'MasterKey');

		for (let i = 0; i < classNames.length; i++) {
			const className = classNames[i];
			const ItemClass = this.getClass(className);
			const fieldNames = ItemClass.fieldNames('items');

			// // NEVER SYNCED:
			// 'SELECT * FROM [ITEMS] WHERE id NOT INT (SELECT item_id FROM sync_items WHERE sync_target = ?)'

			// // CHANGED:
			// 'SELECT * FROM [ITEMS] items JOIN sync_items s ON s.item_id = items.id WHERE sync_target = ? AND'

			let extraWhere: string[]|string = [];
			if (className === 'Note') extraWhere.push('(is_conflict = 0 OR (conflict_original_id != \'\' AND share_id = \'\'))');
			if (className === 'Resource') extraWhere.push('encryption_blob_encrypted = 0');
			if (ItemClass.encryptionSupported()) extraWhere.push('encryption_applied = 0');

			extraWhere = extraWhere.length ? `AND ${extraWhere.join(' AND ')}` : '';

			// First get all the items that have never been synced under this sync target
			//
			// We order them by date descending so that latest modified notes go first.
			// In most case it doesn't make a big difference, but when re-syncing the whole
			// data set it does. In that case it means the recent notes, those that are likely
			// to be modified again, will be synced first, thus avoiding potential conflicts.

			const sql = sprintf(`
				SELECT %s
				FROM %s items
				WHERE id NOT IN (
					SELECT item_id FROM sync_items WHERE sync_target = %d
				)
				%s
				ORDER BY items.updated_time DESC
				LIMIT %d
			`,
			this.db().escapeFields(fieldNames),
			this.db().escapeField(ItemClass.tableName()),
			Number(syncTarget),
			extraWhere,
			limit,
			);

			const neverSyncedItem = await ItemClass.modelSelectAll(sql);
			if (cancelling()) return cancelledResult();

			// Secondly get the items that have been synced under this sync target but that have been changed since then

			const newLimit = limit - neverSyncedItem.length;

			let changedItems = [];

			if (newLimit > 0) {
				fieldNames.push('sync_time');
				fieldNames.push('remote_item_updated_time');

				const sql = sprintf(
					`
					SELECT %s FROM %s items
					JOIN sync_items s ON s.item_id = items.id
					WHERE sync_target = %d
					AND (s.sync_time < items.updated_time OR force_sync = 1)
					AND s.sync_disabled = 0
					%s
					ORDER BY items.updated_time DESC
					LIMIT %d
				`,
					this.db().escapeFields(fieldNames),
					this.db().escapeField(ItemClass.tableName()),
					Number(syncTarget),
					extraWhere,
					newLimit,
				);

				changedItems = await ItemClass.modelSelectAll(sql);
				if (cancelling()) return cancelledResult();
			}

			const neverSyncedItemIds = neverSyncedItem.map((it: BaseItemEntity) => it.id);
			const items = neverSyncedItem.concat(changedItems);

			if (i >= classNames.length - 1) {
				return { hasMore: items.length >= limit, items: items, neverSyncedItemIds };
			} else {
				if (items.length) return { hasMore: true, items: items, neverSyncedItemIds };
			}
		}

		throw new Error('Unreachable');
	}

	public static syncItemClassNames(): string[] {
		return BaseItem.syncItemDefinitions_.map((def: { className: string }) => {
			return def.className;
		});
	}

	public static encryptableItemClassNames() {
		const temp = this.syncItemClassNames();
		const output = [];
		for (let i = 0; i < temp.length; i++) {
			if (temp[i] === 'MasterKey') continue;
			output.push(temp[i]);
		}
		return output;
	}

	public static syncItemTypes(): ModelType[] {
		return BaseItem.syncItemDefinitions_.map((def: { type: ModelType }) => {
			return def.type;
		});
	}

	public static modelTypeToClassName(type: number) {
		for (let i = 0; i < BaseItem.syncItemDefinitions_.length; i++) {
			if (BaseItem.syncItemDefinitions_[i].type === type) return BaseItem.syncItemDefinitions_[i].className;
		}
		throw new Error(`Invalid type: ${type}`);
	}

	public static async syncDisabledItems(syncTargetId: number) {
		const rows = await this.db().selectAll(
			'SELECT item_type, item_id, item_location, sync_disabled_reason, sync_warning_ignored FROM sync_items WHERE sync_disabled = 1 AND sync_target = ?',
			[syncTargetId],
		);

		const output = [];
		for (let i = 0; i < rows.length; i++) {
			const row = rows[i];
			// Only load a subset of the item fields to avoid performance issues (e.g. item `body`s can be huge)
			const fieldNames = this.itemClass(row.item_type).fieldNames();
			const fields = ['id', 'title'].filter(field => fieldNames.includes(field));
			const item = await this.loadItem(row.item_type, row.item_id, { fields });
			if (row.item_location === BaseItem.SYNC_ITEM_LOCATION_LOCAL && !item) continue; // The referenced item no longer exist

			output.push({
				syncInfo: row,
				location: row.item_location,
				item: item,
				warning_ignored: row.sync_warning_ignored,
			});
		}
		return output;
	}

	public static async plaintextUploadHeldBackSyncItems(syncTargetId: number, itemIds: string[] = null): Promise<SyncItemEntity[]> {
		if (itemIds && !itemIds.length) return [];
		const idFilter = itemIds ? ` AND item_id IN (${this.escapeIdsForSql(itemIds)})` : '';
		return this.db().selectAll(
			`SELECT item_type, item_id, sync_time, sync_warning_ignored FROM sync_items WHERE sync_target = ? AND sync_disabled = 1 AND sync_disabled_reason = ?${idFilter}`,
			[syncTargetId, ErrorCode.PlaintextUploadNotConfirmed],
		);
	}

	public static async syncDisabledIdsAmong(syncTargetId: number, itemIds: string[]): Promise<string[]> {
		if (!itemIds.length) return [];
		const rows: { item_id: string }[] = await this.db().selectAll(
			`SELECT item_id FROM sync_items WHERE sync_target = ? AND sync_disabled = 1 AND item_id IN (${this.escapeIdsForSql(itemIds)})`,
			[syncTargetId],
		);
		return rows.map(row => row.item_id);
	}

	// The item is then created again on the sync target, and a basic delta no longer reports it as deleted. Keeps the
	// row, so that the item stays held back.
	public static async resetSyncTime(syncTargetId: number, itemId: string) {
		await this.db().exec('UPDATE sync_items SET sync_time = 0 WHERE sync_target = ? AND item_id = ?', [syncTargetId, itemId]);
	}

	// Unlike saveSyncEnabled, this keeps the row, so that sync_time is kept and the upload loop handles any remote change
	// since then as a conflict
	public static async releasePlaintextUploadHeldBackItems(syncTargetId: number, itemIds: string[]) {
		if (!itemIds.length) return;
		await this.db().exec(
			`UPDATE sync_items SET sync_disabled = 0, sync_disabled_reason = '' WHERE sync_target = ? AND sync_disabled_reason = ? AND item_id IN (${this.escapeIdsForSql(itemIds)})`,
			[syncTargetId, ErrorCode.PlaintextUploadNotConfirmed],
		);
	}

	public static async ignorePlaintextUploadHeldBackItems(syncTargetId: number, itemIds: string[]) {
		if (!itemIds.length) return;
		await this.db().exec(
			`UPDATE sync_items SET sync_warning_ignored = 1 WHERE sync_target = ? AND sync_disabled_reason = ? AND item_id IN (${this.escapeIdsForSql(itemIds)})`,
			[syncTargetId, ErrorCode.PlaintextUploadNotConfirmed],
		);
	}

	public static async syncDisabledItemsCount(syncTargetId: number, includeIgnored = false) {
		const whereQueries = ['sync_disabled = 1', 'sync_target = ?', 'sync_disabled_reason != ?'];
		const whereArgs = [syncTargetId, ErrorCode.PlaintextUploadNotConfirmed];
		if (!includeIgnored) {
			whereQueries.push('sync_warning_ignored = 0');
		}
		const r = await this.db().selectOne(`SELECT count(*) as total FROM sync_items WHERE ${whereQueries.join(' AND ')}`, whereArgs);
		return r ? r.total : 0;
	}

	public static async syncDisabledItemsCountIncludingIgnored(syncTargetId: number) {
		return this.syncDisabledItemsCount(syncTargetId, true);
	}

	// The row is re-created here, so the base version is carried over in SQL, otherwise the sync
	// steps would lose it on every run. A null `base` keeps the existing one, without a select.
	// eslint-disable-next-line @typescript-eslint/no-explicit-any -- item is an entity slice with id/type_ — tests pass loose objects with `id` as number
	public static updateSyncTimeQueries(syncTarget: number, item: any, syncTime: number, base: SyncItemBaseVersion = null, remoteItemUpdatedTime = 0, syncDisabled = false, syncDisabledReason = '', itemLocation: number = null) {
		const itemType = item.type_;
		const itemId = item.id;
		if (!itemType || !itemId || syncTime === undefined) throw new Error(sprintf('Invalid parameters in updateSyncTimeQueries(): %d, %s, %d', syncTarget, JSON.stringify(item), syncTime));

		if (itemLocation === null) itemLocation = BaseItem.SYNC_ITEM_LOCATION_LOCAL;

		const insertParams = [syncTarget, itemType, itemId, itemLocation, syncTime, remoteItemUpdatedTime, syncDisabled ? 1 : 0, `${syncDisabledReason}`];

		const baseSelect = base ? '?, ?, ?' : `
			COALESCE(existing.base_body, ''),
			COALESCE(existing.base_title, ''),
			COALESCE(existing.base_conflict_note_id, '')`;

		if (base) insertParams.push(base.base_body, base.base_title, base.base_conflict_note_id);

		return [
			{
				sql: `
					INSERT INTO sync_items (sync_target, item_type, item_id, item_location, sync_time, remote_item_updated_time, sync_disabled, sync_disabled_reason, base_body, base_title, base_conflict_note_id)
					SELECT ?, ?, ?, ?, ?, ?, ?, ?, ${baseSelect}
					FROM (SELECT 1) AS seed
					LEFT JOIN sync_items AS existing ON existing.id = (
						SELECT MAX(candidate.id) FROM sync_items AS candidate
						WHERE candidate.sync_target = ? AND candidate.item_type = ? AND candidate.item_id = ?
					)`,
				params: insertParams.concat([syncTarget, itemType, itemId]),
			},
			{
				sql: 'DELETE FROM sync_items WHERE sync_target = ? AND item_type = ? AND item_id = ? AND id != (SELECT MAX(id) FROM sync_items WHERE sync_target = ? AND item_type = ? AND item_id = ?)',
				params: [syncTarget, itemType, itemId, syncTarget, itemType, itemId],
			},
		];
	}

	// Records the note content a sync has just made common to both sides. It is the
	// ancestor the auto-merge and the conflict resolution work from. The link to any
	// earlier conflict note is dropped, since it no longer relates to this base.
	public static async saveSyncBaseContent(syncTarget: number, noteId: string, body: string, title: string) {
		const sql = 'UPDATE sync_items SET base_body = ?, base_title = ?, base_conflict_note_id = ? WHERE item_id = ? AND item_type = ? AND sync_target = ?';
		await this.db().exec(sql, [body, title, '', noteId, ModelType.Note, syncTarget]);
	}

	// eslint-disable-next-line @typescript-eslint/no-explicit-any -- See updateSyncTimeQueries; tests pass loose objects with `id` as number
	public static async saveSyncTime(syncTarget: number, item: any, syncTime: number, remoteItemUpdatedTime = 0, base: SyncItemBaseVersion = null) {
		const queries = this.updateSyncTimeQueries(syncTarget, item, syncTime, base, remoteItemUpdatedTime);
		return this.db().transactionExecBatch(queries);
	}

	public static async saveSyncDisabled(syncTargetId: number, item: { id?: string; type_?: number; sync_time?: number; remote_item_updated_time?: number }, syncDisabledReason: string, itemLocation: number = null) {
		const syncTime = 'sync_time' in item ? item.sync_time : 0;
		const remoteItemUpdatedTime = 'remote_item_updated_time' in item ? item.remote_item_updated_time : 0;
		const queries = this.updateSyncTimeQueries(syncTargetId, item, syncTime, null, remoteItemUpdatedTime, true, syncDisabledReason, itemLocation);
		return this.db().transactionExecBatch(queries);
	}

	public static async saveSyncEnabled(itemType: ModelType, itemId: string) {
		await this.db().exec('DELETE FROM sync_items WHERE item_type = ? AND item_id = ?', [itemType, itemId]);
	}

	public static async ignoreItemSyncWarning(syncTarget: number, item: { type_?: number; id?: string }) {
		checkObjectHasProperties(item, ['type_', 'id']);
		const itemType = item.type_;
		const itemId = item.id;
		const sql = 'UPDATE sync_items SET sync_warning_ignored = ? WHERE item_id = ? AND item_type = ? AND sync_target = ?';
		const params = [1, itemId, itemType, syncTarget];
		await this.db().exec(sql, params);
	}

	public static async unignoreItemSyncWarning(syncTarget: number, item: { type_?: number; id?: string }) {
		checkObjectHasProperties(item, ['type_', 'id']);
		await this.db().exec(
			'UPDATE sync_items SET sync_warning_ignored = 0 WHERE item_id = ? AND item_type = ? AND sync_target = ?',
			[item.id, item.type_, syncTarget],
		);
	}

	// When an item is deleted, its associated sync_items data is not immediately deleted for
	// performance reason. So this function is used to look for these remaining sync_items and
	// delete them.
	public static async deleteOrphanSyncItems() {
		const classNames = this.syncItemClassNames();

		const queries = [];
		for (let i = 0; i < classNames.length; i++) {
			const className = classNames[i];
			const ItemClass = this.getClass(className);

			const selectSql = `SELECT id FROM ${ItemClass.tableName()}`;

			queries.push(`DELETE FROM sync_items WHERE item_location = ${BaseItem.SYNC_ITEM_LOCATION_LOCAL} AND item_type = ${ItemClass.modelType()} AND item_id NOT IN (${selectSql})`);
		}

		await this.db().transactionExecBatch(queries);
	}

	public static displayTitle(item: { title?: string; encryption_applied?: number | boolean }) {
		if (!item) return '';
		if (item.encryption_applied) return `🔑 ${_('Encrypted')}`;
		return item.title ? item.title : _('Untitled');
	}

	public static async markAllNonEncryptedForSync() {
		const classNames = this.encryptableItemClassNames();

		for (let i = 0; i < classNames.length; i++) {
			const className = classNames[i];
			const ItemClass = this.getClass(className);

			const sql = sprintf(
				`
				SELECT id
				FROM %s
				WHERE encryption_applied = 0`,
				this.db().escapeField(ItemClass.tableName()),
			);

			const items = await ItemClass.modelSelectAll<{ id: string }>(sql);
			const ids = items.map(item => item.id);
			if (!ids.length) continue;

			await this.db().exec(`UPDATE sync_items SET force_sync = 1 WHERE item_id IN (${this.escapeIdsForSql(ids)})`);
		}
	}

	public static async updateShareStatus(item: BaseItemEntity, isShared: boolean) {
		if (!item.id || !item.type_) throw new Error('Item must have an ID and a type');
		if (!!item.is_shared === !!isShared) return false;
		const ItemClass = this.getClassByItemType(item.type_);

		// No auto-timestamp because sharing a note is not seen as an update
		await ItemClass.save({
			id: item.id,
			is_shared: isShared ? 1 : 0,
			updated_time: Date.now(),
		}, { autoTimestamp: false });

		// The timestamps have not been changed but still need the note to be synced
		// so we force-sync it.
		// await this.forceSync(item.id);

		return true;
	}

	public static async forceSync(itemId: string) {
		await this.db().exec('UPDATE sync_items SET force_sync = 1 WHERE item_id = ?', [itemId]);
	}

	public static async forceSyncAll() {
		await this.db().exec('UPDATE sync_items SET force_sync = 1');
	}

	private static getSharesExcludedFromReEncryption_() {
		if (!this.syncShareCache) return [];

		const readOnlyShareIds = this.syncShareCache.shareInvitations
			.filter(s => !s.can_write && s.status === ShareUserStatus.Accepted && !!s.share?.id)
			.map(s => s.share.id);
		const plaintextShareIds = this.syncShareCache.shares
			.filter(s => !s.master_key_id && !!s.id)
			.map(s => s.id);
		return unique([...readOnlyShareIds, ...plaintextShareIds]);
	}

	// Like forceSyncAll, but excludes readonly items and those that would be uploaded as plaintext
	public static async forceSyncAllForReEncryption() {
		const excludedShareIds = this.getSharesExcludedFromReEncryption_();
		const excludedSharePlaceholderSql = excludedShareIds
			.map(() => '?')
			.join(',');

		const inShares = `share_id IN (${excludedSharePlaceholderSql})`;
		await this.db().exec(`
			UPDATE sync_items
				SET force_sync = 1
				WHERE item_id NOT IN (
					-- Items in excluded shared folders
					SELECT id FROM notes WHERE ${inShares}
					UNION SELECT id FROM folders WHERE ${inShares}
					UNION SELECT id FROM resources WHERE ${inShares}
					-- Published items
					UNION SELECT id FROM notes WHERE is_shared = 1
					UNION SELECT id FROM folders WHERE is_shared = 1
					UNION SELECT id FROM resources WHERE is_shared = 1
				)
		`, [...excludedShareIds, ...excludedShareIds, ...excludedShareIds]);
	}

	// eslint-disable-next-line @typescript-eslint/no-explicit-any -- save() accepts any BaseItemEntity subclass plus disable-readonly options; subclasses override with stricter per-entity types
	public static async save(o: any, options: SaveOptions = null) {
		if (!options) options = {};

		if (options.userSideValidation === true) {
			if (o.encryption_applied) throw new Error(_('Encrypted items cannot be modified'));
		}

		const isNew = this.isNew(o, options);

		if (needsShareReadOnlyChecks(this.modelType(), options.changeSource, this.syncShareCache, options.disableReadOnlyCheck)) {
			if (!isNew) {
				const previousItem = await this.loadItemByTypeAndId(this.modelType(), o.id, { fields: ['id', 'share_id'] });
				checkIfItemCanBeChanged(this.modelType(), options.changeSource, previousItem, this.syncShareCache);
			}

			// If the item has a parent folder (a note or a sub-folder), check
			// that we're not adding the item to a read-only folder.
			if (o.parent_id) {
				await checkIfItemCanBeAddedToFolder(
					this.modelType(),
					this.getClass('Folder'),
					options.changeSource,
					BaseItem.syncShareCache,
					o.parent_id,
				);
			}
		}

		return super.save(o, options);
	}

	public static markdownTag(itemOrId: string | { id?: string; title?: string }) {
		const item: { id: string; title: string } = typeof itemOrId === 'object' ? { id: itemOrId.id, title: itemOrId.title ?? '' } : {
			id: itemOrId,
			title: '',
		};

		const output = [];
		output.push('[');
		output.push(markdownUtils.escapeTitleText(item.title));
		output.push(']');
		output.push(`(:/${item.id})`);
		return output.join('');
	}

	public static isMarkdownTag(md: string | null | undefined) {
		if (!md) return false;
		return !!md.match(/^\[.*?\]\(:\/[0-9a-zA-Z]{32}\)$/);
	}

	// When needing to set sync_time to the updated_time of the remote item (after an item is downloaded from remote), because this timestamp usually originates
	// from another device, we need to cap it at the local device time, to avoid sync issues if there is time drift. In all other cases use the remote updated_time,
	// as syncing an incoming change to a note can happen much later than the change was actually made, and if we use the device time in all cases, this can result
	// in conflicts not occurring when they should.
	// Please note: The remoteUpdatedTime must come from the updated_time within the server object, not the RemoteItem updated_time from the result of the delta api
	public static remoteItemSyncTime(remoteUpdatedTime: number) {
		const currentTime = Date.now();
		return remoteUpdatedTime > currentTime ? currentTime : remoteUpdatedTime;
	}

}
