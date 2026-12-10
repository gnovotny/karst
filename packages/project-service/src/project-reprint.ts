/**
 * Reprint: replace module files with canonical project print as
 * one ordinary accepted source change through the shared invocation engine.
 *
 * The printed text is `printProject` over the accepted normalized project the
 * host already retains, so each file prints with its source-bound comments;
 * a comment the printer cannot place refuses KST_COMMENT_PLACEMENT_UNSUPPORTED. A file whose
 * printed bytes equal its accepted bytes is not part of the change, so a
 * reprint of canonical files settles unchanged without an accepted record.
 */
import { randomToken } from "@karst/crypto";

import {
  fixProjectChangeDiagnostic,
  type GateDiagnostic,
  type ProjectSnapshotV3,
  type SourceChangeV1,
} from "@karst/authoring/project-authoring-wire";
import type {
  AcceptedProjectHistory,
  NativeAcceptedProjectHistory,
} from "@karst/authoring/project-session";
import {
  parseRevisionMetadataInputV1,
  type RevisionAnnotationV1,
  type RevisionMetadataInputV1,
} from "@karst/authoring/project-history-metadata";
import { canonicalBytewiseCompare, NormalizeError, printProject } from "@karst/nf-transform";
import {
  REPRINT_MAX_CHANGED_FILES_V1,
  ownReprintBatchResultV1,
  ownReprintResultV1,
  type ReprintBatchResultV1,
  type ReprintDeliveryProjectionV1,
  type ReprintRequestV1,
  type ReprintResultV1,
} from "@karst/authoring-surface/reprint-contract";
import { serveRegisteredDiagnosticV1 } from "@karst/authoring-surface/final-authoring-surface";
import type {
  ToolInvocationIdV1,
  ToolInvocationTransportV1,
} from "@karst/authoring-surface/tool-invocation-context-v1";

import type { ProjectAuthoringHostV2 } from "./project-authoring-host.js";
import type {
  FinalAuthoringDeliveryV1,
  FinalAuthoringInvocationEngineV1,
  FinalAuthoringInvocationTerminalV1,
  FinalAuthoringPlanV1,
  FinalAuthoringSupersededDeliveryV1,
} from "./project-authoring-invocation.js";
import { publicAssessmentDiagnosticRowV1 } from "./patch-apply-projection.js";
import { HistoryStateError } from "./project-history-diagnostics.js";

/**
 * Reprint's tool name in the engine's invocation key; a confirmation-required assessment answers
 * without a hold.
 */
export const REPRINT_TOOL_NAME_V1 = "reprint";

const UTF8 = new TextEncoder();

type ReplaceUnit = Extract<
  SourceChangeV1["changes"][number],
  { readonly operation: "replace-source-unit" }
>;

type ReprintPlan =
  | Readonly<{ kind: "changes"; changes: readonly [ReplaceUnit, ...ReplaceUnit[]] }>
  | Readonly<{ kind: "unchanged" }>
  | Readonly<{ kind: "refused"; diagnostic: unknown }>
  | Readonly<{ kind: "held"; diagnostic: unknown }>;

function systemFault(message: string, reason: string): unknown {
  return Object.freeze({
    code: "KST_INTERNAL_FAULT",
    fault: "system",
    message,
    repair: Object.freeze({ id: "report-system-fault", params: Object.freeze({ reason }) }),
  });
}

function refusal(reason: string, observed?: readonly string[]): ReprintPlan {
  return Object.freeze({
    kind: "refused",
    diagnostic: fixProjectChangeDiagnostic({
      reason,
      path: "paths",
      ...(observed === undefined ? {} : { observed }),
    }),
  });
}

function publicDiagnostics(values: readonly unknown[]): readonly GateDiagnostic[] {
  return Object.freeze(
    Array.from(values, (value) =>
      serveRegisteredDiagnosticV1(publicAssessmentDiagnosticRowV1(value)),
    ),
  );
}

function nonemptyDiagnostics(
  values: readonly unknown[],
): readonly [GateDiagnostic, ...GateDiagnostic[]] {
  const owned = publicDiagnostics(values);
  if (owned.length === 0) throw new TypeError("held authoring result requires diagnostics");
  return owned as readonly [GateDiagnostic, ...GateDiagnostic[]];
}

