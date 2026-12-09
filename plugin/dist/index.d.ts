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
/**
 * Tables the L3 authority search may read.
 *
 * The store also holds session transcripts, screenshots and tool-call logs,
 * which are not memory records and would blow up the result set. Restricting
 * the readable surface keeps the tool narrow: a search over memory rows only.
 */
export declare const DEFAULT_ALLOWED_TABLES: string[];
/**
 * Extracts the table names a statement reads from (FROM / JOIN).
 */
export declare function referencedTables(sql: string): string[];
/**
 * Enforces a hard row limit and a hard output size on the L3 read path.
 *
 * A user supplied LIMIT can be far larger than intended, and single rows can
 * hold long text. Both are rewritten here so a read never turns into an
 * unbounded result set.
 */
export declare function applyRowLimit(sql: string, capped: number): string;
export declare const MAX_CELL_CHARS = 512;
export declare const MAX_OUTPUT_CHARS = 8000;
/**
 * Truncates a result set to bounded size: at most `capped` rows, each cell at
 * most MAX_CELL_CHARS characters, and at most MAX_OUTPUT_CHARS in total.
 */
export declare function boundResult(columns: string[], rows: string[][], capped: number): {
    columns: string[];
    rows: string[][];
    rowCount: number;
    truncated: boolean;
    truncatedCells: number;
};
declare const _default: import("openclaw/plugin-sdk/tool-plugin").DefinedToolPluginEntry;
export default _default;
