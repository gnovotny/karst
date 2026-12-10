import { describe, expect, test } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { normalizeProjectModules } from "@karst/nf-transform";
import {
  attachNativeUiServerUnitsV1,
  composeNativeUiEmissionV1,
  emitRevision,
} from "@karst/client-compiler/session-compile";
import {
  decodeUiArtifactV1,
  encodeUiArtifactV1,
  uiArtifactImageEntriesFromBytesV1,
} from "@karst/atlas";
import { FsArtifactStore } from "../../app-host/src/artifact-store";
import { admitSelectedArtifactForServing } from "../../app-host/src/selected-artifact-admission";
import {
  encodeAcceptedServerArtifact,
  decodeAcceptedServerArtifact,
} from "../../app-host/src/accepted-artifact-codec";
import { buildPartitionedVersionArtifact, BOUNDED_SERVER_NF_PROFILE } from "../src/publish";
import { deriveProject, normalizeOptionsForDerive } from "../src/project-derive";
import { deriveAuthenticatedAuthoredSiteRoster } from "../src/authored-site-occurrences";
import { admittedNativeClientInput } from "../src/client-revision-core";
import { prepareUiPlacementV1 } from "../src/ui-placement-projection";
import {
  createUiOwnerPieceStoreV1,
  emittedUiPlanV1,
  sealEmittedUiPlanV1,
} from "../src/ui-plan-emission";
import {
  frozenClientLibraryFixture,
  frozenEcosystemModuleFixture,
} from "../../client-compiler/test/frozen-client-library-fixture";
import { probeNativeUiPlan } from "../../client-compiler/test/ui-native-probe";
import { hashCanonicalId } from "@karst/crypto";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

async function compile(sources: readonly { path: string; source: string }[]) {
  const project = await normalizeProjectModules(sources, {
    catalogRecords: NO_CATALOG_RECORDS_V1,
    ...normalizeOptionsForDerive(),
  });
  const derived = await deriveProject(sources, {
    routing: undefined,
    artifactPins: { programId: "s2", activationId: "s2" },
  });
  const preparation = prepareUiPlacementV1(project);
  const sourceRoster = deriveAuthenticatedAuthoredSiteRoster(project, {
    sessionId: "s2",
    walEpoch: "e",
    seq: 0,
    projectId: `npr2_b3:${"a".repeat(32)}`,
  });
  const input = await admittedNativeClientInput({
    project,
    authoredSiteRoster: sourceRoster,
    projectId: "s2",
    admittedServerReferences: derived.nativeServerReferences,
    nativeSolidDataProjection: derived.nativeSolidDataCompileWitness,
    nativeRouterActions: derived.nativeRouterActions,
  });
  const library = await frozenClientLibraryFixture();
  const ecosystem = await frozenEcosystemModuleFixture();
  const builder = Object.assign(async () => ecosystem, { library });
  // Both projections come from the compiled owners, as in gate preparation.
  const emitted = await emitRevision(input.revision, builder);
  await attachNativeUiServerUnitsV1({
    revision: input.revision,
    owners: emitted.linkOwners,
    ecosystemBuilder: builder,
    ...(emitted.ecosystem === undefined ? {} : { ecosystem: emitted.ecosystem }),
  });
  const { browser, server } = await composeNativeUiEmissionV1({
    owners: emitted.linkOwners,
    entry: input.revision.entry,
    entryCarrier: input.revision.entryCarrier ?? input.revision.entry,
    sourceRoster,
    browser: emitted,
    runtimeSpecifier: "./runtime.js",
  });
  const sealInput = {
    preparation,
    sourceRoster,
    browser,
    server,
    nativeData: input.nativeSolidDataOperations!,
  };
  const artifact = sealEmittedUiPlanV1(sealInput);
  return { derived, input, browser, server, sealInput, artifact };
}

