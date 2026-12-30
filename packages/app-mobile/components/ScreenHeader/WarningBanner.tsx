import * as React from 'react';
import { useContext, useState } from 'react';
import { connect } from 'react-redux';
import { Platform } from 'react-native';
import { AppState } from '../../utils/types';
import WarningBox, { WarningBoxAction, WarningBoxTarget } from './WarningBox';
import NavService from '@joplin/lib/services/NavService';
import { _ } from '@joplin/lib/locale';
import { resolveE2eeEnabledStateConflict, showMissingMasterKeyMessage, showUnknownKeyFormatBanner } from '@joplin/lib/services/e2ee/utils';
import { localSyncInfoFromState, noteLockKeyConflictFromState } from '@joplin/lib/services/synchronizer/syncInfoUtils';
import { NoteLockMigrationStatus } from '@joplin/lib/reducer';
import { confirmAndSkipNoteLockKeyMigration, notMigratedMessage, withSkippedCount } from '@joplin/lib/services/noteLock/NoteLockKeyMigration';
import { Dispatch } from 'redux';
import Setting from '@joplin/lib/models/Setting';
import { ShareInvitation, ShareUserStatus } from '@joplin/lib/services/share/reducer';
import { substrWithEllipsis } from '@joplin/lib/string-utils';
import useAsyncEffect from '@joplin/lib/hooks/useAsyncEffect';
import shim from '@joplin/lib/shim';
import Logger from '@joplin/utils/Logger';
import { isJoplinOAuthSyncTarget } from '@joplin/lib/services/joplinOAuthUtils';
import SyncTargetRegistry from '@joplin/lib/SyncTargetRegistry';
import { reg } from '@joplin/lib/registry';
import { DialogContext } from '../DialogManager';
import EncryptionService from '@joplin/lib/services/e2ee/EncryptionService';
import { onAllowUnencryptedUploads, onKeepHeldBackChanges, plaintextUploadBannerMessage, PlaintextUploadHeldBackCauses } from '@joplin/lib/services/synchronizer/utils/plaintextUploadHeldBackItems';
import { dismissPluginSecurityNotice, openPluginSecurityNoticeIssues, pluginSecurityNoticeMessage } from '@joplin/lib/services/plugins/pluginSecurityIssues';
import { PluginSecurityNotice } from '@joplin/lib/services/plugins/utils/securityIssues';

const logger = Logger.create('WarningBanner');

interface Props {
	themeId: number;
	routeName: string;
	showMissingMasterKeyMessage: boolean;
	showUnknownKeyFormatMessage: boolean;
	hasDisabledSyncItems: boolean;
	plaintextUploadHeldBackItemIds: string[];
	plaintextUploadHeldBackCauses: PlaintextUploadHeldBackCauses;
	shouldUpgradeSyncTarget: boolean;
	showShouldUpgradeSyncTargetMessage: boolean|undefined;
	hasDisabledEncryptionItems: boolean;
	mustUpgradeAppMessage: string;
	syncTargetAppMinVersion?: string;
	shareInvitations: ShareInvitation[];
	processingShareInvitationResponse: boolean;
	showInvalidJoplinOAuthCredential: boolean;
	syncTargetId: number;
	showReEnableEncryptionBanner: boolean;
	mustFixPpk: boolean;
	noteLockBulkChangeRunning: boolean;
	noteLockKeyConflict: boolean;
	showNoteLockKeyConflictMessage: boolean|undefined;
	noteLockMigrationStatus: NoteLockMigrationStatus|null;
	pluginSecurityNotice: PluginSecurityNotice;
	dispatch: Dispatch;
}

const androidGooglePlayUrl = 'https://play.google.com/store/apps/details?id=net.cozic.joplin';
const androidPreReleaseUrl = 'https://github.com/laurent22/joplin-android/tags';
const iosAppStoreUrl = 'https://apps.apple.com/app/id1315599797';

