import { PasskeyChallenge, PasskeyChallengePurpose, Uuid } from '../services/database/types';
import { Minute } from '../utils/time';
import BaseModel from './BaseModel';

export const passkeyChallengeTtl = 5 * Minute;

export default class PasskeyChallengeModel extends BaseModel<PasskeyChallenge> {

	protected get tableName(): string {
		return 'passkey_challenges';
	}

	public async create(purpose: PasskeyChallengePurpose, challenge: string, userId: Uuid = '') {
		return this.save({ purpose, challenge, user_id: userId });
	}

	// Returns the challenge, or an empty string if it is not valid. It can only be consumed once, whether or not the
	// response to it turns out to be valid.
	public async consume(id: Uuid, purpose: PasskeyChallengePurpose, userId: Uuid = '') {
		if (!id) return '';

		const record = await this.load(id);
		if (!record) return '';

		// Concurrent requests may have loaded the same challenge, but only one of them can delete it
		const deletedCount = await this.db(this.tableName).where('id', '=', id).delete();
		if (deletedCount !== 1) return '';

		const isValid = record.purpose === purpose && record.user_id === userId && record.created_time > Date.now() - passkeyChallengeTtl;
		return isValid ? record.challenge : '';
	}

	public async deleteByUserId(userId: Uuid) {
		await this.db(this.tableName).where('user_id', '=', userId).delete();
	}

	public async deleteExpired() {
		await this.db(this.tableName).where('created_time', '<=', Date.now() - passkeyChallengeTtl).delete();
	}

}
