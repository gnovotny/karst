/**
 * KST_APPLICATION_WRITE_REWRITTEN: an `application_write` a refusal can name the one correct reading of, planned
 * again in that reading. A refusal that knows the value the write meant puts it in its repair params
 * as `rewrite` (`ApplicationWriteRewriteV1`): `sent`, a value of the request, and `applied`, what it
 * stands for. When `sent` occurs exactly once in the write's operations (by JSON value, member order
 * aside), the write is planned again with `applied` in its place, so every check runs on the
 * rewritten write; a value occurring twice or not at all keeps the refusal. Each rewrite the write
 * took is reported on every result it settles to, so the model sees what changed and can undo it.
 *
 * Nothing here runs unless a refusal carries a rewrite: a write planned without one costs nothing.
 */
import type { GateDiagnostic } from "@karst/authoring/project-authoring-wire";
import {
  APPLICATION_WRITE_REWRITE_REASONS_V1,
  applicationWriteRewriteMessageV1,
  type ApplicationWriteRewriteReasonV1,
  type ApplicationWriteRewriteRowV1,
} from "@karst/authoring-surface/application-write-rewrite";
import { canonicalJson, type JsonValue } from "./atomic-store.js";

/**
 * One reading a refusal named: `sent`, a value of the write, read as `applied`, by `rule`, said in `text`. With
 * `members`, `sent` and `applied` are objects, and `sent` names members of one object of the write
 * (each with its value), which `applied`'s members replace: `{pickerField: "tool"}` read as `{}`
 * leaves pickerField out of the one object that gives it that value.
 */
export type ApplicationWriteRewriteV1 = {
  /** The reading's rule, which the notice names in its params. */
  readonly rule: ApplicationWriteRewriteReasonV1;
  readonly sent: JsonValue;
  readonly applied: JsonValue;
  readonly members?: true;
  /** What the sent form misses and what the applied form says instead, one clause. */
  readonly text: string;
};

const RULES: ReadonlySet<string> = new Set(APPLICATION_WRITE_REWRITE_REASONS_V1);

/** The repair param a refusal names its one reading in. */
const REWRITE_PARAM = "rewrite";

/** At most this many rewrites in one write: each plans the whole write again. */
export const APPLICATION_WRITE_REWRITES_LIMIT_V1 = 8;

const object = (value: unknown): value is Readonly<Record<string, unknown>> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** `{ rewrite: … }`, the repair params that name `rewrite` (`ApplicationWriteRewriteV1`). */
export function rewriteParamsV1(rewrite: ApplicationWriteRewriteV1): {
  readonly rewrite: ApplicationWriteRewriteV1;
} {
  return { [REWRITE_PARAM]: rewrite } as { readonly rewrite: ApplicationWriteRewriteV1 };
}

function rewriteOf(row: GateDiagnostic): ApplicationWriteRewriteV1 | undefined {
  const params = row.repair?.params as Readonly<Record<string, unknown>> | undefined;
  const value = params?.[REWRITE_PARAM];
  return object(value) &&
    Object.hasOwn(value, "sent") &&
    Object.hasOwn(value, "applied") &&
    typeof value.text === "string" &&
    typeof value.rule === "string" &&
    RULES.has(value.rule)
    ? (value as unknown as ApplicationWriteRewriteV1)
    : undefined;
}

/** `row` without the rewrite its repair params name, as the model is shown it. */
export function withoutRewriteV1(row: GateDiagnostic): GateDiagnostic {
  const params = row.repair?.params as Readonly<Record<string, unknown>> | undefined;
  if (params === undefined || !Object.hasOwn(params, REWRITE_PARAM)) return row;
  const { [REWRITE_PARAM]: _rewrite, ...rest } = params;
  return { ...row, repair: { ...row.repair!, params: rest as never } };
}

/**
 * `value` with the one node `matches` takes replaced by `replace` of it, and how many nodes it
 * takes, nodes inside a taken one included. Unchanged unless exactly one is taken.
 */
function replacedOnce(
  value: unknown,
  matches: (node: object) => boolean,
  replace: (node: object) => unknown,
): { readonly value: unknown; readonly count: number } {
  let count = 0;
  const visit = (node: unknown): unknown => {
    if (node === null || typeof node !== "object") return node;
    if (matches(node)) {
      count += 1;
      // A match inside a match counts too.
      for (const member of Array.isArray(node) ? node : Object.values(node)) visit(member);
      return replace(node);
    }
    if (Array.isArray(node)) return node.map(visit);
    return Object.fromEntries(Object.entries(node).map(([key, member]) => [key, visit(member)]));
  };
  const replaced = visit(value);
  return { value: count === 1 ? replaced : value, count };
}

