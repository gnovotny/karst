/**
 * Names on the closed constructor roster (`new Error` / `new Date` construct;
 * `Set` / `Map` fail closed at evaluation). Interp binds these in stdlib;
 * admission gates must resolve them as ambient — a name that constructs must
 * also resolve as a free identifier.
 *
 * Identity-constructability lives in `@karst/nf-interpreter/evaluator`'s `CONSTRUCTOR_ROSTER`
 * (a function → name map). This is the NAME half, so "admitted by `new`" and
 * "resolvable as a free name" cannot disagree.
 *
 * Readers (one set, no copies). `resolveBinding` is deliberately not a reader
 * — folding Date into it made `Date.now()` language-bound and broke memo
 * enablement.
 *
 * 1. `planCaptures` consumers (`normalize.ts` `enforceCapturePlanAdmission`
 *    + `collectUnresolved` via `LANGUAGE_VALUE_IDENTS`). Compiled-client
 *    capture/element-reference gates now read the superset
 *    `PINNED_OPEN_CLIENT_AMBIENT_NAMES`, which includes this roster.
 * 2. `authoring/src/module.ts` lifted-body capture (via the pinned open-client set)
 * 3. `nf-transform/src/wire-admission.ts` (via the pinned open-client set)
 * 4. `nf-effects/src/analyze.ts` `ident()` (callable-mode KST_AMBIENT_AUTHORITY_FORBIDDEN)
 * 5. `nf-transform/src/server-operation-admission.ts`
 */
export const CONSTRUCTOR_ROSTER_NAMES: ReadonlySet<string> = new Set([
  "Error",
  "Date",
  "Set",
  "Map",
]);
