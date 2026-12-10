/**
 * Serving's end of the boundary channel: `AuthoringPortsV1` and,
 * at `startHelm`, `HelmAuthoringPortsV1` as proxies over the channel, and serving's own ports
 * exposed to authoring's end (`serving-proxy.ts`). Members cross as `boundary-ports.ts` tables
 * them.
 *
 * Authoring's events arrive as channel events and are delivered to serving's subscribers through
 * a local event port, in arrival order. A subscriber that joins late (the gateway, at `listen`)
 * starts from serving's copy of the served release's start state, which a direct subscriber reads
 * from authoring (`createServedRelease`'s `initially`): the current hold, or a refusal while a
 * release is promoted (until a reset), admissions are closed or a preview shows.
 *
 * Authoring stopped: when the channel fails before serving's `closeListener` answered, so not
 * in the runtime's close order (in `worker` mode, the Worker died), serving holds delivery with
 * KST_AUTHORING_STOPPED (KST_AUTHORING_STOPPED_NOT_RESTARTED once nothing restarts it) and keeps the release it serves: `stopped`, then
 * the reason the Worker's owner gives (`stop`). A request it sends after that rejects with the
 * hold's code; one in flight then rejects with KST_AUTHORING_OUTCOME_UNKNOWN (outcome unknown), except a read, which
 * changed nothing and rejects with the hold's code: an author route without a body (a GET), or a
 * control read (`status`, `inspectDatabaseCleanup`).
 */
import { projectBrowserBootHoldV1 } from "@karst/browser-shell/project-browser-protocol";
import type { ProjectActivityEventV1 } from "./activity.js";
import type { AuthorRouteRequestV1 } from "./author-routes.js";
import {
  createAuthoringEvents,
  type AuthoringEventPortV1,
  type AuthoringEventV1,
} from "./authoring-events.js";
import {
  createBoundaryChannel,
  decodeBoundaryError,
  type BoundaryChannelV1,
  type BoundaryErrorV1,
  type BoundaryPortV1,
} from "./boundary-channel.js";
import {
  AUTHORING_PORTS_V1,
  exposePortsV1,
  HELM_PORTS_V1,
  portDataV1,
  proxyPortsV1,
  SERVING_PORTS_V1,
  type BoundaryHandlersV1,
  type PortTableV1,
} from "./boundary-ports.js";
import { type ProjectDiagnosticError } from "@karst/authoring-surface/project-diagnostic";
import {
  authoringOutcomeUnknown,
  authoringUnavailable,
  isBoundaryChannelFailure,
  type AuthoringUnavailableReason,
} from "./diagnostics.js";
import { knownRostersV1, receiveObservationV1 } from "./observation-crossing.js";
import type { AuthoringPortsV1, HelmAuthoringPortsV1, ServingPortsV1 } from "./runtime-boundary.js";

/** What authoring's end builds its serving proxy from: the members serving has, and its data. */
export interface ServingDescriptionV1 {
  readonly exposed: readonly string[];
  readonly values: Readonly<Record<string, unknown>>;
}

/** A one-shot member as it crosses: posted once it settles. */
export type OnceSettledV1 = { readonly value: unknown } | { readonly error: BoundaryErrorV1 };

/** The one-shot members of `AuthoringPortsV1`, posted as `once` by member name. */
export const AUTHORING_ONCE_V1 = ["portsWired", "controlMembers"] as const;

/** Every member path of `table`, for a port whose members are all required. */
export function tablePathsV1(table: PortTableV1, prefix: string): string[] {
  return Object.entries(table).flatMap(([key, entry]) =>
    typeof entry.kind === "string"
      ? entry.kind === "data"
        ? []
        : [`${prefix}.${key}`]
      : tablePathsV1(entry as PortTableV1, `${prefix}.${key}`),
  );
}

/**
 * Serving's copy of what a subscriber joining now starts from, by `createServedRelease`'s rule: it
 * joins while no release is served, admissions wait and no preview shows, so a `reset` admits one
 * again.
 */
