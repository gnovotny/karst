import { describe, expect, test, vi } from "vitest";
import { authoredSiteRoster } from "@karst/atlas";
import {
  acceptedSourceAuthorImportableMembership,
  normalizeProjectSourcesForDerive,
} from "@karst/authoring/program-admission";
import type {
  SourceTargetBasisV1,
  SourceTargetCatalogInstanceResultV1,
  TargetSourceFileV1,
} from "@karst/authoring-surface/source-target-contract";
import { SOURCE_EDIT_ADAPTER_V2 } from "@karst/authoring-surface/source-format-adapters";
import {
  createSourceTargetAuthoringCoordinatorV1,
  createMemorySourceTargetAuthoringBackingV1,
  summarizeSourceTargetModulesV1,
  type SourceTargetAdapterV1,
} from "../src/source-target-authoring.js";
import type { ApplicationProjectionCatalogV1 } from "../src/application-projection-inputs.js";
import { targetSourceFactsV1 } from "@karst/authoring-surface/source-candidates";
import { deriveAuthenticatedAuthoredSiteRows } from "../../authoring/src/authored-site-occurrences.js";
import {
  fillTemplate,
  normalizeProjectModulesSync,
  catalogRecordsOfModulesV1,
  placeFilledTemplate,
  prepareTemplate,
  templatePlacementSiteV1,
  type NormFile,
  type TemplateFillValue,
} from "@karst/nf-transform";
import { applyNfOperationsV1 } from "@karst/nf-transform/nf-operations";
import { createCatalogInstancesV1, markCatalogInstanceFillV1 } from "../src/catalog-instance.js";
import { catalogTemplateVersionV1 } from "../src/library-templates.js";
import { FIXTURE_CATALOG_RECORDS, registerFixtureRecord } from "./catalog-record-fixture.js";
import { fixtureSnapshotV1 } from "./helpers/source-target-snapshot.js";

const target = { kind: "project" } as const;
const initial = [
  { path: "src/App.tsx", source: "export const value = 1;\n" },
  { path: "src/Keep.ts", source: "export const keep = true;\n" },
];
const invocation = (index: number) => `ati1_b3:${index.toString(16).padStart(32, "0")}` as const;
function harness(
  plan: SourceTargetCatalogInstanceResultV1 = {
    kind: "planned",
    basis: "instance-basis",
    files: [{ path: "src/App.tsx", source: "export const value = 2;\n" }],
  },
) {
  let files: readonly TargetSourceFileV1[] = initial;
  let preparedFiles = files;
  let seq = 0;
  const basis = (): SourceTargetBasisV1 => ({
    kind: "project",
    snapshot: {
      revision: 3,
      accepted: {
        acceptedRevisionId: `apr2_b3:${"a".repeat(32)}`,
        acceptedRecordId: `aprr3_b3:${"b".repeat(32)}`,
      },
      head: {
        sessionId: "instances",
        walEpoch: "epoch",
        seq,
        projectId: `npr2_b3:${"c".repeat(32)}`,
      },
      derivationContextId: `dc1_b3:${"d".repeat(32)}`,
    },
  });
  const prepare = vi.fn<SourceTargetAdapterV1["prepare"]>(async (candidate) => {
    preparedFiles = candidate.files;
    return { kind: "prepared", plan: { source: true } };
  });
  const save = vi.fn<SourceTargetAdapterV1["save"]>(async () => {
    files = preparedFiles;
    seq += 1;
    return { kind: "saved", basis: basis() };
  });
  const instances = vi.fn<NonNullable<SourceTargetAdapterV1["instances"]>>(async (query) =>
    query.kind === "list" ? { kind: "listed", instances: [] } : plan,
  );
  const prepareInstanceUpdate = vi.fn<NonNullable<SourceTargetAdapterV1["prepareInstanceUpdate"]>>(
    async () => (plan.kind === "refused" ? plan : { kind: "prepared", plan: { update: true } }),
  );
  const adapter: SourceTargetAdapterV1 = {
    snapshot: async () =>
      fixtureSnapshotV1(files, { target, basis: basis(), catalogRecords: FIXTURE_CATALOG_RECORDS }),
    allowsWrite: (path) => path.startsWith("src/"),
    prepare,
    save,
    instances,
    prepareInstanceUpdate,
    lookupInvocation: async () => ({ kind: "absent" }),
    savesSince: async () => null,
    heads: async () => null,
    ended: async () => null,
  };
  const coordinator = createSourceTargetAuthoringCoordinatorV1({
    target,
    adapter,
    backing: createMemorySourceTargetAuthoringBackingV1(),
  });
  return { coordinator, prepare, save, instances, prepareInstanceUpdate, seq: () => seq };
}

test("instance source plans keep other modules and use ordinary admission once per invocation", async () => {
  const h = harness();
  const request = {
    invocationId: invocation(1),
    attachmentKey: "conversation",
    operation: "catalog-instance-update",
    instanceId: "i:fixture",
    catalogChanges: { repair: { kind: "rebind", item: "project:src/New.tsx#Card" } },
  } as const;
  const result = await h.coordinator.mutate(request);
  expect(result).toMatchObject({ status: "saved", instance: "i:fixture" });
  expect(h.instances.mock.calls[0]?.[0]).toEqual({
    kind: "update",
    id: "i:fixture",
    repair: request.catalogChanges.repair,
  });
  expect(h.prepareInstanceUpdate).not.toHaveBeenCalled();
  expect(h.prepare.mock.calls[0]?.[0].files).toEqual([
    { path: "src/App.tsx", source: "export const value = 2;\n" },
    initial[1],
  ]);
  expect(await h.coordinator.mutate(request)).toEqual(result);
  expect(h.prepare).toHaveBeenCalledTimes(1);
  expect(h.save).toHaveBeenCalledTimes(1);
  await expect(h.coordinator.mutate({ ...request, instanceId: "i:other" })).rejects.toThrow(
    /retry changed/u,
  );
});

