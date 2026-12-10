/**
 * Host-issued NF operands. The template filler (`src/template/`) marks the
 * fragments it builds; a batch whose every operand is such a fragment skips
 * the final print → normalize verification (covered fills). The
 * registry is package-private: only read-only outcome predicates are
 * re-exported (from the `./nf-operations` subpath), so a caller cannot make
 * arbitrary NF trusted.
 */
import { mapChildren } from "@karst/nf-core";

import type { NfFragmentNodeV1, NfOperandV1, NfOperationsOutcomeV1 } from "./types";

const ISSUED = new WeakSet<object>();

/** Structural deep copy: every atom and child of every kind, frozen. */
function frozenCopy(node: NfFragmentNodeV1): NfFragmentNodeV1 {
  return Object.freeze({
    kind: node.kind,
    atoms: Object.freeze([...node.atoms]),
    children: Object.freeze(mapChildren(node, frozenCopy)),
    ...(node.exported === true ? { exported: true as const } : {}),
    ...(node.defaultExport === true ? { defaultExport: true as const } : {}),
  });
}

/** @internal Issue a fill fragment as a trusted operand. The nodes are copied and frozen. */
export function issueTrustedNfOperandV1(nodes: readonly NfFragmentNodeV1[]): NfOperandV1 {
  const operand = Object.freeze({
    kind: "nf" as const,
    nodes: Object.freeze(nodes.map(frozenCopy)),
  });
  ISSUED.add(operand);
  return operand;
}

/** Whether `operand` is exactly an operand object this package issued. */
export function isTrustedNfOperandV1(operand: NfOperandV1): boolean {
  return typeof operand === "object" && ISSUED.has(operand);
}

const TRUSTED_OUTCOMES = new WeakSet<object>();
const ISSUED_OUTCOMES = new WeakSet<object>();

/** @internal Exact executor results, independently of template qualification. */
export function recordIssuedNfOutcomeV1(
  outcome: Extract<NfOperationsOutcomeV1, { kind: "applied" }>,
): void {
  ISSUED_OUTCOMES.add(outcome);
}

/** A copied result cannot authorize catalog source correspondence. */
export function isIssuedNfOutcomeV1(outcome: NfOperationsOutcomeV1): boolean {
  return outcome.kind === "applied" && ISSUED_OUTCOMES.has(outcome);
}

/** @internal Record an outcome `applyNfOperationsV1` returned with `verification: "trusted"`. */
export function recordTrustedNfOutcomeV1(
  outcome: Extract<NfOperationsOutcomeV1, { kind: "applied" }>,
): void {
  TRUSTED_OUTCOMES.add(outcome);
}

/**
 * Whether `outcome` is exactly an outcome `applyNfOperationsV1` returned as `trusted`: every
 * operand was a host-issued fill fragment. A copy or a hand-built outcome is never trusted, so a
 * caller (the program covered fast path) can rely on it without re-checking the batch.
 */
export function isTrustedNfOutcomeV1(outcome: NfOperationsOutcomeV1): boolean {
  return (
    outcome.kind === "applied" &&
    outcome.verification === "trusted" &&
    TRUSTED_OUTCOMES.has(outcome)
  );
}

const CHECKED_OUTCOMES = new WeakSet<object>();

/** @internal Record an outcome `applyNfOperationsV1` returned with `verification: "checked"`. */
export function recordCheckedNfOutcomeV1(
  outcome: Extract<NfOperationsOutcomeV1, { kind: "applied" }>,
): void {
  CHECKED_OUTCOMES.add(outcome);
}

/**
 * Whether the gate may keep `outcome`'s NF instead of normalizing its written texts again: it is
 * exactly an outcome `applyNfOperationsV1` returned as `trusted` or `checked`. A copy or a
 * hand-built outcome never qualifies, whatever its `verification` says.
 */
export function isKeptNfOutcomeV1(outcome: NfOperationsOutcomeV1): boolean {
  return (
    outcome.kind === "applied" &&
    ((outcome.verification === "trusted" && TRUSTED_OUTCOMES.has(outcome)) ||
      (outcome.verification === "checked" && CHECKED_OUTCOMES.has(outcome)))
  );
}
