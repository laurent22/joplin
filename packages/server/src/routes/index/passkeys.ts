import { SubPath, internalRedirect, redirect } from '../../utils/routeUtils';
import Router from '../../utils/Router';
import { RouteType } from '../../utils/types';
import { AppContext } from '../../utils/types';
import { bodyFields } from '../../utils/requestUtils';
import { ErrorForbidden, isUnexpectedError } from '../../utils/errors';
import defaultView from '../../utils/defaultView';
import { createCsrfTag, createCsrfTokenFromContext } from '../../utils/csrf';
import { cookieDelete, cookieGet, cookieSet } from '../../utils/cookies';
import { formatDate, formatDateTime } from '../../utils/time';
import { passkeyRenameUrl, passkeysUrl } from '../../utils/urlUtils';
import { canUserHavePasskeys } from '../../utils/passkeys';

const router = new Router(RouteType.Web);

interface RegistrationOptionsFormData {
	password?: string;
}

interface RegistrationFormData {
	passkeyResponse?: string;
}

interface RenameFormData {
	id?: string;
	passkey_name?: string;
}

interface DeleteFormData {
	id?: string;
	password?: string;
}

router.get('passkeys', async (_path: SubPath, ctx: AppContext, error: Error = null) => {
	const owner = ctx.joplin.owner;
	if (!canUserHavePasskeys(owner)) throw new ErrorForbidden('Passkeys are not available for this account');

	const passkeys = await ctx.joplin.models.passkey().allByUserId(owner.id);

	const view = defaultView('passkeys', 'Passkeys');
	view.content = {
		error,
		csrfTag: await createCsrfTag(ctx),
		postUrl: passkeysUrl(),
		hasPasskeys: !!passkeys.length,
		passkeys: passkeys.map(passkey => ({
			id: passkey.id,
			name: passkey.name,
			renameUrl: passkeyRenameUrl(passkey.id),
			createdTime: formatDate(passkey.created_time),
			lastUsedTime: passkey.last_used_time ? formatDateTime(passkey.last_used_time) : 'Never',
		})),
	};
	view.jsFiles.push('simplewebauthn', 'passkeys');
	return view;
});

router.post('passkeys/registration_options', async (_path: SubPath, ctx: AppContext) => {
	const owner = ctx.joplin.owner;
	const fields = await bodyFields<RegistrationOptionsFormData>(ctx.req);

	// The token sent with this request has been used, and the page needs another one for its next request
	const csrfToken = await createCsrfTokenFromContext(ctx);

	try {
		await ctx.joplin.models.user().checkCurrentPassword(owner.id, fields.password, ctx.joplin.services);
		const { options, challengeId } = await ctx.joplin.models.passkey().startRegistration(owner);
		cookieSet(ctx, 'passkeyChallengeId', challengeId);
		return { options, csrfToken };
	} catch (error) {
		if (isUnexpectedError(error)) throw error;
		return { error: error.message, csrfToken };
	}
});

router.post('passkeys', async (path: SubPath, ctx: AppContext) => {
	const fields = await bodyFields<RegistrationFormData>(ctx.req);

	try {
		await ctx.joplin.models.passkey().finishRegistration(ctx.joplin.owner.id, cookieGet(ctx, 'passkeyChallengeId'), fields.passkeyResponse);
		cookieDelete(ctx, 'passkeyChallengeId');
	} catch (error) {
		if (isUnexpectedError(error)) throw error;
		return internalRedirect(path, ctx, router, 'passkeys', error);
	}

	return redirect(ctx, passkeysUrl());
});

router.get('passkeys/rename', async (_path: SubPath, ctx: AppContext) => {
	const owner = ctx.joplin.owner;
	if (!canUserHavePasskeys(owner)) throw new ErrorForbidden('Passkeys are not available for this account');

	const passkey = (await ctx.joplin.models.passkey().allByUserId(owner.id)).find(p => p.id === ctx.query.id);
	// Also the case when opening again the address shown after an error
	if (!passkey) return redirect(ctx, passkeysUrl());

	const view = defaultView('passkey_rename', 'Rename passkey');
	view.content = {
		csrfTag: await createCsrfTag(ctx),
		postUrl: `${passkeysUrl()}/rename`,
		passkeysUrl: passkeysUrl(),
		passkey: { id: passkey.id, name: passkey.name },
	};
	return view;
});

router.post('passkeys/rename', async (path: SubPath, ctx: AppContext) => {
	const fields = await bodyFields<RenameFormData>(ctx.req);

	try {
		await ctx.joplin.models.passkey().rename(ctx.joplin.owner.id, fields.id || '', fields.passkey_name);
	} catch (error) {
		if (isUnexpectedError(error)) throw error;
		return internalRedirect(path, ctx, router, 'passkeys', error);
	}

	return redirect(ctx, passkeysUrl());
});

// The address shown after an error, which may then be opened again
router.get('passkeys/delete', async (_path: SubPath, ctx: AppContext) => {
	return redirect(ctx, passkeysUrl());
});

router.post('passkeys/delete', async (path: SubPath, ctx: AppContext) => {
	const owner = ctx.joplin.owner;
	const fields = await bodyFields<DeleteFormData>(ctx.req);

	try {
		await ctx.joplin.models.user().checkCurrentPassword(owner.id, fields.password, ctx.joplin.services);
		await ctx.joplin.models.passkey().deleteForUser(owner.id, fields.id || '');
	} catch (error) {
		if (isUnexpectedError(error)) throw error;
		return internalRedirect(path, ctx, router, 'passkeys', error);
	}

	return redirect(ctx, passkeysUrl());
});

export default router;
