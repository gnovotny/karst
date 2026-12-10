/**
 * The structure view's selection across accepted revisions (D13): after the graph basis moves, the
 * selection's whole chain is sent to the rebase route and either moves as one or clears.
 *
 * The chain is the selection's source row first, then every row of its expansion chain, as site
 * addresses read at one graph basis. A reply moves the chain only when every row is `preserve` to
 * exactly one site; the first row that is not clears the whole selection with its outcome, since a
 * source row whose expansion lost a use, or a use whose definition lost the row, names no rendered
 * element any more.
 *
 * A reply is applied only to the request that sent it, at the basis it was sent for: one answered
 * after the graph moved again, or after the person selected something else, is dropped, and the
 * caller sends the current chain for the current basis instead.
 */
import { authoredSiteRefKey, type AuthoredSiteAddress } from "@karst/atlas";
import type { SourceTargetBasisV1 } from "@karst/authoring-surface/source-target-contract";

import type {
  ApplicationProjectionDiagnosticV1,
  ApplicationProjectionRebaseReplyV1,
  ApplicationProjectionRebaseRequestV1,
  ApplicationSiteRebaseV1,
} from "../projection-protocol";
import type { ApplicationReply } from "./application-channel";
import { projectionBasisKey } from "./projection-model";

/** Why a selection cleared: a row's own outcome, or a reply that answered nothing. */
type SelectionRebaseClearReasonV1 =
  | Exclude<ApplicationSiteRebaseV1["outcome"], "preserve">
  | "refused"
  | "unknown";

export type SelectionRebaseDecisionV1 =
  /** Every row moved: `chain` in the same order, at `basis`. */
  | {
      readonly kind: "rebased";
      readonly basis: SourceTargetBasisV1;
      readonly chain: readonly AuthoredSiteAddress[];
    }
  /** The whole selection clears. `site` is the first row that did not move; a refusal carries its diagnostics. */
  | {
      readonly kind: "clear";
      readonly reason: SelectionRebaseClearReasonV1;
      readonly site?: ApplicationSiteRebaseV1;
      readonly diagnostics?: readonly ApplicationProjectionDiagnosticV1[];
      readonly message?: string;
    }
  /** A reply for an older basis or another selection: nothing changes. */
  | { readonly kind: "dropped" };

const sameAddress = (left: AuthoredSiteAddress, right: AuthoredSiteAddress): boolean =>
  left.rosterId === right.rosterId &&
  authoredSiteRefKey(left.ref) === authoredSiteRefKey(right.ref);
const sameChain = (
  left: readonly AuthoredSiteAddress[],
  right: readonly AuthoredSiteAddress[],
): boolean =>
  left.length === right.length &&
  left.every((address, index) => sameAddress(address, right[index]!));
const sameBasis = (left: SourceTargetBasisV1, right: SourceTargetBasisV1): boolean => {
  const key = projectionBasisKey(left);
  return key !== null && key === projectionBasisKey(right);
};

/**
 * Decide what `reply`, answering `sent`, does to the selection whose chain is `chain` now, while the
 * graph is at `current`. `sent` is `{to: current, addresses: chain}` as it was when sent. A reply for
 * another basis or chain than the current ones is dropped.
 */
export function decideSelectionRebaseV1(input: {
  readonly current: SourceTargetBasisV1;
  readonly chain: readonly AuthoredSiteAddress[];
  readonly sent: ApplicationProjectionRebaseRequestV1;
  readonly reply: ApplicationReply<ApplicationProjectionRebaseReplyV1>;
}): SelectionRebaseDecisionV1 {
  const { current, chain, sent, reply } = input;
  if (!sameBasis(sent.to, current) || !sameChain(sent.addresses, chain))
    return Object.freeze({ kind: "dropped" });
  switch (reply.kind) {
    case "refused":
      return Object.freeze({ kind: "clear", reason: "refused", diagnostics: reply.diagnostics });
    case "unavailable":
      return Object.freeze({ kind: "clear", reason: "unavailable" });
    case "unknown":
      return Object.freeze({ kind: "clear", reason: "unknown", message: reply.message });
    case "served":
      break;
  }
  const { basis, sites } = reply.value;
  if (
    !sameBasis(basis, sent.to) ||
    !sameChain(
      sites.map((site) => site.address),
      chain,
    )
  ) {
    return Object.freeze({
      kind: "clear",
      reason: "unknown",
      message: "The rebase reply does not answer the selection it was sent for",
    });
  }
  const next: AuthoredSiteAddress[] = [];
  for (const site of sites) {
    if (site.outcome !== "preserve")
      return Object.freeze({ kind: "clear", reason: site.outcome, site });
    next.push(site.next);
  }
  return Object.freeze({ kind: "rebased", basis, chain: Object.freeze(next) });
}
