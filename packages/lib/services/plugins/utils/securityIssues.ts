import { isValidBlockedVersionEntry, isVersionBlocked } from './blockedVersions';
import { PluginManifest, PluginSecurityIssue } from './types';

// Maps a plugin ID to its security issues
export type PluginSecurityIssues = Record<string, PluginSecurityIssue[]>;

export interface PluginSecurityIssueState {
	// Issues the user has already been told about. Only a new issue turns the plugin off again.
	notifiedIssueUrls: string[];
	// Lets the app turn the plugin back on once its issues are lifted, unless the user changed it since
	disabledByJoplin: boolean;
}

export type PluginSecurityIssueStates = Record<string, PluginSecurityIssueState>;

// Plugins that Joplin turned off and that the banner tells the user about, by plugin ID
export type PluginSecurityNotice = Record<string, { name: string; issueUrls: string[] }>;

export const isValidSecurityIssue = (issue: unknown): issue is PluginSecurityIssue => {
	if (!issue || typeof issue !== 'object') return false;
	const { versions, url } = issue as Record<string, unknown>;
	if (!Array.isArray(versions) || !versions.length || !versions.every(isValidBlockedVersionEntry)) return false;
	return typeof url === 'string' && url.startsWith('https://');
};

export const securityIssuesForVersion = (issues: PluginSecurityIssue[] | undefined, version: string) => {
	if (!Array.isArray(issues)) return [];
	return issues.filter(issue => isVersionBlocked(issue.versions, version));
};

const validSecurityIssues = (manifest: PluginManifest) => {
	return Array.isArray(manifest._security_issues) ? manifest._security_issues.filter(isValidSecurityIssue) : [];
};

export const repoManifestSecurityIssues = (manifest: PluginManifest) => {
	return securityIssuesForVersion(validSecurityIssues(manifest), manifest.version);
};

export const securityIssuesFromManifests = (manifests: PluginManifest[]) => {
	const output: PluginSecurityIssues = {};
	for (const manifest of manifests) {
		const issues = validSecurityIssues(manifest);
		if (issues.length) output[manifest.id] = issues;
	}
	return output;
};

// A mirror may serve a stale copy of the manifests, so it can add issues but never remove them. It can change the
// versions of an issue, so that closing the range once a fix is published also reaches users who can only use a mirror.
export const mergeSecurityIssues = (current: PluginSecurityIssues, fetched: PluginSecurityIssues) => {
	const output = { ...current };
	for (const [pluginId, issues] of Object.entries(fetched)) {
		const kept = (output[pluginId] ?? []).filter(existing => !issues.some(issue => issue.url === existing.url));
		output[pluginId] = [...kept, ...issues];
	}
	return output;
};
