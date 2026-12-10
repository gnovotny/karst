/**
 * Authoring's end of the boundary channel: `ServingPortsV1` as
 * a proxy over the channel, and authoring's ports exposed to serving's end (`authoring-proxy.ts`):
 * `AuthoringPortsV1` at once, `HelmAuthoringPortsV1` at `startHelm`. Members cross as
 * `boundary-ports.ts` tables them.
 *
 * Every authoring event crosses as a channel event, in post order; one a structured clone cannot
 * carry fails the channel, so serving's copies never miss an event silently. The two one-shot
 * members post once they settle. When the channel fails (R10), every request pending in either
 * direction rejects, the event forwarder stops and the Helm ports' `peerFailed` runs (the
 * classifier's catalog sessions close). The channel closes after serving's last close step, `closeListener`.
 */
import type { ProjectActivityEventV1 } from "./activity.js";
import {
  AUTHORING_ONCE_V1,
  type OnceSettledV1,
  type ServingDescriptionV1,
} from "./authoring-proxy.js";
import {
  createBoundaryChannel,
  encodeBoundaryError,
  type BoundaryChannelOptionsV1,
  type BoundaryPortV1,
} from "./boundary-channel.js";
import {
  AUTHORING_PORTS_V1,
  exposePortsV1,
  HELM_PORTS_V1,
  proxyPortsV1,
  SERVING_PORTS_V1,
  type BoundaryHandlersV1,
} from "./boundary-ports.js";
import { crossObservationV1 } from "./observation-crossing.js";
import type { AuthoringPortsV1, HelmAuthoringPortsV1, ServingPortsV1 } from "./runtime-boundary.js";

export function openAuthoringEndV1(
  port: BoundaryPortV1,
  authoring: AuthoringPortsV1,
  serving: ServingDescriptionV1,
  timing?: BoundaryChannelOptionsV1["timing"],
): ServingPortsV1 {
  const handlers: BoundaryHandlersV1 = { requests: {}, posts: {} };
  exposePortsV1(AUTHORING_PORTS_V1, authoring, "authoring", handlers);
  handlers.requests.fence = { ordered: true, handle: () => undefined };
  let helm: HelmAuthoringPortsV1 | undefined;
  /** Serving closed: later events have no reader. */
  let closed = false;
  let stopEvents: (() => void) | undefined;
  const channel = createBoundaryChannel(port, {
    ...handlers,
    onError: (error) =>
      authoring.emitActivity(
        Object.freeze<ProjectActivityEventV1>({
          kind: "note",
          component: "boundary-channel",
          level: "error",
          message: error instanceof Error ? error.message : String(error),
        }),
      ),
    onFail: () => {
      closed = true;
      stopEvents?.();
      helm?.peerFailed?.();
    },
    ...(timing === undefined ? {} : { timing }),
  });
  for (const name of AUTHORING_ONCE_V1) {
    // After a failure the post is dropped: serving's one-shot rejected with it.
    const settled = (value: OnceSettledV1): void => channel.post("once", name, value);
    authoring[name].then(
      (value) => settled({ value }),
      (error: unknown) => settled({ error: encodeBoundaryError(error) }),
    );
  }
  stopEvents = authoring.events.subscribe((event) => {
    if (closed) return;
    try {
      channel.event(event);
    } catch (error) {
      channel.fail(
        `a ${event.kind} event could not cross: ${error instanceof Error ? error.message : String(error)}`,
      );
      throw error;
    }
  });
  const proxy = proxyPortsV1(
    SERVING_PORTS_V1,
    channel,
    "serving",
    new Set(serving.exposed),
    serving.values,
  ) as unknown as ServingPortsV1;
  return Object.freeze({
    ...proxy,
    async startHelm(ports: HelmAuthoringPortsV1) {
      helm = ports;
      const exposed = exposePortsV1(HELM_PORTS_V1, ports, "helm", handlers, {
        "helm.classifier": (member, answer) =>
          member === "observe" ? crossObservationV1(answer) : answer,
      });
      await channel.request("serving.startHelm", "", exposed);
    },
    fence: async () => {
      await channel.request("fence", "", null);
    },
    async closeListener(...args: Parameters<ServingPortsV1["closeListener"]>) {
      await proxy.closeListener(...args);
      closed = true;
      stopEvents?.();
      channel.close();
    },
  });
}
