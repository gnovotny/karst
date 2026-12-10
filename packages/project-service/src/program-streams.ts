/**
 * Exact qualified source candidates preview under actual settled authority (saved, or an ephemeral
 * program's settled in-memory revision with its admitted server projection); epochs never save or select a viewer.
 */

import { hashCanonicalId } from "@karst/crypto";

import { canonicalJson } from "./atomic-store.js";
import type { ProgramMaterialV1 } from "./program-assembly.js";
import { missingProgramDiagnostic } from "./program-reconciler.js";
import type { ProgramDiagnostic, ProgramRevisionId } from "./program-records.js";
import type { ProgramService } from "./program-service.js";

/**
 * Code and repair per stream reason: KST_PROGRAM_PREVIEW_BUSY a preview busy or a streamed mount's call that
 * reached no saved server entry, KST_PROGRAM_PREVIEW_HEAD_MOVED a moved head, KST_PROGRAM_PREVIEW_REVERT_FAILED a failed revert, KST_PROGRAM_PREVIEW_REQUEST_INVALID an
 * unknown stream or invalid outcome.
 */
const STREAM_CODES = Object.freeze({
  "server-entry-unsaved": ["KST_PROGRAM_PREVIEW_BUSY", "retry-after"],
  "stream-busy": ["KST_PROGRAM_PREVIEW_BUSY", "retry-after"],
  "stream-running": ["KST_PROGRAM_PREVIEW_BUSY", "retry-after"],
  "expected-head-moved": ["KST_PROGRAM_PREVIEW_HEAD_MOVED", "refresh-program-head"],
  "revert-failed": ["KST_PROGRAM_PREVIEW_REVERT_FAILED", "readmit-program"],
  "stream-unknown": ["KST_PROGRAM_PREVIEW_REQUEST_INVALID", "report-system-fault"],
  "outcome-invalid": ["KST_PROGRAM_PREVIEW_REQUEST_INVALID", "report-system-fault"],
} as const);

/**
 * Program stream reasons. The page raises `revert-failed`; the activation owner and the stream port the
 * rest. Candidates come from the actual standard preparation.
 */
export type ProgramStreamReason =
  /** A streamed client called a server entry that no saved revision of its route serves (server declarations apply at save). */
  | "server-entry-unsaved"
  /** The program already has an open stream. */
  | "stream-busy"
  /** The saved head is not the stream's expected head (at begin, or moved during the stream). */
  | "expected-head-moved"
  /** No open stream has this id (never begun, ended, or abandoned). */
  | "stream-unknown"
  /** `end` named an outcome other than `admitted` or `abandoned`. */
  | "outcome-invalid"
  /** The mount runs streamed, unsaved code: it cannot follow the saved head or rebind until the stream ends. */
  | "stream-running"
  /** The stream ended but the mount still runs streamed code after its revert; it stops. */
  | "revert-failed";

export function programStreamDiagnostic(
  reason: ProgramStreamReason,
  params: Readonly<{
    programId: string | null;
    streamId: string | null;
    activationId?: string | null;
    entryId?: string | null;
    querySourceId?: string | null;
  }>,
): ProgramDiagnostic {
  const what: Record<ProgramStreamReason, string> = {
    "server-entry-unsaved":
      `calls ${params.querySourceId === undefined ? `server entry ${params.entryId ?? ""}` : `query source ${params.querySourceId}`}, which exists only in streamed, unsaved code; ` +
      "server declarations apply when the revision is saved",
    "stream-busy": "already streams a generation; one stream per program at a time",
    "expected-head-moved": "has another saved head than the stream expected",
    "stream-unknown": "has no open stream with this id",
    "outcome-invalid": "was asked to end a stream with an outcome other than admitted or abandoned",
    "stream-running": "runs streamed, unsaved code until its stream ends",
    "revert-failed": "still runs streamed, unsaved code after its stream ended; the mount stops",
  };
  const [code, repairId] = STREAM_CODES[reason];
  return Object.freeze({
    code,
    fault: "system" as const,
    message: `${code}: program ${params.programId ?? "?"} ${what[reason]}`,
    repair: Object.freeze({
      id: repairId,
      params: Object.freeze({
        reason,
        programId: params.programId,
        streamId: params.streamId,
        activationId: params.activationId ?? null,
        entryId: params.entryId ?? null,
        ...(params.querySourceId === undefined ? {} : { querySourceId: params.querySourceId }),
      }),
    }),
  });
}

