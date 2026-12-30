import Setting, { AppType } from '../../../models/Setting';
import { mockFetch, setupDatabaseAndSynchronizer, switchClient, withWarningSilenced } from '../../../testing/test-utils';
import { checkSyncConfig, ConfigScreenState, defaultScreenState, settingsSections, SettingsMap } from './config-shared';
import { reg } from '../../../registry';
import NavService from '../../../services/NavService';

const newServerUrl = 'http://new.example.com';

const makeConfigScreen = (unsavedSettings: SettingsMap) => {
	const screen = {
		state: {
			...defaultScreenState,
			settings: { ...Setting.toPlainObject(), ...unsavedSettings },
			changedSettingKeys: Object.keys(unsavedSettings),
		},
		setState: (update: Partial<ConfigScreenState>) => {
			screen.state = { ...screen.state, ...update };
		},
		settingToComponent: (): null => null,
		sectionToComponent: (): null => null,
		setSettingValue: () => {},
	};
	return screen;
};

const mockJoplinServer = (acceptsCredentials: boolean) => {
	return mockFetch(request => {
		if (!acceptsCredentials) return new Response('{ "error": "Forbidden" }', { status: 403 });
		if (request.url.endsWith('/api/sessions')) return new Response('{ "id": "session", "user_id": "user" }');
		return new Response('{ "version": 3 }');
	});
};

describe('config-shared', () => {
	beforeEach(async () => {
		await setupDatabaseAndSynchronizer(1);
		await switchClient(1);
		reg.resetSyncTarget(9); // Joplin Server
	});

	afterEach(() => {
		jest.restoreAllMocks();
	});

	test.each([
		[AppType.Desktop, false],
		[AppType.Mobile, false],
		[AppType.Desktop, true],
		[AppType.Mobile, true],
	])('should only show the note lock section when the feature flag is on (%s, flag on: %s)', (device, flag) => {
		Setting.setValue('featureFlag.noteLock', flag);
		const sections = settingsSections({ device, settings: Setting.toPlainObject() });
		expect(sections.some(section => section.name === 'noteLock')).toBe(flag);
	});

	test.each([
		{ label: 'an email and password', auth: { 'sync.9.username': 'test@example.com', 'sync.9.password': 'test' }, acceptsCredentials: true },
		{ label: 'an incorrect password', auth: { 'sync.9.username': 'test@example.com', 'sync.9.password': 'wrong' }, acceptsCredentials: false },
		{ label: 'password authentication and no email', auth: { 'sync.9.preferPasswordAuth': true }, acceptsCredentials: false },
	])('should only save Joplin Server settings after a successful check with $label', async ({ auth, acceptsCredentials }) => {
		const goToScreen = jest.spyOn(NavService, 'go').mockResolvedValue(undefined);
		Setting.setValue('sync.9.path', 'http://old.example.com');
		const screen = makeConfigScreen({ 'sync.target': 9, 'sync.9.path': newServerUrl, ...auth });

		const { reset } = mockJoplinServer(acceptsCredentials);
		try {
			await withWarningSilenced(/JoplinServerApi: |Forbidden/, async () => {
				expect(await checkSyncConfig(screen, screen.state.settings)).toMatchObject({ ok: acceptsCredentials });
			});
		} finally {
			reset();
		}

		expect(Setting.value('sync.9.path')).toBe(acceptsCredentials ? newServerUrl : 'http://old.example.com');
		expect(goToScreen).not.toHaveBeenCalled();
	});

	test('should save settings and open the login screen when Joplin Server uses web login', async () => {
		const goToScreen = jest.spyOn(NavService, 'go').mockResolvedValue(undefined);
		const screen = makeConfigScreen({ 'sync.target': 9, 'sync.9.path': newServerUrl });

		const { reset } = mockJoplinServer(false);
		try {
			expect(await checkSyncConfig(screen, screen.state.settings)).toMatchObject({ ok: false });
		} finally {
			reset();
		}

		expect(Setting.value('sync.9.path')).toBe(newServerUrl);
		expect(goToScreen).toHaveBeenCalledWith('JoplinServerLogin');
	});
});
