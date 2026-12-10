import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { existsSync } from "node:fs";
import { readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { zstdDecompressSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { SOURCE_EDIT_ADAPTER_V2 } from "@karst/authoring-surface/source-format-adapters";
import { createProjectSourceTargetAdapterV1 } from "../src/project-source-target.js";
import { nodeProjectRootFileSystem } from "../src/node-adapters.js";
import { validateProjectRoot } from "../src/project-root.js";
import {
  createProjectSourcePreviewDeliveryV1,
  previewCarriedOf,
  previewLinkCarriedV1,
  previewStyleOf,
} from "../src/project-source-preview-delivery.js";
import type { ProjectSourcePreviewServerPortV1 } from "../src/project-source-preview-server.js";
import type { PreparedRevisionHandoffV1 } from "@karst/authoring/project-session";
import {
  publicationAt,
  unselectedFinalStyleArtifactV1,
  type BoundProjectPublication,
} from "../src/publication-store.js";
import {
  finalStyleArtifactV1,
  finalStyleCssV1,
  finalStyleEmittedAssetManifestV1,
  type FinalStyleArtifactV1,
} from "@karst/style-engine/final-style-codecs";
import { acceptedServerArtifactFromPublication } from "../src/production-host-activation.js";
import type { ProjectAuthoringHostV2 } from "../src/project-authoring-host.js";
import { observeChildWorkCounters } from "./host-work-counters.js";
import { openAgent } from "./helpers/ephemeral-runtime.js";
import {
  createSourceTargetAuthoringCoordinatorV1,
  createMemorySourceTargetAuthoringBackingV1,
} from "../src/source-target-authoring.js";
import {
  createSourceTargetPreviewsV1,
  type SourceTargetPreviewDeliveryV1,
} from "../src/source-target-previews.js";
import { createSourceTargetToolHostV1 } from "../src/source-target-tool-host.js";
import type { ApplicationPreviewLibrariesV1, ServedReleaseV1 } from "../src/served-release.js";
import {
  HISTORY_SOURCED_ROUTING,
  HOME_PAGE,
  HOME_PAGE_PATH,
  historySourcedFixture,
  startHistorySourcedRuntime,
  submitSource,
  waitForServed,
} from "./history-sourced-fixture.js";
import {
  installTestDependencies,
  installTestBuiltCatalog,
  TEST_KARST_SOLID_PEER_EDGES,
} from "./project-dependencies-fixture.js";
import { decodeNfRecordV1, NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";
import { CANONICAL_DIGEST_HEX_LENGTH, hashCanonicalId } from "@karst/crypto";
import {
  decodeNativeSolidDataOperations,
  ecosystemLibraryIdsHeader,
  libraryLinkLine,
  type NativeServerIdentitiesV1,
} from "@karst/atlas";
import {
  INTERPRETED_HAVE_HEADER_V1,
  PROJECT_BROWSER_CLIENT_HEADER,
  PROJECT_BROWSER_PROJECT_HEADER,
  PROJECT_BROWSER_PUBLICATION_HEADER,
  PROJECT_BROWSER_REVISION_HEADER,
  PROJECT_BROWSER_STYLESHEET_HEADER,
  PROJECT_BROWSER_VERSION_HEADER,
} from "../../browser-shell/src/project-browser-protocol.js";
import { createProjectBrowserTransport } from "../../browser-shell/src/project-browser-transport.js";
import { ownProjectBrowserBootstrapV1 } from "../../browser-shell/src/project-bootstrap-protocol.js";
import { PREVIEW_PATH_V1, ownPreviewResponseV1 } from "../../browser-shell/src/preview-protocol.js";
import {
  SECRETS_COMMANDS_PATH,
  parseSecretsReplyV1,
  type SecretsStatusV1,
} from "@karst/helm/secrets-protocol";
import { NodeLocalProcessAdapter } from "../src/local-process-lifecycle.js";
import { browserClient, releaseHeaders } from "./helpers/program-lifecycle.js";
import { CHECKOUT_STARTERS } from "./checkout-starters.js";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/**
 * One ES-module-server runtime for the inventory and module-executor proofs, with the built catalog and
 * the Solid peer dependencies installed; the routed proof needs an interpreted default and starts its own.
 */
let esm: {
  readonly root: string;
  readonly started: Awaited<ReturnType<typeof startHistorySourcedRuntime>>;
};

/** The entry of a project without app metadata: no head tags and no `karst/catalog` import. */
const PLAIN_ENTRY =
  'import "./app.css";\nimport { Router } from "./router";\n\n' +
  "export default function App() {\n  return <Router>{(props) => props.children}</Router>;\n}\n";

describe("on an ES-module-server project", () => {
  beforeAll(async () => {
    const opened = await historySourcedFixture({
      opening: true,
      defaultExecutor: { client: "interpreter", server: "esm" },
    });
    await installTestBuiltCatalog(opened.root);
    const fixture = {
      ...opened,
      installed: await installTestDependencies(opened.root, TEST_KARST_SOLID_PEER_EDGES),
      project: await validateProjectRoot(opened.root, nodeProjectRootFileSystem),
    };
    const started = await startHistorySourcedRuntime(fixture);
    esm = { root: opened.root, started };
  }, 120_000);
  afterAll(async () => {
    await esm?.started.service.close();
    if (esm !== undefined) await rm(esm.root, { recursive: true, force: true });
  }, 120_000);

  it("releases exact inventory previews before final checker admission and withholds ineligible ESM execution", async () => {
    await waitForServed(esm.started.runtime, 0);
    const session = esm.started.runtime.session;
    if (session.kind !== "ready") throw new Error("Expected actual project authoring owner");
    await session.useAuthoring(async (final) => {
      const target = { kind: "project" as const };
      const basis = { kind: "project" as const, snapshot: session.acceptedSnapshot() };
      const files = await Promise.all(
        ["schema", "operations"].map(async (name) => ({
          kind: "write" as const,
          path: `src/${name}.tsx`,
          source: await readFile(
            new URL(`./fixtures/preview-candidate-lifecycle/${name}.tsx.txt`, import.meta.url),
            "utf8",
          ),
        })),
      );
      const adapter = createProjectSourceTargetAdapterV1({
        entryModule: "src/app.tsx",
        host: final.host,
        history: session.acceptedHistory,
        derivationContext: final.derivationContext,
        deliver: async () => {},
      });
      const coordinator = createSourceTargetAuthoringCoordinatorV1({
        target,
        adapter,
        backing: createMemorySourceTargetAuthoringBackingV1(),
      });
      const host = createSourceTargetToolHostV1({ owner: () => ({ adapter, coordinator }) });
      const request = {
        attachmentKey: "inventory-preview",
        basis,
        adapter: SOURCE_EDIT_ADAPTER_V2,
        request: { files },
      };
      const publish = vi.fn();
      const delivery = createProjectSourcePreviewDeliveryV1({
        adapter,
        host: final.host,
        served: {
          publishApplicationPreview: publish,
          revertApplicationPreview: vi.fn(),
          previewServable: () => undefined,
        } as unknown as ServedReleaseV1,
      });
      const entered = deferred();
      const resume = deferred();
      const diagnostic = vi.fn();
      const previews = createSourceTargetPreviewsV1({
        catalogRecords: () => NO_CATALOG_RECORDS_V1,
        owner: () => ({ adapter, coordinator }),
        diagnostic,
        deliver: async (candidate) => {
          entered.resolve();
          await resume.promise;
          await delivery.deliver(candidate);
        },
        revert: async (_target, epoch) => delivery.revert(epoch),
      });
      const context = {
        revision: 1 as const,
        transport: "mcp" as const,
        invocationId: `ati1_b3:${"1".repeat(32)}` as const,
        attachment: {
          revision: 1 as const,
          client: "other" as const,
          key: request.attachmentKey,
        },
      };
      // Byte-exact batch19 run5 call2: pure preview of new schema/server source.
      expect(await host.preview!(target, request)).toMatchObject({
        outcome: "previewed",
        diagnostics: [],
      });
      expect(session.acceptedSnapshot()).toEqual(basis.snapshot);
      await previews.event(context, { phase: "start", toolName: "source_edit" });
      await previews.event(context, {
        phase: "delta",
        delta: JSON.stringify({ target, basis, files }),
      });
      await entered.promise;
      const mutation = host.mutate(target, {
        context: { ...context, invocationId: `ati1_b3:${"2".repeat(32)}` },
        basis,
        adapter: SOURCE_EDIT_ADAPTER_V2,
        request: { files },
      });
      await new Promise<void>((resolve) => setImmediate(resolve));
      resume.resolve();
      const saved = await mutation;
      await previews.idle();
      expect(saved, JSON.stringify(saved)).toMatchObject({
        status: "saved",
        diagnostics: [],
        draft: { dirty: false },
      });
      expect(diagnostic).not.toHaveBeenCalled();
      expect(publish).not.toHaveBeenCalled();
      expect(session.acceptedSnapshot().head.seq).toBe(1);
      const retained = await adapter.snapshot();
      for (const file of files)
        expect(retained.files.find((row) => row.path === file.path)?.source).toBe(file.source);
      // A later ordinary assessment uses the same healthy checker, without a restart.
      expect(
        await host.preview!(target, {
          ...request,
          basis: retained.basis,
          request: {
            files: [{ kind: "write", path: "src/next.ts", source: "export const next = 1;\n" }],
          },
        }),
      ).toMatchObject({ outcome: "previewed", diagnostics: [] });
      await previews.event(context, { phase: "settled" });
    });
  }, 120_000);

  it("qualifies streamed custom/catalog bindings by the module executor in an ES-module-server project and saves only exact source", async () => {
    // Runs on the ES-module-server runtime after the inventory proof, whose save is its head.
    const { started } = esm;
    const seq =
      started.runtime.session.kind === "ready"
        ? started.runtime.session.acceptedSnapshot().head.seq
        : -1;
    // The starter's entry imports `karst/catalog` (`provideApp`); a plain entry leaves the saved
    // release without a catalog link for the first catalog import below.
    expect(
      await submitSource(started.runtime, "src/app.tsx", PLAIN_ENTRY, "catalog-free-entry"),
    ).toMatchObject({ kind: "accepted" });
    // The starter's home page is the edited module.
    const opening =
      '"use interpreter";\nexport default function Home() { return <main>Saved</main>; }\n';
    expect(
      await submitSource(started.runtime, HOME_PAGE_PATH, opening, "partial-interpreted-module"),
    ).toMatchObject({
      kind: "accepted",
    });
    await waitForServed(started.runtime, seq + 2);
    const session = started.runtime.session;
    if (session.kind !== "ready") throw new Error("Expected actual project authoring owner");
    await session.useAuthoring(async (final) => {
      const target = { kind: "project" as const };
      const adapter = createProjectSourceTargetAdapterV1({
        entryModule: "src/app.tsx",
        host: final.host,
        history: session.acceptedHistory,
        derivationContext: final.derivationContext,
        deliver: async () => {},
      });
      const refusals: unknown[] = [];
      let preparations = 0;
      const coordinator = createSourceTargetAuthoringCoordinatorV1({
        target,
        adapter: {
          ...adapter,
          async prepare(candidate, basis) {
            preparations++;
            const prepared = await adapter.prepare(candidate, basis);
            if (prepared.kind === "refused") refusals.push(prepared.diagnostics);
            return prepared;
          },
        },
        backing: createMemorySourceTargetAuthoringBackingV1(),
      });
      const publish = vi.fn();
      const revert = vi.fn();
      const diagnostic = vi.fn();
      const delivery = createProjectSourcePreviewDeliveryV1({
        adapter,
        host: final.host,
        served: {
          publishApplicationPreview: publish,
          revertApplicationPreview: revert,
          previewServable: () => undefined,
        } as unknown as ServedReleaseV1,
      });
      const previews = createSourceTargetPreviewsV1({
        catalogRecords: () => NO_CATALOG_RECORDS_V1,
        owner: () => ({ adapter, coordinator }),
        partialComponentPreviews: true,
        deliver: (candidate) => delivery.deliver(candidate),
        revert: async (_target, epoch) => delivery.revert(epoch),
        diagnostic,
      });
      const context = {
        revision: 1 as const,
        transport: "mcp" as const,
        invocationId: `ati1_b3:${"4".repeat(32)}` as const,
        attachment: {
          revision: 1 as const,
          client: "pi" as const,
          key: "partial-module-preview",
        },
      };
      // The saved release links no `karst/catalog`: the running page has no namespace for a
      // first catalog import, so that candidate is not previewed (the browser would refuse it,
      // KST_INTERPRETER_EVALUATION_INVALID) and only its save delivers it.
      const linking = { ...context, invocationId: `ati1_b3:${"7".repeat(32)}` as const };
      const catalogOpening =
        '"use interpreter";\nimport { Card } from "karst/catalog";\nexport default function Home() { return <main><Card>Saved</Card></main>; }\n';
      await previews.event(linking, { phase: "start", toolName: "source_edit" });
      await previews.event(linking, {
        phase: "delta",
        delta: JSON.stringify({
          target,
          files: [{ kind: "write", path: HOME_PAGE_PATH, source: catalogOpening }],
        }),
      });
      await previews.idle();
      expect(diagnostic.mock.calls.map(([error]) => String(error))).toEqual([]);
      expect(refusals).toEqual([]);
      // The saved release links no `karst/catalog`: the preview carries the candidate's link, the
      // refs the page loads it by and each closure module's bytes, which hash to their refs.
      expect(publish).toHaveBeenCalledTimes(1);
      const libraries = publish.mock.calls[0]![5] as ApplicationPreviewLibrariesV1;
      expect(libraries.refs.roots.map((root) => root.specifier)).toContain("karst/catalog");
      expect(
        decodeNfRecordV1(publish.mock.calls[0]![2].next.recordBytes, { verify: "stored" }, (part) =>
          publish.mock.calls[0]![2].next.recordParts.get(part),
        ).hostBindings.map((binding: { installedLibraryId: string }) => binding.installedLibraryId),
      ).toContain(
        libraries.refs.roots.find((root) => root.specifier === "karst/catalog")!.installedLibraryId,
      );
      expect([...libraries.modules.keys()]).toEqual(libraries.refs.modules.map((ref) => ref.url));
      for (const ref of libraries.refs.modules)
        expect(hashCanonicalId("b3:", libraries.modules.get(ref.url)!)).toBe(ref.hash);
      publish.mockClear();
      await previews.event(linking, { phase: "cancel" });
      const linked = await coordinator.mutate({
        invocationId: `ati1_b3:${"8".repeat(32)}`,
        attachmentKey: context.attachment.key,
        adapter: SOURCE_EDIT_ADAPTER_V2,
        request: { files: [{ kind: "write", path: HOME_PAGE_PATH, source: catalogOpening }] },
      });
      expect(linked, JSON.stringify(linked)).toMatchObject({ status: "saved", diagnostics: [] });
      const catalogBasis = session.acceptedSnapshot();
      const helper = {
        kind: "write",
        path: "src/PreviewRow.tsx",
        source: '"use interpreter";\nexport function PreviewRow() { return <p>Custom row</p>; }\n',
      };
      const prefix =
        '"use interpreter";\nimport { Card } from "karst/catalog";\nimport { PreviewRow } from "../PreviewRow";\nfunction heading() { return "Tasks"; }\nexport default function Home() { const title = heading(); return <main><h1>{title}</h1><Card><PreviewRow />';
      await previews.event(context, { phase: "start", toolName: "source_edit" });
      await previews.event(context, {
        phase: "delta",
        delta:
          '{"target":{"kind":"project"},"files":[' +
          JSON.stringify(helper) +
          `,{"kind":"write","path":"${HOME_PAGE_PATH}","source":` +
          JSON.stringify(prefix).slice(0, -1),
      });
      await previews.idle();
      expect(diagnostic.mock.calls.map(([error]) => String(error))).toEqual([]);
      expect(refusals).toEqual([]);
      expect(publish).toHaveBeenCalledTimes(1);
      expect(publish.mock.calls[0]![1]).toMatchObject({
        partialProjectionId: expect.stringMatching(/^pcp1_b3:[a-f0-9]{32}$/u),
      });
      // The saved link now serves the catalog: nothing is carried.
      expect(publish.mock.calls[0]![5]).toBeUndefined();
      expect(
        publish.mock.calls[0]![2].next.roster.units.map((row: { path: string }) => row.path),
      ).toContain("src/PreviewRow.tsx");
      expect(session.acceptedSnapshot()).toEqual(catalogBasis);
      const source = prefix + "</Card></main>; }\n";
      await previews.event(context, {
        phase: "delta",
        delta: JSON.stringify("</Card></main>; }\n").slice(1) + "}]}",
      });
      await previews.idle();
      expect(publish).toHaveBeenCalledTimes(2);
      expect(publish.mock.calls[1]![1].partialProjectionId).toBeUndefined();
      const saved = await coordinator.mutate({
        invocationId: `ati1_b3:${"5".repeat(32)}`,
        attachmentKey: context.attachment.key,
        adapter: SOURCE_EDIT_ADAPTER_V2,
        request: { files: [helper, { kind: "write", path: HOME_PAGE_PATH, source }] },
      });
      expect(saved, JSON.stringify(saved)).toMatchObject({ status: "saved", diagnostics: [] });
      await previews.saved(target);
      expect(revert).toHaveBeenCalledTimes(2);
      expect(
        (await adapter.snapshot()).files.find((file) => file.path === HOME_PAGE_PATH)?.source,
      ).toBe(source);
      // An ESM override changes the module's qualified executor; it cannot execute a projection.
      const count = preparations;
      const esm = { ...context, invocationId: `ati1_b3:${"6".repeat(32)}` as const };
      await previews.event(esm, { phase: "start", toolName: "source_edit" });
      await previews.event(esm, {
        phase: "delta",
        delta:
          `{"target":{"kind":"project"},"files":[{"kind":"write","path":"${HOME_PAGE_PATH}","source":` +
          JSON.stringify(prefix.replace('"use interpreter"', '"use esm"')).slice(0, -1),
      });
      await previews.idle();
      expect(publish).toHaveBeenCalledTimes(2);
      expect(preparations).toBe(count);
      await previews.event(esm, {
        phase: "delta",
        delta: JSON.stringify("</Card></main>; }\n").slice(1) + "}]}",
      });
      await previews.idle();
      expect(preparations).toBe(count + 1);
      expect(publish).toHaveBeenCalledTimes(2);
      await previews.event(esm, { phase: "cancel" });
      // A replacement's open newText paints between the saved text around it, with provenance.
      const replace = { ...context, invocationId: `ati1_b3:${"9".repeat(32)}` as const };
      await previews.event(replace, { phase: "start", toolName: "source_edit" });
      await previews.event(replace, {
        phase: "delta",
        delta: `{"target":{"kind":"project"},"files":[{"kind":"replace","path":"${HOME_PAGE_PATH}","replacements":[{"oldText":"<PreviewRow />","newText":"<PreviewRow /><p>Streamed row</p>`,
      });
      await previews.idle();
      expect(diagnostic.mock.calls.map(([error]) => String(error))).toEqual([]);
      expect(publish).toHaveBeenCalledTimes(3);
      expect(publish.mock.calls[2]![1]).toMatchObject({
        partialProjectionId: expect.stringMatching(/^pcp1_b3:[a-f0-9]{32}$/u),
      });
      await previews.event(replace, { phase: "cancel" });
      expect(diagnostic.mock.calls.map(([error]) => String(error))).toEqual([]);
    });
  }, 120_000);
});

/** A `tasks` collection, a server function and query reading it, and the home page listing it. */
const FIRST_TASKS_FILES = [
  {
    path: "src/db/tasks.ts",
    source:
      'import { collection } from "karst/db";\n\nexport const Task = collection("tasks", {\n  title: { type: "text", required: true },\n});\n',
  },
  {
    path: "src/tasks.ts",
    source:
      'import { query } from "@solidjs/router";\nimport { find } from "karst/db";\n\nexport async function listTasks() {\n  "use server";\n  return find({ collection: "tasks", select: { id: true, title: true }, sort: [{ title: "asc" }], limit: null });\n}\n\nexport const tasks = query(listTasks, "tasks");\n',
  },
  {
    path: HOME_PAGE_PATH,
    source:
      'import { createMemo } from "solid-js";\nimport { tasks } from "../tasks";\n\nexport default function Home() {\n  const list = createMemo(() => tasks());\n  return <main>{String(list()?.length ?? 0)}</main>;\n}\n',
  },
] as const;

describe("on an interpreted-server project", () => {
  it("a streamed prefix that adds a collection and a query its page reads applies its server, then publishes, and its cancel aborts it; one adding a package or an HTTP entry applies on a provisional generation, and the package shows at its save; a save's paint whose server moved applies the provisional server, and its commit takes it", async () => {
    const fixture = await historySourcedFixture({ opening: true });
    // What the service counted and marked for previews (`project-service.preview*`).
    const work: Record<string, number> = {};
    const holder = globalThis as { __karstWorkSinkV1?: unknown };
    const previousSink = holder.__karstWorkSinkV1;
    holder.__karstWorkSinkV1 = {
      count(name: string, amount: number) {
        if (name.startsWith("project-service.preview")) work[name] = (work[name] ?? 0) + amount;
      },
      span: () => undefined,
      mark(name: string) {
        if (name.startsWith("project-service.preview")) work[name] = (work[name] ?? 0) + 1;
      },
    };
    const counters = await observeChildWorkCounters("server-host.");
    const started = await startHistorySourcedRuntime(fixture);
    let agent: Awaited<ReturnType<typeof openAgent>> | undefined;
    try {
      await waitForServed(started.runtime, 0);
      // The starter runs no interpreted server record and no schema; a saved server function and
      // collection give it both (a first collection changes the server execution image beyond its
      // schema module, which no in-place update takes). The preview's basis is this successor's
      // record and release image, as the lifecycle stored them at its commit.
      expect(
        await submitSource(started.runtime, HOME_PAGE_PATH, HOME_PAGE("saved"), "saved-server", [
          {
            path: "src/db/notes.ts",
            text: 'import { collection } from "karst/db";\n\nexport const Note = collection("notes", {\n  body: { type: "text", required: true },\n});\n',
          },
          {
            path: "src/greeting.ts",
            text: 'export async function greet() {\n  "use server";\n  return "hi";\n}\n',
          },
        ]),
      ).toMatchObject({ kind: "accepted" });
      await waitForServed(started.runtime, 1);
      const session = started.runtime.session;
      if (session.kind !== "ready") throw new Error("Expected actual project authoring owner");
      const karst = fixture.project.karstDirectory;
      // The host writes the accepted revision's analysis snapshot on a quiet timer (1 s) or a cap
      // (30 s); flushed now, a later flush finds it stored and writes nothing.
      await session.useAuthoring((final) => final.host.flushAnalysisSnapshot());
      const durable = async () => ({
        head: session.acceptedSnapshot(),
        database: await databaseFiles(karst),
        application: applicationDatabase(karst),
      });
      const before = await durable();
      expect(Object.keys(before.database)).not.toEqual([]);
      // The saved collection's table is there, so the read looks at the application database.
      expect(Object.keys(before.application.rows)).toContain("notes");

      agent = await openAgent(fixture.project);
      let invocation = 0x4a00;
      /** One streamed `source_edit` whose `files` are closed and whose arguments still stream. */
      const stream = (files: readonly { readonly path: string; readonly source: string }[]) => {
        const id = ++invocation;
        agent!.notify({ phase: "start", toolName: "source_edit" }, id);
        agent!.notify(
          {
            phase: "delta",
            delta: `{"target":{"kind":"project"},"files":[${files.map((file) => JSON.stringify({ kind: "write", ...file })).join(",")}`,
          },
          id,
        );
        return { cancel: () => agent!.notify({ phase: "cancel" }, id) };
      };

      const applied = stream(FIRST_TASKS_FILES);
      // The server is applied, then the client published.
      await vi.waitFor(
        async () => {
          expect(work["project-service.preview-published"]).toBe(1);
          expect(await counters.counts()).toMatchObject({ "server-host.preview.applied": 1 });
        },
        { timeout: 60_000, interval: 50 },
      );
      expect(Object.keys(work).filter((name) => name.includes(".held."))).toEqual([]);
      applied.cancel();
      await vi.waitFor(
        async () => {
          expect(work["project-service.preview.reverted"]).toBe(1);
          expect(await counters.counts()).toMatchObject({ "server-host.preview.aborted": 1 });
        },
        { timeout: 10_000, interval: 50 },
      );

      // Server changes no in-place update takes, each a call of its own: the host boots each as a
      // provisional generation beside the saved one, and the cancel disposes it.
      const generationPrefixes = {
        // A package installed for the client that no server code imported yet.
        package: {
          path: "src/raw.ts",
          source:
            'import { serialize } from "seroval";\n\nexport async function raw() {\n  "use server";\n  return serialize(1);\n}\n',
        },
        "http-entry": {
          path: "src/routes/api/ping.ts",
          source: '"use interpreter";\nexport function GET() {\n  return "pong";\n}\n',
        },
      };
      for (const [index, file] of Object.values(generationPrefixes).entries()) {
        const call = stream([file]);
        await vi.waitFor(
          async () => {
            expect(work["project-service.preview-published"]).toBe(index + 2);
            expect(await counters.counts()).toMatchObject({
              "server-host.preview.generation.applied": index + 1,
            });
          },
          { timeout: 60_000, interval: 50 },
        );
        call.cancel();
        await vi.waitFor(
          async () => {
            expect(work["project-service.preview.reverted"]).toBe(index + 2);
            expect(await counters.counts()).toMatchObject({
              "server-host.preview.generation.disposed": index + 1,
            });
          },
          { timeout: 10_000, interval: 50 },
        );
      }
      expect(Object.keys(work).filter((name) => name.includes(".held."))).toEqual([]);
      // A new ES module's statements are pinned: delivery holds it before the server step.
      const route = stream([
        {
          path: "src/ping.ts",
          source:
            '"use esm";\n\nexport async function ping() {\n  "use server";\n  return "pong";\n}\n',
        },
      ]);
      await vi.waitFor(
        () => expect(work["project-service.preview.held.native-statements"]).toBe(1),
        {
          timeout: 60_000,
          interval: 50,
        },
      );
      route.cancel();
      expect(await counters.counts()).toMatchObject({
        "server-host.preview.applied": 3,
        "server-host.preview.aborted": 1,
      });
      expect(work["project-service.preview-published"]).toBe(3);
      // No publication, revision or database row: the accepted head, the publication store's
      // archives, the history files and the application database's schema and rows are as they were.
      expect(await durable()).toEqual(before);

      const host = (counts: Record<string, number>, name: string) => counts[name] ?? 0;
      // A Secrets save while a preview is applied: the save applies to the running host child
      // with no restart, the host ends the server preview for the environment, and the service
      // reverts the page preview.
      /** The process ids of this project's live host children, from their command lines. */
      const childProcesses = async () => {
        const found = new Set<number>();
        for (const name of await readdir("/proc")) {
          if (!/^\d+$/u.test(name)) continue;
          const command = await readFile(`/proc/${name}/cmdline`, "utf8").catch(() => "");
          if (command.includes(fixture.root) && command.includes("host-child"))
            found.add(Number(name));
        }
        return found;
      };
      const beforeSave = {
        host: await counters.counts(),
        published: work["project-service.preview-published"]!,
        reverted: work["project-service.preview.reverted"] ?? 0,
        processes: await childProcesses(),
        served: (await started.runtime.status()).delivery,
      };
      /** Previews the host applied, in place or as a provisional generation. */
      const applies = (counts: Record<string, number>) =>
        host(counts, "server-host.preview.applied") +
        host(counts, "server-host.preview.generation.applied");
      const previewed = stream(FIRST_TASKS_FILES);
      await vi.waitFor(
        async () => {
          expect(work["project-service.preview-published"]).toBe(beforeSave.published + 1);
          expect(applies(await counters.counts())).toBe(applies(beforeSave.host) + 1);
        },
        { timeout: 60_000, interval: 50 },
      );
      const VALUE = "sk_test_value_1";
      const client = await browserClient(started.runtime.browserUrl);
      const secrets = async (command: unknown) => {
        const response = await fetch(new URL(SECRETS_COMMANDS_PATH, started.runtime.browserUrl), {
          method: "POST",
          body: JSON.stringify(command),
          headers: {
            origin: new URL(started.runtime.browserUrl).origin,
            "content-type": "application/json",
            [PROJECT_BROWSER_CLIENT_HEADER]: client.clientId,
          },
        });
        const text = await response.text();
        expect(response.status, text).toBe(200);
        expect(text).not.toContain(VALUE);
        return parseSecretsReplyV1(JSON.parse(text)) as SecretsStatusV1;
      };
      const saved = await secrets({
        kind: "set",
        basis: (await secrets({ kind: "status" })).digest,
        changes: [{ name: "APP_S4_KEY", value: VALUE }],
      });
      // In place or on a new generation: the host decides, and either ends the preview first.
      expect(saved.names).toEqual(["APP_S4_KEY"]);
      expect(["in-place", "generation"]).toContain(saved.applied?.outcome);
      await vi.waitFor(
        async () => {
          expect(work["project-service.preview.reverted"]).toBe(beforeSave.reverted + 1);
          const after = await counters.counts();
          // The host ended the applied preview itself (the call is still open, and nothing
          // cancelled it): the executor aborted its provisional update for the apply.
          expect(
            host(after, "server-host.environment-apply.in-place") +
              host(after, "server-host.environment-apply.generation"),
          ).toBe(1);
          expect(host(after, "server-host.preview.aborted")).toBe(
            host(beforeSave.host, "server-host.preview.aborted") + 1,
          );
          expect(host(after, "server-host.preview.committed")).toBe(
            host(beforeSave.host, "server-host.preview.committed"),
          );
        },
        { timeout: 10_000, interval: 50 },
      );
      // The same service serves the same release from the same host child: nothing restarted.
      expect((await started.runtime.status()).delivery).toEqual(beforeSave.served);
      expect(await childProcesses()).toEqual(beforeSave.processes);
      expect(beforeSave.processes.size).toBe(1);
      // The call's later prefix previews again.
      previewed.cancel();
      const again = stream(FIRST_TASKS_FILES);
      await vi.waitFor(
        async () => {
          expect(work["project-service.preview-published"]).toBe(beforeSave.published + 2);
          expect(applies(await counters.counts())).toBe(applies(beforeSave.host) + 2);
        },
        { timeout: 60_000, interval: 50 },
      );
      // Its cancel reaches the host before the next step reads the host's counters.
      const ended = (counts: Record<string, number>) =>
        host(counts, "server-host.preview.aborted") +
        host(counts, "server-host.preview.generation.disposed");
      const endedBefore = ended(await counters.counts());
      again.cancel();
      await vi.waitFor(
        async () => {
          expect(work["project-service.preview.reverted"]).toBe(beforeSave.reverted + 2);
          expect(ended(await counters.counts())).toBe(endedBefore + 1);
        },
        { timeout: 10_000, interval: 50 },
      );

      // A save whose call decoded no candidate paints its own plan, its moved server included:
      // the provisional server applies before the commit, which then takes it in place.
      const hostBefore = await counters.counts();
      const saveId = ++invocation;
      const args = {
        target: { kind: "project" },
        patch:
          '*** Begin Patch\n*** Update File: src/greeting.ts\n@@\n-  return "hi";\n+  return "hey";\n*** End Patch\n',
      };
      agent.notify({ phase: "start", toolName: "apply_patch" }, saveId);
      // Only the target arrived: the call owns the project, and its patch has not closed.
      agent.notify({ phase: "delta", delta: '{"target":{"kind":"project"},"patch":"' }, saveId);
      const painted = await agent.call("apply_patch", args, saveId);
      expect(painted, JSON.stringify(painted)).toMatchObject({ status: "saved" });
      agent.notify({ phase: "settled" }, saveId);
      await waitForServed(started.runtime, 2);
      // The three previews above, the two around the Secrets save, and this save's paint.
      expect(work["project-service.preview-published"]).toBe(6);
      await vi.waitFor(
        async () => {
          const after = await counters.counts();
          for (const [name, added] of [
            ["server-host.preview.applied", 1],
            ["server-host.preview.committed", 1],
            ["server-host.preview.aborted", 0],
          ] as const)
            expect(host(after, name) - host(hostBefore, name), name).toBe(added);
        },
        { timeout: 10_000, interval: 50 },
      );

      // The held package shows at its save: the release activates with it.
      expect(
        await submitSource(started.runtime, HOME_PAGE_PATH, HOME_PAGE("saved"), "package", [
          { path: generationPrefixes.package.path, text: generationPrefixes.package.source },
        ]),
      ).toMatchObject({ kind: "accepted" });
      await waitForServed(started.runtime, 3);
      const next = session.acceptedSnapshot();
      const release = await publicationAt(session.acceptedHistory, {
        head: next.head,
        acceptedRevisionId: next.accepted.acceptedRevisionId,
        acceptedRecordId: next.accepted.acceptedRecordId,
      });
      expect(acceptedServerArtifactFromPublication(release).serverPackages).toContain("seroval");
    } finally {
      agent?.close();
      if (previousSink === undefined) delete holder.__karstWorkSinkV1;
      else holder.__karstWorkSinkV1 = previousSink;
      await started.service.close();
      await counters.close();
      await rm(fixture.root, { recursive: true, force: true });
    }
  }, 240_000);

  it("on the empty starter, a collection-only prefix publishes under the saved server with no apply or attach, and a native first server holds; a streamed first collection and query attaches the database, previews on a provisional generation that reads the collection empty, and its save adopts that Worker in the same host", async () => {
    const fixture = await historySourcedFixture({ opening: true });
    const work: Record<string, number> = {};
    const holder = globalThis as { __karstWorkSinkV1?: unknown };
    const previousSink = holder.__karstWorkSinkV1;
    holder.__karstWorkSinkV1 = {
      count(name: string, amount: number) {
        if (
          name.startsWith("project-service.preview") ||
          name.startsWith("project-service.database-attach")
        )
          work[name] = (work[name] ?? 0) + amount;
      },
      span: () => undefined,
      mark(name: string) {
        if (name.startsWith("project-service.preview")) work[name] = (work[name] ?? 0) + 1;
      },
    };
    const counters = await observeChildWorkCounters("server-host.");
    const started = await startHistorySourcedRuntime(fixture);
    let agent: Awaited<ReturnType<typeof openAgent>> | undefined;
    let spy: { mockRestore(): void } | undefined;
    try {
      await waitForServed(started.runtime, 0);
      // Each host child's launch directory is named by its token.
      const application = join(fixture.project.karstDirectory, "runtime", "application");
      const hosts = async () =>
        (await readdir(application)).filter((name) => name.startsWith(".host-")).sort();
      const starter = await hosts();
      expect(starter).toHaveLength(1);
      const sqliteFile = join(fixture.project.karstDirectory, "runtime", "sqlite");
      expect(existsSync(sqliteFile)).toBe(false);
      // The material each preview apply stages, whose operations a page calls.
      const applied: BoundProjectPublication[] = [];
      const applyPreview = NodeLocalProcessAdapter.prototype.applyPreview;
      spy = vi
        .spyOn(NodeLocalProcessAdapter.prototype, "applyPreview")
        .mockImplementation(function (this: NodeLocalProcessAdapter, publication, ...rest) {
          applied.push(publication);
          return applyPreview.call(this, publication, ...rest);
        });

      agent = await openAgent(fixture.project);
      const host = (name: string) => async () => (await counters.counts())[name] ?? 0;
      const generations = host("server-host.preview.generation.applied");
      // A streamed `source_edit` whose first prefix adds a collection module beside a static page
      // edit: neither side runs authored server code and only the collection generation moved,
      // so the page publishes under the saved server, which the host keeps:
      // no apply, no database attach and no hold.
      const schemaId = 0x4aff;
      const write = (path: string, source: string) =>
        `,${JSON.stringify({ kind: "write", path, source })}`;
      agent.notify({ phase: "start", toolName: "source_edit" }, schemaId);
      agent.notify(
        {
          phase: "delta",
          delta: `{"target":{"kind":"project"},"files":[${write(FIRST_TASKS_FILES[0].path, FIRST_TASKS_FILES[0].source).slice(1)}${write(HOME_PAGE_PATH, "export default function Home() {\n  return <main>Tasks soon</main>;\n}\n")}`,
        },
        schemaId,
      );
      await vi.waitFor(() => expect(work["project-service.preview-published"]).toBe(1), {
        timeout: 60_000,
        interval: 50,
      });
      expect(Object.keys(work).filter((name) => name.includes(".held."))).toEqual([]);
      expect(work["project-service.database-attach.preview"]).toBeUndefined();
      expect(await generations()).toBe(0);
      expect(await host("server-host.preview.applied")()).toBe(0);
      // The next prefix adds a `"use server"` query a new page reads: its server is applied on a
      // provisional generation, then the page publishes.
      agent.notify(
        {
          phase: "delta",
          delta:
            write(FIRST_TASKS_FILES[1].path, FIRST_TASKS_FILES[1].source) +
            write("src/routes/tasks.tsx", FIRST_TASKS_FILES[2].source),
        },
        schemaId,
      );
      await vi.waitFor(
        async () => {
          expect(work["project-service.preview-published"]).toBe(2);
          expect(await generations()).toBe(1);
        },
        { timeout: 60_000, interval: 50 },
      );
      expect(work["project-service.database-attach.preview"]).toBe(1);
      agent.notify({ phase: "cancel" }, schemaId);
      await vi.waitFor(
        async () => {
          expect(work["project-service.preview.reverted"]).toBe(1);
          expect(await host("server-host.preview.generation.disposed")()).toBe(1);
        },
        { timeout: 10_000, interval: 50 },
      );
      // A native first server: a `"use esm"` module whose server function a page calls. Its
      // statements are pinned, so delivery holds it before the server step and publishes nothing.
      const nativeId = 0x4afe;
      agent.notify({ phase: "start", toolName: "source_edit" }, nativeId);
      agent.notify(
        {
          phase: "delta",
          delta: `{"target":{"kind":"project"},"files":[${write(
            "src/ping.ts",
            '"use esm";\n\nexport async function ping() {\n  "use server";\n  return "pong";\n}\n',
          ).slice(1)}${write(
            HOME_PAGE_PATH,
            'import { ping } from "../ping";\n\nexport default function Home() {\n  return <main><button onClick={() => ping()}>ping</button></main>;\n}\n',
          )}`,
        },
        nativeId,
      );
      await vi.waitFor(
        () =>
          expect(Object.keys(work).filter((name) => name.includes(".held."))).toEqual([
            "project-service.preview.held.native-statements",
          ]),
        { timeout: 60_000, interval: 50 },
      );
      expect(work["project-service.preview-published"]).toBe(2);
      agent.notify({ phase: "cancel" }, nativeId);
      for (const name of Object.keys(work)) if (name.includes(".held.")) delete work[name];
      const id = 0x4b00;
      // One `apply_patch` adding the collection and the query, and replacing the starter's page.
      const lines = (text: string, sign: "+" | "-") =>
        text
          .trimEnd()
          .split("\n")
          .map((line) => `${sign}${line}\n`)
          .join("");
      const starterHome = await readFile(join(CHECKOUT_STARTERS, "empty", HOME_PAGE_PATH), "utf8");
      const patch = `*** Begin Patch\n${FIRST_TASKS_FILES.map((file) =>
        file.path === HOME_PAGE_PATH
          ? `*** Update File: ${file.path}\n@@\n${lines(starterHome, "-")}${lines(file.source, "+")}`
          : `*** Add File: ${file.path}\n${lines(file.source, "+")}`,
      ).join("")}*** End Patch\n`;
      const args = { target: { kind: "project" }, patch };
      const source = JSON.stringify(args);
      agent.notify({ phase: "start", toolName: "apply_patch" }, id);
      // The patch is closed; the call is not.
      agent.notify({ phase: "delta", delta: source.slice(0, -1) }, id);
      // The saved image runs no record: the host boots the candidate on the attached database.
      await vi.waitFor(
        async () => {
          expect(work["project-service.preview-published"]).toBe(3);
          expect(await counters.counts()).toMatchObject({
            "server-host.preview.generation.applied": 2,
          });
        },
        { timeout: 60_000, interval: 50 },
      );
      expect(work["project-service.database-attach.preview"]).toBe(1);
      expect(Object.keys(work).filter((name) => name.includes(".held."))).toEqual([]);
      // The attach and the apply wrote nothing: the lazy source created no file.
      expect(existsSync(sqliteFile)).toBe(false);
      // A page call runs the candidate's query on the provisional generation: the new collection
      // reads empty. A native query writes no journal row, so the read still creates no file.
      expect(await readQueryOf(started.runtime, applied.at(-1)!, "listTasks")).toEqual({
        status: 200,
        value: [],
      });
      expect(existsSync(sqliteFile)).toBe(false);
      const booted = await counters.counts();

      // The call ends and saves: the preview's Worker becomes the first server, in the same host.
      agent.notify({ phase: "delta", delta: source.slice(-1) }, id);
      agent.notify({ phase: "arguments-end" }, id);
      const saved = await agent.call("apply_patch", args, id);
      expect(saved, JSON.stringify(saved)).toMatchObject({ status: "saved" });
      agent.notify({ phase: "settled" }, id);
      await waitForServed(started.runtime, 1);
      expect(await hosts()).toEqual(starter);
      const after = await counters.counts();
      expect(after).toMatchObject({ "server-host.preview.generation.adopted": 1 });
      // No generation booted at the save, and none disposed.
      const boots = (counts: Record<string, number>) =>
        Object.entries(counts).filter(
          ([name]) =>
            name.startsWith("server-host.spare.taken.") ||
            name === "server-host.preview.generation.applied" ||
            name === "server-host.preview.generation.disposed",
        );
      expect(boots(after)).toEqual(boots(booted));
      expect(work["project-service.database-attach.save"]).toBeUndefined();
      expect(work["project-service.database-attach.failed"]).toBeUndefined();
      // The adopted Worker serves the saved release's own call.
      const next = started.runtime.session;
      if (next.kind !== "ready") throw new Error("Expected actual project authoring owner");
      const snapshot = next.acceptedSnapshot();
      const release = await publicationAt(next.acceptedHistory, {
        head: snapshot.head,
        acceptedRevisionId: snapshot.accepted.acceptedRevisionId,
        acceptedRecordId: snapshot.accepted.acceptedRecordId,
      });
      expect(await readQueryOf(started.runtime, release, "listTasks")).toEqual({
        status: 200,
        value: [],
      });
    } finally {
      spy?.mockRestore();
      agent?.close();
      if (previousSink === undefined) delete holder.__karstWorkSinkV1;
      else holder.__karstWorkSinkV1 = previousSink;
      await started.service.close();
      await counters.close();
      await rm(fixture.root, { recursive: true, force: true });
    }
  }, 240_000);

  it("a recovered save ends no open preview: a streamed write refused unsent and cancelled at the run's end leaves every page on the accepted revision", async () => {
    // Live tracker.1 (BUGS #6446): a run recovered its earlier save while a later write's preview
    // was painted. The recovery answered `saved` and ended that preview as a landed save does,
    // to wait for a release no commit would bring, so a page opened after the run still showed it.
    const fixture = await historySourcedFixture({
      opening: true,
      protocols: ["patch", "source-edit"],
    });
    const started = await startHistorySourcedRuntime(fixture);
    let agent: Awaited<ReturnType<typeof openAgent>> | undefined;
    try {
      await waitForServed(started.runtime, 0);
      agent = await openAgent(fixture.project);
      const write = (label: string) => ({
        target: { kind: "project" },
        files: [
          {
            kind: "write",
            path: HOME_PAGE_PATH,
            source: `"use interpreter";\n${HOME_PAGE(label)}`,
          },
        ],
      });
      const savedId = 0x6446;
      expect(await agent.call("source_edit", write("Saved"), savedId)).toMatchObject({
        status: "saved",
      });
      await waitForServed(started.runtime, 1);
      const page = await installedPage(started.runtime.browserUrl);
      expect(await page.preview()).toEqual({ revision: 1, kind: "saved" });

      const streamedId = savedId + 1;
      agent.notify({ phase: "start", toolName: "source_edit" }, streamedId);
      agent.notify({ phase: "delta", delta: JSON.stringify(write("Insurance value")) }, streamedId);
      await expect
        .poll(async () => (await page.preview()).kind, { timeout: 60_000, interval: 100 })
        .toBe("preview");
      // An exact retry of the earlier save and its recovery answer `saved` and commit nothing.
      expect(await agent.call("source_edit", write("Saved"), savedId)).toMatchObject({
        status: "saved",
      });
      expect(await agent.call("recover_write", {}, savedId)).toMatchObject({
        outcome: "recovered",
        result: { status: "saved" },
      });
      // The streamed write was refused before it was sent; the run's end cancels its preview.
      agent.notify({ phase: "cancel" }, streamedId);
      await expect
        .poll(async () => (await page.preview()).kind, { timeout: 15_000, interval: 100 })
        .toBe("saved");
      // A page that connects after the run sees the accepted revision only.
      const later = await installedPage(started.runtime.browserUrl);
      expect(await later.preview()).toEqual({ revision: 1, kind: "saved" });
      expect((await started.runtime.status()).delivery).toMatchObject({
        kind: "served",
        acceptedHead: { seq: 1 },
      });
    } finally {
      agent?.close();
      await started.service.close();
      await rm(fixture.root, { recursive: true, force: true });
    }
  }, 240_000);
});

/** A page on the served release that reports it installed it, and the preview it would fetch. */
async function installedPage(browserUrl: string) {
  const origin = new URL(browserUrl).origin;
  const carrier = ((path: string | URL | Request, init?: RequestInit) =>
    fetch(new URL(path instanceof Request ? path.url : path, origin), {
      ...init,
      headers: { ...Object.fromEntries(new Headers(init?.headers)), origin },
    })) as typeof fetch;
  const bootstrap = ownProjectBrowserBootstrapV1(
    JSON.parse(
      /data-project-bootstrap>([^<]+)<\/script>/u.exec(await (await carrier("/")).text())![1]!,
    ),
  );
  const browser = createProjectBrowserTransport({ bootstrap, fetch: carrier });
  const snapshot = await browser.requestSnapshot();
  await browser.postClientState(
    {
      revision: 1,
      kind: "installed",
      cursor: snapshot.cursor,
      projectId: snapshot.release.projectId,
      versionId: snapshot.release.versionId,
    },
    snapshot.release,
  );
  const headers = {
    [PROJECT_BROWSER_CLIENT_HEADER]: bootstrap.browserClientId,
    [PROJECT_BROWSER_PROJECT_HEADER]: snapshot.release.projectId,
    [PROJECT_BROWSER_VERSION_HEADER]: snapshot.release.versionId,
    [PROJECT_BROWSER_PUBLICATION_HEADER]: snapshot.release.publicationRef,
    [PROJECT_BROWSER_REVISION_HEADER]: snapshot.release.revision.digest,
    [PROJECT_BROWSER_STYLESHEET_HEADER]: snapshot.release.stylesheet.digest,
    [INTERPRETED_HAVE_HEADER_V1]: "none",
  };
  return {
    async preview() {
      const response = await carrier(PREVIEW_PATH_V1, { headers });
      expect(response.status).toBe(200);
      return ownPreviewResponseV1(await response.json());
    },
  };
}

/**
 * Reads query `name` of `publication`'s server through the browser gateway, as a page on the served
 * release does: while a preview is applied over that release, the host runs it there.
 */
async function readQueryOf(
  runtime: Awaited<ReturnType<typeof startHistorySourcedRuntime>>["runtime"],
  publication: BoundProjectPublication,
  name: string,
): Promise<{ readonly status: number; readonly value: unknown }> {
  const reference = decodeNativeSolidDataOperations(
    acceptedServerArtifactFromPublication(publication).nativeSolidDataOperations!,
  ).serverReferences.find((row) => row.transport === "query" && row.exportName === name);
  if (reference === undefined) throw new Error(`No query ${name}`);
  const client = await browserClient(runtime.browserUrl);
  const response = await fetch(
    new URL(
      `/_server/data/${encodeURIComponent(reference.serverReferenceId)}?args=${encodeURIComponent("[]")}`,
      runtime.browserUrl,
    ),
    {
      headers: {
        origin: new URL(runtime.browserUrl).origin,
        [PROJECT_BROWSER_CLIENT_HEADER]: client.clientId,
        ...releaseHeaders(client.current),
      },
    },
  );
  const body = JSON.parse(await response.text()) as { readonly value?: unknown };
  return { status: response.status, value: body.value };
}

/**
 * Each history database file under the project's state directory, by path, with a digest of each
 * table's committed rows, read through a connection of its own (the WAL included), so a mismatch
 * names its table. History compresses the rows a commit stored raw and checkpoints its WAL some
 * time after the delivery, which rewrites the file and a row's codec and bytes but no committed
 * content: a zstd row is digested as its raw codec and bytes.
 */
async function databaseFiles(karst: string): Promise<Record<string, Record<string, string>>> {
  const found: Record<string, Record<string, string>> = {};
  for (const entry of await readdir(karst, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !/\.(sqlite|db)$/u.test(entry.name)) continue;
    const path = join(entry.parentPath, entry.name);
    const database = new DatabaseSync(path, { readOnly: true });
    try {
      const digests: Record<string, string> = {};
      const tables = database
        .prepare("select name from sqlite_schema where type = 'table' order by name")
        .all() as { name: string }[];
      for (const { name } of tables) {
        // Delivery acknowledges an accepted revision after it serves, at a time of its own; the
        // table holds only rows keyed to accepted entries (its foreign key), never a preview's.
        if (name === "delivery_acknowledgements") continue;
        const rows = database
          .prepare(`select * from "${name.replaceAll('"', '""')}"`)
          .all()
          .map((row) => {
            const { codec, bytes } = row as { codec?: unknown; bytes?: unknown };
            const raw =
              typeof codec === "string" && codec.includes("+zstd") && bytes instanceof Uint8Array
                ? {
                    ...row,
                    codec: codec.replace("+zstd", ""),
                    bytes: new Uint8Array(zstdDecompressSync(bytes)),
                  }
                : row;
            return JSON.stringify(raw, (_key, value: unknown) =>
              value instanceof Uint8Array
                ? Buffer.from(value).toString("hex")
                : typeof value === "bigint"
                  ? String(value)
                  : value,
            );
          })
          .sort();
        digests[name] = createHash("sha256").update(rows.join("\n")).digest("hex");
      }
      found[path] = digests;
    } finally {
      database.close();
    }
  }
  return found;
}

/**
 * The application database's schema and every table's rows, read through a connection of its own:
 * the host keeps the file open in WAL mode, so a committed write need not reach the main file.
 */
function applicationDatabase(karst: string): Readonly<{
  schema: readonly unknown[];
  rows: Readonly<Record<string, readonly unknown[]>>;
}> {
  const database = new DatabaseSync(join(karst, "runtime", "sqlite"), { readOnly: true });
  try {
    const schema = database
      .prepare("select type, name, tbl_name, sql from sqlite_schema order by type, name")
      .all() as { type: string; name: string }[];
    const rows: Record<string, readonly unknown[]> = {};
    for (const { type, name } of schema)
      if (type === "table")
        rows[name] = database.prepare(`select * from "${name.replaceAll('"', '""')}"`).all();
    return { schema, rows };
  } finally {
    database.close();
  }
}

it("previews a body edit of a file page in a routed, interpreted project", async () => {
  const opened = await historySourcedFixture({ opening: true });
  // Only interpreted client modules preview.
  await writeFile(
    join(opened.root, "karst.config.json"),
    JSON.stringify({
      data: { database: { kind: "pglite" } },
      agent: { protocols: ["patch"] },
      authoring: { nativeFilesystem: false },
      routing: HISTORY_SOURCED_ROUTING,
      delivery: { ssr: false },
      execution: { previews: true, defaultExecutor: "interpreter", interpreterProfile: "relaxed" },
    }),
  );
  const fixture = {
    ...opened,
    project: await validateProjectRoot(opened.root, nodeProjectRootFileSystem),
  };
  const started = await startHistorySourcedRuntime(fixture);
  try {
    await waitForServed(started.runtime, 0);
    const routed = await submitSource(
      started.runtime,
      HOME_PAGE_PATH,
      HOME_PAGE("one"),
      "edit-the-home-page",
    );
    expect(routed, JSON.stringify(routed)).toMatchObject({ kind: "accepted" });
    await waitForServed(started.runtime, 1);
    const session = started.runtime.session;
    if (session.kind !== "ready") throw new Error("Expected actual project authoring owner");
    await session.useAuthoring(async (final) => {
      const target = { kind: "project" as const };
      const basis = { kind: "project" as const, snapshot: session.acceptedSnapshot() };
      const files = [{ kind: "write" as const, path: HOME_PAGE_PATH, source: HOME_PAGE("two") }];
      const adapter = createProjectSourceTargetAdapterV1({
        entryModule: "src/app.tsx",
        host: final.host,
        history: session.acceptedHistory,
        derivationContext: final.derivationContext,
        deliver: async () => {},
      });
      const coordinator = createSourceTargetAuthoringCoordinatorV1({
        target,
        adapter,
        backing: createMemorySourceTargetAuthoringBackingV1(),
      });
      const publish = vi.fn();
      const delivery = createProjectSourcePreviewDeliveryV1({
        adapter,
        host: final.host,
        served: {
          publishApplicationPreview: publish,
          revertApplicationPreview: vi.fn(),
          previewServable: () => undefined,
        } as unknown as ServedReleaseV1,
      });
      const diagnostic = vi.fn();
      const previews = createSourceTargetPreviewsV1({
        catalogRecords: () => NO_CATALOG_RECORDS_V1,
        owner: () => ({ adapter, coordinator }),
        diagnostic,
        deliver: (candidate) => delivery.deliver(candidate),
        revert: async (_target, epoch) => delivery.revert(epoch),
      });
      const context = {
        revision: 1 as const,
        transport: "mcp" as const,
        invocationId: `ati1_b3:${"3".repeat(32)}` as const,
        attachment: { revision: 1 as const, client: "other" as const, key: "routed-preview" },
      };
      await previews.event(context, { phase: "start", toolName: "source_edit" });
      await previews.event(context, {
        phase: "delta",
        delta: JSON.stringify({ target, basis, files }),
      });
      await previews.idle();
      expect(diagnostic.mock.calls.map(([error]) => String(error))).toEqual([]);
      expect(publish).toHaveBeenCalledTimes(1);
      await previews.event(context, { phase: "settled" });
    });
  } finally {
    await started.service.close();
    await rm(fixture.root, { recursive: true, force: true });
  }
}, 120_000);

/**
 * A started interpreted project whose saved revision adds `saved` beside `HOME_PAGE("one")`, and
 * `preview(files)`: one streamed `source_edit` of `files` delivered to a gateway double, answering
 * the held reasons it counted, the carried values it published and what `previewCarriedOf`
 * computes from the delivered handoff.
 */
async function savedServerProject(
  saved: readonly { readonly path: string; readonly text: string }[],
  home = HOME_PAGE("one"),
  ssr = false,
  // A server-rendered UI projection runs compiled modules.
  defaultExecutor: "esm" | "interpreter" | { client: "interpreter"; server: "esm" } = ssr
    ? "esm"
    : "interpreter",
) {
  const opened = await historySourcedFixture({ opening: true });
  await writeFile(
    join(opened.root, "karst.config.json"),
    JSON.stringify({
      data: { database: { kind: "pglite" } },
      agent: { protocols: ["patch"] },
      authoring: { nativeFilesystem: false },
      routing: HISTORY_SOURCED_ROUTING,
      delivery: { ssr },
      execution: {
        previews: true,
        defaultExecutor,
        interpreterProfile: "relaxed",
      },
    }),
  );
  const fixture = {
    ...opened,
    project: await validateProjectRoot(opened.root, nodeProjectRootFileSystem),
  };
  const started = await startHistorySourcedRuntime(fixture);
  let calls = 0;
  return {
    async preview(
      files: readonly { readonly path: string; readonly source: string }[],
      options: {
        /** The live host's port; without it a candidate with its own server holds `server-pending`. */
        readonly server?: ProjectSourcePreviewServerPortV1;
        /** Rewrites the handoff the host prepared, before delivery reads it. */
        readonly handoff?: (handoff: PreparedRevisionHandoffV1) => PreparedRevisionHandoffV1;
        /** Replaces the shape the candidate's read found, as an answered read would give it. */
        readonly shape?: SourceTargetPreviewDeliveryV1["shape"];
      } = {},
    ) {
      const { server } = options;
      const session = started.runtime.session;
      if (session.kind !== "ready") throw new Error("Expected actual project authoring owner");
      // The release pages run: the saved side of the style comparison.
      const accepted = session.acceptedSnapshot();
      const served = await publicationAt(session.acceptedHistory, {
        head: accepted.head,
        acceptedRevisionId: accepted.accepted.acceptedRevisionId,
        acceptedRecordId: accepted.accepted.acceptedRecordId,
      });
      return session.useAuthoring(async (final) => {
        const target = { kind: "project" as const };
        const basis = { kind: "project" as const, snapshot: session.acceptedSnapshot() };
        const adapter = createProjectSourceTargetAdapterV1({
          entryModule: "src/app.tsx",
          host: final.host,
          history: session.acceptedHistory,
          derivationContext: final.derivationContext,
          deliver: async () => {},
        });
        // Each step's refusal, as `<code>` or `<code>:<tsCode>` per row.
        const refusals: string[][] = [];
        const coordinator = createSourceTargetAuthoringCoordinatorV1({
          target,
          adapter: {
            ...adapter,
            async prepare(...args) {
              const value = await adapter.prepare(...args);
              if (value.kind === "refused")
                refusals.push(
                  value.diagnostics.map((row) => {
                    const tsCode = (row.repair?.params as { tsCode?: number } | undefined)?.tsCode;
                    return tsCode === undefined ? row.code : `${row.code}:${tsCode}`;
                  }),
                );
              return value;
            },
          },
          backing: createMemorySourceTargetAuthoringBackingV1(),
        });
        const publish = vi.fn();
        const computed: unknown[] = [];
        const delivery = createProjectSourcePreviewDeliveryV1({
          adapter,
          host: {
            preparedPreviewMaterial(candidate) {
              const handoff = final.host.preparedPreviewMaterial?.(candidate);
              if (handoff?.acceptedFacts !== undefined) {
                const saved = handoff.acceptedFacts.ownerOutputs.server.artifact;
                const next = handoff.facts.ownerOutputs.server.artifact;
                // Forward: what the candidate carries; backward: the saved side's table.
                computed.push([previewCarriedOf(saved, next), previewCarriedOf(next, saved)]);
              }
              return handoff === undefined || options.handoff === undefined
                ? handoff
                : options.handoff(handoff);
            },
          } as ProjectAuthoringHostV2,
          served: {
            publishApplicationPreview: publish,
            revertApplicationPreview: vi.fn(),
            previewServable: () => served,
          } as unknown as ServedReleaseV1,
          ...(server === undefined
            ? {}
            : { server: { port: server, endPreview: async () => {}, diagnostic: vi.fn() } }),
        });
        const diagnostic = vi.fn();
        const previews = createSourceTargetPreviewsV1({
          catalogRecords: () => NO_CATALOG_RECORDS_V1,
          owner: () => ({ adapter, coordinator }),
          diagnostic,
          deliver: (candidate) =>
            delivery.deliver(
              options.shape === undefined ? candidate : { ...candidate, shape: options.shape },
            ),
          revert: async (_target, epoch) => delivery.revert(epoch),
        });
        calls += 1;
        const context = {
          revision: 1 as const,
          transport: "mcp" as const,
          invocationId: `ati1_b3:${String(calls).repeat(32)}` as const,
          attachment: { revision: 1 as const, client: "other" as const, key: `call-${calls}` },
        };
        const held: Record<string, number> = {};
        const holder = globalThis as { __karstWorkSinkV1?: unknown };
        holder.__karstWorkSinkV1 = {
          count(name: string, amount: number) {
            if (name.startsWith("project-service.preview.held."))
              held[name.slice("project-service.preview.held.".length)] =
                (held[name.slice("project-service.preview.held.".length)] ?? 0) + amount;
          },
          span: () => undefined,
          mark: () => undefined,
        };
        try {
          await previews.event(context, { phase: "start", toolName: "source_edit" });
          await previews.event(context, {
            phase: "delta",
            delta: JSON.stringify({
              target,
              basis,
              files: files.map((file) => ({ kind: "write", ...file })),
            }),
          });
          await previews.idle();
        } finally {
          delete holder.__karstWorkSinkV1;
        }
        expect(diagnostic.mock.calls.map(([error]) => String(error))).toEqual([]);
        await previews.event(context, { phase: "settled" });
        return {
          held,
          carried: publish.mock.calls.map((call) => call[3] as Record<string, unknown>),
          computed,
          refusals,
          styles: publish.mock.calls.map(
            (call) => call[4] as { cssContentId: string; bytes: Uint8Array } | undefined,
          ),
        };
      });
    },
    async start() {
      await waitForServed(started.runtime, 0);
      // Under SSR the starter's entry is a client level (placement cannot resolve its `<Title>` and
      // `<Meta>`), so every route below it is client code; a UI-projection root needs an entry
      // without head tags.
      if (ssr) {
        const entry = await submitSource(started.runtime, "src/app.tsx", PLAIN_ENTRY, "entry");
        expect(entry, JSON.stringify(entry)).toMatchObject({ kind: "accepted" });
      }
      const result = await submitSource(started.runtime, HOME_PAGE_PATH, home, "saved-server", [
        ...saved,
      ]);
      expect(result, JSON.stringify(result)).toMatchObject({ kind: "accepted" });
      await waitForServed(started.runtime, ssr ? 2 : 1);
    },
    async close() {
      await started.service.close();
      await rm(fixture.root, { recursive: true, force: true });
    },
  };
}

const ADD_NOTE = {
  path: "src/notes.ts",
  text: 'export async function addNote(body: string) {\n  "use server";\n  return body;\n}\n',
};

// The page answers the action directly, without the single-flight setup the saved page lacks.
it("carries the table of a candidate adding the first action, which the saved page installed no setup for", async () => {
  const project = await savedServerProject([ADD_NOTE]);
  try {
    await project.start();
    const { held, computed } = await project.preview([
      {
        path: HOME_PAGE_PATH,
        source:
          'import { action, useAction } from "@solidjs/router";\nimport { addNote } from "../notes";\n\n' +
          'const add = action(addNote, "add-note");\n\nexport default function Home() {\n' +
          '  const run = useAction(add);\n  return <main><button onClick={() => run("x")}>add</button></main>;\n}\n',
      },
    ]);
    // The action moves the server record, so the table is published once the candidate's own
    // server is applied; no harness server here.
    expect(held).toEqual({ "server-pending": 1 });
    expect(computed).toHaveLength(1);
    const [forward] = computed[0] as readonly {
      readonly serverIdentities?: NativeServerIdentitiesV1;
    }[];
    const table = forward!.serverIdentities;
    expect(table?.actions).toHaveLength(1);
    expect(table?.callables.map((row) => row.serverReferenceId)).toContain(
      table?.actions[0]!.serverReferenceId,
    );
  } finally {
    await project.close();
  }
}, 120_000);

it("publishes a page added beside an action under the saved server without carrying the table, which differs only in route rows", async () => {
  const project = await savedServerProject(
    [ADD_NOTE],
    'import { action, useAction } from "@solidjs/router";\nimport { addNote } from "../notes";\n\n' +
      'const add = action(addNote, "add-note");\n\nexport default function Home() {\n' +
      '  const run = useAction(add);\n  return <main><button onClick={() => run("x")}>add</button></main>;\n}\n',
  );
  try {
    await project.start();
    // The page keeps the saved table: an action from the new page goes as a direct call, and the
    // server the action reaches is the saved one.
    const { held, carried, computed } = await project.preview([
      {
        path: "src/routes/books.tsx",
        source: "export default function Books() {\n  return <main>books</main>;\n}\n",
      },
    ]);
    expect(held).toEqual({});
    expect(carried).toEqual([{}]);
    expect(computed).toEqual([[{}, {}]]);
  } finally {
    await project.close();
  }
}, 120_000);

/** A home page reading an inline server query that answers `label`. */
const QUERY_HOME = (label: string) =>
  'import { query } from "@solidjs/router";\nimport { createMemo } from "solid-js";\n\n' +
  `const greeting = query(async () => {\n  "use server";\n  return "${label}";\n}, "greeting");\n\n` +
  "export default function Home() {\n  const value = createMemo(() => greeting());\n" +
  "  return <main>{value()}</main>;\n}\n";

const GREET = (label: string) =>
  `import { GET } from "@solidjs/web/server-functions";\n\nexport const greet = GET(async () => {\n  "use server";\n  return "${label}";\n});\n`;

it("computes the carried table of a server body edit with the query's new source reference", async () => {
  const project = await savedServerProject(
    [{ path: "src/greet.ts", text: GREET("one") }],
    'import { query } from "@solidjs/router";\nimport { createMemo } from "solid-js";\nimport { greet } from "../greet";\n\n' +
      'const greeting = query(greet, "greeting");\n\nexport default function Home() {\n' +
      "  const value = createMemo(() => greeting());\n  return <main>{value()}</main>;\n}\n",
  );
  try {
    await project.start();
    const { held, computed } = await project.preview([
      { path: "src/greet.ts", source: GREET("two") },
    ]);
    // The candidate's table, with the query's new source reference. A server body edit changes the
    // server record, so the table is published only once the candidate's own server is applied.
    expect(held).toEqual({ "server-pending": 1 });
    expect(computed).toHaveLength(1);
    const [forward, backward] = computed[0] as readonly {
      readonly serverIdentities: NativeServerIdentitiesV1;
    }[];
    const [query] = forward!.serverIdentities.queries;
    const [saved] = backward!.serverIdentities.queries;
    expect(query!.queryId).toBe(saved!.queryId);
    expect(query!.sourceServerReferenceId).not.toBe(saved!.sourceServerReferenceId);
  } finally {
    await project.close();
  }
}, 120_000);

it("holds `identity-table` for a changed table on a UI-projection root", async () => {
  const project = await savedServerProject([], QUERY_HOME("one"), true);
  try {
    await project.start();
    expect(
      await project.preview([{ path: HOME_PAGE_PATH, source: QUERY_HOME("two") }]),
    ).toMatchObject({ held: { "identity-table": 1 }, carried: [] });
  } finally {
    await project.close();
  }
}, 120_000);

it("carries record and list routes only when the candidate's route rows differ", async () => {
  // The saved page reads a query, so both sides carry native data.
  const project = await savedServerProject([], QUERY_HOME("one"));
  const page = (info: string) =>
    `${info}export default function Books() {\n  return <main>books</main>;\n}\n`;
  try {
    await project.start();
    // A list page adds a list route: the candidate's routes travel, its table (which differs only
    // in its route rows) stays saved.
    expect(
      await project.preview([
        {
          path: "src/routes/books.tsx",
          source: page('export const route = { info: { list: "books" } };\n\n'),
        },
      ]),
    ).toMatchObject({
      held: {},
      carried: [{ recordRoutes: [], listRoutes: [{ collection: "books", path: "/books" }] }],
    });
    // A page with no `route.info` moves no record or list route: nothing travels.
    const plain = await project.preview([{ path: "src/routes/books.tsx", source: page("") }]);
    expect(plain).toMatchObject({ held: {}, carried: [{}] });
    expect(Object.keys(plain.carried[0]!)).toEqual([]);
  } finally {
    await project.close();
  }
}, 120_000);

it("carries the candidate's stylesheet only when its style artifact differs from the served release's", async () => {
  const project = await savedServerProject([]);
  try {
    await project.start();
    // A text edit: the prefix's prepared artifact is the one the served release names.
    expect(
      await project.preview([{ path: HOME_PAGE_PATH, source: HOME_PAGE("two") }]),
    ).toMatchObject({ held: {}, carried: [{}], styles: [undefined] });
    // A class neither the saved source nor the catalog CSS the starter links uses: the candidate's
    // CSS travels with its successor.
    const styled = await project.preview([
      {
        path: HOME_PAGE_PATH,
        source:
          'export default function Home() {\n  return <main class="decoration-wavy">one</main>;\n}\n',
      },
    ]);
    expect(styled.held).toEqual({});
    const [style] = styled.styles;
    expect(style?.cssContentId).toMatch(/^b3:[0-9a-f]+$/);
    expect(new TextDecoder().decode(style!.bytes)).toContain(".decoration-wavy");
  } finally {
    await project.close();
  }
}, 120_000);

it("paints a step only type errors refused, with the candidate's stylesheet; a refusal before the checker, of the library link, or of a type error that throws when run (an unresolved name, a use before declaration, an assignment to a const or an import) paints nothing", async () => {
  const project = await savedServerProject([]);
  const page = (head: string, body: string) =>
    `${head}export default function Home() {\n${body}` +
    '  return <main class="decoration-wavy">one</main>;\n}\n';
  try {
    await project.start();
    // A type error no run throws on (TS2322): the candidate paints with the class's CSS.
    const typed = await project.preview([
      { path: HOME_PAGE_PATH, source: page("", '  const count: number = "one";\n') },
    ]);
    expect(typed.refusals).toEqual([["KST_TYPE_ERROR:2322"]]);
    expect(typed.held).toEqual({});
    expect(typed.carried).toHaveLength(1);
    const [style] = typed.styles;
    expect(new TextDecoder().decode(style!.bytes)).toContain(".decoration-wavy");
    for (const [head, body, code] of [
      // A project module that does not exist.
      ['import { missing } from "../missing";\n', "  missing;\n", "KST_UNRESOLVED_IMPORT"],
      // A free read nothing binds.
      ["", "  notDeclaredAnywhere;\n", "KST_UNRESOLVED_IDENTIFIER"],
      // A client import no browser library serves.
      ['// @ts-ignore\nimport { z } from "zod";\n', "  z;\n", "KST_CLIENT_COMPILE_FAILED"],
      // An unresolved name (TS2305): erased here, but a value read of one throws.
      [
        'import type { NotAType } from "solid-js";\n',
        "  let unset: NotAType | undefined;\n",
        "KST_TYPE_ERROR:2305",
      ],
    ] as const) {
      const refused = await project.preview([{ path: HOME_PAGE_PATH, source: page(head, body) }]);
      expect(refused, head + body).toMatchObject({ held: {}, carried: [] });
      expect(refused.refusals.flat(), head + body).toContain(code);
    }
    // Refused only by a type error that always throws when run: a use before its declaration, an
    // assignment to a const or an import, outside a component (whose body refuses a use before its
    // declaration as KST_COMPONENT_DECLARATION_FORM_INVALID).
    const helper = (body: string) => `function helper() {\n${body}}\n`;
    for (const [head, code] of [
      [helper("  late;\n  const late = 1;\n"), "KST_TYPE_ERROR:2448"],
      [helper("  const fixed = 1;\n  fixed = 2;\n"), "KST_TYPE_ERROR:2588"],
      [
        'import { createSignal } from "solid-js";\n' + helper("  createSignal = createSignal;\n"),
        "KST_TYPE_ERROR:2632",
      ],
    ] as const) {
      const source = page(head, "  helper;\n");
      const refused = await project.preview([{ path: HOME_PAGE_PATH, source }]);
      expect(refused, source).toMatchObject({ held: {}, carried: [] });
      // Type errors only (TS2448 brings TS2454, which alone would paint).
      expect(refused.refusals, source).toHaveLength(1);
      expect(refused.refusals[0], source).toContain(code);
      for (const row of refused.refusals[0]!) expect(row, source).toMatch(/^KST_TYPE_ERROR:/);
    }
  } finally {
    await project.close();
  }
}, 180_000);

/** A final style artifact of `css` naming `assets`. */
const artifactOf = (
  css: string,
  assets: Parameters<typeof finalStyleEmittedAssetManifestV1>[0]["assets"] = [],
): FinalStyleArtifactV1 => {
  const bytes = finalStyleCssV1({ revision: 1, bytes: new TextEncoder().encode(css) });
  const emittedAssets = finalStyleEmittedAssetManifestV1({ revision: 1, assets });
  return finalStyleArtifactV1({
    revision: 1,
    cssContentId: bytes.cssContentId,
    emittedAssetManifestId: emittedAssets.manifestId,
    urlRewritePolicyId: `b3:${"0".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
    css: bytes,
    emittedAssets,
  });
};
it("passes a candidate's previewable renames and row rules to its server's apply", async () => {
  const project = await savedServerProject(
    [{ path: "src/greet.ts", text: GREET("one") }],
    'import { query } from "@solidjs/router";\nimport { createMemo } from "solid-js";\nimport { greet } from "../greet";\n\n' +
      'const greeting = query(greet, "greeting");\n\nexport default function Home() {\n' +
      "  const value = createMemo(() => greeting());\n  return <main>{value()}</main>;\n}\n",
  );
  const apply = vi.fn(async () => Object.freeze({ kind: "unchanged" as const }));
  let savedRecordId: string | null = null;
  const server: ProjectSourcePreviewServerPortV1 = {
    basis: () => ({ recordId: savedRecordId, releaseImageId: "image" }),
    apply: apply as unknown as ProjectSourcePreviewServerPortV1["apply"],
    abort: async () => {},
    onEnded: () => {},
  };
  const renames = [{ kind: "field", entity: "Task", from: "note", to: "remark" }] as const;
  const rowRules = [{ misfit: "not-null/Task/remark", action: "delete-rows" }] as const;
  try {
    await project.start();
    await project.preview([{ path: "src/greet.ts", source: GREET("two") }], {
      server,
      handoff: (handoff) => {
        savedRecordId = handoff.acceptedFacts!.ownerOutputs.server.artifact.serverRecordId ?? null;
        return handoff;
      },
      shape: { kind: "previewable", renames, rowRules },
    });
    expect(apply.mock.calls.map((call) => (call as unknown[])[4])).toEqual([{ renames, rowRules }]);
  } finally {
    await project.close();
  }
}, 120_000);

const JPEG = Object.freeze({
  path: "src/bg.jpg",
  contentId: hashCanonicalId("pa1_b3:", new Uint8Array([0xff, 0xd8, 0xff])),
  byteLength: 3,
  mimeType: "image/jpeg" as const,
});

it("holds `style-assets` for a candidate whose stylesheet emits an asset, before its server applies", async () => {
  const project = await savedServerProject(
    [{ path: "src/greet.ts", text: GREET("one") }],
    'import { query } from "@solidjs/router";\nimport { createMemo } from "solid-js";\nimport { greet } from "../greet";\n\n' +
      'const greeting = query(greet, "greeting");\n\nexport default function Home() {\n' +
      "  const value = createMemo(() => greeting());\n  return <main>{value()}</main>;\n}\n",
  );
  const apply = vi.fn(async () => Object.freeze({ kind: "unchanged" as const }));
  // The live host runs the saved record: without the hold, the candidate's server would apply.
  let savedRecordId: string | null = null;
  const server: ProjectSourcePreviewServerPortV1 = {
    basis: () => ({ recordId: savedRecordId, releaseImageId: "image" }),
    apply: apply as unknown as ProjectSourcePreviewServerPortV1["apply"],
    abort: async () => {},
    onEnded: () => {},
  };
  try {
    await project.start();
    // A history-sourced project has no asset files to author, so the candidate's prepared sheet
    // gains one here: its url()s would name routes only its own compile input keys.
    const result = await project.preview([{ path: "src/greet.ts", source: GREET("two") }], {
      server,
      handoff: (handoff) => {
        savedRecordId = handoff.acceptedFacts!.ownerOutputs.server.artifact.serverRecordId ?? null;
        return Object.freeze({
          ...handoff,
          style: Object.freeze({
            ...handoff.style!,
            material: Object.freeze({
              ...handoff.style!.material,
              artifact: artifactOf(".a{background:url(/__karst/style/x/y)}", [JPEG]),
            }),
          }),
        });
      },
    });
    expect(result).toMatchObject({ held: { "style-assets": 1 }, carried: [] });
    expect(apply).not.toHaveBeenCalled();
  } finally {
    await project.close();
  }
}, 120_000);

describe("previewStyleOf", () => {
  const prepared = (artifact: FinalStyleArtifactV1) =>
    ({ material: { artifact } }) as unknown as Parameters<typeof previewStyleOf>[0];
  const served = (artifact: FinalStyleArtifactV1) =>
    ({
      receipt: { stylesheetGraph: { artifactId: artifact.artifactId } },
    }) as unknown as BoundProjectPublication;
  const saved = artifactOf(".a{color:red}");

  it("names the candidate CSS only when its artifact differs; one naming emitted assets holds", () => {
    expect(previewStyleOf(prepared(saved), served(saved))).toBeUndefined();
    const next = artifactOf(".a{color:red}.b{color:blue}");
    expect(previewStyleOf(prepared(next), served(saved))).toEqual({
      cssContentId: next.cssContentId,
      bytes: next.css.bytes,
    });
    // Its `url()`s name routes keyed by the candidate's compile input, which no release serves.
    const image = artifactOf(".a{background:url(/__karst/style/x/y)}", [JPEG]);
    expect(previewStyleOf(prepared(image), served(saved))).toBe("style-assets");
    // No release serves the basis: nothing is carried, and the publish refuses.
    expect(previewStyleOf(prepared(next), undefined)).toBeUndefined();
  });

  it("compares a candidate selecting no CSS by the empty artifact its release would carry", () => {
    const empty = unselectedFinalStyleArtifactV1();
    expect(previewStyleOf(null, served(empty))).toBeUndefined();
    expect(previewStyleOf(null, served(saved))).toEqual({
      cssContentId: empty.cssContentId,
      bytes: empty.css.bytes,
    });
  });
});

describe("previewLinkCarriedV1", () => {
  const id = (text: string) => hashCanonicalId("b3:", new TextEncoder().encode(text));
  const partition = id("partition");
  /** A link's framing lines: its specifier ids and its binding. */
  const link = (ids: Record<string, string>, extension?: string, linked = partition) => ({
    bytes: new TextEncoder().encode(
      ecosystemLibraryIdsHeader(ids) +
        libraryLinkLine({
          partition: linked as `b3:${string}`,
          ...(extension === undefined ? {} : { extension: extension as `b3:${string}` }),
        }),
    ),
  });
  const saved = link({ "@floating-ui/dom": id("dom") });
  /** The candidate's link with its closure, as the compile's ecosystem builder derives it. */
  const served = (module: { bytes: Uint8Array }) => ({ module, closure: async () => [] });

  it("carries a link that adds a library under the saved binding, or onto a page that links none", () => {
    const next = served(link({ "@floating-ui/dom": id("dom"), "karst/catalog": id("catalog") }));
    expect(previewLinkCarriedV1(saved, next)).toBe(true);
    expect(previewLinkCarriedV1(undefined, next)).toBe(true);
  });

  it("carries a link that imports the first added package, whose extension the saved link names none of", () => {
    // `js-chess-engine`, added by dependency_add, imported by the candidate only.
    const next = served(
      link({ "@floating-ui/dom": id("dom"), "js-chess-engine": id("chess") }, id("extension")),
    );
    expect(previewLinkCarriedV1(saved, next)).toBe(true);
    const extended = link({ "@floating-ui/dom": id("dom") }, id("extension"));
    expect(previewLinkCarriedV1(extended, next)).toBe(true);
    // A link dropping the package's import names none: the page keeps the extension it evaluated.
    expect(previewLinkCarriedV1(extended, served(saved))).toBe(true);
  });

  it("holds any other link difference: another extension or partition, a saved specifier's other id, no link or closure", () => {
    expect(
      previewLinkCarriedV1(
        link({ "@floating-ui/dom": id("dom") }, id("extension")),
        served(link({ "@floating-ui/dom": id("dom") }, id("extension-2"))),
      ),
    ).toBe(false);
    expect(
      previewLinkCarriedV1(
        saved,
        served(link({ "@floating-ui/dom": id("dom") }, undefined, id("p2"))),
      ),
    ).toBe(false);
    expect(previewLinkCarriedV1(saved, served(link({ "@floating-ui/dom": id("dom-2") })))).toBe(
      false,
    );
    expect(previewLinkCarriedV1(saved, served(link({ "karst/catalog": id("catalog") })))).toBe(
      false,
    );
    expect(previewLinkCarriedV1(saved, undefined)).toBe(false);
    // A link whose compile retained no builder to derive its closure cannot be served.
    const next = link({ "@floating-ui/dom": id("dom"), "karst/catalog": id("catalog") });
    expect(previewLinkCarriedV1(undefined, { module: next })).toBe(false);
    expect(previewLinkCarriedV1(saved, { module: next })).toBe(false);
    // A module without a binding line is no link.
    expect(
      previewLinkCarriedV1(
        saved,
        served({
          bytes: new TextEncoder().encode(ecosystemLibraryIdsHeader({ "karst/catalog": id("c") })),
        }),
      ),
    ).toBe(false);
  });
});

/** A module declaring a server query, which the saved home page reads. */
const GREETING = {
  path: "src/greeting.ts",
  text: 'import { query } from "@solidjs/router";\n\nexport async function hello() {\n  "use server";\n  return "hi";\n}\n\nexport const greeting = query(hello, "greeting");\n',
};

/**
 * A mixed module: a component beside an inline server function answering `label`, which it calls
 * (a server function in a component's body is refused KST_SERVER_FUNCTION_INVALID).
 */
const SAVER = (label: string, text = "save") =>
  `async function save() {\n  "use server";\n  return "${label}";\n}\n\n` +
  `export function Saver() {\n  return <button onClick={() => save()}>${text}</button>;\n}\n`;
const SAVER_PATH = "src/saver.tsx";

/**
 * A home page reading the `greeting` query and rendering the `Saver`, with `extra` imports,
 * component statements and JSX in `<main>`.
 */
const HOME = (
  extra: { readonly imports?: string; readonly body?: string; readonly jsx?: string } = {},
) =>
  `import { createMemo } from "solid-js";\nimport { greeting } from "../greeting";\nimport { Saver } from "../saver";\n${extra.imports ?? ""}\n` +
  `export default function Home() {\n  const value = createMemo(() => greeting());\n${extra.body ?? ""}` +
  `  return <main>{value()}<Saver />${extra.jsx ?? ""}</main>;\n}\n`;

/** An ESM HTTP handler module answering `label`. */
const PONG = (label: string) =>
  `"use esm";\n\nexport function GET() {\n  return new Response("${label}");\n}\n`;
const HELLO_PATH = "src/routes/api/hello.ts";
/** An ESM route module whose handler is a re-export of `src/lib/<target>.ts`'s. */
const HELLO = (target: string) => `"use esm";\n\nexport { GET } from "../../lib/${target}";\n`;

/** A module no unit owns: the host runs it as ESM, outside the server record. */
const LIMIT = (value: number) => `"use esm";\n\nexport const LIMIT = ${value};\n`;

describe("record identity decides a client-only preview", () => {
  let opened: ReturnType<typeof savedServerProject> | undefined;
  let saved: Promise<void> | undefined;
  /** The one saved project these cases preview against, saved by the first case that runs. */
  const started = async () => {
    opened ??= savedServerProject(
      [
        GREETING,
        { path: SAVER_PATH, text: SAVER("one") },
        { path: "src/lib/a.ts", text: PONG("a") },
        { path: "src/lib/b.ts", text: PONG("b") },
        { path: HELLO_PATH, text: HELLO("a") },
        { path: "src/greet.ts", text: GREET("one") },
        { path: "src/limit.ts", text: LIMIT(1) },
      ],
      HOME(),
    );
    const project = await opened;
    // `waitForServed` polls, which only a test may do.
    saved ??= project.start();
    await saved;
    return project;
  };
  const preview = async (files: readonly { readonly path: string; readonly source: string }[]) =>
    (await started()).preview(files);
  afterAll(async () => {
    await (await opened)?.close();
  }, 120_000);

  it("a candidate with a new query and a client call to it passes every client check and reaches the server step", async () => {
    const { held, carried } = await preview([
      {
        path: "src/tasks.ts",
        source:
          'import { query } from "@solidjs/router";\n\nexport async function listTasks() {\n  "use server";\n  return ["a"];\n}\n\nexport const tasks = query(listTasks, "tasks");\n',
      },
      {
        path: HOME_PAGE_PATH,
        source: HOME({
          imports: 'import { tasks } from "../tasks";\n',
          body: "  const list = createMemo(() => tasks());\n",
          jsx: "{String(list())}",
        }),
      },
    ]);
    expect(held).toEqual({ "server-pending": 1 });
    expect(carried).toEqual([]);
  }, 60_000);

  it("a body edit of a server function inside a mixed module is not delivered as client-only", async () => {
    const { held, carried } = await preview([{ path: SAVER_PATH, source: SAVER("two") }]);
    expect(held).toEqual({ "server-pending": 1 });
    expect(carried).toEqual([]);
    // The module's server unit carries the whole module, so its client-only edit changes the
    // server record too.
    const client = await preview([{ path: SAVER_PATH, source: SAVER("one", "keep") }]);
    expect(client.held).toEqual({ "server-pending": 1 });
  }, 60_000);

  it("a client edit that calls no new server entry passes with no server apply", async () => {
    // Another use of a component calling a function the client already calls, in the reading page.
    expect(
      await preview([{ path: HOME_PAGE_PATH, source: HOME({ jsx: "<p>more</p><Saver />" }) }]),
    ).toEqual({
      held: {},
      carried: [{}],
      computed: [[{}, {}]],
      refusals: [],
      styles: [undefined],
    });
  }, 60_000);

  it("a first call of an existing server function adds its server entry and reaches the server step", async () => {
    // A server function no client calls has no entry in the saved record.
    const { held, carried } = await preview([
      {
        path: HOME_PAGE_PATH,
        source: HOME({
          imports: 'import { greet } from "../greet";\n',
          jsx: "<button onClick={() => greet()}>greet</button>",
        }),
      },
    ]);
    expect(held).toEqual({ "server-pending": 1 });
    expect(carried).toEqual([]);
  }, 60_000);

  it("a change to a statement no unit owns still holds `native-statements`", async () => {
    const { held, carried } = await preview([{ path: "src/limit.ts", source: LIMIT(2) }]);
    expect(held).toEqual({ "native-statements": 1 });
    expect(carried).toEqual([]);
  }, 60_000);

  it("a changed re-export of an ESM route module holds `native-statements`", async () => {
    // With a client edit beside it, which alone would publish.
    const { held, carried } = await preview([
      { path: HELLO_PATH, source: HELLO("b") },
      { path: HOME_PAGE_PATH, source: HOME({ jsx: "<p>more</p>" }) },
    ]);
    expect(held).toEqual({ "native-statements": 1 });
    expect(carried).toEqual([]);
  }, 60_000);

  it("a `collection.create` reaches the server step, not `native-statements`", async () => {
    const { held, carried } = await preview([
      {
        path: "src/db/tasks.ts",
        source:
          'import { collection } from "karst/db";\n\nexport const Task = collection("tasks", {\n  title: { type: "text", required: true },\n});\n',
      },
    ]);
    expect(held).toEqual({ "server-pending": 1 });
    expect(carried).toEqual([]);
  }, 60_000);

  it("a module the server record owns whole reaches the server step; a statement-free module publishes", async () => {
    const owned = await preview([{ path: "src/hello.ts", source: GREET("hello") }]);
    expect(owned.held).toEqual({ "server-pending": 1 });
    expect(owned.carried).toEqual([]);
    const empty = await preview([{ path: "src/notes.ts", source: "// no statements yet\n" }]);
    expect(empty.held).toEqual({});
    expect(empty.carried).toEqual([{}]);
  }, 60_000);
});

it("on a split-executor project, a helper the ESM server also runs holds `native-statements` when the client edits it, and a row rule on a collection its server code reads holds `server-pending`", async () => {
  const helper = (label: string) =>
    `export function format(value: string) {\n  return "${label}" + value;\n}\n`;
  const notes = (fields: string) =>
    `import { collection } from "karst/db";\n\nexport const Note = collection("notes", {\n  title: { type: "text", required: true },\n${fields}});\n`;
  const project = await savedServerProject(
    [
      { path: "src/lib/format.ts", text: helper("a") },
      { path: "src/db/notes.ts", text: notes("") },
      {
        path: "src/greet.ts",
        text: 'import { find } from "karst/db";\nimport { format } from "./lib/format";\n\nexport async function greet() {\n  "use server";\n  const rows = await find({ collection: "notes", select: { id: true, title: true }, limit: null });\n  return format(String(rows.length));\n}\n',
      },
    ],
    'import { greet } from "../greet";\nimport { format } from "../lib/format";\n\n' +
      'export default function Home() {\n  return <main><button onClick={() => greet()}>{format("y")}</button></main>;\n}\n',
    false,
    { client: "interpreter", server: "esm" },
  );
  try {
    await project.start();
    const { held, carried } = await project.preview([
      { path: "src/lib/format.ts", source: helper("b") },
    ]);
    expect(held).toEqual({ "native-statements": 1 });
    expect(carried).toEqual([]);
    // No interpreted record on either side, but the ES module server reads the collection: the
    // candidate's server, with the row rule its save would apply, is applied, never the saved one.
    const ruled = await project.preview(
      [{ path: "src/db/notes.ts", source: notes('  body: { type: "text", required: true },\n') }],
      {
        shape: {
          kind: "previewable",
          renames: [],
          rowRules: [{ misfit: "not-null/Note/body", action: "delete-rows" }],
        },
      },
    );
    expect(ruled.held).toEqual({ "server-pending": 1 });
    expect(ruled.carried).toEqual([]);
  } finally {
    await project.close();
  }
}, 120_000);
