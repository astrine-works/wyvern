import type { FoundRepo, Repo, RepoChanges, RepoDetail, RepoView } from '../../shared/api.ts';
import { ApiError, message, toApiError } from '../errors.ts';
import { parseBranches, parseChanges, parseCommits, parseFound, parseStatus, scrub } from '../parse/git.ts';
import type { Host, RunOptions } from '../ssh/host.ts';
import { type Cmd, runInput, sh } from '../ssh/sh.ts';

/**
 * Git runs hooks, filters and other programs named in a repo's own config, even for `git status`.
 * So Wyvern runs it only in repos the user added, and always as the account that owns the repo:
 * as root in someone else's repo it would hand that person root.
 */
interface Access {
	owner: string;
	/** The owner is not the account Wyvern logs in with. */
	sudo: boolean;
}

async function access(h: Host, path: string): Promise<Access> {
	const look = sh`command -v git >/dev/null || exit 9; id -un; stat -L -c %U -- ${path}`;
	let r = await h.run(look);
	if (r.code === 9) throw new ApiError('unsupported', `Git is not installed on ${h.target.name}.`);
	const me = r.out.split('\n')[0]!;
	if (r.code !== 0 && /permission denied/i.test(r.err)) r = await h.run(look, { sudo: true });
	if (r.code !== 0) throw new ApiError('not-found', `${path} does not exist on ${h.target.name}.`);
	const owner = r.out.split('\n')[1]!;
	if (owner === 'UNKNOWN') throw new ApiError('unsupported', `${path} belongs to an account that no longer exists.`);
	return { owner, sudo: owner !== me };
}
/**
 * Wraps a command that will run as root so that it runs as the owner, in the same folder. With -c,
 * the su of util-linux starts a session of its own, which a cancelled run could not end.
 */
const as = (a: Access, cmd: Cmd) =>
	a.sudo && a.owner !== 'root' ? sh`{ f=-c; su --help 2>&1 | grep -q -e --session-command && f=--session-command; su -s /bin/sh "$f" ${cmd.toString()} ${a.owner}; }` : cmd;
/**
 * Enters the repo once and makes sure that it is still the owner's. Someone who controls a folder
 * above it could otherwise swap it for another one between the look and the command.
 */
const enter = (a: Access, path: string, cmd: Cmd) => sh`cd -- ${path} || exit
[ "$(stat -c %U .)" = ${a.owner} ] || { echo ${`${path} changed its owner just now. Nothing was done.`} >&2; exit 1; }
${cmd}`;

/** Nothing can answer a prompt here, so git and ssh must fail instead of waiting for one. */
const quiet = (cmd: Cmd) => sh`GIT_TERMINAL_PROMPT=0; GIT_SSH_COMMAND="$(git config core.sshCommand || echo ssh) -o BatchMode=yes"; export GIT_TERMINAL_PROMPT GIT_SSH_COMMAND
${cmd}`;

type Git = (cmd: Cmd, opts?: RunOptions) => Promise<string>;
async function open(h: Host, path: string): Promise<{ owner: string; git: Git }> {
	const a = await access(h, path);
	return {
		owner: a.owner,
		git: (cmd, opts) =>
			h.ok(enter(a, path, as(a, quiet(cmd))), { sudo: a.sudo, timeout: 60_000, ...opts }).catch((e: unknown) => {
				throw e instanceof ApiError ? new ApiError(e.code, scrub(e.message)) : e;
			}),
	};
}

// ---- looking ----

const statusCmd = sh`d=$(git rev-parse --git-dir) || exit
printf '%s\n' "$(git remote get-url origin 2>/dev/null)"
printf '%s\n' "$(git log -1 --no-show-signature --format=%H%x1f%ct%x1f%an%x1f%s 2>/dev/null)"
b=; for x in rebase-merge rebase-apply MERGE_HEAD CHERRY_PICK_HEAD REVERT_HEAD; do [ -e "$d/$x" ] && b=$x; done; echo "$b"
stat -c %Y -- "$d/FETCH_HEAD" 2>/dev/null || echo 0
git status --porcelain=v2 --branch`;

async function view(repo: Repo, opened: Promise<{ owner: string; git: Git }>, gitHost: string): Promise<RepoView> {
	try {
		const { owner, git } = await opened;
		return { ...repo, status: { owner, ...parseStatus(await git(statusCmd), gitHost) }, error: null };
	} catch (e) {
		const err = toApiError(e);
		return { ...repo, status: null, error: { code: err.code, message: err.message } };
	}
}

