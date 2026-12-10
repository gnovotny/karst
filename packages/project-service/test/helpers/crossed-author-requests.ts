/**
 * The author request port as a test's gateway or program requests reach it: in `direct` mode the
 * port itself; in the loopback lane (`KARST_BOUNDARY_MODE=loopback`) its members cross a real
 * `MessageChannel` as the runtime's `loopback` mode carries them (`boundary-ports.ts`).
 */
import { MessageChannel } from "node:worker_threads";

import type { AuthorRequestsV1 } from "../../src/author-routes.js";
import { tablePathsV1 } from "../../src/authoring-proxy.js";
import { createBoundaryChannel } from "../../src/boundary-channel.js";
import {
  AUTHORING_PORTS_V1,
  exposePortsV1,
  proxyPortsV1,
  type BoundaryHandlersV1,
} from "../../src/boundary-ports.js";
import type { ProgramRequestsV1 } from "../../src/program-requests.js";
import { testBoundaryMode } from "./boundary-mode.js";

const PREFIX = "authoring.requests";

export function crossedAuthorRequests<T extends Partial<AuthorRequestsV1>>(requests: T): T {
  if (testBoundaryMode() === "direct") return requests;
  const { port1, port2 } = new MessageChannel();
  port1.unref();
  port2.unref();
  const handlers: BoundaryHandlersV1 = { requests: {}, posts: {} };
  const exposed = exposePortsV1(AUTHORING_PORTS_V1.requests, requests, PREFIX, handlers);
  // Must not throw: an error surfaces as the test run's uncaught exception.
  const fail = (error: unknown) =>
    queueMicrotask(() => {
      throw error;
    });
  createBoundaryChannel(port1, { ...handlers, onError: fail });
  const channel = createBoundaryChannel(port2, { onError: fail });
  if (exposed.length !== tablePathsV1(AUTHORING_PORTS_V1.requests, PREFIX).length)
    throw new TypeError("a crossed author request port exposes every member");
  return proxyPortsV1(AUTHORING_PORTS_V1.requests, channel, PREFIX, new Set(exposed)) as T;
}

/** The program requests through a crossed author request port's `program` member. */
export function crossedProgramRequests(requests: ProgramRequestsV1): ProgramRequestsV1 {
  if (testBoundaryMode() === "direct") return requests;
  const call = (member: string, ...args: unknown[]) =>
    (requests[member as keyof ProgramRequestsV1] as (...called: unknown[]) => unknown)(...args);
  const crossed = crossedAuthorRequests({
    route: () => Promise.reject(new TypeError("no routes")),
    control: () => Promise.reject(new TypeError("no control")),
    program: call,
  } as unknown as AuthorRequestsV1);
  return new Proxy({} as ProgramRequestsV1, {
    get: (_target, member) =>
      typeof member === "string"
        ? (...args: unknown[]) =>
            (crossed.program as (member: string, ...args: unknown[]) => unknown)(member, ...args)
        : undefined,
  });
}
