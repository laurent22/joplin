export enum PluginPermission {
	Model = 'model',
}

// A known security issue in some versions of a plugin. Unlike blocked versions, the app turns the plugin off once
// and the user can turn it back on. "versions" uses the same syntax as blocked versions and "url" links to the issue.
export interface PluginSecurityIssue {
	versions: string[];
	url: string;
}

export interface Image {
	src: string;
	label: string;
}

export interface Icons {
	16?: string;
	32?: string;
	48?: string;
	128?: string;
}

export interface PluginManifest {
	manifest_version: number;
	id: string;
	name: string;
	version: string;
	app_min_version: string;
	app_min_version_mobile?: string;
	platforms?: string[];
	author?: string;
	description?: string;
	homepage_url?: string;
	repository_url?: string;
	keywords?: string[];
	categories?: string[];
	screenshots?: Image[];
	permissions?: PluginPermission[];
	icons?: Icons;
	promo_tile?: Image;

	// Private keys
	_package_hash?: string;
	_publish_hash?: string;
	_publish_commit?: string;
	_npm_package_name?: string;
	_obsolete?: boolean;
	_recommended?: boolean;
	_blocked_versions?: string[];
	_security_issues?: PluginSecurityIssue[];
}
