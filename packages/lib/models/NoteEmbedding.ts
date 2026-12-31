import BaseModel from '../BaseModel';
import JoplinDatabase from '../JoplinDatabase';
import { NoteEmbeddingsMetaEntity } from '../services/database/types';

// Storage for per-note chunk embeddings.
//
// Metadata lives in `note_embeddings_meta` (regular SQLite table, migration
// 52). Vectors live in `note_embeddings_vec`, a sqlite-vec `vec0` virtual
// table created lazily when sqlite-vec is available. Joined by rowid.
// Vector methods throw if sqlite-vec is missing; metadata methods work
// regardless.

interface SaveChunk {
	chunkIndex: number;
	chunkText: string;
	vector: number[];
}

interface SimilarityResult {
	noteId: string;
	chunkIndex: number;
	chunkText: string;
	distance: number;
}

interface SimilaritySearchOptions {
	k: number;
	// Raw L2 distance from vec0 (caller converts to cosine if needed).
	maxDistance?: number;
	// Pre-resolved scope filter. Empty array = search nothing.
	noteIds?: string[];
}

const indexableNoteCondition = '(n.deleted_time IS NULL OR n.deleted_time = 0) AND (n.is_conflict IS NULL OR n.is_conflict = 0) AND n.is_locked = 0';
const maxVecK = 4096;
const staleDeleteBatchSize = 500;

export default class NoteEmbedding extends BaseModel {

	public static tableName() {
		return 'note_embeddings_meta';
	}

	public static modelType() {
		return BaseModel.TYPE_NOTE_EMBEDDING;
	}

	private static joplinDb(): JoplinDatabase {
		return this.db() as JoplinDatabase;
	}

	// Single source of truth for "can we use vector search?". Callers that
	// would otherwise throw (the indexer, search APIs) should gate on this and
	// no-op when it's false, so users on platforms without sqlite-vec don't
	// get a flood of failed-to-index errors.
	public static vectorSearchAvailable(): boolean {
		return this.joplinDb().sqliteVecAvailable();
	}

	private static requireVec() {
		if (!this.vectorSearchAvailable()) {
			throw new Error('Vector search is unavailable: sqlite-vec extension is not loaded on this platform');
		}
	}

	// Called lazily — CREATE VIRTUAL TABLE fails without sqlite-vec loaded.
	public static async ensureVecTable(dimension: number) {
		this.requireVec();
		await this.db().exec(
			`CREATE VIRTUAL TABLE IF NOT EXISTS note_embeddings_vec USING vec0(embedding FLOAT[${dimension}])`,
		);
	}

	public static async byNoteId(noteId: string): Promise<NoteEmbeddingsMetaEntity[]> {
		return this.db().selectAll<NoteEmbeddingsMetaEntity>(
			'SELECT * FROM note_embeddings_meta WHERE note_id = ? ORDER BY chunk_index ASC',
			[noteId],
		);
	}

	public static async countByNoteId(noteId: string): Promise<number> {
		const row = await this.db().selectOne(
			'SELECT COUNT(*) AS c FROM note_embeddings_meta WHERE note_id = ?',
			[noteId],
		) as { c: number } | null;
		return row?.c ?? 0;
	}

	public static async distinctNoteIdCount(): Promise<number> {
		const row = await this.db().selectOne(
			`SELECT COUNT(DISTINCT m.note_id) AS c
			 FROM note_embeddings_meta m
			 JOIN notes n ON n.id = m.note_id
			 WHERE ${indexableNoteCondition}`,
		) as { c: number } | null;
		return row?.c ?? 0;
	}

	// Indexable notes not yet embedded — drives the indexer's initial scan.
	// Ordered by primary key with an `afterNoteId` cursor so empty
	// or failing notes never stall the scan or hit SQLite's bind-parameter limit.
	public static async notYetIndexedNoteIds(limit: number, afterNoteId = ''): Promise<string[]> {
		const rows = await this.db().selectAll<{ id: string }>(
			`SELECT n.id FROM notes n
			 WHERE ${indexableNoteCondition}
			   AND n.id > ?
			   AND NOT EXISTS (SELECT 1 FROM note_embeddings_meta m WHERE m.note_id = n.id)
			 ORDER BY n.id ASC
			 LIMIT ?`,
			[afterNoteId, limit],
		);
		return rows.map(r => r.id);
	}

