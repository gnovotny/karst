// The thin page broker (`runtime.js`) with fake NodeGuests, and the service process's browser HTTP endpoints over
// its broker port: HTTP between "processes" with the peer ids the page assigns (U5 tests).
import type { HttpEndpoints } from "@karst/os";

import { createBroker, type Broker } from "../../src/runtime/broker.js";
import { createHttpEndpoints } from "../../src/runtime/http.js";
import { createProcessHost } from "../../src/node/host/process-host.js";
import { FakeNodeGuest } from "../../test/fixtures/runtime.js";
import { hostChannel } from "../../test/fixtures/host-channel.js";
import { createRuntime, type Runtime, type RuntimeEvent } from "../../web/runtime.js";

/** A hold that counts what is still held. */
export function countingHold() {
  let held = 0;
  const hold = () => {
    held += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      held -= 1;
    };
  };
  return {
    hold,
    get held() {
      return held;
    },
  };
}

export interface HttpFixture {
  readonly runtime: Runtime;
  /** The service process's broker. */
  readonly broker: Broker;
  /** The service process's endpoints: requests it makes arrive from pid 1. */
  readonly endpoints: HttpEndpoints;
  readonly holds: ReturnType<typeof countingHold>;
}

export async function startHttpRuntime(
  onEvent: (event: RuntimeEvent) => void = () => {},
): Promise<HttpFixture> {
  const workers: FakeNodeGuest[] = [];
  const runtime = createRuntime({
    createProcessHost,
    createNodeGuest: () => {
      const worker = new FakeNodeGuest("/workspace");
      workers.push(worker);
      return worker;
    },
    bootPath: "/.browser-runtime/boot.cjs",
    onEvent,
    locks: { query: async () => ({ held: [] }) },
  });
  await runtime.launchRoot({ argv: ["node", "/runtime/bin.js"], cwd: "/workspace" });
  const broker = createBroker(hostChannel(workers[0]!));
  const holds = countingHold();
  const endpoints = createHttpEndpoints({ broker: () => broker, hold: holds.hold });
  return { runtime, broker, endpoints, holds };
}
