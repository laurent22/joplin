import JoplinError from '../JoplinError';
import Setting from '../models/Setting';
import SyncTargetRegistry from '../SyncTargetRegistry';
import { encryptionService, mockFetch, setupDatabase, switchClient, withWarningSilenced } from '../testing/test-utils';
import { checkIfLoginWasSuccessful, completePendingAuthentication, fetchLoginUrl, isTemporaryLoginError } from './joplinOAuthUtils';
import { reg } from '../registry';
import SyncTargetJoplinServer from '../SyncTargetJoplinServer';
import ShareService from './share/ShareService';
import { createStore } from 'redux';
import reducer, { defaultState } from '../reducer';
import createLocalhostServer from '../testing/createLocalhostServer';
import { ShareUserStatus } from './share/reducer';

// Mocks a server that authorizes all logins and creates a new application for each
const mockLoginServer = () => {
	let loginCount = 0;
	const requestUrls: string[] = [];
	const { reset } = mockFetch(request => {
		requestUrls.push(request.url);
		if (request.url.includes('/api/application_auth/')) {
			loginCount++;
			return new Response(JSON.stringify({ status: 'finished', id: `app-${loginCount}`, password: 'test' }));
		}
		if (request.url.endsWith('/api/sessions')) {
			return new Response(JSON.stringify({ id: `session-${loginCount}`, user_id: `user-${loginCount}` }));
		}
		if (request.url.endsWith('/api/share_users')) {
			const invitation = {
				id: `invitation-for-${request.headers.get('X-API-AUTH')}`,
				status: ShareUserStatus.Waiting,
				share: { id: 'test', user: { } },
			};
			return new Response(JSON.stringify({ items: [invitation] }));
		}
		return new Response('{ "items": [] }');
	});
	return { requestUrls, reset };
};

const logInToJoplinServer = async (apiBaseUrl: string) => {
	Setting.setValue('sync.9.path', apiBaseUrl);
	const result = await checkIfLoginWasSuccessful({ apiBaseUrl, applicationAuthId: 'test-id', syncTarget: 9 });
	expect(result).toEqual({ success: true });
};

const joplinServerSessionId = async () => {
	const fileApi = await (reg.syncTarget(9) as SyncTargetJoplinServer).fileApi();
	return fileApi.driver().api().sessionId();
};

