import { createServer as createHttp, type Server } from 'node:http';
import { createServer as createHttps } from 'node:https';
import { getRequestListener } from '@hono/node-server';
import { ConfigError, type Options } from './config.ts';
import { createApp } from './http/app.ts';
import { LOCAL_NAME } from './http/guard.ts';
import { Sockets } from './http/ws.ts';
import { Panel } from './panel.ts';

export interface Running {
	panel: Panel;
	url: string;
	/** Printed on first run, null once an owner exists. */
	setupUrl: string | null;
	stop(): Promise<void>;
}

export async function startServer(options: Options): Promise<Running> {
	const panel = new Panel(options);
	const sockets = new Sockets(panel);
	const listener = getRequestListener(createApp(panel, sockets).fetch as Parameters<typeof getRequestListener>[0]);
	// uploads can take hours; createApp gives every other request a deadline
	const limits = { requestTimeout: 0, headersTimeout: 60_000 };
	const http: Server = options.tls ? createHttps({ ...options.tls, ...limits }, listener) : createHttp(limits, listener);
	http.on('upgrade', (req, socket, head) => sockets.upgrade(req, socket, head));
	try {
		await new Promise<void>((resolve, reject) => {
			http.once('error', reject);
			http.listen(options.port, options.host, resolve);
		});
	} catch (e) {
		sockets.stop();
		panel.stop();
		const { code } = e as NodeJS.ErrnoException;
		if (code === 'EADDRINUSE') throw new ConfigError(`Port ${options.port} is in use. Is Wyvern already running? Choose another with --port.`);
		if (code === 'EACCES') throw new ConfigError(`Not allowed to listen on port ${options.port}. Use a port above 1023.`);
		throw e;
	}
	const { port } = http.address() as { port: number };
	const url = options.publicUrl?.origin ?? `${options.tls ? 'https' : 'http'}://${LOCAL_NAME}:${port}`;
	panel.settings.set('url', url);
	panel.start();
	return {
		panel,
		url,
		setupUrl: panel.auth.needsSetup ? `${url}/setup#${panel.auth.newSetupToken()}` : null,
		stop: () =>
			new Promise((resolve) => {
				sockets.stop();
				http.close(() => {
					panel.stop();
					resolve();
				});
				http.closeAllConnections();
			}),
	};
}
