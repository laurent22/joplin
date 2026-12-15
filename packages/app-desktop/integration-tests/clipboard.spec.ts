import { test, expect } from './util/test';
import MainScreen from './models/MainScreen';
import mockClipboard from './util/mockClipboard';
import mockContextMenu from './util/mockContextMenu';
import type shim from '@joplin/lib/shim';

interface ExtendedWindow extends Window {
	joplin: {
		shim: typeof shim;
	};
}

declare const window: ExtendedWindow;

// Uses a mock clipboard. Covers transferring clipboard data between the renderer and the main process.
test.describe('clipboard', () => {
	test('should read and write text and HTML', async ({ mainWindow, electronApp }) => {
		await new MainScreen(mainWindow).setup();
		const { expectClipboardToMatch } = await mockClipboard(electronApp, { text: 'Initial' });

		const result = await mainWindow.evaluate(async () => {
			const clipboard = window.joplin.shim.clipboard;
			const initialText = await clipboard.readText();
			const initialHtml = await clipboard.readHTML();
			await clipboard.write({ text: 'Test', html: '<b>Test</b>' });
			const { formats, text, html } = await clipboard.read({ text: true, html: true });
			return { initialText, initialHtml, formats, text, html };
		});

		expect(result).toEqual({
			initialText: 'Initial',
			initialHtml: '',
			formats: ['text/plain', 'text/html'],
			text: 'Test',
			html: '<b>Test</b>',
		});
		await expectClipboardToMatch('Test');
	});

	test('should read and write images', async ({ mainWindow, electronApp }) => {
		await new MainScreen(mainWindow).setup();
		await mockClipboard(electronApp, { text: 'Initial' });

		const result = await mainWindow.evaluate(async () => {
			const clipboard = window.joplin.shim.clipboard;
			const canvas = document.createElement('canvas');
			canvas.width = 3;
			canvas.height = 2;
			canvas.getContext('2d').fillRect(0, 0, 3, 2);
			const png = await new Promise<Blob>(resolve => canvas.toBlob(resolve, 'image/png'));
			await clipboard.writeImage(png);

			const { formats, image } = await clipboard.read({ image: true });
			const bitmap = await createImageBitmap(image);
			return {
				formats,
				isBlob: image instanceof Blob,
				type: image.type,
				size: [bitmap.width, bitmap.height],
				imageWithoutIncludeImage: (await clipboard.read({ })).image,
			};
		});

		expect(result).toEqual({
			formats: ['image/png'],
			isBlob: true,
			type: 'image/png',
			size: [3, 2],
			imageWithoutIncludeImage: undefined,
		});
	});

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