test("a draft-only instance mutation waits for accept_draft", async () => {
  const h = harness();
  const changed = await h.coordinator.mutate({
    invocationId: invocation(2),
    attachmentKey: "conversation",
    operation: "catalog-instance-detach",
    instanceId: "i:fixture",
    draftOnly: true,
  });
  expect(changed).toMatchObject({ status: "drafted", instance: "i:fixture" });
  expect(h.prepare).not.toHaveBeenCalled();
  expect(h.save).not.toHaveBeenCalled();
  expect((await h.coordinator.observe("conversation")).files[0]?.source).toContain("value = 2");
  expect(
    (
      await h.coordinator.mutate({
        invocationId: invocation(3),
        attachmentKey: "conversation",
        operation: "accept-draft",
      })
    ).status,
  ).toBe("saved");
  expect(h.save).toHaveBeenCalledTimes(1);
});

test("an instance plan outside its source owner refuses without changing the draft", async () => {
  const h = harness({
    kind: "planned",
    basis: "instance-basis",
    files: [{ path: "karst-programs/other/Main.tsx", source: "export const value = 2;" }],
  });
  const changed = await h.coordinator.mutate({
    invocationId: invocation(4),
    attachmentKey: "conversation",
    operation: "catalog-instance-detach",
    instanceId: "i:fixture",
  });
  expect(changed).toMatchObject({
    status: "refused",
    diagnostics: [{ code: "KST_PROGRAM_SOURCE_INVALID" }],
  });
  expect((await h.coordinator.observe("conversation")).files).toEqual(initial);
  expect(h.prepare).not.toHaveBeenCalled();
  expect(h.save).not.toHaveBeenCalled();
});

test("a refused catalog plan saves nothing: the accepted head and the working draft stay where they were", async () => {
  const diagnostics = [
    {
      code: "KST_ASSEMBLY_RECORD_MISSING",
      fault: "user",
      message: "No module holds the assembly record",
      repair: { id: "replace-assembly-record", params: { id: "a:fixture" } },
    },
  ] as const;
  const requests = [
    {
      operation: "catalog-assembly-update",
      assemblyId: "a:fixture",
      catalogChanges: { params: { title: "Projects" } },
    },
    {
      operation: "catalog-instance-update",
      instanceId: "i:fixture",
      catalogChanges: { fills: { title: { kind: "literal", value: "Own" } }, override: true },
    },
    { operation: "catalog-assembly-detach", assemblyId: "a:fixture", assemblyPart: "main" },
    { operation: "catalog-instance-detach", instanceId: "i:fixture" },
  ] as const;
  for (const [index, request] of requests.entries()) {
    const h = harness({ kind: "refused", diagnostics });
    const before = await h.coordinator.observe("conversation");
    const refused = await h.coordinator.mutate({
      invocationId: invocation(30 + index),
      attachmentKey: "conversation",
      ...request,
    });
    expect(refused, request.operation).toMatchObject({
      status: "refused",
      diagnostics,
      draft: { dirty: false },
    });
    // A refusal changed no object.
    expect([refused.instance, refused.assembly], request.operation).toEqual([undefined, undefined]);
    expect(
      h.prepareInstanceUpdate.mock.calls.length + h.instances.mock.calls.length,
      request.operation,
    ).toBe(1);
    expect(await h.coordinator.observe("conversation"), request.operation).toEqual(before);
    expect(h.seq()).toBe(0);
    expect(h.prepare).not.toHaveBeenCalled();
    expect(h.save).not.toHaveBeenCalled();
  }
});

test("an assembly detach is its own operation: the record-only module leaves the saved source, and a part's release names the part", async () => {
  const h = harness({
    kind: "planned",
    basis: "instance-basis",
    files: [{ path: "src/App.tsx", source: "export const value = 2;\n" }],
    removed: ["src/Keep.ts"],
  });
  const request = {
    invocationId: invocation(20),
    attachmentKey: "conversation",
    operation: "catalog-assembly-detach",
    assemblyId: "a:fixture",
  } as const;
  const result = await h.coordinator.mutate(request);
  expect(result).toMatchObject({ status: "saved", assembly: { id: "a:fixture" } });
  expect(result.instance).toBeUndefined();
  expect(h.instances.mock.calls[0]?.[0]).toEqual({ kind: "assembly-detach", id: "a:fixture" });
  expect(h.prepare.mock.calls[0]?.[0].files).toEqual([
    { path: "src/App.tsx", source: "export const value = 2;\n" },
  ]);
  // The same invocation answers from its record; a changed request under it is refused.
  expect(await h.coordinator.mutate(request)).toEqual(result);
  expect(h.save).toHaveBeenCalledTimes(1);
  await expect(h.coordinator.mutate({ ...request, assemblyPart: "main" })).rejects.toThrow(
    /retry changed/u,
  );
  const part = harness();
  expect(
    await part.coordinator.mutate({
      invocationId: invocation(21),
      attachmentKey: "conversation",
      operation: "catalog-assembly-detach",
      assemblyId: "a:fixture",
      assemblyPart: "main",
    }),
  ).toMatchObject({ status: "saved", assembly: { id: "a:fixture", part: "main" } });
  expect(part.instances.mock.calls[0]?.[0]).toEqual({
    kind: "assembly-detach",
    id: "a:fixture",
    part: "main",
  });
  expect(part.prepare.mock.calls[0]?.[0].files).toEqual([
    { path: "src/App.tsx", source: "export const value = 2;\n" },
    initial[1],
  ]);
  // A removal outside the source owner refuses and changes nothing.
  const outside = harness({
    kind: "planned",
    basis: "instance-basis",
    files: [],
    removed: ["karst-programs/other/Main.assembly.ts"],
  });
  expect(
    await outside.coordinator.mutate({
      invocationId: invocation(22),
      attachmentKey: "conversation",
      operation: "catalog-assembly-detach",
      assemblyId: "a:fixture",
    }),
  ).toMatchObject({ status: "refused", diagnostics: [{ code: "KST_PROGRAM_SOURCE_INVALID" }] });
  expect((await outside.coordinator.observe("conversation")).files).toEqual(initial);
  // An instance id is not an assembly's.
  await expect(
    harness().coordinator.mutate({
      invocationId: invocation(23),
      attachmentKey: "conversation",
      operation: "catalog-assembly-detach",
      assemblyId: "i:fixture",
    }),
  ).rejects.toThrow("An assembly detach needs an assembly id");
});

