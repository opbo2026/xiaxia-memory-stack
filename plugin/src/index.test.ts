import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import entry from "./index.js";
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
});
