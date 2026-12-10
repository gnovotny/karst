import type { AuthoredSiteRef } from "@karst/atlas";
import {
  PROGRAM_REQUEST_MAX_BYTES,
  programHostFaultV1,
  ownProgramGenerationCancelRequestV1,
  ownProgramGenerationResetRequestV1,
  ownProgramGenerationSaveRequestV1,
  ownProgramGenerationGenerateRequestV1,
  ownProgramGenerationProgramRequestV1,
  ownProgramGenerationRepairRequestV1,
  type ProgramGenerationGatewayPort,
  type ProgramGenerationRefusedV1,
  type ProgramGenerationRunV1,
  type ProgramWireDiagnosticV1,
} from "./program-protocol";

export const PROGRAMS_PROVIDER_KEY: unique symbol = Symbol.for("karst.programs.provider.v7");
/** Bound on one provider request, answer included. */
const PROGRAMS_REQUEST_TIMEOUT_MS = 30_000;

/** A coded refusal as data. `code` and `reason` repeat the diagnostic's code and `repair.params.reason`. */
type ProgramsProviderRefusal = {
  readonly ok: false;
  readonly code: string;
  readonly reason: string;
  readonly message: string;
  readonly programId: string | null;
  readonly runId: string | null;
  readonly run: ProgramGenerationRunV1 | null;
  readonly diagnostic: ProgramWireDiagnosticV1;
};

/** `joined` (generate only): the create joined a concurrent one of the same name; this prompt was not run. */
type ProgramsStartResult =
  | {
      readonly ok: true;
      readonly programId: string;
      readonly runId: string;
      readonly joined?: true;
    }
  | ProgramsProviderRefusal;

type ProgramsStatusResult =
  | {
      readonly ok: true;
      readonly programId: string;
      readonly head: string | null;
      readonly persistence: "ephemeral" | "durable";
      readonly settledHead: string | null;
      readonly savedHead: string | null;
      readonly reservation: "pending" | "fulfilled" | "unfulfilled" | null;
      readonly run: ProgramGenerationRunV1 | null;
      readonly asking: boolean;
      readonly generationUnavailable?: ProgramWireDiagnosticV1;
    }
  | ProgramsProviderRefusal;

type ProgramsCancelResult =
  | {
      readonly ok: true;
      readonly programId: string;
      readonly runId: string;
      readonly run: ProgramGenerationRunV1 | null;
    }
  | ProgramsProviderRefusal;

type ProgramsSaveResult =
  | { readonly ok: true; readonly programId: string; readonly savedHead: string }
  | ProgramsProviderRefusal;

type ProgramsReleaseResult =
  | { readonly ok: true; readonly programId: string; readonly persistence: "ephemeral" | "durable" }
  | ProgramsProviderRefusal;

/** Internal gateway operations installed into the served runtime; revision 6 exposes only the mount. */
export interface ProgramsOperations {
  generate(request: {
    readonly prompt: string;
    readonly name?: string;
    readonly programId?: string;
    readonly site?: { readonly address: AuthoredSiteRef; readonly releaseImageId: string };
    readonly expectedHead?: string;
    readonly persistence?: "ephemeral" | "durable";
    readonly interactive?: true;
  }): Promise<ProgramsStartResult>;
  status(request: { readonly programId: string }): Promise<ProgramsStatusResult>;
  cancel(request: {
    readonly programId: string;
    readonly runId?: string;
  }): Promise<ProgramsCancelResult>;
  repair(request: {
    readonly programId: string;
    readonly expectedHead?: string;
    readonly problem?: string;
  }): Promise<ProgramsStartResult>;
  save(request: {
    readonly programId: string;
    readonly expectedHead: string;
  }): Promise<ProgramsSaveResult>;
  release(request: { readonly programId: string }): Promise<ProgramsReleaseResult>;
  reset(request: {
    readonly name?: string;
    readonly programId?: string;
  }): Promise<{ readonly ok: true; readonly programId: string | null } | ProgramsProviderRefusal>;
}

export interface ProgramsProvider {
  readonly revision: 7;
  readonly Program: unknown;
}

export interface ProgramsProviderBinding {
  readonly provider: ProgramsProvider;
  readonly operations: ProgramsOperations;
  /**
   * The served client library the page booted (the same namespace the lifecycle controller binds).
   * Installs the provider on the page global once its library exports `Program`. Answers
   * an undo that restores the previous library's component, for a boot that rolls back.
   */
  bindLibrary(namespace: Readonly<Record<string, unknown>>): () => void;
}

export interface ProgramsProviderOptions {
  /** Absent: every request resolves KST_PROGRAM_MOUNT_HOST_FAILED `gateway-unavailable`. */
  readonly gateway: ProgramGenerationGatewayPort | undefined;
  /** The page global the specifier reads (the document's window). */
  readonly target: object;
  readonly timeoutMs?: number;
}