describe('joplinOAuthUtils', () => {
	beforeEach(async () => {
		await setupDatabase(0);
		await switchClient(0);
		reg.resetSyncTarget(9); // Joplin Server
	});

	it('should refuse to complete pending authentication if the server URL has changed', async () => {
		const syncTargetId = SyncTargetRegistry.nameToId('joplinServer');
		Setting.setValue('sync.target', syncTargetId);
		Setting.setValue(`sync.${syncTargetId}.path`, 'http://localhost:1234/');
		Setting.setValue(`sync.${syncTargetId}.pendingAuthData`, {
			path: 'http://localhost:1235/',
			appId: 'some-id-here',
		});

		await withWarningSilenced(/Could not complete pending authentication:.*: Server URL changed since last/, async () => {
			await completePendingAuthentication();
		}, { requireWarning: true });

		expect(Setting.value(`sync.${syncTargetId}.pendingAuthData`)).toEqual({});
	});

	it.each([
		'joplinServer', 'joplinCloud',
	])('should complete pending authentication for a login flow that didn\'t update sync.target (target: %s)', async (target) => {
		const syncTargetId = SyncTargetRegistry.nameToId(target);
		Setting.setValue(`sync.${syncTargetId}.path`, 'http://localhost:1235/');
		Setting.setValue(`sync.${syncTargetId}.pendingAuthData`, {
			path: 'http://localhost:1235/',
			appId: 'some-id-here',
		});
		expect(Setting.value('sync.target')).not.toBe(syncTargetId);

		const { reset } = mockFetch((request) => {
			if (request.url.match(/^http:\/\/localhost:1235\/api\//)) {
				return new Response(JSON.stringify({
					status: 'finished',
					id: '123',
					password: '456',
				}), { status: 200 });
			}
			return new Response('{}', { status: 404 });
		});
		try {
			await completePendingAuthentication();
		} finally {
			reset();
		}
		expect(Setting.value('sync.target')).toBe(syncTargetId);
	});

	it.each([
		{ status: 429, temporary: true },
		{ status: 503, temporary: true },
		{ status: 400, temporary: false },
		{ status: 404, temporary: false },
		// 500 errors are used by Joplin Server for any error with an unknown code
		{ status: 500, temporary: false },
	])('should throw an error that indicates whether to keep polling (status: $status)', async ({ status, temporary }) => {
		const { reset } = mockFetch(() => new Response('Test error', { status }));
		let error;
		try {
			await checkIfLoginWasSuccessful({ apiBaseUrl: 'http://localhost:1235', applicationAuthId: 'test-id', syncTarget: 9 });
		} catch (e) {
			error = e;
		} finally {
			reset();
		}

		expect(error).toMatchObject({ code: status });
		expect(isTemporaryLoginError(error)).toBe(temporary);
	});

	it.each([
		{ label: 'a refused connection', error: new JoplinError('connect ECONNREFUSED', 'ECONNREFUSED'), temporary: true },
		{ label: 'a React Native network error', error: new TypeError('Network request failed'), temporary: true },
		{ label: 'a cancelled request', error: new DOMException('This operation was aborted', 'AbortError'), temporary: false },
	])('should only keep polling after temporary network errors ($label)', ({ error, temporary }) => {
		expect(isTemporaryLoginError(error)).toBe(temporary);
	});

	it('should stop waiting for an unresponsive server after the timeout', async () => {
		await using server = await createLocalhostServer(() => { /* Never respond */ }, { https: false });
		await expect(checkIfLoginWasSuccessful({
			apiBaseUrl: server.baseUrl, applicationAuthId: 'test-id', syncTarget: 9, timeout: 50,
		})).rejects.toThrow(/abort/i);
	});

	it('should replace the previous session when logging in again', async () => {
		const { reset } = mockLoginServer();
		try {
			await logInToJoplinServer('http://localhost:1235');
			expect(await joplinServerSessionId()).toBe('session-1');

			await logInToJoplinServer('http://localhost:1235');
			expect(await joplinServerSessionId()).toBe('session-2');
		} finally {
			reset();
		}
	});

	it.each([
		429, 503,
	])('should complete the login if the credentials are saved but creating a session fails (status: %d)', async (status) => {
		let sessionsAvailable = false;
		const { reset } = mockFetch(request => {
			if (request.url.includes('/api/application_auth/')) {
				return new Response(JSON.stringify({ status: 'finished', id: 'app-id', password: 'test' }));
			}
			if (!sessionsAvailable) return new Response('Test error', { status });
			return new Response(JSON.stringify({ id: 'session-id', user_id: 'user-id' }));
		});
		try {
			await withWarningSilenced(/JoplinServerApi: |could not create a session/, async () => {
				await logInToJoplinServer('http://localhost:1235');
			});
			expect(Setting.value('sync.9.username')).toBe('app-id');

			sessionsAvailable = true;
			expect(await joplinServerSessionId()).toBe('session-id');
		} finally {
			reset();
		}
	});

	it('should load share invitations for the new account after logging in again', async () => {
		const { reset } = mockLoginServer();
		try {
			const shareService = new ShareService();
			const testReducer = (state = defaultState, action: unknown) => reducer(state, action);
			shareService.initialize(createStore(testReducer), encryptionService());

			await logInToJoplinServer('http://localhost:1235');
			await shareService.refreshShareInvitations();
			expect(shareService.shareInvitations.map(i => i.id)).toEqual(['invitation-for-session-1']);

			await logInToJoplinServer('http://localhost:1235');
			await shareService.refreshShareInvitations();
			expect(shareService.shareInvitations.map(i => i.id)).toEqual(['invitation-for-session-2']);
		} finally {
			reset();
		}
	});

	it('should not send a session or credentials to a different server after the URL changes', async () => {
		const { requestUrls, reset } = mockLoginServer();
		try {
			await logInToJoplinServer('http://localhost:1235');
			const shareService = new ShareService();
			shareService.initialize(null, encryptionService());
			await shareService.loadTeamUsers('test-team', '');
			expect(requestUrls.some(url => url.startsWith('http://localhost:1235/api/teams/'))).toBe(true);

			Setting.setValue('sync.9.path', 'http://localhost:9999');

			expect(await reg.syncTarget(9).isAuthenticated()).toBe(false);
			await expect(shareService.loadTeamUsers('test-team', '')).rejects.toThrow('Credentials were created with a different sync URL');
			expect(requestUrls.filter(url => url.startsWith('http://localhost:9999'))).toEqual([]);
		} finally {
			reset();
		}
	});

	it.each([
		{
			label: 'should return null when the web_login_base_url route returns 404',
			onFetch: (_request: Request) => {
				return new Response('', { status: 404 });
			},
			expectedLoginUrl: null,
		},
		{
			label: 'should send a User-Agent with the request',
			onFetch: (request: Request) => {
				expect(request.headers.get('User-Agent')).toContain('Joplin');
				return new Response('', { status: 404 });
			},
			expectedLoginUrl: null,
		},
		{
			label: 'should return the normalized URI from the web_login_base_url route',
			onFetch: (request: Request) => {
				if (!request.url.endsWith('/api/web_login_base_url')) {
					throw new Error(`Unexpected request to ${request.url}`);
				}
				return new Response('{ "uri": "http://example.com/" }');
			},
			// Should normalize the URL (remove trailing slashes)
			expectedLoginUrl: 'http://example.com',
		},
	])('fetchLoginUrl $label', async ({ onFetch, expectedLoginUrl }) => {
		const syncTargetId = SyncTargetRegistry.nameToId('joplinServer');
		Setting.setValue('sync.target', syncTargetId);
		Setting.setValue(`sync.${syncTargetId}.path`, 'http://localhost:22300/');

		const { reset } = mockFetch((request) => {
			return onFetch(request);
		});
		try {
			const url = await fetchLoginUrl(syncTargetId, Setting.value(`sync.${syncTargetId}.path`));
			expect(url).toBe(expectedLoginUrl);
		} finally {
			reset();
		}
	});
});
