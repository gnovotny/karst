/**
 * Catalog assemblies on one real project runtime, through a source target coordinator over its
 * template filler, its accepted history and its accepted delivery, so each save is served. A
 * fresh project's CRUD record survives a cold restart without reconstruction. A refused assembly
 * or part request then leaves the accepted head and the working draft where they were, a part's
 * `override: true` saves its own override, and `replace` reprints a removed record's marker from
 * accepted history. An assembly update adds required fields with defaults to a collection
 * that holds rows, and the rows read back through the served application with the defaults. Then
 * `application_write` tags that assembly's module and a part's root and updates the assembly in
 * one save, both still clean, and its area record module saves with an empty NF root and reads
 * back after a cold restart. The first assembly is removed on a dirty draft whose save lost its
 * preparation, keeping its collection, and that collection's removal in a batch asks the person
 * about its stored rows; choosing nothing asks again, and the person's choice saves the replayed
 * batch. Last, a LinkedRecords area over the tasks collection is deleted with its collection, once
 * the tasks record part's update drops the appended section in the same batch, and the tasks rows
 * read back. A create joins a dirty draft as one routed `application_write` entry, and a detach saves
 * as one. Finally, every catalog write on a draft that does not normalize refuses with the
 * draft's own diagnostic, as a catalog read does. A source edit that makes a create-stamped date
 * required refuses with its coded reason, with and without a stored record.
 */
import { STATIC_SESSION_CATALOG_VALUES_V1 } from "../src/session-catalog-values.js";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { libraryTemplateRecords } from "@karst/catalog/template-tables";
import {
  catalogRecordResolverOfHistoryV1,
  normalizeProjectSourcesForDerive,
  acceptedSourceAuthorImportableMembership,
} from "@karst/authoring/program-admission";
import {
  PATCH_SOURCE_ADAPTER_V3,
  SOURCE_EDIT_ADAPTER_V2,
} from "@karst/authoring-surface/source-format-adapters";
import { isCanonicalProjectModulePath, moduleStatements } from "@karst/nf-core";
import {
  applicationModuleStemV1,
  ownApplicationWriteRequestV1,
} from "@karst/authoring-surface/application-projection-contract";
import { nodeAcceptedHistoryDatabase } from "@karst/os/node";
import { decodeNativeSolidDataOperations } from "@karst/atlas";
import { encodeTransportTuple } from "@karst/server-operation";
import { PROJECT_BROWSER_CLIENT_HEADER } from "@karst/browser-shell/project-browser-protocol";
import { createProjectCatalogServing } from "../src/catalog-serving.js";
import { createProjectTemplateFillerV1 } from "../src/program-template-fill.js";
import * as projectSourceTargets from "../src/project-source-target.js";
import {
  createProjectSourceTargetAdapterV1,
  readProjectAcceptedNormV1,
} from "../src/project-source-target.js";
import { retainedProjectPublicationFromAcceptedRevision } from "../src/publication-store.js";
import { acceptedServerArtifactOfPublishedFile } from "../src/publication-reader.js";
import type { ProjectRuntimeState } from "../src/runtime.js";
import {
  createSourceTargetAuthoringCoordinatorV1,
  createMemorySourceTargetAuthoringBackingV1,
  type SourceTargetAuthoringRequestV1,
} from "../src/source-target-authoring.js";
import { applicationProjectionAtV1 } from "../src/application-write.js";
import {
  NO_SHAPE_RENAMES,
  type ProjectShapeTransitionAssessmentV1,
} from "../src/project-shape-misfits.js";
import { NO_SHAPE_TRANSITION_READ } from "@karst/app-host/shape-activation";
import { browserClient, releaseHeaders } from "./helpers/program-lifecycle.js";
import { openAgent } from "./helpers/ephemeral-runtime.js";
import {
  historySourcedFixture,
  startHistorySourcedRuntime,
  waitForServed,
  type HistorySourcedFixture,
} from "./history-sourced-fixture.js";
import {
  installTestBuiltCatalog,
  installTestDependencies,
  TEST_KARST_SOLID_PEER_EDGES,
} from "./project-dependencies-fixture.js";

type Adapter = ReturnType<typeof createProjectSourceTargetAdapterV1>;
type Coordinator = ReturnType<typeof createSourceTargetAuthoringCoordinatorV1>;
type Change = Omit<SourceTargetAuthoringRequestV1, "invocationId" | "attachmentKey">;

const KEY = "assembly";
const TITLE = { name: "title", type: "text" };
const FIELDS = [TITLE, { name: "status", type: "enum", values: ["open", "closed"] }];
let invocations = 0;
const change = (coordinator: Coordinator, request: Change) =>
  coordinator.mutate({
    ...request,
    invocationId: `ati1_b3:${(++invocations).toString(16).padStart(32, "0")}`,
    attachmentKey: KEY,
  });
const saved = async (coordinator: Coordinator, request: Change) => {
  const result = await change(coordinator, request);
  expect(result.status, JSON.stringify(result)).toBe("saved");
  return result;
};
/** Each runtime's accepted delivery by its host, from the project source adapter it builds. */
const deliveries = new WeakMap<
  object,
  Parameters<typeof createProjectSourceTargetAdapterV1>[0]["deliver"]
>();
/** Each runtime's shape assessment over its project database, by its host. */
const shapeReads = new WeakMap<object, ProjectShapeTransitionAssessmentV1 | undefined>();
const createAdapter = projectSourceTargets.createProjectSourceTargetAdapterV1;
const runtimeAdapters = vi
  .spyOn(projectSourceTargets, "createProjectSourceTargetAdapterV1")
  .mockImplementation((input) => {
    if (!deliveries.has(input.host)) deliveries.set(input.host, input.deliver);
    if (!shapeReads.has(input.host)) shapeReads.set(input.host, input.shapeTransition);
    return createAdapter(input);
  });
const seqOf = (runtime: ProjectRuntimeState) => {
  if (runtime.session.kind !== "ready") throw new Error("No project session");
  return runtime.session.acceptedSnapshot().head.seq;
};

/**
 * The runtime's project source target: its real session, history, template filler and accepted
 * delivery. `wrap` stands in for the adapter the coordinator uses; `shapeTransition` answers the
 * database rows a save would not fit, as the runtime's database lifecycle does, and `"runtime"`
 * is that lifecycle's own read of the project database.
 */
async function authoring<T>(
  runtime: ProjectRuntimeState,
  use: (coordinator: Coordinator, adapter: Adapter) => Promise<T>,
  options: {
    readonly wrap?: (adapter: Adapter) => Adapter;
    readonly shapeTransition?: ProjectShapeTransitionAssessmentV1 | "runtime";
  } = {},
): Promise<T> {
  const session = runtime.session;
  if (session.kind !== "ready") throw new Error("No project session");
  let result: T | undefined;
  await session.useAuthoring(async (final) => {
    const deliver = deliveries.get(final.host);
    if (deliver === undefined) throw new Error("The runtime built no project source adapter");
    const shapeTransition =
      options.shapeTransition === "runtime" ? shapeReads.get(final.host) : options.shapeTransition;
    if (options.shapeTransition === "runtime" && shapeTransition === undefined)
      throw new Error("The runtime's project source adapter reads no shape transition");
    const filler = createProjectTemplateFillerV1({
      templates: {
        library: libraryTemplateRecords(),
        serving: createProjectCatalogServing().servingProjection,
        catalogValues: () => STATIC_SESSION_CATALOG_VALUES_V1,
      },
      history: session.acceptedHistory,
      currentSnapshot: () => session.acceptedSnapshot(),
      acceptedNormProject: (snapshot) =>
        readProjectAcceptedNormV1(
          { host: final.host, derivationContext: final.derivationContext },
          snapshot,
        ),
      normalize: (files) =>
        normalizeProjectSourcesForDerive(
          files.filter((file) => isCanonicalProjectModulePath(file.path)),
          {
            catalogRecords: catalogRecordResolverOfHistoryV1(session.acceptedHistory),
            authorImportableMembership: acceptedSourceAuthorImportableMembership(),
            nodeBuiltinImports: "admitted",
          },
        ),
    });
    try {
      const real = createProjectSourceTargetAdapterV1({
        entryModule: "src/app.tsx",
        host: final.host,
        history: session.acceptedHistory,
        derivationContext: final.derivationContext,
        deliver,
        templates: filler,
        ...(shapeTransition === undefined ? {} : { shapeTransition }),
      });
      const adapter = options.wrap?.(real) ?? real;
      result = await use(
        createSourceTargetAuthoringCoordinatorV1({
          target: { kind: "project" },
          adapter,
          backing: createMemorySourceTargetAuthoringBackingV1(),
        }),
        adapter,
      );
    } finally {
      await filler.close();
    }
  });
  return result as T;
}
const readAssembly = async (coordinator: Coordinator, id: string) => {
  const read = (await coordinator.instances(KEY, { kind: "assembly-read", id })).result;
  if (read.kind !== "assembly") throw new Error(JSON.stringify(read));
  return read.assembly;
};
const listInstances = async (coordinator: Coordinator) => {
  const listed = (await coordinator.instances(KEY, { kind: "list" })).result;
  if (listed.kind !== "listed") throw new Error(JSON.stringify(listed));
  return listed.instances;
};
/** The instances that are assembly parts; the AppShell a create places to link its pages is none. */
const listParts = async (coordinator: Coordinator) =>
  (await listInstances(coordinator)).filter((row) => row.assembly !== undefined);
const sourceOf = async (adapter: Adapter, path: string) =>
  (await adapter.snapshot()).files.find((file) => file.path === path)?.source;

