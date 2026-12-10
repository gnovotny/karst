import { hashCanonicalId } from "@karst/crypto";
import { describe, expect, it } from "vitest";
import {
  authoredSiteRoster,
  releaseImageIdOf,
  type AuthoredSiteRef,
  encodeNativeSolidDataOperations,
  nativeSolidDataOperationsEntryDigestV1,
  decodeNativeSolidDataOperations,
  NATIVE_SOLID_DATA_OPERATIONS_REVISION,
  type AuthoredSiteRosterRow,
  type ReleaseImageManifest,
} from "../src/index";
import {
  UI_PLAN_ENTRY_KEY,
  admitUiPlanV1,
  bindUiPlanV1,
  boundUiPlanV1,
  decodeUiPlanV1,
  encodeUiPlanV1,
  uiPlanImageDigestV1,
  type UiPlanV1,
  uiLevelledRouteChainV1,
  uiRoutesStreamableV1,
  uiNativeSlotAddressV1,
  uiRouteLevelFrameAddressV1,
  uiRouteLevelFrameIdV1,
  uiRouteParamsV1,
  uiPlanSiteAddressV1,
} from "../src/ui-plan";

const hash = (value: string) => hashCanonicalId("b3:", new TextEncoder().encode(value));
const runtimePackageMaterialIdentity = `b3:${"a".repeat(32)}`;
const nativeDataBytes = encodeNativeSolidDataOperations({
  revision: NATIVE_SOLID_DATA_OPERATIONS_REVISION,
  serverReferences: [],
  queries: [],
  actions: [],
  reads: [],
  activeView: [],
  exports: [],
  router: {
    rootRouteId: "root",
    routes: [{ routeId: "root", pathContract: "/", children: [], preloadQueryUseSiteIds: [] }],
  },
  routes: [{ routeId: "root", pathContract: "/" }],
});
const rows: AuthoredSiteRosterRow[] = ["Page", "Editor"].map((localName, index) => ({
  kind: "declaration",
  nfKind: "ComponentDecl",
  ref: { container: { kind: "module", modulePath: "app.tsx" }, siteId: `s${index}` },
  sourceParent: null,
  occurrencePath: [{ parentKind: "Module", role: "statement", index }],
  contentId: hash(localName),
  span: { start: index * 100, end: index * 100 + 90 },
  declarations: [{ scope: "module", modulePath: "app.tsx", localName }],
}));
const roster = authoredSiteRoster({
  revision: 1,
  head: {
    sessionId: "s",
    walEpoch: "e",
    seq: 0,
    projectId: `npr2_b3:${hash("project").slice(3)}`,
  },
  rows,
});
const address = (index: number): AuthoredSiteRef => rows[index]!.ref;
function fixture(): UiPlanV1 {
  return admitUiPlanV1({
    revision: 1,
    sourceRosterId: roster.rosterId,
    compilerInputId: hash("inputs"),
    nativeDataDigest: nativeSolidDataOperationsEntryDigestV1(nativeDataBytes),
    entry: {
      server: { entryKey: "ui/server.js", exportName: "default", declarationSlot: "app.tsx#Page" },
      client: {
        entryKey: "ui/client.js",
        exportName: "default",
        declarationSlot: "app.tsx#Editor",
      },
    },
    modules: [
      { entryKey: "ui/server.js", digest: hash("server"), side: "server" },
      { entryKey: "ui/client.js", digest: hash("client"), side: "client" },
      { entryKey: "runtime/server.js", digest: hash("server runtime"), side: "server" },
      { entryKey: "runtime/client.js", digest: hash("client runtime"), side: "client" },
    ],
    sites: [
      {
        site: address(0),
        placement: "server",
        initial: "ssr",
        server: {
          entryKey: "ui/server.js",
          exportName: "default",
          declarationSlot: "app.tsx#Page",
        },
        client: null,
        errorOwner: null,
        recovery: "authored-error",
        queryUseSiteIds: [],
        reasons: [],
      },
      {
        site: address(1),
        placement: "client",
        initial: "ssr",
        server: {
          entryKey: "ui/server.js",
          exportName: "default",
          declarationSlot: "app.tsx#Editor",
        },
        client: {
          entryKey: "ui/client.js",
          exportName: "default",
          declarationSlot: "app.tsx#Editor",
        },
        errorOwner: null,
        recovery: "native-client",
        queryUseSiteIds: [],
        reasons: ["client-state"],
      },
    ],
    slots: [],
    regions: [],
    routeIds: ["root"],
    queryUseSiteIds: [],
    renderAuthority: "permissive-node-managed-reads",
    retention: "ineligible",
  });
}
function manifest(plan = fixture()): ReleaseImageManifest {
  return {
    tenantId: "t",
    v: "v",
    carrierPath: "app.tsx",
    carrierModuleId: "app",
    abi: { emitter: "e", loader: "l", layout: "s2" },
    entries: [
      { key: UI_PLAN_ENTRY_KEY, digest: uiPlanImageDigestV1(plan) },
      { key: "native-solid/data-operations.bin", digest: plan.nativeDataDigest },
      ...plan.modules.map(({ entryKey: key, digest }) => ({ key, digest })),
    ],
  };
}
async function bind(plan: UiPlanV1, image = manifest(plan)) {
  return bindUiPlanV1({
    plan,
    manifest: image,
    imageId: await releaseImageIdOf(image),
    nativeDataBytes,
    runtimePackageMaterialIdentity,
  });
}

