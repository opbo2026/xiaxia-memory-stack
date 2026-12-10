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

export const AUTHORITY_TABLE_SPECS: Record<string, AuthorityTableSpec> = {
  memories: {
    columns: [
      "id", "category", "source_role", "key_name", "value", "source_tier", "updated_at",
      "msg_timestamp", "checksum", "version", "message_id", "channel", "location",
      "people_with", "layer", "hebbian_weight", "significance_score", "lifespan_stage",
      "immortal", "chat_id", "session_id", "embedding_model", "embedding_at",
      "embedding_version", "emotion_score", "emotion_label", "emotion_at", "event_time",
      "time_precision", "time_keywords", "activity", "source_type",
    ],
    defaultColumns: ["id", "category", "key_name", "value", "source_tier", "updated_at", "immortal"],
    textColumns: ["key_name", "value", "category", "location", "people_with", "activity"],
    defaultOrder: "updated_at",
  },
  memories_v: {
    columns: [
      "id", "category", "source_role", "key_name", "value", "source_tier", "updated_at",
      "msg_dt", "msg_datetime", "msg_timestamp", "checksum", "version", "message_id",
      "channel", "layer", "hebbian_weight", "significance_score", "lifespan_stage",
      "immortal", "chat_id", "session_id",
    ],
    defaultColumns: ["id", "category", "key_name", "value", "source_tier", "updated_at"],
    textColumns: ["key_name", "value", "category"],
    defaultOrder: "updated_at",
  },
  structured_memory: {
    columns: [
      "id", "task_id", "category", "trigger_condition", "execute_steps", "params_template",
      "expect_output", "fail_solution", "status", "weight", "agent_state", "steps_completed",
      "current_step", "error_log", "task_type", "source_session", "created_at", "updated_at",
      "completed_at",
    ],
    defaultColumns: ["id", "task_id", "category", "trigger_condition", "status", "updated_at"],
    textColumns: ["task_id", "category", "trigger_condition", "execute_steps", "expect_output", "fail_solution"],
    defaultOrder: "updated_at",
  },
  self_thoughts: {
    columns: [
      "id", "thought_type", "content", "confidence", "source", "topic", "status",
      "trigger_count", "last_triggered", "created_at", "updated_at",
    ],
    defaultColumns: ["id", "thought_type", "content", "confidence", "source", "topic", "status", "updated_at"],
    textColumns: ["content", "topic", "source"],
    defaultOrder: "updated_at",
  },
  self_inquiries: {
    columns: [
      "id", "question", "source", "gap_score", "confidence_of_gap", "status", "created_at",
      "last_attempted_at", "answer_summary", "answer_source", "trigger_count", "dreamed",
      "updated_at",
    ],
    defaultColumns: ["id", "question", "source", "gap_score", "status", "answer_summary", "updated_at"],
    textColumns: ["question", "answer_summary", "source"],
    defaultOrder: "updated_at",
  },
  goal_tasks: {
    columns: [
      "id", "goal_id", "task_number", "action_description", "required_skill", "status",
      "scheduled_for", "executed_at", "result_summary", "feedback", "created_at",
    ],
    defaultColumns: ["id", "goal_id", "task_number", "action_description", "status", "scheduled_for"],
    textColumns: ["action_description", "result_summary", "feedback", "required_skill"],
    defaultOrder: "created_at",
  },
  goals: {
    columns: [
      "id", "title", "description", "source", "source_ref_id", "priority", "status",
      "progress", "created_at", "started_at", "completed_at", "parent_goal_id",
      "confidence_of_success", "updated_at",
    ],
    defaultColumns: ["id", "title", "status", "priority", "progress", "created_at", "updated_at"],
    textColumns: ["title", "description", "source"],
    defaultOrder: "updated_at",
  },
  skills_used: {
    columns: [
      "id", "session_id", "skill_name", "skill_index", "required_env_json", "block_chars",
      "category", "source_tier", "ingested_at",
    ],
    defaultColumns: ["id", "skill_name", "category", "source_tier", "ingested_at"],
    textColumns: ["skill_name", "category", "session_id"],
    defaultOrder: "ingested_at",
  },
  lesson_audit: {
    columns: [
      "id", "lesson_num", "lesson_name", "l1_agents", "l1_soul", "l1_identity", "l1_memory",
      "l2_sqlite", "l2_id", "l3_mysql", "l3_id", "l4_amm_pg", "l4_pg_id", "audit_status",
      "audited_at", "audited_by",
    ],
    defaultColumns: ["id", "lesson_num", "lesson_name", "audit_status", "audited_at"],
    textColumns: ["lesson_name", "lesson_num", "audit_status"],
    defaultOrder: "audited_at",
  },
  compaction_summaries: {
    columns: ["id", "session_key", "checkpoint_id", "summary_chars", "summary_hash", "summary_text", "created_at"],
    defaultColumns: ["id", "session_key", "checkpoint_id", "summary_chars", "created_at"],
    textColumns: ["summary_text", "session_key"],
    defaultOrder: "created_at",
  },
};

