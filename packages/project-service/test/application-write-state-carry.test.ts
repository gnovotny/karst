/**
 * A remove's state carry on a real project runtime. A clean `application_write` remove is a batch and
 * carries catalog evidence, so the uses of the same component in a module keep their client state; a
 * routed remove on a dirty draft goes through the source path and has only the matcher, which pairs
 * fewer uses. Two runtimes start identical, one takes each remove of the same source, and the
 * interpreted records the real preparation issued are read back.
 */
import { rm } from "node:fs/promises";
import {
  bindInterpreterUnitSourceOriginsV1,
  composeInterpreterSourceOriginsFromUnitsV1,
  deriveInterpreterStateCorrespondenceFromRecordsV1,
} from "@karst/atlas";
import {
  acceptedSourceAuthorImportableMembership,
  catalogRecordResolverOfHistoryV1,
  normalizeProjectSourcesForDerive,
} from "@karst/authoring/program-admission";
import {
  PATCH_SOURCE_ADAPTER_V3,
  SOURCE_EDIT_ADAPTER_V2,
} from "@karst/authoring-surface/source-format-adapters";
import { createSourceTargetToolSurfaceV1 } from "@karst/authoring-surface/source-target-tools";
import { libraryTemplateRecords } from "@karst/catalog/template-tables";
import { INTERPRETER_ORIGIN_NF_READER, isCanonicalProjectModulePath } from "@karst/nf-core";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  clientRevisionApplicationClientV1,
  clientRevisionApplicationTransitionV1,
} from "../../authoring/src/client-revision-core.js";
import { createProjectCatalogServing } from "../src/catalog-serving.js";
import { createProjectTemplateFillerV1 } from "../src/program-template-fill.js";
import {
  createProjectSourceTargetAdapterV1,
  readProjectAcceptedNormV1,
} from "../src/project-source-target.js";
import { STATIC_SESSION_CATALOG_VALUES_V1 } from "../src/session-catalog-values.js";
import {
  createMemorySourceTargetAuthoringBackingV1,
  createSourceTargetAuthoringCoordinatorV1,
  type SourceTargetAdapterV1,
  type SourceTargetAuthoringRequestV1,
} from "../src/source-target-authoring.js";
import { createSourceTargetToolHostV1 } from "../src/source-target-tool-host.js";
import { historySourcedFixture, startHistorySourcedRuntime } from "./history-sourced-fixture.js";
import {
  installTestBuiltCatalog,
  installTestDependencies,
  TEST_KARST_SOLID_PEER_EDGES,
} from "./project-dependencies-fixture.js";

type Json = Record<string, any>;
const KEY = "conversation";

