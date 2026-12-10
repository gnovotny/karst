/**
 * Canonical callable and transport contracts for server operations
 * Graph/service derive real instances later; this package
 * owns the data types and validation surface only.
 */

import { walkTransportValue, type TransportWalkOptions } from "./transport-walk";

/** Closed grammar for a single transport-reifiable value. */
export type TransportValueContract =
  | { readonly kind: "canonical" }
  | { readonly kind: "server-function-argument" }
  | { readonly kind: "null" }
  | { readonly kind: "boolean" }
  | { readonly kind: "number" }
  | { readonly kind: "string" }
  | { readonly kind: "date" }
  | { readonly kind: "form-data" }
  | { readonly kind: "url-search-params" }
  | { readonly kind: "literal"; readonly value: null | boolean | number | string }
  | { readonly kind: "array"; readonly element: TransportValueContract }
  | { readonly kind: "tuple"; readonly elements: readonly TransportValueContract[] }
  | {
      readonly kind: "object";
      readonly fields: Readonly<Record<string, TransportValueContract>>;
      /** Field names that may be absent or explicitly undefined. All others are required. */
      readonly optional?: readonly string[];
    }
  | { readonly kind: "union"; readonly variants: readonly TransportValueContract[] };

/** Positional argument contract with a closed optional suffix and an optional rest tail. */
export interface TransportTupleContract {
  readonly elements: readonly TransportValueContract[];
  /** First optional position; absent means every position is required. */
  readonly optionalFrom?: number;
  /**
   * Contract of every argument past `elements` (a rest parameter); each such argument is optional.
   * Absent means no argument past `elements`.
   */
  readonly rest?: TransportValueContract;
}

export interface ServerCallableEffectsContract {
  readonly direct: readonly string[];
  readonly transitive: readonly string[];
}

export interface ServerCallableAuthorizationContract {
  readonly narrowing: readonly string[];
}

export interface ServerCallableExecutionContract {
  readonly vehicle: "interpreted-rpc-shell";
  readonly meteringPolicy: string;
  /**
   * Present on an immediate callable: its collection operations commit alone, it runs at most once,
   * and a failure keeps its writes. Absent means one transaction around the whole call.
   */
  readonly commit?: "autocommit";
}

/**
 * Artifact-level program/activation pins. One artifact carries one pair for all of its callables;
 * callable contracts do not repeat it.
 */
export interface ServerCallablePinsContract {
  readonly programId: string;
  readonly activationId: string;
}

/**
 * Graph-derived callable declaration data. Not an authored object authors mint.
 * This package models the type; derivation lives in graph/project service.
 */
export interface ServerCallableContract {
  readonly callableId: string;
  readonly version: string;
  readonly args: TransportTupleContract;
  readonly result: TransportValueContract;
  /** Stable human/meaning label; not a dispatch key. */
  readonly meaning: string;
  /** Complete graph-derived effect projection, split by call-graph depth. */
  readonly effects: ServerCallableEffectsContract;
  /** Host-enforced narrowing axes. */
  readonly authorization: ServerCallableAuthorizationContract;
  /** V0.1's admitted execution adapter and its fixed metering policy. */
  readonly execution: ServerCallableExecutionContract;
}

declare const serverFunctionRefBrand: unique symbol;

/**
 * Opaque client reference to an admitted callable. Carries no handler body,
 * route, network handle, ctx, tenant, principal, scope, credential, program/
 * version selector, or minting authority. App code cannot
 * manufacture, enumerate, persist, retarget, or inspect it.
 */
export type ServerFunctionRef<
  Args extends readonly unknown[] = readonly unknown[],
  Result = unknown,
> = {
  readonly [serverFunctionRefBrand]: {
    readonly args: Args;
    readonly result: Result;
  };
};

export interface ServerFunctionRefMeta {
  readonly callableId: string;
  readonly version: string;
}

const REF_META = new WeakMap<object, ServerFunctionRefMeta>();
const REF_PROTO: object = Object.freeze(Object.create(null) as object);

/**
 * Host-only mint. Not a public app constructor — only the trusted host (and
 * test fakes) may issue refs. Exported for host/testing composition.
 */
export function mintServerFunctionRef<
  Args extends readonly unknown[] = readonly unknown[],
  Result = unknown,
