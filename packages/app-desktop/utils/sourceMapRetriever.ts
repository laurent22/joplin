import { existsSync, readFileSync } from 'fs';
import { fileURLToPath } from 'url';

// Resolves the source map for a generated file (e.g. main-html.bundle.js)
// without reading the generated file itself.
//
// source-map-support's default handler reads the whole generated file just
// to find its `//# sourceMappingURL=` comment, and caches both the file and
// the raw map JSON for the lifetime of the process. For the desktop bundles
// that retains a second ~38 MB copy of the bundle in memory (see
// https://github.com/laurent22/joplin/issues/17024).
//
// The desktop bundles are built with esbuild (`sourcemap: true`), which
// writes the map to `<bundle>.map` next to the bundle, so the map can be
// found directly. The map file is read with readFileSync rather than through
// source-map-support's retrieveFile, so the raw map JSON is not cached
// either. Returning null falls back to the default handler (for example for
// files with inline data-URL source maps).
const retrieveSourceMap = (source: string) => {
	// V8 reports file:// URLs for scripts loaded in the renderer process.
	// Convert them with fileURLToPath, which preserves the drive letter
	// on Windows -- stripping the `file:///` prefix by hand would turn
	// `file:///D:/Joplin/bundle.js` into `/Joplin/bundle.js` and look the
	// map up on the wrong drive. A malformed URL falls back to the
	// default handler.
	let filePath = source;
	if (source.startsWith('file://')) {
		try {
			filePath = fileURLToPath(source);
		} catch (error) {
			return null;
		}
	}
	const mapPath = `${filePath}.map`;
	if (!existsSync(mapPath)) return null;
	try {
		return { url: mapPath, map: readFileSync(mapPath, 'utf8') };
	} catch (error) {
		return null;
	}
};

export default retrieveSourceMap;
