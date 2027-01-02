import Logger from '@joplin/utils/Logger';
import { Dispatch } from 'redux';
import { _, _n } from '../../locale';
import type { NoteLockMigrationStatus } from '../../reducer';
import Note from '../../models/Note';
import Revision from '../../models/Revision';
import RevisionService from '../RevisionService';
import BaseModel from '../../BaseModel';
import { ExportModuleOutputFormat } from '../interop/types';
import time from '../../time';
import shim, { MessageBoxType } from '../../shim';
import Setting from '../../models/Setting';
import EncryptionService from '../e2ee/EncryptionService';
import { adoptNoteLockKeyConflict, noteLockKeyConflict } from '../synchronizer/syncInfoUtils';
import isNoteLockEnabled from './isNoteLockEnabled';
import NoteLockKey, { DecryptedNoteLockKey } from './NoteLockKey';
import NoteLockSession from './NoteLockSession';
import NoteLockService from './NoteLockService';
import Synchronizer from '../../Synchronizer';

const logger = Logger.create('NoteLockKeyMigration');

// JEX or RAW backups running now. Counted, since two can run at once and the first to finish must not clear the flag.
let backupExportsRunning = 0;
// JEX or RAW imports running now. One that runs while a migration starts can add notes under the old key after the migration
// has passed them.
let backupImportsRunning = 0;

// Saved at once rather than later with the other settings, since the item re-encrypted next is written straight away, and a
// crash before a later save would leave that item depending on a key the flag does not protect.
const markParkedKeyUsed = async () => {
	if (Setting.value('noteLock.parkedKeyUsed')) return;
	Setting.setValue('noteLock.parkedKeyUsed', true);
	try {
		await Setting.saveAll();
	} catch (error) {
		// Left unset, so the next item tries to save it again before it is written.
		Setting.setValue('noteLock.parkedKeyUsed', false);
		throw error;
	}
};

export interface NoteLockKeyMigrationResult {
	migrated: number;
	// Locked with a key that is neither the local nor the sync target one, so nothing here can read them.
	skipped: number;
	failed: number;
	// Still encrypted by sync, so their note lock body cannot be read yet. A retry once they are decrypted picks them up.
	awaitingDecryption: number;
	// Note history of locked notes, counted apart from the notes so a failed history version is not mistaken for a failed note.
	failedRevisions: number;
}

