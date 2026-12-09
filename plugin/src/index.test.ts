import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { rejectNonReadOnlySql, stripSqlComments, toFtsMatchExpression, referencedTables, applyRowLimit, boundResult, DEFAULT_ALLOWED_TABLES } from "./index.js";

describe("read-only SQL gate", () => {
  it("allows plain SELECT and WITH statements", () => {
    expect(rejectNonReadOnlySql("SELECT id, key_name FROM memories")).toBeNull();
    expect(rejectNonReadOnlySql("WITH t AS (SELECT 1) SELECT * FROM t")).toBeNull();
  });

  it("rejects stacked statements", () => {
    expect(rejectNonReadOnlySql("SELECT 1; DROP TABLE memories")).toMatch(/Stacked statements/);
  });

  it("rejects MySQL version-condition comments", () => {
    expect(rejectNonReadOnlySql("SELECT 1 /*!40100 ; DROP TABLE t */")).toMatch(/version-condition/);
  });

  it("rejects write-capable keywords", () => {
    expect(rejectNonReadOnlySql("SELECT * FROM t FOR UPDATE")).toMatch(/for update/);
    expect(rejectNonReadOnlySql("SELECT * INTO OUTFILE '/tmp/x' FROM t")).toMatch(/outfile|into/);
    expect(rejectNonReadOnlySql("DELETE FROM memories")).toMatch(/SELECT \/ WITH/);
  });

  it("strips comments before the statement is used", () => {
    expect(stripSqlComments("SELECT 1 /* comment */")).toBe("SELECT 1  ");
  });

  it("never puts user SQL into the mysql client's command line", () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const source = readFileSync(path.join(here, "index.ts"), "utf8");
    expect(source).not.toMatch(/"-e",\s*(withLimit|trimmed|sql)/);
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
  it("lists the tables a statement reads", () => {
    expect(referencedTables("SELECT * FROM memories JOIN structured_memory ON 1=1")).toEqual([
      "memories",
      "structured_memory",
    ]);
    expect(referencedTables("SELECT * FROM `memories`")).toEqual(["memories"]);
  });

  it("keeps the read allowlist to memory tables", () => {
    expect(DEFAULT_ALLOWED_TABLES).toContain("memories");
    expect(DEFAULT_ALLOWED_TABLES).not.toContain("screenshots");
    expect(DEFAULT_ALLOWED_TABLES).not.toContain("tool_call_records");
    expect(DEFAULT_ALLOWED_TABLES).not.toContain("sessions");
  });

  it("rewrites any user LIMIT to the capped value", () => {
    expect(applyRowLimit("SELECT * FROM memories LIMIT 100000", 50)).toContain("LIMIT 50");
    expect(applyRowLimit("SELECT * FROM memories", 50)).toContain("LIMIT 50");
    expect(applyRowLimit("SELECT * FROM memories LIMIT 3", 50)).toContain("LIMIT 3");
  });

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
});