describe("UI plan canonical data and image admission", () => {
  it("keeps initial SSR separate from client ownership and freezes the complete carrier", () => {
    const plan = fixture();
    expect(plan.sites.find((row) => row.placement === "client")?.initial).toBe("ssr");
    expect(Object.isFrozen(plan.sites[0])).toBe(true);
    expect(decodeUiPlanV1(encodeUiPlanV1(plan))).toEqual(plan);
    expect(
      encodeUiPlanV1({
        ...plan,
        modules: [...plan.modules].reverse(),
        sites: [...plan.sites].reverse(),
      }),
    ).toEqual(encodeUiPlanV1(plan));
  });
  it("checks the plan bindings of a reused admitted row and never reuses it as another kind", () => {
    const plan = fixture();
    const again = admitUiPlanV1({ ...plan, sites: [...plan.sites] });
    expect(again.sites[1]).toBe(plan.sites[1]);
    const withoutClient = plan.modules.filter((module) => module.entryKey !== "ui/client.js");
    expect(() =>
      admitUiPlanV1({
        ...plan,
        entry: { ...plan.entry, client: null },
        modules: withoutClient,
        sites: [...plan.sites],
      }),
    ).toThrow(
      expect.objectContaining({
        params: { reason: "reference", field: "export:ui/client.js:default" },
      }),
    );
    const queried = admitUiPlanV1({
      ...plan,
      queryUseSiteIds: ["q"],
      sites: [{ ...plan.sites[0]!, queryUseSiteIds: ["q"] }, plan.sites[1]],
    });
    expect(() => admitUiPlanV1({ ...plan, sites: [...queried.sites] })).toThrow(
      expect.objectContaining({ params: { reason: "reference", field: "site.queryUseSiteIds" } }),
    );
    expect(() => admitUiPlanV1({ ...plan, regions: [plan.sites[0]] })).toThrow(
      expect.objectContaining({ params: expect.objectContaining({ reason: "shape" }) }),
    );
  });
  it("decodes the old client entry and a server-root island plan", async () => {
    const wholeRoot = fixture();
    expect(decodeUiPlanV1(encodeUiPlanV1(wholeRoot)).entry.client).toEqual(wholeRoot.entry.client);
    const islands = admitUiPlanV1({
      ...wholeRoot,
      entry: { ...wholeRoot.entry, client: null },
      browserEntryKey: "ui/client.js",
    });
    expect(decodeUiPlanV1(encodeUiPlanV1(islands)).entry.client).toBeNull();
    expect(decodeUiPlanV1(encodeUiPlanV1(islands)).browserEntryKey).toBe("ui/client.js");
    expect((await bind(islands)).plan).toEqual(islands);
    expect(() => admitUiPlanV1({ ...islands, browserEntryKey: "ui/server.js" })).toThrow(
      /browserEntryKey/,
    );
  });
  it("addresses a native slot by compiler occurrence across image and roster changes", () => {
    const slot = {
      site: address(0),
      parent: address(0),
      component: address(1),
      occurrence: {
        entryKey: "ui/server.js",
        declarationSlot: "app.tsx#Page",
        siteId: "s9",
        kind: "site" as const,
      },
      inputs: [],
      key: "single" as const,
    };
    const value = uiNativeSlotAddressV1(slot);
    expect(value).toMatch(/^b3:[a-f0-9]{32}$/u);
    expect(
      uiNativeSlotAddressV1({
        ...slot,
        occurrence: { ...slot.occurrence, entryKey: "other/server.js" },
      }),
    ).toBe(value);
    expect(
      uiNativeSlotAddressV1({ ...slot, occurrence: { ...slot.occurrence, siteId: "s10" } }),
    ).not.toBe(value);
  });
  it("preserves an entity key path and requires its native data input", () => {
    const base = fixture();
    const slot = {
      site: address(1),
      parent: address(0),
      component: address(1),
      occurrence: {
        entryKey: "ui/server.js",
        declarationSlot: "app.tsx#Page",
        siteId: "s1",
        kind: "site" as const,
      },
      inputs: [{ name: "item", channel: "native-data" as const }],
      key: "entity" as const,
      entityKey: { input: "item", path: ["parent", "id"] },
    };
    const plan = admitUiPlanV1({ ...base, slots: [slot] });
    expect(decodeUiPlanV1(encodeUiPlanV1(plan)).slots[0]?.entityKey?.path).toEqual([
      "parent",
      "id",
    ]);
    // A reused admitted slot is still bound to the plan's site placements.
    expect(() =>
      admitUiPlanV1({ ...plan, sites: [plan.sites[0]], slots: [...plan.slots] }),
    ).toThrow(/slot.ownership/);
    expect(() => admitUiPlanV1({ ...base, slots: [{ ...slot, inputs: [] }] })).toThrow(
      /slot.entityKey/,
    );
    expect(() =>
      admitUiPlanV1({ ...base, slots: [{ ...slot, entityKey: { input: "item", path: [] } }] }),
    ).toThrow(/slot.entityKey/);
  });
  it("refuses a missing module and impossible server/client-only ownership", () => {
    const plan = fixture();
    expect(() =>
      admitUiPlanV1({
        ...plan,
        modules: plan.modules.filter((row) => row.entryKey !== "ui/server.js"),
      }),
    ).toThrow(/KST_UI_PLAN_INVALID.*export/);
    expect(() =>
      admitUiPlanV1({ ...plan, sites: [{ ...plan.sites[0], initial: "client-only" }] }),
    ).toThrow(/site.execution/);
    const serverOnly = plan.sites.find((site) => site.client === null)!;
    expect(() =>
      admitUiPlanV1({ ...plan, sites: [{ ...serverOnly, recovery: "native-client" }] }),
    ).toThrow(/site.execution/);
    expect(() => admitUiPlanV1({ ...plan, extra: true })).toThrow(/KST_UI_PLAN_INVALID/);
  });
  it("rejects noncanonical bytes rather than normalizing a retained entry", () => {
    const bytes = encodeUiPlanV1(fixture());
    expect(() =>
      decodeUiPlanV1(new TextEncoder().encode(` ${new TextDecoder().decode(bytes)}`)),
    ).toThrow(/noncanonical/);
  });
  it("binds to one image and refuses a structural copy of its admitted handle", async () => {
    const bound = await bind(fixture());
    expect(boundUiPlanV1(bound)).toBe(bound);
    expect(bound.planDigest).toBe(uiPlanImageDigestV1(bound.plan));
    expect(() => boundUiPlanV1({ ...bound })).toThrow(/bound-plan/);
  });
  it("refuses missing runtime closure and modified module or plan bytes", async () => {
    const plan = fixture();
    for (const key of ["runtime/server.js", "ui/client.js", UI_PLAN_ENTRY_KEY]) {
      const original = manifest(plan);
      const image = { ...original, entries: original.entries.filter((row) => row.key !== key) };
      await expect(bind(plan, image)).rejects.toMatchObject({
        code: "KST_UI_PLAN_INVALID",
        reason: "image-binding",
      });
    }
    const original = manifest(plan);
    const image = {
      ...original,
      entries: original.entries.map((row) =>
        row.key === "ui/server.js" ? { ...row, digest: hash("changed") } : row,
      ),
    };
    await expect(bind(plan, image)).rejects.toThrow(/ui\/server.js/);
  });
  it("binds roster-independent site refs at the plan's one sourceRosterId", () => {
    const plan = fixture();
    expect(admitUiPlanV1(plan)).toBe(plan);
    const other = authoredSiteRoster({
      revision: 1,
      head: { ...roster.head, seq: 1 },
      rows: roster.rows,
    });
    const rebound = admitUiPlanV1({ ...plan, sourceRosterId: other.rosterId });
    // Only the plan header names the roster: its rows encode identically under another roster.
    expect(JSON.stringify(rebound.sites)).toBe(JSON.stringify(plan.sites));
    expect(uiPlanSiteAddressV1(rebound, rebound.sites[0]!.site)).toEqual({
      rosterId: other.rosterId,
      ref: rows[0]!.ref,
    });
  });
  it("binds browser modules through the served image entries", async () => {
    const original = fixture();
    const clientBytes = Uint8Array.of(0, 128, 255);
    const plan = admitUiPlanV1({
      ...original,
      entry: {
        ...original.entry,
        client: { ...original.entry.client, entryKey: "assets/m/client.js" },
      },
      modules: original.modules.map((module) =>
        module.side === "server"
          ? module
          : {
              ...module,
              entryKey:
                module.entryKey === "ui/client.js" ? "assets/m/client.js" : "assets/m/runtime.js",
              digest:
                module.entryKey === "ui/client.js"
                  ? hashCanonicalId("b3:", clientBytes)
                  : module.digest,
            },
      ),
      sites: original.sites.map((site) => ({
        ...site,
        client:
          site.client === null
            ? null
            : {
                ...site.client,
                entryKey: "assets/m/client.js",
              },
      })),
    });
    const base = manifest(plan);
    const image = {
      ...base,
      entries: [
        ...base.entries.filter((entry) => !entry.key.startsWith("assets/")),
        { key: "assets/m/client.js", digest: hashCanonicalId("b3:", clientBytes) },
        { key: "assets/m/runtime.js", digest: hash("client runtime") },
      ],
    };
    const input = {
      plan,
      manifest: image,
      imageId: await releaseImageIdOf(image),
      nativeDataBytes,
      runtimePackageMaterialIdentity,
    };
    expect((await bindUiPlanV1(input)).plan).toEqual(plan);
    const missing = {
      ...image,
      entries: image.entries.filter((entry) => entry.key !== "assets/m/client.js"),
    };
    await expect(
      bindUiPlanV1({ ...input, manifest: missing, imageId: await releaseImageIdOf(missing) }),
    ).rejects.toThrow(/assets\/m\/client.js/);
    const changed = {
      ...image,
      entries: image.entries.map((entry) =>
        entry.key === "assets/m/client.js" ? { ...entry, digest: hash("changed") } : entry,
      ),
    };
    await expect(
      bindUiPlanV1({ ...input, manifest: changed, imageId: await releaseImageIdOf(changed) }),
    ).rejects.toThrow(/assets\/m\/client.js/);
  });
  it("refuses a different query/route roster and carries the selected package environment", async () => {
    await expect(bind(admitUiPlanV1({ ...fixture(), routeIds: ["other"] }))).rejects.toThrow(
      /nativeData.roster/,
    );
    const plan = fixture();
    const image = manifest(plan);
    expect(
      (
        await bindUiPlanV1({
          plan,
          manifest: image,
          imageId: await releaseImageIdOf(image),
          nativeDataBytes,
          runtimePackageMaterialIdentity,
        })
      ).runtimePackageMaterialIdentity,
    ).toBe(runtimePackageMaterialIdentity);
    await expect(
      bindUiPlanV1({
        plan,
        manifest: image,
        imageId: await releaseImageIdOf(image),
        nativeDataBytes,
      }),
    ).rejects.toThrow(/runtimePackageMaterialIdentity/);
  });
});