function refusalOf(answer: ProgramGenerationRefusedV1): ProgramsProviderRefusal {
  const params = answer.diagnostic.repair.params;
  const reason = typeof params?.reason === "string" ? params.reason : answer.diagnostic.repair.id;
  const runId = typeof params?.runId === "string" ? params.runId : (answer.run?.runId ?? null);
  return Object.freeze({
    ok: false as const,
    code: answer.diagnostic.code,
    reason,
    message: answer.diagnostic.message,
    programId: answer.programId,
    runId,
    run: answer.run,
    diagnostic: answer.diagnostic,
  });
}

function faultOf(programId: string | null, detail: string): ProgramsProviderRefusal {
  const diagnostic = programHostFaultV1("gateway-unavailable", programId ?? "", detail);
  return Object.freeze({
    ok: false as const,
    code: diagnostic.code,
    reason: "gateway-unavailable",
    message: diagnostic.message,
    programId,
    runId: null,
    run: null,
    diagnostic,
  });
}

/** The request body bound the gateway enforces, checked before sending. */
function withinBound(body: object): void {
  const bytes = new TextEncoder().encode(JSON.stringify(body)).byteLength;
  if (bytes > PROGRAM_REQUEST_MAX_BYTES) {
    throw new TypeError(
      `karst/programs request encodes to ${String(bytes)} bytes; the limit is ` +
        `${String(PROGRAM_REQUEST_MAX_BYTES)}`,
    );
  }
}

