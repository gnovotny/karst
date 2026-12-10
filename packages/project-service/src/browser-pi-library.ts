// The browser image ships one Pi build, its rebuilt `dist/bundle`, in the late `agent` image
// group. The Pi Worker (`pi-worker.ts`) and Karst's extension inside it load Pi's library API from
// that bundle; the service process installs the group before it starts the Worker
// (`browser-pi-worker-platform.ts`, the Helm launch's `installPi`). The browser release build
// selects this module in place of `pi-library.ts`.
import { pathToFileURL } from "node:url";

import type { PiHttpDispatcher, PiLibrary } from "./pi-library.js";

export type { PiHttpDispatcher, PiLibrary };

const PI_LIBRARY = "/workspace/node_modules/@earendil-works/pi-coding-agent/dist/bundle/index.js";

export function importPiLibrary(): Promise<PiLibrary> {
  return import(pathToFileURL(PI_LIBRARY).href) as Promise<PiLibrary>;
}

/**
 * None: Pi's proxy settings have no effect in the browser runtime, whose model requests go through
 * the model bridge or the page's fetch and whose guest network goes through the relay. The bundle
 * has no `dist/core/http-dispatcher.js` either.
 */
export async function importPiHttpDispatcher(): Promise<PiHttpDispatcher | undefined> {
  return undefined;
}
