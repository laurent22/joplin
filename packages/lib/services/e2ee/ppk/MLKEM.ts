import { PublicKeyAlgorithm, PublicKeyCrypto, CiphertextBuffer } from '../types';
import { ml_kem512, ml_kem768, ml_kem1024 } from '@noble/post-quantum/ml-kem.js';

interface MlKemKeyPair {
	publicKey: Uint8Array;
	privateKey: Uint8Array;
}

export interface MlKemWebCrypto {
	subtle: SubtleCrypto;
	getRandomValues(array: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer>;
}

// Key sizes for each variant (in bytes)
const ML_KEM_SIZES = {
	[PublicKeyAlgorithm.MlKem512]: { publicKey: 800, privateKey: 1632, ciphertext: 768, securityLevel: 1 },
	[PublicKeyAlgorithm.MlKem768]: { publicKey: 1184, privateKey: 2400, ciphertext: 1088, securityLevel: 3 },
	[PublicKeyAlgorithm.MlKem1024]: { publicKey: 1568, privateKey: 3168, ciphertext: 1568, securityLevel: 5 },
};

// Wire format:
// [4-byte plaintext length][KEM ciphertext][12-byte nonce][AES-GCM ciphertext + 16-byte auth tag]
const lengthPrefixLength = 4;
const nonceLength = 12;
const authTagLength = 16;
const hkdfInfo = new TextEncoder().encode('joplin-mlkem-v1');

// ML-KEM's shared secret is 32 bytes of uniformly random data. Derive a
// dedicated AES-256 key from it with HKDF-SHA256 for domain separation.
const deriveAesKey = async (webCrypto: MlKemWebCrypto, sharedSecret: Uint8Array): Promise<CryptoKey> => {
	// Copy into a fresh ArrayBuffer-backed view: WebCrypto rejects views that
	// may be backed by a SharedArrayBuffer.
	const keyMaterial = new Uint8Array(sharedSecret);
	const baseKey = await webCrypto.subtle.importKey('raw', keyMaterial, 'HKDF', false, ['deriveKey']);
	return webCrypto.subtle.deriveKey(
		{
			name: 'HKDF',
			hash: 'SHA-256',
			salt: new Uint8Array(0),
			info: hkdfInfo,
		},
		baseKey,
		{ name: 'AES-GCM', length: 256 },
		false,
		['encrypt', 'decrypt'],
	);
};

export function createMlKemProvider(
	algorithm: PublicKeyAlgorithm.MlKem512 | PublicKeyAlgorithm.MlKem768 | PublicKeyAlgorithm.MlKem1024,
	keygen: () => { publicKey: Uint8Array; secretKey: Uint8Array },
	encapsulate: (publicKey: Uint8Array) => { cipherText: Uint8Array; sharedSecret: Uint8Array },
	decapsulate: (ciphertext: Uint8Array, secretKey: Uint8Array) => Uint8Array,
	webCrypto: MlKemWebCrypto,
): PublicKeyCrypto<MlKemKeyPair> {
	const sizes = ML_KEM_SIZES[algorithm];

	return {
		generateKeyPair: async () => {
			const { publicKey, secretKey } = keygen();
			return {
				keyPair: {
					publicKey,
					privateKey: secretKey,
				},
				keySize: sizes.securityLevel * 128,
			};
		},

		loadKeys: async (publicKey: string, privateKey: string, _keySizeBits: number) => {
			return {
				publicKey: Buffer.from(publicKey, 'base64'),
				privateKey: privateKey ? Buffer.from(privateKey, 'base64') : new Uint8Array(0),
			};
		},

		encrypt: async (plaintextUtf8: string, keyPair: MlKemKeyPair): Promise<CiphertextBuffer> => {
			const { cipherText: kemCiphertext, sharedSecret } = encapsulate(keyPair.publicKey);
			const key = await deriveAesKey(webCrypto, sharedSecret);
			const nonce = webCrypto.getRandomValues(new Uint8Array(nonceLength));
			const plaintextBuffer = new TextEncoder().encode(plaintextUtf8);
			const kemCiphertextBuffer = new Uint8Array(kemCiphertext);

			// AES-GCM authenticates both the payload and the KEM ciphertext (as
			// associated data), so tampering with either is detected on decrypt.
			const encrypted = new Uint8Array(await webCrypto.subtle.encrypt(
				{
					name: 'AES-GCM',
					iv: nonce,
					additionalData: kemCiphertextBuffer,
					tagLength: authTagLength * 8,
				},
				key,
				plaintextBuffer,
			));

			const result = new Uint8Array(
				lengthPrefixLength + kemCiphertext.length + nonce.length + encrypted.length,
			);
			const view = new DataView(result.buffer);
			view.setUint32(0, plaintextBuffer.length, false);
			result.set(kemCiphertext, lengthPrefixLength);
			result.set(nonce, lengthPrefixLength + kemCiphertext.length);
			result.set(encrypted, lengthPrefixLength + kemCiphertext.length + nonce.length);

			return Buffer.from(result) as CiphertextBuffer;
		},

		decrypt: async (ciphertext: CiphertextBuffer, keyPair: MlKemKeyPair): Promise<string> => {
			const minLength = lengthPrefixLength + sizes.ciphertext + nonceLength + authTagLength;
			if (ciphertext.length < minLength) {
				throw new Error('Invalid ciphertext: too short');
			}

			const view = new DataView(ciphertext.buffer, ciphertext.byteOffset, ciphertext.byteLength);
			const plaintextLength = view.getUint32(0, false);

			// Validate the framing before doing any crypto work.
			const expectedLength = lengthPrefixLength + sizes.ciphertext + nonceLength + authTagLength + plaintextLength;
			if (ciphertext.length !== expectedLength) {
				throw new Error('Invalid ciphertext: length mismatch');
			}

			const kemCiphertext = ciphertext.slice(lengthPrefixLength, lengthPrefixLength + sizes.ciphertext);
			const nonce = ciphertext.slice(lengthPrefixLength + sizes.ciphertext, lengthPrefixLength + sizes.ciphertext + nonceLength);
			const encrypted = ciphertext.slice(lengthPrefixLength + sizes.ciphertext + nonceLength);

			const sharedSecret = decapsulate(kemCiphertext, keyPair.privateKey);
			const key = await deriveAesKey(webCrypto, sharedSecret);

			// AES-GCM verifies the auth tag before returning plaintext, so
			// modified or truncated payloads throw instead of returning data.
			const decrypted = await webCrypto.subtle.decrypt(
				{
					name: 'AES-GCM',
					iv: nonce,
					additionalData: new Uint8Array(kemCiphertext),
					tagLength: authTagLength * 8,
				},
				key,
				new Uint8Array(encrypted),
			);

			return new TextDecoder().decode(decrypted);
		},

		publicKey: async (keyPair: MlKemKeyPair): Promise<string> => {
			return Buffer.from(keyPair.publicKey).toString('base64');
		},

		privateKey: async (keyPair: MlKemKeyPair): Promise<string> => {
			return Buffer.from(keyPair.privateKey).toString('base64');
		},

		maximumPlaintextLengthBytes: null,
	};
}

// Node.js (>= 19) and browsers expose WebCrypto as globalThis.crypto. Wrap
// getRandomValues so its generic ArrayBufferView type matches our interface.
const nodeWebCrypto: MlKemWebCrypto = {
	subtle: globalThis.crypto.subtle,
	getRandomValues: (array: Uint8Array<ArrayBuffer>) => {
		globalThis.crypto.getRandomValues(array);
		return array;
	},
};

export const mlKem512Crypto = createMlKemProvider(
	PublicKeyAlgorithm.MlKem512,
	() => ml_kem512.keygen(),
	(pubKey) => ml_kem512.encapsulate(pubKey),
	(cipherText, secretKey) => ml_kem512.decapsulate(cipherText, secretKey),
	nodeWebCrypto,
);

export const mlKem768Crypto = createMlKemProvider(
	PublicKeyAlgorithm.MlKem768,
	() => ml_kem768.keygen(),
	(pubKey) => ml_kem768.encapsulate(pubKey),
	(cipherText, secretKey) => ml_kem768.decapsulate(cipherText, secretKey),
	nodeWebCrypto,
);

export const mlKem1024Crypto = createMlKemProvider(
	PublicKeyAlgorithm.MlKem1024,
	() => ml_kem1024.keygen(),
	(pubKey) => ml_kem1024.encapsulate(pubKey),
	(cipherText, secretKey) => ml_kem1024.decapsulate(cipherText, secretKey),
	nodeWebCrypto,
);

export default mlKem768Crypto;