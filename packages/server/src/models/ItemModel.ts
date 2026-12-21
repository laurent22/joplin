import BaseModel, { SaveOptions, LoadOptions, DeleteOptions as BaseDeleteOptions, ValidateOptions, AclAction } from './BaseModel';
import { ItemType, databaseSchema, Uuid, Item, ShareType, ShareUserStatus, Share, ChangeType, User, UserItem } from '../services/database/types';
import { defaultPagination, paginateDbQuery, PaginatedResults, Pagination } from './utils/pagination';
import { isJoplinItemName, isJoplinResourceBlobPath, linkedResourceIds, serializeJoplinItem, unserializeJoplinItem } from '../utils/joplinUtils';
import { ModelType } from '@joplin/lib/BaseModel';
import { ApiError, CustomErrorCode, ErrorConflict, ErrorForbidden, ErrorPayloadTooLarge, ErrorUnprocessableEntity, ErrorCode, ErrorBadRequest } from '../utils/errors';
import { Knex } from 'knex';
import { ChangePreviousItem } from './ChangeModel/ChangeModel';
import { unique } from '../utils/array';
import StorageDriverBase, { Context } from './items/storage/StorageDriverBase';
import { DbConnection, isUniqueConstraintError, returningSupported } from '../db';
import { Config, StorageDriverConfig, StorageDriverMode } from '../utils/types';
import { NewModelFactoryHandler } from './factory';
import loadStorageDriver from './items/storage/loadStorageDriver';
import { msleep } from '../utils/time';
import Logger, { LoggerWrapper } from '@joplin/utils/Logger';
import prettyBytes = require('pretty-bytes');

import * as mimeUtils from '@joplin/lib/mime-utils';

// Converts "root:/myfile.txt:" to "myfile.txt"
const extractNameRegex = /^root:\/(.*):$/;

const modelLogger = Logger.create('ItemModel');

const canBeShared = (name: string) => isJoplinItemName(name) || isJoplinResourceBlobPath(name);

export interface DeleteOptions extends BaseDeleteOptions {
	deleteChanges?: boolean;
	recordChanges?: boolean;
}

export interface ImportContentToStorageOptions {
	batchSize?: number;
	maxContentSize?: number;
	logger?: Logger | LoggerWrapper;
}

export interface DeleteDatabaseContentOptions {
	batchSize?: number;
	logger?: Logger | LoggerWrapper;
	maxProcessedItems?: number;
}

export interface ProcessOrphanedItemsOptions {
	batchSize?: number;
}

export interface SaveFromRawContentItem {
	name: string;
	body: Buffer;
}

export interface SaveFromRawContentResultItem {
	item: Item;
	error: (Error & { httpCode?: number; code?: string }) | { httpCode?: number; code?: string; message?: string; stack?: string } | null;
}

export type SaveFromRawContentResult = Record<string, SaveFromRawContentResultItem>;

export type PaginatedItems = PaginatedResults<Item>;

export interface SharedRootInfo {
	item: Item;
	share: Share;
}

export interface ItemSaveOption extends SaveOptions {
	shareId?: Uuid;
}

export interface ItemLoadOptions extends LoadOptions {
	withContent?: boolean;
}

export default class ItemModel extends BaseModel<Item> {

	private updatingTotalSizes_ = false;
	private storageDriverConfig_: StorageDriverConfig;
	private storageDriverConfigFallback_: StorageDriverConfig;

	private static storageDrivers_: Map<StorageDriverConfig, StorageDriverBase> = new Map();

	public constructor(db: DbConnection, dbSlave: DbConnection, modelFactory: NewModelFactoryHandler, config: Config) {
		super(db, dbSlave, modelFactory, config);

		this.storageDriverConfig_ = config.storageDriver;
		this.storageDriverConfigFallback_ = config.storageDriverFallback;
	}

	protected get tableName(): string {
		return 'items';
	}

	protected get itemType(): ItemType {
		return ItemType.Item;
	}

	protected get hasParentId(): boolean {
		return false;
	}

	protected get defaultFields(): string[] {
		return Object.keys(databaseSchema[this.tableName]).filter(f => f !== 'content');
	}

	private async loadStorageDriver(config: StorageDriverConfig): Promise<StorageDriverBase> {
		let driver = ItemModel.storageDrivers_.get(config);

		if (!driver) {
			driver = await loadStorageDriver(config, this.db, this.dbSlave);
			ItemModel.storageDrivers_.set(config, driver);
		}

		return driver;
	}

	public async storageDriver(): Promise<StorageDriverBase> {
		return this.loadStorageDriver(this.storageDriverConfig_);
	}

	public async storageDriverFallback(): Promise<StorageDriverBase> {
		if (!this.storageDriverConfigFallback_) return null;
		return this.loadStorageDriver(this.storageDriverConfigFallback_);
	}

	public async checkIfAllowed(user: User, action: AclAction, resource: Item = null): Promise<void> {
		if ([AclAction.Create, AclAction.Update, AclAction.Delete].includes(action) && resource.jop_share_id) {
			const share = await this.models().share().load(resource.jop_share_id, { fields: ['id', 'owner_id'] });

			if (!share) {
				// Expected after a folder is unshared, while clients still have items with the old share ID.
				// See https://github.com/laurent22/joplin/issues/14107.
				if (resource.owner_id !== user.id) {
					modelLogger.info(`Cannot find the share associated with this item. Action: ${action}. User: ${user.id}. Item: ${resource.id}. Share: ${resource.jop_share_id}`);
				}
			} else {
				if (share.owner_id !== user.id) {
					const shareUser = await this.models().shareUser().byShareAndUserId(share.id, user.id);
					if (!shareUser || shareUser.status !== ShareUserStatus.Accepted) throw new ErrorForbidden('user has no access to this share');
				}
			}
		}
	}

	// A recipient uploading a stale copy of a share's root folder (e.g. from a previous sync target), moving it to another
	// share, or moving it inside another folder (which makes the owner's client unshare it) would otherwise take it away
	// from the owner. `IsReadOnly` makes the client revert to the server version.
	private async checkCanChangeShareRootFolder(user: User, itemId: Uuid, previousShareId: Uuid) {
		if (!previousShareId) return;
		const share = await this.models().share().load(previousShareId, { fields: ['owner_id', 'item_id'] });
		if (!share || share.item_id !== itemId || share.owner_id === user.id) return;
		throw new ErrorForbidden('Only the share owner can move or unshare its root folder', { code: ErrorCode.IsReadOnly });
	}

	public fromApiInput(item: Item): Item {
		const output: Item = {};

		if ('id' in item) item.id = output.id;
		if ('name' in item) item.name = output.name;
		if ('mime_type' in item) item.mime_type = output.mime_type;

		return output;
	}

