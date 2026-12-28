import BaseModel, { AclAction, DeleteOptions, LoadOptions, SaveOptions, ValidateOptions } from './BaseModel';
import { EmailSender, Item, NotificationLevel, Subscription, User, UserFlagType, Uuid } from '../services/database/types';
import { isHashedPassword, hashPassword, checkPassword } from '../utils/auth';
import { randomBytes } from 'crypto';
import { isIP } from 'net';
import { limiterLoginAccountBruteForce } from '../utils/request/limiterAccountBruteForce';
import { ErrorUnprocessableEntity, ErrorForbidden, ErrorPayloadTooLarge, ErrorNotFound, ErrorBadRequest } from '../utils/errors';
import { ModelType } from '@joplin/lib/BaseModel';
import { _ } from '@joplin/lib/locale';
import { formatBytes, GB, MB } from '../utils/bytes';
import { itemIsEncrypted } from '../utils/joplinUtils';
import { getIsMFAEnabled, getMaxItemSize, getMaxTotalItemSize } from './utils/user';
import zxcvbn from 'zxcvbn';
import { confirmUrl, forgotPasswordUrl, resetPasswordUrl } from '../utils/urlUtils';
import { checkRepeatPassword, CheckRepeatPasswordInput } from '../routes/index/users';
import { TokenPurpose } from './TokenModel';
import accountConfirmationTemplate from '../views/emails/accountConfirmationTemplate';
import resetPasswordTemplate from '../views/emails/resetPasswordTemplate';
import { betaStartSubUrl, betaUserDateRange, betaUserTrialPeriodDays, isBetaUser, stripeConfig } from '../utils/stripe';
import endOfBetaTemplate from '../views/emails/endOfBetaTemplate';
import Logger from '@joplin/utils/Logger';
import { PublicPrivateKeyPair } from '@joplin/lib/services/e2ee/ppk/ppk';
import paymentFailedUploadDisabledTemplate from '../views/emails/paymentFailedUploadDisabledTemplate';
import oversizedAccount1 from '../views/emails/oversizedAccount1';
import oversizedAccount2 from '../views/emails/oversizedAccount2';
import dayjs = require('dayjs');
import { failedPaymentFinalAccount } from './SubscriptionModel';
import { Day, formatDateOnServer } from '../utils/time';
import paymentFailedAccountDisabledTemplate from '../views/emails/paymentFailedAccountDisabledTemplate';
import changeEmailConfirmationTemplate from '../views/emails/changeEmailConfirmationTemplate';
import changeEmailNotificationTemplate from '../views/emails/changeEmailNotificationTemplate';
import newSignInTemplate, { NewSignInView } from '../views/emails/newSignInTemplate';
import passkeyAddedTemplate from '../views/emails/passkeyAddedTemplate';
import { NotificationKey } from './NotificationModel';
import prettyBytes = require('pretty-bytes');
import { isValidEmailRecipient, validateEmail } from '../utils/validation';
import limiterEmailChanges from '../utils/request/limiterEmailChanges';
import { EmailSubjectBody } from './EmailModel';
import { Config, Env, LdapConfig } from '../utils/types';
import { DbConnection } from '../db';
import { NewModelFactoryHandler } from './factory';
import { encryptMFASecret } from '../utils/crypto';
import ldapLogin from '../utils/ldapLogin';
const thirtyTwo = require('thirty-two');
import config, { isUsingExternalAuth } from '../config';
import { randomInt } from 'node:crypto';
import { samlOwnedUserProperties } from '../utils/saml';
import { AccountType, PlanName } from '@joplin/lib/utils/joplinCloud';
import { Services } from '../services/types';
export { AccountType };

const logger = Logger.create('UserModel');

let dummyPasswordHash_: string = null;

const dummyPasswordHash = async () => {
	if (!dummyPasswordHash_) dummyPasswordHash_ = await hashPassword(randomBytes(32).toString('hex'));
	return dummyPasswordHash_;
};

interface UserEmailDetails {
	sender_id: EmailSender;
	recipient_id: Uuid;
	recipient_email: string;
	recipient_name: string;
}

export type GetUsersApiResponse = User;

interface HasMfaEnabledOptions {
	requireUserExists: boolean;
}

export interface Account {
	account_type: number;
	can_share_folder: number;
	can_receive_folder: number;
	max_item_size: number;
	max_total_item_size: number;
}

interface EnabledUserCountOptions {
	excludeMainAdmin: boolean;
}

const accountMetadata: Record<AccountType, Account> = {
	// The "default" account is the account that would be used on a self-hosted
	// Joplin Server, or a user that can be created from the admin UI (or API).
	// In general, it should have all permissions and infinite storage.
	[AccountType.Default]: {
		account_type: AccountType.Default,
		can_share_folder: 1,
		can_receive_folder: 1,
		max_item_size: 0,
		max_total_item_size: 0,
	},

	// The Basic, Pro and Team account is what is available to Joplin Cloud users.
	[AccountType.Basic]: {
		account_type: AccountType.Basic,
		can_share_folder: 0,
		can_receive_folder: 1,
		max_item_size: 10 * MB,
		max_total_item_size: 2 * GB,
	},
	[AccountType.Pro]: {
		account_type: AccountType.Pro,
		can_share_folder: 1,
		can_receive_folder: 1,
		max_item_size: 200 * MB,
		max_total_item_size: 30 * GB,
	},
	[AccountType.Pro100Gb]: {
		account_type: AccountType.Pro100Gb,
		can_share_folder: 1,
		can_receive_folder: 1,
		max_item_size: 200 * MB,
		max_total_item_size: 100 * GB,
	},
	[AccountType.Team]: {
		account_type: AccountType.Team,
		can_share_folder: 1,
		can_receive_folder: 1,
		max_item_size: 200 * MB,
		max_total_item_size: 50 * GB,
	},
	[AccountType.SelfHosted]: {
		account_type: AccountType.SelfHosted,
		can_share_folder: 0,
		can_receive_folder: 0,
		max_item_size: 200 * MB,
		max_total_item_size: 1 * MB,
	},
};

