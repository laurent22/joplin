import { setupDatabaseAndSynchronizer, switchClient } from './testing/test-utils';
import { ChangedNoteAction, EnexReimportIndex, OnChangedNote, planReimport } from './import-enex-reimport';
import { NoteEntity } from './services/database/types';
import Folder from './models/Folder';
import Note from './models/Note';
import { MarkupToHtml } from '@joplin/renderer';

const row = (id: string, props: NoteEntity = {}) => ({
	id,
	title: 'Title',
	parent_id: 'folder',
	user_created_time: 100,
	user_updated_time: 200,
	deleted_time: 0,
	is_locked: 0,
	markup_language: MarkupToHtml.MARKUP_LANGUAGE_MARKDOWN,
	...props,
});

const incomingNote = { title: 'Title', body: 'Incoming', markup_language: MarkupToHtml.MARKUP_LANGUAGE_MARKDOWN };

describe('import-enex-reimport', () => {

	beforeEach(async () => {
		await setupDatabaseAndSynchronizer(1);
		await switchClient(1);
	});

	test.each<[string, NoteEntity[], Record<string, unknown>]>([
		['no note', [], { type: 'none', renamedCandidates: [] }],
		['an unchanged note', [row('a')], { type: 'unchanged', existing: { id: 'a' } }],
		['a changed note', [row('a', { user_updated_time: 300 })], { type: 'changed', existing: { id: 'a' } }],
		['a locked note', [row('a', { is_locked: 1 })], { type: 'locked', existing: { id: 'a' } }],
		['only a trashed note', [row('a', { deleted_time: 1 })], { type: 'trashed', existing: { id: 'a' } }],
		['a trashed and a live note', [row('a', { deleted_time: 1 }), row('b', { user_updated_time: 300 })], { type: 'changed', existing: { id: 'b' } }],
		['a note converted to another markup language', [row('a', { markup_language: MarkupToHtml.MARKUP_LANGUAGE_HTML })], { type: 'changed', existing: { id: 'a' } }],
		['two live notes, one unchanged', [row('a', { user_updated_time: 300 }), row('b')], { type: 'unchanged', existing: { id: 'b' }, duplicates: [] }],
		['two unchanged live notes', [row('b'), row('a'), row('c', { user_updated_time: 300 })], { type: 'unchanged', existing: { id: 'a' }, duplicates: [{ id: 'b' }] }],
		['two live notes, the unchanged one converted', [row('a', { user_updated_time: 300 }), row('b', { markup_language: MarkupToHtml.MARKUP_LANGUAGE_HTML })], { type: 'ambiguous', candidates: [{ id: 'a' }, { id: 'b' }] }],
		['two changed live notes', [row('a', { user_updated_time: 300 }), row('b', { user_updated_time: 400 })], { type: 'ambiguous', candidates: [{ id: 'a' }, { id: 'b' }] }],
		['two live notes, the unchanged one locked', [row('a', { user_updated_time: 300 }), row('b', { is_locked: 1 })], { type: 'ambiguous', candidates: [{ id: 'a' }, { id: 'b' }] }],
		['a note with another title', [row('a', { title: 'Other' }), row('b', { title: 'Trashed', deleted_time: 1 })], { type: 'none', renamedCandidates: [{ id: 'a' }] }],
		['a note with another created time', [row('a', { user_created_time: 101 })], { type: 'none', renamedCandidates: [] }],
	])('should match %s', (_label, rows, expected) => {
		expect(new EnexReimportIndex(rows).match('Title', 100, 200, MarkupToHtml.MARKUP_LANGUAGE_MARKDOWN)).toMatchObject(expected);
	});

	test.each<[ChangedNoteAction, Record<string, unknown>]>([
		['keep', { kind: 'skip', outcome: 'kept' }],
		['overwrite', { kind: 'update', outcome: 'overwritten' }],
		['both', { kind: 'create', outcome: 'both' }],
	])('should ask what to do with a changed note: %s', async (action, expected) => {
		const folder = await Folder.save({ title: 'folder' });
		const note = await Note.save({ title: 'Title', body: 'Edited', parent_id: folder.id });
		const calls: NoteEntity[][] = [];
		const onChangedNote: OnChangedNote = async (existing, incoming) => {
			calls.push([existing, incoming]);
			return action;
		};

		const plan = await planReimport({ type: 'changed', existing: { id: note.id, title: 'Title' } }, incomingNote, onChangedNote);

		expect(calls).toMatchObject([[{ id: note.id, body: 'Edited' }, incomingNote]]);
		expect(plan).toMatchObject(expected);
		const planNoteIds = plan.kind === 'create' ? plan.related.map(n => n.id) : [plan.existing.id];
		expect(planNoteIds).toEqual([note.id]);
	});

	it('should keep both versions of a changed note without a callback', async () => {
		const folder = await Folder.save({ title: 'folder' });
		const note = await Note.save({ title: 'Title', body: 'Edited', parent_id: folder.id });

		const plan = await planReimport({ type: 'changed', existing: { id: note.id, title: 'Title' } }, incomingNote, undefined);

		expect(plan).toMatchObject({ kind: 'create', outcome: 'both', related: [{ id: note.id }] });
	});

});
