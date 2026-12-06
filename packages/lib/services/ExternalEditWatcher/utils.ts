/* eslint-disable import/prefer-default-export */

import { splitCommandString } from '@joplin/utils';
import { spawn, SpawnOptions } from 'child_process';
import Logger from '@joplin/utils/Logger';
import Setting from '../../models/Setting';
import { basename, fileExtension, friendlySafeFilename } from '../../path-utils';
import shim from '../../shim';
import { _ } from '../../locale';

const logger = Logger.create('ExternalEditWatcher/utils');

const maxFilenameTitleLength = 50;

// friendlySafeFilename lets these through: C1 controls, line/paragraph separators, BOM, and bidi
// controls, which could make a filename display differently from what it is.
const invisibleOrSpoofingChars = /[\u007F-\u009F\u200E\u200F\u2028\u2029\u202A-\u202E\u2066-\u2069\uFEFF]/g;

const windowsDeviceName = /^(CON|PRN|AUX|NUL|COM[0-9\u00B9\u00B2\u00B3]|LPT[0-9\u00B9\u00B2\u00B3]|CONIN\$|CONOUT\$)$/i;

export const noteFilenameIdToken = (noteId: string, short: boolean) => {
	const safeId = noteId.replace(/[^0-9a-zA-Z]/g, '');
	return short ? safeId.substring(0, 7) : safeId;
};

export const noteFilename = (title: string, idToken: string) => {
	const safeTitle = friendlySafeFilename((title || '').replace(invisibleOrSpoofingChars, ''), Infinity);
	// Truncate by code point so that a surrogate pair (e.g. an emoji) is never split, and strip
	// leading dots so the file isn't hidden.
	const truncatedTitle = Array.from(safeTitle).slice(0, maxFilenameTitleLength).join('').replace(/^[\s.]+|[\s.]+$/g, '');
	const filename = `${(truncatedTitle || _('Untitled')).replace(/\s/g, '_')}_${idToken}.md`;
	// Windows reserves device names followed by any extension, so "aux.notes_abc1234.md" is invalid
	return windowsDeviceName.test(filename.split('.')[0]) ? `_${filename}` : filename;
};

// The id token has no underscore, so the last one before ".md" marks its start even if the title has some
export const noteFilenameToIdToken = (path: string) => {
	const match = basename(path).match(/_([0-9a-zA-Z]+)\.md$/);
	return match ? match[1] : null;
};

const spawnCommand = async (path: string, args: string[], options: SpawnOptions) => {
	return new Promise((resolve, reject) => {
		// App bundles need to be opened using the `open` command.
		// Additional args can be specified after --args, and the
		// -n flag is needed to ensure that the app is always launched
		// with the arguments. Without it, if the app is already opened,
		// it will just bring it to the foreground without opening the file.
		// So the full command is:
		//
		// open -n /path/to/editor.app --args -app-flag -bla /path/to/file.md
		//
		if (shim.isMac() && fileExtension(path) === 'app') {
			args = args.slice();
			args.splice(0, 0, '--args');
			args.splice(0, 0, path);
			args.splice(0, 0, '-n');
			path = 'open';
		}

		const wrapError = (error: Error | null) => {
			if (!error) return error;
			const msg = error.message ? [error.message] : [];
			msg.push(`Command was: "${path}" ${args.join(' ')}`);
			error.message = msg.join('\n\n');
			return error;
		};

		try {
			const subProcess = spawn(path, args, options);

			const iid = shim.setInterval(() => {
				if (subProcess && subProcess.pid) {
					logger.debug(`Started editor with PID ${subProcess.pid}`);
					shim.clearInterval(iid);
					resolve(null);
				}
			}, 100);

			subProcess.on('error', (error: Error) => {
				shim.clearInterval(iid);
				reject(wrapError(error));
			});
		} catch (error) {
			throw wrapError(error);
		}
	});
};

const textEditorCommand = () => {
	const editorCommand = Setting.value('editor');
	if (!editorCommand) return null;

	const s = splitCommandString(editorCommand, { handleEscape: false });
	const path = s.splice(0, 1);
	if (!path.length) throw new Error(`Invalid editor command: ${editorCommand}`);

	return {
		path: path[0],
		args: s,
	};
};

interface ExternalBridge {
	openItem(filePath: string): void;
}

export const openFileWithExternalEditor = async (filePath: string, bridge: ExternalBridge) => {
	const cmd = textEditorCommand();
	if (!cmd) {
		bridge.openItem(filePath);
	} else {
		cmd.args.push(filePath);
		await spawnCommand(cmd.path, cmd.args, { detached: true });
	}
};
