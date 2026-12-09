import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { rejectNonReadOnlySql, stripSqlComments, toFtsMatchExpression } from "./index.js";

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
