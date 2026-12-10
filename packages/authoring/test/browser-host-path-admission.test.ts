import { describe, expect, it } from "vitest";
import {
  nativeFactsViewV1,
  nativeRouteProjectionV1,
  nativeRouteRoutingOfProjectV1,
  normalizeProjectModules,
  type NativeFactsProjectV1,
} from "@karst/nf-transform";
import type { RoutingConfigurationV1 } from "@karst/nf-core";
import { browserHostPathDiagnostics } from "../src/browser-host-path-admission.js";
import { publicAssetHostPathDiagnosticsV1 } from "../src/file-route-inventory.js";
import { createProjectOwnerProviderV1 } from "../src/project-owner-provider.js";
import { deriveColdProjectFacts } from "../src/project-revision-preparer.js";
import { normalizeOptionsForDerive } from "../src/project-derive.js";
import { BOUNDED_SERVER_NF_PROFILE } from "../src/publish.js";
import { hashCanonicalId } from "@karst/crypto";
import { context } from "./project-preparation-fixture.js";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

/** The project's NF as the gate's facts carry it. */
async function derived(source: string) {
  const project = await normalizeProjectModules([{ path: "app/main.tsx", source }], {
    catalogRecords: NO_CATALOG_RECORDS_V1,
    ...normalizeOptionsForDerive(),
  });
  return { files: project.files.map((file) => ({ path: file.path, module: { nf: file.nf } })) };
}

/** The shared route projection the gate computes once per preparation. */
function routesOf(project: NativeFactsProjectV1, routing?: RoutingConfigurationV1) {
  const view = nativeFactsViewV1(project);
  const paths = project.files.map((file) => file.path);
  return nativeRouteProjectionV1({
    view,
    paths,
    ...nativeRouteRoutingOfProjectV1(view, paths, routing, "test-project"),
  });
}

async function claims(routes: string, paths: readonly string[] = []) {
  return browserHostPathDiagnostics(
    {
      assets: {
        complete: { revision: 1, assets: paths.map((path) => ({ path, bytes: new Uint8Array() })) },
      },
    },
    routesOf(
      await derived(
        'import { createRouter } from "@solidjs/router"; const Router = createRouter({ routes: ' +
          routes +
          " }); export default function Main(){return <Router>{(props)=>props.children}</Router>;}",
      ),
    ),
  );
}

