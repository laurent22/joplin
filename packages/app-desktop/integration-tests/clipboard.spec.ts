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
		await contextMenu.clickItem('copy');
		await expectClipboardToMatch('Test note');

		await mockClipboard(electronApp, { text: 'Initial' });
		await rightClickTitle();
		await contextMenu.clickItem('cut');
		await expectClipboardToMatch('Test note');
		await expect(titleInput).toHaveValue('');

		await rightClickTitle();
		await contextMenu.clickItem('paste');
		await expect(titleInput).toHaveValue('Test note');
	});
});