	protected async objectToApiOutput(object: Item): Promise<Item> {
		const output: Item = {};
		const propNames = ['id', 'name', 'updated_time', 'created_time'];
		for (const k of Object.keys(object)) {
			if (propNames.includes(k)) (output as Record<string, unknown>)[k] = (object as Record<string, unknown>)[k];
		}
		return output;
	}

	public async userHasItem(userId: Uuid, itemId: Uuid): Promise<boolean> {
		const r = await this
			.db('user_items')
			.select('user_items.id')
			.where('user_items.user_id', '=', userId)
			.where('user_items.item_id', '=', itemId)
			.first();
		return !!r;
	}

	// Remove first and last colon from a path element
	public pathToName(path: string): string {
		if (path === 'root') return '';
		return path.replace(extractNameRegex, '$1');
	}

	public byShareIdQuery(shareId: Uuid, options: ItemLoadOptions = {}): Knex.QueryBuilder {
		return this
			.db('items')
			.select(this.selectFields(options, null, 'items'))
			.where('jop_share_id', '=', shareId);
	}

	public async byShareId(shareId: Uuid, options: ItemLoadOptions = {}): Promise<Item[]> {
		const query = this.byShareIdQuery(shareId, options);
		return await query;
	}

	public async sameNameItemsByShareId(shareId: Uuid): Promise<Item[]> {
		return this
			.byShareIdQuery(shareId, { fields: ['id', 'name', 'owner_id', 'jop_id', 'jop_type', 'jop_updated_time', 'updated_time'] })
			.whereIn('name', this.byShareIdQuery(shareId, { fields: ['name'] }).groupBy('name').havingRaw('count(*) > 1'));
	}

	private async storageDriverWrite(itemId: Uuid, content: Buffer, context: Context) {
		const storageDriver = await this.storageDriver();
		const storageDriverFallback = await this.storageDriverFallback();

		await storageDriver.write(itemId, content, context);

		if (storageDriverFallback) {
			if (storageDriverFallback.mode === StorageDriverMode.ReadAndWrite) {
				await storageDriverFallback.write(itemId, content, context);
			} else if (storageDriverFallback.mode === StorageDriverMode.ReadAndClear) {
				await storageDriverFallback.write(itemId, Buffer.from(''), context);
			} else {
				throw new Error(`Unsupported fallback mode: ${storageDriverFallback.mode}`);
			}
		}
	}

	private async storageDriverRead(itemId: Uuid, itemSize: number, context: Context) {
		if (itemSize > this.itemSizeHardLimit) {
			throw new ErrorPayloadTooLarge(`Downloading items larger than ${prettyBytes(this.itemSizeHardLimit)} is currently disabled`);
		}

		const storageDriver = await this.storageDriver();
		const storageDriverFallback = await this.storageDriverFallback();

		if (!storageDriverFallback) {
			return storageDriver.read(itemId, context);
		} else {
			if (await storageDriver.exists(itemId, context)) {
				return storageDriver.read(itemId, context);
			} else {
				if (!storageDriverFallback) throw new Error(`Content does not exist but fallback content driver is not defined: ${itemId}`);
				return storageDriverFallback.read(itemId, context);
			}
		}
	}

	public async loadByJopIds(userId: Uuid | Uuid[], jopIds: string[], options: ItemLoadOptions = {}): Promise<Item[]> {
		if (!jopIds.length) return [];

		const userIds = Array.isArray(userId) ? userId : [userId];
		if (!userIds.length) return [];

		const rows: Item[] = await this
			.db('user_items')
			.leftJoin('items', 'items.id', 'user_items.item_id')
			.distinct(this.selectFields(options, null, 'items', ['items.id', 'items.content_size']))
			.whereIn('user_items.user_id', userIds)
			.whereIn('jop_id', jopIds);

		if (options.withContent) {
			for (const row of rows) {
				row.content = await this.storageDriverRead(row.id, row.content_size, { models: this.models() });
			}
		}

		return rows;
	}

	public async loadByJopId(userId: Uuid, jopId: string, options: ItemLoadOptions = {}): Promise<Item> {
		const items = await this.loadByJopIds(userId, [jopId], options);
		return this.mostRecentlyUpdated(items);
	}

	// A user can have access to several items with the same name, for example when two accounts had the same data before
	// one shared it with the other. Picking the most recently updated one makes reads return the copy last written to.
	private async mostRecentlyUpdated<T extends Item>(items: T[]) {
		if (items.length <= 1) return items.length ? items[0] : null;
		const latest = await this.db(this.tableName).select('id').whereIn('id', items.map(i => i.id)).orderBy('updated_time', 'desc').orderBy('id', 'asc').first();
		return items.find(i => i.id === latest.id);
	}

	public async loadByJopParentId(userId: Uuid | Uuid[], parentId: string, options: ItemLoadOptions = {}): Promise<Item[]> {
		const userIds = Array.isArray(userId) ? userId : [userId];
		if (!userIds.length) return [];

		const rows: Item[] = await this
			.db('user_items')
			.leftJoin('items', 'items.id', 'user_items.item_id')
			.distinct(this.selectFields(options, null, 'items', ['items.content_size']))
			.whereIn('user_items.user_id', userIds)
			.where('items.jop_parent_id', '=', parentId);

		if (options.withContent) {
			for (const row of rows) {
				row.content = await this.storageDriverRead(row.id, row.content_size, { models: this.models() });
			}
		}

		return rows;
	}

	public async loadByNames(userId: Uuid | Uuid[], names: string[], options: ItemLoadOptions = {}): Promise<Item[]> {
		if (!names.length) return [];

		const userIds = Array.isArray(userId) ? userId : [userId];

		const query = (queryNames: string[]) => this
			.db('user_items')
			.leftJoin('items', 'items.id', 'user_items.item_id')
			.distinct(this.selectFields(options, null, 'items', ['items.id', 'items.content_size']))
			.whereIn('user_items.user_id', userIds)
			.whereIn('name', queryNames);

		const shareableNames = names.filter(canBeShared);
		const ownedNames = names.filter(name => !canBeShared(name));

		const rows: Item[] = [];
		if (shareableNames.length) rows.push(...await query(shareableNames));
		// Every user has an "info.json", so filtering on such names makes Postgres check every item the user can access.
		// These items cannot be shared, so filtering on the owner lets it use the (name, owner_id) index instead.
		if (ownedNames.length) rows.push(...await query(ownedNames).whereIn('items.owner_id', userIds));

		if (options.withContent) {
			for (const row of rows) {
				row.content = await this.storageDriverRead(row.id, row.content_size, { models: this.models() });
			}
		}

		return rows;
	}