const STREAMED_REVISION_DOMAIN = "program-streamed-v2";

/** The unsaved revision id of one streamed candidate: never a saved revision's id. */
function programStreamedRevisionId(
  programId: string,
  streamId: string,
  material: ProgramMaterialV1,
): ProgramRevisionId {
  return hashCanonicalId(
    "mpr1_b3:",
    new TextEncoder().encode(
      canonicalJson({
        domain: STREAMED_REVISION_DOMAIN,
        programId,
        streamId,
        material: material as never,
      }),
    ),
  ) as ProgramRevisionId;
}

// ── Streams ──────────────────────────────────────────────────────────────────

interface ProgramStreamBeginRequest {
  readonly programId: string;
  /**
   * Actual settled basis: the saved head, or an ephemeral program's settled in-memory head. Null
   * only before the first save or settlement.
   */
  readonly expectedHead: string | null;
}

type ProgramStreamBeginResult =
  | { readonly ok: true; readonly streamId: string }
  | { readonly ok: false; readonly diagnostics: readonly ProgramDiagnostic[] };

type ProgramStreamCandidateResult =
  /** Delivered as candidate `seq` (unchanged material and projection metadata keep the previous seq). */
  | {
      readonly ok: true;
      readonly kind: "applied";
      readonly seq: number;
      readonly revisionId: string;
    }
  /** Waiting because the candidate changes saved execution authority. */
  | {
      readonly ok: true;
      readonly kind: "held";
      readonly held: number;
      readonly diagnostics: readonly ProgramDiagnostic[];
    }
  | { readonly ok: false; readonly diagnostics: readonly ProgramDiagnostic[] };

interface ProgramStreamEndRequest {
  readonly streamId: string;
  readonly outcome: "admitted" | "abandoned";
}

type ProgramStreamEndResult =
  /** `outcome` is the one recorded: an already abandoned stream stays abandoned. */
  | { readonly ok: true; readonly outcome: "admitted" | "abandoned" }
  | { readonly ok: false; readonly diagnostics: readonly ProgramDiagnostic[] };

/** The stream port a generation run calls. */
export interface ProgramStreamPort {
  begin(request: ProgramStreamBeginRequest): Promise<ProgramStreamBeginResult>;
  candidate(request: ProgramStreamCandidateRequest): Promise<ProgramStreamCandidateResult>;
  end(request: ProgramStreamEndRequest): Promise<ProgramStreamEndResult>;
}

interface ProgramStreamCandidateRequest {
  readonly streamId: string;
  readonly material: ProgramMaterialV1;
  /** The qualified partial projection manifest; absent for complete source. */
  readonly partialProjectionId?: string;
}

interface ProgramStreamCandidate {
  readonly seq: number;
  readonly revisionId: ProgramRevisionId;
  readonly material: ProgramMaterialV1;
  readonly partialProjectionId?: string;
}

/** An open stream as the activation owner reads it. */
interface ProgramStreamView {
  readonly streamId: string;
  readonly programId: string;
  /** The settled head candidates are built on; only a mount running exactly it receives them. */
  readonly expectedHead: string | null;
  /** The last accepted candidate; undefined until one qualifies. */
  readonly candidate: ProgramStreamCandidate | undefined;
}

export interface ProgramStreams extends ProgramStreamPort {
  /** The program's open stream, if any. */
  active(programId: string): ProgramStreamView | undefined;
  /** How a recently ended stream ended; undefined for an open or unknown one. */
  outcomeOf(streamId: string): "admitted" | "abandoned" | undefined;
  /**
   * Every actual saved head change invalidates the prior preview.
   */
  headChanged(programId: string): Promise<void>;
  /** Program end: its open stream ends abandoned now; queued candidates apply nothing. */
  programEnded(programId: string): void;
}

