/**
 * Contract between the browser gateway's program route group
 * and the project-service activation owner.
 * Types only. The gateway authenticates the page (origin, issued browser
 * client, exact release headers) and forwards to this port; the owner gates
 * every new activation through the reconciler, issues the client and
 * server successors, and routes each client activation to its server
 * activation. It also gives the pre-reveal verdict and the post-reveal rebind, head following
 * (`update`, then `updated`) and the streamed-declaration directive (`stream`).
 */
import type { ProjectBrowserReleaseV1 } from "@karst/browser-shell/project-browser-protocol";
import type { ProgramServerHostErrorV1 } from "@karst/app-host/program-server-host-protocol";

import type { ProgramStatus } from "./program-reconciler.js";
import type { ProgramDiagnostic } from "./program-store.js";

/**
 * The client record the page runs (`have`; null when it runs none), from the
 * `x-karst-interpreted-have` header. The answer's `successor` is
 * canonical `nf-successor/6` bytes with only the units `have` lacks, and state
 * evidence only when `have` is the record of the target's authoring predecessor.
 */
export interface ProgramInterpretedFormV1 {
  readonly have: string | null;
}

export interface ProgramActivationOpenRequest {
  readonly programId: string;
  /** The page's installed release, as the gateway verified it from the request headers. */
  readonly release: ProjectBrowserReleaseV1;
  /** The issued browser client that owns the activation; released with it. */
  readonly browserClientId: string;
  /** Bounded wait for pending compatibility before refusing. */
  readonly waitMs?: number;
  /**
   * Open exactly this revision instead of the eligible
   * saved head. The gateway admits it only while the current attachment selection for the
   * release's accepted base executes it, which qualifies the revision at that base.
   */
  readonly revisionId?: string;
  /**
   * A new mount runs no record of its own (`have: null`). An attachment's revision update names
   * the record another live activation of this browser client runs.
   */
  readonly interpreted: ProgramInterpretedFormV1;
}

export type ProgramActivationOpenResult =
  | {
      readonly ok: true;
      /** The client activation id every message of this activation binds. */
      readonly activationId: string;
      readonly revisionId: string;
      /** Canonical `nf-successor/6` bytes against the requested basis. */
      readonly successor: Uint8Array;
      readonly styleCandidates: readonly string[];
    }
  | { readonly ok: false; readonly diagnostics: readonly ProgramDiagnostic[] };

export type ProgramActivationCallRequest = {
  /** The client activation id; the owner maps it to its server activation. */
  readonly activationId: string;
  readonly browserClientId: string;
  readonly args: readonly unknown[];
  /** Signs the host's `userToken` as the call is sent; a call can wait out a token's life for its route. */
  readonly mintUserToken?: () => string;
  /** The page shows a partial preview: an entry call refuses KST_PREVIEW_BLOCKS_DATA_ACCESS. */
  readonly partialPreview?: true;
} & (
  | { readonly entryId: string; readonly querySourceId?: never }
  | { readonly querySourceId: string; readonly entryId?: never }
);

export type ProgramActivationCallResult =
  | { readonly ok: true; readonly value?: unknown }
  | { readonly ok: false; readonly error: ProgramServerHostErrorV1 };

/** Whether an activation's running revision may rebind to a successor. */
export type ProgramActivationVerdict =
  | { readonly activationId: string; readonly qualified: true }
  | {
      readonly activationId: string;
      readonly qualified: false;
      /** Why the mount must stop at the reveal, coded with typed repairs. */
      readonly diagnostics: readonly ProgramDiagnostic[];
    };

/**
 * The page revealed `successor` in place and the mount rebound to its image. Move the
 * activation's server route to the successor image's server activation. Not a new activation.
 */
export interface ProgramActivationRebindRequest {
  readonly browserClientId: string;
  readonly activationId: string;
  /** A release the gateway issued to this client (its own copy, not the page's). */
  readonly successor: ProjectBrowserReleaseV1;
}

export type ProgramActivationRebindResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly diagnostics: readonly ProgramDiagnostic[] };

/**
 * The page follows the saved head in place. The owner gates the head for the mount's
 * own occurrence, moves the server side first and issues a client successor message for the head against
 * the mount's current client image, carrying the SAME client activation id.
 */
export interface ProgramActivationUpdateRequest {
  readonly browserClientId: string;
  readonly activationId: string;
  readonly interpreted: ProgramInterpretedFormV1;
}