>(meta: ServerFunctionRefMeta): ServerFunctionRef<Args, Result> {
  if (typeof meta.callableId !== "string" || meta.callableId.length === 0) {
    throw new Error("mintServerFunctionRef: callableId required");
  }
  if (typeof meta.version !== "string" || meta.version.length === 0) {
    throw new Error("mintServerFunctionRef: version required");
  }
  const ref = Object.freeze(Object.create(REF_PROTO) as object);
  REF_META.set(ref, Object.freeze({ callableId: meta.callableId, version: meta.version }));
  return ref as ServerFunctionRef<Args, Result>;
}

/**
 * Boolean membership predicate: true iff `value` is a live host-minted ref.
 *
 * Stays on the public `.` barrel by design. Callers may not *manufacture* a ref
 * or *inspect its internals/meta* (`serverFunctionRefMeta` lives on `./host`).
 * A boolean "is this a live ref" guard that returns **no** internal data keeps
 * that rule — it is a membership check, not meta extraction.
 */
export function isServerFunctionRef(value: unknown): value is ServerFunctionRef {
  return typeof value === "object" && value !== null && REF_META.has(value);
}

/** Resolve host-private meta; returns undefined for forgeries. */
export function serverFunctionRefMeta(value: unknown): ServerFunctionRefMeta | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  return REF_META.get(value);
}

/** Structural validation of a callable contract shape (not source parsing). */
export type CallableContractValidation =
  | { readonly ok: true; readonly contract: ServerCallableContract }
  | { readonly ok: false; readonly reason: string; readonly path?: readonly string[] };

const TOP_LEVEL_KEYS = new Set([
  "callableId",
  "version",
  "meaning",
  "args",
  "result",
  "effects",
  "authorization",
  "execution",
]);

const EFFECT_KEYS = new Set(["direct", "transitive"]);
const AUTHORIZATION_KEYS = new Set(["narrowing"]);
const EXECUTION_KEYS = new Set(["vehicle", "meteringPolicy", "commit"]);

/**
 * Own-enumerable data-property inventory for a plain object used as a
 * contract shape. Refuses accessors, symbols, non-enumerable, non-plain,
 * and (via walker) exotic host objects.
 */
function inspectContractObject(
  value: unknown,
  path: readonly string[],
  allowedKeys: ReadonlySet<string> | "any-string",
  walkOptions?: TransportWalkOptions,
):
  | { ok: true; obj: Record<string, unknown> }
  | { ok: false; reason: string; path?: readonly string[] } {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return { ok: false, reason: "contract-not-object", path };
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) {
    return { ok: false, reason: "contract-exotic", path };
  }
  // Portable walker on this node only for accessors/symbols/non-enum — but
  // nested field contracts may contain nested objects that are not transport
  // values (they are schema nodes). Walk leaf-by-leaf via inspectOwnDataKeys.
  const symbols = Object.getOwnPropertySymbols(value);
  if (symbols.length > 0) {
    return { ok: false, reason: "contract-unsupported-key", path: [...path, String(symbols[0])] };
  }
  if (walkOptions?.isExotic?.(value as object)) {
    return { ok: false, reason: "contract-exotic", path };
  }
  const names = Object.getOwnPropertyNames(value);
  const obj = value as Record<string, unknown>;
  for (const name of names) {
    if (allowedKeys !== "any-string" && name === "__proto__") {
      return { ok: false, reason: "forbidden-key", path: [...path, name] };
    }
    const desc = Object.getOwnPropertyDescriptor(value, name);
    if (!desc) continue;
    if (typeof desc.get === "function" || typeof desc.set === "function") {
      return { ok: false, reason: "contract-accessor", path: [...path, name] };
    }
    // Contracts are closed schema records, not authored optional data values.
    if (desc.value === undefined) {
      return { ok: false, reason: "contract-unsupported-value", path: [...path, name] };
    }
    if (!desc.enumerable) {
      return { ok: false, reason: "contract-non-enumerable", path: [...path, name] };
    }
    if (allowedKeys !== "any-string" && !allowedKeys.has(name)) {
      return { ok: false, reason: "contract-unknown-key", path: [...path, name] };
    }
  }
  return { ok: true, obj };
}

/**
 * Validate a graph-derived callable contract shape: exact own-enumerable
 * data-property schemas. Rejects `element` on non-array kinds, bad optional
 * entries, accessors, and exotic/Proxy-backed shapes (portable checks; see
 * transport-walk residual risk for transparent Proxy). Deep-copies+freezes
 * the accepted contract (does not freeze the caller's graph).
 */
