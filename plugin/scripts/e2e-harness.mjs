// End-to-end harness: loads the built plugin the same way OpenClaw does
// (defineToolPlugin -> register() -> registerTool) and executes every tool
// against the live host stack, including failure/edge paths.
//
// Usage: node scripts/e2e-harness.mjs
import plugin from "../dist/index.js";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const workspace = path.resolve(here, "..", "..", "..", "..");

const registered = [];
const BASE_CONFIG = {
  workspaceRoot: workspace,
  mysqlBin: "C:/Program Files/MySQL/MySQL Server 9.7/bin/mysql.exe",
  mysqlHost: "127.0.0.1",
  mysqlPort: "3306",
  mysqlUser: "root",
  mysqlDatabase: "ai_memory",
  qdrantUrl: "http://127.0.0.1:6333",
  qdrantCollection: "l3_memories_recent",
};
plugin.register({
  pluginConfig: BASE_CONFIG,
  registerTool: (t) => registered.push(t),
});

// A second registration with a different allowedTables setting, so the allowlist
// guard can be exercised against a real tool instance.
const altRegistered = [];
plugin.register({
  pluginConfig: { ...BASE_CONFIG, allowedTables: ["memories_v", "structured_memory"] },
  registerTool: (t) => altRegistered.push(t),
});

const altTools = Object.fromEntries(altRegistered.map((t) => [t.name, t]));

const tools = Object.fromEntries(registered.map((t) => [t.name, t]));
console.log("registered tools:", registered.map((t) => t.name).join(", "));

async function call(name, params) {
  const t = tools[name];
  if (!t) throw new Error(`tool not registered: ${name}`);
  // AgentTool signature: execute(toolCallId, params, signal, onUpdate).
  // The SDK wrapper turns this into the plugin's execute(params, config, context).
  const res = await t.execute("call-1", params ?? {}, new AbortController().signal, () => {});
  // SDK wraps the tool result: { content: [{type:"text",text}], details?: {...} }
  if (res && typeof res === "object" && res.details !== undefined) return res.details;
  if (res && typeof res === "object" && Array.isArray(res.content) && res.content[0]?.text) {
    try {
      return JSON.parse(res.content[0].text);
    } catch {
      return res.content[0].text;
    }
  }
  return typeof res === "string" ? res : JSON.parse(JSON.stringify(res));
}

async function callAlt(name, params) {
  const t = altTools[name];
  if (!t) throw new Error(`tool not registered (alt): ${name}`);
  const res = await t.execute("call-1", params ?? {}, new AbortController().signal, () => {});
  if (res && typeof res === "object" && res.details !== undefined) return res.details;
  if (res && typeof res === "object" && Array.isArray(res.content) && res.content[0]?.text) {
    try {
      return JSON.parse(res.content[0].text);
    } catch {
      return res.content[0].text;
    }
  }
  return typeof res === "string" ? res : JSON.parse(JSON.stringify(res));
}

function show(label, text, max = 700) {
  console.log(`\n### ${label}\n${text.slice(0, max)}${text.length > max ? " …[truncated]" : ""}`);
}

