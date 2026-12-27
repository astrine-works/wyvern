import { setTimeout as sleep } from 'node:timers/promises';
import type { GitHubIssue, GitHubPull, GitHubPullDetail, GitHubRepo, GitHubRun, GitHubStatus, MergeMethod } from '../shared/api.ts';
import type { GitHubApp } from './config.ts';
import type { Vault } from './crypto.ts';
import type { Settings } from './db.ts';
import { ApiError, message } from './errors.ts';

const SCOPE = 'repo';
const MAX_PAGES = 10;
const FRESH = 60_000;

// GitHub's answers are read field by field, so a missing or odd one cannot break a page
type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (typeof v === 'object' && v !== null ? (v as Json) : {});
const list = (v: unknown): Json[] => (Array.isArray(v) ? v.map(obj) : []);
const str = (v: unknown, otherwise = ''): string => (typeof v === 'string' ? v : otherwise);
const num = (v: unknown): number => (typeof v === 'number' ? v : 0);
const time = (v: unknown): number => Date.parse(str(v)) || 0;
interface Flow {
	code: string;
	url: string;
	expires: number;
	stop: AbortController;
}

/**
 * The owner's GitHub account. It connects with the OAuth device flow, which needs no secret and no
 * address that GitHub can reach. The token is stored sealed, is only ever sent to GitHub, and never
 * goes to a browser or a server: servers get a key for one repo instead.
 */
export class GitHub {
	readonly #settings: Settings;
	readonly #vault: Vault;
	readonly #app: GitHubApp;
	#flow: Flow | null = null;
	#problem: string | null = null;
	/** Goes up whenever an attempt to connect starts or ends, so that a late answer to an old one is dropped. */
	#attempt = 0;
	#repos: { at: number; list: Promise<GitHubRepo[]> } | null = null;

	constructor(settings: Settings, vault: Vault, app: GitHubApp) {
		this.#settings = settings;
		this.#vault = vault;
		this.#app = app;
	}

	get host() {
		return this.#app.ssh;
	}
	get #account(): { token: string; user: string } | null {
		const sealed = this.#settings.get('github');
		return sealed ? JSON.parse(this.#vault.open(sealed, 'github')) : null;
	}

	status(): GitHubStatus {
		return {
			user: this.#account?.user ?? null,
			flow: this.#flow && { code: this.#flow.code, url: this.#flow.url, expires: this.#flow.expires },
			problem: this.#problem,
		};
	}

	// ---- connecting ----