	// Vec-table delete is guarded by sqliteVecAvailable() AND vecTableExists()
	// because saveChunks creates the vec table lazily.
	private static async deleteMetaIds(ids: number[]) {
		if (!ids.length) return;
		const placeholders = ids.map(() => '?').join(',');
		const queries: { sql: string; params: (string|number)[] }[] = [
			{ sql: `DELETE FROM note_embeddings_meta WHERE id IN (${placeholders})`, params: ids },
		];
		if (this.joplinDb().sqliteVecAvailable() && await this.vecTableExists()) {
			queries.push({ sql: `DELETE FROM note_embeddings_vec WHERE rowid IN (${placeholders})`, params: ids });
		}
		await this.db().transactionExecBatch(queries);
	}

	public static async deleteByNoteId(noteId: string) {
		const rows = await this.db().selectAll<{ id: number }>(
			'SELECT id FROM note_embeddings_meta WHERE note_id = ?',
			[noteId],
		);
		await this.deleteMetaIds(rows.map(r => r.id));
	}

	// Removes embeddings whose source note was deleted, trashed, conflicted,
	// or locked without a matching change-feed purge (e.g. during initial scan
	// or after ItemChange pruning). Chunked to stay well under SQLite variable limits.
	public static async deleteOrphanedOrIneligible() {
		while (true) {
			const rows = await this.db().selectAll<{ id: number }>(
				`SELECT m.id
				 FROM note_embeddings_meta m
				 LEFT JOIN notes n ON n.id = m.note_id
				 WHERE n.id IS NULL
				   OR NOT (${indexableNoteCondition})
				 LIMIT ?`,
				[staleDeleteBatchSize],
			);
			if (!rows.length) break;
			await this.deleteMetaIds(rows.map(r => r.id));
		}

		// Also remove orphan vec0 rows whose metadata row was lost (e.g. crash mid-saveChunks).
		if (this.joplinDb().sqliteVecAvailable() && await this.vecTableExists()) {
			while (true) {
				const orphanVecRows = await this.db().selectAll<{ id: number }>(
					`SELECT v.rowid AS id
					 FROM note_embeddings_vec v
					 LEFT JOIN note_embeddings_meta m ON m.id = v.rowid
					 WHERE m.id IS NULL
					 LIMIT ?`,
					[staleDeleteBatchSize],
				);
				if (!orphanVecRows.length) break;
				const ids = orphanVecRows.map(r => r.id);
				const placeholders = ids.map(() => '?').join(',');
				await this.db().exec({
					sql: `DELETE FROM note_embeddings_vec WHERE rowid IN (${placeholders})`,
					params: ids,
				});
			}
		}
	}

	private static async vecTableExists(): Promise<boolean> {
		const row = await this.db().selectOne(
			'SELECT name FROM sqlite_master WHERE type=\'table\' AND name=\'note_embeddings_vec\'',
		) as { name: string } | null;
		return !!row;
	}