interface AccountTypeSelectOptions {
	value: number;
	label: string;
}

export function accountByType(accountType: AccountType): Account {
	const type = accountMetadata[accountType];
	if (!type) throw new Error(`Invalid account type: ${accountType}`);
	return type;
}

export function accountTypeOptions(): AccountTypeSelectOptions[] {
	return [
		{
			value: AccountType.Default,
			label: accountTypeToString(AccountType.Default),
		},
		{
			value: AccountType.Basic,
			label: accountTypeToString(AccountType.Basic),
		},
		{
			value: AccountType.Pro,
			label: accountTypeToString(AccountType.Pro),
		},
		{
			value: AccountType.Pro100Gb,
			label: accountTypeToString(AccountType.Pro100Gb),
		},
	];
}

export function accountTypeToString(accountType: AccountType): string {
	if (accountType === AccountType.Default) return 'Default';
	if (accountType === AccountType.Basic) return 'Basic';
	if (accountType === AccountType.Pro) return 'Pro';
	if (accountType === AccountType.Pro100Gb) return 'Pro 100 GB';
	if (accountType === AccountType.Team) return 'Team';
	if (accountType === AccountType.SelfHosted) return 'Self hosted';
	const exhaustivenessCheck: never = accountType;
	throw new Error(`Invalid type: ${exhaustivenessCheck}`);
}

export const accountTypeToPlan = (accountType: AccountType): PlanName => {
	if (accountType === AccountType.Basic) return PlanName.Basic;
	if (accountType === AccountType.Pro) return PlanName.Pro;
	if (accountType === AccountType.Pro100Gb) return PlanName.Pro100Gb;
	if (accountType === AccountType.Team) return PlanName.Teams;
	if (accountType === AccountType.SelfHosted) return PlanName.JoplinServerBusiness;
	if (accountType === AccountType.Default) throw new Error('No plan exists for account type "Default"');
	const exhaustivenessCheck: never = accountType;
	throw new Error(`Invalid type: ${exhaustivenessCheck}`);
};

export const getNextSubscriptionPlan = (accountType: AccountType) => {
	let upgradeTo = null;
	let downgradeTo = null;
	if (accountType === AccountType.Pro) {
		upgradeTo = AccountType.Pro100Gb;
		downgradeTo = AccountType.Basic;
	} else if (accountType === AccountType.Basic) {
		upgradeTo = AccountType.Pro;
		downgradeTo = null;
	} else if (accountType === AccountType.Pro100Gb) {
		upgradeTo = null;
		downgradeTo = AccountType.Pro;
	}

	return { upgradeTo, downgradeTo };
};

const maxPasswordLength = 256;

export default class UserModel extends BaseModel<User> {
	private mfaEncryptionKey_: string = null;
	private authCodeTtl = 600000; // 10 minutes
	private ldapConfig_: LdapConfig[];
	private isUsingExternalAuth_ = false;

	public constructor(db: DbConnection, dbSlave: DbConnection, modelFactory: NewModelFactoryHandler, config: Config) {
		super(db, dbSlave, modelFactory, config);
		this.mfaEncryptionKey_ = config.MFA_ENCRYPTION_KEY;
		this.ldapConfig_ = config.ldap;
		this.isUsingExternalAuth_ = isUsingExternalAuth(config);
	}

	public get tableName(): string {
		return 'users';
	}

	public async loadByEmail(email: string, options: LoadOptions = {}): Promise<User> {
		return this.db(this.tableName)
			.select(this.selectFields(options))
			.where(this.formatValues({ email: email }))
			.first();
	}

	public async loadBySsoAuthCode(code: string): Promise<User> {
		const user = this.formatValues({ sso_auth_code: code });
		return this.db<User>(this.tableName).where(user).first();
	}

	public async login(email: string, password: string, _services: Services): Promise<User> {
		if (!config().LOCAL_AUTH_ENABLED) {
			return null;
		}

		// Without a password, the directory would receive an unauthenticated bind, which Active Directory accepts by
		// default, and checking it against a hash would throw for a registered email only
		if (typeof password !== 'string' || !password) {
			await checkPassword('', await dummyPasswordHash());
			return null;
		}

		const user = await this.loadByEmail(email);

		// The directory decides which of its entries matches an email, and its users may be able to edit theirs, so it
		// never logs in to a local admin account, which keeps using its local password. A directory account that is
		// made an admin keeps logging in through the directory.
		const ldapConfigs = user?.is_admin && !user.is_external ? [] : this.ldapConfig_;

		for (const config of ldapConfigs) {
			if (config.enabled) {
				const ldapUser = await ldapLogin(email, password, user, config);
				if (ldapUser && !user) {
					const savedUser: User = await this.save(ldapUser, { skipValidation: true });
					return savedUser;
				}
				if (ldapUser && user) {
					if (user.is_external) return user;

					// From now on the account is managed by the directory. Its local password, which may be an old copy of
					// the directory password or one set by someone else, stops working.
					await this.save({ id: user.id, is_external: 1, email_confirmed: 1, password: randomBytes(32).toString('hex') }, { skipValidation: true });
					return this.load(user.id);
				}
			}
		}

		// An external account can only log in through the directory or SAML while either is enabled. Once they are turned
		// off, it logs in with a local password, which can be set with a password reset.
		if (!user || (user.is_external && this.isUsingExternalAuth_)) {
			// So that the response takes as long as for a registered email, which would otherwise reveal the difference
			await checkPassword(password || '', await dummyPasswordHash());
			return null;
		}
		if (!(await checkPassword(password, user.password))) return null;
		return user;
	}

