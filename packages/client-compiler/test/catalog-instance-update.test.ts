// @vitest-environment jsdom
import { nativeRouterNotFoundV1 } from "@karst/client-runtime/image-shared";
import * as solid from "solid-js";
import * as web from "@solidjs/web";
import { beforeAll, describe, expect, it } from "vitest";
import {
  catalogRecordsOfModulesV1,
  fillTemplate,
  normalizeProjectModules,
  normalizeProjectModulesSync,
  placeFilledTemplate,
  prepareTemplate,
  type TemplateSlotTable,
} from "@karst/nf-transform";
import { applyNfOperationsV1 } from "@karst/nf-transform/nf-operations";
import {
  assemblyMarkerBodyV1,
  catalogRecordDigestV1,
  type CatalogRecordV1,
  decodeNfRecordV1,
  decodeNfSuccessorV1,
  decodeNfUnitV1,
  forEachChild,
  type NormNode,
} from "@karst/nf-core";
import { Element } from "@karst/nf-core/nodes";
import type { ProgramClientImageSuccessor } from "@karst/client-runtime/program-client-binding";
import { asReleaseImageId } from "@karst/atlas";
import { mountProgramClient } from "@karst/client-runtime/program-client-mount";
import {
  defineInterpretedSlots,
  interpretedGraphOf,
} from "@karst/client-runtime/application-client";
import { installInterpreterInstance } from "@karst/client-runtime/shared-client-adapter";
import { deriveAuthenticatedAuthoredSiteRoster } from "../../authoring/src/authored-site-occurrences";
import {
  createProgramService,
  type ProgramServicePorts,
} from "../../project-service/src/program-service";
import { programMaterialCodecV1 } from "../../project-service/src/program-assembly";
import {
  MemoryProgramStore,
  programCatalogRecordResolverV1,
  type ProjectInstanceId,
} from "../../project-service/src/program-store";
import { issueProgramClientSuccessor } from "../../project-service/src/program-client-successor-issuer";
import { permissiveProgramIdsForTest } from "../../project-service/test/permissive-ids";
import { createProjectCatalogServing } from "../../project-service/src/catalog-serving";
import { STATIC_SESSION_CATALOG_VALUES_V1 } from "../../project-service/src/session-catalog-values";
import {
  catalogAssemblyRecordV1,
  createCatalogInstancesV1,
  markCatalogInstanceFillV1,
} from "../../project-service/src/catalog-instance";
import { catalogTemplateVersionV1 } from "../../project-service/src/library-templates";
import type { LibraryBlueprintRecordV1 } from "../../project-service/src/blueprints.gen";
import { prepareApplicationClient } from "../src/compile/application-interpreter";
import type { PreparedNfRecord } from "@karst/nf-interpreter";
import type { InterpretedClientTransportV1 } from "../src/compile/interpreted-client-transport";

const MAIN = "karst-programs/demo/Main.tsx";
const IMAGE = asReleaseImageId(`b3:${"5".repeat(32)}`);
const LIBRARY_ID = `b3:${"1".repeat(32)}`;
const native = Object.freeze({ ...web, ...solid });
const unexpected = (): never => {
  throw new Error("unexpected host port use");
};
const selector = {
  acceptedRevisionId: `apr2_b3:${"a".repeat(32)}`,
  acceptedRecordId: `aprr3_b3:${"b".repeat(32)}`,
} as const;
const successorSelector = {
  acceptedRevisionId: `apr2_b3:${"c".repeat(32)}`,
  acceptedRecordId: `aprr3_b3:${"d".repeat(32)}`,
} as const;
const SUCCESSOR_IMAGE = asReleaseImageId(`b3:${"6".repeat(32)}`);
const app = {
  "src/parent.tsx":
    'import { hole } from "karst/templates"; export function Parent() { return <section>{hole<JSX.Element[]>("items")}{hole<JSX.Element>("echo")}{hole<JSX.Element>("echo")}</section>; }',
  "src/counter.tsx":
    'import { hole } from "karst/templates"; import * as solid from "solid-js"; export function Counter() { const signal = solid["createSignal"]; const [count, setCount] = signal(hole<number>("initial")); return <button data-label={hole<string>("label")} onClick={() => setCount(count() + 1)}>{count()}</button>; }',
};
const laterApp = {
  ...app,
  "src/counter.tsx": app["src/counter.tsx"].replace(
    "{count()}</button>",
    "updated {count()}</button>",
  ),
};
let currentSelector: typeof selector | typeof successorSelector = selector;
const history: ProgramServicePorts["history"] = {
  readCatalogRecords: () => new Map(),
  accepted: () => currentSelector as never,
  loadAcceptedRevision: async (at) =>
    ({
      kind: "loaded",
      value: {
        ...at,
        admissionConfiguration: {
          defaultExecutor: { client: "interpreter", server: "interpreter" },
          interpreterProfile: "relaxed",
          ssr: false,
          candidateDiscoveryMode: "nf",
        },
      },
      material: {
        source: {
          revision: 1,
          files: Object.entries(
            at.acceptedRevisionId === selector.acceptedRevisionId ? app : laterApp,
          ).map(([path, source]) => ({
            path,
            kind: "module",
            bytes: new TextEncoder().encode(source),
          })),
        },
        deliveryIntent: {
          clientArtifactId:
            at.acceptedRevisionId === selector.acceptedRevisionId ? IMAGE : SUCCESSOR_IMAGE,
        },
      },
      work: {},
    }) as never,
};
const literal = (value: string | number) => ({ kind: "literal" as const, value });
const child = (key: string, initial: number) => ({
  key: `c:${key}`,
  template: { project: { path: "src/counter.tsx", export: "Counter" } },
  fills: { initial: literal(initial), label: literal(key) },
});
const fills = (keys: readonly string[], initial: number) => ({
  items: { kind: "child-list" as const, items: keys.map((key) => child(key, initial)) },
  echo: { kind: "child-template" as const, ...child("echo", initial) },
});

