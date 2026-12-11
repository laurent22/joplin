// Allows referencing the Joplin global:
/* eslint-disable no-undef */

// Allows the `joplin-manifest` block comment:
/* eslint-disable multiline-comment-style */

/* joplin-manifest:
{
	"id": "org.joplinapp.plugins.example.editorPluginInsertText",
	"manifest_version": 1,
	"app_min_version": "3.1",
	"name": "Editor plugin insert text test",
	"description": "Displays the text that the app inserts in the editor",
	"version": "1.0.0",
	"author": "",
	"homepage_url": "https://joplinapp.org"
}
*/

const escapeHtml = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

joplin.plugins.register({
	onStart: async function() {
		const editors = joplin.views.editors;

		await editors.register('test-insert-text-editor', {
			onSetup: async (viewHandle) => {
				const insertedTexts = [];
				const render = async () => {
					await editors.setHtml(
						viewHandle,
						`<code>Loaded!</code><pre id="inserted-text">${escapeHtml(insertedTexts.join('\n'))}</pre>`,
					);
				};

				await render();

				await editors.onInsertText(viewHandle, async event => {
					insertedTexts.push(event.text);
					await render();
				});
			},

			onActivationCheck: async _event => {
				return true;
			},
		});
	},
});
