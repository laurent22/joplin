import config from '../../config';
import routeHandler from '../../middleware/routeHandler';
import PasskeyChallengeModel, { passkeyChallengeTtl } from '../../models/PasskeyChallengeModel';
import UserModel from '../../models/UserModel';
import { UserFlagType, Uuid } from '../../services/database/types';
import { cookieGet, cookieSet } from '../../utils/cookies';
import { ErrorForbidden, ErrorNotFound, ErrorUnprocessableEntity } from '../../utils/errors';
import { execRequestC } from '../../utils/testing/apiUtils';
import PasskeyAuthenticator from '../../utils/testing/PasskeyAuthenticator';
import { afterAllTests, beforeAllDb, beforeEachDb, createUserAndSession, db, koaAppContext, models } from '../../utils/testing/testUtils';
import { AppContext } from '../../utils/types';

interface PostOptions {
	challengeId?: string;
	headers?: Record<string, string>;
}

const post = async (sessionId: string, path: string, body: Record<string, unknown> = {}, { challengeId, headers }: PostOptions = {}) => {
	const context = await koaAppContext({ sessionId, request: { method: 'POST', url: `/${path}`, body, headers } });
	const redirect = jest.fn();
	context.redirect = redirect;
	if (challengeId) cookieSet(context, 'passkeyChallengeId', challengeId);
	await routeHandler(context);
	return { context, redirectUrl: redirect.mock.calls[0]?.[0] as string };
};

const optionsFromContext = (context: AppContext) => {
	// eslint-disable-next-line @typescript-eslint/no-explicit-any -- Either the creation or request options, depending on the end point
	const body = context.response.body as { options?: any; error?: string };
	return { ...body, challengeId: cookieGet(context, 'passkeyChallengeId') };
};

const startRegistration = async (sessionId: string, password: string) => {
	return optionsFromContext((await post(sessionId, 'passkeys/registration_options', { password })).context);
};

const addPasskey = async (sessionId: string, password: string, authenticator = new PasskeyAuthenticator(config().baseUrl)) => {
	const { options, challengeId } = await startRegistration(sessionId, password);
	const { context } = await post(sessionId, 'passkeys', { passkeyResponse: authenticator.register(options) }, { challengeId });
	return { authenticator, context };
};

const startLogin = async () => optionsFromContext((await post('', 'login/passkey_options')).context);

const login = async (authenticator: PasskeyAuthenticator, fields: Record<string, unknown> = {}) => {
	const { options, challengeId } = await startLogin();
	return post('', 'login/passkey', { passkeyResponse: authenticator.authenticate(options), ...fields }, { challengeId });
};

const changePassword = (userId: Uuid) => models().user().save({ id: userId, password: 'correct-horse-battery-staple' });

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- jest.spyOn() cannot infer the method type from a generic key
const runAfterOnce = (prototype: any, methodName: string, callback: ()=> Promise<unknown>) => {
	const originalMethod = prototype[methodName];
	jest.spyOn(prototype, methodName).mockImplementationOnce(async function(...args: unknown[]) {
		const result = await originalMethod.apply(this, args);
		await callback();
		return result;
	});
};

const passkeyCount = async (userId: Uuid) => (await models().passkey().allByUserId(userId)).length;

const loggedInUserId = async (context: AppContext) => {
	const sessionId = cookieGet(context, 'sessionId');
	return sessionId ? (await models().session().load(sessionId)).user_id : '';
};

