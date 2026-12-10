/**
 * Karst's rule for a thrown value that is the app's own answer: an ordinary native error, or an
 * instance of an authored subclass of one, with no diagnostic field of its own (`code`, `fault`,
 * `repair`, `thrown`; one holding `undefined` counts as absent) and an own string `message`. The
 * interpreter (`markAuthoredThrow` in `@karst/nf-interpreter`) and an exported app's server runtime
 * (`markAuthoredThrow` in `@karst/db`'s standalone-scope.ts) apply it at an authored `throw`; the
 * compiled marker (module-executor.ts) states the same rule in its generated runtime.
 */

/** Cross-realm Error brand where available; a Proxy is no native error. */
export function isNativeError(value: unknown): boolean {
  const errorIsError = (
    Error as ErrorConstructor & {
      isError?: (candidate: unknown) => boolean;
    }
  ).isError;
  if (errorIsError !== undefined) return errorIsError(value);
  return Object.prototype.toString.call(value) === "[object Error]";
}

/** The answer's name (its own non-empty string `name`, else "Error") and message. */
export interface AuthoredThrowAnswer {
  readonly name: string;
  readonly message: string;
}

/**
 * `value`'s answer when it is one by the rule; `authored` says whether a prototype on its chain
 * belongs to an authored class. Runs no accessor of `value`; a value the walk cannot read is none.
 */
export function authoredThrowAnswer(
  value: unknown,
  authored: (prototype: object | null) => boolean,
): AuthoredThrowAnswer | undefined {
  if (value === null || typeof value !== "object") return undefined;
  try {
    if (!isNativeError(value)) return undefined;
    let prototype = Object.getPrototypeOf(value) as object | null;
    while (authored(prototype)) prototype = Object.getPrototypeOf(prototype) as object | null;
    if (prototype !== Error.prototype) return undefined;
    for (const key of ["code", "fault", "repair", "thrown"]) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (descriptor !== undefined && !("value" in descriptor && descriptor.value === undefined)) {
        return undefined;
      }
    }
    const message = Object.getOwnPropertyDescriptor(value, "message");
    if (message === undefined || !("value" in message) || typeof message.value !== "string") {
      return undefined;
    }
    const own = Object.getOwnPropertyDescriptor(value, "name");
    const name =
      own !== undefined && "value" in own && typeof own.value === "string" && own.value.length > 0
        ? own.value
        : "Error";
    return { name, message: message.value };
  } catch {
    return undefined;
  }
}
