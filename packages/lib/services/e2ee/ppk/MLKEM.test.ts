import mlKem768Crypto from './MLKEM';

describe('e2ee/ppk/MLKEM', () => {
	it('should generate a key pair', async () => {
		const { keyPair, keySize } = await mlKem768Crypto.generateKeyPair();

		expect(keyPair).toBeDefined();
		expect(keyPair.publicKey).toBeInstanceOf(Uint8Array);
		expect(keyPair.privateKey).toBeInstanceOf(Uint8Array);
		expect(keySize).toBe(384); // Security level 3 * 128 = 384 bits

		// ML-KEM-768 public key is 1184 bytes, private key is 2400 bytes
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

		// Load keys back
		const loadedKeyPair = await mlKem768Crypto.loadKeys(publicKeyExported, privateKeyExported, keySize);
		expect(loadedKeyPair.publicKey).toBeInstanceOf(Uint8Array);
		expect(loadedKeyPair.privateKey).toBeInstanceOf(Uint8Array);

		// Should still be able to decrypt
		const plaintext = 'Test message';
		const ciphertext = await mlKem768Crypto.encrypt(plaintext, loadedKeyPair);
		const decrypted = await mlKem768Crypto.decrypt(ciphertext, loadedKeyPair);
		expect(decrypted).toBe(plaintext);
	});

	it.each([
		['65,535 bytes', 65535],
		['65,536 bytes', 65536],
		['100,000 bytes', 100000],
	])('should round-trip plaintext of %s', async (_label, length) => {
		const { keyPair } = await mlKem768Crypto.generateKeyPair();
		const plaintext = 'A'.repeat(length);

		const ciphertext = await mlKem768Crypto.encrypt(plaintext, keyPair);
		const decrypted = await mlKem768Crypto.decrypt(ciphertext, keyPair);

		expect(decrypted).toBe(plaintext);
		expect(decrypted.length).toBe(length);
	});

	it('should reject tampered ciphertext', async () => {
		const { keyPair } = await mlKem768Crypto.generateKeyPair();
		const ciphertext = await mlKem768Crypto.encrypt('Secret message', keyPair);

		// Flip a bit in the payload
		const tampered = Buffer.from(ciphertext);
		tampered[tampered.length - 1] ^= 0x01;

		await expect(mlKem768Crypto.decrypt(tampered, keyPair)).rejects.toThrow();
	});

	it('should reject truncated ciphertext', async () => {
		const { keyPair } = await mlKem768Crypto.generateKeyPair();
		const ciphertext = await mlKem768Crypto.encrypt('Secret message', keyPair);

		const truncated = ciphertext.slice(0, ciphertext.length - 1);
		await expect(mlKem768Crypto.decrypt(truncated, keyPair)).rejects.toThrow();

		const tooShort = ciphertext.slice(0, 10);
		await expect(mlKem768Crypto.decrypt(tooShort, keyPair)).rejects.toThrow();
	});

	it('should reject ciphertext with tampered length prefix', async () => {
		const { keyPair } = await mlKem768Crypto.generateKeyPair();
		const ciphertext = await mlKem768Crypto.encrypt('Secret message', keyPair);

		const tampered = Buffer.from(ciphertext);
		tampered.writeUInt32BE(1000, 0);

		await expect(mlKem768Crypto.decrypt(tampered, keyPair)).rejects.toThrow();
	});
});