/**
 * The data-shape confirmation codec: misfits, rename questions and the person's answers to them,
 * as every channel (restore, a held agent change, a streamed call's preview) lists and answers
 * them. Imports nothing at runtime, so a browser bundle may decode with it.
 */
import type {
  HistoryShapeMisfitChoiceV1,
  HistoryShapeMisfitOptionV1,
  HistoryShapeMisfitV1,
  HistoryShapeRenameAnswerV1,
  HistoryShapeRenameQuestionV1,
} from "./project-history-contract.js";

/** Misfits one confirmation lists at most; also the bound on choices. */
export const HISTORY_SHAPE_MISFITS_MAX = 256;
/** Rename questions one confirmation lists at most; also the bound on rename answers. */
export const HISTORY_SHAPE_RENAME_QUESTIONS_MAX = 256;
/**
 * UTF-8 bytes of one confirmation's misfits as JSON, at most. It keeps the reply that lists them
 * within every channel's frame beside its other content: the 64 KiB control status (which lists
 * each held operation, see the runtime's status share), an MCP tool result and the Helm reply.
 */
export const HISTORY_SHAPE_MISFITS_MAX_BYTES = 24 * 1024;

function object(
  value: unknown,
  required: readonly string[],
  optional: readonly string[] = [],
): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new TypeError("history request must be an object");
  const row = value as Record<string, unknown>;
  if (
    required.some((key) => !Object.hasOwn(row, key)) ||
    Object.keys(row).some((key) => ![...required, ...optional].includes(key))
  ) {
    throw new TypeError("history request fields do not match its operation");
  }
  return row;
}
function row(value: unknown, label: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new TypeError(`${label} must be an object`);
  return value as Record<string, unknown>;
}
function integer(value: unknown, label: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0)
    throw new TypeError(`${label} must be a nonnegative integer`);
  return value as number;
}
function string(value: unknown, label: string, max = 4096): string {
  if (typeof value !== "string" || !value || new TextEncoder().encode(value).length > max)
    throw new TypeError(`${label} is invalid`);
  return value;
}
function positive(value: unknown, label: string): number {
  if (integer(value, label) === 0) throw new TypeError(`${label} must be positive`);
  return value as number;
}
function boundedText(value: unknown, label: string, max = 4096): string {
  if (typeof value !== "string" || new TextEncoder().encode(value).length > max)
    throw new TypeError(`${label} is invalid`);
  return value;
}
function choice<T extends string>(value: unknown, values: readonly T[], label: string): T {
  if (typeof value !== "string" || !values.includes(value as T))
    throw new TypeError(`${label} is invalid`);
  return value as T;
}
function misfitChoice(value: unknown): HistoryShapeMisfitChoiceV1 {
  const action = object(value, ["action"], ["to", "value"]).action;
  if (action === "map-value") {
    const row = object(value, ["action", "to"]);
    if (typeof row.to !== "string" || new TextEncoder().encode(row.to).length > 1024)
      throw new TypeError("misfit choice value is invalid");
    return { action, to: row.to };
  }
  if (action === "set-value") {
    const row = object(value, ["action", "value"]);
    const text = row.value === null ? undefined : JSON.stringify(row.value);
    if (text === undefined || new TextEncoder().encode(text).length > 4096)
      throw new TypeError("misfit choice value must be non-null JSON of at most 4096 bytes");
    return {
      action,
      value: JSON.parse(text) as Extract<
        HistoryShapeMisfitChoiceV1,
        { action: "set-value" }
      >["value"],
    };
  }
  if (
    action === "remove-value" ||
    action === "delete-rows" ||
    action === "keep-one" ||
    action === "delete-retained-column" ||
    action === "delete-removed"
  ) {
    object(value, ["action"]);
    return { action };
  }
  throw new TypeError("misfit choice action is unknown");
}
/**
 * A person's choices, one per misfit id: 1–256 ids, each an exact choice. A restore confirmation
 * and the control-plane confirm of an agent patch carry them alike.
 */
export function parseHistoryShapeMisfitChoicesV1(
  value: unknown,
): Readonly<Record<string, HistoryShapeMisfitChoiceV1>> {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new TypeError("confirmation choices must be an object");
  const ids = Object.keys(value);
  if (ids.length < 1 || ids.length > HISTORY_SHAPE_MISFITS_MAX) {
    throw new TypeError(`confirmation choices must name 1–${HISTORY_SHAPE_MISFITS_MAX} misfits`);
  }
  const choices: Record<string, HistoryShapeMisfitChoiceV1> = Object.create(null);
  for (const id of ids) {
    if (!id.length || new TextEncoder().encode(id).length > 2048)
      throw new TypeError("misfit ID is invalid");
    choices[id] = misfitChoice((value as Record<string, unknown>)[id]);
  }
  return Object.freeze({ ...choices });
}
function renameName(value: unknown): string {
  if (typeof value !== "string" || !value.length || new TextEncoder().encode(value).length > 256)
    throw new TypeError("rename answer name is invalid");
  return value;
}
/**
 * Answers to rename questions, one per question id: 1–256 ids, each `{action:"rename", to}` or
 * `{action:"unrelated"}`. A restore confirmation and a confirm carry them alike.
 */
