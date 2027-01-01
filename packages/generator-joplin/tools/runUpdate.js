// Updates the plugin in the given directory, like `yo joplin --update` does. Used by the tests, which
// need a separate process because Jest cannot load yeoman-generator (it is an ES module).

const { createEnv } = require('yeoman-environment');

const main = async () => {
	const env = createEnv({ cwd: process.argv[2], force: true, skipInstall: true });
	env.register(require.resolve('../generators/app/index.js'), { namespace: 'joplin:app' });
	await env.run('joplin:app', { update: true, silent: true });
};

main().catch((error) => {
	console.error(error);
	process.exit(1);
});
