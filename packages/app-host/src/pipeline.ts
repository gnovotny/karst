import { hashCanonicalFieldTupleSync } from "@karst/crypto";
import { encodeTransportTuple, encodeTransportValue } from "@karst/server-operation";
import type { CtxMe } from "./me-stage.js";
import {
  isUsableArgsSchema,
  type ArgsSchemaDescriptor,
  type RouteEntry,
  type VersionArtifact,
} from "./artifact.js";

/**
 * V1-stage2 serve-time request pipeline stages, data-driven from the version
 * artifact. Each stage is a pure function over artifact data plus the
 * request — no ambient authority, no hand-maintained registry.
 *
 * The stages here are `[route]` (path → RouteEntry) and `[args]` (validate the
 * request payload against the route's stored schema). Both fault to the *user*
 * on rejection: a wrong path or malformed args is a client error, not a host
 * fault. Present-but-unusable schemas fault *system* (KST_ARGS_SCHEMA_INVALID
 * defensive net; admission makes them unreachable in normal operation).
 */

/** Per-request identity carried through the pipeline. Frozen triple. */
export interface RequestCtx {
  readonly tenantId: string;
  /** The verified end-user identity ({@link CtxMe}), or `null` for anonymous. Established once per
   *  request at the host's request boundary and carried into the mutator ctx. */
  readonly me: CtxMe | null;
  readonly requestId: string;
}

/**
 * A stable-coded rejection. `code` is a `KST_` diagnostic code;
 * `fault` attributes blame; `message` is human-readable. Richer typed repair
 * metadata lives in the diagnostics registry against the code.
 */
export interface CodedReject {
  readonly code: string;
  readonly fault: "user" | "system";
  readonly message: string;
  readonly repair?:
    | {
        readonly id: "fix-route";
        readonly params: { readonly available: readonly string[] };
      }
    | {
        readonly id: "fix-args";
        readonly params: { readonly issues: readonly string[] };
      };
}

export function unknownRouteReject(available: readonly string[], message: string): CodedReject {
  return {
    code: "KST_SERVER_OPERATION_ROUTE_NOT_FOUND",
    fault: "user",
    message,
    repair: {
      id: "fix-route",
      params: { available: Object.freeze([...available]) },
    },
  };
}

export function invalidArgsReject(
  issues: readonly string[],
  message = `args reject: ${issues.join("; ")}`,
): CodedReject {
  return {
    code: "KST_SERVER_ARGUMENTS_INVALID",
    fault: "user",
    message,
    repair: {
      id: "fix-args",
      params: { issues: Object.freeze([...issues]) },
    },
  };
}

export function codedRejectError(reject: CodedReject): Error & CodedReject {
  return Object.assign(new Error(reject.message), reject);
}

/**
 * `[route]` stage — resolve a request `path` to its `RouteEntry` in the active
 * version artifact.
 *
 * Unknown path ⇒ `KST_SERVER_OPERATION_ROUTE_NOT_FOUND` (fault: user). The lookup is a scan of the
 * artifact's route table keyed on the `FunctionRef.path` vocabulary — the same
 * strings karstd publishes, so there is no separate registry to drift.
 */
export function resolveRoute(a: VersionArtifact, path: string): RouteEntry | CodedReject {
  const found = a.routes.find((r) => r.path === path);
  if (found !== undefined) return found;
  return unknownRouteReject(
    a.routes.map((route) => route.path),
    `unknown route: no handler is published for path "${path}"`,
  );
}

/** Property names that must never enter a shape built on a plain object (carry-forward 2). */
const RESERVED_SHAPE_KEYS: ReadonlySet<string> = new Set(["__proto__", "constructor", "prototype"]);

/**
 * Build a null-prototype field map from a usable descriptor, dropping reserved
 * keys so they cannot poison the shape or silently disable validation of
 * sibling fields (carry-forward 2).
 */
function buildShape(
  d: ArgsSchemaDescriptor,
): Record<string, { readonly type: "string" | "number" | "integer" | "boolean" }> {
  const shape = Object.create(null) as Record<
    string,
    { readonly type: "string" | "number" | "integer" | "boolean" }
  >;
  for (const [field, spec] of Object.entries(d.properties)) {
    if (RESERVED_SHAPE_KEYS.has(field)) continue;
    shape[field] = spec;
  }
  return shape;
}

function leafOk(type: "string" | "number" | "integer" | "boolean", value: unknown): boolean {
  switch (type) {
    case "string":
      return typeof value === "string";
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "integer":
      return typeof value === "number" && Number.isInteger(value);
    case "boolean":
      return typeof value === "boolean";
  }
}

