# Working on Wyvern

You need Node 24, [bun](https://bun.sh) and, for the integration and browser tests, Docker.

```sh
bun install
bun run dev                 # the panel on :7340 and Vite on :5173. Open http://localhost:5173
```

| Command | What it does |
|---|---|
| `bun run check` | checks the types |
| `bun run test` | unit tests, done in seconds |
| `bun run test:integration` | tests against real SSH servers in containers |
| `bun run test:ui` | goes through the panel in a real browser, once with 75 servers |

The test containers run without `--privileged` on purpose: with it, a container can restart your
computer. [`test/targets/run-args.ts`](test/targets/run-args.ts) explains how. Please keep it that way.

## The docs

The guides are in [`docs/`](docs). They are also published on
[docs.astrine.works](https://docs.astrine.works/wyvern/), so links between them must be relative.

Write them for someone who wants to get something done, not for someone who knows the code. If you add
or rename a button, check whether a guide mentions it.

After a change to the look of the panel, take new pictures with `bun run build` and
`node scripts/screenshot.ts`. They use made-up servers.
