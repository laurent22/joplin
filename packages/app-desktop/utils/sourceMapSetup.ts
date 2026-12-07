import retrieveSourceMap from './sourceMapRetriever';

// source-map-support can add 1-3 seconds to the application startup
// time. In the future, it may make sense to either:
// - Use Sentry for resolving source maps: https://docs.sentry.io/platforms/javascript/guides/electron/sourcemaps/
// - Use NodeJS source map support (if https://github.com/electron/electron/issues/38875 is resolved)
if (!process.env.JOPLIN_SOURCE_MAP_DISABLED) {
	// The default retrieveSourceMap handler reads the whole generated file
	// to find its sourceMappingURL comment, and caches it for the lifetime
	// of the process -- for the desktop bundles, that retains a second
	// ~38 MB copy of the bundle in memory. Read the .map file directly
	// instead; files without a .map sibling fall back to the default
	// handler. See https://github.com/laurent22/joplin/issues/17024.
	require('source-map-support').install({ retrieveSourceMap });
}
