import type { IncomingMessage } from 'node:http';
import { isLoopback, type Options } from '../config.ts';
import { ApiError } from '../errors.ts';

/**
 * Cookies ignore ports, so on plain `localhost` every other local web app would be sent ours.
 * Browsers resolve names under .localhost to this machine by themselves.
 */
export const LOCAL_NAME = 'wyvern.localhost';

const hostnameOf = (host: string) => host.replace(/:\d+$/, '').replace(/^\[(.*)\]$/, '$1');

/**
 * Host stops DNS rebinding, Origin stops other sites and other local ports from acting through
 * the browser's cookie. Runs before anything else on every request and upgrade.
 */
export function guard(req: IncomingMessage, o: Pick<Options, 'publicUrl' | 'host' | 'tls' | 'trustProxy'>, upgrade = false) {
	const host = (req.headers.host ?? '').toLowerCase();
	const isPublic = o.publicUrl !== null && host === o.publicUrl.host;
	const isLocal = isLoopback(o.host) && !o.trustProxy && (isLoopback(hostnameOf(host)) || hostnameOf(host) === LOCAL_NAME);
	if (!isPublic && !isLocal) throw new ApiError('forbidden', 'Wyvern does not answer to this address. Set --public-url to the one you use.');

	const { origin } = req.headers;
	const own = isPublic ? o.publicUrl!.origin : `${o.tls ? 'https' : 'http'}://${host}`;
	const reads = !upgrade && (req.method === 'GET' || req.method === 'HEAD');
	if (origin === undefined ? !reads : origin !== own) throw new ApiError('forbidden', 'This request came from another site.');
	if (upgrade) sameOrigin(req);
}

/** For everything but pages, which other sites may link to. */
export function sameOrigin(req: IncomingMessage) {
	const site = req.headers['sec-fetch-site'];
	if (site && site !== 'same-origin' && site !== 'none') throw new ApiError('forbidden', 'This request came from another site.');
}

/** The proxy appends the address it saw, so only the last entry is trustworthy. */
export function clientIp(req: IncomingMessage, trustProxy: boolean): string {
	const forwarded = trustProxy ? String(req.headers['x-forwarded-for'] ?? '').split(',').at(-1)?.trim() : '';
	return forwarded || req.socket.remoteAddress || 'unknown';
}

export const securityHeaders: Record<string, string> = {
	// xterm and CodeMirror create <style> elements at run time; scripts have no such exception
	'content-security-policy':
		"default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
	'x-content-type-options': 'nosniff',
	'x-frame-options': 'DENY',
	'referrer-policy': 'no-referrer',
	'cross-origin-opener-policy': 'same-origin',
	'cross-origin-resource-policy': 'same-origin',
	'permissions-policy': 'camera=(), microphone=(), geolocation=()',
};
