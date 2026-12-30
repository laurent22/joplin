import Setting from '../../models/Setting';
import shim, { MessageBoxType } from '../../shim';
import { _, _n } from '../../locale';
import { substrWithEllipsis } from '../../string-utils';
import PluginService, { defaultPluginSetting, PluginSettings } from './PluginService';
import { PluginManifest } from './utils/types';
import { PluginSecurityIssues, PluginSecurityIssueStates, PluginSecurityNotice, repoManifestSecurityIssues, securityIssuesForVersion } from './utils/securityIssues';

export interface InstalledPluginInfo {
	id: string;
	version: string;
	enabled: boolean;
}

interface Resolution {
	states: PluginSecurityIssueStates;
	// Plugins to turn off, with the issues the user hasn't been told about yet
	disable: { id: string; issueUrls: string[] }[];
	enable: string[];
}

export const resolveSecurityIssues = (plugins: InstalledPluginInfo[], issues: PluginSecurityIssues, states: PluginSecurityIssueStates) => {
	// States of plugins that aren't loaded yet are kept, so that their issues aren't reported again
	const output: Resolution = { states: { ...states }, disable: [], enable: [] };

	for (const plugin of plugins) {
		const state = states[plugin.id];
		const urls = securityIssuesForVersion(issues[plugin.id], plugin.version).map(issue => issue.url);
		delete output.states[plugin.id];

		if (!urls.length) {
			if (state?.disabledByJoplin && !plugin.enabled) output.enable.push(plugin.id);
			continue;
		}

		const notifiedIssueUrls = (state?.notifiedIssueUrls ?? []).filter(url => urls.includes(url));
		const newUrls = urls.filter(url => !notifiedIssueUrls.includes(url));
		let disabledByJoplin = !!state?.disabledByJoplin && !plugin.enabled;
		if (newUrls.length && plugin.enabled) {
			output.disable.push({ id: plugin.id, issueUrls: newUrls });
			disabledByJoplin = true;
		}
		output.states[plugin.id] = { notifiedIssueUrls: [...notifiedIssueUrls, ...newUrls], disabledByJoplin };
	}

	return output;
};

const setPluginsEnabled = (settings: PluginSettings, pluginIds: string[], enabled: boolean) => {
	for (const id of pluginIds) settings[id] = { ...defaultPluginSetting(), ...settings[id], enabled };
};

const openIssues = (urls: string[]) => {
	for (const url of urls) void shim.openUrl(url);
};

const updateNotice = (update: (notice: PluginSecurityNotice)=> void) => {
	const current: PluginSecurityNotice = Setting.value('plugins.securityNotice') ?? {};
	const notice = { ...current };
	update(notice);
	if (JSON.stringify(notice) !== JSON.stringify(current)) Setting.setValue('plugins.securityNotice', notice);
};

// Turns off the plugins that have a new security issue, and back on those that Joplin turned off and whose issues have
// been lifted. The banner lists the plugins that Joplin turned off.
export const checkPluginSecurityIssues = () => {
	const service = PluginService.instance();
	const settings = service.unserializePluginSettings(Setting.value('plugins.states'));
	const plugins = service.pluginIds
		.map(id => service.pluginById(id))
		// Dev-mode plugins are skipped so that authors can test a fix under the same version. Blocked ones are already off.
		.filter(plugin => !plugin.devMode && !plugin.builtIn && !service.isBlocked(plugin.manifest))
		.map(plugin => ({ id: plugin.id, version: plugin.manifest.version, enabled: (settings[plugin.id] ?? defaultPluginSetting()).enabled }));

	const currentStates = Setting.value('plugins.securityIssueStates') ?? {};
	const result = resolveSecurityIssues(plugins, Setting.value('plugins.securityIssues') ?? {}, currentStates);

	if (result.disable.length || result.enable.length) {
		setPluginsEnabled(settings, result.disable.map(({ id }) => id), false);
		setPluginsEnabled(settings, result.enable, true);
		Setting.setValue('plugins.states', service.serializePluginSettings(settings));
	}
	if (JSON.stringify(result.states) !== JSON.stringify(currentStates)) Setting.setValue('plugins.securityIssueStates', result.states);

	updateNotice(notice => {
		for (const { id, issueUrls } of result.disable) notice[id] = { name: service.pluginById(id).manifest.name, issueUrls };
		for (const id of result.enable) delete notice[id];
	});
};