export type ProgramActivationUpdateResult =
  | {
      readonly ok: true;
      /** The head revision the message carries. */
      readonly revisionId: string;
      /** Canonical `nf-successor/6` bytes for the existing activation id. */
      readonly successor: Uint8Array;
      readonly styleCandidates: readonly string[];
    }
  | { readonly ok: false; readonly diagnostics: readonly ProgramDiagnostic[] };

/**
 * The mount's in-place update settled; `revisionId` is the revision the instance now
 * runs (the issued target when it committed, the previous one when it failed or reverted). The
 * owner routes the activation's server calls to an activation of exactly that revision.
 */
export interface ProgramActivationUpdatedRequest {
  readonly browserClientId: string;
  readonly activationId: string;
  readonly revisionId: string;
}

export type ProgramActivationUpdatedResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly diagnostics: readonly ProgramDiagnostic[] };

/**
 * What one activation of the requesting browser client runs next for its program's
 * declaration stream. The page asks after a `streamed` event and applies the answer in place with
 * the same `update`/`updated` report as head following.
 */
export interface ProgramActivationStreamRequest {
  readonly browserClientId: string;
  readonly activationId: string;
  readonly interpreted: ProgramInterpretedFormV1;
}

export type ProgramActivationStreamResult =
  /** No stream for this activation to follow, and it runs no streamed code. */
  | { readonly ok: true; readonly kind: "idle" }
  /** The stream's latest candidate, for the same activation id and the mount's client image; unsaved. */
  | {
      readonly ok: true;
      readonly kind: "streamed";
      readonly streamId: string;
      readonly seq: number;
      readonly revisionId: string;
      readonly successor: Uint8Array;
      readonly styleCandidates: readonly string[];
    }
  /**
   * The stream this activation ran is over: `admitted` carries the saved head (the server side
   * moved first, as for head following); `abandoned`, or an admitted head that could not be
   * issued or applied, carries the saved revision the activation is routed on (a revert in place).
   */
  | {
      readonly ok: true;
      readonly kind: "ended";
      readonly streamId: string;
      readonly outcome: "admitted" | "abandoned";
      readonly revisionId: string;
      readonly successor: Uint8Array;
      readonly styleCandidates: readonly string[];
    }
  | { readonly ok: false; readonly diagnostics: readonly ProgramDiagnostic[] };

/**
 * A program's saved head or compatibility changed; mounts re-read status. With `kind: "streamed"`
 * a declaration stream of the program has a new candidate or ended. Every page that may name the
 * program hears both kinds (`seesProgramChanges`).
 */
export interface ProgramChangeEvent {
  readonly programId: string;
  /** Absent for a change of head or compatibility. */
  readonly kind?: "streamed";
}

/**
 * The status row of an ephemeral program that ended: terminal, carrying its
 * KST_PROGRAM_ENDED. A program that never existed has no row.
 */
export interface ProgramEndedStatus {
  readonly programId: string;
  readonly eligibility: "ended";
  readonly head: null;
  readonly diagnostics: readonly ProgramDiagnostic[];
}

export interface ProgramActivationPort {
  /** Exact retained bytes of a library module held by a live activation or issued preview. */
  libraryModule?(url: string): Uint8Array | undefined;
  open(request: ProgramActivationOpenRequest): Promise<ProgramActivationOpenResult>;
  call(request: ProgramActivationCallRequest): Promise<ProgramActivationCallResult>;
  /** Idempotent. Unknown ids are ignored. */
  release(request: {
    readonly browserClientId: string;
    readonly activationIds: readonly string[];
  }): Promise<void>;
  /** The browser client is gone: release every activation it owns. */
  releaseClient(browserClientId: string): Promise<void>;
  /** One row per known program: its status, or its ended row; a missing program has none. */
  status(programIds: readonly string[]): Promise<readonly (ProgramStatus | ProgramEndedStatus)[]>;
  rebind(request: ProgramActivationRebindRequest): Promise<ProgramActivationRebindResult>;
  update(request: ProgramActivationUpdateRequest): Promise<ProgramActivationUpdateResult>;
  updated(request: ProgramActivationUpdatedRequest): Promise<ProgramActivationUpdatedResult>;
  stream(request: ProgramActivationStreamRequest): Promise<ProgramActivationStreamResult>;
  subscribe(listener: (event: ProgramChangeEvent) => void): () => void;
}
