// The PGlite worker's launch channels, imported by the parent (`pglite-infrastructure.ts`) and the
// child (`pglite-worker.ts`). Only a `ProcessLauncher`/`ChildChannels` implementation maps names to
// transport slots.
import type { Readable } from "node:stream";
import type { ChildChannels, LaunchChannelLayout } from "@karst/os";

/**
 * Compact order (on Node: gate 3, lifeline 4, readiness 5). Earlier launches reserved descriptors
 * 3 and 4 unused; both ends now take the numbering from this layout, so reserved slots would be
 * dead entries every implementation carries.
 */
export const PGLITE_WORKER_CHANNELS = Object.freeze([
  { name: "gate", direction: "to-child" },
  { name: "lifeline", direction: "to-child" },
  { name: "readiness", direction: "from-child" },
] as const) satisfies LaunchChannelLayout;

/**
 * The worker's lifeline. Cancellable: a pending read on it must not keep the worker alive after
 * `destroy()` while the parent's end stays open.
 */
export function pgliteWorkerLifeline(channels: ChildChannels): Readable {
  return channels.readable("lifeline", { cancellable: true });
}

/** Resolves once the parent ends the gate with exactly `token`. */
export async function awaitPGliteWorkerGate(channels: ChildChannels, token: string): Promise<void> {
  const gate = channels.readable("gate");
  gate.setEncoding("utf8");
  let bytes = "";
  await new Promise<void>((resolve, reject) => {
    gate.on("data", (chunk: string | Buffer) => {
      bytes += String(chunk);
      if (bytes.length > token.length + 1) {
        gate.destroy();
        reject(new TypeError("PGlite worker launch gate is invalid"));
      }
    });
    gate.once("end", () => {
      if (bytes === `${token}\n`) resolve();
      else reject(new TypeError("PGlite worker launch gate is invalid"));
    });
    gate.once("error", reject);
  });
}

/**
 * The readiness channel's first line: the worker has durably published `launch-owner.json`. The
 * parent then proves the file and the process once instead of polling for it.
 */
interface PGliteWorkerLaunchOwnerNoticeV1 {
  readonly revision: 1;
  readonly kind: "pglite-worker-launch-owner-published";
  readonly processId: number;
}

export function writePGliteWorkerLaunchOwnerNotice(
  channels: ChildChannels,
  processId: number,
): void {
  const notice: PGliteWorkerLaunchOwnerNoticeV1 = {
    revision: 1,
    kind: "pglite-worker-launch-owner-published",
    processId,
  };
  channels.writeSync("readiness", `${JSON.stringify(notice)}\n`);
}

/** The readiness channel's second and last line. */
export function writePGliteWorkerReadiness(channels: ChildChannels, ready: unknown): void {
  channels.writeSync("readiness", `${JSON.stringify(ready)}\n`);
}

/** Ends the parent's readiness stream even if this worker outlives its server. */
export function closePGliteWorkerReadiness(channels: ChildChannels): void {
  channels.close("readiness");
}
