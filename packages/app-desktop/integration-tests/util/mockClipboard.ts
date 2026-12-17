import { ElectronApplication, Locator } from '@playwright/test';
import { expect } from './test';
import type { NativeImage, ClipboardItem } from 'electron';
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
	await electronApp.evaluate(({ clipboard, ClipboardItem, nativeImage }, content) => {
		type ClipboardData = {
			text?: string;
			html?: string;
			image?: NativeImage;
		};

		const toData = ({ text, html, image }: MockClipboardContent): ClipboardData => {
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
		clipboard.read = async () => {
			const items: ClipboardItem[] = [];
			if (data.image) {
				const image: NativeImage = data.image;
				items.push(
					new ClipboardItem({ 'image/png': new Blob([image.toPNG() as BlobPart], { type: 'image/png' }) }),
				);
			}
			if (data.text || data.html) {
				items.push(
					new ClipboardItem({
						'text/plain': new Blob([data.text], { type: 'text/plain' }),
						'text/html': new Blob([data.html], { type: 'text/html' }),
					}),
				);
			}
			return items;
		};
		clipboard.readText = async () => data.text;
		clipboard.writeText = (text) => clipboard.write([new ClipboardItem({ 'text/plain': text })]);
		clipboard.write = async (items) => {
			data = {};
			for (const item of items) {
				const storeTextFormat = async (type: 'text'|'html') => {
					const mime = type === 'text' ? 'text/plain' : 'text/html';
					const text = await (await item.getType(mime)).text();
					data[type] = text;
				};
				await storeTextFormat('text');
				await storeTextFormat('html');

				for (const type of ['image/png', 'image/jpg'] as const) {
					if (item.types.includes(type)) {
						const blob = await item.getType(type);
						data.image = nativeImage.createFromBuffer(Buffer.from(await blob.arrayBuffer()));
						break;
					}
				}
			}
		};
		clipboard.writeText = async (text) => {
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
