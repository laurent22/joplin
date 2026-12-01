import { _ } from './locale';
import markdownUtils from './markdownUtils';
import Folder from './models/Folder';
import Note from './models/Note';
import Setting from './models/Setting';
import getTrashFolderId from './services/trash/getTrashFolderId';
import { basename } from '@joplin/utils/path';

export interface EnexConversionStats {
	missingResources: number;
	encryptedBlocks: number;
	unsupportedTags: Map<string, number>;
}

export const newConversionStats = (): EnexConversionStats => ({
	missingResources: 0,
	encryptedBlocks: 0,
	unsupportedTags: new Map(),
});

export interface ReportNoteRef {
	id: string;
	title: string;
}

export type ReimportOutcome = 'updated' | 'overwritten' | 'kept' | 'both' | 'trashed' | 'locked' | 'ambiguous' | 'duplicates' | 'possiblyRenamed';

interface NoteCount {
	note: ReportNoteRef;
	count: number;
}

interface OutcomeEntry {
	note: ReportNoteRef;
	related: ReportNoteRef[];
}

const noteLink = (note: ReportNoteRef) => `[${markdownUtils.escapeTitleText(note.title)}](:/${note.id})`;

export class EnexImportReport {

	private failures_: { what: string; message: string }[] = [];
	private missingResources_: NoteCount[] = [];
	private encryptedBlocks_: NoteCount[] = [];
	private unsupportedTags_ = new Map<string, number>();
	private unresolvedLinks_: ReportNoteRef[] = [];
	private outcomes_ = new Map<ReimportOutcome, OutcomeEntry[]>();
	private isReimport_ = false;
	private newNoteCount_ = 0;

	public addFailure(what: string, error: Error) {
		this.failures_.push({ what, message: error.message });
	}

	public addConversionStats(note: ReportNoteRef, stats: EnexConversionStats) {
		if (stats.missingResources > 0) this.missingResources_.push({ note, count: stats.missingResources });
		if (stats.encryptedBlocks > 0) this.encryptedBlocks_.push({ note, count: stats.encryptedBlocks });
		for (const [tag, count] of stats.unsupportedTags) {
			this.unsupportedTags_.set(tag, (this.unsupportedTags_.get(tag) ?? 0) + count);
		}
	}

	public setUnresolvedLinks(notes: ReportNoteRef[]) {
		this.unresolvedLinks_ = notes;
	}

	public addReimportOutcome(outcome: ReimportOutcome, note: ReportNoteRef, related: ReportNoteRef[] = []) {
		if (!this.outcomes_.has(outcome)) this.outcomes_.set(outcome, []);
		this.outcomes_.get(outcome).push({ note, related });
	}

	public addNewNote() {
		this.newNoteCount_++;
	}

	public markReimport() {
		this.isReimport_ = true;
	}

	public isEmpty() {
		return !this.isReimport_ &&
			!this.failures_.length &&
			!this.missingResources_.length &&
			!this.encryptedBlocks_.length &&
			!this.unsupportedTags_.size &&
			!this.unresolvedLinks_.length &&
			!this.outcomes_.size;
	}

	public toMarkdown() {
		const output: string[] = [];

		const addSection = (title: string, lines: string[]) => {
			if (!lines.length) return;
			output.push(`## ${title}`, '', ...lines.map(l => `- ${l}`), '');
		};

		const addOutcomeSection = (outcome: ReimportOutcome, title: string) => {
			addSection(title, (this.outcomes_.get(outcome) ?? []).map(({ note, related }) => {
				return [noteLink(note), ...related.map(noteLink)].join(related.length ? ' – ' : '');
			}));
		};

		const updated = this.outcomes_.get('updated')?.length ?? 0;
		if (updated || this.isReimport_) output.push(_('Notes updated in place: %d', updated), '');
		if (this.isReimport_) output.push(_('Notes imported as new: %d', this.newNoteCount_), '');

		addSection(_('Failed'), this.failures_.map(f => `${f.what}: ${f.message}`));
		addSection(_('Missing attachments'), this.missingResources_.map(m => `${noteLink(m.note)}: ${m.count}`));
		addSection(_('Encrypted blocks'), this.encryptedBlocks_.map(m => `${noteLink(m.note)}: ${m.count}`));
		addSection(_('Unsupported elements'), [...this.unsupportedTags_].map(([tag, count]) => `\`${tag}\`: ${count}`));
		addSection(_('Unresolved note links'), this.unresolvedLinks_.map(noteLink));
		addOutcomeSection('kept', _('Changed in Joplin – kept'));
		addOutcomeSection('overwritten', _('Overwritten'));
		addOutcomeSection('both', _('Kept both'));
		addOutcomeSection('trashed', _('In the trash – not updated'));
		addOutcomeSection('locked', _('Locked – not updated'));
		addOutcomeSection('ambiguous', _('Several matches – imported as new'));
		addOutcomeSection('duplicates', _('Several matches – one updated'));
		addOutcomeSection('possiblyRenamed', _('Possibly renamed'));

		return output.join('\n').trim();
	}

}

const existingFolderId = async (ids: string[]) => {
	for (const id of ids) {
		if (!id || id === getTrashFolderId() || id === Folder.conflictFolderId()) continue;
		const folder = await Folder.load(id, { fields: ['id', 'deleted_time'] });
		if (folder && !folder.deleted_time) return folder.id;
	}
	return null;
};

export const saveImportReport = async (report: EnexImportReport, sourcePath: string, folderIdCandidates: string[]) => {
	if (report.isEmpty()) return null;

	const parentId = await existingFolderId([Setting.value('sync.10.inboxId'), ...folderIdCandidates]) ?? (await Folder.defaultFolder())?.id;

	return Note.save({
		title: `${_('Import report')}: ${basename(sourcePath)}`,
		body: report.toMarkdown(),
		parent_id: parentId,
	});
};
