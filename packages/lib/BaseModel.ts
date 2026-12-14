import paginationToSql from './models/utils/paginationToSql';
import Database from './database';
import time from './time';
import JoplinDatabase, { TableField } from './JoplinDatabase';
import { LoadOptions, SaveOptions } from './models/utils/types';
import ActionLogger, { ItemActionType as ItemActionType } from './utils/ActionLogger';
import { BaseItemEntity, SqlQuery } from './services/database/types';
import uuid from './uuid';
import { Mutex } from 'async-mutex';

export class StaleSaveError extends Error {}
export class StaleDeleteError extends Error {}

// New code should make use of this enum
export enum ModelType {
	Note = 1,
	Folder = 2,
	Setting = 3,
	Resource = 4,
	Tag = 5,
	NoteTag = 6,
	Search = 7,
	Alarm = 8,
	MasterKey = 9,
	ItemChange = 10,
	NoteResource = 11,
	ResourceLocalState = 12,
	Revision = 13,
	Migration = 14,
	SmartFilter = 15,
	Command = 16,
	NoteEmbedding = 17,
	ChatConversation = 19,
	ChatMessage = 20,
}

export interface SearchOptions {
	fields?: string | string[];
	conditions?: string[];
	conditionsParams?: (string | number | boolean)[];
	titlePattern?: string;
	limit?: number;
	order?: { by: string; dir: string }[];
}

export interface DeleteOptions {
	idFieldName?: string;
	changeSource?: number;
	// For a single-item deletion, require the stored item to still match the
	// version that was checked before deleting it.
	expectedValues?: Record<string, string|number>;
	deleteChildren?: boolean;

	// By default the application tracks item deletions, so that they can be
	// applied to the remote items during synchronisation. However, in some
	// cases, we don't want this. In particular when an item is deleted via
	// sync, we don't need to track the deletion, because the operation doesn't
	// need to applied again on next sync.
	trackDeleted?: boolean;

	disableReadOnlyCheck?: boolean;

	// Used for logging
	sourceDescription?: string|ActionLogger;

	// Tells whether the deleted item should be moved to the trash. By default
	// it is permanently deleted.
	toTrash?: boolean;

	// If the item is to be moved to the trash, tell what should be the new
	// parent. By default the item will be moved at the root of the trash. Note
	// that caller must ensure that this parent ID is a deleted folder.
	toTrashParentId?: string;
}

class BaseModel {

	// TODO: This ancient part of Joplin about model types is a bit of a
	// mess and should be refactored properly.

	public static typeEnum_: [string, ModelType][] = [
		['TYPE_NOTE', ModelType.Note],
		['TYPE_FOLDER', ModelType.Folder],
		['TYPE_SETTING', ModelType.Setting],
		['TYPE_RESOURCE', ModelType.Resource],
		['TYPE_TAG', ModelType.Tag],
		['TYPE_NOTE_TAG', ModelType.NoteTag],
		['TYPE_SEARCH', ModelType.Search],
		['TYPE_ALARM', ModelType.Alarm],
		['TYPE_MASTER_KEY', ModelType.MasterKey],
		['TYPE_ITEM_CHANGE', ModelType.ItemChange],
		['TYPE_NOTE_RESOURCE', ModelType.NoteResource],
		['TYPE_RESOURCE_LOCAL_STATE', ModelType.ResourceLocalState],
		['TYPE_REVISION', ModelType.Revision],
		['TYPE_MIGRATION', ModelType.Migration],
		['TYPE_SMART_FILTER', ModelType.SmartFilter],
		['TYPE_COMMAND', ModelType.Command],
		['TYPE_NOTE_EMBEDDING', ModelType.NoteEmbedding],
		['TYPE_CHAT_CONVERSATION', ModelType.ChatConversation],
		['TYPE_CHAT_MESSAGE', ModelType.ChatMessage],
	];

	private static uuidGenerator: ()=> string = uuid.create;