describe("removal", () => {
  const removal = {
    instances: ["i:fixture"],
    declarations: [{ instance: "i:fixture", path: "src/Keep.ts", name: "keep" }],
    routes: [],
    collections: [],
    kept: [{ path: "src/App.tsx", reason: "code" as const }],
    deadLinks: [],
  };
  const planned = {
    kind: "planned" as const,
    basis: "instance-basis",
    files: [{ path: "src/App.tsx", source: "export const value = 2;\n" }],
    removed: ["src/Keep.ts"],
    removal,
  };

  test("a removal joins the draft and saves once through ordinary admission; the result names the object and reports the removal", async () => {
    const h = harness(planned);
    const request = {
      invocationId: invocation(40),
      attachmentKey: "conversation",
      operation: "catalog-instance-remove",
      instanceId: "i:fixture",
    } as const;
    const result = await h.coordinator.mutate(request);
    expect(result).toMatchObject({ status: "saved", instance: "i:fixture", removal });
    expect(result.assembly).toBeUndefined();
    // Files that hold no edges give planning none.
    expect(h.instances.mock.calls[0]?.[0]).toEqual({ kind: "remove", id: "i:fixture", edges: [] });
    expect(h.prepare.mock.calls[0]?.[0].files).toEqual([
      { path: "src/App.tsx", source: "export const value = 2;\n" },
    ]);
    expect(await h.coordinator.mutate(request)).toEqual(result);
    expect([h.prepare.mock.calls.length, h.save.mock.calls.length, h.seq()]).toEqual([1, 1, 1]);
    await expect(h.coordinator.mutate({ ...request, collections: "remove" })).rejects.toThrow(
      /retry changed/u,
    );
    // An assembly's removal names the assembly, and carries collections to planning.
    const assembly = harness({
      ...planned,
      removal: {
        ...removal,
        assembly: {
          id: "a:fixture",
          removed: ["main"],
          kept: [{ part: "collection", state: "collection" }],
        },
      },
    });
    const removed = await assembly.coordinator.mutate({
      invocationId: invocation(41),
      attachmentKey: "conversation",
      operation: "catalog-assembly-remove",
      assemblyId: "a:fixture",
      collections: "remove",
    });
    expect(removed).toMatchObject({
      status: "saved",
      assembly: { id: "a:fixture" },
      removal: { assembly: { id: "a:fixture", removed: ["main"] } },
    });
    expect(removed.instance).toBeUndefined();
    expect(assembly.instances.mock.calls[0]?.[0]).toEqual({
      kind: "assembly-remove",
      id: "a:fixture",
      collections: "remove",
      edges: [],
    });
    await expect(
      harness(planned).coordinator.mutate({
        invocationId: invocation(42),
        attachmentKey: "conversation",
        operation: "catalog-assembly-remove",
        assemblyId: "i:fixture",
      }),
    ).rejects.toThrow("An assembly removal needs an assembly id");
  });

  test("a removal held for approval names its object and keeps its removal report", async () => {
    const h = harness(planned);
    const confirmation = {
      assessmentId: `aa2_b3:${"e".repeat(32)}` as const,
      reasons: ["removes-authored-objects"] as [string],
      operationId: "adapter",
    };
    h.save.mockResolvedValueOnce({ kind: "confirmation-required", confirmation });
    const held = await h.coordinator.mutate({
      invocationId: invocation(47),
      attachmentKey: "conversation",
      operation: "catalog-instance-remove",
      instanceId: "i:fixture",
    });
    expect(held).toMatchObject({
      status: "confirmation-required",
      draft: { dirty: true },
      instance: "i:fixture",
      removal,
      confirmation: { reasons: ["removes-authored-objects"] },
    });
  });

  test("a stale basis refuses before planning, and nothing is saved", async () => {
    const h = harness(planned);
    const observed = await h.coordinator.observe("conversation");
    const stale =
      observed.basis.kind === "project"
        ? {
            ...observed.basis,
            snapshot: {
              ...observed.basis.snapshot,
              head: { ...observed.basis.snapshot.head, seq: 7 },
            },
          }
        : observed.basis;
    expect(
      await h.coordinator.mutate({
        invocationId: invocation(43),
        attachmentKey: "conversation",
        operation: "catalog-instance-remove",
        instanceId: "i:fixture",
        basis: stale,
      }),
    ).toMatchObject({ status: "refused", diagnostics: [{ code: "KST_SOURCE_TARGET_STALE" }] });
    expect([
      h.instances.mock.calls.length,
      h.prepare.mock.calls.length,
      h.save.mock.calls.length,
    ]).toEqual([0, 0, 0]);
  });

  test("on a dirty draft a removal plans against the draft and saves the draft's other edits with it; a draft-only turn drafts it", async () => {
    const h = harness(planned);
    expect(
      (
        await h.coordinator.mutate({
          invocationId: invocation(44),
          attachmentKey: "conversation",
          adapter: SOURCE_EDIT_ADAPTER_V2,
          request: {
            files: [{ kind: "write", path: "src/Other.ts", source: "export const other = 1;\n" }],
          },
          draftOnly: true,
        })
      ).status,
    ).toBe("drafted");
    const result = await h.coordinator.mutate({
      invocationId: invocation(45),
      attachmentKey: "conversation",
      operation: "catalog-instance-remove",
      instanceId: "i:fixture",
    });
    expect(result).toMatchObject({
      status: "saved",
      instance: "i:fixture",
      removal,
      draft: { dirty: false },
    });
    expect(h.instances.mock.calls[0]?.[2]).toEqual([
      ...initial,
      { path: "src/Other.ts", source: "export const other = 1;\n" },
    ]);
    expect(h.prepare.mock.calls[0]?.[0].files).toEqual([
      { path: "src/App.tsx", source: "export const value = 2;\n" },
      { path: "src/Other.ts", source: "export const other = 1;\n" },
    ]);
    expect(h.save).toHaveBeenCalledTimes(1);
    const drafting = harness(planned);
    expect(
      await drafting.coordinator.mutate({
        invocationId: invocation(46),
        attachmentKey: "conversation",
        operation: "catalog-instance-remove",
        instanceId: "i:fixture",
        draftOnly: true,
      }),
    ).toMatchObject({ status: "drafted", instance: "i:fixture", removal });
    expect(drafting.prepare).not.toHaveBeenCalled();
    expect(
      (await drafting.coordinator.observe("conversation")).files.map((file) => file.path),
    ).toEqual(["src/App.tsx"]);
  });

  test("on a project target planning reads the application projection's edges at the basis; a refused projection refuses the removal", async () => {
    const reader = {
      path: "src/tasks.ts",
      source:
        'import { find } from "karst/db";\nimport { query } from "@solidjs/router";\n' +
        'export const loadTasks = query(async () => { "use server"; return find({ collection: "tasks" }); }, "tasks");\n',
    };
    const instances = vi.fn<NonNullable<SourceTargetAdapterV1["instances"]>>(async () => ({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_REMOVED_MEMBER_STILL_REFERENCED",
          fault: "user",
          message: "cannot remove collections that are still used",
          repair: { id: "remove-instance-reference", params: { id: "i:list", references: [] } },
        },
      ],
    }));
    // No catalog rows: the hand-made ones name no declaration of these files.
    const h = await projection({ catalog: false, files: [reader], instances });
    const remove = (index: number) =>
      h.coordinator.mutate({
        invocationId: invocation(index),
        attachmentKey: "conversation",
        operation: "catalog-instance-remove",
        instanceId: "i:list",
        collections: "remove",
      });
    expect(await remove(50)).toMatchObject({
      status: "refused",
      diagnostics: [{ code: "KST_REMOVED_MEMBER_STILL_REFERENCED" }],
    });
    const query = instances.mock.calls[0]![0];
    expect(query).toMatchObject({ kind: "remove", id: "i:list", collections: "remove" });
    expect(query.kind === "remove" && query.edges).toContainEqual({
      kind: "reads",
      from: "decl:tasks#loadTasks",
      to: "collection:tasks",
    });
  });

  test("on a dirty draft only edges from code the draft still holds count: a drafted reader removal lets its collection go", async () => {
    // A reader instance whose server function reads the `notes` collection of a collection instance, both filled for real.
    const normalize = (files: readonly TargetSourceFileV1[]) =>
      normalizeProjectModulesSync(files, {
        catalogRecords: FIXTURE_CATALOG_RECORDS,
        admitsVehicleSpecifier: () => true,
      }).files;
    const templates = [
      {
        path: "src/store-template.ts",
        source:
          'import { collection } from "karst/db";\nimport { hole } from "karst/templates";\n' +
          'export const Store = collection(hole<string>("name"), { title: { type: "text", required: true } });\n',
      },
      {
        path: "src/reader-template.ts",
        source:
          'import { find } from "karst/db";\n' +
          'export async function loadNotes(): Promise<string> { "use server"; return JSON.stringify(await find({ collection: "notes" })); }\n',
      },
    ];
    const tables = new Map<
      string,
      Extract<ReturnType<typeof prepareTemplate>, { ok: true }>["table"]
    >();
    const fill = (
      sources: readonly TargetSourceFileV1[],
      path: string,
      name: string,
      id: string,
      fills: Readonly<Record<string, TemplateFillValue>>,
      placement: Parameters<typeof placeFilledTemplate>[1],
    ): TargetSourceFileV1[] => {
      const files = normalize(sources);
      const prepared = prepareTemplate(
        files.find((file) => file.path === path)!,
        name,
      );
      if (!prepared.ok) throw new Error(JSON.stringify(prepared));
      tables.set(`project:${path}#${name}`, prepared.table);
      const filled = fillTemplate(prepared.table, fills, {
        program: null,
        instanceKey: id.slice(2),
        name: `${name}Instance`,
        modules: files,
        ...(placement.kind === "jsx" ? { site: templatePlacementSiteV1(files, placement) } : {}),
      });
      if (filled.kind !== "filled") throw new Error(JSON.stringify(filled));
      const marked = markCatalogInstanceFillV1(filled, {
        id,
        table: prepared.table,
        files,
        path: placement.path,
        itemOf: () => `project:${path}#${name}`,
      });
      const outcome = applyNfOperationsV1({
        catalogRecords: FIXTURE_CATALOG_RECORDS,
        files,
        operations: placeFilledTemplate(marked, placement),
      });
      if (outcome.kind !== "applied") throw new Error(JSON.stringify(outcome));
      for (const record of catalogRecordsOfModulesV1(
        outcome.changed.map((row) => row.file.nf),
      ).values())
        registerFixtureRecord(record);
      return [
        ...sources.map((file) => ({
          ...file,
          source: outcome.changed.find((row) => row.path === file.path)?.text ?? file.source,
        })),
        ...outcome.changed
          .filter((row) => !sources.some((file) => file.path === row.path))
          .map((row) => ({ path: row.path, source: row.text })),
      ];
    };
    const stored = fill(
      templates,
      "src/store-template.ts",
      "Store",
      "i:store",
      { name: { kind: "literal", value: "notes" } },
      { kind: "module", path: "src/store.ts" },
    );
    // The template modules are left out of the project: only the instances' code reads the collection.
    const accepted = fill(
      stored,
      "src/reader-template.ts",
      "loadNotes",
      "i:reader",
      {},
      { kind: "module", path: "src/reader.ts" },
    ).filter((file) => !file.path.endsWith("-template.ts"));
    const resolveItem = (item: string) => {
      const table = tables.get(item);
      return table === undefined ? undefined : { table, version: catalogTemplateVersionV1(table) };
    };
    // The real planner over the planning files: the draft when dirty, else the snapshot's.
    const instances: NonNullable<SourceTargetAdapterV1["instances"]> = async (
      query,
      snapshot,
      draft,
    ) => {
      if (query.kind !== "remove") throw new Error(`unexpected ${query.kind}`);
      const core = createCatalogInstancesV1({
        program: null,
        files: normalize(draft ?? snapshot.files) as readonly NormFile[],
        resolveItem,
      });
      const {
        operations: _operations,
        verification: _verification,
        ...plan
      } = core.remove(query.id, {
        ...(query.collections === undefined ? {} : { collections: query.collections }),
        edges: query.edges,
      }) as Extract<ReturnType<typeof core.remove>, { kind: "planned" }>;
      return plan as SourceTargetCatalogInstanceResultV1;
    };
    const reader = { operation: "catalog-instance-remove", instanceId: "i:reader" } as const;
    const store = {
      operation: "catalog-instance-remove",
      instanceId: "i:store",
      collections: "remove",
    } as const;
    // At the accepted head the reader reads the collection, so the collection stays.
    const clean = await projection({ catalog: false, files: accepted, instances });
    expect(
      await clean.coordinator.mutate({
        invocationId: invocation(52),
        attachmentKey: "conversation",
        ...store,
        draftOnly: true,
      }),
    ).toMatchObject({
      status: "refused",
      diagnostics: [
        {
          code: "KST_REMOVED_MEMBER_STILL_REFERENCED",
          repair: {
            params: {
              id: "i:store",
              references: ["decl:reader#loadNotesInstance -> collection:notes"],
            },
          },
        },
      ],
    });
    // A draft-only turn removes the reader, then the collection: the accepted head's edge from the reader no longer counts.
    const h = await projection({ catalog: false, files: accepted, instances });
    expect(
      await h.coordinator.mutate({
        invocationId: invocation(53),
        attachmentKey: "conversation",
        ...reader,
        draftOnly: true,
      }),
    ).toMatchObject({
      status: "drafted",
      instance: "i:reader",
      removal: { instances: ["i:reader"] },
    });
    expect(
      await h.coordinator.mutate({
        invocationId: invocation(54),
        attachmentKey: "conversation",
        ...store,
        draftOnly: true,
      }),
    ).toMatchObject({
      status: "drafted",
      instance: "i:store",
      removal: { instances: ["i:store"], collections: ["notes"], references: "advisory" },
    });
    const drafted = (await h.coordinator.observe("conversation")).files;
    expect(
      drafted.filter((file) => file.path === "src/store.ts" || file.path === "src/reader.ts"),
    ).toEqual([]);
  });
});

