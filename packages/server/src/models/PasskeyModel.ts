import { AuthenticationResponseJSON, generateAuthenticationOptions, generateRegistrationOptions, RegistrationResponseJSON, SettingsService, verifyAuthenticationResponse, verifyRegistrationResponse } from '@simplewebauthn/server';
import Logger from '@joplin/utils/Logger';
import { Passkey, PasskeyChallengePurpose, User, Uuid } from '../services/database/types';
import { ErrorBadRequest, ErrorForbidden, errorMessageForLog, ErrorNotFound, ErrorUnprocessableEntity } from '../utils/errors';
import { arePasskeysAvailable, canUserHavePasskeys, defaultPasskeyName, passkeyRelyingParty } from '../utils/passkeys';
import BaseModel from './BaseModel';

const logger = Logger.create('PasskeyModel');

const maxNameLength = 100;
const credentialIdRegex = /^[A-Za-z0-9_-]{1,1364}$/;
const validTransports = ['ble', 'cable', 'hybrid', 'internal', 'nfc', 'smart-card', 'usb'];

// We don't request attestation, but the library still verifies it when there is one. With root certificates, that includes
// downloading the revocation lists that the submitted certificates link to.
for (const identifier of ['android-key', 'android-safetynet', 'apple'] as const) {
	SettingsService.setRootCertificates({ identifier, certificates: [] });
}

const parseResponse = <T>(json: string) => {
	let response: T & { id: string } = null;
	try {
		response = JSON.parse(json);
	} catch (error) {
		throw new ErrorBadRequest('Invalid passkey response');
	}
	if (typeof response?.id !== 'string' || !credentialIdRegex.test(response.id)) throw new ErrorBadRequest('Invalid passkey response');
	return response;
};

export default class PasskeyModel extends BaseModel<Passkey> {

	protected get tableName(): string {
		return 'passkeys';
	}

	private relyingParty() {
		if (!arePasskeysAvailable()) throw new ErrorForbidden('Passkeys are not available on this server');
		return passkeyRelyingParty(this.baseUrl);
	}

	private checkUserCanHavePasskeys(user: User) {
		if (!canUserHavePasskeys(user)) throw new ErrorForbidden('Passkeys are not available for this account');
	}

	public async allByUserId(userId: Uuid): Promise<Passkey[]> {
		return this.db(this.tableName).select(this.defaultFields).where('user_id', '=', userId).orderBy('created_time', 'asc');
	}

	// The current password must have been checked before calling this, as the challenge is what then allows adding a
	// passkey. The user must have been loaded before that check.
	public async startRegistration(userBeforePasswordCheck: User) {
		const { id: rpID } = this.relyingParty();

		// Loaded again, since checking the password may have linked the account to a directory
		const user = await this.models().user().load(userBeforePasswordCheck.id);
		this.checkUserCanHavePasskeys(user);

		const options = await generateRegistrationOptions({
			rpName: this.appName,
			rpID,
			userID: new Uint8Array(Buffer.from(user.id)),
			userName: user.email,
			userDisplayName: user.full_name || user.email,
			excludeCredentials: (await this.allByUserId(user.id)).map(p => ({ id: p.credential_id, transports: JSON.parse(p.transports) })),
			authenticatorSelection: {
				// So that users can log in without entering their email
				residentKey: 'required',
				userVerification: 'required',
			},
		});

		return this.withTransaction(async () => {
			await this.models().user().lockIfCredentialsUnchanged(userBeforePasswordCheck);
			const challenge = await this.models().passkeyChallenge().create(PasskeyChallengePurpose.Registration, options.challenge, user.id);
			return { options, challengeId: challenge.id };
		}, 'PasskeyModel::startRegistration');
	}

	public async finishRegistration(userId: Uuid, challengeId: Uuid, responseJson: string) {
		const { id: expectedRPID, origin: expectedOrigin } = this.relyingParty();

		const user = await this.models().user().load(userId);
		this.checkUserCanHavePasskeys(user);

		const response = parseResponse<RegistrationResponseJSON>(responseJson);
		const expectedChallenge = await this.models().passkeyChallenge().consume(challengeId, PasskeyChallengePurpose.Registration, userId);
		if (!expectedChallenge) throw new ErrorForbidden('The request has expired. Please try again.');

		let credential = null;
		let aaguid = '';
		try {
			const verification = await verifyRegistrationResponse({ response, expectedChallenge, expectedOrigin, expectedRPID, requireUserVerification: true });
			credential = verification.registrationInfo?.credential;
			aaguid = verification.registrationInfo?.aaguid;
		} catch (error) {
			logger.warn(`Could not verify new passkey for user ${userId}: ${errorMessageForLog(error.message)}`);
		}
		if (!credential || !credentialIdRegex.test(credential.id)) throw new ErrorForbidden('The passkey could not be verified');

		const transports = Array.isArray(credential.transports) ? validTransports.filter(t => credential.transports.includes(t)) : [];

		return this.withTransaction(async () => {
			await this.models().user().lockIfCredentialsUnchanged(user);

			const existing = await this.db(this.tableName).select(['id']).where('credential_id', '=', credential.id).first();
			if (existing) throw new ErrorUnprocessableEntity('This passkey has already been added');

			const passkey = await this.save({
				user_id: userId,
				credential_id: credential.id,
				public_key: Buffer.from(credential.publicKey).toString('base64'),
				counter: credential.counter,
				transports: JSON.stringify(transports),
				name: defaultPasskeyName(aaguid, (await this.allByUserId(userId)).map(p => p.name)),
			});

			await this.models().user().sendPasskeyAddedEmail(user);

			return passkey;
		}, 'PasskeyModel::finishRegistration');
	}

