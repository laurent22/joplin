import JoplinServerApi, { ExecOptions } from './JoplinServerApi';
import Setting from './models/Setting';
import { AppType } from './models/settings/types';
import shim from './shim';
import { mockFetch } from './testing/test-utils';

const makeApi = () => {
	return new JoplinServerApi({
		baseUrl: () => 'https://example.com',
		userContentBaseUrl: () => '',
		username: () => 'user',
		password: () => 'password',
		apiKey: () => '',
		session: () => ({ id: 'session-id', user_id: 'user-id' }),
	});
};

const mockRequestFunction = (name: 'fetch' | 'fetchBlob' | 'uploadBlob') => {
	const requestHeaders: Record<string, string>[] = [];
	jest.spyOn(shim, name).mockImplementation(async (_url: string, options?: { headers?: Record<string, string> }) => {
		requestHeaders.push(options.headers);
		return { ok: true, status: 200, text: async () => '{}' };
	});
	return requestHeaders;
};

describe('JoplinServerApi', () => {

	beforeEach(() => {
		jest.spyOn(shim, 'appVersion').mockReturnValue('3.5.1');
	});

	afterEach(() => {
		jest.restoreAllMocks();
		Setting.setConstant('appType', AppType.Cli);
	});

	test.each([
		['fetch', 'GET', {}],
		['fetchBlob', 'GET', { target: 'file', path: 'downloaded-file' }],
		['uploadBlob', 'PUT', { source: 'file', path: 'uploaded-file' }],
	] as const)('should send a Joplin User-Agent header with shim.%s', async (requestFunctionName, method, options) => {
		jest.spyOn(shim, 'platformName').mockReturnValue('linux');
		const requestHeaders = mockRequestFunction(requestFunctionName);

		await makeApi().exec(method, 'api/items/root:/test.md:/content', null, null, null, options as ExecOptions);

		expect(requestHeaders.length).toBe(1);
		expect(requestHeaders[0]['User-Agent']).toBe('Joplin/3.5.1 (CLI; Linux)');
	});

	test.each([
		['Joplin/3.5.1 (Desktop; macOS)', AppType.Desktop, 'darwin'],
		['Joplin/3.5.1 (Mobile; Android)', AppType.Mobile, 'android'],
	] as const)('should identify the app as %s', async (expectedUserAgent, appType, platformName) => {
		Setting.setConstant('appType', appType);
		jest.spyOn(shim, 'platformName').mockReturnValue(platformName);
		const requestHeaders = mockRequestFunction('fetch');

		await makeApi().exec('GET', 'api/items');

		expect(requestHeaders[0]['User-Agent']).toBe(expectedUserAgent);
	});

	test.each([
		{ label: 'base URL', change: { baseUrl: 'https://b.example.com' }, expectedHost: 'b.example.com', expectedSession: 'session-user-a-b.example.com' },
		{ label: 'username', change: { username: 'user-b' }, expectedHost: 'a.example.com', expectedSession: 'session-user-b-a.example.com' },
	])('should create a new session after the $label changes', async ({ change, expectedHost, expectedSession }) => {
		let options = { baseUrl: 'https://a.example.com', username: 'user-a' };
		const api = new JoplinServerApi({
			baseUrl: () => options.baseUrl,
			userContentBaseUrl: () => '',
			username: () => options.username,
			password: () => 'password',
			apiKey: () => '',
			session: () => null,
		});

		const requests: string[] = [];
		const { reset } = mockFetch(request => {
			const { host, pathname } = new URL(request.url);
			requests.push(`${host}${pathname} ${request.headers.get('X-API-AUTH') ?? ''}`.trim());
			return new Response(JSON.stringify({ id: `session-${options.username}-${host}`, user_id: 'user-id' }));
		});
		try {
			await api.exec('GET', 'api/items');
			await api.exec('GET', 'api/items');
			options = { ...options, ...change };
			await api.exec('GET', 'api/items');
		} finally {
			reset();
		}

		expect(requests).toEqual([
			'a.example.com/api/sessions',
			'a.example.com/api/items session-user-a-a.example.com',
			'a.example.com/api/items session-user-a-a.example.com',
			`${expectedHost}/api/sessions`,
			`${expectedHost}/api/items ${expectedSession}`,
		]);
	});

	test.each([
		{ label: 'base URL', change: { baseUrl: 'https://b.example.com' } },
		{ label: 'username', change: { username: 'user-b' } },
	])('should not send a request if the $label changes while logging in', async ({ change }) => {
		let options = { baseUrl: 'https://a.example.com', username: 'user-a' };
		const api = new JoplinServerApi({
			baseUrl: () => options.baseUrl,
			userContentBaseUrl: () => '',
			username: () => options.username,
			password: () => 'password',
			apiKey: () => '',
			session: () => null,
		});

		const requestUrls: string[] = [];
		const { reset } = mockFetch(request => {
			requestUrls.push(request.url);
			options = { ...options, ...change };
			return new Response(JSON.stringify({ id: 'session-id', user_id: 'user-id' }));
		});
		try {
			await expect(api.exec('GET', 'api/items')).rejects.toThrow('changed while logging in');
		} finally {
			reset();
		}

		expect(requestUrls).toEqual(['https://a.example.com/api/sessions']);
	});

	test('should not use the session for a previous username when logins overlap', async () => {
		let username = 'user-a';
		const api = new JoplinServerApi({
			baseUrl: () => 'https://example.com',
			userContentBaseUrl: () => '',
			username: () => username,
			password: () => 'password',
			apiKey: () => '',
			session: () => null,
		});

		let finishFirstLogin: ()=> void;
		const firstLoginDelay = new Promise<void>(resolve => { finishFirstLogin = resolve; });
		let onFirstLoginStart: ()=> void;
		const firstLoginStarted = new Promise<void>(resolve => { onFirstLoginStart = resolve; });

		jest.spyOn(shim, 'fetch').mockImplementation(async (_url, options) => {
			const { email } = JSON.parse(options.body);
			if (email === 'user-a') {
				onFirstLoginStart();
				await firstLoginDelay;
			}
			return new Response(JSON.stringify({ id: `session-${email}`, user_id: email }));
		});

		const firstLogin = api.loadSession();
		await firstLoginStarted;
		username = 'user-b';
		expect(await api.sessionId()).toBe('session-user-b');

		finishFirstLogin();
		await expect(firstLogin).rejects.toThrow('changed while logging in');
		expect(await api.sessionId()).toBe('session-user-b');
	});

});
