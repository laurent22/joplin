import { VirtualOpaqueType } from '@joplin/utils/types';
import uuid from '../../../uuid';
import EncryptionService, { EncryptionCustomHandler, EncryptionMethod } from '../EncryptionService';
import { Digest, MasterKeyEntity, PublicKeyAlgorithm, PublicKeyCrypto, PublicKeyCryptoProvider } from '../types';
import PerformanceLogger from '../../../PerformanceLogger';
import { _ } from '../../../locale';
import Logger from '@joplin/utils/Logger';
import shim from '../../../shim';

const logger = Logger.create('ppk');
const perfLogger = PerformanceLogger.create();

interface PrivateKey {
	encryptionMethod: EncryptionMethod;
	ciphertext: string;
}

export type PublicKey = string;

export interface PublicPrivateKeyPair {
	id: string;
	keySize: number;
	// The raw public key + identifier
	publicKey: PublicKey;
	privateKey: PrivateKey;
	createdTime: number;
}

// To indicate that clients should migrate to a new PublicKeyAlgorithm, add it to the end of
// "ppkMigrations".
let ppkMigrations = [
	PublicKeyAlgorithm.RsaV1, // RSA-PKCS#1-v1.5-2048, not supported on all platforms
	// RsaV2 uses a newer padding type
	PublicKeyAlgorithm.RsaV2, // RSA-OAEP-2048

	// Uncomment to migrate to RsaV3, which uses different encryption libraries, padding type,
	// and a larger key size. Before migrating:
	// - Check whether generating keys with this method still blocks the UI on Android/iOS
	//   (it might not after migrating to React Native's New Architecture).
	// PublicKeyAlgorithm.RsaV3, // RSA-OAEP-4096

	// ML-KEM-768 is a post-quantum key encapsulation mechanism (NIST FIPS 203).
	// Security level 3 (AES-192 equivalent). Recommended for quantum-resistant encryption.
	// Note: Enable after testing on all platforms.
	// PublicKeyAlgorithm.MlKem768, // ML-KEM-768 (post-quantum)
];
export const getDefaultPpkAlgorithm = () => ppkMigrations[ppkMigrations.length - 1];

// Exported for testing purposes
export const testing__setPpkMigrations_ = (migrations: PublicKeyAlgorithm[]) => {
	const original = ppkMigrations;
	ppkMigrations = migrations;

	return {
		reset: () => {
			ppkMigrations = original;
		},
	};
};

let rsa_: PublicKeyCryptoProvider = null;

export const setRSA = (rsa: PublicKeyCryptoProvider) => {
	rsa_ = rsa;
};

const supportsAlgorithm = (algorithm: PublicKeyAlgorithm) => {
	// Providers list algorithms they don't support as null (e.g. RsaV1 on web)
	if (!rsa_?.[algorithm]) return false;
	// Check for keys like prototype
	if (!Object.prototype.hasOwnProperty.call(rsa_, algorithm)) return false;
	return algorithm !== PublicKeyAlgorithm.Unknown;
};

// Exported for testing purposes
export const rsa = (algorithm: PublicKeyAlgorithm): PublicKeyCrypto => {
	if (!rsa_) throw new Error('RSA handler has not been set!!');
	if (algorithm === PublicKeyAlgorithm.Unknown) {
		// "Unknown" PPK algorithms may be caused by either a corrupted key or an outdated version of Joplin.
		throw new Error(_('Unsupported public key format. Please check that Joplin is updated to the latest version and try again.'));
	}
	if (!supportsAlgorithm(algorithm)) throw new Error(`Unsupported algorithm: ${algorithm}`);
	return rsa_[algorithm];
};

// Non-legacy encryption methods prefix the public key with the algorithm.
// For example "[rsa-v2]...some-public-key-here..."
// This function extracts the algorithm prefix from the given raw public key.
const splitPpkPublicKey = (publicKey: PublicKey) => {
	const algorithmMatch = publicKey.match(/^([^; ]+;)/);

	let algorithm = PublicKeyAlgorithm.RsaV1;
	if (algorithmMatch) {
		const algorithmNameAndSeparator = algorithmMatch[0];
		const algorithmName = algorithmNameAndSeparator.replace(/[;]$/, '');

		if (Object.values<string>(PublicKeyAlgorithm).includes(algorithmName)) {
			algorithm = algorithmName as PublicKeyAlgorithm;
		} else {
			algorithm = PublicKeyAlgorithm.Unknown;
		}

		publicKey = publicKey.substring(algorithmNameAndSeparator.length);
	}

	return { algorithm, publicKey };
};

const attachPpkAlgorithm = (publicKey: PublicKey, algorithm: PublicKeyAlgorithm): PublicKey => {
	// Legacy PPK format didn't include the algorithm in the public key:
	if (algorithm === PublicKeyAlgorithm.RsaV1) {
		return publicKey;
	}

	return `${algorithm};${publicKey}`;
};

