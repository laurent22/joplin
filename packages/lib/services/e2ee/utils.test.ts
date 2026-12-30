import { afterAllCleanUp, setupDatabaseAndSynchronizer, switchClient, encryptionService, expectNotThrow, expectThrow, kvStore, msleep, runWithFakeTimers, loadEncryptionMasterKey } from '../../testing/test-utils';
import MasterKey from '../../models/MasterKey';
import { activeMasterKeySanityCheck, loadMasterKeysFromSettings, migrateMasterPassword, migratePpk, resetMasterPassword, resolveE2eeEnabledStateConflict, setupAndEnableEncryption, showMissingMasterKeyMessage, showUnknownKeyFormatBanner, updateMasterPassword } from './utils';
import { localSyncInfo, masterKeyById, masterKeyEnabled, saveLocalSyncInfo, setActiveMasterKeyId, setMasterKeyEnabled, setPpk } from '../synchronizer/syncInfoUtils';
import Setting from '../../models/Setting';
import { generateKeyPair, generateKeyPairWithAlgorithm, getPpkAlgorithm, ppkPasswordIsValid, testing__setPpkMigrations_ } from './ppk/ppk';
import { PublicKeyAlgorithm } from './types';
import { EncryptionMethod } from './EncryptionService';
import { Second } from '@joplin/utils/time';
import shim from '../../shim';