/**
 * The operations a refusal of `diagnostics` names the one reading of, with that reading's rewrite:
 * the first rewrite whose `sent` occurs exactly once in `operations` (a literal fill's value alone
 * when the fill itself does not occur, as a blueprint parameter takes it), or undefined.
 */
export function applicationWriteRewrittenV1<O>(
  operations: readonly O[],
  diagnostics: readonly GateDiagnostic[],
):
  | {
      readonly operations: readonly O[];
      readonly rewrite: ApplicationWriteRewriteV1;
      /** The refusal that named it (`applicationWriteRefusalSiteV1`). */
      readonly site: string;
      /** The index of the entry it changed. */
      readonly entry: number;
    }
  | undefined {
  const taken = (value: unknown, rewrite: ApplicationWriteRewriteV1, site: string) => {
    const changed = value as readonly O[];
    const entry = operations.findIndex(
      (operation, index) =>
        canonicalJson(operation as JsonValue) !== canonicalJson(changed[index] as JsonValue),
    );
    return { operations: changed, rewrite, site, entry };
  };
  for (const row of diagnostics) {
    const rewrite = rewriteOf(row);
    if (rewrite === undefined) continue;
    const site = applicationWriteRefusalSiteV1(row);
    const { sent, applied } = rewrite;
    if (canonicalJson(sent) === canonicalJson(applied)) continue;
    if (rewrite.members === true) {
      if (!object(sent) || !object(applied) || Object.keys(sent).length === 0) continue;
      const names = Object.keys(sent);
      const result = replacedOnce(
        operations,
        (node) =>
          object(node) &&
          names.every(
            (name) =>
              Object.hasOwn(node, name) &&
              canonicalJson(node[name] as JsonValue) === canonicalJson(sent[name] as JsonValue),
          ),
        (node) => ({
          ...Object.fromEntries(Object.entries(node).filter(([name]) => !names.includes(name))),
          ...applied,
        }),
      );
      if (result.count === 1) return taken(result.value, rewrite, site);
      continue;
    }
    const tried: [JsonValue, JsonValue][] = [[sent, applied]];
    // A blueprint parameter takes a literal slot's value bare.
    if (
      object(sent) &&
      object(applied) &&
      sent.kind === "literal" &&
      applied.kind === "literal" &&
      sent.value !== null &&
      typeof sent.value === "object"
    )
      tried.push([sent.value as JsonValue, applied.value as JsonValue]);
    for (const [from, to] of tried) {
      const text = canonicalJson(from);
      const result = replacedOnce(
        operations,
        (node) => canonicalJson(node as JsonValue) === text,
        () => to,
      );
      if (result.count === 1) return taken(result.value, rewrite, site);
      if (result.count > 1) break;
    }
  }
  return undefined;
}

/**
 * A refusal's site: its code, the entry or instance it names, and the request field or template
 * slot. A rewrite that leaves a refusal at its site fixed nothing.
 */
export function applicationWriteRefusalSiteV1(row: GateDiagnostic): string {
  const params = row.repair?.params as Readonly<Record<string, unknown>> | undefined;
  return JSON.stringify([
    row.code,
    params?.index ?? null,
    params?.id ?? null,
    params?.field ?? null,
    params?.slot ?? null,
  ]);
}

/**
 * `next` taken after `previous` as one rewrite of the value the request sent, under `previous`'s
 * rule, when `next.sent` occurs once in `previous.applied`; undefined otherwise. A model's value
 * rewritten twice is then shown as it sent it.
 */
export function chainedRewriteV1(
  previous: ApplicationWriteRewriteV1,
  next: ApplicationWriteRewriteV1,
): ApplicationWriteRewriteV1 | undefined {
  if (previous.members === true || next.members === true) return undefined;
  const text = canonicalJson(next.sent);
  const result = replacedOnce(
    previous.applied,
    (node) => canonicalJson(node as JsonValue) === text,
    () => next.applied,
  );
  return result.count !== 1
    ? undefined
    : {
        rule: previous.rule,
        sent: previous.sent,
        applied: result.value as JsonValue,
        text: `${previous.text}; ${next.text}`,
      };
}

/** The row an invocation stores for `rewrite`: its rule and its notice text, rendered now. */
export function applicationWriteRewriteRowV1(
  rewrite: ApplicationWriteRewriteV1,
): ApplicationWriteRewriteRowV1 {
  return {
    reason: rewrite.rule,
    message: applicationWriteRewriteMessageV1({
      text: rewrite.text,
      sent: rewrite.sent,
      applied: rewrite.applied,
      ...(rewrite.members === true ? { members: true as const } : {}),
    }),
  };
}
