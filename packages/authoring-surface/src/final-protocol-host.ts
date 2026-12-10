/** Final protocol capability bag. Selected protocols require only their own ports. */
import type {
  AcceptedSourceSnapshotV1,
  ProjectSnapshotV3,
} from "@karst/authoring/project-authoring-wire";

import type { DatabaseCleanupResultV1 } from "./database-cleanup-contract.js";
import type {
  DataCreateRequestV1,
  DataCreateResultV1,
  DataReadRequestV1,
  DataReadResultV1,
  DataRemoveRequestV1,
  DataSchemaRequestV1,
  DataSchemaResultV1,
  DataUpdateRequestV1,
} from "./data-tools-contract.js";
import type {
  DependencyChangeResultV2,
  DependencyOperationV1,
} from "./dependency-change-contract.js";
import type { ReprintRequestV1, ReprintResultV1 } from "./reprint-contract.js";
import type { CreatedRowsV1 } from "./tool-invocation-context-v1.js";

/**
 * Final protocol capabilities. A protocol definition validates the subset it
 * selects.
 */
export interface ProtocolHost {
  /** Standard Patch/Source Edit over actual project and program source owners. */
  readonly sourceTargetHost?: import("./source-target-tools.js").SourceTargetToolHostV1;
  /**
   * The fetch `bash`'s `curl` uses in place of just-bash's own network layer, which it must replace
   * where that layer cannot run (the browser runtime's guest fetch). It enforces `agent.network` itself.
   * Absent: just-bash enforces it.
   */
  readonly agentFetch?: import("just-bash").SecureFetch;
  /** `photo_search` and `photo_use`; present when the composition has photo search. */
  readonly photoTools?: import("./photo-tools.js").PhotoToolHandlersV1;
  /** Project history observations, annotation changes, viewing and restoration. */
  readonly history?: import("./project-history-contract.js").ProjectHistoryPortV1;
  /** Requests a held preview only. Human consent is never an authored capability. */
  readonly cleanupDatabase?: (cleanupId: string) => Promise<DatabaseCleanupResultV1>;
  /**
   * The data tools, against the active saved revision's collections. Each takes the request as
   * validated for JSON shape and answers with the `data-tools-contract.ts` builders. A coded throw is
   * a refusal with that diagnostic; from `dataCreate` only a user-fault one is, since it must mean
   * nothing was written, and any other throw answers `uncertain` (KST_DATA_CREATE_OUTCOME_UNKNOWN).
   * `dataCreate`'s `recordedIds`, from a replay's call context (`replayRowIds`), are written in
   * place of new ids.
   */
  readonly dataRead?: (request: DataReadRequestV1) => Promise<DataReadResultV1>;
  readonly dataSchema?: (request: DataSchemaRequestV1) => Promise<DataSchemaResultV1>;
  readonly dataCreate?: (
    request: DataCreateRequestV1,
    recordedIds?: readonly string[],
  ) => Promise<DataCreateResultV1>;
  /**
   * Pins the rows `where` selects and holds them on the database cleanup hold. Requests a held
   * preview only, as `cleanupDatabase` does: the person confirms. `createdRows`, from a chat's call
   * context, names the rows that chat created: when it holds every pinned row, they are deleted at
   * once with no hold.
   */
  readonly dataRemove?: (
    request: DataRemoveRequestV1,
    createdRows?: CreatedRowsV1,
  ) => Promise<DatabaseCleanupResultV1>;
  /**
   * Pins the rows `where` selects and holds their change to `data` on the database cleanup hold, as
   * `dataRemove` does: the person confirms, unless `createdRows` holds every pinned row.
   */
  readonly dataUpdate?: (
    request: DataUpdateRequestV1,
    createdRows?: CreatedRowsV1,
  ) => Promise<DatabaseCleanupResultV1>;
  /** Runs one dependency operation through the dependency transaction. */
  readonly dependencyChange?: (
    operation: DependencyOperationV1,
  ) => Promise<DependencyChangeResultV2>;
  /**
   * Program reads, submissions and restore. Composition-level:
   * each request carries its own attachment declaration. The project-service
   * ingress owns admission, generation coordination and the creating-conversation link.
   */
  readonly programs?: import("./program-contract.js").ProgramPortV1;
  /**
   * `attach_program`: attach, update, detach and repair
   * through the project's one attachment succession sequence.
   */
  readonly attachedPrograms?: import("./attached-program-contract.js").AttachedProgramPortV1;
  /** Canonical-print reprint as one ordinary accepted source change. */
  readonly reprint?: (request: ReprintRequestV1) => Promise<ReprintResultV1>;
  readonly acceptedSource?: (
    snapshot?: ProjectSnapshotV3,
  ) => Promise<AcceptedSourceSnapshotV1 | null>;
}

/** Transport-local accepted-mutation classification attached to one response object. */
export type ProtocolHostMutationCompletion =
  | "no-accepted-mutation"
  | "accepted-delivery-required"
  | "held-application"
  | "reconciling-or-unknown";

const mutationCompletionByEnvelope = new WeakMap<object, ProtocolHostMutationCompletion>();

export function rememberProtocolHostMutationCompletion(
  envelope: object,
  completion: ProtocolHostMutationCompletion,
): void {
  mutationCompletionByEnvelope.set(envelope, completion);
}

export function protocolHostMutationCompletionOf(
  envelope: unknown,
): ProtocolHostMutationCompletion | undefined {
  if (envelope === null || typeof envelope !== "object") return undefined;
  return mutationCompletionByEnvelope.get(envelope);
}

export function mutationMovedAcceptedHead(completion: ProtocolHostMutationCompletion): boolean {
  return completion === "accepted-delivery-required" || completion === "held-application";
}
