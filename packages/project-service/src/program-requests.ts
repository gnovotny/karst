/**
 * Authoring's program requests: everything serving asks of the program side, as data in and data
 * out. The activation owner, the style service, the generation runner and the program store stay
 * with authoring; serving's `/__karst/program/*` routes, its library fetches, Helm's page context and
 * an account demotion reach them only here, through the author request port
 * (`AuthorRequestsV1.program`).
 *
 * An issue (open, update, stream) answers its successor bytes with the styles of its class
 * candidates, compiled here for the page's release, so a mount costs one request. A call crosses as
 * its encoded arguments and answers its encoded result: decoded arguments can hold `FormData`,
 * which no message port carries. The caller's user crosses as assertion claims, minted here as the
 * call is sent to the host.
 *
 * Every member answers null while no activation owner (or style service) is bound: programs are off,
 * or the open failed before binding them. Before the open bound its ports, a member waits for it.
 */
import type { UserAssertionClaims } from "@karst/app-host/user-assertion";
import type { ProgramServerHostErrorV1 } from "@karst/app-host/program-server-host-protocol";
import type { ProgramObservationSourceBasisV1 } from "@karst/atlas";
import type {
  ProgramStylesResponseV1,
  ProgramWireDiagnosticV1,
  ProgramStylesV1,
} from "@karst/browser-shell/program-protocol";
import type { ProjectBrowserReleaseV1 } from "@karst/browser-shell/project-browser-protocol";
import { decodeTransportTuple, encodeOperationResult } from "@karst/server-operation";

import type {
  ProgramActivationOpenRequest,
  ProgramActivationOpenResult,
  ProgramActivationPort,
  ProgramActivationRebindRequest,
  ProgramActivationRebindResult,
  ProgramActivationStreamRequest,
  ProgramActivationStreamResult,
  ProgramActivationUpdatedRequest,
  ProgramActivationUpdatedResult,
  ProgramActivationUpdateRequest,
  ProgramActivationUpdateResult,
} from "./program-activation-port.js";
import type { ProgramActivations } from "./program-activations.js";
import type { ProgramDiagnostic } from "./program-store.js";
import type { ProgramStyleServiceV1 } from "./program-styles.js";
import type { ProjectProgramGenerationPort } from "./project-browser-service.js";
import type { ProgramWorkspacePort } from "./program-workspace.js";

/** What the requests call of the activation owner. */
export type ProgramActivationOwnerV1 = Omit<ProgramActivationPort, "subscribe"> &
  Pick<ProgramActivations, "observationBasis">;

/**
 * An issue's answer: the owner's result with its class candidates replaced by their styles (absent
 * with no style service), or refused by the owner or by its styles (already wire diagnostics).
 */
type Issued<R> =
  | (R extends { readonly ok: true; readonly styleCandidates: readonly string[] }
      ? Omit<R, "styleCandidates"> & { readonly styles?: ProgramStylesV1 }
      : Exclude<R, { readonly ok: false }>)
  | {
      readonly ok: false;
      readonly diagnostics: readonly (ProgramDiagnostic | ProgramWireDiagnosticV1)[];
    };
export type ProgramOpenAnswerV1 = Issued<ProgramActivationOpenResult>;
export type ProgramUpdateAnswerV1 = Issued<ProgramActivationUpdateResult>;
export type ProgramStreamAnswerV1 = Issued<ProgramActivationStreamResult>;

/** An update or stream directive, with the page's release: its styles compile for it. */
type WithRelease<T> = T & { readonly release?: ProjectBrowserReleaseV1 };

export type ProgramCallRequestV1 = {
  readonly activationId: string;
  readonly browserClientId: string;
  /** The transport tuple as the page encoded it. */
  readonly encodedArgs: string;
  /** The caller's assertion claims; absent for a signed-out caller and with auth disabled. */
  readonly user?: UserAssertionClaims;
  /** The page shows a partial preview: an entry call refuses KST_PREVIEW_BLOCKS_DATA_ACCESS. */
  readonly partialPreview?: true;
} & (
  | { readonly entryId: string; readonly querySourceId?: never }
  | { readonly querySourceId: string; readonly entryId?: never }
);