/** A real runtime, as the agent's tools reach it; it holds its authoring owner until `close`. */
async function openSide() {
  const fixture = await historySourcedFixture({ opening: true });
  await installTestBuiltCatalog(fixture.root);
  fixture.installed = await installTestDependencies(fixture.root, TEST_KARST_SOLID_PEER_EDGES);
  const started = await startHistorySourcedRuntime(fixture);
  const session = started.runtime.session;
  if (session.kind !== "ready") throw new Error("No project session");
  /** The prepared client facts of each admission, while a test asks for them. */
  const handoffs: { watching: boolean; rows: { via: string; handoff: Json }[] } = {
    watching: false,
    rows: [],
  };
  let release!: () => void;
  const closed = new Promise<void>((resolve) => (release = resolve));
  const authored = await new Promise<{
    adapter: SourceTargetAdapterV1;
    coordinator: ReturnType<typeof createSourceTargetAuthoringCoordinatorV1>;
    tools: ReturnType<typeof createSourceTargetToolSurfaceV1>;
  }>((resolve, reject) => {
    session
      .useAuthoring(async (final) => {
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
        const real = createProjectSourceTargetAdapterV1({
          entryModule: "src/app.tsx",
          host: final.host,
          history: session.acceptedHistory,
          derivationContext: final.derivationContext,
          deliver: async () => {},
          templates: filler,
        });
        const watched = <T extends { kind: string; plan?: unknown }>(via: string, prepared: T) => {
          if (handoffs.watching && prepared.kind === "prepared") {
            const candidate = real.preparedCandidate(prepared.plan as never);
            const handoff = candidate && final.host.preparedPreviewMaterial?.(candidate);
            if (handoff !== undefined) handoffs.rows.push({ via, handoff });
          }
          return prepared;
        };
        const adapter: SourceTargetAdapterV1 = {
          ...real,
          prepare: async (candidate, basis) =>
            watched("source", await real.prepare(candidate, basis)),
          prepareBatch: async (batch, observed, chain, basis) =>
            watched("batch", await real.prepareBatch!(batch, observed, chain, basis)),
        };
        const coordinator = createSourceTargetAuthoringCoordinatorV1({
          target: { kind: "project" },
          adapter,
          backing: createMemorySourceTargetAuthoringBackingV1(),
        });
        const host = createSourceTargetToolHostV1({ owner: () => ({ adapter, coordinator }) });
        resolve({ adapter, coordinator, tools: createSourceTargetToolSurfaceV1({ host }) });
        await closed;
        await filler.close();
      })
      .catch(reject);
  });
  let calls = 0;
  const invocationId = () =>
    `ati1_b3:${(++calls).toString(16).padStart(32, "0")}` as SourceTargetAuthoringRequestV1["invocationId"];
  const call = async (name: string, args: object): Promise<Json> =>
    (
      (await authored.tools.call(name, args as never, {
        revision: 1,
        transport: "mcp",
        invocationId: invocationId() as never,
        attachment: { revision: 1, client: "pi", key: KEY },
      })) as { structuredContent: Json }
    ).structuredContent;
  return {
    call,
    handoffs,
    /** Create entries, saved as one batch; each entry's result, in order. */
    create: async (operations: readonly object[]): Promise<readonly Json[]> => {
      const result = await call("application_write", { operations });
      if (result.status !== "saved") throw new Error(JSON.stringify(result.diagnostics));
      return result.entries;
    },
    /** A hand edit that saves. */
    edit: async (files: readonly { path: string; source: string }[]) => {
      const saved = await authored.coordinator.mutate({
        invocationId: invocationId(),
        attachmentKey: KEY,
        adapter: SOURCE_EDIT_ADAPTER_V2,
        request: { files: files.map((file) => ({ kind: "write", ...file })) },
      });
      if (saved.status !== "saved") throw new Error(JSON.stringify(saved.diagnostics));
    },
    /** This conversation's draft holds a new module, which saves with whatever joins it. */
    dirty: async (path: string) => {
      const drafted = await authored.coordinator.mutate({
        invocationId: invocationId(),
        attachmentKey: KEY,
        adapter: PATCH_SOURCE_ADAPTER_V3,
        request: {
          patch: `*** Begin Patch\n*** Add File: ${path}\n+export const dirty = true;\n*** End Patch\n`,
        },
        draftOnly: true,
      });
      if (drafted.status !== "drafted") throw new Error(JSON.stringify(drafted.diagnostics));
    },
    files: async () => (await authored.adapter.snapshot()).files,
    close: async () => {
      release();
      await started.service.close();
      await rm(fixture.root, { recursive: true, force: true });
    },
  };
}
type Side = Awaited<ReturnType<typeof openSide>>;

const newModule = (path: string) => ({ kind: "new-module", path });
const badge = (path: string) => ({
  kind: "instance.create",
  template: { library: "BadgeElement" },
  fills: { round: { kind: "literal", value: true } },
  placement: newModule(path),
});