export function validateCallableContract(
  value: unknown,
  walkOptions?: TransportWalkOptions,
): CallableContractValidation {
  try {
    return validateCallableContractInternal(value, walkOptions);
  } catch {
    return { ok: false, reason: "contract-exotic", path: [] };
  }
}

function validateCallableContractInternal(
  value: unknown,
  walkOptions?: TransportWalkOptions,
): CallableContractValidation {
  const structural = walkTransportValue(value, [], walkOptions);
  if (!structural.ok) {
    return {
      ok: false,
      reason: structural.reason === "cycle" ? "contract-cycle" : `contract-${structural.reason}`,
      ...(structural.path ? { path: structural.path } : {}),
    };
  }
  const top = inspectContractObject(value, [], TOP_LEVEL_KEYS, walkOptions);
  if (!top.ok) return top;
  const c = top.obj;

  if (typeof c["callableId"] !== "string" || c["callableId"].length === 0) {
    return { ok: false, reason: "callable-id-required", path: ["callableId"] };
  }
  if (typeof c["version"] !== "string" || c["version"].length === 0) {
    return { ok: false, reason: "version-required", path: ["version"] };
  }
  if (typeof c["meaning"] !== "string") {
    return { ok: false, reason: "meaning-required", path: ["meaning"] };
  }
  const argsCheck = validateTupleContract(c["args"], ["args"], walkOptions);
  if (!argsCheck.ok) return argsCheck;
  const resultCheck = validateValueContractShape(c["result"], ["result"], walkOptions);
  if (!resultCheck.ok) return resultCheck;
  const restNative =
    argsCheck.contract.rest !== undefined &&
    containsNativeTransportContract(argsCheck.contract.rest);
  const nativeIndexes = argsCheck.contract.elements.flatMap((contract, index) =>
    contract.kind === "form-data" ||
    contract.kind === "url-search-params" ||
    contract.kind === "server-function-argument"
      ? [index]
      : containsNativeTransportContract(contract)
        ? [-1]
        : [],
  );
  if (
    nativeIndexes.includes(-1) ||
    nativeIndexes.length > 1 ||
    (nativeIndexes.length === 1 &&
      (restNative || nativeIndexes[0] !== argsCheck.contract.elements.length - 1)) ||
    (argsCheck.contract.rest !== undefined &&
      argsCheck.contract.rest.kind !== "form-data" &&
      argsCheck.contract.rest.kind !== "url-search-params" &&
      argsCheck.contract.rest.kind !== "server-function-argument" &&
      restNative)
  ) {
    return { ok: false, reason: "native-argument-placement", path: ["args", "elements"] };
  }
  if (containsNativeTransportContract(resultCheck.contract)) {
    return { ok: false, reason: "native-result-unsupported", path: ["result"] };
  }
  if (!Object.prototype.hasOwnProperty.call(c, "effects")) {
    return { ok: false, reason: "effects-required", path: ["effects"] };
  }
  const effectsCheck = validateEffectsContract(c["effects"], ["effects"], walkOptions);
  if (!effectsCheck.ok) return effectsCheck;
  if (!Object.prototype.hasOwnProperty.call(c, "authorization")) {
    return {
      ok: false,
      reason: "authorization-required",
      path: ["authorization"],
    };
  }
  const authorizationCheck = validateAuthorizationContract(
    c["authorization"],
    ["authorization"],
    walkOptions,
  );
  if (!authorizationCheck.ok) return authorizationCheck;
  if (!Object.prototype.hasOwnProperty.call(c, "execution")) {
    return { ok: false, reason: "execution-required", path: ["execution"] };
  }
  const executionCheck = validateExecutionContract(c["execution"], ["execution"], walkOptions);
  if (!executionCheck.ok) return executionCheck;

  // Deep-copy+freeze accepted contract (never freeze the caller's graph).
  return {
    ok: true,
    contract: deepCopyAndFreezeContract({
      callableId: c["callableId"] as string,
      version: c["version"] as string,
      meaning: c["meaning"] as string,
      args: argsCheck.contract,
      result: resultCheck.contract,
      effects: effectsCheck.contract,
      authorization: authorizationCheck.contract,
      execution: executionCheck.contract,
    }),
  };
}

