// Every type that crosses the wire between the panel and the browser.

export type ConnState =
	| 'unverified' // host key not confirmed yet: nothing is sent to the server
	| 'connecting'
	| 'online'
	| 'degraded'
	| 'offline'
	| 'auth-failed'
	| 'hostkey-changed';

export type SudoMode = 'root' | 'nopasswd' | 'password' | 'none';
export type Access = 'direct' | 'sudo';
export type PackageManager = 'apt' | 'dnf' | 'pacman' | 'apk' | 'zypper';

export interface Caps {
	hostname: string;
	distro: string;
	distroId: string;
	kernel: string;
	arch: string;
	cpus: number;
	init: 'systemd' | 'openrc' | 'other';
	pkg: PackageManager | null;
	docker: Access | null;
	journal: Access | null;
	ufw: boolean;
	tmux: boolean;
	crontab: boolean;
	procps: boolean;
	sudo: SudoMode;
}

export interface Disk {
	mount: string;
	device: string;
	total: number;
	used: number;
	pct: number;
}

export interface Sample {
	ts: number;
	cpu: number | null; // null until two readings exist
	mem: number;
	memUsed: number;
	memTotal: number;
	swapUsed: number;
	swapTotal: number;
	disk: number; // fullest filesystem, percent
	disks: Disk[];
	load: [number, number, number];
	rx: number | null; // bytes per second
	tx: number | null;
	uptime: number;
	rtt: number; // ms to answer the sample request
}

export interface HostKey {
	type: string;
	fingerprint: string;
}

export interface CertStatus {
	target: string; // name or name:port
	expires: number | null;
	issuer: string | null;
	error: string | null;
	checked: number;
}

export interface ServerView {
	id: number;
	name: string;
	host: string;
	port: number;
	user: string;
	jumpId: number | null;
	tags: string[];
	auth: 'generated' | 'imported';
	publicKey: string;
	state: ConnState;
	detail: string | null;
	since: number;
	hostKey: HostKey | null;
	offeredKey: HostKey | null; // set while state is hostkey-changed
	caps: Caps | null;
	sample: Sample | null;
	spark: number[];
	failedUnits: string[] | null;
	updates: number | null;
	rebootRequired: boolean;
	certs: CertStatus[];
	sudoUntil: number | null; // when the remembered sudo password expires
}

export interface NewServer {
	name: string;
	host: string;
	port: number;
	user: string;
	jumpId: number | null;
	tags: string[];
	privateKey?: string;
	passphrase?: string;
	configAlias?: string; // import the key named by this ~/.ssh/config entry
}

/** What a server answered with before anyone logged in. */
export interface ScannedKey extends HostKey {
	key: string; // base64
	/** The user who runs the panel has connected to it before: the key is in ~/.ssh/known_hosts. */
	known: boolean;
}
/** Many at once. With neither key option, every server gets a key of its own. */
export interface NewServers {
	servers: NewServer[];
	privateKey?: string;
	passphrase?: string;
	sharedKey?: boolean; // one new key for all of them, so that one command works everywhere
}
/** For actions on many servers, where some can fail while others work. */
export interface Refusal {
	name: string;
	message: string;
}

export interface SshConfigEntry {
	alias: string;
	host: string;
	port: number;
	user: string | null;
	identityFile: string | null;
	keyUsable: boolean;
	proxyJump: string | null;
	exists: boolean;
}

export type MetricsRange = '1h' | '24h' | '30d';
/** ts, cpu, mem, disk, load1, rx, tx */
export type MetricsRow = [number, number | null, number, number, number, number | null, number | null];

export interface Service {
	unit: string;
	load: string;
	active: string;
	sub: string;
	enabled: string | null;
	description: string;
}
export type ServiceAction = 'start' | 'stop' | 'restart' | 'reload' | 'enable' | 'disable';

export interface Process {
	pid: number;
	ppid: number;
	user: string;
	state: string;
	nice: number;
	cpu: number | null; // percent of one core since the previous request
	rss: number;
	started: number; // start time in clock ticks: identifies the process along with pid
	command: string;
}
export type Signal = 'TERM' | 'KILL' | 'HUP' | 'INT' | 'STOP' | 'CONT' | 'USR1' | 'USR2';

export interface Container {
	id: string;
	name: string;
	image: string;
	state: string;
	status: string;
	ports: string;
	project: string | null;
	service: string | null;
}
export interface ContainerStats {
	id: string;
	cpu: string;
	mem: string;
	memPct: string;
	net: string;
}
export type ContainerAction = 'start' | 'stop' | 'restart' | 'pause' | 'unpause' | 'remove';