/** root "/" (outlet) → project "/projects/:id" (server Page) → tasks "tasks/:taskId?" (client Editor). */
const nestedNativeBytes = encodeNativeSolidDataOperations({
  revision: NATIVE_SOLID_DATA_OPERATIONS_REVISION,
  serverReferences: [],
  queries: [],
  actions: [],
  reads: [],
  activeView: [],
  exports: [],
  router: {
    rootRouteId: "root",
    routes: [
      { routeId: "root", pathContract: "/", children: ["project"], preloadQueryUseSiteIds: [] },
      {
        routeId: "project",
        pathContract: "/projects/:id",
        children: ["tasks"],
        preloadQueryUseSiteIds: [],
      },
      {
        routeId: "tasks",
        pathContract: "tasks/:taskId?",
        children: [],
        preloadQueryUseSiteIds: [],
      },
    ],
  },
  routes: [
    { routeId: "root", pathContract: "/" },
    { routeId: "project", parentRouteId: "root", pathContract: "/projects/:id" },
    { routeId: "tasks", parentRouteId: "project", pathContract: "tasks/:taskId?" },
  ],
});
function routed(
  routes: unknown = [
    {
      routeId: "root",
      component: null,
      render: "outlet",
      params: [],
      search: false,
      slots: [],
      regions: [],
    },
    {
      routeId: "project",
      component: address(0),
      render: "server",
      params: ["id"],
      search: true,
      slots: [],
      regions: [],
    },
    {
      routeId: "tasks",
      component: address(1),
      render: "client",
      params: ["id", "taskId"],
      search: false,
      slots: [],
      regions: [],
    },
  ],
): UiPlanV1 {
  return admitUiPlanV1({
    ...fixture(),
    nativeDataDigest: nativeSolidDataOperationsEntryDigestV1(nestedNativeBytes),
    routeIds: ["project", "root", "tasks"],
    routes,
  });
}

