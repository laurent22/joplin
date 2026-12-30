import { SubPath, redirect, makeUrl, UrlType, internalRedirect } from '../../utils/routeUtils';
import Router from '../../utils/Router';
import { RouteType } from '../../utils/types';
import { AppContext } from '../../utils/types';
import { formParse, userIp } from '../../utils/requestUtils';
import config from '../../config';
import defaultView from '../../utils/defaultView';
import { View } from '../../services/MustacheService';
import limiterLoginBruteForce from '../../utils/request/limiterLoginBruteForce';
import { cookieDelete, cookieGet, cookieSet } from '../../utils/cookies';
import { adminDashboardUrl, ApplicationClientDetails, applicationsConfirmUrl, homeUrl, loginUrl } from '../../utils/urlUtils';
import { generateRedirectHtml } from '../../utils/saml';
import { ErrorCode, ErrorForbidden, ErrorTooManyRequests, isUnexpectedError } from '../../utils/errors';
import { checkNotCrossSiteRequest } from '../../utils/csrf';
import { arePasskeysAvailable } from '../../utils/passkeys';
import limiterPasskeyLoginOptions from '../../utils/request/limiterPasskeyLoginOptions';
import { Session } from '../../services/database/types';
import Logger from '@joplin/utils/Logger';

const logger = Logger.create('index/login');

type LoginViewContentOptions = {
	showMfaCodeInput: boolean;
	showRecoveryCodeInput?: boolean;
};

type LoginInputFields = {
	email?: string;
	password?: string;
	mfaCode?: string;
	applicationAuthId?: string;
	applicationPlatform?: string;
	applicationType?: string;
	applicationVersion?: string;
};

function makeView(error: Error | null = null, fields?: LoginInputFields, viewContentOptions?: LoginViewContentOptions): View {
	const view = defaultView('login', 'Login');
	view.content = {
		error,
		signupUrl: config().signupEnabled || config().isJoplinCloud ? makeUrl(UrlType.Signup) : '',
		email: fields?.email,
		password: fields?.password,
		applicationAuthId: fields?.applicationAuthId,
		applicationPlatform: fields?.applicationPlatform,
		applicationType: fields?.applicationType,
		applicationVersion: fields?.applicationVersion,
		// should only show mfa code input if recovery code is not active
		showMfaCodeInput: viewContentOptions?.showRecoveryCodeInput ? false : viewContentOptions?.showMfaCodeInput,
		showRecoveryCodeInput: viewContentOptions?.showRecoveryCodeInput,
		samlEnabled: config().saml.enabled,
		samlOrganizationName: config().saml.enabled && config().saml.organizationDisplayName ? config().saml.organizationDisplayName : undefined,
		passkeysAvailable: arePasskeysAvailable(),
	};
	if (arePasskeysAvailable()) view.jsFiles.push('simplewebauthn', 'passkeys');
	return view;
}

const router: Router = new Router(RouteType.Web);

router.public = true;

type Queries = {
	[key: string]: QueryParameter;
};

type QueryParameter = string | string[];

const getApplicationAuthId = (query: Queries, fields: LoginInputFields): string | undefined => {
	if (query?.application_auth_id && !Array.isArray(query?.application_auth_id)) {
		return query.application_auth_id;
	}
	if (fields?.applicationAuthId) {
		return fields.applicationAuthId;
	}
	return undefined;
};


const getRedirectUrl = (isAdmin: number, applicationAuthId?: string, client?: ApplicationClientDetails) => {
	if (applicationAuthId) return applicationsConfirmUrl(applicationAuthId, client);
	if (isAdmin) return adminDashboardUrl();
	return homeUrl();
};

const finishLogin = async (ctx: AppContext, session: Session, fields: LoginInputFields) => {
	cookieSet(ctx, 'sessionId', session.id);
	try {
		await ctx.joplin.models.user().sendNewSignInEmail(session.user_id, { client: 'Website', ip: userIp(ctx) });
	} catch (error) {
		logger.error('Could not send the sign-in email:', error);
	}
	const owner = await ctx.joplin.models.user().load(session.user_id, { fields: ['id', 'is_admin'] });

	return redirect(ctx, getRedirectUrl(owner.is_admin, fields.applicationAuthId, {
		platform: fields.applicationPlatform,
		type: fields.applicationType,
		version: fields.applicationVersion,
	}));
};

