export declare function stripSqlComments(sql: string): string;
/**
 * Returns null when the statement is a single read-only SELECT/WITH, otherwise
 * a human-readable reason it was rejected.
 */
export declare function rejectNonReadOnlySql(sql: string): string | null;
declare const _default: import("openclaw/plugin-sdk/tool-plugin").DefinedToolPluginEntry;
export default _default;