	public async startLogin() {
		const { id: rpID } = this.relyingParty();

		// No list of credentials, as it would tell which accounts exist and have a passkey
		const options = await generateAuthenticationOptions({ rpID, userVerification: 'required' });
		const challenge = await this.models().passkeyChallenge().create(PasskeyChallengePurpose.Login, options.challenge);
		return { options, challengeId: challenge.id };
	}

	// Returns a new session. No MFA code is needed, since a passkey is something the user has, and is unlocked by something
	// they know or are.
	public async login(challengeId: Uuid, responseJson: string) {
		const { id: expectedRPID, origin: expectedOrigin } = this.relyingParty();

		const response = parseResponse<AuthenticationResponseJSON>(responseJson);
		const expectedChallenge = await this.models().passkeyChallenge().consume(challengeId, PasskeyChallengePurpose.Login);
		if (!expectedChallenge) throw new ErrorForbidden('The request has expired. Please try again.');

		const passkey: Passkey = await this.db(this.tableName).select(this.defaultFields).where('credential_id', '=', response.id).first();
		if (!passkey) throw new ErrorForbidden('This passkey is not linked to any account. It may have been removed.');

		const user = await this.models().user().load(passkey.user_id);
		if (!user) throw new ErrorForbidden('The passkey could not be verified');
		this.checkUserCanHavePasskeys(user);

		// The device tells which account the passkey was created for. Without this check, a passkey that has been removed, then
		// added by someone else to their own account, would log its owner in to that account.
		if (response.response?.userHandle !== Buffer.from(user.id).toString('base64url')) throw new ErrorForbidden('The passkey could not be verified');

		let newCounter: number = null;
		try {
			const verification = await verifyAuthenticationResponse({
				response,
				expectedChallenge,
				expectedOrigin,
				expectedRPID,
				requireUserVerification: true,
				credential: {
					id: passkey.credential_id,
					publicKey: new Uint8Array(Buffer.from(passkey.public_key, 'base64')),
					counter: passkey.counter,
				},
			});
			if (verification.verified) newCounter = verification.authenticationInfo.newCounter;
		} catch (error) {
			logger.warn(`Could not verify passkey ${passkey.id}: ${errorMessageForLog(error.message)}`);
		}
		if (newCounter === null) throw new ErrorForbidden('The passkey could not be verified');

		return this.withTransaction(async () => {
			await this.models().user().lockIfCredentialsUnchanged(user);

			// The counter was verified before the lock, and another login may have increased it since. It must always go up,
			// except for passkeys that don't have one and always send 0.
			const now = Date.now();
			const updatedCount = await this.db(this.tableName)
				.where('id', '=', passkey.id)
				.where('counter', newCounter ? '<' : '=', newCounter)
				.update({ counter: newCounter, last_used_time: now, updated_time: now });
			if (!updatedCount) throw new ErrorForbidden('This passkey has just been used or removed. Please try again.');

			return this.models().session().createUserSession(user.id);
		}, 'PasskeyModel::login');
	}

	public async rename(userId: Uuid, passkeyId: Uuid, name: string) {
		const trimmedName = (typeof name === 'string' ? name : '').trim();
		if (!trimmedName) throw new ErrorUnprocessableEntity('The passkey name cannot be empty');
		if (trimmedName.length > maxNameLength) throw new ErrorUnprocessableEntity(`The passkey name cannot be longer than ${maxNameLength} characters`);

		const updatedCount = await this.db(this.tableName).where({ id: passkeyId, user_id: userId }).update({ name: trimmedName, updated_time: Date.now() });
		if (!updatedCount) throw new ErrorNotFound('No such passkey');
	}

	public async deleteForUser(userId: Uuid, passkeyId: Uuid) {
		const deletedCount = await this.db(this.tableName).where({ id: passkeyId, user_id: userId }).delete();
		if (!deletedCount) throw new ErrorNotFound('No such passkey');
	}

	// Also cancels any registration in progress, otherwise it could still be completed afterwards
	public async deleteByUserId(userId: Uuid) {
		await this.withTransaction(async () => {
			await this.models().passkeyChallenge().deleteByUserId(userId);
			await this.db(this.tableName).where('user_id', '=', userId).delete();
		}, 'PasskeyModel::deleteByUserId');
	}

}
