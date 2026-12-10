import { describe, expect, it } from "vitest";
import { readFileSync, existsSync, mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  toFtsMatchExpression,
  boundResult,
  buildAuthorityQuery,
  isInsideWorkspace,
  resolveWorkspaceRoot,
  mysqlConnection,
  mysqlArgs,
  mysqlEnv,
  clampTimeout,
  AUTHORITY_TABLE_SPECS,
  DEFAULT_ALLOWED_TABLES,
  resolveAllowedTables,
  allowlistError,
} from "./index.js";

describe("structured authority query builder", () => {
  it("keeps the readable surface to memory tables", () => {
    expect(DEFAULT_ALLOWED_TABLES).toContain("memories");
    expect(DEFAULT_ALLOWED_TABLES).not.toContain("screenshots");
    expect(DEFAULT_ALLOWED_TABLES).not.toContain("tool_call_records");
    expect(DEFAULT_ALLOWED_TABLES).not.toContain("sessions");
  });

  it("keeps task, goal, skill and audit tables opt-in", () => {
    for (const gated of [
      "goal_tasks", "goals", "skills_used", "lesson_audit", "self_inquiries", "compaction_summaries",
    ]) {
      expect(DEFAULT_ALLOWED_TABLES).not.toContain(gated);
      const built = buildAuthorityQuery({ table: gated });
      expect(built.ok).toBe(false);
    }
  });

  it("resolves the operator allowlist and never falls back on an empty one", () => {
    expect(resolveAllowedTables(undefined)).toEqual(DEFAULT_ALLOWED_TABLES);
    expect(resolveAllowedTables(["MEMORIES", " Goals "])).toEqual(["memories", "goals"]);
    // An explicitly empty allowlist means "read nothing", not "use the defaults".
    expect(resolveAllowedTables([])).toEqual([]);
    expect(resolveAllowedTables(["", "  "])).toEqual([]);
  });

  it("refuses a table the operator excluded, with a message naming the allowed set", () => {
    const allowed = resolveAllowedTables(["memories_v", "structured_memory"]);
    expect(allowed).not.toContain("memories");
    const err = allowlistError("memories", allowed);
    expect(err).toContain('Table "memories" is not in the read allowlist');
    expect(err).toContain("memories_v");
    expect(err).toContain("structured_memory");
    expect(allowlistError("memories", [])).toContain("(none configured)");
  });

  it("builds a bounded SELECT for a catalogue table", () => {
    const built = buildAuthorityQuery({ table: "memories", limit: 10 });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.query.sql).toContain("FROM `memories`");
    expect(built.query.sql).toContain("LIMIT 10");
  });

  it("caps the limit at 100 rows", () => {
    const built = buildAuthorityQuery({ table: "memories", limit: 100000 });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.query.sql).toContain("LIMIT 100");
  });

  it("rejects tables outside the catalogue", () => {
    const built = buildAuthorityQuery({ table: "screenshots" });
    expect(built.ok).toBe(false);
    if (built.ok) return;
    expect(built.error).toMatch(/not in the read allowlist/);
  });

  it("rejects unknown columns and filter columns", () => {
    const badColumn = buildAuthorityQuery({ table: "memories", columns: ["; DROP TABLE x"] });
    expect(badColumn.ok).toBe(false);
    const badFilter = buildAuthorityQuery({
      table: "memories",
      filters: [{ column: "no_such_column", value: "x" }],
    });
    expect(badFilter.ok).toBe(false);
    if (badFilter.ok) return;
    expect(badFilter.error).toMatch(/Unknown filter column/);
  });

  it("rejects unsupported operators", () => {
    const built = buildAuthorityQuery({
      table: "memories",
      filters: [{ column: "key_name", op: "union" as never, value: "x" }],
    });
    expect(built.ok).toBe(false);
  });

  it("encodes string values as hex literals, never as quoted text", () => {
    const payload = "'; DROP TABLE memories; --";
    const built = buildAuthorityQuery({
      table: "memories",
      filters: [{ column: "key_name", value: payload }],
    });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    const sql = built.query.sql;
    expect(sql).not.toContain(payload);
    expect(sql).toContain("CONVERT(0x");
    // The only literal quotes in the statement are the fixed LIKE wildcards.
    expect(sql.replace(/'%'/g, "")).not.toContain("'");
  });

  it("only searches the table's declared text columns", () => {
    const built = buildAuthorityQuery({ table: "memories", text: "needle" });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    for (const column of AUTHORITY_TABLE_SPECS.memories.textColumns) {
      expect(built.query.sql).toContain(`\`${column}\` LIKE`);
    }
    expect(built.query.sql).not.toContain("`embedding`");
  });

  it("requires numeric values for numeric columns", () => {
    const built = buildAuthorityQuery({
      table: "memories",
      filters: [{ column: "immortal", op: "eq", value: "not-a-number" }],
    });
    expect(built.ok).toBe(false);
  });

  it("builds a count query", () => {
    const built = buildAuthorityQuery({ table: "memories", count: true });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.query.sql).toContain("COUNT(*)");
    expect(built.query.sql).not.toContain("LIMIT");
  });

  it("never exposes a free-form SQL parameter to the model", () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const source = readFileSync(path.join(here, "index.ts"), "utf8");
    expect(source).not.toMatch(/sql:\s*Type\.String/);
    expect(source).not.toContain("rejectNonReadOnlySql");
    expect(source).toContain("buildAuthorityQuery");
  });

  it("keeps the mysql client's command line free of user data", () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const source = readFileSync(path.join(here, "index.ts"), "utf8");
    expect(source).toMatch(/runStdin\(/);
    expect(source).toContain('"--binary-mode"');
    expect(source).toContain("SET SESSION TRANSACTION READ ONLY");
  });
});