	public async loadByName(userId: Uuid, name: string, options: ItemLoadOptions = {}): Promise<Item> {
		const items = await this.loadByNames(userId, [name], options);
		return this.mostRecentlyUpdated(items);
	}

	public async loadWithContent(id: Uuid, options: ItemLoadOptions = {}): Promise<Item> {
		const output = await this.loadWithContentMulti([id], options);
		return output.length ? output[0] : null;
	}

	public async loadWithContentMulti(ids: Uuid[], options: ItemLoadOptions = {}): Promise<Item[]> {
		const fields = this.selectFields(options, ['*'], 'items', ['items.content_size']);
		const contentIndex = fields.findIndex(f => f === 'items.content');
		if (contentIndex >= 0) {
			fields.splice(contentIndex, 1);
		}

		const items: Item[] = await this
			.db('user_items')
			.leftJoin('items', 'items.id', 'user_items.item_id')
			.distinct(fields)
			.whereIn('items.id', ids);

		const promises: Promise<Buffer>[] = [];
		const itemIndexToId: Record<number, string> = {};

		for (let i = 0; i < items.length; i++) {
			const item = items[i];
			itemIndexToId[i] = item.id;
			promises.push(this.storageDriverRead(item.id, item.content_size, { models: this.models() }));
		}

		await Promise.all(promises);

		const output: Item[] = [];

		for (let i = 0; i < promises.length; i++) {
			const promise = promises[i];
			const item = items.find(it => it.id === itemIndexToId[i]);
			output.push({
				...item,
				content: await promise,
			});
		}

		return output;
	}

	public async loadAsSerializedJoplinItem(id: Uuid): Promise<string> {
		return serializeJoplinItem(await this.loadAsJoplinItem(id));
	}

	public async serializedContent(item: Item | Uuid): Promise<Buffer> {
		item = typeof item === 'string' ? await this.loadWithContent(item) : item;

		if (item.jop_type > 0) {
			return Buffer.from(await serializeJoplinItem(this.itemToJoplinItem(item)));
		} else {
			return item.content;
		}
	}

	private async atomicMoveContent(item: Item, toDriver: StorageDriverBase, drivers: Record<number, StorageDriverBase>, logger: Logger | LoggerWrapper) {
		for (let i = 0; i < 10; i++) {
			let fromDriver: StorageDriverBase = drivers[item.content_storage_id];

			if (!fromDriver) {
				fromDriver = await loadStorageDriver(item.content_storage_id, this.db, this.dbSlave);
				drivers[item.content_storage_id] = fromDriver;
			}

			let content = null;

			try {
				content = await fromDriver.read(item.id, { models: this.models() });
			} catch (error) {
				if (error.code === CustomErrorCode.NotFound) {
					logger.info(`Could not process item, because content was deleted: ${item.id}`);
					return;
				}
				throw error;
			}

			await toDriver.write(item.id, content, { models: this.models() });

			const updatedRows = await this
				.db(this.tableName)
				.where('id', '=', item.id)
				.where('updated_time', '=', item.updated_time) // Check that the row hasn't changed while we were transferring the content
				.update({ content_storage_id: toDriver.storageId }, returningSupported(this.db) ? ['id'] : undefined);

			// The item has been updated so we can return. Note that if the
			// database does not support RETURNING statement (like SQLite) we
			// have no way to check so we assume it's been done.
			if (!returningSupported(this.db) || updatedRows.length) return;

			// If the row hasn't been updated, check that the item still exists
			// (that it didn't get deleted while we were uploading the content).
			const reloadedItem = await this.load(item.id, { fields: ['id'] });
			if (!reloadedItem) {
				// Item was deleted so we remove the content we've just
				// uploaded.
				logger.info(`Could not process item, because it was deleted: ${item.id}`);
				await toDriver.delete(item.id, { models: this.models() });
				return;
			}

			await msleep(1000 + 1000 * i);
		}

		throw new Error(`Could not atomically update content for item: ${JSON.stringify(item)}`);
	}

	// Loop through the items in the database and import their content to the
	// target storage. Only items not already in that storage will be processed.
	public async importContentToStorage(toStorageConfig: StorageDriverConfig | StorageDriverBase, options: ImportContentToStorageOptions = null) {
		options = {
			batchSize: 1000,
			maxContentSize: 200000000,
			logger: new Logger(),
			...options,
		};

		const toStorageDriver = toStorageConfig instanceof StorageDriverBase ? toStorageConfig : await this.loadStorageDriver(toStorageConfig);
		const fromDrivers: Record<number, StorageDriverBase> = {};

		const itemCount = (await this.db(this.tableName)
			.count('id', { as: 'total' })
			.where('content_storage_id', '!=', toStorageDriver.storageId)
			.first())['total'];

		const skippedItemIds: Uuid[] = [];

		let totalDone = 0;

		while (true) {
			const query = this
				.db(this.tableName)
				.select(['id', 'content_storage_id', 'content_size', 'updated_time'])
				.where('content_storage_id', '!=', toStorageDriver.storageId);

			if (skippedItemIds.length) void query.whereNotIn('id', skippedItemIds);

			void query.limit(options.batchSize);

			const items: Item[] = await query;

			options.logger.info(`Processing items ${totalDone} / ${itemCount}`);

			if (!items.length) {
				options.logger.info(`All items have been processed. Total: ${totalDone}`);
				options.logger.info(`Skipped items: ${skippedItemIds.join(', ')}`);
				return;
			}

			for (const item of items) {
				if (item.content_size > options.maxContentSize) {
					options.logger.warn(`Skipped item "${item.id}" (Size: ${prettyBytes(item.content_size)}) because it is over the size limit (${prettyBytes(options.maxContentSize)})`);
					skippedItemIds.push(item.id);
					continue;
				}

				try {
					await this.atomicMoveContent(item, toStorageDriver, fromDrivers, options.logger);
				} catch (error) {
					options.logger.error(error);
				}
			}

			totalDone += items.length;
		}
	}

	public async deleteDatabaseContentColumn(options: DeleteDatabaseContentOptions = null) {
		if (!returningSupported(this.db)) throw new Error('Not supported by this database driver');

		options = {
			batchSize: 1000,
			logger: new Logger(),
			maxProcessedItems: 0,
			...options,
		};

		// const itemCount = (await this.db(this.tableName)
		// 	.count('id', { as: 'total' })
		// 	.where('content', '!=', Buffer.from(''))
		// 	.first())['total'];

		let totalDone = 0;

		// UPDATE items SET content = '\x' WHERE id IN (SELECT id FROM items WHERE content != '\x' LIMIT 5000);

		while (true) {
			options.logger.info(`Processing items ${totalDone}`);

			const updatedRows = await this
				.db(this.tableName)
				.update({ content: Buffer.from('') }, ['id'])
				.whereIn('id', this.db(this.tableName)
					.select(['id'])
					.where('content', '!=', Buffer.from(''))
					.limit(options.batchSize),
				);

			totalDone += updatedRows.length;

			if (!updatedRows.length) {
				options.logger.info(`All items have been processed. Total: ${totalDone}`);
				return;
			}

			if (options.maxProcessedItems && totalDone + options.batchSize > options.maxProcessedItems) {
				options.logger.info(`Processed ${totalDone} items out of requested ${options.maxProcessedItems}`);
				return;
			}

			await msleep(1000);
		}
	}

