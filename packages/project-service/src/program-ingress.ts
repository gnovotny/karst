/** Program reads and restore use actual saved state; generation turns do not reserve writing authority. */
import type {
  ProgramAttachmentSummaryV1,
  ProgramAttachmentViewV1,
  ProgramDiagnosticV1,
  ProgramGenerationV1,
  ProgramHostRequestV1,
  ProgramHostResultV1,
  ProgramQueryV1,
  ProgramReadResultV1,
  ProgramMountTargetV1,
  ProgramStatusV1,
  ProgramSubmitResultV1,
} from "@karst/authoring-surface/program-contract";

import type { ProgramMaterialV1 } from "./program-assembly.js";
import {
  ProgramGenerationStoreError,
  programReservationState,
  type FsProgramGenerationStore,
  type ProgramGenerationListEntry,
  type ProgramGenerationRecord,
} from "./program-generation-store.js";
import type { ProgramRestoreRequest } from "./program-promotion.js";
import {
  absentProgramDiagnostic,
  readsProgram,
  writesProgram,
  type ProgramCaller,
} from "./program-reach.js";
import type { ProgramStatus } from "./program-reconciler.js";
import type { ProgramId } from "@karst/authoring-surface/program-id";
import type { ProgramRevisionId, ProgramRevisionRecord } from "./program-records.js";
import type { ProgramService, ProgramSubmissionResult } from "./program-service.js";
import { ProgramStoreError } from "./program-store.js";

const PROGRAM_GENERATION_REFUSED = "KST_PROGRAM_GENERATION_REFUSED" as const;
const PROGRAM_GENERATION_RECORD_UNAVAILABLE = "KST_PROGRAM_GENERATION_RECORD_UNREADABLE" as const;

export type ProgramGenerationRefusalReason =
  | "busy"
  | "run-not-running"
  | "project-run-cap"
  | "not-retryable"
  | "generation-unavailable";

const GENERATION_REFUSAL_MESSAGES: Readonly<
  Record<ProgramGenerationRefusalReason, (programId: string) => string>
> = {
  busy: (programId) => `A generation run is writing program ${programId}`,
  "run-not-running": (programId) => `Program ${programId} has no running generation run`,
  "project-run-cap": (programId) =>
    `Program ${programId} was not generated: the project's application generation runs are at their limit`,
  "not-retryable": (programId) =>
    `The latest generation run of program ${programId} did not end unsaved, so there is nothing to retry`,
  "generation-unavailable": (programId) =>
    `Program ${programId} cannot be generated: this project service is not serving generation`,
};

/**
 * KST_PROGRAM_GENERATION_REFUSED as a coded diagnostic; `runId` names the run the refusal concerns (the running one, or the latest), or null. A
 * create that has no Program ID yet refuses `generation-unavailable` with a null `programId`.
 */
export function programGenerationRefusalDiagnostic(
  reason: "generation-unavailable",
  programId: ProgramId | null,
  runId: string | null,
): ProgramDiagnosticV1;
export function programGenerationRefusalDiagnostic(
  reason: ProgramGenerationRefusalReason,
  programId: ProgramId,
  runId: string | null,
): ProgramDiagnosticV1;
export function programGenerationRefusalDiagnostic(
  reason: ProgramGenerationRefusalReason,
  programId: ProgramId | null,
  runId: string | null,
): ProgramDiagnosticV1 {
  return Object.freeze({
    code: PROGRAM_GENERATION_REFUSED,
    fault: "user" as const,
    message:
      programId === null
        ? "A program cannot be created: this project service is not serving generation"
        : GENERATION_REFUSAL_MESSAGES[reason](programId),
    repair: Object.freeze({
      id: "retry-after",
      params: Object.freeze({ reason, programId, runId }),
    }),
  });
}