test("a routed create carries revision metadata into the draft it joins, a routed repair to its save, and a program refuses it", async () => {
  const metadata = { title: "Build cute recipe app", description: "Recipes" };
  const create = {
    kind: "instance.create",
    template: { library: "RecordList" },
    fills: {},
    placement: { kind: "new-module", path: "src/List.tsx" },
  } as const;
  /** A routed `application_write`: the one-entry write the coordinator continues as a catalog operation. */
  const write = (
    index: number,
    attachmentKey: string,
    operation: object,
    extra: Record<string, unknown> = {},
  ) => ({
    invocationId: invocation(index),
    attachmentKey,
    operation: "application-write" as const,
    routable: true as const,
    applicationWrite: { operations: [operation] } as never,
    ...extra,
  });
  const created = [...initial, { path: "src/List.tsx", source: "export const list = 1;\n" }];
  // One harness per case: the adapter gains the catalog hooks.
  const make = (kind: "project" | "program") => {
    const prepare = vi.fn<SourceTargetAdapterV1["prepare"]>(async () => ({
      kind: "prepared",
      plan: { source: true },
    }));
    const save = vi.fn<SourceTargetAdapterV1["save"]>(async () => ({
      kind: "saved",
      basis: basisOf(1),
    }));
    const prepareTemplateFills = vi.fn<NonNullable<SourceTargetAdapterV1["prepareTemplateFills"]>>(
      async (_fills, _snapshot, options) =>
        options.draft === undefined
          ? {
              kind: "prepared",
              plan: { fill: true },
              templates: [{ instance: "i:list", name: "List", covered: true, declared: [] }],
              modules: [],
            }
          : {
              kind: "drafted",
              files: created,
              templates: [{ instance: "i:list", name: "List", covered: true, declared: [] }],
              modules: [
                {
                  path: "src/App.tsx",
                  change: "spliced",
                  lineCount: 1,
                  changedLines: [[1, 1]],
                  diff: '@@\n+import { List } from "./List";',
                },
                {
                  path: "src/Keep.ts",
                  change: "reprinted",
                  reason: "guard:comment",
                  lineCount: 1,
                  utf8Bytes: 2,
                  text: "x\n",
                  shownLines: 1,
                  continues: false,
                },
                {
                  path: "src/List.tsx",
                  change: "created",
                  lineCount: 1,
                  utf8Bytes: 2,
                  text: "y\n",
                  shownLines: 1,
                  continues: false,
                },
              ],
            },
    );
    const prepareInstanceUpdate = vi.fn<
      NonNullable<SourceTargetAdapterV1["prepareInstanceUpdate"]>
    >(async () => ({ kind: "prepared", plan: { update: true } }));
    const owner =
      kind === "project" ? target : { kind: "program" as const, programId: "recipes" as never };
    let seq = 0;
    function basisOf(next: number) {
      seq = next;
      return currentBasis();
    }
    function currentBasis(): SourceTargetBasisV1 {
      return kind === "project"
        ? {
            kind: "project",
            snapshot: {
              revision: 3,
              accepted: {
                acceptedRevisionId: `apr2_b3:${"a".repeat(32)}`,
                acceptedRecordId: `aprr3_b3:${"b".repeat(32)}`,
              },
              head: {
                sessionId: "instances",
                walEpoch: "epoch",
                seq,
                projectId: `npr2_b3:${"c".repeat(32)}`,
              },
              derivationContextId: `dc1_b3:${"d".repeat(32)}`,
            },
          }
        : {
            kind: "program",
            intent: "update",
            head: `mpr1_b3:${seq.toString(16).padStart(32, "0")}`,
          };
    }
    const adapter: SourceTargetAdapterV1 = {
      snapshot: async () => fixtureSnapshotV1(initial, { target: owner, basis: currentBasis() }),
      allowsWrite: () => true,
      prepare,
      save,
      // A project save records its metadata, the default milestone (none) captured.
      ...(kind === "project"
        ? { captureMetadata: async (given) => ({ ...given, milestoneId: null }) }
        : {}),
      prepareTemplateFills,
      prepareInstanceUpdate,
      lookupInvocation: async () => ({ kind: "absent" }),
      savesSince: async () => null,
      heads: async () => null,
      ended: async () => null,
    };
    const observed: string[] = [];
    const coordinator = createSourceTargetAuthoringCoordinatorV1({
      target: owner,
      adapter,
      backing: createMemorySourceTargetAuthoringBackingV1(),
      observeModules: (rows) => {
        observed.push(summarizeSourceTargetModulesV1(rows));
      },
    });
    return { coordinator, prepare, save, prepareTemplateFills, prepareInstanceUpdate, observed };
  };
  /** The revision metadata the `index`th save recorded, which no plan carries. */
  const savedMetadata = (h: ReturnType<typeof make>, index: number) =>
    h.save.mock.calls[index]![1]?.metadata;
  const project = make("project");
  // A create that joins the draft adds the metadata to it; accept_draft saves it.
  expect(
    (await project.coordinator.mutate(write(12, "other", create, { metadata, draftOnly: true })))
      .status,
  ).toBe("drafted");
  expect(project.prepareTemplateFills.mock.calls[0]![2]).toEqual({
    tool: "application_write",
    draft: initial,
  });
  expect(project.observed).toEqual(["1 spliced, 1 reprinted (guard:comment), 1 created"]);
  expect(
    (
      await project.coordinator.mutate({
        invocationId: invocation(13),
        attachmentKey: "other",
        operation: "accept-draft",
      })
    ).status,
  ).toBe("saved");
  expect(project.prepare.mock.calls[0]![0]).toMatchObject({ files: created });
  expect(savedMetadata(project, 0)).toEqual({ ...metadata, milestoneId: null });
  // A create over a draft that already holds pending metadata overwrites the fields it gives and keeps the rest, as source_edit does.
  expect(
    (
      await project.coordinator.mutate({
        invocationId: invocation(15),
        attachmentKey: "third",
        adapter: SOURCE_EDIT_ADAPTER_V2,
        request: {
          files: [{ kind: "write", path: "src/Keep.ts", source: "export const keep = false;\n" }],
          metadata: { title: "First", description: "Kept" },
        },
        draftOnly: true,
      })
    ).status,
  ).toBe("drafted");
  expect(
    (
      await project.coordinator.mutate(
        write(16, "third", create, { metadata: { title: "Second" }, draftOnly: true }),
      )
    ).status,
  ).toBe("drafted");
  expect(
    (
      await project.coordinator.mutate({
        invocationId: invocation(17),
        attachmentKey: "third",
        operation: "accept-draft",
      })
    ).status,
  ).toBe("saved");
  expect(savedMetadata(project, 1)).toEqual({
    title: "Second",
    description: "Kept",
    milestoneId: null,
  });
  // A repair on a clean draft saves directly, with the metadata.
  await project.coordinator.mutate(
    write(
      11,
      "conversation",
      {
        kind: "assembly.update",
        id: "a:crud",
        changes: { repair: { kind: "upgrade", versions: "current" } },
      },
      { metadata: { title: "Upgrade" } },
    ),
  );
  expect(project.prepareInstanceUpdate.mock.calls[0]![0]).toEqual({
    kind: "assembly-update",
    id: "a:crud",
    repair: { kind: "upgrade", versions: "current" },
  });
  expect(savedMetadata(project, 2)).toEqual({ title: "Upgrade", milestoneId: null });
  // A program target has no revision metadata, for a create or an update; the refusal names application_write.
  const program = make("program");
  for (const [index, operation] of [
    [14, create],
    [19, { kind: "assembly.create", blueprint: "MasterDetail", params: {} }],
    [18, { kind: "assembly.update", id: "a:crud", changes: { params: { withRemove: false } } }],
  ] as const)
    expect(
      await program.coordinator.mutate(write(index, "conversation", operation, { metadata })),
      operation.kind,
    ).toMatchObject({
      status: "refused",
      diagnostics: [
        {
          code: "KST_SOURCE_REQUEST_INVALID",
          repair: {
            id: "fix-source-request",
            params: { component: "application_write", field: "metadata" },
          },
        },
      ],
    });
  expect(program.prepareTemplateFills).not.toHaveBeenCalled();
  expect(program.prepareInstanceUpdate).not.toHaveBeenCalled();
});

