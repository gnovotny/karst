// A browser-launched child for `process.test.ts`, run on a node:worker_threads thread by the
// test's fake page. Like browser boot, it sets argv and `__browserRuntime.process` before loading anything
// that reads them, then runs the scenario named by argv[2].
import { parentPort, workerData } from "node:worker_threads";

import type { BrowserProcess } from "../../web/protocol.js";

// browser-node ports have no `ref`, so the ring's default hold holds nothing there. Model that: a
// child that waits only on a ring stays alive only through the runtime hold.
const NativeMessageChannel = globalThis.MessageChannel;
globalThis.MessageChannel = class {
  readonly port1: { close(): void };
  readonly port2: { close(): void };
  constructor() {
    const native = new NativeMessageChannel();
    this.port1 = { close: () => native.port1.close() };
    this.port2 = { close: () => native.port2.close() };
  }
} as unknown as typeof MessageChannel;

const thin = (workerData as { thin: Omit<BrowserProcess, "port"> & { argv: string[] } }).thin;
process.argv = [...thin.argv];
(globalThis as { __browserRuntime?: unknown }).__browserRuntime = Object.freeze({ process: Object.freeze({ ...thin }) });

const { createChildChannels, createProcessRuntime } = await import("../../src/runtime/process.js");
const { THIN_TEST_LAYOUT } = await import("./process-layout.js");

const scenario = process.argv[2];
if (scenario === "protocol") {
  const channels = createChildChannels(THIN_TEST_LAYOUT);
  // Blocks this thread until the parent ends the channel.
  const credential = Buffer.from(channels.readAllSync("credential")).toString("utf8");
  let gate = "";
  const byte = new Uint8Array(1);
  while (!gate.endsWith("\n")) {
    if (channels.receiveSync("gate", byte) === 0) throw new Error("gate ended early");
    gate += String.fromCharCode(byte[0]!);
  }
  const self = createProcessRuntime().identity.self();
  channels.writeSync("readiness", `${JSON.stringify({ credential, gate, self })}\n`);
  // Only the runtime hold keeps this thread alive while it waits for the lifeline to end.
  const lifeline = channels.readable("lifeline", { cancellable: true });
  lifeline.resume();
  lifeline.once("end", () => {
    let afterParent = "written";
    try { channels.writeSync("readiness", "after\n"); } catch (error) { afterParent = String((error as { code?: unknown }).code); }
    parentPort!.postMessage({ lifelineEnded: true, afterParent });
    process.exitCode = 5;
  });
} else if (scenario === "exit-early") {
  const channels = createChildChannels(THIN_TEST_LAYOUT);
  // Not closed: the child's exit ends the parent's reader.
  channels.writeSync("readiness", "bye\n");
} else {
  throw new Error(`unknown scenario ${String(scenario)}`);
}
