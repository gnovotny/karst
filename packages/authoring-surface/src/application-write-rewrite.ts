/**
 * KST_APPLICATION_WRITE_REWRITTEN: an `application_write` that Karst planned in the one reading of
 * a value the request sent. The planner records each rewrite as a row (`{reason, message}`) when it
 * takes it; every result of the write carries one notice per row, and the last notice of a
 * rewritten value says what the result's status means for the rewritten values.
 */
import type { GateDiagnostic } from "@karst/authoring/project-authoring-wire";

/**
 * Why a write was rewritten: the closed set of readings, one per rule. A rule joins the set with
 * the validator that emits it.
 */
export const APPLICATION_WRITE_REWRITE_REASONS_V1 = [
  "filter-preset-exists",
  "aggregate-entry",
  "field-path",
  "picker-field-dropped",
  "child-slot",
  "append-holder",
  "entry-order",
  "self-reference",
  "relationship-option",
  "collection-name",
  "enum-value-removed",
  "field-declared",
  "many-to-many-side-pages",
  "field-order",
  "part-collection",
] as const;

export type ApplicationWriteRewriteReasonV1 = (typeof APPLICATION_WRITE_REWRITE_REASONS_V1)[number];

/** One rewrite as an invocation stores it: its rule and the notice text rendered when it was taken. */
export type ApplicationWriteRewriteRowV1 = {
  readonly reason: ApplicationWriteRewriteReasonV1;
  readonly message: string;
};

const REASONS: ReadonlySet<string> = new Set(APPLICATION_WRITE_REWRITE_REASONS_V1);

/**
 * The notice text of one rewrite: its `heading` (by default a change of one value), what changed
 * (`text`, one clause), the value sent and the value planned. With `members`, the members `sent`
 * has and `applied` lacks are named as left out.
 */
export function applicationWriteRewriteMessageV1(read: {
  readonly heading?: string;
  readonly text: string;
  readonly sent: unknown;
  readonly applied: unknown;
  readonly members?: true;
}): string {
  const object = (value: unknown): value is Readonly<Record<string, unknown>> =>
    value !== null && typeof value === "object" && !Array.isArray(value);
  const { sent, applied } = read;
  const left =
    read.members === true && object(sent) && object(applied)
      ? Object.keys(sent).filter((name) => !Object.hasOwn(applied, name))
      : [];
  return [
    `${read.heading ?? "Karst changed one value of this write"}: ${read.text}.`,
    `Sent: ${JSON.stringify(sent)}`,
    `Applied: ${JSON.stringify(applied)}${left.length === 0 ? "" : ` (${left.join(", ")} left out)`}`,
  ].join("\n");
}

/**
 * KST_APPLICATION_WRITE_REWRITTEN for each row, on a result of `status`; the last notice of a
 * rewritten value ends with what the status means for the rewritten values. The `entry-order`
 * notice changes no value, so it has its own last line, on a refusal only: the resend is ordered
 * again.
 */
export function applicationWriteRewrittenNoticesV1(
  rows: readonly ApplicationWriteRewriteRowV1[],
  status: "refused" | "settled",
): GateDiagnostic[] {
  let last = -1;
  for (const [index, row] of rows.entries()) if (row.reason !== "entry-order") last = index;
  return rows.map((row, index) => ({
    code: "KST_APPLICATION_WRITE_REWRITTEN",
    fault: "user",
    message:
      row.reason === "entry-order"
        ? status === "refused"
          ? `${row.message}\nNothing was saved. Send the write again with the fix the refusal asks for; Karst orders the entries again.`
          : row.message
        : index < last
          ? row.message
          : `${row.message}\n${
              status === "refused"
                ? "Nothing was saved. Send the write again with Applied in place of Sent, plus the fix the refusal asks for."
                : "The status is for the write with Applied. If the request asks for another value, send an application_write that sets it; otherwise this value is done."
            }`,
    repair: { id: "check-rewritten-write", params: { reason: row.reason } },
  }));
}

/** Stored rewrite rows, closed: each `{reason, message}` with a reason of the set. */
export function ownApplicationWriteRewriteRowsV1(
  value: unknown,
): readonly ApplicationWriteRewriteRowV1[] {
  if (!Array.isArray(value) || value.length === 0)
    throw new TypeError("application write rewrites are invalid");
  return value.map((item: unknown) => {
    if (item === null || typeof item !== "object" || Array.isArray(item))
      throw new TypeError("application write rewrite is invalid");
    const keys = Object.keys(item);
    const row = item as Record<string, unknown>;
    if (
      keys.length !== 2 ||
      typeof row.reason !== "string" ||
      !REASONS.has(row.reason) ||
      typeof row.message !== "string" ||
      row.message === ""
    )
      throw new TypeError("application write rewrite is invalid");
    return { reason: row.reason as ApplicationWriteRewriteReasonV1, message: row.message };
  });
}