describe('e2ee/utils', () => {

	beforeEach(async () => {
		await setupDatabaseAndSynchronizer(1);
		await switchClient(1);
	});

	afterAll(async () => {
		await afterAllCleanUp();
	});

	it('should tell if the missing master key message should be shown', async () => {
		const mk1 = await MasterKey.save(await encryptionService().generateMasterKey('111111'));
		const mk2 = await MasterKey.save(await encryptionService().generateMasterKey('111111'));

		expect(showMissingMasterKeyMessage(localSyncInfo(), [mk1.id])).toBe(true);
		expect(showMissingMasterKeyMessage(localSyncInfo(), [mk1.id, mk2.id])).toBe(true);
		expect(showMissingMasterKeyMessage(localSyncInfo(), [])).toBe(false);

		setMasterKeyEnabled(mk1.id, false);
		expect(showMissingMasterKeyMessage(localSyncInfo(), [mk1.id])).toBe(false);
		expect(showMissingMasterKeyMessage(localSyncInfo(), [mk1.id, mk2.id])).toBe(true);

		setMasterKeyEnabled(mk2.id, false);
		expect(showMissingMasterKeyMessage(localSyncInfo(), [mk1.id, mk2.id])).toBe(false);

		setMasterKeyEnabled(mk1.id, true);
		setMasterKeyEnabled(mk2.id, true);
		expect(showMissingMasterKeyMessage(localSyncInfo(), [mk1.id, mk2.id])).toBe(true);

		await expectNotThrow(async () => showMissingMasterKeyMessage(localSyncInfo(), ['not_downloaded_yet']));

		const syncInfo = localSyncInfo();
		syncInfo.masterKeys = [];
		expect(showMissingMasterKeyMessage(syncInfo, [mk1.id, mk2.id])).toBe(false);
	});

	it.each([
		[EncryptionMethod.KeyV1, false],
		[1234, true],
		[{ toString: 'throws if converted to string with String(...)' }, true],
	])('should decide whether to show the unknown key format banner (encryption method: %j, should show: %j)', async (encryptionMethod, shouldShow) => {
		await MasterKey.save({
			...await encryptionService().generateMasterKey('111111'),
			encryption_method: encryptionMethod as unknown as number,
		});

		expect(showUnknownKeyFormatBanner(localSyncInfo())).toBe(shouldShow);
	});

	it('should do ppk migration', async () => {
		const { reset } = testing__setPpkMigrations_([PublicKeyAlgorithm.RsaV1, PublicKeyAlgorithm.RsaV2]);

		try {
			const syncInfo = localSyncInfo();
			const testPassword = 'test--TEST';
			Setting.setValue('encryption.masterPassword', testPassword);
			syncInfo.ppk = await generateKeyPairWithAlgorithm(PublicKeyAlgorithm.RsaV1, encryptionService(), testPassword);
			saveLocalSyncInfo(syncInfo);

			expect(getPpkAlgorithm(localSyncInfo().ppk)).toBe(PublicKeyAlgorithm.RsaV1);
			await migratePpk();
			expect(getPpkAlgorithm(localSyncInfo().ppk)).toBe(PublicKeyAlgorithm.RsaV2);
		} finally {
			reset();
		}
	});

	it('should not undo ppk migration when the most recent public key algorithm is not in the migrations list', async () => {
		const { reset } = testing__setPpkMigrations_([PublicKeyAlgorithm.RsaV1]);

		try {
			const syncInfo = localSyncInfo();
			const testPassword = 'test--TEST';
			Setting.setValue('encryption.masterPassword', testPassword);
			syncInfo.ppk = await generateKeyPairWithAlgorithm(PublicKeyAlgorithm.RsaV2, encryptionService(), testPassword);
			saveLocalSyncInfo(syncInfo);

			expect(getPpkAlgorithm(localSyncInfo().ppk)).toBe(PublicKeyAlgorithm.RsaV2);
			await migratePpk();
			expect(getPpkAlgorithm(localSyncInfo().ppk)).toBe(PublicKeyAlgorithm.RsaV2);
		} finally {
			reset();
		}
	});

	it('should not migrate ppk if the key is up-to-date', async () => {
		const syncInfo = localSyncInfo();
		const testPassword = 'test 🔑';
		Setting.setValue('encryption.masterPassword', testPassword);
		const originalPpk = await generateKeyPair(encryptionService(), testPassword);
		syncInfo.ppk = originalPpk;
		saveLocalSyncInfo(syncInfo);

		const lastChangeTime = localSyncInfo().keyTimestamp('ppk');
		await migratePpk();
		expect(localSyncInfo().keyTimestamp('ppk')).toBe(lastChangeTime);
		expect(localSyncInfo().ppk.createdTime).toBe(originalPpk.createdTime);
	});

	it('should do the master password migration', async () => {
		const mk1 = await MasterKey.save(await encryptionService().generateMasterKey('111111'));
		const mk2 = await MasterKey.save(await encryptionService().generateMasterKey('222222'));

		Setting.setValue('encryption.passwordCache', {
			[mk1.id]: '111111',
			[mk2.id]: '222222',
		});

		await migrateMasterPassword();

		{
			expect(Setting.value('encryption.masterPassword')).toBe('');
			const newCache = Setting.value('encryption.passwordCache');
			expect(newCache[mk1.id]).toBe('111111');
			expect(newCache[mk2.id]).toBe('222222');
		}

		setActiveMasterKeyId(mk1.id);
		await migrateMasterPassword();

		{
			expect(Setting.value('encryption.masterPassword')).toBe('111111');
			const newCache = Setting.value('encryption.passwordCache');
			expect(newCache[mk1.id]).toBe(undefined);
			expect(newCache[mk2.id]).toBe('222222');
		}
	});

	it('should update the master password', async () => {
		const masterPassword1 = '111111';
		const masterPassword2 = '222222';
		Setting.setValue('encryption.masterPassword', masterPassword1);
		const mk1 = await MasterKey.save(await encryptionService().generateMasterKey(masterPassword1));
		const mk2 = await MasterKey.save(await encryptionService().generateMasterKey(masterPassword1));

		setPpk(await generateKeyPair(encryptionService(), masterPassword1));

		await updateMasterPassword(masterPassword1, masterPassword2);

		expect(Setting.value('encryption.masterPassword')).toBe(masterPassword2);
		expect(await ppkPasswordIsValid(encryptionService(), localSyncInfo().ppk, masterPassword1)).toBe(false);
		expect(await ppkPasswordIsValid(encryptionService(), localSyncInfo().ppk, masterPassword2)).toBe(true);
		expect(await encryptionService().checkMasterKeyPassword(await MasterKey.load(mk1.id), masterPassword1)).toBe(false);
		expect(await encryptionService().checkMasterKeyPassword(await MasterKey.load(mk2.id), masterPassword1)).toBe(false);
		expect(await encryptionService().checkMasterKeyPassword(await MasterKey.load(mk1.id), masterPassword2)).toBe(true);
		expect(await encryptionService().checkMasterKeyPassword(await MasterKey.load(mk2.id), masterPassword2)).toBe(true);

		await expectThrow(async () => updateMasterPassword('wrong', masterPassword1));
	});

	it('should tell which key failed when the master password cannot be changed', async () => {
		const masterPassword = '111111';
		Setting.setValue('encryption.masterPassword', masterPassword);
		setPpk(await generateKeyPair(encryptionService(), masterPassword));
		const validKey = await MasterKey.save(await encryptionService().generateMasterKey(masterPassword));
		const otherPasswordKey = await MasterKey.save(await encryptionService().generateMasterKey('333333'));

		await expect(updateMasterPassword(masterPassword, '222222')).rejects.toThrow(`Key ${otherPasswordKey.id} could not be reencrypted`);

		expect(Setting.value('encryption.masterPassword')).toBe(masterPassword);
		expect(await ppkPasswordIsValid(encryptionService(), localSyncInfo().ppk, masterPassword)).toBe(true);
		expect(await encryptionService().checkMasterKeyPassword(await MasterKey.load(validKey.id), masterPassword)).toBe(true);
	});

	it('should decrypt lazily-loaded keys successfully after changing the master password', async () => {
		const masterPassword1 = '111111';
		const masterPassword2 = '222222';
		Setting.setValue('encryption.masterPassword', masterPassword1);
		const activeKey = await MasterKey.save(await encryptionService().generateMasterKey(masterPassword1));
		const unloadedKey = await MasterKey.save(await encryptionService().generateMasterKey(masterPassword1));
		const lazyLoadedKey = await MasterKey.save(await encryptionService().generateMasterKey(masterPassword1));

		setActiveMasterKeyId(activeKey.id);
		// Decrypts the active key and caches the inactive key for lazy-loading
		await loadMasterKeysFromSettings(encryptionService());
		// Simulate an initially-unloaded key being lazy-loaded later
		await encryptionService().loadedMasterKey(lazyLoadedKey.id);

		await msleep(1);
		await updateMasterPassword(masterPassword1, masterPassword2);
		await loadMasterKeysFromSettings(encryptionService());

		// All keys should be loaded
		const expectLoaded = async (keyId: string) => {
			const updatedKey = await MasterKey.load(keyId);
			expect(encryptionService().isMasterKeyLoaded(updatedKey)).toBe(true);
		};
		const expectDecrypts = async (keyId: string) => {
			await expectNotThrow(async () => {
				await encryptionService().loadedMasterKey(keyId);
			});
		};
		const expectLoadsAndDecrypts = async (keyId: string) => {
			await expectLoaded(keyId);
			await expectDecrypts(keyId);
		};

		// Historically, the unloadedKey would fail to decrypt with "master key not loaded"
		await expectLoadsAndDecrypts(activeKey.id);
		await expectLoadsAndDecrypts(unloadedKey.id);
		await expectLoadsAndDecrypts(lazyLoadedKey.id);
	});

	it('should set and verify master password when a data key exists', async () => {
		const password = '111111';

		await MasterKey.save(await encryptionService().generateMasterKey(password));

		await expectThrow(async () => updateMasterPassword('', 'wrong'));
		await expectNotThrow(async () => updateMasterPassword('', password));
		expect(Setting.value('encryption.masterPassword')).toBe(password);
	});

	it('should set and verify master password when a private key exists', async () => {
		const password = '111111';

		setPpk(await generateKeyPair(encryptionService(), password));

		await expectThrow(async () => updateMasterPassword('', 'wrong'));
		await expectNotThrow(async () => updateMasterPassword('', password));
		expect(Setting.value('encryption.masterPassword')).toBe(password);
	});

	it('should only set the master password if not already set', async () => {
		expect(localSyncInfo().ppk).toBeFalsy();
		await updateMasterPassword('', '111111');
		expect(Setting.value('encryption.masterPassword')).toBe('111111');
		expect(localSyncInfo().ppk).toBeFalsy();
		expect(localSyncInfo().masterKeys.length).toBe(0);
	});

	it('should change the master password even if no key is present', async () => {
		await updateMasterPassword('', '111111');
		expect(Setting.value('encryption.masterPassword')).toBe('111111');

		await updateMasterPassword('111111', '222222');
		expect(Setting.value('encryption.masterPassword')).toBe('222222');
	});

	it('should reset a master password', async () => {
		const masterPassword1 = '111111';
		const masterPassword2 = '222222';
		Setting.setValue('encryption.masterPassword', masterPassword1);
		const mk1 = await MasterKey.save(await encryptionService().generateMasterKey(masterPassword1));
		const mk2 = await MasterKey.save(await encryptionService().generateMasterKey(masterPassword1));
		setPpk(await generateKeyPair(encryptionService(), masterPassword1));

		const previousPpk = localSyncInfo().ppk;
		await resetMasterPassword(encryptionService(), kvStore(), null, masterPassword2);

		expect(masterKeyEnabled(masterKeyById(mk1.id))).toBe(false);
		expect(masterKeyEnabled(masterKeyById(mk2.id))).toBe(false);
		expect(localSyncInfo().ppk.id).not.toBe(previousPpk.id);
		expect(localSyncInfo().ppk.privateKey.ciphertext).not.toBe(previousPpk.privateKey.ciphertext);
		expect(localSyncInfo().ppk.publicKey).not.toBe(previousPpk.publicKey);

		// Also check that a new master key has been created, that it is active and enabled
		expect(localSyncInfo().masterKeys.length).toBe(3);
		expect(localSyncInfo().activeMasterKeyId).toBe(localSyncInfo().masterKeys[2].id);
		expect(masterKeyEnabled(localSyncInfo().masterKeys[2])).toBe(true);
	});

	it('should fix active key selection issues - 1', async () => {
		const masterPassword1 = '111111';
		Setting.setValue('encryption.masterPassword', masterPassword1);
		const mk1 = await MasterKey.save(await encryptionService().generateMasterKey(masterPassword1));
		await msleep(1);
		await MasterKey.save(await encryptionService().generateMasterKey(masterPassword1));
		await msleep(1);
		const mk3 = await MasterKey.save(await encryptionService().generateMasterKey(masterPassword1));
		setActiveMasterKeyId(mk1.id);
		setMasterKeyEnabled(mk1.id, false);

		activeMasterKeySanityCheck();

		const syncInfo = localSyncInfo();
		expect(syncInfo.activeMasterKeyId).toBe(mk3.id);
	});

	it('should fix active key selection issues - 2', async () => {
		// Should not do anything if the active key is already an enabled one.
		const masterPassword1 = '111111';
		Setting.setValue('encryption.masterPassword', masterPassword1);
		const mk1 = await MasterKey.save(await encryptionService().generateMasterKey(masterPassword1));
		await msleep(1);
		await MasterKey.save(await encryptionService().generateMasterKey(masterPassword1));
		setActiveMasterKeyId(mk1.id);

		activeMasterKeySanityCheck();

		const syncInfo = localSyncInfo();
		expect(syncInfo.activeMasterKeyId).toBe(mk1.id);
	});

	it.each([
		{
			label: 'should allow re-enabling remote E2EE',
			reEnable: true,
			expectedFinalE2eeState: true,
		},
		{
			label: 'should allow disabling local E2EE',
			reEnable: false,
			acceptConfirmDialog: true,
			expectedFinalE2eeState: false,
		},
		{
			label: 'should allow the user to cancel disabling local E2EE',
			reEnable: false,
			acceptConfirmDialog: false,
			expectedFinalE2eeState: true,
		},
	])('should resolve E2EE enabled state conflicts: $label', async ({ reEnable, acceptConfirmDialog, expectedFinalE2eeState }) => {
		await setupAndEnableEncryption(encryptionService(), await loadEncryptionMasterKey());

		await runWithFakeTimers(async () => {
			const confirmDialogSpy = jest.spyOn(shim, 'showConfirmationDialog');
			confirmDialogSpy.mockImplementationOnce(async () => !!acceptConfirmDialog);
			try {
				const initialE2eeTimestamp = localSyncInfo().keyTimestamp('e2ee');
				jest.advanceTimersByTime(Second);

				const mockDispatch = jest.fn();
				await resolveE2eeEnabledStateConflict(
					encryptionService(),
					reEnable,
					mockDispatch,
				);

				if (reEnable) {
					// The e2ee key timestamp should be increased to force a re-upload of the
					// e2ee enabled state:
					const finalE2eeTimestamp = localSyncInfo().keyTimestamp('e2ee');
					expect(finalE2eeTimestamp).toBeGreaterThan(initialE2eeTimestamp);
				} else {
					expect(confirmDialogSpy).toHaveBeenCalled();
				}
				expect(localSyncInfo().e2ee).toBe(expectedFinalE2eeState);
			} finally {
				confirmDialogSpy.mockRestore();
			}
		});
	});
});