export type ProgramCallAnswerV1 =
  | { readonly kind: "returned"; readonly encodedResult: string }
  | { readonly kind: "failed"; readonly error: ProgramServerHostErrorV1 }
  /** The arguments do not decode as a transport tuple. */
  | { readonly kind: "invalid" };

export interface ProgramRequestsV1 {
  open(request: ProgramActivationOpenRequest): Promise<ProgramOpenAnswerV1 | null>;
  update(
    request: WithRelease<ProgramActivationUpdateRequest>,
  ): Promise<ProgramUpdateAnswerV1 | null>;
  stream(
    request: WithRelease<ProgramActivationStreamRequest>,
  ): Promise<ProgramStreamAnswerV1 | null>;
  call(request: ProgramCallRequestV1): Promise<ProgramCallAnswerV1 | null>;
  rebind(request: ProgramActivationRebindRequest): Promise<ProgramActivationRebindResult | null>;
  updated(request: ProgramActivationUpdatedRequest): Promise<ProgramActivationUpdatedResult | null>;
  /** Idempotent; unknown ids are ignored. */
  release(request: {
    readonly browserClientId: string;
    readonly activationIds: readonly string[];
  }): Promise<void | null>;
  /**
   * The browser client is gone: release every activation it owns, the program references of the
   * runs it requested or joined, and its Helm program views.
   */
  releaseClient(browserClientId: string): Promise<void | null>;
  /** One row per known program; a missing program has none. */
  status(
    programIds: readonly string[],
  ): Promise<Awaited<ReturnType<ProgramActivationPort["status"]>> | null>;
  /** `/styles`: classes the page names, compiled for its retained release. */
  styles(request: {
    readonly release: ProjectBrowserReleaseV1;
    readonly classes: readonly string[];
    readonly epochId?: string;
  }): Promise<ProgramStylesResponseV1 | null>;
  /** Exact retained bytes of a library module a live activation was issued; else undefined. */
  libraryModule(url: string): Promise<Uint8Array | undefined>;
  /** `ProgramActivations.observationBasis`: undefined for an unknown or unsaved record. */
  observationBasis(
    basis: Parameters<ProgramActivations["observationBasis"]>[0],
  ): Promise<ProgramObservationSourceBasisV1 | undefined>;
  /** Whether the program exists, live or durable. */
  exists(programId: string): Promise<boolean>;
  /** Ends the generation runs a demoted caller started on project programs. */
  cancelStartedBy(userId: string): Promise<void>;
}

/** What the requests read; each getter is late bound. */
export interface ProgramRequestPortsV1 {
  /** The activation owner (`ProgramActivations`). */
  readonly program?: () => ProgramActivationOwnerV1 | undefined;
  readonly programStyles?: () => ProgramStyleServiceV1 | undefined;
  readonly programGeneration?: () =>
    | Pick<ProjectProgramGenerationPort, "cancelStartedBy" | "releaseClient">
    | undefined;
  readonly programExists?: (programId: string) => Promise<boolean>;
  /** Helm's program views (`ProgramWorkspacePort`): a client's end releases its views. */
  readonly programWorkspace?: () => Pick<ProgramWorkspacePort, "releaseClient"> | undefined;
  /** Signs a call's user for the host; set with auth enabled. */
  readonly mintUserAssertion?: (claims: UserAssertionClaims, nowMs: number) => string;
}

/**
 * `bound` reads a late-bound port, waiting for the open to bind its ports when it has not yet; it
 * is the author request port's.
 */