export interface ProgramIngressPorts {
  readonly service: Pick<
    ProgramService,
    "create" | "update" | "open" | "list" | "history" | "ended" | "persistence"
  >;
  readonly restore: (request: ProgramRestoreRequest) => Promise<ProgramSubmissionResult>;
  /** `save_program`: the runtime's saver, holding the program's queue turn. */
  readonly save: (request: {
    readonly programId: ProgramId;
    readonly expectedHead: ProgramRevisionId;
  }) => Promise<ProgramSubmissionResult>;
  readonly generation: Pick<
    FsProgramGenerationStore,
    "open" | "list" | "recordCreatingConversation"
  >;
  /** Reconciliation status of a saved program; absent when no reconciler runs. */
  readonly status?: (programId: ProgramId) => Promise<ProgramStatus | null>;
  /**
   * The distinct revisions the program's client activations run now; absent
   * when no activation owner runs, which reports none.
   */
  readonly running?: (programId: ProgramId) => readonly ProgramRevisionId[];
  /** Attached-program state; absent serves none. */
  readonly attachments?: {
    programView(programId: ProgramId): Promise<ProgramAttachmentViewV1>;
    projectSummary(): Promise<ProgramAttachmentSummaryV1>;
  };
  /** `owner`: whose mounts these are, as `ProgramIds.resolveMount` reads them. */
  readonly mounts?: (owner: string | null) => Promise<readonly ProgramMountTargetV1[]>;
  /** A program's owner, as a caller's reach reads it; given with auth enabled. Throws while unknown. */
  readonly ownerOf?: (programId: string) => string | null;
}

/**
 * `caller`: a chat's, with auth enabled, for which the reach rule applies; `read_programs` then answers
 * for a program it cannot reach as for an absent one, ended or not. Absent for Helm's workspace,
 * which lists every program, and with auth disabled.
 */
export type ProgramIngress = (
  request: ProgramHostRequestV1,
  caller?: ProgramCaller,
) => Promise<ProgramHostResultV1>;

/** KST_PROGRAM_GENERATION_RECORD_UNREADABLE: a generation record (or its directory) cannot be read or written. */
export function generationUnavailable(
  programId: ProgramId | null,
  error: ProgramGenerationStoreError,
  file: string | null = null,
): ProgramDiagnosticV1 {
  return Object.freeze({
    code: PROGRAM_GENERATION_RECORD_UNAVAILABLE,
    fault: "system" as const,
    message: error.message,
    repair: Object.freeze({
      id: "report-system-fault",
      params: Object.freeze({ reason: error.reason, programId, file }),
    }),
  });
}

function missing(programId: ProgramId): Extract<ProgramReadResultV1, { kind: "refused" }> {
  return Object.freeze({
    kind: "refused" as const,
    programId,
    diagnostics: Object.freeze([absentProgramDiagnostic(programId)]) as unknown as readonly [
      ProgramDiagnosticV1,
    ],
  });
}

/** KST_PROGRAM_ENDED when the ID's ephemeral program ended, else KST_PROGRAM_HEAD_CONFLICT `missing`. */
async function absent(
  service: Pick<ProgramService, "ended">,
  programId: ProgramId,
): Promise<Extract<ProgramReadResultV1, { kind: "refused" }>> {
  const ended = await service.ended(programId);
  return ended === null
    ? missing(programId)
    : Object.freeze({
        kind: "refused" as const,
        programId,
        diagnostics: Object.freeze([ended]) as unknown as readonly [ProgramDiagnosticV1],
      });
}

function unknownRevision(
  programId: ProgramId,
  revisionId: string,
): Extract<ProgramReadResultV1, { kind: "refused" }> {
  return Object.freeze({
    kind: "refused" as const,
    programId,
    diagnostics: Object.freeze([
      Object.freeze({
        code: "KST_PROGRAM_HISTORY_REQUEST_REFUSED",
        fault: "user" as const,
        message: `Program source read refused (unknown-revision): ${programId}@${revisionId}`,
        repair: Object.freeze({
          id: "revise-program-history-request",
          params: Object.freeze({
            reason: "unknown-revision",
            programId,
            revisionId,
            targetRoot: null,
            paths: Object.freeze([]),
          }),
        }),
      }),
    ]) as unknown as readonly [ProgramDiagnosticV1],
  });
}