export type FileKind = 'file' | 'dir' | 'link' | 'other';
export interface FileEntry {
	name: string;
	kind: FileKind;
	target: 'file' | 'dir' | null; // what a link points at, null when broken or not a link
	size: number;
	mtime: number;
	mode: number;
	owner: string;
	group: string;
}
export interface Listing {
	path: string;
	entries: FileEntry[];
	truncated: boolean;
}
export interface FileContent {
	path: string;
	content: string;
	hash: string;
	mode: number;
	owner: string;
}

export interface Account {
	name: string;
	uid: number;
	gid: number;
	gecos: string;
	home: string;
	shell: string;
	groups: string[];
}
export interface Timer {
	unit: string;
	activates: string;
	next: string | null;
	last: string | null;
}
export interface Cron {
	source: string;
	line: string;
}
export interface SystemInfo {
	accounts: Account[];
	timers: Timer[];
	cron: Cron[];
	crontab: string;
}
export interface Update {
	name: string;
	from: string | null;
	to: string;
}
export interface Firewall {
	active: boolean;
	rules: { n: number; to: string; action: string; from: string }[];
}

export interface Listener {
	proto: string;
	address: string;
	port: number;
	process: string | null;
	pid: number | null;
}
export interface Tunnel {
	id: string;
	serverId: number;
	localPort: number;
	host: string;
	port: number;
	connections: number;
	created: number;
}

export interface Snippet {
	id: number;
	name: string;
	script: string;
	sudo: boolean;
}
export type RunStatus = 'queued' | 'running' | 'done' | 'failed' | 'needs-sudo' | 'cancelled';
export interface RunTarget {
	serverId: number;
	name: string;
	status: RunStatus;
	code: number | null;
	output: string;
	truncated: boolean;
	error: string | null;
	ms: number | null;
}
export interface Run {
	id: string;
	title: string;
	kind: 'script' | 'updates' | 'other'; // only the first two can be repeated from the outside
	script: string;
	sudo: boolean;
	started: number;
	finished: number | null;
	targets: RunTarget[];
}

export type AlertKind = 'offline' | 'disk' | 'memory' | 'load' | 'unit' | 'cert';
export interface AlertRule {
	id: number;
	kind: AlertKind;
	threshold: number;
	minutes: number;
	tag: string | null;
	enabled: boolean;
}
export interface Alert {
	key: string;
	kind: AlertKind | 'auth-failed' | 'hostkey-changed';
	serverId: number;
	serverName: string;
	message: string;
	severity: 'warn' | 'crit';
	since: number;
	/** Hidden until it clears or gets worse. */
	dismissed: boolean;
}
export interface Channels {
	discord: string;
	ntfy: string;
	webhook: string;
}

export interface AuditEntry {
	id: number;
	ts: number;
	serverId: number | null;
	serverName: string | null;
	action: string;
	detail: string;
	ok: boolean;
	ip: string | null;
}

export interface SessionInfo {
	id: string;
	created: number;
	lastSeen: number;
	ip: string;
	agent: string;
	current: boolean;
}

// ---- websites ----

export type WebKind = 'nginx' | 'openresty' | 'caddy' | 'apache';
/** One config file with sites in it. */
export interface Site {
	file: string;
	name: string;
	enabled: boolean;
	canToggle: boolean;
	/** It is the main config itself. */
	main: boolean;
	readable: boolean; // without root
	names: string[];
	roots: string[];
	upstreams: string[];
	tls: boolean;
	/** Of the first name, when it is not the usual one. */
	port: number | null;
}
export interface WebServer {
	id: WebKind;
	title: string;
	version: string;
	unit: string;
	running: boolean;
	config: string;
	/** There is a folder that new site files can go into. */
	canCreate: boolean;
	certbot: boolean;
	sites: Site[];
}
/** What can be installed on a server, and what to know before. */
export interface WebInstall {
	offers: { id: Exclude<WebKind, 'openresty'>; title: string; installed: boolean }[];
	/** Programs on the ports that web servers use. */
	taken: { port: number; process: string | null }[];
	/** A firewall that may keep visitors out. */
	firewall: boolean;
}
export interface SiteFile {
	content: string;
	hash: string;
}
export interface NewSite {
	names: string[];
	type: 'folder' | 'proxy';
	target: string;
}

// ---- repos on servers ----