	public async ssoLogin(email: string, displayName: string, _services: Services) {
		if (!email || !displayName) {
			return null;
		}

		let user = await this.loadByEmail(email);

		// A local, password-based account already owns this email address. Do
		// not allow a SAML assertion to log in as it - this would bypass the
		// local account's password.
		if (user && !user.is_external) return null;

		if (!user) { // User does not exist
			user = {
				email: email,
				full_name: displayName,
				must_set_password: 0,
				email_confirmed: 1,
				is_external: 1,
				password: '',
			};

			user = await this.save(user, { skipValidation: true });
		}

		return user;
	}

	public async generateSsoCode(user: User) {
		const codeInUse = async (authCode: string) => {
			return !!await this.loadBySsoAuthCode(authCode);
		};

		const getUniqueAuthCode = async () => {
			let authCode;
			do {
				authCode = randomInt(0, 999999999).toString().padStart(9, '0');
			} while (await codeInUse(authCode));
			return authCode;
		};

		user.sso_auth_code = await getUniqueAuthCode();
		user.sso_auth_code_expire_at = Date.now() + this.authCodeTtl;

		await this.save(user, { skipValidation: true });
	}

	public async authCodeLogin(code: string) {
		const user = await this.loadBySsoAuthCode(code);

		if (!user) {
			return null;
		} else if (user.sso_auth_code_expire_at > Date.now()) {
			// Clear the saved code
			user.sso_auth_code = '';
			user.sso_auth_code_expire_at = 0;

			return await this.save(user, { skipValidation: true });
		} else { // Code is expired. Clear the code but do not return the user.
			user.sso_auth_code = '';
			user.sso_auth_code_expire_at = 0;

			await this.save(user, { skipValidation: true });
			return null;
		}
	}

	public async deleteExpiredAuthCodes() {
		await this.db(this.tableName)
			.where('sso_auth_code_expire_at', '<', Date.now())
			.update({ sso_auth_code: '', sso_auth_code_expire_at: 0 });
	}

	public fromApiInput(object: User): User {
		const user: User = {};

		if ('id' in object) user.id = object.id;
		if ('email' in object) user.email = object.email;
		if ('password' in object) user.password = object.password;
		if ('is_admin' in object) user.is_admin = object.is_admin;
		if ('full_name' in object) user.full_name = object.full_name;
		if ('max_item_size' in object) user.max_item_size = object.max_item_size;
		if ('max_total_item_size' in object) user.max_total_item_size = object.max_total_item_size;
		if ('can_share_folder' in object) user.can_share_folder = object.can_share_folder;
		if ('can_receive_folder' in object) user.can_receive_folder = object.can_receive_folder;
		if ('can_upload' in object) user.can_upload = object.can_upload;
		if ('account_type' in object) user.account_type = object.account_type;
		if ('must_set_password' in object) user.must_set_password = object.must_set_password;
		if ('is_external' in object) user.is_external = object.is_external;
		if ('sso_auth_code' in object) user.sso_auth_code = object.sso_auth_code;
		if ('sso_auth_code_expire_at' in object) user.sso_auth_code_expire_at = object.sso_auth_code_expire_at;

		return user;
	}

	protected async objectToApiOutput(object: User): Promise<GetUsersApiResponse> {
		const output: GetUsersApiResponse = { };

		if ('account_type' in object) output.account_type = object.account_type;
		if ('created_time' in object) output.created_time = object.created_time;
		if ('email' in object) output.email = object.email;
		if ('full_name' in object) output.full_name = object.full_name;
		if ('id' in object) output.id = object.id;
		if ('updated_time' in object) output.updated_time = object.updated_time;

		return output;
	}

	public async checkIfAllowed(user: User, action: AclAction, resource: User = null): Promise<void> {
		if (action === AclAction.Create) {
			if (!user.is_admin) throw new ErrorForbidden('non-admin user cannot create a new user');
		}

		if (action === AclAction.Read) {
			if (user.is_admin) return;
			if (user.id !== resource.id) throw new ErrorForbidden('cannot view other users');
		}

		if (action === AclAction.Update) {
			const previousResource = await this.load(resource.id);

			if (!user.is_admin && resource.id !== user.id) throw new ErrorForbidden('non-admin user cannot modify another user');
			if (user.is_admin && user.id === resource.id && 'is_admin' in resource && !resource.is_admin) throw new ErrorForbidden('admin user cannot make themselves a non-admin');

			const canBeChangedByNonAdmin = [
				'full_name',
				'email',
				'password',
			];

			for (const key of Object.keys(resource)) {
				if (!user.is_admin && !canBeChangedByNonAdmin.includes(key) && (resource as Record<string, unknown>)[key] !== (previousResource as Record<string, unknown>)[key]) {
					throw new ErrorForbidden(`non-admin user cannot change "${key}"`);
				}
			}
		}

		if (action === AclAction.Delete) {
			if (!user.is_admin) throw new ErrorForbidden('only admins can delete users');
			if (user.id === resource.id) throw new ErrorForbidden('cannot delete own user');
		}

		if (action === AclAction.List) {
			if (!user.is_admin) throw new ErrorForbidden('non-admin cannot list users');
		}
	}