// Re-encrypts the notes locked with the local key to the target key; notes already done are left alone, so a retry only
// touches the rest. A re-encryption uses the same key on both sides and only rewrites what an older encryption method left.
// Checked here, after the passwords, so nothing can start in between the checks and the run.
const runMigration = async (localKey: DecryptedNoteLockKey, targetKey: DecryptedNoteLockKey, reencrypt: boolean, onStarted: ()=> void, bulkChangeRunning: boolean, backupExportRunning: boolean) => {
	if (NoteLockSession.instance().isMigrating()) throw new Error(_('This cannot be done while a migration is in progress.'));
	// A note locked by the bulk change after the migration passed it would stay under the old key or method.
	if (bulkChangeRunning) throw new Error(_('Please wait until the current note lock change has finished.'));
	// The backup would hold notes under the new key without the key file for it.
	if (backupExportRunning || backupExportsRunning) throw new Error(_('Please wait until the current export has finished.'));
	const encryptionService = EncryptionService.instance();
	const isDone = (header: Record<string, string | number>) => {
		return header.masterKeyId === targetKey.id && (!reencrypt || header.encryptionMethod === encryptionService.defaultEncryptionMethod());
	};
	const result: NoteLockKeyMigrationResult = { migrated: 0, skipped: 0, failed: 0, awaitingDecryption: 0, failedRevisions: 0 };
	// A sync download could change a locked note between its load and save below, and the save would overwrite it. Checked
	// in the same step as setMigrating, so a sync cannot start in between: once migrating, the sync refuses to start.
	if (Synchronizer.inProgress()) throw new Error(_('Please wait until the current synchronisation has finished.'));
	if (backupImportsRunning) throw new Error(_('Please wait until the current import has finished.'));
	NoteLockSession.instance().setMigrating(true);
	try {
		onStarted?.();
		// The version of a note that is still waiting to go into its history is dropped, not re-encrypted. After a key migration it
		// could not be read anymore. After a re-encryption it still could, so there it is a trade-off. It is also dropped for these
		// notes, which are already done, since it may be from before an earlier run.
		const doneNoteIds: string[] = [];
		for (const noteId of await Note.lockedNoteIds()) {
			try {
				const { body, encryption_applied } = await Note.load(noteId, { fields: ['id', 'body', 'encryption_applied'] });
				if (encryption_applied) {
					result.awaitingDecryption++;
					continue;
				}
				const header = await encryptionService.decodeHeaderString(body, true);
				if (isDone(header)) {
					doneNoteIds.push(noteId);
					continue;
				}
				if (header.masterKeyId !== localKey.id) {
					result.skipped++;
					continue;
				}
				const note = await Note.load(noteId, { useNoteLock: true, noteLockKey: localKey });
				// A re-encryption keeps the key, so it leaves the parked key unused.
				if (!reencrypt) await markParkedKeyUsed();
				// The note keeps its own "updated" date; updated_time still moves so the re-encrypted note syncs.
				await Note.save({ ...note, updated_time: time.unixMs() }, { useNoteLock: true, noteLockKey: targetKey, autoTimestamp: false, resetBeforeNoteJson: true });
				result.migrated++;
			} catch (error) {
				logger.warn(`Could not migrate note ${noteId}:`, error);
				result.failed++;
			}
			// With the feature turned off the note was not re-encrypted, whether Note.save refused it or saved it ungated.
			if (!isNoteLockEnabled()) throw new Error(_('The migration of your locked notes was cancelled because the note lock feature was turned off.'));
		}
		// A locked revision holds the whole note rather than a diff, so its body is re-encrypted on its own. Revisions under
		// another key cannot be read here, so they are left as they are.
		for (const revisionId of await Revision.lockedRevisionIds()) {
			try {
				const revision = await Revision.load(revisionId);
				// Removed by the revision service since the list was read.
				if (!revision) continue;
				if (revision.encryption_applied) {
					result.awaitingDecryption++;
					continue;
				}
				const body = Revision.applyTextPatch('', revision.body_diff);
				const header = await encryptionService.decodeHeaderString(body, true);
				if (isDone(header)) continue;
				if (header.masterKeyId !== localKey.id) {
					result.skipped++;
					continue;
				}
				const plainBody = await NoteLockService.withDecryptedKey(scoped => scoped.decryptString(body), localKey);
				const targetBody = await NoteLockService.withDecryptedKey(scoped => scoped.encryptString(plainBody), targetKey);
				if (!reencrypt) await markParkedKeyUsed();
				// One millisecond later, so it is uploaded and other devices download it, while new history snapshots are still
				// spaced from it as before.
				await Revision.save({ id: revision.id, body_diff: Revision.createTextPatch('', targetBody), updated_time: revision.updated_time + 1 }, { autoTimestamp: false });
			} catch (error) {
				logger.warn(`Could not migrate revision ${revisionId}:`, error);
				result.failedRevisions++;
			}
			if (!isNoteLockEnabled()) throw new Error(_('The migration of your locked notes was cancelled because the note lock feature was turned off.'));
		}
		try {
			await RevisionService.instance().resetHistoryState(doneNoteIds);
		} catch (error) {
			logger.warn('Could not reset the note history state of the migrated notes:', error);
		}
	} finally {
		NoteLockSession.instance().setMigrating(false);
	}
	return result;
};

