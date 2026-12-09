# Xiaxia Memory Stack

Four-layer long-term memory for OpenClaw — built **alongside** the official memory stack, not against it.

This plugin gives an agent read access to the self-hosted memory layers that sit next to OpenClaw's
official ones:

| Layer | What it exposes |
|---|---|
| **L1** | Git-versioned durable context files (`SOUL.md`, `IDENTITY.md`, `USER.md`, `MEMORY.md`, `AGENTS.md`, `TOOLS.md`, `HOT_RULES.md`) |
| **L2** | A curated FTS5 store of **failure lessons** — symptom, root cause, prevention rule. No official OpenClaw equivalent. |
| **L3** | A MySQL **authority store** (27 tables) queried directly, with **no model call in the read path** |
| **L4** | Qdrant historical-session vectors plus a **cold transcript archive** that survives `memory forget` |

## Why this is not a duplicate of official OpenClaw memory

OpenClaw 2026.12.5 already ships a strong official stack: `dreaming consolidation` (single writer for
the curated core), two-lane recall (zero-model Lane1 → Lane2 escalation), `trigger injection`,
four-way `provenance`, hybrid `memory.search`, and cross-session recall. **Use all of it.**
This plugin adds only what the official index provably cannot reach — and, measured on our own
deployment, the gap is large:

> Official native index: **26,123 chunks**. Our L3 authority store: **519,462 rows**.

Roughly a 20× blind spot, and the un-indexed rows are precisely the ones that encode hard-won rules.

It also carries the **discipline layer**: a numbered iron-rule set (`N248`, `N249`, …) that an agent
can retrieve *by rule number* in under a second, plus the incident write-ups that produced those
rules.

## Design constraint: this plugin never writes

There is one writer for OpenClaw's curated core: official `dreaming consolidation`. L3 is a
**sidecar retrieval store**, not a second writer. So every tool here is read-only, and
`memory_authority_search` rejects anything that is not a `SELECT`.

## Tools

### `memory_layers`

Reports which of the four layers are present, with measured sizes and a measurement timestamp.
Use this first to see what this host actually has.

### `memory_authority_search`

Runs a `SELECT` against the L3 MySQL authority store via the `mysql` client, with the statement
sent over stdin so it never appears in a process command line.
`INSERT` / `UPDATE` / `DELETE` are rejected by the tool itself, not just by convention; the
session is additionally opened `SET SESSION TRANSACTION READ ONLY`.
The readable surface is an allowlist of memory tables (default: `memories`, `memories_v`,
`structured_memory`, `self_thoughts`, `self_inquiries`, `goal_tasks`, `goals`, `skills_used`,
`lesson_audit`, `compaction_summaries`) — transcripts, screenshots and tool-call logs are not
readable. Results are bounded: at most 200 rows, 512 characters per cell, 8000 characters in
total, and a user supplied `LIMIT` is clamped down to that cap.

### `memory_experience_search`

FTS5 match against the L2 experience store. Uses Node.js built-in `node:sqlite` in read-only
mode, so no external database client and no shell command surface is involved. The match
expression is bound as a parameter and its tokens are quoted, so FTS5 operators cannot reach
the query parser.
available; otherwise reports the schema it found so you can query it another way.

### `memory_stack_report`

A static comparison of the self-hosted stack against OpenClaw 2026.12.5's official memory
architecture: what already exists upstream (do not rebuild), what this stack uniquely covers, and
which former assumptions turned out to be wrong.

## Install

```bash
openclaw plugins install xiaxia-memory-stack
```

## Configuration

All fields are optional; defaults suit a local install.

| Key | Default | Notes |
|---|---|---|
| `workspaceRoot` | agent workspace | Where the L1 memory files live |
| `mysqlBin` | `mysql` on PATH | Path to `mysql.exe` / `mysql` |
| `mysqlHost` | `127.0.0.1` | |
| `mysqlPort` | `3306` | |
| `mysqlUser` | `root` | |
| `mysqlDatabase` | `ai_memory` | |
| `qdrantUrl` | `http://127.0.0.1:6333` | |
| `qdrantCollection` | `l3_memories_recent` | |

Credentials are read from the environment (`MYSQL_PWD`) rather than configuration, so nothing
secret lands in the plugin config.

## Requirements

* OpenClaw `>= 2026.5.17` (first version exporting `openclaw/plugin-sdk/tool-plugin`)
* Node `24.22.1+` or `26.12.1+`
* Optional: `mysql` client for L3, Node.js 22.5+ for `node:sqlite` (L2), a reachable Qdrant for L4
  — each layer degrades independently and reports its own status

## Compatibility

Developed against OpenClaw **2026.12.5**. Uses only documented official surfaces. No changes to
OpenClaw core are required. Layers are independent: adopt L3 alone, or L2 + L3 + L4 without
touching L1.

## Status

Actively developed and deployed in production. **Seeking development funding** — embedding compute,
storage, experience curation, and packaging. See the repository README for the funding request.

## License

MIT (tooling and schemas). The prose incident corpus is CC-BY-4.0.

## Related

* Architecture write-up with live measurements: see the repository README
* OpenClaw official memory architecture: `docs/concepts/memory-architecture.md`
