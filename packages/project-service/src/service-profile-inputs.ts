/**
 * What a service start reads from the runtime profile, in one place for both halves: `direct`'s
 * start (`openNodeProjectService`) and `worker` mode's serving (`serving-thread.ts`) call it, so
 * they advertise the same tools and read the same `.env`. It loads no compile stack.
 */
import { BrowserRuntimeProfileError, type BrowserRuntimeProfile } from "@karst/os/browser-profile";

import {
  startupCompositionMaterial,
  type ProjectAgentCompositionMaterialResolver,
} from "./agent-composition.js";
import { nativeFilesystemForConfiguration } from "./definition.js";
import type { NodeProjectServiceDependencies } from "./native-project-service.js";
import { hostPhotoService } from "./photo-tools.js";
import { projectEnvironmentFile, type ProjectEnvironmentFileV1 } from "./project-env.js";
import type { ValidatedProjectRoot } from "./project-root.js";

export interface ServiceProfileInputsV1 {
  /** The startup composition: the advertised tools and the catalog served with them. */
  readonly composition: ReturnType<typeof startupCompositionMaterial>;
  /** `KARST_BROWSER_PREVIEW_ORIGIN` and `KARST_BROWSER_PAGE_ORIGIN`, under the profile only. */
  readonly browserAdvertisedOrigin?: string;
  readonly browserPageOrigin?: string;
  /** The environment file each launch reads and auth reads its secret from. */
  readonly environmentPath: string;
}

/** The environment file the launch reads and Helm Secrets edits, by profile. */
export function serviceEnvironmentFile(
  project: ValidatedProjectRoot,
  browserProfile: BrowserRuntimeProfile | undefined,
): ProjectEnvironmentFileV1 {
  return projectEnvironmentFile(
    project,
    browserProfile === undefined ? "native" : "browser-runtime",
  );
}

/**
 * The composition reports settings effective under the profile. The `dependency_*` tools are
 * advertised when the start observes dependency changes and a dependency transaction runs them: a
 * folder project's, or under the profile the browser runtime's, where the Karst installer runs it. The
 * photo tools need the host's photo search (`hostPhotoService`) and `agent.network` `"full"`. Under
 * the profile both browser origins are required (KST_BROWSER_RUNTIME_BOOT_CONFIGURATION_INVALID `boot-config-invalid`).
 */
export function serviceProfileInputs(
  project: ValidatedProjectRoot,
  dependencies: Pick<NodeProjectServiceDependencies, "observeDependencyChanges">,
  browserProfile: BrowserRuntimeProfile | undefined,
  resolver?: ProjectAgentCompositionMaterialResolver,
): ServiceProfileInputsV1 {
  const composition = startupCompositionMaterial(project, {
    browserRuntime: browserProfile !== undefined,
    dependencyChanges:
      (dependencies.observeDependencyChanges ?? false) !== false &&
      (browserProfile !== undefined || nativeFilesystemForConfiguration(project.configuration)),
    photoSearch: hostPhotoService(browserProfile !== undefined) !== undefined,
    ...(resolver === undefined ? {} : { resolver }),
  });
  const environmentPath = serviceEnvironmentFile(project, browserProfile).path;
  if (browserProfile === undefined) return { composition, environmentPath };
  const browserAdvertisedOrigin = process.env.KARST_BROWSER_PREVIEW_ORIGIN;
  const browserPageOrigin = process.env.KARST_BROWSER_PAGE_ORIGIN;
  if (browserAdvertisedOrigin === undefined || browserPageOrigin === undefined)
    throw new BrowserRuntimeProfileError("boot-config-invalid");
  return { composition, browserAdvertisedOrigin, browserPageOrigin, environmentPath };
}