	public async dbContent(itemId: Uuid): Promise<Buffer> {
		const row: Item = await this.db(this.tableName).select(['content']).where('id', itemId).first();
		return row.content;
	}

	public async sharedFolderChildrenItems(shareUserIds: Uuid[], folderId: string, includeResources = true): Promise<Item[]> {
		if (!shareUserIds.length) throw new Error('User IDs must be specified');

		let output: Item[] = [];

		const folderAndNotes: Item[] = await this
			.db('user_items')
			.leftJoin('items', 'items.id', 'user_items.item_id')
			.distinct('items.id', 'items.jop_id', 'items.jop_type')
			.where('items.jop_parent_id', '=', folderId)
			.whereIn('user_items.user_id', shareUserIds)
			.whereIn('jop_type', [ModelType.Folder, ModelType.Note]);

		for (const item of folderAndNotes) {
			output.push(item);

			if (item.jop_type === ModelType.Folder) {
				const children = await this.sharedFolderChildrenItems(shareUserIds, item.jop_id, false);
				output = output.concat(children);
			}
		}

		if (includeResources) {
			const noteItemIds = output.filter(i => i.jop_type === ModelType.Note).map(i => i.id);

			const itemResourceIds = await this.models().itemResource().byItemIds(noteItemIds);

			for (const itemId in itemResourceIds) {
				// TODO: should be resources with that path, that belong to any of the share users
				const resourceItems = await this.models().item().loadByJopIds(shareUserIds, itemResourceIds[itemId]);

				for (const resourceItem of resourceItems) {
					output.push({
						id: resourceItem.id,
						jop_id: resourceItem.jop_id,
						jop_type: ModelType.Resource,
					});
				}
			}

			let allResourceIds: string[] = [];
			for (const itemId in itemResourceIds) {
				allResourceIds = allResourceIds.concat(itemResourceIds[itemId]);
			}
			// TODO: should be resources with that path, that belong to any of the share users
			const blobItems = await this.models().itemResource().blobItemsByResourceIds(shareUserIds, allResourceIds);
			for (const blobItem of blobItems) {
				output.push({
					id: blobItem.id,
					name: blobItem.name,
				});
			}
		}

		return output;
	}

	// eslint-disable-next-line @typescript-eslint/no-explicit-any -- Returns either a NoteEntity / FolderEntity / ResourceEntity / TagEntity etc. depending on jop_type; callers consume specific properties without narrowing
	public itemToJoplinItem(itemRow: Item): any {
		if (itemRow.jop_type <= 0) throw new Error(`Not a Joplin item: ${itemRow.id}`);
		if (!itemRow.content) throw new Error('Item content is missing');
		const item = JSON.parse(itemRow.content.toString());

		item.id = itemRow.jop_id;
		item.parent_id = itemRow.jop_parent_id;
		item.share_id = itemRow.jop_share_id;
		item.type_ = itemRow.jop_type;
		item.encryption_applied = itemRow.jop_encryption_applied;
		item.updated_time = itemRow.jop_updated_time;

		// Old notes and folders have no deleted_time in their content, so
		// default it to 0 here
		if ((item.type_ === ModelType.Note || item.type_ === ModelType.Folder) && item.deleted_time === undefined) {
			item.deleted_time = 0;
		}

		return item;
	}

	public async loadAsJoplinItem<T>(id: Uuid): Promise<T> {
		const raw = await this.loadWithContent(id);
		return this.itemToJoplinItem(raw) as T;
	}