// The local key stays until finish, so an interrupted run loses nothing. onStarted runs once both passwords are accepted.
export const migrateLockedNotes = async (localPassword: string, targetPassword: string, onStarted: ()=> void = null, bulkChangeRunning = false, backupExportRunning = false) => {
	if (!isNoteLockEnabled()) throw new Error('Note lock is not enabled');
	const conflict = noteLockKeyConflict();
	if (!conflict) throw new Error('No note lock key conflict to migrate');
	const localKey = await NoteLockKey.instance().decrypt(localPassword);
	const targetKey: DecryptedNoteLockKey = {
		id: conflict.noteLockKey.id,
		plainText: await EncryptionService.instance().decryptMasterKeyContent(conflict.noteLockKey, targetPassword),
	};
	// A sync may have replaced the parked key while the passwords were checked. From here the sync leaves it alone.
	if (noteLockKeyConflict()?.noteLockKey.id !== targetKey.id) throw new Error(_('The note lock key on the sync target changed. Please try again.'));
	return runMigration(localKey, targetKey, false, onStarted, bulkChangeRunning, backupExportRunning);
};

// Moves the locked notes and their history to the current default encryption method, keeping the key.
export const reencryptLockedNotes = async (password: string, onStarted: ()=> void = null, bulkChangeRunning = false, backupExportRunning = false) => {
	if (!isNoteLockEnabled()) throw new Error('Note lock is not enabled');
	const key = await NoteLockKey.instance().decrypt(password);
	// The key migration replaces the key these notes would be re-encrypted with. Checked after the password, since a sync can
	// park a key meanwhile.
	if (noteLockKeyConflict()) throw new Error(_('This cannot be done while a migration is in progress.'));
	return runMigration(key, key, true, onStarted, bulkChangeRunning, backupExportRunning);
};

// Locked notes stay closed while a run goes, so after a run with no failures no note is left under the local key, apart
// from an editor save that was already queued when the run started.
export const finishNoteLockKeyMigration = () => {
	adoptNoteLockKeyConflict();
	NoteLockSession.instance().lock();
};

export const confirmAndSkipNoteLockKeyMigration = async (dispatch: Dispatch) => {
	if (await shim.showMessageBox(_('Warning: Notes still locked with the current note lock key will become permanently unreadable. Before continuing, it is recommended to first export all notes on this device as a JEX backup, which can be imported again later if the correct password is used. Are you sure you want to continue without migrating the remaining notes?'), { buttons: [_('Yes'), _('No')], type: MessageBoxType.Confirm, cancelId: 1 }) !== 0) return false;
	finishNoteLockKeyMigration();
	dispatch({ type: 'NOTE_LOCK_MIGRATION_STATUS_SET', value: null });
	return true;
};

// A JEX or RAW backup writes the note lock keys its locked notes need, so a migration must not start while one runs.
export const withBackupExportRunning = async <T>(format: string, run: ()=> Promise<T>) => {
	if (format !== ExportModuleOutputFormat.Jex && format !== ExportModuleOutputFormat.Raw) return run();
	if (backupExportsRunning++ === 0) BaseModel.dispatch({ type: 'NOTE_LOCK_BACKUP_EXPORT_RUNNING_SET', value: true });
	try {
		return await run();
	} finally {
		if (--backupExportsRunning === 0) BaseModel.dispatch({ type: 'NOTE_LOCK_BACKUP_EXPORT_RUNNING_SET', value: false });
	}
};

// A JEX or RAW backup brings in locked notes under the keys it was made with, so it must not run at the same time as a migration.
export const withBackupImportRunning = async <T>(format: string, run: ()=> Promise<T>) => {
	if (format !== ExportModuleOutputFormat.Jex && format !== ExportModuleOutputFormat.Raw) return run();
	if (NoteLockSession.instance().isMigrating()) throw new Error(_('This cannot be done while a migration is in progress.'));
	backupImportsRunning++;
	try {
		return await run();
	} finally {
		backupImportsRunning--;
	}
};

