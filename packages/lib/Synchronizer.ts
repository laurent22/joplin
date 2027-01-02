import Logger from '@joplin/utils/Logger';
import LockHandler, { appTypeToLockType, hasActiveLock, LockClientType, LockType } from './services/synchronizer/LockHandler';
import Setting, { AppType } from './models/Setting';
import shim from './shim';
import MigrationHandler from './services/synchronizer/MigrationHandler';
import eventManager, { EventName } from './eventManager';
import { _ } from './locale';
import BaseItem, { RemoteItemMetadata } from './models/BaseItem';
import Folder from './models/Folder';
import Note from './models/Note';
import Resource from './models/Resource';
import NoteResource from './models/NoteResource';
import ItemChange from './models/ItemChange';
import ResourceLocalState from './models/ResourceLocalState';
import MasterKey from './models/MasterKey';
import BaseModel, { DeleteOptions, ModelType } from './BaseModel';
import time from './time';
import ResourceService from './services/ResourceService';
import RevisionService from './services/RevisionService';
import Revision from './models/Revision';
import isNoteLockEnabled from './services/noteLock/isNoteLockEnabled';
import NoteLockNote from './services/noteLock/NoteLockNote';
import EncryptionService from './services/e2ee/EncryptionService';
import JoplinError from './JoplinError';
import ShareService from './services/share/ShareService';
import TaskQueue from './TaskQueue';
import ItemUploader from './services/synchronizer/ItemUploader';
import { FileApi, isLocalServer, PaginatedList, RemoteItem, enableEnhancedBasicDeltaAlgorithm } from './file-api';
import JoplinDatabase from './JoplinDatabase';
import { checkNoteLockMigrationNotRunning, parkedNoteLockKeyInUse } from './services/noteLock/NoteLockKeyMigration';
import NoteLockSession from './services/noteLock/NoteLockSession';
import { checkIfCanSync, fetchSyncInfo, checkSyncTargetIsValid, getActiveMasterKey, localSyncInfo, mergeSyncInfos, saveLocalSyncInfo, setMasterKeyHasBeenUsed, SyncInfo, syncInfoEquals, uploadSyncInfo, checkNoteLockKeyConflict, checkNoteLockKeyMigrationId, checkNoteLockKeyUnchanged, checkRemoteNoteLockKeyUnchanged, noteLockKeyConflict } from './services/synchronizer/syncInfoUtils';
import { getMasterPassword, setupAndDisableEncryption, setupAndEnableEncryption } from './services/e2ee/utils';
import { generateKeyPair, ppkPasswordIsValid, isPublicPrivateKeyPairValid } from './services/e2ee/ppk/ppk';
import syncDebugLog from './services/synchronizer/syncDebugLog';
import handleConflictAction from './services/synchronizer/utils/handleConflictAction';
import resourceRemotePath from './services/synchronizer/utils/resourceRemotePath';
import syncDeleteStep from './services/synchronizer/utils/syncDeleteStep';
import { ErrorCode } from './errors';
import { conflictActions, SyncAction } from './services/synchronizer/utils/types';
import checkDisabledSyncItemsNotification from './services/synchronizer/utils/checkDisabledSyncItemsNotification';
import { BaseItemEntity, NoteEntity } from './services/database/types';
import { getPlaintextUploadReason, loadPlaintextUploadHeldBackItems, PlaintextUploadReason } from './services/synchronizer/utils/plaintextUploadHeldBackItems';
import mustConfirmPlaintextUploads from './services/synchronizer/utils/mustConfirmPlaintextUploads';
import { PlaintextUploadConfirmation, PlaintextUploadConfirmations } from './models/utils/checkPlaintextUploadConfirmed';
import { reg } from './registry';
import SyncTargetRegistry from './SyncTargetRegistry';
import { Day } from '@joplin/utils/time';
const { sprintf } = require('sprintf-js');
const { Dirnames } = require('./services/synchronizer/utils/types');

const logger = Logger.create('Synchronizer');

export interface ProgressReport {
	errors: (Error | string)[];
	state?: string;
	startTime?: number;
	completedTime?: number;
	[counterKey: string]: unknown;
}

// The delta-sync cursor. Its shape is sync-target-specific, so it is treated
// opaquely here and round-tripped through JSON by callers.
export interface SyncContext {
	delta?: unknown;
}

export interface SyncStartOptions {
	onProgress?: (report: ProgressReport)=> void;
	context?: SyncContext;
	syncSteps?: string[];
	throwOnError?: boolean;
	saveContextHandler?: (newContext: SyncContext)=> void;
}

function isCannotSyncError(error: { code?: string; type?: string; message?: string } | null): boolean {
	if (!error) return false;
	if (['rejectedByTarget', 'fileNotFound'].indexOf(error.code) >= 0) return true;

	// If the request times out we give up too because sometimes it's due to the
	// file being large or some other connection issues, and we don't want that
	// file to block the sync process. The user can choose to retry later on.
	//
	// message: "network timeout at: .....
	// name: "FetchError"
	// type: "request-timeout"
	if (error.type === 'request-timeout' || error.message?.includes('network timeout')) return true;

	return false;
}

export default class Synchronizer {

	public static verboseMode = true;
	public static partialSyncSteps = ['update_remote', 'delete_remote'];
	// Across all synchronizers, since one keeps running after its sync target is replaced.
	private static inProgressCount_ = 0;

	private db_: JoplinDatabase;
	private api_: FileApi;
	private appType_: AppType;
	private logger_: Logger = new Logger();
	private state_ = 'idle';
	private cancelling_ = false;
	public maxResourceSize_: number = null;
	private downloadQueue_: TaskQueue = null;
	private clientId_: string;
	private lockHandler_: LockHandler;
	private migrationHandler_: MigrationHandler;
	private encryptionService_: EncryptionService = null;
	private resourceService_: ResourceService = null;
	private syncTargetIsLocked_ = false;
	private shareService_: ShareService = null;
	private lockClientType_: LockClientType = null;
	private pendingPlaintextUploadConfirmations_ = new Map<string, number|null>();

	// Debug flags are used to test certain hard-to-test conditions
	// such as cancelling in the middle of a loop.
	public testingHooks_: string[] = [];

	private onProgress_: (report: ProgressReport)=> void;
	private progressReport_: ProgressReport = { errors: [] };

	// eslint-disable-next-line @typescript-eslint/no-unsafe-function-type -- Lib boundary uses Function for compatibility with redux Dispatch<AnyAction> consumed by callers
	public dispatch: Function;

	public constructor(db: JoplinDatabase, api: FileApi, appType: AppType) {
		this.db_ = db;
		this.api_ = api;
		this.appType_ = appType;
		this.clientId_ = Setting.value('clientId');

		this.onProgress_ = function() {};
		this.progressReport_ = { errors: [] };

		this.dispatch = function() {};

		this.apiCall = this.apiCall.bind(this);
	}

	public state() {
		return this.state_;
	}

	public static inProgress() {
		return Synchronizer.inProgressCount_ > 0;
	}

	public db() {
		return this.db_;
	}

	public api() {
		return this.api_;
	}

	public clientId() {
		return this.clientId_;
	}

	public setLogger(l: Logger) {
		const previous = this.logger_;
		this.logger_ = l;
		return previous;
	}

	public logger() {
		return this.logger_;
	}

	public lockHandler() {
		if (this.lockHandler_) return this.lockHandler_;
		this.lockHandler_ = new LockHandler(this.api());
		return this.lockHandler_;
	}

	private lockClientType(): LockClientType {
		if (this.lockClientType_) return this.lockClientType_;
		this.lockClientType_ = appTypeToLockType(this.appType_);
		return this.lockClientType_;
	}

	public migrationHandler() {
		if (this.migrationHandler_) return this.migrationHandler_;
		this.migrationHandler_ = new MigrationHandler(this.api(), this.db(), this.lockHandler(), this.lockClientType(), this.clientId_);
		return this.migrationHandler_;
	}

	public maxResourceSize() {
		if (this.maxResourceSize_ !== null) return this.maxResourceSize_;
		return this.appType_ === AppType.Mobile ? 100 * 1000 * 1000 : Infinity;
	}

	public setShareService(v: ShareService) {
		this.shareService_ = v;
	}

	// Held-back items that the user confirmed for upload without encryption. Taken by the next upload step, whichever
	// sync runs it.
	public confirmPlaintextUploads(confirmations: PlaintextUploadConfirmation[]) {
		for (const { id, updatedTime } of confirmations) this.pendingPlaintextUploadConfirmations_.set(id, updatedTime);
	}

	// Public for testing
	public get pendingPlaintextUploadConfirmations(): ReadonlySet<string> {
		return new Set(this.pendingPlaintextUploadConfirmations_.keys());
	}

	public setEncryptionService(v: EncryptionService) {
		this.encryptionService_ = v;
	}

	public encryptionService() {
		return this.encryptionService_;
	}

	public setResourceService(v: ResourceService) {
		this.resourceService_ = v;
	}