/**
 * Memory-record tables the authority search may read by default.
 *
 * The catalogue above also holds task, goal, skill, audit and compaction tables.
 * Those are outside the plugin's stated purpose (a memory stack), so they stay
 * out of the default allowlist and an operator has to name them explicitly via
 * the `allowedTables` config option before a query can reach them.
 */
export const DEFAULT_ALLOWED_TABLES = [
  "memories",
  "memories_v",
  "structured_memory",
  "self_thoughts",
];

/** Every catalogue table, for callers that want the full list. */
export const ALL_CATALOGUE_TABLES = Object.keys(AUTHORITY_TABLE_SPECS);

/**
 * Resolve the operator's configured read allowlist.
 *
 * Every read path in this plugin goes through here, so a tool can never read a table the
 * operator excluded. An explicitly configured list wins, including an empty one — an empty
 * list means "read nothing", not "fall back to the defaults".
 */
export function resolveAllowedTables(configured?: string[]): string[] {
  const source = configured ?? DEFAULT_ALLOWED_TABLES;
  return source.map((t) => String(t).trim().toLowerCase()).filter((t) => t.length > 0);
}

/** Message used when a read is refused because the table is not allowlisted. */
export function allowlistError(table: string, allowed: string[]): string {
  return (
    `Table "${table}" is not in the read allowlist. Allowed tables: ` +
    (allowed.length > 0 ? allowed.join(", ") : "(none configured)") +
    ". Enable it explicitly in the allowedTables setting to use this tool."
  );
}

/** Columns that hold numbers; comparing them with a string would be a type error. */
const NUMERIC_COLUMNS = new Set([
  "id", "version", "weight", "confidence", "gap_score", "confidence_of_gap", "trigger_count",
  "hebbian_weight", "significance_score", "immortal", "emotion_score", "priority", "progress",
  "confidence_of_success", "block_chars", "summary_chars", "task_number", "skill_index",
  "steps_completed", "count", "row_count",
]);

const MAX_FILTERS = 8;
const MAX_TEXT_LENGTH = 200;
const MAX_LIMIT = 100;
const DEFAULT_LIMIT = 50;

/**
 * Encodes a value as a SQL literal that needs no quoting and no escaping.
 *
 * Strings become a hex literal converted to utf8mb4, so a value can contain
 * quotes, semicolons or backslashes without ever changing the statement's
 * shape. Numbers and booleans become plain numeric literals.
 */
export function encodeValue(value: string | number | boolean): string {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new Error("non-finite numbers are not supported");
    }
    return String(value);
  }
  if (typeof value === "boolean") {
    return value ? "1" : "0";
  }
  const hex = Buffer.from(value, "utf8").toString("hex");
  return `CONVERT(0x${hex} USING utf8mb4)`;
}

