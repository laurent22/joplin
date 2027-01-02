import { _ } from '@joplin/lib/locale';
import Setting from '@joplin/lib/models/Setting';
import SyncTargetRegistry from '@joplin/lib/SyncTargetRegistry';
import MigrationHandler from '@joplin/lib/services/synchronizer/MigrationHandler';
import ResourceFetcher from '@joplin/lib/services/ResourceFetcher';
import Synchronizer, { SyncStartOptions } from '@joplin/lib/Synchronizer';
import { masterKeysWithoutPassword } from '@joplin/lib/services/e2ee/utils';
import { appTypeToLockType } from '@joplin/lib/services/synchronizer/LockHandler';
import BaseCommand from './base-command';
import app from './app';
import { OneDriveApiNodeUtils } from '@joplin/lib/onedrive-api-node-utils';
import { reg } from '@joplin/lib/registry';
const { cliUtils } = require('./cli-utils.js');
const md5 = require('md5');
import * as locker from 'proper-lockfile';
import { pathExists, writeFile } from 'fs-extra';
import { checkIfLoginWasSuccessful, fetchLoginUrl, generateAppId, generateApplicationConfirmUrl, isJoplinOAuthSyncTarget } from '@joplin/lib/services/joplinOAuthUtils';
import Logger from '@joplin/utils/Logger';
import ShareService from '@joplin/lib/services/share/ShareService';
import SyncTargetOneDrive from '@joplin/lib/SyncTargetOneDrive';
import SyncTargetDropbox from '@joplin/lib/SyncTargetDropbox';
import { heldBackItemsToConfirm, heldBackItemToLine, loadPlaintextUploadHeldBackItemGroups, plaintextUploadBannerMessage, plaintextUploadFaqUrl, PlaintextUploadReason } from '@joplin/lib/services/synchronizer/utils/plaintextUploadHeldBackItems';

const logger = Logger.create('command-sync');

class Command extends BaseCommand {

	private syncTargetId_: number = null;
	private releaseLockFn_: ()=> Promise<void> = null;
	private oneDriveApiUtils_: OneDriveApiNodeUtils | null = null;

	public usage() {
		return 'sync';
	}

	public description() {
		return _('Synchronises with remote storage.');
	}

	public options() {
		return [
			['--target <target>', _('Sync to provided target (defaults to sync.target config value)')],
			['--upgrade', _('Upgrade the sync target to the latest version.')],
			['--use-lock <value>', 'Disable local locks that prevent multiple clients from synchronizing at the same time (Default = 1)'],
		];
	}

	private static async lockFile(filePath: string) {
		return locker.lock(filePath, { stale: 1000 * 60 * 5 });
	}

	private static async isLocked(filePath: string) {
		return locker.check(filePath);
	}

	public async doAuth() {
		const syncTarget = reg.syncTarget(this.syncTargetId_);
		const syncTargetMd = SyncTargetRegistry.idToMetadata(this.syncTargetId_);

		if (this.syncTargetId_ === 3 || this.syncTargetId_ === 4) {
			// OneDrive
			this.oneDriveApiUtils_ = new OneDriveApiNodeUtils((syncTarget as SyncTargetOneDrive).api());
			const auth = await this.oneDriveApiUtils_.oauthDance({
				log: (s: string) => {
					return this.stdout(s);
				},
			});
			this.oneDriveApiUtils_ = null;

			Setting.setValue(`sync.${this.syncTargetId_}.auth`, auth ? JSON.stringify(auth) : null);
			if (!auth) {
				this.stdout(_('Authentication was not completed (did not receive an authentication token).'));
				return false;
			}

			return true;
		} else if (syncTargetMd.name === 'dropbox') {
			// Dropbox
			const api = await (syncTarget as SyncTargetDropbox).api();
			const loginUrl = api.loginUrl();
			this.stdout(_('To allow Joplin to synchronise with Dropbox, please follow the steps below:'));
			this.stdout(_('Step 1: Open this URL in your browser to authorise the application:'));
			this.stdout(loginUrl);
			const authCode = await this.prompt(_('Step 2: Enter the code provided by Dropbox:'), { type: 'string' });
			if (!authCode) {
				this.stdout(_('Authentication was not completed (did not receive an authentication token).'));
				return false;
			}

			const response = await api.execAuthToken(authCode);
			Setting.setValue(`sync.${this.syncTargetId_}.auth`, response.access_token);
			api.setAuthToken(response.access_token);
			return true;
		} else if (isJoplinOAuthSyncTarget(syncTargetMd.id)) {
			const id = syncTargetMd.id;
			const applicationAuthId = generateAppId();
			const checkForCredentials = async () => {
				try {
					const response = await checkIfLoginWasSuccessful({
						syncTarget: id,
						apiBaseUrl: Setting.value(`sync.${id}.path`),
						applicationAuthId,
					});
					if (response && response.success) {
						return response;
					}
					return null;
				} catch (error) {
					logger.error(error);
					throw error;
				}
			};

			const apiBaseUrl = Setting.value(`sync.${id}.path`);
			const websiteBaseUrl = await fetchLoginUrl(id, apiBaseUrl);
			// Older versions of Joplin Server won't return a website base URL
			if (websiteBaseUrl) {
				const confirmUrl = `${websiteBaseUrl}/applications/${applicationAuthId}/confirm`;

				this.stdout(_('To allow Joplin to synchronise with %s, please log in using this URL:', syncTargetMd.label));
				const urlWithClient = await generateApplicationConfirmUrl(confirmUrl);
				this.stdout(urlWithClient);

				const authorized = await this.prompt(_('Have you authorised the application login in the above URL?'), { booleanAnswerDefault: 'y' });
				if (!authorized) return false;
				const result = await checkForCredentials();
				if (!result) return false;
				return true;
			}
		}

		this.stdout(_('Not authenticated with %s. Please provide any missing credentials.', syncTargetMd.label));
		return false;
	}

