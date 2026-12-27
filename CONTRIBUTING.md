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

## Releasing

1. Set the version in `package.json` and describe the changes in `CHANGELOG.md`, for the people who use Wyvern.
   Before 1.0, raise the middle number if they have to do or relearn something, and the last one otherwise.
2. Push to `master` and wait until the `test` workflow is green. It also runs the container tests, which most
   computers skip.
3. Push a tag with the same version:

```sh
git tag v0.1.1
git push origin v0.1.1
```

The `publish` workflow checks that the tag fits the version, runs the unit tests and publishes to npm. There is no npm
token: npm trusts this workflow, in the environment `npm`. That trust ends if nothing is published within two days of
setting it up, and is then set up again with:

```sh
npm trust github @astrine-works/wyvern --file publish.yml --repo astrine-works/wyvern --env npm --allow-publish
```

A version on npm cannot be replaced. If one is broken, release the next one and run `npm deprecate` on the old one.
