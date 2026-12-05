import buildRsaCryptoProvider from '@joplin/lib/services/e2ee/ppk/webCrypto/buildRsaCryptoProvider';
import { PublicKeyAlgorithm, PublicKeyCryptoProvider } from '@joplin/lib/services/e2ee/types';
import { mlKem512Crypto, mlKem768Crypto, mlKem1024Crypto } from '@joplin/lib/services/e2ee/ppk/MLKEM';

const rsa: PublicKeyCryptoProvider = {
	[PublicKeyAlgorithm.Unknown]: null,
	[PublicKeyAlgorithm.RsaV1]: null, // Unsupported on web
	[PublicKeyAlgorithm.RsaV2]: buildRsaCryptoProvider(PublicKeyAlgorithm.RsaV2, crypto),
	[PublicKeyAlgorithm.RsaV3]: buildRsaCryptoProvider(PublicKeyAlgorithm.RsaV3, crypto),
	[PublicKeyAlgorithm.MlKem512]: mlKem512Crypto,
	[PublicKeyAlgorithm.MlKem768]: mlKem768Crypto,
	[PublicKeyAlgorithm.MlKem1024]: mlKem1024Crypto,
};

export default rsa;