	// Replaces every chunk for a note. modelId is stored per row so a future
	// model change can trigger a re-index. Not wrapped in a transaction: a
	// mid-save crash leaves a partial set, but the indexer reprocesses via
	// the ItemChange cursor and saveChunks begins by clearing the note.
	public static async saveChunks(noteId: string, modelId: string, chunks: SaveChunk[]) {
		this.requireVec();
		if (chunks.length === 0) {
			await this.deleteByNoteId(noteId);
			return;
		}

		const dimension = chunks[0].vector.length;
		for (const chunk of chunks) {
			if (chunk.vector.length !== dimension) {
				throw new Error(`All vectors for a note must have the same dimension. Got ${chunk.vector.length}, expected ${dimension}`);
			}
		}

		await this.ensureVecTable(dimension);
		await this.deleteByNoteId(noteId);

		const now = Date.now();
		for (const chunk of chunks) {
			// Use RETURNING id so concurrent writes on the shared SQLite connection
			// (e.g. fire-and-forget ItemChange.add) cannot interleave between INSERT
			// and last_insert_rowid() and bind the vector to the wrong rowid.
			const row = await this.db().selectOne(
				'INSERT INTO note_embeddings_meta(note_id, chunk_index, model_id, chunk_text, created_time) VALUES (?, ?, ?, ?, ?) RETURNING id',
				[noteId, chunk.chunkIndex, modelId, chunk.chunkText, now],
			) as { id: number } | null;
			const lastID = row?.id;
			if (!lastID) throw new Error('Failed to obtain rowid after embedding insert');

			// Wipe any orphan vec-row at this rowid before inserting. Orphans
			// show up when a prior saveChunks crashed between the meta insert
			// and the vec insert: meta was wiped on the next pass but the vec
			// row stayed, and sqlite later hands us the same rowid (#15761).
			// vec0 doesn't support INSERT OR REPLACE — explicit DELETE then INSERT.
			await this.db().exec({
				sql: 'DELETE FROM note_embeddings_vec WHERE rowid = ?',
				params: [lastID],
			});
			await this.db().exec({
				sql: 'INSERT INTO note_embeddings_vec(rowid, embedding) VALUES (?, ?)',
				params: [lastID, JSON.stringify(chunk.vector)],
			});
		}
	}

	public static async similaritySearch(
		queryVector: number[],
		options: SimilaritySearchOptions,
	): Promise<SimilarityResult[]> {
		this.requireVec();
		if (!await this.vecTableExists()) return [];

		// Explicit empty noteIds = search nothing (vs undefined = search all).
		if (options.noteIds && options.noteIds.length === 0) return [];

		const k = Math.max(1, options.k | 0);
		const queryJson = JSON.stringify(queryVector);

		let results: SimilarityResult[];
		if (options.noteIds && options.noteIds.length) {
			// vec0 needs k inlined into the MATCH clause; a parameter-bound LIMIT
			// after a JOIN isn't visible to its planner. With a noteIds filter we
			// over-fetch 4× and trim after, so the post-join filter has room to
			// drop non-matches. Pathological vaults can still under-fill.
			const fetchSize = Math.min(k * 4, maxVecK);
			const placeholders = options.noteIds.map(() => '?').join(',');
			const rows = await this.db().selectAll<{
				note_id: string;
				chunk_index: number;
				chunk_text: string;
				distance: number;
			}>(
				`SELECT m.note_id, m.chunk_index, m.chunk_text, v.distance
				 FROM note_embeddings_vec v
				 JOIN note_embeddings_meta m ON m.id = v.rowid
				 JOIN notes n ON n.id = m.note_id
				 WHERE v.embedding MATCH ? AND k = ${fetchSize}
				   AND ${indexableNoteCondition}
				   AND m.note_id IN (${placeholders})
				 ORDER BY v.distance
				 LIMIT ${k}`,
				[queryJson, ...options.noteIds],
			);
			results = rows.map(r => ({
				noteId: r.note_id,
				chunkIndex: r.chunk_index,
				chunkText: r.chunk_text,
				distance: r.distance,
			}));
		} else {
			// Escalate fetchSize only when stale ineligible rows (locked, trashed,
			// conflict, or deleted) take top-k slots before the indexer purges them.
			let fetchSize = Math.min(k, maxVecK);
			results = [];
			for (let attempt = 0; attempt < 3; attempt++) {
				const rows = await this.db().selectAll<{
					note_id: string | null;
					chunk_index: number | null;
					chunk_text: string | null;
					distance: number;
					is_eligible: number;
				}>(
					`SELECT m.note_id, m.chunk_index, m.chunk_text, v.distance,
					   (m.id IS NOT NULL AND n.id IS NOT NULL AND ${indexableNoteCondition}) AS is_eligible
					 FROM note_embeddings_vec v
					 LEFT JOIN note_embeddings_meta m ON m.id = v.rowid
					 LEFT JOIN notes n ON n.id = m.note_id
					 WHERE v.embedding MATCH ? AND k = ${fetchSize}
					 ORDER BY v.distance`,
					[queryJson],
				);
				results = rows
					.flatMap(r => (r.is_eligible && r.note_id !== null && r.chunk_index !== null && r.chunk_text !== null
						? [{
							noteId: r.note_id,
							chunkIndex: r.chunk_index,
							chunkText: r.chunk_text,
							distance: r.distance,
						}]
						: []))
					.slice(0, k);
				if (results.length >= k || rows.length < fetchSize || fetchSize >= maxVecK) {
					break;
				}
				fetchSize = Math.min(fetchSize * 4, maxVecK);
			}
		}

		if (options.maxDistance !== undefined) {
			return results.filter(r => r.distance <= options.maxDistance);
		}
		return results;
	}