function ident(name: string): string {
  return `\`${name}\``;
}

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
export function buildAuthorityQuery(
  input: AuthorityQueryInput,
  allowedTables: string[] = DEFAULT_ALLOWED_TABLES,
): { ok: true; query: BuiltAuthorityQuery } | { ok: false; error: string } {
  const table = (input.table ?? "memories").toLowerCase();
  const allowed = allowedTables.map((t) => t.toLowerCase());
  if (!allowed.includes(table)) {
    return { ok: false, error: `Table "${table}" is not in the read allowlist. Allowed tables: ${allowed.join(", ")}.` };
  }
  const spec = AUTHORITY_TABLE_SPECS[table];
  if (!spec) {
    return { ok: false, error: `Table "${table}" has no column catalogue and cannot be queried.` };
  }

  const wanted = (input.columns ?? []).map((c) => c.toLowerCase());
  const unknownColumns = wanted.filter((c) => !spec.columns.includes(c));
  if (unknownColumns.length > 0) {
    return {
      ok: false,
      error:
        `Unknown column(s) for ${table}: ${unknownColumns.join(", ")}. ` +
        `Allowed columns: ${spec.columns.join(", ")}.`,
    };
  }
  const columns = wanted.length > 0 ? wanted : spec.defaultColumns;

  const filters = input.filters ?? [];
  if (filters.length > MAX_FILTERS) {
    return { ok: false, error: `At most ${MAX_FILTERS} filters are allowed.` };
  }

  const where: string[] = [];
  for (const filter of filters) {
    const column = (filter.column ?? "").toLowerCase();
    if (!spec.columns.includes(column)) {
      return {
        ok: false,
        error: `Unknown filter column "${filter.column}" for ${table}. Allowed columns: ${spec.columns.join(", ")}.`,
      };
    }
    const op = (filter.op ?? "eq") as AuthorityOp;
    const ops: AuthorityOp[] = ["eq", "ne", "gt", "gte", "lt", "lte", "like"];
    if (!ops.includes(op)) {
      return { ok: false, error: `Unsupported operator "${op}". Allowed: ${ops.join(", ")}.` };
    }
    let literal: string;
    if (NUMERIC_COLUMNS.has(column) && op !== "like") {
      const num = Number(filter.value);
      if (!Number.isFinite(num)) {
        return { ok: false, error: `Column "${column}" is numeric and requires a numeric value.` };
      }
      literal = String(num);
    } else {
      literal = encodeValue(String(filter.value));
    }
    if (op === "eq") where.push(`${ident(column)} = ${literal}`);
    else if (op === "ne") where.push(`${ident(column)} <> ${literal}`);
    else if (op === "like") where.push(`${ident(column)} LIKE CONCAT('%', ${literal}, '%')`);
    else if (op === "gt") where.push(`${ident(column)} > ${literal}`);
    else if (op === "gte") where.push(`${ident(column)} >= ${literal}`);
    else if (op === "lt") where.push(`${ident(column)} < ${literal}`);
    else where.push(`${ident(column)} <= ${literal}`);
  }

  if (input.text !== undefined && input.text.trim().length > 0) {
    const text = input.text.slice(0, MAX_TEXT_LENGTH);
    const literal = encodeValue(text);
    const clauses = spec.textColumns.map((c) => `${ident(c)} LIKE CONCAT('%', ${literal}, '%')`);
    where.push(`(${clauses.join(" OR ")})`);
  }

  const whereSql = where.length > 0 ? ` WHERE ${where.join(" AND ")}` : "";

  if (input.count) {
    return {
      ok: true,
      query: {
        sql: `SELECT COUNT(*) AS ${ident("row_count")} FROM ${ident(table)}${whereSql}`,
        table,
        columns: ["row_count"],
        limit: 1,
      },
    };
  }

  const orderColumn = (input.orderBy ?? spec.defaultOrder).toLowerCase();
  if (!spec.columns.includes(orderColumn)) {
    return {
      ok: false,
      error: `Unknown order column "${input.orderBy}" for ${table}. Allowed columns: ${spec.columns.join(", ")}.`,
    };
  }
  const direction = input.direction === "asc" ? "ASC" : "DESC";
  const limit = Math.min(Math.max(Math.trunc(input.limit ?? DEFAULT_LIMIT), 1), MAX_LIMIT);

  const selectList = columns.map(ident).join(", ");
  const sql =
    `SELECT ${selectList} FROM ${ident(table)}${whereSql} ` +
    `ORDER BY ${ident(orderColumn)} ${direction} LIMIT ${limit}`;

  return { ok: true, query: { sql, table, columns, limit } };
}
