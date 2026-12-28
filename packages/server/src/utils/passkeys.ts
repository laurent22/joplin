import { isIP } from 'net';
import config, { isUsingExternalAuth } from '../config';
import { User } from '../services/database/types';

export interface PasskeyRelyingParty {
	id: string;
	origin: string;
}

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