	public cancelAuth() {
		if (this.oneDriveApiUtils_) {
			this.oneDriveApiUtils_.cancelOAuthDance();
			return;
		}
	}

	public doingAuth() {
		return !!this.oneDriveApiUtils_;
	}

	public async action(args: { options: { useLock?: number; target?: number; upgrade?: boolean } }) {
		this.releaseLockFn_ = null;

		// Lock is unique per profile/database
		const lockFilePath = `${require('os').tmpdir()}/synclock_${md5(escape(Setting.value('profileDir')))}`; // https://github.com/pvorb/node-md5/issues/41
		if (!(await pathExists(lockFilePath))) await writeFile(lockFilePath, 'synclock');

		const useLock = args.options.useLock !== 0;

		if (useLock) {
			try {
				if (await Command.isLocked(lockFilePath)) throw new Error(_('Synchronisation is already in progress.'));

				this.releaseLockFn_ = await Command.lockFile(lockFilePath);
			} catch (error) {
				if (error.code === 'ELOCKED') {
					const msg = _('Lock file is already being hold. If you know that no synchronisation is taking place, you may delete the lock file at "%s" and resume the operation.', error.file);
					this.stdout(msg);
					return;
				}
				throw error;
			}
		}

		const cleanUp = async () => {
			cliUtils.redrawDone();
			if (this.releaseLockFn_) {
				await this.releaseLockFn_();
				this.releaseLockFn_ = null;
			}
		};

		try {
			this.syncTargetId_ = Setting.value('sync.target');
			if (args.options.target) this.syncTargetId_ = args.options.target;

			const syncTarget = reg.syncTarget(this.syncTargetId_);

			if (!(await syncTarget.isAuthenticated())) {
				app().gui().showConsole();
				app().gui().maximizeConsole();

				const authDone = await this.doAuth();
				if (!authDone) return cleanUp();
			}

			const sync = await syncTarget.synchronizer();

			const options: SyncStartOptions = {
				onProgress: (report) => {
					const lines = Synchronizer.reportToLines(report);
					if (lines.length) cliUtils.redraw(lines.join(' '));
				},
			};

			this.stdout(_('Synchronisation target: %s (%s)', Setting.enumOptionLabel('sync.target', this.syncTargetId_), this.syncTargetId_));

			if (!sync) throw new Error(_('Cannot initialise synchroniser.'));

			if (args.options.upgrade) {
				let migrationError = null;

				try {
					const migrationHandler = new MigrationHandler(
						sync.api(),
						reg.db(),
						sync.lockHandler(),
						appTypeToLockType(Setting.value('appType')),
						Setting.value('clientId'),
					);

					migrationHandler.setLogger(cliUtils.stdoutLogger(this.stdout.bind(this)));

					await migrationHandler.upgrade();
				} catch (error) {
					migrationError = error;
				}

				if (!migrationError) {
					Setting.setValue('sync.upgradeState', Setting.SYNC_UPGRADE_STATE_IDLE);
					await Setting.saveAll();
				}

				if (migrationError) throw migrationError;

				return cleanUp();
			}

			// Refresh share invitations -- if running without a GUI, some of the
			// maintenance tasks may otherwise be skipped.
			await ShareService.instance().maintenance();

			this.stdout(_('Starting synchronisation...'));

			const contextKey = `sync.${this.syncTargetId_}.context`;
			let context = Setting.value(contextKey);

			context = context ? JSON.parse(context) : {};
			options.context = context;

			try {
				const newContext = await sync.start(options);
				Setting.setValue(contextKey, JSON.stringify(newContext));
			} catch (error) {
				if (error.code === 'alreadyStarted') {
					this.stdout(error.message);
				} else {
					throw error;
				}
			}

			if (app().store().getState().mustResolveE2eeEnabledConflict) {
				this.stdout(
					_('Encryption has been disabled remotely: Run either "%s" (to disable encryption) or "%s" (to keep encryption enabled)', 'e2ee disable', 'e2ee re-enable'),
				);
			}

			// When using the tool in command line mode, the ResourceFetcher service is
			// not going to be running in the background, so the resources need to be
			// explicitly downloaded below.
			if (!app().hasGui()) {
				this.stdout(_('Downloading resources...'));
				await ResourceFetcher.instance().fetchAll();
				await ResourceFetcher.instance().waitForAllFinished();
			}

			await this.printPlaintextUploadHeldBackItems();

			const noPasswordMkIds = await masterKeysWithoutPassword();
			if (noPasswordMkIds.length) this.stdout(`/!\\ ${_('Your password is needed to decrypt some of your data. Type `:e2ee decrypt` to set it.')}`);

			await app().refreshCurrentFolder();
		} catch (error) {
			await cleanUp();
			throw error;
		}

		if (Setting.value('sync.upgradeState') > Setting.SYNC_UPGRADE_STATE_IDLE) {
			this.stdout(`/!\\ ${_('Sync target must be upgraded! Run `%s` to proceed.', 'sync --upgrade')}`);
			app().gui().showConsole();
			app().gui().maximizeConsole();
		}

		await cleanUp();
	}

