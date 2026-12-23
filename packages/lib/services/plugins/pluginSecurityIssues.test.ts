import { InstalledPluginInfo, resolveSecurityIssues } from './pluginSecurityIssues';
import { PluginSecurityIssues, PluginSecurityIssueStates } from './utils/securityIssues';

const issueUrl = 'https://github.com/example/plugin/issues/1';
const otherIssueUrl = 'https://github.com/example/plugin/issues/2';
const issues: PluginSecurityIssues = { 'org.example.plugin': [{ versions: ['1.0.0'], url: issueUrl }] };

const plugin = (props: Partial<InstalledPluginInfo> = {}): InstalledPluginInfo => ({ id: 'org.example.plugin', version: '1.0.0', enabled: true, ...props });

describe('pluginSecurityIssues', () => {

	test.each<[string, InstalledPluginInfo, PluginSecurityIssues, PluginSecurityIssueStates, string[], string[], PluginSecurityIssueStates]>([
		[
			'turns off an enabled plugin with a new issue',
			plugin(), issues, {},
			['org.example.plugin'], [], { 'org.example.plugin': { notifiedIssueUrls: [issueUrl], disabledByJoplin: true } },
		],
		[
			'leaves a plugin the user turned back on',
			plugin(), issues, { 'org.example.plugin': { notifiedIssueUrls: [issueUrl], disabledByJoplin: true } },
			[], [], { 'org.example.plugin': { notifiedIssueUrls: [issueUrl], disabledByJoplin: false } },
		],
		[
			'turns it off again for a new issue',
			plugin(), { 'org.example.plugin': [...issues['org.example.plugin'], { versions: ['*'], url: otherIssueUrl }] },
			{ 'org.example.plugin': { notifiedIssueUrls: [issueUrl], disabledByJoplin: false } },
			['org.example.plugin'], [], { 'org.example.plugin': { notifiedIssueUrls: [issueUrl, otherIssueUrl], disabledByJoplin: true } },
		],
		[
			'doesn\'t claim a plugin the user had already turned off',
			plugin({ enabled: false }), issues, {},
			[], [], { 'org.example.plugin': { notifiedIssueUrls: [issueUrl], disabledByJoplin: false } },
		],
		[
			'turns a plugin back on once its issue is lifted',
			plugin({ enabled: false }), {}, { 'org.example.plugin': { notifiedIssueUrls: [issueUrl], disabledByJoplin: true } },
			[], ['org.example.plugin'], {},
		],
		[
			'turns a plugin back on once it is updated to a fixed version',
			plugin({ enabled: false, version: '1.0.1' }), issues, { 'org.example.plugin': { notifiedIssueUrls: [issueUrl], disabledByJoplin: true } },
			[], ['org.example.plugin'], {},
		],
		[
			'leaves a plugin off if the user turned it off since',
			plugin({ enabled: false }), {}, { 'org.example.plugin': { notifiedIssueUrls: [issueUrl], disabledByJoplin: false } },
			[], [], {},
		],
	])('%s', (_label, installed, securityIssues, states, expectedDisabled, expectedEnabled, expectedStates) => {
		const result = resolveSecurityIssues([installed], securityIssues, states);
		expect(result.disable.map(({ id }) => id)).toEqual(expectedDisabled);
		expect(result.enable).toEqual(expectedEnabled);
		expect(result.states).toEqual(expectedStates);
	});

	test('keeps the state of plugins that aren\'t loaded yet', () => {
		const states = { 'org.example.plugin': { notifiedIssueUrls: [issueUrl], disabledByJoplin: false } };
		expect(resolveSecurityIssues([], issues, states).states).toEqual(states);
	});
});
