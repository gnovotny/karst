import { normalizeProject } from "../../src/styled-project";
import { projectInput } from "./project-input";
import { EMPTY_CATALOG_RECORDS } from "./catalog-records";

export const WORKSPACE_PROVENANCE = {
  origin: "session",
  generationTier: "workspace-author",
} as const;

/** Admits `solid-js` and the `cn` import from `karst/catalog`. */
export const HARVEST_ADMISSION = {
  admitsVehicleSpecifier: (specifier: string) =>
    specifier === "solid-js" || specifier === "karst/catalog",
  authorImportableMembership: new Map([["karst/catalog", new Set(["cn"])]]),
} as const;

export const DECLARATIONS = `
import { createSignal } from "solid-js";
import { cn } from "karst/catalog";
const open = true;
const mode = "dark";
const [color, setColor] = createSignal("red");
`;

export async function harvest(expression: string, attribute: "class" | "className" = "className") {
  const project = await normalizeProject(
    projectInput([
      {
        path: "app/main.tsx",
        source: `${DECLARATIONS}\nconst root = <div ${attribute}={${expression}} />;`,
      },
    ]),
    { catalogRecords: EMPTY_CATALOG_RECORDS, ...WORKSPACE_PROVENANCE, ...HARVEST_ADMISSION },
  );
  return project.candidateHarvest;
}

export function candidates(result: Awaited<ReturnType<typeof harvest>>): string[] {
  return result.sites.map((site) => site.candidate);
}
