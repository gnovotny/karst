import { issuedServerRecordOf } from "@karst/app-host/publication";
import { permissiveProgramIdsForTest } from "./permissive-ids.js";
import { describe, expect, it } from "vitest";

import {
  buildAcceptedProjectArtifact,
  deriveProject,
  type AcceptedProjectRevisionV3,
} from "@karst/authoring";
import { deriveApplicationExecutionPlan } from "../../authoring/src/nf-partition.js";
import {
  assemblyMarkerBodyV1,
  assemblyRecordOfModuleV1,
  assemblyRecordSealV1,
  catalogRecordDigestV1,
  catalogRecordRowV1,
  type AdmissionConfigurationV1,
  type AssemblyRecordV1,
  type CatalogRecordRowV1,
  type CatalogRecordV1,
} from "@karst/nf-core";
import { FIXTURE_CATALOG_RECORDS, assemblyMarker } from "./catalog-record-fixture.js";
import { DEFAULT_ADMISSION_CONFIGURATION_V1 } from "../../authoring/src/project-revision-codecs.js";
import {
  acceptedSourceAuthorImportableMembership,
  normalizeProjectSourcesForDerive,
} from "@karst/authoring/program-admission";
import type { ProjectSnapshotV3 } from "@karst/authoring/project-authoring-wire";
import type { AcceptedProjectRevisionSelectorV2 } from "@karst/authoring/project-history-metadata";

import type { ProgramSourceFile } from "@karst/authoring-surface/program-id";
import { programMaterialCodecV1, type ProgramMaterialV1 } from "../src/program-assembly.js";
import {
  createProgramPromotion,
  createProgramRestore,
  programPromotionCorrespondence,
  planProgramPromotion,
  type ProgramPromotionPorts,
} from "../src/program-promotion.js";
import type { ProgramRevisionId } from "../src/program-records.js";
import { createProgramService, type ProgramSubmissionResult } from "../src/program-service.js";
import { MemoryProgramStore, type ProjectInstanceId } from "../src/program-store.js";
import { createProgramIds } from "../src/program-ids.js";
import { createProgramLifetimes } from "../src/program-lifetimes.js";
import { hoistProgramInlineFunctions } from "../src/program-inline-promotion.js";
import type { FsProgramGenerationStore } from "../src/program-generation-store.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

const DURABLE = {
  acceptedRevisionId: `apr2_b3:${"a".repeat(32)}`,
  acceptedRecordId: `aprr3_b3:${"b".repeat(32)}`,
} as AcceptedProjectRevisionSelectorV2;

const APP: Readonly<Record<string, string>> = Object.freeze({
  "src/Row.tsx": `export function Row(props: { label: string }) { return <li>{props.label}</li>; }\n`,
  "src/format.ts": `export function caption(value: string) { return value.toUpperCase(); }\n`,
});
const appSource = Object.entries(APP).map(([path, source]) => Object.freeze({ path, source }));

const MAIN = "karst-programs/demo/Main.tsx";
const ITEM = "karst-programs/demo/parts/Item.tsx";

function program(label: string): readonly ProgramSourceFile[] {
  return [
    {
      path: MAIN,
      source:
        `"use interpreter";\n// The list shell.\nimport { Row } from "../../src/Row";\nimport { Item } from "./parts/Item";\n` +
        `export function List() { return <ul><Row label="${label}" /><Item /></ul>; }\n`,
    },
    {
      path: ITEM,
      source: `import { caption } from "../../../src/format";\nexport function Item() { return <li>{caption("x")}</li>; }\n`,
    },
  ];
}

/** The directive directly followed by an import: canonical print must keep the prologue first. */
function directiveFirst(label: string): readonly ProgramSourceFile[] {
  return [
    {
      path: MAIN,
      source:
        `"use interpreter";\nimport { Row } from "../../src/Row";\nimport { Item } from "./parts/Item";\n` +
        `export function List() { return <ul><Row label="${label}" /><Item /></ul>; }\n`,
    },
    program(label)[1]!,
  ];
}

function harness() {
  const store = new MemoryProgramStore({
    projectId: "local-app:alpha" as ProjectInstanceId,
    material: programMaterialCodecV1(),
  });
  const writes: string[] = [];
  for (const method of ["create", "update"] as const) {
    const original = store[method].bind(store) as (...args: never[]) => Promise<unknown>;
    (store as unknown as Record<string, unknown>)[method] = (...args: never[]) => {
      writes.push(method);
      return original(...args);
    };
  }
  const appFiles = appSource.map((file) => ({
    path: file.path,
    kind: "module" as const,
    bytes: encoder.encode(file.source),
  }));
  let configuration: AdmissionConfigurationV1 = DEFAULT_ADMISSION_CONFIGURATION_V1;
  const start = () =>
    createProgramService({
      ids: permissiveProgramIdsForTest,
      store,
      history: {
        readCatalogRecords: () => new Map(),
        accepted: () =>
          ({
            ...DURABLE,
            admissionConfiguration: configuration,
          }) as unknown as AcceptedProjectRevisionV3,
        loadAcceptedRevision: async (at: AcceptedProjectRevisionSelectorV2) =>
          ({
            kind: "loaded",
            value: { ...at, admissionConfiguration: configuration },
            material: { source: { revision: 1, files: appFiles } },
            work: {},
          }) as never,
      },
      dependencies: async () => ({ dependsOn: () => false }),
    });
  return {
    service: start(),
    store,
    writes,
    start,
    configure: (next: AdmissionConfigurationV1) => {
      configuration = next;
    },
  };
}

function saved(result: ProgramSubmissionResult) {
  if (result.kind !== "saved")
    throw new Error(`expected saved, got ${JSON.stringify(result, null, 2)}`);
  return result;
}

async function savedMaterial(): Promise<{
  material: ProgramMaterialV1;
  revisionId: ProgramRevisionId;
}> {
  const { service } = harness();
  const created = saved(await service.create({ programId: "demo", files: program("a") }));
  return { material: created.revision.material, revisionId: created.revision.revisionId };
}

async function plan(
  targetRoot: string,
  overrides: {
    readonly material?: ProgramMaterialV1;
    readonly snapshotPaths?: ReadonlySet<string>;
  } = {},
) {
  const { material, revisionId } = await savedMaterial();
  return planProgramPromotion({
    catalogRecords: FIXTURE_CATALOG_RECORDS,
    programId: "demo",
    revisionId,
    material: overrides.material ?? material,
    targetRoot,
    snapshotPaths: overrides.snapshotPaths ?? new Set(Object.keys(APP)),
    appSource,
  });
}

function planned(result: Awaited<ReturnType<typeof plan>>): ReadonlyMap<string, string> {
  if (!result.ok)
    throw new Error(`expected a plan, got ${JSON.stringify(result.diagnostics, null, 2)}`);
  return new Map(result.files.map((file) => [file.path, file.source]));
}

function refusedPlan(result: Awaited<ReturnType<typeof plan>>) {
  if (result.ok) throw new Error("expected a refused plan");
  return result.diagnostics;
}

async function normalized(files: readonly { path: string; source: string }[]) {
  return normalizeProjectSourcesForDerive([...appSource, ...files], {
    catalogRecords: FIXTURE_CATALOG_RECORDS,
    authorImportableMembership: acceptedSourceAuthorImportableMembership(),
  });
}