function containsNativeTransportContract(contract: TransportValueContract): boolean {
  switch (contract.kind) {
    case "form-data":
    case "url-search-params":
    case "server-function-argument":
      return true;
    case "array":
      return containsNativeTransportContract(contract.element);
    case "tuple":
      return contract.elements.some(containsNativeTransportContract);
    case "object":
      return Object.values(contract.fields).some(containsNativeTransportContract);
    case "union":
      return contract.variants.some(containsNativeTransportContract);
    default:
      return false;
  }
}

function deepCopyAndFreezeContract(contract: ServerCallableContract): ServerCallableContract {
  return Object.freeze({
    callableId: contract.callableId,
    version: contract.version,
    meaning: contract.meaning,
    args: Object.freeze({
      elements: Object.freeze(contract.args.elements.map((el) => deepCopyValueContract(el))),
      ...(contract.args.optionalFrom === undefined
        ? {}
        : { optionalFrom: contract.args.optionalFrom }),
      ...(contract.args.rest === undefined
        ? {}
        : { rest: deepCopyValueContract(contract.args.rest) }),
    }),
    result: deepCopyValueContract(contract.result),
    effects: Object.freeze({
      direct: Object.freeze([...contract.effects.direct]),
      transitive: Object.freeze([...contract.effects.transitive]),
    }),
    authorization: Object.freeze({
      narrowing: Object.freeze([...contract.authorization.narrowing]),
    }),
    execution: Object.freeze({
      vehicle: contract.execution.vehicle,
      meteringPolicy: contract.execution.meteringPolicy,
      ...(contract.execution.commit === undefined ? {} : { commit: contract.execution.commit }),
    }),
  });
}

export type TransportContractValidation =
  | { readonly ok: true; readonly contract: TransportValueContract }
  | { readonly ok: false; readonly reason: string; readonly path?: readonly string[] };

/**
 * Defensive accept-time snapshot for callers that enter below OperationHost.
 * This is intentionally an internal module export, not part of the public
 * package barrel.
 */
export function copyAndFreezeTransportValueContract(
  value: unknown,
  walkOptions?: TransportWalkOptions,
): TransportContractValidation {
  try {
    const structural = walkTransportValue(value, [], walkOptions);
    if (!structural.ok) {
      return {
        ok: false,
        reason: structural.reason === "cycle" ? "contract-cycle" : `contract-${structural.reason}`,
        ...(structural.path ? { path: structural.path } : {}),
      };
    }
    const checked = validateValueContractShape(value, [], walkOptions);
    if (!checked.ok) return checked;
    return { ok: true, contract: deepCopyValueContract(checked.contract) };
  } catch {
    return { ok: false, reason: "contract-exotic", path: [] };
  }
}

type ContractShapeFailure = {
  readonly ok: false;
  readonly reason: string;
  readonly path?: readonly string[];
};

function validateSemanticIdList(
  value: unknown,
  path: readonly string[],
  walkOptions: TransportWalkOptions | undefined,
): { ok: true; values: readonly string[] } | ContractShapeFailure {
  if (!Array.isArray(value)) {
    return { ok: false, reason: "semantic-id-list-required", path };
  }
  const walked = walkTransportValue(value, path, walkOptions);
  if (!walked.ok) {
    return {
      ok: false,
      reason: "semantic-id-list-exotic",
      path: walked.path ?? path,
    };
  }
  const values: string[] = [];
  for (let i = 0; i < value.length; i++) {
    const item = value[i];
    if (typeof item !== "string" || item.length === 0) {
      return {
        ok: false,
        reason: "semantic-id-invalid",
        path: [...path, String(i)],
      };
    }
    values.push(item);
  }
  return { ok: true, values };
}

function validateEffectsContract(
  value: unknown,
  path: readonly string[],
  walkOptions: TransportWalkOptions | undefined,
): { ok: true; contract: ServerCallableEffectsContract } | ContractShapeFailure {
  const checked = inspectContractObject(value, path, EFFECT_KEYS, walkOptions);
  if (!checked.ok) return checked;
  const direct = validateSemanticIdList(checked.obj["direct"], [...path, "direct"], walkOptions);
  if (!direct.ok) return direct;
  const transitive = validateSemanticIdList(
    checked.obj["transitive"],
    [...path, "transitive"],
    walkOptions,
  );
  if (!transitive.ok) return transitive;
  return {
    ok: true,
    contract: { direct: direct.values, transitive: transitive.values },
  };
}

