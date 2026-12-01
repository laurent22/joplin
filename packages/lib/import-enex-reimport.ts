import Note from './models/Note';
import { NoteEntity } from './services/database/types';

export type ChangedNoteAction = 'keep' | 'overwrite' | 'both';

export type OnChangedNote = (existing: NoteEntity, incoming: NoteEntity)=> Promise<ChangedNoteAction>;

export type ReimportMatch =
	{ type: 'none'; renamedCandidates: NoteEntity[] } |
	{ type: 'unchanged'; existing: NoteEntity; duplicates: NoteEntity[] } |
	{ type: 'changed' | 'trashed' | 'locked'; existing: NoteEntity } |
	{ type: 'ambiguous'; candidates: NoteEntity[] };

export type ReimportPlan =
	{ kind: 'create'; outcome: 'both' | 'ambiguous' | 'possiblyRenamed' | null; related: NoteEntity[] } |
	{ kind: 'update'; outcome: 'updated' | 'overwritten'; existing: NoteEntity; duplicates: NoteEntity[] } |
	{ kind: 'skip'; outcome: 'kept' | 'trashed' | 'locked'; existing: NoteEntity };

export class EnexReimportIndex {

	private notesByCreatedTime_ = new Map<number, NoteEntity[]>();
	private liveNoteIdsByTitle_ = new Map<string, string[]>();

	public constructor(notes: NoteEntity[]) {
		for (const note of notes) {
			if (!this.notesByCreatedTime_.has(note.user_created_time)) this.notesByCreatedTime_.set(note.user_created_time, []);
			this.notesByCreatedTime_.get(note.user_created_time).push(note);

			if (note.deleted_time || note.is_locked) continue;
			if (!this.liveNoteIdsByTitle_.has(note.title)) this.liveNoteIdsByTitle_.set(note.title, []);
			this.liveNoteIdsByTitle_.get(note.title).push(note.id);
		}
	}

	public static async create() {
		return new EnexReimportIndex(await Note.allImportedFromEvernote());
	}

	public match(title: string, createdTime: number, updatedTime: number, markupLanguage: number): ReimportMatch {
		const sameTime = this.notesByCreatedTime_.get(createdTime) ?? [];
		const matches = sameTime.filter(n => n.title === title);
		const live = matches.filter(n => !n.deleted_time);
		// Converting a note to Markdown keeps user_updated_time
		const isUnchanged = (n: NoteEntity) => !n.is_locked && n.user_updated_time === updatedTime && n.markup_language === markupLanguage;

		if (!live.length) {
			if (matches.length) return { type: 'trashed', existing: matches[0] };
			return { type: 'none', renamedCandidates: sameTime.filter(n => !n.deleted_time) };
		}

		if (live.length > 1) {
			// Several unchanged notes come from importing the same file twice. Updating one of them
			// instead of importing a new note keeps every re-import from adding another copy.
			const [existing, ...duplicates] = live.filter(isUnchanged).sort((a, b) => a.id < b.id ? -1 : 1);
			if (existing) return { type: 'unchanged', existing, duplicates };
			return { type: 'ambiguous', candidates: live };
		}

		const existing = live[0];
		if (existing.is_locked) return { type: 'locked', existing };
		if (isUnchanged(existing)) return { type: 'unchanged', existing, duplicates: [] };
		return { type: 'changed', existing };
	}

	// Used for note links when the target isn't part of this import, for example after a
	// directory import when only one file is imported again.
	public liveNoteIdsByTitle(title: string) {
		return this.liveNoteIdsByTitle_.get(title) ?? [];
	}

}

export const planReimport = async (match: ReimportMatch, incoming: NoteEntity, onChangedNote: OnChangedNote|undefined): Promise<ReimportPlan> => {
	if (match.type === 'none') return { kind: 'create', outcome: match.renamedCandidates.length ? 'possiblyRenamed' : null, related: match.renamedCandidates };
	if (match.type === 'ambiguous') return { kind: 'create', outcome: 'ambiguous', related: match.candidates };
	if (match.type === 'unchanged') return { kind: 'update', outcome: 'updated', existing: match.existing, duplicates: match.duplicates };
	if (match.type === 'trashed' || match.type === 'locked') return { kind: 'skip', outcome: match.type, existing: match.existing };

	const existing = await Note.load(match.existing.id);
	const action = onChangedNote ? await onChangedNote(existing, { title: incoming.title, body: incoming.body, markup_language: incoming.markup_language }) : 'both';
	if (action === 'keep') return { kind: 'skip', outcome: 'kept', existing };
	if (action === 'overwrite') return { kind: 'update', outcome: 'overwritten', existing, duplicates: [] };
	return { kind: 'create', outcome: 'both', related: [existing] };
};

const updatedFields = ['body', 'markup_language', 'source', 'source_url', 'author', 'latitude', 'longitude', 'altitude', 'is_todo', 'todo_due', 'todo_completed'] as const;

export const updateNoteFromEnex = async (existingId: string, incoming: NoteEntity) => {
	const note: NoteEntity = {
		id: existingId,
		user_updated_time: incoming.updated_time,
		updated_time: Date.now(),
	};
	for (const field of updatedFields) {
		if (incoming[field] !== undefined) (note as Record<string, unknown>)[field] = incoming[field];
	}
	await Note.save(note, { autoTimestamp: false });
};