function paths(revision: ProgramRevisionRecord<ProgramMaterialV1>): readonly string[] {
  return Object.freeze(revision.material.modules.map((module) => module.path));
}

/** The service's result without the selector and material the tool does not serve. */
function submitResult(
  programId: ProgramId,
  result: ProgramSubmissionResult,
): ProgramSubmitResultV1 {
  if (result.kind === "saved") {
    return Object.freeze({
      kind: "saved" as const,
      programId,
      revisionId: result.revision.revisionId,
      baseRevisionId: result.revision.baseRevisionId,
      head: result.head,
      isHead: result.isHead,
      resumed: result.resumed,
      paths: paths(result.revision),
      compatibility: Object.freeze({
        verdict: result.compatibility.verdict,
        diagnostics: result.compatibility.diagnostics,
      }),
    });
  }
  if (result.kind === "unsettled") {
    return Object.freeze({
      kind: "unsettled" as const,
      programId,
      diagnostics: Object.freeze([result.diagnostic]) as unknown as readonly [ProgramDiagnosticV1],
    });
  }
  return Object.freeze({
    kind: "refused" as const,
    programId,
    ...(result.currentHead === undefined ? {} : { currentHead: result.currentHead }),
    diagnostics: result.diagnostics as unknown as readonly [
      ProgramDiagnosticV1,
      ...ProgramDiagnosticV1[],
    ],
  });
}

function generationView(
  record: ProgramGenerationRecord | undefined,
  head: string | null,
): ProgramGenerationV1 | null {
  if (record === undefined) return null;
  const run = record.run;
  return Object.freeze({
    reservation: programReservationState(record, head),
    run:
      run === null
        ? null
        : Object.freeze({
            origin: run.origin,
            status: run.status,
            submissions: run.submissions,
            startedAt: run.startedAt,
            settledAt: run.settledAt,
            settledRevisionId: run.settledRevisionId,
            // The record's free-text `detail` stays in the service; the tool serves code and reason.
            diagnostics: Object.freeze(
              run.diagnostics.map(({ code, reason }) =>
                Object.freeze(reason === undefined ? { code } : { code, reason }),
              ),
            ),
          }),
  });
}

function statusView(status: ProgramStatus | null): ProgramStatusV1 | null {
  if (status === null) return null;
  return Object.freeze({
    eligibility: status.eligibility,
    compatibility: status.compatibility,
    suspension:
      status.suspension === null
        ? null
        : Object.freeze({
            revisionId: status.suspension.revisionId,
            diagnostics: status.suspension.diagnostics,
          }),
    diagnostics: status.diagnostics,
  });
}

/**
 * The program list `read_programs` serves, and the generation records it read. The
 * Helm workspace takes its conversation links from the same records.
 */
