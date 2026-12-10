/**
 * Gate diagnostics: stable codes, spans, expected/actual,
 * typed repair metadata. Code space: docs/specs/diagnostics.md.
 */
import type { StyleDiagnostic } from "@karst/style-engine";

export interface GateDiagnostic {
  readonly code: string;
  readonly fault: "user" | "system";
  readonly message: string;
  /** Node handle ("#fn_moveTask") when the failure is node-scoped. */
  readonly node?: string;
  readonly file?: string;
  readonly line?: number;
  readonly col?: number;
  readonly expected?: string;
  readonly actual?: string;
  readonly tsCode?: number;
  /** Diagnostic-level params, distinct from `repair.params`. */
  readonly params?: Record<string, unknown>;
  readonly repair?: { readonly id: string; readonly params?: Record<string, unknown> };
}

/** The three keys a {@link StyleDiagnostic} carries that {@link GateDiagnostic} does not. */
const STYLE_ONLY_KEYS = ["category", "primarySite", "relatedSites"] as const;

/**
 * Project a style-engine diagnostic onto the declared gate shape.
 *
 * **Why this exists.** `StyleDiagnostic` carries `category`, `primarySite` and
 * `relatedSites`; `GateDiagnostic` declares none of them, and `docs/specs/diagnostics.md`
 * — which owns the code space — knows nothing about `category`. TypeScript never caught the
 * mismatch because excess properties are structurally assignable through a non-literal, so
 * a style diagnostic flowed into a `GateDiagnostic` position silently and only the runtime
 * codec refused it. Measured consequence before this projection existed: **any** style-engine
 * diagnostic reaching an author outcome row failed the row projection with
 * `…diagnostics[0].category is an extra key`, which took the whole style authoring surface
 * down — not merely the predicted branch — and left the workspace wedged in
 * `restoring`, unable to accept a further revision.
 *
 * **Why projecting rather than widening the gate.** Admitting the three keys would import an
 * ungoverned second classification axis into the author-visible contract. Projection keeps the
 * row exactly the shape the spec declares, and loses nothing: `primarySite.path` IS
 * `file` — the field the gate already has for it — and `category`, the site offsets and
 * `relatedSites` ride the declared `params` channel, which exists precisely so metadata
 * survives a projection instead of being stranded in prose.
 *
 * **This stays fail-closed.** It refuses a record that is style-*shaped* but malformed rather
 * than passing it through, and it returns `undefined` — not a guess — for a record that is not
 * style-shaped at all, so an unknown key on an ordinary gate diagnostic still reaches the
 * caller's own `extra key` refusal. It never widens what a caller accepts.
 *
 * @returns the projected diagnostic, or `undefined` when `value` carries no style-only key.
 * @throws TypeError when `value` is style-shaped but its style fields are not well formed.
 */
export function projectStyleShapedDiagnostic(
  value: unknown,
  at: string,
): GateDiagnostic | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  if (!STYLE_ONLY_KEYS.some((key) => Object.hasOwn(record, key))) return undefined;

  const site = (input: unknown, where: string): { path: string; start?: number; end?: number } => {
    if (input === null || typeof input !== "object" || Array.isArray(input)) {
      throw new TypeError(`${where} must be an object`);
    }
    const row = input as Record<string, unknown>;
    if (typeof row.path !== "string" || row.path.length === 0)
      throw new TypeError(`${where}.path is invalid`);
    for (const key of ["start", "end"] as const) {
      if (row[key] !== undefined && !Number.isSafeInteger(row[key]))
        throw new TypeError(`${where}.${key} is invalid`);
    }
    return {
      path: row.path,
      ...(row.start === undefined ? {} : { start: row.start as number }),
      ...(row.end === undefined ? {} : { end: row.end as number }),
    };
  };

  if (record.category !== undefined && typeof record.category !== "string") {
    throw new TypeError(`${at}.category is invalid`);
  }
  const primarySite =
    record.primarySite === undefined ? undefined : site(record.primarySite, `${at}.primarySite`);
  let relatedSites: readonly { path: string; start?: number; end?: number }[] | undefined;
  if (record.relatedSites !== undefined) {
    if (!Array.isArray(record.relatedSites))
      throw new TypeError(`${at}.relatedSites must be an array`);
    relatedSites = record.relatedSites.map((entry, index) =>
      site(entry, `${at}.relatedSites[${index}]`),
    );
  }

  const carried: Record<string, unknown> = {
    ...(record.params !== undefined && typeof record.params === "object" && record.params !== null
      ? (record.params as Record<string, unknown>)
      : {}),
    ...(record.category === undefined ? {} : { styleCategory: record.category }),
    ...(primarySite?.start === undefined ? {} : { styleSiteStart: primarySite.start }),
    ...(primarySite?.end === undefined ? {} : { styleSiteEnd: primarySite.end }),
    ...(relatedSites === undefined || relatedSites.length === 0
      ? {}
      : { styleRelatedSites: relatedSites }),
  };

  const {
    category: _category,
    primarySite: _primarySite,
    relatedSites: _relatedSites,
    params: _params,
    ...rest
  } = record;
  return Object.freeze({
    ...rest,
    ...(primarySite === undefined ? {} : { file: primarySite.path }),
    ...(Object.keys(carried).length === 0 ? {} : { params: Object.freeze(carried) }),
  }) as GateDiagnostic;
}

