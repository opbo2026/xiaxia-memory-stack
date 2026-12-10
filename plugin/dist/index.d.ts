import { AUTHORITY_TABLE_SPECS, DEFAULT_ALLOWED_TABLES, buildAuthorityQuery, resolveAllowedTables, allowlistError, type AuthorityFilter } from "./authority.js";
export { AUTHORITY_TABLE_SPECS, DEFAULT_ALLOWED_TABLES, buildAuthorityQuery, resolveAllowedTables, allowlistError, };
export type { AuthorityFilter };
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
export declare function resolveWorkspaceRoot(config: {
    workspaceRoot?: string;
}): string;
/**
 * Builds the environment for the MySQL client.
 *
 * The password is handed over through MYSQL_PWD so it never shows up in the
 * process command line (argv is world-readable on many systems).
 */
export declare function mysqlEnv(password?: string): Record<string, string> | undefined;
/** Clamps a configured timeout into a sane range. */
export declare function clampTimeout(ms: number | undefined, fallback: number): number;
/** Everything needed to reach the L3 MySQL authority store. */
export interface MysqlConnection {
    bin: string;
    host: string;
    port: string;
    user: string;
    password?: string;
    database: string;
    timeoutMs: number;
}
/** Resolves the MySQL connection settings from the plugin config. */
export declare function mysqlConnection(config: {
    mysqlBin?: string;
    mysqlHost?: string;
    mysqlPort?: string;
    mysqlUser?: string;
    mysqlPassword?: string;
    mysqlDatabase?: string;
    queryTimeoutMs?: number;
}): MysqlConnection;
/** Arguments handed to the mysql client. No user data ever reaches argv. */
export declare function mysqlArgs(conn: MysqlConnection, withDatabase: boolean): string[];
export interface AuthorityRows {
    ok: boolean;
    error?: string;
    columns: string[];
    rows: string[][];
    rowCount: number;
    truncated: boolean;
    note?: string;
}
/**
 * Runs a prepared read-only statement and returns bounded rows.
 *
 * The statement text travels over stdin, never through argv, and the session
 * is forced read-only by the client itself.
 */
export declare function fetchAuthorityRows(conn: MysqlConnection, sql: string, limit: number): Promise<AuthorityRows>;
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
