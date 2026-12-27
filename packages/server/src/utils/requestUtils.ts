import { cookieGet } from './cookies';
import { ErrorForbidden, ErrorPayloadTooLarge } from './errors';
import { AppContext } from './types';
import formidable from 'formidable';
import { Fields, File, Files } from 'formidable';
import { IncomingMessage } from 'http';
import { EventEmitter } from 'events';
import { uuidgen } from './uuid';
import { safeRemove } from './fileUtils';
import { MB } from './bytes';

const maxBufferedBodySize = 10 * MB;

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- Many route handlers read fields without narrowing (e.g. `body.fields.email`); tightening to `unknown` propagates casts through every handler
export type BodyFields = Record<string, any>;

interface FormParseResult {
	fields: BodyFields;
	// eslint-disable-next-line @typescript-eslint/no-explicit-any -- Callers access `.filepath` on the value which is `File | File[]` in the typed Files; narrowing forces casts at every call site
	files: any;
}

interface ParsedBody {
	fields: Fields;
	files: Files;
}

interface FormParseRequest extends IncomingMessage {
	__isMocked: boolean;
	__parsed: ParsedBody;
	files: Files;
	body: unknown;
}

// Previously Formidable would return the files and fields as key/value pairs. With v3, the value
// however is always an array. This is unclear why they did this but for example a field
// `email=test@example.com` would come out as `email: ['test@example.com']`. Since all our code
// expect simple key/value pairs, we use this function to convert back to the old style.
//
// For the extra challenge, they made this change only if the content-type is
// "application/x-www-form-urlencoded". Other content types such as JSON are not modified.
//
// As of 2024-01-18, this may no longer be necessary since we reverted to Formidable v2, but keeping
// it anyway just in case.
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- Returned in place of `Fields`/`Files` and consumed by callers expecting those types; tightening to `unknown` cascades through to formidable's API
const convertFieldsToKeyValue = (fields: Files | Fields): Record<string, any> => {
	// eslint-disable-next-line @typescript-eslint/no-explicit-any -- See convertFieldsToKeyValue return type
	const convertedFields: Record<string, any> = {};
	for (const [k, v] of Object.entries(fields)) {
		if (Array.isArray(v)) {
			convertedFields[k] = v.length ? v[0] : undefined;
		} else {
			convertedFields[k] = v;
		}

	}
	return convertedFields;
};

