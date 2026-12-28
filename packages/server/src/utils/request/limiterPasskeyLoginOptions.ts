import bruteForceLimiter from './bruteForceLimiter';

// Not a login attempt, but each request adds a challenge to the database
export default bruteForceLimiter(
	20, // Up to 20 requests per minute per IP
	'Too many login attempts',
);