describe("Program restore", () => {
  it("restores an older revision as a new head on the current head, keeping later history", async () => {
    const { service } = harness();
    const first = saved(await service.create({ programId: "demo", files: program("a") })).revision;
    const second = saved(
      await service.update({
        programId: "demo",
        expectedHead: first.revisionId,
        files: program("b"),
      }),
    ).revision;

    const restore = createProgramRestore(service);
    const restored = saved(
      await restore({
        programId: "demo",
        revisionId: first.revisionId,
        expectedHead: second.revisionId,
      }),
    );

    expect(restored.isHead).toBe(true);
    expect(restored.revision.baseRevisionId).toBe(second.revisionId);
    expect(restored.revision.revisionId).not.toBe(first.revisionId);
    expect(restored.revision.material.modules).toEqual(first.material.modules);
    expect((await service.history("demo"))?.map((row) => row.revisionId)).toEqual([
      restored.revision.revisionId,
      second.revisionId,
      first.revisionId,
    ]);
  });

  it('preserves a "use interpreter" prologue followed directly by an import through save and restore', async () => {
    const { service } = harness();
    const first = saved(
      await service.create({ programId: "demo", files: directiveFirst("a") }),
    ).revision;
    const main = (revision: typeof first) =>
      revision.material.modules.find((module) => module.path === MAIN)!;
    expect(main(first).directives).toEqual(["use interpreter"]);
    expect(main(first).source.startsWith(`"use interpreter";\n`)).toBe(true);
    const second = saved(
      await service.update({
        programId: "demo",
        expectedHead: first.revisionId,
        files: program("b"),
      }),
    ).revision;
    const restored = saved(
      await createProgramRestore(service)({
        programId: "demo",
        revisionId: first.revisionId,
        expectedHead: second.revisionId,
      }),
    ).revision;
    expect(main(restored).directives).toEqual(["use interpreter"]);
    expect(main(restored).source).toBe(main(first).source);
  });

  it("restores the retained optional override rather than inheriting the current override", async () => {
    const { service } = harness();
    const inherited = saved(
      await service.create({
        programId: "demo",
        files: [
          {
            path: MAIN,
            source: `"use relaxed"; export default function Panel() { return <p>ok</p>; }\n`,
          },
        ],
      }),
    ).revision;
    const strict = saved(
      await service.update({
        programId: "demo",
        expectedHead: inherited.revisionId,
        files: inherited.material.modules.map((row) => ({ path: row.path, source: row.source })),
        programProfile: "strict",
      }),
    ).revision;
    const restoredInherited = saved(
      await createProgramRestore(service)({
        programId: "demo",
        revisionId: inherited.revisionId,
        expectedHead: strict.revisionId,
      }),
    ).revision;
    expect(restoredInherited.material.programProfile).toBeNull();
    expect(
      restoredInherited.material.sharedProfiles.client.modules.every(
        (row) => row.profile === "relaxed",
      ),
    ).toBe(true);
    const restoredStrict = saved(
      await createProgramRestore(service)({
        programId: "demo",
        revisionId: strict.revisionId,
        expectedHead: restoredInherited.revisionId,
      }),
    ).revision;
    expect(restoredStrict.material.programProfile).toBe("strict");
    expect(
      restoredStrict.material.sharedProfiles.client.modules.every(
        (row) => row.profile === "relaxed",
      ),
    ).toBe(true);
  });

  it("reopens restore from retained history and re-admits absent override under current project defaults", async () => {
    const h = harness();
    const files = [
      {
        path: MAIN,
        source: `"use relaxed"; export default function Panel() { return <p>ok</p>; }\n`,
      },
      { path: ITEM, source: `"use server"; export function restoredValue() { return "old"; }\n` },
    ];
    const first = saved(await h.service.create({ programId: "demo", files })).revision;
    const second = saved(
      await h.service.update({
        programId: "demo",
        expectedHead: first.revisionId,
        programProfile: "relaxed",
        files: files.map((row) => ({ ...row, source: row.source.replace("old", "new") })),
      }),
    ).revision;
    h.configure({ ...DEFAULT_ADMISSION_CONFIGURATION_V1, interpreterProfile: "strict" });
    const reopened = h.start();
    const restored = saved(
      await createProgramRestore(reopened)({
        programId: "demo",
        revisionId: first.revisionId,
        expectedHead: second.revisionId,
      }),
    ).revision;
    expect(restored.baseRevisionId).toBe(second.revisionId);
    expect(restored.material.programProfile).toBeNull();
    expect(restored.material.admissionConfiguration.interpreterProfile).toBe("strict");
    expect(restored.material.sharedProfiles.server.modules).toContainEqual({
      modulePath: ITEM,
      profile: "strict",
    });
    expect((await h.start().history("demo"))?.map((row) => row.revisionId)).toEqual([
      restored.revisionId,
      second.revisionId,
      first.revisionId,
    ]);
  });

  it("refuses an unknown revision and a stale head without saving", async () => {
    const { service, writes } = harness();
    const first = saved(await service.create({ programId: "demo", files: program("a") })).revision;
    const second = saved(
      await service.update({
        programId: "demo",
        expectedHead: first.revisionId,
        files: program("b"),
      }),
    ).revision;
    writes.length = 0;
    const restore = createProgramRestore(service);

    const unknown = await restore({
      programId: "demo",
      revisionId: `mpr1_b3:${"0".repeat(32)}` as ProgramRevisionId,
      expectedHead: second.revisionId,
    });
    expect(unknown).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_PROGRAM_HISTORY_REQUEST_REFUSED",
          fault: "user",
          repair: {
            id: "revise-program-history-request",
            params: { reason: "unknown-revision", programId: "demo", targetRoot: null },
          },
        },
      ],
    });
    expect(
      await restore({
        programId: "absent",
        revisionId: first.revisionId,
        expectedHead: first.revisionId,
      }),
    ).toMatchObject({
      kind: "refused",
      diagnostics: [{ code: "KST_PROGRAM_HISTORY_REQUEST_REFUSED" }],
    });
    expect(writes).toEqual([]);

    const stale = await restore({
      programId: "demo",
      revisionId: first.revisionId,
      expectedHead: first.revisionId,
    });
    expect(stale).toMatchObject({
      kind: "refused",
      diagnostics: [{ code: "KST_PROGRAM_HEAD_CONFLICT" }],
      currentHead: second.revisionId,
    });
    expect((await service.history("demo"))?.map((row) => row.revisionId)).toEqual([
      second.revisionId,
      first.revisionId,
    ]);
  });
});