	public static TYPE_NOTE = ModelType.Note;
	public static TYPE_FOLDER = ModelType.Folder;
	public static TYPE_SETTING = ModelType.Setting;
	public static TYPE_RESOURCE = ModelType.Resource;
	public static TYPE_TAG = ModelType.Tag;
	public static TYPE_NOTE_TAG = ModelType.NoteTag;
	public static TYPE_SEARCH = ModelType.Search;
	public static TYPE_ALARM = ModelType.Alarm;
	public static TYPE_MASTER_KEY = ModelType.MasterKey;
	public static TYPE_ITEM_CHANGE = ModelType.ItemChange;
	public static TYPE_NOTE_RESOURCE = ModelType.NoteResource;
	public static TYPE_RESOURCE_LOCAL_STATE = ModelType.ResourceLocalState;
	public static TYPE_REVISION = ModelType.Revision;
	public static TYPE_MIGRATION = ModelType.Migration;
	public static TYPE_SMART_FILTER = ModelType.SmartFilter;
	public static TYPE_COMMAND = ModelType.Command;
	public static TYPE_NOTE_EMBEDDING = ModelType.NoteEmbedding;
	public static TYPE_CHAT_CONVERSATION = ModelType.ChatConversation;
	public static TYPE_CHAT_MESSAGE = ModelType.ChatMessage;

	// eslint-disable-next-line @typescript-eslint/no-unsafe-function-type -- Set by the app to redux dispatch; per-app action types diverge so the function is typed loosely here
	public static dispatch: Function = function() {};
	private static saveMutexes_: Record<string, { acquire: ()=> Promise<()=> void> }> = {};

	private static db_: JoplinDatabase;

	public static modelType(): ModelType {
		throw new Error('Must be overriden');
	}

	public static tableName(): string {
		throw new Error('Must be overriden');
	}

	public static setDb(db: JoplinDatabase) {
		this.db_ = db;
	}

	// eslint-disable-next-line @typescript-eslint/no-explicit-any -- model is any BaseItemEntity subclass or an array of them; adds `type_` and returns the augmented value
	public static addModelMd(model: any): any {
		if (!model) return model;

		if (Array.isArray(model)) {
			const output = [];
			for (let i = 0; i < model.length; i++) {
				output.push(this.addModelMd(model[i]));
			}
			return output;
		} else {
			model = { ...model };
			model.type_ = this.modelType();
			return model;
		}
	}

	public static logger() {
		return this.db().logger();
	}

	public static useUuid() {
		return false;
	}

	// eslint-disable-next-line @typescript-eslint/no-explicit-any -- byId is overridden by subclasses (Folder.byId returns FolderEntity) — narrowing the base forces subclass return-type incompatibility
	public static byId(items: any[], id: string) {
		for (let i = 0; i < items.length; i++) {
			if (items[i].id === id) return items[i];
		}
		return null;
	}

	public static defaultValues(fieldNames: string[]) {
		const output: Record<string, unknown> = {};
		for (const n of fieldNames) {
			output[n] = this.db().fieldDefaultValue(this.tableName(), n);
		}
		return output;
	}

	// eslint-disable-next-line @typescript-eslint/no-explicit-any -- See byId above
	public static modelIndexById(items: any[], id: string) {
		for (let i = 0; i < items.length; i++) {
			if (items[i].id === id) return i;
		}
		return -1;
	}

	public static modelsByIds<T extends BaseItemEntity>(items: T[], ids: string[]): T[] {
		const output = [];

		// Prefer a `Set` to using `ids.includes` -- this gives a better running time.
		const idSet = new Set(ids);
		for (const item of items) {
			if (idSet.has(item.id)) {
				output.push(item);
			}
		}

		return output;
	}

	// Prefer the use of this function to compare IDs as it handles the case where
	// one ID is null and the other is "", in which case they are actually considered to be the same.
	public static idsEqual(id1: string, id2: string) {
		if (!id1 && !id2) return true;
		if (!id1 && !!id2) return false;
		if (!!id1 && !id2) return false;
		return id1 === id2;
	}

