import { PublicKeyAlgorithm } from '@joplin/lib/services/e2ee/types';
import { ml_kem512, ml_kem768, ml_kem1024 } from '@noble/post-quantum/ml-kem.js';
import QuickCrypto from 'react-native-quick-crypto';
import 'react-native-get-random-values';
import { createMlKemProvider, MlKemWebCrypto } from '@joplin/lib/services/e2ee/ppk/MLKEM';

const webCrypto = QuickCrypto as unknown as MlKemWebCrypto;

export const mlKem512Crypto = createMlKemProvider(
	PublicKeyAlgorithm.MlKem512,
	() => ml_kem512.keygen(),
	(pubKey) => ml_kem512.encapsulate(pubKey),
	(cipherText, secretKey) => ml_kem512.decapsulate(cipherText, secretKey),
	webCrypto,
);

export const mlKem768Crypto = createMlKemProvider(
	PublicKeyAlgorithm.MlKem768,
	() => ml_kem768.keygen(),
	(pubKey) => ml_kem768.encapsulate(pubKey),
	(cipherText, secretKey) => ml_kem768.decapsulate(cipherText, secretKey),
	webCrypto,
);

export const mlKem1024Crypto = createMlKemProvider(
	PublicKeyAlgorithm.MlKem1024,
	() => ml_kem1024.keygen(),
	(pubKey) => ml_kem1024.encapsulate(pubKey),
	(cipherText, secretKey) => ml_kem1024.decapsulate(cipherText, secretKey),
	webCrypto,
);

export default mlKem768Crypto;