type KeyPairPublicKeySlice = { publicKey: PublicKey };
export const getPpkAlgorithm = (ppk: KeyPairPublicKeySlice) => {
	return splitPpkPublicKey(ppk.publicKey).algorithm;
};

export const supportsPpkAlgorithm = (ppk: KeyPairPublicKeySlice) => {
	return supportsAlgorithm(getPpkAlgorithm(ppk));
};

async function encryptPrivateKey(encryptionService: EncryptionService, password: string, plainText: string): Promise<PrivateKey> {
	return {
		encryptionMethod: EncryptionMethod.SJCL4,
		ciphertext: await encryptionService.encrypt(EncryptionMethod.SJCL4, password, plainText),
	};
}

export async function decryptPrivateKey(encryptionService: EncryptionService, encryptedKey: PrivateKey, password: string): Promise<string> {
	return encryptionService.decrypt(encryptedKey.encryptionMethod, password, encryptedKey.ciphertext);
}

export const generateKeyPairWithAlgorithm = async (algorithm: PublicKeyAlgorithm, encryptionService: EncryptionService, password: string): Promise<PublicPrivateKeyPair> => {
	const { keyPair, keySize } = await perfLogger.track('ppk/generateKeyPair', () => (
		rsa(algorithm).generateKeyPair()
	));

	return {
		id: uuid.createNano(),
		keySize,
		privateKey: await encryptPrivateKey(
			encryptionService, password, await rsa(algorithm).privateKey(keyPair),
		),
		publicKey: attachPpkAlgorithm(await rsa(algorithm).publicKey(keyPair), algorithm),
		createdTime: Date.now(),
	};
};

export async function generateKeyPair(encryptionService: EncryptionService, password: string): Promise<PublicPrivateKeyPair> {
	return generateKeyPairWithAlgorithm(getDefaultPpkAlgorithm(), encryptionService, password);
}

export async function pkReencryptPrivateKey(encryptionService: EncryptionService, ppk: PublicPrivateKeyPair, decryptionPassword: string, encryptionPassword: string): Promise<PublicPrivateKeyPair> {
	const decryptedPrivate = await decryptPrivateKey(encryptionService, ppk.privateKey, decryptionPassword);

	return {
		...ppk,
		privateKey: await encryptPrivateKey(encryptionService, encryptionPassword, decryptedPrivate),
	};
}

export async function ppkPasswordIsValid(service: EncryptionService, ppk: PublicPrivateKeyPair, password: string): Promise<boolean> {
	if (!ppk) throw new Error('PPK is undefined');

	try {
		if (supportsPpkAlgorithm(ppk)) {
			await loadPpk(service, ppk, password);
		} else {
			// The key can't be loaded on this device, but the password can still be checked
			await decryptPrivateKey(service, ppk.privateKey, password);
		}
	} catch (error) {
		return false;
	}

	return true;
}

export const shouldUpdatePpk = (oldPpk: PublicPrivateKeyPair) => {
	const algorithm = getPpkAlgorithm(oldPpk);
	const migrationIndex = ppkMigrations.indexOf(algorithm);
	const isUpToDate = algorithm === getDefaultPpkAlgorithm();

	return migrationIndex > -1 && !isUpToDate && supportsAlgorithm(getDefaultPpkAlgorithm());
};

type KeyPair = VirtualOpaqueType<'ppk.keyPair'>;

async function loadKeys(publicKey: PublicKey, privateKeyPlainText: string, keySize: number): Promise<KeyPair> {
	const split = splitPpkPublicKey(publicKey);
	return rsa(split.algorithm).loadKeys(split.publicKey, privateKeyPlainText, keySize);
}

async function loadPpk(service: EncryptionService, ppk: PublicPrivateKeyPair, password: string): Promise<KeyPair> {
	const privateKeyPlainText = await decryptPrivateKey(service, ppk.privateKey, password);
	return loadKeys(ppk.publicKey, privateKeyPlainText, ppk.keySize);
}

async function loadPublicKey(publicKey: PublicKey, keySize: number): Promise<KeyPair> {
	return loadKeys(publicKey, '', keySize);
}

export const isPublicPrivateKeyPairValid = async (service: EncryptionService, keyPair: PublicPrivateKeyPair, decryptionPassword: string) => {
	const privateKeyPlainText = await decryptPrivateKey(service, keyPair.privateKey, decryptionPassword);

	try {
		// To support the `node-rsa`-based RsaV1 method, encryption must be done with only a public key loaded:
		const publicKeyOnly = await loadPublicKey(keyPair.publicKey, keyPair.keySize);
		const encryptionHandler = ppkEncryptionHandler(keyPair, publicKeyOnly);

		const originalPlainText = 'ABCDEF';
		const encrypted = await encryptionHandler.encrypt(
			encryptionHandler.context, originalPlainText, '',
		);

		const fullKeyPair = await loadKeys(keyPair.publicKey, privateKeyPlainText, keyPair.keySize);
		const decryptionHandler = ppkEncryptionHandler(keyPair, fullKeyPair);
		const decrypted = await decryptionHandler.decrypt(
			decryptionHandler.context, encrypted, '',
		);

		if (decrypted !== originalPlainText) {
			// Should not happen: encrypt/decrypt should throw if the public/private keys do not match
			return false;
		}
	} catch (error) {
		logger.debug(`Failed to verify public-private key pair: ${error}. Mismatched keys?`);
		return false;
	}
	return true;
};