	public async saveFromRawContent(user: User, rawContentItemOrItems: SaveFromRawContentItem[] | SaveFromRawContentItem, options: ItemSaveOption = null): Promise<SaveFromRawContentResult> {
		options = options || {};

		const rawContentItems = !Array.isArray(rawContentItemOrItems) ? [rawContentItemOrItems] : rawContentItemOrItems;

		// In this function, first we process the input items, which may be
		// serialized Joplin items or actual buffers (for resources) and convert
		// them to database items. Once it's done those db items are saved in
		// batch at the end.

		interface ItemToProcess {
			item: Item;
			error: Error;
			resourceIds?: string[];
			isNote?: boolean;
			// eslint-disable-next-line @typescript-eslint/no-explicit-any -- Heterogeneous Joplin entity types (Note/Folder/Resource/Tag) — see itemToJoplinItem
			joplinItem?: any;
		}

		interface ExistingItem {
			id: Uuid;
			name: string;
			owner_id: string;
			jop_share_id: string;
			jop_type: ModelType;
			jop_parent_id: string;
		}

		return this.withTransaction(async () => {
			const existingItems = await this.loadByNames(user.id, rawContentItems.map(i => i.name), { fields: ['id', 'name', 'owner_id', 'jop_share_id', 'jop_type', 'jop_parent_id'] }) as ExistingItem[];
			const itemsToProcess: Record<string, ItemToProcess> = {};

			for (const rawItem of rawContentItems) {
				try {
					const isJoplinItem = isJoplinItemName(rawItem.name);
					let isNote = false;

					const item: Item = {
						name: rawItem.name,
					};

					// eslint-disable-next-line @typescript-eslint/no-explicit-any -- See itemToJoplinItem - heterogeneous entity type
					let joplinItem: any = null;

					let resourceIds: string[] = [];

					if (isJoplinItem) {
						joplinItem = await unserializeJoplinItem(rawItem.body.toString());

						// Null bytes break Joplin's serialised item format and can cause
						// silent truncation in some HTTP clients (notably React Native on
						// iOS), making the item unreadable on those devices.
						const nul = String.fromCharCode(0);
						for (const k of Object.keys(joplinItem)) {
							if (typeof joplinItem[k] === 'string' && joplinItem[k].includes(nul)) {
								throw new ErrorUnprocessableEntity(`Item ${rawItem.name} cannot be saved because its ${k} contains a null byte`);
							}
						}

						// Clients save a downloaded item under the id in its content, so an item whose content
						// id differs from its name would overwrite another item on other share participants' devices
						if (rawItem.name !== `${joplinItem.id}.md`) throw new ErrorUnprocessableEntity(`Item ${rawItem.name} cannot be saved because its id does not match its name: ${joplinItem.id}`);

						isNote = joplinItem.type_ === ModelType.Note;
						resourceIds = isNote ? linkedResourceIds(joplinItem.body) : [];

						item.jop_id = joplinItem.id;
						item.jop_parent_id = joplinItem.parent_id || '';
						item.jop_type = joplinItem.type_;
						item.jop_encryption_applied = joplinItem.encryption_applied || 0;
						item.jop_share_id = joplinItem.share_id || '';
						item.jop_updated_time = joplinItem.updated_time;

						const joplinItemToSave = { ...joplinItem };

						delete joplinItemToSave.id;
						delete joplinItemToSave.parent_id;
						delete joplinItemToSave.share_id;
						delete joplinItemToSave.type_;
						delete joplinItemToSave.encryption_applied;
						delete joplinItemToSave.updated_time;

						item.content = Buffer.from(JSON.stringify(joplinItemToSave));
					} else {
						item.content = rawItem.body;
					}

					if (options.shareId) {
						// Shared items are propagated to every participant, so a shared info.json (or other file) would
						// shadow the participant's own copy. Joplin items carry their share_id in their content instead.
						if (!isJoplinResourceBlobPath(rawItem.name)) throw new ErrorUnprocessableEntity(`Only resource blobs can be associated with a share via share_id: ${rawItem.name}`);
						item.jop_share_id = options.shareId;
					}

					// If the user has several items with this name (see mostRecentlyUpdated()), update the one already in
					// the target share, so that the other copy is not moved into or out of that share.
					const sameNameItems = existingItems.filter(i => i.name === rawItem.name);
					const sameShareItems = sameNameItems.filter(i => (i.jop_share_id || '') === (item.jop_share_id || ''));
					const existingItem = await this.mostRecentlyUpdated(sameShareItems.length ? sameShareItems : sameNameItems);

					// Check if the user is allowed to modify the item - in
					// particular it would be disabled if the user has only
					// read-only access to a share.
					//
					// Normally only one such check is needed to know if the
					// item can be updated... except if share_id is changed, in
					// which case we need to check again with the new share_id
					// (see below)
					let previousShareId = '';
					if (existingItem) {
						await this.checkIfAllowed(user, AclAction.Update, existingItem);
						previousShareId = existingItem.jop_share_id;
						if (isJoplinItem && existingItem.jop_type && existingItem.jop_type !== joplinItem.type_) throw new ErrorUnprocessableEntity(`Item ${rawItem.name} cannot change its type`);
						item.id = existingItem.id;
					}

					// Check if the user is allowed to create an item here - in
					// particular it would be disabled if the user has only
					// read-only access to a share.

					const itemToCheck = { ...item };
					if (!isJoplinItem) {
						// The checked item must have these properties,
						// otherwise isRootSharedFolder() will fail. If it's not
						// a Joplin item, it means it's a regular file, such as
						// info.json or the content of a resource, so we set the
						// type to `ModelType.Resource`, which is not strictly
						// correct but will make it work with the
						// isRootSharedFolder() check.
						if (!itemToCheck.jop_parent_id) itemToCheck.jop_parent_id = '';
						if (!itemToCheck.jop_type) itemToCheck.jop_type = ModelType.Resource;
					}

					if (!existingItem) {
						await this.checkIfAllowed(user, AclAction.Create, itemToCheck);
					} else {
						const newShareId = item.jop_share_id || '';
						const parentChanged = isJoplinItem && (item.jop_parent_id || '') !== (existingItem.jop_parent_id || '');
						if (previousShareId !== newShareId) await this.checkIfAllowed(user, AclAction.Update, itemToCheck);
						// Share roots are folders, which saves a share lookup for every note that is moved
						const isFolder = existingItem.jop_type === ModelType.Folder;
						if (isFolder && (previousShareId !== newShareId || parentChanged)) await this.checkCanChangeShareRootFolder(user, existingItem.id, previousShareId);
					}

					await this.models().user().checkMaxItemSizeLimit(user, rawItem.body, item, joplinItem);

					itemsToProcess[rawItem.name] = {
						item: item,
						error: null,
						resourceIds,
						isNote,
						joplinItem,
					};
				} catch (error) {
					itemsToProcess[rawItem.name] = {
						item: null,
						error: error,
					};
				}
			}

			const output: SaveFromRawContentResult = {};

			for (const name of Object.keys(itemsToProcess)) {
				const o = itemsToProcess[name];

				if (o.error) {
					output[name] = {
						item: null,
						error: o.error,
					};
					continue;
				}

				const itemToSave = { ...o.item };

				const content = itemToSave.content;
				delete itemToSave.content;

				itemToSave.content_storage_id = (await this.storageDriver()).storageId;

				itemToSave.content_size = content ? content.byteLength : 0;

				// Here we save the item row and content, and we want to
				// make sure that either both are saved or none of them.
				// The savepoint wraps the entire operation so that any
				// error (including unique constraint violations) is
				// rolled back cleanly without aborting the outer
				// transaction.

				// TODO: When an item is uploaded multiple times
				// simultaneously there could be a race condition, where the
				// content would not match the db row (for example, the
				// content_size would differ).
				//
				// Possible solutions:
				//
				// - Row-level lock on items.id, and release once the
				//   content is saved.
				// - Or external lock - eg. Redis.

				const savePoint = await this.setSavePoint();

				try {
					const savedItem = await this.saveForUser(user.id, itemToSave);
					await this.storageDriverWrite(savedItem.id, content, { models: this.models() });

					if (o.isNote) {
						await this.models().itemResource().deleteByItemId(savedItem.id);
						await this.models().itemResource().addResourceIds(savedItem.id, o.resourceIds);
					}

					await this.releaseSavePoint(savePoint);

					output[name] = {
						item: savedItem,
						error: null,
					};
				} catch (error) {
					await this.rollbackSavePoint(savePoint);
					output[name] = {
						item: null,
						error: error,
					};
				}
			}

			return output;
		}, 'ItemModel::saveFromRawContent');
	}

	protected async validate(item: Item, options: ValidateOptions = {}): Promise<Item> {
		if (options.isNew) {
			if (!item.name) throw new ErrorUnprocessableEntity('name cannot be empty');
		} else {
			if ('name' in item && !item.name) throw new ErrorUnprocessableEntity('name cannot be empty');
		}

		if (item.jop_share_id) {
			if (!(await this.models().share().exists(item.jop_share_id))) throw new ErrorUnprocessableEntity(`share not found: ${item.jop_share_id}`);
		}

		return super.validate(item, options);
	}


