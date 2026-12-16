import { test, expect } from './util/test';
import MainScreen from './models/MainScreen';
import mockClipboard from './util/mockClipboard';
import mockContextMenu from './util/mockContextMenu';

test.describe('clipboard', () => {
	test('should support cut, copy and paste from the context menu of text inputs', async ({ mainWindow, electronApp }) => {
		const mainScreen = await new MainScreen(mainWindow).setup();
		await mainScreen.createNewNote('Test note');
		const { expectClipboardToMatch } = await mockClipboard(electronApp, { text: 'Initial' });
		const contextMenu = await mockContextMenu(electronApp);

		const titleInput = mainScreen.noteEditor.noteTitleInput;
		const rightClickTitle = () => titleInput.click({ button: 'right', position: { x: 5, y: 5 } });

		await titleInput.selectText();
		await rightClickTitle();
		await contextMenu.clickItem({ id: 'copy' });
		await expectClipboardToMatch('Test note');

		await mockClipboard(electronApp, { text: 'Initial' });
		await rightClickTitle();
		await contextMenu.clickItem({ id: 'cut' });
		await expectClipboardToMatch('Test note');
		await expect(titleInput).toHaveValue('');

		await rightClickTitle();
		await contextMenu.clickItem({ id: 'paste' });
		await expect(titleInput).toHaveValue('Test note');
	});

	test('should support cut from the Rich Text Editor context menu', async ({ mainWindow, electronApp }) => {
		const mainScreen = await new MainScreen(mainWindow).setup();
		await mainScreen.createNewNote('Test note');
		const richTextEditor = await mainScreen.noteEditor.showRichTextEditor();
		await richTextEditor.typeText('Cut this');

		const { expectClipboardToMatch } = await mockClipboard(electronApp, { text: 'Initial' });
		const contextMenu = await mockContextMenu(electronApp);

		const paragraph = richTextEditor.body.getByText('Cut this');
		await paragraph.selectText();
		await paragraph.click({ button: 'right' });
		await contextMenu.clickItem({ label: 'Cut' });

		await expectClipboardToMatch('Cut this');
		await expect(richTextEditor.body).not.toContainText('Cut this');
	});
});
