# Contributing

Thanks for looking at this project.

## What this is

A **read-only** memory tooling layer for OpenClaw. It exposes four layers that sit
alongside OpenClaw's official memory architecture:

- **L1** — git-versioned durable context files
- **L2** — FTS5 experience store (failure lessons)
- **L3** — MySQL authority store (`ai_memory`)
- **L4** — Qdrant historical-session vectors + cold transcript archive

## Hard rules for contributions

1. **Read-only.** The plugin must never expose a tool that writes, updates, deletes,
   upserts, forgets, or purges the authority store. There is one writer for the curated
   memory core — OpenClaw's own `dreaming consolidation` — and this project refuses to be
   a second one. `src/index.test.ts` asserts this; keep the assertion green.
2. **Every number must be dated and measured.** If you change a figure in a document, say
   where it came from and when it was measured. `tools/verify_numbers.py` checks that
   stale figures do not creep back in.
3. **Do not rebuild what OpenClaw already ships.** Before adding a capability, check the
   official memory architecture doc. If upstream has it, link to it instead of shipping a
   parallel implementation.

## Development

```bash
cd plugin
npm install
node node_modules/typescript/bin/tsc -p tsconfig.json
node node_modules/vitest/vitest.mjs run --config ./vitest.config.ts
```

Validate against OpenClaw's own contract:

```bash
openclaw plugins validate --entry ./dist/index.js
openclaw plugins pack --root . --out ../xiaxia-memory-stack.tgz --json
```

Note: `npx tsc` can pull an unrelated deprecated package named `tsc` from the registry —
use the local binary path shown above.

## Reporting

Issues about the memory architecture, the measurements, or the plugin are all welcome.
Please include your OpenClaw version (`openclaw --version`).