	public static modelTypeToName(type: number) {
		for (let i = 0; i < BaseModel.typeEnum_.length; i++) {
			const e = BaseModel.typeEnum_[i];
			if (e[1] === type) return e[0].substr(5).toLowerCase();
		}
		throw new Error(`Unknown model type: ${type}`);
	}

	public static modelNameToType(name: string) {
		for (let i = 0; i < BaseModel.typeEnum_.length; i++) {
			const e = BaseModel.typeEnum_[i];
			const eName = e[0].substr(5).toLowerCase();
			if (eName === name) return e[1];
		}
		throw new Error(`Unknown model name: ${name}`);
	}

	public static hasField(name: string) {
		const fields = this.fieldNames();
		return fields.indexOf(name) >= 0;
	}

	public static fieldNames(withPrefix: string|boolean = false) {
		const output = this.db().tableFieldNames(this.tableName());
		if (!withPrefix) return output;

		const p = withPrefix === true ? this.tableName() : withPrefix;
		const temp = [];
		for (let i = 0; i < output.length; i++) {
			temp.push(`${p}.${output[i]}`);
		}

		return temp;
	}

	public static fieldType(name: string, defaultValue: number = null) {
		const fields = this.fields();
		for (let i = 0; i < fields.length; i++) {
			if (fields[i].name === name) return fields[i].type;
		}
		if (defaultValue !== null) return defaultValue;
		throw new Error(`Unknown field: ${name}`);
	}

	public static fields(): TableField[] {
		return this.db().tableFields(this.tableName());
	}

	// eslint-disable-next-line @typescript-eslint/no-explicit-any -- model is any per-table entity (ResourceEntity, NoteEntity, etc.); narrowing forces casts at callers like shim-init-node
	public static removeUnknownFields(model: any) {
		// eslint-disable-next-line @typescript-eslint/no-explicit-any -- See above
		const newModel: any = {};
		for (const n in model) {
			if (!model.hasOwnProperty(n)) continue;
			if (!this.hasField(n) && n !== 'type_') continue;
			newModel[n] = model[n];
		}
		return newModel;
	}

	// eslint-disable-next-line @typescript-eslint/no-explicit-any -- Returns a per-table entity object built from field defaults; subclass callers consume it as their specific entity
	public static new(): any {
		const fields = this.fields();
		const output: Record<string, unknown> = {};
		for (let i = 0; i < fields.length; i++) {
			const f = fields[i];
			output[f.name] = f.default;
		}
		return output;
	}

	// eslint-disable-next-line @typescript-eslint/no-explicit-any -- options is a SaveOptions bag with per-model extras (isNew/oldItem/changeSource/etc.); reassigned and augmented by callers
	public static modOptions(options: any) {
		if (!options) {
			options = {};
		} else {
			options = { ...options };
		}
		if (!('isNew' in options)) options.isNew = 'auto';
		if (!('autoTimestamp' in options)) options.autoTimestamp = true;
		if (!('userSideValidation' in options)) options.userSideValidation = false;
		return options;
	}

	public static count(options: { where?: string } = null) {
		if (!options) options = {};
		let sql = `SELECT count(*) as total FROM \`${this.tableName()}\``;
		if (options.where) sql += ` WHERE ${options.where}`;
		return this.db()
			.selectOne(sql)
		// eslint-disable-next-line promise/prefer-await-to-then -- Old code before rule was applied
			.then((r: { total?: number } | null) => {
				return r ? r['total'] : 0;
			});
	}

	public static load(id: string, options: LoadOptions = null) {
		return this.loadByField('id', id, options);
	}

	public static shortId(id: string) {
		return id.substr(0, 5);
	}

	public static loadByPartialId(partialId: string) {
		return this.modelSelectAll(`SELECT * FROM \`${this.tableName()}\` WHERE \`id\` LIKE ?`, [`${partialId}%`]);
	}