// Input should be Koa ctx.req, which corresponds to the native Node request
export async function formParse(request: IncomingMessage): Promise<FormParseResult> {
	const req: FormParseRequest = request as unknown as FormParseRequest;

	// It's not clear how to get mocked requests to be parsed successfully by
	// formidable so we use this small hack. If it's mocked, we are running test
	// units and the request body is already an object and can be returned.
	if (req.__isMocked) {
		const output: Partial<FormParseResult> = {};
		if (req.files) output.files = req.files;
		output.fields = (req.body || {}) as BodyFields;
		return output as FormParseResult;
	}

	if (req.__parsed) return req.__parsed;

	const isFormContentType = req.headers['content-type'] === 'application/x-www-form-urlencoded' || req.headers['content-type'].startsWith('multipart/form-data');

	// JSON and urlencoded bodies are buffered in memory in full, so they are capped. Uploaded items are streamed to a
	// file instead, and batch uploads are at most 1 MB of content.
	const mediaType = (req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
	const isBufferedBody = /json|urlencoded/.test(mediaType);
	if (isBufferedBody && Number(req.headers['content-length']) > maxBufferedBodySize) {
		throw new ErrorPayloadTooLarge(`Request body is over the limit (${maxBufferedBodySize} bytes)`);
	}

	// Note that for Formidable to work, the content-type must be set in the
	// headers
	return new Promise<FormParseResult>((resolve, reject) => {
		let promiseCompleted = false;

		const form = formidable({
			allowEmptyFiles: true,
			minFileSize: 0,
			filename: (_name) => {
				// Joplin uses a version of Formidable in which the default filename generation
				// logic is insecure. See:
				// 1. https://github.com/node-formidable/formidable/commit/022c2c5577dfe14d2947f10909d81b03b6070bf5
				// 2. https://github.com/node-formidable/formidable/commit/720cdfdfb9d8c8ae99817f2b70ac76153d50ad13
				//
				// Issue 2 should only impact Joplin if returning untrusted values from `filename`. Issue 1
				// is related to possible collisions in how formidable generates random filenames.
				return `upload-${uuidgen()}`;
			},
		});

		try {
			form.on('error', (error) => {
				if (promiseCompleted) return;
				promiseCompleted = true;
				const wrapped = new Error(`Could not parse form (1): ${error.message}`);
				reject(wrapped);
			});

			// Content-Length can be missing (chunked encoding), so the bytes received are counted too. Added after
			// form.parse(), since the listener starts the data flowing.
			const limitBufferedBody = () => {
				if (!isBufferedBody) return;
				let receivedBytes = 0;
				req.on('data', (chunk: Buffer) => {
					receivedBytes += chunk.length;
					if (receivedBytes <= maxBufferedBodySize || promiseCompleted) return;
					promiseCompleted = true;
					reject(new ErrorPayloadTooLarge(`Request body is over the limit (${maxBufferedBodySize} bytes)`));
					req.destroy();
				});
			};

			// Formidable only returns the last file of each field name, so files are tracked as they are created, for
			// removeUploadedFiles()
			const uploadedFilePaths: string[] = [];
			(req as IncomingMessage & { __uploadedFilePaths?: string[] }).__uploadedFilePaths = uploadedFilePaths;
			form.on('fileBegin', (_name: string, file: File) => {
				uploadedFilePaths.push(file.filepath);

				// Formidable doesn't listen for errors on octet-stream files. When a request is aborted, it destroys the
				// file while a write may be in progress, and the resulting error would otherwise crash the process.
				(file as unknown as EventEmitter).on('error', (error: Error) => {
					if (promiseCompleted) return;
					promiseCompleted = true;
					reject(new Error(`Could not parse form (4): ${error.message}`));
				});
			});

			form.parse(req, (error: Error, fields: Fields, files: Files) => {
				if (promiseCompleted) return;
				promiseCompleted = true;

				if (error) {
					error.message = `Could not parse form (2): ${error.message}`;
					reject(error);
					return;
				}

				// Formidable seems to be doing some black magic and once a request
				// has been parsed it cannot be parsed again. Doing so will do
				// nothing, the code will just end there, or maybe wait
				// indefinitely. So we cache the result on success and return it if
				// some code somewhere tries again to parse the form.
				req.__parsed = {
					fields: isFormContentType ? convertFieldsToKeyValue(fields) : fields,
					files: convertFieldsToKeyValue(files),
				};
				resolve(req.__parsed);
			});

			limitBufferedBody();
		} catch (error) {
			if (promiseCompleted) return;
			promiseCompleted = true;

			const wrapped = new Error(`Could not parse form (3): ${error.message}`);
			reject(wrapped);
		}
	});
}

// Formidable keeps uploaded files in the temp directory, and most routes have no use for them once the request is done
export const removeUploadedFiles = async (req: IncomingMessage & { __uploadedFilePaths?: string[] }) => {
	for (const filePath of req.__uploadedFilePaths ?? []) {
		await safeRemove(filePath);
	}
};

export async function bodyFields<T>(req: IncomingMessage/* , filter:string[] = null*/): Promise<T> {
	const form = await formParse(req);
	return form.fields as T;
}

export const bodyFiles = async <T>(req: IncomingMessage/* , filter:string[] = null*/): Promise<T> => {
	const form = await formParse(req);
	return form.files as T;
};

export function ownerRequired(ctx: AppContext) {
	if (!ctx.joplin.owner) throw new ErrorForbidden();
}

export function headerSessionId(headers: Record<string, string | string[]>): string {
	return headers['x-api-auth'] ? headers['x-api-auth'] as string : '';
}

export function contextSessionId(ctx: AppContext, throwIfNotFound = true): string {
	if (ctx.headers['x-api-auth']) return ctx.headers['x-api-auth'] as string;

	// The API is not CSRF-protected, so it must not accept the cookie the browser sends on its own. Otherwise a script on
	// a same-site page, such as a published note on a sibling subdomain, could act as whoever is logged in.
	const id = isApiRequest(ctx) ? '' : cookieGet(ctx, 'sessionId');
	if (!id && throwIfNotFound) throw new ErrorForbidden('Invalid or missing session');
	return id;
}

export function isApiRequest(ctx: AppContext): boolean {
	return ctx.path.indexOf('/api/') === 0;
}

export function isAdminRequest(ctx: AppContext): boolean {
	return ctx.path.indexOf('/admin/') === 0;
}

export function userIp(ctx: AppContext): string {
	if (ctx.headers['x-real-ip']) return ctx.headers['x-real-ip'] as string;
	return ctx.ip;
}