describe("public file host path admission", () => {
  const png = Uint8Array.of(
    0x89,
    0x50,
    0x4e,
    0x47,
    0x0d,
    0x0a,
    0x1a,
    0x0a,
    0,
    0,
    0,
    13,
    0x49,
    0x48,
    0x44,
    0x52,
    1,
  );
  const glb = new TextEncoder().encode("glTF\u0002\u0000\u0000\u0000");
  const jpeg = Uint8Array.of(0xff, 0xd8, 0xff, 0xe0);
  const prepare = async (assets: readonly string[]) => {
    const signal = new AbortController().signal;
    const bytes = new TextEncoder().encode("export function App(){return <main>ready</main>}");
    const { facts } = await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: { revision: 1, files: [{ path: "app/main.tsx", kind: "module", bytes }] },
        assets: {
          revision: 1,
          assets: assets.map((path) => ({
            path,
            bytes: path.endsWith(".glb") ? glb : path.endsWith(".JPG") ? jpeg : png,
          })),
        },
        derivationContext: context(),
      },
      signal,
    );
    const provider = createProjectOwnerProviderV1({
      projectId: "public-host-admission",
      tenantId: "public-host-admission",
      activationId: hashCanonicalId("b3:", bytes),
      linkedProfile: BOUNDED_SERVER_NF_PROFILE,
      clientPorts: {
        publish: async () => {
          throw new Error("publication must not run");
        },
      },
      sourceRosterHead: () => {
        throw new Error("roster preparation must not run");
      },
    });
    return provider.prepare(facts, signal);
  };

  it("refuses a public file served under a host-owned path before any owner compiles", async () => {
    // The publication's style asset roster is every served path under `/__karst/style/`.
    expect(await prepare(["public/__karst/style/x.png"])).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_ROUTE_RESERVED_HOST_PATH",
          fault: "user",
          file: "public/__karst/style/x.png",
          repair: {
            id: "route-host-path-conflict",
            params: {
              file: "public/__karst/style/x.png",
              path: "/__karst/style/x.png",
              reserved: "karst",
              kind: "asset",
            },
          },
        },
      ],
    });
  });

  it("refuses an upper-case public file name at the gate with its lower-case rename", async () => {
    // The host image serves lower-case asset paths only; the gate applies the same grammar.
    expect(await prepare(["public/Kart.glb", "public/models/Wheel Left.glb"])).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_PUBLIC_ASSET_PATH_INVALID",
          fault: "user",
          file: "public/Kart.glb",
          repair: {
            id: "rename-public-asset",
            params: { file: "public/Kart.glb", suggestedFile: "public/kart.glb" },
          },
        },
        {
          code: "KST_PUBLIC_ASSET_PATH_INVALID",
          file: "public/models/Wheel Left.glb",
          repair: { id: "rename-public-asset", params: { file: "public/models/Wheel Left.glb" } },
        },
      ],
    });
    // An upper-case suffix is an asset too, so the same rule refuses it.
    expect(await prepare(["public/IMG_1.JPG"])).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_PUBLIC_ASSET_PATH_INVALID",
          repair: {
            id: "rename-public-asset",
            params: { file: "public/IMG_1.JPG", suggestedFile: "public/img_1.jpg" },
          },
        },
      ],
    });
    // The lower-case name passes route admission and reaches roster preparation.
    await expect(prepare(["public/kart.glb"])).rejects.toThrow("roster preparation must not run");
  });

  it("suggests no lower-case name that is reserved or already in the project", () => {
    const rows = publicAssetHostPathDiagnosticsV1(
      ["public/Kart.glb", "public/kart.glb", "public/Health", "public/M/x.js", "public/Logo.png"],
      false,
    );
    expect(rows.map((row) => [row.code, row.repair.params])).toEqual([
      ["KST_PUBLIC_ASSET_PATH_INVALID", { file: "public/Kart.glb" }],
      ["KST_PUBLIC_ASSET_PATH_INVALID", { file: "public/Health" }],
      ["KST_PUBLIC_ASSET_PATH_INVALID", { file: "public/M/x.js" }],
      [
        "KST_PUBLIC_ASSET_PATH_INVALID",
        { file: "public/Logo.png", suggestedFile: "public/logo.png" },
      ],
    ]);
  });

  it("names each reserved row and leaves the asset mount and ordinary paths admitted", () => {
    expect(
      publicAssetHostPathDiagnosticsV1(
        [
          "public/health",
          "public/m/x.js",
          "public/_server/a",
          "src/__karst/a.png",
          "public/assets/app.css",
          "public/logo.png",
          "public/host/a.png",
        ],
        false,
      ).map((row) => row.repair.params.reserved),
    ).toEqual(["health", "client-modules", "server-functions", "browser-host"]);
    // Browser-profile admission reports its own roots as KST_ROUTE_IN_HOST_NAMESPACE.
    expect(
      publicAssetHostPathDiagnosticsV1(["public/host/a.png", "public/__karst/a"], true).map(
        (row) => row.repair.params.path,
      ),
    ).toEqual(["/__karst/a"]);
  });
});