/** A git repo the user added. */
export interface Repo {
	serverId: number;
	path: string;
	/** Runs in the repo after a pull. Empty: a deploy only pulls. */
	deploy: string;
	deploySudo: boolean;
}
export interface GitCommit {
	hash: string;
	when: number;
	author: string;
	subject: string;
}
export interface RepoStatus {
	owner: string;
	branch: string | null; // null when detached
	upstream: string | null;
	/** Compared with the last fetch. */
	ahead: number;
	behind: number;
	changed: number;
	conflicts: number;
	/** An unfinished merge, rebase, cherry-pick or revert. */
	busy: string | null;
	remote: string | null;
	github: string | null; // owner/name
	last: GitCommit | null;
	fetched: number | null;
}
export interface RepoView extends Repo {
	status: RepoStatus | null;
	error: { code: ErrorCode; message: string } | null;
}
export interface GitBranch {
	name: string;
	remote: boolean;
	current: boolean;
	upstream: string | null;
	when: number;
}
export interface RepoDetail {
	repo: RepoView;
	commits: GitCommit[];
	branches: GitBranch[];
}
export interface ChangedFile {
	path: string;
	from: string | null;
	kind: 'added' | 'modified' | 'deleted' | 'renamed' | 'conflict';
}
export interface RepoChanges {
	files: ChangedFile[];
	diff: string;
	truncated: boolean;
	author: string | null; // who git would name, null when it does not know
}
export interface FoundRepo {
	path: string;
	branch: string | null;
	remote: string | null;
}

// ---- GitHub ----

export interface GitHubStatus {
	user: string | null;
	/** Waiting for the user to enter `code` at `url`. */
	flow: { code: string; url: string; expires: number } | null;
	problem: string | null;
}
export type MergeMethod = 'squash' | 'merge' | 'rebase';
export interface GitHubRepo {
	slug: string;
	description: string;
	private: boolean;
	archived: boolean;
	branch: string;
	pushed: number;
	open: number; // issues and pull requests
	url: string;
	canPush: boolean;
	canAdmin: boolean;
	merge: MergeMethod[];
}
export interface GitHubPull {
	number: number;
	title: string;
	author: string;
	head: string;
	base: string;
	sha: string;
	draft: boolean;
	updated: number;
	url: string;
}
export interface GitHubPullDetail extends GitHubPull {
	body: string;
	additions: number;
	deletions: number;
	files: number;
	mergeable: boolean | null; // null while GitHub works it out
	mergeState: string;
}
export interface GitHubIssue {
	number: number;
	title: string;
	body: string;
	author: string;
	labels: string[];
	comments: number;
	updated: number;
	url: string;
}
export interface GitHubRun {
	id: number;
	workflow: string;
	title: string;
	branch: string;
	event: string;
	state: string;
	finished: boolean;
	started: number;
	updated: number;
	url: string;
}

export type AuthStatus =
	| { status: 'setup'; skipCode: boolean }
	| { status: 'login'; skipCode: boolean }
	| { status: 'ok'; user: string; reauthUntil: number; skipCode: boolean };

export type ErrorCode =
	| 'bad-request'
	| 'unauthenticated'
	| 'reauth-required'
	| 'sudo-required'
	| 'sudo-wrong'
	| 'forbidden'
	| 'not-found'
	| 'conflict'
	| 'unsupported'
	| 'unreachable'
	| 'rate-limited'
	| 'remote'
	| 'internal';
export interface ApiErrorBody {
	error: ErrorCode;
	message: string;
}

/** Panel to browser, on /ws/events. */
export type PanelEvent =
	| { type: 'hello'; version: string; servers: ServerView[]; alerts: Alert[]; tunnels: Tunnel[] }
	| { type: 'server'; server: ServerView }
	| { type: 'server-removed'; id: number }
	| { type: 'sample'; id: number; sample: Sample }
	| { type: 'alerts'; alerts: Alert[] }
	| { type: 'tunnels'; tunnels: Tunnel[] }
	| { type: 'audit'; entry: AuditEntry }
	| { type: 'run'; id: string; finished: number | null; target: Omit<RunTarget, 'output'> }
	| { type: 'run-output'; id: string; serverId: number; chunk: string };

/** Browser to panel, on /ws/events: which servers are on screen and want 5 s samples. */
export interface ViewMessage {
	type: 'view';
	ids: number[];
}

/** Text frames on terminal and log sockets; terminal bytes travel as binary frames. */
export type StreamControl =
	| { type: 'resize'; cols: number; rows: number }
	| { type: 'pause'; paused: boolean };
export type StreamStatus =
	| { type: 'open' }
	| { type: 'exit'; code: number | null }
	| ({ type: 'error' } & ApiErrorBody);
