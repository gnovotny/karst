/**
 * Helm's selection rebase behind `/__karst/application/rebase` (D13): site addresses read at one
 * accepted revision, mapped to a later accepted revision `to` with the attachment rebaser, which
 * walks accepted history backwards along each revision's retained correspondence index.
 *
 * `from` is the accepted revision whose roster the addresses name. Each address answers alone:
 * `preserve` with its one site at `to` only when no link broke it; a `break`, a removal, no row,
 * more than one row, a history that cannot be walked or one that cannot be read now is reported as
 * such, never mapped to a nearby site. The rebaser gives one row per path, having merged identical
 * rows of one site, so two rows are ambiguous even when they reach one site by different paths.
 */
import type { AcceptedProjectRevisionV3 } from "@karst/authoring";
import {
  authoredSiteRefKey,
  validateAuthoredSiteAddress,
  type AuthoredSiteAddress,
} from "@karst/atlas";
import {
  APPLICATION_PROJECTION_REBASE_MAX_ADDRESSES_V1,
  parseApplicationProjectionRebaseRequestV1,
  type ApplicationSiteDisconnectedReasonV1,
  type ApplicationSiteRebaseV1,
} from "@karst/helm/projection-protocol";
import { applicationReadRequestShapeErrorV1 } from "@karst/authoring-surface/application-projection-contract";
import {
  ownSourceTargetBasisV1,
  type SourceTargetBasisV1,
} from "@karst/authoring-surface/source-target-contract";
import type {
  AttachmentCorrespondenceHistoryV1,
  AttachmentSiteRebaserV1,
} from "./attachment-correspondence.js";
import { errorDetail } from "@karst/authoring-surface/project-diagnostic";

/** An owned rebase body: a project basis and 1 to 64 addresses of one roster. */
export interface ApplicationSiteRebaseRequestV1 {
  readonly to: Extract<SourceTargetBasisV1, { readonly kind: "project" }>;
  readonly addresses: readonly AuthoredSiteAddress[];
}

export interface ApplicationSiteRebasePortsV1 {
  readonly history: AttachmentCorrespondenceHistoryV1;
  /** The runtime's one rebaser, whose link cache attachments share. */
  readonly rebase: AttachmentSiteRebaserV1;
}

const PROJECT = Object.freeze({ kind: "project" as const });

/**
 * Own a rebase body: its envelope (KST_SOURCE_REQUEST_INVALID `request-shape`), `to` as a project basis, each address,
 * and one `rosterId` across them.
 */
export function ownApplicationSiteRebaseV1(value: unknown): ApplicationSiteRebaseRequestV1 {
  let envelope: ReturnType<typeof parseApplicationProjectionRebaseRequestV1>;
  try {
    envelope = parseApplicationProjectionRebaseRequestV1(value);
  } catch {
    throw applicationReadRequestShapeErrorV1(
      `A selection rebase takes {to, addresses}, addresses 1 to ${String(APPLICATION_PROJECTION_REBASE_MAX_ADDRESSES_V1)} site addresses`,
    );
  }
  let to: SourceTargetBasisV1;
  try {
    to = ownSourceTargetBasisV1(envelope.to, PROJECT);
  } catch (error) {
    throw applicationReadRequestShapeErrorV1(
      `to must be the basis a projection read returned: ${errorDetail(error)}`,
      "to",
      "a project basis",
    );
  }
  const addresses = envelope.addresses.map((raw, index) => {
    let address: AuthoredSiteAddress;
    try {
      address = validateAuthoredSiteAddress(raw);
    } catch (error) {
      throw applicationReadRequestShapeErrorV1(
        `addresses[${String(index)}] is not a site address: ${errorDetail(error)}`,
        `addresses[${String(index)}]`,
        "a site address application_read lists",
      );
    }
    return address;
  });
  const rosterId = addresses[0]!.rosterId;
  const other = addresses.findIndex((address) => address.rosterId !== rosterId);
  if (other >= 0) {
    throw applicationReadRequestShapeErrorV1(
      "A selection rebase takes addresses read at one revision: every rosterId must be the same",
      `addresses[${String(other)}].rosterId`,
      rosterId,
    );
  }
  return Object.freeze({
    to: to as ApplicationSiteRebaseRequestV1["to"],
    addresses: Object.freeze(addresses),
  });
}

type Pairing = Extract<
  Awaited<ReturnType<AttachmentSiteRebaserV1>>,
  { readonly kind: "paired" }
>["correspondence"];

/** One address's outcome from the rows the rebaser paired it with. */
function siteOf(
  address: AuthoredSiteAddress,
  to: AcceptedProjectRevisionV3,
  rows: Pairing["authoredSites"],
): ApplicationSiteRebaseV1 {
  const key = authoredSiteRefKey(address.ref);
  const own = rows.filter(
    (row): row is Exclude<typeof row, { readonly kind: "add" }> =>
      row.kind !== "add" && authoredSiteRefKey(row.previous) === key,
  );
  if (own.length > 1) return Object.freeze({ address, outcome: "ambiguous" });
  const [only] = own;
  if (only === undefined) return Object.freeze({ address, outcome: "missing" });
  if (only.kind === "remove") return Object.freeze({ address, outcome: "remove" });
  if (only.kind === "break") return Object.freeze({ address, outcome: "break" });
  return Object.freeze({
    address,
    outcome: "preserve",
    next: Object.freeze({ rosterId: to.authoredSites.rosterId, ref: only.next }),
  });
}

/**
 * Rebase `request.addresses` to `request.to`. A `to` or roster that is not accepted history is
 * `disconnected` (`history-absent`); a held read is `unavailable`. A corrupt retained index throws
 * its coded KST_HISTORY_INTEGRITY_FAILED.
 */
export async function rebaseApplicationSitesV1(
  ports: ApplicationSiteRebasePortsV1,
  request: ApplicationSiteRebaseRequestV1,
): Promise<readonly ApplicationSiteRebaseV1[]> {
  const { addresses } = request;
  const every = (
    site:
      | { readonly outcome: "unavailable" }
      | { readonly outcome: "disconnected"; readonly reason: ApplicationSiteDisconnectedReasonV1 },
  ) => Object.freeze(addresses.map((address) => Object.freeze({ address, ...site })));
  const target = await ports.history.loadAcceptedRevision(request.to.snapshot.accepted);
  if (target.kind === "held") return every({ outcome: "unavailable" });
  if (target.kind !== "loaded") return every({ outcome: "disconnected", reason: "history-absent" });
  const origin = await ports.history.loadAuthoredSiteRoster(addresses[0]!.rosterId);
  if (origin.kind === "held") return every({ outcome: "unavailable" });
  if (origin.kind !== "loaded") return every({ outcome: "disconnected", reason: "history-absent" });
  const to = target.value;
  // Each distinct site once: the rows of one key are then one ref's paths.
  const refs = [
    ...new Map(addresses.map((address) => [authoredSiteRefKey(address.ref), address.ref])).values(),
  ];
  const rebased = await ports.rebase({ from: origin.value, to, refs });
  if (rebased.kind === "unavailable") return every({ outcome: "unavailable" });
  if (rebased.kind === "disconnected") {
    // The walk here has no step bound.
    if (rebased.reason === "step-limit")
      throw new TypeError("An unbounded selection rebase reported a step limit");
    return every({ outcome: "disconnected", reason: rebased.reason });
  }
  return Object.freeze(
    addresses.map((address) => siteOf(address, to, rebased.correspondence.authoredSites)),
  );
}