describe("browser host namespace admission", () => {
  it("refuses at the selected browser compiler gate before publishing any owner", async () => {
    const signal = new AbortController().signal;
    const bytes = new TextEncoder().encode(
      'import { createRouter } from "@solidjs/router"; ' +
        'export function App(){return <main>ready</main>} const Router=createRouter({routes:[{path:"/host",component:App}]}); export default function Main(){return <Router>{(props)=>props.children}</Router>;}',
    );
    const { facts } = await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: { revision: 1, files: [{ path: "app/main.tsx", kind: "module", bytes }] },
        assets: { revision: 1, assets: [] },
        derivationContext: context(),
      },
      signal,
    );
    const provider = createProjectOwnerProviderV1({
      projectId: "browser-host-admission",
      tenantId: "browser-host-admission",
      activationId: hashCanonicalId("b3:", bytes),
      linkedProfile: BOUNDED_SERVER_NF_PROFILE,
      contextMode: "explicit-browser",
      clientPorts: {
        publish: async () => {
          throw new Error("publication must not run");
        },
      },
      sourceRosterHead: () => {
        throw new Error("roster preparation must not run");
      },
    });
    expect(await provider.prepare(facts, signal)).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_ROUTE_IN_HOST_NAMESPACE",
          repair: { id: "change-authored-path", params: { kind: "route", path: "/host" } },
        },
      ],
    });
  });
  it("refuses public files by their served root URL with a path repair", async () => {
    const diagnostics = await claims("[]", [
      "public/host/logo.png",
      "public/host/config.json",
      "public/image/logo.png",
      "public/karstbox.json",
      "public/image.json",
      "public/logo.png",
    ]);
    expect(diagnostics.map((row) => row.repair.params.path)).toEqual([
      "/host/logo.png",
      "/host/config.json",
    ]);
    expect(diagnostics[0]).toMatchObject({
      code: "KST_ROUTE_IN_HOST_NAMESPACE",
      fault: "user",
      file: "public/host/logo.png",
      repair: {
        id: "change-authored-path",
        params: { kind: "public-asset", path: "/host/logo.png" },
      },
    });
  });

  it("refuses explicit route claims, including nested host segments", async () => {
    for (const path of [
      "/host",
      "/host/data",
      "/host/preview/",
      "/host/image/",
      "/host/image-v/",
      "/host/config.json",
      "/host/image.json",
      "/host/preview/service-worker.js",
      "/host/preview/host.html",
    ]) {
      expect(await claims(`[{path:${JSON.stringify(path)},component:()=>null}]`), path).toEqual([
        expect.objectContaining({
          code: "KST_ROUTE_IN_HOST_NAMESPACE",
          repair: {
            id: "change-authored-path",
            params: { kind: "route", path, file: "app/main.tsx" },
          },
        }),
      ]);
    }
    expect(
      (await claims('[{path:"/",children:[{path:"host",children:[{path:"data"}]}]}]')).map(
        (row) => row.repair.params.path,
      ),
    ).toEqual(["/host", "/host/data"]);
  });

  it("leaves generic catch-all routes and distinct public URLs available", async () => {
    expect(
      await claims(
        '[{path:"/*all"},{path:"/:page"},{path:"/website"},{path:"/hosted"},{path:"/assets/*asset"},{path:"/web/data"},{path:"/image"},{path:"/image-v"},{path:"/.karst-preview"}]',
        [
          "public/website/logo.png",
          "public/assets/app.css",
          "public/web/a.png",
          "public/image/logo.png",
          "public/image-v/a",
        ],
      ),
    ).toEqual([]);
  });

  it("checks actual child paths after Router removes parent splats and expands optional parents", async () => {
    expect(await claims('[{path:"/*all",children:[{path:"host",component:()=>null}]}]')).toEqual([
      expect.objectContaining({
        code: "KST_ROUTE_IN_HOST_NAMESPACE",
        repair: {
          id: "change-authored-path",
          params: { kind: "route", path: "/host", file: "app/main.tsx" },
        },
      }),
    ]);
    expect(
      (await claims('[{path:"/:lang?",children:[{path:"host",component:()=>null}]}]')).map(
        (row) => row.repair.params.path,
      ),
    ).toEqual(["/host"]);
    expect(
      (await claims('[{path:"///host///",component:()=>null}]')).map(
        (row) => row.repair.params.path,
      ),
    ).toEqual(["/host/"]);
    expect(
      await claims('[{path:"/docs/*all",children:[{path:"host",component:()=>null}]}]'),
    ).toEqual([]);
  });

  it("checks every parent occurrence of a reused route subtree", async () => {
    const diagnostics = browserHostPathDiagnostics(
      { assets: { complete: { revision: 1, assets: [] } } },
      routesOf(
        await derived(
          'import { createRouter } from "@solidjs/router"; ' +
            'const subtree={path:"",children:[{path:"host",component:()=>null}]}; ' +
            'const Router=createRouter({routes:[{path:"/",children:[subtree]},{path:"/docs",children:[subtree]}]}); export default function Main(){return <Router>{(props)=>props.children}</Router>;}',
        ),
      ),
    );
    expect(diagnostics.length).toBeGreaterThan(0);
    expect(
      diagnostics.every(
        (row) => row.code === "KST_ROUTE_IN_HOST_NAMESPACE" && row.repair.params.path === "/host",
      ),
    ).toBe(true);
  });

  it("checks file-route full paths from the shared route projection", async () => {
    const routing: RoutingConfigurationV1 = { directory: "src/routes", pages: "files" };
    const page = "export default function Page() { return <main />; }";
    const project = await normalizeProjectModules(
      Object.entries({
        "src/router.ts":
          'import { createRouter } from "@solidjs/router"; import { fileRoutes } from "@solidjs/router/fs"; ' +
          'import { pageRoutes } from "virtual:file-routes"; export const Router = createRouter({ routes: fileRoutes(pageRoutes) });',
        "src/routes/image.tsx": page,
        "src/routes/web.tsx": page,
        "src/routes/host.tsx": page,
        "src/routes/host/data.tsx": page,
        "src/routes/about.tsx": page,
      }).map(([path, source]) => ({ path, source })),
      {
        catalogRecords: NO_CATALOG_RECORDS_V1,
        ...normalizeOptionsForDerive(),
        admitsVehicleSpecifier: () => true,
      },
    );
    const derived = {
      files: project.files.map((file) => ({ path: file.path, module: { nf: file.nf } })),
    };
    const diagnostics = browserHostPathDiagnostics(
      { assets: { complete: { revision: 1, assets: [] } } },
      routesOf(derived, routing),
    );
    expect(diagnostics.map((row) => [row.repair.params.path, row.file]).sort()).toEqual([
      ["/host", "src/routes/host.tsx"],
      ["/host/data", "src/routes/host/data.tsx"],
    ]);
  });
});