/** The public delivery phases of an accepted reprint; the shared engine verifies correspondence. */
function delivery(
  value: FinalAuthoringDeliveryV1 | FinalAuthoringSupersededDeliveryV1,
): ReprintDeliveryProjectionV1 {
  const source = value.sourceSynchronization;
  const application = value.application;
  const served = value.servedPromotion;
  return Object.freeze({
    sourceSynchronization:
      source.kind === "held"
        ? Object.freeze({
            kind: source.kind,
            acceptedHead: source.acceptedHead,
            diagnostics: nonemptyDiagnostics(source.diagnostics),
          })
        : source.kind === "not-applicable"
          ? Object.freeze({ kind: source.kind })
          : Object.freeze({ kind: source.kind, acceptedHead: source.acceptedHead }),
    application:
      application.kind === "held"
        ? Object.freeze({
            kind: application.kind,
            acceptedHead: application.acceptedHead,
            diagnostics: nonemptyDiagnostics(application.diagnostics),
          })
        : application.kind === "unavailable"
          ? Object.freeze({
              kind: application.kind,
              diagnostics: nonemptyDiagnostics(application.diagnostics),
            })
          : application.kind === "active"
            ? Object.freeze({ kind: application.kind, acceptedHead: application.acceptedHead })
            : Object.freeze({ kind: application.kind }),
    servedPromotion:
      served.kind === "held"
        ? Object.freeze({
            kind: served.kind,
            acceptedHead: served.acceptedHead,
            diagnostics: nonemptyDiagnostics(served.diagnostics),
          })
        : served.kind === "unavailable"
          ? Object.freeze({
              kind: served.kind,
              diagnostics: nonemptyDiagnostics(served.diagnostics),
            })
          : served.kind === "none"
            ? Object.freeze({ kind: served.kind })
            : Object.freeze({ kind: served.kind, acceptedHead: served.acceptedHead }),
  });
}

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  return left.byteLength === right.byteLength && left.every((byte, index) => byte === right[index]);
}

/** Compute the canonical-print change for `paths` (every module when absent) at one accepted snapshot. */
async function planReprint(
  host: Pick<ProjectAuthoringHostV2, "acceptedNormProject">,
  history: Pick<AcceptedProjectHistory, "readSourcePaths">,
  snapshot: ProjectSnapshotV3,
  paths: readonly string[] | undefined,
): Promise<ReprintPlan | Readonly<{ kind: "stale" }>> {
  const inspected = await host.acceptedNormProject(snapshot);
  if (inspected.kind === "stale") return Object.freeze({ kind: "stale" });
  if (inspected.kind !== "available") {
    return Object.freeze({
      kind: "held",
      diagnostic: systemFault(
        "accepted normalized project facts are unavailable for reprint",
        inspected.reason,
      ),
    });
  }
  const project = inspected.project;
  const modules = new Map(project.files.map((file) => [file.path, file]));
  const selected = paths ?? [...modules.keys()].sort(canonicalBytewiseCompare);
  const missing = selected.filter((path) => !modules.has(path));
  if (missing.length > 0)
    return refusal("reprint names a module file the accepted project does not contain", missing);
  if (selected.length === 0) return Object.freeze({ kind: "unchanged" });
  const loaded = await history.readSourcePaths(snapshot.accepted, selected);
  if (loaded.kind !== "loaded") {
    return Object.freeze({
      kind: "held",
      diagnostic:
        loaded.diagnostics[0] ??
        systemFault("accepted source is unavailable for reprint", "accepted-source-unavailable"),
    });
  }
  const accepted = new Map(loaded.files.map((file) => [file.path, file]));
  let printed: ReturnType<typeof printProject>;
  try {
    printed = printProject(
      { ...project, files: selected.map((path) => modules.get(path)!) },
      modules,
    );
  } catch (error) {
    // A comment that cannot keep its exact text and attachment refuses; print never drops it.
    if (!(error instanceof NormalizeError)) throw error;
    return Object.freeze({
      kind: "refused",
      diagnostic: Object.freeze({
        code: error.code,
        fault: error.fault,
        message: error.message,
        repair: error.repair,
      }),
    });
  }
  const changes: ReplaceUnit[] = [];
  for (const { path, text } of printed) {
    const current = accepted.get(path);
    if (current === undefined) {
      return Object.freeze({
        kind: "held",
        diagnostic: systemFault(`accepted source omitted ${path}`, "accepted-source-unavailable"),
      });
    }
    const bytes = UTF8.encode(text);
    if (sameBytes(bytes, current.bytes)) continue;
    changes.push(
      Object.freeze({
        operation: "replace-source-unit" as const,
        path,
        expectedContentHash: current.contentHash,
        source: bytes,
      }),
    );
  }
  if (changes.length === 0) return Object.freeze({ kind: "unchanged" });
  return Object.freeze({
    kind: "changes",
    changes: Object.freeze(changes) as unknown as readonly [ReplaceUnit, ...ReplaceUnit[]],
  });
}

/** One accepted change carries at most the shared source-change bound of changed files. */
function capped(
  plan: ReprintPlan | Readonly<{ kind: "stale" }>,
): ReprintPlan | Readonly<{ kind: "stale" }> {
  if (plan.kind !== "changes" || plan.changes.length <= REPRINT_MAX_CHANGED_FILES_V1) return plan;
  return refusal(
    `reprint would change ${plan.changes.length} files; name at most ${REPRINT_MAX_CHANGED_FILES_V1} paths per call`,
    plan.changes.map((change) => change.path),
  );
}

