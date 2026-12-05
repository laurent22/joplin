# Post-Quantum Encryption for Joplin E2EE

The only previous topic I could find by searching for "post-quantum", "quantum", or "ML-KEM" in the Joplin issues and forum was... nothing. This appears to be unexplored territory.

So let's have a new discussion.

## The problem

Joplin's current E2EE system uses RSA to encrypt the master key, which is then used with AES-256-GCM to encrypt notes. While AES-256-GCM remains secure against quantum attacks (Grover's algorithm only weakens it to 128-bit equivalent, still infeasible), RSA is completely broken by Shor's algorithm on a sufficiently powerful quantum computer.

When (not if) cryptographically-relevant quantum computers arrive, an attacker who has intercepted or stolen your encrypted sync data could:
1. Use Shor's algorithm to factor your RSA public key
2. Derive your private key
3. Decrypt the master key
4. Decrypt all your notes

This is a "harvest now, decrypt later" threat - attackers can store encrypted data today and decrypt it when quantum computers become available.

## What I've implemented

I've added ML-KEM (NIST FIPS 203) post-quantum encryption support to Joplin on the `feat/post-quantum-encryption` branch:

1. **Added `@noble/post-quantum` dependency** - Cross-platform ML-KEM implementation (Node.js, browser, React Native)

2. **Added three ML-KEM variants to the algorithm enum:**
   - `MlKem512` - Security level 1 (AES-128 equivalent)
   - `MlKem768` - Security level 3 (AES-192 equivalent) - **recommended**
   - `MlKem1024` - Security level 5 (AES-256 equivalent)

3. **Created ML-KEM crypto providers** for:
   - Node.js (`MLKEM.ts`)
   - React Native (`MLKEM.react-native.ts`)
   - Web (`RSA.react-native.web.ts`)

4. **Integrated into the existing PPK system** - Ready to enable via uncommenting in `ppk.ts`

## Key sizes comparison

| Algorithm | Public Key | Private Key | Ciphertext |
|-----------|------------|-------------|------------|
| RSA-2048 | 256 bytes | ~1.7 KB | 256 bytes |
| RSA-4096 | 512 bytes | ~3.4 KB | 512 bytes |
| ML-KEM-512 | 800 bytes | 1,632 bytes | 768 bytes |
| ML-KEM-768 | 1,184 bytes | 2,400 bytes | 1,088 bytes |
| ML-KEM-1024 | 1,568 bytes | 3,168 bytes | 1,568 bytes |

Yes, the keys are larger. This is the cost of quantum resistance.

## Suggested approach

1. **Enable ML-KEM-768 as the default PPK algorithm** for new key generation (uncomment in `ppk.ts` migrations)

2. **Implement hybrid mode** during transition - encrypt master key with both RSA and ML-KEM, allowing backward compatibility

3. **Key rotation workflow** - Existing users with RSA keys should be prompted to generate new ML-KEM keys and re-encrypt their master keys

## Pre-emptive talking points

- **"Quantum computers are decades away"** - Maybe. But the "harvest now, decrypt later" threat is real today. If you're encrypting data that needs to stay confidential for 10-20 years, you need post-quantum encryption now.

- **"The implementation isn't mature"** - ML-KEM is NIST FIPS 203 (finalized August 2024). The `@noble/post-quantum` library is audited and widely used. This is production-ready.

- **"Performance impact"** - ML-KEM is actually *faster* than RSA for key operations. The larger key sizes mean slightly more storage/bandwidth, but it's negligible for Joplin's use case (one PPK per user, not per note).

- **"What about AES-256-GCM?"** - AES-256-GCM is fine. Grover's algorithm halves the key space (256→128 bits), which is still secure. The quantum threat is to key exchange (RSA), not symmetric encryption. This is why NIST's post-quantum standards focus on asymmetric crypto.

- **"Hybrid encryption?"** - The current implementation uses a simple XOR with the shared secret for the ciphertext. For production, this should be replaced with proper AEAD (AES-256-GCM or ChaCha20-Poly1305) using the shared secret as the key. This is a known TODO.

## What's next?

The code is ready on `feat/post-quantum-encryption`. To move forward:

1. Review and test on all platforms (especially React Native mobile)
2. Decide on migration strategy (hybrid vs. hard cutover)
3. Add proper AEAD encryption using the KEM shared secret
4. Update UI to show key algorithm type
5. Create key rotation UX for existing users

Thoughts?
