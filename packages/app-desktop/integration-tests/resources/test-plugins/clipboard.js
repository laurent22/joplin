// Allows referencing the Joplin global:
/* eslint-disable no-undef */

// Allows the `joplin-manifest` block comment:
/* eslint-disable multiline-comment-style */

/* joplin-manifest:
{
	"id": "org.joplinapp.plugins.example.clipboard",
	"manifest_version": 1,
	"app_min_version": "3.1",
	"name": "JS Bundle test",
	"description": "JS Bundle Test plugin",
	"version": "1.0.0",
	"author": "",
	"homepage_url": "https://joplinapp.org"
}
*/

// 1px semi-transparent blue pixel
const pngDataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4AWJiYDjeAAAAAP//q571QwAAAAZJREFUAwACHQFKh4cKCQAAAABJRU5ErkJggg==';

joplin.plugins.register({
	onStart: async function() {
		await joplin.commands.register({
			name: 'testClipboardApi',
			label: 'testClipboardApi',
			execute: async () => {
				const clipboard = joplin.clipboard;
				const results = {};
				// Report errors in the results, rather than failing the command, to make test failures easier to debug
				const run = async (name, callback) => {
					try {
						results[name] = await callback();
					} catch (error) {
						results[name] = `Error: ${error}`;
					}
				};

				await run('initialText', () => clipboard.readText());
				await run('text', async () => {
					await clipboard.writeText('Test text');
					return clipboard.readText();
				});
				await run('html', async () => {
					await clipboard.writeHtml('<b>Test</b>');
					return clipboard.readHtml();
				});
				await run('textAndHtmlFormats', async () => {
					await clipboard.write({ text: 'Text', html: '<i>HTML</i>' });
					return clipboard.availableFormats();
				});
				await run('image', async () => {
					await clipboard.writeImage(pngDataUrl);
					const dataUrl = await clipboard.readImage();
					return {
						formats: await clipboard.availableFormats(),
						isPngDataUrl: /^data:image\/png;base64,[A-Za-z0-9+/]+=*$/.test(dataUrl),
					};
				});

				await joplin.commands.execute('editor.setText', JSON.stringify(results));
			},
		});
	},
});