	private childrenQuery(userId: Uuid, pathQuery = '', count = false, options: ItemLoadOptions = {}): Knex.QueryBuilder {
		const query = this
			.db('user_items')
			.innerJoin('items', 'user_items.item_id', 'items.id')
			.where('user_items.user_id', '=', userId);

		if (count) {
			void query.countDistinct('items.id', { as: 'total' });
		} else {
			void query.select(this.selectFields(options, ['id', 'name', 'updated_time'], 'items'));
		}

		if (pathQuery) {
			// We support /* as a prefix only. Anywhere else would have
			// performance issue or requires a revert index.
			const sqlLike = pathQuery.replace(/\/\*$/g, '/%');
			void query.where('name', 'like', sqlLike);
		}

		return query;
	}

	public itemUrl(): string {
		return `${this.baseUrl}/items`;
	}

	public itemContentUrl(itemId: Uuid): string {
		return `${this.baseUrl}/items/${itemId}/content`;
	}

	public async children(userId: Uuid, pathQuery = '', pagination: Pagination = null, options: ItemLoadOptions = {}): Promise<PaginatedItems> {
		pagination = pagination || defaultPagination();
		const query = this.childrenQuery(userId, pathQuery, false, options);
		return paginateDbQuery(query, pagination, 'items');
	}

	public async childrenCount(userId: Uuid, pathQuery = ''): Promise<number> {
		const query = this.childrenQuery(userId, pathQuery, true);
		const r = await query.first();
		return r ? r.total : 0;
	}

	private async joplinItemPath(jopId: string): Promise<Item[]> {
		// Use Recursive Common Table Expression to find path to given item
		// https://www.sqlite.org/lang_with.html#recursivecte

		// with recursive paths(id, jop_id, jop_parent_id) as (
		//     select id, jop_id, jop_parent_id from items where jop_id = '000000000000000000000000000000F1'
		//     union
		//     select items.id, items.jop_id, items.jop_parent_id
		//     from items join paths where items.jop_id = paths.jop_parent_id
		// )
		// select id, jop_id, jop_parent_id from paths;

		return this.db.withRecursive('paths', (qb: Knex.QueryBuilder) => {
			void qb.select('id', 'jop_id', 'jop_parent_id')
				.from('items')
				.where('jop_id', '=', jopId)
				.whereIn('jop_type', [ModelType.Note, ModelType.Folder])

				.union((qb: Knex.QueryBuilder) => {
					void qb
						.select('items.id', 'items.jop_id', 'items.jop_parent_id')
						.from('items')
						.join('paths', 'items.jop_id', 'paths.jop_parent_id')
						.whereIn('jop_type', [ModelType.Note, ModelType.Folder]);
				});
		}).select('id', 'jop_id', 'jop_parent_id').from('paths');
	}

	// If the note or folder is within a shared folder, this function returns
	// that shared folder. It returns null otherwise.
	public async joplinItemSharedRootInfo(jopId: string): Promise<SharedRootInfo | null> {
		const path = await this.joplinItemPath(jopId);
		if (!path.length) throw new ApiError(`Cannot retrieve path for item: ${jopId}`, null, ErrorCode.NoPathForItem);
		const rootFolderItem = path[path.length - 1];
		const share = await this.models().share().itemShare(ShareType.Folder, rootFolderItem.id);
		if (!share) return null;

		return {
			item: await this.load(rootFolderItem.id),
			share,
		};
	}

	public async allForDebug(): Promise<(Omit<Item, 'content'> & { content?: string | Buffer })[]> {
		const items = await this.all({ fields: ['*'] });
		return items.map(i => {
			if (!i.content) return i;
			return { ...i, content: i.content.toString() };
		});
	}

	public shouldRecordChange(itemName: string): boolean {
		if (isJoplinItemName(itemName)) return true;
		if (isJoplinResourceBlobPath(itemName)) return true;
		return false;
	}

	public isRootSharedFolder(item: Item): boolean {
		if (!('jop_type' in item) || !('jop_parent_id' in item) || !('jop_share_id' in item)) {
			const itemInfo = { ...item };
			delete itemInfo.content;
			throw new Error(`Missing jop_type, jop_parent_id or jop_share_id property: ${JSON.stringify(itemInfo)}`);
		}
		return item.jop_type === ModelType.Folder && item.jop_parent_id === '' && !!item.jop_share_id;
	}

	// Returns the item IDs that are owned only by the given user. In other
	// words, the items that are not shared with anyone else. Such items
	// can be safely deleted when the user is deleted.
	// public async exclusivelyOwnedItemIds(userId: Uuid): Promise<Uuid[]> {
	// 	const query = this
	// 		.db('items')
	// 		.select(this.db.raw('items.id, count(user_items.item_id) as user_item_count'))
	// 		.leftJoin('user_items', 'user_items.item_id', 'items.id')
	// 		.whereIn('items.id', this.db('user_items').select('user_items.item_id').where('user_id', '=', userId))
	// 		.groupBy('items.id');

	// 	const rows: any[] = await query;
	// 	return rows.filter(r => r.user_item_count === 1).map(r => r.id);
	// }

	// public async deleteExclusivelyOwnedItems(userId: Uuid) {
	// 	const itemIds = await this.exclusivelyOwnedItemIds(userId);
	// 	await this.delete(itemIds);
	// }

	public async deleteAll(userId: Uuid): Promise<void> {
		while (true) {
			const page = await this.children(userId, '', { ...defaultPagination(), limit: 1000 });
			await this.delete(page.items.map(c => c.id));
			if (!page.has_more) break;
		}
	}

	public async delete(id: string | string[], options: DeleteOptions = {}): Promise<void> {
		options = {
			deleteChanges: false,
			recordChanges: true,
			...options,
		};

		const ids = typeof id === 'string' ? [id] : id;
		if (!ids.length) return;

		const storageDriver = await this.storageDriver();
		const storageDriverFallback = await this.storageDriverFallback();

		const shares = await this.models().share().byItemIds(ids);

		await this.withTransaction(async () => {
			await this.models().share().delete(shares.map(s => s.id));
			await this.models().userItem().deleteByItemIds(ids, { recordChanges: options.recordChanges && !options.deleteChanges });
			await this.models().itemResource().deleteByItemIds(ids);
			await super.delete(ids, options);
			if (options.deleteChanges) await this.models().change().deleteByItemIds(ids);
		}, 'ItemModel::delete');

		// Storage operations are done outside the transaction to avoid holding database locks
		// during potentially slow I/O operations (e.g., S3). If storage delete fails, the database
		// records are already gone, which is acceptable - orphaned storage files can be cleaned up
		// separately.
		await storageDriver.delete(ids, { models: this.models() });
		if (storageDriverFallback) await storageDriverFallback.delete(ids, { models: this.models() });
	}

