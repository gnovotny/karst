import { BROWSER_VALUE_GLOBAL_NAMES } from "./generated/browser-value-globals.gen";

/**
 * Closed lexical-root roster shared by the NF producer and interpreter.
 * These names carry deterministic values supplied by the interpreter; they are
 * not imports, capabilities, or ambient host globals.
 */
export const DETERMINISTIC_STDLIB_GLOBAL_NAMES: ReadonlySet<string> = new Set([
  "undefined",
  "NaN",
  "Infinity",
  "Math",
  "JSON",
  "Number",
  "String",
  "Array",
  "Object",
  "Error",
  "Date",
  "Set",
  "Map",
]);

const LANGUAGE_VALUE_STDLIB_ROOTS: ReadonlySet<string> = new Set(["undefined", "NaN", "Infinity"]);

/**
 * Browser value globals admitted only as compiled open-client ambients: the
 * global values TypeScript declares for the lib set the gate type-checks
 * project source against (`PROJECT_TYPECHECK_LIBS` in `@karst/ts-checker`:
 * ES2022, DOM, DOM.Iterable), generated and checked against the installed
 * libs by `test/browser-value-globals.test.ts`, which lists the exclusions
 * (`eval`, `Function`, language-value atoms, this file's stdlib roster,
 * deprecated declarations and `on*` handler properties). The open client tier
 * permits ordinary browser authority, so a name the gate's type checker
 * resolves as a global value is not an unresolved reference.
 *
 * These names are not interpreter or NF stdlib; program modules read
 * their own exact ambient table instead. Lexical, parameter, and import
 * bindings of the same spelling still win. Type-only TypeAnn atoms are not
 * Ident uses and therefore cannot become runtime captures.
 */
export const PINNED_OPEN_CLIENT_BROWSER_VALUE_NAMES: ReadonlySet<string> = new Set(
  BROWSER_VALUE_GLOBAL_NAMES,
);

/**
 * Pinned open-client ambient object roots plus compiled-client browser
 * value globals. Lexical, parameter, and import bindings of the same spelling
 * still win. Language-value atoms stay off this set because ordinary attribute
 * values such as `value={undefined}` still require the layered namespace;
 * handler-body exemption for those atoms is `LANGUAGE_VALUE_IDENTS` in
 * `@karst/nf-transform`.
 *
 * Capture and element-reference gates read this set after lexical resolution.
 * Only a proven-absent, unshadowed resolution is ambient; a local, import, or
 * parameter of the same spelling keeps ordinary capture and unknown-name
 * behavior. Do not fold it into `resolveBinding` — that made `Date.now()`
 * language-bound and broke memo enablement.
 */
export const PINNED_OPEN_CLIENT_AMBIENT_NAMES: ReadonlySet<string> = new Set([
  ...[...DETERMINISTIC_STDLIB_GLOBAL_NAMES].filter(
    (name) => !LANGUAGE_VALUE_STDLIB_ROOTS.has(name),
  ),
  ...PINNED_OPEN_CLIENT_BROWSER_VALUE_NAMES,
]);

export function isPinnedOpenClientAmbientName(name: string): boolean {
  return PINNED_OPEN_CLIENT_AMBIENT_NAMES.has(name);
}

/**
 * True only when a capture refusal names a pinned open-client ambient that did
 * not resolve. `status === "absent"` is load-bearing: a bound shadow of `JSON`
 * or any other roster spelling is an ordinary lexical capture, not ambient.
 */
export function isUnshadowedPinnedOpenClientAmbientRefusal(refusal: {
  readonly name: string;
  readonly resolution: { readonly status: string };
}): boolean {
  return (
    refusal.resolution.status === "absent" && PINNED_OPEN_CLIENT_AMBIENT_NAMES.has(refusal.name)
  );
}
