# Measurements

All figures below were measured on **2026-12-09** against OpenClaw **2026.12.5**.
This file is a snapshot, not a live dashboard — re-measure before quoting.

## L3 — MySQL authority store (`ai_memory`)

27 tables, 1,602,914 rows total.

| Table | Rows | Role |
|---|---:|---|
| `memories` | 519,462 | authority store: identity facts, rules, decisions, messages |
| `memories_v` | 519,462 | view over `memories` |
| `tool_call_records` | 415,001 | tool-call audit trail |
| `structured_memory` | 144,210 | structured extracted knowledge |
| `session_prompt_reports` | 1,997 | per-session prompt accounting |
| `skills_used` | 1,901 | skill usage accounting |
| `tools_used` | 524 | tool usage accounting |
| `injected_files` | 156 | injected-file accounting |
| `compaction_summaries` | 87 | context compaction summaries |
| `lesson_audit` | 32 | lesson-level audit rows |
| `self_inquiries` | 12 | self-inquiry records |
| `r1_r8_index` | 10 | rule index |

## Official OpenClaw index (for comparison)

The official index lives in the agent's own SQLite store —
`~/.openclaw/agents/<agent>/agent/openclaw-agent.sqlite` — **not** in MySQL.
These two stores must not be presented as one table.

| Table | Rows | Notes |
|---|---:|---|
| `memory_index_chunks` | 26,123 | official index chunks |
| `memory_index_chunk_recall_metadata` | 26,123 | |
| `memory_index_chunk_provenance` | 26,123 | |
| `memory_index_sources` | 902 | source files covered by the index |
| `memory_embedding_cache` | 24,520 | |
| `memory_entry_origins` | 4,383 | `origin_class` provenance rows |

Official index coverage: source classes `memory` (workspace files) and `sessions`, 902 source
files total. Embedding model `nomic-embed-text:latest` via Ollama, 768 dimensions.

**26,123 indexed chunks vs 519,462 authority rows is a ~20x blind spot**, and the un-indexed
rows are largely the ones encoding hard-won rules.

## L2 — SQLite FTS5 experience store

| Table | Rows |
|---|---:|
| `experiences` (and `experiences_fts`) | 779 |
| `memory_atoms` | 257 |
| `l2_drafts` | 348 |
| `experiences_old` | 92 |

## L4 — Qdrant + cold archive

| Item | Value |
|---|---|
| Collection | `l3_memories_recent` |
| Points | 458,425 |
| Vectors | 768-dim, Cosine |

Plus an independent `agent_archive` database holding raw transcript data that survives
OpenClaw's `memory forget` (which removes index entries, not the underlying history).

## Lesson corpus

413 lesson files, ~3.19 MB. Each records symptom → root cause → prevention rule, and each
has produced at least one numbered iron rule.

## How to re-measure

```bash
# L3 table counts
mysql -h 127.0.0.1 -u root -e "SELECT COUNT(*) FROM ai_memory.memories;"

# official index (agent sqlite, read-only)
python - <<'PY'
import sqlite3, os
p = os.path.expanduser(r"~/.openclaw/agents/cloud/agent/openclaw-agent.sqlite")
c = sqlite3.connect(f"file:{p}?mode=ro", uri=True)
print(c.execute("SELECT COUNT(*) FROM memory_index_chunks").fetchone()[0])
PY

# Qdrant
curl -s http://127.0.0.1:6333/collections/l3_memories_recent
```