	public async deleteForUser(userId: Uuid, items: Item|Item[], options: DeleteOptions = {}): Promise<void> {
		if (!Array.isArray(items)) {
			items = [items];
		}

		const toDelete = [];
		for (const item of items) {
			if (this.isRootSharedFolder(item)) {
				const share = await this.models().share().byItemId(item.id);
				if (!share) {
					// In that case we don't do anything - the item is going to be
					// deleted locally anyway. And we can't delete a root folder,
					// otherwise it will potentially delete it for other users too.
					modelLogger.warn(`Trying to delete a root folder associated with a share that no longer exists: ${item.id}`);
					continue;
				}
				const userShare = await this.models().shareUser().byShareAndUserId(share.id, userId);

				if (userShare) {
					// Leave the share, but keep the notebook for the owner
					await this.models().shareUser().delete(userShare.id);
				} else if (share.owner_id === userId) {
					// Delete the share for everyone
					toDelete.push(item.id);
				}
			} else {
				toDelete.push(item.id);
			}
		}

		await this.delete(toDelete, options);
	}

	public async makeTestItem(userId: Uuid, num: number) {
		return this.saveForUser(userId, {
			name: `${num.toString().padStart(32, '0')}.md`,
			content: Buffer.from(''),
		});
	}

	public async makeTestItems(userId: Uuid, count: number) {
		await this.withTransaction(async () => {
			for (let i = 1; i <= count; i++) {
				await this.saveForUser(userId, {
					name: `${i.toString().padStart(32, '0')}.md`,
					content: Buffer.from(''),
				});
			}
		}, 'ItemModel::makeTestItems');
	}

	// I hate that this hack is necessary but it seems certain items end up with
	// no associated user_items in the database. Thus when the user tries to
	// update the items, the system thinks it's a new one, but then the query
	// fails due to the UNIQUE constraints. This is now mitigated by making
	// these items as "rejectedByTarget", which move them out of the way so that
	// the rest of the items can be synced.
	//
	// To be safe we should however fix these orphaned items and that's what
	// this function is doing.
	//
	// Why this happens is unclear. It's probably related to sharing notes,
	// maybe moving them from one folder to another, then unsharing, etc. It
	// can't be replicated so far. On Joplin Cloud it happens on only 0.0008% of
	// items, so a simple processing task like this one is sufficient for now
	// but it would be nice to get to the bottom of this bug.
	public processOrphanedItems = async (options: ProcessOrphanedItemsOptions = {}) => {
		// The obvious query here is `items LEFT JOIN user_items WHERE
		// user_items.id IS NULL LIMIT N` (or the equivalent NOT EXISTS).
		// That times out on busy instances: orphans are ~0.0008% of items, so
		// Postgres has to scan most of the table to find a single batch, and
		// the statement timeout fires before it returns anything.
		//
		// Instead we walk `items` by primary key in fixed-size windows. Each
		// window is two cheap indexed queries: fetch the next N items by id,
		// then look up which of those ids exist in user_items. The orphan
		// filter happens in TS. Per-query cost is bounded by the window size,
		// not by the table size, so no statement can blow past the timeout.
		//
		// The window query only selects `id` so that it is an index-only scan.
		// IDs are random, so any other column costs one heap page read per row,
		// and walking the whole heap evicts the buffer cache used by the app.
		const batchSize = options.batchSize ?? 10000;
		let batchNum = 0;
		let totalProcessed = 0;
		let lastId = '';

		modelLogger.info(`processOrphanedItems: Starting with batchSize=${batchSize}`);

		while (true) {
			batchNum++;
			const batchStartTime = Date.now();

			const windowItems: Item[] = await this.db(this.tableName)
				.select(['items.id'])
				.where('items.id', '>', lastId)
				.orderBy('items.id')
				.limit(batchSize);

			if (!windowItems.length) {
				modelLogger.info(`processOrphanedItems: Completed. Total items processed: ${totalProcessed}`);
				break;
			}

			// Advance the cursor by the window boundary, not by orphans found,
			// so that windows with zero orphans still make progress.
			lastId = windowItems[windowItems.length - 1].id;

			const windowItemIds = windowItems.map(i => i.id);
			const existingUserItems = await this.db('user_items')
				.select('item_id')
				.whereIn('item_id', windowItemIds);
			const userItemIds = new Set(existingUserItems.map(u => u.item_id));
			const orphanedItemIds = windowItemIds.filter(id => !userItemIds.has(id));

			if (!orphanedItemIds.length) {
				const batchDuration = Date.now() - batchStartTime;
				modelLogger.info(`processOrphanedItems: Batch ${batchNum} - No orphans in window of ${windowItems.length} items (${batchDuration}ms)`);
				continue;
			}

			const orphanedItems: Item[] = await this.db(this.tableName)
				.select(['id', 'name', 'owner_id'])
				.whereIn('id', orphanedItemIds);

			modelLogger.info(`processOrphanedItems: Batch ${batchNum} - Found ${orphanedItems.length} orphaned items`);
			for (const o of orphanedItems) {
				modelLogger.info(`OrphanTrace: found orphan item=${o.id} owner=${o.owner_id} name=${o.name}`);
			}

			const userIds: string[] = unique(orphanedItems.map(i => i.owner_id));
			const users = await this.models().user().loadByIds(userIds, { fields: ['id'] });
			const existingUserIds = new Set(users.map(u => u.id));

			const itemsToDelete: string[] = [];
			const itemsToRestoreByUser = new Map<string, Item[]>();

			for (const item of orphanedItems) {
				if (!existingUserIds.has(item.owner_id)) {
					itemsToDelete.push(item.id);
				} else {
					const userItems = itemsToRestoreByUser.get(item.owner_id) || [];
					userItems.push(item);
					itemsToRestoreByUser.set(item.owner_id, userItems);
				}
			}

			if (itemsToDelete.length) {
				modelLogger.info(`processOrphanedItems: Batch ${batchNum} - Deleting ${itemsToDelete.length} items (users no longer exist)`);
				await this.delete(itemsToDelete);
			}

			if (itemsToRestoreByUser.size) {
				const restoreCount = Array.from(itemsToRestoreByUser.values()).reduce((sum, items) => sum + items.length, 0);
				modelLogger.info(`processOrphanedItems: Batch ${batchNum} - Restoring ${restoreCount} items for ${itemsToRestoreByUser.size} users`);
				for (const [userId, items] of itemsToRestoreByUser) {
					await this.models().userItem().addMulti(userId, items, { ignoreAlreadyExists: true });
				}
			}

			totalProcessed += orphanedItems.length;
			const batchDuration = Date.now() - batchStartTime;
			modelLogger.info(`processOrphanedItems: Batch ${batchNum} completed in ${batchDuration}ms`);
		}
	};