	// Page through stored chunks (with raw vectors) ordered by rowid. rowid is
	// monotonic on insert so a cursor positioned at rowid=N is guaranteed to
	// never miss a chunk with rowid<N inserted later — the only chunks the
	// caller can miss are those added ahead of an in-flight cursor, which is
	// the documented snapshot tradeoff for the plugin API.
	//
	// noteIds is an optional filter; afterRowid is the cursor (exclusive).
	// Returns rows in rowid order so the last row's id is the next cursor.
	public static async chunksPage(options: {
		noteIds?: string[];
		afterRowid?: number;
		limit: number;
	}): Promise<{ rowid: number; noteId: string; modelId: string; chunkIndex: number; chunkText: string; vector: number[] }[]> {
		this.requireVec();
		if (!await this.vecTableExists()) return [];
		if (options.noteIds && options.noteIds.length === 0) return [];

		const whereParts: string[] = [indexableNoteCondition];
		const params: (string | number)[] = [];
		if (options.afterRowid !== undefined) {
			whereParts.push('m.id > ?');
			params.push(options.afterRowid);
		}
		if (options.noteIds && options.noteIds.length) {
			whereParts.push(`m.note_id IN (${options.noteIds.map(() => '?').join(',')})`);
			params.push(...options.noteIds);
		}

		const rows = await this.db().selectAll<{
			id: number;
			note_id: string;
			model_id: string;
			chunk_index: number;
			chunk_text: string;
			embedding: string;
		}>(
			`SELECT m.id, m.note_id, m.model_id, m.chunk_index, m.chunk_text, vec_to_json(v.embedding) AS embedding
			 FROM note_embeddings_meta m
			 JOIN note_embeddings_vec v ON v.rowid = m.id
			 JOIN notes n ON n.id = m.note_id
			 WHERE ${whereParts.join(' AND ')}
			 ORDER BY m.id ASC
			 LIMIT ?`,
			[...params, options.limit],
		);

		return rows.map(r => ({
			rowid: r.id,
			noteId: r.note_id,
			modelId: r.model_id,
			chunkIndex: r.chunk_index,
			chunkText: r.chunk_text,
			vector: JSON.parse(r.embedding) as number[],
		}));
	}

	// Loads the stored vectors for a note's chunks in chunk-index order.
	// Lets noteId-based searches reuse indexed vectors instead of re-embedding.
	public static async vectorsByNoteId(noteId: string): Promise<number[][]> {
		this.requireVec();
		if (!await this.vecTableExists()) return [];
		const rows = await this.db().selectAll<{ embedding: string }>(
			`SELECT vec_to_json(v.embedding) AS embedding
			 FROM note_embeddings_vec v
			 JOIN note_embeddings_meta m ON m.id = v.rowid
			 JOIN notes n ON n.id = m.note_id
			 WHERE m.note_id = ?
			   AND ${indexableNoteCondition}
			 ORDER BY m.chunk_index ASC`,
			[noteId],
		);
		return rows.map(r => JSON.parse(r.embedding) as number[]);
	}

	// Drops every embedding. Used when the active model's id changes.
	public static async clearAll() {
		const queries: string[] = ['DELETE FROM note_embeddings_meta'];
		if (this.joplinDb().sqliteVecAvailable() && await this.vecTableExists()) {
			queries.push('DELETE FROM note_embeddings_vec');
		}
		await this.db().transactionExecBatch(queries);
	}
}
