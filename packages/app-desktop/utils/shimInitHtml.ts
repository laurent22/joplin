import shim, { ClipboardData, ClipboardReadOptions } from '@joplin/lib/shim';
import { shimInit, ShimInitOptions } from '@joplin/lib/shim-init-node';
import bridge from '../services/bridge';

const shimInitHtml = (options: ShimInitOptions) => {
	shimInit(options);

	shim.clipboard.read = async (options: ClipboardReadOptions) => {
		const { formats, text, html, image } = await bridge().clipboardApi.read(options);
		return {
			formats,
			text,
			html,
			image: image ? new Blob([image.array], { type: image.type }) : undefined,
		};
	};
	shim.clipboard.write = async ({ text, html, image }: ClipboardData) => {
		await bridge().clipboardApi.write({
			text,
			html,
			image: image ? { array: new Uint8Array(await image.arrayBuffer()), type: image.type } : undefined,
		});
	};
};

export default shimInitHtml;
