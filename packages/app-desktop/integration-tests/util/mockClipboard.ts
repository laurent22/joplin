import { ElectronApplication, Locator } from '@playwright/test';
import { expect } from './test';
import { type Data as ElectronClipboardData } from 'electron';
import type shim from '@joplin/lib/shim';

interface ExtendedWindow extends Window {
	joplin: {
		shim: typeof shim;
	};
}

declare const window: ExtendedWindow;

type ImageData = {
	dataUri: string;
	path?: undefined;
} | {
	path: string;
	dataUri?: undefined;
};

export interface MockClipboardContent {
	text?: string;
	html?: string;
	image?: ImageData;
}

// Replaces the main-process Electron clipboard API with an in-memory mock.
// Note: Clipboard events (e.g. from Ctrl+C) still use the system clipboard.
const mockClipboard = async (electronApp: ElectronApplication, content: MockClipboardContent) => {
	await electronApp.evaluate(({ clipboard, nativeImage }, content) => {
		const toData = ({ text, html, image }: MockClipboardContent): ElectronClipboardData => {
			let loadedImage;
			if (image?.path) {
				loadedImage = nativeImage.createFromPath(image.path);
			} else if (image?.dataUri) {
				loadedImage = nativeImage.createFromDataURL(image.dataUri);
			}
			return {
				text,
				html,
				image: loadedImage,
			};
		};

		let data = toData(content as MockClipboardContent);
		clipboard.availableFormats = () => [
			...(data.text !== undefined ? ['text/plain'] : []),
			...(data.html !== undefined ? ['text/html'] : []),
			...(data.image && !data.image.isEmpty() ? ['image/png'] : []),
		];
		clipboard.readText = () => data.text ?? '';
		clipboard.readHTML = () => data.html ?? '';
		clipboard.readImage = () => data.image ?? nativeImage.createEmpty();
		clipboard.write = (newData) => {
			data = { ...newData };
		};
		clipboard.writeText = (text) => {
			data = { text };
		};
	}, content);

	return {
		expectClipboardToMatch: async (text: string) => {
			await expect.poll(async () => {
				return await electronApp.evaluate(({ clipboard }) => clipboard.readText());
			}).toBe(text);
		},
		sendPasteEvent: async (element: Locator) => {
			await element.evaluate(async (element) => {
				const clipboard = await window.joplin.shim.clipboard.read({ text: true, image: true, html: true });

				const clipboardData = new DataTransfer();
				if (clipboard.text) {
					clipboardData.setData('text/plain', clipboard.text);
				}
				if (clipboard.html) {
					clipboardData.setData('text/html', clipboard.html);
				}
				if (clipboard.image) {
					let extension = clipboard.image.type === 'image/png' ? '.png' : '';
					if (clipboard.image.type === 'image/jpeg') {
						extension = '.jpg';
					}

					clipboardData.items.add(
						new File([clipboard.image], `image${extension}`, { type: clipboard.image.type }),
					);
				}
				element.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
			});
		},
	};
};

export default mockClipboard;