// One real service for the file. Both receiving runtimes consume the same saved updates;
// no test invents correspondence pairs or reset endpoints.
async function savedUpdates() {
  const store = new MemoryProgramStore({
    projectId: "local-app:catalog-runtime" as ProjectInstanceId,
    material: programMaterialCodecV1(),
  });
  const service = createProgramService({
    ids: permissiveProgramIdsForTest,
    store,
    history,
    dependencies: async () => ({ dependsOn: (specifier) => specifier === "solid-js" }),
    hostAuthority: async () => ({
      clientLibraryId: LIBRARY_ID,
      clientEcosystem: new Map(),
      serverModules: {},
    }),
    templates: {
      library: [],
      serving: createProjectCatalogServing().servingProjection,
      catalogValues: () => STATIC_SESSION_CATALOG_VALUES_V1,
    },
  });
  const created = await service.create({
    programId: "demo",
    files: [{ path: MAIN, source: "export default function Main() { return <main />; }" }],
  });
  if (created.kind !== "saved") throw new Error(JSON.stringify(created));
  const filled = await service.fillTemplate({
    programId: "demo",
    expectedHead: created.revision.revisionId,
    template: { project: { path: "src/parent.tsx", export: "Parent" } },
    fills: fills(["first", "second"], 0),
    name: "Panel",
    placement: {
      kind: "jsx",
      path: MAIN,
      parent: { kind: "component", path: MAIN, name: "Main" },
      placement: { kind: "last" },
    },
  });
  if (filled.kind !== "saved") throw new Error(JSON.stringify(filled));
  const mountedTwice = await service.update({
    programId: "demo",
    expectedHead: filled.revision.revisionId,
    files: filled.revision.material.modules.map((file) => ({
      path: file.path,
      source: file.source.replace("<Panel />", '<Panel key="first" /><Panel key="second" />'),
    })),
  });
  if (mountedTwice.kind !== "saved") throw new Error(JSON.stringify(mountedTwice));
  const catalog = await service.templateCatalog({
    programId: "demo",
    expectedHead: mountedTwice.revision.revisionId,
  });
  if ("kind" in catalog) throw new Error(JSON.stringify(catalog));
  const listed = catalog.instances({ kind: "list" });
  if (listed.kind !== "listed") throw new Error(JSON.stringify(listed));
  const id = listed.instances[0]!.id;
  const revisions = [mountedTwice.revision];
  for (const query of [
    { kind: "update" as const, id, fills: fills(["first", "second"], 20) },
    { kind: "update" as const, id, fills: fills(["second", "new"], 20) },
    {
      kind: "update" as const,
      id,
      repair: { kind: "upgrade" as const, versions: "current" as const },
    },
  ]) {
    const prepared = await service.prepareInstanceUpdate({
      programId: "demo",
      expectedHead: revisions.at(-1)!.revisionId,
      query,
    });
    if (prepared.kind !== "prepared") throw new Error(JSON.stringify(prepared));
    const saved = await service.savePrepared(prepared.prepared);
    if (saved.kind !== "saved") throw new Error(JSON.stringify(saved));
    revisions.push(saved.revision);
  }
  // Each revision's message against the record its predecessor's message installed.
  const successors: {
    readonly record: Extract<
      Awaited<ReturnType<typeof issueProgramClientSuccessor>>,
      { ok: true }
    >["record"];
    readonly bytes: Uint8Array;
  }[] = [];
  for (const revision of revisions) {
    const issued = await issueProgramClientSuccessor(
      {
        revision,
        occurrence: await history.loadAcceptedRevision(selector),
        activationId: "0f8fad5b-d9cb-469f-a165-70867728950e",
      },
      { bases: service },
    );
    if (!issued.ok) throw new Error(JSON.stringify(issued.diagnostics));
    successors.push({
      record: issued.record,
      bytes: issued.successor({ basis: successors.at(-1)?.record ?? null }),
    });
  }
  currentSelector = successorSelector;
  const prepared = await service.prepareInstanceUpdate({
    programId: "demo",
    expectedHead: revisions.at(-1)!.revisionId,
    query: { kind: "update", id, repair: { kind: "upgrade", versions: "current" } },
  });
  if (prepared.kind !== "prepared") throw new Error(JSON.stringify(prepared));
  const upgraded = await service.savePrepared(prepared.prepared);
  if (upgraded.kind !== "saved") throw new Error(JSON.stringify(upgraded));
  const issued = await issueProgramClientSuccessor(
    {
      revision: upgraded.revision,
      occurrence: await history.loadAcceptedRevision(successorSelector),
      activationId: "0f8fad5b-d9cb-469f-a165-70867728950e",
    },
    { bases: service },
  );
  if (!issued.ok) throw new Error(JSON.stringify(issued.diagnostics));
  // The mount that followed the image still runs revision 3's record: the basis the page names.
  return {
    store,
    revisions,
    successors,
    followedUpgrade: { bytes: issued.successor({ basis: successors[3]!.record }) },
  };
}
let saved: Awaited<ReturnType<typeof savedUpdates>>;
beforeAll(async () => {
  saved = await savedUpdates();
}, 60_000);
const values = (host: HTMLElement) =>
  [...host.querySelectorAll("button")].map((button) => Number(button.textContent));
