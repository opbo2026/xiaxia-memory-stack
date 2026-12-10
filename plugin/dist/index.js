import { Type } from "typebox";
import { defineToolPlugin } from "openclaw/plugin-sdk/tool-plugin";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { stat } from "node:fs/promises";
import { existsSync, realpathSync } from "node:fs";
import path from "node:path";
import { AUTHORITY_TABLE_SPECS, DEFAULT_ALLOWED_TABLES, buildAuthorityQuery, resolveAllowedTables, allowlistError, } from "./authority.js";
export { AUTHORITY_TABLE_SPECS, DEFAULT_ALLOWED_TABLES, buildAuthorityQuery, resolveAllowedTables, allowlistError, };
const exec = promisify(execFile);
function nowIso() {
    return new Date().toISOString();
}
/**
 * Resolve the agent workspace root that holds the L1/L2 files.
 *
 * Priority:
 *   1. explicit plugin config `workspaceRoot`
 *   2. OPENCLAW_WORKSPACE_DIR (the operator's documented workspace override)
 *   3. process.cwd() — but only when it actually looks like an agent
 *      workspace. A Gateway process usually runs from the state directory
 *      (~/.openclaw), which is NOT the workspace, so that fallback is
 *      deliberately rejected unless the directory holds memory/AGENTS.md.
 */
