import { URL } from 'url';
import { isIP } from 'net';
import config from '../config';
import { Uuid } from '../services/database/types';
import { isHttpOrHttpsUrl } from '@joplin/utils/url';
import { ReportType } from '../services/reports/types';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- Callers pass heterogeneous shapes (Koa ParsedUrlQuery with `string | string[]`, table pagination with numbers, and plain string records); a tighter type forces fixes at every call site
export function setQueryParameters(url: string, query: any): string {
	if (!query) return url;

	const u = new URL(url);

	for (const k of Object.keys(query)) {
		u.searchParams.set(k, query[k]);
	}

	return u.toString();
}

export function stripOffQueryParameters(url: string): string {
	const s = url.split('?');
	if (s.length <= 1) return url;

	s.pop();
	return s.join('?');
}

// Does not escape HTML characters.
export const sanitizeUserUrl = (url: string) => {
	if (!isHttpOrHttpsUrl(url)) {
		return '#';
	}
	return url;
};

export function resetPasswordUrl(token: string): string {
	return `${config().baseUrl}/password/reset${token ? `?token=${token}` : ''}`;
}

export function forgotPasswordUrl(): string {
	return `${config().baseUrl}/password/forgot`;
}

export function profileUrl(): string {
	return `${config().baseUrl}/users/me`;
}

export function helpUrl(): string {
	return `${config().baseUrl}/help`;
}

export function confirmUrl(userId: Uuid, validationToken: string, autoConfirmEmail = true): string {
	return `${config().baseUrl}/users/${userId}/confirm?token=${validationToken}${autoConfirmEmail ? '' : '&confirm_email=0'}`;
}

export function stripePortalUrl(): string {
	return `${config().baseUrl}/stripe/portal`;
}

export function homeUrl(): string {
	return `${config().baseUrl}/home`;
}

export function itemsUrl(): string {
	return `${config().baseUrl}/items`;
}

export function changesUrl(): string {
	return `${config().baseUrl}/changes`;
}

export interface ApplicationClientDetails {
	platform?: string;
	type?: string;
	version?: string;
}

const addApplicationClientDetails = (searchParams: URLSearchParams, client?: ApplicationClientDetails) => {
	if (!client) return;
	if (client.platform) searchParams.append('platform', client.platform);
	if (client.type) searchParams.append('type', client.type);
	if (client.version) searchParams.append('version', client.version);
};

export function loginUrl(applicationAuthId?: string, client?: ApplicationClientDetails): string {
	const url = `${config().baseUrl}/login`;
	if (!applicationAuthId) return url;
	const searchParams = new URLSearchParams({ application_auth_id: applicationAuthId });
	addApplicationClientDetails(searchParams, client);
	return `${url}?${searchParams.toString()}`;
}

export function adminUserDeletionsUrl(): string {
	return `${config().adminBaseUrl}/user_deletions`;
}

export function userUrl(userId: Uuid): string {
	return `${config().baseUrl}/users/${userId}`;
}

export function adminDashboardUrl(): string {
	return `${config().adminBaseUrl}/dashboard`;
}

export function adminUsersUrl() {
	return `${config().adminBaseUrl}/users`;
}

export function adminUserUrl(userId: string) {
	return `${config().adminBaseUrl}/users/${userId}`;
}

export function adminTasksUrl() {
	return `${config().adminBaseUrl}/tasks`;
}

export function adminEmailsUrl() {
	return `${config().adminBaseUrl}/emails`;
}

export function adminEmailUrl(id: number) {
	return `${config().adminBaseUrl}/emails/${id}`;
}

export function mfaUrl(userId: Uuid) {
	return `${config().baseUrl}/mfa/${userId}`;
}

export function passkeysUrl() {
	return `${config().baseUrl}/passkeys`;
}

export function passkeyRenameUrl(passkeyId: Uuid) {
	return `${passkeysUrl()}/rename?id=${encodeURIComponent(passkeyId)}`;
}

export function applicationsConfirmUrl(applicationAuthId: string, client?: ApplicationClientDetails) {
	const url = `${config().baseUrl}/applications/${applicationAuthId}/confirm`;
	const searchParams = new URLSearchParams();
	addApplicationClientDetails(searchParams, client);
	const query = searchParams.toString();
	return query ? `${url}?${query}` : url;
}

export function recoveryCodesUrl() {
	return `${config().baseUrl}/recovery_codes`;
}

export function recoveryCodesAuthUrl(isPassword?: boolean, isMfaCode?: boolean) {
	const url = `${config().baseUrl}/recovery_codes/auth`;
	if (isMfaCode) return `${url}?show_mfa_code=1`;
	if (isPassword) return `${url}?show_password=1`;
	return url;
}

export function applicationsUrl() {
	return `${config().baseUrl}/applications`;
}

export function applicationDeleteUrl(id: string) {
	return `${config().baseUrl}/applications/${id}/delete`;
}

export function adminReportUrl(type: ReportType) {
	return `${config().adminBaseUrl}/reports/${type}`;
}

// Browsers send a site's cookies to requests from its sibling subdomains, so published notes are only isolated from the
// rest of the server when they are served from another registrable domain. Without a public suffix list, the last two
// labels of the host stand in for it, which errs on the side of reporting domains such as example.co.uk as the same site.
export const isSameSite = (url1: string, url2: string) => {
	const site = (url: string) => {
		const host = new URL(url).hostname;
		if (isIP(host) || !host.includes('.')) return host;
		return host.split('.').slice(-2).join('.');
	};
	return site(url1) === site(url2);
};
