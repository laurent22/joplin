import { mock as stripeMock, reset as resetStripe } from '../../utils/testing/mockStripe';
import { User, UserFlagType } from '../../services/database/types';
import routeHandler from '../../middleware/routeHandler';
import { execRequest } from '../../utils/testing/apiUtils';
import { beforeAllDb, afterAllTests, beforeEachDb, koaAppContext, createUserAndSession, models, checkContextError, expectHttpError, createSubscription } from '../../utils/testing/testUtils';
import { uuidgen } from '@joplin/lib/uuid';
import { ErrorForbidden } from '../../utils/errors';
import { AccountType } from '../../models/UserModel';
import { findPrice, PricePeriod } from '@joplin/lib/utils/joplinCloud';
import { stripeConfig } from '../../utils/stripe';
import UserDeletionService from '../../services/UserDeletionService';
import { Env } from '../../utils/types';
import config from '../../config';

async function postUser(sessionId: string, email: string, password: string = null, props: Record<string, unknown> = null): Promise<User> {
	password = password === null ? uuidgen() : password;

	const context = await koaAppContext({
		sessionId: sessionId,
		request: {
			method: 'POST',
			url: '/admin/users/new',
			body: {
				email: email,
				password: password,
				password2: password,
				post_button: true,
				...props,
			},
		},
	});

	await routeHandler(context);
	checkContextError(context);
	return context.response.body;
}

async function patchUser(sessionId: string, user: Record<string, unknown>, url = ''): Promise<User> {
	const context = await koaAppContext({
		sessionId: sessionId,
		request: {
			method: 'POST',
			url: url ? url : '/admin/users',
			body: {
				post_button: true,
				...user,
			},
		},
	});

	await routeHandler(context);
	checkContextError(context);
	return context.response.body;
}