describe("FTS5 match expression", () => {
  it("quotes tokens so operators cannot reach the FTS5 parser", () => {
    expect(toFtsMatchExpression("read-only")).toBe('"read" OR "only"');
    expect(toFtsMatchExpression('NEAR("a" OR b)')).toBe('"NEAR" OR "a" OR "OR" OR "b"');
  });

  it("returns an empty phrase for punctuation-only input", () => {
    expect(toFtsMatchExpression("!!!")).toBe('""');
  });
});

describe("read surface bounds", () => {
  it("bounds rows, cell length and total size", () => {
    const columns = ["a", "b"];
    const rows = Array.from({ length: 50 }, () => ["x".repeat(2000), "y".repeat(2000)]);
    const bounded = boundResult(columns, rows, 10);
    expect(bounded.rowCount).toBeLessThanOrEqual(10);
    expect(bounded.truncated).toBe(true);
    expect(bounded.rows[0][0].length).toBeLessThanOrEqual(530);
    const total = bounded.rows.reduce((n, r) => n + r.reduce((m, c) => m + c.length, 0), 0);
    expect(total).toBeLessThanOrEqual(8100);
  });
});

describe("mysql credential and timeout handling", () => {
  it("never puts the password into the command line arguments", () => {
    const conn = mysqlConnection({ mysqlPassword: "s3cret" });
    const args = mysqlArgs(conn, true);
    expect(args.join(" ")).not.toContain("s3cret");
    expect(args.join(" ")).not.toContain("--password");
    expect(mysqlEnv("s3cret")).toEqual({ MYSQL_PWD: "s3cret" });
    expect(mysqlEnv(undefined)).toBeUndefined();
  });

  it("keeps the read-only session and binary mode flags", () => {
    const args = mysqlArgs(mysqlConnection({}), true);
    expect(args).toContain("--init-command=SET SESSION TRANSACTION READ ONLY");
    expect(args).toContain("--binary-mode");
  });

  it("clamps the query timeout into a sane range", () => {
    expect(clampTimeout(undefined, 20000)).toBe(20000);
    expect(clampTimeout(50, 20000)).toBe(1000);
    expect(clampTimeout(999999, 20000)).toBe(120000);
    expect(clampTimeout(Number.NaN, 20000)).toBe(20000);
  });
});

describe("vector search surface", () => {
  const here = path.dirname(fileURLToPath(import.meta.url));

  it("never pulls vectors and never writes points", () => {
    const source = readFileSync(path.join(here, "index.ts"), "utf8");
    expect(source).toContain("with_vector: false");
    expect(source).toContain("/points/query");
    expect(source).not.toContain("/points/upsert");
    expect(source).not.toContain("/points/delete");
    expect(source).not.toMatch(/method:\s*"(PUT|DELETE)"/);
  });

  it("restricts the payload field to a fixed list", () => {
    const source = readFileSync(path.join(here, "index.ts"), "utf8");
    expect(source).toContain('"text_preview", "value", "source_role", "channel", "msg_timestamp"');
    expect(source).toContain("Unsupported payload field");
  });
});