describe("Program assembly records", () => {
  const ALONE = "karst-programs/demo/Issues.assembly.ts";
  const record = (key: string): AssemblyRecordV1 => {
    const fields = {
      id: `a:${key}`,
      blueprint: { name: "CRUD", version: `v:${"a".repeat(32)}` },
      params: { collection: "issues" },
      parts: {
        main: { state: "present" as const, instance: `i:${key}` },
        create: { state: "off" as const },
      },
      borrowed: {},
    };
    return { ...fields, seal: assemblyRecordSealV1(fields) };
  };
  const RECORDS: Readonly<Record<string, AssemblyRecordV1>> = {
    [MAIN]: record("main"),
    [ITEM]: record("item"),
    [ALONE]: record("alone"),
  };
  const comment = (path: string) => `${assemblyMarker(RECORDS[path]!)}\n`;
  const hold = (store: MemoryProgramStore<ProgramMaterialV1>) =>
    store.writeCatalogRecords(Object.values(RECORDS).map(catalogRecordRowV1));
  /** The record above code that imports, in the module that code imports, and alone in a module nothing imports. */
  const recorded = (label: string): readonly ProgramSourceFile[] => [
    ...program(label).map((file) => ({
      path: file.path,
      source: `${comment(file.path)}${file.source}`,
    })),
    { path: ALONE, source: comment(ALONE) },
  ];
  const sources = (material: ProgramMaterialV1) =>
    material.modules.map((module) => ({ path: module.path, source: module.source }));
  const recordsOf = async (
    files: readonly { path: string; source: string }[],
    rename: (path: string) => string = (path) => path,
  ) => {
    const norm = await normalized(files);
    return Object.fromEntries(
      norm.files.flatMap((file) => {
        const found = assemblyRecordOfModuleV1(file.nf);
        return found === undefined ? [] : [[rename(file.path), found]];
      }),
    );
  };

  it("saves, reopens, restores and promotes the record in all three shapes", async () => {
    const h = harness();
    await hold(h.store);
    const first = saved(
      await h.service.create({ programId: "demo", files: recorded("a") }),
    ).revision;
    // Saved: every module, the unimported record-only one included, keeps its submitted text.
    expect(sources(first.material)).toEqual(
      [...recorded("a")].sort((left, right) => (left.path < right.path ? -1 : 1)),
    );
    expect(await recordsOf(sources(first.material))).toEqual(RECORDS);

    // Reopened: a new service over the same store serves the same head, and an update keeps the records.
    const reopened = h.start();
    expect((await reopened.open("demo"))?.head.material.modules).toEqual(first.material.modules);
    const second = saved(
      await reopened.update({
        programId: "demo",
        expectedHead: first.revisionId,
        files: recorded("b"),
      }),
    ).revision;
    expect(await recordsOf(sources(second.material))).toEqual(RECORDS);
    const restored = saved(
      await createProgramRestore(reopened)({
        programId: "demo",
        revisionId: first.revisionId,
        expectedHead: second.revisionId,
      }),
    ).revision;
    expect(restored.material.modules).toEqual(first.material.modules);

    // Exported: promotion prints each module with its record, under the same assembly id.
    const promoted = await planProgramPromotion({
      catalogRecords: FIXTURE_CATALOG_RECORDS,
      programId: "demo",
      revisionId: first.revisionId,
      material: first.material,
      targetRoot: "lib",
      snapshotPaths: new Set(Object.keys(APP)),
      appSource,
    });
    const files = planned(promoted);
    expect([...files.keys()]).toEqual([
      "lib/Issues.assembly.ts",
      "lib/Main.tsx",
      "lib/parts/Item.tsx",
    ]);
    for (const source of files.values())
      expect(/^\/\*\* @assembly a:[a-z0-9]+ r:[0-9a-f]{32} \*\/\n/u.test(source)).toBe(true);
    expect(
      await recordsOf(
        [...files].map(([path, source]) => ({ path, source })),
        (path) => path.replace(/^lib\//u, "karst-programs/demo/"),
      ),
    ).toEqual(RECORDS);
  });

  it("links, owns and qualifies the program exactly as it does without the records", async () => {
    const holder = harness();
    await hold(holder.store);
    const withRecords = saved(
      await holder.service.create({ programId: "demo", files: recorded("a") }),
    ).revision.material;
    const without = saved(
      await harness().service.create({ programId: "demo", files: program("a") }),
    ).revision.material;
    // The record is no declaration: the record-only module owns nothing and enters no link or entry.
    const executable = (material: ProgramMaterialV1) => {
      const { modules, sharedProfiles, profiles, ...rest } = material;
      const hosts = (["client", "server"] as const).map((host) => ({
        shared: {
          ...sharedProfiles[host],
          modules: sharedProfiles[host].modules.filter((row) => row.modulePath !== ALONE),
        },
        profile: profiles[host],
      }));
      return {
        rest,
        hosts,
        modules: modules
          .filter((module) => module.path !== ALONE)
          .map(({ path, directives }) => ({ path, directives })),
      };
    };
    expect(executable(withRecords)).toEqual(executable(without));
    expect(withRecords.modules.map((module) => module.path)).toEqual([ALONE, MAIN, ITEM]);
    expect(withRecords.owners.some((owner) => owner.modulePath === ALONE)).toBe(false);
  });
});

describe("Program promotion planning", () => {
  it("recomputes application and intra-program specifiers at a deeper root", async () => {
    const files = planned(await plan("src/features/deep/widget"));
    expect([...files.keys()]).toEqual([
      "src/features/deep/widget/Main.tsx",
      "src/features/deep/widget/parts/Item.tsx",
    ]);
    const main = files.get("src/features/deep/widget/Main.tsx")!;
    expect(main.startsWith(`"use interpreter";\n"use relaxed";\n// The list shell.\n`)).toBe(true);
    expect(main).toContain(`import { Row } from "../../../Row";`);
    expect(main).toContain(`import { Item } from "./parts/Item";`);
    expect(files.get("src/features/deep/widget/parts/Item.tsx")).toContain(
      `import { caption } from "../../../../format";`,
    );
  });

  it("recomputes specifiers and materializes inherited execution on every module", async () => {
    const files = planned(await plan("lib"));
    const main = files.get("lib/Main.tsx")!;
    expect(main.startsWith(`"use interpreter";\n`)).toBe(true);
    expect(main).toContain(`import { Row } from "../src/Row";`);
    expect(main).toContain(`import { Item } from "./parts/Item";`);
    const item = files.get("lib/parts/Item.tsx")!;
    expect(item).toContain(`import { caption } from "../../src/format";`);
    expect(item).toContain(`"use interpreter";`);
    expect(item).toContain(`"use relaxed";`);
  });

  it("materializes an inherited strict program override across relaxed destination defaults", async () => {
    const { service } = harness();
    const created = saved(
      await service.create({
        programId: "demo",
        files: [
          {
            path: MAIN,
            source: `"use relaxed"; export default function Panel() { return <p>ok</p>; }\n`,
          },
          {
            path: ITEM,
            source: `"use server"; export function formatLabel(value: string) { return value; }\n`,
          },
        ],
        programProfile: "strict",
      }),
    ).revision;
    const files = planned(
      await planProgramPromotion({
        catalogRecords: FIXTURE_CATALOG_RECORDS,
        programId: "demo",
        revisionId: created.revisionId,
        material: created.material,
        targetRoot: "lib",
        snapshotPaths: new Set(Object.keys(APP)),
        appSource,
      }),
    );
    expect(files.get("lib/Main.tsx")).toContain(`"use relaxed";`);
    expect(files.get("lib/parts/Item.tsx")).toContain(`"use strict-profile";`);
    for (const source of files.values()) expect(source).toContain(`"use interpreter";`);
    const project = await deriveProject(
      [...appSource, ...[...files].map(([path, source]) => ({ path, source }))],
      { routing: undefined, catalogRecords: FIXTURE_CATALOG_RECORDS },
    );
    const selected = deriveApplicationExecutionPlan({
      project,
      defaults: DEFAULT_ADMISSION_CONFIGURATION_V1,
      ssr: false,
      renderingRoots: [],
    });
    expect(selected.ok).toBe(true);
    if (selected.ok)
      expect(
        selected.plan.modules.some(
          (row) =>
            row.modulePath === "lib/parts/Item.tsx" &&
            row.client === "interpreter" &&
            row.server === "interpreter" &&
            row.interpreterProfile === "strict",
        ),
      ).toBe(true);
  });

  it("saves and promotes a module with an inert string statement after an import", async () => {
    const { service } = harness();
    const inert = {
      path: ITEM,
      source: `import { caption } from "../../../src/format";\n"hello";\nexport function Item() { return <li>{caption("x")}</li>; }\n`,
    };
    const created = saved(
      await service.create({ programId: "demo", files: [program("a")[0]!, inert] }),
    ).revision;
    const item = created.material.modules.find((module) => module.path === ITEM)!;
    expect(item.directives).toEqual([]);
    expect(item.source).toContain(`"hello";`);
    const files = planned(
      await planProgramPromotion({
        catalogRecords: FIXTURE_CATALOG_RECORDS,
        programId: "demo",
        revisionId: created.revisionId,
        material: created.material,
        targetRoot: "lib",
        snapshotPaths: new Set(Object.keys(APP)),
        appSource,
      }),
    );
    const promoted = files.get("lib/parts/Item.tsx")!;
    expect(promoted).toContain(`import { caption } from "../../src/format";`);
    expect(promoted).toContain(`"hello";`);
  });

  it("prints canonical source: the promoted files normalize to the retained declarations", async () => {
    const { material } = await savedMaterial();
    const files = planned(await plan("lib"));
    const retained = await normalized(
      material.modules.map((module) => ({ path: module.path, source: module.source })),
    );
    const promoted = await normalized([...files].map(([path, source]) => ({ path, source })));
    const retainedMain = retained.files.find((file) => file.path === MAIN)!;
    const promotedMain = promoted.files.find((file) => file.path === "lib/Main.tsx")!;
    // Every non-import statement keeps its node id; only import spellings move.
    expect(
      promotedMain.nf.children
        .filter(
          (node) =>
            node.kind !== "ImportDecl" &&
            !(
              node.kind === "ExprStmt" &&
              node.children[0]?.kind === "StrLit" &&
              ["use interpreter", "use relaxed", "use strict-profile"].includes(
                node.children[0].atoms[0] ?? "",
              )
            ),
        )
        .map((node) => node.id),
    ).toEqual(
      retainedMain.nf.children
        .filter(
          (node) =>
            node.kind !== "ImportDecl" &&
            !(
              node.kind === "ExprStmt" &&
              node.children[0]?.kind === "StrLit" &&
              ["use interpreter", "use relaxed", "use strict-profile"].includes(
                node.children[0].atoms[0] ?? "",
              )
            ),
        )
        .map((node) => node.id),
    );
    // The retained module's id is the one the saved revision recorded.
    expect(retainedMain.nf.id).toBe(
      material.modules.find((module) => module.path === MAIN)!.moduleId,
    );
  });

  it("hoists an inline server site to its named top-level server function", async () => {
    const { service } = harness();
    const created = saved(
      await service.create({
        programId: "demo",
        files: [
          {
            path: MAIN,
            source:
              'export function Panel(props: { id: string }) {\n  return <button onClick={() => (async (id: string) => { "use server"; return id.length; })(props.id)}>x</button>;\n}\n',
          },
        ],
      }),
    ).revision;
    const files = planned(
      await planProgramPromotion({
        catalogRecords: FIXTURE_CATALOG_RECORDS,
        programId: "demo",
        revisionId: created.revisionId,
        material: created.material,
        targetRoot: "lib",
        snapshotPaths: new Set(Object.keys(APP)),
        appSource,
      }),
    );
    const source = files.get("lib/Main.tsx")!;
    const name = source.match(/async function (\$karstInline_[0-9a-f]{32})\(/u)?.[1];
    expect(name).toBeDefined();
    expect(source).toContain(`${name}(props.id)`);
    expect(source).toContain('"use server";');
    expect(source).toContain('"use interpreter";');
    expect(source).toContain('"use relaxed";');
    expect((await service.history("demo"))?.[0]?.material).toEqual(created.material);
  });

  it("shares identical inline bodies without losing either occurrence's comments", async () => {
    const { service } = harness();
    const created = saved(
      await service.create({
        programId: "demo",
        files: [
          {
            path: MAIN,
            source: `
      export function Panel(props: { id: string }) {
        return <div>
          <button onClick={() => ((id: string) => { "use server";
            // First occurrence note.
            return id.length;
          })(props.id)}>one</button>
          <button onClick={() => ((id: string) => { "use server";
            // Second occurrence note.
            return id.length;
          })(props.id)}>two</button>
        </div>;
      }
    `,
          },
        ],
      }),
    ).revision;
    const files = planned(
      await planProgramPromotion({
        catalogRecords: FIXTURE_CATALOG_RECORDS,
        programId: "demo",
        revisionId: created.revisionId,
        material: created.material,
        targetRoot: "lib",
        snapshotPaths: new Set(Object.keys(APP)),
        appSource,
      }),
    );
    const source = files.get("lib/Main.tsx")!;
    expect(source.match(/function \$karstInline_/gu)).toHaveLength(1);
    expect(source.match(/First occurrence note\./gu)).toHaveLength(1);
    expect(source.match(/Second occurrence note\./gu)).toHaveLength(1);
  });

  it("hoists nested inline sites while preserving async signatures", async () => {
    const { service } = harness();
    const created = saved(
      await service.create({
        programId: "demo",
        files: [
          {
            path: MAIN,
            source: `
      export function Panel(props: { id: string }) {
        return <button onClick={() => (async (id: string): Promise<number> => {
          "use server";
          return (async (value: string): Promise<number> => { "use server"; return value.length; })(id);
        })(props.id)}>x</button>;
      }
    `,
          },
        ],
      }),
    ).revision;
    const files = planned(
      await planProgramPromotion({
        catalogRecords: FIXTURE_CATALOG_RECORDS,
        programId: "demo",
        revisionId: created.revisionId,
        material: created.material,
        targetRoot: "lib",
        snapshotPaths: new Set(Object.keys(APP)),
        appSource,
      }),
    );
    const source = files.get("lib/Main.tsx")!;
    expect(source.match(/async function \$karstInline_/gu)).toHaveLength(2);
    expect(source.match(/Promise<number>/gu)).toHaveLength(2);
    expect(source.match(/"use server"/gu)).toHaveLength(2);
  });

  it("refuses a corrupted hoisted body under the promotion correspondence check", async () => {
    const { service } = harness();
    const created = saved(
      await service.create({
        programId: "demo",
        files: [
          {
            path: MAIN,
            source:
              'export function Panel(props: { id: string }) { return <button onClick={() => ((id: string) => { "use server"; return id.length; })(props.id)}>x</button>; }',
          },
        ],
      }),
    ).revision;
    const files = planned(
      await planProgramPromotion({
        catalogRecords: FIXTURE_CATALOG_RECORDS,
        programId: "demo",
        revisionId: created.revisionId,
        material: created.material,
        targetRoot: "lib",
        snapshotPaths: new Set(Object.keys(APP)),
        appSource,
      }),
    );
    const retained = await normalized(created.material.modules);
    const hoisted = hoistProgramInlineFunctions(
      retained,
      retained.files.filter((file) => file.path === MAIN),
    );
    if (!hoisted.ok) throw new Error("expected hoisted normal form");
    const check = async (source: string) =>
      programPromotionCorrespondence({
        retained: hoisted.expected,
        retainedKnownPaths: new Set([...Object.keys(APP), MAIN]),
        promoted: (await normalized([{ path: "lib/Main.tsx", source }])).files.filter(
          (file) => file.path === "lib/Main.tsx",
        ),
        promotedKnownPaths: new Set([...Object.keys(APP), "lib/Main.tsx"]),
        moved: new Map([[MAIN, "lib/Main.tsx"]]),
      });
    const source = files.get("lib/Main.tsx")!;
    expect(await check(source)).toEqual([]);
    expect(await check(source.replace("return id.length;", "return 0;"))).toMatchObject([
      {
        code: "KST_ADMISSION_ARTIFACT_MISMATCH",
        fault: "system",
        repair: { params: { check: "normal-form", modulePath: "lib/Main.tsx" } },
      },
    ]);
  });

  it("refuses a target root under karst-programs/ or outside the project path grammar", async () => {
    for (const root of [
      "karst-programs",
      "karst-programs/other",
      "../escape",
      "src/",
      "/abs",
      "a//b",
      "src/x.ts/y",
    ]) {
      const diagnostics = refusedPlan(await plan(root));
      expect(diagnostics, root).toMatchObject([
        {
          code: "KST_PROGRAM_HISTORY_REQUEST_REFUSED",
          repair: { params: { reason: "invalid-target-root" } },
        },
      ]);
    }
  });

  it("refuses when a promoted path already exists in the accepted snapshot", async () => {
    const diagnostics = refusedPlan(
      await plan("lib", { snapshotPaths: new Set([...Object.keys(APP), "lib/parts/Item.tsx"]) }),
    );
    expect(diagnostics).toMatchObject([
      {
        code: "KST_PROGRAM_HISTORY_REQUEST_REFUSED",
        fault: "user",
        repair: {
          params: { reason: "target-exists", targetRoot: "lib", paths: ["lib/parts/Item.tsx"] },
        },
      },
    ]);
  });

  it("treats an existing module with the other extension for the same stem as occupying the target", async () => {
    const diagnostics = refusedPlan(
      await plan("lib", { snapshotPaths: new Set([...Object.keys(APP), "lib/parts/Item.ts"]) }),
    );
    expect(diagnostics).toMatchObject([
      {
        code: "KST_PROGRAM_HISTORY_REQUEST_REFUSED",
        repair: { params: { reason: "target-exists", paths: ["lib/parts/Item.ts"] } },
      },
    ]);
  });

  it("refuses more than 64 modules instead of splitting the change", async () => {
    const { material } = await savedMaterial();
    const modules = Array.from({ length: 65 }, (_, index) => ({
      ...material.modules[1]!,
      path: `karst-programs/demo/m${String(index).padStart(2, "0")}.ts`,
    }));
    const diagnostics = refusedPlan(await plan("lib", { material: { ...material, modules } }));
    expect(diagnostics).toMatchObject([
      {
        code: "KST_PROGRAM_HISTORY_REQUEST_REFUSED",
        repair: { params: { reason: "too-many-files" } },
      },
    ]);
  });

  it("refuses a promoted module whose normal form differs from the retained one as a system fault", async () => {
    const { material } = await savedMaterial();
    const retainedSources = material.modules.map((module) => ({
      path: module.path,
      source: module.source,
    }));
    const retained = await normalized(retainedSources);
    const moved = new Map([
      [MAIN, "lib/Main.tsx"],
      [ITEM, "lib/parts/Item.tsx"],
    ]);
    const good = planned(await plan("lib"));
    const input = (sources: ReadonlyMap<string, string>) =>
      normalized([...sources].map(([path, source]) => ({ path, source })));
    const correspondence = async (sources: ReadonlyMap<string, string>) => {
      const promoted = await input(sources);
      return programPromotionCorrespondence({
        retained: retained.files.filter((file) => moved.has(file.path)),
        retainedKnownPaths: new Set([...Object.keys(APP), ...moved.keys()]),
        promoted: promoted.files.filter((file) => file.path.startsWith("lib/")),
        promotedKnownPaths: new Set([...Object.keys(APP), ...moved.values()]),
        moved,
      });
    };
    expect(await correspondence(good)).toEqual([]);

    const corrupted = new Map(good);
    corrupted.set("lib/Main.tsx", good.get("lib/Main.tsx")!.replace(`label="a"`, `label="z"`));
    expect(await correspondence(corrupted)).toMatchObject([
      {
        code: "KST_ADMISSION_ARTIFACT_MISMATCH",
        fault: "system",
        repair: {
          id: "report-system-fault",
          params: {
            reason: "program-promotion-correspondence-mismatch",
            modulePath: "lib/Main.tsx",
          },
        },
      },
    ]);

    // A promoted module that imports the program's module from another place no longer corresponds.
    const rehomed = new Map(good);
    rehomed.delete("lib/parts/Item.tsx");
    rehomed.set(
      "lib/Item.tsx",
      good.get("lib/parts/Item.tsx")!.replace(`"../../src/format"`, `"../src/format"`),
    );
    rehomed.set("lib/Main.tsx", good.get("lib/Main.tsx")!.replace(`"./parts/Item"`, `"./Item"`));
    expect(await correspondence(rehomed)).toMatchObject([
      {
        code: "KST_ADMISSION_ARTIFACT_MISMATCH",
        repair: { params: { modulePath: "lib/Main.tsx", check: "normal-form" } },
      },
      {
        code: "KST_ADMISSION_ARTIFACT_MISMATCH",
        repair: { params: { modulePath: ITEM, check: "module-missing" } },
      },
      {
        code: "KST_ADMISSION_ARTIFACT_MISMATCH",
        repair: { params: { modulePath: "lib/Item.tsx", check: "module-extra" } },
      },
    ]);
  });
});

describe("Program promotion of import nodes", () => {
  async function created(files: readonly ProgramSourceFile[]) {
    const { service } = harness();
    return saved(await service.create({ programId: "demo", files })).revision;
  }
  const planFor = (revision: Awaited<ReturnType<typeof created>>) =>
    planProgramPromotion({
      catalogRecords: FIXTURE_CATALOG_RECORDS,
      programId: "demo",
      revisionId: revision.revisionId,
      material: revision.material,
      targetRoot: "lib",
      snapshotPaths: new Set(Object.keys(APP)),
      appSource,
    });

  it("carries a side-effect import to its moved target and refuses one that names another module", async () => {
    const SETUP = "karst-programs/demo/parts/setup.ts";
    const revision = await created([
      {
        path: MAIN,
        source: `import "./parts/setup";\nimport { Item } from "./parts/Item";\nexport function List() { return <ul><Item /></ul>; }\n`,
      },
      program("a")[1]!,
      { path: SETUP, source: `export const ready = 1;\n` },
    ]);
    const files = planned(await planFor(revision));
    expect(files.get("lib/Main.tsx")).toContain(`import "./parts/setup";`);

    const moved = new Map([
      [MAIN, "lib/Main.tsx"],
      [ITEM, "lib/parts/Item.tsx"],
      [SETUP, "lib/parts/setup.ts"],
    ]);
    const retained = await normalized(
      revision.material.modules.map((module) => ({ path: module.path, source: module.source })),
    );
    const correspondence = async (sources: ReadonlyMap<string, string>) =>
      programPromotionCorrespondence({
        retained: retained.files.filter((file) => moved.has(file.path)),
        retainedKnownPaths: new Set([...Object.keys(APP), ...moved.keys()]),
        promoted: (
          await normalized([...sources].map(([path, source]) => ({ path, source })))
        ).files.filter((file) => file.path.startsWith("lib/")),
        promotedKnownPaths: new Set([...Object.keys(APP), ...moved.values()]),
        moved,
      });
    expect(await correspondence(files)).toEqual([]);
    const retargeted = new Map(files);
    retargeted.set(
      "lib/Main.tsx",
      files.get("lib/Main.tsx")!.replace(`import "./parts/setup";`, `import "../src/format";`),
    );
    expect(await correspondence(retargeted)).toMatchObject([
      {
        code: "KST_ADMISSION_ARTIFACT_MISMATCH",
        repair: { params: { modulePath: "lib/Main.tsx", check: "normal-form" } },
      },
    ]);
  });

  it("refuses an import type naming a project module, and promotes a package import type", async () => {
    const projectType = await created([
      {
        path: MAIN,
        source: `export function List(props: { format?: typeof import("../../src/format").caption }) { return <ul>{props.format ? "y" : "n"}</ul>; }\n`,
      },
    ]);
    expect(refusedPlan(await planFor(projectType))).toMatchObject([
      {
        code: "KST_ADMISSION_ARTIFACT_MISMATCH",
        fault: "system",
        repair: { params: { check: "import-type-relocation", modulePath: MAIN } },
      },
    ]);
    const packageType = await created([
      {
        path: MAIN,
        source: `export function List(props: { child?: import("solid-js").JSX.Element }) { return <ul>{props.child}</ul>; }\n`,
      },
    ]);
    expect(planned(await planFor(packageType)).get("lib/Main.tsx")).toContain(
      `import("solid-js").JSX.Element`,
    );
  });
});

describe("Program promotion under application placement", () => {
  /** The gate's accepted artifact build over app source plus the promoted files. */
  async function build(files: ReadonlyMap<string, string>) {
    const project = await deriveProject(
      [...appSource, ...[...files].map(([path, source]) => ({ path, source }))],
      { routing: undefined, catalogRecords: FIXTURE_CATALOG_RECORDS },
    );
    const selection = deriveApplicationExecutionPlan({
      project,
      defaults: DEFAULT_ADMISSION_CONFIGURATION_V1,
      ssr: false,
      renderingRoots: [],
    });
    if (!selection.ok) return { kind: "refused" as const, diagnostics: selection.diagnostics };
    try {
      const artifact = await buildAcceptedProjectArtifact({
        project,
        tenantId: "tenant-promotion",
        admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1,
        coordinate: { kind: "publication", versionId: "b3:promotion", carrierPath: "src/Row.tsx" },
      });
      return { kind: "admitted" as const, artifact, modules: selection.plan.modules };
    } catch (error) {
      const diagnostics = (error as { readonly diagnostics?: readonly unknown[] }).diagnostics;
      if (diagnostics === undefined) throw error;
      return { kind: "refused" as const, diagnostics };
    }
  }

  function admitted(result: Awaited<ReturnType<typeof build>>) {
    if (result.kind !== "admitted")
      throw new Error(`expected admission, got ${JSON.stringify(result)}`);
    return result;
  }

  it("builds the same accepted artifact for application source with and without assembly records", async () => {
    const fields = (key: string) => ({
      id: `a:${key}`,
      blueprint: { name: "CRUD", version: `v:${"a".repeat(32)}` },
      params: {},
      parts: {},
      borrowed: {},
    });
    const record = (key: string) =>
      `${assemblyMarker({ ...fields(key), seal: assemblyRecordSealV1(fields(key)) })}\n`;
    // The record above client code, above a server module other code imports, and alone.
    const code = (directive: string, mark: (key: string) => string) =>
      new Map([
        [
          "lib/Main.tsx",
          `${mark("main")}${directive}import { Row } from "../src/Row";\nimport { stamp } from "./api";\n` +
            `export function List() { return <ul onClick={() => stamp("x")}><Row label="a" /></ul>; }\n`,
        ],
        [
          "lib/api.ts",
          `${mark("api")}"use server";\nexport async function stamp(value: string) { return value.toUpperCase(); }\n`,
        ],
      ]);
    for (const directive of ["", '"use interpreter";\n']) {
      const plain = admitted(await build(code(directive, () => "")));
      const held = admitted(
        await build(
          new Map([...code(directive, record), ["lib/Issues.assembly.ts", record("alone")]]),
        ),
      );
      // Effects, routes and emitted server modules do not see the record; only canonical NF carries it.
      const { canonicalProject: plainProject, ...plainRest } = plain.artifact;
      const { canonicalProject: heldProject, ...heldRest } = held.artifact;
      expect(heldRest).toEqual(plainRest);
      if (heldProject === undefined || plainProject === undefined)
        throw new Error("artifact carries no canonical project");
      expect(
        heldProject.files.flatMap((file) => {
          const found = assemblyRecordOfModuleV1(file.module);
          return found === undefined ? [] : [[file.path, found.id]];
        }),
      ).toEqual([
        ["lib/Issues.assembly.ts", "a:alone"],
        ["lib/Main.tsx", "a:main"],
        ["lib/api.ts", "a:api"],
      ]);
      expect(
        plainProject.files.some((file) => assemblyRecordOfModuleV1(file.module) !== undefined),
      ).toBe(false);
      // The record-only module selects an executor like any module and changes no other selection.
      expect(held.modules.filter((row) => row.modulePath !== "lib/Issues.assembly.ts")).toEqual(
        plain.modules,
      );
      expect(held.modules).toContainEqual({
        modulePath: "lib/Issues.assembly.ts",
        client: "esm",
        server: "esm",
        interpreterProfile: "relaxed",
      });
    }
  });

  it("admits hoisted inline server functions through the ordinary gate with relocated imports", async () => {
    const { service, writes } = harness();
    const created = saved(
      await service.create({
        programId: "demo",
        files: [
          {
            path: MAIN,
            source: `
      import { Row } from "../../src/Row";
      import { serverCaption } from "./parts/Item";
      export function Panel(props: { id: string }) {
        return <div><Row label={props.id} /><button onClick={() => (async (id: string) => { "use server"; return serverCaption(id); })(props.id)}>x</button></div>;
      }
    `,
          },
          {
            path: ITEM,
            source:
              '"use server"; export function serverCaption(id: string) { return id.toUpperCase(); }',
          },
        ],
      }),
    ).revision;
    writes.length = 0;
    const files = planned(
      await planProgramPromotion({
        catalogRecords: FIXTURE_CATALOG_RECORDS,
        programId: "demo",
        revisionId: created.revisionId,
        material: created.material,
        targetRoot: "lib",
        snapshotPaths: new Set(Object.keys(APP)),
        appSource,
      }),
    );
    expect(files.get("lib/Main.tsx")).toContain('import { Row } from "../src/Row";');
    expect(files.get("lib/Main.tsx")).toContain('import { serverCaption } from "./parts/Item";');
    const result = admitted(await build(files));
    expect(result.modules).toContainEqual({
      modulePath: "lib/Main.tsx",
      client: "interpreter",
      server: "interpreter",
      interpreterProfile: "relaxed",
    });
    expect(writes).toEqual([]);
    expect((await service.history("demo"))?.[0]?.material).toEqual(created.material);
  });

  it("preserves interpreter placement when a directive is followed directly by an import", async () => {
    const { service } = harness();
    const created = saved(
      await service.create({ programId: "demo", files: directiveFirst("a") }),
    ).revision;
    const files = planned(
      await planProgramPromotion({
        catalogRecords: FIXTURE_CATALOG_RECORDS,
        programId: "demo",
        revisionId: created.revisionId,
        material: created.material,
        targetRoot: "lib",
        snapshotPaths: new Set(Object.keys(APP)),
        appSource,
      }),
    );
    expect(files.get("lib/Main.tsx")!.startsWith(`"use interpreter";\n`)).toBe(true);
    const result = admitted(await build(files));
    expect(result.artifact.v).toBe("b3:promotion");
    expect(result.modules).toContainEqual({
      modulePath: "lib/Main.tsx",
      client: "interpreter",
      server: "interpreter",
      interpreterProfile: "relaxed",
    });
    if (result.artifact.serverRecordId !== undefined) {
      expect(issuedServerRecordOf(result.artifact.serverRecordId)?.record.profile).toMatchObject({
        id: "unified-interpreter/v1",
        sourceOwner: "project",
      });
    }
  });

  it("places a preserved client interpreter directive as interpreter and its removal as ESM", async () => {
    const files = planned(await plan("lib"));
    const interpreter = admitted(await build(files));
    expect(interpreter.modules).toContainEqual({
      modulePath: "lib/Main.tsx",
      client: "interpreter",
      server: "interpreter",
      interpreterProfile: "relaxed",
    });
    const esm = new Map(files);
    esm.set("lib/Main.tsx", files.get("lib/Main.tsx")!.replace(`"use interpreter";\n`, ""));
    const compiled = admitted(await build(esm));
    expect(compiled.modules).toContainEqual({
      modulePath: "lib/Main.tsx",
      client: "esm",
      server: "esm",
      interpreterProfile: "relaxed",
    });
  });
});

// ── Engine submission ─────────────────────────────────────────────────────────

const SNAPSHOT = Object.freeze({
  revision: 3,
  accepted: DURABLE,
  head: { sessionId: "s", walEpoch: 1, seq: 1, projectId: "p" },
  derivationContextId: "ctx",
}) as unknown as ProjectSnapshotV3;

interface EngineLog {
  readonly calls: string[];
  /** The run's filter on the paths an answer from history may name. */
  requested?: (path: string) => boolean;
  change?: {
    readonly kind: string;
    readonly basis: unknown;
    readonly changes: readonly { operation: string; path: string; source: Uint8Array }[];
  };
}

/**
 * An engine whose `run` plans on SNAPSHOT and answers a planned change with `submitResult`;
 * `log.calls` records "run", then "commit" for a planned change.
 */
function stubEngine(submitResult: (change: NonNullable<EngineLog["change"]>) => unknown): {
  engine: ProgramPromotionPorts["engine"];
  log: EngineLog;
} {
  const log: EngineLog = { calls: [] };
  const engine: ProgramPromotionPorts["engine"] = {
    async run(input) {
      log.calls.push("run");
      log.requested = input.requested;
      expect(input).toMatchObject({ toolName: "program-promote", transport: "program-direct" });
      const plan = await input.plan(SNAPSHOT);
      if (plan.kind !== "changes") return { ...plan, work: [] } as never;
      log.calls.push("commit");
      log.change = {
        kind: "source-change",
        basis: SNAPSHOT,
        changes: plan.changes as NonNullable<EngineLog["change"]>["changes"],
      };
      return submitResult(log.change) as never;
    },
  };
  return { engine, log };
}

/** The project's catalog record store in memory; each write is logged in `calls`. */
function projectRecords(calls: string[] = []) {
  const rows = new Map<string, CatalogRecordV1>();
  return {
    rows,
    readCatalogRecords: (digests: readonly string[]) =>
      new Map(
        digests.flatMap((digest) =>
          rows.has(digest) ? [[digest, rows.get(digest)!] as const] : [],
        ),
      ),
    writeCatalogRecords: async (written: readonly CatalogRecordRowV1[]) => {
      calls.push("writeCatalogRecords");
      for (const row of written) rows.set(row.digest, JSON.parse(row.text) as CatalogRecordV1);
    },
  };
}

async function promotionHarness(
  submitResult: Parameters<typeof stubEngine>[0],
  files: readonly ProgramSourceFile[] = program("a"),
  records: readonly CatalogRecordV1[] = [],
) {
  const { service, store, writes } = harness();
  // Written before any saved text names them, as a fill writes them.
  await store.writeCatalogRecords(records.map(catalogRecordRowV1));
  const created = saved(await service.create({ programId: "demo", files }));
  writes.length = 0;
  const { engine, log } = stubEngine(submitResult);
  const loads: unknown[] = [];
  const project = projectRecords(log.calls);
  const promote = createProgramPromotion({
    engine,
    history: {
      ...project,
      loadAcceptedRevision: async (selector) => {
        loads.push(selector);
        return {
          kind: "loaded",
          material: {
            source: {
              files: appSource.map((file) => ({
                path: file.path,
                kind: "module",
                bytes: encoder.encode(file.source),
              })),
            },
          },
        } as never;
      },
    },
    programs: service,
    transport: "program-direct",
  });
  return { service, writes, created, promote, log, loads, project };
}

/** The engine's answer to a committed change. */
const ALLOW = (change: NonNullable<EngineLog["change"]>) => ({
  kind: "accepted",
  accepted: {
    acceptedRevisionId: `apr2_b3:${"c".repeat(32)}`,
    acceptedRecordId: `aprr3_b3:${"d".repeat(32)}`,
    head: { sessionId: "s", walEpoch: 1, seq: 2, projectId: "p" },
    derivationAuthority: { derivationContextId: "ctx" },
  },
  paths: change.changes.map((row) => row.path),
  delivery: {
    sourceSynchronization: { kind: "pending" },
    application: { kind: "none" },
    servedPromotion: { kind: "none" },
  },
  diagnostics: [],
  work: [],
});
const INVOCATION = `ati1_b3:${"e".repeat(32)}` as const;

describe("Program promotion submission", () => {
  it("names only modules under its target root in an answer from history", async () => {
    const { created, promote, log } = await promotionHarness(ALLOW);
    await promote({
      programId: "demo",
      revisionId: created.revision.revisionId,
      targetRoot: "lib",
      invocationId: INVOCATION,
    });
    // A module auto-repair rewrote outside the target root is not the promotion's.
    expect(
      ["lib/Main.tsx", "lib/parts/Item.tsx", "app/main.tsx", "library/x.tsx"].filter(
        (path) => log.requested?.(path) ?? true,
      ),
    ).toEqual(["lib/Main.tsx", "lib/parts/Item.tsx"]);
  });

  it("submits one create-only change on the begun snapshot and never writes the program store", async () => {
    const { service, writes, created, promote, log, loads } = await promotionHarness(ALLOW);
    const result = await promote({
      programId: "demo",
      revisionId: created.revision.revisionId,
      targetRoot: "lib",
      invocationId: INVOCATION,
    });

    expect(result).toMatchObject({
      kind: "accepted",
      promoted: ["lib/Main.tsx", "lib/parts/Item.tsx"],
    });
    expect(log.calls).toEqual(["run", "commit"]);
    expect(log.change?.kind).toBe("source-change");
    expect(log.change?.basis).toBe(SNAPSHOT);
    expect(log.change?.changes.map((row) => [row.operation, row.path])).toEqual([
      ["create-source-unit", "lib/Main.tsx"],
      ["create-source-unit", "lib/parts/Item.tsx"],
    ]);
    const planned = await planProgramPromotion({
      catalogRecords: FIXTURE_CATALOG_RECORDS,
      programId: "demo",
      revisionId: created.revision.revisionId,
      material: created.revision.material,
      targetRoot: "lib",
      snapshotPaths: new Set(Object.keys(APP)),
      appSource,
    });
    expect(
      log.change?.changes.map((row) => ({ path: row.path, source: decoder.decode(row.source) })),
    ).toEqual(planned.ok ? planned.files : []);
    expect(loads).toEqual([DURABLE]);
    expect(writes).toEqual([]);
    expect((await service.history("demo"))?.map((row) => row.revisionId)).toEqual([
      created.revision.revisionId,
    ]);
  });

  it("stores the promoted modules' catalog records in the project store before submitting", async () => {
    const fields = {
      id: "a:main",
      blueprint: { name: "CRUD", version: `v:${"a".repeat(32)}` },
      params: { collection: "issues" },
      parts: { main: { state: "present" as const, instance: "i:main" } },
      borrowed: {},
    };
    const held: AssemblyRecordV1 = { ...fields, seal: assemblyRecordSealV1(fields) };
    const digest = catalogRecordDigestV1(held);
    const marker = `/** ${assemblyMarkerBodyV1(held.id, digest)} */\n`;
    const files = program("a").map((file) =>
      file.path === MAIN ? { ...file, source: `${marker}${file.source}` } : file,
    );
    const { created, promote, log, project } = await promotionHarness(ALLOW, files, [held]);
    expect(
      await promote({
        programId: "demo",
        revisionId: created.revision.revisionId,
        targetRoot: "lib",
        invocationId: INVOCATION,
      }),
    ).toMatchObject({ kind: "accepted" });
    expect(log.calls).toEqual(["run", "writeCatalogRecords", "commit"]);
    expect(project.rows).toEqual(new Map([[digest, held]]));
    const main = log.change?.changes.find((row) => row.path === "lib/Main.tsx");
    expect(decoder.decode(main?.source)).toContain(marker);
  });

  it("returns a gate KST_EXECUTION_PROFILE_UNSUPPORTED refusal unchanged as the typed repair", async () => {
    const gate = Object.freeze({
      code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
      fault: "user",
      message: "KST_EXECUTION_PROFILE_UNSUPPORTED unsupported-projection",
      repair: {
        id: "choose-supported-execution-profile",
        params: { reason: "unsupported-projection", binding: "lib/Main.tsx" },
      },
    });
    const { promote, log, created } = await promotionHarness(() => ({
      kind: "refused",
      diagnostics: [gate],
      work: [],
    }));
    const result = await promote({
      programId: "demo",
      revisionId: created.revision.revisionId,
      targetRoot: "lib",
      invocationId: INVOCATION,
    });
    expect(result).toEqual({ kind: "refused", diagnostics: [gate] });
    expect((result as { diagnostics: readonly unknown[] }).diagnostics[0]).toBe(gate);
    expect(log.calls).toEqual(["run", "commit"]);
  });

  it("refuses a bad request without committing", async () => {
    const { promote, log, created } = await promotionHarness(ALLOW);
    const result = await promote({
      programId: "demo",
      revisionId: created.revision.revisionId,
      targetRoot: "karst-programs/x",
      invocationId: INVOCATION,
    });
    expect(result).toMatchObject({
      kind: "refused",
      diagnostics: [{ code: "KST_PROGRAM_HISTORY_REQUEST_REFUSED" }],
    });
    const unknown = await promote({
      programId: "demo",
      revisionId: `mpr1_b3:${"0".repeat(32)}` as ProgramRevisionId,
      targetRoot: "lib",
      invocationId: INVOCATION,
    });
    expect(unknown).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_PROGRAM_HISTORY_REQUEST_REFUSED",
          repair: { params: { reason: "unknown-revision" } },
        },
      ],
    });
    expect(log.calls).toEqual(["run", "run"]);
  });
});