function servedStart() {
  let served = false;
  let waiting = true;
  let previewing = false;
  let held: AuthoringEventV1 | undefined;
  return {
    observe(event: AuthoringEventV1): void {
      if (event.kind !== "served") return;
      const { update } = event;
      switch (update.kind) {
        case "held":
          held = update.body === undefined ? undefined : event;
          return;
        case "promoted":
          served = true;
          waiting = false;
          previewing = false;
          held = undefined;
          return;
        case "closed":
          waiting = false;
          previewing = false;
          return;
        case "reset":
          served = false;
          waiting = true;
          previewing = false;
          return;
        case "preview":
          previewing = true;
          return;
        case "preview-reverted":
          previewing = false;
          return;
        case "shell":
        case "staged":
          return;
      }
    },
    read(): readonly AuthoringEventV1[] {
      if (served || !waiting || previewing)
        throw new TypeError("a served release subscriber joined after its state changed");
      return held === undefined ? [] : [held];
    },
  };
}

/** The control members that change nothing. */
const CONTROL_READS: ReadonlySet<string> = new Set(["status", "inspectDatabaseCleanup"]);

/**
 * What a request answers when authoring stopped while it was in flight: a read changed nothing,
 * so it answers the hold, as one sent after the death does; any other may have taken effect.
 */
function interrupted(
  stopped: ProjectDiagnosticError,
  verb: string,
  member: string,
  value: unknown,
): ProjectDiagnosticError {
  if (verb === "authoring.requests.route") {
    const [request] = (value as { readonly args: readonly [AuthorRouteRequestV1] }).args;
    return request.body === null ? stopped : authoringOutcomeUnknown(`${verb} ${request.route}`);
  }
  if (verb === "authoring.requests.control" && CONTROL_READS.has(member)) return stopped;
  return authoringOutcomeUnknown(member === "" ? verb : `${verb} ${member}`);
}

/**
 * Serving's end of the boundary channel. `onFailed` hears the channel fail before serving's close
 * order completed (authoring stopped, or this end failed on its own), after the hold is set.
 */
