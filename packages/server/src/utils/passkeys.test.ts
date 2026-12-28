import { passkeyRelyingParty } from './passkeys';

describe('passkeys', () => {

	test.each([
		['https://example.com', { id: 'example.com', origin: 'https://example.com' }],
		['https://example.com:8443/joplin', { id: 'example.com', origin: 'https://example.com:8443' }],
		['http://localhost:22300', { id: 'localhost', origin: 'http://localhost:22300' }],
		['http://example.com', null],
		['http://192.168.1.10:22300', null],
		['https://192.168.1.10', null],
		['https://[::1]:22300', null],
	])('should only support passkeys on a secure domain (%s)', (baseUrl, expected) => {
		expect(passkeyRelyingParty(baseUrl)).toEqual(expected);
	});

});