describe('admin/users', () => {

	beforeAll(async () => {
		await beforeAllDb('admin/users');
	});

	afterAll(async () => {
		await afterAllTests();
	});

	beforeEach(async () => {
		await beforeEachDb();
		resetStripe();
	});

	test('should create a new user', async () => {
		const { session } = await createUserAndSession(1, true);

		const password = uuidgen();
		await postUser(session.id, 'test@example.com', password, {
			max_item_size: '',
		});
		const newUser = await models().user().loadByEmail('test@example.com');

		expect(!!newUser).toBe(true);
		expect(!!newUser.id).toBe(true);
		expect(!!newUser.is_admin).toBe(false);
		expect(!!newUser.email).toBe(true);
		expect(newUser.max_item_size).toBe(null);
		expect(newUser.must_set_password).toBe(0);

		const userModel = models().user();
		const userFromModel: User = await userModel.load(newUser.id);

		expect(!!userFromModel.password).toBe(true);
		expect(userFromModel.password === password).toBe(false); // Password has been hashed
	});

	test('should create a user with null properties if they are not explicitly set', async () => {
		const { session } = await createUserAndSession(1, true);

		await postUser(session.id, 'test@example.com');
		const newUser = await models().user().loadByEmail('test@example.com');

		expect(newUser.max_item_size).toBe(null);
		expect(newUser.can_share_folder).toBe(null);
		expect(newUser.can_share_note).toBe(null);
		expect(newUser.max_total_item_size).toBe(null);
	});

	test('should ask user to set password if not set on creation', async () => {
		const { session } = await createUserAndSession(1, true);

		await postUser(session.id, 'test@example.com', '', {
			max_item_size: '',
		});
		const newUser = await models().user().loadByEmail('test@example.com');

		expect(newUser.must_set_password).toBe(1);
		expect(!!newUser.password).toBe(true);
	});

	test('should format the email when saving it', async () => {
		const email = 'ILikeUppercaseAndSpaces@Example.COM   ';

		const { session } = await createUserAndSession(1, true);

		const password = uuidgen();
		await postUser(session.id, email, password);
		const ctx = await koaAppContext();
		const loggedInUser = await models().user().login(email, password, ctx.joplin.services);
		expect(!!loggedInUser).toBe(true);
		expect(loggedInUser.email).toBe('ilikeuppercaseandspaces@example.com');
	});

	test('should not create anything if user creation fail', async () => {
		const { session } = await createUserAndSession(1, true);

		const userModel = models().user();

		const password = uuidgen();
		await postUser(session.id, 'test@example.com', password);

		const beforeUserCount = (await userModel.all()).length;
		expect(beforeUserCount).toBe(2);

		try {
			await postUser(session.id, 'test@example.com', password);
		} catch {
			// Ignore
		}

		const afterUserCount = (await userModel.all()).length;
		expect(beforeUserCount).toBe(afterUserCount);
	});

	test('should list users', async () => {
		const { user: user1, session: session1 } = await createUserAndSession(1, true);
		const { user: user2 } = await createUserAndSession(2, false);

		const result = await execRequest(session1.id, 'GET', 'admin/users');
		expect(result).toContain(user1.email);
		expect(result).toContain(user2.email);
	});

	test('should search users by stripe_subscription_id', async () => {
		const password = '!abc123456';
		const { user: admin } = await models().subscription().saveUserAndSubscription(
			'user@localhost',
			'user full name',
			AccountType.Pro,
			'STRIPE_USER_ID',
			'STRIPE_SUB_ID',
		);
		const { user } = await createUserAndSession(1, false);
		const ctx = await koaAppContext();

		await models().user().save({ id: admin.id, password, is_admin: 1 });
		const session = await models().session().authenticate(admin.email, password, ctx.joplin.services, '');
		const result = await execRequest(session.id, 'GET', 'admin/users', null, {
			query: {
				query: 'STRIPE_SUB_ID',
			},
		});
		expect(result).toContain(admin.email);
		expect(result).not.toContain(user.email);
	});

	test('should not return users when passing an invalid stripe_subscription_id', async () => {
		const password = '!abc123456';
		const { user: admin } = await models().subscription().saveUserAndSubscription(
			'user@localhost',
			'user full name',
			AccountType.Pro,
			'STRIPE_USER_ID',
			'STRIPE_SUB_ID',
		);
		const { user } = await createUserAndSession(1, false);
		await models().user().save({ id: admin.id, password, is_admin: 1 });
		const session = await models().session().authenticate(admin.email, password, null);
		const result = await execRequest(session.id, 'GET', 'admin/users', null, {
			query: {
				query: 'INVALID_STRIPE_SUB_ID',
			},
		});
		expect(result).not.toContain(admin.email);
		expect(result).not.toContain(user.email);
	});

	test('should delete sessions when changing password', async () => {
		const { user, session, password } = await createUserAndSession(1);
		const ctx = await koaAppContext({ sessionId: session.id });

		const mfaCode = '';

		await models().session().authenticate(user.email, password, ctx.joplin.services, mfaCode);
		await models().session().authenticate(user.email, password, ctx.joplin.services, mfaCode);
		await models().session().authenticate(user.email, password, ctx.joplin.services, mfaCode);

		expect(await models().session().count()).toBe(4);

		await patchUser(session.id, {
			id: user.id,
			email: 'changed@example.com',
			password: '111111',
			password2: '111111',
		}, '/admin/users/me');

		const sessions = await models().session().all();
		expect(sessions.length).toBe(1);
		expect(sessions[0].id).toBe(session.id);
	});

	test('should apply ACL', async () => {
		const { user: admin, session: adminSession } = await createUserAndSession(1, true);

		// admin user cannot make themselves a non-admin
		await expectHttpError(async () => patchUser(adminSession.id, { id: admin.id, is_admin: 0 }), ErrorForbidden.httpCode);

		// cannot delete own user
		await expectHttpError(async () => execRequest(adminSession.id, 'POST', `admin/users/${admin.id}`, { disable_button: true }), ErrorForbidden.httpCode);
		await expectHttpError(async () => execRequest(adminSession.id, 'POST', `admin/users/${admin.id}`, { schedule_deletion_button: true }), ErrorForbidden.httpCode);

		// cannot remove flags from own user, which a disabled admin could otherwise use to re-enable themselves
		await expectHttpError(async () => execRequest(adminSession.id, 'POST', `admin/users/${admin.id}`, { delete_user_flags: true, [`user_flag_${UserFlagType.ManuallyDisabled}`]: 'on' }), ErrorForbidden.httpCode);
	});

	test('should revoke the sessions and apps of a disabled account', async () => {
		const { session: adminSession } = await createUserAndSession(1, true);
		const { user, session } = await createUserAndSession(2);

		await execRequest(adminSession.id, 'POST', `admin/users/${user.id}`, { disable_button: true });

		expect((await models().user().load(user.id)).enabled).toBe(0);
		expect(await models().session().load(session.id)).toBeFalsy();
	});

	test('should send a password reset email, and keep must_set_password off, for an account that has a password', async () => {
		const { session: adminSession } = await createUserAndSession(1, true);
		const { user } = await createUserAndSession(2);

		await execRequest(adminSession.id, 'POST', `admin/users/${user.id}`, { send_account_confirmation_email: true });

		expect((await models().user().load(user.id)).must_set_password).toBe(0);
		const emails = (await models().email().all()).filter(e => e.recipient_id === user.id);
		expect(emails.some(e => e.body.includes('/password/reset?token='))).toBe(true);
	});

	test('should disable an account when scheduling its deletion, so that it gets deleted', async () => {
		const { session: adminSession } = await createUserAndSession(1, true);
		const { user, session } = await createUserAndSession(2);

		await execRequest(adminSession.id, 'POST', `admin/users/${user.id}`, { schedule_deletion_button: true });

		expect((await models().user().load(user.id)).enabled).toBe(0);
		expect(await models().session().load(session.id)).toBeFalsy();

		const service = new UserDeletionService(Env.Dev, models(), config());
		await service.processDeletionJob(await models().userDeletion().byUserId(user.id), { sleepBetweenOperations: 0 });

		expect(await models().user().load(user.id)).toBeFalsy();
	});

	test('should cancel the deletion of an account when restoring it', async () => {
		const { session: adminSession } = await createUserAndSession(1, true);
		const { user } = await createUserAndSession(2);

		await execRequest(adminSession.id, 'POST', `admin/users/${user.id}`, { schedule_deletion_button: true });
		await execRequest(adminSession.id, 'POST', `admin/users/${user.id}`, { restore_button: true });

		expect((await models().user().load(user.id)).enabled).toBe(1);
		expect(await models().userDeletion().count()).toBe(0);
	});

	test('should not manually disable an account that is already disabled when scheduling its deletion', async () => {
		const { session: adminSession } = await createUserAndSession(1, true);
		const { user } = await createUserAndSession(2);
		await models().userFlag().add(user.id, UserFlagType.FailedPaymentFinal);

		await execRequest(adminSession.id, 'POST', `admin/users/${user.id}`, { schedule_deletion_button: true });

		expect(await models().userDeletion().count()).toBe(1);
		expect(await models().userFlag().byUserId(user.id, UserFlagType.ManuallyDisabled)).toBeFalsy();
	});

	test('should delete all applications when changing password to enforce user login', async () => {
		const { user, session } = await createUserAndSession(1);

		await models().application().createPreLoginRecord('random-string', '');
		await models().application().onAuthorizeUse('random-string', user.id);

		await models().application().createPreLoginRecord('random-string2', '');
		await models().application().onAuthorizeUse('random-string2', user.id);

		expect(await models().application().count()).toBe(2);

		await patchUser(session.id, {
			id: user.id,
			email: 'changed@example.com',
			password: '111111',
			password2: '111111',
		}, '/admin/users/me');

		expect(await models().application().count()).toBe(0);
	});

	test.each([
		{
			fromType: AccountType.Pro,
			toType: AccountType.Pro100Gb,
			buttonId: 'update_subscription_pro_100gb_button' as const,
		},
		{
			fromType: AccountType.Pro100Gb,
			toType: AccountType.Pro,
			buttonId: 'update_subscription_pro_button' as const,
		},
	])('should update a user account from type $fromType to $toType in Stripe', async ({ fromType, toType, buttonId }) => {
		const { user } = await createUserAndSession(1, false, {
			account_type: fromType,
		});
		const subscription = await createSubscription(user, 'stripe-user-id', 'stripe-subscription-id');
		const admin = await createUserAndSession(2, true);

		const originalPrice = findPrice(stripeConfig(), { accountType: fromType, period: PricePeriod.Monthly });
		stripeMock.setMockSubscription(
			'stripe-subscription-id',
			{ items: [originalPrice] },
		);

		await patchUser(admin.session.id, {
			id: user.id,
			[buttonId]: true,
			post_button: false,
		}, `/admin/users/${user.id}`);

		const upgradePrice = findPrice(stripeConfig(), { accountType: toType, period: PricePeriod.Monthly });
		expect(stripeMock.subscriptions.update).toHaveBeenCalledWith(
			subscription.stripe_subscription_id,
			{
				items: [
					{ deleted: true },
					{ price: upgradePrice.id },
				],
			},
		);
	});
});
