import { Check, ChevronDown, ChevronUp, Eye, EyeOff, Search, X } from 'lucide-react';
import { type ComponentProps, type KeyboardEvent, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

interface SelectProps<T> {
	options: readonly (readonly [T, string])[];
	value?: T;
	defaultValue?: T;
	onChange?: (value: T) => void;
	name?: string;
	id?: string;
	className?: string;
	'aria-label'?: string;
	'aria-describedby'?: string;
}

/**
 * A dropdown that works like the browser's own. The focus stays on the button, so losing it is what
 * closes the list. With a `name` it takes part in its form.
 */
export function Select<T extends string | number>({ options, value, defaultValue, onChange, name, className = '', ...props }: SelectProps<T>) {
	const uid = useId();
	const [own, setOwn] = useState(defaultValue ?? options[0]?.[0]);
	const [active, setActive] = useState(-1); // the row that Enter would pick, -1 while closed
	const [layer, setLayer] = useState<Element | null>(null); // a list outside of an open dialog could not be used
	const button = useRef<HTMLButtonElement>(null);
	const list = useRef<HTMLUListElement>(null);
	const typed = useRef({ text: '', at: 0 });
	const current = value ?? own;
	const at = options.findIndex(([v]) => v === current);
	const open = active >= 0;

	const close = () => {
		typed.current.text = '';
		setActive(-1);
	};
	const show = (row = Math.max(0, at)) => {
		if (!options.length) return;
		setLayer(button.current!.closest('dialog') ?? document.body);
		setActive(row);
		button.current!.focus(); // Safari does not do it on a click
	};
	const pick = (row: number) => {
		const [v] = options[row]!;
		close();
		setOwn(v);
		if (v !== current) onChange?.(v);
	};

	useLayoutEffect(() => {
		const el = list.current;
		if (!el) return;
		if (!open) {
			if (el.matches(':popover-open')) el.hidePopover();
			return;
		}
		el.showPopover();
		const box = button.current!.getBoundingClientRect();
		const below = innerHeight - box.bottom - 12;
		const above = box.top - 12;
		el.style.minWidth = `${box.width}px`;
		el.style.maxHeight = '';
		const up = el.offsetHeight > below && above > below;
		el.style.maxHeight = `${Math.min(300, up ? above : below)}px`;
		el.style.top = `${up ? box.top - 4 - el.offsetHeight : box.bottom + 4}px`;
		el.style.left = `${Math.max(8, Math.min(box.left, innerWidth - el.offsetWidth - 8))}px`;
		el.style.transformOrigin = up ? 'bottom' : 'top';
		const moved = (e: Event) => !(e.target instanceof Node && el.contains(e.target)) && close();
		window.addEventListener('scroll', moved, true);
		window.addEventListener('resize', moved);
		return () => {
			window.removeEventListener('scroll', moved, true);
			window.removeEventListener('resize', moved);
		};
	}, [open]);
	useLayoutEffect(() => {
		if (open) list.current?.children[active]?.scrollIntoView({ block: 'nearest' });
	}, [active, open]);

	const keys = (e: KeyboardEvent) => {
		if (e.ctrlKey || e.metaKey) return;
		const last = options.length - 1;
		if (e.key === 'Tab') {
			if (open) pick(active); // and the focus moves on
			return;
		}
		if (e.key === 'Escape' && !open) return; // that one is for the dialog
		const typing = e.timeStamp - typed.current.at < 700 && typed.current.text !== '';
		if (e.key === 'Escape') close();
		else if (e.key === 'Enter' || (e.key === ' ' && !typing)) open ? pick(active) : show();
		else if (e.key === 'ArrowDown') open && !e.altKey ? setActive(Math.min(last, active + 1)) : show();
		else if (e.key === 'ArrowUp') open && e.altKey ? pick(active) : open ? setActive(Math.max(0, active - 1)) : show();
		else if (e.key === 'Home') show(0);
		else if (e.key === 'End') show(last);
		else if (e.key.length === 1 && !e.altKey) {
			const text = (typing ? typed.current.text : '') + e.key.toLowerCase();
			typed.current = { text, at: e.timeStamp };
			const same = [...text].every((c) => c === text[0]); // the same letter again goes to the next match
			const from = (open ? active : at) + (same ? 1 : 0);
			const row = options.map((_, i) => (from + i + options.length) % options.length).find((i) => options[i]![1].toLowerCase().startsWith(same ? text[0]! : text));
			if (row !== undefined) show(row);
		} else return;
		e.preventDefault();
		e.stopPropagation();
	};

	return (
		<>
			<button
				{...props}
				ref={button}
				type="button"
				role="combobox"
				aria-haspopup="listbox"
				aria-expanded={open}
				aria-controls={open ? uid : undefined}
				aria-activedescendant={open ? `${uid}-${active}` : undefined}
				className={`input select ${className}`}
				onClick={() => (open ? close() : show())}
				onBlur={close}
				onKeyDown={keys}
				onKeyUp={(e) => e.key === ' ' && e.preventDefault()} // or Firefox clicks as well
			>
				<span className="min-w-0 flex-1 truncate text-left">{options[at]?.[1]}</span>
				<ChevronDown size={14} aria-hidden className={`shrink-0 text-muted transition-transform duration-200 ${open ? 'rotate-180' : ''}`} />
			</button>
			{name && <input type="hidden" name={name} value={current ?? ''} />}
			{layer &&
				createPortal(
					<ul ref={list} id={uid} popover="manual" role="listbox" aria-label="Choices" className="menu" onMouseDown={(e) => e.preventDefault()}>
						{options.map(([v, label], i) => (
							<li
								key={v}
								id={`${uid}-${i}`}
								role="option"
								aria-selected={i === at}
								data-active={i === active || undefined}
								onMouseMove={() => i !== active && open && setActive(i)}
								onClick={() => open && pick(i)}
							>
								<span className="min-w-0 flex-1 break-words">{label}</span>
								<Check size={13} aria-hidden className={`shrink-0 text-accent ${i === at ? '' : 'invisible'}`} />
							</li>
						))}
					</ul>,
					layer,
				)}
		</>
	);
}

/** A number with its own arrows. For a port, where stepping makes no sense, use a plain input. */
export function NumberInput({ className = '', ...props }: ComponentProps<'input'>) {
	const input = useRef<HTMLInputElement>(null);
	const timer = useRef(0);
	const stop = () => clearInterval(timer.current);
	useEffect(() => stop, []);
	const step = (up: boolean) => {
		const el = input.current!;
		if (up) el.stepUp();
		else el.stepDown();
		el.dispatchEvent(new Event('input', { bubbles: true }));
	};
	const hold = (up: boolean) => {
		stop();
		input.current!.focus();
		step(up);
		let ticks = 0;
		timer.current = window.setInterval(() => ++ticks > 6 && step(up), 60);
	};
	return (
		<span className={`relative block w-full ${className}`}>
			<input {...props} ref={input} type="number" className="input pr-7" />
			<span aria-hidden className="absolute inset-y-px right-px flex w-6 flex-col overflow-hidden rounded-r-[7px] border-l border-line">
				{[true, false].map((up) => (
					<button
						key={String(up)}
						type="button"
						tabIndex={-1}
						className="flex flex-1 items-center justify-center text-muted hover:bg-raised hover:text-fg active:text-accent"
						onPointerDown={(e) => {
							e.preventDefault();
							if (e.button === 0) hold(up);
						}}
						onMouseDown={(e) => e.preventDefault()}
						onPointerUp={stop}
						onPointerLeave={stop}
						onPointerCancel={stop}
					>
						{up ? <ChevronUp size={11} /> : <ChevronDown size={11} />}
					</button>
				))}
			</span>
		</span>
	);
}

export function PasswordInput({ className = '', ...props }: ComponentProps<'input'>) {
	const [shown, setShown] = useState(false);
	const Icon = shown ? EyeOff : Eye;
	return (
		<span className={`relative block w-full ${className}`}>
			<input {...props} type={shown ? 'text' : 'password'} spellCheck={false} autoCapitalize="off" className="input pr-9" />
			<button type="button" className="absolute inset-y-px right-px flex w-8 items-center justify-center rounded-r-[7px] text-muted hover:text-fg" aria-label={shown ? 'Hide text' : 'Show text'} onClick={() => setShown(!shown)}>
				<Icon key={String(shown)} size={14} className="pop" />
			</button>
		</span>
	);
}

export function SearchInput({ label, value, onChange, className = '' }: { label: string; value: string; onChange: (value: string) => void; className?: string }) {
	const input = useRef<HTMLInputElement>(null);
	return (
		<span className={`relative block w-full ${className}`}>
			<Search size={13} aria-hidden className="pointer-events-none absolute top-2 left-2.5 z-1 text-muted" />
			<input ref={input} type="search" className="input px-7.5" placeholder={label} aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} />
			{value && (
				<button
					type="button"
					aria-label="Clear"
					className="pop absolute inset-y-px right-px flex w-7 items-center justify-center rounded-r-[7px] text-muted hover:text-fg"
					onClick={() => {
						onChange('');
						input.current!.focus();
					}}
				>
					<X size={13} />
				</button>
			)}
		</span>
	);
}
