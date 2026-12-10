/**
 * Browser transport of the Structure tab (`docs/specs/helm.md#browser-routes`): the read, graph,
 * element, catalog, check, write and selection rebase routes, over `application-channel.ts`. A check
 * saves nothing, so any refusal of it, a 500 included, is `refused`. A served write is saved,
 * unchanged or `confirmation-required` (nothing saved; the reply carries what to confirm).
 */
import {
  APPLICATION_PROJECTION_PATHS_V1,
  type ApplicationCatalogQueryV1,
  type ApplicationElementAddressV1,
  type ApplicationProjectionCatalogReplyV1,
  type ApplicationProjectionCheckReplyV1,
  type ApplicationProjectionCheckRequestV1,
  type ApplicationProjectionConfirmationV1,
  type ApplicationProjectionElementReplyV1,
  type ApplicationProjectionGraphReplyV1,
  type ApplicationProjectionReadReplyV1,
  type ApplicationProjectionReadRequestV1,
  type ApplicationProjectionRebaseReplyV1,
  type ApplicationProjectionRebaseRequestV1,
  type ApplicationProjectionWriteOutcomeV1,
  type ApplicationProjectionWriteRequestV1,
} from "../projection-protocol";
import {
  APPLICATION_PAGE,
  applicationSender,
  type ApplicationChannelOptions,
  type ApplicationReply,
} from "./application-channel";

export interface ProjectionChannel {
  /** The whole graph at the accepted head with every area diagnostic. */
  graph(): Promise<ApplicationReply<ApplicationProjectionGraphReplyV1>>;
  /** `application_read`'s arguments without `target`, cursors as earlier results gave them. */
  read(
    request: ApplicationProjectionReadRequestV1["request"],
  ): Promise<ApplicationReply<ApplicationProjectionReadReplyV1>>;
  /** The facts of one element at the accepted head, by an address a read listed. */
  element(
    address: ApplicationElementAddressV1,
  ): Promise<ApplicationReply<ApplicationProjectionElementReplyV1>>;
  /** One catalog read at the accepted head. */
  catalog(
    query: ApplicationCatalogQueryV1,
  ): Promise<ApplicationReply<ApplicationProjectionCatalogReplyV1>>;
  /** Whether the executor and the host guards accept one move at `basis`; nothing is saved. */
  check(
    request: ApplicationProjectionCheckRequestV1,
  ): Promise<ApplicationReply<ApplicationProjectionCheckReplyV1>>;
  write(
    request: ApplicationProjectionWriteRequestV1,
  ): Promise<ApplicationReply<ApplicationProjectionWriteOutcomeV1>>;
  /** Site addresses of one revision mapped to the later accepted revision `to` (`decideSelectionRebaseV1`). */
  rebase(
    request: ApplicationProjectionRebaseRequestV1,
  ): Promise<ApplicationReply<ApplicationProjectionRebaseReplyV1>>;
}

/** What a `confirmation-required` write asks, in one line. */
export const projectionConfirmationText = (
  confirmation: ApplicationProjectionConfirmationV1,
): string =>
  [
    "Nothing was saved: this change needs confirmation",
    ...confirmation.reasons,
    ...(confirmation.misfits?.length
      ? [`${String(confirmation.misfits.length)} row(s) of application data do not fit`]
      : []),
    ...(confirmation.renameQuestions?.length
      ? [`${String(confirmation.renameQuestions.length)} rename question(s)`]
      : []),
  ].join("; ");

export function createProjectionChannel(options: ApplicationChannelOptions): ProjectionChannel {
  const send = applicationSender(options);
  return {
    graph: () => send<ApplicationProjectionGraphReplyV1>(APPLICATION_PROJECTION_PATHS_V1.graph, {}),
    read: (request) =>
      send<ApplicationProjectionReadReplyV1>(APPLICATION_PROJECTION_PATHS_V1.read, { request }),
    element: (address) =>
      send<ApplicationProjectionElementReplyV1>(APPLICATION_PROJECTION_PATHS_V1.element, {
        address,
      }),
    catalog: (query) =>
      send<ApplicationProjectionCatalogReplyV1>(APPLICATION_PROJECTION_PATHS_V1.catalog, { query }),
    check: (request) =>
      send<ApplicationProjectionCheckReplyV1>(APPLICATION_PROJECTION_PATHS_V1.check, request),
    write: (request) =>
      send<ApplicationProjectionWriteOutcomeV1>(APPLICATION_PROJECTION_PATHS_V1.write, request),
    rebase: (request) =>
      send<ApplicationProjectionRebaseReplyV1>(APPLICATION_PROJECTION_PATHS_V1.rebase, request),
  };
}

/** The current shell's channel. */
export function projectionPageChannel(): ProjectionChannel {
  return createProjectionChannel(APPLICATION_PAGE);
}
