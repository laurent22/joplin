const { execFile } = require('child_process');
const { mkdtemp, mkdir, readFile, rm, writeFile } = require('fs/promises');
const { tmpdir } = require('os');
const { dirname, join } = require('path');
const { promisify } = require('util');

const execFileAsync = promisify(execFile);

const readTemplate = (path) => readFile(join(__dirname, 'templates', path), 'utf8');

describe('index', () => {

	let pluginDir = '';

	const readPluginFile = (path) => readFile(join(pluginDir, path), 'utf8');

	const writePluginFile = async (path, content) => {
		const fullPath = join(pluginDir, path);
		await mkdir(dirname(fullPath), { recursive: true });
		await writeFile(fullPath, content, 'utf8');
	};

	beforeEach(async () => {
		pluginDir = await mkdtemp(join(tmpdir(), 'generator-joplin-'));
	});

	afterEach(async () => {
		await rm(pluginDir, { recursive: true, force: true });
	});

	test('should update the framework files without losing the plugin own content', async () => {
		const pluginPackage = {
			name: 'joplin-plugin-existing',
			version: '2.3.4',
			scripts: {
				dist: 'old-dist-command',
				lint: 'eslint .',
			},
			license: 'Apache-2.0',
			keywords: ['joplin-plugin', 'custom'],
			dependencies: {
				'left-pad': '1.3.0',
			},
			devDependencies: {
				'@codemirror/view': '6.22.2',
				'webpack': '^4.0.0',
			},
		};

		await writePluginFile('package.json', JSON.stringify(pluginPackage));
		await writePluginFile('.gitignore', 'dist/\n.env\n');
		await writePluginFile('.npmignore', 'my-private-dir/\n');
		await writePluginFile('README.md', 'My readme');
		await writePluginFile('src/index.ts', '// My plugin');
		await writePluginFile('src/manifest.json', '{"id":"com.example.existing"}');
		await writePluginFile('plugin.config.json', '{"extraScripts":["worker.ts"]}');
		await writePluginFile('webpack.config.js', '// Old config');

		await execFileAsync(process.execPath, [join(__dirname, '../../tools/runUpdate.js'), pluginDir]);

		const templatePackage = JSON.parse(await readTemplate('package_TEMPLATE.json'));
		expect(JSON.parse(await readPluginFile('package.json'))).toEqual({
			...pluginPackage,
			scripts: {
				...templatePackage.scripts,
				lint: 'eslint .',
			},
			files: templatePackage.files,
			devDependencies: {
				...templatePackage.devDependencies,
				'@codemirror/view': '6.22.2',
			},
		});

		for (const [path, ownEntry] of [['.gitignore', '.env'], ['.npmignore', 'my-private-dir/']]) {
			const entries = (await readPluginFile(path)).split('\n');
			const templateEntries = (await readTemplate(`${path}_TEMPLATE`)).trim().split('\n');
			expect(entries).toEqual(expect.arrayContaining([ownEntry, ...templateEntries]));
		}

		expect(await readPluginFile('README.md')).toBe('My readme');
		expect(await readPluginFile('src/index.ts')).toBe('// My plugin');
		expect(await readPluginFile('src/manifest.json')).toBe('{"id":"com.example.existing"}');
		expect(await readPluginFile('plugin.config.json')).toBe('{"extraScripts":["worker.ts"]}');

		for (const path of ['webpack.config.js', 'tsconfig.json', 'api/index.ts', 'script/publish/index.ts']) {
			expect(await readPluginFile(path)).toBe(await readTemplate(path));
		}
	});

});