describe("ephemeral program promotion", () => {
  const LIVE = "churn-report-a1";
  const files = program("a").map((file) => ({
    path: file.path.replace("/demo/", `/${LIVE}/`),
    source: file.source,
  }));

  /** One service process: its ID registry knows LIVE's ephemeral marker; `live` starts its lifetime record. */
  function serviceProcess(durable: MemoryProgramStore<ProgramMaterialV1>, live: boolean) {
    const lifetimes = createProgramLifetimes({ durable, marked: (id) => ids.ephemeral(id) });
    const generation = { open: async () => undefined, mark: async () => undefined };
    const ids = createProgramIds({
      lifetimes,
      durable,
      generation: generation as unknown as Pick<FsProgramGenerationStore, "open" | "mark">,
    });
    const marker = { persistence: "ephemeral", invocation: null } as const;
    if (live) {
      ids.recover([]);
      ids.marked(LIVE, marker);
    } else {
      // A restart: the marker is recovered from the generation record; no lifetime record exists.
      ids.recover([{ kind: "record", record: { programId: LIVE, marker } } as never]);
    }
    const service = createProgramService({
      ids,
      store: durable,
      history: {
        readCatalogRecords: () => new Map(),
        accepted: () =>
          ({
            ...DURABLE,
            admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1,
          }) as unknown as AcceptedProjectRevisionV3,
        loadAcceptedRevision: async (at: AcceptedProjectRevisionSelectorV2) =>
          ({
            kind: "loaded",
            value: { ...at, admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1 },
            material: {
              source: {
                revision: 1,
                files: appSource.map((file) => ({
                  path: file.path,
                  kind: "module",
                  bytes: encoder.encode(file.source),
                })),
              },
            },
            work: {},
          }) as never,
      },
      dependencies: async () => ({ dependsOn: () => false }),
    });
    return { service, lifetimes };
  }

  function promotion(
    service: ProgramPromotionPorts["programs"],
    engine: ProgramPromotionPorts["engine"],
  ) {
    return createProgramPromotion({
      engine,
      history: {
        ...projectRecords(),
        loadAcceptedRevision: async () =>
          ({
            kind: "loaded",
            material: {
              source: {
                files: appSource.map((file) => ({
                  path: file.path,
                  kind: "module",
                  bytes: encoder.encode(file.source),
                })),
              },
            },
          }) as never,
      },
      programs: service,
      transport: "program-direct",
    });
  }

  async function settled() {
    const durable = new MemoryProgramStore({
      projectId: "local-app:alpha" as ProjectInstanceId,
      material: programMaterialCodecV1(),
    });
    const process = serviceProcess(durable, true);
    const r0 = saved(
      await process.service.create({ programId: LIVE, persistence: "ephemeral", files }),
    );
    const r1 = saved(
      await process.service.update({
        programId: LIVE,
        expectedHead: r0.head,
        files: program("b").map((file) => ({
          path: file.path.replace("/demo/", `/${LIVE}/`),
          source: file.source,
        })),
      }),
    );
    return { durable, ...process, r0, r1 };
  }

  it("promotes the settled ephemeral head without saving it and leaves the program unchanged; KST_PROGRAM_ENDED once it ended", async () => {
    const { durable, service, lifetimes, r0, r1 } = await settled();
    const { engine, log } = stubEngine(ALLOW);
    const promote = promotion(service, engine);
    const result = await promote({
      programId: LIVE,
      revisionId: r1.head,
      targetRoot: "lib",
      invocationId: INVOCATION,
    });
    expect(result).toMatchObject({
      kind: "accepted",
      promoted: ["lib/Main.tsx", "lib/parts/Item.tsx"],
    });
    expect(log.change?.changes.map((row) => decoder.decode(row.source)).join("\n")).toContain(
      `label="b"`,
    );
    // A separate ordinary proposal: the program is still unsaved with the same chain and head.
    expect(service.persistence(LIVE)).toBe("ephemeral");
    expect((await service.history(LIVE))?.map((row) => row.revisionId)).toEqual([r1.head, r0.head]);
    expect(await durable.open(LIVE)).toBeNull();

    await lifetimes.end(LIVE, "discarded");
    const after = stubEngine(ALLOW);
    const ended = await promotion(
      service,
      after.engine,
    )({ programId: LIVE, revisionId: r1.head, targetRoot: "lib", invocationId: INVOCATION });
    expect(ended).toMatchObject({
      kind: "refused",
      diagnostics: [
        { code: "KST_PROGRAM_ENDED", repair: { params: { reason: "discarded", programId: LIVE } } },
      ],
    });
    // Refused while planning: nothing commits.
    expect(after.log.calls).toEqual(["run"]);
  });

  it("refuses a promotion retried after a restart lost the unsaved program as KST_PROGRAM_ENDED", async () => {
    const { durable, r1 } = await settled();
    // A restart before COMMIT: history holds no key for the id and the unsaved program is gone.
    const { service } = serviceProcess(durable, false);
    const { engine, log } = stubEngine(ALLOW);
    const result = await promotion(
      service,
      engine,
    )({ programId: LIVE, revisionId: r1.head, targetRoot: "lib", invocationId: INVOCATION });
    expect(result).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_PROGRAM_ENDED",
          repair: { id: "generate-fresh-program", params: { reason: "restart", programId: LIVE } },
        },
      ],
    });
    expect(log.calls).toEqual(["run"]);
  });
});
