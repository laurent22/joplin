import { createUserAndSession, beforeAllDb, afterAllTests, beforeEachDb, models, createItemTree, createResource, createNote, createItemTree3, db, tempDir, expectNotThrow, expectHttpError, dbSlave } from '../utils/testing/testUtils';
import { shareFolderWithUser } from '../utils/testing/shareApiUtils';
import { resourceBlobPath } from '../utils/joplinUtils';
import newModelFactory from './factory';
import { StorageDriverType } from '../utils/types';
import config from '../config';
import { msleep } from '../utils/time';
import loadStorageDriver from './items/storage/loadStorageDriver';
import { ErrorConflict, ErrorPayloadTooLarge, ErrorUnprocessableEntity } from '../utils/errors';
import { makeNoteSerializedBody } from '../utils/testing/serializedItems';
import { isSqlite } from '../db';
import { ModelType } from '@joplin/lib/BaseModel';
import { Item } from '../services/database/types';
import { NoteEntity } from '@joplin/lib/services/database/types';
import Logger, { LogLevel } from '@joplin/utils/Logger';

// Gives user1 access to a note shared by user2, and to their own private note with the same name. The API no longer
// allows getting into this state, but accounts that got into it before still have it.
const createSharedAndPrivateCopies = async () => {
	const { user: user1, session: session1 } = await createUserAndSession(1);
	const { user: user2, session: session2 } = await createUserAndSession(2);
	const noteId = '00000000000000000000000000000001';
	const name = `${noteId}.md`;

	const { share } = await shareFolderWithUser(session2.id, session1.id, '000000000000000000000000000000F1', [
		{ id: '000000000000000000000000000000F1', children: [{ id: noteId }] },
	]);
	const sharedItem = await models().item().loadByName(user2.id, name);

	const privateItem = await models().item().saveForUser(user1.id, {
		name,
		jop_id: noteId,
		jop_type: ModelType.Note,
		jop_parent_id: '000000000000000000000000000000F2',
		jop_share_id: '',
		content: Buffer.from(JSON.stringify({ title: 'original' })),
	});

	return { user1, user2, noteId, name, share, sharedItem, privateItem };
};

