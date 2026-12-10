// What the Pi Worker host (`pi-worker-host.ts`) needs of its platform, natively. The browser image
// build replaces this module with `browser-pi-worker-platform.ts`.
import { nodePinnedPiCliPath } from "./agent-provider-node.js";

export interface PiWorkerPlatform {
  /** Makes Pi loadable before a service call starts the Worker. */
  install(): Promise<void>;
  /** Throws when a Worker cannot start here (KST_HELM_CLIENT_UNAVAILABLE `client-missing`). */
  check(): void;
  /** The Worker's environment for a launch's shared provider environment. */
  environment(env: Readonly<Record<string, string>>): Readonly<Record<string, string>>;
  /** The ambient environment a service call's Worker composes its provider environment from. */
  serviceAmbient(): Readonly<Record<string, string | undefined>>;
}

export const piWorkerPlatform: PiWorkerPlatform = Object.freeze({
  install: async () => undefined,
  // The pinned Pi installed with Karst.
  check: () => {
    nodePinnedPiCliPath();
  },
  environment: (env) => env,
  serviceAmbient: () => process.env,
} satisfies PiWorkerPlatform);
