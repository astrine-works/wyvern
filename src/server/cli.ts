#!/usr/bin/env node
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { Auth } from './auth.ts';
import { ConfigError, dataDir, options } from './config.ts';
import { openVault } from './crypto.ts';
import { backupTo, dbPath, nextBackup, openDb, Settings } from './db.ts';
import { version } from './panel.ts';
import { startServer } from './server.ts';

const help = `Wyvern ${version}: a web panel for your Linux servers

Usage
  wyvern                    start the panel
  wyvern reset-password     print a link to choose a new password and authenticator
  wyvern backup [file]      copy the database, also while the panel runs

Options
  --port <n>                port to listen on (7340)
  --host <address>          address to listen on (127.0.0.1)
  --data-dir <dir>          where the database and master key live (~/.local/share/wyvern)
  --tls-cert <file>         certificate for HTTPS, with --tls-key
  --tls-key <file>
  --trust-proxy             a reverse proxy in front handles HTTPS
  --public-url <url>        the address you open in the browser, needed for anything but localhost

Each of these can be set as an environment variable, such as WYVERN_PORT.

Testing
  --insecure-skip-code      do not ask for an authenticator code, only on this machine

https://docs.astrine.works/wyvern/`;

function openExisting(dir: string) {
	if (!existsSync(dbPath(dir))) throw new ConfigError(`There is no Wyvern database in ${dir}. Pass --data-dir if it lives elsewhere.`);
	return openDb(dir);
}

async function main() {
	const { values, positionals } = parseArgs({
		allowPositionals: true,
		options: {
			port: { type: 'string' },
			host: { type: 'string' },
			'data-dir': { type: 'string' },
			'tls-cert': { type: 'string' },
			'tls-key': { type: 'string' },
			'trust-proxy': { type: 'boolean' },
			'public-url': { type: 'string' },
			'insecure-skip-code': { type: 'boolean' },
			help: { type: 'boolean', short: 'h' },
			version: { type: 'boolean', short: 'v' },
		},
	});
	if (values.help) return console.log(help);
	if (values.version) return console.log(version);
	const [command, file, ...rest] = positionals;
	if (rest.length || (file && command !== 'backup')) throw new ConfigError('Too many arguments. See wyvern --help.');

	if (command === 'reset-password') {
		const dir = dataDir(values);
		const db = openExisting(dir);
		const settings = new Settings(db);
		const token = new Auth(db, settings, openVault(dir, settings)).reset();
		console.log(`Everyone is logged out. Servers and keys are unchanged.\nWith the panel running, open this link to set a new password:\n\n  ${settings.get('url') ?? 'http://wyvern.localhost:7340'}/setup#${token}\n`);
		db.close();
		return;
	}
	if (command === 'backup') {
		const dir = dataDir(values);
		const db = openExisting(dir);
		const to = file ? resolve(file) : nextBackup(dir);
		if (existsSync(to)) throw new ConfigError(`${to} already exists.`);
		backupTo(db, to);
		db.close();
		console.log(`Saved ${to}\nThe keys inside need the master key too. Keep ${process.env.WYVERN_MASTER_KEY ? 'WYVERN_MASTER_KEY' : `${dir}/master.key`} somewhere else.`);
		return;
	}
	if (command) throw new ConfigError(`Unknown command: ${command}. See wyvern --help.`);

	const opts = options(values);
	const running = await startServer(opts);
	console.log(`Wyvern ${version} is running at ${running.url}`);
	if (opts.skipCode) {
		console.log('\nTesting mode: no authenticator code is asked for. Do not add servers you care about.\nAn account made now has no authenticator. Run wyvern reset-password before you use it without this option.');
	}
	if (running.setupUrl) console.log(`\nOpen this link to finish the setup. It works once:\n\n  ${running.setupUrl}\n`);
	const stop = () => {
		process.off('SIGINT', stop);
		process.off('SIGTERM', stop);
		void running.stop().then(() => process.exit(0));
	};
	process.on('SIGINT', stop);
	process.on('SIGTERM', stop);
}

main().catch((e) => {
	const known = e instanceof ConfigError || (e as { code?: string }).code?.startsWith('ERR_PARSE_ARGS');
	console.error(known ? (e as Error).message : e);
	process.exit(1);
});
