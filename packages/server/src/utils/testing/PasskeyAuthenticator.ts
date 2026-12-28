import { createHash, createSign, generateKeyPairSync, KeyPairKeyObjectResult, randomBytes } from 'crypto';
import { PublicKeyCredentialCreationOptionsJSON, PublicKeyCredentialRequestOptionsJSON } from '@simplewebauthn/server';

const sha256 = (data: string | Buffer) => createHash('sha256').update(data).digest();

enum AuthenticatorFlag {
	UserPresent = 0x01,
	UserVerified = 0x04,
	AttestedCredentialData = 0x40,
}

// A minimal software authenticator, which signs its responses so that they can go through the actual verification
export default class PasskeyAuthenticator {

	public origin: string;
	public userVerified = true;
	// Passkeys that are synchronised between devices don't count signatures, and always send 0
	public hasCounter = true;
	public aaguid = '00000000-0000-0000-0000-000000000000';

	private keyPair_: KeyPairKeyObjectResult = generateKeyPairSync('ec', { namedCurve: 'P-256' });
	private credentialId_ = randomBytes(16);
	private counter_ = 0;
	private userHandle_ = '';

	public constructor(origin: string) {
		this.origin = origin;
	}

	private clientData(type: string, challenge: string) {
		return Buffer.from(JSON.stringify({ type, challenge, origin: this.origin, crossOrigin: false }));
	}

	private authenticatorData(rpId: string, extraFlags = 0, extraData = Buffer.alloc(0)) {
		if (this.hasCounter) this.counter_++;
		const flags = AuthenticatorFlag.UserPresent | (this.userVerified ? AuthenticatorFlag.UserVerified : 0) | extraFlags;
		const counter = Buffer.alloc(4);
		counter.writeUInt32BE(this.counter_);
		return Buffer.concat([sha256(rpId), Buffer.from([flags]), counter, extraData]);
	}

	// CBOR map: key type EC2, algorithm ES256, curve P-256, then the x and y coordinates
	private cosePublicKey() {
		const { x, y } = this.keyPair_.publicKey.export({ format: 'jwk' });
		return Buffer.concat([
			Buffer.from([0xa5, 0x01, 0x02, 0x03, 0x26, 0x20, 0x01, 0x21, 0x58, 0x20]),
			Buffer.from(x, 'base64url'),
			Buffer.from([0x22, 0x58, 0x20]),
			Buffer.from(y, 'base64url'),
		]);
	}

	private response(response: Record<string, unknown>) {
		const id = this.credentialId_.toString('base64url');
		return JSON.stringify({ id, rawId: id, type: 'public-key', clientExtensionResults: {}, response });
	}

	public register(options: PublicKeyCredentialCreationOptionsJSON) {
		this.userHandle_ = options.user.id;

		const authData = this.authenticatorData(options.rp.id, AuthenticatorFlag.AttestedCredentialData, Buffer.concat([
			Buffer.from(this.aaguid.replace(/-/g, ''), 'hex'),
			Buffer.from([0, this.credentialId_.length]),
			this.credentialId_,
			this.cosePublicKey(),
		]));

		// CBOR map: { fmt: 'none', attStmt: {}, authData }
		const attestationObject = Buffer.concat([
			Buffer.from([0xa3, 0x63]), Buffer.from('fmt'), Buffer.from([0x64]), Buffer.from('none'),
			Buffer.from([0x67]), Buffer.from('attStmt'), Buffer.from([0xa0]),
			Buffer.from([0x68]), Buffer.from('authData'), Buffer.from([0x58, authData.length]), authData,
		]);

		return this.response({
			clientDataJSON: this.clientData('webauthn.create', options.challenge).toString('base64url'),
			attestationObject: attestationObject.toString('base64url'),
			transports: ['internal', 'not-a-transport'],
		});
	}

	public authenticate(options: PublicKeyCredentialRequestOptionsJSON) {
		const authenticatorData = this.authenticatorData(options.rpId);
		const clientData = this.clientData('webauthn.get', options.challenge);
		const signature = createSign('sha256').update(Buffer.concat([authenticatorData, sha256(clientData)])).sign(this.keyPair_.privateKey);

		return this.response({
			clientDataJSON: clientData.toString('base64url'),
			authenticatorData: authenticatorData.toString('base64url'),
			signature: signature.toString('base64url'),
			userHandle: this.userHandle_,
		});
	}

}
