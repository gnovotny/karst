// VENDORED (formisch): open-circle/formisch @formisch/solid@1.3.0 @ b294051f719ed8e31b42e267f53e2c40583e1dd3, MIT (see vendor/formisch/LICENSE.md)
import type { MaybeGetter } from "../../types/index";

/**
 * Unwraps a value that may be a getter function.
 *
 * @param value The value or getter to unwrap.
 *
 * @returns The unwrapped value.
 */
export function unwrap<T>(value: MaybeGetter<T>): T;
export function unwrap(value: MaybeGetter<unknown>): unknown {
  if (typeof value === "function") {
    return value();
  }
  return value;
}
