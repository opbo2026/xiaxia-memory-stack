import { Type } from "typebox";
import { defineToolPlugin } from "openclaw/plugin-sdk/tool-plugin";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
const exec = promisify(execFile);
function nowIso() {
    return new Date().toISOString();
}
async function safeStat(target) {
    try {
        const s = await stat(target);
        return { size: s.size, mtime: s.mtime.toISOString() };
    }
    catch {
        return null;
    }
}
async function run(cmd, args, timeout = 8000) {
    try {
        const { stdout } = await exec(cmd, args, { timeout, windowsHide: true });
        return { ok: true, out: stdout };
    }
    catch (err) {
        const e = err;
        return { ok: false, out: (e.stdout ?? "") + (e.message ?? "") };
    }
}
/**
 * Runs a command and feeds `input` on stdin instead of putting it in argv.
 *
 * Used for SQL so that user-supplied statements never appear in a process
 * command line: the MySQL client is invoked with fixed flags only, and the
 * statement text travels over stdin. Combined with --binary-mode this closes
 * the client's backslash/system command surface.
 */
async function runStdin(cmd, args, input, timeout = 8000) {
    return new Promise((resolve) => {
        let out = "";
        let done = false;
        const child = spawn(cmd, args, { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
        const timer = setTimeout(() => {
            if (!done) {
                done = true;
                child.kill();
                resolve({ ok: false, out: out + "timeout" });
            }
        }, timeout);
        child.stdout.on("data", (d) => {
            out += d.toString();
        });
        child.stderr.on("data", (d) => {
            out += d.toString();
        });
        child.on("error", (err) => {
            if (!done) {
                done = true;
                clearTimeout(timer);
                resolve({ ok: false, out: out + err.message });
            }
        });
        child.on("close", (code) => {
            if (!done) {
                done = true;
                clearTimeout(timer);
                resolve({ ok: code === 0, out });
            }
        });
        child.stdin.on("error", () => {
            /* client may close stdin early; the close handler reports the real status */
        });
        child.stdin.end(input);
    });
}
/**
 * Read-only SQL gate for memory_authority_search.
 *
 * A prefix check (`/^select/`) is not enough: MySQL's client accepts stacked
 * statements ("SELECT 1; DROP TABLE t"), comment-delimited keywords
 * (MySQL version-condition comments), and INTO OUTFILE / FOR UPDATE clauses
 * that turn a read into a write. The gate below therefore strips comments,
 * rejects stacked statements, allows only SELECT / WITH, and blacklists write
 * capability keywords. `SET SESSION TRANSACTION READ ONLY` is applied as an
 * independent session-level backstop (see the tool body).
 */
const FORBIDDEN_SQL = [
    // Multi-word capability phrases come first so the reported keyword matches
    // the phrase, not a word inside it.
    "for update",
    "for share",
    "load_file",
    "insert",
    "update",
    "delete",
    "drop",
    "create",
    "alter",
    "truncate",
    "replace",
    "rename",
    "grant",
    "revoke",
    "lock",
    "unlock",
    "outfile",
    "dumpfile",
    "into",
    "handler",
    "call",
    "prepare",
    "execute",
    "deallocate",
    "do",
    "sleep",
    "benchmark",
    "shutdown",
    "set",
    "use",
    "attach",
    "detach",
    "kill",
];
export function stripSqlComments(sql) {
    return sql
        .replace(/\/\*[\s\S]*?\*\//g, " ")
        .replace(/--[^\n]*/g, " ")
        .replace(/#[^\n]*/g, " ");
}
export function rejectNonReadOnlySql(sql) {
    // MySQL executes the body of version-condition comments ("/*! ... */"), so a
    // keyword hidden inside one would still run. Refuse them outright.
    if (/\/\*!/.test(sql)) {
        return "MySQL version-condition comments are not permitted; this tool is read-only.";
    }
    const cleaned = stripSqlComments(sql).trim().replace(/;\s*$/, "");
    if (/;\s*\S/.test(cleaned)) {
        return "Stacked statements are not permitted; this tool is read-only.";
    }
    if (!/^(select|with)\b/i.test(cleaned)) {
        return "Only SELECT / WITH statements are allowed; this tool is read-only.";
    }
    const lowered = cleaned.toLowerCase();
    for (const pattern of FORBIDDEN_SQL) {
        if (new RegExp(`(^|[^a-z0-9_])${pattern}([^a-z0-9_]|$)`, "i").test(lowered)) {
            return `The statement contains the write-capable keyword "${pattern}"; this tool is read-only.`;
        }
    }
    return null;
}
/**
 * Turns a free-text search string into a safe FTS5 MATCH expression.
 *
 * The value is still bound as a *parameter* (never concatenated into SQL),
 * but FTS5 parses its argument as a query expression, so operator characters
 * are quoted away to keep the expression a plain phrase search.
 */
export function toFtsMatchExpression(query) {
    const tokens = query
        .replace(/[^\p{L}\p{N}_]+/gu, " ")
        .split(/\s+/)
        .filter((t) => t.length > 0)
        .slice(0, 16);
    if (tokens.length === 0) {
        return '""';
    }
    return tokens.map((t) => `"${t.replace(/"/g, '""')}"`).join(" OR ");
}
/**
 * Opens the L2 experience database with the in-process SQLite driver.
 *
 * The sqlite3 command line client is deliberately NOT used: it treats extra
 * arguments as further commands (including its `.` dot-commands), so a user
 * supplied search string could reach the shell. node:sqlite gives us
 * parameter binding plus a read-only connection with no command surface.
 */
async function openReadOnlySqlite(dbPath) {
    let DatabaseSync;
    try {
        ({ DatabaseSync } = (await import("node:sqlite")));
    }
    catch (err) {
        return {
            ok: false,
            error: "node:sqlite is unavailable on this Node.js runtime (needs Node 22.5+); " +
                `the sqlite3 command line client is intentionally not used because it executes extra arguments as commands. (${err.message})`,
        };
    }
    let db;
    try {
        db = new DatabaseSync(dbPath, { readOnly: true });
    }
    catch (err) {
        return { ok: false, error: `cannot open ${dbPath}: ${err.message}` };
    }
    try {
        const tables = db
            .prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
            .all()
            .map((r) => String(r.name));
        const fts = db
            .prepare("SELECT name FROM sqlite_master WHERE type='table' AND sql LIKE '%fts5%' ORDER BY name")
            .all()
            .map((r) => String(r.name));
        const ftsTable = fts[0];
        return {
            ok: true,
            tables,
            ftsTable,
            // The connection stays open until the query runs, then it is closed.
            query: (match, limit) => {
                try {
                    return ftsTable
                        ? db
                            .prepare(`SELECT * FROM ${ftsTable} WHERE ${ftsTable} MATCH ? LIMIT ?`)
                            .all(match, limit)
                        : db.prepare("SELECT * FROM experiences LIMIT ?").all(limit);
                }
                finally {
                    try {
                        db.close();
                    }
                    catch {
                        /* ignore close failures */
                    }
                }
            },
        };
    }
    catch (err) {
        try {
            db.close();
        }
        catch {
            /* ignore close failures */
        }
        throw err;
    }
}
/**
 * Tables the L3 authority search may read.
 *
 * The store also holds session transcripts, screenshots and tool-call logs,
 * which are not memory records and would blow up the result set. Restricting
 * the readable surface keeps the tool narrow: a search over memory rows only.
 */
export const DEFAULT_ALLOWED_TABLES = [
    "memories",
    "memories_v",
    "structured_memory",
    "self_thoughts",
    "self_inquiries",
    "goal_tasks",
    "goals",
    "skills_used",
    "lesson_audit",
    "compaction_summaries",
];
/**
 * Extracts the table names a statement reads from (FROM / JOIN).
 */
export function referencedTables(sql) {
    const names = [];
    const cleaned = stripSqlComments(sql);
    const re = /\b(?:from|join)\s+`?([a-z_][a-z0-9_]*)`?/gi;
    let m;
    while ((m = re.exec(cleaned)) !== null) {
        names.push(m[1].toLowerCase());
    }
    return names;
}
/**
 * Enforces a hard row limit and a hard output size on the L3 read path.
 *
 * A user supplied LIMIT can be far larger than intended, and single rows can
 * hold long text. Both are rewritten here so a read never turns into an
 * unbounded result set.
 */
export function applyRowLimit(sql, capped) {
    const trimmed = sql.trim().replace(/;\s*$/, "");
    const m = /\blimit\s+(\d+)/i.exec(trimmed);
    if (m) {
        // The smaller of the user's limit and the cap wins.
        const effective = Math.min(Number(m[1]), capped);
        return trimmed.replace(/(\blimit\s+)(\d+)/i, `$1${effective}`);
    }
    return `${trimmed} LIMIT ${capped}`;
}
export const MAX_CELL_CHARS = 512;
export const MAX_OUTPUT_CHARS = 8000;
/**
 * Truncates a result set to bounded size: at most `capped` rows, each cell at
 * most MAX_CELL_CHARS characters, and at most MAX_OUTPUT_CHARS in total.
 */
export function boundResult(columns, rows, capped) {
    const kept = rows.slice(0, capped);
    let truncatedCells = 0;
    const bounded = kept.map((row) => row.map((cell) => {
        if (cell.length <= MAX_CELL_CHARS)
            return cell;
        truncatedCells += 1;
        return cell.slice(0, MAX_CELL_CHARS) + "…[truncated]";
    }));
    let total = 0;
    const out = [];
    for (const row of bounded) {
        const size = row.reduce((n, c) => n + c.length + 1, 0);
        if (total + size > MAX_OUTPUT_CHARS) {
            break;
        }
        total += size;
        out.push(row);
    }
    return {
        columns,
        rows: out,
        rowCount: out.length,
        truncated: out.length < rows.length || truncatedCells > 0,
        truncatedCells,
    };
}
export default defineToolPlugin({
    id: "xiaxia-memory-stack",
    name: "Xiaxia Memory Stack",
    description: "Read-only access to a four-layer self-hosted memory stack (L1 file core, L2 FTS5 " +
        "experience store, L3 MySQL authority store, L4 Qdrant vectors + cold archive) that sit alongside OpenClaw's " +
        "official memory primitives.",
    configSchema: Type.Object({
        workspaceRoot: Type.Optional(Type.String({ description: "Workspace root holding the L1 memory files. Defaults to the agent workspace." })),
        mysqlBin: Type.Optional(Type.String({ description: "Path to the mysql.exe client. Defaults to 'mysql' on PATH." })),
        mysqlHost: Type.Optional(Type.String({ description: "MySQL host. Default 127.0.0.1." })),
        mysqlPort: Type.Optional(Type.String({ description: "MySQL port. Default 3306." })),
        mysqlUser: Type.Optional(Type.String({ description: "MySQL user. Default root." })),
        mysqlDatabase: Type.Optional(Type.String({ description: "MySQL database. Default ai_memory." })),
        allowedTables: Type.Optional(Type.Array(Type.String(), {
            description: "Tables the authority search may read. Defaults to the memory-record tables only " +
                "(memories, memories_v, structured_memory, self_thoughts, ...).",
        })),
        qdrantUrl: Type.Optional(Type.String({ description: "Qdrant base URL. Default http://127.0.0.1:6333." })),
        qdrantCollection: Type.Optional(Type.String({ description: "Qdrant collection for historical session vectors. Default l3_memories_recent." })),
    }),
    tools: (tool) => [
        tool({
            name: "memory_layers",
            label: "Memory Layer Probe",
            description: "Report which self-hosted memory layers are reachable on this host (L1 file core, L2 FTS5 " +
                "experiences, L3 MySQL authority store, L4 Qdrant + cold archive).",
            parameters: Type.Object({}),
            async execute(_params, config, context) {
                context.signal?.throwIfAborted();
                const root = config.workspaceRoot ?? process.cwd();
                const l1Files = ["MEMORY.md", "USER.md", "AGENTS.md", "SOUL.md", "IDENTITY.md"].map((f) => path.join(root, f));
                const l1Detail = l1Files.filter((f) => existsSync(f)).map((f) => path.basename(f));
                const l2Candidates = [
                    path.join(root, "memory", "experiences.db"),
                    path.join(root, ".learnings", "experiences.db"),
                    path.join(root, "experiences.db"),
                ];
                const l2Present = l2Candidates.filter((p) => existsSync(p));
                const layers = [
                    {
                        layer: "L1",
                        name: "file core (MEMORY/USER/AGENTS/SOUL)",
                        available: l1Detail.length > 0,
                        detail: l1Detail.length > 0 ? l1Detail.join(", ") : "no core files found in workspace root",
                        measuredAt: nowIso(),
                    },
                    {
                        layer: "L2",
                        name: "FTS5 experience store",
                        available: l2Present.length > 0,
                        detail: l2Present.length > 0
                            ? l2Present.map((p) => `${path.basename(path.dirname(p))}/${path.basename(p)}`).join(", ")
                            : "no experiences.db found in memory/, .learnings/, or workspace root",
                        measuredAt: nowIso(),
                    },
                ];
                // ---- L3: MySQL authority store ----
                const mysqlBin = config.mysqlBin ?? "mysql";
                const host = config.mysqlHost ?? "127.0.0.1";
                const port = config.mysqlPort ?? "3306";
                const user = config.mysqlUser ?? "root";
                const db = config.mysqlDatabase ?? "ai_memory";
                let l3Available = false;
                let l3Detail = "not probed";
                try {
                    const probe = await runStdin(mysqlBin, [
                        "-h", host, "-P", port, "-u", user, "-B", "--column-names",
                        // Session-level read-only backstop, independent of any SQL gate.
                        "--init-command=SET SESSION TRANSACTION READ ONLY",
                        "--binary-mode",
                    ], "SELECT 1;\n", 8000);
                    if (probe.ok) {
                        l3Available = true;
                        l3Detail = `mysql reachable at ${host}:${port}, database ${db}`;
                    }
                    else {
                        l3Detail = `mysql probe failed: ${probe.out.split("\n")[0] ?? ""}`.slice(0, 160);
                    }
                }
                catch (err) {
                    l3Detail = `mysql probe failed: ${err.message}`.slice(0, 160);
                }
                layers.push({
                    layer: "L3",
                    name: "MySQL authority store",
                    available: l3Available,
                    detail: l3Detail,
                    measuredAt: nowIso(),
                });
                // ---- L4: Qdrant vectors + cold archive ----
                const qurl = (config.qdrantUrl ?? "http://127.0.0.1:6333").replace(/\/$/, "");
                const coll = config.qdrantCollection ?? "l3_memories_recent";
                let l4Detail = "qdrant unreachable";
                let l4Available = false;
                try {
                    const res = await fetch(`${qurl}/collections/${coll}`, {
                        signal: context.signal,
                        headers: { accept: "application/json" },
                    });
                    if (res.ok) {
                        l4Available = true;
                        const body = (await res.json());
                        const count = body.result?.points_count;
                        l4Detail = `qdrant collection ${coll} reachable${count === undefined ? "" : `, ${count} points`}`;
                    }
                    else {
                        l4Detail = `qdrant returned HTTP ${res.status}`;
                    }
                }
                catch (err) {
                    l4Detail = `qdrant unreachable: ${err.message}`;
                }
                const archivePath = path.join(root, "memory", "agent_archive.db");
                const archiveSt = await safeStat(archivePath);
                layers.push({
                    layer: "L4",
                    name: "Qdrant vectors + cold archive",
                    available: l4Available || archiveSt !== null,
                    detail: l4Detail +
                        (archiveSt ? ` | agent_archive.db ${archiveSt.size} bytes` : " | no agent_archive.db in memory/"),
                    measuredAt: nowIso(),
                });
                return { ok: true, layers, workspaceRoot: root };
            },
        }),
        tool({
            name: "memory_authority_search",
            label: "Authority Memory Search",
            description: "Search the L3 MySQL authority store directly with SQL (no model call in the read path). " +
                "Reads the row set the official memory index cannot fully cover. Read-only: SELECT only.",
            parameters: Type.Object({
                sql: Type.String({ description: "A SELECT statement against the authority store." }),
                limit: Type.Optional(Type.Number({ description: "Max rows to return. Default 50." })),
            }),
            async execute({ sql, limit }, config, context) {
                context.signal?.throwIfAborted();
                const rejected = rejectNonReadOnlySql(sql);
                if (rejected) {
                    return {
                        ok: false,
                        error: rejected,
                    };
                }
                const trimmed = stripSqlComments(sql).trim().replace(/;\s*$/, "");
                const mysqlBin = config.mysqlBin ?? "mysql";
                const host = config.mysqlHost ?? "127.0.0.1";
                const port = config.mysqlPort ?? "3306";
                const user = config.mysqlUser ?? "root";
                const db = config.mysqlDatabase ?? "ai_memory";
                const capped = Math.min(Math.max(limit ?? 50, 1), 200);
                const allowed = (config.allowedTables ?? DEFAULT_ALLOWED_TABLES).map((t) => t.toLowerCase());
                const tables = referencedTables(trimmed);
                const unknown = tables.filter((t) => !allowed.includes(t));
                if (unknown.length > 0) {
                    return {
                        ok: false,
                        error: `The statement reads tables that are not in the read allowlist (${unknown.join(", ")}). ` +
                            `Allowed tables: ${allowed.join(", ")}.`,
                    };
                }
                const withLimit = applyRowLimit(trimmed, capped);
                const res = await runStdin(mysqlBin, [
                    "-h", host, "-P", port, "-u", user, "-B", "--column-names", db,
                    // Session-level read-only backstop, independent of the SQL gate above.
                    "--init-command=SET SESSION TRANSACTION READ ONLY",
                    // Disable the mysql client's backslash commands (!, system, ...).
                    "--binary-mode",
                ], 
                // The statement travels over stdin: it never appears in argv.
                withLimit.replace(/\s*;\s*$/, "") + ";\n", 20000);
                if (!res.ok) {
                    return { ok: false, error: res.out.slice(0, 500) };
                }
                const lines = res.out.split("\n").map((l) => l.replace(/\r$/, "")).filter((l) => l.length > 0);
                if (lines.length <= 1) {
                    return { ok: true, rowCount: 0, columns: [], rows: [], note: "query returned no rows" };
                }
                const columns = lines[0].split("\t");
                const rows = lines.slice(1).map((l) => l.split("\t"));
                const bounded = boundResult(columns, rows, capped);
                return {
                    ok: true,
                    rowCount: bounded.rowCount,
                    columns: bounded.columns,
                    rows: bounded.rows,
                    truncated: bounded.truncated,
                    note: bounded.truncated
                        ? `Result bounded: at most ${capped} rows, ${MAX_CELL_CHARS} characters per cell, ` +
                            `${MAX_OUTPUT_CHARS} characters in total.`
                        : undefined,
                };
            },
        }),
        tool({
            name: "memory_experience_search",
            label: "Experience Memory Search",
            description: "Search the L2 FTS5 experience store for curated failure lessons (symptom, root cause, " +
                "prevention rule). This layer has no official OpenClaw equivalent.",
            parameters: Type.Object({
                query: Type.String({ description: "Text to match against lesson text." }),
                dbPath: Type.Optional(Type.String({ description: "Explicit path to the experiences.db file." })),
                limit: Type.Optional(Type.Number({ description: "Max rows. Default 20." })),
            }),
            async execute({ query, dbPath, limit }, config, context) {
                context.signal?.throwIfAborted();
                const root = config.workspaceRoot ?? process.cwd();
                const candidates = [
                    dbPath,
                    path.join(root, "memory", "experiences.db"),
                    path.join(root, ".learnings", "experiences.db"),
                    path.join(root, "experiences.db"),
                ].filter((p) => Boolean(p));
                const found = candidates.find((p) => existsSync(p));
                if (!found) {
                    return { ok: false, error: "no experiences.db found (looked in memory/, .learnings/, workspace root)" };
                }
                const capped = Math.min(Math.max(limit ?? 20, 1), 200);
                const opened = await openReadOnlySqlite(found);
                if (!opened.ok || !opened.query) {
                    return {
                        ok: false,
                        error: opened.error ?? "cannot open the experience store",
                        dbPath: found,
                        availableTables: opened.tables,
                    };
                }
                const match = toFtsMatchExpression(query);
                try {
                    const raw = opened.query(match, capped);
                    const bounded = boundResult(raw.length > 0 ? Object.keys(raw[0]) : [], raw.map((r) => Object.values(r).map((v) => (v === null || v === undefined ? "" : String(v)))), capped);
                    const keys = raw.length > 0 ? Object.keys(raw[0]) : [];
                    const rows = bounded.rows.map((cells) => {
                        const obj = {};
                        keys.forEach((k, i) => {
                            obj[k] = cells[i] ?? "";
                        });
                        return obj;
                    });
                    return {
                        ok: true,
                        dbPath: found,
                        rowCount: rows.length,
                        matchExpression: match,
                        truncated: bounded.truncated,
                        rows,
                    };
                }
                catch (err) {
                    return {
                        ok: false,
                        error: `experience query failed: ${err.message}`.slice(0, 400),
                        dbPath: found,
                        availableTables: opened.tables,
                    };
                }
            },
        }),
        tool({
            name: "memory_stack_report",
            label: "Memory Stack Report",
            description: "Produce a comparison report of the self-hosted stack against OpenClaw's official memory " +
                "architecture for 2026.12.5: which official capabilities already exist (do not rebuild), " +
                "which self-hosted layers remain genuinely uncovered, and which former assumptions were wrong.",
            parameters: Type.Object({}),
            async execute(_params, _config, context) {
                context.signal?.throwIfAborted();
                return {
                    measuredAt: nowIso(),
                    openClawVersion: "2026.12.5",
                    officialDoNotRebuild: [
                        { capability: "dreaming consolidation", note: "single writer for MEMORY.md/USER.md; provenance gates, atomic rewrite, pre-image fallback" },
                        { capability: "Lane1 / Lane2 recall", note: "Lane1 is zero-model rule recall; Lane2 escalates only when Lane1 is weak" },
                        { capability: "trigger injection", note: "trigger phrases + importance; score >= 0.65; max 3 entries/turn; Curated layer only" },
                        { capability: "provenance four-way", note: "owner / agent / untrusted / system, plus taint propagation and session-type gating" },
                        { capability: "memory.search hybrid", note: "vector + text, 30-day half-life decay, importance multiplier scored at write time" },
                        { capability: "rememberAcrossConversations", note: "cross-session recall, already enabled on this host" },
                    ],
                    selfHostedStillNeeded: [
                        { layer: "L1", what: "git-versioned durable context", note: "maps onto Instructions / Curated core / Episodic; compatible" },
                        { layer: "L2", what: "FTS5 failure-experience store", note: "no official equivalent; the discipline layer" },
                        { layer: "L3", what: "MySQL authority store", note: "sidecar reader only; official index covers far fewer rows" },
                        { layer: "L4", what: "Qdrant session vectors + cold transcript archive", note: "official memory forget does not delete raw transcripts" },
                    ],
                    resolvedConflicts: [
                        {
                            was: "L3 is the authority and may rewrite L1/L2",
                            now: "L3 is a sidecar retrieval store; dreaming consolidation is the only writer of the curated core",
                        },
                        {
                            was: "every query fans out to all backends in parallel",
                            now: "official two-lane model; parallel fan-out only for explicit multi-source audits",
                        },
                    ],
                };
            },
        }),
    ],
});