describe("admitted route facts", () => {
  test("binds nested server levels, a shared component at two sites and the level-owned island", async () => {
    const { artifact, input } = await compile([
      {
        path: "app/main.tsx",
        source: `
      import { createRouter } from "@solidjs/router";
      import { createSignal } from "solid-js";
      export function Editor() { const [draft, setDraft] = createSignal("draft");
        return <button onClick={() => setDraft("changed")}>{draft()}</button>; }
      export function Summary() { return <p>Summary</p>; }
      export function Project(props: { children?: unknown }) {
        return <div><Summary /><Editor /><section>{props.children}</section></div>; }
      export function Leaf() { return <p>leaf</p>; }
      const Router = createRouter({ routes: [{ path: "/projects/:id", component: Project, children: [
        { path: "/tasks/:taskId?", component: Leaf, search: { "~standard": {} } }, { path: "/settings", component: Leaf },
        { path: "/inline", component: () => <p>inline</p> }, { path: "/group" },
      ] }] });
      export default function App() { return <Router>{(props) => props.children}</Router>; }`,
      },
    ]);
    const native = input.nativeSolidDataOperations!.operations;
    const routes = artifact.plan.routes!;
    expect(routes.map((route) => route.routeId)).toEqual(artifact.plan.routeIds);
    const byPath = new Map(
      native.routes.map((route) => [
        route.pathContract,
        routes.find((row) => row.routeId === route.routeId)!,
      ]),
    );
    const siteOf = (slot: string) =>
      artifact.plan.sites.find((site) => site.server?.declarationSlot === slot)!.site;
    const editor = artifact.plan.slots.find(
      (slot) => JSON.stringify(slot.component) === JSON.stringify(siteOf("app/main.tsx#Editor")),
    )!;
    expect(byPath.get("/projects/:id")).toEqual({
      routeId: byPath.get("/projects/:id")!.routeId,
      component: siteOf("app/main.tsx#Project"),
      render: "server",
      params: ["id"],
      search: false,
      slots: [editor.site],
      regions: expect.any(Array),
    });
    expect(byPath.get("/projects/:id")!.regions.length).toBeGreaterThan(0);
    // One component at two route sites stays two levels with distinct frame functions.
    for (const path of ["/tasks/:taskId?", "/settings"]) {
      expect(byPath.get(path)).toMatchObject({
        component: siteOf("app/main.tsx#Leaf"),
        render: "server",
        slots: [],
        regions: [],
      });
    }
    expect(byPath.get("/tasks/:taskId?")!.params).toEqual(["id", "taskId"]);
    expect(byPath.get("/settings")!.params).toEqual(["id"]);
    // Only the level whose route declares a search schema takes search in its args.
    expect([byPath.get("/tasks/:taskId?")!.search, byPath.get("/settings")!.search]).toEqual([
      true,
      false,
    ]);
    expect(byPath.get("/tasks/:taskId?")!.routeId).not.toBe(byPath.get("/settings")!.routeId);
    expect(byPath.get("/inline")).toMatchObject({
      component: null,
      render: "unbound",
      params: ["id"],
    });
    expect(byPath.get("/group")).toMatchObject({
      component: null,
      render: "outlet",
      params: ["id"],
    });
    expect(decodeUiArtifactV1(encodeUiArtifactV1(artifact))).toEqual(artifact);
  });
});

