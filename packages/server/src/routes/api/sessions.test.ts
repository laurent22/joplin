import { Session } from '../../services/database/types';
import routeHandler from '../../middleware/routeHandler';
import { beforeAllDb, afterAllTests, beforeEachDb, koaAppContext, createUserAndSession, models } from '../../utils/testing/testUtils';
import { AppContext } from '../../utils/types';
import config from '../../config';
import ldapLogin from '../../utils/ldapLogin';
import { ErrorForbidden } from '../../utils/errors';
import UserModel from '../../models/UserModel';
import limiterLoginBruteForce from '../../utils/request/limiterLoginBruteForce';

jest.mock('../../utils/ldapLogin');
jest.mock('../../utils/request/limiterLoginBruteForce');

const enableLdap = () => {
	config().LDAP_1_ENABLED = true;
	config().ldap[0] = {
		enabled: true,
		userCreation: true,
		host: '',
		mailAttribute: '',
		fullNameAttribute: '',
		baseDN: '',
		bindDN: '',
		bindPW: '',
		tlsCaFile: '',
	};
};

async function postSession(email: string, password: string): Promise<AppContext> {
	const context = await koaAppContext({
		request: {
			method: 'POST',
			url: '/api/sessions',
			body: {
				email: email,
				password: password,
			},
		},
	});

	await routeHandler(context);

	return context;
}

const createApplicationCredentials = async () => {
	const applicationAuthId = 'applicationAuthId1';
	const { user } = await createUserAndSession(1, false);
	await models().application().createPreLoginRecord(
		applicationAuthId,
		'',
		'',
		'',
		'',
	);
	await models().application().onAuthorizeUse(applicationAuthId, user.id);
	const response = await models().application().createAppPassword(applicationAuthId, '');
	if (response.status === 'finished') {
		return {
			user,
			password: response.password,
			id: response.id,
		};
	}
	return {};
};