	// eslint-disable-next-line @typescript-eslint/no-explicit-any -- joplinItem is the heterogeneous result of itemToJoplinItem (Note/Folder/Resource/Tag)
	public async checkMaxItemSizeLimit(user: User, buffer: Buffer, item: Item, joplinItem: any) {
		// If the item is encrypted, we apply a multiplier because encrypted
		// items can be much larger (seems to be up to twice the size but for
		// safety let's go with 2.2).

		const itemSize = buffer.byteLength;
		const itemTitle = joplinItem ? joplinItem.title || '' : '';
		const isNote = joplinItem && joplinItem.type_ === ModelType.Note;

		const maxItemSize = getMaxItemSize(user);
		const maxSize = maxItemSize * (itemIsEncrypted(item) ? 2.2 : 1);

		if (itemSize > 200000000) {
			logger.info(`Trying to upload large item: ${JSON.stringify({
				userId: user.id,
				itemName: item.name,
				itemSize,
				maxItemSize,
				maxSize,
			}, null, '    ')}`);
		}

		if (maxSize && itemSize > maxSize) {
			throw new ErrorPayloadTooLarge(_('Cannot save %s "%s" because it is larger than the allowed limit (%s)',
				isNote ? _('note') : _('attachment'),
				itemTitle ? itemTitle : item.name,
				formatBytes(maxItemSize),
			));
		}

		if (itemSize > this.itemSizeHardLimit) throw new ErrorPayloadTooLarge(`Uploading items larger than ${prettyBytes(this.itemSizeHardLimit)} is currently disabled`);

		// We allow lock files to go through so that sync can happen, which in
		// turns allow user to fix oversized account by deleting items.
		const isWhiteListed = itemSize < 200 && item.name.startsWith('locks/');

		if (!isWhiteListed) {
			// Also apply a multiplier to take into account E2EE overhead
			const maxTotalItemSize = getMaxTotalItemSize(user) * 1.5;
			if (maxTotalItemSize && user.total_item_size + itemSize >= maxTotalItemSize) {
				throw new ErrorPayloadTooLarge(_('Cannot save %s "%s" because it would go over the total allowed size (%s) for this account',
					isNote ? _('note') : _('attachment'),
					itemTitle ? itemTitle : item.name,
					formatBytes(maxTotalItemSize),
				));
			}
		}
	}

	private validatePassword(password: string) {
		if (this.env === Env.Dev) return;

		// zxcvbn gets much slower as the input grows, and only the start of a password matters for its strength
		const result = zxcvbn(password.slice(0, 100));
		if (result.score < 3) {
			let msg: string[] = [result.feedback.warning];
			if (result.feedback.suggestions) {
				msg = msg.concat(result.feedback.suggestions);
			}
			throw new ErrorUnprocessableEntity(msg.join(' '));
		}
	}

	protected async validate(object: User, options: ValidateOptions = {}): Promise<User> {
		const user: User = await super.validate(object, options);

		// Note that we don't validate the password here because it's already
		// been hashed by then.
		if (options.isNew) {
			if (!user.email) throw new ErrorUnprocessableEntity('email must be set');
			if ('email' in user && !user.email.includes('@')) throw new ErrorUnprocessableEntity(`Should include @ in email address, email: ${user.email}`);
			if (!user.password && !user.must_set_password) throw new ErrorUnprocessableEntity('password must be set');
		} else {
			if ('email' in user && !user.email) throw new ErrorUnprocessableEntity('email must be set');
			if (user.email && !user.email.includes('@')) throw new ErrorUnprocessableEntity(`Should include @ in email address, email: ${user.email}`);
			if ('password' in user && !user.password) throw new ErrorUnprocessableEntity('password must be set');
		}

		if (user.email) {
			const existingUser = await this.loadByEmail(user.email);
			if (existingUser && existingUser.id !== user.id) throw new ErrorUnprocessableEntity(`there is already a user with this email: ${user.email}`);
			// See https://www.rfc-editor.org/errata_search.php?rfc=3696&eid=1690 (found via https://stackoverflow.com/a/574698)
			if (user.email.length > 254) throw new ErrorUnprocessableEntity('Please enter an email address between 0 and 254 characters');
			validateEmail(user.email);
		}

		if (user.full_name && user.full_name.length > 256) throw new ErrorUnprocessableEntity('Full name must be at most 256 characters');

		return super.validate(user, options);
	}

	// public async delete(id: string): Promise<void> {
	// 	const shares = await this.models().share().sharesByUser(id);

	// 	await this.withTransaction(async () => {
	// 		await this.models().item().deleteExclusivelyOwnedItems(id);
	// 		await this.models().share().delete(shares.map(s => s.id));
	// 		await this.models().userItem().deleteByUserId(id);
	// 		await this.models().session().deleteByUserId(id);
	// 		await this.models().notification().deleteByUserId(id);
	// 		await super.delete(id);
	// 	}, 'UserModel::delete');
	// }

	public async delete(id: Uuid, options: DeleteOptions = {}) {
		await this.withTransaction(async () => {
			await super.delete(id, options);
			// After the user, since a passkey can still be added until then
			await this.models().passkey().deleteByUserId(id);
		}, 'UserModel::delete');
	}

	private async confirmEmail(user: User) {
		await this.save({ id: user.id, email_confirmed: 1 });
	}

	public async processEmailConfirmation(userId: Uuid, token: string, beforeChangingEmailHandler: (newEmail: string)=> Promise<void>) {
		// Only the token sent to the new address can complete an email change. An account confirmation token can be
		// sent to the account's current address, so it only confirms that address.
		if (await this.models().token().isValid(userId, token, TokenPurpose.EmailChange)) {
			const user = await this.models().user().load(userId);
			if (!user) throw new ErrorNotFound('No such user');

			const newEmail = await this.models().keyValue().value<string>(`newEmail::${userId}`);
			if (!newEmail) throw new ErrorNotFound('No pending email change');

			await beforeChangingEmailHandler(newEmail);
			await this.completeEmailChange(user);
			await this.models().token().deleteByValue(userId, token, TokenPurpose.EmailChange);
		} else {
			await this.models().token().checkToken(userId, token, TokenPurpose.AccountConfirmation);
			const user = await this.models().user().load(userId);
			if (!user) throw new ErrorNotFound('No such user');

			await this.confirmEmail(user);
		}
	}