	async connect(): Promise<GitHubStatus> {
		const { clientId } = this.#app;
		this.cancel();
		const attempt = this.#attempt;
		const r = await this.#oauth('/login/device/code', { client_id: clientId, scope: SCOPE });
		if (attempt !== this.#attempt) return this.status();
		if (r.error) throw new ApiError('remote', r.error === 'device_flow_disabled' ? "Wyvern's app on GitHub does not allow the device flow." : "GitHub does not know Wyvern's app.");
		const flow: Flow = { code: str(r.user_code), url: this.#link(r.verification_uri), expires: Date.now() + num(r.expires_in) * 1000, stop: new AbortController() };
		this.#flow = flow;
		void this.#poll(flow, clientId, str(r.device_code), num(r.interval) || 5);
		return this.status();
	}
	cancel() {
		this.#attempt++;
		this.#flow?.stop.abort();
		this.#flow = null;
		this.#problem = null;
	}
	disconnect() {
		this.cancel();
		this.#repos = null;
		this.#settings.delete('github');
	}

	async #poll(flow: Flow, clientId: string, deviceCode: string, interval: number) {
		const end = (problem: string | null) => {
			if (this.#flow !== flow) return;
			this.#flow = null;
			this.#problem = problem;
		};
		for (let wait = interval; Date.now() < flow.expires; ) {
			await sleep(wait * 1000);
			if (flow.stop.signal.aborted) return;
			let r: Json;
			try {
				r = await this.#oauth('/login/oauth/access_token', { client_id: clientId, device_code: deviceCode, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' });
			} catch {
				continue; // a lost connection is no answer
			}
			if (flow.stop.signal.aborted) return;
			if (typeof r.access_token === 'string') {
				try {
					const token = r.access_token;
					const user = str(obj(await this.#call('GET', '/user', undefined, token)).login);
					if (flow.stop.signal.aborted) return;
					this.#settings.set('github', this.#vault.seal(JSON.stringify({ token, user }), 'github'));
					this.#repos = null;
					return end(null);
				} catch (e) {
					return end(message(e));
				}
			}
			if (r.error === 'slow_down') wait = num(r.interval) || wait + 5;
			else if (r.error !== 'authorization_pending') return end(r.error === 'access_denied' ? 'You declined the request on GitHub.' : r.error === 'expired_token' ? 'The code expired. Try again.' : 'GitHub refused the login.');
		}
		end('The code expired. Try again.');
	}

	async #oauth(path: string, body: Json): Promise<Json> {
		const res = await this.#fetch(`${this.#app.web}${path}`, { method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/json' }, body: JSON.stringify(body) });
		const json = obj(await res.json().catch(() => null));
		if (res.ok || json.error) return json;
		if (res.status === 404) return { error: 'unknown_client' };
		throw new ApiError('remote', `GitHub answered with HTTP ${res.status}.`);
	}

	// ---- calling ----

	async #fetch(url: string, init: RequestInit): Promise<Response> {
		try {
			return await fetch(url, { signal: AbortSignal.timeout(20_000), ...init });
		} catch (e) {
			throw new ApiError('remote', `GitHub is not reachable: ${message(e instanceof Error ? (e.cause ?? e) : e)}`);
		}
	}
	async #call(method: string, path: string, body?: Json, token = this.#account?.token): Promise<unknown> {
		if (!token) throw new ApiError('conflict', 'Connect GitHub first.');
		const res = await this.#fetch(`${this.#app.api}${path}`, {
			method,
			headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${token}`, 'user-agent': 'wyvern', 'x-github-api-version': '2022-11-28', ...(body ? { 'content-type': 'application/json' } : {}) },
			...(body ? { body: JSON.stringify(body) } : {}),
		});
		const json: unknown = await res.json().catch(() => null);
		if (res.ok) return json;
		if (res.status === 401) {
			const problem = 'GitHub no longer accepts this login. Connect again.';
			// a late answer to an old token says nothing about the one in use
			if (token === this.#account?.token) {
				this.disconnect();
				this.#problem = problem;
			}
			throw new ApiError('conflict', problem);
		}
		if (res.headers.get('x-ratelimit-remaining') === '0') {
			const min = Math.ceil((Number(res.headers.get('x-ratelimit-reset')) * 1000 - Date.now()) / 60_000);
			throw new ApiError('remote', `GitHub allows no more requests for ${Math.max(1, min)} min.`);
		}
		if (res.headers.get('x-github-sso')?.startsWith('required')) throw new ApiError('remote', 'This organization needs you to authorize the app for single sign-on on GitHub.');
		const why = [obj(json), ...list(obj(json).errors)].flatMap((e) => str(e.message) || []).join('. ');
		throw new ApiError(res.status === 404 ? 'not-found' : 'remote', `GitHub: ${(why || `HTTP ${res.status}`).slice(0, 500)}`);
	}
	/** Links go into the page, so only GitHub's own are passed on. */
	#link(url: unknown): string {
		return typeof url === 'string' && url.startsWith(`${this.#app.web}/`) ? url : this.#app.web;
	}

	// ---- repos ----

	repos(refresh: boolean): Promise<GitHubRepo[]> {
		if (!refresh && this.#repos && Date.now() - this.#repos.at < FRESH) return this.#repos.list;
		const all = this.#allRepos();
		this.#repos = { at: Date.now(), list: all };
		all.catch(() => (this.#repos = null));
		return all;
	}
	async #allRepos(): Promise<GitHubRepo[]> {
		const out: GitHubRepo[] = [];
		for (let page = 1; page <= MAX_PAGES; page++) {
			const some = list(await this.#call('GET', `/user/repos?sort=pushed&per_page=100&page=${page}`));
			out.push(...some.map((r) => this.#repo(r)));
			if (some.length < 100) break;
		}
		return out;
	}
	#repo(r: Json): GitHubRepo {
		const may = obj(r.permissions);
		return {
			slug: str(r.full_name),
			description: str(r.description),
			private: r.private === true,
			archived: r.archived === true,
			branch: str(r.default_branch),
			pushed: time(r.pushed_at),
			open: num(r.open_issues_count),
			url: this.#link(r.html_url),
			canPush: may.push === true,
			canAdmin: may.admin === true,
			merge: (['squash', 'merge', 'rebase'] as const).filter((m) => r[{ squash: 'allow_squash_merge', merge: 'allow_merge_commit', rebase: 'allow_rebase_merge' }[m]] !== false),
		};
	}
	async repo(slug: string): Promise<GitHubRepo> {
		return this.#repo(obj(await this.#call('GET', `/repos/${slug}`)));
	}

	#pull(p: Json): GitHubPull {
		return {
			number: num(p.number),
			title: str(p.title),
			author: str(obj(p.user).login, 'ghost'),
			head: str(obj(p.head).ref),
			base: str(obj(p.base).ref),
			sha: str(obj(p.head).sha),
			draft: p.draft === true,
			updated: time(p.updated_at),
			url: this.#link(p.html_url),
		};
	}
	async pulls(slug: string): Promise<GitHubPull[]> {
		return list(await this.#call('GET', `/repos/${slug}/pulls?state=open&sort=updated&direction=desc&per_page=100`)).map((p) => this.#pull(p));
	}
	async pull(slug: string, n: number): Promise<GitHubPullDetail> {
		const p = obj(await this.#call('GET', `/repos/${slug}/pulls/${n}`));
		return {
			...this.#pull(p),
			body: str(p.body),
			additions: num(p.additions),
			deletions: num(p.deletions),
			files: num(p.changed_files),
			mergeable: typeof p.mergeable === 'boolean' ? p.mergeable : null,
			mergeState: str(p.mergeable_state, 'unknown'),
		};
	}
	/** `sha` is the version the user looked at. GitHub refuses if someone pushed since. */
	async merge(slug: string, n: number, method: MergeMethod, sha: string) {
		await this.#call('PUT', `/repos/${slug}/pulls/${n}/merge`, { merge_method: method, sha });
	}
	async setPullState(slug: string, n: number, state: 'open' | 'closed') {
		await this.#call('PATCH', `/repos/${slug}/pulls/${n}`, { state });
	}

	async issues(slug: string): Promise<GitHubIssue[]> {
		return list(await this.#call('GET', `/repos/${slug}/issues?state=open&sort=updated&per_page=100`))
			.filter((i) => !i.pull_request) // GitHub counts pull requests as issues
			.map((i) => ({
				number: num(i.number),
				title: str(i.title),
				body: str(i.body),
				author: str(obj(i.user).login, 'ghost'),
				labels: list(i.labels).flatMap((l) => str(l.name) || []),
				comments: num(i.comments),
				updated: time(i.updated_at),
				url: this.#link(i.html_url),
			}));
	}
	async openIssue(slug: string, title: string, body: string) {
		await this.#call('POST', `/repos/${slug}/issues`, { title, body });
	}
	/** Comments on an issue or a pull request, which share their numbers. */
	async comment(slug: string, n: number, body: string) {
		await this.#call('POST', `/repos/${slug}/issues/${n}/comments`, { body });
	}
	async setIssueState(slug: string, n: number, state: 'open' | 'closed') {
		await this.#call('PATCH', `/repos/${slug}/issues/${n}`, { state });
	}

	async runs(slug: string): Promise<GitHubRun[]> {
		return list(obj(await this.#call('GET', `/repos/${slug}/actions/runs?per_page=50`)).workflow_runs).map((r) => ({
			id: num(r.id),
			workflow: str(r.name),
			title: str(r.display_title),
			branch: str(r.head_branch),
			event: str(r.event),
			state: str(r.status === 'completed' ? r.conclusion : r.status, 'unknown'),
			finished: r.status === 'completed',
			started: time(r.run_started_at) || time(r.created_at),
			updated: time(r.updated_at),
			url: this.#link(r.html_url),
		}));
	}
	async runAction(slug: string, id: number, action: 'rerun' | 'rerun-failed-jobs' | 'cancel') {
		await this.#call('POST', `/repos/${slug}/actions/runs/${id}/${action}`);
	}

	// ---- keys for servers ----

	sshUrl(slug: string) {
		return `git@${this.host}:${slug}.git`;
	}
	/** GitHub's SSH host keys, fetched over HTTPS so that a server need not trust what it is first shown. */
	async knownHosts(): Promise<string[]> {
		const { ssh_keys } = obj(await this.#call('GET', '/meta'));
		const keys = Array.isArray(ssh_keys) ? ssh_keys.filter((k) => /^[a-z0-9-]+ [A-Za-z0-9+/=]+$/.test(str(k))) : [];
		if (!keys.length) throw new ApiError('remote', 'GitHub did not say what its SSH host keys are.');
		return keys.map((k) => `${this.host} ${k}`);
	}
	/** Lets one key into one repo. All copies on a server share it, so it can gain the right to push but not lose it. */
	async allowKey(slug: string, title: string, publicKey: string, write: boolean) {
		const [type, key] = publicKey.split(' ') as [string, string];
		const held = list(await this.#call('GET', `/repos/${slug}/keys?per_page=100`)).find((k) => str(k.key).split(' ')[1] === key);
		if (held && (held.read_only !== true || !write)) return;
		if (held) await this.#call('DELETE', `/repos/${slug}/keys/${num(held.id)}`);
		await this.#call('POST', `/repos/${slug}/keys`, { title, key: `${type} ${key}`, read_only: !write });
	}
}
