import mlKem768Crypto from './MLKEM';

describe('e2ee/ppk/MLKEM', () => {
	it('should generate a key pair', async () => {
		const { keyPair, keySize } = await mlKem768Crypto.generateKeyPair();

		expect(keyPair).toBeDefined();
		expect(keyPair.publicKey).toBeInstanceOf(Uint8Array);
		expect(keyPair.privateKey).toBeInstanceOf(Uint8Array);
		expect(keySize).toBe(384);

		expect(keyPair.publicKey.length).toBe(1184);
		expect(keyPair.privateKey.length).toBe(2400);
	});

	it('should encrypt and decrypt data', async () => {
		const { keyPair } = await mlKem768Crypto.generateKeyPair();
		const plaintext = 'Hello, post-quantum world!';

		const ciphertext = await mlKem768Crypto.encrypt(plaintext, keyPair);
		expect(ciphertext).toBeInstanceOf(Buffer);

		const decrypted = await mlKem768Crypto.decrypt(ciphertext, keyPair);
		expect(decrypted).toBe(plaintext);
	});

	it('should export and import keys', async () => {
		const { keyPair, keySize } = await mlKem768Crypto.generateKeyPair();

		const publicKeyExported = await mlKem768Crypto.publicKey(keyPair);
		const privateKeyExported = await mlKem768Crypto.privateKey(keyPair);

		expect(publicKeyExported).toBeDefined();
		expect(privateKeyExported).toBeDefined();

		const loadedKeyPair = await mlKem768Crypto.loadKeys(publicKeyExported, privateKeyExported, keySize);
		expect(loadedKeyPair.publicKey).toBeInstanceOf(Uint8Array);
		expect(loadedKeyPair.privateKey).toBeInstanceOf(Uint8Array);

		const plaintext = 'Test message';
		const ciphertext = await mlKem768Crypto.encrypt(plaintext, loadedKeyPair);
		const decrypted = await mlKem768Crypto.decrypt(ciphertext, loadedKeyPair);
		expect(decrypted).toBe(plaintext);
	});
});