	// Returns the address to send a confirmation to, or an empty string if it is the current one. Called before saving
	// the rest of the profile, so that a refused address does not leave the profile half saved.
	public async newEmailToConfirm(user: User, email: string) {
		const newEmail = this.formatValues({ email }).email;
		if (newEmail === user.email) return '';
		if (!isValidEmailRecipient(newEmail)) throw new ErrorUnprocessableEntity('Invalid email address');
		// Only counted by initiateEmailChange(), once the current password has been checked
		await limiterEmailChanges.check(user.id);
		return newEmail;
	}

	public async initiateEmailChange(userId: Uuid, newEmail: string) {
		if (!isValidEmailRecipient(newEmail)) throw new ErrorUnprocessableEntity('Invalid email address');
		await limiterEmailChanges(userId);
		const beforeSaveUser = await this.models().user().load(userId);

		await this.models().notification().add(userId, NotificationKey.Any, NotificationLevel.Important, 'A confirmation email has been sent to your new address. Please follow the link in that email to confirm. Your email will only be updated after that.');

		await this.models().keyValue().setValue(`newEmail::${userId}`, newEmail);

		await this.models().user().sendChangeEmailConfirmationEmail(newEmail, beforeSaveUser);
		await this.models().user().sendChangeEmailNotificationEmail(beforeSaveUser.email, beforeSaveUser);
	}

	public async completeEmailChange(user: User) {
		const newEmailKey = `newEmail::${user.id}`;
		const newEmail = await this.models().keyValue().value<string>(newEmailKey);

		const oldEmail = user.email;

		const userToSave: User = {
			id: user.id,
			email_confirmed: 1,
			email: newEmail,
		};

		await this.withTransaction(async () => {
			if (newEmail) {
				// We keep the old email just in case. Probably yagni but it's easy enough to do.
				await this.models().keyValue().setValue(`oldEmail::${user.id}_${Date.now()}`, oldEmail);
				await this.models().keyValue().deleteValue(newEmailKey);
			}
			await this.save(userToSave);
		}, 'UserModel::confirmEmail');

		logger.info(`Changed email of user ${user.id} from "${oldEmail}" to "${newEmail}"`);
	}

	private userEmailDetails(user: User): UserEmailDetails {
		return {
			sender_id: EmailSender.NoReply,
			recipient_id: user.id,
			recipient_email: user.email,
			recipient_name: user.full_name || '',
		};
	}

	public async sendAccountConfirmationEmail(user: User) {
		const validationToken = await this.models().token().generate(user.id, TokenPurpose.AccountConfirmation);
		const url = encodeURI(confirmUrl(user.id, validationToken));

		await this.models().email().push({
			...accountConfirmationTemplate({ url }),
			...this.userEmailDetails(user),
		});
	}

	public async sendChangeEmailConfirmationEmail(recipientEmail: string, user: User) {
		// Tokens sent for an earlier change went to a different address, so they must not complete this one
		await this.models().token().deleteByUserAndPurpose(user.id, TokenPurpose.EmailChange);
		const validationToken = await this.models().token().generate(user.id, TokenPurpose.EmailChange);
		const url = encodeURI(confirmUrl(user.id, validationToken));

		await this.models().email().push({
			...changeEmailConfirmationTemplate({ url }),
			...this.userEmailDetails(user),
			recipient_email: recipientEmail,
		});
	}
	public async sendChangeEmailNotificationEmail(recipientEmail: string, user: User) {
		await this.models().email().push({
			...changeEmailNotificationTemplate(),
			...this.userEmailDetails(user),
			recipient_email: recipientEmail,
		});
	}

	public async sendNewSignInEmail(userId: Uuid, signIn: Pick<NewSignInView, 'client' | 'ip'>) {
		const user = await this.load(userId);

		await this.models().email().push({
			...newSignInTemplate({
				...signIn,
				ip: isIP(signIn.ip) ? signIn.ip : 'Unknown',
				signInTime: formatDateOnServer(Date.now()),
				canEnableMfa: !!config().MFA_ENABLED && !getIsMFAEnabled(user),
			}),
			...this.userEmailDetails(user),
		});
	}

	public async sendPasskeyAddedEmail(user: User) {
		await this.models().email().push({
			...passkeyAddedTemplate({
				addedTime: formatDateOnServer(Date.now()),
				changePasswordUrl: forgotPasswordUrl(),
			}),
			...this.userEmailDetails(user),
		});
	}

	public async generateLinkForPasswordReset(userId: Uuid) {
		const validationToken = await this.models().token().generate(userId, TokenPurpose.PasswordReset);
		return resetPasswordUrl(validationToken);
	}

	public async sendResetPasswordEmail(email: string) {
		const user = await this.loadByEmail(email);
		if (!user) throw new ErrorNotFound(`No such user: ${email}`);

		const url = await this.generateLinkForPasswordReset(user.id);

		await this.models().email().push({
			...resetPasswordTemplate({ url }),
			...this.userEmailDetails(user),
		});
	}

