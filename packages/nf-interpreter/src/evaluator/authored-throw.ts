/**
 * The provenance of an authored relaxed `throw`, by identity. A value caught at the entry boundary
 * is the author's only when a `throw` statement marked it here; a package's or built-in's error is
 * not, unless authored code rethrows it. The rule is `authoredThrowAnswer` (`@karst/nf-core`), the
 * compiled marker's (`markAuthoredThrow`, module-executor.ts): an ordinary native error, or an
 * authored subclass of one, with no diagnostic field of its own. The display is taken at the throw,
 * so a later edit of the message cannot reach the page.
 */
import { authoredThrowAnswer, isNativeError } from "@karst/nf-core/authored-throw";

import { isClassMinted } from "./live-brand";

export { isNativeError };

const AUTHORED_THROW_DISPLAYS = new WeakMap<object, string>();

/** Bound on a thrown value's display string. */
const THROWN_DISPLAY_MAX = 4096;

/** Record a host value a relaxed `throw` statement threw. Runs no authored accessor. */
export function markAuthoredThrow(value: unknown): void {
  if (value === null || typeof value !== "object") return;
  AUTHORED_THROW_DISPLAYS.delete(value);
  const answer = authoredThrowAnswer(value, isClassMinted);
  if (answer === undefined) return;
  AUTHORED_THROW_DISPLAYS.set(
    value,
    (answer.message.length > 0 ? `${answer.name}: ${answer.message}` : answer.name).slice(
      0,
      THROWN_DISPLAY_MAX,
    ),
  );
}

/** The display of a value a `throw` statement marked; undefined for any other value. */
export function authoredThrowDisplay(value: unknown): string | undefined {
  return typeof value === "object" && value !== null
    ? AUTHORED_THROW_DISPLAYS.get(value)
    : undefined;
}

const EXTERNAL_THROW_ORIGINS = new WeakMap<object, unknown>();

/** Strict: remember what an external throw was when strict code receives its copy. */
export function recordExternalThrowOrigin(copy: unknown, original: unknown): void {
  if (copy !== null && typeof copy === "object") EXTERNAL_THROW_ORIGINS.set(copy, original);
}

/**
 * Strict: the original of an external throw's copy. Uncaught or rethrown, it leaves as that value,
 * so the entry boundary classifies the external error and not its copy.
 */
export function externalThrowOrigin(value: unknown): { readonly original: unknown } | undefined {
  if (value === null || typeof value !== "object" || !EXTERNAL_THROW_ORIGINS.has(value)) {
    return undefined;
  }
  return { original: EXTERNAL_THROW_ORIGINS.get(value) };
}