// Once the user has turned a plugin on or off, it's their choice, so Joplin doesn't turn it back on later
export const onPluginToggledByUser = (pluginId: string) => {
	updateNotice(notice => { delete notice[pluginId]; });
	const states: PluginSecurityIssueStates = Setting.value('plugins.securityIssueStates') ?? {};
	if (!states[pluginId]?.disabledByJoplin) return;
	Setting.setValue('plugins.securityIssueStates', { ...states, [pluginId]: { ...states[pluginId], disabledByJoplin: false } });
};

// On desktop, a plugin turned off by Joplin keeps running until restart, since its content scripts can't be unloaded
export const pluginSecurityNoticeMessage = (notice: PluginSecurityNotice, pendingRestart: boolean) => {
	// Names come from the plugin's manifest, so they're quoted and shortened to keep them from reading as part of the message
	const names = Object.values(notice).map(plugin => `"${substrWithEllipsis(plugin.name, 0, 50)}"`);
	if (pendingRestart) {
		return _n(
			'%s will be turned off when Joplin restarts, because of a known security issue.',
			'These plugins will be turned off when Joplin restarts, because of known security issues: %s.',
			names.length,
			names.join(', '),
		);
	}
	return _n(
		'%s has been turned off because of a known security issue. You can turn it back on in the plugin settings.',
		'These plugins have been turned off because of known security issues: %s. You can turn them back on in the plugin settings.',
		names.length,
		names.join(', '),
	);
};

export const openPluginSecurityNoticeIssues = (notice: PluginSecurityNotice) => {
	openIssues(Object.values(notice).flatMap(plugin => plugin.issueUrls));
};

export const dismissPluginSecurityNotice = () => {
	Setting.setValue('plugins.securityNotice', {});
};

// Works for both installed plugins and plugins from the repository
export const pluginSecurityIssues = (manifest: PluginManifest) => {
	const cached: PluginSecurityIssues = Setting.value('plugins.securityIssues') ?? {};
	const issues = [...securityIssuesForVersion(cached[manifest.id], manifest.version), ...repoManifestSecurityIssues(manifest)];
	return issues.filter((issue, index) => issues.findIndex(other => other.url === issue.url) === index);
};

// Re-shows the dialog after "Details" so that the user can still choose an action
const showDialogWithDetails = async (message: string, buttons: string[], issueUrls: string[], cancelId: number) => {
	const detailsId = buttons.length;
	while (true) {
		const response = await shim.showMessageBox(message, { type: MessageBoxType.Info, buttons: [...buttons, _('Details')], cancelId });
		if (response !== detailsId) return response;
		openIssues(issueUrls);
	}
};

// Returns true if the plugin has no known security issue, or if the user accepts the risk
export const confirmEnablePlugin = async (manifest: PluginManifest) => {
	const issues = pluginSecurityIssues(manifest);
	if (!issues.length) return true;

	const message = [
		_('Enable this plugin anyway?'),
		_('This version has a known security issue.'),
	].join('\n\n');
	const response = await showDialogWithDetails(message, [_('Enable anyway'), _('Cancel')], issues.map(issue => issue.url), 1);
	return response === 0;
};

export const showPluginSecurityIssues = async (manifest: PluginManifest) => {
	const issues = pluginSecurityIssues(manifest);
	await showDialogWithDetails(_('This version has a known security issue.'), [_('OK')], issues.map(issue => issue.url), 0);
};