const fetchAndroidVersionIsPreRelease = async (version: string) => {
	const response = await shim.fetch(`https://api.github.com/repos/laurent22/joplin-android/releases/tags/android-v${version}`);
	if (!response.ok) return null;
	const release = await response.json();
	return !!release.prerelease;
};

const WarningBannerComponent: React.FC<Props> = props => {
	const warningComps = [];

	const dialogs = useContext(DialogContext);

	const [isAndroidTargetPreRelease, setIsAndroidTargetPreRelease] = useState<boolean|null>(null);

	useAsyncEffect(async event => {
		setIsAndroidTargetPreRelease(null);
		if (Platform.OS !== 'android' || !props.mustUpgradeAppMessage || !props.syncTargetAppMinVersion) return;

		try {
			const isPreRelease = await fetchAndroidVersionIsPreRelease(props.syncTargetAppMinVersion);
			if (!event.cancelled) setIsAndroidTargetPreRelease(isPreRelease);
		} catch (error) {
			logger.error('Could not load release metadata for version', props.syncTargetAppMinVersion, error);
		}
	}, [props.mustUpgradeAppMessage, props.syncTargetAppMinVersion]);

	const renderWarningBox = (key: string, message: string, target: WarningBoxTarget, actions?: WarningBoxAction[]) => {
		return <WarningBox
			key={key}
			themeId={props.themeId}
			target={target}
			message={message}
			testID='warning-box'
			actions={actions}
		/>;
	};

	const renderPlaintextUploadWarning = () => {
		const message = plaintextUploadBannerMessage(props.plaintextUploadHeldBackItemIds.length, props.plaintextUploadHeldBackCauses);
		const onPress = async () => {
			const allowId = 0;
			const keepId = 1;
			const cancelId = 2;
			const choice = await shim.showMessageBox(message, {
				buttons: [_('Allow on this device'), _('Don\'t upload'), _('Cancel')],
				cancelId,
				defaultId: cancelId,
			});
			if (choice === allowId) await onAllowUnencryptedUploads(props.plaintextUploadHeldBackCauses);
			else if (choice === keepId) await onKeepHeldBackChanges(props.plaintextUploadHeldBackItemIds, props.plaintextUploadHeldBackCauses, props.dispatch);
		};
		return renderWarningBox('plaintextUpload', message, { onPress: () => void onPress() });
	};

	// The status screen already lists the changes
	const showPlaintextUploadWarning = props.routeName !== 'Status' && props.plaintextUploadHeldBackItemIds.length > 0;

	const renderMustUpgradeAppMessage = () => {
		if (props.syncTargetAppMinVersion) {
			const upgradeMessage = (message: string) => _(
				'In order to synchronise, Please upgrade your application to version %s: %s',
				props.syncTargetAppMinVersion,
				message,
			);

			if (Platform.OS === 'android' && isAndroidTargetPreRelease !== null) {
				if (isAndroidTargetPreRelease) {
					return renderWarningBox(
						'UpgradeApp',
						upgradeMessage(_('Download it from the Joplin Android repository')),
						{ url: androidPreReleaseUrl },
					);
				}

				return renderWarningBox(
					'UpgradeApp',
					upgradeMessage(_('Update it from Google Play')),
					{ url: androidGooglePlayUrl },
				);
			}

			if (Platform.OS === 'ios') {
				return renderWarningBox(
					'UpgradeApp',
					upgradeMessage(_('Update it from the App Store')),
					{ url: iosAppStoreUrl },
				);
			}

			return renderWarningBox('UpgradeApp', _('In order to synchronise, Please upgrade your application to version %s', props.syncTargetAppMinVersion), null);
		}

		return renderWarningBox('UpgradeApp', props.mustUpgradeAppMessage, null);
	};

	if (props.showMissingMasterKeyMessage) {
		warningComps.push(renderWarningBox('missingDecryptionPassword', _('Press to set the decryption password.'), { screen: 'EncryptionConfig' }));
	}
	if (showPlaintextUploadWarning) {
		warningComps.push(renderPlaintextUploadWarning());
	}
	if (props.showUnknownKeyFormatMessage) {
		warningComps.push(
			renderWarningBox('unknownKeyFormat', _('One or more encryption keys are stored in an unknown format. Press for more info.'), { screen: 'EncryptionConfig' }),
		);
	}
	if (Object.keys(props.pluginSecurityNotice).length) {
		warningComps.push(renderWarningBox('pluginSecurityNotice', pluginSecurityNoticeMessage(props.pluginSecurityNotice, false), null, [
			{ title: _('Details'), onPress: () => openPluginSecurityNoticeIssues(props.pluginSecurityNotice) },
			{ title: _('Dismiss'), onPress: dismissPluginSecurityNotice },
		]));
	}
	if (props.hasDisabledSyncItems) {
		warningComps.push(renderWarningBox('cannotSync', _('Some items cannot be synchronised. Press for more info.'), { screen: 'Status' }));
	}
	if (props.shouldUpgradeSyncTarget && props.showShouldUpgradeSyncTargetMessage !== false) {
		warningComps.push(renderWarningBox('upgradeSync', _('The sync target needs to be upgraded. Press this banner to proceed.'), { screen: 'UpgradeSyncTarget' }));
	}
	if (props.mustUpgradeAppMessage) {
		warningComps.push(renderMustUpgradeAppMessage());
	}
	if (props.hasDisabledEncryptionItems) {
		warningComps.push(renderWarningBox('cannotDecrypt', _('Some items cannot be decrypted.'), { screen: 'Status' }));
	}
	const migration = props.noteLockMigrationStatus;
	if (props.showNoteLockKeyConflictMessage !== false) {
		if (migration?.running) {
			warningComps.push(renderWarningBox('noteLockMigration', _('Re-encrypting your locked notes with the synced key. Migration is in progress...'), null));
		} else if (migration?.failed || migration?.awaitingDecryption || migration?.failedRevisions) {
			warningComps.push(renderWarningBox('noteLockMigration', notMigratedMessage(migration), null, [
				{ title: _('Retry'), onPress: () => void NavService.go('NoteLockMigration') },
				{ title: _('Skip'), onPress: () => void confirmAndSkipNoteLockKeyMigration(props.dispatch) },
			]));
		} else if (migration) {
			const onDismiss = () => props.dispatch({ type: 'NOTE_LOCK_MIGRATION_STATUS_SET', value: null });
			warningComps.push(renderWarningBox('noteLockMigration', `${withSkippedCount(_('The migration of your locked notes has completed.'), migration)} ${_('Press to dismiss.')}`, { onPress: onDismiss }));
		} else if (props.noteLockKeyConflict) {
			warningComps.push(renderWarningBox('noteLockMigration', _('The sync target uses a different note lock key to the one on your device. Press to migrate your locked notes.'), { screen: 'NoteLockMigration' }));
		}
	}
	if (props.showInvalidJoplinOAuthCredential) {
		const syncTargetClass = SyncTargetRegistry.classById(props.syncTargetId);
		const syncTargetLabel = SyncTargetRegistry.idToLabelOrEmpty(props.syncTargetId);

		const authRouteName = syncTargetClass.authRouteName();
		const target = authRouteName ? {
			screen: authRouteName,
		} : {
			screen: 'Config',
			screenProps: { sectionName: 'sync' },
		};
		warningComps.push(renderWarningBox(
			'auth', _('Your %s credentials are invalid, please log in.', syncTargetLabel), target,
		));
	}
	if (props.showReEnableEncryptionBanner) {
		warningComps.push(
			renderWarningBox('reEnableEncryption', _('Encryption needs to be reconfigured.'), {
				onPress: () => {
					const resolveConflict = async (reEnable: boolean) => {
						await resolveE2eeEnabledStateConflict(
							EncryptionService.instance(),
							reEnable,
							props.dispatch,
						);
						void reg.scheduleSync(0);
					};

					dialogs.prompt(
						'',
						_('Encryption has been disabled on the sync target.'),
						[
							{ text: _('Disable encryption'), style: 'destructive', onPress: () => resolveConflict(false) },
							{ text: _('Keep encryption enabled'), style: 'default', onPress: () => resolveConflict(true) },
						],
					);
				},
			}),
		);
	}
	if (props.mustFixPpk) {
		warningComps.push(
			renderWarningBox('ppkError', _('Unable to sync: Invalid public-private key pair.'), { screen: 'EncryptionConfig' }),
		);
	}
	if (props.noteLockBulkChangeRunning) {
		warningComps.push(renderWarningBox('noteLockBulkChange', _('Applying note lock changes. Please wait…'), null));
	}

	const shareInvitation = props.shareInvitations.find(inv => inv.status === ShareUserStatus.Waiting);
	if (
		!props.processingShareInvitationResponse
		&& !!shareInvitation
	) {
		const invitation = props.shareInvitations.find(inv => inv.status === ShareUserStatus.Waiting);
		const sharer = invitation.share.user;

		warningComps.push(renderWarningBox(
			'incomingShare',
			_('%s (%s) would like to share a notebook with you.',
				substrWithEllipsis(sharer?.full_name ?? 'Unknown', 0, 48),
				substrWithEllipsis(sharer?.email ?? 'Unknown', 0, 52)),
			{ screen: 'ShareManager' },
		));
	}

	return warningComps;
};