export function parseHistoryShapeRenameAnswersV1(
  value: unknown,
): Readonly<Record<string, HistoryShapeRenameAnswerV1>> {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new TypeError("rename answers must be an object");
  const ids = Object.keys(value);
  if (ids.length < 1 || ids.length > HISTORY_SHAPE_RENAME_QUESTIONS_MAX) {
    throw new TypeError(
      `rename answers must name 1–${HISTORY_SHAPE_RENAME_QUESTIONS_MAX} questions`,
    );
  }
  const answers: Record<string, HistoryShapeRenameAnswerV1> = Object.create(null);
  for (const id of ids) {
    if (!id.startsWith("rename/") || new TextEncoder().encode(id).length > 2048)
      throw new TypeError("rename question ID is invalid");
    const answer = object((value as Record<string, unknown>)[id], ["action"], ["to"]);
    if (answer.action === "rename")
      answers[id] = { action: "rename", to: renameName(object(answer, ["action", "to"]).to) };
    else if (answer.action === "unrelated") {
      object(answer, ["action"]);
      answers[id] = { action: "unrelated" };
    } else throw new TypeError("rename answer action is unknown");
  }
  return Object.freeze({ ...answers });
}
function misfitOption(
  value: unknown,
  withRows: true,
): HistoryShapeMisfitOptionV1 & { readonly rows: number };
function misfitOption(value: unknown, withRows: false): HistoryShapeMisfitOptionV1;
function misfitOption(
  value: unknown,
  withRows: boolean,
): HistoryShapeMisfitOptionV1 & { readonly rows?: number } {
  const x = row(value, "misfit option");
  const rows = withRows ? { rows: integer(x.rows, "misfit option rows") } : {};
  const keys = (expected: readonly string[]) => {
    const all = [...expected, ...(withRows ? ["rows"] : [])];
    if (Object.keys(x).length !== all.length || all.some((key) => !Object.hasOwn(x, key)))
      throw new TypeError("misfit option is invalid");
  };
  switch (x.action) {
    case "map-value":
      keys(["action", "to"]);
      return { action: "map-value", to: boundedText(x.to, "misfit option value", 1024), ...rows };
    case "set-value":
      if (x.input === "values") {
        keys(["action", "input", "values"]);
        if (!Array.isArray(x.values) || x.values.length === 0 || x.values.length > 1024)
          throw new TypeError("misfit option values are invalid");
        const values = x.values.map((entry) => boundedText(entry, "misfit option value", 1024));
        return { action: "set-value", input: "values", values, ...rows };
      }
      if (Object.hasOwn(x, "input")) {
        keys(["action", "input"]);
        return {
          action: "set-value",
          input: choice(
            x.input,
            ["string", "number", "boolean", "date", "json"],
            "misfit option input",
          ),
          ...rows,
        };
      }
      keys(["action", "value"]);
      return {
        action: "set-value",
        value: boundedText(x.value, "misfit option value", 1024),
        ...rows,
      };
    case "remove-value":
    case "delete-rows":
    case "delete-retained-column":
    case "delete-removed":
      keys(["action"]);
      return { action: x.action, ...rows };
    case "keep-one":
      keys(["action", "keep"]);
      return {
        action: "keep-one",
        keep: choice(x.keep, ["lowest-id"], "misfit option keep"),
        ...rows,
      };
    default:
      throw new TypeError("misfit option action is invalid");
  }
}
function misfit(value: unknown): HistoryShapeMisfitV1 {
  const x = row(value, "misfit");
  const list = (input: unknown, label: string) => {
    if (!Array.isArray(input) || input.length > 1024) throw new TypeError(`${label} are invalid`);
    return input;
  };
  const kind = choice(
    x.kind,
    ["enum", "not-null", "unique", "retained-collision", "removed-data"],
    "misfit kind",
  );
  return {
    id: string(x.id, "misfit ID", 2048),
    kind,
    entity: string(x.entity, "misfit entity", 256),
    // A removed entity is a `removed-data` misfit with an empty field.
    field:
      kind === "removed-data"
        ? boundedText(x.field, "misfit field", 256)
        : string(x.field, "misfit field", 256),
    ...(x.value === undefined ? {} : { value: boundedText(x.value, "misfit value", 1024) }),
    ...(x.retainedType === undefined
      ? {}
      : { retainedType: string(x.retainedType, "retained type", 4096) }),
    ...(x.declaredType === undefined
      ? {}
      : { declaredType: string(x.declaredType, "declared type", 4096) }),
    rows: integer(x.rows, "misfit rows"),
    options: list(x.options, "misfit options").map((option) => misfitOption(option, true)),
    ...(x.blockedBy === undefined
      ? {}
      : {
          blockedBy: list(x.blockedBy, "misfit blocks").map((item) => {
            const block = row(item, "misfit block");
            return {
              entity: string(block.entity, "blocking entity", 256),
              field: string(block.field, "blocking field", 256),
              rows: integer(block.rows, "blocking rows"),
            };
          }),
        }),
    ...(x.duplicating === undefined
      ? {}
      : {
          duplicating: list(x.duplicating, "duplicating options").map((option) =>
            misfitOption(option, false),
          ),
        }),
    ...(x.emptying === undefined ? {} : { emptying: positive(x.emptying, "misfit emptying rows") }),
  };
}
/**
 * Decode the misfits of a served confirmation: 1–256 typed misfits within
 * `HISTORY_SHAPE_MISFITS_MAX_BYTES` of JSON. A restore and an agent patch's confirmation list them alike.
 */