export function resolveWorkspaceRoot(config) {
    const configured = typeof config.workspaceRoot === "string" ? config.workspaceRoot.trim() : "";
    if (configured) {
        return configured;
    }
    const fromEnv = (process.env.OPENCLAW_WORKSPACE_DIR ?? "").trim();
    if (fromEnv) {
        return fromEnv;
    }
    const cwd = process.cwd();
    if (existsSync(path.join(cwd, "memory")) || existsSync(path.join(cwd, "AGENTS.md"))) {
        return cwd;
    }
    // A Gateway started from the state directory (~/.openclaw) keeps the agent
    // workspace in its `workspace/` subdirectory.
    const sibling = path.join(cwd, "workspace");
    if (existsSync(path.join(sibling, "memory")) || existsSync(path.join(sibling, "AGENTS.md"))) {
        return sibling;
    }
    return cwd;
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
async function runStdin(cmd, args, input, timeout = 8000, env) {
    return new Promise((resolve) => {
        let out = "";
        let done = false;
        const child = spawn(cmd, args, {
            windowsHide: true,
            stdio: ["pipe", "pipe", "pipe"],
            // Credentials travel through the environment, never through argv, so they
            // never appear in the process command line.
            env: env ? { ...process.env, ...env } : process.env,
        });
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
 * Builds the environment for the MySQL client.
 *
 * The password is handed over through MYSQL_PWD so it never shows up in the
 * process command line (argv is world-readable on many systems).
 */
export function mysqlEnv(password) {
    if (!password)
        return undefined;
    return { MYSQL_PWD: password };
}
/** Clamps a configured timeout into a sane range. */
export function clampTimeout(ms, fallback) {
    if (ms === undefined || !Number.isFinite(ms))
        return fallback;
    return Math.min(Math.max(Math.trunc(ms), 1000), 120000);
}
/** Resolves the MySQL connection settings from the plugin config. */
export function mysqlConnection(config) {
    return {
        bin: config.mysqlBin ?? "mysql",
        host: config.mysqlHost ?? "127.0.0.1",
        port: config.mysqlPort ?? "3306",
        user: config.mysqlUser ?? "root",
        password: config.mysqlPassword,
        database: config.mysqlDatabase ?? "ai_memory",
        timeoutMs: clampTimeout(config.queryTimeoutMs, 20000),
    };
}
/** Arguments handed to the mysql client. No user data ever reaches argv. */
export function mysqlArgs(conn, withDatabase) {
    const args = [
        "-h", conn.host, "-P", conn.port, "-u", conn.user, "-B", "--column-names",
        // Session-level read-only backstop, independent of the statement builder.
        "--init-command=SET SESSION TRANSACTION READ ONLY",
        // Disable the mysql client's backslash commands (!, system, ...).
        "--binary-mode",
    ];
    if (withDatabase)
        args.push(conn.database);
    return args;
}
/**
 * Runs a prepared read-only statement and returns bounded rows.
 *
 * The statement text travels over stdin, never through argv, and the session
 * is forced read-only by the client itself.
 */
export async function fetchAuthorityRows(conn, sql, limit) {
    const res = await runStdin(conn.bin, mysqlArgs(conn, true), sql + ";\n", conn.timeoutMs, mysqlEnv(conn.password));
    if (!res.ok) {
        return { ok: false, error: res.out.slice(0, 500), columns: [], rows: [], rowCount: 0, truncated: false };
    }
    const lines = res.out.split("\n").map((l) => l.replace(/\r$/, "")).filter((l) => l.length > 0);
    if (lines.length <= 1) {
        return { ok: true, columns: [], rows: [], rowCount: 0, truncated: false };
    }
    const columns = lines[0].split("\t");
    const rawRows = lines.slice(1).map((l) => l.split("\t"));
    const bounded = boundResult(columns, rawRows, limit);
    return {
        ok: true,
        columns: bounded.columns,
        rows: bounded.rows,
        rowCount: bounded.rowCount,
        truncated: bounded.truncated,
        note: bounded.truncated
            ? `Result bounded: at most ${limit} rows, ${MAX_CELL_CHARS} characters per cell, ` +
                `${MAX_OUTPUT_CHARS} characters in total.`
            : undefined,
    };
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
async function openReadOnlySqlite(storePath) {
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
        db = new DatabaseSync(storePath, { readOnly: true });
    }
    catch (err) {
        return { ok: false, error: `cannot open ${storePath}: ${err.message}` };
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
/** Hard caps on what a single read may return. */
export const MAX_CELL_CHARS = 512;
export const MAX_OUTPUT_CHARS = 8000;
/**
 * True when `target` really lives inside `root` (symlinks resolved).
 *
 * Used to keep the L2 experience store bound to the workspace: a file that
 * only looks like it belongs to the workspace (through a link) is rejected.
 */
export function isInsideWorkspace(root, target) {
    try {
        const realRoot = realpathSync.native(root);
        const realTarget = realpathSync.native(target);
        const rel = path.relative(realRoot, realTarget);
        return rel.length > 0 && !rel.startsWith("..") && !path.isAbsolute(rel);
    }
    catch {
        return false;
    }
}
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
        mysqlPassword: Type.Optional(Type.String({ description: "MySQL password. Passed to the client via MYSQL_PWD, never via argv." })),
        mysqlDatabase: Type.Optional(Type.String({ description: "MySQL database. Default ai_memory." })),
        allowedTables: Type.Optional(Type.Array(Type.String(), {
            description: "Tables the authority search may read. Defaults to the memory-record tables only " +
                "(" + DEFAULT_ALLOWED_TABLES.join(", ") + "). Task, goal, skill, audit and compaction " +
                "tables are refused unless they are named here explicitly.",
        })),
        qdrantUrl: Type.Optional(Type.String({ description: "Qdrant base URL. Default http://127.0.0.1:6333." })),
        qdrantCollection: Type.Optional(Type.String({ description: "Qdrant collection for historical session vectors. Default l3_memories_recent." })),
        queryTimeoutMs: Type.Optional(Type.Number({ description: "Timeout for a single L3 query in milliseconds. Default 20000, maximum 120000." })),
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
                const root = resolveWorkspaceRoot(config);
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
                    ], "SELECT 1;\n", 8000, mysqlEnv(config.mysqlPassword));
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
            description: "Search the L3 MySQL authority store with a structured, parameterized query " +
                "(no model call in the read path). Reads the row set the official memory index cannot " +
                "fully cover. Pick a table from the catalogue and filter on its columns; the plugin " +
                "builds the read-only SELECT itself. Free-form SQL is not accepted. " +
                "Reads are restricted to the operator's allowlist: by default only the memory-record " +
                "tables are readable (" + DEFAULT_ALLOWED_TABLES.join(", ") + "), and any other catalogue " +
                "table (task, goal, skill, audit or compaction tables) is refused unless the operator " +
                "has explicitly enabled it in the allowedTables setting. Queries are read-only, " +
                "return at most 100 rows, and never write to the database.",
            parameters: Type.Object({
                table: Type.Optional(Type.String({
                    description: "Table to read. Readable by default: " + DEFAULT_ALLOWED_TABLES.join(", ") +
                        ". Other catalogue tables are refused unless the operator enabled them via the " +
                        "allowedTables setting. Default: memories.",
                })),
                columns: Type.Optional(Type.Array(Type.String({ description: "Columns to return. Default: the table's standard columns." }))),
                filters: Type.Optional(Type.Array(Type.Object({
                    column: Type.String({ description: "Column to filter on." }),
                    op: Type.Optional(Type.String({ description: "One of eq, ne, gt, gte, lt, lte, like. Default: eq." })),
                    value: Type.String({ description: "Value to compare against." }),
                }))),
                text: Type.Optional(Type.String({ description: "Free-text substring match over the table's searchable columns." })),
                orderBy: Type.Optional(Type.String({ description: "Column to sort by." })),
                direction: Type.Optional(Type.String({ description: "asc or desc. Default: desc." })),
                limit: Type.Optional(Type.Number({ description: "Max rows to return. Default 50, maximum 100." })),
                count: Type.Optional(Type.Boolean({ description: "Return a row count instead of rows." })),
            }),
            async execute({ table, columns, filters, text, orderBy, direction, limit, count }, config, context) {
                context.signal?.throwIfAborted();
                const mysqlBin = config.mysqlBin ?? "mysql";
                const host = config.mysqlHost ?? "127.0.0.1";
                const port = config.mysqlPort ?? "3306";
                const user = config.mysqlUser ?? "root";
                const db = config.mysqlDatabase ?? "ai_memory";
                const allowed = resolveAllowedTables(config.allowedTables);
                const built = buildAuthorityQuery({
                    table,
                    columns,
                    filters: filters,
                    text,
                    orderBy,
                    direction: direction === "asc" ? "asc" : "desc",
                    limit,
                    count,
                }, allowed);
                if (!built.ok) {
                    return { ok: false, error: built.error };
                }
                const statement = built.query;
                const res = await runStdin(mysqlBin, [
                    "-h", host, "-P", port, "-u", user, "-B", "--column-names", db,
                    // Session-level read-only backstop, independent of the statement builder.
                    "--init-command=SET SESSION TRANSACTION READ ONLY",
                    // Disable the mysql client's backslash commands (!, system, ...).
                    "--binary-mode",
                ], 
                // The statement travels over stdin: it never appears in argv.
                statement.sql + ";\n", clampTimeout(config.queryTimeoutMs, 20000), mysqlEnv(config.mysqlPassword));
                if (!res.ok) {
                    return { ok: false, error: res.out.slice(0, 500) };
                }
                const lines = res.out.split("\n").map((l) => l.replace(/\r$/, "")).filter((l) => l.length > 0);
                if (lines.length <= 1) {
                    return { ok: true, rowCount: 0, columns: [], rows: [], note: "query returned no rows" };
                }
                const outColumns = lines[0].split("\t");
                const rows = lines.slice(1).map((l) => l.split("\t"));
                const bounded = boundResult(outColumns, rows, statement.limit);
                return {
                    ok: true,
                    rowCount: bounded.rowCount,
                    columns: bounded.columns,
                    rows: bounded.rows,
                    truncated: bounded.truncated,
                    note: bounded.truncated
                        ? `Result bounded: at most ${statement.limit} rows, ${MAX_CELL_CHARS} characters per cell, ` +
                            `${MAX_OUTPUT_CHARS} characters in total.`
                        : undefined,
                };
            },
        }),
        tool({
            name: "memory_vector_search",
            label: "Vector Memory Search",
            description: "Search the L4 Qdrant vector collection by payload text (the embedded historical session " +
                "memories). Read-only: it uses a filtered query against the configured collection and " +
                "never writes points.",
            parameters: Type.Object({
                text: Type.String({ description: "Text to match in the stored payload." }),
                field: Type.Optional(Type.String({
                    description: "Payload field to match: text_preview (default), value, source_role, channel or msg_timestamp.",
                })),
                limit: Type.Optional(Type.Number({ description: "Max points to return. Default 10, maximum 50." })),
            }),
            async execute({ text, field, limit }, config, context) {
                context.signal?.throwIfAborted();
                const needle = String(text ?? "").trim();
                if (needle.length === 0) {
                    return { ok: false, error: "text must not be empty" };
                }
                const allowedFields = ["text_preview", "value", "source_role", "channel", "msg_timestamp"];
                const target = (field ?? "text_preview").toLowerCase();
                if (!allowedFields.includes(target)) {
                    return {
                        ok: false,
                        error: `Unsupported payload field "${field}". Allowed: ${allowedFields.join(", ")}.`,
                    };
                }
                const qurl = (config.qdrantUrl ?? "http://127.0.0.1:6333").replace(/\/$/, "");
                const coll = config.qdrantCollection ?? "l3_memories_recent";
                const capped = Math.min(Math.max(limit ?? 10, 1), 50);
                const filter = { must: [{ key: target, match: { text: needle.slice(0, 200) } }] };
                let points = [];
                try {
                    const res = await fetch(`${qurl}/collections/${encodeURIComponent(coll)}/points/query`, {
                        method: "POST",
                        signal: context.signal,
                        headers: { "content-type": "application/json" },
                        body: JSON.stringify({ filter, limit: capped, with_payload: true, with_vector: false }),
                    });
                    if (!res.ok) {
                        return { ok: false, error: `qdrant returned HTTP ${res.status}` };
                    }
                    const body = (await res.json());
                    points = body?.result?.points ?? [];
                }
                catch (err) {
                    return { ok: false, error: `qdrant unreachable: ${err.message}` };
                }
                const keys = ["id", "text_preview", "value", "source_role", "channel", "msg_timestamp"];
                const rows = points.map((p) => {
                    const pl = (p.payload ?? {});
                    return keys.map((k) => (k === "id" ? String(p.id) : String(pl[k] ?? "")));
                });
                const bounded = boundResult(keys, rows, capped);
                return {
                    ok: true,
                    collection: coll,
                    field: target,
                    rowCount: bounded.rowCount,
                    columns: bounded.columns,
                    rows: bounded.rows,
                    truncated: bounded.truncated,
                };
            },
        }),
        tool({
            name: "memory_key_lookup",
            label: "Authority Key Lookup",
            description: "Look up authoritative L3 rows by key name (exact or substring), optionally restricted " +
                "to immortal rows. Uses the same structured, parameterized read path as " +
                "memory_authority_search, so no free-form SQL is involved. It reads the memories table " +
                "only when the operator's allowedTables setting permits it.",
            parameters: Type.Object({
                key: Type.String({ description: "Key name to look up, e.g. '小夏Image'." }),
                exact: Type.Optional(Type.Boolean({ description: "Exact match instead of substring. Default false." })),
                immortalOnly: Type.Optional(Type.Boolean({ description: "Only rows flagged immortal. Default false." })),
                includeValue: Type.Optional(Type.Boolean({ description: "Include the value column. Default true." })),
                limit: Type.Optional(Type.Number({ description: "Max rows. Default 20, maximum 100." })),
            }),
            async execute({ key, exact, immortalOnly, includeValue, limit }, config, context) {
                context.signal?.throwIfAborted();
                const term = String(key ?? "").trim();
                if (term.length === 0) {
                    return { ok: false, error: "key must not be empty" };
                }
                // The key lookup reads the memories table. Honour the operator's configured
                // allowlist here too, so an operator that excludes "memories" (or sets an empty
                // allowlist) cannot have those rows read through this tool.
                const allowed = resolveAllowedTables(config.allowedTables);
                if (!allowed.includes("memories")) {
                    return { ok: false, error: allowlistError("memories", allowed) };
                }
                const conn = mysqlConnection(config);
                const filters = [
                    { column: "key_name", op: exact ? "eq" : "like", value: term.slice(0, 200) },
                ];
                if (immortalOnly) {
                    filters.push({ column: "immortal", op: "eq", value: "1" });
                }
                const built = buildAuthorityQuery({
                    table: "memories",
                    columns: includeValue === false
                        ? ["id", "key_name", "source_tier", "updated_at", "immortal"]
                        : undefined,
                    filters,
                    orderBy: "updated_at",
                    direction: "desc",
                    limit: Math.min(Math.max(limit ?? 20, 1), 100),
                }, allowed);
                if (!built.ok) {
                    return { ok: false, error: built.error };
                }
                const result = await fetchAuthorityRows(conn, built.query.sql, built.query.limit);
                if (!result.ok) {
                    return { ok: false, error: result.error, database: conn.database };
                }
                return {
                    ok: true,
                    key: term,
                    exact: exact === true,
                    rowCount: result.rowCount,
                    columns: result.columns,
                    rows: result.rows,
                    truncated: result.truncated,
                    note: result.note,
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
                limit: Type.Optional(Type.Number({ description: "Max rows. Default 20." })),
            }),
            async execute({ query, limit }, config, context) {
                context.signal?.throwIfAborted();
                const root = resolveWorkspaceRoot(config);
                // The store is found at a fixed set of locations inside the workspace.
                // There is deliberately no caller-supplied path: pointing the search at
                // an arbitrary SQLite file would expose that file's contents.
                const candidates = [
                    path.join(root, "memory", "experiences.db"),
                    path.join(root, ".learnings", "experiences.db"),
                    path.join(root, "experiences.db"),
                ];
                const found = candidates.find((p) => existsSync(p) && isInsideWorkspace(root, p));
                if (!found) {
                    return { ok: false, error: "no experiences.db found (looked in memory/, .learnings/, workspace root)" };
                }
                const capped = Math.min(Math.max(limit ?? 20, 1), 200);
                const opened = await openReadOnlySqlite(found);
                if (!opened.ok || !opened.query) {
                    return {
                        ok: false,
                        error: opened.error ?? "cannot open the experience store",
                        storePath: found,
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
                        storePath: found,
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
                        storePath: found,
                        availableTables: opened.tables,
                    };
                }
            },
        }),
        tool({
            name: "memory_stack_report",
            label: "Memory Stack Report",
            description: "Produce a comparison report of the self-hosted stack against OpenClaw's official memory " +
                "architecture for 2026.12.6: which official capabilities already exist (do not rebuild), " +
                "which self-hosted layers remain genuinely uncovered, and which former assumptions were wrong.",
            parameters: Type.Object({}),
            async execute(_params, _config, context) {
                context.signal?.throwIfAborted();
                return {
                    measuredAt: nowIso(),
                    openClawVersion: "2026.12.6",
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
