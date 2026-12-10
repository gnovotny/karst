// The Pi Worker's platform in the browser runtime, which the browser image build selects in place of
// `pi-worker-platform.ts`. The Worker is a guest thread of the service process (pid 1), so Reset and
// teardown end it with the service. It loads Pi from the late `agent` image group, which the
// service installs before the Worker starts: a call here, a conversation through the Helm launch's
// `installPi` (`browser-helm-launch.ts`). Its environment blanks every provider credential, so Pi's
// `auth.json` is the only source, and carries the image profile Karst's extension needs.
import { KARSTBOX_HOME, KARSTBOX_PI_AGENT_DIRECTORY } from "@karst/os/browser-storage";
import {
  BROWSER_RUNTIME_BOOT_CONFIG_ENV,
  BROWSER_RUNTIME_IMAGE_VERSION_ENV,
  BROWSER_RUNTIME_PROFILE_ENV,
  BrowserRuntimeProfileError,
  readValidatedBrowserRuntimeProfile,
} from "@karst/os/browser-profile";

import { providerEnvironmentAllowance } from "./agent-provider-capabilities.js";
import { installBrowserLateImage } from "./browser-late-image.js";
import type { PiWorkerPlatform } from "./pi-worker-platform.js";

/**
 * Pi's ambient environment in the browser runtime. PI_OFFLINE is Pi 1.7.0's only switch for its
 * remote model catalog (pi.dev, which the relay refuses). It also stops Pi's other startup network
 * work (version and package checks, fd/rg downloads) and nothing else: model requests, logins and
 * token refreshes are unaffected. Codemode is off until its browser runtime is qualified.
 */
export function browserPiAmbientEnvironment(
  agentDirectory: string = KARSTBOX_PI_AGENT_DIRECTORY,
): Readonly<Record<string, string>> {
  return Object.freeze({
    HOME: KARSTBOX_HOME,
    TMPDIR: "/tmp",
    PATH: process.env.PATH ?? "/usr/bin:/bin",
    PI_CODING_AGENT_DIR: agentDirectory,
    PI_OFFLINE: "1",
    PI_SKIP_VERSION_CHECK: "1",
    KARST_PI_PRESENTATION_PROFILE: "direct",
  });
}

/** Blank provider credentials in the selected Pi environment; Pi's auth.json is its only source. */
export function browserPiEnvironment(
  parent: Readonly<Record<string, string | undefined>>,
  selected: Readonly<Record<string, string>>,
): Readonly<Record<string, string>> {
  const allowance = providerEnvironmentAllowance("pi");
  const isolated: Record<string, string> = {};
  for (const name of allowance.names) isolated[name] = "";
  for (const name of Object.keys(parent)) {
    if (allowance.prefixes.some((prefix) => name.startsWith(prefix))) isolated[name] = "";
  }
  // Karst's extension in the Pi Worker loads this release's platform, which runs only under the
  // image's profile, and its in-process agent MCP proxy reads its descriptor under that profile's
  // file modes.
  const profile: Record<string, string> = {};
  for (const name of [
    BROWSER_RUNTIME_PROFILE_ENV,
    BROWSER_RUNTIME_BOOT_CONFIG_ENV,
    BROWSER_RUNTIME_IMAGE_VERSION_ENV,
  ]) {
    const value = parent[name];
    if (value !== undefined) profile[name] = value;
  }
  // Browser Codemode is disabled until its runtime receives separate qualification.
  return Object.freeze({
    ...isolated,
    ...profile,
    ...selected,
    KARST_PI_PRESENTATION_PROFILE: "direct",
  });
}

export const piWorkerPlatform: PiWorkerPlatform = Object.freeze({
  install: async () => {
    const profile = readValidatedBrowserRuntimeProfile();
    if (profile === undefined) throw new BrowserRuntimeProfileError("boot-config-invalid");
    await installBrowserLateImage(profile, "agent");
  },
  // A conversation's launch refuses before its install finished (`browser-helm-launch.ts`).
  check: () => undefined,
  environment: (env) => browserPiEnvironment(process.env, env),
  serviceAmbient: () => browserPiAmbientEnvironment(),
} satisfies PiWorkerPlatform);