describe("admitted route facts", () => {
  it("derives level params exactly as Router next.30 matches them, and one frame function per route", () => {
    // Expected names were checked against Router's own createBranches + createMatcher output.
    const tree = (rows: readonly (readonly [string, string, readonly string[]])[]) =>
      Object.fromEntries(
        uiRouteParamsV1(
          rows.map(([routeId, pathContract, children]) => ({ routeId, pathContract, children })),
        ),
      );
    expect(
      tree([
        ["root", "/", ["project"]],
        ["project", "/projects/:id", ["tasks"]],
        ["tasks", "tasks/:taskId?", []],
      ]),
    ).toEqual({ root: [], project: ["id"], tasks: ["id", "taskId"] });
    expect(tree([["a", "/files/*rest", []]])).toEqual({ a: ["rest"] });
    // `:name*` is a plain param named `name*`; adjacent optionals expand in order.
    expect(
      tree([
        ["a", "/x/:name*", []],
        ["b", "/:a?/:b?/:c", []],
      ]),
    ).toEqual({ a: ["name*"], b: ["a", "b", "c"] });
    // A layout drops its own splat, so its child never inherits it.
    expect(
      tree([
        ["l", "/docs/*all", ["c"]],
        ["c", ":page", []],
      ]),
    ).toEqual({ l: [], c: ["page"] });
    expect(
      tree([
        ["w", "/*", ["c"]],
        ["c", "/:p-q.r/*", []],
      ]),
    ).toEqual({ w: [], c: ["p-q.r"] });
    expect(
      tree([
        ["e", "/e/:", ["f"]],
        ["f", "*tail", []],
      ]),
    ).toEqual({ e: [""], f: ["", "tail"] });
    expect(
      tree([
        ["o", "/:lang?", ["p"]],
        ["p", "/:x?/*s", []],
      ]),
    ).toEqual({ o: ["lang"], p: ["lang", "s", "x"] });
    expect(() =>
      uiRouteParamsV1([{ routeId: "a", pathContract: "/", children: ["missing"] }]),
    ).toThrow(/nativeData.router/);
    // A level's address covers its params and, only when declared, its validated search.
    const frameId = uiRouteLevelFrameIdV1("project");
    const address = uiRouteLevelFrameAddressV1({ frameId, params: { id: "7" } });
    expect(address).toMatch(/^trr1_[a-f0-9]{32}:[a-f0-9]{32}$/u);
    expect(uiRouteLevelFrameAddressV1({ frameId, params: { id: "8" } })).not.toBe(address);
    expect(
      uiRouteLevelFrameAddressV1({ frameId, params: { id: "7" }, search: { q: "a" } }),
    ).not.toBe(address);
    expect(uiRouteLevelFrameAddressV1({ frameId, params: { id: "7" }, search: null })).not.toBe(
      uiRouteLevelFrameAddressV1({ frameId, params: { id: "7" } }),
    );
    expect(uiRouteLevelFrameIdV1("project")).toMatch(/^trr1_[a-f0-9]{32}$/u);
    expect(uiRouteLevelFrameIdV1("project")).toBe(uiRouteLevelFrameIdV1("project"));
    expect(uiRouteLevelFrameIdV1("project")).not.toBe(uiRouteLevelFrameIdV1("tasks"));
  });

  it("decides a levelled document from the bootstrap route's whole bound chain", () => {
    const router = decodeNativeSolidDataOperations(nestedNativeBytes).router;
    expect(
      uiLevelledRouteChainV1(routed(), router, "tasks")?.map((route) => route.routeId),
    ).toEqual(["root", "project", "tasks"]);
    // No server level on the chain, an unbound level, no route, or a plan without route facts: single root Frame.
    expect(uiLevelledRouteChainV1(routed(), router, "root")).toBeNull();
    expect(
      uiLevelledRouteChainV1(
        routed([
          {
            routeId: "root",
            component: null,
            render: "outlet",
            params: [],
            search: false,
            slots: [],
            regions: [],
          },
          {
            routeId: "project",
            component: null,
            render: "unbound",
            params: ["id"],
            search: true,
            slots: [],
            regions: [],
          },
          {
            routeId: "tasks",
            component: address(1),
            render: "client",
            params: ["id", "taskId"],
            search: false,
            slots: [],
            regions: [],
          },
        ]),
        router,
        "tasks",
      ),
    ).toBeNull();
    expect(uiLevelledRouteChainV1(routed(), router, null)).toBeNull();
    // A one-level chain (the generated entry root of an app without authored routes) stays single-root.
    expect(
      uiLevelledRouteChainV1(
        routed(),
        {
          rootRouteId: "project",
          routes: [
            { routeId: "project", pathContract: "/", children: [], preloadQueryUseSiteIds: [] },
          ],
        },
        "project",
      ),
    ).toBeNull();
    expect(uiLevelledRouteChainV1(admitUiPlanV1(fixture()), router, "tasks")).toBeNull();
  });

  it("keeps a project with authored matchFilters off streamed navigation: no levelled document for any route", () => {
    const router = decodeNativeSolidDataOperations(nestedNativeBytes).router;
    expect(uiRoutesStreamableV1(routed())).toBe(true);
    expect(uiRoutesStreamableV1(admitUiPlanV1(fixture()))).toBe(false);
    // The mark sits on the leaf, but a Router built from the sealed tree can pick another branch
    // than the image's Router for any URL, so every document of the project stays single-root.
    const filtered = routed([
      {
        routeId: "root",
        component: null,
        render: "outlet",
        params: [],
        search: false,
        slots: [],
        regions: [],
      },
      {
        routeId: "project",
        component: address(0),
        render: "server",
        params: ["id"],
        search: true,
        slots: [],
        regions: [],
      },
      {
        routeId: "tasks",
        component: address(1),
        render: "client",
        params: ["id", "taskId"],
        search: false,
        matchFilters: true,
        slots: [],
        regions: [],
      },
    ]);
    expect(filtered.routes?.find((route) => route.routeId === "tasks")?.matchFilters).toBe(true);
    expect(uiRoutesStreamableV1(filtered)).toBe(false);
    expect(uiLevelledRouteChainV1(filtered, router, "tasks")).toBeNull();
    expect(decodeUiPlanV1(encodeUiPlanV1(filtered))).toEqual(filtered);
    // Present only when marked: an unmarked plan's bytes carry no field.
    expect(new TextDecoder().decode(encodeUiPlanV1(routed()))).not.toContain("matchFilters");
    expect(() =>
      routed([
        {
          routeId: "root",
          component: null,
          render: "outlet",
          params: [],
          search: false,
          matchFilters: false,
          slots: [],
          regions: [],
        },
        {
          routeId: "project",
          component: address(0),
          render: "server",
          params: ["id"],
          search: true,
          slots: [],
          regions: [],
        },
        {
          routeId: "tasks",
          component: address(1),
          render: "client",
          params: ["id", "taskId"],
          search: false,
          slots: [],
          regions: [],
        },
      ]),
    ).toThrow(/route\.matchFilters/u);
  });

  it("marks only a server level as location-sensitive, round trips it, and omits the field otherwise", () => {
    const marked = routed([
      {
        routeId: "root",
        component: null,
        render: "outlet",
        params: [],
        search: false,
        slots: [],
        regions: [],
      },
      {
        routeId: "project",
        component: address(0),
        render: "server",
        params: ["id"],
        search: true,
        location: true,
        slots: [],
        regions: [],
      },
      {
        routeId: "tasks",
        component: address(1),
        render: "client",
        params: ["id", "taskId"],
        search: false,
        slots: [],
        regions: [],
      },
    ]);
    expect(marked.routes?.find((route) => route.routeId === "project")?.location).toBe(true);
    expect(decodeUiPlanV1(encodeUiPlanV1(marked))).toEqual(marked);
    expect(new TextDecoder().decode(encodeUiPlanV1(routed()))).not.toContain("location");
    for (const [routeId, location] of [
      ["project", false],
      ["tasks", true],
    ] as const) {
      expect(() =>
        routed(
          routed().routes!.map((route) =>
            route.routeId === routeId ? { ...route, location } : route,
          ),
        ),
      ).toThrow(/route\.location/u);
    }
  });

  it("binds each level to its component placement and native params; a single-root carrier decodes unchanged", async () => {
    const plan = routed();
    expect(plan.routes?.map((route) => [route.routeId, route.render])).toEqual([
      ["project", "server"],
      ["root", "outlet"],
      ["tasks", "client"],
    ]);
    expect(Object.isFrozen(plan.routes?.[0])).toBe(true);
    expect(decodeUiPlanV1(encodeUiPlanV1(plan))).toEqual(plan);
    const image = manifest(plan);
    expect(
      (
        await bindUiPlanV1({
          plan,
          manifest: image,
          imageId: await releaseImageIdOf(image),
          nativeDataBytes: nestedNativeBytes,
          runtimePackageMaterialIdentity,
        })
      ).plan.routes,
    ).toEqual(plan.routes);
    // A carrier written without route facts keeps its exact bytes; it simply has no streamed navigation.
    const s4 = fixture();
    const s4Bytes = encodeUiPlanV1(s4);
    expect(new TextDecoder().decode(s4Bytes)).not.toContain('"routes"');
    expect(decodeUiPlanV1(s4Bytes).routes).toBeUndefined();
    expect(encodeUiPlanV1(decodeUiPlanV1(s4Bytes))).toEqual(s4Bytes);
  });

  it("refuses facts that disagree with placement, the route roster, closure members or native params", async () => {
    const [root, project, tasks] = [
      {
        routeId: "root",
        component: null,
        render: "outlet",
        params: [],
        search: false,
        slots: [],
        regions: [],
      },
      {
        routeId: "project",
        component: address(0),
        render: "server",
        params: ["id"],
        search: true,
        slots: [],
        regions: [],
      },
      {
        routeId: "tasks",
        component: address(1),
        render: "client",
        params: ["id", "taskId"],
        search: false,
        slots: [],
        regions: [],
      },
    ];
    expect(() => routed([root, { ...project, render: "client" }, tasks])).toThrow(/route.render/);
    expect(() => routed([{ ...root, render: "server" }, project, tasks])).toThrow(/route.render/);
    expect(() => routed([{ ...root, component: address(0) }, project, tasks])).toThrow(
      /route.render/,
    );
    expect(() =>
      routed([root, { ...project, component: { ...address(0), siteId: "s9" } }, tasks]),
    ).toThrow(/route.component/);
    expect(() => routed([root, project])).toThrow(/routes.roster/);
    expect(() => routed([root, project, { ...tasks, slots: [address(1)] }])).toThrow(/route.slots/);
    expect(() => routed([root, { ...project, regions: [address(1)] }, tasks])).toThrow(
      /route.regions/,
    );
    expect(() => routed([root, { ...project, params: ["id", "id"] }, tasks])).toThrow(
      /route.params/,
    );
    expect(() => routed([root, { ...project, search: "yes" }, tasks])).toThrow(/route.search/);
    const { search: _search, ...legacyRow } = project;
    expect(() => routed([root, legacyRow, tasks])).toThrow(/route/);
    const slot = {
      site: address(1),
      parent: address(0),
      component: address(1),
      occurrence: {
        entryKey: "ui/server.js",
        declarationSlot: "app.tsx#Page",
        siteId: "s1",
        kind: "site" as const,
      },
      inputs: [],
      key: "single" as const,
    };
    const withSlot = admitUiPlanV1({
      ...routed(),
      slots: [slot],
      routes: [root, { ...project, slots: [address(1)] }, tasks],
    });
    expect(withSlot.routes?.find((route) => route.routeId === "project")?.slots).toEqual([
      address(1),
    ]);
    // A reused admitted route is still bound to the plan's slots.
    expect(() => admitUiPlanV1({ ...withSlot, slots: [], routes: [...withSlot.routes!] })).toThrow(
      /route.slots/,
    );
    // Params are Router's matched names for the level's joined pattern; the native tree decides them.
    const plan = routed([root, { ...project, params: [] }, tasks]);
    const image = manifest(plan);
    await expect(
      bindUiPlanV1({
        plan,
        manifest: image,
        imageId: await releaseImageIdOf(image),
        nativeDataBytes: nestedNativeBytes,
        runtimePackageMaterialIdentity,
      }),
    ).rejects.toThrow(/nativeData.routeParams/);
  });
});