const checks = [];
function check(label, ok, detail = "") {
  checks.push({ label, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} | ${label}${detail ? " | " + detail.slice(0, 200) : ""}`);
}

// 1. memory_layers: all four layers should be probed.
const layersObj = await call("memory_layers", {});
const layersText = JSON.stringify(layersObj);
show("memory_layers", layersText);
const layers = layersObj?.layers ?? [];
check(
  "memory_layers returns 4 layers",
  layers.length === 4,
  layers.map((l) => `${l.layer}:${l.available}`).join(","),
);
check(
  "L3 MySQL authority store reachable",
  layers.find((l) => l.layer === "L3")?.available === true,
  layers.find((l) => l.layer === "L3")?.detail,
);
check(
  "L2 experience store found",
  layers.find((l) => l.layer === "L2")?.available === true,
  layers.find((l) => l.layer === "L2")?.detail,
);

// 2. memory_authority_search: normal read.
const auth = await call("memory_authority_search", { table: "memories", text: "小夏", limit: 3 });
show("memory_authority_search(text=小夏)", JSON.stringify(auth));
check("authority search returns rows", Array.isArray(auth?.rows) && auth.rows.length > 0, `rowCount=${auth?.rowCount}`);
check("authority search respects limit", (auth?.rows?.length ?? 0) <= 3);

// 3. authority count path
const countObj = await call("memory_authority_search", { table: "memories", count: true });
show("memory_authority_search(count)", JSON.stringify(countObj), 300);
check("authority count path returns a count", Number(countObj?.rows?.[0]?.[0]) > 0, `count=${countObj?.rows?.[0]?.[0]}`);

// 4. injection payload must be inert.
const injectObj = await call("memory_authority_search", {
  table: "memories",
  filters: [{ column: "key_name", op: "eq", value: "'; DROP TABLE memories; --" }],
  limit: 2,
});
show("authority injection payload", JSON.stringify(injectObj), 400);
check("injection payload returns no rows", injectObj?.rowCount === 0, `rowCount=${injectObj?.rowCount}`);

// 5. table outside the allowlist must be rejected.
const deniedObj = await call("memory_authority_search", { table: "screenshots" });
show("authority denied table", JSON.stringify(deniedObj), 300);
check("non-allowlisted table rejected", deniedObj?.ok === false, String(deniedObj?.error).slice(0, 120));

// 5b. catalogue tables outside the default memory-record allowlist must be refused
// (task / goal / skill / audit tables are opt-in via the allowedTables setting).
for (const gated of ["goal_tasks", "goals", "skills_used", "lesson_audit", "self_inquiries", "compaction_summaries"]) {
  const gatedObj = await call("memory_authority_search", { table: gated, limit: 1 });
  check(`default-allowlist refuses ${gated}`, gatedObj?.ok === false, String(gatedObj?.error).slice(0, 90));
}

// 5c. memory_key_lookup reads the memories table, so it must honour the operator's
// allowlist too: excluding "memories" must refuse the read.
const keyNoMemories = await callAlt("memory_key_lookup", { key: "小夏Image", exact: true });
check("key_lookup refuses when memories excluded from allowlist", keyNoMemories?.ok === false, String(keyNoMemories?.error).slice(0, 120));
const keyAllowed = await call("memory_key_lookup", { key: "小夏Image", exact: true });
check("key_lookup works when memories allowed by default", keyAllowed?.ok === true, `rowCount=${keyAllowed?.rowCount}`);

// 6. limit clamp.
const clampObj = await call("memory_authority_search", { table: "memories", limit: 100000 });
show("authority limit clamp", JSON.stringify(clampObj).slice(0, 200), 200);
check("limit clamped to <=100 rows", (clampObj?.rows?.length ?? 0) <= 100, `rows=${clampObj?.rows?.length}`);

// 7. L2 experience search.
const expObj = await call("memory_experience_search", { query: "lesson", limit: 5 });
show("memory_experience_search", JSON.stringify(expObj));
check("experience search returns rows", (expObj?.rows?.length ?? 0) > 0, `rowCount=${expObj?.rowCount}`);

// 8. stack report.
const repObj = await call("memory_stack_report", {});
const repText = JSON.stringify(repObj);
show("memory_stack_report", repText, 400);
check("stack report includes official Do-Not-Rebuild list", repText.includes("doNotRebuild") || repText.includes("dreaming"));

// 9. L4 Qdrant probe.
const l4 = layers.find((l) => l.layer === "L4");
check("L4 layer probed", Boolean(l4), l4?.detail);

// 10. memory_key_lookup: exact key lookup.
const keyObj = await call("memory_key_lookup", { key: "小夏Image", exact: true, limit: 5 });
show("memory_key_lookup(exact)", JSON.stringify(keyObj));
check("key lookup returns rows", (keyObj?.rows?.length ?? 0) > 0, `rowCount=${keyObj?.rowCount}`);
check("key lookup columns are bounded", (keyObj?.columns?.length ?? 0) <= 7, `cols=${keyObj?.columns?.length}`);

// 11. key lookup substring + immortal filter.
const keySub = await call("memory_key_lookup", { key: "小夏", limit: 5 });
show("memory_key_lookup(substring)", JSON.stringify(keySub), 400);
check("substring key lookup returns rows", (keySub?.rows?.length ?? 0) > 0, `rowCount=${keySub?.rowCount}`);

// 12. key lookup rejects an empty key.
const keyEmpty = await call("memory_key_lookup", { key: "   " });
check("empty key rejected", keyEmpty?.ok === false, String(keyEmpty?.error).slice(0, 120));

// 13. key lookup with an injection payload must be inert.
const keyInject = await call("memory_key_lookup", { key: "'; DROP TABLE memories; --", exact: true });
show("key lookup injection payload", JSON.stringify(keyInject), 300);
check("key lookup injection returns no rows", keyInject?.rowCount === 0, `rowCount=${keyInject?.rowCount}`);

// 14. L4 vector payload search.
const vecObj = await call("memory_vector_search", { text: "小夏", limit: 5 });
show("memory_vector_search", JSON.stringify(vecObj), 400);
check("vector search returns points", (vecObj?.rows?.length ?? 0) > 0, `rowCount=${vecObj?.rowCount}`);
check("vector search limit respected", (vecObj?.rows?.length ?? 0) <= 5);

// 15. vector search rejects an unsupported payload field.
const vecBad = await call("memory_vector_search", { text: "x", field: "vector" });
check("vector search rejects unknown field", vecBad?.ok === false, String(vecBad?.error).slice(0, 120));

// 16. vector search rejects an empty query.
const vecEmpty = await call("memory_vector_search", { text: "  " });
check("vector search rejects empty text", vecEmpty?.ok === false, String(vecEmpty?.error).slice(0, 120));

const failed = checks.filter((c) => !c.ok);
console.log(`\n=== ${checks.length - failed.length}/${checks.length} checks passed ===`);
if (failed.length) {
  console.log("FAILED:", failed.map((f) => f.label).join("; "));
  process.exitCode = 1;
}
