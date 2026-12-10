/**
 * The result-level diagnostic guide: a tool result that names registered codes carries
 * `diagnosticGuide: { <code>: { fix?, stop?, topic? } }`. The MCP server
 * (`mcp-server-for-surface.ts`) and the Pi bridge, for the refusals it builds itself, add it; this
 * module holds its schema, how a result's codes are collected and its entries built, the listing
 * transform that admits it in every output schema, and what a client reads of it. It imports no
 * registry rows: a caller passes the row accessor (`registeredDiagnosticGuide`, `serving.ts`), so a
 * client loads this module without the corpus.
 */

export const DIAGNOSTIC_GUIDE_KEY_V1 = "diagnosticGuide";

export interface DiagnosticGuideEntryV1 {
  readonly fix?: string;
  readonly stop?: true;
  readonly topic?: string;
}

export type DiagnosticGuideV1 = Readonly<Record<string, DiagnosticGuideEntryV1>>;

export const DIAGNOSTIC_GUIDE_SCHEMA_V1 = Object.freeze({
  type: "object",
  propertyNames: Object.freeze({ pattern: "^KST_[A-Z0-9_]+$" }),
  additionalProperties: Object.freeze({
    type: "object",
    properties: Object.freeze({
      fix: Object.freeze({ type: "string", minLength: 1 }),
      stop: Object.freeze({ const: true }),
      topic: Object.freeze({ type: "string", minLength: 1 }),
    }),
    additionalProperties: false,
  }),
});

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** What the guide reads of one registered code's row. */
export interface DiagnosticGuideRowV1 {
  readonly fix?: string;
  readonly stop: boolean;
  readonly topic?: string;
}

/** A code's guide row, or `undefined` for a code the registry does not hold. */
export type DiagnosticGuideRowsV1 = (code: string) => DiagnosticGuideRowV1 | undefined;

/** Code to `true` when its row's `stop` applies, `false` when only render evidence names it. */
export type DiagnosticGuideCodesV1 = ReadonlyMap<string, boolean>;

/**
 * The registered codes a result names, in first-appearance order, each mapped to whether its row's
 * `stop` applies: `reason` (a host error's) when it is registered, then each diagnostic in `value`.
 * A diagnostic is an object whose `code` is a registered string, with a string `message` and either
 * `fault` `user` or `system` or a `repair` object, or an app log `page-failure` entry with `fault`
 * (`AppLogEntryV1`, whose message is its `text`); a data row or source text that only holds a
 * `code` key names nothing. A code named only in render evidence (under a `rendered` key, or a
 * `page-failure` entry) maps to `false`: a page's failure never fences mutation.
 */
export function diagnosticGuideCodesV1(
  value: unknown,
  rows: DiagnosticGuideRowsV1,
  reason?: unknown,
): DiagnosticGuideCodesV1 {
  const codes = new Map<string, boolean>();
  if (typeof reason === "string" && rows(reason) !== undefined) codes.set(reason, true);
  const visit = (item: unknown, evidence: boolean): void => {
    if (Array.isArray(item)) {
      for (const entry of item) visit(entry, evidence);
      return;
    }
    if (!isRecord(item)) return;
    const { code, message, fault, repair, kind } = item;
    const faulted = fault === "user" || fault === "system";
    const pageFailure = kind === "page-failure";
    if (
      typeof code === "string" &&
      ((typeof message === "string" && (faulted || isRecord(repair))) ||
        (pageFailure && faulted)) &&
      rows(code) !== undefined
    )
      codes.set(code, codes.get(code) === true || !(evidence || pageFailure));
    for (const key in item) visit(item[key], evidence || key === "rendered");
  };
  visit(value, false);
  return codes;
}

/**
 * The map's tiers, largest first: `fix` carries each code's fix, stop and topic; `stop` only the
 * codes that stop.
 */
export type DiagnosticGuideTierV1 = "fix" | "stop";

/**
 * The `diagnosticGuide` of `codes` ({@link diagnosticGuideCodesV1}) at one tier. A code with
 * nothing to carry has no entry, and a map with no entry is `undefined`.
 */
