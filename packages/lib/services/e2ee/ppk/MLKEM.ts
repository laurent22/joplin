import { PublicKeyAlgorithm, PublicKeyCrypto, CiphertextBuffer } from '../types';
import { ml_kem512, ml_kem768, ml_kem1024 } from '@noble/post-quantum/ml-kem.js';

interface MlKemKeyPair {
	publicKey: Uint8Array;
	privateKey: Uint8Array;
}

// Key sizes for each variant (in bytes)
const ML_KEM_SIZES = {
	[PublicKeyAlgorithm.MlKem512]: { publicKey: 800, privateKey: 1632, ciphertext: 768, securityLevel: 1 },
	[PublicKeyAlgorithm.MlKem768]: { publicKey: 1184, privateKey: 2400, ciphertext: 1088, securityLevel: 3 },
	[PublicKeyAlgorithm.MlKem1024]: { publicKey: 1568, privateKey: 3168, ciphertext: 1568, securityLevel: 5 },
};

function createMlKemProvider(
	algorithm: PublicKeyAlgorithm.MlKem512 | PublicKeyAlgorithm.MlKem768 | PublicKeyAlgorithm.MlKem1024,
	keygen: () => { publicKey: Uint8Array; secretKey: Uint8Array },
	encapsulate: (publicKey: Uint8Array) => { cipherText: Uint8Array; sharedSecret: Uint8Array },
	decapsulate: (ciphertext: Uint8Array, secretKey: Uint8Array) => Uint8Array,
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
			const { cipherText, sharedSecret } = encapsulate(keyPair.publicKey);
			const plaintextBuffer = new TextEncoder().encode(plaintextUtf8);
			const result = new Uint8Array(cipherText.length + plaintextBuffer.length + 2);

			const view = new DataView(result.buffer);
			view.setUint16(0, plaintextBuffer.length, false);

			result.set(cipherText, 2);

			for (let i = 0; i < plaintextBuffer.length; i++) {
				result[2 + cipherText.length + i] = plaintextBuffer[i] ^ sharedSecret[i % sharedSecret.length];
			}

			return Buffer.from(result) as CiphertextBuffer;
		},

		decrypt: async (ciphertext: CiphertextBuffer, keyPair: MlKemKeyPair): Promise<string> => {
			const view = new DataView(ciphertext.buffer, ciphertext.byteOffset, ciphertext.byteLength);
			const plaintextLength = view.getUint16(0, false);

			const kemCiphertext = ciphertext.slice(2, 2 + sizes.ciphertext);
			const sharedSecret = decapsulate(kemCiphertext, keyPair.privateKey);

			const encryptedPlaintext = ciphertext.slice(2 + sizes.ciphertext, 2 + sizes.ciphertext + plaintextLength);
			const result = new Uint8Array(plaintextLength);

			for (let i = 0; i < plaintextLength; i++) {
				result[i] = encryptedPlaintext[i] ^ sharedSecret[i % sharedSecret.length];
			}

			return new TextDecoder().decode(result);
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

export const mlKem512Crypto = createMlKemProvider(
	PublicKeyAlgorithm.MlKem512,
	() => ml_kem512.keygen(),
	(pubKey) => ml_kem512.encapsulate(pubKey),
	(cipherText, secretKey) => ml_kem512.decapsulate(cipherText, secretKey),
);

export const mlKem768Crypto = createMlKemProvider(
	PublicKeyAlgorithm.MlKem768,
	() => ml_kem768.keygen(),
	(pubKey) => ml_kem768.encapsulate(pubKey),
	(cipherText, secretKey) => ml_kem768.decapsulate(cipherText, secretKey),
);

export const mlKem1024Crypto = createMlKemProvider(
	PublicKeyAlgorithm.MlKem1024,
	() => ml_kem1024.keygen(),
	(pubKey) => ml_kem1024.encapsulate(pubKey),
	(cipherText, secretKey) => ml_kem1024.decapsulate(cipherText, secretKey),
);

export default mlKem768Crypto;