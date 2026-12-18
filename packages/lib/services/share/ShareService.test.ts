import { newlyPublishedConfirmations } from '../synchronizer/utils/plaintextUploadHeldBackItems';
import Note from '../../models/Note';
import { createFolderTree, encryptionService, loadEncryptionMasterKey, msleep, resourceService, setupDatabaseAndSynchronizer, simulateReadOnlyShareEnv, supportDir, switchClient, synchronizer, synchronizerStart, withLogLevel } from '../../testing/test-utils';
import ShareService, { ApiShare, PublicKeyStatus, UserPublicKeyResponse } from './ShareService';
import { ShareType, StateShare } from './reducer';
import { NoteEntity, ResourceEntity } from '../database/types';
import Folder from '../../models/Folder';
import { localSyncInfo, setEncryptionEnabled, setPpk } from '../synchronizer/syncInfoUtils';
import { generateKeyPair, mkReencryptFromPasswordToPublicKey, PublicPrivateKeyPair } from '../e2ee/ppk/ppk';
import MasterKey from '../../models/MasterKey';
import { MasterKeyEntity } from '../e2ee/types';
import { generateMasterKeyAndEnableEncryption, loadMasterKeysFromSettings, setupAndEnableEncryption, updateMasterPassword } from '../e2ee/utils';
import Logger, { LogLevel } from '@joplin/utils/Logger';
import shim from '../../shim';
import Resource from '../../models/Resource';
import { readFile } from 'fs-extra';
import BaseItem from '../../models/BaseItem';
import ResourceService from '../ResourceService';
import Setting from '../../models/Setting';
import { ModelType } from '../../BaseModel';
import { remoteNotesFoldersResources } from '../../testing/test-utils-synchronizer';
import mockShareService from '../../testing/share/mockShareService';
import JoplinError from '../../JoplinError';

const testImagePath = `${supportDir}/photo.jpg`;


const mockServiceForNoteSharing = () => {
	return mockShareService({
		getShares: async () => {
			return { items: [] };
		},
		postShares: async () => null,
		getShareInvitations: async () => null,
	});
};