/** Server functions over the `tasks` collection; the component's direct calls give each a server reference. */
const PROBE = `import { create, find } from "karst/db";
export async function addTask(title: string): Promise<string> {
  "use server";
  await create({ collection: "tasks", data: { title }, select: { id: true } });
  return title;
}
export async function listTasks(): Promise<string> {
  "use server";
  return JSON.stringify(await find({ collection: "tasks", limit: null }));
}
export default function Probe() {
  return <button onClick={async () => { await addTask("probe"); await listTasks(); }}>probe</button>;
}
`;

/** Calls `name` of `src/Probe.tsx` on the served release through the browser gateway, as a page does. */
async function callServer(
  runtime: ProjectRuntimeState,
  name: string,
  args: readonly unknown[],
): Promise<unknown> {
  const session = runtime.session;
  if (session.kind !== "ready") throw new Error("No project session");
  const loaded = await session.acceptedHistory.loadAcceptedRevision(
    session.acceptedSnapshot().accepted,
  );
  if (loaded.kind !== "loaded" || loaded.material.deliveryIntent === undefined)
    throw new Error(JSON.stringify(loaded));
  const publication = await retainedProjectPublicationFromAcceptedRevision({
    loaded,
    intent: loaded.material.deliveryIntent,
  });
  const file = publication.material.files.find((row) => row.role === "server-artifact");
  if (file === undefined) throw new Error("No server artifact");
  const artifact = acceptedServerArtifactOfPublishedFile(file, publication.material.files);
  const reference = decodeNativeSolidDataOperations(
    artifact.nativeSolidDataOperations!,
  ).serverReferences.find((row) => row.transport === "operation" && row.exportName === name);
  if (reference === undefined) throw new Error(`No server reference ${name}`);
  // A newly served release forgets the gateway's clients, so each call bootstraps one.
  const client = await browserClient(runtime.browserUrl);
  const encoded = encodeTransportTuple(args);
  if (!encoded.ok) throw new Error(encoded.failure.reason);
  const response = await fetch(
    new URL(`/_server/data/${encodeURIComponent(reference.serverReferenceId)}`, runtime.browserUrl),
    {
      method: "POST",
      headers: {
        origin: new URL(runtime.browserUrl).origin,
        [PROJECT_BROWSER_CLIENT_HEADER]: client.clientId,
        ...releaseHeaders(client.current),
        "content-type": "application/json",
        "x-server-function-format": "8",
        "x-server-function-instance": "server-function:1",
      },
      body: encoded.encoded.slice(encoded.encoded.indexOf("\n") + 1),
    },
  );
  const body = await response.text();
  expect(response.status, body).toBe(200);
  return JSON.parse(body);
}

