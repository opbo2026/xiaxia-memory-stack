import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import entry, { rejectNonReadOnlySql, stripSqlComments } from "./index.js";
import { getToolPluginMetadata } from "openclaw/plugin-sdk/tool-plugin";

describe("xiaxia-memory-stack", () => {
  it("declares the four memory-layer tools", () => {
    expect(getToolPluginMetadata(entry)?.tools.map((tool) => tool.name)).toEqual([
      "memory_layers",
      "memory_authority_search",
      "memory_experience_search",
      "memory_stack_report",
    ]);
  });

  it("exposes no tool that mutates the authority store", () => {
    const names = getToolPluginMetadata(entry)?.tools.map((tool) => tool.name) ?? [];
    for (const name of names) {
      expect(name).not.toMatch(/write|update|delete|insert|upsert|forget|purge/i);
    }
  });

  it("keeps the manifest in sync with the implemented tools", () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const manifest = JSON.parse(
      readFileSync(path.join(here, "..", "openclaw.plugin.json"), "utf8"),
    ) as { contracts?: { tools?: string[] }; configSchema?: { properties?: Record<string, unknown> } };
    const implemented = getToolPluginMetadata(entry)?.tools.map((tool) => tool.name) ?? [];
    expect(manifest.contracts?.tools).toEqual(implemented);
    expect(Object.keys(manifest.configSchema?.properties ?? {}).length).toBeGreaterThan(0);
  });

  it("rejects stacked statements that smuggle a write past a prefix check", () => {
    expect(rejectNonReadOnlySql("SELECT 1; DROP TABLE ai_memory.memories")).toMatch(/Multiple statements/i);
    expect(rejectNonReadOnlySql("SELECT 1;SELECT 2")).toMatch(/Multiple statements/i);
  });

  it("rejects comment-hidden write keywords", () => {
    expect(rejectNonReadOnlySql("SELECT 1 /*!50000 UNION */")).toBeTruthy();
    expect(rejectNonReadOnlySql("SELECT 1 -- \n; DROP TABLE memories")).toBeTruthy();
    expect(rejectNonReadOnlySql("WITH x AS (SELECT 1) DELETE FROM memories")).toBeTruthy();
  });

  it("rejects write-capable clauses inside an otherwise read-only statement", () => {
    expect(rejectNonReadOnlySql("SELECT * FROM memories INTO OUTFILE '/tmp/x'")).toBeTruthy();
    expect(rejectNonReadOnlySql("SELECT * FROM memories FOR UPDATE")).toBeTruthy();
    expect(rejectNonReadOnlySql("SELECT LOAD_FILE('/etc/passwd')")).toBeTruthy();
  });

  it("still accepts plain read-only SELECTs", () => {
    expect(rejectNonReadOnlySql("SELECT id, value FROM memories LIMIT 10")).toBeNull();
    expect(rejectNonReadOnlySql("  select 1;  ")).toBeNull();
    expect(rejectNonReadOnlySql("WITH t AS (SELECT 1 AS n) SELECT n FROM t")).toBeNull();
  });

  it("strips comments before the statement is used", () => {
    expect(stripSqlComments("SELECT 1 /* comment */")).toBe("SELECT 1  ");
  });

  it("never puts user SQL into the mysql client's command line", () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const source = readFileSync(path.join(here, "index.ts"), "utf8");
    // The statement must travel over stdin (runStdin), never as an argv entry.
    expect(source).not.toMatch(/"-e",\s*(withLimit|trimmed|sql)/);
    expect(source).toMatch(/runStdin\(/);
    // The mysql client must run with backslash commands disabled.
    expect(source).toContain('"--binary-mode"');
    // And the session must be opened read-only as an independent backstop.
    expect(source).toContain("SET SESSION TRANSACTION READ ONLY");
  });

});