function acceptedSnapshot(
  value: Extract<FinalAuthoringInvocationTerminalV1, { readonly kind: "accepted" }>,
): ProjectSnapshotV3 {
  return Object.freeze({
    revision: 3,
    accepted: Object.freeze({
      acceptedRevisionId: value.accepted.acceptedRevisionId,
      acceptedRecordId: value.accepted.acceptedRecordId,
    }),
    head: value.accepted.head,
    derivationContextId: value.accepted.derivationAuthority.derivationContextId,
  });
}

function terminalResult(
  value: FinalAuthoringInvocationTerminalV1,
  revisionAnnotation?: RevisionAnnotationV1,
): ReprintResultV1 {
  if (value.kind === "accepted") {
    return ownReprintResultV1({
      kind: "accepted",
      snapshot: acceptedSnapshot(value),
      reprinted: value.paths,
      diagnostics: publicDiagnostics(value.diagnostics),
      ...(revisionAnnotation === undefined ? {} : { revisionAnnotation }),
      ...delivery(value.delivery),
    });
  }
  if (value.kind === "unchanged") {
    return ownReprintResultV1({ kind: "unchanged", snapshot: value.snapshot, reprinted: [] });
  }
  if (value.kind === "confirmation-required") {
    return ownReprintResultV1({
      kind: "confirmation-required",
      snapshot: value.snapshot,
      reasons: [...value.assessment.reasons],
      diagnostics: publicDiagnostics(value.assessment.diagnostics),
    });
  }
  const kind = value.kind === "cancelled" ? "held" : value.kind;
  return ownReprintResultV1({
    kind,
    diagnostics: nonemptyDiagnostics(
      value.diagnostics.length === 0
        ? [systemFault(`reprint ended ${value.kind}`, value.kind)]
        : value.diagnostics,
    ),
  });
}

/** Whether any served source-target draft is dirty, an invalidated one included. */
export type DirtySourceDraftsPortV1 = () => Promise<boolean>;

/**
 * Reprint refuses as restore does while any served draft is dirty: its
 * accepted change would invalidate that draft. A new call is checked before any work; an id
 * already answered keeps its answer.
 */
async function dirtyDraftRefusal(
  dirtySourceDrafts: DirtySourceDraftsPortV1 | undefined,
): Promise<Extract<ReprintPlan, { readonly kind: "refused" }> | null> {
  if ((await dirtySourceDrafts?.()) !== true) return null;
  const error = new HistoryStateError(
    "dirty-draft",
    "Reprint requires every conversation's working draft of the project to be clean; accept or discard pending edits first.",
  );
  return Object.freeze({
    kind: "refused",
    diagnostic: Object.freeze({
      code: error.code,
      fault: error.fault,
      message: error.message,
      repair: error.repair,
    }),
  });
}

function planResult(
  plan: Extract<ReprintPlan, { readonly kind: "refused" | "held" }>,
): ReprintResultV1 {
  return ownReprintResultV1({
    kind: plan.kind,
    diagnostics: nonemptyDiagnostics([plan.diagnostic]),
  });
}

/** A fresh invocation identity for a control-plane reprint; each CLI run is one request. */
function mintReprintInvocationIdV1(): ToolInvocationIdV1 {
  return `ati1_b3:${randomToken(16, "hex")}`;
}

/** The reprint plan as the engine's: a plan of a moved project is `stale`. */
function enginePlan(plan: ReprintPlan | Readonly<{ kind: "stale" }>): FinalAuthoringPlanV1 {
  if (plan.kind === "stale")
    return Object.freeze({
      kind: "stale",
      diagnostics: [
        fixProjectChangeDiagnostic({
          reason: "accepted project moved during reprint; run reprint again",
          path: "paths",
        }),
      ] as const,
    });
  if (plan.kind === "refused" || plan.kind === "held")
    return Object.freeze({ kind: plan.kind, diagnostics: [plan.diagnostic] as const });
  return plan;
}

/**
 * Bind one caller transport (MCP or the control plane) to the shared engine, which looks the
 * invocation up in history, plans on the head, and owns assessment, commit and delivery.
 */