// A run rewrites locked notes, so a sync download meanwhile could be overwritten by it. The run checks the other way round.
export const checkNoteLockMigrationNotRunning = () => {
	if (NoteLockSession.instance().isMigrating()) throw new Error(_('Synchronisation is disabled until the migration of your locked notes is finished.'));
};

// Runs in the background once the passwords are accepted, so the app stays usable, and reports its progress for the
// banners. A key migration with failures keeps the target key parked for a retry or a skip.
const startInBackground = async (run: (onStarted: ()=> void)=> Promise<NoteLockKeyMigrationResult>, dispatch: Dispatch, onStarted: ()=> void, reencrypt: boolean) => {
	let started = false;
	let result: NoteLockKeyMigrationResult;
	try {
		result = await run(() => {
			started = true;
			onStarted();
			dispatch({ type: 'NOTE_LOCK_MIGRATION_STATUS_SET', value: { running: true, failed: 0, skipped: 0, awaitingDecryption: 0, failedRevisions: 0, reencrypt } });
		});
	} catch (error) {
		// Before the start the dialog is still open to show the error, after it the dialog is gone.
		if (!started) throw error;
		dispatch({ type: 'NOTE_LOCK_MIGRATION_STATUS_SET', value: null });
		await shim.showErrorDialog(error.message);
		return;
	}
	// A re-encryption keeps the key, so notes it did not reach stay readable and nothing is left to finish.
	if (!reencrypt && !result.failed && !result.awaitingDecryption && !result.failedRevisions) finishNoteLockKeyMigration();
	dispatch({ type: 'NOTE_LOCK_MIGRATION_STATUS_SET', value: { running: false, failed: result.failed, skipped: result.skipped, awaitingDecryption: result.awaitingDecryption, failedRevisions: result.failedRevisions, reencrypt } });
};

export const startNoteLockKeyMigration = (localPassword: string, targetPassword: string, dispatch: Dispatch, onStarted: ()=> void, bulkChangeRunning: boolean, backupExportRunning = false) => {
	return startInBackground(started => migrateLockedNotes(localPassword, targetPassword, started, bulkChangeRunning, backupExportRunning), dispatch, onStarted, false);
};

export const startNoteLockReencrypt = (password: string, dispatch: Dispatch, onStarted: ()=> void, bulkChangeRunning: boolean, backupExportRunning = false) => {
	return startInBackground(started => reencryptLockedNotes(password, started, bulkChangeRunning, backupExportRunning), dispatch, onStarted, true);
};

// The notes a run left under the local key, so the banner offers a retry or a skip.
export const notMigratedMessage = (status: NoteLockMigrationStatus) => {
	const parts = [];
	if (status.failed) parts.push(_n('%d locked note could not be migrated.', '%d locked notes could not be migrated.', status.failed, status.failed));
	if (status.failedRevisions) parts.push(_n('%d note history version of a locked note could not be migrated.', '%d note history versions of locked notes could not be migrated.', status.failedRevisions, status.failedRevisions));
	if (status.awaitingDecryption) parts.push(_n('%d locked item is still waiting to be decrypted and was not migrated yet.', '%d locked items are still waiting to be decrypted and were not migrated yet.', status.awaitingDecryption, status.awaitingDecryption));
	return withSkippedCount(parts.join(' '), status);
};

// Once a migration has moved anything to the parked key, a sync must not drop or replace it. A stored flag rather than
// reading which key each locked item uses, since that would mean reading every locked item at sync time.
export const parkedNoteLockKeyInUse = () => {
	return !!noteLockKeyConflict() && Setting.value('noteLock.parkedKeyUsed');
};

export const withSkippedCount = (message: string, status: NoteLockMigrationStatus) => {
	if (!status.skipped) return message;
	return `${message} ${_n('%d locked item was skipped because it is locked with another key.', '%d locked items were skipped because they are locked with another key.', status.skipped, status.skipped)}`;
};
