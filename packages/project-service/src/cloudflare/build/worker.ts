// The Cloudflare build's Worker (`buildCloudflareWorkerOffThread`): builds the tree in `workerData`,
// on the image's compilers in the browser runtime and on the project's install natively, and posts
// the build, its coded refusal, or an uncoded failure.
import { parentPort, workerData } from "node:worker_threads";

import { DependencyRefusal } from "@karst/dependencies/diagnostics";
import { readValidatedBrowserRuntimeProfile } from "@karst/os/browser-profile";

import type { BuildWorkerMessage, BuildWorkerRequest } from "./launch.js";

/** `error`'s own code, fault and repair, when it carries them; undefined is an uncoded failure. */
function codedRefusal(
  error: unknown,
): Extract<BuildWorkerMessage, { refusal: unknown }>["refusal"] | undefined {
  const coded = (error instanceof DependencyRefusal ? error.diagnostic : error) as {
    code?: unknown;
    fault?: unknown;
    repair?: unknown;
  } | null;
  if (
    typeof coded?.code !== "string" ||
    !coded.code.startsWith("KST_") ||
    (coded.fault !== "user" && coded.fault !== "system") ||
    coded.repair === undefined
  )
    return undefined;
  return {
    code: coded.code,
    fault: coded.fault,
    message: error instanceof Error ? error.message : coded.code,
    repair: coded.repair as { id: string; params: Readonly<Record<string, unknown>> },
  };
}

const { projectRoot, tree, facts } = workerData as BuildWorkerRequest;
const profile = readValidatedBrowserRuntimeProfile();
let message: BuildWorkerMessage;
const started = performance.now();
try {
  const build =
    profile === undefined
      ? await (await import("./native.js")).buildNatively(projectRoot, tree, facts)
      : await (await import("./guest.js")).buildInGuest(profile, projectRoot, tree, facts);
  message = { build, ms: Math.round(performance.now() - started) };
} catch (error) {
  const refusal = codedRefusal(error);
  message =
    refusal === undefined
      ? { failure: error instanceof Error ? (error.stack ?? error.message) : String(error) }
      : { refusal };
}
// The image's providers may hold Workers of their own; end them before the answer.
if (profile !== undefined)
  await import("@karst/browser-runtime/providers")
    .then((providers) => providers.closeBrowserWasmProviders())
    .catch(() => undefined);
// Natively esbuild is a child process; an answer ends this Worker, and a child still running then
// stays a zombie until the service exits. 50 ms lets it leave; a failed stop keeps the answer.
else {
  await import("esbuild").then((esbuild) => esbuild.stop()).catch(() => undefined);
  await new Promise((resolve) => setTimeout(resolve, 50));
}
parentPort!.postMessage(message);
