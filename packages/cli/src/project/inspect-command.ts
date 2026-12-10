import {
  acceptKarstConfiguration,
  locateProjectRoot,
  probeFixedControlSocket,
  type ValidatedProjectRoot,
} from "@karst/project-service/project-root";
import type { ProjectControlStatus } from "@karst/project-service";
import {
  nodeProjectCommandDependencies,
  renderProjectStatus,
  reportProjectError,
  type ProjectCommandDependencies,
} from "./command-common.js";
import { inspectControlServer } from "./control-client.js";

export const INSPECT_USAGE = "usage: karst inspect";

export async function runInspectCli(
  args: readonly string[],
  dependencies = nodeProjectCommandDependencies(),
): Promise<number> {
  if (args.length !== 0) {
    dependencies.io.error(INSPECT_USAGE);
    return 2;
  }
  try {
    const located = await locateProjectRoot(dependencies.cwd, dependencies.projectFs);
    const probe = await probeFixedControlSocket(
      located,
      dependencies.projectFs,
      dependencies.browserProfile,
    );
    const inspection =
      probe.kind === "ready"
        ? await inspectControlServer(located, dependencies.controlChannel)
        : { service: "stopped" as const };
    const status =
      inspection.service === "running"
        ? inspection.status
        : await inspectStopped(await acceptKarstConfiguration(located, dependencies.projectFs));
    dependencies.io.out(`service: ${inspection.service}`);
    for (const line of renderProjectStatus(status)) dependencies.io.out(line);
    return 0;
  } catch (error) {
    return reportProjectError(error, dependencies, "connection");
  }
}

/** Reading the retained files loads most of the service's modules, so only a stopped project does. */
async function inspectStopped(project: ValidatedProjectRoot): Promise<ProjectControlStatus> {
  const { inspectStoppedProject } = await import("@karst/project-service/inspect-stopped");
  return inspectStoppedProject(project);
}

export type { ProjectCommandDependencies };