	public static applySqlOptions(options: LoadOptions, sql: string, params: (string | number | boolean)[] = null) {
		if (!options) options = {};

		if (options.order && options.order.length) {
			sql += ` ORDER BY ${paginationToSql({
				limit: options.limit,
				// eslint-disable-next-line @typescript-eslint/no-explicit-any -- LoadOptions.order has dir: string (matches ASC/DESC at runtime); PaginationOrder.dir is the literal union
				order: options.order as any,
				page: 1,
				caseInsensitive: options.caseInsensitive,
			})}`;
		}

		if (options.limit) sql += ` LIMIT ${options.limit}`;

		return { sql: sql, params: params };
	}

	public static async allIds(options: LoadOptions = null) {
		const q = this.applySqlOptions(options, `SELECT id FROM \`${this.tableName()}\``);
		const rows: { id: string }[] = await this.db().selectAll(q.sql, q.params);
		return rows.map(r => r.id);
	}

	public static async all(options: LoadOptions = null) {
		if (!options) options = {};
		if (!options.fields) options.fields = '*';

		let sql = `SELECT ${this.db().escapeFields(options.fields)} FROM \`${this.tableName()}\``;
		let params: (string | number | boolean)[] = [];
		if (options.where) {
			sql += ` WHERE ${options.where}`;
			if (options.whereParams) params = params.concat(options.whereParams);
		}

		const q = this.applySqlOptions(options, sql, params);
		return this.modelSelectAll(q.sql, q.params);
	}

	public static escapeIdsForSql(ids: string[]) {
		return this.db().escapeValues(ids).join(', ');
	}

	public static async byIds(ids: string[], options: LoadOptions = null) {
		if (!ids.length) return [];
		if (!options) options = {};
		if (!options.fields) options.fields = '*';

		let sql = `SELECT ${this.db().escapeFields(options.fields)} FROM \`${this.tableName()}\``;
		sql += ` WHERE id IN (${this.escapeIdsForSql(ids)})`;
		const q = this.applySqlOptions(options, sql);
		return this.modelSelectAll(q.sql);
	}

	public static async search(options: SearchOptions = null) {
		if (!options) options = {};
		if (!options.fields) options.fields = '*';

		const conditions = options.conditions ? options.conditions.slice(0) : [];
		const params: (string | number | boolean)[] = options.conditionsParams ? options.conditionsParams.slice(0) : [];

		if (options.titlePattern) {
			const pattern = options.titlePattern.replace(/\*/g, '%');
			conditions.push('title LIKE ?');
			params.push(pattern);
		}

		if ('limit' in options && options.limit <= 0) return [];

		let sql = `SELECT ${this.db().escapeFields(options.fields)} FROM \`${this.tableName()}\``;
		if (conditions.length) sql += ` WHERE ${conditions.join(' AND ')}`;

		const query = this.applySqlOptions(options, sql, params);
		return this.modelSelectAll(query.sql, query.params);
	}

	public static async modelSelectOne(sqlOrSqlQuery: string | SqlQuery, params: (string | number | boolean)[] = null) {
		if (params === null) params = [];
		let sql = '';

		if (typeof sqlOrSqlQuery !== 'string') {
			sql = sqlOrSqlQuery.sql;
			params = sqlOrSqlQuery.params ? sqlOrSqlQuery.params : [];
		} else {
			sql = sqlOrSqlQuery;
		}

		try {
			const model = await this.db().selectOne(sql, params);
			return this.filter(this.addModelMd(model));
		} catch (error) {
			error.message = `On query ${JSON.stringify({ sql, params })}: ${error.message}`;
			throw error;
		}
	}

	// eslint-disable-next-line @typescript-eslint/no-explicit-any -- T defaults to any so untyped callers (which return per-entity rows narrowed at use site) still compile
	public static async modelSelectAll<T = any>(sqlOrSqlQuery: string | SqlQuery, params: (string | number | boolean)[] = null): Promise<T[]> {
		if (params === null) params = [];
		let sql = '';

		if (typeof sqlOrSqlQuery !== 'string') {
			sql = sqlOrSqlQuery.sql;
			params = sqlOrSqlQuery.params ? sqlOrSqlQuery.params : [];
		} else {
			sql = sqlOrSqlQuery;
		}

		try {
			const models = await this.db().selectAll(sql, params);
			return this.filterArray(this.addModelMd(models)) as T[];
		} catch (error) {
			error.message = `On query ${JSON.stringify({ sql, params })}: ${error.message}`;
			throw error;
		}
	}