function ppkEncryptionHandler(ppk: PublicPrivateKeyPair, rsaKeyPair: KeyPair): EncryptionCustomHandler {
	interface Context {
		rsaKeyPair: KeyPair;
		ppkId: string;
		algorithm: PublicKeyAlgorithm;
	}

	return {
		context: {
			rsaKeyPair,
			ppkId: ppk.id,
			algorithm: getPpkAlgorithm(ppk),
		},
		encrypt: async (context: Context, hexaBytes: string, _password: string): Promise<string> => {
			const ciphertextBuffer = await rsa(context.algorithm).encrypt(hexaBytes, context.rsaKeyPair);
			return JSON.stringify({
				ppkId: context.ppkId,
				ciphertext: ciphertextBuffer.toString('base64'),
			});
		},
		decrypt: async (context: Context, ciphertext: string, _password: string): Promise<string> => {
			const parsed = JSON.parse(ciphertext);
			if (parsed.ppkId !== context.ppkId) throw new Error(`Needs private key ${parsed.ppkId} to decrypt, but using ${context.ppkId}`);
			const cipherTextBuffer = Buffer.from(parsed.ciphertext, 'base64');
			return rsa(context.algorithm).decrypt(cipherTextBuffer, context.rsaKeyPair);
		},
	};
}

// Returns a lowercase hex string that identifies the public key. Use formatPublicKeyFingerprint to display it.
export const ppkPublicKeyFingerprint = async (ppk: PublicPrivateKeyPair) => {
	const digest = await shim.crypto.digest(Digest.sha256, Buffer.from(ppk.publicKey, 'utf-8'));
	return Buffer.from(digest).toString('hex');
};

// Groups of four hex digits (e.g. "1a2b 3c4d ...") make fingerprints easier to compare
export const formatPublicKeyFingerprint = (fingerprint: string) => fingerprint.match(/.{1,4}/g).join(' ');

// Generates a master key and encrypts it using the provided PPK
export async function ppkGenerateMasterKey(service: EncryptionService, ppk: PublicPrivateKeyPair, password: string): Promise<MasterKeyEntity> {
	const nodeRSA = await loadPpk(service, ppk, password);
	const handler = ppkEncryptionHandler(ppk, nodeRSA);

	return service.generateMasterKey('', {
		encryptionMethod: EncryptionMethod.Custom,
		encryptionHandler: handler,
	});
}

// Decrypt the content of a master key that was encrypted using ppkGenerateMasterKey()
export async function ppkDecryptMasterKeyContent(service: EncryptionService, masterKey: MasterKeyEntity, ppk: PublicPrivateKeyPair, password: string): Promise<string> {
	const nodeRSA = await loadPpk(service, ppk, password);
	const handler = ppkEncryptionHandler(ppk, nodeRSA);

	return service.decryptMasterKeyContent(masterKey, '', {
		encryptionHandler: handler,
	});
}

export async function mkReencryptFromPasswordToPublicKey(service: EncryptionService, masterKey: MasterKeyEntity, decryptionPassword: string, encryptionPublicKey: PublicPrivateKeyPair): Promise<MasterKeyEntity> {
	const loadedPublicKey = await loadPublicKey(encryptionPublicKey.publicKey, encryptionPublicKey.keySize);
	const encryptionHandler = ppkEncryptionHandler(encryptionPublicKey, loadedPublicKey);

	const plainText = await service.decryptMasterKeyContent(masterKey, decryptionPassword);
	const newContent = await service.encryptMasterKeyContent(EncryptionMethod.Custom, plainText, '', { encryptionHandler });

	return { ...masterKey, ...newContent };
}

export async function mkReencryptFromPublicKeyToPassword(service: EncryptionService, masterKey: MasterKeyEntity, decryptionPpk: PublicPrivateKeyPair, decryptionPassword: string, encryptionPassword: string): Promise<MasterKeyEntity> {
	const decryptionHandler = ppkEncryptionHandler(
		decryptionPpk, await loadPpk(service, decryptionPpk, decryptionPassword),
	);

	const plainText = await service.decryptMasterKeyContent(masterKey, '', { encryptionHandler: decryptionHandler });
	const newContent = await service.encryptMasterKeyContent(null, plainText, encryptionPassword);

	return { ...masterKey, ...newContent };
}
