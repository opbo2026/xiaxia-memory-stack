/**
 * Structured, parameterized access to the L3 MySQL authority store.
 *
 * Earlier versions of this plugin accepted a free-form SQL string from the
 * model. Even behind a keyword blacklist that is a wide attack surface: the
 * caller controls identifiers, joins, subqueries and the whole statement
 * shape, so any gap in the gate turns into a database access-control bypass.
 *
 * This module removes the free-form surface entirely. The caller picks a
 * table from a fixed catalogue, picks columns from that table's fixed column
 * list, and expresses conditions as a small set of typed filters. Identifiers
 * therefore can only ever come from the catalogue below, and values are
 * encoded as hex literals (no quoting, no escaping, no injection).
 */
export type AuthorityOp = "eq" | "ne" | "gt" | "gte" | "lt" | "lte" | "like";
export interface AuthorityFilter {
    /** Column to filter on. Must exist in the table's column list. */
    column?: string;
    /** Comparison operator. Defaults to "eq". */
    op?: AuthorityOp;
    /** Value to compare against. Strings are encoded as hex literals. */
    value: string;
}
export interface AuthorityTableSpec {
    /** Every column the caller may select, order by or filter on. */
    columns: string[];
    /** Columns returned when the caller does not ask for specific ones. */
    defaultColumns: string[];
    /** Columns searched by the free-text `text` filter. */
    textColumns: string[];
    /** Column used for ordering when the caller does not choose one. */
    defaultOrder: string;
}
export declare const AUTHORITY_TABLE_SPECS: Record<string, AuthorityTableSpec>;
/**
 * Memory-record tables the authority search may read by default.
 *
 * The catalogue above also holds task, goal, skill, audit and compaction tables.
 * Those are outside the plugin's stated purpose (a memory stack), so they stay
 * out of the default allowlist and an operator has to name them explicitly via
 * the `allowedTables` config option before a query can reach them.
 */
export declare const DEFAULT_ALLOWED_TABLES: string[];
/** Every catalogue table, for callers that want the full list. */
export declare const ALL_CATALOGUE_TABLES: string[];
/**
 * Resolve the operator's configured read allowlist.
 *
 * Every read path in this plugin goes through here, so a tool can never read a table the
 * operator excluded. An explicitly configured list wins, including an empty one — an empty
 * list means "read nothing", not "fall back to the defaults".
 */
export declare function resolveAllowedTables(configured?: string[]): string[];
/** Message used when a read is refused because the table is not allowlisted. */
export declare function allowlistError(table: string, allowed: string[]): string;
/**
 * Encodes a value as a SQL literal that needs no quoting and no escaping.
 *
 * Strings become a hex literal converted to utf8mb4, so a value can contain
 * quotes, semicolons or backslashes without ever changing the statement's
 * shape. Numbers and booleans become plain numeric literals.
 */
export declare function encodeValue(value: string | number | boolean): string;
export interface AuthorityQueryInput {
    table?: string;
    columns?: string[];
    filters?: AuthorityFilter[];
    text?: string;
    orderBy?: string;
    direction?: "asc" | "desc";
    limit?: number;
    count?: boolean;
}
export interface BuiltAuthorityQuery {
    sql: string;
    table: string;
    columns: string[];
    limit: number;
}
/**
 * Builds the single read-only SELECT for an authority query.
 *
 * Every identifier in the result comes from the catalogue above; every value
 * is encoded as a hex literal. There is no path from the caller's input to
 * arbitrary SQL.
 */
export declare function buildAuthorityQuery(input: AuthorityQueryInput, allowedTables?: string[]): {
    ok: true;
    query: BuiltAuthorityQuery;
} | {
    ok: false;
    error: string;
};
