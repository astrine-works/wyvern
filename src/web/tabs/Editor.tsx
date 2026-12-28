import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { bracketMatching, HighlightStyle, indentOnInput, LanguageDescription, syntaxHighlighting } from '@codemirror/language';
import { languages } from '@codemirror/language-data';
import { highlightSelectionMatches, search, searchKeymap } from '@codemirror/search';
import { Compartment, EditorState, type Text } from '@codemirror/state';
import { drawSelection, EditorView, highlightActiveLine, keymap, lineNumbers } from '@codemirror/view';
import { tags as t } from '@lezer/highlight';
import { Save, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { FileContent, ServerView } from '../../shared/api.ts';
import { api, attempt, Failure } from '../lib/api.ts';
import { permissions } from '../lib/format.ts';
import { confirm, toast } from '../ui/dialogs.tsx';
import { Problem, Spinner } from '../ui/ui.tsx';

const theme = EditorView.theme(
	{
		'&': { height: '100%', backgroundColor: 'var(--color-bg)', color: 'var(--color-fg)', fontSize: '13px' },
		'&.cm-focused': { outline: 'none' },
		'.cm-scroller': { fontFamily: 'var(--font-mono)', lineHeight: '20px' },
		'.cm-gutters': { backgroundColor: 'var(--color-bg)', color: 'var(--color-muted)', border: 'none', paddingLeft: '6px' },
		'.cm-activeLine, .cm-activeLineGutter': { backgroundColor: 'var(--color-surface)' },
		'.cm-cursor': { borderLeftColor: 'var(--color-accent)', borderLeftWidth: '2px' },
		'&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground': { backgroundColor: '#7c3aed66' },
		'.cm-selectionMatch': { backgroundColor: '#7c3aed33' },
		'.cm-matchingBracket, &.cm-focused .cm-matchingBracket': { backgroundColor: '#a78bfa33' },
		'.cm-panels': { backgroundColor: 'var(--color-surface)', color: 'var(--color-fg)', borderColor: 'var(--color-line)' },
		'.cm-panels.cm-panels-bottom': { borderTop: '1px solid var(--color-line)' },
		'.cm-textfield': { backgroundColor: 'var(--color-bg)', border: '1px solid var(--color-line)', borderRadius: '4px' },
		'.cm-button': { background: 'var(--color-raised)', border: '1px solid var(--color-line)', borderRadius: '4px', color: 'var(--color-fg)' },
	},
	{ dark: true },
);
const colors = HighlightStyle.define([
	{ tag: [t.keyword, t.operatorKeyword, t.modifier, t.controlKeyword], color: '#c4b5fd' },
	{ tag: [t.string, t.special(t.string), t.regexp], color: '#a7e3b8' },
	{ tag: [t.number, t.bool, t.null, t.atom], color: '#f5c98a' },
	{ tag: [t.comment, t.meta], color: '#948da6', fontStyle: 'italic' },
	{ tag: [t.propertyName, t.attributeName, t.definition(t.variableName)], color: '#a5c0fb' },
	{ tag: [t.typeName, t.className, t.tagName, t.namespace], color: '#7dd3e8' },
	{ tag: [t.function(t.variableName), t.function(t.propertyName)], color: '#d8b4fe' },
	{ tag: t.heading, color: '#ece9f5', fontWeight: '600' },
	{ tag: t.link, textDecoration: 'underline' },
	{ tag: t.invalid, color: '#f87171' },
]);

/** Unsaved text survives leaving the editor, so a stray click on a tab loses nothing. */
const drafts = new Map<string, { content: () => string; hash: string | null }>();
addEventListener('beforeunload', (e) => {
	if (drafts.size) e.preventDefault();
});

export default function Editor({ server: s, path, sudo, isNew, created, close }: { server: ServerView; path: string; sudo: boolean; isNew: boolean; created: () => void; close: () => void }) {
	const key = `${s.id} ${path}`;
	const host = useRef<HTMLDivElement>(null);
	const view = useRef<EditorView>(null);
	const hash = useRef<string | null>(null);
	const saved = useRef('');
	const clean = useRef<Text>(null); // the saved text, in the form that compares without joining the lines
	const [file, setFile] = useState<{ content: string; mode: number; owner: string } | null>(null);
	const [error, setError] = useState<Failure | null>(null);
	const [dirty, setDirty] = useState(false);
	const [busy, setBusy] = useState(false);

	const load = async () => {
		setError(null);
		setFile(null);
		try {
			const f: FileContent = isNew && !drafts.has(key) ? { path, content: '', hash: '', mode: 0o644, owner: s.user } : await api.get<FileContent>(`/servers/${s.id}/file?path=${encodeURIComponent(path)}${sudo ? '&sudo=1' : ''}`);
			const draft = drafts.get(key);
			hash.current = draft ? draft.hash : f.hash || null;
			saved.current = f.content;
			setDirty(draft !== undefined);
			if (draft) toast('Your unsaved changes are back');
			setFile({ content: draft?.content() ?? f.content, mode: f.mode, owner: f.owner });
		} catch (e) {
			const draft = drafts.get(key);
			if (draft && draft.hash === null) {
				// a new file that was never saved
				hash.current = null;
				saved.current = '';
				setDirty(true);
				setFile({ content: draft.content(), mode: 0o644, owner: s.user });
			} else setError(e as Failure);
		}
	};
	useEffect(() => void load(), []);

	const save = async () => {
		const v = view.current;
		if (!v || busy) return;
		const { doc } = v.state;
		const content = v.state.sliceDoc();
		const write = (base: string | null) => api.put<{ hash: string }>(`/servers/${s.id}/file`, { path, content, hash: base, sudo });
		setBusy(true);
		await attempt(async () => {
			let r: { hash: string };
			try {
				r = await write(hash.current);
			} catch (e) {
				if (!(e instanceof Failure) || e.code !== 'conflict') throw e;
				const over = await confirm({ title: 'This file changed on the server', body: 'Someone or something else saved it after you opened it. Overwriting discards that version.', action: 'Overwrite it', danger: true });
				if (!over) return;
				const now = await api.get<FileContent>(`/servers/${s.id}/file?path=${encodeURIComponent(path)}${sudo ? '&sudo=1' : ''}`, true);
				r = await write(now.hash);
			}
			hash.current = r.hash;
			if (isNew) created();
			clean.current = doc;
			const { state } = v;
			const still = !state.doc.eq(doc);
			if (still) drafts.set(key, { content: () => state.sliceDoc(), hash: r.hash });
			else drafts.delete(key);
			setDirty(still);
			toast('Saved');
		});
		setBusy(false);
	};
	const latestSave = useRef(save);
	latestSave.current = save;

	useEffect(() => {
		if (!file) return;
		// set explicitly, or CodeMirror would turn every CRLF into LF on save
		const crlf = /\r\n/.test(file.content) && !/[^\r]\n/.test(file.content) && !file.content.startsWith('\n');
		const language = new Compartment();
		const v = new EditorView({
			parent: host.current!,
			state: EditorState.create({
				doc: file.content,
				extensions: [
					EditorState.lineSeparator.of(crlf ? '\r\n' : '\n'),
					lineNumbers(),
					history(),
					drawSelection(),
					indentOnInput(),
					bracketMatching(),
					highlightActiveLine(),
					highlightSelectionMatches(),
					search(),
					syntaxHighlighting(colors),
					theme,
					language.of([]),
					EditorView.contentAttributes.of({ 'aria-label': path }),
					keymap.of([{ key: 'Mod-s', preventDefault: true, run: () => (void latestSave.current(), true) }, indentWithTab, ...defaultKeymap, ...searchKeymap, ...historyKeymap]),
					EditorView.updateListener.of((u) => {
						if (!u.docChanged) return;
						const { state } = u;
						const changed = !state.doc.eq(clean.current!);
						if (changed) drafts.set(key, { content: () => state.sliceDoc(), hash: hash.current });
						else drafts.delete(key);
						setDirty(changed);
					}),
				],
			}),
		});
		view.current = v;
		clean.current = v.state.toText(saved.current);
		v.focus();
		void LanguageDescription.matchFilename(languages, path.split('/').at(-1)!)
			?.load()
			.then((l) => view.current === v && v.dispatch({ effects: language.reconfigure(l) }));
		return () => {
			view.current = null;
			v.destroy();
		};
	}, [file]);

	const leave = async () => {
		if (dirty && !(await confirm({ title: 'Discard your changes?', body: `${path} has unsaved changes.`, action: 'Discard', danger: true }))) return;
		drafts.delete(key);
		close();
	};
	return (
		<div className="flex h-full flex-col">
			<div className="flex shrink-0 items-center gap-3 border-b border-line px-3 py-1.5">
				<span className="truncate font-medium">{path}</span>
				{file && !isNew && (
					<span className="text-muted max-md:hidden">
						{file.owner}, {permissions(file.mode)}
					</span>
				)}
				{dirty && <span className="enter text-muted">Unsaved</span>}
				<div className="ml-auto flex items-center gap-1">
					<button type="button" className="btn btn-primary" onClick={save} disabled={busy || !file || (!dirty && !isNew)}>
						<Save size={13} /> Save
					</button>
					<button type="button" className="btn btn-ghost btn-icon" aria-label="Close the editor" onClick={leave}>
						<X size={14} />
					</button>
				</div>
			</div>
			{error ? <Problem error={error} serverId={s.id} retry={load} /> : !file ? <Spinner /> : <div ref={host} className="min-h-0 flex-1 overflow-hidden" />}
		</div>
	);
}