describe('ShareService', () => {

	jest.retryTimes(2);

	let previousShareService: ShareService;

	beforeEach(async () => {
		await setupDatabaseAndSynchronizer(1);
		await switchClient(1);
		previousShareService = BaseItem.shareService_;
	});

	afterEach(() => {
		BaseItem.shareService_ = previousShareService;
		Resource.shareService_ = null;
	});

	it('should not change the note user timestamps when sharing or unsharing', async () => {
		let note = await Note.save({});
		const service = mockServiceForNoteSharing();
		await msleep(1);
		await service.shareNote(note.id, false);

		function checkTimestamps(previousNote: NoteEntity, newNote: NoteEntity) {
			// After sharing or unsharing, only the updated_time property should
			// be updated, for sync purposes. All other timestamps shouldn't
			// change.
			expect(previousNote.user_created_time).toBe(newNote.user_created_time);
			expect(previousNote.user_updated_time).toBe(newNote.user_updated_time);
			expect(previousNote.updated_time < newNote.updated_time).toBe(true);
			expect(previousNote.created_time).toBe(newNote.created_time);
		}

		{
			const noteReloaded = await Note.load(note.id);
			checkTimestamps(note, noteReloaded);
			note = noteReloaded;
		}

		await msleep(1);
		await service.unshareNote(note.id);

		{
			const noteReloaded = await Note.load(note.id);
			checkTimestamps(note, noteReloaded);
		}
	});

	it('should not encrypt items that are shared', async () => {
		const folder = await Folder.save({});
		const note = await Note.save({ parent_id: folder.id });
		await shim.attachFileToNote(note, testImagePath);

		const service = mockServiceForNoteSharing();

		setEncryptionEnabled(true);
		await loadEncryptionMasterKey();

		await synchronizerStart();

		let previousBlobUpdatedTime = Infinity;
		{
			const allItems = await remoteNotesFoldersResources();
			expect(allItems.map(it => it.encryption_applied)).toEqual([1, 1, 1]);
			previousBlobUpdatedTime = allItems.find(it => it.type_ === ModelType.Resource).blob_updated_time;
		}

		await service.shareNote(note.id, false);
		await msleep(1);
		await Folder.updateAllShareIds(resourceService(), []);

		synchronizer().confirmPlaintextUploads(await newlyPublishedConfirmations([note.id], (await Resource.all()).map(r => r.id)));
		await synchronizerStart();

		{
			const allItems = await remoteNotesFoldersResources();
			expect(allItems.find(it => it.type_ === ModelType.Note).encryption_applied).toBe(0);
			expect(allItems.find(it => it.type_ === ModelType.Folder).encryption_applied).toBe(1);

			const resource: ResourceEntity = allItems.find(it => it.type_ === ModelType.Resource);
			expect(resource.encryption_applied).toBe(0);

			// Indicates that both the metadata and blob have been decrypted on
			// the sync target.
			expect(resource.blob_updated_time).toBe(resource.updated_time);
			expect(resource.blob_updated_time).toBeGreaterThan(previousBlobUpdatedTime);
		}
	});

	function testShareFolderService(extraExecHandlers: Record<string, (query: unknown, body: unknown)=> unknown> = {}) {
		let nextShareId = 1;
		let shares: ApiShare[] = [];
		const toApiOutput = ({ master_key_id, ...share }: ApiShare) => (
			// Drop `master_key_id: ''` to match the API
			master_key_id ? { ...share, master_key_id } : share
		);
		const shareByFolderId = (folderId: string) => {
			return shares.find(share => share.folder_id === folderId);
		};

		return mockShareService({
			onExec: async (method: string, path: string, query: Record<string, unknown>, body: unknown) => {
				if (extraExecHandlers[`${method} ${path}`]) return extraExecHandlers[`${method} ${path}`](query, body);

				if (method === 'GET' && path === 'api/shares') {
					return {
						items: shares.map(toApiOutput),
					};
				}

				if (method === 'POST' && path === 'api/shares') {
					const b = body as { folder_id: string; master_key_id: string };
					// Return the existing share, if it exists. This is to match the behavior
					// of Joplin Server.
					const existingShare = shareByFolderId(b.folder_id);
					if (existingShare) {
						return toApiOutput(existingShare);
					}

					// Use a predictable ID:
					const id = `share_${nextShareId++}`;

					const share = {
						id,
						type: ShareType.Folder,
						master_key_id: b.master_key_id,
						folder_id: b.folder_id,
					};
					shares.push(share);
					return toApiOutput(share);
				}

				if (method === 'DELETE' && path.startsWith('api/shares/')) {
					const id = path.replace(/^api\/shares\//, '');
					shares = shares.filter(share => share.id !== id);
					return undefined;
				}

				throw new Error(`Unhandled: ${method} ${path}`);
			},
		});
	}

	const useShareService = (service: ShareService) => {
		BaseItem.shareService_ = service;
		Resource.shareService_ = service;
	};

	const expectNotUploadedUnencrypted = async (itemId: string) => {
		const unencryptedRemoteItems = (await remoteNotesFoldersResources()).filter(item => item.id === itemId && !item.encryption_applied);
		expect(unencryptedRemoteItems.map(item => item.id)).toEqual([]);
	};

	const prepareNoteFolderResource = async () => {
		const folder = await Folder.save({});
		let note = await Note.save({ parent_id: folder.id });
		note = await shim.attachFileToNote(note, testImagePath);
		const resourceId = (await Note.linkedResourceIds(note.body))[0];
		const resource = await Resource.load(resourceId);

		await resourceService().indexNoteResources();

		return { folder, note, resource };
	};

	async function testShareFolder(service: ShareService) {
		const { folder, note, resource } = await prepareNoteFolderResource();
		const share = await service.shareFolder(folder.id);
		expect(share.id).toBe('share_1');
		expect((await Folder.load(folder.id)).share_id).toBe('share_1');
		expect((await Note.load(note.id)).share_id).toBe('share_1');
		expect((await Resource.load(resource.id)).share_id).toBe('share_1');

		return { share, folder, note, resource };
	}

	it('should share a folder', async () => {
		await testShareFolder(testShareFolderService());
	});

	it('should share a folder - E2EE', async () => {
		const masterKey = await loadEncryptionMasterKey();
		await setupAndEnableEncryption(encryptionService(), masterKey, '111111');
		const ppk = await generateKeyPair(encryptionService(), '111111');
		setPpk(ppk);

		const shareService = testShareFolderService();

		expect(await MasterKey.count()).toBe(1);

		let { folder, note, resource } = await prepareNoteFolderResource();

		BaseItem.shareService_ = shareService;
		Resource.shareService_ = shareService;

		await shareService.shareFolder(folder.id);

		await Folder.updateAllShareIds(resourceService(), []);

		// The share service should automatically create a new encryption key
		// specifically for that shared folder
		expect(await MasterKey.count()).toBe(2);

		folder = await Folder.load(folder.id);
		note = await Note.load(note.id);
		resource = await Resource.load(resource.id);

		// The key that is not the master key is the folder key
		const folderKey = (await MasterKey.all()).find(mk => mk.id !== masterKey.id);

		// Double-check that it's going to encrypt the folder using the shared
		// key (and not the user's own master key)
		expect(folderKey.id).not.toBe(masterKey.id);
		expect(folder.master_key_id).toBe(folderKey.id);

		await loadMasterKeysFromSettings(encryptionService());

		try {
			const serializedNote = await Note.serializeForSync(note);
			expect(serializedNote).toContain(folderKey.id);

			// The resource should be encrypted using the above key (if it is,
			// the key ID will be in the header).
			const result = await Resource.fullPathForSyncUpload(resource);
			const content = await readFile(result.path, 'utf8');
			expect(content).toContain(folderKey.id);

			{
				await synchronizerStart();
				const remoteItems = await remoteNotesFoldersResources();
				expect(remoteItems.map(it => it.encryption_applied)).toEqual([1, 1, 1]);
			}
		} finally {
			BaseItem.shareService_ = shareService;
			Resource.shareService_ = null;
		}
	});

	it.each([false, true])('should add a recipient (public key passed as argument: %j)', async (publicKeyInOptions) => {
		setEncryptionEnabled(true);
		await updateMasterPassword('', '111111');
		const ppk = await generateKeyPair(encryptionService(), '111111');
		setPpk(ppk);
		const recipientPpk = await generateKeyPair(encryptionService(), '222222');
		expect(ppk.id).not.toBe(recipientPpk.id);

		let uploadedEmail = '';
		let uploadedMasterKey: MasterKeyEntity = null;
		let fetchedPublicKey = false;

		const service = testShareFolderService({
			'GET api/users/toto%40example.com/public_key': async (_query, _body) => {
				fetchedPublicKey = true;
				return recipientPpk;
			},
			'POST api/shares/share_1/users': async (_query, body) => {
				const b = body as { email: string; master_key: string };
				uploadedEmail = b.email;
				uploadedMasterKey = JSON.parse(b.master_key);
			},
		});

		const { share } = await testShareFolder(service);

		await service.addShareRecipient({
			shareId: share.id,
			masterKeyId: share.master_key_id,
			recipientEmail: 'toto@example.com',
			permissions: { can_read: 1, can_write: 1 },
			publicKey: publicKeyInOptions ? { ...recipientPpk, privateKey: undefined } : undefined,
		});

		expect(uploadedEmail).toBe('toto@example.com');

		const content = JSON.parse(uploadedMasterKey.content);
		expect(recipientPpk.id).toBe(content.ppkId);

		// If a public key was passed as an option, addShareRecipient should not attempt to fetch
		expect(fetchedPublicKey).toBe(!publicKeyInOptions);
	});

	it('should not update the folder\'s master_key_id when shareFolder is called multiple times', async () => {
		await generateMasterKeyAndEnableEncryption(encryptionService(), 'testing!');
		const ppk = await generateKeyPair(encryptionService(), '111111');
		setPpk(ppk);

		expect(localSyncInfo().e2ee).toBe(true);
		expect(localSyncInfo().masterKeys).toHaveLength(1);

		const service = testShareFolderService();
		const { share, folder } = await testShareFolder(service);
		// Should have created a new master key for the share
		expect(localSyncInfo().masterKeys).toHaveLength(2);
		expect(
			localSyncInfo().masterKeys.some(key => key.id === share.master_key_id),
		).toBe(true);

		// Sharing an already-shared folder should keep the existing key:
		const share2 = await service.shareFolder(folder.id);
		expect(share2.master_key_id).toBe(share.master_key_id);
		expect(await Folder.load(folder.id)).toHaveProperty('master_key_id', share.master_key_id);
		// Should not have added a new master key
		expect(localSyncInfo().masterKeys).toHaveLength(2);
	});

	// On CI this test can randomly throw "Exceeded timeout of 90000 ms for a
	// test." because of the multiple RSA key generation and master key
	// encryption steps. Increase the timeout as a backstop in addition to the
	// suite-level `jest.retryTimes(2)`.
	it('should use a different master key when folders are unshared, then shared again', async () => {
		await generateMasterKeyAndEnableEncryption(encryptionService(), 'testing!');
		const ppk = await generateKeyPair(encryptionService(), '111111');
		setPpk(ppk);

		const service = testShareFolderService();
		const { share, folder } = await testShareFolder(service);
		await service.refreshShares();
		await service.unshareFolder(folder.id);
		const share2 = await service.shareFolder(folder.id);

		expect(share2.master_key_id).toBeTruthy();
		expect(share2.folder_id).toBe(folder.id);
		expect(share.master_key_id).not.toBe(share2.master_key_id);
	}, 60000 * 5);

	it('should leave folders that are no longer with the user', async () => {
		// `checkShareConsistency` will emit a warning so we need to silent it
		// in tests.
		const previousLogLevel = Logger.globalLogger.setLevel(LogLevel.Error);

		// checkShareConsistency only runs when the sync target supports
		// sharing (Joplin Server/Cloud).
		Setting.setValue('sync.target', 9);

		const service = testShareFolderService({
			'GET api/shares': async (_query, _body) => {
				return {
					items: [],
					has_more: false,
				};
			},
		});

		const folder = await Folder.save({ share_id: 'nolongershared' });
		await service.checkShareConsistency();
		expect(await Folder.load(folder.id)).toBeFalsy();

		Logger.globalLogger.setLevel(previousLogLevel);
	});

	it('should skip share consistency check when not using a share-compatible sync target', async () => {
		// Simulate a non-Joplin Server sync target (e.g. WebDAV = 6).
		// This reproduces the scenario where a user previously used Joplin
		// Server (which set share_id on folders), then switched to WebDAV.
		// checkShareConsistency() should not attempt to call the Joplin
		// Server API since we are no longer on a share-capable sync target.
		Setting.setValue('sync.target', 6);

		const service = mockShareService({
			onExec: async () => {
				throw new Error('Should not call the API when share is not enabled');
			},
		});

		// Create a folder with a stale share_id leftover from Joplin Server
		const folder = await Folder.save({ share_id: 'stale_share_id' });

		// This should not throw or attempt any API calls
		await service.checkShareConsistency();

		// The folder should still exist since we cannot verify shares
		// without a Joplin Server API connection
		expect(await Folder.load(folder.id)).toBeTruthy();
	});

	it('should leave a shared folder', async () => {
		const folder1 = await createFolderTree('', [
			{
				title: 'folder 1',
				children: [
					{
						title: 'note 1',
					},
					{
						title: 'note 2',
					},
					{
						title: 'folder 2',
						children: [
							{ title: 'note 3' },
						],
					},
				],
			},
		]);

		const resourceService = new ResourceService();
		await Folder.save({ id: folder1.id, share_id: '123456789' });
		await Folder.updateAllShareIds(resourceService, []);

		const cleanup = simulateReadOnlyShareEnv('123456789');

		const shareService = testShareFolderService();
		await shareService.leaveSharedFolder(folder1.id, 'somethingrandom');

		expect(await Folder.count()).toBe(0);
		expect(await Note.count()).toBe(0);

		const deletedItems = await BaseItem.deletedItems(Setting.value('sync.target'));

		expect(deletedItems.length).toBe(1);
		expect(deletedItems[0].item_type).toBe(ModelType.Folder);
		expect(deletedItems[0].item_id).toBe(folder1.id);

		cleanup();
	});

	it('should not return a published folder share when looking up a regular folder share', async () => {
		const service = mockShareService({
			getShares: async () => ({
				items: [{
					id: 'share1',
					type: ShareType.PublishedFolder,
					folder_id: 'folder1',
					note_id: '',
					master_key_id: '',
				}],
			}),
			postShares: async () => null,
			getShareInvitations: async () => ({ items: [] }),
		});

		await service.refreshShares();

		expect(service.folderShare('folder1')).toBeUndefined();
	});

	it('should unpublish a folder and all its children', async () => {
		const folderA = await Folder.save({ title: 'folder A' });
		const folderB = await Folder.save({ title: 'folder B', parent_id: folderA.id });
		const noteA = await Note.save({ title: 'note A', parent_id: folderA.id });
		const noteB = await Note.save({ title: 'note B', parent_id: folderB.id });

		let serverShares: StateShare[] = [];
		const deletedShareIds: string[] = [];
		const service = mockShareService({
			onExec: async (method, path) => {
				if (method === 'GET' && path === 'api/shares') {
					return { items: serverShares };
				}
				if (method === 'POST' && path === 'api/shares') {
					const share: StateShare = {
						id: 'published-folder-a',
						type: ShareType.PublishedFolder,
						folder_id: folderA.id,
						note_id: '',
						master_key_id: '',
					};
					serverShares.push(share);
					return share;
				}
				if (method === 'DELETE' && path.startsWith('api/shares/')) {
					const shareId = path.substring('api/shares/'.length);
					deletedShareIds.push(shareId);
					serverShares = serverShares.filter(share => share.id !== shareId);
					return null;
				}
				throw new Error(`Unhandled: ${method} ${path}`);
			},
		});

		await service.publishFolder(folderA.id);
		await Folder.save({ id: folderA.id, is_shared: 1 });
		await Folder.save({ id: folderB.id, is_shared: 1 });
		await Note.save({ id: noteA.id, parent_id: folderA.id, is_shared: 1 });
		await Note.save({ id: noteB.id, parent_id: folderB.id, is_shared: 1 });

		expect((await Folder.load(folderA.id)).is_shared).toBe(1);
		expect((await Folder.load(folderB.id)).is_shared).toBe(1);
		expect((await Note.load(noteA.id)).is_shared).toBe(1);
		expect((await Note.load(noteB.id)).is_shared).toBe(1);

		await service.unpublishFolder(folderA.id);

		expect(deletedShareIds).toEqual(['published-folder-a']);
		expect((await Folder.load(folderA.id)).is_shared).toBe(0);
		expect((await Folder.load(folderB.id)).is_shared).toBe(0);
		expect((await Note.load(noteA.id)).is_shared).toBe(0);
		expect((await Note.load(noteB.id)).is_shared).toBe(0);
	});

	it('should recover if app closes while unpublishing a folder', async () => {
		const folder = await Folder.save({ title: 'folder' });
		const note = await Note.save({ title: 'note', parent_id: folder.id });
		const share = {
			id: 'published-folder',
			type: ShareType.PublishedFolder,
			folder_id: folder.id,
		};
		let serverShares = [share];
		const service = mockShareService({
			onExec: async (method, path) => {
				if (method === 'GET' && path === 'api/shares') return { items: serverShares };
				if (method === 'DELETE' && path === `api/shares/${share.id}`) {
					serverShares = [];
					return null;
				}
				throw new Error(`Unhandled: ${method} ${path}`);
			},
		});

		await service.refreshShares();
		await Folder.save({ id: folder.id, is_shared: 1 });
		await Note.save({ id: note.id, parent_id: folder.id, is_shared: 1 });

		const updateShareStatusSpy = jest.spyOn(Folder, 'updateShareStatus').mockImplementationOnce(async (item, isShared) => {
			await BaseItem.updateShareStatus(item, isShared);
			throw new Error('App closed');
		});
		try {
			await expect(service.unpublishFolder(folder.id)).rejects.toThrow('App closed');
		} finally {
			updateShareStatusSpy.mockRestore();
		}

		expect(serverShares).toEqual([share]);

		const restartedService = mockShareService({
			getShares: async () => ({ items: serverShares }),
			postShares: async () => null,
			getShareInvitations: async () => ({ items: [] }),
		});
		await restartedService.refreshShares();
		await Folder.updateAllShareIds(resourceService(), restartedService.shares);

		expect((await Folder.load(folder.id)).is_shared).toBe(1);
		expect((await Note.load(note.id)).is_shared).toBe(1);
	});

	it.each([false, true])('should keep a separately published child folder and child note published (e2ee: %j)', async (e2ee) => {
		if (e2ee) {
			await setupAndEnableEncryption(encryptionService(), await loadEncryptionMasterKey());
		}

		const folderA = await Folder.save({ title: 'folder A' });
		const folderB = await Folder.save({ title: 'folder B', parent_id: folderA.id });
		const noteA = await Note.save({ title: 'note A', parent_id: folderA.id });
		const publishedFolderAShare = {
			id: 'published-folder-a',
			type: ShareType.PublishedFolder,
			folder_id: folderA.id,
		};
		const publishedFolderBShare = {
			id: 'published-folder-b',
			type: ShareType.PublishedFolder,
			folder_id: folderB.id,
		};
		const publishedNoteAShare = {
			id: 'published-note-a',
			type: ShareType.Note,
			note_id: noteA.id,
		};
		let sharesReturnedByServer = [publishedFolderAShare, publishedFolderBShare, publishedNoteAShare];
		const service = mockShareService({
			getShares: async () => ({ items: sharesReturnedByServer }),
			postShares: async () => null,
			getShareInvitations: async () => ({ items: [] }),
		});

		await service.refreshShares();
		await Folder.save({ id: folderA.id, is_shared: 1 });
		await Folder.save({ id: folderB.id, is_shared: 1 });
		await Note.save({ id: noteA.id, parent_id: folderA.id, is_shared: 1 });
		sharesReturnedByServer = [publishedFolderBShare, publishedNoteAShare];

		await service.unpublishFolder(folderA.id);

		expect(service.shares).toEqual([publishedFolderBShare, publishedNoteAShare]);
		expect((await Folder.load(folderA.id)).is_shared).toBe(0);
		expect((await Folder.load(folderB.id)).is_shared).toBe(1);
		expect((await Note.load(noteA.id)).is_shared).toBe(1);
	});

	it('should not publish unpublished notes based on server-provided share state when unpublishing a folder (E2EE)', async () => {
		await setupAndEnableEncryption(encryptionService(), await loadEncryptionMasterKey());

		const folder = await Folder.save({ title: 'folder', is_shared: 1 });
		const unpublishedNote = await Note.save({ title: 'unpublished note', parent_id: folder.id, is_shared: 0 });
		const conflictNote = await Note.save({ title: 'conflict', parent_id: folder.id, is_shared: 0, is_conflict: 1 });

		// A malicious server claims that all notes in the folder are directly published:
		const sharesReturnedByServer: Partial<StateShare>[] = [
			{ id: 'published-folder', type: ShareType.PublishedFolder, folder_id: folder.id },
			{ id: 'fake-note-share-1', type: ShareType.Note, note_id: unpublishedNote.id },
			{ id: 'fake-note-share-2', type: ShareType.Note, note_id: conflictNote.id },
		];
		const service = mockShareService({
			onExec: async (method, path) => {
				if (method === 'GET' && path === 'api/shares') return { items: sharesReturnedByServer };
				if (method === 'DELETE') return null;
				throw new Error(`Unhandled: ${method} ${path}`);
			},
		});

		await service.refreshShares();
		await service.unpublishFolder(folder.id);

		expect((await Folder.load(folder.id)).is_shared).toBe(0);
		expect((await Note.load(unpublishedNote.id)).is_shared).toBe(0);
		expect((await Note.load(conflictNote.id)).is_shared).toBe(0);
	});

	it('should throw when the folder or its published share does not exist', async () => {
		const folderA = await Folder.save({ title: 'folder A' });
		let deleteCallCount = 0;
		const service = mockShareService({
			onExec: async (method, path) => {
				if (method === 'GET' && path === 'api/shares') {
					return { items: [] };
				}
				if (method === 'DELETE') {
					deleteCallCount++;
					return null;
				}
				throw new Error(`Unhandled: ${method} ${path}`);
			},
		});

		await service.refreshShares();

		await expect(service.unpublishFolder('000000000000000000000000000000F9')).rejects.toThrow('No such folder: 000000000000000000000000000000F9');
		await expect(service.unpublishFolder(folderA.id)).rejects.toThrow(`No published share for folder: ${folderA.id}`);
		expect(deleteCallCount).toBe(0);
	});

	it('should throw when publishing a folder that does not exist', async () => {
		const service = mockShareService({
			getShares: async () => ({ items: [] }),
			postShares: async () => null,
			getShareInvitations: async () => ({ items: [] }),
		});

		await expect(service.publishFolder('000000000000000000000000000000F9')).rejects.toThrow('No such folder: 000000000000000000000000000000F9');
	});

	it.each([
		undefined,
		'0123456789abcdef0123456789abcdef',
	])('should not upload shared items unencrypted when the server changes the share master key (new key: %j)', async (newMasterKeyId) => {
		const masterKey = await loadEncryptionMasterKey();
		await setupAndEnableEncryption(encryptionService(), masterKey, '111111');
		setPpk(await generateKeyPair(encryptionService(), '111111'));

		const service = testShareFolderService();
		useShareService(service);
		const folder = await Folder.save({});
		const note = await Note.save({ parent_id: folder.id, body: 'secret' });
		const share = await service.shareFolder(folder.id);
		await loadMasterKeysFromSettings(encryptionService());
		await service.refreshShares();
		await synchronizerStart();

		// After restarting the app, the share list is no longer in memory
		const restartedService = testShareFolderService({
			'GET api/shares': () => ({ items: [{ ...share, master_key_id: newMasterKeyId }] }),
		});
		useShareService(restartedService);
		await expect(restartedService.refreshShares()).rejects.toThrow('Share has invalid master key ID');

		await Note.save({ id: note.id, body: 'new secret' });
		await withLogLevel(LogLevel.None, () => synchronizerStart());

		await expectNotUploadedUnencrypted(note.id);
	});

	it('should not reuse an existing share with a different master key when sharing a folder', async () => {
		const service = testShareFolderService();
		const folder = await Folder.save({});
		// Shared before encryption was enabled. To the client, this looks the same as a share created by an attacker
		// with access to the user's account.
		await service.shareFolder(folder.id);
		await service.refreshShares();

		const masterKey = await loadEncryptionMasterKey();
		await setupAndEnableEncryption(encryptionService(), masterKey, '111111');
		setPpk(await generateKeyPair(encryptionService(), '111111'));

		await expect(service.shareFolder(folder.id)).rejects.toThrow();
		expect(await service.refreshShares()).toHaveLength(1);
	});

	const setUpInvitationTest = async () => {
		setEncryptionEnabled(true);
		await updateMasterPassword('', '111111');
		const ppk = await generateKeyPair(encryptionService(), '111111');
		setPpk(ppk);

		let failNextResponse = false;
		const acceptedShareUserIds: string[] = [];
		const deletedShareUserIds: string[] = [];
		const service = mockShareService({
			onExec: async (method, path, _query, body) => {
				const match = path.match(/^api\/share_users\/(.*)$/);
				if (method === 'PATCH' && match) {
					if (failNextResponse) {
						failNextResponse = false;
						throw new Error('Network error');
					}
					if (deletedShareUserIds.includes(match[1])) throw new JoplinError('Not Found', 404);
					if ((body as { status: number }).status === 1) acceptedShareUserIds.push(match[1]);
					return null;
				}
				throw new Error(`Unhandled: ${method} ${path}`);
			},
		});

		const invitationMasterKey = async (id: string) => {
			const key = { ...await encryptionService().generateMasterKey('sharer password'), id };
			return mkReencryptFromPasswordToPublicKey(encryptionService(), key, 'sharer password', ppk);
		};
		const share = (id: string): StateShare => ({ id, type: ShareType.Folder, folder_id: '', note_id: '', master_key_id: '' });

		return { service, share, invitationMasterKey, acceptedShareUserIds, deletedShareUserIds, failNextResponse: () => { failNextResponse = true; } };
	};

	const acceptedMasterKeyId = '0123456789abcdef0123456789abcdef';
	const otherMasterKeyId = 'fedcba9876543210fedcba9876543210';

	it.each([
		{ secondShareId: 'share_2', secondMasterKeyId: acceptedMasterKeyId, expectedError: 'already exists and is different' },
		{ secondShareId: 'share_1', secondMasterKeyId: otherMasterKeyId, expectedError: 'previously accepted with a different master key' },
		{ secondShareId: 'share_1', secondMasterKeyId: null, expectedError: 'Refusing to accept invitation for unencrypted share' },
	])('should reject invitations that would replace a master key or remove encryption from a share (%j)', async ({ secondShareId, secondMasterKeyId, expectedError }) => {
		const { service, share, invitationMasterKey, acceptedShareUserIds } = await setUpInvitationTest();

		await service.respondInvitation('share_user_1', share('share_1'), await invitationMasterKey(acceptedMasterKeyId), true);
		const acceptedMasterKey = await MasterKey.load(acceptedMasterKeyId);
		expect(acceptedMasterKey).toBeTruthy();

		const secondMasterKey = secondMasterKeyId ? await invitationMasterKey(secondMasterKeyId) : null;
		await expect(service.respondInvitation('share_user_2', share(secondShareId), secondMasterKey, true)).rejects.toThrow(expectedError);

		expect(acceptedShareUserIds).toEqual(['share_user_1']);
		expect(await MasterKey.load(acceptedMasterKeyId)).toEqual(acceptedMasterKey);
		expect(await MasterKey.load(otherMasterKeyId)).toBeFalsy();
	});

	it('should allow accepting an encrypted invitation again after the previous attempt failed', async () => {
		const { service, share, invitationMasterKey, acceptedShareUserIds, failNextResponse } = await setUpInvitationTest();
		const masterKey = await invitationMasterKey('0123456789abcdef0123456789abcdef');

		failNextResponse();
		await expect(service.respondInvitation('share_user_1', share('share_1'), masterKey, true)).rejects.toThrow('Network error');
		await service.respondInvitation('share_user_1', share('share_1'), masterKey, true);

		expect(acceptedShareUserIds).toEqual(['share_user_1']);
	});

	it('should treat rejecting an invitation that no longer exists as success', async () => {
		const { service, share, deletedShareUserIds } = await setUpInvitationTest();
		deletedShareUserIds.push('share_user_1');

		await expect(service.respondInvitation('share_user_1', share('share_1'), null, false)).resolves.not.toThrow();
	});

	it.each([
		{ share_id: 'other_share' },
		{ master_key_id: '0123456789abcdef0123456789abcdef' },
	])('should not send the share key to a recipient when the shared folder does not match the share (%j)', async (folderChanges) => {
		setEncryptionEnabled(true);
		await updateMasterPassword('', '111111');
		setPpk(await generateKeyPair(encryptionService(), '111111'));
		const recipientPpk = await generateKeyPair(encryptionService(), '222222');

		let postedRecipient = false;
		const service = testShareFolderService({
			'POST api/shares/share_1/users': async () => {
				postedRecipient = true;
			},
			'GET api/users/toto%40example.com/public_key': async (_query, _body) => {
				return { recipientPpk, privateKey: undefined };
			},
		});
		const { share, folder } = await testShareFolder(service);
		await service.refreshShares();
		await Folder.save({ id: folder.id, ...folderChanges });

		await expect(service.addShareRecipient({
			shareId: share.id,
			masterKeyId: share.master_key_id,
			recipientEmail: 'toto@example.com',
			permissions: { can_read: 1, can_write: 1 },
			publicKey: undefined,
		})).rejects.toThrow('Corrupt share');
		expect(postedRecipient).toBe(false);
	});

	const testKeyA = { publicKey: 'key-a' } as PublicPrivateKeyPair;
	const testKeyB = { publicKey: 'key-b' } as PublicPrivateKeyPair;
	it.each([
		{ label: 'no earlier key', seen: null, confirmed: [], current: testKeyA, expected: PublicKeyStatus.Unknown },
		{ label: 'no current key', seen: testKeyA, confirmed: [], current: '', expected: PublicKeyStatus.Unknown },
		{ label: 'seen key', seen: testKeyA, confirmed: [], current: testKeyA, expected: PublicKeyStatus.Seen },
		{ label: 'key differs from seen key', seen: testKeyA, confirmed: [], current: testKeyB, expected: PublicKeyStatus.Changed },
		{ label: 'key differs from confirmed key', seen: null, confirmed: [testKeyA], current: testKeyB, expected: PublicKeyStatus.Changed },
		{ label: 'confirmed and seen key', seen: testKeyA, confirmed: [testKeyA], current: testKeyA, expected: PublicKeyStatus.Confirmed },
		{ label: 'confirmed key after sharing with a different key', seen: testKeyB, confirmed: [testKeyA], current: testKeyA, expected: PublicKeyStatus.Confirmed },
		{ label: 'confirmed key replaced by a later confirmation', seen: null, confirmed: [testKeyA, testKeyB], current: testKeyA, expected: PublicKeyStatus.Changed },
	])('publicKeyStatus should handle: $label', async ({ seen, confirmed, current, expected }) => {
		const service = ShareService.instance();
		const email = 'test@example.com';
		if (seen) await service.markPublicKeyAsSeen_(email, seen);
		for (const key of confirmed) {
			// Emails are case-insensitive
			await service.markPublicKeyAsConfirmed(email.toUpperCase(), key);
		}

		expect(await service.publicKeyStatus(email, current as UserPublicKeyResponse)).toBe(expected);
	});
});
