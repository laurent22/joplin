/* eslint-disable multiline-comment-style */

import type { ClipboardApi, ClipboardData } from '../../../shim';
import { ClipboardContent } from './types';

interface ElectronNativeImageLike {
	createFromDataURL(dataUrl: string): { toPNG(): Buffer };
}

export default class JoplinClipboard {

	private clipboard_: ClipboardApi = null;
	private nativeImage_: ElectronNativeImageLike = null;

	public constructor(clipboardApi: ClipboardApi, electronNativeImage: ElectronNativeImageLike) {
		this.clipboard_ = clipboardApi;
		this.nativeImage_ = electronNativeImage;
	}

	public async readText(): Promise<string> {
		return this.clipboard_.readText();
	}

	public async writeText(text: string): Promise<void> {
		await this.clipboard_.writeText(text);
	}

	/** <span class="platform-desktop">desktop</span> */
	public async readHtml(): Promise<string> {
		return this.clipboard_.readHTML();
	}

	/** <span class="platform-desktop">desktop</span> */
	public async writeHtml(html: string): Promise<void> {
		await this.clipboard_.write({ html });
	}

	/**
	 * Returns the image in [data URL](https://developer.mozilla.org/en-US/docs/Web/HTTP/Basics_of_HTTP/Data_URIs) format.
	 *
	 * <span class="platform-desktop">desktop</span>
	 */
	public async readImage(): Promise<string> {
		const { image } = await this.clipboard_.read({ image: true });
		if (!image) return '';
		const base64 = Buffer.from(await image.arrayBuffer()).toString('base64');
		return `data:${image.type};base64,${base64}`;
	}

	/**
	 * Takes an image in [data URL](https://developer.mozilla.org/en-US/docs/Web/HTTP/Basics_of_HTTP/Data_URIs) format.
	 *
	 * <span class="platform-desktop">desktop</span>
	 */
	public async writeImage(dataUrl: string): Promise<void> {
		await this.clipboard_.writeImage(this.dataUrlToPng_(dataUrl));
	}

	/**
	 * Returns the list available formats (mime types).
	 *
	 * For example [ 'text/plain', 'text/html' ]
	 */
	public async availableFormats(): Promise<string[]> {
		return this.clipboard_.availableFormats();
	}

	/**
	 * Writes multiple formats to the clipboard simultaneously.
	 * This allows setting both text/plain and text/html at the same time.
	 *
	 * <span class="platform-desktop">desktop</span>
	 *
	 * @example
	 * ```typescript
	 * await joplin.clipboard.write({
	 *   text: 'Plain text version',
	 *   html: '<strong>HTML version</strong>'
	 * });
	 * ```
	 */
	public async write(content: ClipboardContent): Promise<void> {
		const clipboardData: ClipboardData = {};

		if (content.text !== undefined) {
			clipboardData.text = content.text;
		}

		if (content.html !== undefined) {
			clipboardData.html = content.html;
		}

		if (content.image !== undefined) {
			clipboardData.image = this.dataUrlToPng_(content.image);
		}

		// Only write to clipboard if there's actually data to write
		if (Object.keys(clipboardData).length > 0) {
			await this.clipboard_.write(clipboardData);
		}
	}

	private dataUrlToPng_(dataUrl: string) {
		if (!this.nativeImage_) throw new Error('Images are not supported on this platform');

		const png = this.nativeImage_.createFromDataURL(dataUrl).toPNG();
		return new Blob([png as Buffer<ArrayBuffer>], { type: 'image/png' });
	}

}