function validateAuthorizationContract(
  value: unknown,
  path: readonly string[],
  walkOptions: TransportWalkOptions | undefined,
): { ok: true; contract: ServerCallableAuthorizationContract } | ContractShapeFailure {
  const checked = inspectContractObject(value, path, AUTHORIZATION_KEYS, walkOptions);
  if (!checked.ok) return checked;
  const narrowing = validateSemanticIdList(
    checked.obj["narrowing"],
    [...path, "narrowing"],
    walkOptions,
  );
  if (!narrowing.ok) return narrowing;
  return {
    ok: true,
    contract: { narrowing: narrowing.values },
  };
}

function validateExecutionContract(
  value: unknown,
  path: readonly string[],
  walkOptions: TransportWalkOptions | undefined,
): { ok: true; contract: ServerCallableExecutionContract } | ContractShapeFailure {
  const checked = inspectContractObject(value, path, EXECUTION_KEYS, walkOptions);
  if (!checked.ok) return checked;
  if (checked.obj["vehicle"] !== "interpreted-rpc-shell") {
    return {
      ok: false,
      reason: "execution-vehicle-invalid",
      path: [...path, "vehicle"],
    };
  }
  if (
    typeof checked.obj["meteringPolicy"] !== "string" ||
    checked.obj["meteringPolicy"].length === 0
  ) {
    return {
      ok: false,
      reason: "metering-policy-required",
      path: [...path, "meteringPolicy"],
    };
  }
  if (checked.obj["commit"] !== undefined && checked.obj["commit"] !== "autocommit") {
    return {
      ok: false,
      reason: "execution-commit-invalid",
      path: [...path, "commit"],
    };
  }
  return {
    ok: true,
    contract: {
      vehicle: "interpreted-rpc-shell",
      meteringPolicy: checked.obj["meteringPolicy"],
      ...(checked.obj["commit"] === undefined ? {} : { commit: "autocommit" as const }),
    },
  };
}

function deepCopyValueContract(c: TransportValueContract): TransportValueContract {
  switch (c.kind) {
    case "array":
      return Object.freeze({
        kind: "array" as const,
        element: deepCopyValueContract(c.element),
      });
    case "tuple":
      return Object.freeze({
        kind: "tuple" as const,
        elements: Object.freeze(c.elements.map((el) => deepCopyValueContract(el))),
      });
    case "object": {
      const fields: Record<string, TransportValueContract> = Object.create(null);
      for (const [k, field] of Object.entries(c.fields)) {
        fields[k] = deepCopyValueContract(field);
      }
      return Object.freeze({
        kind: "object" as const,
        fields: Object.freeze(fields),
        ...(c.optional ? { optional: Object.freeze([...c.optional]) as readonly string[] } : {}),
      });
    }
    case "union":
      return Object.freeze({
        kind: "union" as const,
        variants: Object.freeze(c.variants.map((v) => deepCopyValueContract(v))),
      });
    case "literal":
      return Object.freeze({ kind: "literal" as const, value: c.value });
    default:
      return Object.freeze({ kind: c.kind });
  }
}

function validateTupleContract(
  value: unknown,
  path: readonly string[],
  walkOptions: TransportWalkOptions | undefined,
):
  | { ok: true; contract: TransportTupleContract }
  | { ok: false; reason: string; path?: readonly string[] } {
  const obj = inspectContractObject(
    value,
    path,
    new Set(["elements", "optionalFrom", "rest"]),
    walkOptions,
  );
  if (!obj.ok) {
    return {
      ok: false,
      reason: obj.reason === "contract-not-object" ? "tuple-contract-not-object" : obj.reason,
      path: obj.path ?? path,
    };
  }
  const t = obj.obj;
  if (!Array.isArray(t["elements"])) {
    return { ok: false, reason: "tuple-elements-required", path: [...path, "elements"] };
  }
  if (
    Object.hasOwn(t, "optionalFrom") &&
    (typeof t["optionalFrom"] !== "number" ||
      !Number.isInteger(t["optionalFrom"]) ||
      t["optionalFrom"] < 0 ||
      t["optionalFrom"] >= t["elements"].length)
  ) {
    return { ok: false, reason: "tuple-optional-bound", path: [...path, "optionalFrom"] };
  }
  // Array extras / accessors via walker on the elements array.
  const arrWalk = walkTransportValue(t["elements"], [...path, "elements"], walkOptions);
  if (!arrWalk.ok) {
    return {
      ok: false,
      reason: "tuple-elements-exotic",
      path: arrWalk.path ?? [...path, "elements"],
    };
  }
  const elements: TransportValueContract[] = [];
  for (let i = 0; i < (t["elements"] as unknown[]).length; i++) {
    const el = validateValueContractShape(
      (t["elements"] as unknown[])[i],
      [...path, "elements", String(i)],
      walkOptions,
    );
    if (!el.ok) return el;
    elements.push(el.contract);
  }
  let rest: TransportValueContract | undefined;
  if (Object.hasOwn(t, "rest")) {
    const checked = validateValueContractShape(t["rest"], [...path, "rest"], walkOptions);
    if (!checked.ok) return checked;
    rest = checked.contract;
  }
  return {
    ok: true,
    contract: {
      elements,
      ...(t["optionalFrom"] === undefined ? {} : { optionalFrom: t["optionalFrom"] as number }),
      ...(rest === undefined ? {} : { rest }),
    },
  };
}