// The cases share one runtime, in order: the second works on the assembly the first leaves, the third on its own.
describe("a CRUD assembly in a real project runtime", () => {
  let fixture: HistorySourcedFixture | undefined;
  let started: Awaited<ReturnType<typeof startHistorySourcedRuntime>> | undefined;
  let created: {
    readonly id: string;
    readonly path: string;
    readonly assembly: Awaited<ReturnType<typeof readAssembly>>;
    readonly module: string;
  };
  /** The clean tasks assembly the third case creates. */
  let tasks: string | undefined;
  const running = () => {
    if (started === undefined) throw new Error("No project runtime");
    return started.runtime;
  };

  afterAll(async () => {
    runtimeAdapters.mockRestore();
    await started?.service.close();
    if (fixture !== undefined) await rm(fixture.root, { recursive: true, force: true });
  });

  it("reads the same assembly record after a restart from accepted history, and updates the assembly", async () => {
    fixture = await historySourcedFixture({ opening: true });
    await installTestBuiltCatalog(fixture.root);
    fixture.installed = await installTestDependencies(fixture.root, TEST_KARST_SOLID_PEER_EDGES);
    started = await startHistorySourcedRuntime(fixture);
    await waitForServed(started.runtime, 0);
    created = await authoring(started.runtime, async (coordinator, adapter) => {
      const result = await saved(coordinator, {
        operation: "fill-template",
        templateFill: {
          blueprint: "CRUD",
          params: { collection: "issues", titleField: "title", fields: [TITLE] },
        },
      });
      // The create's result names the assembly and its three parts, and no template outcome.
      expect(result.template).toBeUndefined();
      expect(result.parts?.map((part) => part.part).sort()).toEqual([
        "collection",
        "main",
        "record",
      ]);
      if (result.assembly === undefined || !("path" in result.assembly))
        throw new Error(JSON.stringify(result));
      const { id, path } = result.assembly;
      return {
        id,
        path,
        assembly: await readAssembly(coordinator, id),
        module: (await sourceOf(adapter, path))!,
      };
    });
    expect(created.assembly).toMatchObject({
      id: created.id,
      path: created.path,
      integrity: "clean",
      blueprint: { name: "CRUD" },
      params: { collection: "issues", fields: [TITLE] },
      parts: {
        collection: { state: "present" },
        main: { state: "present" },
        record: { state: "present" },
      },
    });
    expect(created.module).toMatch(/^\/\*\* @assembly a:[a-z0-9]+ r:[0-9a-f]{32} \*\/\n$/u);
    const session = running().session;
    if (session.kind !== "ready") throw new Error("No project session");
    const accepted = session.acceptedSnapshot();
    expect(accepted.head.seq).toBe(1);
    await started.service.close();
    started = undefined;
    // A cold restart: the analysis cache goes, so the runtime normalizes the saved source again.
    // Accepted history and its source blobs are all that remain.
    const database = nodeAcceptedHistoryDatabase.open(
      join(fixture.root, ".karst", "state", "accepted-history", "history.sqlite"),
      "readWrite",
    );
    try {
      database.exec("DELETE FROM analysis_snapshots");
    } finally {
      database.close();
    }
    started = await startHistorySourcedRuntime(fixture);
    await waitForServed(started.runtime, 1);
    const reopened = started.runtime.session;
    if (reopened.kind !== "ready") throw new Error("Restart lacks its saved source session");
    expect(reopened.acceptedSnapshot()).toEqual(accepted);
    await authoring(started.runtime, async (coordinator, adapter) => {
      // The record is the one the source holds: the same bytes in the same module, read as before.
      expect(await sourceOf(adapter, created.path)).toBe(created.module);
      expect(await readAssembly(coordinator, created.id)).toEqual(created.assembly);
      expect(
        await saved(coordinator, {
          operation: "catalog-assembly-update",
          assemblyId: created.id,
          catalogChanges: { params: { fields: FIELDS } },
        }),
      ).toMatchObject({ assembly: { id: created.id } });
      expect(await readAssembly(coordinator, created.id)).toEqual({
        ...created.assembly,
        params: { ...created.assembly.params, fields: FIELDS },
      });
      expect(
        (await listParts(coordinator))
          .map((row) => `${row.assembly?.id} ${row.assembly?.part} ${row.status.integrity}`)
          .sort(),
      ).toEqual(["collection", "main", "record"].map((part) => `${created.id} ${part} clean`));
      // The starter had no navigation, so the create placed one AppShell over its routes.
      expect(
        (await listInstances(coordinator))
          .filter((row) => row.assembly === undefined)
          .map((row) => row.item),
      ).toEqual(["library:AppShell"]);
    });
    expect(seqOf(started.runtime)).toBe(2);
  }, 300_000);

  it("saves nothing for a refused assembly or part request, and restores a removed record from accepted history", async () => {
    const runtime = running();
    await authoring(runtime, async (coordinator, adapter) => {
      /** `request` refuses with `code`: the accepted head, its source and the working draft stay where they were. */
      const refuses = async (request: Change, code: string, repair: string) => {
        const head = seqOf(runtime);
        const before = (await adapter.snapshot()).files;
        const result = await change(coordinator, request);
        expect(result, JSON.stringify(result)).toMatchObject({
          status: "refused",
          draft: { dirty: false },
          diagnostics: [{ code, repair: { id: repair } }],
        });
        expect(seqOf(runtime)).toBe(head);
        expect((await adapter.snapshot()).files).toEqual(before);
        expect(await coordinator.observe(KEY)).toMatchObject({
          files: before,
          acceptedFiles: before,
          draft: { dirty: false },
        });
      };
      const record = await sourceOf(adapter, created.path);
      const assembly = await readAssembly(coordinator, created.id);
      const collection = (await listParts(coordinator)).find(
        (row) => row.assembly?.part === "collection",
      )!.id;
      const update: Change = {
        operation: "catalog-assembly-update",
        assemblyId: created.id,
        catalogChanges: { params: { withRemove: false } },
      };
      // The collection's fields with an optional one added, which a collection update admits.
      const changedFields = {
        fields: {
          kind: "literal" as const,
          value: {
            title: { type: "text" },
            status: { type: "enum", values: ["open", "closed"] },
            owner: { type: "text" },
          },
        },
      };
      const fills: Change = {
        operation: "catalog-instance-update",
        instanceId: collection,
        catalogChanges: { fills: changedFields },
      };
      const overriding: Change = {
        ...fills,
        catalogChanges: { fills: changedFields, override: true },
      };
      const replace: Change = {
        operation: "catalog-assembly-update",
        assemblyId: created.id,
        catalogChanges: { repair: { kind: "replace" } },
      };

      // A part's fills would change the fields both pages read from the assembly's parameter (KST_ASSEMBLY_SHARED_PARAM_SLOT).
      await refuses(fills, "KST_ASSEMBLY_SHARED_PARAM_SLOT", "update-assembly-params");
      // With override: true the same request saves as the collection part's override; the pages and the record stay as they were.
      const records = async () => {
        const rows: Record<string, unknown> = {};
        for (const row of await listParts(coordinator)) {
          const read = (await coordinator.instances(KEY, { kind: "read", id: row.id })).result;
          if (read.kind !== "read") throw new Error(JSON.stringify(read));
          rows[row.assembly!.part] = read.instance.record;
        }
        return rows;
      };
      const before = await records();
      await saved(coordinator, overriding);
      expect(await records()).toEqual({
        ...before,
        collection: expect.objectContaining({
          id: collection,
          overrides: { "root/fields": expect.objectContaining({ value: changedFields.fields }) },
        }),
      });
      expect(before.collection).not.toHaveProperty("overrides");
      expect(await sourceOf(adapter, created.path)).toBe(record);
      expect(await readAssembly(coordinator, created.id)).toEqual(assembly);

      // The record's module removed: every part keeps its backlink and reads the record missing (KST_ASSEMBLY_RECORD_MISSING).
      await saved(coordinator, {
        adapter: PATCH_SOURCE_ADAPTER_V3,
        request: { patch: `*** Begin Patch\n*** Delete File: ${created.path}\n*** End Patch\n` },
      });
      expect((await listParts(coordinator)).map((row) => row.assembly)).toEqual(
        ["collection", "main", "record"].map(() =>
          expect.objectContaining({ id: created.id, record: "missing" }),
        ),
      );
      await refuses(update, "KST_ASSEMBLY_RECORD_MISSING", "replace-assembly-record");
      const restored = await saved(coordinator, replace);
      expect(restored.modules).toMatchObject([{ path: created.path, change: "created" }]);
      expect(await sourceOf(adapter, created.path)).toBe(record);
      expect(await readAssembly(coordinator, created.id)).toEqual(assembly);
    });
    expect(seqOf(runtime)).toBe(5);
  }, 300_000);

  // Its own assembly: the Issues collection part carries the override the case above saved.
  it("fills the stored rows of a created collection with the default of a required field an assembly update adds", async () => {
    const start = seqOf(running());
    const served = async (seq: number) => {
      await waitForServed(running(), seq);
      return running();
    };
    const id = await authoring(running(), async (coordinator) => {
      const result = await saved(coordinator, {
        operation: "fill-template",
        templateFill: {
          blueprint: "CRUD",
          params: { collection: "tasks", titleField: "title", fields: [TITLE] },
        },
      });
      if (result.assembly === undefined || !("path" in result.assembly))
        throw new Error(JSON.stringify(result));
      await saved(coordinator, {
        adapter: PATCH_SOURCE_ADAPTER_V3,
        request: {
          patch: `*** Begin Patch\n*** Add File: src/Probe.tsx\n${PROBE.trimEnd()
            .split("\n")
            .map((line) => `+${line}`)
            .join("\n")}\n*** End Patch\n`,
        },
      });
      return result.assembly.id;
    });
    tasks = id;
    const before = await served(start + 2);
    await callServer(before, "addTask", ["first"]);
    await callServer(before, "addTask", ["second"]);
    const rows = async (runtime: ProjectRuntimeState) =>
      (
        JSON.parse((await callServer(runtime, "listTasks", [])) as string) as {
          readonly title: string;
        }[]
      ).sort((a, b) => a.title.localeCompare(b.title));
    const stored = await rows(before);
    expect(stored).toMatchObject([{ title: "first" }, { title: "second" }]);
    for (const row of stored) expect(row).not.toHaveProperty("priority");

    const priority = { name: "priority", type: "number", required: true, default: 3 };
    const state = {
      name: "state",
      type: "enum",
      values: ["new", "done"],
      required: true,
      default: "new",
    };
    const fields = [TITLE, priority, state];
    await authoring(before, async (coordinator) => {
      await saved(coordinator, {
        operation: "catalog-assembly-update",
        assemblyId: id,
        catalogChanges: { params: { fields } },
      });
      expect(await readAssembly(coordinator, id)).toMatchObject({
        integrity: "clean",
        params: { fields },
      });
    });
    // The rows stored before the update read back with both defaults.
    expect(await rows(await served(start + 3))).toMatchObject([
      { title: "first", priority: 3, state: "new" },
      { title: "second", priority: 3, state: "new" },
    ]);
  }, 300_000);

  // The tasks rows hold state "new" (the case above). The project database answers each save's misfits.
  it("maps the stored rows of a renamed enum value in its field add's save; a removed value rows hold asks the person, or refuses when left out unnamed, and one no row holds saves", async () => {
    const start = seqOf(running());
    const served = async (seq: number) => {
      await waitForServed(running(), seq);
      return running();
    };
    const rows = async () =>
      (
        JSON.parse((await callServer(running(), "listTasks", [])) as string) as {
          readonly title: string;
          readonly state: string;
        }[]
      )
        .map((row) => `${row.title} ${row.state}`)
        .sort();
    const field = (extra: object) => ({
      kind: "collection.field.add",
      collection: "tasks",
      fields: [{ name: "state", type: "enum", ...extra }],
    });
    const write = (coordinator: Coordinator, operations: readonly object[]) =>
      change(coordinator, {
        operation: "application-write",
        applicationWrite: { operations } as never,
      });
    /** The first line of each KST_FIELD_ADD_ENUM_VALUES_MERGED notice of a result. */
    const merges = (result: { readonly diagnostics?: readonly unknown[] }) =>
      ((result.diagnostics ?? []) as readonly { code: string; message: string }[])
        .filter((row) => row.code === "KST_FIELD_ADD_ENUM_VALUES_MERGED")
        .map((row) => row.message.split("\n")[0]);
    const STATE_PROBE = `import { updateMany } from "karst/db";
export async function setTaskState(title: string, state: string): Promise<number> {
  "use server";
  return (await updateMany({ collection: "tasks", where: { title }, data: { state } as never })).count;
}
export default function StateProbe() {
  return <button onClick={async () => { await setTaskState("first", "done"); }}>state</button>;
}
`;
    await authoring(running(), async (coordinator) => {
      await saved(coordinator, {
        adapter: PATCH_SOURCE_ADAPTER_V3,
        request: {
          patch: `*** Begin Patch\n*** Add File: src/StateProbe.tsx\n${STATE_PROBE.trimEnd()
            .split("\n")
            .map((line) => `+${line}`)
            .join("\n")}\n*** End Patch\n`,
        },
      });
    });
    await served(start + 1);
    expect(await rows()).toEqual(["first new", "second new"]);
    await authoring(
      running(),
      async (coordinator) => {
        // The rename saves unasked; the default follows it.
        const renamed = await write(coordinator, [
          field({ values: ["open", "done"], rename: { new: "open" } }),
        ]);
        expect(renamed, JSON.stringify(renamed)).toMatchObject({ status: "saved" });
        // A one-to-one rename merges nothing: no notice.
        expect(merges(renamed)).toEqual([]);
        expect((await readAssembly(coordinator, tasks!)).params.fields).toContainEqual(
          expect.objectContaining({
            name: "state",
            values: ["open", "done"],
            default: "open",
          }),
        );
      },
      { shapeTransition: "runtime" },
    );
    await served(start + 2);
    expect(await rows()).toEqual(["first open", "second open"]);
    expect(await callServer(running(), "setTaskState", ["first", "done"])).toBe(1);
    await authoring(
      running(),
      async (coordinator) => {
        const remove = field({ values: ["open"], remove: ["done"] });
        // A row holds the removed value: only the person answers, and nothing is saved.
        const held = await write(coordinator, [remove]);
        expect(held, JSON.stringify(held)).toMatchObject({
          status: "confirmation-required",
          confirmation: {
            misfits: [
              {
                kind: "enum",
                entity: "tasks",
                field: "state",
                value: "done",
                rows: 1,
                options: expect.arrayContaining([{ action: "map-value", to: "open", rows: 1 }]),
              },
            ],
          },
        });
        expect(seqOf(running())).toBe(start + 2);
        // Left out of values unnamed, a value a row holds refuses the save with both forms.
        const unnamed = field({ values: ["open"] });
        // A request-level rewrite of the same write is reported on the save's refusal too; the
        // removal the held value refused is not.
        const notes = {
          kind: "collection.create",
          name: "task_notes",
          fields: [{ name: "body", type: "text" }],
        };
        const refused = await write(coordinator, [unnamed, notes]);
        expect(refused, JSON.stringify(refused)).toMatchObject({
          status: "refused",
          diagnostics: [
            {
              code: "KST_COLLECTION_FIELD_ADD_REFUSED",
              message:
                'Nothing was saved: the values sent for state of tasks leave out "done", neither rename nor remove names it, and 1 record holds "done". ' +
                'To rename, send {"name":"state","type":"enum","values":["open","<new name for done>"],"rename":{"done":"<new name for done>"}}, replacing each "<new name for done>" with the new name; records that hold the old value then hold the new one. ' +
                'To remove, send {"name":"state","type":"enum","values":["open"],"remove":["done"]}; the save asks the person what to do with those records first. To keep a value, list it in values.',
              repair: { params: { collection: "tasks", reason: "enum-values", field: "state" } },
            },
            {
              code: "KST_APPLICATION_WRITE_REWRITTEN",
              repair: { params: { reason: "collection-name" } },
            },
          ],
        });
        expect((refused.diagnostics as readonly unknown[]).length).toBe(2);
        expect(seqOf(running())).toBe(start + 2);
        // One value left out and one new value pair, as planning pairs them: the rename names the
        // new value, with values as sent.
        const fresh = await write(coordinator, [field({ values: ["open", "finished"] })]);
        expect(fresh, JSON.stringify(fresh)).toMatchObject({ status: "refused" });
        expect((fresh.diagnostics as readonly { message: string }[])[0]!.message).toContain(
          'To rename, send {"name":"state","type":"enum","values":["open","finished"],"rename":{"done":"finished"}}; records that hold',
        );
        expect(seqOf(running())).toBe(start + 2);
        expect(await callServer(running(), "setTaskState", ["first", "open"])).toBe(1);
      },
      { shapeTransition: "runtime" },
    );
    // Code typed against "done": the removal no row refuses is a type error.
    const DONE_PROBE = `import { updateMany } from "karst/db";
export async function reopenDone(): Promise<number> {
  "use server";
  return (await updateMany({ collection: "tasks", where: { state: { equals: "done" } }, data: { state: "open" } })).count;
}
export default function DoneProbe() {
  return <button onClick={async () => { await reopenDone(); }}>reopen</button>;
}`;
    const patched = async (patch: string) =>
      authoring(running(), async (coordinator) => {
        await saved(coordinator, {
          adapter: PATCH_SOURCE_ADAPTER_V3,
          request: { patch: `*** Begin Patch\n${patch}\n*** End Patch\n` },
        });
      });
    await patched(
      `*** Add File: src/DoneProbe.tsx\n${DONE_PROBE.split("\n")
        .map((line) => `+${line}`)
        .join("\n")}`,
    );
    await served(start + 3);
    const removed = (rows: readonly { code: string; message: string }[]) =>
      rows
        .filter((row) => row.code === "KST_APPLICATION_WRITE_REWRITTEN")
        .map((row) => row.message.split("\n"));
    const notice = [
      "Karst changed one value of this write: a declared enum value that `values`, `rename` and `remove` leave out is removed.",
      'Sent: {"name":"state","type":"enum","values":["open"]}',
      'Applied: {"name":"state","type":"enum","values":["open"],"remove":["done"]}',
      'The save removes "done" from enum field "state" of tasks if no stored record holds it; otherwise it refuses and prints the rename and remove forms.',
    ];
    await authoring(
      running(),
      async (coordinator) => {
        const unnamed = field({ values: ["open"] });
        // The type error refuses the save: the notice says to send the remove form with the fix.
        const typed = await write(coordinator, [unnamed]);
        expect(typed, JSON.stringify(typed)).toMatchObject({ status: "refused" });
        const rows = typed.diagnostics as readonly { code: string; message: string }[];
        expect(
          rows.some((row) => row.code === "KST_TYPE_ERROR"),
          JSON.stringify(rows),
        ).toBe(true);
        expect(removed(rows)).toEqual([
          [
            ...notice,
            "Nothing was saved. Send the write again with Applied in place of Sent, plus the fix the refusal asks for.",
          ],
        ]);
      },
      { shapeTransition: "runtime" },
    );
    await patched("*** Delete File: src/DoneProbe.tsx");
    await served(start + 4);
    await authoring(
      running(),
      async (coordinator) => {
        // No row or code holds it any more: the value left out is removed, with a notice.
        const saved = await write(coordinator, [field({ values: ["open"] })]);
        expect(saved, JSON.stringify(saved)).toMatchObject({ status: "saved" });
        expect(removed(saved.diagnostics as readonly { code: string; message: string }[])).toEqual([
          [
            ...notice,
            "The status is for the write with Applied. If the request asks for another value, send an application_write that sets it; otherwise this value is done.",
          ],
        ]);
      },
      { shapeTransition: "runtime" },
    );
    await served(start + 5);
    expect(await rows()).toEqual(["first open", "second open"]);
    // BACKLOG #6478 (HUMAN 2026-11-28): a rename that maps two values onto one saves, merging their
    // records, with a notice; so does a rename onto a value the field keeps.
    const merged = async (
      seq: number,
      values: readonly string[],
      rename: Readonly<Record<string, string>>,
      first: string,
    ) => {
      await authoring(
        running(),
        async (coordinator) => {
          const widened = await write(coordinator, [field({ values })]);
          expect(widened, JSON.stringify(widened)).toMatchObject({ status: "saved" });
        },
        { shapeTransition: "runtime" },
      );
      await served(seq);
      expect(await callServer(running(), "setTaskState", ["first", first])).toBe(1);
      expect(await rows()).toContain(`first ${first}`);
      let notices: readonly string[] = [];
      await authoring(
        running(),
        async (coordinator) => {
          const saved = await write(coordinator, [field({ values: ["closed"], rename })]);
          expect(saved, JSON.stringify(saved)).toMatchObject({ status: "saved" });
          notices = merges(saved);
        },
        { shapeTransition: "runtime" },
      );
      await served(seq + 1);
      return notices;
    };
    expect(
      await merged(start + 6, ["open", "done"], { open: "closed", done: "closed" }, "done"),
    ).toEqual([
      'Saved. Records of tasks with state "open" or "done" now hold "closed": rename mapped "open" and "done" to "closed", so those records can no longer be told apart.',
    ]);
    expect(await rows()).toEqual(["first closed", "second closed"]);
    expect(
      await merged(start + 8, ["closed", "archived"], { archived: "closed" }, "archived"),
    ).toEqual([
      'Saved. Records of tasks with state "archived" now hold "closed", as records with "closed" do: rename mapped "archived" to "closed", so those records can no longer be told apart.',
    ]);
    expect(await rows()).toEqual(["first closed", "second closed"]);
    // A merge beside a removal a row holds waits for the person; the confirmed save carries the
    // merge's notice, read from the stored invocation.
    await authoring(
      running(),
      async (coordinator) => {
        const widened = await write(coordinator, [
          field({ values: ["closed", "later", "dropped"] }),
        ]);
        expect(widened, JSON.stringify(widened)).toMatchObject({ status: "saved" });
      },
      { shapeTransition: "runtime" },
    );
    await served(start + 10);
    expect(await callServer(running(), "setTaskState", ["first", "later"])).toBe(1);
    expect(await callServer(running(), "setTaskState", ["second", "dropped"])).toBe(1);
    await authoring(
      running(),
      async (coordinator) => {
        const held = await write(coordinator, [
          field({ values: ["closed"], rename: { later: "closed" }, remove: ["dropped"] }),
        ]);
        expect(held, JSON.stringify(held)).toMatchObject({
          status: "confirmation-required",
          confirmation: {
            misfits: [{ kind: "enum", field: "state", value: "dropped", rows: 1 }],
          },
        });
        expect(merges(held)).toEqual([]);
        const misfit = held.confirmation!.misfits![0]!;
        const confirmed = await coordinator.confirm(
          held.confirmation!.operationId as `ati1_b3:${string}`,
          { [misfit.id]: { action: "map-value", to: "closed" } },
        );
        expect(confirmed, JSON.stringify(confirmed)).toMatchObject({ status: "saved" });
        expect(merges(confirmed!)).toEqual([
          'Saved. Records of tasks with state "later" now hold "closed", as records with "closed" do: rename mapped "later" to "closed", so those records can no longer be told apart.',
        ]);
      },
      { shapeTransition: "runtime" },
    );
    await served(start + 11);
    expect(await rows()).toEqual(["first closed", "second closed"]);
  }, 420_000);

  it("tags an assembly's module and a part's root and updates the assembly in one save, leaving both clean, and saves an area record module with an empty NF root", async () => {
    const assembly = tasks!;
    const start = seqOf(running());
    const RECORD = "src/areas/tasks.area.ts";
    await authoring(running(), async (coordinator, adapter) => {
      const main = (await listParts(coordinator)).find(
        (row) => row.assembly?.id === assembly && row.assembly.part === "main",
      )!;
      const root = `decl:${applicationModuleStemV1(main.path)}#${main.name}`;
      // Area entries and an update of the same assembly are one batch: one revision, each entry's result beside the area results.
      const result = await saved(coordinator, {
        operation: "application-write",
        applicationWrite: {
          operations: [
            { kind: "area.create", slug: "tasks", name: "Tasks" },
            { kind: "member.tag", node: assembly as `a:${string}`, area: "tasks" },
            { kind: "member.tag", node: root as `decl:${string}#${string}`, area: "tasks" },
            { kind: "assembly.update", id: assembly, changes: { params: { withRemove: false } } },
          ],
        },
      });
      expect(result.application?.entries).toEqual([
        { index: 0, outcome: "changed", created: ["area:tasks"] },
        { index: 1, outcome: "changed", area: "tasks", rule: "module-default" },
        { index: 2, outcome: "changed", area: "tasks", rule: "tag" },
        { index: 3, outcome: "changed" },
      ]);
      expect(seqOf(running())).toBe(start + 1);
      expect(await readAssembly(coordinator, assembly)).toMatchObject({
        params: { withRemove: false },
      });
      // The catalog reads the tagged record and root as written by it.
      expect(await readAssembly(coordinator, assembly)).toMatchObject({ integrity: "clean" });
      expect(
        (await listParts(coordinator))
          .filter((row) => row.assembly?.id === assembly)
          .map((row) => row.status.integrity),
      ).toEqual(["clean", "clean", "clean"]);
      const { norm } = await adapter.snapshot();
      expect(moduleStatements(norm.files.find((file) => file.path === RECORD)!.nf)).toEqual([]);
    });
    // A cold restart normalizes the saved source from accepted history: the record module reads back with its area.
    await started!.service.close();
    started = undefined;
    started = await startHistorySourcedRuntime(fixture!);
    await waitForServed(started.runtime, start + 1);
    await authoring(running(), async (_coordinator, adapter) => {
      const read = await applicationProjectionAtV1(adapter, await adapter.snapshot());
      if (read.kind !== "projection") throw new Error(JSON.stringify(read));
      expect(read.projection.areas.areas.tasks).toMatchObject({
        row: { name: "Tasks" },
        record: { path: RECORD },
      });
      expect(read.projection.areas.membership[assembly]).toEqual({
        area: "tasks",
        rule: "module-default",
      });
    });
  }, 300_000);
  it("removes an assembly on a dirty draft in one save, then its kept collection after the person answers for its rows", async () => {
    const runtime = running();
    // Every save here loses its live preparation first: the save re-assesses the plan's bytes.
    let replays = 0;
    const lost = (adapter: Adapter): Adapter => ({
      ...adapter,
      async save(plan) {
        replays += 1;
        await adapter.releasePrepared!(plan);
        return adapter.save(plan);
      },
    });
    const collection = await authoring(
      runtime,
      async (coordinator, adapter) => {
        const stale = (await coordinator.observe(KEY)).basis;
        await saved(coordinator, {
          adapter: PATCH_SOURCE_ADAPTER_V3,
          request: {
            patch:
              "*** Begin Patch\n*** Add File: src/Note.ts\n+export const note = 1;\n*** End Patch\n",
          },
        });
        const head = seqOf(runtime);
        const accepted = (await adapter.snapshot()).files;
        // A stale basis refuses before anything is planned or saved.
        expect(
          await change(coordinator, {
            operation: "catalog-assembly-remove",
            assemblyId: created.id,
            basis: stale,
          }),
        ).toMatchObject({ status: "refused", diagnostics: [{ code: "KST_SOURCE_TARGET_STALE" }] });
        expect(seqOf(runtime)).toBe(head);
        // A dirty draft: the removal plans against it and saves its other edit with it.
        expect(
          (
            await change(coordinator, {
              adapter: SOURCE_EDIT_ADAPTER_V2,
              request: {
                files: [
                  {
                    kind: "replace",
                    path: "src/Note.ts",
                    replacements: [{ oldText: "note = 1", newText: "note = 2" }],
                  },
                ],
              },
              draftOnly: true,
            })
          ).status,
        ).toBe("drafted");
        const parts = await listParts(coordinator);
        const kept = parts.find(
          (row) => row.assembly?.id === created.id && row.assembly.part === "collection",
        )!;
        const gone = parts
          .filter((row) => row.assembly?.id === created.id && row.assembly.part !== "collection")
          .map((row) => row.id)
          .sort();
        const removed = await saved(coordinator, {
          operation: "catalog-assembly-remove",
          assemblyId: created.id,
        });
        expect(seqOf(runtime)).toBe(head + 1);
        expect(removed).toMatchObject({
          assembly: { id: created.id },
          draft: { dirty: false },
          removal: {
            collections: [],
            assembly: {
              id: created.id,
              removed: ["main", "record"],
              kept: [{ part: "collection", state: "collection" }],
            },
          },
        });
        expect(removed.instance).toBeUndefined();
        expect([...removed.removal!.instances].sort()).toEqual(gone);
        expect(removed.removal!.routes.length).toBeGreaterThan(0);
        const after = (await adapter.snapshot()).files;
        expect(after.find((file) => file.path === "src/Note.ts")?.source).toBe(
          "export const note = 2;\n",
        );
        expect(after.some((file) => file.path === created.path)).toBe(false);
        expect(accepted.some((file) => file.path === created.path)).toBe(true);
        // The collection part stays a template instance with no assembly backlink.
        const listed = await listInstances(coordinator);
        expect(listed.find((row) => row.id === kept.id)).toMatchObject({
          id: kept.id,
          status: { integrity: "clean" },
        });
        expect(listed.find((row) => row.id === kept.id)!.assembly).toBeUndefined();
        expect(listed.filter((row) => gone.includes(row.id))).toEqual([]);
        return kept;
      },
      { wrap: lost },
    );
    expect(replays).toBe(2);

    // Under removedData "delete" a removed collection with stored rows asks the person; the database read is answered here.
    const rows = {
      id: "removed-data/issues/",
      kind: "removed-data" as const,
      entity: "issues",
      field: "",
      rows: 2,
      options: [{ action: "delete-removed" as const, rows: 2 }],
    };
    const shapeTransition: ProjectShapeTransitionAssessmentV1 = async (target) => ({
      renaming: NO_SHAPE_RENAMES,
      misfits: target.some((entity) => entity.name === "issues") ? [] : [rows],
    });
    let prepared = 0;
    const counted = (adapter: Adapter): Adapter => ({
      ...adapter,
      async prepareBatch(batch, snapshot) {
        prepared += 1;
        return adapter.prepareBatch!(batch, snapshot);
      },
    });
    await authoring(
      runtime,
      async (coordinator, adapter) => {
        const head = seqOf(runtime);
        // Without collections:"remove" an instance that declares one refuses, as an operation and as a batch entry.
        expect(
          await change(coordinator, {
            operation: "catalog-instance-remove",
            instanceId: collection.id,
          }),
        ).toMatchObject({
          status: "refused",
          draft: { dirty: false },
          diagnostics: [
            {
              code: "KST_COLLECTION_UPDATE_NOT_ADDITIVE",
              repair: { params: { reason: "removal", collections: ["issues"] } },
            },
          ],
        });
        expect(
          await change(coordinator, {
            operation: "application-write",
            applicationWrite: { operations: [{ kind: "instance.remove", id: collection.id }] },
          }),
        ).toMatchObject({
          status: "refused",
          diagnostics: [{ code: "KST_COLLECTION_UPDATE_NOT_ADDITIVE" }],
          application: { entries: [{ index: 0, outcome: "refused" }] },
        });
        // The batch removal of a collection with rows asks the person, as the catalog removal does.
        const held = await change(coordinator, {
          operation: "application-write",
          applicationWrite: {
            operations: [{ kind: "instance.remove", id: collection.id, collections: "remove" }],
          },
        });
        expect(held).toMatchObject({
          status: "confirmation-required",
          confirmation: { reasons: [], misfits: [rows] },
        });
        const operationId = held.confirmation!.operationId as `ati1_b3:${string}`;
        const planned = prepared;
        expect(seqOf(runtime)).toBe(head);
        expect((await adapter.snapshot()).files.some((file) => file.path === collection.path)).toBe(
          true,
        );
        // Choosing nothing cancels this attempt: the misfits are asked again and nothing is saved.
        expect(await coordinator.confirm(operationId, {})).toMatchObject({
          status: "confirmation-required",
          confirmation: { misfits: [rows] },
        });
        expect(seqOf(runtime)).toBe(head);
        // Only the person answers misfit rows: the resumed save replays the retained batch inside the save, not through the coordinator's preparation.
        const confirmed = await coordinator.confirm(operationId, {
          [rows.id]: { action: "delete-removed" },
        });
        expect(confirmed).toMatchObject({
          status: "saved",
          application: {
            entries: [
              {
                index: 0,
                outcome: "changed",
                removal: {
                  instances: [collection.id],
                  collections: ["issues"],
                  references: "advisory",
                },
              },
            ],
          },
        });
        expect(prepared).toBe(planned);
        expect(seqOf(runtime)).toBe(head + 1);
        expect((await adapter.snapshot()).files.some((file) => file.path === collection.path)).toBe(
          false,
        );
        expect((await listInstances(coordinator)).some((row) => row.id === collection.id)).toBe(
          false,
        );
      },
      { shapeTransition, wrap: counted },
    );
  }, 300_000);

  it("deletes a LinkedRecords area and its collection once the host part's update drops its section, in one save; the target's stored rows read back", async () => {
    const start = seqOf(running());
    const write = (coordinator: Coordinator, operations: readonly object[]) =>
      change(coordinator, {
        operation: "application-write",
        applicationWrite: { operations } as never,
      });
    await authoring(
      running(),
      async (coordinator) => {
        const detail = (await listParts(coordinator)).find(
          (row) => row.assembly?.id === tasks && row.assembly?.part === "record",
        )!.id;
        const expanded = await write(coordinator, [
          {
            kind: "recipe.expand",
            recipe: "LinkedRecords",
            params: {
              area: "notes",
              collection: "notes",
              fields: [{ name: "body", type: "text", required: true }],
              titleField: "body",
              target: "tasks",
              relation: "task",
              targetDetail: detail,
              // The related list's heading is a literal fill the gate type-checks: before the
              // template annotated `title`, it refused TS2367 at `title !== ""` (live-brief
              // customers-orders trials, 2026-11-26).
              relatedTitle: "Task notes",
            },
          },
        ]);
        expect(expanded, JSON.stringify(expanded)).toMatchObject({ status: "saved" });
        const remove = { kind: "area.delete", area: "notes", collections: "remove" };
        expect(await write(coordinator, [remove])).toMatchObject({
          status: "refused",
          diagnostics: [
            {
              code: "KST_REMOVED_MEMBER_STILL_REFERENCED",
              repair: { params: { updates: [{ kind: "instance.update", id: detail }] } },
            },
          ],
        });
        // The part's detail restated in request form without the appended section.
        const read = (await coordinator.instances(KEY, { kind: "read", id: detail })).result;
        if (read.kind !== "read") throw new Error(JSON.stringify(read));
        type Fill = {
          kind?: string;
          key?: string;
          item?: string;
          fills?: Record<string, Fill>;
          items?: Fill[];
        };
        const requested = (fills: Record<string, Fill>): Record<string, Fill> =>
          Object.fromEntries(
            Object.entries(fills).map(([slot, fill]) => [
              slot,
              fill.kind === "child-list"
                ? {
                    kind: "child-list",
                    items: fill.items!.map((item) => ({
                      key: item.key,
                      template: { library: item.item!.slice("library:".length) },
                      fills: requested(item.fills!),
                    })),
                  }
                : fill.kind === "child-template"
                  ? {
                      kind: "child-template",
                      key: fill.key,
                      template: { library: fill.item!.slice("library:".length) },
                      fills: requested(fill.fills!),
                    }
                  : fill,
            ]),
          );
        const fills = requested(read.instance.record.fills as Record<string, Fill>).detail!;
        expect(
          await write(coordinator, [
            {
              kind: "instance.update",
              id: detail,
              changes: {
                fills: {
                  detail: {
                    ...fills,
                    fills: { ...fills.fills, sections: { kind: "child-list", items: [] } },
                  },
                },
              },
            },
            remove,
          ]),
        ).toMatchObject({
          status: "saved",
          application: {
            entries: [
              { index: 0 },
              { index: 1, removal: { collections: ["notes"], area: { slug: "notes" } } },
            ],
          },
        });
      },
      { shapeTransition: async () => NO_SHAPE_TRANSITION_READ },
    );
    expect(seqOf(running())).toBe(start + 2);
    await waitForServed(running(), start + 2);
    expect(
      (
        JSON.parse((await callServer(running(), "listTasks", [])) as string) as {
          readonly title: string;
        }[]
      )
        .map((row) => row.title)
        .sort(),
    ).toEqual(["first", "second"]);
  }, 300_000);

  it("answers every catalog write on a draft that does not normalize with the refusal a catalog read gives, leaving the draft and the head where they were", async () => {
    const runtime = running();
    await authoring(runtime, async (coordinator) => {
      const part = (await listParts(coordinator)).find((row) => row.assembly?.id === tasks)!;
      const head = seqOf(runtime);
      // A draft-only edit: nothing admits it, so the draft stays dirty and does not normalize.
      const edited = await change(coordinator, {
        adapter: PATCH_SOURCE_ADAPTER_V3,
        request: {
          patch:
            '*** Begin Patch\n*** Add File: src/Broken.ts\n+import { missing } from "./Note";\n+export const broken = missing;\n*** End Patch\n',
        },
        draftOnly: true,
      });
      expect(edited.status, JSON.stringify(edited)).toBe("drafted");
      const before = await coordinator.observe(KEY);
      const fill = {
        template: { library: "RecordList" },
        fills: {},
        placement: { kind: "new-module", path: "src/BrokenList.tsx" },
      } as const;
      const writes: readonly Change[] = [
        { operation: "fill-template", templateFill: fill },
        {
          operation: "fill-template",
          templateFill: {
            blueprint: "CRUD",
            params: { collection: "things", titleField: "title", fields: [TITLE] },
          },
        },
        { operation: "catalog-instance-create-set", templateFills: [fill] },
        { operation: "catalog-instance-remove", instanceId: part.id },
        { operation: "catalog-instance-detach", instanceId: part.id },
        {
          operation: "catalog-instance-update",
          instanceId: part.id,
          catalogChanges: { repair: { kind: "rebind", item: "project:src/Note.ts#note" } },
        },
        { operation: "catalog-assembly-remove", assemblyId: tasks! },
        { operation: "catalog-assembly-detach", assemblyId: tasks! },
      ];
      const refusal = {
        code: "KST_UNRESOLVED_IMPORT",
        fault: "user",
        message: expect.stringContaining('import "missing" from "./Note'),
        repair: { id: "fix-import", params: expect.objectContaining({ name: "missing" }) },
      };
      for (const write of writes) {
        const result = await change(coordinator, write);
        expect(result, write.operation).toMatchObject({
          status: "refused",
          draft: before.draft,
          diagnostics: [refusal],
        });
      }
      for (const query of [{ kind: "list" }, { kind: "assembly-list" }] as const)
        expect((await coordinator.instances(KEY, query)).result).toMatchObject({
          kind: "refused",
          diagnostics: [refusal],
        });
      expect(seqOf(runtime)).toBe(head);
      expect((await coordinator.observe(KEY)).files).toEqual(before.files);
    });
  }, 300_000);

  it("runs one application_write entry where a batch cannot: a create joins a dirty draft, a normal update refuses it, and a detach saves on a clean draft", async () => {
    const routed = (coordinator: Coordinator, operation: object) =>
      change(coordinator, {
        operation: "application-write",
        routable: true,
        applicationWrite: ownApplicationWriteRequestV1(
          { operations: [operation] },
          { routable: true },
        ),
      });
    await authoring(running(), async (coordinator, adapter) => {
      const start = seqOf(running());
      expect(
        (
          await change(coordinator, {
            adapter: PATCH_SOURCE_ADAPTER_V3,
            request: {
              patch:
                "*** Begin Patch\n*** Add File: src/RoutedNote.ts\n+export const routedNote = 1;\n*** End Patch\n",
            },
            draftOnly: true,
          })
        ).status,
      ).toBe("drafted");
      const create = await routed(coordinator, {
        kind: "instance.create",
        template: { library: "Collection" },
        fills: {
          name: { kind: "literal", value: "routed" },
          fields: { kind: "literal", value: { name: { type: "text", required: true } } },
          title: { kind: "literal", value: "name" },
        },
        placement: { kind: "new-module", path: "src/routed.ts" },
      });
      expect(create, JSON.stringify(create)).toMatchObject({
        status: "drafted",
        routed: "instance.create",
        template: { name: expect.any(String) },
      });
      expect(seqOf(running())).toBe(start);
      const id = create.template!.instance;
      expect(await routed(coordinator, { kind: "instance.update", id, changes: {} })).toMatchObject(
        {
          status: "refused",
          routed: "instance.update",
          diagnostics: [{ code: "KST_WORKING_DRAFT_PENDING" }],
        },
      );
      await saved(coordinator, { operation: "accept-draft" });
      expect(seqOf(running())).toBe(start + 1);
      // The draft's edit and the routed create saved as one revision.
      expect(await sourceOf(adapter, "src/RoutedNote.ts")).toContain("routedNote");
      expect(await sourceOf(adapter, "src/routed.ts")).toContain("routed");
      expect((await listInstances(coordinator)).map((row) => row.id)).toContain(id);

      // On a clean draft a batch update that changes nothing reads unchanged and saves nothing. The
      // first prints the created module in its update form, so it saves.
      const noChange = () => routed(coordinator, { kind: "instance.update", id, changes: {} });
      expect((await noChange()).status).toBe("saved");
      const head = seqOf(running());
      expect((await noChange()).status).toBe("unchanged");
      expect(seqOf(running())).toBe(head);
      // A create outside the writable paths refuses alike on the tool's operation and on a batch.
      const outside = {
        template: { library: "Collection" },
        fills: {
          name: { kind: "literal", value: "elsewhere" },
          fields: { kind: "literal", value: { name: { type: "text", required: true } } },
          title: { kind: "literal", value: "name" },
        },
        placement: { kind: "new-module", path: "karst-programs/elsewhere.ts" },
      };
      const refusal = {
        status: "refused",
        diagnostics: [
          {
            code: "KST_SOURCE_REQUEST_INVALID",
            message: "The catalog change names source outside its project target",
          },
        ],
      };
      expect(
        await change(coordinator, { operation: "fill-template", templateFill: outside as never }),
      ).toMatchObject(refusal);
      expect(await routed(coordinator, { kind: "instance.create", ...outside })).toMatchObject(
        refusal,
      );
      const before = seqOf(running());
      const detached = await routed(coordinator, { kind: "instance.detach", id });
      expect(detached, JSON.stringify(detached)).toMatchObject({
        status: "saved",
        routed: "instance.detach",
        instance: id,
      });
      expect(seqOf(running())).toBe(before + 1);
      expect((await listInstances(coordinator)).map((row) => row.id)).not.toContain(id);
      expect(await sourceOf(adapter, "src/routed.ts")).toContain("routed");
    });
  }, 300_000);

  it("repairs an aggregate column over a plain link field by the refusal's steps: the relationship's field add, a data_update backfill of the saved rows, and the resent update, after which the row's total reads back", async () => {
    const agent = await openAgent(fixture!.project);
    let calls = 0;
    const send = async (name: string, args: object): Promise<Record<string, any>> =>
      agent.call(name, args, 0x3000 + ++calls);
    const served = async () => {
      await waitForServed(running(), seqOf(running()));
      return running();
    };
    try {
      await send("load_tools", { groups: ["data", "template-instances"] });
      const made = await send("application_write", {
        operations: [
          {
            kind: "assembly.create",
            blueprint: "CRUD",
            params: {
              collection: "clients",
              fields: [{ name: "name", type: "text", required: true }],
              titleField: "name",
              withRecordPage: false,
            },
          },
          {
            kind: "collection.create",
            name: "orders",
            fields: [
              { name: "total", type: "number", required: true },
              { name: "clientId", type: "text", required: true },
            ],
          },
        ],
      });
      expect(made.status, JSON.stringify(made)).toBe("saved");
      await served();
      const main = made.entries[0].assembly.parts.main.id as string;
      const client = (
        await send("data_create", { collection: "clients", data: [{ name: "Priya" }] })
      ).ids[0] as string;
      // The model stored the client's id in the plain field.
      expect(
        await send("data_create", {
          collection: "orders",
          data: [{ total: 185, clientId: client }],
        }),
      ).toMatchObject({ outcome: "created" });
      const read = await send("template_instance_read", { id: main });
      const list = read.instance.record.fills.list as { key: string };
      const column = (parentField: string) => ({
        operations: [
          {
            kind: "instance.update",
            id: main,
            changes: {
              fills: {
                list: {
                  kind: "child-template",
                  key: list.key,
                  template: { library: "RecordList" },
                  fills: {
                    aggregateColumns: {
                      kind: "literal",
                      value: [
                        {
                          key: "orderTotal",
                          header: "Order total",
                          relatedCollection: "orders",
                          parentField,
                          aggregate: "sum",
                          valueField: "total",
                        },
                      ],
                    },
                  },
                },
              },
            },
          },
        ],
      });
      const refused = await send("application_write", column("clientId"));
      const message = refused.diagnostics?.[0]?.message as string;
      expect(message, JSON.stringify(refused)).toContain(
        "no collection has a relationship to clients. orders.clientId is a text field, not a relationship, and cannot change type. In order: 1.",
      );
      // Step 1: the operation as the message gives it.
      const add = JSON.parse(/operation (\{.*?\}\]\})\. 2\./u.exec(message)![1]!);
      expect(add.fields).toEqual([
        { name: "clientLink", type: "relationship", collection: "clients" },
      ]);
      const added = await send("application_write", { operations: [add] });
      expect(added.status, JSON.stringify(added)).toBe("saved");
      await served();
      // Step 2: the saved row has no link until a data_update fills it; a fill of empty values runs at once.
      expect(message).toContain(
        'data_update orders where clientId equals that client\'s id or name, with data {"clientLinkId":"<that client\'s id>"}',
      );
      const filled = await send("data_update", {
        collection: "orders",
        where: { clientId: { equals: client } },
        data: { clientLinkId: client },
      });
      expect(filled, JSON.stringify(filled)).toMatchObject({ outcome: "completed" });
      // Step 3: the resent update saves, and the column's rollup totals the row.
      expect(message).toContain('3. Resend this instance.update with parentField "clientLinkId".');
      const resent = await send("application_write", column("clientLinkId"));
      expect(resent.status, JSON.stringify(resent)).toBe("saved");
      const probe = await send("apply_patch", {
        patch: `*** Begin Patch\n*** Add File: src/TotalsProbe.tsx\n${TOTALS_PROBE.trimEnd()
          .split("\n")
          .map((line) => `+${line}`)
          .join("\n")}\n*** End Patch\n`,
      });
      expect(probe.status, JSON.stringify(probe)).toBe("saved");
      const totals = JSON.parse(
        (await callServer(await served(), "orderTotals", [])) as string,
      ) as readonly { readonly id: string; readonly _rollups: unknown }[];
      expect(totals.find((row) => row.id === client)).toMatchObject({
        _rollups: { orderTotal: 185 },
      });
    } finally {
      agent.close();
    }
  }, 300_000);

  // BUGS #6490: a create-stamped date takes no `required` (`invalid-stamp`), so a source edit
  // that makes it required refuses with that coded reason through the project adapter's gate,
  // before and after the collection holds a record; nothing saves and the record reads back.
  it("refuses a source edit making a create-stamped date required with KST_COLLECTION_DECLARATIONS_INVALID, with and without stored records", async () => {
    const agent = await openAgent(fixture!.project);
    let calls = 0;
    const send = async (name: string, args: object): Promise<Record<string, any>> =>
      agent.call(name, args, 0x5000 + ++calls);
    try {
      await send("load_tools", { groups: ["data"] });
      const made = await send("application_write", {
        operations: [
          {
            kind: "assembly.create",
            blueprint: "CRUD",
            params: {
              collection: "plants",
              fields: [
                { name: "name", type: "text", required: true },
                { name: "createdAt", type: "date", stampWhen: "create" },
              ],
              titleField: "name",
              withRecordPage: false,
            },
          },
        ],
      });
      expect(made.status, JSON.stringify(made)).toBe("saved");
      await waitForServed(running(), seqOf(running()));
      const path = "src/server/plants.ts";
      const stamp = 'createdAt: { stampWhen: "create", type: "date" }';
      const required = (records: number) =>
        authoring(running(), async (coordinator, adapter) => {
          const head = seqOf(running());
          const source = (await adapter.snapshot()).files.find((file) => file.path === path);
          expect(source?.source).toContain(stamp);
          const edited = await change(coordinator, {
            adapter: SOURCE_EDIT_ADAPTER_V2,
            request: {
              files: [
                {
                  kind: "replace",
                  path,
                  replacements: [
                    {
                      oldText: stamp,
                      newText: 'createdAt: { stampWhen: "create", type: "date", required: true }',
                    },
                  ],
                },
              ],
            },
          });
          expect(edited, `${records} records: ${JSON.stringify(edited)}`).toMatchObject({
            status: "drafted",
            diagnostics: [
              {
                code: "KST_COLLECTION_DECLARATIONS_INVALID",
                fault: "user",
                message: expect.stringContaining(
                  'field "createdAt" has stampWhen "create", which sets it on create: remove its required and default',
                ),
                repair: {
                  id: "fix-collection-decl",
                  params: { reason: "invalid-stamp", collection: "plants", field: "createdAt" },
                },
              },
            ],
          });
          expect(edited.diagnostics).toHaveLength(1);
          expect(seqOf(running())).toBe(head);
        });
      await required(0);
      expect(
        await send("data_create", { collection: "plants", data: [{ name: "Fern" }] }),
      ).toMatchObject({ outcome: "created" });
      await required(1);
      const found = await send("data_find", { collection: "plants" });
      expect(found, JSON.stringify(found)).toMatchObject({ rowCount: 1, rows: [{ name: "Fern" }] });
      // The record keeps the stamp its create wrote.
      expect(found.rows[0].createdAt).toEqual(expect.any(String));
    } finally {
      agent.close();
    }
  }, 300_000);

  // Sweep17 terra bike: `usedAt` with stampWhen "create" added to a collection with a record
  // saved silently, and the record dropped out of every month filter.
  it("notes KST_STAMPED_DATE_LEFT_EMPTY with the backfill order when a field add or a declaration edit gives a date a stamp rule over stored records", async () => {
    const agent = await openAgent(fixture!.project);
    let calls = 0;
    const send = async (name: string, args: object): Promise<Record<string, any>> =>
      agent.call(name, args, 0x6000 + ++calls);
    const notices = (result: Record<string, any>) =>
      ((result.diagnostics ?? []) as Record<string, any>[]).filter(
        (row) => row.code === "KST_STAMPED_DATE_LEFT_EMPTY",
      );
    const steps = (field: string, where: string) =>
      'If that record needs a date (data_update refuses a "create" date): ' +
      `1. Edit the collection's declaration with source_edit so ${field} has no stampWhen. ` +
      `2. Then call data_find with collection "plants" and where ${where}, and set ${field} on each record it lists with data_update by id; when one date suits every record, one data_update with that where sets them all (up to 50 records). ` +
      '3. Edit the declaration again to put back stampWhen: "create"; the records keep their dates. ' +
      "Check: data_find with that where lists no record.";
    try {
      await send("load_tools", { groups: ["data"] });
      // The previous case left one plants record, Fern.
      const added = await send("application_write", {
        operations: [
          {
            kind: "collection.field.add",
            collection: "plants",
            fields: [
              { name: "usedAt", type: "date", stampWhen: "create" },
              { name: "seenAt", type: "date" },
            ],
          },
        ],
      });
      expect(added.status, JSON.stringify(added)).toBe("saved");
      expect(notices(added)).toEqual([
        {
          code: "KST_STAMPED_DATE_LEFT_EMPTY",
          fault: "user",
          message:
            'Saved. usedAt of collection plants has stampWhen "create", which dates only the records created from now on: 1 plants record has no usedAt, and a where on usedAt (a days or months window) leaves it out. ' +
            steps("usedAt", '{"usedAt":{"exists":false}}'),
          repair: {
            id: "backfill-stamped-date",
            params: { collection: "plants", field: "usedAt", stampWhen: "create", rows: 1 },
          },
        },
      ]);
      await waitForServed(running(), seqOf(running()));
      const path = "src/server/plants.ts";
      const plain = 'seenAt: { type: "date" }';
      const stamped = await authoring(
        running(),
        async (coordinator, adapter) => {
          const source = (await adapter.snapshot()).files.find((file) => file.path === path);
          expect(source?.source).toContain(plain);
          return change(coordinator, {
            adapter: SOURCE_EDIT_ADAPTER_V2,
            request: {
              files: [
                {
                  kind: "replace",
                  path,
                  replacements: [
                    { oldText: plain, newText: 'seenAt: { stampWhen: "create", type: "date" }' },
                  ],
                },
              ],
            },
          });
        },
        { shapeTransition: "runtime" },
      );
      expect(stamped.status, JSON.stringify(stamped)).toBe("saved");
      expect(notices(stamped)).toEqual([
        expect.objectContaining({
          message:
            'Saved. seenAt of collection plants has stampWhen "create", which dates only the records created from now on: 1 plants record has no seenAt, and a where on seenAt (a days or months window) leaves it out. ' +
            steps("seenAt", '{"seenAt":{"exists":false}}'),
          repair: {
            id: "backfill-stamped-date",
            params: { collection: "plants", field: "seenAt", stampWhen: "create", rows: 1 },
          },
        }),
      ]);
      // A conditional rule's date is writable: the printed data_update fills it at once. The
      // agent's clean draft is at the basis the edit above moved past: discarding it takes the head.
      await send("discard_draft", { target: { kind: "project" } });
      const status = await send("application_write", {
        operations: [
          {
            kind: "collection.field.add",
            collection: "plants",
            fields: [{ name: "status", type: "enum", values: ["Open", "Done"] }],
          },
        ],
      });
      expect(status.status, JSON.stringify(status)).toBe("saved");
      expect(notices(status)).toEqual([]);
      await send("data_update", {
        collection: "plants",
        where: { name: { equals: "Fern" } },
        data: { status: "Done" },
      });
      const done = await send("application_write", {
        operations: [
          {
            kind: "collection.field.add",
            collection: "plants",
            fields: [{ name: "doneAt", type: "date", stampWhen: { status: "Done" } }],
          },
        ],
      });
      expect(done.status, JSON.stringify(done)).toBe("saved");
      const where = { status: { equals: "Done" }, doneAt: { exists: false } };
      expect(notices(done)).toEqual([
        {
          code: "KST_STAMPED_DATE_LEFT_EMPTY",
          fault: "user",
          message:
            'Saved. doneAt of collection plants has stampWhen {"status":"Done"}, which dates a record only when status changes to "Done" from now on: 1 plants record whose status is already "Done" has no doneAt, and a where on doneAt (a days or months window) leaves it out. ' +
            `If that record needs a date, call data_find with collection "plants" and where ${JSON.stringify(where)}, and set doneAt on each record it lists with data_update by id; when one date suits every record, one data_update with that where sets them all (up to 50 records). Filling an empty date runs at once. ` +
            "Check: data_find with that where lists no record.",
          repair: {
            id: "backfill-stamped-date",
            params: {
              collection: "plants",
              field: "doneAt",
              stampWhen: { status: "Done" },
              rows: 1,
            },
          },
        },
      ]);
      await waitForServed(running(), seqOf(running()));
      const filled = await send("data_update", {
        collection: "plants",
        where,
        data: { doneAt: "2026-12-01" },
      });
      expect(JSON.stringify(filled)).toContain("completed");
      const left = await send("data_find", { collection: "plants", where });
      expect(left, JSON.stringify(left)).toMatchObject({ rowCount: 0 });
    } finally {
      agent.close();
    }
  }, 300_000);

  // A multiple enum's field add reaches the rules its declaration edit does: an added value saves,
  // a rename maps each stored set unasked, and a removed value a set holds asks the person, who may
  // drop it from the sets (remove-value); another `multiple` refuses as a retype (design D1).
  it("changes a multiple enum's values by field add: append, rename and a held removal answered with remove-value; a retype refuses", async () => {
    const agent = await openAgent(fixture!.project);
    let calls = 0;
    const send = async (name: string, args: object): Promise<Record<string, any>> =>
      agent.call(name, args, 0x7000 + ++calls);
    const sets = async () =>
      (
        (await send("data_find", { collection: "expenses" })).rows as {
          readonly title: string;
          readonly sharedBy: readonly string[] | null;
        }[]
      )
        .map((row) => `${row.title} ${JSON.stringify(row.sharedBy)}`)
        .sort();
    const field = (extra: object) => ({
      kind: "collection.field.add",
      collection: "expenses",
      fields: [{ name: "sharedBy", type: "enum", ...extra }],
    });
    const write = (coordinator: Coordinator, operations: readonly object[]) =>
      change(coordinator, {
        operation: "application-write",
        applicationWrite: { operations } as never,
      });
    try {
      await send("load_tools", { groups: ["data"] });
      const made = await send("application_write", {
        operations: [
          {
            kind: "assembly.create",
            blueprint: "CRUD",
            params: {
              collection: "expenses",
              fields: [
                { name: "title", type: "text", required: true },
                { name: "sharedBy", type: "enum", values: ["Ana", "Ben", "Dev"], multiple: true },
              ],
              titleField: "title",
              withRecordPage: false,
            },
          },
        ],
      });
      expect(made.status, JSON.stringify(made)).toBe("saved");
      await waitForServed(running(), seqOf(running()));
      expect(
        await send("data_create", {
          collection: "expenses",
          data: [
            { title: "Rent", sharedBy: ["Ana", "Ben"] },
            { title: "Food", sharedBy: ["Ben", "Dev"] },
            { title: "Gym", sharedBy: ["Dev"] },
          ],
        }),
      ).toMatchObject({ outcome: "created" });
      // The filter bar's URL picks sharedBy=Ana&sharedBy=Ben read back as this where
      // (filterBarQueryWhere, catalog test/multiple-enum.test.tsx); the list loader's find, through
      // filterBarWhere, matches each record whose set holds either value.
      const probe = await send("apply_patch", {
        patch: `*** Begin Patch\n*** Add File: src/SharedByProbe.tsx\n${SHARED_BY_PROBE.trimEnd()
          .split("\n")
          .map((line) => `+${line}`)
          .join("\n")}\n*** End Patch\n`,
      });
      expect(probe.status, JSON.stringify(probe)).toBe("saved");
      await waitForServed(running(), seqOf(running()));
      const filtered = JSON.parse(
        (await callServer(running(), "sharedByRows", [
          { and: [{ sharedBy: { includes_any: ["Ana", "Ben"] } }] },
        ])) as string,
      ) as readonly { readonly title: string }[];
      expect(filtered.map((row) => row.title).sort()).toEqual(["Food", "Rent"]);
      await authoring(
        running(),
        async (coordinator) => {
          const appended = await write(coordinator, [
            field({ values: ["Ana", "Ben", "Dev", "Eve"], multiple: true }),
          ]);
          expect(appended, JSON.stringify(appended)).toMatchObject({ status: "saved" });
        },
        { shapeTransition: "runtime" },
      );
      await waitForServed(running(), seqOf(running()));
      await authoring(
        running(),
        async (coordinator) => {
          const renamed = await write(coordinator, [
            field({ values: ["Ana", "Bea", "Dev", "Eve"], rename: { Ben: "Bea" } }),
          ]);
          expect(renamed, JSON.stringify(renamed)).toMatchObject({ status: "saved" });
        },
        { shapeTransition: "runtime" },
      );
      await waitForServed(running(), seqOf(running()));
      expect(await sets()).toEqual(['Food ["Bea","Dev"]', 'Gym ["Dev"]', 'Rent ["Ana","Bea"]']);
      await authoring(
        running(),
        async (coordinator) => {
          const head = seqOf(running());
          const retyped = await write(coordinator, [
            field({ values: ["Ana", "Bea", "Dev", "Eve"], multiple: false }),
          ]);
          expect(retyped, JSON.stringify(retyped)).toMatchObject({
            status: "refused",
            diagnostics: [
              {
                code: "KST_COLLECTION_FIELD_ADD_REFUSED",
                message: expect.stringContaining(
                  'this field add makes expenses field sharedBy a single enum; it is declared a multiple enum, and a stored value keeps its form, so single values go in a new field. In order: 1. Leave multiple out of the entry for sharedBy, and add the single enum as a new optional field with collection.field.add, such as {"name":"sharedBySingle"',
                ),
                repair: { params: { collection: "expenses", field: "sharedBy" } },
              },
            ],
          });
          const held = await write(coordinator, [
            field({ values: ["Ana", "Bea", "Eve"], remove: ["Dev"] }),
          ]);
          expect(held, JSON.stringify(held)).toMatchObject({
            status: "confirmation-required",
            confirmation: {
              misfits: [
                {
                  kind: "enum",
                  entity: "expenses",
                  field: "sharedBy",
                  value: "Dev",
                  rows: 2,
                  options: expect.arrayContaining([
                    expect.objectContaining({ action: "remove-value" }),
                  ]),
                },
              ],
            },
          });
          expect(seqOf(running())).toBe(head);
          const misfit = held.confirmation!.misfits![0]!;
          const confirmed = await coordinator.confirm(
            held.confirmation!.operationId as `ati1_b3:${string}`,
            { [misfit.id]: { action: "remove-value" } },
          );
          expect(confirmed, JSON.stringify(confirmed)).toMatchObject({ status: "saved" });
        },
        { shapeTransition: "runtime" },
      );
      await waitForServed(running(), seqOf(running()));
      expect(await sets()).toEqual(['Food ["Bea"]', "Gym null", 'Rent ["Ana","Bea"]']);
    } finally {
      agent.close();
    }
  }, 300_000);
});

/** The rows of a RecordList over `expenses` for the filter bar's `filters`, found as its loader finds them. */
const SHARED_BY_PROBE = `import { find } from "karst/db";
import { filterBarWhere } from "karst/catalog/logic";
export async function sharedByRows(filters: Readonly<Record<string, unknown>>): Promise<string> {
  "use server";
  return JSON.stringify(await find({ collection: "expenses", where: { and: [filterBarWhere(filters)] } as {} }));
}
export default function SharedByProbe() {
  return <button onClick={async () => { await sharedByRows({}); }}>shared by</button>;
}
`;

/** The rollup a RecordList prints for the aggregate column over `clientLinkId`, called as its loader calls it. */
const TOTALS_PROBE = `import { find } from "karst/db";
export async function orderTotals(): Promise<string> {
  "use server";
  return JSON.stringify(
    await find({ collection: "clients", rollups: { orderTotal: { from: "orders", on: "clientLinkId", sum: "total" } } }),
  );
}
export default function TotalsProbe() {
  return <button onClick={async () => { await orderTotals(); }}>totals</button>;
}
`;