export async function readProgramList(
  ports: Pick<ProgramIngressPorts, "service" | "generation">,
): Promise<{
  readonly result: Extract<ProgramReadResultV1, { readonly kind: "list" }>;
  readonly records: ReadonlyMap<string, ProgramGenerationRecord>;
}> {
  const programs = await ports.service.list();
  const unreadable: ProgramDiagnosticV1[] = [];
  let entries: readonly ProgramGenerationListEntry[] = [];
  try {
    entries = await ports.generation.list();
  } catch (error) {
    if (!(error instanceof ProgramGenerationStoreError)) throw error;
    unreadable.push(generationUnavailable(null, error));
  }
  const records = new Map<string, ProgramGenerationRecord>();
  const failures = new Map<string, ProgramDiagnosticV1>();
  for (const entry of entries) {
    if (entry.kind === "record") records.set(entry.record.programId, entry.record);
    else if (entry.programId === null)
      unreadable.push(generationUnavailable(null, entry.error, entry.file));
    else
      failures.set(
        entry.programId,
        generationUnavailable(entry.programId, entry.error, entry.file),
      );
  }
  const row = (programId: ProgramId, head: ProgramRevisionId | null) =>
    Object.freeze({
      programId,
      head,
      persistence: ports.service.persistence(programId),
      generation: generationView(records.get(programId), head),
      ...(failures.has(programId) ? { generationUnavailable: failures.get(programId)! } : {}),
    });
  const saved = new Set(programs.map((program) => program.programId));
  const rows = [
    ...programs.map((program) => row(program.programId, program.head.revisionId)),
    // A reserved id has a generation record and no saved head yet; an unreadable record is shown too.
    ...[...records.values()]
      .filter(
        (record) =>
          !saved.has(record.programId) && programReservationState(record, null) === "pending",
      )
      .map((record) => row(record.programId, null)),
    ...[...failures.keys()]
      .filter((programId) => !saved.has(programId))
      .map((programId) => row(programId, null)),
  ].sort((left, right) =>
    left.programId < right.programId ? -1 : left.programId > right.programId ? 1 : 0,
  );
  return Object.freeze({
    result: Object.freeze({
      kind: "list" as const,
      programs: Object.freeze(rows),
      unreadable: Object.freeze(unreadable),
    }),
    records,
  });
}