describe('api/sessions', () => {

	beforeAll(async () => {
		await beforeAllDb('api/sessions');
	});

	afterAll(async () => {
		await afterAllTests();
	});

	beforeEach(async () => {
		await beforeEachDb();
	});

	test('should login user', async () => {
		const { user, password } = await createUserAndSession(1, false);

		const context = await postSession(user.email, password);
		expect(context.response.status).toBe(200);
		expect(!!(context.response.body as { id: string }).id).toBe(true);

		const session: Session = await models().session().load((context.response.body as { id: string }).id);
		expect(session.user_id).toBe(user.id);
		expect((await models().email().all()).filter(e => e.subject.includes('New sign-in'))).toHaveLength(0);
	});

	test('should not login user with wrong password', async () => {
		const { user } = await createUserAndSession(1, false);

		{
			const context = await postSession(user.email, 'wrong');
			expect(context.response.status).toBe(403);
		}

		{
			const context = await postSession('wrong@wrong.com', '123456');
			expect(context.response.status).toBe(403);
		}

		{
			const context = await postSession('', '');
			expect(context.response.status).toBe(403);
		}
	});

	test('should not login with ldap if ldapLogin returns null and user data is wrong', async () => {

		const { user } = await createUserAndSession(1, false);

		(ldapLogin as jest.Mock).mockResolvedValue(null);

		config().ldap[0] = {
			enabled: true,
			userCreation: true,
			host: '',
			mailAttribute: '',
			fullNameAttribute: '',
			baseDN: '',
			bindDN: '',
			bindPW: '',
			tlsCaFile: '',
		};

		{
			const context = await postSession(user.email, 'wrong');
			expect(ldapLogin).toHaveBeenCalled();
			expect(context.response.status).toBe(403);
		}

		{
			const context = await postSession('wrong@wrong.com', '123456');
			expect(ldapLogin).toHaveBeenCalled();
			expect(context.response.status).toBe(403);
		}

		{
			const context = await postSession('', '');
			expect(ldapLogin).toHaveBeenCalled();
			expect(context.response.status).toBe(403);
		}

	});

	test('should fallback to local authentication if ldapLogin returns null but login data matches local user', async () => {

		const { user, password } = await createUserAndSession(1, false);

		(ldapLogin as jest.Mock).mockResolvedValue(null);

		config().ldap[0] = {
			enabled: true,
			userCreation: true,
			host: '',
			mailAttribute: '',
			fullNameAttribute: '',
			baseDN: '',
			bindDN: '',
			bindPW: '',
			tlsCaFile: '',
		};

		const context = await postSession(user.email, password);

		expect(ldapLogin).toHaveBeenCalled();
		expect(context.response.status).toBe(200);
		expect(!!(context.response.body as { id: string }).id).toBe(true);

		const session: Session = await models().session().load((context.response.body as { id: string }).id);
		expect(session.user_id).toBe(user.id);

	});

	test('should login ldap user if ldapLogin returns user', async () => {

		const { user, password } = await createUserAndSession(1, false);

		config().ldap[0] = {
			enabled: true,
			userCreation: true,
			host: '',
			mailAttribute: '',
			fullNameAttribute: '',
			baseDN: '',
			bindDN: '',
			bindPW: '',
			tlsCaFile: '',
		};

		(ldapLogin as jest.Mock).mockResolvedValue(user);

		const context = await postSession(user.email, password);

		expect(ldapLogin).toHaveBeenCalled();
		expect(context.response.status).toBe(200);
		expect(!!(context.response.body as { id: string }).id).toBe(true);

		const session: Session = await models().session().load((context.response.body as { id: string }).id);
		expect(session.user_id).toBe(user.id);

	});

	test('should only accept the directory password for an account that LDAP has logged in to', async () => {
		const { user, password } = await createUserAndSession(1, false);
		enableLdap();

		(ldapLogin as jest.Mock).mockResolvedValue(user);
		expect((await postSession(user.email, 'directory-password')).response.status).toBe(200);
		expect((await models().user().load(user.id)).is_external).toBe(1);

		// For example after the user was removed from the directory: the local password, which may be an old copy of
		// the directory one, no longer works
		(ldapLogin as jest.Mock).mockResolvedValue(null);
		expect((await postSession(user.email, password)).response.status).toBe(403);
	});

	test('should not let LDAP log in to an admin account', async () => {
		const { user, password } = await createUserAndSession(1, true);
		enableLdap();
		(ldapLogin as jest.Mock).mockClear();
		(ldapLogin as jest.Mock).mockResolvedValue(user);

		expect((await postSession(user.email, 'directory-password')).response.status).toBe(403);
		expect(ldapLogin).not.toHaveBeenCalled();
		expect((await postSession(user.email, password)).response.status).toBe(200);
	});

	test('should let LDAP log in to an admin account managed by the directory', async () => {
		const { user } = await createUserAndSession(1, true);
		await models().user().save({ id: user.id, is_external: 1 }, { skipValidation: true });
		enableLdap();
		(ldapLogin as jest.Mock).mockResolvedValue(user);

		expect((await postSession(user.email, 'directory-password')).response.status).toBe(200);
	});

	test('should let an account managed by the directory log in with a local password once LDAP is turned off', async () => {
		// Before creating the user, since an earlier test may have left LDAP enabled
		(ldapLogin as jest.Mock).mockResolvedValue(null);
		const { user, password } = await createUserAndSession(1, false);
		await models().user().save({ id: user.id, is_external: 1 }, { skipValidation: true });
		enableLdap();

		expect((await postSession(user.email, password)).response.status).toBe(403);

		config().LDAP_1_ENABLED = false;
		config().ldap[0].enabled = false;
		try {
			expect((await postSession(user.email, password)).response.status).toBe(200);
		} finally {
			enableLdap();
		}
	});

	test('should refuse a login without a password before trying the directory or the local password', async () => {
		(ldapLogin as jest.Mock).mockResolvedValue(null);
		const { user } = await createUserAndSession(1, false);
		enableLdap();
		(ldapLogin as jest.Mock).mockClear();

		// The same answer for a registered email and an unknown one
		for (const email of [user.email, 'unknown@example.com']) {
			expect((await postSession(email, undefined)).response.status).toBe(403);
			expect((await postSession(email, '')).response.status).toBe(403);
		}
		expect(ldapLogin).not.toHaveBeenCalled();
	});

	test('should not login if ldapLogin returns ForbiddenError', async () => {

		config().ldap[0] = {
			enabled: true,
			userCreation: true,
			host: '',
			mailAttribute: '',
			fullNameAttribute: '',
			baseDN: '',
			bindDN: '',
			bindPW: '',
			tlsCaFile: '',
		};

		(ldapLogin as jest.Mock).mockImplementationOnce(() => {
			throw new ErrorForbidden('Test Error');
		});

		const context = await postSession('wrong@wrong.com', '123456');
		expect(ldapLogin).toHaveBeenCalled();
		expect(context.response.status).toBe(403);


	});

	test('should not login if ldapLogin returns Error', async () => {

		config().ldap[0] = {
			enabled: true,
			userCreation: true,
			host: '',
			mailAttribute: '',
			fullNameAttribute: '',
			baseDN: '',
			bindDN: '',
			bindPW: '',
			tlsCaFile: '',
		};

		(ldapLogin as jest.Mock).mockImplementationOnce(() => {
			throw new Error('Test Error');
		});

		const context = await postSession('wrong@wrong.com', '123456');
		expect(ldapLogin).toHaveBeenCalled();
		expect(context.response.status).toBe(500);

	});

	test('should try the next LDAP server if the first one cannot be reached', async () => {

		const { user, password } = await createUserAndSession(1, false);

		config().ldap[0] = {
			enabled: true,
			userCreation: true,
			host: 'ldap://ldap-1.example.org',
			mailAttribute: '',
			fullNameAttribute: '',
			baseDN: '',
			bindDN: '',
			bindPW: '',
			tlsCaFile: '',
		};

		config().ldap[1] = {
			enabled: true,
			userCreation: true,
			host: 'ldap://ldap-2.example.org',
			mailAttribute: '',
			fullNameAttribute: '',
			baseDN: '',
			bindDN: '',
			bindPW: '',
			tlsCaFile: '',
		};

		(ldapLogin as jest.Mock).mockReset();
		(ldapLogin as jest.Mock).mockRejectedValueOnce(new Error('Could not bind to the ldap server ldap://ldap-1.example.org: connect ECONNREFUSED'));
		(ldapLogin as jest.Mock).mockResolvedValueOnce(user);

		try {
			const context = await postSession(user.email, password);

			expect(ldapLogin).toHaveBeenCalledTimes(2);
			expect((ldapLogin as jest.Mock).mock.calls[1][3].host).toBe('ldap://ldap-2.example.org');
			expect(context.response.status).toBe(200);
			expect(!!(context.response.body as { id: string }).id).toBe(true);

			const session: Session = await models().session().load((context.response.body as { id: string }).id);
			expect(session.user_id).toBe(user.id);
		} finally {
			config().ldap[1].enabled = false;
		}

	});

	test('should fail the login if no LDAP server can be reached', async () => {

		const { user, password } = await createUserAndSession(1, false);

		config().ldap[0] = {
			enabled: true,
			userCreation: true,
			host: 'ldap://ldap-1.example.org',
			mailAttribute: '',
			fullNameAttribute: '',
			baseDN: '',
			bindDN: '',
			bindPW: '',
			tlsCaFile: '',
		};

		config().ldap[1] = {
			enabled: true,
			userCreation: true,
			host: 'ldap://ldap-2.example.org',
			mailAttribute: '',
			fullNameAttribute: '',
			baseDN: '',
			bindDN: '',
			bindPW: '',
			tlsCaFile: '',
		};

		(ldapLogin as jest.Mock).mockReset();
		(ldapLogin as jest.Mock).mockRejectedValueOnce(new Error('Could not bind to the ldap server ldap://ldap-1.example.org: connect ECONNREFUSED'));
		(ldapLogin as jest.Mock).mockRejectedValueOnce(new Error('Could not bind to the ldap server ldap://ldap-2.example.org: connect ECONNREFUSED'));

		try {
			const context = await postSession(user.email, password);

			// Both servers were tried, and the last error is rethrown
			expect(ldapLogin).toHaveBeenCalledTimes(2);
			expect(context.response.status).toBe(500);
		} finally {
			config().ldap[1].enabled = false;
		}

	});

	test('should fall back to local authentication if one LDAP server cannot be reached and the other does not find the user', async () => {

		const { user, password } = await createUserAndSession(1, false);

		config().ldap[0] = {
			enabled: true,
			userCreation: true,
			host: 'ldap://ldap-1.example.org',
			mailAttribute: '',
			fullNameAttribute: '',
			baseDN: '',
			bindDN: '',
			bindPW: '',
			tlsCaFile: '',
		};

		config().ldap[1] = {
			enabled: true,
			userCreation: true,
			host: 'ldap://ldap-2.example.org',
			mailAttribute: '',
			fullNameAttribute: '',
			baseDN: '',
			bindDN: '',
			bindPW: '',
			tlsCaFile: '',
		};

		(ldapLogin as jest.Mock).mockReset();
		(ldapLogin as jest.Mock).mockRejectedValueOnce(new Error('Could not bind to the ldap server ldap://ldap-1.example.org: connect ECONNREFUSED'));
		(ldapLogin as jest.Mock).mockResolvedValueOnce(null);

		try {
			const context = await postSession(user.email, password);

			expect(ldapLogin).toHaveBeenCalledTimes(2);
			expect(context.response.status).toBe(200);
			expect(!!(context.response.body as { id: string }).id).toBe(true);

			const session: Session = await models().session().load((context.response.body as { id: string }).id);
			expect(session.user_id).toBe(user.id);
		} finally {
			config().ldap[1].enabled = false;
		}

	});

	test('should login with application credentials', async () => {

		const { user, password, id } = await createApplicationCredentials();

		const context = await koaAppContext({
			request: {
				method: 'POST',
				url: '/api/sessions',
				body: {
					email: id,
					password: password,
				},
			},
		});

		await routeHandler(context);

		expect(context.response.status).toBe(200);
		expect(!!(context.response.body as { id: string }).id).toBe(true);

		const session: Session = await models().session().load((context.response.body as { id: string }).id);
		expect(session.user_id).toBe(user.id);
	});

	test('should reject email and password login before checking the password when API_EMAIL_LOGIN_ENABLED is false', async () => {
		const { user, password } = await createUserAndSession(1, false);
		const loginSpy = jest.spyOn(UserModel.prototype, 'login');
		jest.mocked(limiterLoginBruteForce).mockClear();
		config().API_EMAIL_LOGIN_ENABLED = false;
		try {
			const context = await postSession(user.email, password);

			expect(context.response.status).toBe(403);
			expect((context.response.body as { error: string }).error).toContain('Please sign in again using the browser');
			expect(loginSpy).not.toHaveBeenCalled();
			expect(limiterLoginBruteForce).not.toHaveBeenCalled();
		} finally {
			config().API_EMAIL_LOGIN_ENABLED = true;
			loginSpy.mockRestore();
		}
	});

	test('should still login with application credentials when API_EMAIL_LOGIN_ENABLED is false', async () => {
		const { user, password, id } = await createApplicationCredentials();
		jest.mocked(limiterLoginBruteForce).mockClear();
		config().API_EMAIL_LOGIN_ENABLED = false;
		try {
			const context = await postSession(id, password);

			expect(context.response.status).toBe(200);
			expect(limiterLoginBruteForce).toHaveBeenCalledTimes(1);
			const session: Session = await models().session().load((context.response.body as { id: string }).id);
			expect(session.user_id).toBe(user.id);
		} finally {
			config().API_EMAIL_LOGIN_ENABLED = true;
		}
	});

	test('should update application information on successful login', async () => {
		jest
			.useFakeTimers()
			.setSystemTime(new Date('2023-11-27'));

		const { password, id } = await createApplicationCredentials();

		const context = await koaAppContext({
			request: {
				method: 'POST',
				url: '/api/sessions',
				body: {
					email: id,
					password: password,
					platform: 1,
					type: 2,
					version: '2.13.1',
				},
			},
		});

		// before request
		const applicationsBefore = await models().application().all();
		expect(applicationsBefore.length).toBe(1);

		expect(applicationsBefore[0].platform).toBe(0);
		expect(applicationsBefore[0].type).toBe(0);
		expect(applicationsBefore[0].version).toBe('');
		expect(applicationsBefore[0].last_access_time).toBe(0);

		await routeHandler(context);
		expect(context.response.status).toBe(200);

		// after request
		const applicationsAfter = await models().application().all();
		expect(applicationsAfter.length).toBe(1);

		expect(applicationsAfter[0].platform).toBe(1);
		expect(applicationsAfter[0].type).toBe(2);
		expect(applicationsAfter[0].version).toBe('2.13.1');
		expect(applicationsAfter[0].last_access_time).toBe(Date.now());
	});
});
