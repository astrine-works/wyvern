import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { extname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Handler } from 'hono';

const types: Record<string, string> = {
	'.html': 'text/html; charset=utf-8',
	'.js': 'text/javascript; charset=utf-8',
	'.css': 'text/css; charset=utf-8',
	'.svg': 'image/svg+xml',
	'.png': 'image/png',
	'.woff2': 'font/woff2',
	'.txt': 'text/plain; charset=utf-8',
};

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
	const cache = new Map<string, Buffer<ArrayBuffer>>();
	return (c) => {
		const file = files.get(c.req.path) ?? (extname(c.req.path) ? undefined : files.get('/index.html'));
		if (!file) return c.text(files.size ? 'Not found' : 'The web app is not built. Run: bun run build', 404);
		let data = cache.get(file);
		if (!data) cache.set(file, (data = readFileSync(file)));
		c.header('content-type', types[extname(file)] ?? 'application/octet-stream');
		c.header('cache-control', c.req.path.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache');
		return c.body(data);
	};
}