export interface ProgramStreamsPorts {
  /** `ended`: a preview of an ended ephemeral program refuses its KST_PROGRAM_ENDED. */
  readonly programs: Pick<ProgramService, "open" | "ended">;
  /** A candidate was accepted or ended: notify every current viewer. */
  readonly notify: (event: { readonly programId: string }) => void;
  readonly newStreamId?: () => string;
}

interface Stream {
  readonly streamId: string;
  readonly programId: string;
  readonly expectedHead: string | null;
  seq: number;
  candidate: ProgramStreamCandidate | undefined;
  /** Candidates of one epoch are applied one at a time, in call order. */
  work: Promise<unknown>;
}

/** Ended streams whose outcome is remembered for their mounts' last directive. */
const ENDED_REMEMBERED = 256;

export function createProgramStreams(ports: ProgramStreamsPorts): ProgramStreams {
  const newStreamId = ports.newStreamId ?? (() => globalThis.crypto.randomUUID());
  const byProgram = new Map<string, Stream>();
  const byId = new Map<string, Stream>();
  const ended = new Map<string, "admitted" | "abandoned">();

  const refused = (diagnostics: readonly ProgramDiagnostic[]) =>
    Object.freeze({ ok: false as const, diagnostics: Object.freeze([...diagnostics]) });

  function notify(stream: Stream): void {
    try {
      ports.notify({ programId: stream.programId });
    } catch {
      // A notification failure never changes the stream; the page re-reads on reconnect.
    }
  }

  function close(stream: Stream, outcome: "admitted" | "abandoned"): void {
    if (byId.get(stream.streamId) !== stream) return;
    byId.delete(stream.streamId);
    if (byProgram.get(stream.programId) === stream) byProgram.delete(stream.programId);
    ended.set(stream.streamId, outcome);
    while (ended.size > ENDED_REMEMBERED) ended.delete(ended.keys().next().value!);
    notify(stream);
  }

  async function begin(request: ProgramStreamBeginRequest): Promise<ProgramStreamBeginResult> {
    const { programId, expectedHead } = request;
    const at = { programId, streamId: null };
    if (byProgram.has(programId)) return refused([programStreamDiagnostic("stream-busy", at)]);
    const program = await ports.programs.open(programId);
    const gone = program === null ? await ports.programs.ended(programId) : null;
    if (gone !== null) return refused([gone]);
    if (program === null && expectedHead !== null)
      return refused([missingProgramDiagnostic(programId)]);
    if ((program?.head.revisionId ?? null) !== expectedHead)
      return refused([programStreamDiagnostic("expected-head-moved", at)]);
    // Checked again after the await: two begins may race.
    if (byProgram.has(programId)) return refused([programStreamDiagnostic("stream-busy", at)]);
    const stream: Stream = {
      streamId: newStreamId(),
      programId,
      expectedHead,
      seq: 0,
      candidate: undefined,
      work: Promise.resolve(),
    };
    byProgram.set(programId, stream);
    byId.set(stream.streamId, stream);
    return Object.freeze({ ok: true as const, streamId: stream.streamId });
  }

  return Object.freeze({
    begin,
    candidate(request: ProgramStreamCandidateRequest): Promise<ProgramStreamCandidateResult> {
      const stream = byId.get(request.streamId);
      if (stream === undefined)
        return Promise.resolve(
          refused([
            programStreamDiagnostic("stream-unknown", {
              programId: null,
              streamId: request.streamId,
            }),
          ]),
        );
      const run = stream.work.then(async (): Promise<ProgramStreamCandidateResult> => {
        const program = await ports.programs.open(stream.programId);
        // A new program's stream (no settled head yet) refuses once that program ended.
        const gone = program === null ? await ports.programs.ended(stream.programId) : null;
        if (byId.get(stream.streamId) !== stream)
          return refused([
            programStreamDiagnostic("stream-unknown", {
              programId: stream.programId,
              streamId: stream.streamId,
            }),
          ]);
        if (gone !== null) {
          close(stream, "abandoned");
          return refused([gone]);
        }
        if ((program?.head.revisionId ?? null) !== stream.expectedHead) {
          close(stream, "abandoned");
          return refused([
            programStreamDiagnostic("expected-head-moved", {
              programId: stream.programId,
              streamId: stream.streamId,
            }),
          ]);
        }
        // A preview uses the settled head's admitted server entries and query sources (saved, or an
        // ephemeral program's settled projection); changes to either wait for a save or settlement.
        const saved = program?.head.material;
        if (
          canonicalJson(request.material.serverEntries) !==
            canonicalJson(saved?.serverEntries ?? []) ||
          canonicalJson(request.material.nativeQuerySources) !==
            canonicalJson(saved?.nativeQuerySources ?? []) ||
          (saved !== undefined &&
            (canonicalJson(request.material.admissionConfiguration) !==
              canonicalJson(saved.admissionConfiguration) ||
              request.material.programProfile !== saved.programProfile ||
              ["client", "server"].some((projection) => {
                const side = projection as "client" | "server";
                const previous = saved.sharedProfiles[side].modules;
                return request.material.sharedProfiles[side].modules.some((module) => {
                  const retained = previous.find((row) => row.modulePath === module.modulePath);
                  return (
                    retained !== undefined && canonicalJson(retained) !== canonicalJson(module)
                  );
                });
              })))
        ) {
          return Object.freeze({
            ok: true as const,
            kind: "held" as const,
            held: 1,
            diagnostics: [
              programStreamDiagnostic("server-entry-unsaved", {
                programId: stream.programId,
                streamId: stream.streamId,
              }),
            ],
          });
        }
        const revisionId = programStreamedRevisionId(
          stream.programId,
          stream.streamId,
          request.material,
        );
        if (
          stream.candidate?.revisionId !== revisionId ||
          stream.candidate.partialProjectionId !== request.partialProjectionId
        ) {
          stream.seq += 1;
          stream.candidate = Object.freeze({
            seq: stream.seq,
            revisionId,
            material: request.material,
            ...(request.partialProjectionId === undefined
              ? {}
              : { partialProjectionId: request.partialProjectionId }),
          });
          notify(stream);
        }
        return Object.freeze({
          ok: true as const,
          kind: "applied" as const,
          seq: stream.seq,
          revisionId,
        });
      });
      stream.work = run.catch(() => undefined);
      return run;
    },
    async end(request: ProgramStreamEndRequest): Promise<ProgramStreamEndResult> {
      if (request.outcome !== "admitted" && request.outcome !== "abandoned") {
        return refused([
          programStreamDiagnostic("outcome-invalid", {
            programId: byId.get(request.streamId)?.programId ?? null,
            streamId: typeof request.streamId === "string" ? request.streamId : null,
          }),
        ]);
      }
      const recorded = ended.get(request.streamId);
      if (recorded !== undefined) return Object.freeze({ ok: true as const, outcome: recorded });
      const stream = byId.get(request.streamId);
      if (stream === undefined) {
        return refused([
          programStreamDiagnostic("stream-unknown", {
            programId: null,
            streamId: request.streamId,
          }),
        ]);
      }
      // Candidates already queued finish first; none applies after end.
      await stream.work;
      close(stream, request.outcome);
      return Object.freeze({
        ok: true as const,
        outcome: ended.get(request.streamId) ?? request.outcome,
      });
    },
    active(programId: string): ProgramStreamView | undefined {
      const stream = byProgram.get(programId);
      return stream === undefined
        ? undefined
        : Object.freeze({
            streamId: stream.streamId,
            programId: stream.programId,
            expectedHead: stream.expectedHead,
            candidate: stream.candidate,
          });
    },
    outcomeOf: (streamId: string) => ended.get(streamId),
    async headChanged(programId: string): Promise<void> {
      const stream = byProgram.get(programId);
      if (stream === undefined) return;
      const program = await ports.programs.open(programId);
      if ((program?.head.revisionId ?? null) !== stream.expectedHead) close(stream, "abandoned");
    },
    programEnded(programId: string): void {
      const stream = byProgram.get(programId);
      if (stream !== undefined) close(stream, "abandoned");
    },
  });
}
