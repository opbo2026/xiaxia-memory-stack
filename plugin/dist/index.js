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
 * that write.
 * This gate strips comments, rejects stacked statements, allowlists the leading
 * keyword, and blacklists every write-capable keyword before the statement is
 * ever handed to the client. The session is additionally opened read-only by
 * the caller, so a bypass here is not the only line of defence.
 */
const FORBIDDEN_SQL = [
    /\binsert\b/i,
    /\bupdate\b/i,
    /\bdelete\b/i,
    /\bdrop\b/i,
    /\btruncate\b/i,
    /\balter\b/i,
    /\bcreate\b/i,
    /\breplace\b/i,
    /\brename\b/i,
    /\bgrant\b/i,
    /\brevoke\b/i,
    /\bset\b/i,
    /\bcall\b/i,
    /\bdo\b/i,
    /\bhandler\b/i,
    /\bload\b/i,
    /\binto\b/i,
    /\bfor\s+update\b/i,
    /\block\s+in\s+share\s+mode\b/i,
    /\bfor\s+share\b/i,
    /\boutfile\b/i,
    /\bdumpfile\b/i,
    /\bload_file\b/i,
    /\bsleep\b/i,
    /\bbenchmark\b/i,
];
export function stripSqlComments(sql) {
    return sql
        .replace(/\/\*[\s\S]*?\*\//g, " ")
        .replace(/--[^\n]*/g, " ")
        .replace(/#[^\n]*/g, " ");
}
/**
 * Returns null when the statement is a single read-only SELECT/WITH, otherwise
 * a human-readable reason it was rejected.
 */
export function rejectNonReadOnlySql(sql) {
    // MySQL executes the body of version-condition comments ("/*! ... */"), so a
    // statement containing one cannot be reasoned about safely. Reject it whole.
    if (/\/\*!/.test(sql)) {
        return "MySQL version-condition comments are not permitted; this tool is read-only.";
    }
    const cleaned = stripSqlComments(sql).trim().replace(/;\s*$/, "");
    if (cleaned.length === 0) {
        return "Empty statement.";
    }
    if (cleaned.includes(";")) {
        return "Multiple statements are not permitted; this tool is read-only.";
    }
    if (!/^(select|with)\b/i.test(cleaned)) {
        return "Only SELECT statements are permitted; this tool is read-only.";
    }
    for (const pattern of FORBIDDEN_SQL) {
        if (pattern.test(cleaned)) {
            return `Statement contains a write-capable keyword (${pattern.source}) and was rejected; this tool is read-only.`;
        }
    }
    return null;
}
export default defineToolPlugin({
    id: "xiaxia-memory-stack",
    name: "Xiaxia Memory Stack",
    description: "Query the four self-hosted long-term memory layers (L1 file core, L2 FTS5 experience store, " +
        "L3 MySQL authority store, L4 Qdrant vectors + cold archive) that sit alongside OpenClaw's " +
        "official memory stack. Read-only.",
    configSchema: Type.Object({
        workspaceRoot: Type.Optional(Type.String({ description: "Workspace root holding the L1 memory files. Defaults to the agent workspace." })),
        mysqlBin: Type.Optional(Type.String({ description: "Path to the mysql.exe client. Defaults to 'mysql' on PATH." })),
        mysqlHost: Type.Optional(Type.String({ description: "MySQL host. Default 127.0.0.1." })),
        mysqlPort: Type.Optional(Type.String({ description: "MySQL port. Default 3306." })),
        mysqlUser: Type.Optional(Type.String({ description: "MySQL user. Default root." })),
        mysqlDatabase: Type.Optional(Type.String({ description: "MySQL database. Default ai_memory." })),
        qdrantUrl: Type.Optional(Type.String({ description: "Qdrant base URL. Default http://127.0.0.1:6333." })),
        qdrantCollection: Type.Optional(Type.String({ description: "Qdrant collection for historical session vectors. Default l3_memories_recent." })),
    }),
    tools: (tool) => [
        tool({
            name: "memory_layers",
            label: "Memory Layers",
            description: "Report which of the four self-hosted memory layers are present and their measured sizes. " +
                "Returns per-layer availability, byte counts / row counts, and the measurement timestamp.",
            parameters: Type.Object({}),
            async execute(_params, config, context) {
                context.signal?.throwIfAborted();
                const root = config.workspaceRoot ?? process.cwd();
                const probes = [];
                const measuredAt = nowIso();
                // ---- L1: file core ----
                const l1Files = ["SOUL.md", "IDENTITY.md", "USER.md", "MEMORY.md", "AGENTS.md", "TOOLS.md", "HOT_RULES.md"];
                let l1Bytes = 0;
                let l1Found = 0;
                const l1Detail = [];
                for (const f of l1Files) {
                    const st = await safeStat(path.join(root, f));
                    if (st) {
                        l1Bytes += st.size;
                        l1Found += 1;
                        l1Detail.push(`${f}=${st.size}`);
                    }
                }
                probes.push({
                    layer: "L1",
                    name: "File core",
                    available: l1Found > 0,
                    detail: l1Found > 0 ? `${l1Found}/${l1Files.length} files, ${l1Bytes} bytes | ${l1Detail.join(" ")}` : "no memory files found",
                    measuredAt,
                });
                // ---- L2: FTS5 experience store ----
                const l2Candidates = [
                    path.join(root, "memory", "experiences.db"),
                    path.join(root, ".learnings", "experiences.db"),
                    path.join(root, "experiences.db"),
                ];
                const l2Present = l2Candidates.filter((p) => existsSync(p));
                probes.push({
                    layer: "L2",
                    name: "FTS5 experience store",
                    available: l2Present.length > 0,
                    detail: l2Present.length > 0 ? l2Present.join(", ") : "no experiences.db found in memory/, .learnings/, or workspace root",
                    measuredAt,
                });
                // ---- L3: MySQL authority store ----
                const mysqlBin = config.mysqlBin ?? "mysql";
                const host = config.mysqlHost ?? "127.0.0.1";
                const port = config.mysqlPort ?? "3306";
                const user = config.mysqlUser ?? "root";
                const db = config.mysqlDatabase ?? "ai_memory";
                const tables = await runStdin(mysqlBin, [
                    "-h", host, "-P", port, "-u", user, "-B", "--column-names", db,
                    "--init-command=SET SESSION TRANSACTION READ ONLY",
                    "--binary-mode",
                ], "SELECT COUNT(*) AS n FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA='" +
                    db.replace(/[^A-Za-z0-9_]/g, "") +
                    "';\n", 15000);
                let l3Available = false;
                let l3Detail = "mysql client unavailable or connection failed";
                if (tables.ok) {
                    const m = tables.out.match(/\n(\d+)\s*$/m);
                    const tableCount = m ? Number(m[1]) : 0;
                    l3Available = tableCount > 0;
                    l3Detail = l3Available
                        ? `${tableCount} tables in ${db}`
                        : `${db} reachable but has 0 tables`;
                }
                probes.push({ layer: "L3", name: "MySQL authority store", available: l3Available, detail: l3Detail, measuredAt });
                // ---- L4: Qdrant vectors + cold archive ----
                const qurl = (config.qdrantUrl ?? "http://127.0.0.1:6333").replace(/\/$/, "");
                const coll = config.qdrantCollection ?? "l3_memories_recent";
                let l4Detail = "qdrant unreachable";
                let l4Available = false;
                try {
                    const ctl = AbortSignal.timeout(6000);
                    const res = await fetch(`${qurl}/collections/${encodeURIComponent(coll)}`, { signal: ctl });
                    if (res.ok) {
                        const body = (await res.json());
                        const pts = body.result?.points_count ?? 0;
                        const size = body.result?.config?.params?.vectors?.size;
                        const dist = body.result?.config?.params?.vectors?.distance;
                        l4Available = pts > 0;
                        l4Detail = `${coll}: ${pts} points${size ? `, ${size}-dim` : ""}${dist ? `, ${dist}` : ""}`;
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
                probes.push({
                    layer: "L4",
                    name: "Qdrant vectors + cold archive",
                    available: l4Available || archiveSt !== null,
                    detail: l4Detail +
                        (archiveSt ? ` | agent_archive.db ${archiveSt.size} bytes` : " | no agent_archive.db in memory/"),
                    measuredAt,
                });
                return {
                    measuredAt,
                    workspaceRoot: root,
                    layers: probes,
                    availableLayers: probes.filter((p) => p.available).map((p) => p.layer),
                    note: "L3 is a sidecar retrieval store, not a writer of OpenClaw's curated core. " +
                        "Official dreaming consolidation remains the single writer for MEMORY.md / USER.md.",
                };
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
                const capped = Math.min(Math.max(limit ?? 50, 1), 500);
                const withLimit = /\blimit\b/i.test(trimmed) ? trimmed : `${trimmed} LIMIT ${capped}`;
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
                const lines = res.out.split("\n").filter((l) => l.length > 0);
                if (lines.length <= 1) {
                    return { ok: true, rowCount: 0, columns: [], rows: [], note: "query returned no rows" };
                }
                const columns = lines[0].split("\t");
                const rows = lines.slice(1).map((l) => l.split("\t"));
                return { ok: true, rowCount: rows.length, columns, rows };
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
                const res = await run("sqlite3", ["-readonly", found, `SELECT * FROM experiences WHERE experiences MATCH ? LIMIT ${capped}`, query], 10000);
                if (!res.ok) {
                    // sqlite3 CLI may be absent; fall back to a table listing so the caller still learns the schema.
                    const tables = await run("sqlite3", ["-readonly", found, ".tables"], 5000);
                    return {
                        ok: false,
                        error: res.out.slice(0, 400),
                        dbPath: found,
                        availableTables: tables.ok ? tables.out.trim() : undefined,
                        hint: "Install the sqlite3 CLI, or query the database with another client.",
                    };
                }
                const lines = res.out.split("\n").filter((l) => l.length > 0);
                return { ok: true, dbPath: found, rowCount: Math.max(0, lines.length - 1), output: res.out.slice(0, 8000) };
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
