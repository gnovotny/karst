/** Open round-trip mismatches: the property test tolerates these and fails on any other. */
import type { MismatchReport } from "./roundtrip-generator";

/**
 * Open mismatches the sweep found, each with its minimal reproduction (a `test.fails` in
 * `nf-operation-roundtrip.test.ts`) and a shape match on its report (`kinds`, `field`, and the
 * nodes at `at` in `actual` and `expected`). A mismatch outside this list fails the test; an entry
 * goes with its fix. An entry of a `direct` batch only stands while the gate normalizes that batch
 * again, so the executor's NF never reaches it.
 */
const KNOWN_MISMATCHES: readonly {
  readonly name: string;
  readonly matches: (report: MismatchReport) => boolean;
}[] = [
  {
    // Beside a JSX comment the executor's comment row takes the other `printJsxSide` from cold
    // normalization's; `jsxContentSet` makes such a batch `direct`.
    name: "a whitespace-only text beside a JSX comment",
    matches: (report) =>
      report.verification === "direct" &&
      report.field === "sidecar.sourceComments" &&
      report.operations.some(
        (operation) =>
          operation.kind === "jsx.content.set" && /^\s*$/u.test(operation.content.text),
      ),
  },
];

/** The name of the open mismatch `report` is an instance of, if any. */
export function knownMismatch(report: MismatchReport): string | undefined {
  return KNOWN_MISMATCHES.find((known) => known.matches(report))?.name;
}