	protected resourceService(): ResourceService {
		return this.resourceService_;
	}

	public async waitForSyncToFinish() {
		if (this.state() === 'idle') return;

		while (true) {
			await time.sleep(1);
			if (this.state() === 'idle') return;
		}
	}

	private static reportHasErrors(report: ProgressReport): boolean {
		return !!report && !!report.errors && !!report.errors.length;
	}

	private static completionTime(report: ProgressReport): string {
		const duration = report.completedTime - report.startTime;
		if (duration > 1000) return `${Math.round(duration / 1000)}s`;
		return `${duration}ms`;
	}

	public static reportToLines(report: ProgressReport) {
		const lines = [];
		if (report.createLocal) lines.push(_('Created local items: %d.', report.createLocal));
		if (report.updateLocal) lines.push(_('Updated local items: %d.', report.updateLocal));
		if (report.createRemote) lines.push(_('Created remote items: %d.', report.createRemote));
		if (report.updateRemote) lines.push(_('Updated remote items: %d.', report.updateRemote));
		if (report.deleteLocal) lines.push(_('Deleted local items: %d.', report.deleteLocal));
		if (report.deleteRemote) lines.push(_('Deleted remote items: %d.', report.deleteRemote));
		if (report.fetchingTotal && report.fetchingProcessed) lines.push(_('Fetched items: %d/%d.', report.fetchingProcessed, report.fetchingTotal));
		if (report.cancelling && !report.completedTime) lines.push(_('Cancelling...'));
		if (report.completedTime) lines.push(_('Completed: %s (%s)', time.formatMsToLocal(report.completedTime), this.completionTime(report)));
		if (this.reportHasErrors(report)) lines.push(_('Last error: %s', report.errors[report.errors.length - 1].toString().substr(0, 500)));

		return lines;
	}

	public logSyncOperation(action: SyncAction | 'cancelling' | 'starting' | 'fetchingTotal' | 'fetchingProcessed' | 'finished', local: { id?: string; path?: string; type_?: number } = null, remote: RemoteItem = null, message: string = null, actionCount = 1) {
		const line = ['Sync'];
		line.push(action);
		if (message) line.push(message);

		let type = local && local.type_ ? local.type_ : null;
		if (!type) type = remote && remote.type_ ? remote.type_ : null;

		if (type) line.push(BaseItem.modelTypeToClassName(type));

		if (local) {
			const s = [];
			s.push(local.id);
			line.push(`(Local ${s.join(', ')})`);
		}

		if (remote) {
			const s = [];
			s.push(remote.id ? remote.id : remote.path);
			line.push(`(Remote ${s.join(', ')})`);
		}

		if (Synchronizer.verboseMode) {
			logger.info(line.join(': '));
		} else {
			logger.debug(line.join(': '));
		}

		if (!['fetchingProcessed', 'fetchingTotal'].includes(action)) syncDebugLog.info(line.join(': '));

		if (!this.progressReport_[action]) this.progressReport_[action] = 0;
		this.progressReport_[action] = (this.progressReport_[action] as number) + actionCount;
		this.progressReport_.state = this.state();
		this.onProgress_(this.progressReport_);

		// Make sure we only send a **copy** of the report since it
		// is mutated within this class. Should probably use a lib
		// for this but for now this simple fix will do.
		const reportCopy: Record<string, unknown> = {};
		for (const n in this.progressReport_) reportCopy[n] = this.progressReport_[n];
		if (reportCopy.errors) reportCopy.errors = this.progressReport_.errors.slice();
		this.dispatch({ type: 'SYNC_REPORT_UPDATE', report: reportCopy });
	}

	public async logSyncSummary(report: ProgressReport) {
		logger.info('Operations completed: ');
		for (const n in report) {
			if (!report.hasOwnProperty(n)) continue;
			if (n === 'errors') continue;
			if (n === 'starting') continue;
			if (n === 'finished') continue;
			if (n === 'state') continue;
			if (n === 'startTime') continue;
			if (n === 'completedTime') continue;
			logger.info(`${n}: ${report[n] ? report[n] : '-'}`);
		}
		const folderCount = await Folder.count();
		const noteCount = await Note.count();
		const resourceCount = await Resource.count();
		logger.info(`Total folders: ${folderCount}`);
		logger.info(`Total notes: ${noteCount}`);
		logger.info(`Total resources: ${resourceCount}`);

		if (Synchronizer.reportHasErrors(report)) {
			logger.warn('There was some errors:');
			for (let i = 0; i < report.errors.length; i++) {
				const e = report.errors[i];
				logger.warn(e);
			}
		}
	}

	public async cancel() {
		if (this.cancelling_ || this.state() === 'idle') return null;

		// Stop queue but don't set it to null as it may be used to
		// retrieve the last few downloads.
		if (this.downloadQueue_) void this.downloadQueue_.stop();

		this.logSyncOperation('cancelling', null, null, '');
		this.cancelling_ = true;

		return new Promise((resolve) => {
			const iid = shim.setInterval(() => {
				if (this.state() === 'idle') {
					shim.clearInterval(iid);
					resolve(null);
				}
			}, 100);
		});
	}

	public cancelling() {
		return this.cancelling_;
	}

	public logLastRequests() {
		const lastRequests = this.api().lastRequests();
		if (!lastRequests || !lastRequests.length) return;

		for (const r of lastRequests) {
			const timestamp = time.unixMsToLocalHms(r.timestamp);
			logger.info(`Req ${timestamp}: ${r.request}`);
			logger.info(`Res ${timestamp}: ${r.response}`);
		}
	}

	public static stateToLabel(state: string) {
		if (state === 'idle') return _('Idle');
		if (state === 'in_progress') return _('In progress');
		return state;
	}

	public isFullSync(steps: string[]) {
		return steps.includes('update_remote') && steps.includes('delete_remote') && steps.includes('delta');
	}

	private async lockErrorStatus_() {
		const locks = await this.lockHandler().locks();
		const currentDate = await this.lockHandler().currentDate();

		const hasActiveExclusiveLock = await hasActiveLock(locks, currentDate, this.lockHandler().lockTtl, LockType.Exclusive);
		if (hasActiveExclusiveLock) return 'hasExclusiveLock';

		if (this.lockHandler().enabled) {
			const hasActiveSyncLock = await hasActiveLock(locks, currentDate, this.lockHandler().lockTtl, LockType.Sync, this.lockClientType(), this.clientId_);
			if (!hasActiveSyncLock) return 'syncLockGone';
		}

		return '';
	}

	private async setPpkIfNotExist(localInfo: SyncInfo, remoteInfo: SyncInfo) {
		if (localInfo.ppk || remoteInfo.ppk) return localInfo;

		const password = getMasterPassword(false);
		if (!password) return localInfo;

		localInfo.ppk = await generateKeyPair(this.encryptionService(), password);
		return localInfo;
	}

	private async apiCall(fnName: string, ...args: unknown[]) {
		if (this.syncTargetIsLocked_) throw new JoplinError('Sync target is locked - aborting API call', 'lockError');

		try {
			// eslint-disable-next-line @typescript-eslint/no-explicit-any -- FileApi exposes many methods with heterogeneous shapes (get/put/list/delete/multiPut/...); dispatching by name keeps the call generic across drivers
			const output = await (this.api() as any)[fnName](...args);
			return output;
		} catch (error) {
			const lockStatus = await this.lockErrorStatus_();
			// When there's an error due to a lock, we re-wrap the error and change the error code so that error handling
			// does not do special processing on the original error. For example, if a resource could not be downloaded,
			// don't mark it as a "cannotSyncItem" since we don't know that.
			if (lockStatus) {
				throw new JoplinError(`Sync target lock error: ${lockStatus}. Original error was: ${error.message}`, 'lockError');
			} else {
				throw error;
			}
		}
	}

	// Releases held-back items that would now be uploaded encrypted, or that the user confirmed for this run. Apart from
	// the delta step applying a remote change, this is the only place they're released. serializeForSync checks each
	// item again before it's uploaded.
	private async releasePlaintextUploadHeldBackItems(syncTargetId: number, confirmations: PlaintextUploadConfirmations) {
		const shares = this.shareService_ ? this.shareService_.shares : [];
		const releasedIds: string[] = [];

		for (const item of await loadPlaintextUploadHeldBackItems(syncTargetId)) {
			if (!mustConfirmPlaintextUploads() || confirmations.has(item.id) || getPlaintextUploadReason(item, shares) === PlaintextUploadReason.None) {
				releasedIds.push(item.id);
			}
		}

		if (releasedIds.length) logger.info(`Releasing ${releasedIds.length} items held back from upload: ${releasedIds.join(', ')}`);
		await BaseItem.releasePlaintextUploadHeldBackItems(syncTargetId, releasedIds);
		return releasedIds;
	}