/** The application projection's inputs, over hand-made catalog rows. */
async function projection(
  options: {
    readonly catalog?: boolean;
    readonly files?: readonly TargetSourceFileV1[];
    readonly instances?: SourceTargetAdapterV1["instances"];
  } = {},
) {
  const files = [
    {
      path: "src/schema.ts",
      source:
        'import { collection } from "karst/db";\nexport const Tasks = collection("tasks", { title: { type: "text", required: true } });\n',
    },
    ...(options.files ?? []),
  ];
  const norm = await normalizeProjectSourcesForDerive(files, {
    catalogRecords: FIXTURE_CATALOG_RECORDS,
    authorImportableMembership: acceptedSourceAuthorImportableMembership(),
  });
  let seq = 0;
  const basis = (): SourceTargetBasisV1 => ({
    kind: "project",
    snapshot: {
      revision: 3,
      accepted: {
        acceptedRevisionId: `apr2_b3:${"a".repeat(32)}`,
        acceptedRecordId: `aprr3_b3:${"b".repeat(32)}`,
      },
      head: {
        sessionId: "projection",
        walEpoch: "epoch",
        seq,
        projectId: `npr2_b3:${"c".repeat(32)}`,
      },
      derivationContextId: `dc1_b3:${"d".repeat(32)}`,
    },
  });
  const roster = authoredSiteRoster({
    revision: 1,
    head: {
      sessionId: "projection",
      walEpoch: "epoch",
      seq: 0,
      projectId: `npr2_b3:${"c".repeat(32)}`,
    },
    rows: deriveAuthenticatedAuthoredSiteRows(norm),
  });
  const catalog = {
    owned: [{ instance: "i:list", path: "src/schema.ts", name: "Tasks", index: 1 }],
    instances: [
      {
        id: "i:list",
        item: "library:list-page@1",
        path: "src/schema.ts",
        name: "Tasks",
        status: { integrity: "clean", item: "resolved", upgrade: "none" },
      },
    ],
    assemblies: [],
  } as unknown as ApplicationProjectionCatalogV1;
  const snapshot = vi.fn<SourceTargetAdapterV1["snapshot"]>(async () => ({
    entryModule: target.kind === "project" ? "src/app.tsx" : null,
    target,
    basis: basis(),
    files,
    context: files,
    roster,
    comments: [],
    norm,
  }));
  const applicationCatalog = vi.fn<NonNullable<SourceTargetAdapterV1["applicationCatalog"]>>(
    async () => ({ kind: "available", catalog }),
  );
  const save = vi.fn<SourceTargetAdapterV1["save"]>(async () => {
    throw new Error("save outcome lost");
  });
  const adapter: SourceTargetAdapterV1 = {
    snapshot,
    allowsWrite: (path) => path.startsWith("src/"),
    prepare: async () => ({ kind: "prepared", plan: { source: true } }),
    save,
    lookupInvocation: async () => ({ kind: "absent" }),
    savesSince: async () => null,
    heads: async () => null,
    ended: async () => null,
    ...(options.catalog === false ? {} : { applicationCatalog }),
    ...(options.instances === undefined ? {} : { instances: options.instances }),
  };
  const memory = createMemorySourceTargetAuthoringBackingV1();
  const backing = {
    read: () => memory.read(),
    replace: vi.fn((value: Parameters<typeof memory.replace>[0]) => memory.replace(value)),
    hold: (value: Parameters<typeof memory.hold>[0]) => memory.hold(value),
  };
  const coordinator = createSourceTargetAuthoringCoordinatorV1({ target, adapter, backing });
  const draftSeqs = async () =>
    Object.values((await memory.read())?.drafts ?? {}).map((draft) =>
      draft.basis.kind === "project" ? draft.basis.snapshot.head.seq : null,
    );
  return {
    coordinator,
    snapshot,
    applicationCatalog,
    catalog,
    backing,
    draftSeqs,
    advance: () => {
      seq += 1;
    },
    basis,
  };
}