describe('index/passkeys', () => {

	beforeAll(async () => {
		await beforeAllDb('index_passkeys', {
			envValues: {
				PASSKEYS_ENABLED: 'true',
				MFA_ENCRYPTION_KEY: 'b73e50cd8970ed5eefb980d860c8406eb8f6519a90ce9c8f9f2b2b73661a5ab21',
			},
		});
	});

	afterAll(async () => {
		await afterAllTests();
	});

	beforeEach(async () => {
		await beforeEachDb();
	});

	afterEach(() => {
		jest.restoreAllMocks();
		config().LOCAL_AUTH_ENABLED = true;
		config().PASSKEYS_ENABLED = true;
		config().LDAP_1_ENABLED = false;
	});

	test('should add a passkey and log in with it', async () => {
		const { user, session, password } = await createUserAndSession(1);
		await createUserAndSession(2);

		const { authenticator } = await addPasskey(session.id, password);

		const [passkey] = await models().passkey().allByUserId(user.id);
		expect(passkey.name).toBe('Passkey');
		expect(passkey.transports).toBe('["internal"]');
		expect(passkey.last_used_time).toBe(0);
		expect((await models().email().all()).some(e => e.recipient_id === user.id && e.subject.includes('passkey was added'))).toBe(true);

		const { context, redirectUrl } = await login(authenticator);
		expect(await loggedInUserId(context)).toBe(user.id);
		expect(redirectUrl).toBe(`${config().baseUrl}/home`);

		const [usedPasskey] = await models().passkey().allByUserId(user.id);
		expect(usedPasskey.last_used_time).toBeGreaterThan(0);
		expect(usedPasskey.counter).toBe(2);
	});

	test('should not ask for the MFA code when logging in with a passkey', async () => {
		const { user, session, password } = await createUserAndSession(1);
		const { authenticator } = await addPasskey(session.id, password);
		await db()('users').where({ id: user.id }).update({ totp_secret: 'secret' });

		expect(await loggedInUserId((await login(authenticator)).context)).toBe(user.id);
	});

	test('should continue to the application confirmation page after logging in', async () => {
		const { session, password } = await createUserAndSession(1);
		const { authenticator } = await addPasskey(session.id, password);

		const { redirectUrl } = await login(authenticator, { applicationAuthId: 'abcd', applicationPlatform: '1', applicationType: '2', applicationVersion: '3.8.0' });
		expect(redirectUrl).toBe(`${config().baseUrl}/applications/abcd/confirm?platform=1&type=2&version=3.8.0`);
	});

	test('should name passkeys after the password manager that created them', async () => {
		const { user, session, password } = await createUserAndSession(1);
		for (const aaguid of ['fbfc3007-154e-4ecc-8c0b-6e020557d7bd', 'fbfc3007-154e-4ecc-8c0b-6e020557d7bd', '12345678-1234-1234-1234-123456789012']) {
			const authenticator = new PasskeyAuthenticator(config().baseUrl);
			authenticator.aaguid = aaguid;
			await addPasskey(session.id, password, authenticator);
		}
		const names = (await models().passkey().allByUserId(user.id)).map(p => p.name);
		expect(names.sort()).toEqual(['Apple Passwords', 'Apple Passwords 2', 'Passkey']);
	});

	test('should rename a passkey', async () => {
		const { user, session, password } = await createUserAndSession(1);
		const { session: session2 } = await createUserAndSession(2);
		await addPasskey(session.id, password);
		const passkey = async () => (await models().passkey().allByUserId(user.id))[0];
		const { id } = await passkey();

		expect((await execRequestC(session.id, 'GET', 'passkeys/rename', null, { query: { id } })).response.body).toContain('value="Passkey"');
		await post(session.id, 'passkeys/rename', { id, passkey_name: ' My phone ' });
		expect((await passkey()).name).toBe('My phone');

		for (const name of [undefined, ' ', 'a'.repeat(101)]) {
			const { context } = await post(session.id, 'passkeys/rename', { id, passkey_name: name });
			expect(context.response.status).toBe(ErrorUnprocessableEntity.httpCode);
		}

		const { context } = await post(session2.id, 'passkeys/rename', { id, passkey_name: 'Not mine' });
		expect(context.response.status).toBe(ErrorNotFound.httpCode);
		expect((await passkey()).name).toBe('My phone');
	});

	test('should require the current password to add a passkey', async () => {
		const { session } = await createUserAndSession(1);
		const { options, error, challengeId } = await startRegistration(session.id, 'wrong password');
		expect(options).toBe(undefined);
		expect(error).toContain('password is incorrect');
		expect(challengeId).toBeFalsy();
	});

	test('should require the current password to remove a passkey', async () => {
		const { user, session, password } = await createUserAndSession(1);
		const { authenticator } = await addPasskey(session.id, password);
		const [{ id }] = await models().passkey().allByUserId(user.id);

		const { context } = await post(session.id, 'passkeys/delete', { id, password: 'wrong password' });
		expect(context.response.status).toBe(ErrorUnprocessableEntity.httpCode);
		expect(await passkeyCount(user.id)).toBe(1);

		await post(session.id, 'passkeys/delete', { id, password });
		expect(await passkeyCount(user.id)).toBe(0);
		expect(await loggedInUserId((await login(authenticator)).context)).toBe('');
	});

	test('should not remove the passkey of another user', async () => {
		const { user, session, password } = await createUserAndSession(1);
		const { session: session2, password: password2 } = await createUserAndSession(2);
		await addPasskey(session.id, password);
		const [{ id }] = await models().passkey().allByUserId(user.id);

		const { context } = await post(session2.id, 'passkeys/delete', { id, password: password2 });
		expect(context.response.status).toBe(ErrorNotFound.httpCode);
		expect(await passkeyCount(user.id)).toBe(1);
	});

	test('should not add the same passkey twice', async () => {
		const { user, session, password } = await createUserAndSession(1);
		const { session: session2, user: user2, password: password2 } = await createUserAndSession(2);
		const { authenticator } = await addPasskey(session.id, password);

		const { context } = await addPasskey(session2.id, password2, authenticator);
		expect(context.response.status).toBe(ErrorUnprocessableEntity.httpCode);
		expect(await passkeyCount(user.id)).toBe(1);
		expect(await passkeyCount(user2.id)).toBe(0);
	});

	test('should not complete a registration started by another user', async () => {
		const { session, password } = await createUserAndSession(1);
		const { user: user2, session: session2 } = await createUserAndSession(2);
		const { options, challengeId } = await startRegistration(session.id, password);

		const passkeyResponse = new PasskeyAuthenticator(config().baseUrl).register(options);
		const { context } = await post(session2.id, 'passkeys', { passkeyResponse }, { challengeId });
		expect(context.response.status).toBe(ErrorForbidden.httpCode);
		expect(await passkeyCount(user2.id)).toBe(0);
	});

	test('should not accept the same login response twice', async () => {
		const { user, session, password } = await createUserAndSession(1);
		// Otherwise the counter alone would make the second attempt fail
		const authenticator = new PasskeyAuthenticator(config().baseUrl);
		authenticator.hasCounter = false;
		await addPasskey(session.id, password, authenticator);
		const { options, challengeId } = await startLogin();
		const body = { passkeyResponse: authenticator.authenticate(options) };

		expect(await loggedInUserId((await post('', 'login/passkey', { ...body }, { challengeId })).context)).toBe(user.id);
		expect(await loggedInUserId((await post('', 'login/passkey', { ...body }, { challengeId })).context)).toBe('');
	});

	test('should not accept an expired challenge, and should clean it up', async () => {
		const { session, password } = await createUserAndSession(1);
		const { authenticator } = await addPasskey(session.id, password);
		const { options, challengeId } = await startLogin();
		const expireChallenges = () => db()('passkey_challenges').update({ created_time: Date.now() - passkeyChallengeTtl });

		await expireChallenges();
		const { context } = await post('', 'login/passkey', { passkeyResponse: authenticator.authenticate(options) }, { challengeId });
		expect(await loggedInUserId(context)).toBe('');

		await startLogin();
		await expireChallenges();
		await startLogin();
		await models().passkeyChallenge().deleteExpired();
		expect(Number((await db()('passkey_challenges').count('* as total'))[0].total)).toBe(1);
	});

	test.each([
		['the wrong origin', (authenticator: PasskeyAuthenticator) => { authenticator.origin = 'https://example.com'; }],
		['no user verification', (authenticator: PasskeyAuthenticator) => { authenticator.userVerified = false; }],
	])('should reject a response with %s', async (_description, alter) => {
		const { user, session, password } = await createUserAndSession(1);

		const alteredAuthenticator = new PasskeyAuthenticator(config().baseUrl);
		alter(alteredAuthenticator);
		await addPasskey(session.id, password, alteredAuthenticator);
		expect(await passkeyCount(user.id)).toBe(0);

		const { authenticator } = await addPasskey(session.id, password);
		alter(authenticator);
		const { context } = await login(authenticator);
		expect(context.response.status).toBe(ErrorForbidden.httpCode);
		expect(await loggedInUserId(context)).toBe('');
	});

	test('should reject a response signed with another key', async () => {
		const { session, password } = await createUserAndSession(1);
		const { authenticator } = await addPasskey(session.id, password);
		const { options, challengeId } = await startLogin();

		const forged = JSON.parse(new PasskeyAuthenticator(config().baseUrl).authenticate(options));
		const { id } = JSON.parse(authenticator.authenticate(options));
		const passkeyResponse = JSON.stringify({ ...forged, id, rawId: id });

		const { context } = await post('', 'login/passkey', { passkeyResponse }, { challengeId });
		expect(context.response.status).toBe(ErrorForbidden.httpCode);
		expect(await loggedInUserId(context)).toBe('');
	});

	test.each([undefined, '', 'not json', 'null', '{}', '{"id":1}', '{"id":"abcd"}', '{"id":"a\\u0000b"}'])('should reject an invalid response (%s)', async (passkeyResponse) => {
		const { challengeId } = await startLogin();
		const { context } = await post('', 'login/passkey', { passkeyResponse }, { challengeId });
		expect(context.response.status).toBeGreaterThanOrEqual(400);
		expect(context.response.status).toBeLessThan(500);
		expect(await loggedInUserId(context)).toBe('');
	});

	test('should reject a passkey that was created for another account', async () => {
		const { user, session, password } = await createUserAndSession(1);
		const { session: session2, password: password2 } = await createUserAndSession(2);
		const { authenticator } = await addPasskey(session.id, password);
		const { options, challengeId } = await startLogin();
		const passkeyResponse = authenticator.authenticate(options);

		await models().passkey().deleteByUserId(user.id);
		await addPasskey(session2.id, password2, authenticator);

		const { context } = await post('', 'login/passkey', { passkeyResponse }, { challengeId });
		expect(context.response.status).toBe(ErrorForbidden.httpCode);
		expect(await loggedInUserId(context)).toBe('');
	});

	test('should not display unexpected errors', async () => {
		const { challengeId } = await startLogin();
		jest.spyOn(PasskeyChallengeModel.prototype, 'consume').mockRejectedValueOnce(new Error('select * from passkeys'));
		const { context } = await post('', 'login/passkey', { passkeyResponse: '{"id":"abcd"}' }, { challengeId });
		expect(context.response.status).toBe(500);
		expect(context.response.body).not.toContain('select * from');
	});

	test('should reject cross-site login requests', async () => {
		const { context } = await post('', 'login/passkey', {}, { headers: { 'sec-fetch-site': 'cross-site' } });
		expect(context.response.status).toBe(ErrorForbidden.httpCode);
	});

	test('should remove passkeys and pending registrations when the password changes', async () => {
		const { user, session, password } = await createUserAndSession(1);
		const { user: user2, session: session2, password: password2 } = await createUserAndSession(2);
		await addPasskey(session.id, password);
		await addPasskey(session2.id, password2);
		const { options, challengeId } = await startRegistration(session.id, password);

		await models().user().save({ id: user.id, full_name: 'New name' });
		expect(await passkeyCount(user.id)).toBe(1);

		await models().user().save({ id: user.id, password: 'correct-horse-battery-staple' });
		expect(await passkeyCount(user.id)).toBe(0);
		expect(await passkeyCount(user2.id)).toBe(1);

		const passkeyResponse = new PasskeyAuthenticator(config().baseUrl).register(options);
		await post(session.id, 'passkeys', { passkeyResponse }, { challengeId });
		expect(await passkeyCount(user.id)).toBe(0);
	});

	test('should remove passkeys when enabling MFA', async () => {
		const { user, session, password } = await createUserAndSession(1);
		await addPasskey(session.id, password);

		expect((await execRequestC(session.id, 'GET', 'mfa/me')).response.body).toContain('Your passkeys will also be removed');
		await models().user().enableMFA(user.id, 'A'.repeat(32), session.id);
		expect(await passkeyCount(user.id)).toBe(0);
	});

	test('should not start a registration if the password changes while it is being checked', async () => {
		const { user, session, password } = await createUserAndSession(1);
		runAfterOnce(UserModel.prototype, 'checkCurrentPassword', () => changePassword(user.id));

		const { options, error } = await startRegistration(session.id, password);
		expect(options).toBe(undefined);
		expect(error).toContain('Please try again');
	});

	test('should not add a passkey if the password changes while it is being verified', async () => {
		const { user, session, password } = await createUserAndSession(1);
		runAfterOnce(PasskeyChallengeModel.prototype, 'consume', () => changePassword(user.id));

		const { context } = await addPasskey(session.id, password);
		expect(context.response.status).toBe(ErrorForbidden.httpCode);
		expect(await passkeyCount(user.id)).toBe(0);
	});

	test('should not log in if the password changes while the passkey is being verified', async () => {
		const { user, session, password } = await createUserAndSession(1);
		const { authenticator } = await addPasskey(session.id, password);
		runAfterOnce(UserModel.prototype, 'load', () => changePassword(user.id));

		const { context } = await login(authenticator);
		expect(context.response.status).toBe(ErrorForbidden.httpCode);
		expect(await loggedInUserId(context)).toBe('');
	});

	test.each([
		['refuse', true, 3],
		['accept', false, 0],
	])('should %s a login if the passkey is used again while it is being verified (has counter: %s)', async (expected, hasCounter, expectedCounter) => {
		const { user, session, password } = await createUserAndSession(1);
		const authenticator = new PasskeyAuthenticator(config().baseUrl);
		authenticator.hasCounter = hasCounter;
		await addPasskey(session.id, password, authenticator);
		runAfterOnce(UserModel.prototype, 'load', () => login(authenticator));

		const { context } = await login(authenticator);
		expect(await loggedInUserId(context)).toBe(expected === 'accept' ? user.id : '');
		expect((await models().passkey().allByUserId(user.id))[0].counter).toBe(expectedCounter);
	});

	test.each([
		['passkeys are disabled', () => { config().PASSKEYS_ENABLED = false; }],
		['local authentication is disabled', () => { config().LOCAL_AUTH_ENABLED = false; }],
		['the account is managed by a directory', async (userId: Uuid) => {
			config().LDAP_1_ENABLED = true;
			await db()('users').where({ id: userId }).update({ is_external: 1 });
		}],
	])('should not allow passkeys if %s', async (_description, disable) => {
		const { user, session, password } = await createUserAndSession(1);
		const { authenticator } = await addPasskey(session.id, password);
		const { options, challengeId } = await startLogin();
		const registration = await startRegistration(session.id, password);

		await disable(user.id);

		const { context } = await post('', 'login/passkey', { passkeyResponse: authenticator.authenticate(options) }, { challengeId });
		expect(await loggedInUserId(context)).toBe('');

		const passkeyResponse = new PasskeyAuthenticator(config().baseUrl).register(registration.options);
		await post(session.id, 'passkeys', { passkeyResponse }, { challengeId: registration.challengeId });
		expect(await passkeyCount(user.id)).toBe(1);
	});

	test('should hide passkeys when they are disabled, and restore them when enabled again', async () => {
		const { user, session, password } = await createUserAndSession(1);
		const { authenticator } = await addPasskey(session.id, password);
		const pagesWithPasskeys = async () => {
			const pages = [['', 'login'], [session.id, 'users/me'], [session.id, 'mfa/me'], [session.id, 'passkeys']];
			const output: string[] = [];
			for (const [sessionId, path] of pages) {
				const { response } = await execRequestC(sessionId, 'GET', path);
				if (response.status === 200 && /passkey/i.test(response.body as string)) output.push(path);
			}
			return output;
		};

		config().PASSKEYS_ENABLED = false;
		expect(await pagesWithPasskeys()).toEqual([]);
		expect((await startLogin()).error).toContain('not available');

		config().PASSKEYS_ENABLED = true;
		expect(await pagesWithPasskeys()).toEqual(['login', 'users/me', 'mfa/me', 'passkeys']);
		expect(await loggedInUserId((await login(authenticator)).context)).toBe(user.id);
	});

	test('should let a disabled account log in with a passkey, as with a password', async () => {
		const { user, session, password } = await createUserAndSession(1);
		const { authenticator } = await addPasskey(session.id, password);
		await models().userFlag().add(user.id, UserFlagType.ManuallyDisabled);

		expect(await loggedInUserId((await login(authenticator)).context)).toBe(user.id);
	});

});