	public async resetPassword(token: string, fields: CheckRepeatPasswordInput) {
		checkRepeatPassword(fields, true);
		const user = await this.models().token().userFromToken(token, TokenPurpose.PasswordReset);

		await this.withTransaction(async () => {
			// Consume the token before saving, since saving a new password deletes all reset tokens
			if (!(await this.models().token().deleteByValue(user.id, token, TokenPurpose.PasswordReset))) throw new ErrorNotFound('No such token');
			await this.models().user().save({ id: user.id, password: fields.password });
			await this.models().session().deleteByUserId(user.id);
			await this.models().application().deleteByUserId(user.id);
		}, 'UserModel::resetPassword');

		// Anyone can block logins to an account by sending wrong passwords, and the reset link proves at least as much as
		// the password, so it lets the owner back in. Not with MFA: the count includes wrong MFA codes, which someone
		// who controls the inbox could otherwise guess 10 at a time between resets.
		if (!getIsMFAEnabled(user)) await limiterLoginAccountBruteForce.onSuccess(user.email);
	}

	public async handleBetaUserEmails() {
		if (!stripeConfig().enabled) return;

		const range = betaUserDateRange();

		const betaUsers = await this
			.db('users')
			.select(['id', 'email', 'full_name', 'account_type', 'created_time'])
			.where('created_time', '>=', range[0])
			.andWhere('created_time', '<=', range[1]);

		const reminderIntervals = [14, 3, 0];

		for (const user of betaUsers) {
			if (!(await isBetaUser(this.models(), user.id))) continue;

			const remainingDays = betaUserTrialPeriodDays(user.created_time, 0, 0);

			for (const reminderInterval of reminderIntervals) {
				if (remainingDays <= reminderInterval) {
					const sentKey = `betaUser::emailSent::${reminderInterval}::${user.id}`;

					if (!(await this.models().keyValue().value(sentKey))) {
						await this.models().email().push({
							...endOfBetaTemplate({
								expireDays: remainingDays,
								startSubUrl: betaStartSubUrl(user.email, user.account_type),
							}),
							...this.userEmailDetails(user),
						});

						await this.models().keyValue().setValue(sentKey, 1);
					}
				}
			}

			if (remainingDays <= 0) {
				await this.models().userFlag().add(user.id, UserFlagType.AccountWithoutSubscription);
			}
		}
	}

	public async handleFailedPaymentSubscriptions() {
		interface SubInfo {
			subs: Subscription[];
			templateFn: ()=> EmailSubjectBody;
			emailKeyPrefix: string;
			flagType: UserFlagType;
		}

		const subInfos: SubInfo[] = [
			{
				subs: await this.models().subscription().failedPaymentWarningSubscriptions(),
				emailKeyPrefix: 'payment_failed_upload_disabled_',
				flagType: UserFlagType.FailedPaymentWarning,
				templateFn: () => paymentFailedUploadDisabledTemplate({ disabledInDays: Math.round(failedPaymentFinalAccount / Day) }),
			},
			{
				subs: await this.models().subscription().failedPaymentFinalSubscriptions(),
				emailKeyPrefix: 'payment_failed_account_disabled_',
				flagType: UserFlagType.FailedPaymentFinal,
				templateFn: () => paymentFailedAccountDisabledTemplate(),
			},
		];

		let users: User[] = [];
		for (const subInfo of subInfos) {
			users = users.concat(await this.loadByIds(subInfo.subs.map(s => s.user_id)));
		}

		await this.withTransaction(async () => {
			for (const subInfo of subInfos) {
				for (const sub of subInfo.subs) {
					const user = users.find(u => u.id === sub.user_id);
					if (!user) {
						logger.error(`Could not find user for subscription ${sub.id}`);
						continue;
					}

					const existingFlag = await this.models().userFlag().byUserId(user.id, subInfo.flagType);

					if (!existingFlag) {
						await this.models().userFlag().add(user.id, subInfo.flagType);

						await this.models().email().push({
							...subInfo.templateFn(),
							...this.userEmailDetails(user),
							key: `${subInfo.emailKeyPrefix}${sub.last_payment_failed_time}`,
						});
					}
				}
			}
		}, 'UserModel::handleFailedPaymentSubscriptions');
	}

