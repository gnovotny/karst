import { SERVER_LOADED_KARST_ENTRIES } from "@karst/app-host/publication";
import type { ProgramDependencyPort } from "../../src/program-assembly.js";

/**
 * A template program's dependency port, as production's (`installedProgramDependencies`) for what
 * library templates import: `client` and the helper module `karst/catalog/logic` on the client
 * (`RowsChart` labels with it in the browser); on the server, for a relaxed module only, the
 * `karst` entries every server image loads (`karst/catalog/logic`). Strict server code binds none.
 */
export function templateProgramDependencies(client: ReadonlySet<string>): ProgramDependencyPort {
  return Object.freeze<ProgramDependencyPort>({
    dependsOn: (specifier, projection, profile) =>
      projection === "client"
        ? client.has(specifier) || specifier === "karst/catalog/logic"
        : profile === "relaxed" && SERVER_LOADED_KARST_ENTRIES.includes(specifier),
  });
}