	protected static selectFields(options: LoadOptions): string {
		if (!options || !options.fields) return '*';
		return this.db().escapeFieldsToString(options.fields);
	}

	public static loadByField(fieldName: string, fieldValue: string | number | boolean, options: LoadOptions = null) {
		if (!options) options = {};
		if (!('caseInsensitive' in options)) options.caseInsensitive = false;
		if (!options.fields) options.fields = '*';
		let sql = `SELECT ${this.db().escapeFields(options.fields)} FROM \`${this.tableName()}\` WHERE \`${fieldName}\` = ?`;
		if (options.caseInsensitive) sql += ' COLLATE NOCASE';
		return this.modelSelectOne(sql, [fieldValue]);
	}

	public static loadByFields(fields: Record<string, string | number | boolean>, options: LoadOptions = null) {
		if (!options) options = {};
		if (!('caseInsensitive' in options)) options.caseInsensitive = false;
		if (!options.fields) options.fields = '*';
		const whereSql = [];
		const params: (string | number | boolean)[] = [];
		for (const fieldName in fields) {
			whereSql.push(`\`${fieldName}\` = ?`);
			params.push(fields[fieldName]);
		}
		let sql = `SELECT ${this.db().escapeFields(options.fields)} FROM \`${this.tableName()}\` WHERE ${whereSql.join(' AND ')}`;
		if (options.caseInsensitive) sql += ' COLLATE NOCASE';
		return this.modelSelectOne(sql, params);
	}

	public static loadByTitle(fieldValue: string) {
		return this.modelSelectOne(`SELECT * FROM \`${this.tableName()}\` WHERE \`title\` = ?`, [fieldValue]);
	}

	// eslint-disable-next-line @typescript-eslint/no-explicit-any -- old/new models are per-table entities (NoteEntity, FolderEntity, etc.); diff iterates dynamically over keys
	public static diffObjects(oldModel: any, newModel: any) {
		const output: Record<string, unknown> = {};
		const fields = this.diffObjectsFields(oldModel, newModel);
		for (let i = 0; i < fields.length; i++) {
			output[fields[i]] = newModel[fields[i]];
		}
		if ('type_' in newModel) output.type_ = newModel.type_;
		return output;
	}

	// eslint-disable-next-line @typescript-eslint/no-explicit-any -- See diffObjects above
	public static diffObjectsFields(oldModel: any, newModel: any) {
		const output = [];
		for (const n in newModel) {
			if (!newModel.hasOwnProperty(n)) continue;
			if (n === 'type_') continue;
			if (!(n in oldModel) || newModel[n] !== oldModel[n]) {
				output.push(n);
			}
		}
		return output;
	}

	// eslint-disable-next-line @typescript-eslint/no-explicit-any -- See diffObjects above
	public static modelsAreSame(oldModel: any, newModel: any) {
		const diff = this.diffObjects(oldModel, newModel);
		delete diff.type_;
		return !Object.getOwnPropertyNames(diff).length;
	}

	public static saveMutex(modelOrId: string | { id?: string } | null) {
		const noLockMutex = {
			acquire: function(): null {
				return null;
			},
		};

		if (!modelOrId) return noLockMutex;

		const modelId = typeof modelOrId === 'string' ? modelOrId : modelOrId.id;

		if (!modelId) return noLockMutex;

		let mutex = BaseModel.saveMutexes_[modelId];
		if (mutex) return mutex;

		mutex = new Mutex();
		BaseModel.saveMutexes_[modelId] = mutex;
		return mutex;
	}

