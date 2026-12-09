export declare function stripSqlComments(sql: string): string;
export declare function rejectNonReadOnlySql(sql: string): string | null;
/**
 * Turns a free-text search string into a safe FTS5 MATCH expression.
 *
 * The value is still bound as a *parameter* (never concatenated into SQL),
 * but FTS5 parses its argument as a query expression, so operator characters
 * are quoted away to keep the expression a plain phrase search.
 */
export declare function toFtsMatchExpression(query: string): string;
declare const _default: import("openclaw/plugin-sdk/tool-plugin").DefinedToolPluginEntry;
export default _default;