describe("arrow-const route components (#995)", () => {
  test("bind a server level, a client level and a server leaf like the function spelling", async () => {
    const { artifact, input } = await compile([
      {
        path: "app/main.tsx",
        source: `
      import { createRouter } from "@solidjs/router";
      import { createSignal } from "solid-js";
      export const Shell = (props: { children?: unknown }) => <main><h1>shell</h1>{props.children}</main>;
      export const Guarded = (props: { children?: unknown }) => { const [open, setOpen] = createSignal(true);
        return <section><button onClick={() => setOpen(!open())}>toggle</button>{open() ? props.children : null}</section>; };
      export const Leaf = () => <p>leaf</p>;
      const Router = createRouter({ routes: [{ path: "/", component: Shell, children: [
        { path: "/g", component: Guarded, children: [{ path: "/:id", component: Leaf }] },
      ] }] });
      export default function App() { return <Router>{(props) => props.children}</Router>; }`,
      },
    ]);
    const native = input.nativeSolidDataOperations!.operations;
    const routes = artifact.plan.routes!;
    const byPath = new Map(
      native.routes.map((route) => [
        route.pathContract,
        routes.find((row) => row.routeId === route.routeId)!,
      ]),
    );
    const siteOf = (slot: string) =>
      artifact.plan.sites.find(
        (site) => site.server?.declarationSlot === slot || site.client?.declarationSlot === slot,
      )!.site;
    expect(byPath.get("/")).toMatchObject({
      component: siteOf("app/main.tsx#Shell"),
      render: "server",
    });
    expect(byPath.get("/g")).toMatchObject({
      component: siteOf("app/main.tsx#Guarded"),
      render: "client",
    });
    expect(byPath.get("/:id")).toMatchObject({
      component: siteOf("app/main.tsx#Leaf"),
      render: "server",
      params: ["id"],
    });
    expect(decodeUiArtifactV1(encodeUiArtifactV1(artifact))).toEqual(artifact);
  });
});

