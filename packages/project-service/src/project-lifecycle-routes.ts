import {
  PROJECT_LIFECYCLE_REQUEST_MAX_BYTES,
  parseProjectLifecycleRequestV1,
  type ProjectLifecycleAcceptedV1,
  type ProjectLifecycleActionV1,
  type ProjectLifecycleDiagnosticV1,
  type ProjectLifecycleRequestV1,
} from "@karst/helm/project-protocol";
import type { ProjectConfigurationDrift } from "./configuration-drift.js";
import { isProjectDiagnosticError } from "@karst/authoring-surface/project-diagnostic";
import { projectLifecycleRunsActive, projectRestartConfigurationInvalid } from "./diagnostics.js";
import { HistoryRequestError } from "./project-history-diagnostics.js";

/**
 * The supervisor that can close this service and start it again: `karst start`, on the main
 * thread. Serving holds it and authoring's routes reach it as a serving port
 * (`ServingPortsV1.lifecycle`). Without one the lifecycle routes answer 404.
 */
export interface ProjectLifecycleSupervisorV1 {
  /**
   * A request: resolves when Reset can run, the starter record it writes from
   * (`.karst/starter.json`) is readable. Otherwise rejects with the coded refusal (KST_STARTER_RECORD_UNUSABLE),
   * before anything is closed.
   */
  requireReset(): Promise<void>;
  /**
   * A post: takes the request after its reply was handed to the HTTP writer. Sent at most once
   * per service; the supervisor then closes the service.
   */
  request(action: ProjectLifecycleActionV1): void;
}

/**
 * The Pi conversations of the running service (Helm's session set, on serving). Requests the
 * restart and reset handler sends from authoring; that handler awaits them, so it is not ordered.
 */
export interface ProjectLifecycleRuns {
  /**
   * A request Helm answers in one step, without awaiting authoring (its handler may be ordered):
   * `busy` when `endRuns` is false and authoring has a claimed generation run (`runsClaimed`) or a
   * conversation is starting or mid-turn (as Helm's conversation list shows `busy`); otherwise
   * Helm admits no further turn or queued send and starts ending running turns (`ending`). Once
   * one answered `ending`, every later one does.
   */
  end(endRuns: boolean, runsClaimed: boolean): Promise<"busy" | "ending">;
  /** A request: resolves once the turns `end` ends have settled or their Pi ended. Not ordered. */
  turnsEnded(): Promise<void>;
}

/** Authoring's generation runs, which it alone claims (`ProgramGeneration`). */
export interface ProjectLifecycleRunClaims {
  /** New run claims wait until the returned thaw is called, or `endClaims`, or the close. */
  freezeClaims(): () => void;
  /** The request was taken: waiting and later run claims refuse at once. */
  endClaims(): void;
  claimedRuns(): readonly string[];
  /** Cancel the program's claimed run; it is marked cancelled before this returns a promise. */
  cancel(request: { readonly programId: string }): Promise<unknown>;
}

export interface ProjectLifecycleRoutes {
  handle(bytes: Uint8Array | null, action: ProjectLifecycleActionV1): Promise<Response>;
}

function reply(value: unknown, status: number): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

function refusal(diagnostics: readonly ProjectLifecycleDiagnosticV1[], status: number): Response {
  return reply({ revision: 1, outcome: "refused", diagnostics }, status);
}

function wire(error: {
  readonly code: string;
  readonly fault: "user" | "system";
  readonly message: string;
  readonly repair?: ProjectLifecycleDiagnosticV1["repair"];
}): ProjectLifecycleDiagnosticV1 {
  return {
    code: error.code,
    fault: error.fault,
    message: error.message,
    ...(error.repair === undefined ? {} : { repair: error.repair }),
  };
}

/**
 * The accepted reply. The taken request's body hands it to the supervisor once the HTTP writer
 * has read it whole (or dropped it), so the reply leaves before the service starts closing. A
 * joining request's reply hands nothing off. `highWaterMark: 0`: the body reads its source only
 * on a read, so the boundary channel's eager read of the first chunk does not also run the pull
 * that hands off.
 */
function accepted(action: ProjectLifecycleActionV1, take?: () => void): Response {
  const body: ProjectLifecycleAcceptedV1 = { revision: 1, outcome: "accepted", action };
  if (take === undefined) return reply(body, 202);
  const bytes = new TextEncoder().encode(JSON.stringify(body));
  let sent = false;
  const handOff = (): void => {
    setTimeout(take, 0);
  };
  return new Response(
    new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          if (!sent) {
            sent = true;
            controller.enqueue(bytes);
            return;
          }
          controller.close();
          handOff();
        },
        cancel() {
          handOff();
        },
      },
      { highWaterMark: 0 },
    ),
    {
      status: 202,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
        "content-length": String(bytes.byteLength),
      },
    },
  );
}