export function createProgramsProvider(options: ProgramsProviderOptions): ProgramsProviderBinding {
  const gateway = options.gateway;
  const timeoutMs = options.timeoutMs ?? PROGRAMS_REQUEST_TIMEOUT_MS;
  let component: unknown;
  let installed = false;

  /**
   * One bounded exchange. A gateway that does not answer within the bound is aborted and the call
   * resolves KST_PROGRAM_MOUNT_HOST_FAILED; a transport failure resolves the same way.
   */
  const bounded = async <T, R>(
    programId: string | null,
    send: (gateway: ProgramGenerationGatewayPort, signal: AbortSignal) => Promise<T>,
    map: (answer: T) => R,
  ): Promise<R | ProgramsProviderRefusal> => {
    if (gateway === undefined)
      return faultOf(programId, "this page has no program generation gateway");
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const answer = await Promise.race([
        send(gateway, abort.signal),
        new Promise<"timeout">((resolve) => {
          timer = setTimeout(() => resolve("timeout"), timeoutMs);
        }),
      ]);
      if (answer === "timeout") {
        abort.abort();
        return faultOf(programId, `no answer within ${String(timeoutMs)} ms`);
      }
      return map(answer);
    } catch (error) {
      return faultOf(programId, error instanceof Error ? error.message : String(error));
    } finally {
      clearTimeout(timer);
    }
  };

  const operations: ProgramsOperations = Object.freeze({
    async generate(request: {
      readonly prompt: string;
      readonly name?: string;
      readonly programId?: string;
      readonly site?: { readonly address: AuthoredSiteRef; readonly releaseImageId: string };
      readonly expectedHead?: string;
      readonly persistence?: "ephemeral" | "durable";
      readonly interactive?: true;
    }) {
      const body = ownProgramGenerationGenerateRequestV1({
        revision: 1,
        prompt: request?.prompt,
        ...(request?.programId === undefined ? {} : { programId: request.programId }),
        ...(request?.name === undefined ? {} : { name: request.name }),
        ...(request?.site === undefined ? {} : { site: request.site }),
        ...(request?.expectedHead === undefined ? {} : { expectedHead: request.expectedHead }),
        ...(request?.persistence === undefined ? {} : { persistence: request.persistence }),
        ...(request?.interactive === undefined ? {} : { interactive: request.interactive }),
      });
      withinBound(body);
      return bounded(
        body.programId ?? null,
        (port, signal) =>
          port.generate(
            {
              prompt: body.prompt,
              ...(body.programId === undefined ? {} : { programId: body.programId }),
              ...(body.expectedHead === undefined ? {} : { expectedHead: body.expectedHead }),
              ...(body.persistence === undefined ? {} : { persistence: body.persistence }),
              ...(body.interactive === undefined ? {} : { interactive: body.interactive }),
              ...(body.name === undefined ? {} : { name: body.name }),
              ...(body.site === undefined ? {} : { site: body.site }),
            },
            signal,
          ),
        (answer): ProgramsStartResult =>
          answer.kind === "refused"
            ? refusalOf(answer)
            : Object.freeze({
                ok: true as const,
                programId: answer.programId,
                runId: answer.runId,
                ...(answer.joined === true ? { joined: true as const } : {}),
              }),
      );
    },
    async status(request: { readonly programId: string }) {
      const body = ownProgramGenerationProgramRequestV1({
        revision: 1,
        programId: request?.programId,
      });
      return bounded(
        body.programId,
        (port, signal) => port.generation(body.programId, signal),
        (answer): ProgramsStatusResult =>
          Object.freeze({
            ok: true as const,
            programId: answer.programId,
            head: answer.head,
            persistence: answer.persistence,
            settledHead: answer.settledHead,
            savedHead: answer.savedHead,
            reservation: answer.reservation,
            run: answer.run,
            asking: answer.asking,
            ...(answer.generationUnavailable === undefined
              ? {}
              : { generationUnavailable: answer.generationUnavailable }),
          }),
      );
    },
    async cancel(request: { readonly programId: string; readonly runId?: string }) {
      const body = ownProgramGenerationCancelRequestV1({
        revision: 1,
        programId: request?.programId,
        ...(request?.runId === undefined ? {} : { runId: request.runId }),
      });
      return bounded(
        body.programId,
        (port, signal) =>
          port.cancel(
            {
              programId: body.programId,
              ...(body.runId === undefined ? {} : { runId: body.runId }),
            },
            signal,
          ),
        (answer): ProgramsCancelResult =>
          answer.kind === "refused"
            ? refusalOf(answer)
            : Object.freeze({
                ok: true as const,
                programId: answer.programId,
                runId: answer.runId,
                run: answer.run,
              }),
      );
    },
    async repair(request: {
      readonly programId: string;
      readonly expectedHead?: string;
      readonly problem?: string;
    }) {
      const body = ownProgramGenerationRepairRequestV1({
        revision: 1,
        programId: request?.programId,
        origin: "application",
        ...(request?.problem === undefined ? {} : { problem: request.problem }),
        ...(request?.expectedHead === undefined ? {} : { expectedHead: request.expectedHead }),
      });
      withinBound(body);
      return bounded(
        body.programId,
        (port, signal) =>
          port.repair(
            {
              programId: body.programId,
              origin: "application",
              ...(body.problem === undefined ? {} : { problem: body.problem }),
              ...(body.expectedHead === undefined ? {} : { expectedHead: body.expectedHead }),
            },
            signal,
          ),
        (answer): ProgramsStartResult =>
          answer.kind === "refused"
            ? refusalOf(answer)
            : Object.freeze({
                ok: true as const,
                programId: answer.programId,
                runId: answer.runId,
              }),
      );
    },
    async save(request: { readonly programId: string; readonly expectedHead: string }) {
      const body = ownProgramGenerationSaveRequestV1({
        revision: 1,
        programId: request?.programId,
        expectedHead: request?.expectedHead,
      });
      return bounded(
        body.programId,
        (port, signal) =>
          port.save({ programId: body.programId, expectedHead: body.expectedHead }, signal),
        (answer): ProgramsSaveResult =>
          answer.kind === "refused"
            ? refusalOf(answer)
            : Object.freeze({
                ok: true as const,
                programId: answer.programId,
                savedHead: answer.savedHead,
              }),
      );
    },
    async release(request: { readonly programId: string }) {
      const body = ownProgramGenerationProgramRequestV1({
        revision: 1,
        programId: request?.programId,
      });
      return bounded(
        body.programId,
        (port, signal) => port.release(body.programId, signal),
        (answer): ProgramsReleaseResult =>
          answer.kind === "refused"
            ? refusalOf(answer)
            : Object.freeze({
                ok: true as const,
                programId: answer.programId,
                persistence: answer.persistence,
              }),
      );
    },
    async reset(request: { readonly name?: string; readonly programId?: string }) {
      const body = ownProgramGenerationResetRequestV1({ revision: 1, ...request });
      return bounded(
        body.programId ?? null,
        (port, signal) =>
          port.reset(
            body.name === undefined ? { programId: body.programId! } : { name: body.name },
            signal,
          ),
        (answer) =>
          answer.kind === "refused"
            ? refusalOf(answer)
            : Object.freeze({ ok: true as const, programId: answer.programId }),
      );
    },
  });

  const provider: ProgramsProvider = Object.freeze({
    revision: 7,
    get Program() {
      return component;
    },
  });
  return Object.freeze({
    provider,
    operations,
    bindLibrary(namespace: Readonly<Record<string, unknown>>): () => void {
      const nothing = (): void => undefined;
      if (namespace === null || typeof namespace !== "object") return nothing;
      const mount = namespace.Program;
      if (typeof mount !== "function") return nothing;
      if (typeof namespace.installProgramsOperations === "function")
        namespace.installProgramsOperations(operations);
      const previous = component;
      component = mount;
      if (!installed) {
        installed = true;
        (options.target as Record<PropertyKey, unknown>)[PROGRAMS_PROVIDER_KEY] = provider;
      }
      // Without a previous library the component is undefined again and the specifier renders
      // `fallback`; a component of a runtime that is not the page's would cross Solid instances.
      return () => {
        if (component === mount) component = previous;
      };
    },
  });
}