function validateValueContractShape(
  value: unknown,
  path: readonly string[],
  walkOptions: TransportWalkOptions | undefined,
):
  | { ok: true; contract: TransportValueContract }
  | { ok: false; reason: string; path?: readonly string[] } {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return { ok: false, reason: "value-contract-not-object", path };
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) {
    return { ok: false, reason: "contract-exotic", path };
  }
  if (walkOptions?.isExotic?.(value as object)) {
    return { ok: false, reason: "contract-exotic", path };
  }

  const symbols = Object.getOwnPropertySymbols(value);
  if (symbols.length > 0) {
    return {
      ok: false,
      reason: "contract-unsupported-key",
      path: [...path, String(symbols[0])],
    };
  }

  const names = Object.getOwnPropertyNames(value);
  const v = value as Record<string, unknown>;
  for (const name of names) {
    if (name === "__proto__") {
      return { ok: false, reason: "forbidden-key", path: [...path, name] };
    }
    const desc = Object.getOwnPropertyDescriptor(value, name);
    if (!desc) continue;
    if (typeof desc.get === "function" || typeof desc.set === "function") {
      return { ok: false, reason: "contract-accessor", path: [...path, name] };
    }
    // Contracts are closed schema records, not authored optional data values.
    if (desc.value === undefined) {
      return { ok: false, reason: "contract-unsupported-value", path: [...path, name] };
    }
    if (!desc.enumerable) {
      return { ok: false, reason: "contract-non-enumerable", path: [...path, name] };
    }
  }

  const kind = v["kind"];
  if (typeof kind !== "string") {
    return { ok: false, reason: "unknown-contract-kind", path: [...path, "kind"] };
  }

  // Exact key sets per kind — reject `element` on non-array, etc.
  const allowedByKind: Record<string, ReadonlySet<string>> = {
    canonical: new Set(["kind"]),
    "server-function-argument": new Set(["kind"]),
    null: new Set(["kind"]),
    boolean: new Set(["kind"]),
    number: new Set(["kind"]),
    string: new Set(["kind"]),
    date: new Set(["kind"]),
    "form-data": new Set(["kind"]),
    "url-search-params": new Set(["kind"]),
    literal: new Set(["kind", "value"]),
    array: new Set(["kind", "element"]),
    tuple: new Set(["kind", "elements"]),
    object: new Set(["kind", "fields", "optional"]),
    union: new Set(["kind", "variants"]),
  };
  const allowed = allowedByKind[kind];
  if (!allowed) {
    return { ok: false, reason: "unknown-contract-kind", path: [...path, "kind"] };
  }
  for (const name of names) {
    if (!allowed.has(name)) {
      return { ok: false, reason: "contract-unknown-key", path: [...path, name] };
    }
  }
  // Required keys present.
  if (!names.includes("kind")) {
    return { ok: false, reason: "unknown-contract-kind", path: [...path, "kind"] };
  }

  switch (kind) {
    case "canonical":
    case "server-function-argument":
    case "null":
    case "boolean":
    case "number":
    case "string":
    case "date":
    case "form-data":
    case "url-search-params":
      return { ok: true, contract: { kind } };
    case "literal": {
      const lit = v["value"];
      if (
        lit !== null &&
        typeof lit !== "boolean" &&
        typeof lit !== "number" &&
        typeof lit !== "string"
      ) {
        return { ok: false, reason: "literal-value-invalid", path: [...path, "value"] };
      }
      if (typeof lit === "number" && (!Number.isFinite(lit) || Object.is(lit, -0))) {
        return { ok: false, reason: "literal-value-invalid", path: [...path, "value"] };
      }
      return {
        ok: true,
        contract: { kind: "literal", value: lit as null | boolean | number | string },
      };
    }
    case "array": {
      if (!Object.prototype.hasOwnProperty.call(v, "element")) {
        return { ok: false, reason: "array-element-required", path: [...path, "element"] };
      }
      const el = validateValueContractShape(v["element"], [...path, "element"], walkOptions);
      if (!el.ok) return el;
      return { ok: true, contract: { kind: "array", element: el.contract } };
    }
    case "tuple": {
      if (!Array.isArray(v["elements"])) {
        return {
          ok: false,
          reason: "tuple-elements-required",
          path: [...path, "elements"],
        };
      }
      const arrWalk = walkTransportValue(v["elements"], [...path, "elements"], walkOptions);
      if (!arrWalk.ok) {
        return {
          ok: false,
          reason: "tuple-elements-exotic",
          path: arrWalk.path ?? [...path, "elements"],
        };
      }
      const elements: TransportValueContract[] = [];
      for (let i = 0; i < (v["elements"] as unknown[]).length; i++) {
        const el = validateValueContractShape(
          (v["elements"] as unknown[])[i],
          [...path, "elements", String(i)],
          walkOptions,
        );
        if (!el.ok) return el;
        elements.push(el.contract);
      }
      return { ok: true, contract: { kind: "tuple", elements } };
    }
    case "object": {
      if (v["fields"] === null || typeof v["fields"] !== "object" || Array.isArray(v["fields"])) {
        return { ok: false, reason: "object-fields-required", path: [...path, "fields"] };
      }
      const fieldsIn = inspectContractObject(
        v["fields"],
        [...path, "fields"],
        "any-string",
        walkOptions,
      );
      if (!fieldsIn.ok) return fieldsIn;
      const fields: Record<string, TransportValueContract> = Object.create(null);
      for (const [k, field] of Object.entries(fieldsIn.obj)) {
        const el = validateValueContractShape(field, [...path, "fields", k], walkOptions);
        if (!el.ok) return el;
        fields[k] = el.contract;
      }
      let optional: string[] | undefined;
      if (v["optional"] !== undefined) {
        if (!Array.isArray(v["optional"])) {
          return {
            ok: false,
            reason: "object-optional-not-array",
            path: [...path, "optional"],
          };
        }
        const optWalk = walkTransportValue(v["optional"], [...path, "optional"], walkOptions);
        if (!optWalk.ok) {
          return {
            ok: false,
            reason: "object-optional-exotic",
            path: optWalk.path ?? [...path, "optional"],
          };
        }
        optional = [];
        const fieldNames = new Set(Object.keys(fields));
        for (let i = 0; i < (v["optional"] as unknown[]).length; i++) {
          const name = (v["optional"] as unknown[])[i];
          if (typeof name !== "string") {
            return {
              ok: false,
              reason: "object-optional-name-invalid",
              path: [...path, "optional", String(i)],
            };
          }
          if (!fieldNames.has(name)) {
            return {
              ok: false,
              reason: "object-optional-unknown-field",
              path: [...path, "optional", String(i)],
            };
          }
          optional.push(name);
        }
      }
      return {
        ok: true,
        contract: {
          kind: "object",
          fields,
          ...(optional ? { optional } : {}),
        },
      };
    }
    case "union": {
      if (!Array.isArray(v["variants"]) || v["variants"].length === 0) {
        return {
          ok: false,
          reason: "union-variants-required",
          path: [...path, "variants"],
        };
      }
      const varWalk = walkTransportValue(v["variants"], [...path, "variants"], walkOptions);
      if (!varWalk.ok) {
        return {
          ok: false,
          reason: "union-variants-exotic",
          path: varWalk.path ?? [...path, "variants"],
        };
      }
      const variants: TransportValueContract[] = [];
      for (let i = 0; i < (v["variants"] as unknown[]).length; i++) {
        const el = validateValueContractShape(
          (v["variants"] as unknown[])[i],
          [...path, "variants", String(i)],
          walkOptions,
        );
        if (!el.ok) return el;
        variants.push(el.contract);
      }
      return { ok: true, contract: { kind: "union", variants } };
    }
    default:
      return { ok: false, reason: "unknown-contract-kind", path: [...path, "kind"] };
  }
}