const isSyncLoginRoute = (state: AppState) => {
	const syncTargetId = state.settings['sync.target'];
	const syncTarget = syncTargetId ? SyncTargetRegistry.classById(syncTargetId) : null;
	if (syncTarget) {
		return state.route?.routeName === syncTarget.authRouteName();
	}

	return false;
};

const isEncryptionConfigRoute = (state: AppState) => {
	return state.route?.routeName === 'EncryptionConfig';
};

export default connect((state: AppState) => {
	const syncInfo = localSyncInfoFromState(state);

	return {
		themeId: state.settings.theme,
		hasDisabledEncryptionItems: state.hasDisabledEncryptionItems,
		noteSelectionEnabled: state.noteSelectionEnabled,
		selectedFolderId: state.selectedFolderId,
		notesParentType: state.notesParentType,
		showMissingMasterKeyMessage: !isEncryptionConfigRoute(state) && showMissingMasterKeyMessage(syncInfo, state.notLoadedMasterKeys),
		showUnknownKeyFormatMessage: !isEncryptionConfigRoute(state) && showUnknownKeyFormatBanner(syncInfo),
		hasDisabledSyncItems: state.hasDisabledSyncItems,
		plaintextUploadHeldBackItemIds: state.plaintextUploadHeldBackItemIds,
		plaintextUploadHeldBackCauses: state.plaintextUploadHeldBackCauses,
		routeName: state.route?.routeName,
		shouldUpgradeSyncTarget: state.settings['sync.upgradeState'] === Setting.SYNC_UPGRADE_STATE_SHOULD_DO,
		mustUpgradeAppMessage: state.mustUpgradeAppMessage,
		syncTargetAppMinVersion: state.mustUpgradeAppMinVersion,
		shareInvitations: state.shareService.shareInvitations,
		processingShareInvitationResponse: state.shareService.processingShareInvitationResponse,
		showInvalidJoplinOAuthCredential: isJoplinOAuthSyncTarget(state.settings['sync.target']) && !isSyncLoginRoute(state) && state.mustAuthenticate,
		syncTargetId: state.settings['sync.target'],
		showReEnableEncryptionBanner: syncInfo.e2ee && state.mustResolveE2eeEnabledConflict,
		mustFixPpk: state.mustFixPpk,
		noteLockBulkChangeRunning: state.noteLockBulkChangeRunning,
		noteLockKeyConflict: noteLockKeyConflictFromState(state),
		noteLockMigrationStatus: state.noteLockMigrationStatus,
		pluginSecurityNotice: state.settings['plugins.securityNotice'] ?? {},
	};
})(WarningBannerComponent);