describe('ItemModel', () => {

	beforeAll(async () => {
		await beforeAllDb('ItemModel');
	});

	afterAll(async () => {
		await afterAllTests();
	});

	beforeEach(async () => {
		await beforeEachDb();
	});

	test('should find all items within a shared folder', async () => {
		const { user: user1, session: session1 } = await createUserAndSession(1);
		const { session: session2 } = await createUserAndSession(2);

		const resourceItem1 = await createResource(session1.id, { id: '000000000000000000000000000000E1' }, 'testing1');
		const resourceItem2 = await createResource(session1.id, { id: '000000000000000000000000000000E2' }, 'testing2');

		const { share } = await shareFolderWithUser(session1.id, session2.id, '000000000000000000000000000000F1', [
			{
				id: '000000000000000000000000000000F1',
				children: [
					{
						id: '00000000000000000000000000000001',
						title: 'note test 1',
						body: `[testing 1](:/${resourceItem1.jop_id}) [testing 2](:/${resourceItem2.jop_id})`,
					},
					{
						id: '00000000000000000000000000000002',
						title: 'note test 2',
						body: '',
					},
				],
			},
			{
				id: '000000000000000000000000000000F2',
				children: [],
			},
		]);

		await createNote(session2.id, { id: '00000000000000000000000000000003', parent_id: '000000000000000000000000000000F1' });

		{
			const shareUserIds = await models().share().allShareUserIds(share);
			const children = await models().item().sharedFolderChildrenItems(shareUserIds, '000000000000000000000000000000F1');

			expect(children.filter(c => !!c.jop_id).map(c => c.jop_id).sort()).toEqual([
				'00000000000000000000000000000001',
				'00000000000000000000000000000002',
				'00000000000000000000000000000003',
				'000000000000000000000000000000E1',
				'000000000000000000000000000000E2',
			].sort());

			expect(children.filter(c => !c.jop_id).map(c => c.name).sort()).toEqual([
				resourceBlobPath('000000000000000000000000000000E1'),
				resourceBlobPath('000000000000000000000000000000E2'),
			].sort());
		}

		{
			const children = await models().item().sharedFolderChildrenItems([user1.id], '000000000000000000000000000000F2');
			expect(children.map(c => c.jop_id).sort()).toEqual([].sort());
		}
	});

	test('should count items', async () => {
		const { user: user1 } = await createUserAndSession(1, true);

		await createItemTree(user1.id, '', {
			'000000000000000000000000000000F1': {
				'00000000000000000000000000000001': null,
			},
		});

		expect(await models().item().childrenCount(user1.id)).toBe(2);
	});

	test('should calculate the total size', async () => {
		const { user: user1 } = await createUserAndSession(1);
		const { user: user2 } = await createUserAndSession(2);
		const { user: user3 } = await createUserAndSession(3);

		await createItemTree3(user1.id, '', '', [
			{
				id: '000000000000000000000000000000F1',
				children: [
					{
						id: '00000000000000000000000000000001',
					},
				],
			},
		]);

		await createItemTree3(user2.id, '', '', [
			{
				id: '000000000000000000000000000000F2',
				children: [
					{
						id: '00000000000000000000000000000002',
					},
					{
						id: '00000000000000000000000000000003',
					},
				],
			},
		]);

		const folder1 = await models().item().loadByJopId(user1.id, '000000000000000000000000000000F1');
		const folder2 = await models().item().loadByJopId(user2.id, '000000000000000000000000000000F2');
		const note1 = await models().item().loadByJopId(user1.id, '00000000000000000000000000000001');
		const note2 = await models().item().loadByJopId(user2.id, '00000000000000000000000000000002');
		const note3 = await models().item().loadByJopId(user2.id, '00000000000000000000000000000003');

		const totalSize1 = await models().item().calculateUserTotalSize(user1.id);
		const totalSize2 = await models().item().calculateUserTotalSize(user2.id);
		const totalSize3 = await models().item().calculateUserTotalSize(user3.id);

		const expected1 = folder1.content_size + note1.content_size;
		const expected2 = folder2.content_size + note2.content_size + note3.content_size;
		const expected3 = 0;

		expect(totalSize1).toBe(expected1);
		expect(totalSize2).toBe(expected2);
		expect(totalSize3).toBe(expected3);

		await models().item().updateTotalSizes();
		expect((await models().user().load(user1.id)).total_item_size).toBe(totalSize1);
		expect((await models().user().load(user2.id)).total_item_size).toBe(totalSize2);
		expect((await models().user().load(user3.id)).total_item_size).toBe(totalSize3);
	});

	test('should not fail when a user account has been deleted', async () => {
		const { user: user1 } = await createUserAndSession(1);
		const { user: user2 } = await createUserAndSession(2);
		const { user: user3 } = await createUserAndSession(3);

		await createItemTree3(user1.id, '', '', [
			{
				id: '000000000000000000000000000000F1',
				children: [
					{
						id: '00000000000000000000000000000001',
					},
				],
			},
		]);

		await createItemTree3(user2.id, '', '', [
			{
				id: '000000000000000000000000000000F2',
				children: [
					{
						id: '00000000000000000000000000000002',
					},
					{
						id: '00000000000000000000000000000003',
					},
				],
			},
		]);

		await createItemTree3(user3.id, '', '', [
			{
				id: '000000000000000000000000000000F3',
				children: [
					{
						id: '00000000000000000000000000000004',
					},
					{
						id: '00000000000000000000000000000005',
					},
				],
			},
		]);

		await models().user().delete(user3.id);

		await expectNotThrow(async () => models().item().updateTotalSizes());
	});

	test('should update total size when an item is deleted', async () => {
		const { user: user1 } = await createUserAndSession(1);

		await createItemTree3(user1.id, '', '', [
			{
				id: '000000000000000000000000000000F1',
				children: [
					{
						id: '00000000000000000000000000000001',
					},
				],
			},
		]);

		const folder1 = await models().item().loadByJopId(user1.id, '000000000000000000000000000000F1');
		const note1 = await models().item().loadByJopId(user1.id, '00000000000000000000000000000001');

		await models().item().updateTotalSizes();

		expect((await models().user().load(user1.id)).total_item_size).toBe(folder1.content_size + note1.content_size);

		await models().item().delete(note1.id);

		await models().item().updateTotalSizes();

		expect((await models().user().load(user1.id)).total_item_size).toBe(folder1.content_size);
	});

	test('should load a shared item with its content once, whatever the number of users who have it', async () => {
		const { user: user1, session: session1 } = await createUserAndSession(1);
		const { session: session2 } = await createUserAndSession(2);

		await shareFolderWithUser(session1.id, session2.id, '000000000000000000000000000000F1', [
			{
				id: '000000000000000000000000000000F1',
				children: [
					{
						id: '00000000000000000000000000000001',
					},
				],
			},
		]);

		const note = await models().item().loadByJopId(user1.id, '00000000000000000000000000000001');
		const items = await models().item().loadWithContentMulti([note.id]);
		expect(items.length).toBe(1);
		expect(items[0].content.length).toBeGreaterThan(0);
	});

	test('should include shared items in total size calculation', async () => {
		const { user: user1, session: session1 } = await createUserAndSession(1);
		const { user: user2, session: session2 } = await createUserAndSession(2);
		const { user: user3 } = await createUserAndSession(3);

		await shareFolderWithUser(session1.id, session2.id, '000000000000000000000000000000F1', [
			{
				id: '000000000000000000000000000000F1',
				children: [
					{
						id: '00000000000000000000000000000001',
					},
				],
			},
			{
				id: '000000000000000000000000000000F2',
			},
		]);

		const folder1 = await models().item().loadByJopId(user1.id, '000000000000000000000000000000F1');
		const folder2 = await models().item().loadByJopId(user1.id, '000000000000000000000000000000F2');
		const note1 = await models().item().loadByJopId(user1.id, '00000000000000000000000000000001');

		const totalSize1 = await models().item().calculateUserTotalSize(user1.id);
		const totalSize2 = await models().item().calculateUserTotalSize(user2.id);
		const totalSize3 = await models().item().calculateUserTotalSize(user3.id);

		const expected1 = folder1.content_size + folder2.content_size + note1.content_size;
		const expected2 = folder1.content_size + note1.content_size;
		const expected3 = 0;

		expect(totalSize1).toBe(expected1);
		expect(totalSize2).toBe(expected2);
		expect(totalSize3).toBe(expected3);

		await models().item().updateTotalSizes();
		expect((await models().user().load(user1.id)).total_item_size).toBe(expected1);
		expect((await models().user().load(user2.id)).total_item_size).toBe(expected2);
		expect((await models().user().load(user3.id)).total_item_size).toBe(expected3);
	});

	test('should respect the hard item size limit', async () => {
		const { user: user1 } = await createUserAndSession(1);

		let models = newModelFactory(db(), dbSlave(), config());

		let result = await models.item().saveFromRawContent(user1, {
			body: Buffer.from('1234'),
			name: 'test1.txt',
		});

		const item = result['test1.txt'].item;

		config().itemSizeHardLimit = 3;
		models = newModelFactory(db(), dbSlave(), config());

		result = await models.item().saveFromRawContent(user1, {
			body: Buffer.from('1234'),
			name: 'test2.txt',
		});

		expect(result['test2.txt'].error.httpCode).toBe(ErrorPayloadTooLarge.httpCode);

		await expectHttpError(async () => models.item().loadWithContent(item.id), ErrorPayloadTooLarge.httpCode);

		config().itemSizeHardLimit = 1000;
		models = newModelFactory(db(), dbSlave(), config());

		await expectNotThrow(async () => models.item().loadWithContent(item.id));
	});

	test('should reject Joplin items whose fields contain a null byte', async () => {
		const { user: user1 } = await createUserAndSession(1);
		const factory = newModelFactory(db(), dbSlave(), config());

		const nul = String.fromCharCode(0);
		const noteId = '00000000000000000000000000000001';
		const body = makeNoteSerializedBody({
			id: noteId,
			title: 'topology',
			body: `Just a body with a null byte${nul} in the middle`,
		});

		const result = await factory.item().saveFromRawContent(user1, {
			name: `${noteId}.md`,
			body: Buffer.from(body),
		});

		expect(result[`${noteId}.md`].error).toBeTruthy();
		expect(result[`${noteId}.md`].error.httpCode).toBe(ErrorUnprocessableEntity.httpCode);
		expect(result[`${noteId}.md`].error.message).toMatch(/null byte/);
	});

	test('should accept non-Joplin binary uploads containing a null byte', async () => {
		const { user: user1 } = await createUserAndSession(1);
		const factory = newModelFactory(db(), dbSlave(), config());

		const nul = String.fromCharCode(0);
		const result = await factory.item().saveFromRawContent(user1, {
			name: 'binary.bin',
			body: Buffer.from(`some${nul}bytes`),
		});

		expect(result['binary.bin'].error).toBeNull();
		expect(result['binary.bin'].item).toBeTruthy();
	});

	const setupImportContentTest = async () => {
		const tempDir1 = await tempDir('storage1');
		const tempDir2 = await tempDir('storage2');

		const fromStorageConfig = {
			type: StorageDriverType.Filesystem,
			path: tempDir1,
		};

		const toStorageConfig = {
			type: StorageDriverType.Filesystem,
			path: tempDir2,
		};

		const fromModels = newModelFactory(db(), dbSlave(), {
			...config(),
			storageDriver: fromStorageConfig,
		});

		const toModels = newModelFactory(db(), dbSlave(), {
			...config(),
			storageDriver: toStorageConfig,
		});

		const fromDriver = await loadStorageDriver(fromStorageConfig, db(), dbSlave());
		const toDriver = await loadStorageDriver(toStorageConfig, db(), dbSlave());

		return {
			fromStorageConfig,
			toStorageConfig,
			fromModels,
			toModels,
			fromDriver,
			toDriver,
		};
	};

	test('should allow importing content to item storage', async () => {
		const { user: user1 } = await createUserAndSession(1);

		const {
			toStorageConfig,
			fromModels,
			fromDriver,
			toDriver,
		} = await setupImportContentTest();

		await fromModels.item().saveFromRawContent(user1, {
			body: Buffer.from(JSON.stringify({ 'version': 1 })),
			name: 'info.json',
		});

		const itemBefore = (await fromModels.item().all())[0];

		const fromContent = await fromDriver.read(itemBefore.id, { models: fromModels });

		expect(fromContent.toString()).toBe('{"version":1}');

		expect(itemBefore.content_storage_id).toBe(1);

		await msleep(2);

		const toModels = newModelFactory(db(), dbSlave(), {
			...config(),
			storageDriver: toStorageConfig,
		});

		const result = await toModels.item().saveFromRawContent(user1, {
			body: Buffer.from(JSON.stringify({ 'version': 2 })),
			name: 'info2.json',
		});

		const itemBefore2 = result['info2.json'].item;

		await fromModels.item().importContentToStorage(toStorageConfig);

		const itemAfter = (await fromModels.item().all()).find(it => it.id === itemBefore.id);
		expect(itemAfter.content_storage_id).toBe(2);
		expect(itemAfter.updated_time).toBe(itemBefore.updated_time);

		// Just check the second item has not been processed since it was
		// already on the right storage
		const itemAfter2 = (await fromModels.item().all()).find(it => it.id === itemBefore2.id);
		expect(itemAfter2.content_storage_id).toBe(2);
		expect(itemAfter2.updated_time).toBe(itemBefore2.updated_time);

		const toContent = await toDriver.read(itemAfter.id, { models: fromModels });

		expect(toContent.toString()).toBe(fromContent.toString());
	});

	test('should skip large items when importing content to item storage', async () => {
		const { user: user1 } = await createUserAndSession(1);

		const {
			toStorageConfig,
			fromModels,
			fromDriver,
			toDriver,
		} = await setupImportContentTest();

		const result = await fromModels.item().saveFromRawContent(user1, {
			body: Buffer.from(JSON.stringify({ 'version': 1 })),
			name: 'info.json',
		});

		const itemId = result['info.json'].item.id;

		expect(await fromDriver.exists(itemId, { models: fromModels })).toBe(true);

		await fromModels.item().importContentToStorage(toStorageConfig, {
			maxContentSize: 1,
		});

		expect(await toDriver.exists(itemId, { models: fromModels })).toBe(false);

		await fromModels.item().importContentToStorage(toStorageConfig, {
			maxContentSize: 999999,
		});

		expect(await toDriver.exists(itemId, { models: fromModels })).toBe(true);
	});

	test('should delete the database item content', async () => {
		if (isSqlite(db())) {
			expect(1).toBe(1);
			return;
		}

		const { user: user1 } = await createUserAndSession(1);

		await createItemTree3(user1.id, '', '', [
			{
				id: '000000000000000000000000000000F1',
				children: [
					{ id: '00000000000000000000000000000001' },
				],
			},
		]);

		const folder1 = await models().item().loadByName(user1.id, '000000000000000000000000000000F1.md');
		const note1 = await models().item().loadByName(user1.id, '00000000000000000000000000000001.md');

		await msleep(1);

		expect(await models().item().dbContent(folder1.id)).not.toEqual(Buffer.from(''));
		expect(await models().item().dbContent(note1.id)).not.toEqual(Buffer.from(''));

		await models().item().deleteDatabaseContentColumn({ batchSize: 1 });

		const folder1_v2 = await models().item().loadByName(user1.id, '000000000000000000000000000000F1.md');
		const note1_v2 = await models().item().loadByName(user1.id, '00000000000000000000000000000001.md');

		expect(folder1.updated_time).toBe(folder1_v2.updated_time);
		expect(note1.updated_time).toBe(note1_v2.updated_time);

		expect(await models().item().dbContent(folder1.id)).toEqual(Buffer.from(''));
		expect(await models().item().dbContent(note1.id)).toEqual(Buffer.from(''));
	});

	test('should delete the database item content - maxProcessedItems handling', async () => {
		if (isSqlite(db())) {
			expect(1).toBe(1);
			return;
		}

		const { user: user1 } = await createUserAndSession(1);

		await createItemTree3(user1.id, '', '', [
			{
				id: '000000000000000000000000000000F1',
				children: [
					{ id: '00000000000000000000000000000001' },
					{ id: '00000000000000000000000000000002' },
					{ id: '00000000000000000000000000000003' },
					{ id: '00000000000000000000000000000004' },
				],
			},
		]);

		await models().item().deleteDatabaseContentColumn({ batchSize: 2, maxProcessedItems: 4 });

		const itemIds = (await models().item().all()).map(it => it.id);
		const contents = await Promise.all([
			models().item().dbContent(itemIds[0]),
			models().item().dbContent(itemIds[1]),
			models().item().dbContent(itemIds[2]),
			models().item().dbContent(itemIds[3]),
			models().item().dbContent(itemIds[4]),
		]);

		const emptyOnes = contents.filter(c => c.toString() === '');
		expect(emptyOnes.length).toBe(4);
	});

	// Case where an item is orphaned by the associated user has since then been
	// deleted.
	test('should process orphaned items - 1', async () => {
		const { user: user1 } = await createUserAndSession(1);
		const { user: user2 } = await createUserAndSession(2);

		await createItemTree3(user1.id, '', '', [
			{
				id: '000000000000000000000000000000F1',
			},
		]);

		await createItemTree3(user2.id, '', '', [
			{
				id: '000000000000000000000000000000F2',
			},
		]);

		await db()('users').where('id', '=', user1.id).delete();
		await db()('user_items').where('user_id', '=', user1.id).delete();

		expect(await models().item().count()).toBe(2);

		await models().item().processOrphanedItems();

		expect(await models().item().count()).toBe(1);

		const item = await models().item().all();
		expect(item[0].name).toBe('000000000000000000000000000000F2.md');
	});

	// Case where an item is orphaned and the associated user is still present.
	test('should process orphaned items - 2', async () => {
		const { user: user1 } = await createUserAndSession(1);
		const { user: user2 } = await createUserAndSession(2);

		await createItemTree3(user1.id, '', '', [
			{
				id: '000000000000000000000000000000F1',
			},
		]);

		await createItemTree3(user2.id, '', '', [
			{
				id: '000000000000000000000000000000F2',
			},
		]);

		await db()('user_items').where('user_id', '=', user1.id).delete();

		expect(await models().userItem().count()).toBe(1);

		await models().item().processOrphanedItems();

		expect(await models().item().count()).toBe(2);
		expect(await models().userItem().count()).toBe(2);

		expect((await models().userItem().byUserId(user1.id)).length).toBe(1);
		expect((await models().userItem().byUserId(user2.id)).length).toBe(1);
	});

	test('should process orphaned items in batches', async () => {
		const { user: user1 } = await createUserAndSession(1);

		await createItemTree3(user1.id, '', '', [
			{ id: '000000000000000000000000000000F1' },
			{ id: '000000000000000000000000000000F2' },
			{ id: '000000000000000000000000000000F3' },
			{ id: '000000000000000000000000000000F4' },
			{ id: '000000000000000000000000000000F5' },
		]);

		await db()('user_items').where('user_id', '=', user1.id).delete();

		expect(await models().item().count()).toBe(5);
		expect(await models().userItem().count()).toBe(0);

		// Process with batch size of 2 - should require 3 batches to process all 5 items
		await models().item().processOrphanedItems({ batchSize: 2 });

		expect(await models().item().count()).toBe(5);
		expect(await models().userItem().count()).toBe(5);
		expect((await models().userItem().byUserId(user1.id)).length).toBe(5);
	});

	test('should process orphaned items mixed with valid items across batches', async () => {
		const { user: user1 } = await createUserAndSession(1);
		const { user: user2 } = await createUserAndSession(2);

		await createItemTree3(user1.id, '', '', [
			{ id: '000000000000000000000000000000F1' },
		]);

		await createItemTree3(user2.id, '', '', [
			{ id: '000000000000000000000000000000F2' },
			{ id: '000000000000000000000000000000F3' },
			{ id: '000000000000000000000000000000F4' },
			{ id: '000000000000000000000000000000F5' },
		]);

		const f4 = await models().item().loadByJopId(user2.id, '000000000000000000000000000000F4');
		await db()('user_items').where('item_id', '=', f4.id).delete();
		await db()('users').where('id', '=', user1.id).delete();
		await db()('user_items').where('user_id', '=', user1.id).delete();

		await models().item().processOrphanedItems({ batchSize: 2 });

		const items = await models().item().all();
		expect(items.map(i => i.name).sort()).toEqual([
			'000000000000000000000000000000F2.md',
			'000000000000000000000000000000F3.md',
			'000000000000000000000000000000F4.md',
			'000000000000000000000000000000F5.md',
		]);
		expect((await models().userItem().byUserId(user2.id)).length).toBe(4);
	});

	test('should return multiple item contents', async () => {
		const { user: user1 } = await createUserAndSession(1);

		await createItemTree3(user1.id, '', '', [
			{
				id: '000000000000000000000000000000F1',
				title: 'Folder 1',
				children: [
					{
						id: '00000000000000000000000000000001',
						title: 'Note 1',
					},
					{
						id: '00000000000000000000000000000002',
						title: 'Note 2',
					},
				],
			},
		]);

		const itemIds = (await models().item().all()).map(i => i.id);
		const items = await models().item().loadWithContentMulti(itemIds);

		const jopItems = items.map(it => models().item().itemToJoplinItem(it));
		expect(jopItems.map(it => it.title).sort()).toEqual(['Folder 1', 'Note 1', 'Note 2']);
	});

	test('should allow ignoring no-op deletions', async () => {
		await createUserAndSession(1);

		await expect((async () => {
			await models().item().delete('00000000000000000000000000000003', { allowNoOp: false });
		})()).rejects.toThrow();

		await models().item().delete('00000000000000000000000000000003', { allowNoOp: true });
	});

	test('itemToJoplinItem should default deleted_time to 0 when the item content has none', async () => {
		const makeRow = (content: object): Item => ({
			jop_type: ModelType.Note,
			content: Buffer.from(JSON.stringify(content)),
		});

		const oldNote = models().item().itemToJoplinItem(makeRow({ type_: ModelType.Note, title: 'Ping' }));
		expect(oldNote.deleted_time).toBe(0);

		const trashedNote = models().item().itemToJoplinItem(makeRow({ type_: ModelType.Note, title: 'Ping', deleted_time: 123 }));
		expect(trashedNote.deleted_time).toBe(123);
	});

	test('should update the item when it was created by a concurrent request', async () => {
		const { user: user1 } = await createUserAndSession(1);

		// Simulates a client retrying an upload while the original request is still being
		// processed: the item does not exist when the caller checks for it, but does by the
		// time it is inserted.
		const name = `.resource/${'a'.repeat(32)}`;

		await models().item().saveForUser(user1.id, {
			name,
			content: Buffer.from('original'),
		});

		const logSpy = jest.spyOn(Logger.prototype, 'log');

		const savedItem = await models().item().saveForUser(user1.id, {
			name,
			content: Buffer.from('retried'),
		});

		// The recovered constraint error must not be logged, as it counts towards error alerts
		expect(logSpy.mock.calls.filter(call => call[0] === LogLevel.Error)).toEqual([]);
		logSpy.mockRestore();

		const allItems = await models().item().all();
		expect(allItems.length).toBe(1);
		expect(savedItem.id).toBe(allItems[0].id);

		const content = await models().item().loadWithContent(savedItem.id);
		expect(content.content.toString()).toBe('retried');
	});

	test('should not update an orphaned item when the unique constraint fails', async () => {
		const { user: user1 } = await createUserAndSession(1);
		const name = `.resource/${'a'.repeat(32)}`;

		const orphanedItem = await models().item().saveForUser(user1.id, { name, content: Buffer.from('original') });
		await db()('user_items').where('item_id', '=', orphanedItem.id).delete();

		await expectHttpError(async () => models().item().saveForUser(user1.id, { name, content: Buffer.from('retried') }), ErrorConflict.httpCode);
	});

	test('should not change the item type when it was created by a concurrent request', async () => {
		const { user: user1 } = await createUserAndSession(1);
		const name = `${'a'.repeat(32)}.md`;

		const item = await models().item().saveForUser(user1.id, { name, jop_type: ModelType.Note, content: Buffer.from('') });

		await expectHttpError(async () => models().item().saveForUser(user1.id, { name, jop_type: ModelType.Folder, content: Buffer.from('') }), ErrorUnprocessableEntity.httpCode);
		expect((await models().item().load(item.id)).jop_type).toBe(ModelType.Note);
	});

	test('should pick the same item consistently when a user has access to several items with the same name', async () => {
		const { user1, noteId, name, share, sharedItem, privateItem } = await createSharedAndPrivateCopies();

		const upload = async (shareId: string, title: string) => {
			await msleep(2);
			await models().item().saveFromRawContent(user1, { name, body: Buffer.from(makeNoteSerializedBody({ id: noteId, share_id: shareId, title })) });
		};
		const titleOf = async (itemId: string) => (await models().item().loadAsJoplinItem<NoteEntity>(itemId)).title;

		await upload(share.id, 'shared copy');
		expect(await titleOf(sharedItem.id)).toBe('shared copy');
		expect((await models().item().load(privateItem.id)).jop_share_id).toBe('');
		expect((await models().item().loadByName(user1.id, name)).id).toBe(sharedItem.id);

		await upload('', 'private copy');
		expect(await titleOf(privateItem.id)).toBe('private copy');
		expect(await titleOf(sharedItem.id)).toBe('shared copy');
		expect((await models().item().load(sharedItem.id)).jop_share_id).toBe(share.id);
		expect((await models().item().loadByName(user1.id, name)).id).toBe(privateItem.id);
	});

	test('should update the user\'s own item when a concurrent request created it and the user has access to another item with the same name', async () => {
		const { user1, user2, name, sharedItem, privateItem } = await createSharedAndPrivateCopies();
		await msleep(2);
		await models().item().saveForUser(user2.id, { id: sharedItem.id, content: Buffer.from('shared') });

		const savedItem = await models().item().saveForUser(user1.id, { name, content: Buffer.from('retried') });

		expect(savedItem.id).toBe(privateItem.id);
		expect((await models().item().load(sharedItem.id)).owner_id).toBe(user2.id);
	});

	test('should only find the user\'s own items for names that cannot be shared', async () => {
		const { user1, user2, name, sharedItem, privateItem } = await createSharedAndPrivateCopies();
		const ownInfo = await models().item().saveForUser(user1.id, { name: 'info.json', content: Buffer.from('user1') });
		await msleep(2);
		const otherInfo = await models().item().saveForUser(user2.id, { name: 'info.json', content: Buffer.from('user2') });
		// The API no longer allows sharing such files, but accounts shared before that may still have access to them
		await db()('user_items').insert({ user_id: user1.id, item_id: otherInfo.id, created_time: Date.now(), updated_time: Date.now() });

		const items = await models().item().loadByNames(user1.id, ['info.json', name]);

		expect(items.map(i => i.id).sort()).toEqual([ownInfo.id, sharedItem.id, privateItem.id].sort());
		expect((await models().item().loadByName(user1.id, 'info.json')).id).toBe(ownInfo.id);
	});

});