	public async handleOversizedAccounts() {
		const alertLimit1 = 0.8;
		const alertLimitMax = 1;

		const basicAccount = accountByType(AccountType.Basic);
		const proAccount = accountByType(AccountType.Pro);
		const pro100GbAccount = accountByType(AccountType.Pro100Gb);
		const basicDefaultLimit1 = Math.round(alertLimit1 * basicAccount.max_total_item_size);
		const proDefaultLimit1 = Math.round(alertLimit1 * proAccount.max_total_item_size);
		const pro100GbDefaultLimit1 = Math.round(alertLimit1 * pro100GbAccount.max_total_item_size);
		const basicDefaultLimitMax = Math.round(alertLimitMax * basicAccount.max_total_item_size);
		const proDefaultLimitMax = Math.round(alertLimitMax * proAccount.max_total_item_size);
		const pro100GbDefaultLimitMax = Math.round(alertLimitMax * pro100GbAccount.max_total_item_size);

		// ------------------------------------------------------------------------
		// First, find all the accounts that are over the limit and send an
		// email to the owner. Also flag accounts that are over 100% full.
		// ------------------------------------------------------------------------

		const users: User[] = await this
			.db(this.tableName)
			.select(['id', 'total_item_size', 'max_total_item_size', 'account_type', 'email', 'full_name'])
			.where(function() {
				void this.whereRaw('total_item_size > ? AND account_type = ?', [basicDefaultLimit1, AccountType.Basic])
					.orWhereRaw('total_item_size > ? AND account_type = ?', [proDefaultLimit1, AccountType.Pro])
					.orWhereRaw('total_item_size > ? AND account_type = ?', [pro100GbDefaultLimit1, AccountType.Pro100Gb]);
			})
			// Users who are disabled or who cannot upload already received the
			// notification.
			.andWhere('enabled', '=', 1)
			.andWhere('can_upload', '=', 1);

		const makeEmailKey = (user: User, alertLimit: number): string => {
			return [
				'oversizedAccount',
				user.account_type,
				alertLimit * 100,
				// Also add the month/date to the key so that we don't send more than one email a month
				dayjs(Date.now()).format('MMYY'),
			].join('::');
		};

		await this.withTransaction(async () => {
			for (const user of users) {
				const maxTotalItemSize = getMaxTotalItemSize(user);

				if (user.total_item_size > maxTotalItemSize * alertLimitMax) {
					await this.models().email().push({
						...oversizedAccount2({
							percentLimit: alertLimitMax * 100,
							url: this.baseUrl,
						}),
						...this.userEmailDetails(user),
						sender_id: EmailSender.Support,
						key: makeEmailKey(user, alertLimitMax),
					});

					await this.models().userFlag().add(user.id, UserFlagType.AccountOverLimit);
				} else if (user.total_item_size > maxTotalItemSize * alertLimit1) {
					await this.models().email().push({
						...oversizedAccount1({
							percentLimit: alertLimit1 * 100,
							url: this.baseUrl,
						}),
						...this.userEmailDetails(user),
						sender_id: EmailSender.Support,
						key: makeEmailKey(user, alertLimit1),
					});
				}
			}
		}, 'UserModel::handleOversizedAccounts::1');

		// ------------------------------------------------------------------------
		// Secondly, find all the accounts that have previously been flagged and
		// that are now under the limit. Remove the flag from these accounts.
		// ------------------------------------------------------------------------

		const flaggedUsers = await this
			.db({ f: 'user_flags' })
			.select(['u.id', 'u.total_item_size', 'u.max_total_item_size', 'u.account_type', 'u.email', 'u.full_name'])
			.join({ u: 'users' }, 'u.id', 'f.user_id')
			.where('f.type', '=', UserFlagType.AccountOverLimit)
			.where(function() {
				void this
					.whereRaw('u.total_item_size < ? AND u.account_type = ?', [basicDefaultLimitMax, AccountType.Basic])
					.orWhereRaw('u.total_item_size < ? AND u.account_type = ?', [proDefaultLimitMax, AccountType.Pro])
					.orWhereRaw('u.total_item_size < ? AND u.account_type = ?', [pro100GbDefaultLimitMax, AccountType.Pro100Gb]);
			});

		await this.withTransaction(async () => {
			for (const user of flaggedUsers) {
				const maxTotalItemSize = getMaxTotalItemSize(user);
				if (user.total_item_size < maxTotalItemSize) {
					await this.models().userFlag().remove(user.id, UserFlagType.AccountOverLimit);
				}
			}
		}, 'UserModel::handleOversizedAccounts::2');
	}

	private formatValues(user: User): User {
		const output: User = { ...user };
		if ('email' in output) output.email = (`${user.email}`).trim().toLowerCase();
		// The column is NOT NULL with a default of "", but callers may pass an
		// explicit null - in particular PayPal checkouts, which leave the
		// customer name empty in Stripe.
		if ('full_name' in output && !output.full_name) output.full_name = '';
		return output;
	}

	private async syncInfo(userId: Uuid): Promise<{ ppk?: { value: PublicPrivateKeyPair } }> {
		const item = await this.models().item().loadByName(userId, 'info.json');

		// We can get there if user 1 tries to share a notebook with user 2, but
		// user 2 has never initiated a sync. In this case, they won't have the
		// info.json file that we need, so we try to return an error message
		// that makes sense.
		if (!item) throw new ErrorBadRequest('The account of this user is not correctly initialised (missing info.json)');
		const withContent = await this.models().item().loadWithContent(item.id);
		return JSON.parse(withContent.content.toString());
	}

	public async publicPrivateKey(userId: string): Promise<PublicPrivateKeyPair> {
		const syncInfo = await this.syncInfo(userId);
		return syncInfo.ppk?.value || null;
	}

	private isUserExternal = async (user: User) => {
		if (!this.isUsingExternalAuth_) return false;
		if ('is_external' in user) return !!user.is_external;
		if (!user.id) return false;
		const userWithProp = await this.load(user.id, { fields: ['is_external'] });
		return !!userWithProp.is_external;
	};

	// Note that when the "password" property is provided, it is going to be
	// hashed automatically. It means that it is not safe to do:
	//
	//     const user = await model.load(id);
	//     await model.save(user);
	//
	// Because the password would be hashed twice.
	public async save(object: User, options: SaveOptions = {}): Promise<User> {
		const user = this.formatValues(object);

		const isNew = await this.isNew(object, options);

		const isExternal = await this.isUserExternal(user);

		// Ensure that we don't save the properties that are managed by SAML
		if (isExternal && !options.skipValidation) {
			for (const propName of samlOwnedUserProperties()) {
				delete user[propName];
			}
		}

		if (user.password) {
			if (isHashedPassword(user.password)) {
				if (!isNew) {
					// We have this check because if an existing user is loaded,
					// then saved again, the "password" field will be hashed a
					// second time, and we don't want this.
					throw new ErrorBadRequest(`Unable to save user because password already seems to be hashed. User id: ${user.id}`);
				} else {
					// OK - We allow supplying an already hashed password for
					// new users. This is mostly used for testing, because
					// generating a bcrypt hash for each user is slow.
				}
			} else {
				// Before any processing, since checking a long enough password can block the server for minutes
				if (user.password.length > maxPasswordLength) throw new ErrorUnprocessableEntity(`The password cannot be longer than ${maxPasswordLength} characters`);
				if (!options.skipValidation) this.validatePassword(user.password);
				user.password = await hashPassword(user.password);
			}

			// A stale flag would let an account confirmation token replace this password
			if (!isNew && !('must_set_password' in user)) user.must_set_password = 0;
		}

		const passwordChanged = !isNew && !!user.password;

		return this.withTransaction(async () => {
			const savedUser = await super.save(user, options);

			// Changing the password is how an owner recovers their account, so nothing that someone else may have set up
			// while they had access must survive it, such as a passkey, a reset link or a pending email change to their address
			if (passwordChanged) {
				await this.cancelPendingAccountChanges(savedUser.id);
				await this.models().passkey().deleteByUserId(savedUser.id);
			}

			if (isNew && (object.email_confirmed !== 1 || object.must_set_password !== 0)) {
				await this.sendAccountConfirmationEmail(savedUser);
			}

			return savedUser;
		}, 'UserModel::save');
	}
	public async saveMulti(users: User[], options: SaveOptions = {}): Promise<void> {
		await this.withTransaction(async () => {
			for (const user of users) {
				await this.save(user, options);
			}
		}, 'UserModel::saveMulti');
	}

