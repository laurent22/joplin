import { CommandRuntime, CommandDeclaration } from '@joplin/lib/services/CommandService';
import shim from '@joplin/lib/shim';

export const declaration: CommandDeclaration = {
	name: 'copyToClipboard',
};

export const runtime = (): CommandRuntime => {
	return {
		execute: async (_context, content: string) => {
			if (!content || (typeof content !== 'string')) return;
			await shim.clipboard.writeText(content);
		},
	};
};