	// This method should be private because items should only be saved using
	// saveFromRawContent, which is going to deal with the content driver. But
	// since it's used in various test units, it's kept public for now.
	public async saveForUser(userId: Uuid, item: Item, options: SaveOptions = {}): Promise<Item> {
		if (!userId) throw new Error('userId is required');

		item = { ... item };
		let isNew = await this.isNew(item, options);

		let previousItem: ChangePreviousItem = null;
		let previousName: string|null = null;

		if (item.content && !item.content_storage_id) {
			item.content_storage_id = (await this.storageDriver()).storageId;
		}

		if (isNew) {
			if (!item.mime_type) item.mime_type = mimeUtils.fromFilename(item.name) || '';
			if (!item.owner_id) item.owner_id = userId;
		} else {
			const beforeSaveItem = await this.load(item.id, { fields: ['name', 'jop_share_id'] });
			if (!beforeSaveItem) throw new ErrorBadRequest('Item does not exist');

			previousName = beforeSaveItem.name;
			previousItem = {
				jop_share_id: beforeSaveItem.jop_share_id,
			};
		}

		return this.withTransaction(async () => {
			// Savepoint needed because on Postgres a failed statement aborts the whole
			// transaction, and we recover from the unique constraint error below.
			const savePoint = await this.setSavePoint();

			try {
				item = await super.save(item, { ...options, queryContext: { ...options.queryContext, uniqueConstraintErrorLoggingDisabled: true } });
				await this.releaseSavePoint(savePoint);
			} catch (error) {
				await this.rollbackSavePoint(savePoint);

				if (isUniqueConstraintError(error)) {
					// The item was created by a concurrent request - typically a client
					// retrying an upload that is still being processed. Save it as an update
					// so that the retry is not treated as an error.
					// Not loadByName(), since the user may also have access to another user's item with the same name. The
					// user_items join leaves orphaned items to the conflict error, since updating them would not make them accessible.
					const existingItem: Item = await this.db(this.tableName)
						.innerJoin('user_items', 'user_items.item_id', 'items.id')
						.select('items.id', 'items.jop_share_id', 'items.jop_type')
						.where('items.name', '=', item.name)
						.where('items.owner_id', '=', item.owner_id || userId)
						.where('user_items.user_id', '=', userId)
						.first();

					if (!existingItem) {
						modelLogger.error(`Unique constraint error on item, but the item could not be found: ${JSON.stringify({ id: item.id, name: item.name, jop_id: item.jop_id, owner_id: item.owner_id })}`, error);
						throw new ErrorConflict(`This item is already present and cannot be added again: ${item.name}`);
					}

					// Same check as in saveFromRawContent(), which could not see this item since it did not exist yet
					if (item.jop_type && existingItem.jop_type && existingItem.jop_type !== item.jop_type) throw new ErrorUnprocessableEntity(`Item ${item.name} cannot change its type`);

					modelLogger.info(`Item was created by a concurrent request - updating it instead: ${JSON.stringify({ name: item.name, jop_id: item.jop_id, owner_id: item.owner_id })}`);

					isNew = false;
					previousItem = { jop_share_id: existingItem.jop_share_id };
					item = await super.save({ ...item, id: existingItem.id }, { ...options, isNew: false });
				} else {
					throw error;
				}
			}

			if (isNew) await this.models().userItem().add(userId, item.id);

			// We only record updates. Create and Delete events are recorded elsewhere.
			const changeItemName = item.name || previousName;

			if (!isNew && this.shouldRecordChange(changeItemName)) {
				await this.models().change().recordChange({
					itemId: item.id,
					sourceUserId: userId,
					shareId: item.jop_share_id ?? '',
					previousItem,
					itemName: changeItemName,
					type: ChangeType.Update,
					itemType: this.itemType,
				});
			}

			return item;
		}, 'ItemModel::saveForUser');
	}

	public async updateTotalSizes(): Promise<void> {
		interface TotalSizeRow {
			userId: Uuid;
			totalSize: number;
		}

		// Total sizes are updated once an hour, so unless there's something
		// very wrong this error shouldn't happen.
		if (this.updatingTotalSizes_) throw new Error('Already updating total sizes');

		this.updatingTotalSizes_ = true;

		const doneUserIds: Record<Uuid, boolean> = {};

		try {
			while (true) {
				const latestProcessedCounter = await this.models().change().latestProcessedCounter('ItemModel::updateTotalSizes::latestProcessedCounter', 'ItemModel::updateTotalSizes::latestProcessedChange');

				const paginatedChanges = await this.models().change().allFromCounter(latestProcessedCounter);
				const changes = paginatedChanges.items;

				if (!changes.length) {
					// `allFromCounter()` may return empty pages when all items have
					// been deleted. In that case, we only save the counter and
					// continue.
					await this.models().keyValue().setValue('ItemModel::updateTotalSizes::latestProcessedCounter', paginatedChanges.counter);
				} else {
					const itemIds: Uuid[] = unique(changes.map(c => c.item_id));
					const userItems: UserItem[] = await this.db('user_items').select('user_id').whereIn('item_id', itemIds);
					const userIds: Uuid[] = unique(
						userItems
							.map(u => u.user_id)
							.concat(changes.map(c => c.user_id)),
					);

					const users = await this.models().user().loadByIds(userIds, { fields: ['id'] });

					const totalSizes: TotalSizeRow[] = [];
					for (const userId of userIds) {
						if (doneUserIds[userId]) continue;

						totalSizes.push({
							userId,
							totalSize: await this.calculateUserTotalSize(userId),
						});

						doneUserIds[userId] = true;
					}

					await this.withTransaction(async () => {
						for (const row of totalSizes) {
							if (!users.find(u => u.id === row.userId)) {
								modelLogger.warn(`User item refers to a user that has been deleted - skipping it: ${row.userId}`);
							} else {
								await this.models().user().save({
									id: row.userId,
									total_item_size: row.totalSize,
								});
							}
						}

						await this.models().keyValue().setValue('ItemModel::updateTotalSizes::latestProcessedCounter', paginatedChanges.counter);
					}, 'ItemModel::updateTotalSizes');
				}

				if (!paginatedChanges.has_more) break;
			}
		} finally {
			this.updatingTotalSizes_ = false;
		}
	}

	public async calculateUserTotalSize(userId: Uuid): Promise<number> {
		const result = await this.db('items')
			.sum('items.content_size', { as: 'total' })
			.leftJoin('user_items', 'items.id', 'user_items.item_id')
			.where('user_items.user_id', userId)
			.first();

		return result && result.total ? result.total : 0;
	}

	public async save(_item: Item, _options: SaveOptions = {}): Promise<Item> {
		throw new Error('Use saveForUser()');
		// return this.saveForUser('', item, options);
	}

}