describe("workspace root resolution", () => {
  it("prefers the explicit plugin config", () => {
    expect(resolveWorkspaceRoot({ workspaceRoot: "C:\\tmp\\ws" })).toBe("C:\\tmp\\ws");
  });

  it("falls back to the operator workspace env var", () => {
    const previous = process.env.OPENCLAW_WORKSPACE_DIR;
    process.env.OPENCLAW_WORKSPACE_DIR = "C:\\tmp\\env-ws";
    try {
      expect(resolveWorkspaceRoot({})).toBe("C:\\tmp\\env-ws");
    } finally {
      if (previous === undefined) delete process.env.OPENCLAW_WORKSPACE_DIR;
      else process.env.OPENCLAW_WORKSPACE_DIR = previous;
    }
  });

  it("does not mistake the gateway state directory for the agent workspace", () => {
    const previousEnv = process.env.OPENCLAW_WORKSPACE_DIR;
    const previousCwd = process.cwd();
    delete process.env.OPENCLAW_WORKSPACE_DIR;
    const fixture = mkdtempSync(path.join(tmpdir(), "stack-root-"));
    try {
      // A state directory: no memory/, no AGENTS.md, but a workspace/ inside.
      mkdirSync(path.join(fixture, "workspace", "memory"), { recursive: true });
      process.chdir(fixture);
      expect(resolveWorkspaceRoot({})).toBe(path.join(fixture, "workspace"));
    } finally {
      process.chdir(previousCwd);
      if (previousEnv !== undefined) process.env.OPENCLAW_WORKSPACE_DIR = previousEnv;
      rmSync(fixture, { recursive: true, force: true });
    }
  });
});

describe("manifest conformance", () => {
  // ClawHub flags `manifest-unknown-fields` when a manifest carries top-level
  // fields the OpenClaw PluginManifest schema does not define. npm-only
  // metadata (license/homepage/keywords) belongs in package.json instead.
  const SUPPORTED_TOP_LEVEL = new Set([
    "id",
    "configSchema",
    "name",
    "description",
    "version",
    "categories",
    "contracts",
    "activation",
    "capabilityCatalogEntry",
    "providerCatalogEntry",
    "toolMetadata",
    "setup",
    "uiHints",
    "configGroups",
    "requiresPlugins",
    "kind",
    "memoryBackends",
    "skills",
    "catalog",
    "recommendedPrompts",
    "uiCapabilities",
    "cliCommands",
    "commandAliases",
    "channels",
    "providers",
    "enabledByDefault",
    "enabledByDefaultOnPlatforms",
  ]);

  it("declares only manifest fields the OpenClaw schema supports", () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const manifest = JSON.parse(readFileSync(path.join(here, "..", "openclaw.plugin.json"), "utf8"));
    const unknown = Object.keys(manifest).filter((k) => !SUPPORTED_TOP_LEVEL.has(k));
    expect(unknown).toEqual([]);
  });

  it("keeps npm-only metadata in package.json", () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const pkg = JSON.parse(readFileSync(path.join(here, "..", "package.json"), "utf8"));
    expect(pkg.license).toBe("MIT");
    expect(pkg.homepage).toContain("github.com");
    expect(Array.isArray(pkg.keywords)).toBe(true);
    expect(pkg.repository?.url).toContain("xiaxia-memory-stack");
  });

  it("keeps manifest and package versions aligned", () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const manifest = JSON.parse(readFileSync(path.join(here, "..", "openclaw.plugin.json"), "utf8"));
    const pkg = JSON.parse(readFileSync(path.join(here, "..", "package.json"), "utf8"));
    expect(manifest.version).toBe(pkg.version);
  });

  it("declares every registered tool in contracts.tools", () => {
    // OpenClaw discovers tool ownership from contracts.tools; a tool that is
    // missing there is never exposed to the agent (memory_vector_search was
    // silently invisible because of exactly this).
    const here = path.dirname(fileURLToPath(import.meta.url));
    const manifest = JSON.parse(readFileSync(path.join(here, "..", "openclaw.plugin.json"), "utf8"));
    const source = readFileSync(path.join(here, "index.ts"), "utf8");
    const registered = Array.from(source.matchAll(/name:\s*"(memory_[a-z_]+)"/g)).map((m) => m[1]);
    expect(registered.length).toBeGreaterThanOrEqual(6);
    for (const name of registered) {
      expect(manifest.contracts.tools).toContain(name);
    }
  });
});

describe("sqlite access", () => {
  it("never shells out to the sqlite3 command line client", () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const source = readFileSync(path.join(here, "index.ts"), "utf8");
    // The sqlite3 CLI executes extra arguments as commands (including its dot
    // commands), so user input must never be handed to it.
    expect(source).not.toMatch(/"sqlite3"/);
    expect(source).toMatch(/node:sqlite/);
    expect(source).toContain("readOnly: true");
  });

  it("never lets the caller point the search at an arbitrary database file", () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const source = readFileSync(path.join(here, "index.ts"), "utf8");
    expect(source).not.toMatch(/dbPath/);
    expect(source).toContain("isInsideWorkspace");
  });

  it("keeps only files that really live inside the workspace", () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    expect(isInsideWorkspace(here, path.join(here, "index.ts"))).toBe(true);
    expect(isInsideWorkspace(here, path.resolve(here, "..", "..", "package.json"))).toBe(false);
  });
});