describe("source-to-native-emission admission", () => {
  test("keeps declarations that are not on the current entry's render path", async () => {
    const { artifact } = await compile([
      {
        path: "app/main.tsx",
        source: `
      export function Child() { return <p>Child</p>; }
      export function Unused() { return <section><Child /></section>; }
      export default function App() { return <main>Ready</main>; }`,
      },
    ]);
    expect(artifact.plan.sites).toHaveLength(3);
  });

  test("keeps a nested component and its captured callback in their compiled owner", async () => {
    const { artifact } = await compile([
      {
        path: "app/main.tsx",
        source: `
      import { createSignal } from "solid-js";
      export default function App() { const [value, setValue] = createSignal("draft");
        function Inner() { return <button onClick={() => setValue("changed")}>{value()}</button>; }
        return <main><Inner /></main>;
      }`,
      },
    ]);
    expect(artifact.plan.slots).toHaveLength(0);
    expect(artifact.plan.sites.every((site) => site.placement === "client")).toBe(true);
  });

  test("repeated server parents do not reuse one child slot key", async () => {
    const { artifact } = await compile([
      {
        path: "app/main.tsx",
        source: `
      import { createSignal } from "solid-js";
      export function Editor() { const [value, setValue] = createSignal("draft");
        return <button onClick={() => setValue("changed")}>{value()}</button>; }
      export function Section() { return <section><Editor /></section>; }
      export default function App() { return <main><Section /><Section /></main>; }`,
      },
    ]);
    expect(artifact.plan.slots).toHaveLength(2);
    expect(new Set(artifact.plan.slots.map((row) => row.occurrence.siteId)).size).toBe(2);
    const section = artifact.plan.sites.find(
      (site) => site.client?.declarationSlot === "app/main.tsx#Section",
    );
    expect(section).toMatchObject({
      placement: "client",
      initial: "ssr",
      reasons: expect.arrayContaining(["repeated-owner"]),
    });
  });

  test("retains query identities while server-only implementations stay out of browser bytes", async () => {
    const { artifact, browser } = await compile([
      {
        path: "app/main.tsx",
        source: `
      import { query } from "@solidjs/router";
      async function load() { "use server"; return "SERVER_ONLY_SENTINEL"; }
      const summary = query(load, "summary");
      export default function App() { return <p>{summary()}</p>; }`,
      },
    ]);
    expect(artifact.plan.queryUseSiteIds).toHaveLength(1);
    expect(artifact.plan.sites[0]?.queryUseSiteIds).toEqual(artifact.plan.queryUseSiteIds);
    expect(new TextDecoder().decode(browser.cold.bytes)).not.toContain("SERVER_ONLY_SENTINEL");
  });

  test("seals the mixed page from both real compilers and preserves the complete carrier", async () => {
    const sources = [
      {
        path: "app/main.tsx",
        source: `import { createSignal, createMemo } from "solid-js";
      export function Summary() { return <p>Summary</p>; }
      export function Editor() { const [draft, setDraft] = createSignal("draft");
        return <button onClick={() => setDraft("changed")}>{draft()}</button>; }
      export function First() { const value = createMemo(async () => "First ready"); return <section>{value()}</section>; }
      export function Second() { const value = createMemo(async () => "Second ready"); return <section>{value()}</section>; }
      export default function App() { return <main><Summary /><Editor /><First /><Second /></main>; }`,
      },
    ];
    const { derived, input, browser, server, sealInput, artifact } = await compile(sources);
    expect(artifact.plan.sites.map((row) => row.placement).sort()).toEqual([
      "client",
      "server",
      "server",
      "server",
      "server",
    ]);
    expect(artifact.plan.slots).toHaveLength(1);
    expect(artifact.plan.regions).toHaveLength(4);
    expect(artifact.plan.slots[0]?.occurrence.siteId).toMatch(/^s\d+$/u);
    expect(
      artifact.plan.modules.some(
        (row) => row.side === "server" && row.entryKey === "uiModules/main.js",
      ),
    ).toBe(true);
    expect(
      artifact.plan.sites.every(
        (site) => site.client !== null && site.recovery === "native-client",
      ),
    ).toBe(true);
    expect(decodeUiArtifactV1(encodeUiArtifactV1(artifact))).toEqual(artifact);
    const encoded = encodeUiArtifactV1(artifact);
    const firstEntries = uiArtifactImageEntriesFromBytesV1(encoded);
    const exactPlanBytes = Uint8Array.from(
      firstEntries.find((entry) => entry.key === "native-solid/ui-plan.bin")!.bytes,
    );
    firstEntries.find((entry) => entry.key === "native-solid/ui-plan.bin")!.bytes[0] = 0;
    expect(
      uiArtifactImageEntriesFromBytesV1(encoded).find(
        (entry) => entry.key === "native-solid/ui-plan.bin",
      )!.bytes,
    ).toEqual(exactPlanBytes);
    expect(encodeUiArtifactV1(sealEmittedUiPlanV1(sealInput))).toEqual(
      encodeUiArtifactV1(artifact),
    );
    // A reseal over retained owner pieces passes their admitted rows and seals the same bytes.
    const pieces = createUiOwnerPieceStoreV1();
    const first = sealEmittedUiPlanV1({ ...sealInput, pieces });
    const again = sealEmittedUiPlanV1({ ...sealInput, pieces });
    expect(again.plan.sites.length).toBeGreaterThan(0);
    again.plan.sites.forEach((row, index) => expect(row).toBe(first.plan.sites[index]));
    expect(encodeUiArtifactV1(again)).toEqual(encodeUiArtifactV1(artifact));
    expect(emittedUiPlanV1(artifact)).toBe(artifact);
    expect(() => emittedUiPlanV1({ ...artifact })).toThrow(/compiler-plan-origin/);
    expect(() => sealEmittedUiPlanV1({ ...sealInput, browser: { ...browser } })).toThrow(
      /provenance/,
    );
    expect(() => sealEmittedUiPlanV1({ ...sealInput, server: { ...server } })).toThrow(
      /provenance/,
    );
    expect(() => encodeUiArtifactV1({ ...artifact, serverModules: {} })).toThrow();
    const rendered = await probeNativeUiPlan({
      authoredSource: sources[0]!.source,
      server,
      plan: artifact.plan,
      rootSlot: "app/main.tsx#App",
    });
    expect(rendered.semantics).toEqual(
      Array.from({ length: 3 }, () => ({
        summary: "Summary",
        draft: "draft",
        sections: ["First ready", "Second ready"],
      })),
    );
    expect(new Set(rendered.regions).size).toBe(4);
    expect(JSON.stringify(rendered.frames)).toContain('"kind":"slot"');
    expect(JSON.stringify(rendered.frames)).toContain("Summary");
    expect(JSON.stringify(rendered.frames)).not.toContain("<button");

    const published = await buildPartitionedVersionArtifact({
      project: derived,
      tenantId: "s2",
      profile: BOUNDED_SERVER_NF_PROFILE,
      base: {
        modulePath: "app/main.tsx",
        imports: derived.files[0]!.imports,
        serverOperations: derived.serverOperations,
        nativeSolidDataOperations: input.nativeSolidDataOperations,
        uiPlan: artifact,
        assets: [
          browser.cold,
          browser.library,
          ...(browser.ecosystem === undefined ? [] : [browser.ecosystem]),
        ].map((module) => ({
          path: module.url.slice(1),
          contentType: "text/javascript" as const,
          bytesBase64: Buffer.from(module.bytes).toString("base64"),
          contentId: hashCanonicalId("b3:", module.bytes),
        })),
      },
    });
    await expect(
      buildPartitionedVersionArtifact({
        project: derived,
        tenantId: "s2",
        profile: BOUNDED_SERVER_NF_PROFILE,
        base: {
          modulePath: "app/main.tsx",
          imports: derived.files[0]!.imports,
          serverOperations: derived.serverOperations,
          nativeSolidDataOperations: input.nativeSolidDataOperations,
          uiPlan: artifact,
          contextMode: "explicit-browser",
        },
      }),
    ).rejects.toMatchObject({
      code: "KST_BROWSER_RUNTIME_REQUEST_CONTEXT_UNSUPPORTED",
      fault: "user",
      repair: {
        id: "rewrite-browser-context-flow",
        params: { module: "app/main.tsx", reason: "unsupported-server-render" },
      },
    });
    expect(
      decodeAcceptedServerArtifact(encodeAcceptedServerArtifact(published)).uiArtifact,
    ).toEqual(published.uiArtifact);
    const directory = await mkdtemp(join(tmpdir(), "karst-s2-image-"));
    try {
      const imageId = await new FsArtifactStore(directory).publish(published);
      const restored = await new FsArtifactStore(directory).getImage("s2", published.v);
      expect(restored.releaseImageId).toBe(imageId);
      expect(restored.artifact.uiArtifact).toEqual(published.uiArtifact);
      const csrSelected = await admitSelectedArtifactForServing({
        artifact: restored.artifact,
        authority: {
          releaseImageId: imageId,
          runtimePackageMaterialIdentity: `b3:${"a".repeat(32)}`,
        },
      });
      expect(csrSelected.uiPlan).toBeUndefined();
      const selected = await admitSelectedArtifactForServing({
        artifact: restored.artifact,
        authority: {
          releaseImageId: imageId,
          runtimePackageMaterialIdentity: `b3:${"a".repeat(32)}`,
        },
        enableUiPlanBinding: true,
      });
      expect(selected.uiPlan?.plan).toEqual(artifact.plan);
      expect(selected.uiPlan?.imageId).toBe(imageId);
      for (const slots of [
        artifact.plan.slots.map((row) => ({
          ...row,
          occurrence: { ...row.occurrence, siteId: "s999" },
        })),
        artifact.plan.slots.map((row) => ({
          ...row,
          inputs: [{ name: "invented", channel: "number" as const }],
        })),
      ]) {
        const tampered = {
          ...restored.artifact,
          uiArtifact: encodeUiArtifactV1({ ...artifact, plan: { ...artifact.plan, slots } }),
        };
        await expect(
          admitSelectedArtifactForServing({
            artifact: tampered,
            authority: {
              releaseImageId: imageId,
              runtimePackageMaterialIdentity: `b3:${"a".repeat(32)}`,
            },
            enableUiPlanBinding: true,
          }),
        ).rejects.toMatchObject({ code: "KST_SERVED_IMAGE_IDENTITY_MISMATCH" });
      }
      await writeFile(
        join(directory, "s2", published.v, "images", imageId, "uiModules", "main.js"),
        "export default () => {};\n",
      );
      await expect(
        new FsArtifactStore(directory).getImage("s2", published.v),
      ).rejects.toMatchObject({ code: "KST_SERVED_IMAGE_IDENTITY_UNREADABLE" });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