/**
 * `POST /__karst/project/restart` and `/reset` behind the gateway's Origin and client guards.
 * The first accepted request is taken; one arriving later joins it and is answered with its action.
 * An author route on authoring that awaits serving's `runs` requests, so its handler is not
 * ordered (an ordered handler never awaits what the peer sends on its own channel).
 */
export function createProjectLifecycleRoutes(options: {
  readonly supervisor: ProjectLifecycleSupervisorV1;
  readonly configurationPath: string;
  /** `karst inspect`'s drift against the startup composition. */
  readonly inspectDrift: () => Promise<ProjectConfigurationDrift>;
  /** Late-bound: undefined before Helm's session set exists. */
  readonly runs: () => ProjectLifecycleRuns | undefined;
  /** Late-bound: undefined while programs do not run. */
  readonly runClaims?: () => ProjectLifecycleRunClaims | undefined;
}): ProjectLifecycleRoutes {
  let taken: ProjectLifecycleActionV1 | undefined;
  let handed = false;
  const take = (action: ProjectLifecycleActionV1) => () => {
    if (handed) return;
    handed = true;
    options.supervisor.request(action);
  };
  return Object.freeze({
    async handle(bytes: Uint8Array | null, action: ProjectLifecycleActionV1): Promise<Response> {
      const shape = (message: string, status: number): Response =>
        refusal([wire(new HistoryRequestError("request-shape", message))], status);
      if (bytes === null) {
        return shape("Project lifecycle requests require POST JSON.", 415);
      }
      let body: ProjectLifecycleRequestV1;
      try {
        if (bytes.byteLength > PROJECT_LIFECYCLE_REQUEST_MAX_BYTES) {
          return refusal(
            [wire(new HistoryRequestError("bound", "Project lifecycle request is too large."))],
            413,
          );
        }
        body = parseProjectLifecycleRequestV1(
          JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as unknown,
        );
      } catch {
        return shape("Project lifecycle request has an invalid shape.", 400);
      }
      if (taken !== undefined) return accepted(taken);
      if (action === "reset") {
        try {
          await options.supervisor.requireReset();
        } catch (error) {
          if (!isProjectDiagnosticError(error)) throw error;
          return refusal([wire(error)], 409);
        }
      }
      if (action === "restart") {
        // Reset rewrites the file, so only a restart needs a valid one.
        const drift = await options.inspectDrift();
        if ("diagnostic" in drift) {
          return refusal(
            [wire(projectRestartConfigurationInvalid(options.configurationPath)), drift.diagnostic],
            409,
          );
        }
      }
      const runs = options.runs();
      // Authoring alone claims runs: new claims wait while this decides, so the claimed runs read
      // here are all there are. With `endRuns` they are cancelled now, before Helm's end aborts
      // their turns, so each settles `cancelled`.
      const claims = options.runClaims?.();
      const thaw = claims?.freezeClaims();
      const claimed = claims?.claimedRuns() ?? [];
      const cancelled = body.endRuns
        ? Promise.all(
            claimed.map((programId) => claims!.cancel({ programId }).catch(() => undefined)),
          )
        : undefined;
      let decision: "busy" | "ending";
      try {
        // Helm checks its turns and stops admitting new ones in one step, so no turn starts
        // between the check and the end. Asked before `taken` is read, so the answer and the
        // claim below are one step too.
        decision = runs === undefined ? "ending" : await runs.end(body.endRuns, claimed.length > 0);
      } catch (error) {
        thaw?.();
        throw error;
      }
      // A request taken meanwhile ended the claims already.
      if (taken !== undefined) {
        thaw?.();
        return accepted(taken);
      }
      if (decision === "busy") {
        thaw?.();
        return refusal([wire(projectLifecycleRunsActive(action))], 409);
      }
      taken = action;
      claims?.endClaims();
      // From here no run is claimed and no conversation admits a turn or runs a queued send, and
      // a running turn (only with `endRuns`) ends before the close, so run markers record no
      // interrupted turn. An abort that fails has already ended its Pi, and the close ends every
      // other child.
      await Promise.all([cancelled, runs?.turnsEnded().catch(() => undefined)]);
      return accepted(action, take(action));
    },
  });
}
