/** Lets a few through at a time, the others wait in line. */
export class Slots {
	#free: number;
	readonly #line: (() => void)[] = [];
	constructor(free: number) {
		this.#free = free;
	}
	async use<T>(fn: () => Promise<T>): Promise<T> {
		if (this.#free > 0) this.#free--;
		else await new Promise<void>((resolve) => this.#line.push(resolve));
		try {
			return await fn();
		} finally {
			const next = this.#line.shift();
			if (next) next();
			else this.#free++;
		}
	}
}

/** Runs `fn` for every item, at most `limit` at a time. `fn` handles its own errors. */
export async function each<T>(items: readonly T[], limit: number, fn: (item: T) => Promise<unknown>): Promise<void> {
	const queue = items.values(); // shared, so every worker takes the next one
	await Promise.all(
		Array.from({ length: Math.min(limit, items.length) }, async () => {
			for (const item of queue) await fn(item);
		}),
	);
}
