import type { IncomingMessage } from 'node:http';
import { pipeline } from 'node:stream/promises';
import type { HttpBindings } from '@hono/node-server';
import { RESPONSE_ALREADY_SENT } from '@hono/node-server/utils/response';
import { type Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import type { AuthStatus, Channels, MetricsRange, Refusal, ScannedKey } from '../../shared/api.ts';
import { each } from '../../shared/each.ts';
import { installScript } from '../../shared/install.ts';
import * as containers from '../actions/containers.ts';
import * as files from '../actions/files.ts';
import * as git from '../actions/git.ts';
import { listListeners } from '../actions/network.ts';
import * as processes from '../actions/processes.ts';
import * as services from '../actions/services.ts';
import * as sites from '../actions/sites.ts';
import * as system from '../actions/system.ts';
import type { Session } from '../auth.ts';
import { ApiError, message, toApiError } from '../errors.ts';
import * as input from '../input.ts';
import { Input } from '../input.ts';
import type { Panel } from '../panel.ts';
import { cleanRemote } from '../parse/git.ts';
import { compress, encodingFor } from './compress.ts';
import { fingerprint, type Host } from '../ssh/host.ts';
import { Cmd, runInput, sh } from '../ssh/sh.ts';
import { configKey, knownHost, readSshConfig } from '../sshconfig.ts';
import { generateKey, importKey } from '../store.ts';
import { clientIp, guard, sameOrigin, securityHeaders } from './guard.ts';
import { serveWeb } from './static.ts';
import type { Sockets } from './ws.ts';

type Env = { Bindings: HttpBindings; Variables: { ip: string; session: Session; allowSlow: () => void } };
type Ctx = Context<Env>;

export const cookieName = (secure: boolean) => (secure ? '__Host-wyvern' : 'wyvern');

export function createApp(panel: Panel, sockets: Sockets) {
	const { auth, store, engine, options: o } = panel;
	const secure = o.tls !== null || o.publicUrl?.protocol === 'https:';
	const cookie = cookieName(secure);
	const app = new Hono<Env>();

	app.onError((e, c) => {
		const err = toApiError(e);
		return c.json(err.toJSON(), err.status);
	});
	app.use(async (c, next) => {
		for (const [k, v] of Object.entries(securityHeaders)) c.header(k, v);
		// before anything can refuse the request, or a stranger could keep connections open for free
		const { incoming } = c.env;
		const slow = setTimeout(() => incoming.complete || incoming.destroy(), 30_000);
		const allowSlow = () => clearTimeout(slow);
		incoming.once('close', allowSlow);
		c.set('allowSlow', allowSlow);
		guard(incoming, o);
		c.set('ip', clientIp(c.env.incoming, o.trustProxy));
		await next();
	});

	const api = new Hono<Env>();
	const body = async (c: Ctx) => new Input(await c.req.json().catch(() => null));
	const limit = (maxSize: number) =>
		bodyLimit({
			maxSize,
			onError: () => {
				throw new ApiError('bad-request', 'The request is too large.');
			},
		});
	const [strangers, owner] = [limit(16 * 1024), limit(8 * 1024 * 1024)];
	// lists of processes, services and history points shrink to a fraction
	api.use(async (c, next) => {
		await next();
		if (!c.res.headers.get('content-type')?.startsWith('application/json')) return;
		const encoding = encodingFor(c.req.header('accept-encoding'));
		if (!encoding) return;
		const plain = await c.res.arrayBuffer();
		const worth = plain.byteLength >= 1024;
		c.res = new Response(worth ? await compress(plain, encoding) : plain, c.res);
		if (!worth) return;
		c.res.headers.set('content-encoding', encoding);
		c.res.headers.set('vary', 'accept-encoding');
	});
	api.use(async (c, next) => {
		sameOrigin(c.env.incoming);
		c.header('cache-control', 'no-store');
		const known = auth.session(getCookie(c, cookie)) !== null;
		if (known && c.req.path.endsWith('/upload')) {
			c.get('allowSlow')();
			return next();
		}
		return (known ? owner : strangers)(c, next);
	});

	const agent = (c: Ctx) => c.req.header('user-agent') ?? '';
	const signIn = (c: Ctx, token: string) => setCookie(c, cookie, token, { httpOnly: true, sameSite: 'Strict', secure, path: '/', maxAge: 30 * 86_400 });

	/** Runs something that changes state and records it, whether it worked or not. */
	const act = async <T>(c: Ctx, server: { id: number; name: string } | null, action: string, detail: string, fn: () => Promise<T> | T): Promise<T> => {
		const log = (ok: boolean, text: string) =>
			panel.audit.add({ serverId: server?.id ?? null, serverName: server?.name ?? null, action, detail: text, ok, ip: c.get('ip') });
		try {
			const result = await fn();
			log(true, detail);
			return result;
		} catch (e) {
			// asking for a password is part of the action; refused guesses would let a stranger fill the disk
			if (!(e instanceof ApiError && ['sudo-required', 'reauth-required', 'rate-limited'].includes(e.code))) log(false, detail ? `${detail}: ${message(e)}` : message(e));
			throw e;
		}
	};

	// ---- before login ----

	api.get('/status', (c) => {
		const s = auth.session(getCookie(c, cookie));
		const { skipCode } = auth;
		const status: AuthStatus = s ? { status: 'ok', user: s.user, reauthUntil: s.reauthUntil, skipCode } : { status: auth.needsSetup ? 'setup' : 'login', skipCode };
		return c.json(status);
	});
	const codeOf = (b: Input) => (auth.skipCode ? '' : b.text('code', { max: 10, label: 'Code' }).replaceAll(' ', ''));
	api.post('/setup/begin', async (c) => c.json(await auth.beginSetup(c.get('ip'), (await body(c)).text('token'))));
	api.post('/setup/finish', async (c) => {
		const b = await body(c);
		const name = b.text('name', { max: 64, label: 'Name' }).trim();
		if (!name) throw new ApiError('bad-request', 'Name is missing.');
		const answers = {
			token: b.text('token'),
			name,
			password: b.text('password', { min: 12, max: 1024, label: 'Password' }),
			code: codeOf(b),
		};
		const token = await act(c, null, 'setup', name, () => auth.finishSetup(c.get('ip'), agent(c), answers));
		signIn(c, token);
		return c.json({});
	});
	api.post('/login', async (c) => {
		const b = await body(c);
		const name = b.text('name', { label: 'Name' }).trim();
		const password = b.text('password', { max: 1024, label: 'Password' });
		const code = codeOf(b);
		const token = await act(c, null, 'login', '', () => auth.login(c.get('ip'), agent(c), name, password, code));
		signIn(c, token);
		return c.json({});
	});

	// ---- everything below needs a session ----

	api.use(async (c, next) => {
		const s = auth.session(getCookie(c, cookie));
		if (!s) throw new ApiError('unauthenticated', 'Log in first.');
		c.set('session', s);
		await next();
	});
	const fresh = (c: Ctx) => {
		if (c.get('session').reauthUntil < Date.now()) throw new ApiError('reauth-required', 'Enter your Wyvern password to continue.');
	};

	api.post('/logout', async (c) => {
		const { id } = c.get('session');
		await act(c, null, 'logout', '', () => auth.revoke(id));
		sockets.closeSession(id);
		engine.forgetSudo();
		deleteCookie(c, cookie, { path: '/', secure });
		return c.json({});
	});
	api.post('/reauth', async (c) => {
		const password = (await body(c)).text('password', { max: 1024, label: 'Password' });
		return c.json({ until: await act(c, null, 'reauth', '', () => auth.reauth(c.get('ip'), c.get('session'), password)) });
	});
	api.post('/password', async (c) => {
		fresh(c);
		const password = (await body(c)).text('password', { min: 12, max: 1024, label: 'Password' });
		const token = await act(c, null, 'password.change', '', () => auth.changePassword(c.get('ip'), agent(c), c.get('session'), password));
		sockets.closeAll();
		engine.forgetSudo();
		signIn(c, token);
		return c.json({});
	});
	api.get('/sessions', (c) => c.json(auth.sessions(c.get('session'))));
	api.delete('/sessions/:id', async (c) => {
		const id = c.req.param('id');
		await act(c, null, 'session.revoke', '', () => auth.revoke(id));
		sockets.closeSession(id);
		return c.json({});
	});

	// ---- servers ----

	const idParam = (c: Ctx, name = 'id') => {
		const id = Number(c.req.param(name));
		if (!Number.isInteger(id)) throw new ApiError('not-found', 'Not found.');
		return id;
	};
	const host = (c: Ctx): Host => engine.get(idParam(c));
	const on = <T>(c: Ctx, h: Host, action: string, detail: string, fn: () => Promise<T> | T) => act(c, { id: h.id, name: h.target.name }, action, detail, fn);

	api.get('/ssh-config', (c) =>
		c.json(readSshConfig((address, port, user) => store.servers().some((s) => s.host === address && s.port === port && (!user || s.user === user)))),
	);
	api.post('/servers', async (c) => {
		fresh(c);
		const b = await body(c);
		const s = input.newServer(b);
		const id = await act(c, null, 'server.add', `${s.name} (${s.user}@${s.host}:${s.port})`, () => {
			const key = b.has('configAlias')
				? configKey(b.text('configAlias'))
				: b.has('privateKey')
					? importKey(b.text('privateKey', { max: 32_768, label: 'Private key' }), b.has('passphrase') ? b.text('passphrase', { max: 1024 }) : undefined)
					: generateKey();
			return store.add(s, key);
		});
		engine.add(id);
		const view = panel.view(id);
		panel.emit({ type: 'server', server: view });
		return c.json(view);
	});
	api.post('/servers/bulk', async (c) => {
		fresh(c);
		const b = await body(c);
		const list = b.list('servers', 500).map((s) => input.newServer(new Input(s)));
		const shared = b.has('privateKey')
			? importKey(b.text('privateKey', { max: 32_768, label: 'Private key' }), b.has('passphrase') ? b.text('passphrase', { max: 1024 }) : undefined)
			: b.bool('sharedKey')
				? generateKey()
				: null;
		const refused: Refusal[] = [];
		for (const s of list) {
			try {
				const id = await act(c, null, 'server.add', `${s.name} (${s.user}@${s.host}:${s.port})`, () => store.add(s, shared ?? generateKey()));
				engine.add(id);
				panel.emit({ type: 'server', server: panel.view(id) });
			} catch (e) {
				refused.push({ name: s.name, message: toApiError(e).message });
			}
		}
		return c.json(refused);
	});
	api.put('/servers/:id', async (c) => {
		fresh(c);
		const h = host(c);
		const s = input.newServer(await body(c));
		const old = h.target;
		await on(c, h, 'server.edit', `${s.name} (${s.user}@${s.host}:${s.port})`, () => store.update(h.id, s));
		if (old.host !== s.host || old.port !== s.port || old.user !== s.user || old.jumpId !== s.jumpId) {
			h.forgetSudo();
			h.start();
		}
		panel.emit({ type: 'server', server: panel.view(h.id) });
		return c.json(panel.view(h.id));
	});
	api.delete('/servers/:id', async (c) => {
		const h = host(c);
		await on(c, h, 'server.remove', '', () => store.remove(h.id));
		engine.remove(h.id);
		return c.json({});
	});
	api.post('/servers/:id/scan', async (c) => {
		const h = host(c);
		const found = await h.scan();
		return c.json({ ...found, known: h.target.jumpId === null && knownHost(h.target.host, h.target.port, found.key) } satisfies ScannedKey);
	});
	api.post('/servers/:id/host-key', async (c) => {
		const h = host(c);
		const b = await body(c);
		const raw = Buffer.from(b.text('key', { max: 8192 }), 'base64');
		const pinned = store.hostKey(h.id);
		if (pinned && pinned.key !== raw.toString('base64')) fresh(c); // replacing a pinned key is how an impostor would get in
		const type = b.text('type', { max: 64 });
		if (raw.length < 32 || raw.subarray(4, 4 + raw.readUInt32BE(0)).toString('latin1') !== type) throw new ApiError('bad-request', 'That is not a host key.');
		const pin = { type, key: raw.toString('base64'), fingerprint: fingerprint(raw) };
		await on(c, h, 'hostkey.confirm', `${pin.type} ${pin.fingerprint}`, () => store.pin(h.id, pin));
		if (!b.bool('wait')) h.start(); // it waits when a password will install the key first
		return c.json({});
	});
	api.post('/servers/:id/install-key', async (c) => {
		const h = host(c);
		const password = (await body(c)).text('password', { max: 1024, label: 'Password' });
		await on(c, h, 'key.install', '', () => h.installKey(password, new Cmd(installScript(store.server(h.id).publicKey))));
		h.start();
		return c.json({});
	});
	api.post('/servers/:id/connect', (c) => {
		host(c).start();
		return c.json({});
	});
	api.post('/servers/:id/export-key', async (c) => {
		fresh(c);
		const h = host(c);
		return c.json(await on(c, h, 'key.export', '', () => store.privateKey(h.id)));
	});
	api.post('/servers/:id/sudo', async (c) => {
		const h = host(c);
		const password = (await body(c)).text('password', { max: 1024, label: 'Password' });
		await on(c, h, 'sudo.unlock', '', () => h.unlockSudo(password));
		return c.json({});
	});
	api.delete('/servers/:id/sudo', (c) => {
		host(c).forgetSudo();
		return c.json({});
	});
	api.get('/servers/:id/metrics', (c) => {
		const range = c.req.query('range') as MetricsRange;
		if (!['1h', '24h', '30d'].includes(range)) throw new ApiError('bad-request', 'Unknown range.');
		return c.json(panel.history.query(host(c).id, range));
	});

	// ---- services, processes, containers ----

	api.get('/servers/:id/services', async (c) => c.json(await services.listServices(host(c))));
	api.get('/servers/:id/services/:unit', async (c) => c.json(await services.serviceDetail(host(c), input.unitName(c.req.param('unit')))));
	api.post('/servers/:id/services/:unit', async (c) => {
		const h = host(c);
		const unit = input.unitName(c.req.param('unit'));
		const action = (await body(c)).oneOf('action', input.serviceActions);
		await on(c, h, `service.${action}`, unit, () => services.serviceAction(h, unit, action));
		return c.json({});
	});

	api.get('/servers/:id/processes', async (c) => c.json(await processes.listProcesses(host(c))));
	const proc = (b: Input) => ({ pid: b.int('pid', 1, 2 ** 31), started: b.int('started', 0, Number.MAX_SAFE_INTEGER), user: b.text('user') });
	api.post('/servers/:id/processes/signal', async (c) => {
		const h = host(c);
		const b = await body(c);
		const p = proc(b);
		const signal = b.oneOf('signal', input.signals);
		await on(c, h, 'process.signal', `${signal} ${p.pid} ${b.has('command') ? b.text('command', { max: 100_000 }).slice(0, 200) : ''}`.trim(), () => processes.signalProcess(h, p, signal));
		return c.json({});
	});
	api.post('/servers/:id/processes/renice', async (c) => {
		const h = host(c);
		const b = await body(c);
		const p = proc(b);
		const from = b.int('from', -20, 19);
		const to = b.int('to', -20, 19, 'Nice value');
		await on(c, h, 'process.renice', `${p.pid} from ${from} to ${to}`, () => processes.reniceProcess(h, p, from, to));
		return c.json({});
	});

	api.get('/servers/:id/containers', async (c) => c.json(await containers.listContainers(host(c))));
	api.get('/servers/:id/containers/stats', async (c) => c.json(await containers.containerStats(host(c))));
	api.post('/servers/:id/containers', async (c) => {
		const h = host(c);
		const b = await body(c);
		const ids = b.list('ids', 200).map(input.containerId);
		if (!ids.length) throw new ApiError('bad-request', 'Choose a container first.');
		const action = b.oneOf('action', input.containerActions);
		// the label is only what the browser calls them, so the log has the IDs as well
		const which = `${b.has('label') ? `${b.text('label', { max: 500 })}: ` : ''}${ids.map((i) => i.slice(0, 12)).join(' ')}`;
		await on(c, h, `container.${action}`, which, () => containers.containerAction(h, ids, action));
		return c.json({});
	});

	// ---- files ----

	const pathQuery = (c: Ctx) => input.absolutePath(c.req.query('path'));
	/** An account that is root already needs the same care with links as sudo does. */
	const asRoot = (h: Host, asked: boolean) => asked || h.caps?.sudo === 'root';
	const sudoQuery = (c: Ctx, h: Host) => asRoot(h, c.req.query('sudo') === '1');
	api.get('/servers/:id/home', async (c) => c.json({ path: await files.homeDir(host(c)) }));
	api.get('/servers/:id/files', async (c) => {
		const h = host(c);
		return c.json(await files.listDir(h, pathQuery(c), sudoQuery(c, h)));
	});
	api.get('/servers/:id/file', async (c) => {
		const h = host(c);
		const [path, sudo] = [pathQuery(c), sudoQuery(c, h)];
		const read = () => files.readText(h, path, sudo);
		return c.json(await (sudo ? on(c, h, 'file.read', path, read) : read()));
	});
	api.put('/servers/:id/file', async (c) => {
		const h = host(c);
		const b = await body(c);
		const path = input.absolutePath(b.text('path', { max: 4096 }));
		const content = b.has('content') ? b.text('content', { min: 0, max: files.MAX_EDIT }) : '';
		const base = b.has('hash') ? b.text('hash', { max: 64 }) : null;
		const hash = await on(c, h, base ? 'file.save' : 'file.create', path, () => files.writeText(h, path, content, base, asRoot(h, b.bool('sudo'))));
		return c.json({ hash });
	});
	api.post('/servers/:id/files/:op{mkdir|rename|chmod|delete}', async (c) => {
		const h = host(c);
		const b = await body(c);
		const sudo = asRoot(h, b.bool('sudo'));
		const path = (key: string) => input.absolutePath(b.text(key, { max: 4096 }));
		const op = c.req.param('op');
		if (op === 'mkdir') await on(c, h, 'file.mkdir', path('path'), () => files.makeDir(h, path('path'), sudo));
		else if (op === 'rename') await on(c, h, 'file.rename', `${path('from')} to ${path('to')}`, () => files.rename(h, path('from'), path('to'), sudo));
		else if (op === 'chmod') {
			const mode = b.int('mode', 0, 0o7777, 'Mode');
			await on(c, h, 'file.chmod', `${mode.toString(8)} ${path('path')}`, () => files.chmod(h, path('path'), mode, sudo));
		} else {
			const paths = b.list('paths', 500).map((p) => input.absolutePath(typeof p === 'string' ? p : undefined));
			if (!paths.length) throw new ApiError('bad-request', 'Choose a file first.');
			await on(c, h, 'file.delete', paths.join(', '), () => files.remove(h, paths, sudo));
		}
		return c.json({});
	});
	api.put('/servers/:id/upload', async (c) => {
		const h = host(c);
		const path = pathQuery(c);
		const size = Number(c.req.header('content-length'));
		if (!Number.isSafeInteger(size)) throw new ApiError('bad-request', 'The upload needs a Content-Length.');
		const incoming: IncomingMessage = c.env.incoming;
		await on(c, h, 'file.upload', `${path} (${size} bytes)`, () => files.upload(h, path, incoming, size, { sudo: sudoQuery(c, h), overwrite: c.req.query('overwrite') === '1' }));
		return c.json({});
	});
	api.get('/servers/:id/download', async (c) => {
		const h = host(c);
		const path = pathQuery(c);
		const d = await on(c, h, 'file.download', path, () => files.download(h, path, sudoQuery(c, h)));
		const { outgoing } = c.env;
		for (const [k, v] of Object.entries(securityHeaders)) outgoing.setHeader(k, v);
		// never rendered by the browser, whatever the file contains
		outgoing.setHeader('content-type', 'application/octet-stream');
		outgoing.setHeader('content-disposition', `attachment; filename*=UTF-8''${encodeURIComponent(d.name).replace(/['()*]/g, (x) => `%${x.charCodeAt(0).toString(16)}`)}`);
		outgoing.setHeader('cache-control', 'no-store');
		if (d.size !== null) outgoing.setHeader('content-length', d.size);
		outgoing.once('close', d.cancel);
		void pipeline(d.body, outgoing as NodeJS.WritableStream).catch(() => outgoing.destroy());
		return RESPONSE_ALREADY_SENT;
	});

	// ---- system ----

	api.get('/servers/:id/system', async (c) => c.json(await system.systemInfo(host(c))));
	api.put('/servers/:id/crontab', async (c) => {
		const h = host(c);
		const b = await body(c);
		await on(c, h, 'crontab.save', '', () => system.saveCrontab(h, b.text('crontab', { min: 0, max: 256 * 1024 })));
		return c.json({});
	});
	api.post('/servers/:id/power', async (c) => {
		const h = host(c);
		const b = await body(c);
		const action = b.oneOf('action', ['reboot', 'poweroff'] as const);
		if (b.text('confirm') !== h.target.name) throw new ApiError('bad-request', 'Type the name of the server to confirm.');
		await on(c, h, `power.${action}`, '', () => system.power(h, action));
		return c.json({});
	});
	api.get('/servers/:id/updates', async (c) => c.json(await system.listUpdates(host(c))));
	api.post('/servers/:id/updates', async (c) => {
		const h = host(c);
		await h.ready();
		const cmd = system.upgradeCmd(h);
		if (!h.elevated) await h.run(sh`true`, { sudo: true }); // asks for the password before the run starts
		const run = await on(c, h, 'updates.install', '', () =>
			panel.runs.start({
				title: `Update packages on ${h.target.name}`,
				kind: 'updates',
				script: `Upgrade all packages with ${h.caps?.pkg}`,
				sudo: true,
				hosts: [h],
				cmd: () => cmd,
				locale: false,
				finished: () => void h.refreshFacts(true),
			}),
		);
		return c.json(run);
	});
	api.get('/servers/:id/firewall', async (c) => c.json(await system.firewall(host(c))));
	api.post('/servers/:id/firewall', async (c) => {
		const h = host(c);
		const enable = (await body(c)).bool('active');
		await on(c, h, enable ? 'firewall.enable' : 'firewall.disable', '', () => system.setFirewall(h, enable));
		return c.json({});
	});
	api.post('/servers/:id/firewall/rules', async (c) => {
		const h = host(c);
		const b = await body(c);
		const port = b.text('port', { label: 'Port' }).trim();
		const proto = b.oneOf('proto', ['any', 'tcp', 'udp'] as const);
		const ends = /^(\d{1,5})(?::(\d{1,5}))?$/.exec(port)?.slice(1).filter(Boolean).map(Number);
		if (!ends?.every((p) => p > 0 && p < 65536)) throw new ApiError('bad-request', 'Port must be a number or a range such as 6000:6010.');
		if (ends.length > 1 && proto === 'any') throw new ApiError('bad-request', 'A port range needs a protocol: tcp or udp.');
		const rule = { action: b.oneOf('action', ['allow', 'deny', 'reject', 'limit'] as const), port, proto, from: b.has('from') ? input.source(b.text('from')) : null };
		await on(c, h, 'firewall.add', `${rule.action} ${port}/${proto} from ${rule.from ?? 'anywhere'}`, () => system.addRule(h, rule));
		return c.json({});
	});
	api.post('/servers/:id/firewall/delete', async (c) => {
		const h = host(c);
		const b = await body(c);
		const rule = { n: b.int('n', 1, 10_000), to: b.text('to'), action: b.text('action'), from: b.text('from') };
		await on(c, h, 'firewall.delete', `${rule.action} ${rule.to} from ${rule.from}`, () => system.deleteRule(h, rule));
		return c.json({});
	});

	// ---- network ----

	api.get('/servers/:id/listeners', async (c) => c.json(await listListeners(host(c))));
	api.post('/servers/:id/tunnels', async (c) => {
		const h = host(c);
		const b = await body(c);
		const to = input.address(b.text('host', { label: 'Address' }));
		const port = b.int('port', 1, 65535, 'Port');
		const local = b.has('localPort') ? b.int('localPort', 1024, 65535, 'Local port') : 0;
		return c.json(await on(c, h, 'tunnel.open', `${to}:${port}`, () => panel.tunnels.open(h.id, to, port, local)));
	});
	api.delete('/tunnels/:id', async (c) => {
		const id = c.req.param('id');
		const t = panel.tunnels.list().find((x) => x.id === id);
		if (!t) throw new ApiError('not-found', 'That tunnel is already closed.');
		await on(c, engine.get(t.serverId), 'tunnel.close', `${t.host}:${t.port}`, () => panel.tunnels.close(id));
		return c.json({});
	});
	api.put('/servers/:id/certs', async (c) => {
		const h = host(c);
		const targets = (await body(c)).list('targets', 50).map((t) => {
			const [name, port, ...rest] = String(t).trim().toLowerCase().split(':');
			if (rest.length || (port !== undefined && !(Number(port) > 0 && Number(port) < 65536))) throw new ApiError('bad-request', 'Write a name, or a name and port such as mail.example.com:993.');
			return input.address(name ?? '', 'Name') + (port && port !== '443' ? `:${Number(port)}` : '');
		});
		await on(c, h, 'certs.watch', targets.join(', '), () => store.saveCerts(h.id, [...new Set(targets)]));
		panel.emit({ type: 'server', server: panel.view(h.id) });
		void panel.certs.tick();
		return c.json({});
	});

	// ---- fleet ----

	const snippet = (b: Input) => ({ name: b.text('name', { max: 80, label: 'Name' }).trim(), script: b.text('script', { max: 64 * 1024, label: 'Script' }), sudo: b.bool('sudo') });
	api.get('/snippets', (c) => c.json(store.snippets()));
	api.post('/snippets', async (c) => {
		const s = snippet(await body(c));
		await act(c, null, 'snippet.add', s.name, () => store.saveSnippet(s));
		return c.json(store.snippets());
	});
	api.put('/snippets/:id', async (c) => {
		const s = snippet(await body(c));
		await act(c, null, 'snippet.edit', s.name, () => store.saveSnippet(s, idParam(c)));
		return c.json(store.snippets());
	});
	api.delete('/snippets/:id', async (c) => {
		const id = idParam(c);
		await act(c, null, 'snippet.remove', store.snippets().find((s) => s.id === id)?.name ?? '', () => store.removeSnippet(id));
		return c.json(store.snippets());
	});

	api.get('/runs', (c) => c.json(panel.runs.list()));
	api.get('/runs/:id', (c) => c.json(panel.runs.get(c.req.param('id'))));
	api.post('/runs', async (c) => {
		const b = await body(c);
		const script = b.text('script', { max: 64 * 1024, label: 'Script' });
		const sudo = b.bool('sudo');
		const hosts = panel.runs.hosts(b.list('serverIds', 1000).map(Number));
		if (!hosts.length) throw new ApiError('bad-request', 'Choose at least one server.');
		const title = b.has('title') ? b.text('title', { max: 120 }) : script.trim().split('\n')[0]!.slice(0, 120);
		const run = panel.runs.start({
			title,
			kind: 'script',
			script,
			sudo,
			hosts,
			cmd: () => runInput,
			input: script,
			locale: true,
			finished: (h, t) =>
				panel.audit.add({ serverId: h.id, serverName: h.target.name, action: 'run', detail: `${sudo ? 'as root: ' : ''}${script}`, ok: t.status === 'done', ip: c.get('ip') }),
		});
		return c.json(run);
	});
	/** One password for many servers. Each is asked only once, so a wrong one locks nobody out. */
	api.post('/fleet/sudo', async (c) => {
		const b = await body(c);
		const password = b.text('password', { max: 1024, label: 'Password' });
		const refused: (Refusal & { id: number })[] = [];
		await each(panel.runs.hosts(b.list('serverIds', 1000).map(Number)), 20, async (h) => {
			try {
				await on(c, h, 'sudo.unlock', '', () => h.unlockSudo(password));
			} catch (e) {
				refused.push({ id: h.id, name: h.target.name, message: toApiError(e).message });
			}
		});
		return c.json(refused);
	});
	api.post('/fleet/updates', async (c) => {
		const hosts = panel.runs.hosts((await body(c)).list('serverIds', 1000).map(Number));
		if (!hosts.length) throw new ApiError('bad-request', 'Choose at least one server.');
		const run = panel.runs.start({
			title: 'Update packages',
			kind: 'updates',
			script: 'Upgrade all packages',
			sudo: true,
			hosts,
			cmd: system.upgradeCmd,
			locale: false,
			finished: (h, t) => {
				panel.audit.add({ serverId: h.id, serverName: h.target.name, action: 'updates.install', detail: '', ok: t.status === 'done', ip: c.get('ip') });
				void h.refreshFacts(true);
			},
		});
		return c.json(run);
	});
	api.post('/runs/:id/cancel', async (c) => {
		const run = panel.runs.get(c.req.param('id'));
		await act(c, null, 'run.cancel', run.title, () => panel.runs.cancel(run.id));
		return c.json({});
	});

	// ---- websites ----

	const siteOf = (b: Input) => ({ web: b.oneOf('server', input.webKinds), file: input.absolutePath(b.text('file', { max: 4096 })) });
	api.get('/servers/:id/sites', async (c) => c.json(await sites.listSites(host(c))));
	api.get('/servers/:id/sites/file', async (c) => {
		const { web, file } = siteOf(new Input({ server: c.req.query('server'), file: c.req.query('file') }));
		return c.json(await sites.readSite(host(c), web, file));
	});
	api.put('/servers/:id/sites/file', async (c) => {
		const h = host(c);
		const b = await body(c);
		const { web, file } = siteOf(b);
		const content = b.text('content', { min: 0, max: 1024 * 1024, label: 'Config' });
		return c.json({ loaded: await on(c, h, 'site.save', file, () => sites.saveSite(h, web, file, content, b.text('hash'))) });
	});
	api.post('/servers/:id/sites', async (c) => {
		const h = host(c);
		const b = await body(c);
		const web = b.oneOf('server', input.webKinds);
		const s = input.newSite(b);
		return c.json({ loaded: await on(c, h, 'site.add', `${s.names.join(' ')} from ${s.target}`, () => sites.createSite(h, web, s)) });
	});
	api.post('/servers/:id/sites/toggle', async (c) => {
		const h = host(c);
		const b = await body(c);
		const { web, file } = siteOf(b);
		const enabled = b.bool('enabled');
		return c.json({ loaded: await on(c, h, enabled ? 'site.enable' : 'site.disable', file, () => sites.toggleSite(h, web, file, enabled)) });
	});
	api.post('/servers/:id/sites/remove', async (c) => {
		const h = host(c);
		const { web, file } = siteOf(await body(c));
		return c.json({ loaded: await on(c, h, 'site.remove', file, () => sites.removeSite(h, web, file)) });
	});
	api.post('/servers/:id/sites/setup', async (c) => {
		const h = host(c);
		const web = (await body(c)).oneOf('server', input.webKinds);
		return c.json({ loaded: await on(c, h, 'site.setup', web, () => sites.setupSites(h, web)) });
	});
	api.get('/servers/:id/sites/install', async (c) => c.json(await sites.installOptions(host(c))));
	api.post('/servers/:id/sites/install', async (c) => {
		const h = host(c);
		const b = await body(c);
		const web = b.oneOf('server', input.webOffers);
		const cmd = await sites.installCmd(h, web, b.bool('firewall'));
		if (!h.elevated) await h.run(sh`true`, { sudo: true }); // asks for the password before the run starts
		const run = panel.runs.start({
			title: `Install ${web} on ${h.target.name}`,
			script: `Install ${web} with ${h.caps?.pkg}`,
			sudo: true,
			hosts: [h],
			cmd: () => cmd,
			locale: false,
			finished: (_, t) => {
				panel.audit.add({ serverId: h.id, serverName: h.target.name, action: 'site.install', detail: web, ok: t.status === 'done', ip: c.get('ip') });
				// so that the first site can be added right away. If it fails, "New site" offers it again
				if (t.status === 'done') void sites.setupSites(h, web).catch(() => {});
			},
		});
		return c.json(run);
	});
	api.post('/servers/:id/sites/test', async (c) => c.json({ message: await sites.testConfig(host(c), (await body(c)).oneOf('server', input.webKinds)) }));
	api.post('/servers/:id/sites/certificate', async (c) => {
		const h = host(c);
		const b = await body(c);
		const { web, file } = siteOf(b);
		const { cmd, names } = await sites.certificateCmd(h, web, file, input.email(b.text('email', { label: 'Email' })));
		const run = panel.runs.start({
			title: `Certificate for ${names.join(', ')}`,
			script: cmd.toString(),
			sudo: true,
			hosts: [h],
			cmd: () => cmd,
			locale: false,
			finished: (_, t) => panel.audit.add({ serverId: h.id, serverName: h.target.name, action: 'site.certificate', detail: names.join(' '), ok: t.status === 'done', ip: c.get('ip') }),
		});
		return c.json(run);
	});

	// ---- repos on servers ----

	const { github } = panel;
	const repoPath = (b: Input) => input.absolutePath(b.text('path', { max: 4096, label: 'Path' }));
	/** Git only runs in repos the user added, see actions/git.ts. */
	const managed = (h: Host, path: string | undefined) => store.repo(h.id, input.absolutePath(path));

	api.get('/repos', (c) => c.json(store.repos()));
	api.get('/servers/:id/repos', async (c) => {
		const h = host(c);
		return c.json(await git.listRepos(h, store.repos().filter((r) => r.serverId === h.id), github.host));
	});
	api.get('/servers/:id/repos/found', async (c) => {
		const h = host(c);
		const known = new Set(store.repos().filter((r) => r.serverId === h.id).map((r) => r.path));
		return c.json((await git.findRepos(h)).filter((r) => !known.has(r.path)));
	});
	api.post('/servers/:id/repos', async (c) => {
		const h = host(c);
		const path = repoPath(await body(c));
		const root = await on(c, h, 'repo.add', path, async () => {
			const top = await git.repoRoot(h, path);
			store.addRepo(h.id, top);
			return top;
		});
		return c.json({ path: root });
	});
	api.delete('/servers/:id/repos', async (c) => {
		const h = host(c);
		const { path } = managed(h, c.req.query('path'));
		await on(c, h, 'repo.remove', path, () => store.removeRepo(h.id, path));
		return c.json({});
	});
	api.get('/servers/:id/repo', async (c) => {
		const h = host(c);
		return c.json(await git.repoDetail(h, managed(h, c.req.query('path')), github.host));
	});
	api.get('/servers/:id/repo/changes', async (c) => {
		const h = host(c);
		return c.json(await git.repoChanges(h, managed(h, c.req.query('path')).path));
	});
	for (const [name, fn] of [['fetch', git.fetchRepo], ['pull', git.pullRepo], ['push', git.pushRepo]] as const) {
		api.post(`/servers/:id/repo/${name}`, async (c) => {
			const h = host(c);
			const { path } = managed(h, repoPath(await body(c)));
			await on(c, h, `repo.${name}`, path, () => fn(h, path));
			return c.json({});
		});
	}
	api.post('/servers/:id/repo/switch', async (c) => {
		const h = host(c);
		const b = await body(c);
		const { path } = managed(h, repoPath(b));
		const branch = input.branchName(b.text('branch', { label: 'Branch' }));
		await on(c, h, 'repo.switch', `${path} to ${branch}`, () => git.switchBranch(h, path, branch, b.bool('create')));
		return c.json({});
	});
	api.post('/servers/:id/repo/commit', async (c) => {
		const h = host(c);
		const b = await body(c);
		const { path } = managed(h, repoPath(b));
		const msg = b.text('message', { max: 20_000, label: 'Message' });
		const list = b.has('files') ? b.list('files', 5000) : null;
		if (list && (!list.length || !list.every((f): f is string => typeof f === 'string' && f !== '' && !f.includes('\0')))) throw new ApiError('bad-request', 'Choose the files to commit.');
		const author = b.has('name') ? { name: b.text('name', { max: 200, label: 'Name' }), email: b.text('email', { max: 200, label: 'Email' }) } : null;
		await on(c, h, 'repo.commit', `${path}: ${msg.split('\n')[0]}`, () => git.commitRepo(h, path, { message: msg, files: list as string[] | null, author }));
		return c.json({});
	});
	api.put('/servers/:id/repo/deploy', async (c) => {
		const h = host(c);
		const b = await body(c);
		const r = { ...managed(h, repoPath(b)), deploy: b.text('deploy', { min: 0, max: 64 * 1024, label: 'Script' }), deploySudo: b.bool('sudo') };
		await on(c, h, 'repo.deploy-edit', `${r.path}: ${r.deploySudo ? 'as root: ' : ''}${r.deploy}`, () => store.saveDeploy(r));
		return c.json({});
	});
	api.post('/servers/:id/repo/deploy', async (c) => {
		const h = host(c);
		const r = managed(h, repoPath(await body(c)));
		const { cmd, sudo, input: script } = await git.deployCmd(h, r);
		const run = panel.runs.start({
			title: `Deploy ${r.path}`,
			script: r.deploy,
			sudo,
			hosts: [h],
			cmd: () => cmd,
			input: script,
			locale: true,
			finished: (_, t) => panel.audit.add({ serverId: h.id, serverName: h.target.name, action: 'repo.deploy', detail: r.path, ok: t.status === 'done', ip: c.get('ip') }),
		});
		return c.json(run);
	});

	/** Gives a server its own key to one GitHub repo. The account's token stays in the panel. */
	const allow = async (c: Ctx, h: Host, slug: string, write: boolean, path: string | null) =>
		on(c, h, 'github.key', `${slug}${write ? ' with push' : ''}`, async () => {
			const key = await git.deployKey(h, slug, await github.knownHosts(), path);
			await github.allowKey(slug, `wyvern: ${h.target.name}`, key, write);
		});
	const slugIn = (b: Input) => input.repoSlug(...(b.text('github', { max: 201, label: 'Repo' }).split('/', 2) as [string, string?]));
	api.post('/servers/:id/repos/clone', async (c) => {
		const h = host(c);
		const b = await body(c);
		const slug = b.has('github') ? slugIn(b) : null;
		const url = slug ? github.sshUrl(slug) : input.cloneUrl(b.text('url', { max: 2048, label: 'URL' }));
		const path = await git.prepareClone(h, repoPath(b));
		if (slug) await allow(c, h, slug, b.bool('write'), null);
		const shown = cleanRemote(url);
		const run = panel.runs.start({
			title: `Clone ${shown}`,
			script: `git clone ${shown} ${path}`,
			sudo: false,
			hosts: [h],
			cmd: () => git.cloneCmd(url, path, slug && git.deployKeySsh(slug)),
			locale: true,
			finished: (_, t) => {
				if (t.status === 'done') store.addRepo(h.id, path);
				panel.audit.add({ serverId: h.id, serverName: h.target.name, action: 'repo.clone', detail: `${shown} to ${path}`, ok: t.status === 'done', ip: c.get('ip') });
			},
		});
		return c.json(run);
	});
	api.post('/servers/:id/repo/link', async (c) => {
		const h = host(c);
		const b = await body(c);
		const { path } = managed(h, repoPath(b));
		const slug = slugIn(b);
		await allow(c, h, slug, b.bool('write'), path);
		await git.useDeployKey(h, path, slug, github.sshUrl(slug));
		return c.json({});
	});

	// ---- GitHub ----

	api.get('/github', (c) => c.json(github.status()));
	api.post('/github/connect', async (c) => {
		fresh(c);
		return c.json(await act(c, null, 'github.connect', '', () => github.connect()));
	});
	api.post('/github/cancel', (c) => {
		github.cancel();
		return c.json(github.status());
	});
	api.delete('/github', async (c) => {
		await act(c, null, 'github.disconnect', '', () => github.disconnect());
		return c.json(github.status());
	});
	const slugOf = (c: Ctx) => input.repoSlug(c.req.param('owner'), c.req.param('name'));
	const hub = '/github/repos/:owner/:name';
	api.get('/github/repos', async (c) => c.json(await github.repos(c.req.query('refresh') === '1')));
	api.get(hub, async (c) => c.json(await github.repo(slugOf(c))));
	api.get(`${hub}/pulls`, async (c) => c.json(await github.pulls(slugOf(c))));
	api.get(`${hub}/pulls/:n`, async (c) => c.json(await github.pull(slugOf(c), idParam(c, 'n'))));
	api.get(`${hub}/issues`, async (c) => c.json(await github.issues(slugOf(c))));
	api.get(`${hub}/runs`, async (c) => c.json(await github.runs(slugOf(c))));
	api.post(`${hub}/pulls/:n/merge`, async (c) => {
		const [slug, n, b] = [slugOf(c), idParam(c, 'n'), await body(c)];
		const method = b.oneOf('method', ['squash', 'merge', 'rebase'] as const);
		const sha = b.text('sha', { max: 64 });
		await act(c, null, 'github.merge', `${slug}#${n}`, () => github.merge(slug, n, method, sha));
		return c.json({});
	});
	api.post(`${hub}/pulls/:n/state`, async (c) => {
		const [slug, n] = [slugOf(c), idParam(c, 'n')];
		const state = (await body(c)).oneOf('state', ['open', 'closed'] as const);
		await act(c, null, `github.${state === 'open' ? 'reopen' : 'close'}`, `${slug}#${n}`, () => github.setPullState(slug, n, state));
		return c.json({});
	});
	api.post(`${hub}/issues`, async (c) => {
		const [slug, b] = [slugOf(c), await body(c)];
		const title = b.text('title', { max: 256, label: 'Title' });
		const text = b.text('body', { min: 0, max: 65_536, label: 'Description' });
		await act(c, null, 'github.issue', `${slug}: ${title}`, () => github.openIssue(slug, title, text));
		return c.json({});
	});
	api.post(`${hub}/issues/:n/state`, async (c) => {
		const [slug, n] = [slugOf(c), idParam(c, 'n')];
		const state = (await body(c)).oneOf('state', ['open', 'closed'] as const);
		await act(c, null, `github.${state === 'open' ? 'reopen' : 'close'}`, `${slug}#${n}`, () => github.setIssueState(slug, n, state));
		return c.json({});
	});
	api.post(`${hub}/issues/:n/comments`, async (c) => {
		const [slug, n] = [slugOf(c), idParam(c, 'n')];
		const text = (await body(c)).text('body', { max: 65_536, label: 'Comment' });
		await act(c, null, 'github.comment', `${slug}#${n}`, () => github.comment(slug, n, text));
		return c.json({});
	});
	api.post(`${hub}/runs/:n`, async (c) => {
		const [slug, n] = [slugOf(c), idParam(c, 'n')];
		const action = (await body(c)).oneOf('action', ['rerun', 'rerun-failed-jobs', 'cancel'] as const);
		await act(c, null, action === 'cancel' ? 'github.cancel' : 'github.rerun', `${slug} run ${n}`, () => github.runAction(slug, n, action));
		return c.json({});
	});

	// ---- alerts and audit ----

	const rule = (b: Input) => ({
		kind: b.oneOf('kind', input.alertKinds),
		threshold: b.int('threshold', 0, 10_000, 'Threshold'),
		minutes: b.int('minutes', 0, 1440, 'Minutes'),
		tag: b.has('tag') ? b.text('tag', { max: 32 }).toLowerCase() : null,
		enabled: b.bool('enabled'),
	});
	const describe = (r: ReturnType<typeof rule>) => `${r.kind} ${r.threshold} for ${r.minutes} min${r.tag ? ` on ${r.tag}` : ''}${r.enabled ? '' : ' (off)'}`;
	api.get('/alerts/rules', (c) => c.json(panel.alerts.rules()));
	api.post('/alerts/rules', async (c) => {
		const r = rule(await body(c));
		await act(c, null, 'alert.add', describe(r), () => panel.alerts.saveRule(r));
		return c.json(panel.alerts.rules());
	});
	api.put('/alerts/rules/:id', async (c) => {
		const r = rule(await body(c));
		await act(c, null, 'alert.edit', describe(r), () => panel.alerts.saveRule(r, idParam(c)));
		return c.json(panel.alerts.rules());
	});
	api.delete('/alerts/rules/:id', async (c) => {
		const id = idParam(c);
		const r = panel.alerts.rules().find((x) => x.id === id);
		await act(c, null, 'alert.remove', r ? describe(r) : '', () => panel.alerts.removeRule(id));
		return c.json(panel.alerts.rules());
	});
	api.get('/alerts/channels', (c) => c.json(panel.alerts.channels()));
	const url = (b: Input, k: keyof Channels) => input.httpUrl(b.has(k) ? b.text(k, { min: 0, max: 2048 }).trim() : '');
	api.put('/alerts/channels', async (c) => {
		const b = await body(c);
		const channels = { discord: url(b, 'discord'), ntfy: url(b, 'ntfy'), webhook: url(b, 'webhook') };
		await act(c, null, 'alert.channels', Object.entries(channels).filter(([, v]) => v).map(([k]) => k).join(', '), () => panel.alerts.saveChannels(channels));
		return c.json(channels);
	});
	api.post('/alerts/test', async (c) => {
		const b = await body(c);
		const kind = b.oneOf('kind', ['discord', 'ntfy', 'webhook'] as const);
		await act(c, null, 'alert.test', kind, () => panel.alerts.test(kind, input.httpUrl(b.text('url', { max: 2048, label: 'URL' }))));
		return c.json({});
	});
	api.post('/alerts/dismiss', async (c) => {
		const b = await body(c);
		const dismissed = b.bool('dismissed');
		const changed = panel.alerts.dismiss(b.list('keys', 10_000).map(String), dismissed);
		for (const list of Map.groupBy(changed, (a) => a.serverId).values()) {
			const { serverId, serverName } = list[0]!;
			panel.audit.add({ serverId, serverName, action: dismissed ? 'alert.dismiss' : 'alert.restore', detail: list.map((a) => a.message).join(', '), ok: true, ip: c.get('ip') });
		}
		return c.json({});
	});
	api.get('/audit', (c) => {
		const before = Number(c.req.query('before')) || undefined;
		const serverId = Number(c.req.query('server')) || undefined;
		return c.json(panel.audit.list({ limit: 100, ...(before ? { before } : {}), ...(serverId ? { serverId } : {}) }));
	});

	api.all('*', () => {
		throw new ApiError('not-found', 'Not found.');
	});
	app.route('/api', api);
	app.get('*', serveWeb());
	return app;
}
