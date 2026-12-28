import { isIP } from 'net';
import config, { isUsingExternalAuth } from '../config';
import { User } from '../services/database/types';

export interface PasskeyRelyingParty {
	id: string;
	origin: string;
}

// cSpell:disable
// From https://github.com/passkeydeveloper/passkey-authenticator-aaguids
const providerNames: Record<string, string> = {
	'fbfc3007-154e-4ecc-8c0b-6e020557d7bd': 'Apple Passwords',
	'dd4ec289-e01d-41c9-bb89-70fa845d4bf2': 'iCloud Keychain',
	'ea9b8d66-4d01-1d21-3ce4-b6b48cb575d4': 'Google Password Manager',
	'adce0002-35bc-c60a-648b-0b25f1f05503': 'Chrome on Mac',
	'771b48fd-d3d4-4f74-9232-fc157ab0507a': 'Edge on Mac',
	'08987058-cadc-4b81-b6e1-30de50dcbe96': 'Windows Hello',
	'9ddd1817-af5a-4672-a2b9-3e3dd95000a9': 'Windows Hello',
	'6028b017-b1d4-4c02-b4b3-afcdafc96bb2': 'Windows Hello',
	'd3452668-01fd-4c12-926c-83a4204853aa': 'Microsoft Password Manager',
	'53414d53-554e-4700-0000-000000000000': 'Samsung Pass',
	'bada5566-a7aa-401f-bd96-45619a55120d': '1Password',
	'd548826e-79b4-db40-a3d8-11116f7e8349': 'Bitwarden',
	'531126d6-e717-415c-9320-3d9aa6981239': 'Dashlane',
	'f3809540-7f14-49c1-a8b3-8f813b225541': 'Enpass',
	'fdb141b2-5d84-443e-8a35-4698c205a502': 'KeePassXC',
	'eaecdef2-1c31-5634-8639-f1cbd9c00a08': 'KeePassDX',
	'0ea242b4-43c4-4a1b-8b17-dd6d0b6baec6': 'Keeper',
	'b78a0a55-6ef8-d246-a042-ba0f6d55050c': 'LastPass',
	'b84e4048-15dc-4dd0-8640-f4f60813c8af': 'NordPass',
	'50726f74-6f6e-5061-7373-50726f746f6e': 'Proton Pass',
};
// cSpell:enable

// The ID tells which kind of password manager or device created the passkey. It can be all zeros if it doesn't want to tell.
export const defaultPasskeyName = (aaguid: string, existingNames: string[]) => {
	const baseName = providerNames[aaguid] || 'Passkey';
	let name = baseName;
	for (let i = 2; existingNames.includes(name); i++) name = `${baseName} ${i}`;
	return name;
};

// Browsers only accept passkeys on a secure origin, and tie them to a domain name, which cannot be an IP address
export const passkeyRelyingParty = (baseUrl: string): PasskeyRelyingParty | null => {
	const { protocol, hostname, origin } = new URL(baseUrl);
	if (protocol !== 'https:' && hostname !== 'localhost') return null;
	if (isIP(hostname.replace(/^\[|\]$/g, ''))) return null;
	return { id: hostname, origin };
};

export const arePasskeysAvailable = () => {
	return !!config().PASSKEYS_ENABLED && !!config().LOCAL_AUTH_ENABLED && !!passkeyRelyingParty(config().baseUrl);
};

// A passkey would let the user keep logging in after having been removed from the directory
export const canUserHavePasskeys = (user: User) => {
	return arePasskeysAvailable() && !(user.is_external && isUsingExternalAuth(config()));
};
