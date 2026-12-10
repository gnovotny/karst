import { afterEach, describe, expect, it } from "vitest";

import {
  ACCEPTOR_SIDE,
  INITIATOR_SIDE,
  allocatePid,
  createLinkCounts,
  createPidCounter,
  deliverableSignal,
  openLink,
  postCounted,
} from "../src/node/shared/shared.js";

const ports: MessagePort[] = [];

afterEach(() => {
  for (const port of ports.splice(0)) port.close();
});

function pair() {
  const channel = new MessageChannel();
  ports.push(channel.port1, channel.port2);
  return channel;
}

describe("browser-node shared runtime identity", () => {
  it("names a deliverable signal by name or number, 0 for the probe", () => {
    expect(["SIGTERM", "15", 9, "0", 0].map(deliverableSignal)).toEqual([
      "SIGTERM",
      "SIGTERM",
      "SIGKILL",
      0,
      0,
    ]);
    expect(["SIGUSR1", "10", "-1", "SIGTERM ", "toString"].map(deliverableSignal)).toEqual(
      Array(5).fill(undefined),
    );
  });
  it("allocates one sequence through structured-cloned counter references", () => {
    const counter = createPidCounter();
    const clone = structuredClone(counter);
    expect([allocatePid(counter), allocatePid(clone), allocatePid(counter)]).toEqual([1, 2, 3]);
  });
});

describe("browser-node counted links", () => {
  it("delivers every final post before draining after an early peer-gone event", async () => {
    const { port1, port2 } = pair();
    const counts = createLinkCounts();
    const seen: unknown[] = [];
    let resolve!: () => void;
    const done = new Promise<void>((settle) => {
      resolve = settle;
    });
    const link = openLink(port2, counts, ACCEPTOR_SIDE, {
      message: (value) => seen.push(value),
      messageError: () => {
        throw new Error("unexpected messageerror");
      },
      drained: () => {
        seen.push("drained");
        resolve();
      },
    });
    for (let value = 0; value < 64; value++) postCounted(port1, counts, INITIATOR_SIDE, value);
    link.peerGone();
    expect(seen).toEqual([]);
    await done;
    expect(seen).toEqual([...Array.from({ length: 64 }, (_, index) => index), "drained"]);
  });

  it("does not count failed clone attempts or posts after the link closes", () => {
    const { port1, port2 } = pair();
    const counts = createLinkCounts();
    const link = openLink(port1, counts, INITIATOR_SIDE, {
      message: () => {},
      messageError: () => {},
      drained: () => {},
    });
    expect(() => link.post(() => {})).toThrow();
    expect(Atomics.load(new Int32Array(counts), INITIATOR_SIDE)).toBe(0);
    link.post("sent");
    expect(Atomics.load(new Int32Array(counts), INITIATOR_SIDE)).toBe(1);
    link.close();
    link.post("closed");
    expect(Atomics.load(new Int32Array(counts), INITIATOR_SIDE)).toBe(1);
    port2.close();
  });

  it("counts a messageerror delivery before draining", () => {
    const { port1, port2 } = pair();
    const counts = createLinkCounts();
    const seen: string[] = [];
    const link = openLink(port2, counts, ACCEPTOR_SIDE, {
      message: () => seen.push("message"),
      messageError: () => seen.push("messageerror"),
      drained: () => seen.push("drained"),
    });
    Atomics.add(new Int32Array(counts), INITIATOR_SIDE, 1);
    link.peerGone();
    port2.dispatchEvent(new MessageEvent("messageerror"));
    expect(seen).toEqual(["messageerror", "drained"]);
    port1.close();
  });
});
