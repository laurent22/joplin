export default () => {
	return [
		`CREATE TABLE note_links (
			id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
			note_id TEXT NOT NULL,
			target_note_id TEXT NOT NULL
		)`,
		'CREATE INDEX note_links_note_id ON note_links (note_id)',
		'CREATE INDEX note_links_target_note_id ON note_links (target_note_id)',
	];
};