export function openServingEndV1(
  port: BoundaryPortV1,
  onFailed?: (error: ProjectDiagnosticError) => void,
): {
  readonly authoring: AuthoringPortsV1;
  /** Exposes serving's ports; answers what authoring's end builds its proxy from. */
  serve(serving: ServingPortsV1): ServingDescriptionV1;
  /**
   * Authoring stopped for `reason` (its owner classified the death): fails the channel, or holds
   * again with the reason when the channel already failed. Ignored after serving's close.
   */
  stop(reason: AuthoringUnavailableReason, evidence: string): void;
  /**
   * Authoring's side has ended: closes this end's port, as the port's own `close` does natively.
   * Chrome fires no port `close`, and a port with a listener holds its thread open. Before
   * serving's close order completed it fails the channel as a closed port does.
   */
  ended(): void;
  /** Activity of the side that runs serving, delivered to serving's subscribers (Helm's feed). */
  announce(event: ProjectActivityEventV1): void;
} {
  const handlers: BoundaryHandlersV1 = { requests: {}, posts: {} };
  const note = (message: string): ProjectActivityEventV1 =>
    Object.freeze({ kind: "note", component: "boundary-channel", level: "error", message });
  // Reported as authoring's own port reports a listener error; a failing note is not reported.
  const events: AuthoringEventPortV1 = createAuthoringEvents((error, event) => {
    if (event.kind === "activity" && event.event.kind === "note") return;
    authoring.emitActivity(
      note(
        `a ${event.kind} event listener failed: ${error instanceof Error ? error.message : String(error)}`,
      ),
    );
  });
  const start = servedStart();
  events.initially(start.read);
  const once = new Map(
    AUTHORING_ONCE_V1.map((name) => {
      let settle!: { resolve(value: unknown): void; reject(error: unknown): void };
      const promise = new Promise<unknown>((resolve, reject) => {
        settle = { resolve, reject };
      });
      promise.catch(() => undefined);
      return [name as string, { promise, ...settle }] as const;
    }),
  );
  handlers.requests.fence = { ordered: true, handle: () => undefined };
  handlers.posts.once = {
    ordered: true,
    handle(member, value) {
      const settled = value as OnceSettledV1;
      const entry = once.get(member);
      if ("error" in settled) entry?.reject(decodeBoundaryError(settled.error));
      else entry?.resolve(settled.value);
    },
  };
  /** Set once serving's last close step answered: a failure after it is the orderly close. */
  let listenerClosed = false;
  /** Set when the channel failed before that: authoring stopped. */
  let stopped: ProjectDiagnosticError | undefined;
  /** The channel failure that stopped it, and why, once its owner said. */
  let stoppedBy = "";
  let reason: AuthoringUnavailableReason = "stopped";
  /** Records the stop and holds delivery with it, keeping the release served. */
  const hold = (): void => {
    stopped = authoringUnavailable(reason, stoppedBy);
    const held: AuthoringEventV1 = Object.freeze({
      kind: "served",
      update: Object.freeze({
        kind: "held",
        body: projectBrowserBootHoldV1("lifecycle-pending", stopped),
      }),
    });
    start.observe(held);
    events.post(held);
  };
  const raw = createBoundaryChannel(port, {
    ...handlers,
    events: {
      ordered: true,
      handle(value) {
        const event = value as AuthoringEventV1;
        start.observe(event);
        events.post(event);
      },
    },
    // After a failure the note is dropped: nothing hears it.
    onError: (error) =>
      authoring.emitActivity(note(error instanceof Error ? error.message : String(error))),
    onFail: (error) => {
      for (const entry of once.values()) entry.reject(error);
      if (listenerClosed) return;
      // Runs before the rejected requests' handlers, which then read `stopped`.
      stoppedBy = error.message;
      hold();
      onFailed?.(error);
    },
  });
  /** The channel serving's proxies send on: once authoring stopped, its requests answer coded. */
  const channel = Object.freeze<BoundaryChannelV1>({
    ...raw,
    async request(verb, member, value, options) {
      // A fresh error per request, so each refusal carries its caller's stack.
      if (stopped !== undefined) throw authoringUnavailable(reason, stoppedBy);
      try {
        return await raw.request(verb, member, value, options);
      } catch (error) {
        if (stopped === undefined || !isBoundaryChannelFailure(error)) throw error;
        throw interrupted(stopped, verb, member, value);
      }
    },
  });
  const authoring = Object.freeze({
    ...proxyPortsV1(
      AUTHORING_PORTS_V1,
      channel,
      "authoring",
      new Set(tablePathsV1(AUTHORING_PORTS_V1, "authoring")),
    ),
    events: Object.freeze({ subscribe: events.subscribe }),
    portsWired: once.get("portsWired")!.promise,
    controlMembers: once.get("controlMembers")!.promise,
    fence: async () => {
      await channel.request("fence", "", null);
    },
  }) as unknown as AuthoringPortsV1;
  return {
    authoring,
    announce(event) {
      events.post(Object.freeze({ kind: "activity", event }));
    },
    stop(next, evidence) {
      if (listenerClosed) return;
      reason = next;
      if (stopped === undefined) raw.fail(evidence);
      else hold();
    },
    ended() {
      raw.fail("the port closed");
    },
    serve(serving) {
      // The rosters this connection's observations decoded last, which the next ones reuse parts of.
      const known = knownRostersV1();
      const exposed = exposePortsV1(SERVING_PORTS_V1, serving, "serving", handlers);
      const closeListener = handlers.requests["serving.closeListener"]!;
      handlers.requests["serving.closeListener"] = {
        ...closeListener,
        handle: async (member, value, signal) => {
          const answer = await closeListener.handle(member, value, signal);
          listenerClosed = true;
          return answer;
        },
      };
      handlers.requests["serving.startHelm"] = {
        ordered: false,
        handle: (_member, value) =>
          serving.startHelm(
            proxyPortsV1(
              HELM_PORTS_V1,
              channel,
              "helm",
              new Set(value as readonly string[]),
              {},
              {
                "helm.classifier": (member, answer) =>
                  member === "observe" ? receiveObservationV1(answer, known) : answer,
              },
            ) as unknown as HelmAuthoringPortsV1,
          ),
      };
      return { exposed, values: portDataV1(SERVING_PORTS_V1, serving, "serving") };
    },
  };
}