	public static releaseSaveMutex(modelOrId: string | { id?: string } | null, release: ()=> void) {
		if (!release) return;
		if (!modelOrId) return release();

		const modelId = typeof modelOrId === 'string' ? modelOrId : modelOrId.id;

		if (!modelId) return release();

		const mutex = BaseModel.saveMutexes_[modelId];
		if (!mutex) return release();

		delete BaseModel.saveMutexes_[modelId];
		release();
	}

	// eslint-disable-next-line @typescript-eslint/no-explicit-any -- o is a per-table entity (NoteEntity/FolderEntity/...) being prepared for save; options is a SaveOptions bag with isNew/fields/autoTimestamp
	public static saveQuery(o: any, options: any) {
		let temp: Record<string, unknown> = {};
		const fieldNames = this.fieldNames();
		for (let i = 0; i < fieldNames.length; i++) {
			const n = fieldNames[i];
			if (n in o) temp[n] = o[n];
		}

		// Remove fields that are not in the `fields` list, if provided.
		// Note that things like update_time, user_updated_time will still
		// be part of the final list of fields if autoTimestamp is on.
		// id also will stay.
		if (!options.isNew && options.fields) {
			const filtered: Record<string, unknown> = {};
			for (const k in temp) {
				if (!temp.hasOwnProperty(k)) continue;
				if (k !== 'id' && options.fields.indexOf(k) < 0) continue;
				filtered[k] = temp[k];
			}
			temp = filtered;
		}

		o = temp;

		let modelId = temp.id;
		// eslint-disable-next-line @typescript-eslint/no-explicit-any -- query is a Database.insertQuery/updateQuery result with sql/params plus extras (nextQueries, options); shape is heterogeneous
		let query: any = {};

		const timeNow = time.unixMs();

		if (options.autoTimestamp && this.hasField('updated_time')) {
			o.updated_time = timeNow;
		}

		// The purpose of user_updated_time is to allow the user to manually set the time of a note (in which case
		// options.autoTimestamp will be `false`). However note that if the item is later changed, this timestamp
		// will be set again to the current time.
		//
		// The technique to modify user_updated_time while keeping updated_time current (so that sync can happen) is to
		// manually set updated_time when saving and to set autoTimestamp to false, for example:
		// Note.save({ id: "...", updated_time: Date.now(), user_updated_time: 1436342618000 }, { autoTimestamp: false })
		if (options.autoTimestamp && this.hasField('user_updated_time')) {
			o.user_updated_time = timeNow;
		}

		if (options.isNew) {
			if (this.useUuid() && !o.id) {
				modelId = this.generateUuid();
				o.id = modelId;
			}

			if (!o.created_time && this.hasField('created_time')) {
				o.created_time = timeNow;
			}

			if (!o.user_created_time && this.hasField('user_created_time')) {
				o.user_created_time = o.created_time ? o.created_time : timeNow;
			}

			if (!o.user_updated_time && this.hasField('user_updated_time')) {
				o.user_updated_time = o.updated_time ? o.updated_time : timeNow;
			}

			query = Database.insertQuery(this.tableName(), o);
		} else {
			const where = { ...options.expectedValues, id: o.id };
			if (options.expectedValues) {
				for (const [field, value] of Object.entries(options.expectedValues)) {
					if (field === 'id' || !this.hasField(field) || (typeof value !== 'string' && typeof value !== 'number')) {
						throw new Error(`Invalid conditional save field: ${field}`);
					}
				}
			}
			const temp = { ...o };
			delete temp.id;

			query = Database.updateQuery(this.tableName(), temp, where);
		}

		query.id = modelId;
		query.modObject = o;

		return query;
	}