describe("a remove's state carry", () => {
  let batch: Side;
  let routed: Side;
  const useOrigins = (prepared: Json) =>
    composeInterpreterSourceOriginsFromUnitsV1({
      rosterId: prepared.record.siteRosterId,
      units: prepared.record.units.map(({ path }: { path: string }) => {
        const unit = prepared.units.get(path);
        return bindInterpreterUnitSourceOriginsV1({
          path,
          module: unit.node,
          sites: unit.unit.sites,
          reader: INTERPRETER_ORIGIN_NF_READER,
        });
      }),
    });
  /** The evidence a page would receive, and which of the module's uses it pairs, in source order. */
  function carried(handoff: Json, modulePath: string) {
    const before = clientRevisionApplicationClientV1(
      handoff.acceptedFacts.ownerOutputs.client,
    ) as unknown as Json;
    const client = handoff.facts.ownerOutputs.client;
    const after = clientRevisionApplicationClientV1(client) as unknown as Json;
    const transition = clientRevisionApplicationTransitionV1(client)!;
    const from = useOrigins(before) as unknown as { origins: readonly Json[] };
    const to = useOrigins(after) as unknown as { origins: readonly Json[] };
    const proof = deriveInterpreterStateCorrespondenceFromRecordsV1({
      previous: { recordId: before.id, origins: from as never },
      next: { recordId: after.id, origins: to as never },
      evidence: {
        previous: transition.predecessor,
        next: after.id,
        step: "accepted",
        breaks: transition.breaks,
        ...(transition.sitePairs === undefined ? {} : { sitePairs: transition.sitePairs }),
        ...(transition.batchRows === undefined ? {} : { batchRows: transition.batchRows }),
        ...(transition.catalog === undefined ? {} : transition.catalog),
      },
    });
    const uses = (origins: { origins: readonly Json[] }) =>
      origins.origins.filter(
        (origin) =>
          origin.modulePath === modulePath &&
          origin.kind === "component" &&
          origin.relativePath.length === 0,
      );
    return {
      catalogEvidence: transition.catalog !== undefined,
      sitePairs: transition.sitePairs !== undefined && transition.sitePairs.length > 0,
      uses: proof.pairs.flatMap((pair) => {
        const at = uses(from).findIndex((use) => use.originId === pair.previous);
        return at < 0
          ? []
          : [[at, uses(to).findIndex((use) => use.originId === pair.next)] as const];
      }),
    };
  }
  const SHAPES = [
    {
      name: "bare-first",
      body: "<Gone /><Counter /><Counter />",
      batch: [
        [1, 0],
        [2, 1],
      ],
      routed: [
        [1, 0],
        [2, 1],
      ],
    },
    {
      name: "bare-last",
      body: "<Counter /><Counter /><Gone />",
      batch: [
        [0, 0],
        [1, 1],
      ],
      routed: [
        [0, 0],
        [1, 1],
      ],
    },
    {
      name: "wrapped-first",
      body: "<Gone /><div><Counter /></div><div><Counter /></div>",
      batch: [
        [1, 0],
        [2, 1],
      ],
      routed: [],
    },
    {
      name: "wrapped-last",
      body: "<div><Counter /></div><div><Counter /></div><Gone />",
      batch: [
        [0, 0],
        [1, 1],
      ],
      routed: [],
    },
  ] as const;
  const module = (name: string, gone: string, body: string) =>
    `"use interpreter";\nimport { createSignal } from "solid-js";\nimport { ${gone} as Gone } from "../gone/${name}";\nfunction Counter() {\n  const [count, setCount] = createSignal(0);\n  return <button onClick={() => setCount(count() + 1)}>{count()}</button>;\n}\nexport function Shape() {\n  return <section>${body}</section>;\n}\n`;
  const place = async (side: Side) => {
    const made = await side.create(SHAPES.map(({ name }) => badge(`src/gone/${name}.tsx`)));
    // The starter's empty home page renders every shape.
    const home = "src/routes/index.tsx";
    const page = (await side.files()).find((file) => file.path === home)!.source;
    expect(page).toContain(" />");
    await side.edit([
      ...SHAPES.map(({ name, body }, index) => ({
        path: `src/carry/${name}.tsx`,
        source: module(name, made[index]!.name, body),
      })),
      {
        path: home,
        source:
          SHAPES.map(
            ({ name }, index) => `import { Shape as Shape${index} } from "../carry/${name}";\n`,
          ).join("") +
          page.replace(" />", `>${SHAPES.map((_, index) => `<Shape${index} />`).join("")}</main>`),
      },
    ]);
    return made.map((row) => row.instance.id as string);
  };
  let ids: { batch: readonly string[]; routed: readonly string[] };
  beforeAll(async () => {
    [batch, routed] = await Promise.all([openSide(), openSide()]);
    const [onBatch, onRouted] = await Promise.all([place(batch), place(routed)]);
    ids = { batch: onBatch!, routed: onRouted! };
    batch.handoffs.watching = routed.handoffs.watching = true;
  }, 600_000);
  afterAll(async () => {
    await Promise.all([batch?.close(), routed?.close()]);
  });

  test.each(SHAPES.map((shape, index) => [shape.name, shape, index] as const))(
    "%s: a clean batch remove carries evidence and its uses keep state; a routed one on a dirty draft has only the matcher",
    async (_, shape, index) => {
      batch.handoffs.rows.length = routed.handoffs.rows.length = 0;
      await routed.dirty(`src/dirty-${shape.name}.ts`);
      const [onBatch, onRouted] = await Promise.all([
        batch.call("application_write", {
          operations: [{ kind: "instance.remove", id: ids.batch[index] }],
        }),
        routed.call("application_write", {
          operations: [{ kind: "instance.remove", id: ids.routed[index] }],
        }),
      ]);
      expect(onBatch.status, JSON.stringify(onBatch.diagnostics)).toBe("saved");
      expect(onRouted.status, JSON.stringify(onRouted.diagnostics)).toBe("saved");
      expect(batch.handoffs.rows.map((row) => row.via)).toEqual(["batch"]);
      expect(routed.handoffs.rows.map((row) => row.via)).toEqual(["source"]);
      const path = `src/carry/${shape.name}.tsx`;
      // The clean remove is a `checked` batch: the gate keeps the mount module's NF and normalizes
      // nothing; it creates no module, so none skips its type check.
      expect(onBatch.skippedChecks).toEqual({ normalization: [path], moduleTypeChecks: [] });
      expect(onRouted.skippedChecks).toBeUndefined();
      expect(carried(batch.handoffs.rows[0]!.handoff, path)).toEqual({
        catalogEvidence: true,
        sitePairs: true,
        uses: shape.batch,
      });
      expect(carried(routed.handoffs.rows[0]!.handoff, path)).toEqual({
        catalogEvidence: false,
        sitePairs: false,
        uses: shape.routed,
      });
      const read = async (side: Side) =>
        (await side.files()).find((file) => file.path === path)!.source;
      expect(await read(routed)).toBe(await read(batch));
    },
    120_000,
  );

  test("a clean text edit of App's <h1> keeps App's NF and normalizes nothing", async () => {
    const app = "src/app.tsx";
    const source = (await batch.files()).find((file) => file.path === app)!.source;
    await batch.edit([
      {
        path: app,
        source: source.replace("      <Router>\n", "      <h1>Old title</h1>\n      <Router>\n"),
      },
    ]);
    const read = await batch.call("application_read", { node: "decl:app#App", elements: true });
    const h1 = (read.elements as readonly { head: { tag?: string }; address: string }[]).find(
      (site) => site.head.tag === "h1",
    );
    if (h1 === undefined) throw new Error(JSON.stringify(read));
    const edited = await batch.call("application_write", {
      operations: [
        { kind: "jsx.content.set", target: h1.address, content: { kind: "text", text: "New" } },
      ],
    });
    expect(edited.status, JSON.stringify(edited.diagnostics)).toBe("saved");
    // `jsx.content.set` is a `checked` operation: the gate keeps App's NF and creates no module.
    expect(edited.skippedChecks).toEqual({ normalization: [app], moduleTypeChecks: [] });
    expect((await batch.files()).find((file) => file.path === app)!.source).toContain(
      "<h1>New</h1>",
    );
  }, 120_000);
});
