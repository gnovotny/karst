/**
 * The Cloudflare build in a Worker thread of its own, so serving does not stall: on the image's
 * compilers in the browser runtime (`guest.ts`), on the project's install natively (`native.ts`).
 */
import { Worker } from "node:worker_threads";

import { CloudflareDeployError } from "../deploy-error.js";
import type { CloudflareWorkerBuildV1 } from "../worker-build.js";
import type { DeployBuildFactsV1 } from "./facts.js";
import { buildFault } from "./refusal.js";

/**
 * How long a build may run before its Worker is ended; T7's app builds in about 7 s in Chrome.
 * The browser runtime's `worker_threads` takes no `resourceLimits`, so the deadline is the bound.
 */
export const BUILD_DEADLINE_MS = 300_000;

/** What the build Worker posts: the build, or its failure. */
export type BuildWorkerMessage =
  | { readonly build: CloudflareWorkerBuildV1; readonly ms: number }
  | {
      readonly refusal: Pick<CloudflareDeployError, "code" | "fault" | "message" | "repair">;
    }
  | { readonly failure: string };

export interface BuildWorkerRequest {
  readonly projectRoot: string;
  readonly tree: ReadonlyMap<string, Uint8Array>;
  readonly facts: DeployBuildFactsV1;
}

/**
 * The build Worker's entry. Source-tree execution starts the TypeScript entry through tsx; the
 * release starts its bundled `cloudflare-build-worker.js`.
 */
function buildWorkerLaunch(): Readonly<{ url: URL; execArgv?: string[] }> {
  const fromTypeScript = import.meta.url.endsWith(".ts");
  const url = new URL(
    fromTypeScript ? "./worker.ts" : "./cloudflare-build-worker.js",
    import.meta.url,
  );
  return fromTypeScript ? { url, execArgv: ["--import", import.meta.resolve("tsx")] } : { url };
}

/**
 * Builds `tree` in a Worker thread of its own, which ends with the build or its coded refusal. The
 * Worker selects the image from the environment it inherits, as the service process does.
 */
export function buildCloudflareWorkerOffThread(
  tree: ReadonlyMap<string, Uint8Array>,
  input: Readonly<{ projectRoot: string; facts: DeployBuildFactsV1; deadlineMs?: number }>,
): Promise<CloudflareWorkerBuildV1> {
  const launch = buildWorkerLaunch();
  const request: BuildWorkerRequest = { projectRoot: input.projectRoot, tree, facts: input.facts };
  const worker = new Worker(launch.url, {
    name: "karst-cloudflare-build",
    workerData: request,
    ...(launch.execArgv === undefined ? {} : { execArgv: launch.execArgv }),
  });
  const deadlineMs = input.deadlineMs ?? BUILD_DEADLINE_MS;
  return new Promise<CloudflareWorkerBuildV1>((resolve, reject) => {
    let settled = false;
    const settle = (outcome: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      void worker.terminate();
      outcome();
    };
    const deadline = setTimeout(
      () =>
        settle(() =>
          reject(buildFault("cloudflare-build-deadline", `no build within ${deadlineMs} ms`)),
        ),
      deadlineMs,
    );
    worker.once("message", (message: BuildWorkerMessage) =>
      settle(() => {
        if ("build" in message) resolve(message.build);
        else if ("refusal" in message) {
          const { code, fault, message: text, repair } = message.refusal;
          reject(new CloudflareDeployError(code, fault, text, repair));
        } else reject(buildFault("cloudflare-build", message.failure));
      }),
    );
    worker.once("error", (error) =>
      settle(() => reject(buildFault("cloudflare-build-worker", error.message))),
    );
    worker.once("exit", (code) =>
      settle(() =>
        reject(buildFault("cloudflare-build-worker", `the Worker exited with code ${code}`)),
      ),
    );
  });
}