	public static userSideValidation(o: Record<string, unknown>) {
		if (typeof o.id === 'string' && !o.id.match(/^[a-f0-9]{32}$/)) {
			throw new Error('Validation error: ID must a 32-characters lowercase hexadecimal string');
		}

		const timestamps = ['user_updated_time', 'user_created_time'] as const;
		for (const k of timestamps) {
			if ((k in o) && (typeof o[k] !== 'number' || isNaN(o[k] as number) || (o[k] as number) < 0)) throw new Error('Validation error: user_updated_time and user_created_time must be numbers greater than 0');
		}

		const maxTitleLength = 4096;
		if (typeof o.title === 'string' && o.title.length > maxTitleLength) {
			throw new Error(`Validation error: title must be ${maxTitleLength} characters or less`);
		}

		// Null bytes break Joplin's serialised note format and can cause silent
		// truncation in some HTTP clients (notably React Native on iOS).
		const nul = String.fromCharCode(0);
		for (const k of Object.keys(o)) {
			const v = o[k];
			if (typeof v === 'string' && v.includes(nul)) {
				throw new Error(`Validation error: ${k} cannot contain a null byte`);
			}
		}
	}

	// eslint-disable-next-line @typescript-eslint/no-explicit-any -- o is any BaseItemEntity subclass being saved; subclasses override save() with stricter per-entity types
	public static async save(o: any, options: SaveOptions = null) {
		// When saving, there's a mutex per model ID. This is because the model returned from this function
		// is basically its input `o` (instead of being read from the database, for performance reasons).
		// This works well in general except if that model is saved simultaneously in two places. In that
		// case, the output won't be up-to-date and would cause for example display issues with out-dated
		// notes being displayed. This was an issue when notes were being synchronised while being decrypted
		// at the same time.

		const mutexRelease = await this.saveMutex(o).acquire();

		let output = null;

		// The try must cover everything after the mutex acquire: a throw from userSideValidation
		// or saveQuery would otherwise leak the mutex and hang every later save of the same item.
		try {
			options = this.modOptions(options);
			const isNew = this.isNew(o, options);
			options.isNew = isNew;

			// Diff saving is an optimisation which takes a new version of the item and an old one,
			// do a diff and save only this diff. IMPORTANT: When using this make sure that both
			// models have been normalised using ItemClass.filter()
			const isDiffSaving = options && options.oldItem && !options.isNew;

			if (isDiffSaving) {
				const newObject = BaseModel.diffObjects(options.oldItem, o);
				newObject.type_ = o.type_;
				newObject.id = o.id;
				o = newObject;
			}

			o = this.filter(o);

			if (options.userSideValidation) {
				this.userSideValidation(o);
			}

			let queries = [];
			const saveQuery = this.saveQuery(o, options);
			const modelId = saveQuery.id;

			queries.push(saveQuery);

			if (options.nextQueries && options.nextQueries.length) {
				queries = queries.concat(options.nextQueries);
			}

			if (options.expectedValues) {
				if (isNew || queries.length !== 1) throw new Error('Conditional saves require a single update query');
				// The condition and write must be one SQL statement. A read immediately
				// before the write still leaves a window for another editor or sync.
				const updated = await this.db().selectOne(`${saveQuery.sql} RETURNING id`, saveQuery.params);
				if (!updated) throw new StaleSaveError(`Item changed before it could be saved: ${modelId}`);
			} else {
				await this.db().transactionExecBatch(queries);
			}

			o = { ...o };
			if (modelId) o.id = modelId;
			if ('updated_time' in saveQuery.modObject) o.updated_time = saveQuery.modObject.updated_time;
			if ('created_time' in saveQuery.modObject) o.created_time = saveQuery.modObject.created_time;
			if ('user_updated_time' in saveQuery.modObject) o.user_updated_time = saveQuery.modObject.user_updated_time;
			if ('user_created_time' in saveQuery.modObject) o.user_created_time = saveQuery.modObject.user_created_time;
			o = this.addModelMd(o);

			if (isDiffSaving) {
				for (const n in options.oldItem) {
					if (!options.oldItem.hasOwnProperty(n)) continue;
					if (n in o) continue;
					o[n] = options.oldItem[n];
				}
			}

			output = this.filter(o);
		} finally {
			this.releaseSaveMutex(o, mutexRelease);
		}

		return output;
	}

	public static isNew(object: { id?: string }, options: { isNew?: boolean | 'auto' }) {
		if (options && 'isNew' in options) {
			// options.isNew can be "auto" too
			if (options.isNew === true) return true;
			if (options.isNew === false) return false;
		}

		return !object.id;
	}