/** A few at a time, since servers limit how many sessions one connection may have. */
export async function listRepos(h: Host, repos: Repo[], gitHost: string): Promise<RepoView[]> {
	await h.ready();
	const out: RepoView[] = [];
	const queue = [...repos.entries()];
	const worker = async () => {
		for (let next = queue.shift(); next; next = queue.shift()) out[next[0]] = await view(next[1], open(h, next[1].path), gitHost);
	};
	await Promise.all(Array.from({ length: 4 }, worker));
	return out;
}

export async function repoDetail(h: Host, repo: Repo, gitHost: string): Promise<RepoDetail> {
	const opened = await open(h, repo.path);
	const [v, commits, branches] = await Promise.all([
		view(repo, Promise.resolve(opened), gitHost),
		opened.git(sh`git log -n 100 --no-show-signature --format=%H%x1f%ct%x1f%an%x1f%s 2>/dev/null || true`),
		opened.git(sh`git for-each-ref --sort=-committerdate --count=300 --format='%(refname)%1f%(committerdate:unix)%1f%(upstream:short)%1f%(HEAD)%1f%(symref)' refs/heads refs/remotes`),
	]);
	return { repo: v, commits: parseCommits(commits), branches: parseBranches(branches) };
}

const MAX_DIFF = 400_000;
export async function repoChanges(h: Host, path: string): Promise<RepoChanges> {
	const { git } = await open(h, path);
	const [files, diff, name, email] = await Promise.all([
		// the limits again for the panel, since a hostile server need not keep to its own
		git(sh`git status --porcelain=v1 -z --untracked-files=all | head -c 300000`, { max: 2 * MAX_DIFF }),
		git(sh`git diff HEAD --no-ext-diff --no-textconv --no-color 2>/dev/null | head -c ${MAX_DIFF}`, { max: 2 * MAX_DIFF }),
		git(sh`git config user.name || true`),
		git(sh`git config user.email || true`),
	]);
	return { files: parseChanges(files), diff, truncated: Buffer.byteLength(diff) >= MAX_DIFF, author: name.trim() && email.trim() ? `${name.trim()} <${email.trim()}>` : null };
}

/** Reads two files of each repo it finds and starts nothing in them. Hidden folders and dependencies are skipped. */
export async function findRepos(h: Host): Promise<FoundRepo[]> {
	return parseFound(
		await h.ok(
			sh`timeout 25 find -H "$HOME" /home /srv /opt /var/www /usr/local/src -maxdepth 6 \( -name node_modules -o -name vendor -o -name '.?*' ! -name .git \) -prune -o -type d -name .git -prune -print 2>/dev/null | sort -u | head -n 300 | while IFS= read -r g; do
printf '%s\0%s\0%s\0' "$(dirname "$g")" "$(sed -n 's|^ref: refs/heads/||p' "$g/HEAD" 2>/dev/null)" "$(git config --file "$g/config" --get remote.origin.url 2>/dev/null)"
done`,
			{ timeout: 40_000 },
		),
	);
}

/** The top folder of the repo that `path` is in. */
export async function repoRoot(h: Host, path: string): Promise<string> {
	const { git } = await open(h, path);
	try {
		return (await git(sh`git rev-parse --show-toplevel`)).replace(/\n$/, '');
	} catch (e) {
		if (/not a git repository/i.test(message(e))) throw new ApiError('bad-request', `${path} is not a git repo.`);
		throw e;
	}
}

// ---- changing ----

const NET = { timeout: 280_000 };

export async function fetchRepo(h: Host, path: string) {
	await (await open(h, path)).git(sh`git fetch --prune --quiet`, NET);
}
/** Only moves forward. Anything that needs a merge is left to a person. */
export async function pullRepo(h: Host, path: string) {
	await (await open(h, path)).git(sh`git pull --ff-only --quiet`, NET);
}
export async function pushRepo(h: Host, path: string) {
	const { git } = await open(h, path);
	await git(sh`if git rev-parse --verify --quiet '@{upstream}' >/dev/null; then git push --quiet; else git push --quiet -u origin HEAD; fi`, NET);
}
export async function switchBranch(h: Host, path: string, branch: string, create: boolean) {
	const { git } = await open(h, path);
	await git(create ? sh`git checkout --quiet -b ${branch}` : sh`git checkout --quiet ${branch} --`);
}
/** Commits the given files, or everything when `files` is null. */
export async function commitRepo(h: Host, path: string, c: { message: string; files: string[] | null; author: { name: string; email: string } | null }) {
	const { git } = await open(h, path);
	const who = c.author ? sh`-c ${`user.name=${c.author.name}`} -c ${`user.email=${c.author.email}`}` : sh``;
	if (!c.files) return void (await git(sh`git add -A && git ${who} commit --quiet -F -`, { stdin: c.message }));
	// the list goes in after the message, since thousands of names do not fit on a command line.
	// unstaged first: the old name of a staged rename is unknown to `git add`
	const list = sh`--pathspec-from-file="$t/files" --pathspec-file-nul`;
	await git(
		sh`if git rev-parse --quiet --verify MERGE_HEAD >/dev/null; then echo 'A merge is in progress. Commit all files to finish it.' >&2; exit 1; fi
t=$(mktemp -d) || exit; trap 'rm -rf "$t"' EXIT
dd bs=1 count=${Buffer.byteLength(c.message)} of="$t/message" 2>/dev/null; cat > "$t/files"
git --literal-pathspecs reset --quiet ${list} && git --literal-pathspecs add -A ${list} && git --literal-pathspecs ${who} commit --quiet -F "$t/message" ${list}`,
		{ stdin: `${c.message}${c.files.join('\0')}\0` },
	);
}