export function parseHistoryShapeMisfitsV1(value: unknown): readonly HistoryShapeMisfitV1[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > HISTORY_SHAPE_MISFITS_MAX) {
    throw new TypeError("confirmation misfits are invalid");
  }
  const misfits = value.map(misfit);
  const bytes = new TextEncoder().encode(JSON.stringify(misfits)).byteLength;
  if (bytes > HISTORY_SHAPE_MISFITS_MAX_BYTES) {
    throw new TypeError(
      `confirmation misfits take ${bytes} bytes, more than ${HISTORY_SHAPE_MISFITS_MAX_BYTES}`,
    );
  }
  return misfits;
}
/**
 * Decode the prefilled choices of a served source-target confirmation: the person's earlier choices,
 * 1–256 of them, each keyed by the id of one of the `misfits` it lists. A key that is no listed
 * misfit refuses, so a form never starts from a choice for a row it does not show.
 */
export function parseHistoryShapePrefilledChoicesV1(
  value: unknown,
  misfits: readonly HistoryShapeMisfitV1[],
): Readonly<Record<string, HistoryShapeMisfitChoiceV1>> {
  const choices = parseHistoryShapeMisfitChoicesV1(value);
  const listed = new Set(misfits.map((misfit) => misfit.id));
  for (const id of Object.keys(choices)) {
    if (!listed.has(id))
      throw new TypeError("a prefilled choice names a misfit the confirmation does not list");
  }
  return choices;
}
function renameQuestion(value: unknown): HistoryShapeRenameQuestionV1 {
  const x = row(value, "rename question");
  const kind = choice(x.kind, ["entity", "field"], "rename question kind");
  if (!Array.isArray(x.options) || x.options.length === 0 || x.options.length > 1024)
    throw new TypeError("rename options are invalid");
  return {
    id: string(x.id, "rename question ID", 2048),
    kind,
    ...(kind === "field" ? { entity: string(x.entity, "rename entity", 256) } : {}),
    from: string(x.from, "rename from", 256),
    options: x.options.map((option) => {
      const o = row(option, "rename option");
      if (o.action === "unrelated" && Object.keys(o).length === 1)
        return { action: "unrelated" as const };
      if (o.action === "rename" && Object.keys(o).length === 2)
        return { action: "rename" as const, to: string(o.to, "rename to", 256) };
      throw new TypeError("rename option is invalid");
    }),
  };
}
/**
 * Decode the rename questions of a served confirmation: 1–256 questions, within
 * `HISTORY_SHAPE_MISFITS_MAX_BYTES` of JSON, as misfits are bounded.
 */
export function parseHistoryShapeRenameQuestionsV1(
  value: unknown,
): readonly HistoryShapeRenameQuestionV1[] {
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    value.length > HISTORY_SHAPE_RENAME_QUESTIONS_MAX
  ) {
    throw new TypeError("confirmation rename questions are invalid");
  }
  const questions = value.map(renameQuestion);
  const bytes = new TextEncoder().encode(JSON.stringify(questions)).byteLength;
  if (bytes > HISTORY_SHAPE_MISFITS_MAX_BYTES) {
    throw new TypeError(
      `confirmation rename questions take ${bytes} bytes, more than ${HISTORY_SHAPE_MISFITS_MAX_BYTES}`,
    );
  }
  return questions;
}
