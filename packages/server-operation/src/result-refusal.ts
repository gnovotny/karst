/**
 * KST_SERVER_RESULT_NOT_TRANSPORTABLE: an authored server function returned a value the transport
 * does not carry. The author changes the return value, so it is a user rejection naming the
 * function, the value's path and its type, never a system fault.
 */

import type { TransportValueContract } from "./contracts";
import { HandlerReject } from "./handler-reject";
import { resultValueIssue } from "./result-value";

export const KST_SERVER_RESULT_NOT_TRANSPORTABLE = "KST_SERVER_RESULT_NOT_TRANSPORTABLE" as const;

/** Where a refused result holds the value the transport cannot carry, and what that value is. */
export interface ResultRefusal {
  /** `result`, `result.paid`, `result[0].totals`. */
  readonly path: string;
  /** `Map`, `Set`, `function`, `Order instance`, `undefined`, `circular reference`, … */
  readonly type: string;
  /** The result type the function's declared return type admits at `path`, when it names one. */
  readonly expected?: string;
}

const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;
const INDEX = /^(0|[1-9]\d*)$/;

/** A built-in constructor's own name (`Map`), else `<name> instance`, else `class instance`. */
function instanceType(value: object): string {
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype === null || typeof prototype !== "object") return "class instance";
  const constructor: unknown = Object.getOwnPropertyDescriptor(prototype, "constructor")?.value;
  if (typeof constructor !== "function") return "class instance";
  const name: unknown = Object.getOwnPropertyDescriptor(constructor, "name")?.value;
  if (typeof name !== "string" || name.length === 0) return "class instance";
  return Object.getOwnPropertyDescriptor(globalThis, name)?.value === constructor
    ? name
    : `${name} instance`;
}

function valueType(value: unknown, isExotic: ((value: object) => boolean) | undefined): string {
  switch (typeof value) {
    case "undefined":
    case "function":
    case "symbol":
    case "bigint":
    case "string":
    case "boolean":
      return typeof value;
    case "number":
      return Object.is(value, -0) ? "-0" : Number.isFinite(value) ? "number" : String(value);
    case "object":
      break;
  }
  if (value === null) return "null";
  const object = value;
  if (isExotic?.(object)) return "Proxy";
  if (object instanceof Date) return Number.isFinite(object.getTime()) ? "Date" : "invalid Date";
  if (Array.isArray(object)) {
    return Object.getPrototypeOf(object) === Array.prototype ? "array" : instanceType(object);
  }
  const prototype: unknown = Object.getPrototypeOf(object);
  return prototype === Object.prototype || prototype === null ? "object" : instanceType(object);
}

function holeIndex(array: readonly unknown[]): number | undefined {
  for (let index = 0; index < array.length; index += 1) {
    if (Object.getOwnPropertyDescriptor(array, index) === undefined) return index;
  }
  return undefined;
}

/**
 * The refusal for a result value `failure` names: its path from the validator's string segments,
 * read through own data properties only, the type of the value there, and the declared type at
 * that path when the contract is not the canonical one. The validator stops at the first Proxy
 * `isExotic` detects, so no getter and no detected Proxy's trap runs.
 */
export function resultRefusal(
  value: unknown,
  contract: TransportValueContract,
  failure: { readonly reason: string; readonly path?: readonly string[] },
  isExotic?: (value: object) => boolean,
): ResultRefusal {
  const segments = failure.path ?? [];
  let path = "result";
  let current: unknown = value;
  let type: string | undefined;
  try {
    for (const segment of segments) {
      path +=
        Array.isArray(current) && INDEX.test(segment)
          ? `[${segment}]`
          : IDENTIFIER.test(segment)
            ? `.${segment}`
            : `[${JSON.stringify(segment)}]`;
      const descriptor =
        typeof current === "object" && current !== null
          ? Object.getOwnPropertyDescriptor(current, segment)
          : undefined;
      if (descriptor === undefined) {
        // No own property: a declared field left out, an array's hole, or a symbol key, which
        // the validator names by its `String(symbol)`.
        type =
          failure.reason === "missing-field"
            ? "missing"
            : Array.isArray(current) && INDEX.test(segment)
              ? "hole"
              : "symbol key";
        break;
      }
      if (!("value" in descriptor)) {
        type = "getter";
        break;
      }
      if (!descriptor.enumerable) {
        type = "non-enumerable property";
        break;
      }
      current = descriptor.value;
    }
    // The canonical walk refuses a sparse array as a whole: name its first hole.
    if (type === undefined && Array.isArray(current) && !isExotic?.(current)) {
      const hole = holeIndex(current);
      if (hole !== undefined) {
        path += `[${hole}]`;
        type = "hole";
      }
    }
    type ??= failure.reason === "cycle" ? "circular reference" : valueType(current, isExotic);
  } catch {
    type = "Proxy";
  }
  const expected = resultValueIssue(value, contract, segments).expected;
  return Object.freeze({
    path,
    type,
    ...(contract.kind === "canonical" || expected === "canonical" ? {} : { expected }),
  });
}

/** The user rejection for a refused result of the server function `operation`. */
export function resultNotTransportable(operation: string, refusal: ResultRefusal): HandlerReject {
  return new HandlerReject({
    code: KST_SERVER_RESULT_NOT_TRANSPORTABLE,
    fault: "user",
    repair: { id: "return-plain-data", params: { operation, ...refusal } },
  });
}
