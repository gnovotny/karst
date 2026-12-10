import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";

import { DependencyRefusal, releasePatchMismatch } from "@karst/dependencies/diagnostics";

export type PiLibrary = typeof import("@earendil-works/pi-coding-agent");

/** Pi's HTTP setup (`dist/core/http-dispatcher.js`), which its CLI applies before a session. */
export interface PiHttpDispatcher {
  applyHttpProxySettings(httpProxy: string | undefined): void;
  configureHttpDispatcher(timeoutMs?: number): void;
}

/**
 * Pi's library API, for the Pi Worker (`pi-worker.ts`, `pi-service-operations.ts`) and Karst's Pi
 * extension, which runs inside Pi; the service's main isolate never calls it. The browser image
 * build replaces this module with `browser-pi-library.ts`, which loads the image's Pi bundle.
 */
export function importPiLibrary(): Promise<PiLibrary> {
  loadPatchedPiAgentLoop();
  return import("@earendil-works/pi-coding-agent");
}

/**
 * Pi's HTTP dispatcher module. Pi's exports map names only its index, so the module is addressed
 * beside it; a pinned-Pi update that moves it fails this import.
 */
export async function importPiHttpDispatcher(): Promise<PiHttpDispatcher | undefined> {
  loadPatchedPiAgentLoop();
  const index = import.meta.resolve("@earendil-works/pi-coding-agent");
  const dispatcherUrl = new URL("./core/http-dispatcher.js", index).href;
  return (await import(dispatcherUrl)) as PiHttpDispatcher;
}

const PI_AGENT_CORE = "@earendil-works/pi-agent-core";
/** Pi's agent loop as Node resolves it, in any install layout. */
const AGENT_LOOP = /\/node_modules\/@earendil-works\/pi-agent-core\/dist\/agent-loop\.js$/u;
/**
 * `patches/@earendil-works__pi-agent-core@1.7.0.patch`'s line (docs/ENVIRONMENT.md D48); release
 * assembly refuses a copy without it.
 */
export const PATCHED_PI_AGENT_LOOP_LINE =
  "// A thrown `toolResult` answers the call as given (see `AgentTool.prepareArguments`).";
/**
 * The release's patched agent loop and its package manifest, beside the release's modules
 * (`assemble-release.mjs` `copyReleasePiAgentLoop`).
 */
const RELEASE_AGENT_LOOP = new URL("./pi-agent-core/", import.meta.url);

let hooked = false;

/**
 * Loads Pi's agent loop with the D48 patch in this thread. An install that applied the patch
 * (pnpm `patchedDependencies`, a created project's npm applier) loads as installed; an install that
 * did not, such as `npm install --global`, loads the release's patched copy (`copy`) in its place,
 * at the installed URL, so its imports resolve as installed. An unpatched install of another
 * version refuses on load with KST_RELEASE_PATCH_NOT_APPLICABLE.
 */
export function loadPatchedPiAgentLoop(copy: URL = RELEASE_AGENT_LOOP): void {
  if (hooked) return;
  hooked = true;
  registerHooks({
    load(url, context, nextLoad) {
      const loaded = nextLoad(url, context);
      if (!AGENT_LOOP.test(url)) return loaded;
      const text =
        typeof loaded.source === "string"
          ? loaded.source
          : Buffer.from(loaded.source as Uint8Array).toString("utf8");
      if (text.includes(PATCHED_PI_AGENT_LOOP_LINE)) return loaded;
      const manifest = (at: URL) =>
        (JSON.parse(readFileSync(at, "utf8")) as { version?: unknown }).version;
      const installed = manifest(new URL("../package.json", url));
      const patched = manifest(new URL("package.json", copy));
      // The release's patch is for its own version only: the installation is not the release's.
      if (installed !== patched)
        throw new DependencyRefusal(
          releasePatchMismatch(
            PI_AGENT_CORE,
            String(installed),
            `patches/@earendil-works__pi-agent-core@${String(patched)}.patch`,
            fileURLToPath(url),
          ),
        );
      return {
        format: loaded.format,
        source: readFileSync(new URL("agent-loop.js", copy), "utf8"),
        shortCircuit: true,
      };
    },
  });
}
