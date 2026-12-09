import { AUTHORITY_TABLE_SPECS, DEFAULT_ALLOWED_TABLES, buildAuthorityQuery, type AuthorityFilter } from "./authority.js";
export { AUTHORITY_TABLE_SPECS, DEFAULT_ALLOWED_TABLES, buildAuthorityQuery };
export type { AuthorityFilter };
/**
 * Turns a free-text search string into a safe FTS5 MATCH expression.
 *
 * The value is still bound as a *parameter* (never concatenated into SQL),
 * but FTS5 parses its argument as a query expression, so operator characters
 * are quoted away to keep the expression a plain phrase search.
 */
export declare function toFtsMatchExpression(query: string): string;
/** Hard caps on what a single read may return. */
export declare const MAX_CELL_CHARS = 512;
export declare const MAX_OUTPUT_CHARS = 8000;
/**
 * True when `target` really lives inside `root` (symlinks resolved).
 *
 * Used to keep the L2 experience store bound to the workspace: a file that
 * only looks like it belongs to the workspace (through a link) is rejected.
 */
export declare function isInsideWorkspace(root: string, target: string): boolean;
export declare function boundResult(columns: string[], rows: string[][], capped: number): {
    columns: string[];
    rows: string[][];
    rowCount: number;
    truncated: boolean;
    truncatedCells: number;
};
declare const _default: import("openclaw/plugin-sdk/tool-plugin").DefinedToolPluginEntry;
export default _default;
