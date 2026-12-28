import { Knex } from 'knex';
import { DbConnection } from '../db';

export const up = async (db: DbConnection) => {
	await db.schema.createTable('passkeys', (table: Knex.CreateTableBuilder) => {
		table.string('id', 32).unique().primary().notNullable();
		table.string('user_id', 32).notNullable().index();
		// Credential IDs are up to 1023 bytes, which is 1364 characters in base64url
		table.string('credential_id', 1364).unique().notNullable();
		table.text('public_key').notNullable();
		table.bigInteger('counter').defaultTo(0).notNullable();
		table.string('transports', 128).defaultTo('[]').notNullable();
		table.string('name', 100).defaultTo('').notNullable();
		table.bigInteger('last_used_time').defaultTo(0).notNullable();
		table.bigInteger('updated_time').notNullable();
		table.bigInteger('created_time').notNullable();
	});

	await db.schema.createTable('passkey_challenges', (table: Knex.CreateTableBuilder) => {
		table.string('id', 32).unique().primary().notNullable();
		// Empty when logging in, since the user is not known yet
		table.string('user_id', 32).defaultTo('').notNullable();
		table.string('purpose', 32).notNullable();
		table.string('challenge', 128).notNullable();
		table.bigInteger('updated_time').notNullable();
		table.bigInteger('created_time').notNullable().index();
	});
};

export const down = async (db: DbConnection) => {
	await db.schema.dropTable('passkey_challenges');
	await db.schema.dropTable('passkeys');
};
