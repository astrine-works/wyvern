import { existsSync, readdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { extname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Handler } from 'hono';
import { compress, type Encoding, encodingFor } from './compress.ts';

const types: Record<string, string> = {
	'.html': 'text/html; charset=utf-8',
	'.js': 'text/javascript; charset=utf-8',
	'.css': 'text/css; charset=utf-8',
	'.svg': 'image/svg+xml',
	'.png': 'image/png',
	'.woff2': 'font/woff2',
	'.txt': 'text/plain; charset=utf-8',
};

/** Images and fonts are compressed already. */
const compressible: Record<string, true> = { '.html': true, '.js': true, '.css': true, '.svg': true, '.txt': true };

/** The built SPA. The file list is fixed at startup, so no request path ever reaches the disk. */
export function serveWeb(): Handler {
	const dir = fileURLToPath(new URL('../../../dist/web/', import.meta.url));
	const files = new Map<string, string>();
	if (existsSync(dir)) {
		for (const f of readdirSync(dir, { recursive: true, withFileTypes: true })) {
			if (!f.isFile()) continue;
			const file = join(f.parentPath, f.name);
			files.set(`/${file.slice(dir.length).replaceAll(sep, '/')}`, file); // Windows has backslashes
		}
	}
	// each file is read and compressed once, on the first request for it
	const cache = new Map<string, Promise<Buffer<ArrayBuffer>>>();
	const load = (file: string, encoding: Encoding | null): Promise<Buffer<ArrayBuffer>> => {
		const key = `${encoding} ${file}`;
		let data = cache.get(key);
		if (!data) {
			data = encoding ? load(file, null).then((plain) => compress(plain, encoding, true)) : readFile(file);
			cache.set(key, data);
			data.catch(() => cache.delete(key));
		}
		return data;
	};
	return async (c) => {
		const file = files.get(c.req.path) ?? (extname(c.req.path) ? undefined : files.get('/index.html'));
		if (!file) return c.text(files.size ? 'Not found' : 'The web app is not built. Run: bun run build', 404);
		const ext = extname(file);
		const encoding = compressible[ext] ? encodingFor(c.req.header('accept-encoding')) : null;
		const data = await load(file, encoding);
		c.header('content-type', types[ext] ?? 'application/octet-stream');
		c.header('cache-control', c.req.path.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache');
		if (compressible[ext]) c.header('vary', 'accept-encoding');
		if (encoding) c.header('content-encoding', encoding);
		return c.body(data);
	};
}