	private async printPlaintextUploadHeldBackItems() {
		const groups = await loadPlaintextUploadHeldBackItemGroups(this.syncTargetId_, ShareService.instance().shares);
		const items = groups
			.filter(group => group.reason !== PlaintextUploadReason.None)
			.flatMap(group => group.items.map(item => ({ item, group })));
		if (!items.length) return;

		const maxListedItems = 10;
		const causes = {
			published: items.some(({ group }) => group.reason === PlaintextUploadReason.Published),
			unencryptedShare: items.some(({ group }) => group.reason === PlaintextUploadReason.UnencryptedShare),
			unknownShare: items.some(({ group }) => group.reason === PlaintextUploadReason.UnknownShare),
			shareRootTitle: '',
		};
		const lines = [`/!\\ ${plaintextUploadBannerMessage(heldBackItemsToConfirm(groups).length, causes)}`];
		for (const { item, group } of items.slice(0, maxListedItems)) {
			lines.push(`  ${heldBackItemToLine(item)}: ${group.label}`);
		}
		if (items.length > maxListedItems) lines.push(`  ${_('...and %d more', items.length - maxListedItems)}`);
		lines.push(_('To upload them, run "%s". Only do this if you use published notes or unencrypted shared notebooks.', 'config encryption.allowUnencryptedUploads true'));
		lines.push(_('See %s for more information.', plaintextUploadFaqUrl));
		this.stdout(lines.join('\n'));
	}

	public async cancel() {
		if (this.doingAuth()) {
			this.cancelAuth();
			return;
		}

		const syncTargetId = this.syncTargetId_ ? this.syncTargetId_ : Setting.value('sync.target');

		cliUtils.redrawDone();

		this.stdout(_('Cancelling... Please wait.'));

		const syncTarget = reg.syncTarget(syncTargetId);

		if (await syncTarget.isAuthenticated()) {
			const sync = await syncTarget.synchronizer();
			if (sync) await sync.cancel();
		} else {
			if (this.releaseLockFn_) await this.releaseLockFn_();
			this.releaseLockFn_ = null;
		}

		this.syncTargetId_ = null;
	}

	public cancellable() {
		return true;
	}
}

module.exports = Command;