	// eslint-disable-next-line @typescript-eslint/no-explicit-any -- models is an array of per-table entities; filter() casts SQL values to JS types in-place
	public static filterArray(models: any[]) {
		const output = [];
		for (let i = 0; i < models.length; i++) {
			output.push(this.filter(models[i]));
		}
		return output;
	}

	// eslint-disable-next-line @typescript-eslint/no-explicit-any -- See filterArray; iterates dynamically over entity fields
	public static filter(model: any) {
		if (!model) return model;

		const output = { ...model };
		if (this.hasField('is_locked') && output.hasOwnProperty('is_locked') && (output.is_locked === null || output.is_locked === undefined)) output.is_locked = 0;
		if (this.hasField('extracted_resource_ids') && output.hasOwnProperty('extracted_resource_ids') && (output.extracted_resource_ids === null || output.extracted_resource_ids === undefined)) output.extracted_resource_ids = '';

		for (const n in output) {
			if (!output.hasOwnProperty(n)) continue;

			// The SQLite database doesn't have booleans so cast everything to int
			if (output[n] === true) {
				output[n] = 1;
			} else if (output[n] === false) {
				output[n] = 0;
			} else {
				const t = this.fieldType(n, Database.TYPE_UNKNOWN);
				if (t === Database.TYPE_INT) {
					output[n] = !n ? 0 : parseInt(output[n], 10);
				}
			}
		}

		return output;
	}

	public static delete(id: string, options?: DeleteOptions) {
		if (!id) throw new Error('Cannot delete object without an ID');
		ActionLogger.from(options?.sourceDescription).log(ItemActionType.Delete, id);

		return this.db().exec(`DELETE FROM ${this.tableName()} WHERE id = ?`, [id]);
	}

	public static async batchDelete(ids: string[], options?: DeleteOptions) {
		if (!ids.length) return;
		if (options?.expectedValues) {
			if (ids.length !== 1 || options.idFieldName) throw new Error('Conditional deletion requires one item ID');
			const where = { ...options.expectedValues, id: ids[0] };
			for (const [field, value] of Object.entries(options.expectedValues)) {
				if (field === 'id' || !this.hasField(field) || (typeof value !== 'string' && typeof value !== 'number')) {
					throw new Error(`Invalid conditional delete field: ${field}`);
				}
			}
			const conditions = Object.keys(where).map(field => `${this.db().escapeField(field)} = ?`).join(' AND ');
			const deleted = await this.db().selectOne(
				`DELETE FROM ${this.db().escapeField(this.tableName())} WHERE ${conditions} RETURNING id`,
				Object.values(where),
			);
			if (!deleted) throw new StaleDeleteError(`Item changed before it could be deleted: ${ids[0]}`);
			ActionLogger.from(options.sourceDescription).log(ItemActionType.Delete, ids);
			return;
		}
		ActionLogger.from(options?.sourceDescription).log(ItemActionType.Delete, ids);

		options = this.modOptions(options);
		const idFieldName = options.idFieldName ? options.idFieldName : 'id';
		const sql = `DELETE FROM ${this.tableName()} WHERE ${idFieldName} IN (${this.escapeIdsForSql(ids)})`;
		await this.db().exec(sql);
	}

	public static db() {
		if (!this.db_) throw new Error('Accessing database before it has been initialised');
		return this.db_;
	}

	public static generateUuid() {
		return this.uuidGenerator();
	}

	public static setIdGenerator(generator: ()=> string) {
		const previous = this.uuidGenerator;
		this.uuidGenerator = generator;
		return previous;
	}
	// static isReady() {
	// 	return !!this.db_;
	// }
}

for (let i = 0; i < BaseModel.typeEnum_.length; i++) {
	const e = BaseModel.typeEnum_[i];
	(BaseModel as unknown as Record<string, ModelType>)[e[0]] = e[1];
}

export default BaseModel;