	// Synchronisation is done in three major steps:
	//
	// 1. UPLOAD: Send to the sync target the items that have changed since the last sync.
	// 2. DELETE_REMOTE: Delete on the sync target, the items that have been deleted locally.
	// 3. DELTA: Find on the sync target the items that have been modified or deleted and apply the changes locally.
	public async start(options: SyncStartOptions = null) {
		if (!options) options = {};

		if (this.state() !== 'idle') {
			const error = new Error(sprintf('Synchronisation is already in progress. State: %s', this.state())) as Error & { code: string };
			error.code = 'alreadyStarted';
			throw error;
		}

		checkNoteLockMigrationNotRunning();

		this.state_ = 'in_progress';
		Synchronizer.inProgressCount_++;
		try {
			return await this.start_(options);
		} finally {
			Synchronizer.inProgressCount_--;
		}
	}

	private async start_(options: SyncStartOptions) {
		this.onProgress_ = options.onProgress ? options.onProgress : function() {};
		this.progressReport_ = { errors: [] };

		const lastContext = options.context ? options.context : {};

		const syncSteps = options.syncSteps ? options.syncSteps : ['update_remote', 'delete_remote', 'delta'];

		// The default is to log errors, but when testing it's convenient to be able to catch and verify errors
		const throwOnError = options.throwOnError === true;

		const syncTargetId = this.api().syncTargetId();

		this.syncTargetIsLocked_ = false;
		this.cancelling_ = false;

		const synchronizationId = time.unixMs().toString();

		const outputContext = { ...lastContext };

		this.progressReport_.startTime = time.unixMs();

		this.dispatch({ type: 'SYNC_STARTED' });
		eventManager.emit(EventName.SyncStart);

		this.logSyncOperation('starting', null, null, `Starting synchronisation to target ${syncTargetId}... supportsAccurateTimestamp = ${this.api().supportsAccurateTimestamp}; supportsMultiPut = ${this.api().supportsMultiPut}} [${synchronizationId}]`);

		// eslint-disable-next-line @typescript-eslint/no-explicit-any -- item is the per-type entity (NoteEntity / FolderEntity / ResourceEntity / TagEntity) - matches BaseItem.saveSyncDisabled signature
		const handleCannotSyncItem = async (ItemClass: typeof BaseItem, syncTargetId: number, item: any, cannotSyncReason: string, itemLocation: number = null) => {
			await ItemClass.saveSyncDisabled(syncTargetId, item, cannotSyncReason, itemLocation);
		};

		const getConflictType = (conflictedItem: BaseItemEntity) => {
			if (conflictedItem.type_ === ModelType.Note) return SyncAction.NoteConflict;
			if (conflictedItem.type_ === ModelType.Resource) return SyncAction.ResourceConflict;
			return SyncAction.ItemConflict;
		};

		// We index resources before sync mostly to flag any potential orphan
		// resource before it is being synced. That way, it can potentially be
		// auto-deleted at a later time. Indexing resources is fast so it's fine
		// to call it every time here.
		//
		// https://github.com/laurent22/joplin/issues/932#issuecomment-933736405
		try {
			if (this.resourceService()) {
				logger.info('Indexing resources...');
				await this.resourceService().indexNoteResources();
			}
		} catch (error) {
			logger.error('Error indexing resources:', error);
		}

		// Before syncing, we run the share service maintenance, which is going
		// to fetch share invitations and clear share_ids for unshared items, if any.
		if (this.shareService_) {
			try {
				await this.shareService_.maintenance();
			} catch (error) {
				logger.error('Could not run share service maintenance:', error);
			}
		}

		let errorToThrow = null;
		let syncLock = null;
		let hasCaughtError = false;
		// Confirmations that this sync took but didn't use, which are kept if the upload step doesn't finish
		const unusedPlaintextUploadConfirmations = new Map<string, number|null>();

		try {
			// Before synchronising make sure all share_id properties are set
			// correctly so as to share/unshare the right items.
			try {
				await Folder.updateAllShareIds(this.resourceService(), this.shareService_ ? this.shareService_.shares : []);
				if (this.shareService_) await this.shareService_.checkShareConsistency();
			} catch (error) {
				if (error && error.code === ErrorCode.IsReadOnly) {
					// We ignore it because the functions above tried to modify a
					// read-only item and failed. Normally it shouldn't happen since
					// the UI should prevent, but if there's a bug in the UI or some
					// other issue we don't want sync to fail because of this.
					logger.error('Could not update share because an item is readonly:', error);
				} else {
					throw error;
				}
			}

			const confirmedPlaintextUploads = new Map<string, number|null>();
			const itemUploader = new ItemUploader(this.api(), this.apiCall, confirmedPlaintextUploads);

			await this.api().initialize();
			this.api().setTempDirName(Dirnames.Temp);

			try {
				let remoteInfo = await fetchSyncInfo(this.api());
				logger.info('Sync target remote info:', remoteInfo.filterSyncInfo());
				eventManager.emit(EventName.SessionEstablished);

				// Checked before anything is uploaded so a key without a sync migration id never reaches the target. The CLI cannot
				// create or reset a note lock key or run a migration: it adopts the target's key, and a migration it would need (its
				// locked notes meeting a different key, for example after switching the sync target) stops its sync. Revisit if it
				// gains these.
				checkNoteLockKeyMigrationId(localSyncInfo(), remoteInfo);

				let syncTargetIsNew = false;

				if (!remoteInfo.version) {
					logger.info('Sync target is new - setting it up...');
					Setting.setValue('sync.lastRemoteSyncInfo', '');
					await this.migrationHandler().upgrade(Setting.value('syncVersion'));
					remoteInfo = await fetchSyncInfo(this.api());
					syncTargetIsNew = true;
				}

				logger.info('Sync target is already setup - checking it...');

				await this.migrationHandler().checkCanSync(remoteInfo);

				const appVersion = shim.appVersion();
				if (appVersion !== 'unknown') checkIfCanSync(remoteInfo, appVersion);

				let localInfo = localSyncInfo();
				// Read in the same tick as the key, so a reset landing mid-sync is seen whole or not at all.
				const noteLockPasswordReset = Setting.value('noteLock.passwordReset');
				const noteLockKeyIdToReset = Setting.value('noteLock.keyIdToReset');
				logger.info('Sync target local info:', localInfo.filterSyncInfo());

				localInfo = await this.setPpkIfNotExist(localInfo, remoteInfo);

				if (syncTargetIsNew && localInfo.activeMasterKeyId) {
					localInfo = setMasterKeyHasBeenUsed(localInfo, localInfo.activeMasterKeyId);
				}

				// Checked again with the latest remote info, which may have been fetched again since the first check.
				checkNoteLockKeyMigrationId(localInfo, remoteInfo);

				// Locked history depends on the local key as much as locked notes, so either needs a migration.
				const hasLockedItems = await Note.hasLockedNotes() || await Revision.hasLockedRevisions();
				// A reset only overwrites the target key it replaced, so a target reset elsewhere since then wins.
				const resetPropagates = noteLockPasswordReset && (!remoteInfo.noteLockKey || remoteInfo.noteLockKey.id === noteLockKeyIdToReset);
				const staleReset = noteLockPasswordReset && !resetPropagates;
				const notesUseParkedKey = parkedNoteLockKeyInUse();
				const hadParkedKey = !!noteLockKeyConflict();
				// Read again after the await: a migration may have finished meanwhile. A running one is checked in the same tick
				// as the conflict, so it cannot start in between.
				checkNoteLockKeyConflict(localSyncInfo(), remoteInfo, hasLockedItems, staleReset, notesUseParkedKey || NoteLockSession.instance().isMigrating());
				// The target no longer conflicts, so a banner left by an earlier run with nothing moved has nothing to retry.
				if (hadParkedKey) this.dispatch({ type: 'NOTE_LOCK_MIGRATION_STATUS_SET', value: null });

				// console.info('LOCAL', localInfo);
				// console.info('REMOTE', remoteInfo);

				const saveLastSyncInfo = (local: SyncInfo, remote: SyncInfo) => {
					Setting.setValue('sync.lastLocalSyncInfo', local.serialize());
					Setting.setValue('sync.lastRemoteSyncInfo', remote.serialize());
					Setting.setValue('sync.lastRemoteSyncInfo.target', syncTargetId);
				};
				const loadLastSyncInfo = (key: 'lastLocalSyncInfo'|'lastRemoteSyncInfo') => {
					if (key === 'lastRemoteSyncInfo') {
						// If the sync target has changed, the cached lastRemoteSyncInfo probably isn't
						// an old version of the remote sync info. Ignore it to avoid incorrectly marking
						// all remote keys as changed:
						const lastTarget = Setting.value('sync.lastRemoteSyncInfo.target');
						if (lastTarget !== syncTargetId) {
							return undefined;
						}
					}

					const serialized = Setting.value(`sync.${key}`);
					return serialized ? new SyncInfo(serialized) : undefined;
				};

				let reconciledNoteLockKeyId = localInfo.noteLockKey?.id;
				if (!syncInfoEquals(localInfo, remoteInfo)) {
					// The merge works from localInfo, which a key change since it was read would make stale.
					checkNoteLockKeyUnchanged(localInfo);
					let newInfo: SyncInfo;
					try {
						newInfo = mergeSyncInfos({
							s1: localInfo,
							s2: remoteInfo,
							lastS1: loadLastSyncInfo('lastLocalSyncInfo'),
							lastS2: loadLastSyncInfo('lastRemoteSyncInfo'),
							resetPropagates,
							hasLocalLockedNotes: hasLockedItems,
						});
					} catch (error) {
						saveLastSyncInfo(localInfo, remoteInfo);
						throw error;
					}
					if (newInfo.activeMasterKeyId) newInfo = setMasterKeyHasBeenUsed(newInfo, newInfo.activeMasterKeyId);
					const previousE2EE = localInfo.e2ee;
					logger.info('Sync target info differs between local and remote - merging infos: ', newInfo.toObject());

					// The checks above let the target key replace the local one, so it is adopted before the upload: a note locked
					// from now on is encrypted with the key the target holds.
					if (localInfo.noteLockKey && newInfo.noteLockKey?.id !== localInfo.noteLockKey.id) {
						const adoptedInfo = localSyncInfo();
						adoptedInfo.noteLockKey = localInfo.noteLockKey = newInfo.noteLockKey;
						saveLocalSyncInfo(adoptedInfo);
					}

					await this.lockHandler().acquireLock(LockType.Exclusive, this.lockClientType(), this.clientId_, { clearExistingSyncLocksFromTheSameClient: true });
					// Must stay immediately before the upload. Sync locks are disabled (the lock above does nothing), so another device can
					// upload its own info.json after this sync fetched the target's, for example a password reset, which the upload below
					// would revert to the old key.
					checkRemoteNoteLockKeyUnchanged(remoteInfo, await fetchSyncInfo(this.api()));
					await uploadSyncInfo(this.api(), newInfo);
					// A reset or password change on this device during the upload would be overwritten by the save below.
					checkNoteLockKeyUnchanged(localInfo);
					await saveLocalSyncInfo(newInfo);
					reconciledNoteLockKeyId = newInfo.noteLockKey?.id;
					saveLastSyncInfo(newInfo, newInfo);
					await this.lockHandler().releaseLock(LockType.Exclusive, this.lockClientType(), this.clientId_);

					// console.info('NEW', newInfo);

					// Only copy a synced revisionService.* value back to the local
					// Setting when it carries a real timestamp; a timestamp of 0
					// means no client has explicitly set it, so we must not
					// overwrite a customised local value with a migration default.
					if (newInfo.revisionServiceEnabled !== localInfo.revisionServiceEnabled && newInfo.keyTimestamp('revisionServiceEnabled') > 0) {
						Setting.setValue('revisionService.enabled', newInfo.revisionServiceEnabled);
					}
					if (newInfo.revisionServiceTtlDays !== localInfo.revisionServiceTtlDays && newInfo.keyTimestamp('revisionServiceTtlDays') > 0) {
						Setting.setValue('revisionService.ttlDays', newInfo.revisionServiceTtlDays);
					}

					if (newInfo.e2ee !== previousE2EE) {
						if (newInfo.e2ee) {
							const mk = getActiveMasterKey(newInfo);
							await setupAndEnableEncryption(this.encryptionService(), mk);
						} else {
							await setupAndDisableEncryption(this.encryptionService());
						}
					}
				} else {
					saveLastSyncInfo(localInfo, remoteInfo);
					// Set it to remote anyway so that timestamps are the same
					// Note: that's probably not needed anymore?
					// await uploadSyncInfo(this.api(), remoteInfo);

					// A reset that landed mid-sync keeps its flag for the next sync.
					if (noteLockPasswordReset) checkNoteLockKeyUnchanged(localInfo);
				}

				// Either the reset key is on the target now or a different lineage replaced it, so the flag is spent. A reset
				// that landed after the local save replaces the key the target holds now, so it keeps its flag.
				if (noteLockPasswordReset) {
					if (localSyncInfo().noteLockKey?.id === reconciledNoteLockKeyId) {
						Setting.setValue('noteLock.passwordReset', false);
						Setting.setValue('noteLock.keyIdToReset', '');
					} else {
						Setting.setValue('noteLock.keyIdToReset', reconciledNoteLockKeyId ?? '');
					}
				}

				const assertValidPpk = async () => {
					const ppk = localSyncInfo().ppk;
					if (!ppk) return;
					const serializedPpk = JSON.stringify(ppk);
					const lastCheck = Setting.value('sync.lastPpkConsistencyCheck');
					const onMustFixPpk = (mustFix: boolean) => {
						Setting.setValue('sync.lastPpkConsistencyCheck', { valid: !mustFix, ppk: JSON.stringify(ppk) });
						this.dispatch({ type: 'MUST_FIX_PPK', value: mustFix });
					};

					// Checking the PPK takes time. Skip it where possible.
					if (lastCheck.ppk === serializedPpk && lastCheck.valid) return;

					const masterPassword = getMasterPassword(false);
					const masterPasswordValidForPrivateKey = (
						!!masterPassword && await ppkPasswordIsValid(this.encryptionService(), ppk, masterPassword)
					);
					const masterPasswordValidForActiveKey = async () => {
						if (!masterPassword) return false;
						const activeKey = getActiveMasterKey();
						if (!activeKey) return false;
						return await this.encryptionService().checkMasterKeyPassword(activeKey, masterPassword);
					};

					if (masterPasswordValidForPrivateKey) {
						if (!await isPublicPrivateKeyPairValid(this.encryptionService(), ppk, masterPassword)) {
							onMustFixPpk(true);
							throw new JoplinError('Incorrect public key: The public key may be corrupt or no longer match the private key.');
						}

						onMustFixPpk(false);
					} else if (await masterPasswordValidForActiveKey()) {
						onMustFixPpk(true);
						throw new JoplinError('Invalid public-private key pair: The master password decrypts the active master key, but not the private key.');
					} else {
						logger.debug('Skipping PPK check: Master password is not set or is invalid for the new PPK.');
						this.dispatch({ type: 'MUST_FIX_PPK', value: false });
					}
				};

				this.dispatch({ type: 'MUST_RESOLVE_E2EE_ENABLED_CONFLICT', value: false });
				await assertValidPpk();
				this.dispatch({ type: 'MUST_FIX_PPK', value: false });
			} catch (error) {
				if (error.code === 403) {
					this.dispatch({ type: 'MUST_AUTHENTICATE', value: true });
				}
				if (error.code === 'e2eeEnabledStateConflict') {
					this.dispatch({ type: 'MUST_RESOLVE_E2EE_ENABLED_CONFLICT', value: true });
				}
				if (error.code === 'outdatedSyncTarget') {
					Setting.setValue('sync.upgradeState', Setting.SYNC_UPGRADE_STATE_SHOULD_DO);
				}
				throw error;
			}

			syncLock = await this.lockHandler().acquireLock(LockType.Sync, this.lockClientType(), this.clientId_);

			this.lockHandler().startAutoLockRefresh(syncLock, (error: Error) => {
				logger.warn('Could not refresh lock - cancelling sync. Error was:', error);
				this.syncTargetIsLocked_ = true;
				void this.cancel();
			});

			// ========================================================================
			// 2. DELETE_REMOTE
			// ------------------------------------------------------------------------
			// Delete the remote items that have been deleted locally.
			// ========================================================================

			if (syncSteps.indexOf('delete_remote') >= 0) {
				await syncDeleteStep(
					syncTargetId,
					() => {
						return this.cancelling();
					},
					(action, local, logSyncOperation, message, actionCount) => {
						this.logSyncOperation(action, local, logSyncOperation, message, actionCount);
					},
					(fnName, ...args) => {
						return this.apiCall(fnName, ...args);
					},
					this.api(),
					action => { return this.dispatch(action); },
				);
			} // DELETE_REMOTE STEP

			// Items that are no longer held back from sync, but were until recently. Set by the upload step to the items it released from being held back.
			let releasedHeldBackIds = new Set<string>();

			// Other clients can't see that a note that can't be uploaded links to the attachment, so they may delete it as an
			// orphan.
			const shouldRecreateDeletedResource = async (resourceId: string) => {
				const hasDownloaded = (await Resource.localState(resourceId)).fetch_status === Resource.FETCH_STATUS_DONE;
				if (!hasDownloaded) return false;

				const noteIds = await NoteResource.associatedNoteIds(resourceId);
				// Notes released in this run count too, since the deletion can predate their upload.
				if (noteIds.some(id => releasedHeldBackIds.has(id))) return true;
				return (await BaseItem.syncDisabledIdsAmong(syncTargetId, noteIds)).length > 0;
			};

			// ========================================================================
			// 1. UPLOAD
			// ------------------------------------------------------------------------
			// First, find all the items that have been changed since the
			// last sync and apply the changes to remote.
			// ========================================================================

			if (syncSteps.indexOf('update_remote') >= 0) {
				for (const [id, updatedTime] of this.pendingPlaintextUploadConfirmations_) {
					confirmedPlaintextUploads.set(id, updatedTime);
					unusedPlaintextUploadConfirmations.set(id, updatedTime);
				}
				this.pendingPlaintextUploadConfirmations_.clear();
				releasedHeldBackIds = new Set(await this.releasePlaintextUploadHeldBackItems(syncTargetId, confirmedPlaintextUploads));

				const donePaths: string[] = [];

				const completeItemProcessing = (path: string) => {
					donePaths.push(path);
					// Anything left to upload afterwards in this run, such as the text of an auto-merged conflict, is held
					// back again
					const id = BaseItem.pathToId(path);
					confirmedPlaintextUploads.delete(id);
					unusedPlaintextUploadConfirmations.delete(id);
				};

				while (true) {
					if (this.cancelling()) break;

					const result = await BaseItem.itemsThatNeedSync(syncTargetId, 100, () => this.cancelling());
					const locals = result.items;

					await itemUploader.preUploadItems(result.items.filter(it => result.neverSyncedItemIds.includes(it.id)));

					for (let i = 0; i < locals.length; i++) {
						if (this.cancelling()) break;

						let local = locals[i];
						const ItemClass = BaseItem.itemClass(local);
						const path = BaseItem.systemPath(local);

						// Safety check to avoid infinite loops.
						// - In fact this error is possible if the item is marked for sync (via sync_time or force_sync) while synchronisation is in
						//   progress. When force_sync is not true, this is because the user is typing while the sync is running, so we should continue
						//   looping, as we don't want the sync to stop when there are still un-synced outgoing changes, otherwise this creates a race condition
						//   on mobile, where additional changes made during upload are not synced and don't trigger another sync, whereas a change made immediately
						//   after the sync has finished will trigger another sync. Once the user has stopped typing, it can then break out of the loop and continue
						//   the rest of the process.
						// - It can also happen if the item is directly modified in the sync target, and set with an update_time in the future. In that case,
						//   the local sync_time will be updated to Date.now() but on the next loop it will see that the remote item still has a date ahead
						//   and will see a conflict. There's currently no automatic fix for this - the remote item on the sync target must be fixed manually
						//   (by setting an updated_time less than current time).
						if (donePaths.indexOf(path) >= 0) {
							const syncItem = await BaseItem.syncItem(syncTargetId, local.id, { fields: ['force_sync'] });
							if (local.updated_time > time.unixMs() + Day) {
								throw new Error(sprintf('Remote item %s has an updated_time in the future', path));
							} else if (local.updated_time > time.unixMs()) {
								throw new JoplinError(sprintf('Processing a path that has already been done: %s. Remote item has an updated_time in the future', path), 'processingPathTwice');
							} else if (syncItem.force_sync) {
								throw new JoplinError(sprintf('Processing a path that has already been done: %s. Item was marked for sync using force_sync', path), 'processingPathTwice');
							} else {
								throw new JoplinError(sprintf('Processing a path that has already been done: %s. The user is making changes while the sync is in progress', path), 'changedDuringSync');
							}
						}

						const remote: RemoteItem = result.neverSyncedItemIds.includes(local.id) ? null : await this.apiCall('stat', path);
						let action: SyncAction = null;
						let itemIsReadOnly = false;
						let reason = '';
						let remoteContent = null;

						if (!remote) {
							if (!local.sync_time) {
								action = SyncAction.CreateRemote;
								reason = 'remote does not exist, and local is new and has never been synced';
							} else if (local.type_ === ModelType.Resource && await shouldRecreateDeletedResource(local.id)) {
								// Upload as a new item: Without this, only the metadata (not the blob) is uploaded.
								await BaseItem.resetSyncTime(syncTargetId, local.id);
								local = { ...local, sync_time: 0 };
								action = SyncAction.CreateRemote;
								reason = 'remote has been deleted, but a note that cannot be uploaded links to it';
							} else {
								// Note or item was modified after having been deleted remotely
								// "itemConflict" is for all the items except the notes, which are dealt with in a special way
								action = getConflictType(local);
								reason = 'remote has been deleted, but local has changes';
							}
						} else {
							// Note: in order to know the real updated_time value, we need to load the content. In theory we could
							// rely on the file timestamp (in remote.updated_time) but in practice it's not accurate enough and
							// can lead to conflicts (for example when the file timestamp is slightly ahead of its real
							// updated_time). updated_time is set and managed by clients so it's always accurate.
							// Same situation below for updateLocal.
							//
							// This is a bit inefficient because if the resulting action is "updateRemote" we don't need the whole
							// content, but for now that will do since being reliable is the priority.
							//
							// Note: assuming a particular sync target is guaranteed to have accurate timestamps, the driver maybe
							// could expose this with a accurateTimestamps() method that returns "true". In that case, the test
							// could be done using the file timestamp and the potentially unnecessary content loading could be skipped.
							// OneDrive does not appear to have accurate timestamps as lastModifiedDateTime would occasionally be
							// a few seconds ahead of what it was set with setTimestamp()
							try {
								remoteContent = await this.apiCall('get', path);
								if (!remoteContent) throw new Error(`Got metadata for path but could not fetch content: ${path}`);
								remoteContent = await BaseItem.unserializeAndValidate({ content: remoteContent, itemPath: path });
							} catch (error) {
								if (error.code === 'rejectedByTarget' || error.code === 'malformedItem') {
									this.progressReport_.errors.push(error);
									logger.warn(`Skipping item from sync target: ${path}: ${error.message}`);
									completeItemProcessing(path);
									continue;
								} else {
									throw error;
								}
							}

							if (remoteContent.updated_time > local.sync_time) {
								// Since, in this loop, we are only dealing with items that require sync, if the
								// remote has been modified after the sync time, it means both items have been
								// modified and so there's a conflict.
								action = getConflictType(local);
								reason = 'both remote and local have changes';
							} else {
								action = SyncAction.UpdateRemote;
								reason = 'local has changes';

								const wouldBeHeldBack = mustConfirmPlaintextUploads()
									&& getPlaintextUploadReason(local, this.shareService_?.shares ?? []) !== PlaintextUploadReason.None
									&& !confirmedPlaintextUploads.has(local.id);
								if (wouldBeHeldBack && await ItemClass.plaintextUploadRevealsNothingNew(local, remoteContent)) {
									confirmedPlaintextUploads.set(local.id, local.updated_time);
								}
							}
						}

						if (action === SyncAction.NoteConflict && remote && (local as NoteEntity).is_conflict) {
							if ((local as NoteEntity).updated_time > remoteContent.updated_time) {
								action = SyncAction.UpdateRemote;
								reason = 'conflict note has conflicting remote changes; local version is newer';
							}
						}

						// We no longer upload Master Keys however we keep them
						// in the database for extra safety. In a future
						// version, once it's confirmed that the new E2EE system
						// works well, we can delete them.
						if (local.type_ === ModelType.MasterKey) action = null;

						this.logSyncOperation(action, local, remote, reason);

						if (local.type_ === BaseModel.TYPE_RESOURCE && (action === SyncAction.CreateRemote || action === SyncAction.UpdateRemote)) {
							const localState = await Resource.localState(local.id);
							if (localState.fetch_status !== Resource.FETCH_STATUS_DONE) {
								// This condition normally shouldn't happen
								// because the normal cases are as follow:
								//
								// - User creates a resource locally - in that
								//   case the fetch status is DONE, so we cannot
								//   end up here.
								//
								// - User fetches a new resource metadata, but
								//   not the blob - in that case fetch status is
								//   IDLE. However in that case, we cannot end
								//   up in this place either, because the action
								//   cannot be createRemote (because the
								//   resource has not been created locally) or
								//   updateRemote (because a resource cannot be
								//   modified locally unless the blob is present
								//   too).
								//
								// Possibly the only case we can end up here is
								// if a resource metadata has been downloaded,
								// but not the blob yet. Then the sync target is
								// switched to a different one. In that case, we
								// can have a fetch status IDLE, with an
								// "updateRemote" action, if the timestamp of
								// the server resource is before the timestamp
								// of the local resource.
								//
								// In that case we can't do much so we mark the
								// resource as "cannot sync". Otherwise it will
								// throw the error "Processing a path that has
								// already been done" on the next loop, and sync
								// will never finish because we'll always end up
								// here.
								logger.info(`Need to upload a resource, but blob is not present: ${path}`);
								await handleCannotSyncItem(ItemClass, syncTargetId, local, 'Trying to upload resource, but only metadata is present.');
								action = null;
							} else {
								try {
									const remoteContentPath = resourceRemotePath(local.id);
									const result = await Resource.fullPathForSyncUpload(local, confirmedPlaintextUploads);
									const resource = result.resource;
									local = resource as typeof local;
									const localResourceContentPath = result.path;

									if (resource.size >= 10 * 1000 * 1000) {
										logger.warn(`Uploading a large resource (resourceId: ${local.id}, size:${resource.size} bytes) which may tie up the sync process.`);
									}

									// We skip updating the blob if it hasn't
									// been modified since the last sync. In
									// that case, it means the resource metadata
									// (title, filename, etc.) has been changed,
									// but not the data blob.
									const syncItem = await BaseItem.syncItem(syncTargetId, resource.id, { fields: ['sync_time', 'force_sync'] });
									if (!syncItem || syncItem.sync_time < resource.blob_updated_time || syncItem.force_sync) {
										await this.apiCall('put', remoteContentPath, null, { path: localResourceContentPath, source: 'file', shareId: resource.share_id });
									}
								} catch (error) {
									if (error && error.code === ErrorCode.PlaintextUploadNotConfirmed) {
										await handleCannotSyncItem(ItemClass, syncTargetId, local, error.code);
										action = null;
									} else if (isCannotSyncError(error)) {
										await handleCannotSyncItem(ItemClass, syncTargetId, local, error.message);
										action = null;
									} else if (error && error.code === ErrorCode.IsReadOnly) {
										action = getConflictType(local);
										itemIsReadOnly = true;
										logger.info('Resource is readonly and cannot be modified - handling it as a conflict:', local);
									} else {
										throw error;
									}
								}
							}
						}

						if (action === SyncAction.CreateRemote || action === SyncAction.UpdateRemote) {
							let canSync = true;
							try {
								if (this.testingHooks_.indexOf('notesRejectedByTarget') >= 0 && local.type_ === BaseModel.TYPE_NOTE) throw new JoplinError('Testing rejectedByTarget', 'rejectedByTarget');
								if (this.testingHooks_.indexOf('itemIsReadOnly') >= 0) throw new JoplinError('Testing isReadOnly', ErrorCode.IsReadOnly);
								await itemUploader.serializeAndUploadItem(ItemClass, path, local);
							} catch (error) {
								if (error && error.code === 'rejectedByTarget') {
									await handleCannotSyncItem(ItemClass, syncTargetId, local, error.message);
									canSync = false;
								} else if (error && error.code === ErrorCode.PlaintextUploadNotConfirmed) {
									await handleCannotSyncItem(ItemClass, syncTargetId, local, error.code);
									canSync = false;
								} else if (error && error.code === ErrorCode.IsReadOnly) {
									action = getConflictType(local);
									itemIsReadOnly = true;
									canSync = false;
								} else {
									throw error;
								}
							}

							// Note: Currently, we set sync_time to update_time, which should work fine given that the resolution is the millisecond.
							// In theory though, this could happen:
							//
							// 1. t0: Editor: Note is modified
							// 2. t0: Sync: Found that note was modified so start uploading it
							// 3. t0: Editor: Note is modified again
							// 4. t1: Sync: Note has finished uploading, set sync_time to t0
							//
							// Later any attempt to sync will not detect that note was modified in (3) (within the same millisecond as it was being uploaded)
							// because sync_time will be t0 too.
							//
							// The solution would be to use something like an etag (a simple counter incremented on every change) to make sure each
							// change is uniquely identified. Leaving it like this for now.

							if (canSync) {
								// 2018-01-21: Setting timestamp is not needed because the delta() logic doesn't rely
								// on it (instead it uses a more reliable `context` object) and the itemsThatNeedSync loop
								// above also doesn't use it because it fetches the whole remote object and read the
								// more reliable 'updated_time' property. Basically remote.updated_time is deprecated.
								// 2025-08-27: remote.updated_time can now be utilised by the basic delta when using a sync target
								// where the 'server' is actually the same device that is running the client eg. file system sync.
								// This is required to correctly detect updated objects where an external sync service is being
								// used in combination with Joplin, as there are essentially multiple sources of truth, rather
								// than just one. So we can't rely on the server always containing the latest remote changes
								// during synchronization, as new changes can be later added which have a timestamp in the past.
								// In this scenario, we don't know the exact timestamp to specify for remoteItemUpdatedTime upon
								// uploading. So we can leave it unspecified and then on the next run of the delta step, it will
								// get set there

								// A clean upload leaves no pending conflict, so the link is cleared too
								const uploadedBase = local.type_ === BaseModel.TYPE_NOTE ? {
									base_body: (local as NoteEntity).body ?? '',
									base_title: (local as NoteEntity).title ?? '',
									base_conflict_note_id: '',
								} : null;

								await ItemClass.saveSyncTime(syncTargetId, local, local.updated_time, 0, uploadedBase);
							}
						}

						await handleConflictAction(
							action,
							ItemClass,
							!!remote,
							remoteContent,
							local,
							syncTargetId,
							itemIsReadOnly,
							action => this.dispatch(action),
						);

						completeItemProcessing(path);
					}

					if (!result.hasMore) break;
				}

				// Confirmations for items with nothing to upload end with the upload step
				if (!this.cancelling()) unusedPlaintextUploadConfirmations.clear();
			} // UPLOAD STEP

			// ------------------------------------------------------------------------
			// 3. DELTA
			// ------------------------------------------------------------------------
			// Loop through all the remote items, find those that
			// have been created or updated, and apply the changes to local.
			// ------------------------------------------------------------------------

			if (this.downloadQueue_) await this.downloadQueue_.stop();
			this.downloadQueue_ = new TaskQueue('syncDownload', logger);

			if (syncSteps.indexOf('delta') >= 0) {
				// At this point all the local items that have changed have been pushed to remote
				// or handled as conflicts, so no conflict is possible after this, except for items held back from upload.

				let context = null;
				let newDeltaContext = null;
				const localFoldersToDelete = new Set<string>();
				let hasCancelled = false;
				if (lastContext.delta) context = lastContext.delta;

				while (true) {
					if (this.cancelling() || hasCancelled) break;

					let localItemMetadata: Map<string, RemoteItemMetadata> = null;
					const listResult: PaginatedList = await this.apiCall('delta', '', {
						context: context,

						// allItemIdsHandler() provides a way for drivers that don't have a delta API to
						// still provide delta functionality by comparing the items they have to the items
						// the client has. Very inefficient but that's the only possible workaround.
						// It's a function so that it is only called if the driver needs these IDs. For
						// drivers with a delta functionality it's a noop.
						allItemIdsHandler: async () => {
							return BaseItem.syncedItemIds(syncTargetId);
						},

						// This is only used by the basic delta
						allItemMetadataHandler: async () => {
							localItemMetadata = await BaseItem.remoteItemMetadata(syncTargetId);
							return localItemMetadata;
						},

						wipeOutFailSafe: Setting.value('sync.wipeOutFailSafe'),

						logger: logger,
					});

					// Ensure that if the sync target directory has changed, lost access, or has been purged by some external process while the sync is running, that a failsafe error is triggered where info.json and .sync/version.txt can no longer be found
					// This check is more reliable than checking the count of items alone, as it is possible for sync items become segmented between 2 directories, possibly by the target directory changing during sync
					// This scenario is possible with OneDrive sync, see https://github.com/laurent22/joplin/issues/11489
					// This check while the sync is running is only necessary for the delta step of the sync, as this is where local deletions are calculated by comparing the local database and the sync target. These deletions are driven by the listResult field to determine which remote items exist
					// As long as we check that info.json still exists after each time the listResult field is repopulated, there should not be a risk of unwanted deletions when failsafe is enabled, unless the target directory is directly manipulated by the user
					await checkSyncTargetIsValid(this.api());

					const remotes = listResult.items;

					this.logSyncOperation('fetchingTotal', null, null, 'Fetching delta items from sync target', remotes.length);

					const remoteIds = remotes.map(r => BaseItem.pathToId(r.path));
					const locals = await BaseItem.loadItemsByIds(remoteIds);
					const heldBackSyncTimes = new Map(
						(await BaseItem.plaintextUploadHeldBackSyncItems(syncTargetId, remoteIds))
							.map(syncItem => [syncItem.item_id, syncItem.sync_time]),
					);

					for (const remote of remotes) {
						if (this.cancelling()) break;

						let needsToDownload = true;
						if (this.api().supportsAccurateTimestamp) {
							const local = locals.find(l => l.id === BaseItem.pathToId(remote.path));
							if (local && local.updated_time === remote.jop_updated_time) needsToDownload = false;
						}

						if (needsToDownload) {
							this.downloadQueue_.push(remote.path, async () => {
								return this.apiCall('get', remote.path);
							});
						}
					}

					for (let i = 0; i < remotes.length; i++) {
						if (this.cancelling() || this.testingHooks_.indexOf('cancelDeltaLoop2') >= 0) {
							hasCancelled = true;
							break;
						}

						this.logSyncOperation('fetchingProcessed', null, null, 'Processing fetched item');

						const remote = remotes[i];
						if (!BaseItem.isSystemPath(remote.path)) continue; // The delta API might return things like the .sync, .resource or the root folder

						const loadContent = async () => {
							const task = await this.downloadQueue_.waitForResult(path);
							if (task.error) throw task.error;
							if (!task.result) return null;
							return await BaseItem.unserializeAndValidate({ content: task.result as string, itemPath: path });
						};

						const path = remote.path;
						const remoteId = BaseItem.pathToId(path);
						let action: SyncAction = null;
						let reason = '';
						let local = locals.find(l => l.id === remoteId);
						let ItemClass = null;
						let content = null;

						try {
							if (!local) {
								if (remote.isDeleted !== true) {
									action = SyncAction.CreateLocal;
									reason = 'remote exists but local does not';
									content = await loadContent();
									ItemClass = content ? BaseItem.itemClass(content) : null;
								} else {
									reason = 'skipping: the item was deleted';
								}
							} else {
								ItemClass = BaseItem.itemClass(local);
								local = ItemClass.filter(local);
								const heldBackSyncTime = heldBackSyncTimes.get(remoteId);
								if (remote.isDeleted && local.type_ === ModelType.Resource && await shouldRecreateDeletedResource(remoteId)) {
									// Check that the item was actually deleted to avoid conflicts later on: Joplin Server delta keeps listing
									// a deletion after the item is created again.
									if (!await this.apiCall('stat', path)) await BaseItem.resetSyncTime(syncTargetId, remoteId);
									reason = 'skipping: remote has been deleted, but a note that cannot be uploaded links to it';
								} else if (
									heldBackSyncTime !== undefined
									// Only do conflict handling for changed held back items: A held back item with no local changes
									// doesn't need to create a conflict. It can go through the normal update path, which also releases it.
									&& local.updated_time > heldBackSyncTime
								) {
									// The local changes can't be uploaded yet, so the remote change is handled as a
									// conflict here, in the same way as the upload loop does
									if (!remote.isDeleted) content = await loadContent();
									if (remote.isDeleted || (content && content.updated_time > heldBackSyncTime)) {
										action = getConflictType(local);
										reason = remote.isDeleted ? 'remote has been deleted, but local is held back with changes' : 'both remote and local have changes, and local is held back from upload';
									} else {
										reason = 'skipping: local is held back from upload';
									}
								} else if (remote.isDeleted) {
									action = SyncAction.DeleteLocal;
									reason = 'remote has been deleted';
								} else {
									if (localFoldersToDelete.has(remoteId)) {
										logger.debug('Removing a scheduled folder deletion (', remoteId, '). It was recreated by sync.');
										localFoldersToDelete.delete(remoteId);
									}

									if (this.api().supportsAccurateTimestamp && remote.jop_updated_time === local.updated_time) {
										// Nothing to do, and no need to fetch the content
									} else {
										content = await loadContent();
										// Load the latest updated_time, otherwise a change made during a long delta step could overwrite the local version without making a conflict
										const latestLocalState = await ItemClass.load(remoteId, { fields: ['updated_time'] });
										const localUpdatedTime = latestLocalState ? latestLocalState.updated_time : local.updated_time;
										if (content && content.updated_time > localUpdatedTime) {
											action = SyncAction.UpdateLocal;
											reason = 'remote is more recent than local';
										} else if (enableEnhancedBasicDeltaAlgorithm()) {
											// When the enhanced basic delta algorithm is first used, all items are rescanned and we need to persist the remoteItemUpdatedTime
											// to set up the initial synced state. This also catches the case if content.updated_time < local.updated_time due to manual manipulation
											// of the md files, to prevent these items being continually fetched on every sync
											const syncTime = localItemMetadata.get(local.id)?.sync_time ?? 0;
											await ItemClass.saveSyncTime(syncTargetId, local, syncTime, remote.updated_time);
										}
									}
								}
							}
						} catch (error) {
							if (error.code === 'rejectedByTarget' || error.code === 'malformedItem') {
								this.progressReport_.errors.push(error);
								logger.warn(`Skipping item from sync target: ${path}: ${error.message}`);
								action = null;
							} else {
								error.message = `On file ${path}: ${error.message}`;
								throw error;
							}
						}

						if (this.testingHooks_.indexOf('skipRevisions') >= 0 && content && content.type_ === BaseModel.TYPE_REVISION) action = null;

						if (!action) continue;

						this.logSyncOperation(action, local, remote, reason);

						if (conflictActions.includes(action)) {
							// Assume readOnly=false: At this point, a conflict action means that the local item has changes
							// and thus usually isn't read-only. Even if it is, changes will be rejected when the item is
							// eventually uploaded.
							const readOnly = false;
							await handleConflictAction(action, ItemClass, !remote.isDeleted, content, local, syncTargetId, readOnly, action => this.dispatch(action));
							continue;
						}

						if (action === SyncAction.CreateLocal || action === SyncAction.UpdateLocal) {
							if (content === null) {
								logger.warn(`Remote has been deleted between now and the delta() call? In that case it will be handled during the next sync: ${path}`);
								continue;
							}
							content = ItemClass.filter(content);

							// 2017-12-03: This was added because the new user_updated_time and user_created_time properties were added
							// to the items. However changing the database is not enough since remote items that haven't been synced yet
							// will not have these properties and, since they are required, it would cause a problem. So this check
							// if they are present and, if not, set them to a reasonable default.
							// Let's leave these two lines for 6 months, by which time all the clients should have been synced.
							if (!content.user_updated_time) content.user_updated_time = content.updated_time;
							if (!content.user_created_time) content.user_created_time = content.created_time;

							// The downloaded version becomes the base, so both sides share an ancestor. An
							// encrypted note carries no title or body, so the base is left empty until the
							// decryption worker records it
							const isNote = content.type_ === BaseModel.TYPE_NOTE;
							const baseVersion = isNote ? {
								base_body: (content as NoteEntity).body ?? '',
								base_title: (content as NoteEntity).title ?? '',
								base_conflict_note_id: '',
							} : null;

							// eslint-disable-next-line @typescript-eslint/no-explicit-any -- BaseItem.save options bag with route-specific keys (isNew, oldItem) added below
							const options: any = {
								autoTimestamp: false,
								nextQueries: BaseItem.updateSyncTimeQueries(syncTargetId, content, BaseItem.remoteItemSyncTime(content.updated_time), baseVersion, remote.updated_time),
								changeSource: ItemChange.SOURCE_SYNC,
							};
							if (action === SyncAction.CreateLocal) options.isNew = true;
							if (action === SyncAction.UpdateLocal) options.oldItem = local;

							const creatingOrUpdatingResource = content.type_ === BaseModel.TYPE_RESOURCE && (action === SyncAction.CreateLocal || action === SyncAction.UpdateLocal);

							if (creatingOrUpdatingResource) {
								if (content.size >= this.maxResourceSize()) {
									await handleCannotSyncItem(ItemClass, syncTargetId, content, `File "${content.title}" is larger than allowed ${this.maxResourceSize()} bytes. Beyond this limit, the mobile app would crash.`, BaseItem.SYNC_ITEM_LOCATION_REMOTE);
									continue;
								}

								await ResourceLocalState.save({ resource_id: content.id, fetch_status: Resource.FETCH_STATUS_IDLE });
							}

							if (content.type_ === ModelType.MasterKey) {
								// Special case for master keys - if we download
								// one, we only add it to the store if it's not
								// already there. That can happen for example if
								// the new E2EE migration was processed at a
								// time a master key was still on the sync
								// target. In that case, info.json would not
								// have it.
								//
								// If info.json already has the key we shouldn't
								// update because the most up to date keys
								// should always be in info.json now.
								const existingMasterKey = await MasterKey.load(content.id);
								if (!existingMasterKey) {
									logger.info(`Downloaded a master key that was not in info.json - adding it to the store. ID: ${content.id}`);
									await MasterKey.save(content);
								}
							} else {
								// An older client drops is_locked when it edits a shared locked note. Its change is discarded and the
								// local version is pushed back, ahead of the remote time. is_locked and share_id are outside the E2EE payload.
								if (content.type_ === BaseModel.TYPE_NOTE && content.share_id && content.is_locked === undefined && local?.is_locked) {
									const nextQueries = BaseItem.updateSyncTimeQueries(syncTargetId, local, BaseItem.remoteItemSyncTime(content.updated_time), null, remote.updated_time);
									await ItemClass.save({ id: local.id, updated_time: content.updated_time + 1 }, { autoTimestamp: false, changeSource: ItemChange.SOURCE_SYNC, nextQueries });
									continue;
								}

								const saved = await ItemClass.save(content, options);

								// Ensure that the item can be found if another create/update event is received for the same item:
								if (!local) {
									locals.push(saved);
								}

								// Dispatched before the revision cleanup below: the reload marker is what
								// makes queued editor saves stale, so it must advance before any await here.
								if (action === SyncAction.UpdateLocal && content.type_ === BaseModel.TYPE_NOTE && content.id) {
									// Force the viewer / editor to reload on mobile, if a note is updated and it is currently open
									this.dispatch({
										type: 'EDITOR_NOTE_NEEDS_RELOAD',
										noteId: content.id,
									});
								}

								if (isNoteLockEnabled() && content.type_ === BaseModel.TYPE_NOTE && NoteLockNote.isLocking(content, local)) {
									// A note that was locked on another device may still have plaintext
									// revisions locally, so clear them when the lock state arrives through sync.
									try {
										await RevisionService.instance().deleteUnencryptedHistoryForNote(content.id, { sourceDescription: 'Synchronizer: note lock' });
									} catch (error) {
										logger.warn(`Could not delete unencrypted revisions for locked note ${content.id}`, error);
									}
								}
							}

							if (creatingOrUpdatingResource) this.dispatch({ type: 'SYNC_CREATED_OR_UPDATED_RESOURCE', id: content.id });

							// if (!hasAutoEnabledEncryption && content.type_ === BaseModel.TYPE_MASTER_KEY && !masterKeysBefore) {
							// 	hasAutoEnabledEncryption = true;
							// 	logger.info('One master key was downloaded and none was previously available: automatically enabling encryption');
							// 	logger.info('Using master key: ', content.id);
							// 	await this.encryptionService().enableEncryption(content);
							// 	await this.encryptionService().loadMasterKeysFromSettings();
							// 	logger.info('Encryption has been enabled with downloaded master key as active key. However, note that no password was initially supplied. It will need to be provided by user.');
							// }

							if (content.encryption_applied) this.dispatch({ type: 'SYNC_GOT_ENCRYPTED_ITEM' });
						} else if (action === SyncAction.DeleteLocal) {
							if (local.type_ === BaseModel.TYPE_FOLDER) {
								localFoldersToDelete.add(local.id);
								continue;
							}

							const ItemClass = BaseItem.itemClass(local.type_);
							await ItemClass.delete(
								local.id,
								{
									trackDeleted: false,
									changeSource: ItemChange.SOURCE_SYNC,
									sourceDescription: 'sync: deleteLocal',
								},
							);
						}
					}

					// If user has cancelled, don't record the new context (2) so that synchronisation
					// can start again from the previous context (1) next time. It is ok if some items
					// have been synced between (1) and (2) because the loop above will handle the same
					// items being synced twice as an update. If the local and remote items are identical
					// the update will simply be skipped.
					if (!hasCancelled) {
						if (options.saveContextHandler) {
							const deltaToSave = { ...listResult.context };
							// Remove these two variables because they can be large and can be rebuilt
							// the next time the sync is started.
							delete deltaToSave.statsCache;
							delete deltaToSave.statIdsCache;
							options.saveContextHandler({ delta: deltaToSave });
						}

						if (!listResult.hasMore) {
							newDeltaContext = listResult.context;
							break;
						}
						context = listResult.context;
					}
				}

				outputContext.delta = newDeltaContext ? newDeltaContext : lastContext.delta;

				// ------------------------------------------------------------------------
				// Delete the folders that have been collected in the loop above.
				// Folders are always deleted last, and only if they are empty.
				// If they are not empty it's considered a conflict since whatever deleted
				// them should have deleted their content too. In that case, all its notes
				// are marked as "is_conflict".
				// ------------------------------------------------------------------------

				if (!this.cancelling()) {
					for (const folderId of localFoldersToDelete) {
						const noteIds = await Folder.noteIds(folderId);
						if (noteIds.length) {
							logger.warn('Conflict: Folder to be deleted', folderId, 'still contains notes', noteIds);
							// CONFLICT
							await Folder.markNotesAsConflict(folderId);
						}

						const deletionOptions: DeleteOptions = {
							deleteChildren: false,
							trackDeleted: false,
							changeSource: ItemChange.SOURCE_SYNC,
							sourceDescription: 'Sync',
						};
						await Folder.delete(folderId, deletionOptions);
					}
				}

				if (!this.cancelling()) {
					await BaseItem.deleteOrphanSyncItems();
				}
			} // DELTA STEP
		} catch (error) {
			hasCaughtError = true;

			if (error.code === ErrorCode.MustUpgradeApp) {
				this.dispatch({
					type: 'MUST_UPGRADE_APP',
					message: error.message,
					appMinVersion: error.details,
				});
			}

			if (throwOnError) {
				errorToThrow = error;
			} else if (error && ['cannotEncryptEncrypted', 'noActiveMasterKey', 'processingPathTwice', 'failSafe', 'lockError', 'outdatedSyncTarget'].indexOf(error.code) >= 0) {
				// Only log an info statement for this since this is a common condition that is reported
				// in the application, and needs to be resolved by the user.
				// Or it's a temporary issue that will be resolved on next sync.
				logger.info(error.message);

				if (error.code === 'failSafe' || error.code === 'lockError') {
					// Get the message to display on UI, but not in testing to avoid polluting stdout
					if (!shim.isTestingEnv()) this.progressReport_.errors.push(error.message);
					this.logLastRequests();
				}
			} else if (error.code === 'unknownItemType') {
				this.progressReport_.errors.push(_('Unknown item type downloaded - please upgrade Joplin to the latest version'));
				logger.error(error);
			} else if (error.code === 'changedDuringSync') {
				// We want to re-trigger the sync in this scenario
				hasCaughtError = false;
				logger.info(error.message);
			} else {
				logger.error(error);
				if (error.details) logger.error('Details:', error.details);

				const isLocalWebDavServer = Setting.value('sync.target') === SyncTargetRegistry.nameToId('webdav') && isLocalServer(Setting.value('sync.6.path'));

				// Don't save to the report errors that are due to things like temporary network errors or timeout, except if using a local WebDAV server, in which
				// case timeout errors can occur when the server is actually down. Those type of errors happen consistently when a local server is down when using
				// the Android app in particular, but they can also happen on the desktop app in some circumstances. The usage of a local WebDAV server is most useful
				// on Android, as it can be used as an alternative to file system sync, in order to work around performance issues related to SAF
				if (!shim.fetchRequestCanBeRetried(error) || isLocalWebDavServer) {
					this.progressReport_.errors.push(error);
					this.logLastRequests();
				}
			}
		}

		// The user doesn't have to confirm again after a network error. A confirmation made meanwhile is newer, so it's kept.
		for (const [id, updatedTime] of unusedPlaintextUploadConfirmations) {
			if (!this.pendingPlaintextUploadConfirmations_.has(id)) this.pendingPlaintextUploadConfirmations_.set(id, updatedTime);
		}

		try {
			// Update published/unpublished status after the main sync to avoid conflicts.
			// See https://github.com/laurent22/joplin/issues/16167.
			if (!hasCaughtError && !this.cancelling()) {
				await Note.updatePublishedNotes(this.shareService_ ? this.shareService_.shares : []);
			}
		} catch (error) {
			logger.error('Failed to save note publication status', error);
			this.progressReport_.errors.push(error);
		}

		if (syncLock) {
			this.lockHandler().stopAutoLockRefresh(syncLock);
			await this.lockHandler().releaseLock(LockType.Sync, this.lockClientType(), this.clientId_);
		}

		this.syncTargetIsLocked_ = false;

		let cancelledBeforeClearedState = false;

		if (this.cancelling()) {
			logger.info('Synchronisation was cancelled.');
			this.cancelling_ = false;
			cancelledBeforeClearedState = true;
		}

		this.progressReport_.completedTime = time.unixMs();

		this.logSyncOperation('finished', null, null, `Synchronisation finished [${synchronizationId}]`);

		await this.logSyncSummary(this.progressReport_);

		const hasErrors = Synchronizer.reportHasErrors(this.progressReport_);

		eventManager.emit(EventName.SyncComplete, {
			withErrors: hasErrors,
		});

		await checkDisabledSyncItemsNotification(action => this.dispatch(action));

		this.onProgress_ = function() {};
		this.progressReport_ = { errors: [] };

		this.dispatch({ type: 'SYNC_COMPLETED', isFullSync: this.isFullSync(syncSteps) });

		this.state_ = 'idle';

		if (errorToThrow) throw errorToThrow;
		let hasOutgoingChanges = false;

		// If there are any un-synced outgoing changes made up to the point just before the sync completes, then trigger the sync again to reduce the likelihood
		// that the user will close or minimise the app when there are un-synced changes, because the sync is reported as completed.
		// IMPORTANT: This must be the very last step in the sync, to avoid any window to allow an un-synced change to get missed
		if (!hasErrors && !hasCaughtError && !cancelledBeforeClearedState && !this.cancelling()) {
			const result = await BaseItem.itemsThatNeedSync(syncTargetId, 100, () => this.cancelling());

			if (result.items.length > 0) {
				logger.info('There are more outgoing changes to sync, schedule the sync again');
				// Tests drive syncs explicitly - a scheduled sync would run later, in another test, via the
				// registry's own synchroniser, which isn't set up in tests.
				if (!shim.isTestingEnv()) void reg.scheduleSync(reg.syncAsYouTypeInterval(), { syncSteps }, true);
				hasOutgoingChanges = true;
			}
		}

		if (!hasOutgoingChanges) this.dispatch({ type: 'SYNC_PENDING_UPDATE', value: false });

		return outputContext;
	}
}