export function createProgramIngress(ports: ProgramIngressPorts): ProgramIngress {
  const owner = (programId: string, caller: ProgramCaller | undefined): string | null =>
    caller === undefined ? null : (ports.ownerOf?.(programId) ?? null);

  async function read(
    query: ProgramQueryV1,
    caller: ProgramCaller | undefined,
  ): Promise<ProgramReadResultV1> {
    if (query.kind === "list") {
      const { result } = await readProgramList(ports);
      return Object.freeze({
        ...result,
        ...(caller === undefined
          ? {}
          : {
              programs: Object.freeze(
                result.programs.filter((row) => {
                  const rowOwner = owner(row.programId, caller);
                  if (!readsProgram(rowOwner, caller)) return false;
                  // An undecodable record's owner cannot be told, so it may be another user's.
                  return (
                    caller.tier !== "authenticated" ||
                    row.generationUnavailable === undefined ||
                    rowOwner === caller.userId
                  );
                }),
              ),
              ...(caller.tier === "authenticated" ? { unreadable: Object.freeze([]) } : {}),
            }),
        ...(ports.attachments === undefined
          ? {}
          : { attachments: await ports.attachments.projectSummary() }),
        ...(ports.mounts === undefined
          ? {}
          : { mounts: await ports.mounts(caller?.userId ?? null) }),
      });
    }
    const programId = query.programId;
    if (caller !== undefined && !readsProgram(owner(programId, caller), caller))
      return missing(programId);
    if (query.kind === "program") {
      const program = await ports.service.open(programId);
      const head = program?.head.revisionId ?? null;
      let record: ProgramGenerationRecord | undefined;
      let unavailable: ProgramDiagnosticV1 | undefined;
      try {
        record = await ports.generation.open(programId);
      } catch (error) {
        if (!(error instanceof ProgramGenerationStoreError)) throw error;
        unavailable = generationUnavailable(programId, error);
      }
      if (
        program === null &&
        unavailable === undefined &&
        programReservationState(record, null) !== "pending"
      ) {
        return absent(ports.service, programId);
      }
      const status =
        program === null || ports.status === undefined ? null : await ports.status(programId);
      return Object.freeze({
        kind: "program",
        programId,
        head,
        persistence: ports.service.persistence(programId),
        generation: generationView(record, head),
        ...(unavailable === undefined ? {} : { generationUnavailable: unavailable }),
        status: statusView(status),
        runningRevisions: Object.freeze([...(ports.running?.(programId) ?? [])]),
        ...(ports.attachments === undefined
          ? {}
          : { attachment: await ports.attachments.programView(programId) }),
      });
    }
    const history = await ports.service.history(programId);
    if (history === null || history.length === 0) return absent(ports.service, programId);
    const head = history[0]!;
    if (query.kind === "history") {
      return Object.freeze({
        kind: "history",
        programId,
        head: head.revisionId,
        revisions: Object.freeze(
          history.map((revision) =>
            Object.freeze({
              revisionId: revision.revisionId,
              baseRevisionId: revision.baseRevisionId,
              paths: paths(revision),
            }),
          ),
        ),
      });
    }
    const revision =
      query.revisionId === undefined
        ? head
        : history.find((row) => row.revisionId === query.revisionId);
    if (revision === undefined) return unknownRevision(programId, query.revisionId!);
    return Object.freeze({
      kind: "source",
      programId,
      revisionId: revision.revisionId,
      isHead: revision.revisionId === head.revisionId,
      files: Object.freeze(
        revision.material.modules.map((module) =>
          Object.freeze({ path: module.path, source: module.source }),
        ),
      ),
    });
  }

  async function linkCreatingConversation(
    programId: ProgramId,
    attachment: ProgramHostRequestV1["attachment"],
  ): Promise<void> {
    if (attachment?.client !== "pi" || attachment.key === undefined) return;
    try {
      await ports.generation.recordCreatingConversation(programId, {
        attachmentKey: attachment.key,
      });
    } catch {
      // Metadata only: the program is durably saved and the result says so.
    }
  }

  async function handle(
    { request, attachment }: ProgramHostRequestV1,
    caller: ProgramCaller | undefined,
  ): Promise<ProgramHostResultV1> {
    if (request.kind === "read") return read(request.query, caller);
    if (caller !== undefined && !writesProgram(owner(request.programId, caller), caller))
      return missing(request.programId);
    return submit(request, attachment);
  }

  async function submit(
    request: Exclude<ProgramHostRequestV1["request"], { readonly kind: "read" }>,
    attachment: ProgramHostRequestV1["attachment"],
  ): Promise<ProgramSubmitResultV1> {
    if (request.kind === "save") {
      // Any caller may save any listed ephemeral program under its head check.
      return submitResult(
        request.programId,
        await ports.save({ programId: request.programId, expectedHead: request.expectedHead }),
      );
    }
    if (request.kind === "restore") {
      return submitResult(
        request.programId,
        await ports.restore({
          programId: request.programId,
          revisionId: request.revisionId,
          expectedHead: request.expectedHead,
        }),
      );
    }
    if (request.kind === "update") {
      return submitResult(
        request.programId,
        await ports.service.update({
          programId: request.programId,
          expectedHead: request.expectedHead,
          files: request.files,
        }),
      );
    }
    const created = await ports.service.create({
      programId: request.programId,
      files: request.files,
    });
    if (created.kind === "saved") await linkCreatingConversation(request.programId, attachment);
    return submitResult(request.programId, created);
  }

  return async (request, caller) => {
    try {
      return await handle(request, caller);
    } catch (error) {
      // A store fault (KST_PROGRAM_STORE_RECORD_INVALID) leaves the durable head unchanged, and an unreadable generation
      // record (KST_PROGRAM_GENERATION_RECORD_UNREADABLE) stops the request before any save; report either as a refusal.
      const generationFault = error instanceof ProgramGenerationStoreError;
      if (!(error instanceof ProgramStoreError) && !generationFault) throw error;
      const target = request.request;
      const programId =
        target.kind !== "read"
          ? target.programId
          : target.query.kind === "list"
            ? null
            : target.query.programId;
      if (programId === null) throw error;
      return Object.freeze({
        kind: "refused" as const,
        programId,
        diagnostics: Object.freeze([
          generationFault
            ? generationUnavailable(programId, error as ProgramGenerationStoreError)
            : (error as ProgramStoreError).diagnostic,
        ]) as unknown as readonly [ProgramDiagnosticV1],
      });
    }
  };
}
