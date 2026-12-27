// A stand-in for GitHub: the device flow and the parts of its API that Wyvern uses.
import { createServer, type Server } from 'node:http';

export const TOKEN = 'gho_test0123456789';
const at = '2026-12-01T10:00:00Z';

export class FakeGitHub {
	readonly calls: { method: string; path: string; body: Record<string, unknown> }[] = [];
	/** What the user did with the code so far. */
	answer: 'authorization_pending' | 'access_denied' | 'granted' = 'authorization_pending';
	valid = true;
	keys: { id: number; key: string; read_only: boolean; title: string }[] = [];
	hostKeys: string[] = [];
	onKey: (key: string) => void = () => {};
	#server!: Server;
	url = '';

	async start() {
		this.#server = createServer((req, res) => {
			let text = '';
			req.on('data', (d) => (text += d));
			req.on('end', () => {
				const path = req.url!.replace(/\?.*/, '');
				const body = (text ? JSON.parse(text) : {}) as Record<string, unknown>;
				this.calls.push({ method: req.method!, path, body });
				const [status, json] = this.#reply(req.method!, path, body, req.headers.authorization);
				res.writeHead(status, { 'content-type': 'application/json' }).end(json === undefined ? '' : JSON.stringify(json));
			});
		});
		await new Promise<void>((r) => this.#server.listen(0, '127.0.0.1', r));
		this.#server.unref();
		const address = this.#server.address();
		if (typeof address !== 'object' || !address) throw new Error('the stand-in did not start');
		this.url = `http://127.0.0.1:${address.port}`;
		return this;
	}
	get app() {
		return { web: this.url, api: `${this.url}/api`, ssh: 'localhost', clientId: 'client-1' };
	}
	stop() {
		this.#server.closeAllConnections();
		this.#server.close();
	}
	called(method: string, path: string) {
		return this.calls.filter((c) => c.method === method && c.path === path);
	}

	#reply(method: string, path: string, body: Record<string, unknown>, auth: string | undefined): [number, unknown?] {
		if (path === '/login/device/code') {
			if (body.client_id !== 'client-1') return [404, { error: 'Not Found' }];
			return [200, { device_code: 'device', user_code: 'ABCD-1234', verification_uri: `${this.url}/login/device`, expires_in: 900, interval: 1 }];
		}
		if (path === '/login/oauth/access_token') return [200, this.answer === 'granted' ? { access_token: TOKEN, token_type: 'bearer', scope: 'repo' } : { error: this.answer }];
		if (auth !== `Bearer ${TOKEN}` || !this.valid) return [401, { message: 'Bad credentials' }];
		const user = { login: 'octo' };
		const repo = { full_name: 'acme/app', description: '<b>The app</b>', private: true, default_branch: 'main', pushed_at: at, open_issues_count: 2, html_url: `${this.url}/acme/app`, permissions: { admin: true, push: true }, allow_rebase_merge: false };
		const pull = { number: 7, title: 'Add <img src=x onerror=window.pwned=1>', user, head: { ref: 'feature', sha: 'abc123' }, base: { ref: 'main' }, updated_at: at, html_url: 'javascript:alert(1)' };
		const key = `${method} ${path.replace(/^\/api/, '')}`;
		switch (key) {
			case 'GET /user':
				return [200, user];
			case 'GET /user/repos':
				return [200, [repo, { ...repo, full_name: 'acme/old', archived: true, private: false, description: null }]];
			case 'GET /repos/acme/app':
				return [200, repo];
			case 'GET /repos/acme/app/pulls':
				return [200, [pull]];
			case 'GET /repos/acme/app/pulls/7':
				return [200, { ...pull, body: 'What it does', additions: 10, deletions: 2, changed_files: 1, mergeable: true, mergeable_state: 'clean' }];
			case 'PUT /repos/acme/app/pulls/7/merge':
				return body.sha === 'abc123' ? [200, { merged: true }] : [409, { message: 'Head branch was modified' }];
			case 'GET /repos/acme/app/issues':
				return [200, [{ number: 3, title: 'It breaks', body: null, user: null, labels: [{ name: 'bug' }], comments: 1, updated_at: at, html_url: `${this.url}/acme/app/issues/3` }, { number: 7, title: 'a pull request', pull_request: {} }]];
			case 'POST /repos/acme/app/issues':
				return body.title === 'bad' ? [422, { message: 'Validation Failed', errors: [{ message: 'title is bad' }] }] : [201, {}];
			case 'PATCH /repos/acme/app/issues/3':
			case 'PATCH /repos/acme/app/pulls/7':
				return [200, {}];
			case 'POST /repos/acme/app/issues/3/comments':
				return [201, {}];
			case 'GET /repos/acme/app/actions/runs':
				return [200, { workflow_runs: [{ id: 52097549407, name: 'test', display_title: 'Fix it', head_branch: 'main', event: 'push', status: 'completed', conclusion: 'failure', run_started_at: at, updated_at: at, html_url: `${this.url}/acme/app/actions/runs/1` }] }];
			case 'POST /repos/acme/app/actions/runs/52097549407/rerun-failed-jobs':
				return [201, {}];
			case 'GET /meta':
				return [200, { ssh_keys: this.hostKeys }];
			case 'GET /repos/acme/app/keys':
				return [200, this.keys];
			case 'POST /repos/acme/app/keys':
				this.keys.push({ id: this.keys.length + 1, key: String(body.key), read_only: body.read_only === true, title: String(body.title) });
				this.onKey(String(body.key));
				return [201, {}];
		}
		const id = /^DELETE \/repos\/acme\/app\/keys\/(\d+)$/.exec(key)?.[1];
		if (id) {
			this.keys = this.keys.filter((k) => k.id !== Number(id));
			return [204];
		}
		return [404, { message: 'Not Found' }];
	}
}