export function diagnosticGuideV1(
  codes: DiagnosticGuideCodesV1,
  rows: DiagnosticGuideRowsV1,
  tier: DiagnosticGuideTierV1 = "fix",
): DiagnosticGuideV1 | undefined {
  const entries = [...codes].flatMap(([code, stops]) => {
    const row = rows(code);
    const stop = stops && row?.stop === true;
    if (row === undefined || (tier === "stop" && !stop)) return [];
    const entry: DiagnosticGuideEntryV1 = {
      ...(row.fix === undefined || tier === "stop" ? {} : { fix: row.fix }),
      ...(stop ? { stop: true as const } : {}),
      ...(row.topic === undefined || tier === "stop" ? {} : { topic: row.topic }),
    };
    return Object.keys(entry).length === 0 ? [] : [[code, entry] as const];
  });
  return entries.length === 0 ? undefined : Object.fromEntries(entries);
}

/**
 * `value` with the `diagnosticGuide` of its codes at the `fix` tier, or `value` when none carries
 * an entry: a refusal built outside the MCP server (the Pi bridge's argument refusals).
 */
export function withDiagnosticGuideV1<T extends Readonly<Record<string, unknown>>>(
  value: T,
  rows: DiagnosticGuideRowsV1,
): T {
  const guide = diagnosticGuideV1(diagnosticGuideCodesV1(value, rows), rows);
  return guide === undefined ? value : { ...value, [DIAGNOSTIC_GUIDE_KEY_V1]: guide };
}

/** An object schema (one with `properties` or closed by `additionalProperties: false`) gains the optional map. */
function withGuideProperty(schema: unknown): unknown {
  if (!isRecord(schema) || (!isRecord(schema.properties) && schema.additionalProperties !== false))
    return schema;
  return {
    ...schema,
    properties: {
      ...(isRecord(schema.properties) ? schema.properties : {}),
      [DIAGNOSTIC_GUIDE_KEY_V1]: DIAGNOSTIC_GUIDE_SCHEMA_V1,
    },
  };
}

/**
 * The output schema a tool listing advertises: the root object, and each arm of a root `anyOf` or
 * `oneOf`, admit an optional `diagnosticGuide`. Every advertised schema passes through this one
 * transform; the tool specs keep the domain schema.
 */
export function withDiagnosticGuideOutputSchemaV1(schema: object): object {
  const root = withGuideProperty(schema) as Record<string, unknown>;
  const arms = Object.fromEntries(
    (["anyOf", "oneOf"] as const).flatMap((key) =>
      Array.isArray(root[key]) ? [[key, (root[key] as unknown[]).map(withGuideProperty)]] : [],
    ),
  );
  return Object.keys(arms).length === 0 ? root : { ...root, ...arms };
}

/** A structured result's domain value: the result without its `diagnosticGuide`. */
export function withoutDiagnosticGuideV1(value: unknown): unknown {
  if (!isRecord(value) || !Object.hasOwn(value, DIAGNOSTIC_GUIDE_KEY_V1)) return value;
  const { [DIAGNOSTIC_GUIDE_KEY_V1]: _guide, ...domain } = value;
  return domain;
}

/** Whether a result's `diagnosticGuide` has an entry that says `stop`. */
export function diagnosticGuideStopsV1(value: unknown): boolean {
  const guide = isRecord(value) ? value[DIAGNOSTIC_GUIDE_KEY_V1] : undefined;
  return (
    isRecord(guide) && Object.values(guide).some((entry) => isRecord(entry) && entry.stop === true)
  );
}

/** A tool roster as the MCP server lists it: each output schema through {@link withDiagnosticGuideOutputSchemaV1}. */
export function listedToolSpecsV1<
  T extends { readonly name: string; readonly outputSchema?: object },
>(specs: readonly T[]): readonly T[] {
  return specs.map((spec) =>
    spec.outputSchema === undefined
      ? spec
      : { ...spec, outputSchema: withDiagnosticGuideOutputSchemaV1(spec.outputSchema) },
  );
}