export function createProjectReprint(input: {
  readonly engine: Pick<FinalAuthoringInvocationEngineV1, "run">;
  readonly host: Pick<ProjectAuthoringHostV2, "acceptedNormProject">;
  readonly history: Pick<AcceptedProjectHistory, "readSourcePaths"> &
    Partial<Pick<NativeAcceptedProjectHistory, "readInitialRevisionAnnotation">>;
  readonly transport: ToolInvocationTransportV1;
  readonly dirtySourceDrafts?: DirtySourceDraftsPortV1;
}): (request: ReprintRequestV1) => Promise<ReprintResultV1> {
  return async (request) => {
    const paths = request.paths === undefined ? undefined : Object.freeze([...request.paths]);
    const named = paths === undefined ? undefined : new Set(paths);
    const value = await input.engine.run({
      toolName: REPRINT_TOOL_NAME_V1,
      transport: input.transport,
      invocationId: request.invocationId,
      requestBytes: request.requestBytes,
      ...(request.metadata === undefined
        ? {}
        : { metadata: parseRevisionMetadataInputV1(request.metadata) }),
      plan: async (snapshot) =>
        enginePlan(capped(await planReprint(input.host, input.history, snapshot, paths))),
      // Without paths the request names every module.
      ...(named === undefined ? {} : { requested: (path: string) => named.has(path) }),
      refuseNew: async () => {
        const dirty = await dirtyDraftRefusal(input.dirtySourceDrafts);
        return dirty === null ? null : [dirty.diagnostic];
      },
    });
    if (value.kind !== "accepted") return terminalResult(value);
    const annotation = await input.history.readInitialRevisionAnnotation?.({
      acceptedRevisionId: value.accepted.acceptedRevisionId,
      acceptedRecordId: value.accepted.acceptedRecordId,
    });
    return terminalResult(value, annotation ?? undefined);
  };
}

/**
 * The control plane's reprint (`karst reprint`). One accepted change
 * carries at most 64 files, so the sorted changed paths are
 * submitted in chunks of at most 64 through `reprint`, each its own accepted
 * change under a fresh invocation id. Each chunk plans again against the
 * snapshot it binds. Submission stops at the first chunk that is neither
 * accepted nor unchanged; the paths after it are reported as remaining.
 */
export async function reprintInChunksV1(
  input: {
    readonly host: Pick<ProjectAuthoringHostV2, "acceptedNormProject" | "acceptedSnapshot">;
    readonly history: Pick<AcceptedProjectHistory, "readSourcePaths">;
    readonly reprint: (request: ReprintRequestV1) => Promise<ReprintResultV1>;
    readonly mintInvocationId?: () => ToolInvocationIdV1;
    readonly dirtySourceDrafts?: DirtySourceDraftsPortV1;
  },
  paths: readonly string[] | undefined,
  metadata?: RevisionMetadataInputV1,
): Promise<ReprintBatchResultV1> {
  const one = (result: ReprintResultV1) =>
    ownReprintBatchResultV1({ chunks: [result], remaining: [] });
  const dirty = await dirtyDraftRefusal(input.dirtySourceDrafts);
  if (dirty !== null) return one(planResult(dirty));
  const current = input.host.acceptedSnapshot();
  if (current === null) {
    return one(
      planResult({
        kind: "held",
        diagnostic: systemFault("reprint requires an accepted project", "accepted-snapshot-absent"),
      }),
    );
  }
  const plan = await planReprint(input.host, input.history, current, paths);
  if (plan.kind === "stale") {
    return one(
      ownReprintResultV1({
        kind: "stale",
        diagnostics: nonemptyDiagnostics([
          fixProjectChangeDiagnostic({
            reason: "accepted project moved during reprint; run reprint again",
            path: "paths",
          }),
        ]),
      }),
    );
  }
  if (plan.kind === "unchanged")
    return one(ownReprintResultV1({ kind: "unchanged", snapshot: current, reprinted: [] }));
  if (plan.kind === "refused" || plan.kind === "held") return one(planResult(plan));
  const changed = plan.changes.map((change) => change.path).sort(canonicalBytewiseCompare);
  const mint = input.mintInvocationId ?? mintReprintInvocationIdV1;
  const chunks: ReprintResultV1[] = [];
  for (let start = 0; start < changed.length; start += REPRINT_MAX_CHANGED_FILES_V1) {
    const chunk = Object.freeze(
      changed.slice(start, start + REPRINT_MAX_CHANGED_FILES_V1),
    ) as unknown as readonly [string, ...string[]];
    const result = await input.reprint(
      Object.freeze({
        invocationId: mint(),
        requestBytes: UTF8.encode(
          JSON.stringify({
            paths: chunk,
            ...(metadata === undefined ? {} : { metadata: parseRevisionMetadataInputV1(metadata) }),
          }),
        ),
        paths: chunk,
        ...(metadata === undefined ? {} : { metadata: parseRevisionMetadataInputV1(metadata) }),
      }),
    );
    chunks.push(result);
    if (result.kind !== "accepted" && result.kind !== "unchanged") {
      return ownReprintBatchResultV1({
        chunks,
        remaining: changed.slice(start + REPRINT_MAX_CHANGED_FILES_V1),
      });
    }
  }
  return ownReprintBatchResultV1({ chunks, remaining: [] });
}
