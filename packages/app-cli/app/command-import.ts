import BaseCommand from './base-command';
import InteropService from '@joplin/lib/services/interop/InteropService';
import { ModelType } from '@joplin/lib/BaseModel';
const { cliUtils } = require('./cli-utils.js');
import app from './app';
import { _ } from '@joplin/lib/locale';
import { ImportModuleOutputFormat, ImportOptions } from '@joplin/lib/services/interop/types';
import { unique } from '@joplin/lib/array';
import Folder from '@joplin/lib/models/Folder';
import { isRecoverableError } from '@joplin/lib/import-enex';
import { ChangedNoteAction } from '@joplin/lib/import-enex-reimport';

const changedNoteActions: ChangedNoteAction[] = ['keep', 'overwrite', 'both'];

class Command extends BaseCommand {
	public override usage() {
		return 'import <path> [notebook]';
	}

	public override description() {
		return _('Imports data into Joplin.');
	}

	public override options() {
		const service = InteropService.instance();
		const formats = service
			.modules()
			.filter(m => m.type === 'importer')
			.map(m => m.format);

		return [
			['--format <format>', _('Source format: %s', ['auto'].concat(unique(formats)).join(', '))],
			['-f, --force', _('Do not ask for confirmation.')],
			['--output-format <output-format>', _('Output format: %s', 'md, html')],
			['--update', _('ENEX only: update the notes of an earlier import of the same files instead of importing them again.')],
			['--changed <action>', _('What to do with notes changed since the earlier import: %s. Default: %s.', 'keep, overwrite, both', 'both')],
		];
	}

	public override async action(args: { path: string; 'notebook'?: string; options: { format?: string; outputFormat?: string; update?: boolean; changed?: string } }) {
		let destinationFolder = await app().loadItem(ModelType.Folder, args.notebook);

		if (args.notebook && !destinationFolder) throw new Error(_('Cannot find "%s".', args.notebook));

		if (!destinationFolder) destinationFolder = await Folder.defaultFolder();

		const importOptions: ImportOptions = {};
		importOptions.path = args.path;
		importOptions.format = args.options.format ? args.options.format : 'auto';
		importOptions.destinationFolderId = destinationFolder ? destinationFolder.id : null;
		importOptions.reportFolderId = destinationFolder?.id;

		let lastProgress = '';

		// onProgress/onError supported by Enex import only

		importOptions.onProgress = progressState => {
			const line = [];
			line.push(_('Found: %d.', progressState.loaded));
			line.push(_('Created: %d.', progressState.created));
			if (progressState.updated) line.push(_('Updated: %d.', progressState.updated));
			if (progressState.skipped) line.push(_('Skipped: %d.', progressState.skipped));
			if (progressState.resourcesCreated) line.push(_('Resources: %d.', progressState.resourcesCreated));
			if (progressState.notesTagged) line.push(_('Tagged: %d.', progressState.notesTagged));
			lastProgress = line.join(' ');
			cliUtils.redraw(lastProgress);
		};

		importOptions.onError = error => {
			if (isRecoverableError(error)) {
				this.logger().warn(error);
				return;
			}

			const s = error.stack ? error.stack : error.toString();
			this.stdout(s);
		};

		if (args.options.outputFormat) importOptions.outputFormat = args.options.outputFormat as ImportModuleOutputFormat;

		const changedNoteAction = (args.options.changed ?? 'both') as ChangedNoteAction;
		if (!changedNoteActions.includes(changedNoteAction)) throw new Error(_('Invalid value for %s: %s', '--changed', args.options.changed));
		if (args.options.changed && !args.options.update) throw new Error(_('%s can only be used with %s.', '--changed', '--update'));
		importOptions.updateEarlierImport = !!args.options.update;
		let formatChangedCount = 0;
		importOptions.onChangedNote = async (existing, incoming) => {
			if (existing.markup_language !== incoming.markup_language) formatChangedCount++;
			return changedNoteAction;
		};

		app().gui().showConsole();
		this.stdout(_('Importing notes...'));
		const service = InteropService.instance();
		const result = await service.import(importOptions);
		result.warnings.map(w => this.stdout(w));
		cliUtils.redrawDone();
		if (lastProgress) this.stdout(_('The notes have been imported: %s', lastProgress));
		// A different output format makes every matched note count as changed, so the default "both" would duplicate them all
		if (formatChangedCount && changedNoteAction !== 'overwrite') this.stdout(_('%d notes were treated as changed because the earlier import used a different output format. Use the same %s as before to update them, or %s to replace them with the new format.', formatChangedCount, '--output-format', '--changed overwrite'));
	}
}

module.exports = Command;
