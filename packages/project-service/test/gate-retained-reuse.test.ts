/**
 * Differential check of the gate's retained per-module results. One real project runtime takes an
 * edit sequence (a CRUD assembly, a new module, text, attribute and declaration edits, a server
 * function and its body, a second assembly with its routes and collection, a collection field, an
 * App text edit, a module-scope signal through an imported createSignal alias that becomes a
 * wrapper, and a removed module) while an auditing work sink is installed: every result the
 * gate takes from retained state is reported with the same result derived without that state
 * (`workAudit`), and each pair must be equal. Each audited reuse must occur in the sequence.
 * Last, two application writes on one adapter: the second reads the projection the first's reply
 * derived at the same accepted revision instead of deriving it again.
 *
 * @isolated-worker: it spies on the project source adapter factory and installs the process-global
 * work sink, so no other file may share its worker.
 */
import { rm } from "node:fs/promises";
import { afterAll, expect, it, vi } from "vitest";
import { libraryTemplateRecords } from "@karst/catalog/template-tables";
import {
  catalogRecordResolverOfHistoryV1,
  normalizeProjectSourcesForDerive,
  acceptedSourceAuthorImportableMembership,
} from "@karst/authoring/program-admission";
import { SOURCE_EDIT_ADAPTER_V2 } from "@karst/authoring-surface/source-format-adapters";
import { isCanonicalProjectModulePath } from "@karst/nf-core";
import { nfIdTableOf } from "../../client-compiler/src/compile/declaration-job.js";
import { applicationProjectionAtV1 } from "../src/application-write.js";
import { STATIC_SESSION_CATALOG_VALUES_V1 } from "../src/session-catalog-values.js";
import { createProjectCatalogServing } from "../src/catalog-serving.js";
import { createProjectTemplateFillerV1 } from "../src/program-template-fill.js";
import * as projectSourceTargets from "../src/project-source-target.js";
import {
  createProjectSourceTargetAdapterV1,
  readProjectAcceptedNormV1,
} from "../src/project-source-target.js";
import type { ProjectRuntimeState } from "../src/runtime.js";
import {
  createSourceTargetAuthoringCoordinatorV1,
  createMemorySourceTargetAuthoringBackingV1,
  type SourceTargetAuthoringRequestV1,
} from "../src/source-target-authoring.js";
import {
  HOME_PAGE_PATH,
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

type Coordinator = ReturnType<typeof createSourceTargetAuthoringCoordinatorV1>;
type Adapter = ReturnType<typeof createProjectSourceTargetAdapterV1>;
type Change = Omit<SourceTargetAuthoringRequestV1, "invocationId" | "attachmentKey">;

const KEY = "reuse";
let invocations = 0;
const saved = async (coordinator: Coordinator, request: Change) => {
  const result = await coordinator.mutate({
    ...request,
    invocationId: `ati1_b3:${(++invocations).toString(16).padStart(32, "0")}`,
    attachmentKey: KEY,
  });
  expect(result.status, JSON.stringify(result)).toBe("saved");
  return result;
};
const write = (path: string, source: string): Change => ({
  adapter: SOURCE_EDIT_ADAPTER_V2,
  request: { files: [{ kind: "write", path, source }] },
});
const replace = (path: string, oldText: string, newText: string): Change => ({
  adapter: SOURCE_EDIT_ADAPTER_V2,
  request: { files: [{ kind: "replace", path, replacements: [{ oldText, newText }] }] },
});
const remove = (path: string): Change => ({
  adapter: SOURCE_EDIT_ADAPTER_V2,
  request: { files: [{ kind: "delete", path }] },
});

// A declaration row's NF id lookup is a function over its table: equal tables are equal lookups.
expect.addEqualityTesters([
  (left: unknown, right: unknown) => {
    if (typeof left !== "function" || typeof right !== "function") return undefined;
    if (left === right) return true;
    const leftTable = nfIdTableOf(left as never);
    const rightTable = nfIdTableOf(right as never);
    if (leftTable === undefined || rightTable === undefined) return false;
    return JSON.stringify(leftTable) === JSON.stringify(rightTable);
  },
]);

interface AuditV1 {
  readonly name: string;
  readonly step: string;
  readonly failure?: string;
}
const audits: AuditV1[] = [];
/** Calls of each work span. */
const spans = new Map<string, number>();
let step = "start";
const global = globalThis as { __karstWorkSinkV1?: unknown };
global.__karstWorkSinkV1 = {
  count: () => {},
  span: (name: string) => spans.set(name, (spans.get(name) ?? 0) + 1),
  mark: () => {},
  audit: (name: string, reused: unknown, rebuilt: unknown) => {
    try {
      expect(reused).toEqual(rebuilt);
      audits.push({ name, step });
    } catch (error) {
      audits.push({ name, step, failure: String(error).slice(0, 4000) });
    }
  },
};

const deliveries = new WeakMap<
  object,
  Parameters<typeof createProjectSourceTargetAdapterV1>[0]["deliver"]
>();
const createAdapter = projectSourceTargets.createProjectSourceTargetAdapterV1;
const runtimeAdapters = vi
  .spyOn(projectSourceTargets, "createProjectSourceTargetAdapterV1")
  .mockImplementation((input) => {
    if (!deliveries.has(input.host)) deliveries.set(input.host, input.deliver);
    return createAdapter(input);
  });

/** The runtime's project source target with its real template filler, as an agent's tools reach it. */
async function authoring<T>(
  runtime: ProjectRuntimeState,
  use: (coordinator: Coordinator, adapter: Adapter) => Promise<T>,
): Promise<T> {
  const session = runtime.session;
  if (session.kind !== "ready") throw new Error("No project session");
  let result: T | undefined;
  await session.useAuthoring(async (final) => {
    const deliver = deliveries.get(final.host);
    if (deliver === undefined) throw new Error("The runtime built no project source adapter");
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
      const adapter = createProjectSourceTargetAdapterV1({
        entryModule: "src/app.tsx",
        host: final.host,
        history: session.acceptedHistory,
        derivationContext: final.derivationContext,
        deliver,
        templates: filler,
      });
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

const TITLE = { name: "title", type: "text" };
const FIELDS = [TITLE, { name: "status", type: "enum", values: ["open", "closed"] }];
const PANEL = `export function Panel() {
  return <section><h2>Orders</h2><p class="lead">Body</p></section>;
}
`;
const OPS = `export async function countOrders(): Promise<number> {
  "use server";
  return 1;
}
export function Counter() {
  return <button onClick={async () => { await countOrders(); }}>count</button>;
}
`;

const SIGNAL_ALIAS = `import { createSignal } from "solid-js";
export const make = createSignal;
`;
const SIGNAL_USE = `import { make } from "./sig";
const [count, setCount] = make(0);
export function Clicks() {
  return <button onClick={() => setCount(count() + 1)}>{count()}</button>;
}
`;

let fixture: HistorySourcedFixture | undefined;
let started: Awaited<ReturnType<typeof startHistorySourcedRuntime>> | undefined;
afterAll(async () => {
  delete global.__karstWorkSinkV1;
  runtimeAdapters.mockRestore();
  await started?.service.close();
  if (fixture !== undefined) await rm(fixture.root, { recursive: true, force: true });
});

it("every retained gate result equals its rebuild over an edit sequence", async () => {
  fixture = await historySourcedFixture({ opening: true });
  await installTestBuiltCatalog(fixture.root);
  fixture.installed = await installTestDependencies(fixture.root, TEST_KARST_SOLID_PEER_EDGES);
  started = await startHistorySourcedRuntime(fixture);
  await waitForServed(started.runtime, 0);
  let seq = 0;
  const edit = async (name: string, change: (adapter: Adapter) => Promise<Change> | Change) => {
    step = name;
    const result = await authoring(started!.runtime, async (coordinator, adapter) =>
      saved(coordinator, await change(adapter)),
    );
    await waitForServed(started!.runtime, ++seq);
    return result;
  };
  /** A candidate the gate refuses after it derived its facts: the head stays where it was. */
  const refused = async (name: string, change: Change) => {
    step = name;
    const result = await authoring(started!.runtime, (coordinator) =>
      coordinator.mutate({
        ...change,
        invocationId: `ati1_b3:${(++invocations).toString(16).padStart(32, "0")}`,
        attachmentKey: KEY,
      }),
    );
    expect(result.status, JSON.stringify(result)).not.toBe("saved");
    const session = started!.runtime.session;
    if (session.kind !== "ready") throw new Error("No project session");
    expect(session.acceptedSnapshot().head.seq).toBe(seq);
  };
  const homeSource = async (adapter: Adapter) =>
    (await adapter.snapshot()).files.find((file) => file.path === HOME_PAGE_PATH)!.source;

  const crud = await edit("crud-assembly", () => ({
    operation: "fill-template",
    templateFill: {
      blueprint: "CRUD",
      params: {
        collection: "issues",
        titleField: "title",
        withRecordPage: true,
        fields: [TITLE],
      },
    },
  }));
  await edit("new-module", () => write("src/panel.tsx", PANEL));
  await edit("text", () => replace("src/panel.tsx", "<h2>Orders</h2>", "<h2>Open orders</h2>"));
  await edit("attribute", () => replace("src/panel.tsx", 'class="lead"', 'class="lead wide"'));
  await edit("new-declaration", () =>
    replace(
      "src/panel.tsx",
      "export function Panel() {",
      "export function Badge() {\n  return <b>new</b>;\n}\nexport function Panel() {",
    ),
  );
  // A stylesheet edit keeps every module: the next head's roster is over the same modules.
  await edit("stylesheet", () =>
    write(
      "src/app.css",
      '@import "tailwindcss";\n@import "karst/catalog/theme.css";\n\nmain { margin: 0; }\n',
    ),
  );
  await edit("server-function", () => write("src/ops.tsx", OPS));
  // Source text evaluation in a compiled server function: refused after the candidate's roster.
  await refused("refused-candidate", replace("src/ops.tsx", "return 1;", 'return eval("1");'));
  await edit("server-function-body", () => replace("src/ops.tsx", "return 1;", "return 2;"));
  await edit("home-text", async (adapter) => {
    const source = await homeSource(adapter);
    const text = /<h1[^>]*>([^<]+)<\/h1>|>([A-Za-z][A-Za-z ]+)</u.exec(source);
    // The empty starter's `<main>` holds no text: the edit gives it some.
    const empty = /<main([^>]*) \/>/u.exec(source);
    if (text === null && empty !== null)
      return replace(HOME_PAGE_PATH, empty[0], `<main${empty[1]}>Edited</main>`);
    if (text === null) throw new Error(`No JSX text in ${HOME_PAGE_PATH}:\n${source}`);
    return replace(HOME_PAGE_PATH, text[0], text[0].replace(/[A-Za-z]+/u, "Edited"));
  });
  await edit("home-attribute", async (adapter) => {
    const source = await homeSource(adapter);
    const attribute = /class="([^"]+)"/u.exec(source);
    if (attribute === null) throw new Error(`No class attribute in ${HOME_PAGE_PATH}:\n${source}`);
    return replace(HOME_PAGE_PATH, attribute[0], `class="${attribute[1]} edited"`);
  });
  await edit("routes-and-collection", () => ({
    operation: "fill-template",
    templateFill: {
      blueprint: "CRUD",
      params: {
        collection: "tasks",
        titleField: "name",
        fields: [{ name: "name", type: "text", required: true }],
      },
    },
  }));
  if (crud.assembly === undefined) throw new Error(JSON.stringify(crud));
  const assemblyId = crud.assembly.id;
  await edit("collection-field", () => ({
    operation: "catalog-assembly-update",
    assemblyId,
    catalogChanges: {
      params: { fields: FIELDS },
    },
  }));
  // The importer's tuple is a signal through the alias, then an ordinary declaration once the alias
  // becomes a wrapper.
  await edit("signal-alias", () => ({
    adapter: SOURCE_EDIT_ADAPTER_V2,
    request: {
      files: [
        { kind: "write", path: "src/sig.ts", source: SIGNAL_ALIAS },
        { kind: "write", path: "src/use.tsx", source: SIGNAL_USE },
      ],
    },
  }));
  await edit("signal-alias-wrapper", () =>
    replace(
      "src/sig.ts",
      "export const make = createSignal;",
      "export function make(value: number) {\n  return createSignal(value);\n}",
    ),
  );
  await edit("removed-module", () => remove("src/panel.tsx"));

  // Application projection reuse: an adapter's last projection serves the same accepted basis,
  // roster, routing and NF object, and the host serves one frozen NF object per accepted revision.
  step = "application-projection";
  const derivations = () => spans.get("project-service.application-projection.derive") ?? 0;
  await authoring(started!.runtime, async (coordinator, adapter) => {
    const at = async (reader: Parameters<typeof applicationProjectionAtV1>[0] = adapter) => {
      const snapshot = await adapter.snapshot();
      const read = await applicationProjectionAtV1(reader, snapshot);
      if (read.kind !== "projection") throw new Error(JSON.stringify(read));
      return { projection: read.projection, norm: snapshot.norm };
    };
    const applicationWrite = (operations: readonly object[]): Change => ({
      operation: "application-write",
      applicationWrite: { operations } as never,
    });
    // A create in an area reads the projection at its basis and, for its area result, at the saved one.
    const created = await saved(
      coordinator,
      applicationWrite([
        {
          kind: "assembly.create",
          blueprint: "CRUD",
          area: "notes",
          params: { collection: "notes", titleField: "title", fields: [TITLE] },
        },
      ]),
    );
    await waitForServed(started!.runtime, ++seq);
    const id = created.application?.entries[0]?.assembly?.id;
    if (id === undefined) throw new Error(JSON.stringify(created));
    const derived = derivations();
    const reused = await at();
    expect(derivations()).toBe(derived);
    // The reused projection is the one a reader without retained state derives at that revision.
    const fresh = await at({ ...adapter });
    expect(derivations()).toBe(derived + 1);
    expect(fresh.norm).toBe(reused.norm);
    expect(fresh.projection).not.toBe(reused.projection);
    expect(fresh.projection).toEqual(reused.projection);
    // A reader cannot change the shared NF object.
    expect(Object.isFrozen(reused.norm) && Object.isFrozen(reused.norm.files)).toBe(true);
    expect(() => (reused.norm.files as unknown[]).push(reused.norm.files[0])).toThrow(TypeError);
    // A removal reads the projection's edges at the same basis: no derivation.
    await saved(
      coordinator,
      applicationWrite([{ kind: "assembly.remove", id, collections: "remove" }]),
    );
    await waitForServed(started!.runtime, ++seq);
    expect(derivations()).toBe(derived + 1);
    // The basis moved: a read derives the new revision's projection, without the removed area.
    const after = await at();
    expect(derivations()).toBe(derived + 2);
    expect(after.norm).not.toBe(reused.norm);
    expect(Object.keys(reused.projection.areas.areas)).toContain("notes");
    expect(Object.keys(after.projection.areas.areas)).not.toContain("notes");
  });

  const failures = audits.filter((row) => row.failure !== undefined);
  expect(
    failures,
    failures.map((row) => `${row.step} ${row.name}\n${row.failure}`).join("\n\n"),
  ).toEqual([]);
  const reused = new Map<string, Set<string>>();
  for (const row of audits) reused.set(row.name, (reused.get(row.name) ?? new Set()).add(row.step));
  expect(Object.fromEntries([...reused].map(([name, steps]) => [name, steps.size > 0]))).toEqual({
    "authored-site-roster": true,
    "client-input.file-routes-router-transform": true,
    "correspondence.component-inventory": true,
    "correspondence.declaration-inventory": true,
  });
}, 600_000);