router.get('login', async (_path: SubPath, ctx: AppContext, fields: LoginInputFields = {}, options: LoginViewContentOptions) => {
	const viewContentOptions = {
		showMfaCodeInput: !!options?.showMfaCodeInput,
		showRecoveryCodeInput: !!ctx.query?.showRecoveryCodeInput,
	};
	fields.applicationAuthId = getApplicationAuthId(ctx.query, fields);
	fields.applicationPlatform = fields.applicationPlatform || ctx.query.platform as string;
	fields.applicationType = fields.applicationType || ctx.query.type as string;
	fields.applicationVersion = fields.applicationVersion || ctx.query.version as string;

	if (ctx.joplin.owner) {
		return redirect(ctx, getRedirectUrl(ctx.joplin.owner.is_admin, fields.applicationAuthId, {
			platform: fields.applicationPlatform,
			type: fields.applicationType,
			version: fields.applicationVersion,
		}));
	}

	return makeView(null, fields, viewContentOptions);
});

router.post('login', async (_path: SubPath, _ctx: AppContext) => {
	if (!config().LOCAL_AUTH_ENABLED) {
		return await generateRedirectHtml('web-login');
	}

	return makeView();
});

// Log in using external authentication.
router.get('login/:id', async (path: SubPath, ctx: AppContext) => {
	if (!config().saml.enabled) throw new ErrorForbidden('SAML not enabled');

	if (config().saml.enabled && path.id === 'sso-saml') { // Server page, SAML
		return await generateRedirectHtml('web-login');
	} else if (config().saml.enabled && path.id === 'sso-saml-app') { // Client, SAML
		return await generateRedirectHtml('app-login');
	} else if (ctx.joplin.owner) { // Already logged-in
		return redirect(ctx, homeUrl());
	} else {
		return makeView();
	}
});

router.post('login', async (path: SubPath, ctx: AppContext) => {
	checkNotCrossSiteRequest(ctx);
	await limiterLoginBruteForce(userIp(ctx));

	const body = await formParse(ctx.req);

	try {
		const session = await ctx.joplin.models.session().authenticate(
			body.fields.email, body.fields.password, ctx.joplin.services, body.fields.mfaCode, body.fields.recoveryCode,
		);
		return await finishLogin(ctx, session, body.fields);
	} catch (error) {
		// Only raised once the password has been checked, so that the form does not reveal which accounts have MFA
		if (error.code === ErrorCode.MfaCodeRequired) {
			return internalRedirect(path, ctx, router, 'login', body.fields, { showMfaCodeInput: true });
		}

		// A blocked account can still be logged in to with its password and an MFA code. The field is shown for any
		// blocked account, since showing it only for those with MFA would tell which ones have it.
		const isBlocked = error instanceof ErrorTooManyRequests;

		return makeView(
			error,
			{
				email: body.fields.email,
				password: body.fields.password,
				applicationAuthId: body.fields.applicationAuthId,
				applicationPlatform: body.fields.applicationPlatform,
				applicationType: body.fields.applicationType,
				applicationVersion: body.fields.applicationVersion,
			},
			{ showMfaCodeInput: Boolean(body.fields.mfaCode) || (isBlocked && !body.fields.recoveryCode), showRecoveryCodeInput: Boolean(body.fields.recoveryCode) },
		);
	}
});

router.post('login/passkey_options', async (_path: SubPath, ctx: AppContext) => {
	checkNotCrossSiteRequest(ctx);

	try {
		await limiterPasskeyLoginOptions(userIp(ctx));
		const { options, challengeId } = await ctx.joplin.models.passkey().startLogin();
		cookieSet(ctx, 'passkeyChallengeId', challengeId);
		return { options };
	} catch (error) {
		if (isUnexpectedError(error)) throw error;
		return { error: error.message };
	}
});

// The address shown after a failed passkey login, which may then be opened again
router.get('login/passkey', async (_path: SubPath, ctx: AppContext) => {
	return redirect(ctx, loginUrl());
});

router.post('login/passkey', async (_path: SubPath, ctx: AppContext) => {
	checkNotCrossSiteRequest(ctx);
	await limiterLoginBruteForce(userIp(ctx));

	const { fields } = await formParse(ctx.req);

	try {
		const session = await ctx.joplin.models.passkey().login(cookieGet(ctx, 'passkeyChallengeId'), fields.passkeyResponse);
		cookieDelete(ctx, 'passkeyChallengeId');
		return await finishLogin(ctx, session, fields);
	} catch (error) {
		if (isUnexpectedError(error)) throw error;
		return makeView(error, {
			applicationAuthId: fields.applicationAuthId,
			applicationPlatform: fields.applicationPlatform,
			applicationType: fields.applicationType,
			applicationVersion: fields.applicationVersion,
		});
	}
});

export default router;