/** KST_STYLE_TRANSFER_INVARIANT_BROKEN — prepared project/style correlation or transaction coherence failed. */
export function preparedProjectCoherenceDiagnostic(
  message: string,
  path = "style.css",
): StyleDiagnostic {
  return {
    code: "KST_STYLE_TRANSFER_INVARIANT_BROKEN",
    fault: "system",
    category: "transfer-coherence",
    message,
    primarySite: { path },
    relatedSites: [],
  };
}

/** Stable-coded refusal raised while rebuilding 's checkpoint-derived
 * view/binding projection before a checkpoint can serve. Unlike graph
 * `NormalizeError`, this class represents catalog semantics or injected host
 * configuration, never JSX grammar. */
export class ViewStateError extends Error {
  readonly code:
    | "KST_ELEMENT_BINDING_INVALID"
    | "KST_INTERNAL_FAULT"
    | "KST_INLINE_HANDLER_INVALID"
    | "KST_INLINE_HANDLER_ID_MISMATCH";
  readonly fault: "user" | "system";
  readonly repair?: GateDiagnostic["repair"];
  /** Node handle from the originating diagnostic (e.g. `#decl_<identity>`). */
  readonly node?: string;
  readonly file?: string;
  readonly line?: number;
  readonly col?: number;

  constructor(diagnostic: GateDiagnostic) {
    super(`${diagnostic.code}: ${diagnostic.message}`);
    this.name = "ViewStateError";
    // GateDiagnostic.code is `string` (registry-open); narrow to the known ViewState set.
    this.code = diagnostic.code as ViewStateError["code"];
    this.fault = diagnostic.fault;
    this.repair = diagnostic.repair;
    this.node = diagnostic.node;
    this.file = diagnostic.file;
    this.line = diagnostic.line;
    this.col = diagnostic.col;
  }
}

/** KST_ELEMENT_BINDING_INVALID — authored element contract/binding semantics refuse before serve. */
export function elementBindingRefusalDiagnostic(
  detail: string,
  params: Readonly<Record<string, string>>,
): GateDiagnostic {
  return {
    code: "KST_ELEMENT_BINDING_INVALID",
    fault: "user",
    message: `checkpoint element binding violates its component contract: ${detail}`,
    repair: { id: "fix-element-binding", params: { ...params } },
  };
}

/**
 * KST_INLINE_HANDLER_INVALID / KST_INLINE_HANDLER_ID_MISMATCH — derive-side lifted-node admission (rung 1.5).
 * Provenance mismatch and a missing memo projection are system faults: the
 * admitted tree and its derived identity table disagree. Authored capture and
 * handler-shape refusals retain the user repair lane.
 */
export function liftedNodeAdmissionDiagnostic(
  detail: string,
  params: Readonly<Record<string, string>> = {},
): GateDiagnostic {
  if (params.reason === "provenance-mismatch" || params.reason === "missing-memo-projection") {
    return {
      code: "KST_INLINE_HANDLER_ID_MISMATCH",
      fault: "system",
      message: `lifted node admission refused: ${detail}`,
      repair: { id: "report-system-fault", params: { ...params } },
    };
  }
  return {
    code: "KST_INLINE_HANDLER_INVALID",
    fault: "user",
    message: `lifted node admission refused: ${detail}`,
    repair: { id: "fix-lifted-node", params: { ...params } },
  };
}

/** KST_INTERNAL_FAULT — an impossible mismatch between the normalized element tree and
 * its derived identity projection is an internal/wire invariant break. */
export function malformedViewProjectionDiagnostic(detail: string): GateDiagnostic {
  return {
    code: "KST_INTERNAL_FAULT",
    fault: "system",
    message: `malformed checkpoint view projection: ${detail}`,
  };
}