	public async hasMFAEnabled(email: string, { requireUserExists }: HasMfaEnabledOptions) {
		const user = await this.loadByEmail(email, { fields: ['totp_secret'] });
		if (!user) {
			if (requireUserExists) throw new ErrorForbidden('Invalid email or password', { details: { email } });
			return false;
		}
		return getIsMFAEnabled(user);
	}

	public async disableMFA(userId: Uuid) {
		await this.save({ id: userId, totp_secret: '' });
	}

	// Changing a credential requires the current password, so that a session alone (a stolen cookie, or an authorised
	// app) cannot lock the owner out. It is as useful for guessing the password as login is, so it shares its limiter.
	public async checkCurrentPassword(userId: Uuid, password: string, services: Services) {
		const user = await this.load(userId, { fields: ['email'] });
		if (!user) throw new ErrorNotFound(`No such user: ${userId}`);

		await limiterLoginAccountBruteForce.run(user.email, async () => {
			// Through login() so that LDAP accounts are checked against the directory rather than a stale local copy
			const loggedInUser = password ? await this.login(user.email, password, services) : null;
			if (!loggedInUser || loggedInUser.id !== userId) {
				await limiterLoginAccountBruteForce.onFailure(user.email, `password:${password || ''}`);
				throw new ErrorUnprocessableEntity('The current password is incorrect');
			}

			await limiterLoginAccountBruteForce.onSuccess(user.email);
		});
	}

	// Account confirmation tokens are kept: they can only confirm the current address, and a new account's welcome email
	// must still work after its password has been set
	private async cancelPendingAccountChanges(userId: Uuid) {
		await this.models().keyValue().deleteValue(`newEmail::${userId}`);
		for (const purpose of [TokenPurpose.PasswordReset, TokenPurpose.EmailChange]) {
			await this.models().token().deleteByUserAndPurpose(userId, purpose);
		}
	}

	// To be called at the start of a transaction that adds a passkey or logs in with one, with the user as it was loaded
	// before their credentials were checked. A password change, or enabling MFA, updates the user, then removes the passkeys
	// and sessions. As this locks the user, it has either been done already, which throws here, or it will only start after
	// the transaction, and will remove what was added too.
	public async lockIfCredentialsUnchanged(user: User) {
		const current: User = await this.db(this.tableName).select(['password', 'totp_secret']).where('id', '=', user.id).forUpdate().first();
		if (!current || current.password !== user.password || current.totp_secret !== user.totp_secret) {
			throw new ErrorForbidden('The account password or security settings have just been changed. Please try again.');
		}
	}

	public async isPasswordValid(userId: Uuid, password: string) {
		if (!password) throw new ErrorBadRequest('Password cannot be empty');
		const user = await this.load(userId, { fields: ['password'] });
		return checkPassword(password, user.password);
	}

	public async enableMFA(userId: Uuid, totpSecret: string, currentSessionId: string) {
		const decodedTotpSecret = thirtyTwo.decode(totpSecret);
		const encryptedTotpSecret = encryptMFASecret(decodedTotpSecret, this.mfaEncryptionKey_);

		await this.withTransaction(async () => {
			await super.save({ id: userId, totp_secret: encryptedTotpSecret });

			const codes = this.models().recoveryCode().generateNewCodes();
			await super.models().recoveryCode().saveCodes(codes, userId);
			await super.models().keyValue().setValue(`RecoveryCode::isNewlyCreated::${userId}`, 1);
			await super.models().session().deleteByUserId(userId, currentSessionId);
			await super.models().application().deleteByUserId(userId);
			// Someone else may have added one, and it would let them log in without an MFA code
			await super.models().passkey().deleteByUserId(userId);
		}, 'UserModel::enableMFA');

		await this.models().notification().add(userId, NotificationKey.Any, NotificationLevel.Important, 'Multi-factor authentication has been enabled for your account. Please remember to copy and save your recovery codes');
	}

	public async enabledUserCount({ excludeMainAdmin }: EnabledUserCountOptions) {
		const result = await this.db('users')
			.where('enabled', '=', 1)
			.count('*', { as: 'count' });
		let count = Number(result[0].count);

		if (excludeMainAdmin) {
			const hasAdminUser = !!await this.db('users')
				.select({ 'id': 'id' })
				.where('is_admin', '=', 1)
				.where('enabled', '=', 1)
				.first();
			count -= (hasAdminUser ? 1 : 0);
		}

		return count;
	}

	public async enabledNonAdminUserCount() {
		const result = await this.db('users')
			.where('enabled', '=', 1)
			.where('is_admin', '=', 0)
			.count('*', { as: 'count' });
		return Number(result[0].count);
	}
}
