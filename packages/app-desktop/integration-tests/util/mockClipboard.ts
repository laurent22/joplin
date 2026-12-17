import { ElectronApplication, Locator } from '@playwright/test';
import { expect } from './test';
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
	// Additional content, by MIME type
	otherFormats?: Record<string, string>;
}

// Replaces the main-process Electron clipboard API with an in-memory mock.
// Note: Clipboard events (e.g. from Ctrl+C) still use the system clipboard.
const mockClipboard = async (electronApp: ElectronApplication, content: MockClipboardContent) => {
	await electronApp.evaluate(({ clipboard, ClipboardItem, nativeImage }, content) => {
		const toData = ({ text, html, image, otherFormats }: MockClipboardContent) => {
			let loadedImage;
			if (image?.path) {
				loadedImage = nativeImage.createFromPath(image.path);
			} else if (image?.dataUri) {
				loadedImage = nativeImage.createFromDataURL(image.dataUri);
			}
			const formats: Record<string, string|Blob> = {
				...(loadedImage ? { 'image/png': new Blob([loadedImage.toPNG() as BlobPart], { type: 'image/png' }) } : {}),
				...(text !== undefined ? { 'text/plain': text } : {}),
				...(html !== undefined ? { 'text/html': html } : {}),
				...otherFormats,
			};
			// new ClipboardItem fails if formats is empty
			return Object.keys(formats).length ? [new ClipboardItem(formats)] : [];
		};

		let data = toData(content as MockClipboardContent);
		clipboard.read = async () => {
			return [...data];
		};
		clipboard.readText = async () => {
			const textItem = data.find(item => item.types.includes('text/plain'));
			if (!textItem) return '';
			return (await textItem.getType('text/plain')).text();
		};
		clipboard.writeText = (text) => clipboard.write([new ClipboardItem({ 'text/plain': text })]);
		clipboard.write = async (items) => {
			data = [...items];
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
