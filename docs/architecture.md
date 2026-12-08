# Architecture

> Extracted from the repository README (measured 2026-12-09, OpenClaw 2026.12.5).

## 3. What we kept, and the measurements that justify it

All numbers below are **live measurements taken 2026-12-09**, not projections.

### L1 — File core (git-versioned durable context)

`SOUL.md` (persona) · `IDENTITY.md` (rules + lesson index) · `USER.md` (durable user directives)
· `MEMORY.md` (curated long-term) · `AGENTS.md` (operating procedures) · `TOOLS.md` (environment)
· `HOT_RULES.md` (numbered iron rules, ~394 KB)

Mapped cleanly onto OpenClaw's Instructions / Curated core / Episodic layers. Compatible, no conflict.
The addition that earned its keep is **`HOT_RULES.md`**: a flat, numbered rule set
(`N248`, `N249`, …) with a machine-readable index script, so a rule can be *retrieved by number*
in under a second instead of re-read from a 394 KB file on every turn.

### L2 — FTS5 experience store

SQLite + FTS5, three separated tables: `experiences` (779), `memory_atoms` (257), `l2_drafts` (348).
Plus a second snapshot with 424 `l2_drafts` and a third with 735 `hot_chunks`.

**Why it is not redundant:** every entry in it is a *failure* — a mistake made, the root cause,
and the prevention rule. This is the layer that turns "we hit this bug 14 times" into "this cannot
happen again." Official memory has no concept of a failure experience, and the layer is what
actually drove most of our engineering quality (see [Lessons](#6-lessons-and-the-rules-they-became)).

### L3 — MySQL authority store (`ai_memory`)

**27 tables.** Headline counts:

| Table | Rows | Role |
|---|---:|---|
| `memories` | **519,462** | the authority store: identity facts, rules, decisions, messages |
| `tool_call_records` | **415,001** | full tool-call audit trail |
| `structured_memory` | **144,210** | structured extracted knowledge |
| `memories_v` | 519,462 | view over `memories` |
| `session_prompt_reports` | 1,997 | per-session prompt accounting |

For comparison, the **official** OpenClaw index holds **26,123** chunks (measured 2026-12-09) —
but it lives in the agent's own SQLite store, not in MySQL, and covers only two source classes
(`memory` workspace files and `sessions`, 902 source files total).

Queries hit MySQL directly through a parameterized wrapper — no LLM call in the read path, so
recall is fast and free. **This is the layer the official index provably cannot replace:**
26,123 indexed chunks vs 519,462 authority rows is a ~20× blind spot, and the un-indexed rows are
precisely the ones that encode hard-won rules.

### L4 — Qdrant vector history + cold archive

* **Qdrant** `l3_memories_recent` collection: **458,425** points, 768-dim, Cosine — historical
  session vectors, *not* covered by official `memory.search` (which indexes workspace files).
* **`agent_archive`** — an independent 6-table database holding raw transcript / trajectory data.
  This exists because OpenClaw's `memory forget` removes *index entries*, not the underlying
  transcripts. If you need true deletion semantics, you need a separate archive.

### Extras worth knowing about

* **`capture_watcher` v5.1** — a custom trigger-rule watcher (Running/Automatic) for capturing
  events that the official hooks do not cover.
* **Version-contract auditor** — the architecture dashboard page carries a `verBadge` with a
  pinned version, and a 5-minute watchdog verifies the page and the deployed implementation
  still agree. When they drift, the watchdog fires. (Two hard-won rules came out of building this —
  see [Lessons](#6-lessons-and-the-rules-they-became).)

---

## 4. The two conflicts we found (and how we resolved them)

Honest reporting beats marketing. Both of these were **our** assumptions, and both were wrong.

### Conflict 1 — "L3 is the authority and may rewrite L1/L2"

OpenClaw's `dreaming consolidation` is the **single writer** for `MEMORY.md` / `USER.md`,
gated by provenance rules and protected by atomic rewrite + pre-image fallback. If L3 also writes
L1, you get two writers, a lost-update race, and a corruptible curated core.

**Resolution:** L3 is now a **sidecar retrieval store**, not a writer. It answers "what did we
decide" fast and precisely. It does not rewrite L1. The official dreaming path owns all
curated-core writes.

### Conflict 2 — "Every query runs all backends in parallel"

Official recall is two-lane by design: **Lane1** is a zero-model rule-based recall (fast, no
LLM call), **Lane2** escalates to the Active Memory sub-agent only when Lane1 does not produce
a strong enough hit. Always running three or four backends in parallel is pure latency waste
and raises cost on every single turn.

**Resolution:** we adopted the official two-lane model. Parallel fan-out is now reserved for
explicit multi-source audit queries, not for the normal recall path.

---

## 5. Layer boundary (the reference diagram)

```
                         ┌──────────────────────────────────────────┐
   OpenClaw official     │ Instructions · Curated core · Episodic  │
   (we use as-is)        │ Prospective · Review                      │
                         │ + hybrid search · trigger injection       │
                         │ + provenance · dreaming consolidation    │
                         └──────────────────────────────────────────┘
                                        │
              ┌─────────────────────────┴──────────────────────────┐
              │                                                    │
   ┌──────────▼───────────┐                          ┌────────────▼────────────┐
   │ L3  MySQL authority   │  ◀── direct SQL,        │ L2  FTS5 experiences    │
   │ 27 tables, 519,462    │      zero-model recall  │ 779 failures + 257 atoms│
   │ rows (sidecar, NOT a   │                          │ pattern-matched         │
   │ writer of L1)          │                          └─────────────────────────┘
   └──────────┬───────────┘
              │  embeddings / backfill
   ┌──────────▼───────────┐                          ┌─────────────────────────┐
   │ L4  Qdrant 458,425 pts │  ◀── historical session  │ L4b agent_archive       │
   │ + agent_archive (6 t.)│      vectors + cold raw  │ raw transcripts survive  │
   └──────────────────────┘                          │ `memory forget`         │
                                                     └─────────────────────────┘
```

**Read path (fast, no model):** L1 file grep → L2 FTS5 → L3 MySQL direct → L4 Qdrant vector.
**Write path (official-owned):** dreaming consolidation writes L1 curated core.
L2/L3/L4 receive from their own capture paths.

---

## 6. Lessons, and the rules they became

We keep every failure as a numbered iron rule in `HOT_RULES.md`, machine-indexed for
one-second retrieval by rule number. A few that generalize beyond this project:

* **N248 — "The dashboard is a snapshot, not the current state."** Any page showing live numbers
  must be labeled with the measurement date. Our own architecture page sat unchanged for 73 days
  while L2 was off by **287×** and the vector count by **900×**. A snapshot that nobody refreshes is
  a lie with a timestamp on it.
* **N249 — "A page behind a login gate cannot be fetched anonymously."** `curl` returns the login
  page; the verification script was reading the login page and calling it a pass.
* **N250 — "Liveness requires three proofs."** A process is alive *and* its output is fresh *and*
  the check path matches the real write path. Any one alone is a false green.
* **N251 — "Code samples inside a document must not emit real HTML ids."** A PowerShell example
  containing `id="verBadge"` created three elements with that id in our dashboard, and a
  watchdog that reads "the first match" every five minutes started reading the *example*
  instead of the real value.
* **N252 — "Bump a version badge manually ⇒ sync the watchdog's state."** Otherwise the 5-minute
  watchdog sees a "version change" and kicks off an entire upgrade workflow — because we edited
  a dashboard, not the product.

Full lesson corpus: **413 lesson files, ~2.9 MB** in `lessons/`, each with root cause, fix,
and the rule it became.

---

## 7. Funding request

**We are asking for development funding to keep this growing and to make it reusable by others.**

What the money buys, concretely:

| Item | Why |
|---|---|
| **Embedding / vector compute** | Keeping 458,425 points re-embedded as the embedding model evolves; nightly incremental indexing of new sessions into Qdrant |
| **Storage** | MySQL `ai_memory` (27 tables, 519K rows) + Qdrant vectors + cold transcript archive, all growing daily |
| **L2 curation time** | Turning raw failure captures into reviewed, atomic lessons — currently manual and the highest-leverage work in the system |
| **Cross-layer tooling** | A ClawHub plugin so others can install the stack and get the same four layers instead of rebuilding them |
| **Open-sourcing the stack** | Publishing the plugin, the schemas, and the migration tooling under a permissive license so the community stops re-deriving it |

Why fund this rather than build your own? Because the hard part is not the schema — it is the
**9,000+ rules of operational discipline** that the schema encodes, and re-deriving them is
measurably slower than adopting them.

**Preferred forms of support:** recurring sponsorship · compute/storage credits ·
contributors with MySQL/Qdrant/Go expertise · API credits for embedding and evaluation runs.

**Contact:** open an issue or discussion on this repository, or reach the maintainer directly.

---

