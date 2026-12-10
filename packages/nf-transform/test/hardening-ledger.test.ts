/**
 * Hardening-ledger proving tests. Each `describe.skip` is the executable
 * half of a row; deleting `.skip` and going green closes the row.
 * Over-refusals and coverage residuals belong in BACKLOG.
 */
import { describe, test } from "vitest";

/**
 * HRD-010. A signal can be seeded with a
 * function-bearing value, and coercing a read of it during read-plan evaluation
 * invokes that function — so evaluating a declared READ performs the effect:
 *
 *   const [flag, setFlag] = createSignal({ valueOf: () => fetch("/x") });
 *   const gate = createMemo(() => Math.floor(flag()));
 *   const rows = (gate() ? todos() : undefined);
 *
 * Reachable from BOTH reader frames (measured at the whole-branch panel): straight
 * in the plan frame via any coercing operator — `(flag() * 1 > 0
 * ? todos() : undefined)` admits — and inside a memo body via an ambient call.
 * Writing `Math.floor(flag())` directly into the plan refuses, but only because the
 * plan frame allows no member calls; that is not this route being closed.
 *
 * Both admission paths ADMIT this today, on purpose. `fetch`, a second query
 * read, a server invocation, a `db` write and a signal write all reach the same
 * way. The hole PREDATES query read plans — such a signal was already coercible
 * during render (`<Text>{Math.floor(flag())}</Text>`) — read plans only make it
 * reachable from a query read plan.
 *
 * There is NO sound reader-side fix: `Math.floor(flag())` and `count() * 2` are
 * structurally identical and differ only in what the signal HOLDS, which
 * admission cannot know, so refusing the first refuses the canonical
 * enablement form. The sound rule is at the construction and write sites — a
 * reactive value may not carry a function — which is 's remit.
 *
 * Chokepoint EXISTS (`createSignal(init)` and its tuple setter, one construction site
 * and one write site, both already on the admission path) → strength, not
 * structure → FILE. dev-only: `disposable-local` has no hostile
 * author. HUMAN ruled 2026-07-25: file it, do not widen query read plans into
 * signal-declaration admission to close it.
 *
 * WHEN THIS CLOSES: the three `KNOWN OPEN (#168)` characterisation rows in
 * `server-query-nf.test.ts` assert the CURRENT admit and must flip to refusals in
 * the same change. They are the tripwire; these are the obligations.
 */
describe.skip("HRD-010 · a reactive value may not carry a function (backlog #168)", () => {
  test("createSignal(init) refuses a function-bearing initial value", () => {
    // Assert: `const [flag, setFlag] = createSignal({ valueOf: () => fetch("/x") })` refuses at
    // the createSignal Call construction site, with the code mints, on both the
    // single-file and project paths.
  });

  test("the tuple setter refuses a function-bearing value", () => {
    // Assert: the same refusal at the write site, so the initializer check
    // cannot be bypassed by seeding a plain value and setting a hostile one.
  });

  test("the tuple setter refuses a function-bearing value received through props", () => {
    // Assert: `setFlag(props.capability)` refuses too — the author does not
    // need to construct the function-bearing object in the same component.
  });

  test("a read plan gated on a coerced signal no longer reaches an effect", () => {
    // Assert: with the construction-site rule in place, the source in this
    // file's header REFUSES, and the three KNOWN OPEN (#168) rows in
    // server-query-nf.test.ts have been flipped from admit to refuse.
  });
});
