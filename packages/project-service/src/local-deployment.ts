import { resolveFeatureFlags, type FeatureFlags } from "@karst/app-host/feature-flags";

import { authEnabledForConfiguration, authSignupForConfiguration } from "./definition.js";
import type { KarstConfiguration } from "./definition.js";

/** Local host composition: principal-free storage on the project-owned database. */
export const LOCAL_PROJECT_DEPLOYMENT = Object.freeze(
  resolveFeatureFlags({ storageEnabled: true }),
);

/**
 * The posture a project's agent is taught: the local composition, with end-user auth on and the
 * configured signup mode when auth is enabled. Auth is startup-bound, so this is read once at start.
 */
export function localProjectDeployment(configuration: KarstConfiguration): FeatureFlags {
  return authEnabledForConfiguration(configuration)
    ? Object.freeze(
        resolveFeatureFlags({
          storageEnabled: true,
          authEnabled: true,
          authSignup: authSignupForConfiguration(configuration),
        }),
      )
    : LOCAL_PROJECT_DEPLOYMENT;
}