/**
 * `[args]` stage — validate request `args` against the route's stored schema.
 *
 * Schema absent ⇒ `{ ok: true }` (by design — pin it).
 * Violation of a usable schema ⇒ `KST_SERVER_ARGUMENTS_INVALID` (fault: user).
 * Present-but-unusable schema ⇒ `KST_ARGS_SCHEMA_INVALID` (fault: system) — defensive net
 * behind admission; store-read JSON is external input.
 *
 * Validation is against {@link ArgsSchemaDescriptor} only (single runtime
 * authority: {@link isUsableArgsSchema}). Shape build is null-prototype with
 * reserved-key filtering. Extra args keys are allowed (flat descriptor is not
 * closed over the full payload).
 */
export function checkArgs(route: RouteEntry, args: unknown): { ok: true } | CodedReject {
  const stored = route.argsSchema;
  if (stored === undefined) return { ok: true };

  // Defensive net: store-read may not match the typed contract.
  if (!isUsableArgsSchema(stored)) {
    return {
      code: "KST_ARGS_SCHEMA_INVALID",
      fault: "system",
      message: `route ${JSON.stringify(route.path)} argsSchema fails the descriptor grammar`,
    };
  }

  if (typeof args !== "object" || args === null || Array.isArray(args)) {
    return invalidArgsReject(["(root): expected object"]);
  }
  const bag = args as Record<string, unknown>;
  const shape = buildShape(stored);
  const required = new Set(
    (stored.required ?? []).filter((f) => !RESERVED_SHAPE_KEYS.has(f) && f in shape),
  );
  const issues: string[] = [];

  for (const field of required) {
    if (!(field in bag) || bag[field] === undefined) {
      issues.push(`${field}: required`);
    }
  }
  for (const field of Object.keys(shape)) {
    if (!(field in bag) || bag[field] === undefined) continue;
    const spec = shape[field]!;
    if (!leafOk(spec.type, bag[field])) {
      issues.push(`${field}: expected ${spec.type}`);
    }
  }

  if (issues.length === 0) return { ok: true };
  return invalidArgsReject(issues);
}

/** Domain of the request argument fingerprint over its canonical transport encoding. */
const ARGS_HASH_DOMAIN = "karst.request.args-hash/v1";

/**
 * `argsHash` — the request's argument fingerprint (privacy default: it travels
 * instead of the arguments). BLAKE3 canonical (`b3:` + 32 hex) over the canonical
 * server-operation transport encoding (`canonical-codec.ts`), the bytes the `/_server` wire
 * carries: a positional array takes the tuple domain, any other value the value domain. Equal
 * values hash equal regardless of object key order; a `Date`, an explicit `undefined` record field
 * and `FormData`/`URLSearchParams` tuple entries keep their own tagged encodings, so none aliases
 * a plain object or an absent field.
 *
 * Throws (never returns a bogus digest) on a value the codec refuses: a root `undefined`, `-0`,
 * non-finite numbers, `bigint`/`function`/`symbol`, `Map`/`Set` and other host objects. The
 * `/_server` codec never decodes those; a plain JSON request body is checked first by
 * {@link transportArgsReject}.
 */
export function argsHash(args: unknown): string {
  const encoded = encodedArgs(args);
  if (!encoded.ok) throw new Error(`argsHash: ${encoded.refusal}`);
  return hashCanonicalFieldTupleSync(ARGS_HASH_DOMAIN, [encoded.encoded]);
}

/**
 * KST_SERVER_ARGUMENTS_INVALID (user fault) for a parsed JSON request body that is not a transport value, so
 * {@link argsHash} cannot hash it: a `-0`, or a number literal that overflows to `±Infinity`.
 */
export function transportArgsReject(args: unknown): CodedReject | undefined {
  const encoded = encodedArgs(args);
  return encoded.ok
    ? undefined
    : invalidArgsReject(
        [`body: ${encoded.refusal}`],
        `KST_SERVER_ARGUMENTS_INVALID: request body ${encoded.refusal}`,
      );
}

/** The canonical transport encoding of `args`, or why it has none. */
function encodedArgs(
  args: unknown,
):
  | { readonly ok: true; readonly encoded: string }
  | { readonly ok: false; readonly refusal: string } {
  if (args === undefined)
    return { ok: false, refusal: "args are not a transport value (undefined)" };
  const encoded = Array.isArray(args) ? encodeTransportTuple(args) : encodeTransportValue(args);
  if (encoded.ok) return encoded;
  const at = encoded.failure.path === undefined ? "" : ` at ${encoded.failure.path.join(".")}`;
  return { ok: false, refusal: `args are not a transport value (${encoded.failure.reason}${at})` };
}
