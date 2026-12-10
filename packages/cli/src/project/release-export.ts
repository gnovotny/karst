/**
 * `export` and Helm's local Export run the command's own eject projection under the running
 * release's policy; a source checkout has none and refuses with KST_INSTALLED_PACKAGE_MISSING. The service loads this
 * module by URL on first use (`exporterModule`), on the thread that holds history: in `worker`
 * boundary mode that is the authoring Worker, which a function cannot reach. The release bundles it
 * as `dist/karst-export.js`.
 */
import type { ProjectExportPortV1 } from "@karst/project-service";
import { createProjectExportPort, releaseEjectPolicy } from "../eject-command.js";

export const projectExportPort: ProjectExportPortV1 = createProjectExportPort(releaseEjectPolicy);