function incrementEach(host: HTMLElement) {
  [...host.querySelectorAll("button")].forEach((button, index) => {
    for (let n = 0; n <= index; n++) {
      button.click();
      solid.flush();
    }
  });
}

describe("catalog updates through saved correspondence and receiving runtimes", () => {
  it("keeps each keyed child, repeated occurrence and mount independent; upgrade resets once in program execution", async () => {
    const upgradeRelation = saved.revisions[3]!.material.catalogEvidence!.relation;
    expect(upgradeRelation.catalogPairs).toEqual([]);
    expect(
      upgradeRelation.catalogResets.previous.filter((site) => site.kind === "createSignal"),
    ).toHaveLength(4);
    expect(
      upgradeRelation.catalogResets.next.filter((site) => site.kind === "createSignal"),
    ).toHaveLength(4);
    const host = document.createElement("div");
    document.body.append(host);
    const failures: unknown[] = [];
    const installation = {};
    let installed = {
      releaseImageId: IMAGE,
      installation,
      revealGeneration: 0,
      libraryId: LIBRARY_ID,
      library: native,
    };
    const supersessionListeners = new Set<(successor?: ProgramClientImageSuccessor) => void>();
    const mounted = await mountProgramClient(saved.successors[0]!.bytes, {
      container: host,
      image: {
        current: () => installed,
        resolveExport: () => {
          throw new Error("unexpected application export");
        },
        onSuperseded: (_installation, listener) => {
          supersessionListeners.add(listener);
          return () => {
            supersessionListeners.delete(listener);
          };
        },
        hostDiagnostic: () => undefined,
      },
      qualifiedFor: () => true,
      entryId: `client:${MAIN}#Main`,
      onFailure: (failure) => failures.push(failure),
    });
    if (!mounted.ok) throw new Error(JSON.stringify(mounted.diagnostics));
    try {
      expect(values(host)).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
      incrementEach(host);
      expect(values(host)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
      expect(await mounted.mount.update(saved.successors[1]!.bytes)).toMatchObject({
        ok: true,
        resets: [],
      });
      expect(values(host)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
      expect((await mounted.mount.update(saved.successors[2]!.bytes)).ok).toBe(true);
      expect(values(host)).toEqual([2, 20, 3, 4, 6, 20, 7, 8]);
      const upgraded = await mounted.mount.update(saved.successors[3]!.bytes);
      expect(upgraded).toMatchObject({
        ok: true,
        resets: expect.arrayContaining([
          expect.objectContaining({ code: "KST_CLIENT_STATE_RESET", primitive: "createSignal" }),
        ]),
      });
      expect(values(host)).toEqual([20, 20, 20, 20, 20, 20, 20, 20]);
      incrementEach(host);
      expect(await mounted.mount.update(saved.successors[3]!.bytes)).toMatchObject({
        ok: true,
        resets: [],
      });
      expect(values(host)).toEqual([21, 22, 23, 24, 25, 26, 27, 28]);
      // The followed upgrade's evidence starts at the record the mount runs, not at the image.
      expect(
        decodeNfSuccessorV1(saved.followedUpgrade.bytes, { verify: "issuer" }).correspondence
          ?.previous,
      ).toBe(saved.successors[3]!.record.id);
      const listeners = [...supersessionListeners];
      supersessionListeners.clear();
      for (const listener of listeners)
        listener({ imageId: SUCCESSOR_IMAGE, generation: 1, changedSlots: new Set() });
      installed = { ...installed, releaseImageId: SUCCESSOR_IMAGE, revealGeneration: 1 };
      await Promise.resolve();
      expect(mounted.mount.releaseImageId).toBe(SUCCESSOR_IMAGE);
      expect(values(host)).toEqual([21, 22, 23, 24, 25, 26, 27, 28]);
      const afterProjectEdit = await mounted.mount.update(saved.followedUpgrade.bytes);
      expect(afterProjectEdit).toMatchObject({
        ok: true,
        resets: expect.arrayContaining([
          expect.objectContaining({ code: "KST_CLIENT_STATE_RESET", primitive: "createSignal" }),
        ]),
      });
      expect([...host.querySelectorAll("button")].map((button) => button.textContent)).toEqual(
        Array(8).fill("updated 20"),
      );
      incrementEach(host);
      expect(await mounted.mount.update(saved.followedUpgrade.bytes)).toMatchObject({
        ok: true,
        resets: [],
      });
      expect([...host.querySelectorAll("button")].map((button) => button.textContent)).toEqual(
        Array.from({ length: 8 }, (_, index) => `updated ${21 + index}`),
      );
      expect(failures).toEqual([]);
    } finally {
      mounted.mount.dispose();
      host.remove();
    }
  });

  it("resets instead of carrying state when the evidence starts at a record the mount does not run", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    const installation = {};
    const mounted = await mountProgramClient(saved.successors[0]!.bytes, {
      container: host,
      image: {
        current: () => ({
          releaseImageId: IMAGE,
          installation,
          revealGeneration: 0,
          libraryId: LIBRARY_ID,
          library: native,
        }),
        resolveExport: () => {
          throw new Error("unexpected application export");
        },
        onSuperseded: () => () => {},
        hostDiagnostic: () => undefined,
      },
      entryId: `client:${MAIN}#Main`,
      onFailure: () => {},
    });
    if (!mounted.ok) throw new Error(JSON.stringify(mounted.diagnostics));
    try {
      incrementEach(host);
      const message = JSON.parse(new TextDecoder().decode(saved.successors[1]!.bytes)) as {
        correspondence: { previous: string };
      };
      const forged = {
        ...message,
        correspondence: { ...message.correspondence, previous: saved.successors[2]!.record.id },
      };
      expect(await mounted.mount.update(forged)).toMatchObject({
        ok: true,
        resets: expect.arrayContaining([expect.objectContaining({ primitive: "createSignal" })]),
      });
      // Every signal restarts from revision 1's initial values instead of carrying 1..8.
      expect(values(host)).toEqual([20, 20, 20, 20, 20, 20, 20, 20]);
    } finally {
      mounted.mount.dispose();
      host.remove();
    }
  });

  it("consumes the planner's same pairs and explicit upgrade resets in interpreted execution", async () => {
    const records: {
      readonly prepared: PreparedNfRecord;
      readonly relation:
        | NonNullable<(typeof saved.revisions)[number]["material"]["catalogEvidence"]>["relation"]
        | undefined;
    }[] = [];
    for (const [seq, revision] of saved.revisions.entries()) {
      const project = await normalizeProjectModules(revision.material.modules, {
        catalogRecords: await programCatalogRecordResolverV1(
          saved.store,
          revision.material.modules.map((module) => module.source),
        ),
        admitsVehicleSpecifier: () => true,
      });
      const sourceRoster = deriveAuthenticatedAuthoredSiteRoster(project, {
        sessionId: "catalog",
        walEpoch: "epoch",
        seq,
        projectId: `npr2_b3:${"a".repeat(32)}`,
      });
      const prepared = prepareApplicationClient({
        project,
        defaults: {
          defaultExecutor: { client: "interpreter", server: "interpreter" },
          interpreterProfile: "relaxed",
        },
        ssr: false,
        entry: `${MAIN}#Main`,
        installedLibraryIdOf: (specifier: string) => `b3:lib-${specifier}`,
        transport: {
          declarations: [],
          recordNames: new Map(),
          fileRemaps: new Map(),
          authoredSiteRoster: sourceRoster,
        } as unknown as InterpretedClientTransportV1,
      });
      if (prepared === undefined) throw new Error("NF record absent");
      records.push({ prepared, relation: revision.material.catalogEvidence?.relation });
    }
    const store = { routerNotFound: nativeRouterNotFoundV1 };
    const ports = Object.freeze({
      bindServerOperation: unexpected,
      bindManagedRouterAction: unexpected,
      bindNativeRouterQuery: unexpected,
    });
    /** Install revision `index` from its record and units, with the issuer's record-keyed catalog evidence. */
    const installRevision = async (index: number) => {
      const { prepared, relation } = records[index]!;
      const previous = records[index - 1]?.prepared;
      const { successor } = await installInterpreterInstance({
        kind: "application",
        recordId: prepared.id,
        record: decodeNfRecordV1(prepared.recordBytes, { verify: "issuer" }, prepared.recordParts),
        units: new Map(
          [...prepared.units.values()].map((row) => [
            row.id,
            decodeNfUnitV1(row.bytes, { verify: "issuer" }),
          ]),
        ),
        library: native,
        importLibrary: async (binding) => (binding.specifier === "solid-js" ? solid : native),
        store,
        ref: unexpected,
        ...(previous === undefined
          ? {}
          : {
              correspondence: {
                previous: previous.id,
                next: prepared.id,
                step: "accepted" as const,
                breaks: [],
                ...(relation === undefined
                  ? {}
                  : { catalogPairs: relation.catalogPairs, catalogResets: relation.catalogResets }),
              },
            }),
      });
      defineInterpretedSlots(successor, { _$define: () => {} }, ports);
    };
    await installRevision(0);
    const instance = interpretedGraphOf(store).handle;
    const host = document.createElement("div");
    document.body.append(host);
    const dispose = web.render(() => instance.view(`${MAIN}#Main`, {}) as Element, host);
    try {
      incrementEach(host);
      await installRevision(1);
      expect(values(host)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
      await installRevision(2);
      expect(values(host)).toEqual([2, 20, 3, 4, 6, 20, 7, 8]);
      await installRevision(3);
      expect(values(host)).toEqual([20, 20, 20, 20, 20, 20, 20, 20]);
      expect(instance.lastUpdate).toMatchObject({
        resets: expect.arrayContaining([
          expect.objectContaining({ code: "KST_CLIENT_STATE_RESET" }),
        ]),
      });
    } finally {
      dispose();
      instance.dispose();
      host.remove();
    }
  });

  it("keeps an assembly part's selection signal across a parameter change that does not touch its list", async () => {
    // A one-part assembly: `Picker` holds the selection and a `list` child;
    // the `title` parameter fills only Picker's own heading. The assembly update rewrites the part
    // and the assembly record, and the part's own catalog pairs carry the selection.
    const templates = [
      {
        path: "src/picker.tsx",
        source:
          'import { createSignal } from "solid-js"; import { hole } from "karst/templates"; export function Picker() { const [selected, setSelected] = createSignal<number>(0); return <section><button onClick={() => setSelected(selected() + 1)}>{selected()}</button><h2>{hole<string>("title")}</h2>{hole<JSX.Element>("list")}</section>; }',
      },
      {
        path: "src/rows.tsx",
        source:
          'import { hole } from "karst/templates"; export function Rows() { return <ul><li>{hole<string>("label")}</li></ul>; }',
      },
    ];
    const program = { path: MAIN, source: "export default function Main() { return <main />; }" };
    // The program's record store: the assembly record, then every record a printed module names.
    const records = new Map<string, CatalogRecordV1>();
    const catalogRecords = (digest: string) => records.get(digest);
    const storeRecords = (modules: readonly NormNode[]) => {
      for (const [digest, value] of catalogRecordsOfModulesV1(modules)) records.set(digest, value);
    };
    const normalize = (files: readonly { path: string; source: string }[]) =>
      normalizeProjectModulesSync(files, { catalogRecords, admitsVehicleSpecifier: () => true })
        .files;
    const files = normalize([program, ...templates]);
    const table = (path: string, name: string): TemplateSlotTable => {
      const result = prepareTemplate(
        files.find((file) => file.path === path)!,
        name,
      );
      if (!result.ok) throw new Error(JSON.stringify(result));
      return result.table;
    };
    const tables = [table("src/picker.tsx", "Picker"), table("src/rows.tsx", "Rows")];
    const itemOf = (row: TemplateSlotTable) => `library:${row.template.export}`;
    const blueprint: LibraryBlueprintRecordV1 = {
      name: "Picked",
      description: "A picker over rows.",
      targets: ["project", "program"],
      version: `v:${"1".repeat(32)}`,
      params: { title: { kind: "text", default: "Tasks" } },
      parts: {
        main: {
          template: "Picker",
          fills: {
            title: { kind: "literal", param: "title" },
            list: {
              kind: "child-template",
              key: "c:list",
              template: "Rows",
              fills: { label: { kind: "literal", value: "One" } },
            },
          },
        },
      },
    };
    const filled = fillTemplate(
      tables[0]!,
      {
        title: literal("Tasks"),
        list: {
          kind: "child-template",
          key: "c:list",
          table: tables[1]!,
          fills: { label: literal("One") },
        },
      },
      { program: null, instanceKey: "grp", name: "Board", modules: files },
    );
    if (filled.kind !== "filled") throw new Error(JSON.stringify(filled));
    const marked = markCatalogInstanceFillV1(filled, {
      id: "i:grp",
      table: tables[0]!,
      files,
      path: MAIN,
      itemOf,
      assembly: { id: "a:grp", part: "main" },
    });
    const assemblyRecord = catalogAssemblyRecordV1({
      id: "a:grp",
      blueprint: { name: blueprint.name, version: blueprint.version },
      params: { title: "Tasks" },
      parts: { main: { state: "present", instance: "i:grp" } },
      borrowed: {},
    });
    const assemblyDigest = catalogRecordDigestV1(assemblyRecord);
    records.set(assemblyDigest, assemblyRecord);
    const record = {
      path: "src/Picked.assembly.ts",
      source: `/** ${assemblyMarkerBodyV1("a:grp", assemblyDigest)} */\n`,
    };
    const created = applyNfOperationsV1({
      catalogRecords,
      files,
      operations: placeFilledTemplate(marked, {
        kind: "jsx",
        path: MAIN,
        parent: { kind: "component", path: MAIN, name: "Main" },
        placement: { kind: "last" },
      }),
    });
    if (created.kind !== "applied") throw new Error(JSON.stringify(created));
    storeRecords(created.changed.map((row) => row.file.nf));
    const before = created.changed.find((row) => row.path === MAIN)!.text;
    const plan = createCatalogInstancesV1({
      program: null,
      files: normalize([{ path: MAIN, source: before }, record, ...templates]),
      itemOf,
      resolveItem: (item) => {
        const row = tables.find((candidate) => itemOf(candidate) === item);
        return row === undefined
          ? undefined
          : { table: row, version: catalogTemplateVersionV1(row) };
      },
      resolveBlueprint: () => blueprint,
    }).query({ kind: "assembly-update", id: "a:grp", params: { title: "Projects" } });
    if (plan.kind !== "planned") throw new Error(JSON.stringify(plan));
    storeRecords(plan.nf);
    expect(plan.files.map((row) => row.path).sort()).toEqual([MAIN, record.path].sort());
    const after = plan.files.find((row) => row.path === MAIN)!.source;
    expect(
      plan.sourceRelation!.catalogPairs.filter((pair) => pair.previous.kind === "createSignal"),
    ).toHaveLength(1);
    expect(plan.sourceRelation!.catalogResets).toEqual({ previous: [], next: [] });

    const prepare = async (source: string, seq: number) => {
      const project = await normalizeProjectModules([{ path: MAIN, source }], {
        catalogRecords,
        admitsVehicleSpecifier: () => true,
      });
      const sourceRoster = deriveAuthenticatedAuthoredSiteRoster(project, {
        sessionId: "blueprint",
        walEpoch: "epoch",
        seq,
        projectId: `npr2_b3:${"b".repeat(32)}`,
      });
      const prepared = prepareApplicationClient({
        project,
        defaults: {
          defaultExecutor: { client: "interpreter", server: "interpreter" },
          interpreterProfile: "relaxed",
        },
        ssr: false,
        entry: `${MAIN}#Main`,
        installedLibraryIdOf: (specifier: string) => `b3:lib-${specifier}`,
        transport: {
          declarations: [],
          recordNames: new Map(),
          fileRemaps: new Map(),
          authoredSiteRoster: sourceRoster,
        } as unknown as InterpretedClientTransportV1,
      });
      if (prepared === undefined) throw new Error("NF record absent");
      return prepared;
    };
    const preparedRecords = [await prepare(before, 0), await prepare(after, 1)];
    const store = { routerNotFound: nativeRouterNotFoundV1 };
    const ports = Object.freeze({
      bindServerOperation: unexpected,
      bindManagedRouterAction: unexpected,
      bindNativeRouterQuery: unexpected,
    });
    const install = async (index: number) => {
      const prepared = preparedRecords[index]!,
        previous = preparedRecords[index - 1];
      const { successor } = await installInterpreterInstance({
        kind: "application",
        recordId: prepared.id,
        record: decodeNfRecordV1(prepared.recordBytes, { verify: "issuer" }, prepared.recordParts),
        units: new Map(
          [...prepared.units.values()].map((row) => [
            row.id,
            decodeNfUnitV1(row.bytes, { verify: "issuer" }),
          ]),
        ),
        library: native,
        importLibrary: async (binding) => (binding.specifier === "solid-js" ? solid : native),
        store,
        ref: unexpected,
        ...(previous === undefined
          ? {}
          : {
              correspondence: {
                previous: previous.id,
                next: prepared.id,
                step: "accepted" as const,
                breaks: [],
                catalogPairs: plan.sourceRelation!.catalogPairs,
                catalogResets: plan.sourceRelation!.catalogResets,
              },
            }),
      });
      defineInterpretedSlots(successor, { _$define: () => {} }, ports);
    };
    await install(0);
    const instance = interpretedGraphOf(store).handle;
    const host = document.createElement("div");
    document.body.append(host);
    const dispose = web.render(() => instance.view(`${MAIN}#Main`, {}) as Element, host);
    try {
      incrementEach(host);
      incrementEach(host);
      expect(values(host)).toEqual([2]);
      expect(host.querySelector("h2")!.textContent).toBe("Tasks");
      await install(1);
      expect(host.querySelector("h2")!.textContent).toBe("Projects");
      expect(values(host)).toEqual([2]);
      expect(instance.lastUpdate).toMatchObject({ resets: [] });
    } finally {
      dispose();
      instance.dispose();
      host.remove();
    }
  });

  it("keeps the state inside an updated instance and of an untouched one across a batch that also edits an element", async () => {
    const path = "karst-programs/sets/Main.tsx";
    const service = createProgramService({
      ids: permissiveProgramIdsForTest,
      store: new MemoryProgramStore({
        projectId: "local-app:catalog-sets" as ProjectInstanceId,
        material: programMaterialCodecV1(),
      }),
      history,
      dependencies: async () => ({ dependsOn: (specifier) => specifier === "solid-js" }),
      hostAuthority: async () => ({
        clientLibraryId: LIBRARY_ID,
        clientEcosystem: new Map(),
        serverModules: {},
      }),
      templates: {
        library: [],
        serving: createProjectCatalogServing().servingProjection,
        catalogValues: () => STATIC_SESSION_CATALOG_VALUES_V1,
      },
    });
    try {
      const created = await service.create({
        programId: "sets",
        files: [
          {
            path,
            source:
              'export default function Main() { return <main><h1 title="old">Counters</h1></main>; }',
          },
        ],
      });
      if (created.kind !== "saved") throw new Error(JSON.stringify(created));
      let head = created.revision;
      // Two instances in Main: `Panel`, which the set updates, and `Other`, which it leaves alone.
      for (const [name, keys] of [
        ["Panel", ["first", "second"]],
        ["Other", ["third"]],
      ] as const) {
        const filled = await service.fillTemplate({
          programId: "sets",
          expectedHead: head.revisionId,
          template: { project: { path: "src/parent.tsx", export: "Parent" } },
          fills: fills(keys, 0),
          name,
          placement: {
            kind: "jsx",
            path,
            parent: { kind: "component", path, name: "Main" },
            placement: { kind: "last" },
          },
        });
        if (filled.kind !== "saved") throw new Error(JSON.stringify(filled));
        head = filled.revision;
      }
      const catalog = await service.templateCatalog({
        programId: "sets",
        expectedHead: head.revisionId,
      });
      if ("kind" in catalog) throw new Error(JSON.stringify(catalog));
      const listed = catalog.instances({ kind: "list" });
      if (listed.kind !== "listed") throw new Error(JSON.stringify(listed));
      const panel = listed.instances.find((row) => row.name === "Panel")!.id;
      const retained = await service.retainedNf({ programId: "sets", revisionId: head.revisionId });
      if (retained.kind !== "retained") throw new Error("expected retained NF");
      let heading: { readonly id: string; readonly occurrence: number[] } | undefined;
      const visit = (node: NormNode, occurrence: readonly number[]): void => {
        if (heading === undefined && Element.is(node) && Element.tag(node) === "h1")
          heading = { id: node.id, occurrence: [...occurrence] };
        forEachChild(node, (item, index) => visit(item, [...occurrence, index]));
      };
      visit(retained.retained.normalized.files.find((file) => file.path === path)!.nf, []);
      if (heading === undefined) throw new Error("no heading");
      // One save: Panel's counters start at 20 from now on, and the heading is retitled.
      const prepared = await service.prepareBatch({
        programId: "sets",
        expectedHead: head.revisionId,
        batch: {
          entries: [
            {
              kind: "instance.update",
              id: panel,
              changes: { fills: fills(["first", "second"], 20) },
            },
            {
              kind: "nf-edit",
              nfEdit: {
                operations: [
                  {
                    kind: "jsx.property.set",
                    target: { kind: "node", path, ...heading },
                    name: "title",
                    valueExpression: '"new"',
                  },
                ],
              },
            },
          ],
        },
      });
      if (prepared.kind !== "prepared") throw new Error(JSON.stringify(prepared));
      expect(prepared.entries).toEqual([{ changed: true }, { changed: true }]);
      const set = await service.savePrepared(prepared.prepared);
      if (set.kind !== "saved") throw new Error(JSON.stringify(set));
      // The set's evidence pairs every signal of the updated instance and resets none.
      const relation = set.revision.material.catalogEvidence!.relation;
      expect(
        relation.catalogPairs.filter((pair) => pair.previous.kind === "createSignal"),
      ).toHaveLength(4);
      expect(relation.catalogResets).toEqual({ previous: [], next: [] });

      const occurrence = await history.loadAcceptedRevision(successorSelector);
      const successors: {
        readonly record: Extract<
          Awaited<ReturnType<typeof issueProgramClientSuccessor>>,
          { ok: true }
        >["record"];
        readonly bytes: Uint8Array;
      }[] = [];
      for (const revision of [head, set.revision]) {
        const issued = await issueProgramClientSuccessor(
          { revision, occurrence, activationId: "0f8fad5b-d9cb-469f-a165-70867728950e" },
          { bases: service },
        );
        if (!issued.ok) throw new Error(JSON.stringify(issued.diagnostics));
        successors.push({
          record: issued.record,
          bytes: issued.successor({ basis: successors.at(-1)?.record ?? null }),
        });
      }
      const host = document.createElement("div");
      document.body.append(host);
      const failures: unknown[] = [];
      const installation = {};
      const mounted = await mountProgramClient(successors[0]!.bytes, {
        container: host,
        image: {
          current: () => ({
            releaseImageId: SUCCESSOR_IMAGE,
            installation,
            revealGeneration: 0,
            libraryId: LIBRARY_ID,
            library: native,
          }),
          resolveExport: () => {
            throw new Error("unexpected application export");
          },
          onSuperseded: () => () => {},
          hostDiagnostic: () => undefined,
        },
        qualifiedFor: () => true,
        entryId: `client:${path}#Main`,
        onFailure: (failure) => failures.push(failure),
      });
      if (!mounted.ok) throw new Error(JSON.stringify(mounted.diagnostics));
      try {
        // The application's counter prints "updated <count>" at this occurrence.
        const counts = () =>
          [...host.querySelectorAll("button")].map((button) =>
            Number(button.textContent!.replace("updated ", "")),
          );
        expect(counts()).toEqual([0, 0, 0, 0, 0, 0, 0]);
        incrementEach(host);
        expect(counts()).toEqual([1, 2, 3, 4, 5, 6, 7]);
        expect(host.querySelector("h1")!.getAttribute("title")).toBe("old");
        expect(await mounted.mount.update(successors[1]!.bytes)).toMatchObject({
          ok: true,
          resets: [],
        });
        expect(host.querySelector("h1")!.getAttribute("title")).toBe("new");
        // Panel's four counters and Other's three keep what the user clicked.
        expect(counts()).toEqual([1, 2, 3, 4, 5, 6, 7]);
        expect(failures).toEqual([]);
      } finally {
        mounted.mount.dispose();
        host.remove();
      }
    } finally {
      await service.close();
    }
  }, 60_000);
});
