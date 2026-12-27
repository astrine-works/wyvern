import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { ErrorCode } from '../shared/api.ts';

const status: Record<ErrorCode, ContentfulStatusCode> = {
	'bad-request': 400,
	unauthenticated: 401,
	'reauth-required': 403,
	'sudo-required': 403,
	'sudo-wrong': 403,
	forbidden: 403,
	'not-found': 404,
	conflict: 409,
	unsupported: 422,
	unreachable: 503,
	'rate-limited': 429,
	remote: 502,
	internal: 500,
};

/** An error whose message is safe and useful to show to the user. */
export class ApiError extends Error {
	readonly code: ErrorCode;
	constructor(code: ErrorCode, message: string) {
		super(message);
		this.code = code;
	}
	get status(): ContentfulStatusCode {
		return status[this.code];
	}
	toJSON() {
		return { error: this.code, message: this.message };
	}
}

export const toApiError = (e: unknown): ApiError => {
	if (e instanceof ApiError) return e;
	console.error(e);
	return new ApiError('internal', 'Something went wrong in the panel. Its console has the details.');
};
export const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
