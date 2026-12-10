import { permissiveProgramIdsForTest } from "./permissive-ids.js";
import { createProgramSourceTargetAdapterV1 } from "../src/program-source-target.js";
import {
  createSourceTargetAuthoringCoordinatorV1,
  createMemorySourceTargetAuthoringBackingV1,
} from "../src/source-target-authoring.js";
import { createSourceTargetToolHostV1 } from "../src/source-target-tool-host.js";
import { createProgramService, type ProgramServicePorts } from "../src/program-service.js";
import { programMaterialCodecV1 } from "../src/program-assembly.js";
import { MemoryProgramStore } from "../src/program-store.js";
import { DEFAULT_ADMISSION_CONFIGURATION_V1 } from "../../authoring/src/project-revision-codecs.js";

/** Real program source owner with in-memory durability and host-free source. */
export function sourceTargetHostFixture(programId = "composition") {
  const target = { kind: "program" as const, programId };
  const basis = { kind: "program" as const, intent: "create" as const, head: null };
  const path = `karst-programs/${programId}/Main.tsx`;
  const selector = {
    acceptedRevisionId: `apr2_b3:${"a".repeat(32)}` as const,
    acceptedRecordId: `aprr3_b3:${"b".repeat(32)}` as const,
  };
  const history: ProgramServicePorts["history"] = {
    readCatalogRecords: () => new Map(),
    accepted: () =>
      ({ ...selector, admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1 }) as never,
    loadAcceptedRevision: async (at) => {
      if (
        at.acceptedRecordId !== selector.acceptedRecordId ||
        at.acceptedRevisionId !== selector.acceptedRevisionId
      ) {
        throw new Error("Fixture has no retained application occurrence at this selector");
      }
      return {
        kind: "loaded",
        value: { ...selector, admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1 },
        material: {
          source: {
            revision: 1,
            files: [
              {
                path: "src/app.tsx",
                kind: "module",
                bytes: new TextEncoder().encode("export function App() { return <main />; }\n"),
              },
            ],
          },
        },
        work: {},
      } as never;
    },
  };
  // No template ports: it saves source; catalog and NF edits plan through a template filler.
  const service = createProgramService({
    ids: permissiveProgramIdsForTest,
    history,
    dependencies: async () => ({ dependsOn: () => false }),
    store: new MemoryProgramStore({
      projectId: "local-app:composition" as never,
      material: programMaterialCodecV1(),
    }),
  });
  const adapter = createProgramSourceTargetAdapterV1({
    programId: target.programId,
    service,
    history,
  });
  const backing = createMemorySourceTargetAuthoringBackingV1();
  const coordinator = createSourceTargetAuthoringCoordinatorV1({ target, adapter, backing });
  const sourceTargetHost = createSourceTargetToolHostV1({
    owner: (actual) => {
      if (actual.kind !== "program" || actual.programId !== target.programId)
        throw new TypeError("Fixture owns only its real program target");
      return { adapter, coordinator };
    },
  });
  return { sourceTargetHost, coordinator, adapter, backing, service, target, basis, path };
}
