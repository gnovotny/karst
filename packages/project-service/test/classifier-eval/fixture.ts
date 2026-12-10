// The replay fixture: one case's basis rebuilt in memory with the real program service,
// shipped library templates, source-target adapter, coordinator and tool host, as the controller
// test builds it (`packages/project-service/test/classifier-controller.test.ts`). Injected: the accepted
// project history (the basis's `app` files) and the dependency and host-authority ports.
import { STATIC_SESSION_CATALOG_VALUES_V1 } from "../../src/session-catalog-values.js";
import { permissiveProgramIdsForTest } from "../permissive-ids.js";
import type { AcceptedProjectRevisionV3 } from "@karst/authoring";
import type { AcceptedProjectRevisionSelectorV2 } from "@karst/authoring/project-history-metadata";
import { libraryTemplateRecords } from "@karst/catalog/template-tables";
import type {
  SourceTargetResultV1,
  SourceTargetTemplateFillRequestV1,
  SourceTargetV1,
} from "@karst/authoring-surface/source-target-contract";
import type { SourceTargetToolHostV1 } from "@karst/authoring-surface/source-target-tools";

import { createProjectCatalogServing } from "../../src/catalog-serving.js";
import type { LibraryTemplateRecordV1 } from "../../src/library-templates.js";
import { programMaterialCodecV1, type ProgramHostAuthority } from "../../src/program-assembly.js";
import {
  createProgramService,
  type ProgramService,
  type ProgramServicePorts,
} from "../../src/program-service.js";
import { MemoryProgramStore, type ProjectInstanceId } from "../../src/program-store.js";
import { createProgramSourceTargetAdapterV1 } from "../../src/program-source-target.js";
import {
  createMemorySourceTargetAuthoringBackingV1,
  createSourceTargetAuthoringCoordinatorV1,
} from "../../src/source-target-authoring.js";
import { createSourceTargetToolHostV1 } from "../../src/source-target-tool-host.js";

import type { ClassifierEvalBasis } from "./corpus.js";
import { templateProgramDependencies } from "../helpers/template-program-dependencies.js";

const UTF8 = new TextEncoder();
const SELECTOR = Object.freeze({
  acceptedRevisionId: `apr2_b3:${"a".repeat(32)}`,
  acceptedRecordId: `aprr3_b3:${"b".repeat(32)}`,
}) as AcceptedProjectRevisionSelectorV2;
const SERVER_DB =
  "export const find = 1; export const create = 1; export const update = 1; export const remove = 1;\n";

/** One `catalog-instance-create-set` the controller sent, with what it answered. */
export interface ClassifierEvalMutation {
  readonly fills: readonly SourceTargetTemplateFillRequestV1[];
  readonly draftOnly: boolean;
  readonly status: SourceTargetResultV1["status"];
}

export interface ClassifierEvalFixture {
  readonly service: ProgramService;
  /** The source-target host the controller runs over; it records every mutation. */
  readonly host: SourceTargetToolHostV1;
  readonly target: SourceTargetV1;
  readonly mutations: ClassifierEvalMutation[];
}

/** Rebuilds `basis`; the program, when given, is created as its first revision. */
export async function createClassifierEvalFixture(
  basis: ClassifierEvalBasis,
): Promise<ClassifierEvalFixture> {
  if (basis.app === null) throw new Error("the basis has no accepted project source");
  const { serverInterpreterEnvironmentModulePath } = await import("@karst/app-host/publication");
  const authority: ProgramHostAuthority = Object.freeze({
    clientLibraryId: `b3:${"c".repeat(32)}`,
    clientEcosystem: new Map([
      ["karst/catalog", `b3:${"d".repeat(32)}`],
      ["@solidjs/router", `b3:${"e".repeat(32)}`],
      ["karst/reactive-data", `b3:${"f".repeat(32)}`],
    ]),
    serverModules: Object.freeze({
      [serverInterpreterEnvironmentModulePath("karst/db")]: SERVER_DB,
      [serverInterpreterEnvironmentModulePath("karst/auth")]: "export const currentUser = 1;\n",
      // Every server image publishes the catalog helpers' bridge.
      [serverInterpreterEnvironmentModulePath("karst/catalog/logic")]:
        "export const filterBarWhere = 1;\n",
    }),
  });
  const clientPackages = new Set(basis.clientPackages);
  const store = new MemoryProgramStore({
    projectId: "local-app:classifier-eval" as ProjectInstanceId,
    material: programMaterialCodecV1(),
  });
  const files = basis.app.map(({ path, source }) => ({
    path,
    kind: "module" as const,
    bytes: UTF8.encode(source),
  }));
  const history = {
    readCatalogRecords: () => new Map(),
    accepted: () => ({ ...SELECTOR }) as unknown as AcceptedProjectRevisionV3,
    loadAcceptedRevision: async (at: AcceptedProjectRevisionSelectorV2) =>
      ({
        kind: "loaded",
        value: {
          ...at,
          admissionConfiguration: {
            defaultExecutor: { client: "esm", server: "esm" },
            interpreterProfile: "relaxed",
            ssr: false,
            candidateDiscoveryMode: "nf",
          },
        },
        material: { source: { revision: 1, files } },
        work: {},
      }) as never,
  } satisfies ProgramServicePorts["history"];
  const service = createProgramService({
    ids: permissiveProgramIdsForTest,
    store,
    history,
    dependencies: async () => templateProgramDependencies(clientPackages),
    hostAuthority: async () => authority,
    templates: {
      library: libraryTemplateRecords() as readonly LibraryTemplateRecordV1[],
      serving: createProjectCatalogServing().servingProjection,
      catalogValues: () => STATIC_SESSION_CATALOG_VALUES_V1,
    },
  });
  if (basis.program !== null) {
    const created = await service.create({
      programId: basis.programId,
      files: basis.program.map(({ path, source }) => ({ path, source })),
    });
    if (created.kind !== "saved")
      throw new Error(`the basis program was not admitted: ${JSON.stringify(created)}`);
  }
  const target: SourceTargetV1 = { kind: "program", programId: basis.programId };
  const adapter = createProgramSourceTargetAdapterV1({
    programId: basis.programId,
    service,
    history,
  });
  const coordinator = createSourceTargetAuthoringCoordinatorV1({
    target,
    adapter,
    backing: createMemorySourceTargetAuthoringBackingV1(),
  });
  const inner = createSourceTargetToolHostV1({ owner: () => ({ adapter, coordinator }) });
  const mutations: ClassifierEvalMutation[] = [];
  const host: SourceTargetToolHostV1 = {
    ...inner,
    async mutate(...args: Parameters<SourceTargetToolHostV1["mutate"]>) {
      const result = await inner.mutate(...args);
      const request = args[1] as {
        operation?: string;
        templateFills?: readonly SourceTargetTemplateFillRequestV1[];
        draftOnly?: boolean;
      };
      if (request.operation === "catalog-instance-create-set") {
        mutations.push({
          fills: request.templateFills ?? [],
          draftOnly: request.draftOnly === true,
          status: result.status,
        });
      }
      return result;
    },
  };
  return { service, host, target, mutations };
}