/** Pulls as the owner, then runs the deploy script, which goes in as `input`, as the owner or as root. */
export async function deployCmd(h: Host, repo: Repo): Promise<{ cmd: Cmd; sudo: boolean; input: string | undefined }> {
	const { owner, sudo } = await access(h, repo.path);
	const a = { owner, sudo: sudo || repo.deploySudo };
	// git names the remote when it fails, with the password if there is one in it
	const pull = as(a, quiet(sh`o=$(git pull --ff-only 2>&1); c=$?; printf '%s\n' "$o" | sed 's#://[^ ]*@#://#g'; [ $c -eq 0 ]`));
	const input = repo.deploy.trim() ? repo.deploy : undefined;
	// the hooks of the repo have no business with the script, least of all with one for root
	const cmd = input ? sh`( unset WYVERN_INPUT; ${pull}
) && { ${repo.deploySudo ? runInput : as(a, runInput)}
}` : pull;
	return { cmd: enter(a, repo.path, cmd), sudo: a.sudo, input };
}

/** Makes sure the login account can write to `path`, creating it as root where it has to. Returns it without links. */
export async function prepareClone(h: Host, path: string): Promise<string> {
	await makeRoom(h, path);
	return (await h.ok(sh`cd -- ${path} && pwd -P`)).replace(/\n$/, '');
}
async function makeRoom(h: Host, path: string) {
	if ((await h.run(sh`command -v git`)).code !== 0) throw new ApiError('unsupported', `Git is not installed on ${h.target.name}.`);
	const own = await h.run(sh`mkdir -p -- ${path} && [ -w ${path} ] && [ -z "$(ls -A -- ${path})" ]`);
	if (own.code === 0) return;
	if ((await h.run(sh`[ -e ${path} ]`)).code === 0) throw new ApiError('conflict', `${path} already exists on ${h.target.name}.`);
	const me = (await h.ok(sh`id -un`)).trim();
	// the last mkdir has no -p: only a folder made here changes hands
	await h.ok(sh`mkdir -p -- "$(dirname -- ${path})" && mkdir -- ${path} && chown -h -- ${me} ${path}`, { sudo: true });
}
export const cloneCmd = (url: string, path: string, sshCommand: string | null) =>
	sh`GIT_TERMINAL_PROMPT=0 GIT_SSH_COMMAND=${`${sshCommand ?? 'ssh'} -o BatchMode=yes`} git clone ${sshCommand ? ['-c', `core.sshCommand=${sshCommand}`] : []} -- ${url} ${path}`;

// ---- a key for one GitHub repo ----

const keyFile = (slug: string) => `wyvern_${slug.replace('/', '_')}`;
export const deployKeySsh = (slug: string) => `ssh -i ~/.ssh/${keyFile(slug)} -o IdentitiesOnly=yes -o UserKnownHostsFile=~/.ssh/wyvern_known_hosts`;

/** Creates the key on the server, where the private half stays, and returns the public half. */
export async function deployKey(h: Host, slug: string, knownHosts: string[], path: string | null): Promise<string> {
	const a = path ? await access(h, path) : { owner: h.target.user, sudo: false };
	const file = keyFile(slug);
	const cmd = sh`umask 077; mkdir -p ~/.ssh && cd ~/.ssh || exit
[ -f ${file} ] || ssh-keygen -q -t ed25519 -N '' -C ${`wyvern ${slug}`} -f ${file} </dev/null || exit
printf '%s\n' ${knownHosts} > wyvern_known_hosts && cat ${`${file}.pub`}`;
	return (await h.ok(as(a, cmd), { sudo: a.sudo })).trim();
}
/** Points an existing copy at GitHub over SSH with its own key. */
export async function useDeployKey(h: Host, path: string, slug: string, url: string) {
	const { git } = await open(h, path);
	await git(sh`git config core.sshCommand ${deployKeySsh(slug)} && git remote set-url origin ${url}`);
	await fetchRepo(h, path);
}
