import { resolveObjectURL } from "node:buffer";
import { dirname, join } from "node:path";
import { Worker } from "node:worker_threads";
import type { ProcessLauncher } from "@karst/os";
import { BROWSER_IMAGE_WORKER_SCOPE, type BrowserRuntimeProfile } from "@karst/os/browser-profile";
import { nodeProcessLauncher } from "@karst/os/node/launcher";

/**
 * Build-only launcher for the starter's runtime scripts (the Strada checker): a host Node
 * child. The browser release's `@karst/os/node` launcher needs the browser runtime, which
 * the build host does not boot; the service process launches the same script through that runtime.
 */
export const starterBuildScriptLauncher: ProcessLauncher = nodeProcessLauncher;

/** Build-only host for the image's Oxide WASM worker. No application or browser boots. */
export function installStarterBuildWorkers(
  profile: Pick<BrowserRuntimeProfile, "bootConfigPath" | "imageVersion">,
): () => Promise<void> {
  const imageRoot = dirname(profile.bootConfigPath);
  const imagePrefix = `${BROWSER_IMAGE_WORKER_SCOPE}${profile.imageVersion}/`;
  const workers = new Set<Worker>();
  const globals = ["self", "Worker", "crossOriginIsolated", "location"] as const;
  const previous = globals.map(
    (name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const,
  );
  class CompilerWorker extends EventTarget {
    onmessage: ((event: MessageEvent) => void) | null = null;
    onerror: ((event: Event & { message: string }) => void) | null = null;
    private readonly worker: Worker;

    constructor(url: string | URL) {
      super();
      const address = String(url);
      const blob = address.startsWith("blob:") ? resolveObjectURL(address) : undefined;
      const path = blob === undefined ? new URL(address).pathname : undefined;
      if (blob === undefined && !path?.startsWith(imagePrefix)) {
        throw new TypeError(`starter compiler worker is outside the selected image: ${address}`);
      }
      this.worker = new Worker(new URL(`data:text/javascript,${encodeURIComponent(WORKER_HOST)}`), {
        workerData: {
          blob,
          path: path === undefined ? undefined : join(imageRoot, path.slice(imagePrefix.length)),
          imageRoot,
          imagePrefix,
        },
      });
      workers.add(this.worker);
      this.worker.on("exit", () => workers.delete(this.worker));
      this.worker.on("message", (data: unknown) => {
        const event = new MessageEvent("message", { data });
        this.onmessage?.(event);
        this.dispatchEvent(event);
      });
      this.worker.on("error", (error: Error) => {
        const event = Object.assign(new Event("error"), { message: error.message });
        this.onerror?.(event);
        this.dispatchEvent(event);
      });
    }

    postMessage(value: unknown): void {
      this.worker.postMessage(value);
    }
    terminate(): void {
      void this.worker.terminate();
    }
  }
  for (const [name, value] of Object.entries({
    self: globalThis,
    Worker: CompilerWorker,
    crossOriginIsolated: true,
    location: { href: "https://starter.invalid/" },
  })) {
    Object.defineProperty(globalThis, name, { configurable: true, value });
  }
  return async () => {
    await Promise.all([...workers].map((worker) => worker.terminate()));
    for (const [name, descriptor] of previous) {
      if (descriptor === undefined) Reflect.deleteProperty(globalThis, name);
      else Object.defineProperty(globalThis, name, descriptor);
    }
  };
}

const WORKER_HOST = `
import { parentPort, workerData } from "node:worker_threads";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
const events = new EventTarget();
globalThis.self = globalThis;
globalThis.postMessage = value => parentPort.postMessage(value);
globalThis.addEventListener = events.addEventListener.bind(events);
globalThis.removeEventListener = events.removeEventListener.bind(events);
globalThis.fetch = async url => {
  const path = new URL(String(url)).pathname;
  if (!path.startsWith(workerData.imagePrefix)) throw new TypeError("compiler fetch is outside the selected image");
  return new Response(await readFile(join(workerData.imageRoot, path.slice(workerData.imagePrefix.length))));
};
const source = workerData.blob === undefined ? await readFile(workerData.path, "utf8") : await workerData.blob.text();
// The browser provider bundle must select its browser event adapter in this Node worker too.
globalThis.process = undefined;
await import("data:text/javascript," + encodeURIComponent(source));
parentPort.on("message", data => {
  const event = new MessageEvent("message", { data });
  globalThis.onmessage?.(event);
  events.dispatchEvent(event);
});
`;
