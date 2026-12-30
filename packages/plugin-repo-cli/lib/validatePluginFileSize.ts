// GitHub rejects any push that contains a file over 100 MiB, which would block
// the catalog update for all plugins.
export const maxPluginFileSize = 100 * 1024 * 1024;

const toMiB = (size: number) => (size / 1024 / 1024).toFixed(2);

export default function validatePluginFileSize(size: number) {
	if (size > maxPluginFileSize) {
		throw new Error(`Plugin file is ${toMiB(size)} MiB, which exceeds the maximum allowed size of ${toMiB(maxPluginFileSize)} MiB.`);
	}
}