export function createProgramRequests(
  ports: ProgramRequestPortsV1,
  bound: <T>(read: (() => T | undefined) | undefined) => Promise<T | undefined>,
): ProgramRequestsV1 {
  const owner = () => bound(ports.program);
  /** `result` with its class candidates' styles for `release` (none without it); theirs refuse it. */
  const issued = async <
    R extends { readonly ok: true; readonly styleCandidates: readonly string[] },
  >(
    result: R,
    release: ProjectBrowserReleaseV1 | undefined,
  ) => {
    const { styleCandidates, ...issue } = result;
    const service = release === undefined ? undefined : await bound(ports.programStyles);
    const styles = await service?.styles(release!, styleCandidates);
    if (styles?.ok === false) return { ok: false as const, diagnostics: styles.diagnostics };
    return { ...issue, ...(styles === undefined ? {} : { styles: styles.styles }) };
  };
  const requests: ProgramRequestsV1 = {
    async open(request) {
      const activations = await owner();
      if (activations === undefined) return null;
      const result = await activations.open(request);
      if (!result.ok) return result;
      // The page never learns an activation it cannot use.
      const unused = () =>
        activations.release({
          browserClientId: request.browserClientId,
          activationIds: [result.activationId],
        });
      const answer = await issued(result, request.release).catch(async (error: unknown) => {
        await unused().catch(() => undefined);
        throw error;
      });
      if (!answer.ok) await unused();
      return answer;
    },
    async update({ release, ...request }) {
      const result = await (await owner())?.update(request);
      return result === undefined ? null : result.ok ? issued(result, release) : result;
    },
    async stream({ release, ...request }) {
      const result = await (await owner())?.stream(request);
      if (result === undefined) return null;
      // The streamed and ended directives keep their own shape (`Omit` over the union would merge them).
      if (!result.ok || result.kind === "idle") return result;
      return (await issued(result, release)) as ProgramStreamAnswerV1;
    },
    async call({ encodedArgs, user, ...request }) {
      const activations = await owner();
      if (activations === undefined) return null;
      const decoded = decodeTransportTuple(encodedArgs);
      if (!decoded.ok) return { kind: "invalid" };
      const mint = ports.mintUserAssertion;
      const result = await activations.call({
        ...request,
        args: decoded.value as readonly unknown[],
        ...(user === undefined || mint === undefined
          ? {}
          : { mintUserToken: () => mint(user, Date.now()) }),
      });
      if (!result.ok) return { kind: "failed", error: result.error };
      const encoded = encodeOperationResult(result.value);
      if (!encoded.ok)
        throw new TypeError(
          `program activation returned invalid operation result: ${encoded.failure.reason}`,
        );
      return { kind: "returned", encodedResult: encoded.encoded };
    },
    async rebind(request) {
      return (await owner())?.rebind(request) ?? null;
    },
    async updated(request) {
      return (await owner())?.updated(request) ?? null;
    },
    async release(request) {
      const activations = await owner();
      return activations === undefined ? null : activations.release(request);
    },
    async releaseClient(browserClientId) {
      ports.programGeneration?.()?.releaseClient(browserClientId);
      ports.programWorkspace?.()?.releaseClient(browserClientId);
      const activations = await owner();
      return activations === undefined ? null : activations.releaseClient(browserClientId);
    },
    async status(programIds) {
      return (await owner())?.status(programIds) ?? null;
    },
    async styles({ release, classes, epochId }) {
      return (await bound(ports.programStyles))?.styles(release, classes, epochId) ?? null;
    },
    async libraryModule(url) {
      return (await owner())?.libraryModule?.(url);
    },
    async observationBasis(basis) {
      return (await owner())?.observationBasis(basis);
    },
    async exists(programId) {
      return (await ports.programExists?.(programId)) ?? false;
    },
    async cancelStartedBy(userId) {
      await ports.programGeneration?.()?.cancelStartedBy(userId);
    },
  };
  return Object.freeze(requests);
}