describe("application projection inputs", () => {
  test("one turn observes once and reads the NF, its collections and one catalog session at that basis", async () => {
    const h = await projection();
    const read = await h.coordinator.applicationProjectionInputs({ attachmentKey: "conversation" });
    if (read.kind !== "inputs") throw new Error(`expected inputs, got ${read.kind}`);
    expect(h.snapshot).toHaveBeenCalledTimes(1);
    expect(h.applicationCatalog.mock.calls).toEqual([[read.inputs.snapshot]]);
    expect(read.inputs.snapshot.basis).toEqual(h.basis());
    expect(read.inputs.draft).toEqual({ generation: 0, dirty: false, invalidated: false });
    expect(read.inputs.catalog).toBe(h.catalog);
    expect(read.inputs.collections).toMatchObject([
      {
        name: "tasks",
        declaration: { path: "src/schema.ts", index: 1, name: "Tasks" },
        view: { key: "tasks", fields: { title: { kind: "text", required: true } } },
      },
    ]);
    // The snapshot builds its source facts with no draft beside it.
    expect(targetSourceFactsV1(read.inputs.snapshot)).toBeDefined();
  });

  test("without catalog templates (lite) the collections still come from the NF", async () => {
    const h = await projection({ catalog: false });
    const read = await h.coordinator.applicationProjectionInputs("accepted");
    if (read.kind !== "inputs") throw new Error(`expected inputs, got ${read.kind}`);
    expect(read.inputs.catalog).toBeUndefined();
    expect(read.inputs.draft).toBeUndefined();
    expect(read.inputs.collections.map((row) => row.name)).toEqual(["tasks"]);
  });

  test("a dirty conversation draft refuses KST_WORKING_DRAFT_PENDING and builds nothing; an accepted peek still reads", async () => {
    const h = await projection();
    expect(
      (
        await h.coordinator.mutate({
          invocationId: invocation(30),
          attachmentKey: "conversation",
          adapter: SOURCE_EDIT_ADAPTER_V2,
          request: {
            files: [{ kind: "write", path: "src/App.tsx", source: "export const value = 2;\n" }],
          },
          draftOnly: true,
        })
      ).status,
    ).toBe("drafted");
    expect(
      await h.coordinator.applicationProjectionInputs({ attachmentKey: "conversation" }),
    ).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_WORKING_DRAFT_PENDING",
          repair: {
            id: "settle-working-draft",
            params: { tool: "application_read", pendingCount: 2 },
          },
        },
      ],
    });
    expect((await h.coordinator.applicationProjectionInputs("accepted")).kind).toBe("inputs");
  });

  test("an accepted peek reads the current head and moves no conversation's draft basis", async () => {
    const h = await projection();
    await h.coordinator.observe("conversation");
    h.advance();
    const writes = h.backing.replace.mock.calls.length;
    const read = await h.coordinator.applicationProjectionInputs("accepted");
    expect(read.kind === "inputs" && read.inputs.snapshot.basis).toEqual(h.basis());
    expect(await h.coordinator.peekAccepted()).toMatchObject({ basis: h.basis() });
    expect(h.backing.replace.mock.calls.length).toBe(writes);
    expect(await h.draftSeqs()).toEqual([0]);
  });

  test("a save of unknown outcome leaves the accepted head readable and holds back no other write", async () => {
    const h = await projection();
    const write = (n: number) =>
      h.coordinator.mutate({
        invocationId: invocation(n),
        attachmentKey: "conversation",
        adapter: SOURCE_EDIT_ADAPTER_V2,
        request: {
          files: [{ kind: "write", path: "src/App.tsx", source: "export const value = 2;\n" }],
        },
      });
    expect((await write(31)).status).toBe("uncertain");
    const writes = h.backing.replace.mock.calls.length;
    expect(await h.coordinator.peekAccepted()).toMatchObject({ basis: h.basis() });
    const read = await h.coordinator.applicationProjectionInputs("accepted");
    expect(read.kind === "inputs" && read.inputs.snapshot.basis).toEqual(h.basis());
    expect(h.backing.replace.mock.calls.length).toBe(writes);
    // Nothing of it was kept: the next write runs (here its save fails the same way).
    expect(await write(32)).toMatchObject({
      status: "uncertain",
      diagnostics: [
        { code: "KST_PROGRAM_SAVE_UNSETTLED", repair: { params: { outcome: "unknown" } } },
      ],
    });
    expect(h.backing.replace.mock.calls.length).toBe(writes);
  });

  test("reuse sees the observed basis and, when it answers true, nothing is built", async () => {
    const h = await projection();
    const reuse = vi.fn((_basis: SourceTargetBasisV1) => true);
    expect(
      await h.coordinator.applicationProjectionInputs({ attachmentKey: "conversation" }, reuse),
    ).toEqual({
      kind: "reused",
      basis: h.basis(),
      draft: { generation: 0, dirty: false, invalidated: false },
    });
    expect(reuse.mock.calls).toEqual([[h.basis()]]);
    expect(h.applicationCatalog).not.toHaveBeenCalled();
    expect((await h.coordinator.applicationProjectionInputs("accepted", () => false)).kind).toBe(
      "inputs",
    );
    expect(h.applicationCatalog).toHaveBeenCalledTimes(1);
  });

  test("an unavailable catalog session refuses with its own coded reason", async () => {
    const h = await projection();
    const cold = {
      code: "KST_SOURCE_TARGET_OPERATION_FAILED",
      fault: "system" as const,
      message: "Project recovery did not restore its exact accepted NF inspection",
      repair: { id: "report-system-fault", params: { reason: "project-target-authoring" } },
    };
    h.applicationCatalog.mockResolvedValueOnce({ kind: "refused", diagnostics: [cold] });
    expect(
      await h.coordinator.applicationProjectionInputs({ attachmentKey: "conversation" }),
    ).toEqual({ kind: "refused", diagnostics: [cold] });
  });
});
