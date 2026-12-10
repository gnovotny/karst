/**
 * `karst eject --native`: the portable projection plus standalone Solid 2
 * scaffolding, and the streamed `export` control method that runs the same implementation in the service process.
 * The real-history journeys (live service process and read-only open of a history-sourced project) are in
 * `packages/project-service/test/history-sourced-runtime.test.ts`.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, posix, relative } from "node:path";
import { Duplex } from "node:stream";
import { runInNewContext } from "node:vm";
import { pathToFileURL, fileURLToPath } from "node:url";

import { DEFAULT_ADMISSION_CONFIGURATION_V1 } from "../../authoring/src/project-revision-codecs.js";
import { RELEASE_PATCHES } from "@karst/catalog/solid-ecosystem";
import {
  AcceptedProjectHistoryRecoveryError,
  type AcceptedProjectHistoryReadOnly,
  type AcceptedProjectHistoryReadOnlyLoadedRevision,
} from "@karst/authoring/accepted-project-history";
import { hashCanonicalId } from "@karst/crypto";
import {
  assemblyMarkerBodyV1,
  assemblyRecordSealV1,
  catalogRecordDigestV1,
  joinCatalogRecordsFileV1,
  type AdmissionConfigurationV1,
  type CatalogRecordResolverV1,
  type CatalogRecordV1,
} from "@karst/nf-core";
import type { DuplexChannel } from "@karst/os";
import { nodeDuplexChannel } from "@karst/os/node";
import {
  composedExportRefusal,
  PROJECT_FOUNDATION_STATUS,
  nodeControlFileSystem,
  nodeProjectRootFileSystem,
  startControlServer,
  validateProjectRoot,
  type ControlProtocolHandler,
  type ProjectExportFileV1,
} from "@karst/project-service";
import {
  exportEndLine,
  exportErrorLine,
  exportFileLine,
} from "@karst/project-service/control-stream";
import { missingInstalledInput } from "@karst/project-service/installed-input";
import type { ProjectExportLockfileV1 } from "@karst/project-service";
import { DependencyRefusal, registryUnavailable } from "@karst/dependencies/diagnostics";
import { checkAcceptedLockfile } from "@karst/project-service/project-dependencies";
import ts from "@typescript/typescript6";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  stripTypes,
  type TabBuildTools,
} from "../../project-service/src/cloudflare/build/build.js";
import { buildDefines } from "../../project-service/src/cloudflare/build/env.js";
import {
  fileRoutesModuleCode,
  pageRoutesOf,
  pickModuleCode,
  PICK_PREFIX,
} from "../../project-service/src/cloudflare/build/file-routes.js";
import {
  CLIENT_RUNTIME_ID,
  clientRuntimeCode,
  entryClientCode,
  ENTRY_CLIENT_ID,
  errorBoundaryCode,
  ERROR_BOUNDARY_ID,
} from "../../project-service/src/cloudflare/build/start-modules.js";
import { serverFunctionsPlugin } from "../../project-service/src/cloudflare/build/server-functions.js";
import { exportServerTransforms } from "../../project-service/src/cloudflare/build/tree-plugins.js";
import { admitEjectFilesV5, admitEjectV5 } from "../src/admit-v5.js";
import { acceptedRevisionFixture } from "./helpers/accepted-revision-fixture.js";
import type { ProcessRunner } from "../src/create.js";
import {
  packageManagerPolicy,
  projectManifest,
  STARTER_TSCONFIG_JSON,
} from "../src/create-templates.js";
import {
  createProjectExporter,
  createProjectExportPort,
  EJECT_USAGE,
  ejectFromAcceptedHistory,
  releaseEjectPolicy,
  runEjectCli,
  type EjectCommandDependencies,
} from "../src/eject-command.js";
import {
  decodePortableEjectManifestV2,
  EJECT_RUNTIME_ARCHIVE_PATH,
  ejectAcceptedProjectV2,
  NATIVE_SCHEMA_MODULE_PATH,
  nativeExportDatabasesV1,
  portableEjectOwnedPathsV2,
  PORTABLE_EJECT_MANIFEST_PATH,
  PORTABLE_EJECT_STYLESHEET_PATH,
  type NativeEjectOptionsV1,
  type ReleaseEjectPolicyV1,
} from "../src/eject-v5.js";
import { exportControl } from "../src/project/control-client.js";
import { writeEjectV5 } from "../src/write-v5.js";
import { RUNTIME_ARCHIVE } from "./helpers/runtime-archive.js";
import { SANS_FONT_FIXTURE } from "./helpers/sans-font.js";

const id = <P extends string>(prefix: P, digit: string): `${P}${string}` =>
  `${prefix}${digit.repeat(32)}` as `${P}${string}`;
const PNG = Uint8Array.from(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nGQAAAAASUVORK5CYII=",
    "base64",
  ),
);
const ALLOW_BUILDS = ["bufferutil", "esbuild", "utf-8-validate"] as const;
const TABLES = ["users", "work-items"] as const;
const NATIVE: NativeEjectOptionsV1 = { karst: "runtime" };
const COMPATIBLE: NativeEjectOptionsV1 = { karst: "accepted", karstConfig: true };
const RELEASE: ReleaseEjectPolicyV1 = {
  allowBuilds: ALLOW_BUILDS,
  packages: { packages: {}, pins: [], patches: [] },
  sansFont: () => SANS_FONT_FIXTURE,
  runtimeArchive: async () => RUNTIME_ARCHIVE,
};
/** The `karst` specifier of a runtime-archive export. */
const RUNTIME_KARST = `file:${EJECT_RUNTIME_ARCHIVE_PATH}`;
const pinned = (pins: ReleaseEjectPolicyV1["packages"]["pins"]): ReleaseEjectPolicyV1 => ({
  ...RELEASE,
  packages: { ...RELEASE.packages, pins },
});
const LOCAL_KARST = "file:.karst-release/karst.tgz";
const encoded = (text: string) => new TextEncoder().encode(text);
/** The accepted dependency files of a pnpm project as `karst create` writes them. */
const PNPM_LOCK = "lockfileVersion: '9.0'\n\nimporters:\n  .: {}\n";
const PNPM_DEPENDENCIES = [
  {
    path: "package.json",
    bytes: encoded(projectManifest("portable-app", LOCAL_KARST, "pnpm", "12.3.4", ALLOW_BUILDS)),
  },
  { path: "pnpm-lock.yaml", bytes: encoded(PNPM_LOCK) },
];
/** A pnpm lockfile recording the local karst archive by `archive`'s digest. */
const localKarstLock = (archive: Uint8Array) => `lockfileVersion: '9.0'

importers:

  .:
    dependencies:
      karst:
        specifier: ${LOCAL_KARST}
        version: ${LOCAL_KARST}

packages:

  karst@${LOCAL_KARST}:
    resolution: {integrity: sha512-${createHash("sha512").update(archive).digest("base64")}, tarball: ${LOCAL_KARST}}
    version: 0.0.0

snapshots:

  karst@${LOCAL_KARST}: {}
`;
const NPM_LOCK = '{\n  "lockfileVersion": 3,\n  "packages": {}\n}\n';
const NPM_DEPENDENCIES = [
  { path: ".karst/vendor/lock.json", bytes: encoded("{}\n") },
  { path: "package-lock.json", bytes: encoded(NPM_LOCK) },
  {
    path: "package.json",
    bytes: encoded(projectManifest("portable-app", LOCAL_KARST, "npm", "12.0.2", ALLOW_BUILDS)),
  },
];
const APP = "export default function App() { return <main>Hello</main>; }\n";
const SCHEMA = `import { collection } from "karst/db";
const Users = collection("users", { name: { type: "text", required: true } });
export const Tasks = collection("work-items", {
  title: { type: "text", required: true },
  owner: { type: "relationship", collection: "users" },
});
`;
/**
 * The release patches a native export on the runtime archive carries: Kobalte's, which changes
 * component behaviour. Solid's, the web runtime's and the router's only expose Karst host hooks, and
 * the runtime archive does not install Pi.
 */
const RUNTIME_PATCHES = RELEASE_PATCHES.filter((patch) => patch.name === "@kobalte/core");
const HOST_ONLY_PATCHES = RELEASE_PATCHES.filter((patch) => patch.name !== "@kobalte/core");
const SCAFFOLDING = [
  EJECT_RUNTIME_ARCHIVE_PATH,
  ".gitignore",
  ".npmrc",
  "README.md",
  "package.json",
  "pnpm-lock.yaml",
  ...RUNTIME_PATCHES.map((patch) => patch.path),
  "pnpm-workspace.yaml",
  "karst-env.d.ts",
  "karst/app.tsx",
  "karst/authored-throws.ts",
  "karst/collections.ts",
  "karst/commit-modes.ts",
  "karst/db-schema.ts",
  "karst/db.server.ts",
  ...[...SANS_FONT_FIXTURE.keys()].map((file) => `karst/fonts/${file}`),
  "karst/karst-dependencies.ts",
  "karst/lucide-imports.ts",
  "karst/read-grants.ts",
  "karst/server-config.ts",
  "drizzle.config.ts",
  "drizzle/20000101000000_initial/migration.sql",
  "drizzle/20000101000000_initial/snapshot.json",
  NATIVE_SCHEMA_MODULE_PATH,
  "tsconfig.json",
  "vite.config.ts",
];

/** A SQLite export's Cloudflare build. */
const CLOUDFLARE_FILES = [
  "wrangler.jsonc",
  "karst/worker.ts",
  "karst/db.cloudflare.ts",
  "karst/migrations.ts",
];

const created: string[] = [];
afterEach(async () => {
  await Promise.all(created.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

async function temporary(prefix: string): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), prefix));
  created.push(path);
  return path;
}

function loaded(
  sources: readonly { readonly path: string; readonly kind: string; readonly text: string }[] = [
    { path: "src/App.tsx", kind: "module", text: APP },
    { path: "src/app.css", kind: "stylesheet", text: "main { color: red; }\n" },
    { path: "src/schema.ts", kind: "module", text: SCHEMA },
  ],
  assets: readonly { readonly path: string; readonly bytes: Uint8Array }[] = [
    { path: "public/logo.png", bytes: PNG },
  ],
  admissionConfiguration: AdmissionConfigurationV1 = DEFAULT_ADMISSION_CONFIGURATION_V1,
  dependencies: readonly {
    readonly path: string;
    readonly bytes: Uint8Array;
  }[] = PNPM_DEPENDENCIES,
  catalogRecords?: CatalogRecordResolverV1,
): AcceptedProjectHistoryReadOnlyLoadedRevision {
  return acceptedRevisionFixture(
    sources,
    assets,
    admissionConfiguration,
    dependencies,
    catalogRecords,
  );
}

async function stylesheet(css = "/* accepted */\n") {
  const bytes = new TextEncoder().encode(css);
  return { contentId: hashCanonicalId("b3:", bytes), bytes };
}

async function eject(
  input: AcceptedProjectHistoryReadOnlyLoadedRevision,
  native?: NativeEjectOptionsV1,
  release: ReleaseEjectPolicyV1 = RELEASE,
  karstConfig?: Uint8Array,
) {
  return ejectAcceptedProjectV2({
    loaded: input,
    name: "Portable App",
    stylesheet: await stylesheet(),
    release,
    ...(native === undefined ? {} : { native }),
    ...(karstConfig === undefined ? {} : { karstConfig }),
  });
}

/** A manager stand-in that records each run and changes nothing. */
function recordingRunner(exitCode = 0): ProcessRunner & {
  readonly runs: {
    command: string;
    args: readonly string[];
    cwd: string;
    environment: NodeJS.ProcessEnv | undefined;
  }[];
} {
  const runs: {
    command: string;
    args: readonly string[];
    cwd: string;
    environment: NodeJS.ProcessEnv | undefined;
  }[] = [];
  return {
    runs,
    run: async (command, args, cwd, environment) => {
      runs.push({ command, args, cwd, environment });
      return { exitCode };
    },
  };
}

function text(body: Uint8Array | string | undefined): string {
  if (body === undefined) throw new Error("file is absent");
  return typeof body === "string" ? body : new TextDecoder().decode(body);
}

/** A reader like the service process's or the read-only open's, over one fixed revision. */
function reader(revision = loaded()): AcceptedProjectHistoryReadOnly {
  const current = Object.freeze({
    head: revision.accepted.head,
    acceptedRevisionId: revision.accepted.acceptedRevisionId,
    acceptedRecordId: revision.accepted.acceptedRecordId,
  });
  return {
    currentSelector: () => current,
    loadAcceptedRevisionMaterial: async (selector: {
      acceptedRevisionId: string;
      acceptedRecordId: string;
    }) => {
      if (
        selector.acceptedRevisionId !== current.acceptedRevisionId ||
        selector.acceptedRecordId !== current.acceptedRecordId
      ) {
        throw new AcceptedProjectHistoryRecoveryError([
          {
            code: "KST_HISTORY_INTEGRITY_FAILED",
            fault: "system",
            repair: {
              id: "report-system-fault",
              params: { component: "accepted-history-integrity", reason: "history-gap" },
            },
          },
        ] as never);
      }
      return revision;
    },
    close: async () => undefined,
  } as unknown as AcceptedProjectHistoryReadOnly;
}

describe("karst eject --native projection", () => {
  it("fills the record-route registry, record and list pages, from a generated table the app root loads first", async () => {
    const routed = `import { createRouter, defineRoute } from "@solidjs/router";
function Home() { return <main>Hello</main>; }
function Person() { return <p>person</p>; }
function Staff() { return <p>staff</p>; }
const Router = createRouter({ routes: [{ path: "/", component: Home },
  { path: "/people", children: [defineRoute({ path: "/:id", component: Person, info: { record: "people" } })] },
  { path: "/staff/:id", component: Staff, info: { record: "people" } },
  { path: "/all-people", component: Staff, info: { list: "people" } }] });
export default function App() { return <Router>{(props) => props.children}</Router>; }
`;
    const result = await eject(
      loaded([{ path: "src/App.tsx", kind: "module", text: routed }]),
      NATIVE,
    );
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
    expect(text(result.files.get("src/App.tsx"))).toBe(routed);
    expect(text(result.files.get("karst/app.tsx"))).toContain(
      'import "./fonts/dm-sans.css";\nimport "./record-routes";\nexport { default } from "../src/App";',
    );
    expect(text(result.files.get("vite.config.ts"))).toContain(
      'start: { app: "./karst/app.tsx", serverSetup: "./karst/db.server.ts", nodeServer: true }',
    );
    expect(result.manifest.native?.scaffolding.map((row) => row.path)).toEqual(
      expect.arrayContaining(["karst/app.tsx", "karst/record-routes.ts"]),
    );
    // The table is the revision's lookup: record routes per collection in route order, nested full paths.
    const table = text(result.files.get("karst/record-routes.ts"));
    expect(table).toContain('new Map([["people",["/people/:id","/staff/:id"]]])');
    expect(table).toContain('new Map([["people",["/all-people"]]])');
    const module = ts.transpileModule(table, {
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
    });
    await import(
      `data:text/javascript;base64,${Buffer.from(module.outputText).toString("base64")}`
    );
    const { listHref, recordHref } = await import("../../catalog/src/solid/record-routes");
    expect(recordHref("people", "a b")).toBe("/people/a%20b");
    expect(recordHref("people", "a b", "/staff")).toBe("/staff/a%20b");
    expect(recordHref("tasks", "t1")).toBeUndefined();
    expect(listHref("people")).toBe("/all-people");
    expect(listHref("tasks")).toBeUndefined();

    // Where the generated root cannot load the table first, links would silently be plain text.
    const refusal = {
      ok: false,
      diagnostics: [
        expect.objectContaining({
          code: "KST_EJECT_PROJECT_NOT_EXPORTABLE",
          repair: {
            id: "restore-eject-identity",
            params: { identity: "native-export-cannot-preserve-record-routes" },
          },
        }),
      ],
    };
    expect(
      await eject(loaded([{ path: "src/Main.tsx", kind: "module", text: routed }]), NATIVE),
    ).toMatchObject(refusal);
    for (const entry of ["src/entry-client.tsx", "src/entry-server.tsx"]) {
      expect(
        await eject(
          loaded([
            { path: "src/App.tsx", kind: "module", text: routed },
            { path: entry, kind: "module", text: "export {};\n" },
          ]),
          NATIVE,
        ),
      ).toMatchObject(refusal);
    }

    // Without record routes the root loads only the font, and no table is written.
    const plain = await eject(loaded([{ path: "src/App.tsx", kind: "module", text: APP }]), NATIVE);
    if (!plain.ok) throw new Error(JSON.stringify(plain.diagnostics));
    expect(plain.files.has("karst/record-routes.ts")).toBe(false);
    expect(text(plain.files.get("karst/app.tsx"))).toBe(
      "// The app root: the catalog font first, then the authored root.\n" +
        'import "./fonts/dm-sans.css";\nexport { default } from "../src/App";\n',
    );
    expect(text(plain.files.get("vite.config.ts"))).toContain(
      'start: { app: "./karst/app.tsx", serverSetup: "./karst/db.server.ts", nodeServer: true }',
    );

    // An authored entry renders instead of the plugin's root: no root, and the note asks for the import.
    const entry = await eject(
      loaded([
        { path: "src/App.tsx", kind: "module", text: APP },
        { path: "src/entry-client.tsx", kind: "module", text: "export {};\n" },
      ]),
      NATIVE,
    );
    if (!entry.ok) throw new Error(JSON.stringify(entry.diagnostics));
    expect(entry.files.has("karst/app.tsx")).toBe(false);
    expect(entry.files.has("karst/fonts/dm-sans.css")).toBe(true);
    expect(text(entry.files.get("vite.config.ts"))).toContain(
      'start: { serverSetup: "./karst/db.server.ts", nodeServer: true }',
    );
    expect(text(entry.files.get("README.md"))).toContain(
      "import `karst/fonts/dm-sans.css` from your app entry",
    );
  });

  it("carries the release's DM Sans into karst/fonts/, whose stylesheet names faces the export holds", async () => {
    const result = await eject(loaded(), NATIVE);
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
    const fonts = [...result.files.keys()].filter((path) => path.startsWith("karst/fonts/"));
    expect(fonts.sort()).toEqual(
      [...SANS_FONT_FIXTURE.keys()].map((file) => `karst/fonts/${file}`).sort(),
    );
    for (const [file, bytes] of SANS_FONT_FIXTURE) {
      expect(result.files.get(`karst/fonts/${file}`)).toEqual(bytes);
    }
    const stylesheet = text(result.files.get("karst/fonts/dm-sans.css"));
    const faces = [...stylesheet.matchAll(/url\("([^"]+)"\)/gu)].map(([, url]) =>
      posix.join("karst/fonts", url!),
    );
    expect(faces).toEqual([
      "karst/fonts/dm-sans-latin-ext-wght-normal.woff2",
      "karst/fonts/dm-sans-latin-wght-normal.woff2",
    ]);
    for (const face of faces) expect(result.files.has(face)).toBe(true);
    expect(result.manifest.native?.scaffolding.map((row) => row.path)).toEqual(
      expect.arrayContaining([...fonts, "karst/app.tsx"]),
    );
    expect(text(result.files.get("README.md"))).toContain(
      "the app root `karst/app.tsx` imports `karst/fonts/dm-sans.css`",
    );
  });

  /** File pages under `src/routes`; with `preload`, the record page's route declares one. */
  const filePages = (preload: boolean) => [
    {
      path: "src/app.tsx",
      text: 'import { Router } from "./router";\nexport default function App() { return <Router>{(props) => props.children}</Router>; }\n',
    },
    {
      path: "src/router.ts",
      text: `import { pageRoutes } from "virtual:file-routes";
import { createRouter, intentPreload } from "@solidjs/router";
import { fileRoutes } from "@solidjs/router/fs";
export const Router = createRouter({ routes: fileRoutes(pageRoutes), preloadLinks: intentPreload() });
`,
    },
    {
      path: "src/routes/books/[id].tsx",
      text: `export const route = { info: { record: "books" }${preload ? ", preload: () => undefined" : ""} };\nexport default function Book() { return <p>book</p>; }\n`,
    },
    {
      path: "src/routes/books/index.tsx",
      text: 'export const route = { info: { list: "books" } };\nexport default function Books() { return <ul />; }\n',
    },
    {
      path: "src/routes/index.tsx",
      text: "export default function Home() { return <main>BLANK</main>; }\n",
    },
  ];

  it.each([
    {
      shape: "a createRouter table in app.tsx",
      routing: undefined,
      // Not exported, so no generated module can import it: the Router reads again after a write.
      router: undefined,
      sources: [
        {
          path: "src/app.tsx",
          text: `import { createRouter, defineRoute } from "@solidjs/router";
function Home() { return <main>Home</main>; }
function Books() { return <ul />; }
function Book() { return <p>book</p>; }
const Router = createRouter({ routes: [
  defineRoute({ path: "/", component: Home, preload: () => undefined }),
  defineRoute({ path: "/books", component: Books, info: { list: "books" } }),
  { path: "/books/:id", component: Book, info: { record: "books" } },
] });
export default function App() { return <Router>{(props) => props.children}</Router>; }
`,
        },
      ],
    },
    {
      shape: "a createRouter table in src/router.tsx",
      routing: undefined,
      // Another name, and a preload on a nested route: the setup imports the declaration the
      // Router renders.
      router: { from: "../src/router", name: "AppRouter" },
      sources: [
        {
          path: "src/app.tsx",
          text: 'import { AppRouter } from "./router";\nexport default function App() { return <AppRouter>{(props) => props.children}</AppRouter>; }\n',
        },
        {
          path: "src/books.tsx",
          text: "export function Books() { return <ul />; }\nexport function Book() { return <p>book</p>; }\n",
        },
        {
          path: "src/router.tsx",
          text: `import { createRouter } from "@solidjs/router";
import { Book, Books } from "./books";
function Home() { return <main>Home</main>; }
export const AppRouter = createRouter({ routes: [
  { path: "/", component: Home },
  { path: "/books", children: [
    { path: "/", component: Books, info: { list: "books" } },
    { path: "/:id", component: Book, preload: () => undefined, info: { record: "books" } },
  ] },
] });
`,
        },
      ],
    },
    {
      shape: "file pages",
      routing: { directory: "src/routes", pages: "files" } as const,
      // Exported, but no route declares a preload, so single flight would collect nothing.
      router: undefined,
      sources: filePages(false),
    },
    {
      shape: "file pages with a preload",
      routing: { directory: "src/routes", pages: "files" } as const,
      router: { from: "../src/router", name: "Router" },
      sources: filePages(true),
    },
  ])(
    "exports $shape unchanged; the authored entry renders the Router, the generated table lists its record and list pages, and an exported Router with a preload collects single-flight data",
    async ({ routing, router, sources }) => {
      const files = sources.map((file) => ({ ...file, kind: "module" }));
      const result = await eject(
        loaded(files, [], {
          ...DEFAULT_ADMISSION_CONFIGURATION_V1,
          ...(routing === undefined ? {} : { routing }),
        }),
        NATIVE,
      );
      if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
      for (const file of files) expect(text(result.files.get(file.path))).toBe(file.text);
      expect([...result.files.keys()].filter((path) => path.startsWith("src/")).sort()).toEqual(
        files.map((file) => file.path).sort(),
      );
      const table = text(result.files.get("karst/record-routes.ts"));
      expect(table).toContain('new Map([["books",["/books/:id"]]])');
      expect(table).toContain('new Map([["books",["/books"]]])');
      // The root Karst generates only loads the table and re-exports the authored default `App`,
      // which renders the Router; no generated module imports anything else the project authored.
      expect(text(result.files.get("vite.config.ts"))).toContain('start: { app: "./karst/app.tsx"');
      expect(text(result.files.get("karst/app.tsx"))).toContain(
        'import "./record-routes";\nexport { default } from "../src/app";\n',
      );
      // The server-function setup registers a flight-data collector over an exported Router with a
      // preload before any dispatch, so a write the client marks single-flight answers with the
      // page's preloaded queries. The Router module, and through it every page, loads at the first such write, not
      // with the server: a client-mode page may touch browser globals when it loads. A failed load
      // is not kept, and Solid answers that write without flight data.
      const serverConfig = text(result.files.get("karst/server-config.ts"));
      if (router === undefined) expect(serverConfig).not.toContain("collectFlightData");
      else {
        expect(serverConfig).toContain(
          'import { createFlightDataCollector } from "@solidjs/router/server";\n',
        );
        expect(serverConfig).toContain(
          "let collect: ReturnType<typeof createFlightDataCollector> | undefined;\n",
        );
        expect(serverConfig).toContain(
          "  collectFlightData: async (event, outcome) =>\n" +
            `    (collect ??= createFlightDataCollector((await import("${router.from}")).${router.name}))(event, outcome),\n`,
        );
        expect(
          ts.transpileModule(serverConfig, {
            reportDiagnostics: true,
            fileName: "server-config.ts",
          }).diagnostics,
        ).toEqual([]);
      }
      const generated = [...result.files].filter(([path]) => !path.startsWith("src/"));
      expect(
        generated.flatMap(([path, body]) =>
          [...text(body).matchAll(/from "\.\.\/src\/[^"]*"/gu)].map(
            (match) => `${path}: ${match[0]}`,
          ),
        ),
      ).toEqual(['karst/app.tsx: from "../src/app"']);
    },
  );

  it("exports file pages and HTTP handlers with a whole-module server manifest, eager pages and the request scope", async () => {
    const ROUTER = `import { createRouter } from "@solidjs/router";
import { fileRoutes } from "@solidjs/router/fs";
import { pageRoutes } from "virtual:file-routes";
export const Router = createRouter({ routes: fileRoutes(pageRoutes) });
`;
    const sources = [
      {
        path: "src/App.tsx",
        kind: "module",
        text: 'import { Router } from "./router";\nexport default function App() { return <main><Router /></main>; }\n',
      },
      { path: "src/router.ts", kind: "module", text: ROUTER },
      {
        path: "src/routes/index.tsx",
        kind: "module",
        text: "export default function Home() { return <h1>Home</h1>; }\n",
      },
      {
        path: "src/routes/people.tsx",
        kind: "module",
        text: "export default function People(props: { children?: unknown }) { return <section>{props.children}</section>; }\n",
      },
      {
        path: "src/routes/people/[id].tsx",
        kind: "module",
        text: 'export const route = { info: { record: "people" } };\nexport default function Person() { return <p>person</p>; }\n',
      },
      {
        path: "src/routes/api/items/[id].ts",
        kind: "module",
        text: 'export function GET() { return { ok: true }; }\nexport function POST() { return "posted"; }\n',
      },
      // A mixed page/handler file.
      {
        path: "src/routes/stats.tsx",
        kind: "module",
        text: "let hits = 0;\nexport function GET() { hits += 1; return undefined; }\nexport function HEAD() { return new Response(null); }\nexport default function Stats() { return <p>{hits}</p>; }\n",
      },
      { path: "src/schema.ts", kind: "module", text: SCHEMA },
    ];
    const routing = { directory: "src/routes", pages: "files" } as const;
    // Accepted material lists sources in canonical path order.
    const sorted = [...sources].sort((left, right) => (left.path < right.path ? -1 : 1));
    const assets = [{ path: "public/logo.png", bytes: PNG }];
    const result = await eject(
      loaded(sorted, assets, { ...DEFAULT_ADMISSION_CONFIGURATION_V1, ssr: true, routing }),
      NATIVE,
    );
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
    // Route files and the entry are copied unchanged.
    for (const file of sources) expect(text(result.files.get(file.path))).toBe(file.text);
    // `src/` and `public/` hold exactly the accepted files, byte for byte; the generated modules
    // are all in `karst/`.
    const authoredPaths = [...sources.map((file) => file.path), ...assets.map((a) => a.path)];
    expect(
      [...result.files.keys()].filter((path) => /^(?:src|public)\//u.test(path)).sort(),
    ).toEqual(authoredPaths.sort());
    for (const file of sources) expect(result.files.get(file.path)).toEqual(encoded(file.text));
    for (const asset of assets) expect(result.files.get(asset.path)).toEqual(asset.bytes);
    expect([...result.files.keys()].filter((path) => path.startsWith("karst/")).sort()).toEqual([
      "karst/app.tsx",
      "karst/authored-throws.ts",
      "karst/collections.ts",
      "karst/commit-modes.ts",
      "karst/db-schema.ts",
      "karst/db.server.ts",
      "karst/fonts/OFL.txt",
      "karst/fonts/dm-sans-latin-ext-wght-normal.woff2",
      "karst/fonts/dm-sans-latin-wght-normal.woff2",
      "karst/fonts/dm-sans.css",
      "karst/http-routes.ts",
      "karst/karst-dependencies.ts",
      "karst/lucide-imports.ts",
      "karst/middleware.ts",
      "karst/read-grants.ts",
      "karst/record-routes.ts",
      "karst/server-config.ts",
    ]);
    const vite = text(result.files.get("vite.config.ts"));
    expect(vite).toContain(
      'solid({ start: { app: "./karst/app.tsx", serverSetup: "./karst/db.server.ts", ' +
        'middleware: "./karst/middleware.ts", nodeServer: true }, ssr: true, serverFunctions: { serverSetup: "./karst/server-config.ts" }, ' +
        'extensions: [".tsx"] })',
    );
    expect(vite).toContain(
      "fileRoutes({ codeSplitting: false, routers: { client: pages, ssr: pages } })",
    );
    expect(vite).toContain('new URL("./src/routes", import.meta.url)');
    expect(vite).not.toContain("diagnostics");
    const syntax = ts.transpileModule(vite, {
      reportDiagnostics: true,
      fileName: "vite.config.ts",
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
    });
    expect(syntax.diagnostics).toEqual([]);

    // The server manifest imports only modules with HTTP methods, whole, and never the virtual manifest.
    const routes = text(result.files.get("karst/http-routes.ts"));
    expect(routes).toContain(
      'import * as route0 from "../src/routes/api/items/[id].ts";\nimport * as route1 from "../src/routes/stats.tsx";\n',
    );
    expect(routes).not.toContain("virtual:file-routes");
    expect(routes).not.toContain("people");
    expect(routes).toContain(
      '{ path: "/api/items/:id", page: false, ' +
        '$GET: handler(route0, "src/routes/api/items/[id].ts", "/api/items/:id", "GET"), ' +
        '$POST: handler(route0, "src/routes/api/items/[id].ts", "/api/items/:id", "POST") }',
    );
    // A mixed file is a page too, so a GET that returns undefined falls through to it.
    expect(routes).toContain(
      '{ path: "/stats", page: true, $component: true, ' +
        '$HEAD: handler(route1, "src/routes/stats.tsx", "/stats", "HEAD"), $GET: handler(route1, "src/routes/stats.tsx", "/stats", "GET") }',
    );
    const middleware = text(result.files.get("karst/middleware.ts"));
    expect(middleware).toContain('import routes, { type Handler } from "./http-routes";');
    expect(middleware).toContain("runInRequestScope(");
    expect(middleware).toContain("if (response !== fallThrough) return response;");
    expect(middleware).toContain('code: "KST_UNCAUGHT_THROW"');
    expect(middleware).toContain('reason: "method"');
    for (const path of ["karst/middleware.ts", "karst/http-routes.ts", "karst/server-config.ts"]) {
      expect(
        ts.transpileModule(text(result.files.get(path)), {
          reportDiagnostics: true,
          fileName: path,
        }).diagnostics,
        path,
      ).toEqual([]);
    }

    const manifest = JSON.parse(text(result.files.get("package.json"))) as {
      dependencies: Record<string, string>;
      scripts: Record<string, string>;
    };
    // The pin is the version Karst ports its route conventions from (ENVIRONMENT D38).
    const nfTransform = JSON.parse(
      await readFile(
        fileURLToPath(new URL("../../nf-transform/package.json", import.meta.url)),
        "utf8",
      ),
    ) as { devDependencies: Record<string, string> };
    expect(manifest.dependencies["filesystem-routing"]).toBe(
      nfTransform.devDependencies["filesystem-routing"],
    );
    expect(manifest.scripts.preview).toBe("node dist/server/node.js");
    expect(
      (
        JSON.parse(text(result.files.get("tsconfig.json"))) as {
          compilerOptions: { types: string[] };
        }
      ).compilerOptions.types,
    ).toEqual(["vite/client", "@solidjs/vite-plugin/boundary-modules", "filesystem-routing/types"]);
    // Record routes of file pages fill the same generated table, loaded before the authored root.
    expect(text(result.files.get("karst/record-routes.ts"))).toContain(
      'new Map([["people",["/people/:id"]]])',
    );
    expect(text(result.files.get("README.md"))).toContain(
      "`karst/middleware.ts` serves their HTTP method exports",
    );
    expect(result.manifest.native?.scaffolding.map((row) => row.path)).toEqual(
      expect.arrayContaining([
        "karst/middleware.ts",
        "karst/server-config.ts",
        "karst/http-routes.ts",
      ]),
    );

    // HTTP files under explicit pages: the middleware without the page plugin; no HTTP files: neither.
    const explicit = await eject(
      loaded([{ path: "src/App.tsx", kind: "module", text: APP }, sources[5]!], [], {
        ...DEFAULT_ADMISSION_CONFIGURATION_V1,
        routing: { directory: "src/routes", pages: "explicit" },
      }),
      NATIVE,
    );
    if (!explicit.ok) throw new Error(JSON.stringify(explicit.diagnostics));
    expect(text(explicit.files.get("vite.config.ts"))).toContain(
      'middleware: "./karst/middleware.ts", nodeServer: true }, ssr: false',
    );
    expect(text(explicit.files.get("vite.config.ts"))).not.toContain("fileRoutes");
    const pagesOnly = await eject(
      loaded(
        sorted.filter((file) => file !== sources[5] && file !== sources[6]),
        [],
        { ...DEFAULT_ADMISSION_CONFIGURATION_V1, routing },
      ),
      NATIVE,
    );
    if (!pagesOnly.ok) throw new Error(JSON.stringify(pagesOnly.diagnostics));
    expect(pagesOnly.files.has("karst/middleware.ts")).toBe(false);
    expect(text(pagesOnly.files.get("vite.config.ts"))).not.toContain("middleware: ");
    expect(text(pagesOnly.files.get("vite.config.ts"))).toContain("fileRoutes(");
  });

  it("serves HTTP method exports through the pinned plugin's middleware shape, (event, next)", async () => {
    const handler = {
      path: "src/routes/api/items/[id].ts",
      kind: "module",
      text: "export function GET(event: { params: { id: string } }) { return { id: event.params.id }; }\n",
    };
    const result = await eject(
      loaded([{ path: "src/App.tsx", kind: "module", text: APP }, handler], [], {
        ...DEFAULT_ADMISSION_CONFIGURATION_V1,
        routing: { directory: "src/routes", pages: "explicit" },
      }),
      NATIVE,
    );
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
    const root = await temporary("karst-eject-middleware-");
    for (const path of ["karst/middleware.ts", "karst/http-routes.ts", handler.path]) {
      await mkdir(join(root, path, ".."), { recursive: true });
      await writeFile(join(root, path), text(result.files.get(path)));
    }
    // The pinned route dispatch, and a request scope that runs the handler and settles its response.
    await mkdir(join(root, "node_modules/karst"), { recursive: true });
    await writeFile(
      join(root, "node_modules/karst/package.json"),
      JSON.stringify({
        name: "karst",
        type: "module",
        exports: { "./db/postgres": "./standalone.js" },
      }),
    );
    await writeFile(
      join(root, "node_modules/karst/standalone.js"),
      "export const commitModeOf = (handler) => handler.name === 'GET' ? 'autocommit' : undefined;\n" +
        "export const runInRequestScope = async (owner, run, settle, commit) => {\n" +
        "  globalThis.__exportCommit = commit;\n" +
        "  return settle(await run());\n" +
        "};\n",
    );
    await symlink(
      fileURLToPath(new URL("../../nf-transform/node_modules/filesystem-routing", import.meta.url)),
      join(root, "node_modules/filesystem-routing"),
    );
    type Middleware = (
      event: { request: Request },
      next: () => Promise<Response>,
    ) => Promise<Response>;
    const {
      default: [middleware],
    } = (await import(pathToFileURL(join(root, "karst/middleware.ts")).href)) as {
      default: [Middleware];
    };
    const page = () => Promise.resolve(new Response("page"));
    const event = { request: new Request("http://localhost/api/items/7") };
    // The dispatch reads the event from the request-event scope the plugin's chain runs in.
    const scope = Symbol.for("solid.RequestContext");
    const realm = globalThis as unknown as Record<symbol, unknown>;
    realm[scope] = { getStore: () => event };
    try {
      expect(await (await middleware(event, page)).json()).toEqual({ id: "7" });
      // The handler's own directive reaches its request scope.
      expect((globalThis as Record<string, unknown>).__exportCommit).toBe("autocommit");
      const document = {
        request: new Request("http://localhost/", { headers: { accept: "text/html" } }),
      };
      expect(await (await middleware(document, page)).text()).toBe("page");
    } finally {
      delete realm[scope];
    }
  });

  it("adds standalone Solid 2 scaffolding listed in the manifest and nothing Karst-specific", async () => {
    const result = await eject(loaded(), NATIVE);
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
    const files = result.files;
    expect(text(files.get("src/App.tsx"))).toBe(APP);
    expect(files.get("public/logo.png")).toEqual(PNG);
    expect(text(files.get(PORTABLE_EJECT_STYLESHEET_PATH))).toBe("/* accepted */\n");

    const manifest = JSON.parse(text(files.get("package.json"))) as Record<string, unknown>;
    expect(manifest).toMatchObject({
      name: "portable-app",
      private: true,
      type: "module",
      scripts: { dev: "vite", build: "vite build" },
      dependencies: {
        karst: RUNTIME_KARST,
        "solid-js": expect.any(String),
        "@solidjs/web": expect.any(String),
        pg: "8.22.0",
      },
      devDependencies: {
        vite: expect.any(String),
        "@solidjs/vite-plugin": expect.any(String),
        "@tailwindcss/vite": expect.any(String),
        "drizzle-kit": "1.0.0-rc.5",
        "@types/pg": "8.20.0",
        typescript: "7.1.0-dev.20261011.1",
      },
    });
    // The created project declares no TypeScript; the export adds its own.
    expect(JSON.parse(text(PNPM_DEPENDENCIES[0]!.bytes)).devDependencies).not.toHaveProperty(
      "typescript",
    );
    expect(manifest).not.toHaveProperty("overrides");
    expect(Object.keys(manifest.scripts as object)).toEqual([
      "dev",
      "build",
      "preview",
      "db:schema",
      "db:generate",
      "db:migrate",
    ]);
    expect(manifest.scripts).toMatchObject({
      "db:schema": "node karst/db-schema.ts",
      "db:generate": "node karst/db-schema.ts && drizzle-kit generate",
      "db:migrate": "drizzle-kit migrate",
    });
    expect(manifest).not.toHaveProperty("karst");
    const vite = text(files.get("vite.config.ts"));
    // Server functions stay on the server and run in the request scope; the
    // project renders in client mode, as it does in Karst, and `preview` runs the built server.
    expect(vite).toContain(
      'solid({ start: { app: "./karst/app.tsx", serverSetup: "./karst/db.server.ts", nodeServer: true }, ssr: false, ' +
        'serverFunctions: { serverSetup: "./karst/server-config.ts" } })',
    );
    // Vite exposes only `PUBLIC_` names to the client.
    expect(vite).toContain('envPrefix: "PUBLIC_"');
    // Dev pre-bundles karst; the resolver finds what the bundle leaves out where karst is installed.
    expect(vite).toContain('  optimizeDeps: { include: ["karst/db"] },\n');
    expect(vite).toContain(
      "plugins: [lucideImports(), karstDependencies(), databaseBeforeFunctions(), ",
    );
    // `diagnostics: true` would require `@solidjs/diagnostics`, which the export does not install.
    expect(vite).not.toContain("diagnostics");
    expect(vite).not.toContain("fileRoutes");
    expect(manifest.scripts).toMatchObject({ preview: "node dist/server/node.js" });
    expect(text(files.get("karst/server-config.ts"))).toContain(
      'import { serverErrorAnswer, wrapServerFunctionInvocation } from "karst/db/postgres";\n\n' +
        "configureServerFunctionsServer({ wrapInvocation: wrapServerFunctionInvocation });\n" +
        "configureServerErrors({ onError: serverErrorAnswer });\n",
    );
    expect(vite).toContain("tailwindcss()");
    // The server bundles `karst`, so the catalog's Lucide imports
    // resolve to their Solid source: Node's own resolution loads Lucide's browser build, whose
    // top-level `template()` throws on the server.
    expect(vite).toContain('  ssr: { noExternal: ["karst"] },\n');
    expect(vite).toContain("find: /^karst\\/db\\/schema$/");
    expect(vite).toContain(`new URL("./${NATIVE_SCHEMA_MODULE_PATH}", import.meta.url)`);
    const tsconfig = JSON.parse(text(files.get("tsconfig.json"))) as {
      compilerOptions: Record<string, unknown>;
    };
    expect(tsconfig.compilerOptions.paths).toEqual({ "karst/db/schema": ["./db/schema.ts"] });
    const { paths: _paths, types, ...starterOptions } = tsconfig.compilerOptions;
    const { types: starterTypes, ...starter } = (
      JSON.parse(STARTER_TSCONFIG_JSON) as { compilerOptions: { types: string[] } }
    ).compilerOptions;
    expect(starterOptions).toEqual(starter);
    expect(types).toEqual([...starterTypes, "@solidjs/vite-plugin/boundary-modules"]);
    expect(text(files.get("pnpm-workspace.yaml"))).toBe(
      packageManagerPolicy("pnpm", undefined, ALLOW_BUILDS, [], RUNTIME_PATCHES).find(
        (file) => file.path === "pnpm-workspace.yaml",
      )?.content,
    );
    // Only Kobalte stays patched; Solid, its web runtime and the router run stock.
    const workspace = text(files.get("pnpm-workspace.yaml"));
    expect(workspace).toContain(
      `patchedDependencies:\n  '@kobalte/core@${RUNTIME_PATCHES[0]!.version}':`,
    );
    for (const patch of RUNTIME_PATCHES) expect(text(files.get(patch.path))).toBe(patch.content);
    for (const patch of HOST_ONLY_PATCHES) {
      expect(files.has(patch.path), patch.path).toBe(false);
      expect(workspace).not.toContain(`${patch.name}@`);
    }
    const readme = text(files.get("README.md"));
    expect(readme).toContain("standalone Solid 2 app exported from Karst");
    expect(readme).toContain("`pnpm install --frozen-lockfile`");
    expect(readme).toContain("`pnpm dev`");
    expect(readme).toContain("`karst/auth`, `karst/storage`");
    expect(readme).toContain("The project `.env` is not exported.");
    expect(readme).toContain("`import.meta.env.PUBLIC_NAME`");
    expect(readme).toContain("existing rows and uploaded files are not copied");
    expect(readme).toContain("docker run --name exported-app-db ");
    expect(readme).toContain(
      "If the `exported-app-db` container already exists, `docker start exported-app-db` runs it again; to start " +
        "empty, run `docker rm -f exported-app-db` first.",
    );
    expect(readme).toContain("`pnpm db:migrate`");
    expect(readme).toContain("DATABASE_URL");
    expect(readme).toContain(`\`karst/db/schema\` resolves to \`${NATIVE_SCHEMA_MODULE_PATH}\``);
    // `src/` is the schema; the generated files say so and the note does not send you to them.
    expect(readme).toContain("The `collection()` declarations in your source are the schema.");
    expect(readme).toContain("`pnpm db:generate` followed by `pnpm db:migrate`");
    expect(readme).toContain("add a line for it there");
    expect(readme).not.toContain("Edit `db/schema.ts`");
    expect(text(files.get("karst-env.d.ts")).split("\n")[0]).toBe(
      "/** Generated from the collection declarations in src/ by db:schema. Commit this file; do not edit it. */",
    );
    expect(text(files.get(NATIVE_SCHEMA_MODULE_PATH))).toContain('as "work-items"');
    expect(text(files.get("karst/db.server.ts"))).toContain("await connect(schema)");
    expect(text(files.get("drizzle/20000101000000_initial/migration.sql"))).toContain(
      "CREATE TABLE",
    );
    expect(text(files.get("karst-env.d.ts"))).toContain("interface KarstCollectionRegistry");

    // The accepted lockfile is kept; the manager records the server packages when the tree is written.
    expect(text(files.get("pnpm-lock.yaml"))).toBe(PNPM_LOCK);
    // The tree carries the release's runtime archive its package.json names.
    expect(files.get(EJECT_RUNTIME_ARCHIVE_PATH)).toEqual(RUNTIME_ARCHIVE);
    for (const path of files.keys()) {
      expect(path).not.toMatch(/(?:^|\/)(?:package-lock\.json|karst\.config\.json)$/u);
      expect(path.split("/")[0]).not.toBe(".pi");
    }
    const decoded = decodePortableEjectManifestV2(text(files.get(PORTABLE_EJECT_MANIFEST_PATH)));
    expect(decoded.native?.scaffolding.map((row) => row.path)).toEqual([...SCAFFOLDING].sort());
    expect(portableEjectOwnedPathsV2(decoded)).toEqual([...files.keys()].sort());
  });

  it("writes the native tree, re-admits it byte-exactly, and refuses an existing target", async () => {
    const result = await eject(loaded(), NATIVE);
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
    const target = join(await temporary("karst-native-eject-"), "out");
    expect(await writeEjectV5(result.files, target)).toEqual({ ok: true });
    const admitted = await admitEjectV5(target);
    if (!admitted.ok) throw new Error(JSON.stringify(admitted.diagnostics));
    expect(admitted.source.files.map((file) => file.path)).toEqual([
      "src/App.tsx",
      "src/app.css",
      "src/schema.ts",
    ]);
    expect(existsSync(join(target, "karst.config.json"))).toBe(false);

    const refused = await writeEjectV5(result.files, target);
    expect(refused).toEqual({
      ok: false,
      diagnostics: [expect.objectContaining({ code: "KST_EJECT_TARGET_EXISTS" })],
    });
    expect(await readFile(join(target, "src/App.tsx"), "utf8")).toBe(APP);

    // A scaffolding file is covered by the manifest roster and digest like accepted material.
    await writeFile(join(target, "package.json"), "{}\n");
    expect((await admitEjectV5(target)).ok).toBe(false);
    const extra = new Map(result.files);
    extra.set("package-lock.json", "{}\n");
    expect(await writeEjectV5(extra, join(await temporary("karst-native-extra-"), "out"))).toEqual({
      ok: false,
      diagnostics: [expect.objectContaining({ code: "KST_EJECT_INTEGRITY_FAILED" })],
    });
  });

  it("exports interpreted client and server modules as their source, directives kept, with the ESM scaffold", async () => {
    // The split: interpreted client, ESM server.
    const defaults: AdmissionConfigurationV1 = {
      ...DEFAULT_ADMISSION_CONFIGURATION_V1,
      defaultExecutor: { client: "interpreter", server: "esm" },
    };
    const app = `import { createSignal } from "solid-js";
import { listUsers } from "./users";

export default function App() {
  const [count, setCount] = createSignal(0);
  return <main><button onClick={() => { setCount(count() + 1); void listUsers(); }}>{count()}</button></main>;
}
`;
    const users = `"use server";
"use interpreter";
"use strict-profile";
import { find } from "karst/db";

export async function listUsers() {
  return find({ collection: "users" });
}
`;
    const sources = [
      { path: "src/App.tsx", kind: "module", text: app },
      { path: "src/schema.ts", kind: "module", text: SCHEMA },
      { path: "src/users.ts", kind: "module", text: users },
    ];
    const interpreted = await eject(loaded(sources, [], defaults), NATIVE);
    if (!interpreted.ok) throw new Error(JSON.stringify(interpreted.diagnostics));
    expect(interpreted.manifest.executionContract.modules).toEqual([
      {
        modulePath: "src/App.tsx",
        client: "interpreter",
        server: "esm",
        interpreterProfile: "relaxed",
      },
      {
        modulePath: "src/schema.ts",
        client: "interpreter",
        server: "esm",
        interpreterProfile: "relaxed",
      },
      {
        modulePath: "src/users.ts",
        client: "interpreter",
        server: "interpreter",
        interpreterProfile: "strict",
      },
    ]);
    for (const file of sources) expect(text(interpreted.files.get(file.path))).toBe(file.text);
    // The same paths under ESM defaults and without directives get the same scaffolding.
    const esm = await eject(
      loaded(
        sources.map((file) => ({
          ...file,
          text: file.text.replace('"use interpreter";\n"use strict-profile";\n', ""),
        })),
        [],
      ),
      NATIVE,
    );
    if (!esm.ok) throw new Error(JSON.stringify(esm.diagnostics));
    expect(
      esm.manifest.executionContract.modules.every(
        (row) => row.client === "esm" && row.server === "esm",
      ),
    ).toBe(true);
    expect(interpreted.manifest.native).toEqual(esm.manifest.native);
    for (const row of esm.manifest.native!.scaffolding) {
      expect(interpreted.files.get(row.path), row.path).toEqual(esm.files.get(row.path));
    }

    const target = join(await temporary("karst-interpreted-eject-"), "out");
    expect(await writeEjectV5(interpreted.files, target)).toEqual({ ok: true });
    const admitted = await admitEjectV5(target);
    if (!admitted.ok) throw new Error(JSON.stringify(admitted.diagnostics));
    expect(admitted.manifest.executionContract).toEqual(interpreted.manifest.executionContract);
    expect(admitted.source.files.map((file) => [file.path, text(file.bytes)])).toEqual(
      sources.map((file) => [file.path, file.text]),
    );
  });

  it("exports a module's assembly marker with its file, alone, above code and in an imported module", async () => {
    const store = new Map<string, CatalogRecordV1>();
    const record = (key: string) => {
      const fields = {
        id: `a:${key}`,
        blueprint: { name: "CRUD", version: id("v:", "a") },
        params: { collection: "issues" },
        parts: { main: { state: "present" as const, instance: `i:${key}` } },
        borrowed: {},
      };
      const value = { ...fields, seal: assemblyRecordSealV1(fields) } as CatalogRecordV1;
      const digest = catalogRecordDigestV1(value);
      store.set(digest, value);
      return `/** ${assemblyMarkerBodyV1(value.id, digest)} */\n`;
    };
    const sources = [
      {
        path: "src/App.tsx",
        kind: "module",
        text: `import { Issues } from "./Issues";\n${record("app")}export default function App() { return <main><Issues /></main>; }\n`,
      },
      // Nothing imports the record-only module: export lists accepted files, not the import graph.
      { path: "src/Issues.assembly.ts", kind: "module", text: record("alone") },
      {
        path: "src/Issues.tsx",
        kind: "module",
        text: `${record("imported")}"use interpreter";\nexport function Issues() { return <p>issues</p>; }\n`,
      },
    ];
    for (const native of [undefined, NATIVE]) {
      const result = await ejectAcceptedProjectV2({
        loaded: loaded(sources, [], undefined, undefined, (digest) => store.get(digest)),
        name: "Portable App",
        stylesheet: await stylesheet(),
        release: RELEASE,
        ...(native === undefined ? {} : { native }),
        readCatalogRecords: (digests) =>
          new Map(digests.flatMap((digest) => [[digest, store.get(digest)!] as const])),
      });
      if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
      for (const file of sources) expect(text(result.files.get(file.path))).toBe(file.text);
      // The portable tree carries the records its markers name; a runtime-URL export none.
      if (native === undefined)
        expect(text(result.files.get("karst.records.json"))).toBe(
          joinCatalogRecordsFileV1([...store.keys()].sort().map((digest) => store.get(digest)!)),
        );
      else expect(result.files.has("karst.records.json")).toBe(false);
      // The record above a directive prologue does not hide the module's execution selection.
      expect(
        result.manifest.executionContract.modules.map((row) => [
          row.modulePath,
          row.client,
          row.server,
        ]),
      ).toEqual([
        ["src/App.tsx", "esm", "esm"],
        ["src/Issues.assembly.ts", "esm", "esm"],
        ["src/Issues.tsx", "interpreter", "interpreter"],
      ]);
      const target = join(await temporary("karst-assembly-eject-"), "out");
      expect(await writeEjectV5(result.files, target)).toEqual({ ok: true });
      const admitted = await admitEjectV5(target);
      if (!admitted.ok) throw new Error(JSON.stringify(admitted.diagnostics));
      expect(admitted.source.files.map((file) => [file.path, text(file.bytes)])).toEqual(
        sources.map((file) => [file.path, file.text]),
      );
    }
  });

  it("leaves the plain eject output unchanged", async () => {
    const plain = await eject(loaded());
    const native = await eject(loaded(), NATIVE);
    if (!plain.ok || !native.ok) throw new Error("eject refused");
    expect([...plain.files.keys()].sort()).toEqual(
      [
        PORTABLE_EJECT_STYLESHEET_PATH,
        ".npmrc",
        "eject.json",
        "package.json",
        ...RELEASE_PATCHES.map((patch) => patch.path),
        "pnpm-lock.yaml",
        "pnpm-workspace.yaml",
        "public/logo.png",
        "src/App.tsx",
        "src/app.css",
        "src/schema.ts",
      ].sort(),
    );
    const { dependencies, policy, ...manifest } = JSON.parse(
      text(plain.files.get(PORTABLE_EJECT_MANIFEST_PATH)),
    ) as Record<string, unknown>;
    expect(Object.keys(manifest).sort()).toEqual([
      "accepted",
      "assets",
      "authored",
      "executionContract",
      "kind",
      "name",
      "projectAssetManifestId",
      "revision",
      "sourceManifestId",
      "stylesheet",
    ]);
    expect((dependencies as { path: string }[]).map((row) => row.path)).toEqual([
      "package.json",
      "pnpm-lock.yaml",
    ]);
    expect((policy as { path: string }[]).map((row) => row.path)).toEqual(
      [".npmrc", ...RELEASE_PATCHES.map((patch) => patch.path), "pnpm-workspace.yaml"].sort(),
    );
    // The native tree lists the same files as scaffolding, with package.json rewritten.
    const { native: nativeRows, ...rest } = JSON.parse(
      text(native.files.get(PORTABLE_EJECT_MANIFEST_PATH)),
    ) as Record<string, unknown>;
    expect(nativeRows).toBeDefined();
    expect(rest).toEqual(manifest);
    // The native tree drops the host-only patches, so its pnpm workspace names Kobalte's alone.
    const dropped = new Set(HOST_ONLY_PATCHES.map((patch) => patch.path));
    for (const [path, body] of plain.files) {
      if (dropped.has(path)) expect(native.files.has(path), path).toBe(false);
      else if (
        path !== PORTABLE_EJECT_MANIFEST_PATH &&
        path !== "package.json" &&
        path !== "pnpm-workspace.yaml"
      )
        expect(native.files.get(path)).toEqual(body);
    }
    expect(plain.files.get("package.json")).toEqual(PNPM_DEPENDENCIES[0]!.bytes);
  });

  it("keeps an existing README and writes the note beside it", async () => {
    const readme = new TextEncoder().encode("# Mine\n");
    const result = await eject(loaded(undefined, [{ path: "README.md", bytes: readme }]), NATIVE);
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
    expect(result.files.get("README.md")).toEqual(readme);
    expect(text(result.files.get("KARST-EXPORT.md"))).toContain(
      "standalone Solid 2 app exported from Karst",
    );
  });

  it("refuses Pi files and scaffolding collisions coded; an invalid policy is a caller bug", async () => {
    const pi = await eject(
      loaded([
        { path: "src/App.tsx", kind: "module", text: APP },
        { path: ".pi/extension.ts", kind: "module", text: "export {};\n" },
      ]),
      NATIVE,
    );
    expect(pi).toEqual({
      ok: false,
      diagnostics: [
        expect.objectContaining({
          code: "KST_EJECT_PATH_UNSAFE",
          repair: { id: "fix-eject-path", params: { path: ".pi/extension.ts" } },
        }),
      ],
    });
    const collision = await eject(
      loaded([
        { path: "src/App.tsx", kind: "module", text: APP },
        {
          path: "vite.config.ts",
          kind: "module",
          text: "export default function Config() { return null; }\n",
        },
      ]),
      NATIVE,
    );
    expect(collision).toEqual({
      ok: false,
      diagnostics: [expect.objectContaining({ code: "KST_EJECT_PATH_COLLISION" })],
    });
    // Authored files named like generated modules do not collide: the generated ones are in `karst/`.
    const sameNames = await eject(
      loaded([
        { path: "src/App.tsx", kind: "module", text: APP },
        { path: "src/db.server.ts", kind: "module", text: "export {};\n" },
        { path: "src/middleware.ts", kind: "module", text: "export {};\n" },
        { path: "src/server-config.ts", kind: "module", text: "export {};\n" },
      ]),
      NATIVE,
    );
    if (!sameNames.ok) throw new Error(JSON.stringify(sameNames.diagnostics));
    expect(text(sameNames.files.get("src/db.server.ts"))).toBe("export {};\n");
    expect(text(sameNames.files.get("karst/db.server.ts"))).toContain("await connect(schema)");
    // A source file at a generated path, in any letter case, is refused rather than overwritten.
    const authoredGenerated = await eject(
      loaded([
        { path: "src/App.tsx", kind: "module", text: APP },
        { path: "Karst/Server-Config.ts", kind: "module", text: "export {};\n" },
      ]),
      NATIVE,
    );
    expect(authoredGenerated).toEqual({
      ok: false,
      diagnostics: [expect.objectContaining({ code: "KST_EJECT_PATH_COLLISION" })],
    });
    for (const path of ["Karst/Collections.ts", "KARST/db-schema.ts"]) {
      expect(
        await eject(
          loaded([
            { path: "src/App.tsx", kind: "module", text: APP },
            { path, kind: "module", text: "export {};\n" },
          ]),
          NATIVE,
        ),
      ).toEqual({
        ok: false,
        diagnostics: [expect.objectContaining({ code: "KST_EJECT_PATH_COLLISION" })],
      });
    }
    await expect(
      eject(loaded(), NATIVE, { ...RELEASE, allowBuilds: ["Not A Package"] }),
    ).rejects.toThrow(TypeError);
  });

  it("starts from the accepted package.json, keeps the npm lockfile and vendor folder, and regenerates npm policy", async () => {
    const result = await eject(loaded(undefined, undefined, undefined, NPM_DEPENDENCIES), NATIVE);
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
    const accepted = JSON.parse(text(NPM_DEPENDENCIES[2]!.bytes)) as Record<
      string,
      Record<string, unknown>
    >;
    const manifest = JSON.parse(text(result.files.get("package.json"))) as Record<
      string,
      Record<string, unknown>
    >;
    expect(manifest).not.toHaveProperty("karst");
    expect(manifest.name).toBe("portable-app");
    // npm keeps its overrides, script policy and patch applier from the accepted manifest. The
    // export's prerelease TypeScript adds `valibot`'s override, else npm refuses with ERESOLVE.
    expect(manifest.overrides).toEqual({
      ...accepted.overrides,
      valibot: { typescript: "$typescript" },
    });
    expect(manifest.allowScripts).toEqual(accepted.allowScripts);
    expect(manifest.engines).toEqual(accepted.engines);
    expect(manifest.scripts).toEqual({
      dev: "vite",
      build: "vite build",
      preview: "node dist/server/node.js",
      "db:schema": "node karst/db-schema.ts",
      "db:generate": "node karst/db-schema.ts && drizzle-kit generate",
      "db:migrate": "drizzle-kit migrate",
      postinstall: "node patches/apply.mjs",
    });
    expect(manifest.dependencies).toEqual({
      ...accepted.dependencies,
      karst: RUNTIME_KARST,
      pg: "8.22.0",
    });
    expect(manifest.devDependencies).toEqual({
      ...accepted.devDependencies,
      "drizzle-kit": "1.0.0-rc.5",
      "@types/pg": "8.20.0",
      typescript: "7.1.0-dev.20261011.1",
    });
    expect(result.files.get("package-lock.json")).toEqual(NPM_DEPENDENCIES[1]!.bytes);
    expect(result.files.get(".karst/vendor/lock.json")).toEqual(NPM_DEPENDENCIES[0]!.bytes);
    for (const file of packageManagerPolicy("npm", undefined, ALLOW_BUILDS, [], RUNTIME_PATCHES)) {
      expect(text(result.files.get(file.path)), file.path).toBe(file.content);
    }
    // npm's applier carries Kobalte's patch alone.
    const applier = text(result.files.get("patches/apply.mjs"));
    expect(applier).toContain(RUNTIME_PATCHES[0]!.path);
    for (const patch of HOST_ONLY_PATCHES) expect(applier).not.toContain(patch.path);
    expect(result.files.has("pnpm-workspace.yaml")).toBe(false);
    expect(result.files.has("pnpm-lock.yaml")).toBe(false);
    const readme = text(result.files.get("README.md"));
    expect(readme).toContain("Install with `npm ci`");
    expect(readme).toContain("`npm run db:migrate` before `npm run dev`");
    expect(readme).toContain("Migrations run only through `npm run db:migrate`");
    expect(readme).not.toContain("pnpm");

    // A version the project already declares stays.
    const declared = JSON.parse(text(NPM_DEPENDENCIES[2]!.bytes)) as Record<
      string,
      Record<string, string>
    >;
    declared.dependencies!.pg = "8.20.0";
    const own = await eject(
      loaded(undefined, undefined, undefined, [
        NPM_DEPENDENCIES[0]!,
        NPM_DEPENDENCIES[1]!,
        { path: "package.json", bytes: encoded(JSON.stringify(declared)) },
      ]),
      NATIVE,
    );
    if (!own.ok) throw new Error(JSON.stringify(own.diagnostics));
    expect(
      (JSON.parse(text(own.files.get("package.json"))) as { dependencies: Record<string, string> })
        .dependencies.pg,
    ).toBe("8.20.0");
  });

  it("exports a request without karstConfig on the embedded runtime archive, its lockfile recorded by the manager", async () => {
    const root = await temporary("karst-native-local-");
    // Helm's Export leaves the project's configuration out (it asks no `karstConfig`), and the
    // runtime form never reads the project's release archive: the project has none here.
    await writeFile(join(root, "karst.config.json"), "{}\n");
    const local = loaded(undefined, undefined, undefined, [
      PNPM_DEPENDENCIES[0]!,
      { path: "pnpm-lock.yaml", bytes: encoded(localKarstLock(Uint8Array.of(1, 2, 3))) },
    ]);
    const recorded = `${PNPM_LOCK}# recorded\n`;
    const runs: { cwd: string; archive: Uint8Array | null }[] = [];
    const runner: ProcessRunner = {
      run: async (_command, _args, cwd) => {
        runs.push({
          cwd,
          archive: existsSync(join(cwd, EJECT_RUNTIME_ARCHIVE_PATH))
            ? new Uint8Array(await readFile(join(cwd, EJECT_RUNTIME_ARCHIVE_PATH)))
            : null,
        });
        await writeFile(join(cwd, "pnpm-lock.yaml"), recorded);
        return { exitCode: 0 };
      },
    };
    const exporter = createProjectExporter(async () => RELEASE, runner);
    const exported = await exporter({
      history: reader(local),
      request: { name: "app" },
      projectRoot: root,
    });
    if (exported.outcome !== "exported") throw new Error(JSON.stringify(exported));
    const files = new Map(exported.files.map((file) => [file.path, file.bytes]));
    expect(JSON.parse(text(files.get("package.json"))).dependencies.karst).toBe(RUNTIME_KARST);
    expect(files.get(EJECT_RUNTIME_ARCHIVE_PATH)).toEqual(RUNTIME_ARCHIVE);
    expect(files.has(".karst-release/karst.tgz")).toBe(false);
    expect(files.has("karst.config.json")).toBe(false);
    // The manager ran once in a staged tree that held the runtime archive; its lockfile is the export's.
    expect(runs).toHaveLength(1);
    expect(runs[0]!.archive).toEqual(RUNTIME_ARCHIVE);
    expect(existsSync(runs[0]!.cwd)).toBe(false);
    expect(text(files.get("pnpm-lock.yaml"))).toBe(recorded);
    // `eject.json` names the recorded lockfile's and the archive's bytes.
    const admitted = await admitEjectFilesV5(files);
    if (!admitted.ok) throw new Error(JSON.stringify(admitted.diagnostics));
    expect(admitted.manifest.native!.scaffolding.map((entry) => entry.path)).toEqual(
      expect.arrayContaining([EJECT_RUNTIME_ARCHIVE_PATH, "pnpm-lock.yaml"]),
    );
    const readme = text(files.get("README.md"));
    expect(readme).not.toContain("karst start");
    expect(readme).toContain(
      "Install with `pnpm install --frozen-lockfile`; installing takes `karst` from the runtime archive " +
        "`.karst-release/karst-runtime.tgz` in this tree",
    );
    // A manager that fails is the export's coded refusal, with no tree.
    const failing = createProjectExporter(async () => RELEASE, recordingRunner(1));
    expect(
      await failing({ history: reader(local), request: { name: "app" }, projectRoot: root }),
    ).toMatchObject({ outcome: "refused", diagnostics: [{ code: "KST_EJECT_INTEGRITY_FAILED" }] });
  });

  it("resolves the browser runtime's package-lock.json in process, refusing a pnpm project and a resolver refusal coded", async () => {
    const root = await temporary("karst-native-resolver-");
    const runner = recordingRunner();
    const exporter = createProjectExporter(async () => RELEASE, runner);
    const inputs: Parameters<ProjectExportLockfileV1>[0][] = [];
    const resolved = encoded('{\n  "lockfileVersion": 3,\n  "packages": { "": {} }\n}\n');
    const npm = reader(loaded(undefined, undefined, undefined, NPM_DEPENDENCIES));
    const exported = await exporter({
      history: npm,
      request: { name: "app" },
      projectRoot: root,
      lockfile: async (input) => {
        inputs.push(input);
        return resolved;
      },
    });
    if (exported.outcome !== "exported") throw new Error(JSON.stringify(exported));
    const files = new Map(exported.files.map((file) => [file.path, file.bytes]));
    // No manager runs; the resolver sees the export's package.json, the accepted lock and the archive.
    expect(runner.runs).toEqual([]);
    expect(inputs).toHaveLength(1);
    expect(inputs[0]!.manifest).toEqual(files.get("package.json"));
    expect(JSON.parse(text(inputs[0]!.manifest)).dependencies.karst).toBe(RUNTIME_KARST);
    expect(inputs[0]!.lockfile).toEqual(NPM_DEPENDENCIES[1]!.bytes);
    expect([...inputs[0]!.archives]).toEqual([[EJECT_RUNTIME_ARCHIVE_PATH, RUNTIME_ARCHIVE]]);
    expect(files.get("package-lock.json")).toEqual(resolved);
    expect(text(files.get("README.md"))).toContain("Install with `npm ci`;");
    // `eject.json` names the resolved lockfile's bytes.
    const admitted = await admitEjectFilesV5(files);
    if (!admitted.ok) throw new Error(JSON.stringify(admitted.diagnostics));

    // A pnpm project has no resolver here: refused before it runs.
    expect(
      await exporter({
        history: reader(),
        request: { name: "app" },
        projectRoot: root,
        lockfile: async () => {
          throw new Error("the resolver must not run for a pnpm project");
        },
      }),
    ).toMatchObject({
      outcome: "refused",
      diagnostics: [
        {
          code: "KST_EJECT_PROJECT_NOT_EXPORTABLE",
          message: "the browser runtime exports npm projects only; this project has pnpm-lock.yaml",
        },
      ],
    });
    // The compatible form needs a manager: the resolver keeps a matching `file:` karst row unread.
    expect(
      await exporter({
        history: npm,
        request: { name: "app", karstConfig: true },
        projectRoot: root,
        lockfile: async () => {
          throw new Error("the resolver must not run for a --karst-compatible export");
        },
      }),
    ).toMatchObject({
      outcome: "refused",
      diagnostics: [
        {
          code: "KST_EJECT_PROJECT_NOT_EXPORTABLE",
          message:
            "the browser runtime exports no --karst-compatible tree; it runs no package manager",
        },
      ],
    });
    // The resolver's refusal (here, no network) is the export's, with its repair.
    const offline = registryUnavailable("pg", "https://registry.npmjs.org/pg", "network", null);
    expect(
      await exporter({
        history: npm,
        request: { name: "app" },
        projectRoot: root,
        lockfile: async () => {
          throw new DependencyRefusal(offline);
        },
      }),
    ).toEqual({
      outcome: "refused",
      diagnostics: [
        {
          code: "KST_REGISTRY_UNAVAILABLE",
          message: new DependencyRefusal(offline).message,
          repair: offline.repair,
        },
      ],
    });
  });

  it("depends on the runtime archive at a request's runtimeUrl, which the tree does not hold, through the resolver and the manager", async () => {
    const root = await temporary("karst-native-url-");
    const runtimeUrl = "https://karstbox.example/runtime/karst-b3-0123abcd.tgz";
    let archiveReads = 0;
    const release = async (): Promise<ReleaseEjectPolicyV1> => ({
      ...RELEASE,
      runtimeArchive: async () => {
        archiveReads += 1;
        return RUNTIME_ARCHIVE;
      },
    });
    const checkTree = (files: ReadonlyMap<string, Uint8Array>, manager: "npm" | "pnpm") => {
      expect(JSON.parse(text(files.get("package.json"))).dependencies.karst).toBe(runtimeUrl);
      expect(files.has(EJECT_RUNTIME_ARCHIVE_PATH)).toBe(false);
      expect(files.has(".karst-release/karst.tgz")).toBe(false);
      expect(text(files.get("README.md"))).toContain(
        `fetches the \`karst\` runtime archive from ${runtimeUrl}`,
      );
      // npm installs a URL dependency only with `allow-remote`; pnpm needs no setting.
      const policy = packageManagerPolicy(manager, undefined, ALLOW_BUILDS).find(
        (file) => file.path === ".npmrc",
      )!.content;
      expect(text(files.get(".npmrc"))).toBe(
        manager === "npm" ? `${policy}allow-remote=root\n` : policy,
      );
    };

    // The browser runtime: the resolver records the URL's archive, given no archive bytes.
    const runner = recordingRunner();
    const inputs: Parameters<ProjectExportLockfileV1>[0][] = [];
    const resolved = encoded('{\n  "lockfileVersion": 3,\n  "packages": { "": {} }\n}\n');
    const viaResolver = await createProjectExporter(
      release,
      runner,
    )({
      history: reader(loaded(undefined, undefined, undefined, NPM_DEPENDENCIES)),
      request: { name: "app", runtimeUrl },
      projectRoot: root,
      lockfile: async (input) => {
        inputs.push(input);
        return resolved;
      },
    });
    if (viaResolver.outcome !== "exported") throw new Error(JSON.stringify(viaResolver));
    const resolvedFiles = new Map(viaResolver.files.map((file) => [file.path, file.bytes]));
    checkTree(resolvedFiles, "npm");
    expect(inputs).toHaveLength(1);
    expect(inputs[0]!.archives.size).toBe(0);
    expect(JSON.parse(text(inputs[0]!.manifest)).dependencies.karst).toBe(runtimeUrl);
    expect(resolvedFiles.get("package-lock.json")).toEqual(resolved);
    expect(runner.runs).toEqual([]);
    expect((await admitEjectFilesV5(resolvedFiles)).ok).toBe(true);

    // Without a resolver the project's manager records it in a staged tree.
    const viaManager = await createProjectExporter(
      release,
      runner,
    )({
      history: reader(),
      request: { name: "app", runtimeUrl },
      projectRoot: root,
    });
    if (viaManager.outcome !== "exported") throw new Error(JSON.stringify(viaManager));
    const managedFiles = new Map(viaManager.files.map((file) => [file.path, file.bytes]));
    checkTree(managedFiles, "pnpm");
    expect(runner.runs.map((run) => run.command)).toEqual(["pnpm"]);
    expect((await admitEjectFilesV5(managedFiles)).ok).toBe(true);
    // Neither path reads the release's runtime archive.
    expect(archiveReads).toBe(0);
  });

  it("keeps the accepted karst version under --karst-compatible and refuses a specifier karst create does not write", async () => {
    // A version specifier stays as it is and needs no archive.
    const version = `0.0.0-dev.g${"0".repeat(40)}`;
    const registry = await eject(
      loaded(undefined, undefined, undefined, [
        {
          path: "package.json",
          bytes: encoded(projectManifest("portable-app", version, "pnpm", "12.3.4", ALLOW_BUILDS)),
        },
      ]),
      COMPATIBLE,
      RELEASE,
      encoded("{}\n"),
    );
    if (!registry.ok) throw new Error(JSON.stringify(registry.diagnostics));
    expect(JSON.parse(text(registry.files.get("package.json"))).dependencies.karst).toBe(version);
    expect(registry.releaseArchive).toBeNull();
    expect(text(registry.files.get("README.md"))).toContain(
      `installing fetches \`karst\` ${version} from the package registry`,
    );
    // Any other specifier is not one `karst create` writes, so the export refuses it.
    for (const specifier of [
      "^0.0.0",
      "latest",
      "file:../karst.tgz",
      "https://example.test/karst.tgz",
    ]) {
      const other = await eject(
        loaded(undefined, undefined, undefined, [
          {
            path: "package.json",
            bytes: encoded(
              projectManifest("portable-app", specifier, "pnpm", "12.3.4", ALLOW_BUILDS),
            ),
          },
        ]),
        COMPATIBLE,
        RELEASE,
        encoded("{}\n"),
      );
      expect(other, specifier).toMatchObject({
        ok: false,
        diagnostics: [
          {
            code: "KST_EJECT_PROJECT_NOT_EXPORTABLE",
            repair: { params: { identity: "dependency-files" } },
          },
        ],
      });
    }
  });

  it("refuses coded without an accepted package.json, with both lockfiles, with vendored URL imports, or with npm overrides of another release", async () => {
    const refusal = (identity: string) => ({
      ok: false,
      diagnostics: [
        expect.objectContaining({
          code: "KST_EJECT_PROJECT_NOT_EXPORTABLE",
          repair: { id: "restore-eject-identity", params: { identity } },
        }),
      ],
    });
    expect(await eject(loaded(undefined, undefined, undefined, []), NATIVE)).toMatchObject(
      refusal("dependency-files"),
    );
    expect(
      await eject(
        loaded(
          undefined,
          undefined,
          undefined,
          [PNPM_DEPENDENCIES[0]!, NPM_DEPENDENCIES[1]!, PNPM_DEPENDENCIES[1]!].sort((left, right) =>
            left.path < right.path ? -1 : 1,
          ),
        ),
        NATIVE,
      ),
    ).toMatchObject(refusal("dependency-lockfiles"));
    // The Vite scaffold cannot map a vendored URL import; the portable tree keeps it.
    const vendored = [
      ...NPM_DEPENDENCIES,
      { path: ".karst/vendor/mods.test/a.js", bytes: encoded("export const a = 1;\n") },
    ].sort((left, right) => (left.path < right.path ? -1 : 1));
    expect(await eject(loaded(undefined, undefined, undefined, vendored), NATIVE)).toMatchObject(
      refusal("native-export-cannot-preserve-url-imports"),
    );
    const pin = {
      parent: "@kobalte/core",
      parentVersion: "2.0.0-alpha.2",
      dependency: "clsx",
      version: "2.1.1",
    };
    for (const native of [undefined, NATIVE]) {
      expect(
        await eject(
          loaded(undefined, undefined, undefined, NPM_DEPENDENCIES),
          native,
          pinned([pin]),
        ),
      ).toMatchObject(refusal("release-policy"));
    }
    // The manifest pins this release's closure, pin rules first: the tree is ejected.
    const manifestText = projectManifest(
      "portable-app",
      LOCAL_KARST,
      "npm",
      "12.0.2",
      ALLOW_BUILDS,
      true,
      [pin],
    );
    const withManifest = (text: string) =>
      loaded(undefined, undefined, undefined, [
        NPM_DEPENDENCIES[0]!,
        NPM_DEPENDENCIES[1]!,
        { path: "package.json", bytes: encoded(text) },
      ]);
    expect(Object.keys(JSON.parse(manifestText).overrides)[0]).toBe("clsx@^2.1.1");
    const ejected = await eject(withManifest(manifestText), NATIVE, pinned([pin]));
    if (!ejected.ok) throw new Error(JSON.stringify(ejected.diagnostics));
    // The export's manifest keeps the pin rules first, so the reopened export ejects again.
    const exportedManifest = text(ejected.files.get("package.json"));
    expect(Object.keys(JSON.parse(exportedManifest).overrides)[0]).toBe("clsx@^2.1.1");
    expect(await eject(withManifest(exportedManifest), NATIVE, pinned([pin]))).toMatchObject({
      ok: true,
    });
    // npm takes the first rule a key matches, so a project rule ahead of the pins refuses.
    const reordered = JSON.parse(manifestText) as { overrides: Record<string, unknown> };
    const { "clsx@^2.1.1": held, ...rest } = reordered.overrides;
    reordered.overrides = { ...rest, "clsx@^2.1.1": held };
    expect(
      await eject(withManifest(JSON.stringify(reordered)), NATIVE, pinned([pin])),
    ).toMatchObject(refusal("release-policy"));
    // Pins holding one dependency at two versions are the release's defect, not a stale project.
    await expect(
      eject(
        withManifest(manifestText),
        NATIVE,
        pinned([pin, { ...pin, parent: "cmdk-solid", parentVersion: "2.0.0", version: "2.1.0" }]),
      ),
    ).rejects.toMatchObject({ diagnostic: { code: "KST_RELEASE_PIN_CONFLICT" } });

    // A portable tree installs the accepted lockfile frozen: it must hold the running release's
    // packages. The native export's manager rewrites the lockfile, so it is not checked there.
    const release = {
      ...RELEASE,
      packages: { ...RELEASE.packages, packages: { "solid-js": "2.0.0-rc.13" } },
    };
    expect(await eject(loaded(), undefined, release)).toMatchObject(refusal("release-policy"));
    expect(await eject(loaded(), NATIVE, release)).toMatchObject({ ok: true });
  });

  it("writes real schema tables with exact names and a committed collection registry", async () => {
    const result = await eject(loaded(), NATIVE);
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
    const target = join(await temporary("karst-native-schema-"), "out");
    expect(await writeEjectV5(result.files, target)).toEqual({ ok: true });
    await symlink(
      fileURLToPath(new URL("../../db/node_modules", import.meta.url)),
      join(target, "node_modules"),
    );
    const source = text(result.files.get(NATIVE_SCHEMA_MODULE_PATH));
    const compiled = ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.ESNext },
    }).outputText;
    await writeFile(join(target, "db/schema.mjs"), compiled);
    const schema = await import(pathToFileURL(join(target, "db/schema.mjs")).href);
    for (const name of TABLES) expect(schema[name][Symbol.for("drizzle:Name")]).toBe(name);
    expect(schema["work-items"].title.notNull).toBe(true);
    expect(schema.users.id.hasDefault).toBe(true);
    expect(text(result.files.get("karst-env.d.ts"))).toContain('readonly "work-items"');
    expect(source).not.toContain("KST_CAPABILITY_USED_OUTSIDE_REQUEST");
  });

  it("declares required columns NOT NULL in a standard export and nullable in a --karst-compatible one", async () => {
    const version = `0.0.0-dev.g${"0".repeat(40)}`;
    const registryManifest = [
      {
        path: "package.json",
        bytes: encoded(projectManifest("portable-app", version, "pnpm", "12.3.4", ALLOW_BUILDS)),
      },
    ];
    for (const database of ["postgres", "sqlite"] as const) {
      const standard = await eject(loaded(undefined, undefined, undefined, registryManifest), {
        ...NATIVE,
        database,
      });
      const compatible = await eject(
        loaded(undefined, undefined, undefined, registryManifest),
        { ...COMPATIBLE, database },
        RELEASE,
        encoded("{}\n"),
      );
      if (!standard.ok) throw new Error(JSON.stringify(standard.diagnostics));
      if (!compatible.ok) throw new Error(JSON.stringify(compatible.diagnostics));
      // `title` is required.
      const required = /text\("title"\)\.notNull\(\)/u;
      const schema = (files: ReadonlyMap<string, unknown>) =>
        text(files.get(NATIVE_SCHEMA_MODULE_PATH) as never);
      expect(schema(standard.files), database).toMatch(required);
      expect(schema(compatible.files), database).toContain('text("title")');
      expect(schema(compatible.files), database).not.toMatch(required);
      expect(text(compatible.files.get("karst/db-schema.ts"))).toContain(
        `emitStandaloneSchemaFiles(declarations, "${database}", "nullable")`,
      );
      const migration = (files: ReadonlyMap<string, unknown>) =>
        text(files.get("drizzle/20000101000000_initial/migration.sql") as never);
      expect(migration(standard.files)).not.toBe(migration(compatible.files));
    }
  });

  it('keeps import "server-only" and types it through the Solid plugin, as upstream\'s fullstack template does', async () => {
    const DB =
      'import "server-only";\n\nexport function listUsers() {\n  return [{ id: "1" }];\n}\n';
    const result = await eject(
      loaded([
        { path: "src/App.tsx", kind: "module", text: APP },
        { path: "src/server/db.ts", kind: "module", text: DB },
      ]),
      NATIVE,
    );
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
    expect(text(result.files.get("src/server/db.ts"))).toBe(DB);
    // The plugin resolves the marker itself; the export declares no `server-only` package.
    const manifest = text(result.files.get("package.json"));
    expect(manifest).not.toContain('"server-only"');

    // The exported tsconfig over the marked module: TypeScript 6 checks side-effect imports, so
    // only the plugin's boundary-module types, which upstream references from `src/vite-env.d.ts`,
    // type the marker.
    const plugin = await realpath(
      fileURLToPath(
        new URL("../../browser-runtime/node_modules/@solidjs/vite-plugin", import.meta.url),
      ),
    );
    const check = async (boundaryTypes: boolean) => {
      const root = await temporary("karst-native-server-only-");
      await mkdir(join(root, "src/server"), { recursive: true });
      await writeFile(join(root, "src/server/db.ts"), DB);
      const tsconfig = JSON.parse(text(result.files.get("tsconfig.json"))) as {
        compilerOptions: { types: string[] };
      };
      if (!boundaryTypes)
        tsconfig.compilerOptions.types = tsconfig.compilerOptions.types.filter(
          (name) => name !== "@solidjs/vite-plugin/boundary-modules",
        );
      await writeFile(join(root, "tsconfig.json"), JSON.stringify(tsconfig));
      await mkdir(join(root, "node_modules/@solidjs"), { recursive: true });
      await symlink(plugin, join(root, "node_modules/@solidjs/vite-plugin"));
      await symlink(join(plugin, "../../vite"), join(root, "node_modules/vite"));
      const config = ts.getParsedCommandLineOfConfigFile(join(root, "tsconfig.json"), undefined, {
        ...ts.sys,
        onUnRecoverableConfigFileDiagnostic: (diagnostic) => {
          throw new Error(ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"));
        },
      })!;
      expect(config.errors).toEqual([]);
      const program = ts.createProgram(config.fileNames, config.options);
      return ts.getPreEmitDiagnostics(program).map((diagnostic) => diagnostic.code);
    };
    expect(await check(true)).toEqual([]);
    // TS2882: no declaration for the side-effect import.
    expect(await check(false)).toEqual([2882]);
  });

  it("lists each module that declares a collection in the manifest, in path order", async () => {
    const declares = (name: string, binding = `const ${name} = `) =>
      `import { collection } from "karst/db";\n${binding}collection("${name}", { label: { type: "text" } });\n`;
    const result = await eject(
      loaded([
        { path: "lib/outside.ts", kind: "module", text: declares("outside") },
        { path: "src/App.tsx", kind: "module", text: APP },
        {
          path: "src/b.ts",
          kind: "module",
          text: `${declares("one")}${declares("two").split("\n")[1]}\n`,
        },
        { path: "src/nested/a.ts", kind: "module", text: declares("nested") },
        { path: "src/plain.ts", kind: "module", text: "export const plain = 1;\n" },
        { path: "src/unbound.ts", kind: "module", text: declares("unbound", "") },
        { path: "src/z.ts", kind: "module", text: declares("last", "export const last = ") },
      ]),
      NATIVE,
    );
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
    const imports = text(result.files.get("karst/collections.ts"))
      .split("\n")
      .filter((line) => line.startsWith("import "));
    expect(imports).toEqual([
      'import "../lib/outside.ts";',
      'import "../src/b.ts";',
      'import "../src/nested/a.ts";',
      'import "../src/unbound.ts";',
      'import "../src/z.ts";',
    ]);
    expect(text(result.files.get("karst/collections.ts"))).toContain(
      "add a line here when a new module declares a collection",
    );
  });

  it("writes a valid empty manifest and the same db:schema script for a project without collections", async () => {
    const empty = await eject(loaded([{ path: "src/App.tsx", kind: "module", text: APP }]), NATIVE);
    if (!empty.ok) throw new Error(JSON.stringify(empty.diagnostics));
    const manifest = text(empty.files.get("karst/collections.ts"));
    expect(manifest).not.toContain("import ");
    expect(manifest.endsWith("export {};\n")).toBe(true);
    expect(ts.transpileModule(manifest, { reportDiagnostics: true }).diagnostics).toEqual([]);
    const full = await eject(loaded(), NATIVE);
    if (!full.ok) throw new Error(JSON.stringify(full.diagnostics));
    expect(text(empty.files.get("karst/db-schema.ts"))).toBe(
      text(full.files.get("karst/db-schema.ts")),
    );
    // No `db/schema.ts` import: the script loads the manifest, not the database.
    expect(text(full.files.get("karst/db-schema.ts"))).not.toContain("db.server");
    expect(text(full.files.get("karst/db-schema.ts"))).toContain("ssr.runner.import(");
  });

  it("binds the project's engine by default and the other database on request", async () => {
    const sqliteProject = loaded(undefined, undefined, {
      ...DEFAULT_ADMISSION_CONFIGURATION_V1,
      databaseEngine: "sqlite",
    });
    const postgres = await eject(loaded(), NATIVE);
    const sqlite = await eject(sqliteProject, NATIVE);
    const postgresOfSqlite = await eject(sqliteProject, { ...NATIVE, database: "postgres" });
    const sqliteOfPostgres = await eject(loaded(), { ...NATIVE, database: "sqlite" });
    for (const result of [postgres, sqlite, postgresOfSqlite, sqliteOfPostgres])
      if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
    if (!postgres.ok || !sqlite.ok || !postgresOfSqlite.ok || !sqliteOfPostgres.ok) return;
    expect(nativeExportDatabasesV1(sqliteProject)).toEqual({ default: "sqlite", refused: {} });
    expect(nativeExportDatabasesV1(loaded())).toEqual({ default: "postgres", refused: {} });

    // A Postgres export of either project is the same tree.
    expect([...postgresOfSqlite.files.keys()]).toEqual([...postgres.files.keys()]);
    for (const path of [
      NATIVE_SCHEMA_MODULE_PATH,
      "package.json",
      "karst/db.server.ts",
      "README.md",
    ])
      expect(text(postgresOfSqlite.files.get(path))).toBe(text(postgres.files.get(path)));

    // The export's tooling keeps its order in the manifest.
    const tooling = ["drizzle-kit", "@types/pg", "typescript"];
    expect(
      Object.keys(
        (JSON.parse(text(postgres.files.get("package.json"))) as { devDependencies: object })
          .devDependencies,
      ).filter((name) => tooling.includes(name)),
    ).toEqual(tooling);

    // So is a SQLite export: its own schema, migration and configuration, no driver package, and
    // the Cloudflare build's files.
    expect([...sqliteOfPostgres.files.keys()]).toEqual([...sqlite.files.keys()]);
    expect([...sqlite.files.keys()].filter((path) => !CLOUDFLARE_FILES.includes(path))).toEqual([
      ...postgres.files.keys(),
    ]);
    for (const path of CLOUDFLARE_FILES) expect(sqlite.files.has(path), path).toBe(true);
    // Tailwind's scan of the export skips what `.gitignore` lists: Karst's state, and here the
    // local database and Wrangler's state, whose SQLite files would feed it class-like bytes.
    // Anchored, so a project's own `src/data/` stays scanned and tracked.
    expect(text(postgres.files.get(".gitignore"))).toBe("/node_modules\n/dist\n/.karst/\n.env\n");
    expect(text(sqlite.files.get(".gitignore"))).toBe(
      "/node_modules\n/dist\n/.karst/\n.env\n/data/\n/.wrangler/\n",
    );
    for (const path of sqlite.files.keys()) {
      if (path === "eject.json") continue;
      expect(text(sqliteOfPostgres.files.get(path)), path).toBe(text(sqlite.files.get(path)));
    }
    const generated = [...sqlite.files]
      .filter(
        ([path]) => !path.startsWith("src/") && !path.endsWith(".tgz") && !path.endsWith(".woff2"),
      )
      .map(([, body]) => text(body))
      .join("\n");
    expect(generated).not.toContain("karst/db/postgres");
    expect(generated).not.toContain("pgTable");
    expect(text(sqlite.files.get(NATIVE_SCHEMA_MODULE_PATH))).toContain("sqliteTable");
    const manifest = JSON.parse(text(sqlite.files.get("package.json"))) as {
      dependencies: Record<string, string>;
      devDependencies: Record<string, string>;
    };
    expect(manifest.dependencies).not.toHaveProperty("pg");
    expect(manifest.devDependencies).not.toHaveProperty("@types/pg");
    expect(manifest.devDependencies).toHaveProperty("drizzle-kit");
    expect(text(sqlite.files.get("karst/db.server.ts"))).toBe(
      'import { connect } from "karst/db/sqlite";\n' +
        'import { __karstCollectionDatabase as schema } from "../db/schema";\n\n' +
        'connect(schema, { file: process.env.DATABASE_FILE ?? "data/app.sqlite", migrations: "drizzle" });\n',
    );
    expect(text(sqlite.files.get("drizzle.config.ts"))).toContain('dialect: "sqlite"');
    expect(text(sqlite.files.get("karst/server-config.ts"))).toContain(
      'import { serverErrorAnswer, wrapServerFunctionInvocation } from "karst/db/sqlite";',
    );
    expect(text(sqlite.files.get("karst/db-schema.ts"))).toContain(
      'emitStandaloneSchemaFiles(declarations, "sqlite")',
    );
    expect(text(sqlite.files.get("drizzle/20000101000000_initial/migration.sql"))).toContain(
      "CREATE TABLE",
    );
    expect(text(sqlite.files.get("README.md"))).toContain("`DATABASE_FILE`");
    expect(text(sqlite.files.get("README.md"))).not.toContain("DATABASE_URL");
  });

  it("carries a Cloudflare build in a SQLite export, on an on-demand plugin, and none in a Postgres one", async () => {
    const config = { ...DEFAULT_ADMISSION_CONFIGURATION_V1, databaseEngine: "sqlite" } as const;
    const pnpm = await eject(loaded(undefined, undefined, config), NATIVE);
    const npm = await eject(loaded(undefined, undefined, config, NPM_DEPENDENCIES), NATIVE);
    const immediate = await eject(
      loaded(undefined, undefined, { ...config, commit: "autocommit" }),
      NATIVE,
    );
    const postgres = await eject(loaded(), NATIVE);
    if (!pnpm.ok || !npm.ok || !immediate.ok || !postgres.ok) throw new Error("export refused");

    for (const path of CLOUDFLARE_FILES) expect(postgres.files.has(path), path).toBe(false);
    for (const path of ["vite.config.ts", "karst/commit-modes.ts", "package.json", "README.md"])
      expect(text(postgres.files.get(path)), path).not.toMatch(/cloudflare/iu);

    // `vite.config.ts` switches on `--mode cloudflare` and loads the plugin only then.
    const vite = text(pnpm.files.get("vite.config.ts"));
    expect(vite).not.toMatch(/^import .*@cloudflare/mu);
    expect(vite).toContain("export default defineConfig(async ({ mode }) => {\n");
    expect(vite).toContain('  const cloudflare = mode === "cloudflare";\n');
    expect(vite).toContain(
      'serverSetup: cloudflare ? "./karst/db.cloudflare.ts" : "./karst/db.server.ts"',
    );
    expect(vite).toContain("nodeServer: !cloudflare");
    expect(vite).toContain("...(cloudflare ? [] : [databaseBeforeFunctions()])");
    expect(vite).toContain("commitModes(cloudflare)");
    expect(vite).toContain("...(cloudflare ? [await cloudflareWorker()] : [])");
    expect(vite).toContain("if (!environment.isBuilt) await builder.build(environment);");
    expect(vite).toContain(
      "install it with \\`pnpm add --save-dev --save-exact @cloudflare/vite-plugin@1.68.0 wrangler@4.157.0\\`",
    );
    expect(text(npm.files.get("vite.config.ts"))).toContain(
      "install it with \\`npm install --save-dev --save-exact @cloudflare/vite-plugin@1.68.0 wrangler@4.157.0\\`",
    );

    // The Worker: the plugin's handler, the Durable Object class, D1 by default.
    expect(text(pnpm.files.get("karst/worker.ts"))).toContain(
      'export { default, handleRequest } from "virtual:solid-ssr-handler";\n' +
        'export { KarstData } from "karst/db/durable-object";\n',
    );
    const wrangler = JSON.parse(
      text(pnpm.files.get("wrangler.jsonc")).replace(/^\/\/.*\n/gmu, ""),
    ) as Record<string, unknown>;
    expect(wrangler).toEqual({
      name: "portable-app",
      main: "./karst/worker.ts",
      compatibility_date: "2026-11-01",
      compatibility_flags: ["nodejs_compat"],
      d1_databases: [{ binding: "DB", database_name: "portable-app" }],
      durable_objects: { bindings: [{ name: "DATA", class_name: "KarstData" }] },
      migrations: [{ tag: "v1", new_sqlite_classes: ["KarstData"] }],
    });
    // The Worker's database mirrors karst/db.server.ts's commit default and re-exports the
    // binding's request scope, which the Cloudflare build resolves karst/db/sqlite to.
    const database = (result: typeof pnpm) =>
      text(result.files.get("karst/db.cloudflare.ts")).replace(/^\/\/.*\n/gmu, "");
    expect(database(pnpm)).toBe(
      'import { connect } from "karst/db/d1";\n' +
        'import { __karstCollectionDatabase as schema } from "../db/schema";\n' +
        'import { migrations } from "./migrations";\n\n' +
        'connect(schema, { binding: "DB", migrations });\n\n' +
        'export { commitModeOf, declareCommitMode, markAuthoredThrow, registerAuthoredClass, runInRequestScope, serverErrorAnswer, wrapServerFunctionInvocation } from "karst/db/d1";\n',
    );
    expect(text(immediate.files.get("karst/db.server.ts"))).toContain('commit: "autocommit"');
    expect(database(immediate)).toContain(
      'connect(schema, { binding: "DB", migrations, commit: "autocommit" });',
    );
    expect(text(pnpm.files.get("karst/migrations.ts"))).toContain(
      'import.meta.glob<string>("../drizzle/*/migration.sql", { query: "?raw", import: "default", eager: true })',
    );

    // Scripts run the plugin's build and the wrangler its install adds; no new dependency.
    const manifest = JSON.parse(text(pnpm.files.get("package.json"))) as {
      scripts: Record<string, string>;
      dependencies: Record<string, string>;
      devDependencies: Record<string, string>;
    };
    expect(manifest.scripts).toMatchObject({
      "build:cloudflare": "vite build --mode cloudflare",
      "dev:cloudflare": "vite dev --mode cloudflare",
      // The installed binary, so the deploy uses the wrangler the plugin install pinned.
      "deploy:cloudflare": "wrangler deploy",
    });
    const postgresManifest = JSON.parse(text(postgres.files.get("package.json"))) as {
      dependencies: Record<string, string>;
    };
    expect(
      Object.keys({ ...manifest.dependencies, ...manifest.devDependencies }).filter((name) =>
        /cloudflare|wrangler/u.test(name),
      ),
    ).toEqual([]);
    expect(Object.keys(manifest.dependencies)).toEqual(
      Object.keys(postgresManifest.dependencies).filter((name) => name !== "pg"),
    );
    // The binding entries ship types; the Worker's virtual handler has none in a Node install.
    expect(
      (JSON.parse(text(pnpm.files.get("tsconfig.json"))) as { exclude: string[] }).exclude,
    ).toEqual(["node_modules", "dist", "karst/worker.ts"]);
    expect(JSON.parse(text(postgres.files.get("tsconfig.json")))).not.toHaveProperty("exclude");

    const readme = text(pnpm.files.get("README.md"));
    expect(readme).toContain("\n## Cloudflare\n");
    expect(readme).toContain(
      "`pnpm add --save-dev --save-exact @cloudflare/vite-plugin@1.68.0 wrangler@4.157.0`",
    );
    expect(readme).toContain(
      "`pnpm deploy:cloudflare` deploys the last build with `wrangler deploy`",
    );
    expect(readme).not.toContain("npx");
    expect(readme).toContain("`pnpm deploy:cloudflare --temporary`");
    expect(text(npm.files.get("README.md"))).toContain(
      "`npm run deploy:cloudflare -- --temporary`",
    );
    expect(text(npm.files.get("README.md"))).not.toContain("npx");
  });

  it("refuses a SQLite export of a module that writes raw Drizzle SQL, naming it", async () => {
    const raw = loaded([
      { path: "src/App.tsx", kind: "module", text: APP },
      {
        path: "src/report.ts",
        kind: "module",
        text: 'import { drizzle } from "karst/db";\n\nexport async function report() {\n  "use server";\n  return typeof drizzle;\n}\n',
      },
      { path: "src/schema.ts", kind: "module", text: SCHEMA },
    ]);
    const refusal = {
      code: "KST_EJECT_PROJECT_NOT_EXPORTABLE",
      fault: "user",
      message:
        'eject refused — src/report.ts imports "drizzle" from "karst/db", SQL written against the ' +
        "Postgres schema, so this project exports only with a Postgres database (--database postgres)",
      repair: {
        id: "restore-eject-identity",
        params: { identity: "native-export-raw-sql-on-sqlite" },
      },
    };
    expect(nativeExportDatabasesV1(raw)).toEqual({
      default: "postgres",
      refused: { sqlite: refusal },
    });
    expect(await eject(raw, { ...NATIVE, database: "sqlite" })).toEqual({
      ok: false,
      diagnostics: [refusal],
    });
    const postgres = await eject(raw, NATIVE);
    if (!postgres.ok) throw new Error(JSON.stringify(postgres.diagnostics));
  });

  it("writes an empty schema module for a project without tables", async () => {
    const result = await eject(
      loaded([{ path: "src/App.tsx", kind: "module", text: APP }]),
      NATIVE,
    );
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
    expect(text(result.files.get(NATIVE_SCHEMA_MODULE_PATH))).toContain("tables");
    expect([...result.files.keys()].filter((path) => path.endsWith("migration.sql"))).toEqual([]);
  });
});

type ControlExport = NonNullable<ControlProtocolHandler["exportProject"]>;
type ControlExportOutcome = Awaited<ReturnType<ControlExport>>;
/** A test's live export: the exporter's tree, or one whose files are any (async) iterable. */
type LiveExport = (request: Parameters<ControlExport>[0]) => Promise<
  | Extract<ControlExportOutcome, { outcome: "refused" }>
  | (Omit<Extract<ControlExportOutcome, { outcome: "exported" }>, "files"> & {
      readonly files: Iterable<ProjectExportFileV1> | AsyncIterable<ProjectExportFileV1>;
    })
>;

/** The live export's files as stream items, one read per file, as the runtime answers `export`. */
function streamed(exportProject: LiveExport): ControlExport {
  return async (request) => {
    const outcome = await exportProject(request);
    if (outcome.outcome === "refused") return outcome;
    const source = outcome.files;
    const files =
      Symbol.asyncIterator in source ? source[Symbol.asyncIterator]() : source[Symbol.iterator]();
    return {
      ...outcome,
      files: new ReadableStream<ProjectExportFileV1>(
        {
          async pull(controller) {
            const next = await files.next();
            if (next.done === true) controller.close();
            else controller.enqueue(next.value);
          },
          async cancel() {
            await files.return?.();
          },
        },
        { highWaterMark: 0 },
      ),
    };
  };
}

describe("karst eject --native through the streamed export control method", () => {
  async function project() {
    const root = await temporary("karst-native-project-");
    await writeFile(
      join(root, "karst.config.json"),
      JSON.stringify({
        data: { database: { kind: "pglite" } },
        agent: { protocols: ["patch"] },
        authoring: { nativeFilesystem: false },
      }),
    );
    return validateProjectRoot(root, nodeProjectRootFileSystem);
  }

  function dependencies(
    root: string,
    errors: string[],
    overrides: Partial<EjectCommandDependencies> = {},
  ) {
    return {
      cwd: root,
      projectFs: nodeProjectRootFileSystem,
      openHistory: async () => {
        throw new Error("a live service process answered; history must not be opened");
      },
      controlChannel: nodeDuplexChannel,
      releasePolicy: async () => RELEASE,
      processRunner: recordingRunner(),
      io: {
        out: () => undefined,
        error: (message: string) => {
          errors.push(message);
        },
      },
      ...overrides,
    } satisfies EjectCommandDependencies;
  }

  /**
   * A control server whose `export` runs the command's own projection over `reader()`, its files
   * streamed as the runtime streams them.
   */
  async function liveServiceProcess(
    selected: Awaited<ReturnType<typeof project>>,
    exportProject: LiveExport = (request) =>
      createProjectExporter(
        async () => RELEASE,
        recordingRunner(),
      )({
        history: reader(),
        request,
        projectRoot: selected.root,
      }),
  ) {
    return startControlServer(
      selected,
      {
        fs: nodeControlFileSystem,
        channel: nodeDuplexChannel,
        randomToken: () => "b".repeat(32),
      },
      { status: async () => PROJECT_FOUNDATION_STATUS, exportProject: streamed(exportProject) },
    );
  }

  it("streams the tree from a live service process, writes it, and refuses an existing target or unknown revision", async () => {
    const selected = await project();
    // The tree comes from accepted history, which never holds the project's secrets.
    await writeFile(join(selected.root, ".env"), "PROVIDER_SECRET=never-exported\n");
    const requests: unknown[] = [];
    const runner = recordingRunner();
    const exporter = createProjectExporter(async () => RELEASE, runner);
    const server = await liveServiceProcess(selected, (request) => {
      requests.push(request);
      return exporter({ history: reader(), request, projectRoot: selected.root });
    });
    try {
      const errors: string[] = [];
      const out = join(await temporary("karst-native-cli-"), "app");
      const local = recordingRunner();
      const cli = (...args: string[]) =>
        runEjectCli(args, dependencies(selected.root, errors, { processRunner: local }));
      expect(await cli(out, "--native"), errors.join("\n")).toBe(0);
      expect(requests).toEqual([{ name: selected.root.split("/").at(-1) }]);
      // The service process records the server packages in a staged tree's lockfile, running no
      // script; the command writes the reply as it is.
      expect(local.runs).toEqual([]);
      expect(runner.runs).toHaveLength(1);
      expect(runner.runs[0]).toMatchObject({
        command: "pnpm",
        args: ["install", "--lockfile-only", "--no-frozen-lockfile", "--ignore-scripts"],
        environment: {
          pnpm_config_strict_dep_builds: "false",
          npm_config_strict_allow_scripts: "false",
        },
      });
      expect(runner.runs[0]!.cwd).toMatch(/\/\.karst-eject-stage-[^/]+$/u);
      const admitted = await admitEjectV5(out);
      if (!admitted.ok) throw new Error(JSON.stringify(admitted.diagnostics));
      expect(admitted.manifest.name).toBe(selected.root.split("/").at(-1));
      expect(JSON.parse(await readFile(join(out, "package.json"), "utf8")).dependencies.karst).toBe(
        RUNTIME_KARST,
      );
      expect(new Uint8Array(await readFile(join(out, EJECT_RUNTIME_ARCHIVE_PATH)))).toEqual(
        RUNTIME_ARCHIVE,
      );
      expect(await readFile(join(out, NATIVE_SCHEMA_MODULE_PATH), "utf8")).toBe(
        text(
          (
            await eject(loaded(), NATIVE).then((result) => {
              if (!result.ok) throw new Error("eject refused");
              return result.files;
            })
          ).get(NATIVE_SCHEMA_MODULE_PATH),
        ),
      );

      // The command's own target must be absent.
      expect(await cli(out, "--native")).toBe(1);
      expect(errors.at(-1)).toMatch(/^KST_EJECT_TARGET_EXISTS /u);

      // The streamed tree is exactly the projection, file by file.
      const streamed = await exportControl(selected, nodeDuplexChannel, {
        name: "app",
      });
      if (streamed === "stopped" || streamed.outcome !== "exported")
        throw new Error(JSON.stringify(streamed));
      const projected = await createProjectExporter(
        async () => RELEASE,
        recordingRunner(),
      )({
        history: reader(),
        request: { name: "app" },
        projectRoot: selected.root,
      });
      if (projected.outcome !== "exported") throw new Error("projection refused");
      expect([...streamed.files]).toEqual(
        [...projected.files].map((file) => [file.path, file.bytes]),
      );
      // The download holds the lockfile the manager recorded, and installs frozen.
      expect(streamed.files.has("pnpm-lock.yaml")).toBe(true);
      expect(streamed.files.has(".env")).toBe(false);
      expect(existsSync(join(out, ".env"))).toBe(false);
      expect(text(streamed.files.get("README.md"))).toContain(
        "Install with `pnpm install --frozen-lockfile`;",
      );
      expect(streamed.acceptedRecordId).toBe(loaded().accepted.acceptedRecordId);

      // A selector that is not an accepted revision refuses with the command's own code.
      const unknown = await exportControl(selected, nodeDuplexChannel, {
        name: "app",
        selector: {
          acceptedRevisionId: id("apr2_b3:", "e"),
          acceptedRecordId: id("aprr3_b3:", "e"),
        },
      });
      expect(unknown).toMatchObject({
        outcome: "refused",
        diagnostics: [{ code: "KST_EJECT_PROJECT_NOT_EXPORTABLE" }],
      });

      // A runtime URL is no option: the usage error never reaches the service process.
      const sent = requests.length;
      expect(
        await cli(
          join(out, "..", "other"),
          "--native",
          "--runtime-url",
          "https://example.test/x.tgz",
        ),
      ).toBe(2);
      expect(requests).toHaveLength(sent);
    } finally {
      await server.close();
    }
  });

  it("sends --database to the live exporter, which binds that database, and probes the project's modes", async () => {
    const selected = await project();
    const requests: unknown[] = [];
    const exporter = createProjectExporter(async () => RELEASE, recordingRunner());
    const server = await liveServiceProcess(selected, (request) => {
      requests.push(request);
      return exporter({ history: reader(), request, projectRoot: selected.root });
    });
    try {
      const errors: string[] = [];
      const parent = await temporary("karst-native-database-");
      const cli = (...args: string[]) =>
        runEjectCli(
          args,
          dependencies(selected.root, errors, { processRunner: recordingRunner() }),
        );
      expect(
        await cli(join(parent, "a"), "--native", "--database", "sqlite"),
        errors.join("\n"),
      ).toBe(0);
      expect(requests).toEqual([{ name: selected.root.split("/").at(-1), database: "sqlite" }]);
      expect(await readFile(join(parent, "a", "karst/db.server.ts"), "utf8")).toContain(
        'from "karst/db/sqlite"',
      );
      // `--database` needs `--native` and names one of the two; neither reaches the service process.
      expect(await cli(join(parent, "b"), "--database", "sqlite")).toBe(2);
      expect(await cli(join(parent, "c"), "--native", "--database", "mysql")).toBe(2);
      expect(requests).toHaveLength(1);
    } finally {
      await server.close();
    }
    expect(
      await createProjectExportPort(async () => RELEASE).databases!({
        history: reader(),
        projectRoot: selected.root,
      }),
    ).toEqual({ default: "postgres", refused: {} });
  });

  it("labels a checkpoint export base-only naming excluded attachments, and refuses a composed export", async () => {
    const selected = await project();
    const requests: { composition?: string }[] = [];
    const exporter = createProjectExporter(async () => RELEASE, recordingRunner());
    const excluded = [
      { programId: "mprog_a", revisionId: "mrev_1", status: "active" as const },
      { programId: "mprog_b", revisionId: "mrev_2", status: "suspended" as const },
    ];
    let attached = true;
    const server = await liveServiceProcess(selected, async (request) => {
      requests.push(request);
      // The service's shape: a composed request refuses; a base export names the attachments.
      if (request.composition === "attachments") return composedExportRefusal();
      const outcome = await exporter({ history: reader(), request, projectRoot: selected.root });
      return outcome.outcome === "exported" && attached
        ? { ...outcome, excludedAttachments: excluded }
        : outcome;
    });
    try {
      const errors: string[] = [];
      const out: string[] = [];
      const cli = (...args: string[]) =>
        runEjectCli(
          args,
          dependencies(selected.root, errors, {
            io: {
              out: (message: string) => {
                out.push(message);
              },
              error: (message: string) => {
                errors.push(message);
              },
            },
          }),
        );
      const dir = await temporary("karst-native-cli-");
      expect(await cli(join(dir, "a"), "--native"), errors.join("\n")).toBe(0);
      expect(out).toHaveLength(2);
      expect(out[1]).toBe(
        "base-only checkpoint export; attachments excluded: " +
          "mprog_a@mrev_1 (active), mprog_b@mrev_2 (suspended)",
      );

      // No attachments: the output is the unchanged single line.
      attached = false;
      out.length = 0;
      expect(await cli(join(dir, "b"), "--native"), errors.join("\n")).toBe(0);
      expect(out).toHaveLength(1);
      expect(out[0]).toMatch(/^ejected /u);

      // A composed request reaches the service process and refuses with the base-only repair; nothing is written.
      expect(await cli(join(dir, "c"), "--native", "--composition", "attachments")).toBe(1);
      expect(requests.at(-1)?.composition).toBe("attachments");
      expect(errors.at(-1)).toMatch(/^KST_COMPOSED_EXPORT_UNSUPPORTED /u);
      const composed = await exportControl(selected, nodeDuplexChannel, {
        name: "app",
        composition: "attachments",
      });
      expect(composed).toMatchObject({
        outcome: "refused",
        diagnostics: [
          { code: "KST_COMPOSED_EXPORT_UNSUPPORTED", repair: { id: "export-base-only" } },
        ],
      });
      await expect(readFile(join(dir, "c", "package.json"), "utf8")).rejects.toThrow();
    } finally {
      await server.close();
    }
    // With no live service process the composed request is refused locally too, before history is opened.
    const errors: string[] = [];
    const cli = (...args: string[]) => runEjectCli(args, dependencies(selected.root, errors));
    expect(
      await cli(join(await temporary("karst-native-cli-"), "d"), "--composition", "attachments"),
    ).toBe(1);
    expect(errors.at(-1)).toMatch(/^KST_COMPOSED_EXPORT_UNSUPPORTED /u);
    expect(
      await cli(join(await temporary("karst-native-cli-"), "e"), "--composition", "other"),
    ).toBe(2);
  });

  it("refuses with the service process's coded error when producing a file fails mid-stream, writing nothing", async () => {
    const selected = await project();
    const server = await liveServiceProcess(selected, async (request) => {
      const projected = await createProjectExporter(
        async () => RELEASE,
        recordingRunner(),
      )({
        history: reader(),
        request,
        projectRoot: selected.root,
      });
      if (projected.outcome !== "exported") throw new Error("projection refused");
      const files = [...projected.files];
      return {
        ...projected,
        files: (async function* () {
          yield files[0]!;
          throw new Error("history read failed while streaming");
        })(),
      };
    });
    try {
      const out = join(await temporary("karst-native-midstream-"), "app");
      await expect(
        runEjectCli([out, "--native"], dependencies(selected.root, [])),
      ).rejects.toMatchObject({
        code: "KST_PROJECT_HOST_OPERATION_FAILED",
        repair: { params: { reason: "session-state-failed" } },
      });
      expect(existsSync(out)).toBe(false);
    } finally {
      await server.close();
    }
  });

  it("verifies the streamed tree's digests before writing anything", async () => {
    const selected = await project();
    const server = await liveServiceProcess(selected, async (request) => {
      const projected = await createProjectExporter(
        async () => RELEASE,
        recordingRunner(),
      )({
        history: reader(),
        request,
        projectRoot: selected.root,
      });
      if (projected.outcome !== "exported") throw new Error("projection refused");
      return {
        ...projected,
        files: [...projected.files].map((file) =>
          file.path === "src/App.tsx"
            ? { path: file.path, bytes: new TextEncoder().encode("export default () => null;\n") }
            : file,
        ),
      };
    });
    try {
      const errors: string[] = [];
      const out = join(await temporary("karst-native-tampered-"), "app");
      expect(await runEjectCli([out, "--native"], dependencies(selected.root, errors))).toBe(1);
      expect(errors).toEqual([
        "KST_EJECT_INTEGRITY_FAILED eject re-admit identity mismatch — manifest-or-bytes",
      ]);
      expect(existsSync(out)).toBe(false);
    } finally {
      await server.close();
    }
  });

  describe("completeness of the received archive", () => {
    const PATH = "/project/.karst/sockets/control.sock";
    const located = {
      root: "/project",
      configurationPath: "/project/karst.config.json",
      karstDirectory: "/project/.karst",
      socketsDirectory: "/project/.karst/sockets",
      controlSocketPath: PATH,
    };
    /** A channel whose one connection answers with `reply` (then ends, unless `end` is false). */
    function channelAnswering(reply: Uint8Array, end = true): DuplexChannel {
      return {
        listen: () => {
          throw new Error("unused");
        },
        connect: async () => {
          const socket = new Duplex({
            read() {},
            write(_chunk, _encoding, callback) {
              callback();
            },
            final(callback) {
              socket.push(Buffer.from(reply));
              if (end) socket.push(null);
              else setImmediate(() => socket.destroy());
              callback();
            },
          });
          return socket;
        },
      } as unknown as DuplexChannel;
    }
    const header = new TextEncoder().encode(
      `${JSON.stringify({
        protocol: "project-control",
        revision: 12,
        ok: true,
        result: {
          kind: "export",
          result: {
            outcome: "exported",
            acceptedRevisionId: id("apr2_b3:", "1"),
            acceptedRecordId: id("aprr3_b3:", "2"),
          },
        },
      })}\n`,
    );
    const concat = (...parts: Uint8Array[]) => Uint8Array.from(Buffer.concat(parts));
    const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
    const body = new TextEncoder().encode("hello\n");
    const item = concat(exportFileLine("a.txt", body.byteLength), body);
    const request = { name: "app" };

    it("accepts an archive whose end line matches what arrived", async () => {
      const reply = concat(
        header,
        item,
        exportEndLine({ files: 1, bytes: item.byteLength, sha256: sha(item) }),
      );
      const result = await exportControl(located, channelAnswering(reply), request);
      if (result === "stopped" || result.outcome !== "exported")
        throw new Error(JSON.stringify(result));
      expect([...result.files]).toEqual([["a.txt", body]]);
    });

    it.each([
      ["cut before its end line", () => concat(header, item)],
      ["cut inside a file", () => concat(header, item.subarray(0, item.byteLength - 2))],
      ["cut inside the header frame", () => header.subarray(0, 10)],
      [
        "a digest that differs",
        () =>
          concat(
            header,
            item,
            exportEndLine({ files: 1, bytes: item.byteLength, sha256: "0".repeat(64) }),
          ),
      ],
      [
        "a file count that differs",
        () =>
          concat(
            header,
            item,
            exportEndLine({ files: 2, bytes: item.byteLength, sha256: sha(item) }),
          ),
      ],
      [
        "a byte count that differs",
        () => concat(header, item, exportEndLine({ files: 1, bytes: 1, sha256: sha(item) })),
      ],
      [
        "bytes after the end line",
        () =>
          concat(
            header,
            item,
            exportEndLine({ files: 1, bytes: item.byteLength, sha256: sha(item) }),
            body,
          ),
      ],
      [
        "bytes after an error reply",
        () =>
          concat(
            new TextEncoder().encode(
              `${JSON.stringify({
                protocol: "project-control",
                revision: 12,
                ok: false,
                error: {
                  code: "KST_PROJECT_HOST_OPERATION_FAILED",
                  reason: "session-state-failed",
                },
              })}\n`,
            ),
            item,
          ),
      ],
    ])(
      "refuses an archive %s with KST_CONTROL_PROTOCOL_INVALID incomplete-stream",
      async (_label, reply) => {
        await expect(
          exportControl(located, channelAnswering(reply()), request),
        ).rejects.toMatchObject({
          code: "KST_CONTROL_PROTOCOL_INVALID",
          repair: { params: { reason: "incomplete-stream" } },
        });
      },
    );

    it("refuses an archive whose connection closed before it ended", async () => {
      const reply = concat(
        header,
        item,
        exportEndLine({ files: 1, bytes: item.byteLength, sha256: sha(item) }),
      );
      await expect(
        exportControl(located, channelAnswering(reply, false), request),
      ).rejects.toMatchObject({
        code: "KST_CONTROL_CONNECTION_FAILED",
        repair: { params: { reason: "read-failed" } },
      });
    });

    it("refuses a header that is not a reply frame coded, never with an uncoded error", async () => {
      await expect(
        exportControl(located, channelAnswering(new TextEncoder().encode("[1]\n")), request),
      ).rejects.toMatchObject({ code: "KST_CONTROL_PROTOCOL_INVALID" });
    });

    it("rethrows an error line as the service process's coded refusal", async () => {
      const reply = concat(
        header,
        item,
        exportErrorLine({
          code: "KST_PROJECT_HOST_OPERATION_FAILED",
          reason: "session-state-failed",
        }),
      );
      await expect(exportControl(located, channelAnswering(reply), request)).rejects.toMatchObject({
        code: "KST_PROJECT_HOST_OPERATION_FAILED",
        repair: { params: { reason: "session-state-failed" } },
      });
    });
  });

  it("refuses coded when the release's install-script policy is missing, through both paths", async () => {
    // A source checkout has no release-metadata.json.
    await expect(releaseEjectPolicy()).rejects.toMatchObject({
      code: "KST_INSTALLED_PACKAGE_MISSING",
      repair: {
        id: "regenerate-project-installation",
        params: { reason: "declared-input-missing", subject: "karst/release-metadata.json" },
      },
    });
    const missing = async (): Promise<ReleaseEjectPolicyV1> => {
      throw missingInstalledInput("declared-input-missing", "karst/release-metadata.json");
    };
    const exported = await createProjectExporter(
      missing,
      recordingRunner(),
    )({
      history: reader(),
      request: { name: "app" },
      projectRoot: "/",
    });
    expect(exported).toMatchObject({
      outcome: "refused",
      diagnostics: [
        {
          code: "KST_INSTALLED_PACKAGE_MISSING",
          repair: { id: "regenerate-project-installation" },
        },
      ],
    });
    // Helm's Export probe reports the same refusal without exporting.
    const unavailable = {
      available: false,
      diagnostic: (exported as { diagnostics: readonly unknown[] }).diagnostics[0],
    };
    expect(await createProjectExportPort(missing).availability()).toEqual(unavailable);
    expect(await createProjectExportPort(releaseEjectPolicy).availability()).toEqual(unavailable);
    expect(await createProjectExportPort(async () => RELEASE).availability()).toEqual({
      available: true,
    });

    const selected = await project();
    const errors: string[] = [];
    let opened = 0;
    const out = join(await temporary("karst-native-policy-"), "app");
    expect(
      await runEjectCli(
        [out, "--native"],
        dependencies(selected.root, errors, {
          releasePolicy: missing,
          openHistory: async () => {
            opened += 1;
            return reader();
          },
        }),
      ),
    ).toBe(1);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(
      /^KST_INSTALLED_PACKAGE_MISSING eject needs the release's package-manager policy/u,
    );
    expect(opened).toBe(0);
    expect(existsSync(out)).toBe(false);
  });

  it("reads the release's font only for a native eject: a portable one runs without it", async () => {
    let reads = 0;
    const fontless = async (): Promise<ReleaseEjectPolicyV1> => ({
      ...RELEASE,
      sansFont: () => {
        reads += 1;
        throw missingInstalledInput(
          "declared-input-missing",
          "karst/frozen/project-browser/sans-font",
        );
      },
    });
    const selected = await project();
    const errors: string[] = [];
    const parent = await temporary("karst-fontless-");
    const portable = join(parent, "portable");
    // A registry `karst`, so the portable tree needs no release archive; it still reads the policy.
    const version = `0.0.0-dev.g${"0".repeat(40)}`;
    const registry = loaded(undefined, undefined, undefined, [
      {
        path: "package-lock.json",
        bytes: encoded('{\n  "lockfileVersion": 3,\n  "packages": { "": {} }\n}\n'),
      },
      {
        path: "package.json",
        bytes: encoded(projectManifest("portable-app", version, "npm", "12.0.2", ALLOW_BUILDS)),
      },
    ]);
    let policies = 0;
    expect(
      await runEjectCli(
        [portable],
        dependencies(selected.root, errors, {
          releasePolicy: async () => {
            policies += 1;
            return fontless();
          },
          openHistory: async () => reader(registry),
        }),
      ),
      errors.join("\n"),
    ).toBe(0);
    expect(policies).toBe(1);
    expect(reads).toBe(0);
    expect((await admitEjectV5(portable)).ok).toBe(true);
    expect(existsSync(join(portable, "karst/fonts"))).toBe(false);

    // A native eject refuses before history opens, through the command and the service process.
    let opened = 0;
    const native = join(parent, "native");
    expect(
      await runEjectCli(
        [native, "--native"],
        dependencies(selected.root, errors, {
          releasePolicy: fontless,
          openHistory: async () => {
            opened += 1;
            return reader();
          },
        }),
      ),
    ).toBe(1);
    expect(errors.at(-1)).toMatch(
      /^KST_INSTALLED_PACKAGE_MISSING eject needs the release's catalog font; karst\/frozen\/project-browser\/sans-font is unavailable/u,
    );
    expect(opened).toBe(0);
    expect(existsSync(native)).toBe(false);
    expect(await createProjectExportPort(fontless).availability()).toMatchObject({
      available: false,
      diagnostic: { code: "KST_INSTALLED_PACKAGE_MISSING" },
    });
  });

  it("reads the release's runtime archive only for a runtime-archive export, refusing coded without it", async () => {
    let reads = 0;
    const archiveless = async (): Promise<ReleaseEjectPolicyV1> => ({
      ...RELEASE,
      runtimeArchive: async () => {
        reads += 1;
        throw missingInstalledInput("declared-input-missing", "karst/runtime/karst.tgz");
      },
    });
    // Helm's Export probe never reads the archive.
    expect(await createProjectExportPort(archiveless).availability()).toEqual({ available: true });
    expect(reads).toBe(0);
    const runner = recordingRunner();
    expect(
      await createProjectExporter(
        archiveless,
        runner,
      )({
        history: reader(),
        request: { name: "app" },
        projectRoot: "/",
      }),
    ).toMatchObject({
      outcome: "refused",
      diagnostics: [
        {
          code: "KST_INSTALLED_PACKAGE_MISSING",
          message: expect.stringMatching(
            /^eject needs the release's runtime archive; karst\/runtime\/karst\.tgz is unavailable/u,
          ),
        },
      ],
    });
    expect(runner.runs).toEqual([]);

    // The command refuses before history opens; a portable eject never reads the archive.
    const selected = await project();
    const errors: string[] = [];
    let opened = 0;
    const parent = await temporary("karst-archiveless-");
    const version = `0.0.0-dev.g${"0".repeat(40)}`;
    const registry = loaded(undefined, undefined, undefined, [
      {
        path: "package-lock.json",
        bytes: encoded('{\n  "lockfileVersion": 3,\n  "packages": { "": {} }\n}\n'),
      },
      {
        path: "package.json",
        bytes: encoded(projectManifest("portable-app", version, "npm", "12.0.2", ALLOW_BUILDS)),
      },
    ]);
    const cli = (...args: string[]) =>
      runEjectCli(
        args,
        dependencies(selected.root, errors, {
          releasePolicy: archiveless,
          openHistory: async () => {
            opened += 1;
            return reader(registry);
          },
        }),
      );
    expect(await cli(join(parent, "native"), "--native")).toBe(1);
    expect(errors.at(-1)).toMatch(
      /^KST_INSTALLED_PACKAGE_MISSING eject needs the release's runtime archive/u,
    );
    expect(opened).toBe(0);
    expect(existsSync(join(parent, "native"))).toBe(false);
    expect(reads).toBe(2);
    expect(await cli(join(parent, "portable")), errors.join("\n")).toBe(0);
    expect(reads).toBe(2);
    expect(existsSync(join(parent, "portable", EJECT_RUNTIME_ARCHIVE_PATH))).toBe(false);
  });

  it("opens history itself when no service process answers, and parses --native strictly", async () => {
    const selected = await project();
    const errors: string[] = [];
    let opened = 0;
    const runner = recordingRunner();
    const cli = (...args: string[]) =>
      runEjectCli(
        args,
        dependencies(selected.root, errors, {
          openHistory: async () => {
            opened += 1;
            return reader(loaded(undefined, undefined, undefined, NPM_DEPENDENCIES));
          },
          processRunner: runner,
        }),
      );
    const out = join(await temporary("karst-native-stopped-"), "app");
    expect(await cli(out, "--native"), errors.join("\n")).toBe(0);
    expect(opened).toBe(1);
    const admitted = await admitEjectV5(out);
    expect(admitted.ok).toBe(true);
    expect(existsSync(join(out, "README.md"))).toBe(true);
    // npm writes only its lockfile; the native tree takes the runtime archive, not the release's.
    expect(runner.runs.map((run) => [run.command, run.args])).toEqual([
      ["npm", ["install", "--package-lock-only", "--ignore-scripts", "--no-audit", "--no-fund"]],
    ]);
    expect(new Uint8Array(await readFile(join(out, EJECT_RUNTIME_ARCHIVE_PATH)))).toEqual(
      RUNTIME_ARCHIVE,
    );
    expect(existsSync(join(out, ".karst-release/karst.tgz"))).toBe(false);

    // A failed manager run writes nothing.
    const failed = join(out, "..", "failed");
    expect(
      await runEjectCli(
        [failed, "--native"],
        dependencies(selected.root, errors, {
          openHistory: async () => reader(),
          processRunner: recordingRunner(1),
        }),
      ),
    ).toBe(1);
    expect(errors.at(-1)).toMatch(
      /^KST_EJECT_INTEGRITY_FAILED native export could not record its server packages: pnpm install --lockfile-only/u,
    );
    expect(existsSync(failed)).toBe(false);

    errors.length = 0;
    // `--karst-compatible` needs `--native`; `--runtime-url` is no option.
    expect(await cli(join(out, "..", "a"), "--karst-compatible")).toBe(2);
    expect(
      await cli(
        join(out, "..", "b"),
        "--native",
        "--runtime-url",
        "https://example.test/karst.tgz",
      ),
    ).toBe(2);
    expect(errors).toHaveLength(2);
    expect(errors.every((message) => message.endsWith(EJECT_USAGE))).toBe(true);
    expect(opened).toBe(1);
  });

  describe("--karst-compatible", () => {
    // Formatted unusually: the export carries these bytes, not a re-serialization. Its admission
    // configuration is the fixture revisions' (`DEFAULT_ADMISSION_CONFIGURATION_V1`).
    const CONFIG =
      '{\n    "data": { "database": { "kind": "pglite" } },\n' +
      '    "agent": { "protocols": ["patch"] },\n' +
      '    "execution": { "defaultExecutor": "esm" }\n}\n\n';
    const ARCHIVE = Uint8Array.of(1, 2, 3);
    const DRIZZLE = "1.0.0-rc.5";
    const CHECKED: ReleaseEjectPolicyV1 = {
      ...RELEASE,
      packages: { packages: { karst: "0.0.1", "drizzle-orm": DRIZZLE }, pins: [], patches: [] },
    };
    /** A pnpm lockfile holding the release's packages, with each extra `drizzle-orm` snapshot. */
    const releaseLock = (extraDrizzle = "", integrity = ARCHIVE) => `lockfileVersion: '9.0'

importers:

  .:
    dependencies:
      drizzle-orm:
        specifier: ${DRIZZLE}
        version: ${DRIZZLE}
      karst:
        specifier: ${LOCAL_KARST}
        version: ${LOCAL_KARST}

packages:

  drizzle-orm@${DRIZZLE}:
    resolution: {integrity: sha512-test}

  karst@${LOCAL_KARST}:
    resolution: {integrity: sha512-${createHash("sha512").update(integrity).digest("base64")}, tarball: ${LOCAL_KARST}}
    version: 0.0.0

snapshots:

  drizzle-orm@${DRIZZLE}: {}
${extraDrizzle}
  karst@${LOCAL_KARST}: {}
`;
    /** `drizzle-orm` under a second peer context: KST_RELEASE_PACKAGE_ENTRY_INVALID (`duplicate`). */
    const DUPLICATED = releaseLock(`\n  drizzle-orm@${DRIZZLE}(pg@8.22.0): {}\n`);
    const revision = (admission: AdmissionConfigurationV1 = DEFAULT_ADMISSION_CONFIGURATION_V1) =>
      loaded(undefined, undefined, admission, [
        PNPM_DEPENDENCIES[0]!,
        { path: "pnpm-lock.yaml", bytes: encoded(releaseLock()) },
      ]);
    const OTHER_ADMISSION: AdmissionConfigurationV1 = {
      ...DEFAULT_ADMISSION_CONFIGURATION_V1,
      ssr: true,
      interpreterProfile: "strict",
    };

    async function compatibleProject() {
      const selected = await project();
      await writeFile(join(selected.root, "karst.config.json"), CONFIG);
      await mkdir(join(selected.root, ".karst-release"));
      await writeFile(join(selected.root, ".karst-release/karst.tgz"), ARCHIVE);
      return validateProjectRoot(selected.root, nodeProjectRootFileSystem);
    }

    /**
     * A manager stand-in that writes `recorded`, or removes the lockfile on null, and notes whether
     * the stage holds the archive.
     */
    function recordingManager(recorded: string | null = releaseLock()) {
      const seen = { archive: [] as boolean[] };
      const runner: ProcessRunner = {
        run: async (_command, _args, cwd) => {
          seen.archive.push(existsSync(join(cwd, ".karst-release/karst.tgz")));
          if (recorded === null) await rm(join(cwd, "pnpm-lock.yaml"));
          else await writeFile(join(cwd, "pnpm-lock.yaml"), recorded);
          return { exitCode: 0 };
        },
      };
      return { runner, seen };
    }

    async function treeOf(dir: string): Promise<Record<string, string>> {
      const entries = await readdir(dir, { recursive: true, withFileTypes: true });
      const files = await Promise.all(
        entries
          .filter((entry) => !entry.isDirectory())
          .map(async (entry) => {
            const path = join(entry.parentPath, entry.name);
            return [relative(dir, path), (await readFile(path)).toString("base64")] as const;
          }),
      );
      return Object.fromEntries(files.sort(([left], [right]) => (left < right ? -1 : 1)));
    }

    it("keeps the accepted karst and writes the project's configuration and a lockfile that passes the release check", async () => {
      const selected = await compatibleProject();
      const errors: string[] = [];
      const out = join(await temporary("karst-compatible-"), "app");
      const manager = recordingManager();
      expect(
        await runEjectCli(
          [out, "--native", "--karst-compatible"],
          dependencies(selected.root, errors, {
            releasePolicy: async () => CHECKED,
            openHistory: async () => reader(revision()),
            processRunner: manager.runner,
          }),
        ),
        errors.join("\n"),
      ).toBe(0);
      expect(JSON.parse(await readFile(join(out, "package.json"), "utf8")).dependencies.karst).toBe(
        LOCAL_KARST,
      );
      // The manager run sees the archive the `file:` dependency names, and it stays in the tree.
      expect(manager.seen.archive).toEqual([true]);
      expect(new Uint8Array(await readFile(join(out, ".karst-release/karst.tgz")))).toEqual(
        ARCHIVE,
      );
      const lockfile = new Uint8Array(await readFile(join(out, "pnpm-lock.yaml")));
      expect(text(lockfile)).toBe(releaseLock());
      expect(checkAcceptedLockfile({ "pnpm-lock.yaml": lockfile }, CHECKED.packages)).toEqual({
        ok: true,
        karstArchiveIntegrity: `sha512-${createHash("sha512").update(ARCHIVE).digest("base64")}`,
      });
      expect(await readFile(join(out, "karst.config.json"), "utf8")).toBe(CONFIG);
      // `eject.json` lists the configuration and the bytes the manager recorded.
      const admitted = await admitEjectV5(out);
      if (!admitted.ok) throw new Error(JSON.stringify(admitted.diagnostics));
      const scaffolding = admitted.manifest.native!.scaffolding.map((row) => row.path);
      expect(scaffolding).toContain("karst.config.json");
      expect(scaffolding).toContain("pnpm-lock.yaml");
      // Karst runs in this tree, so it keeps every release patch, host hooks and Pi included.
      expect(scaffolding).toEqual(
        expect.arrayContaining(RELEASE_PATCHES.map((patch) => patch.path)),
      );
      const note = await readFile(join(out, "README.md"), "utf8");
      expect(note).toContain("`pnpm exec karst start` reopens this tree in Karst as a new project");
      expect(note).toContain("`authoring.nativeFilesystem` set to `true`");
    });

    it("keeps an exact release version under npm, with no archive in the tree", async () => {
      const selected = await compatibleProject();
      const version = `0.0.0-dev.g${"0".repeat(40)}`;
      const errors: string[] = [];
      const out = join(await temporary("karst-compatible-npm-"), "app");
      expect(
        await runEjectCli(
          [out, "--native", "--karst-compatible"],
          dependencies(selected.root, errors, {
            openHistory: async () =>
              reader(
                loaded(undefined, undefined, undefined, [
                  {
                    path: "package-lock.json",
                    bytes: encoded('{\n  "lockfileVersion": 3,\n  "packages": { "": {} }\n}\n'),
                  },
                  {
                    path: "package.json",
                    bytes: encoded(
                      projectManifest("portable-app", version, "npm", "12.0.2", ALLOW_BUILDS),
                    ),
                  },
                ]),
              ),
          }),
        ),
        errors.join("\n"),
      ).toBe(0);
      expect(JSON.parse(await readFile(join(out, "package.json"), "utf8")).dependencies.karst).toBe(
        version,
      );
      expect(existsSync(join(out, ".karst-release"))).toBe(false);
      expect(await readFile(join(out, "karst.config.json"), "utf8")).toBe(CONFIG);
      expect(await readFile(join(out, "README.md"), "utf8")).toContain("`npx karst start`");
    });

    it("leaves a default export without configuration, on the runtime archive, and unchecked", async () => {
      const selected = await compatibleProject();
      const errors: string[] = [];
      const out = join(await temporary("karst-default-"), "app");
      // The default still records a lockfile. Its runtime archive entry fails the release check by
      // design (KST_RELEASE_PACKAGE_ENTRY_INVALID), and `karst start` is not its use, so this command does not check it.
      const manager = recordingManager(DUPLICATED);
      expect(
        await runEjectCli(
          [out, "--native"],
          dependencies(selected.root, errors, {
            releasePolicy: async () => CHECKED,
            openHistory: async () => reader(revision()),
            processRunner: manager.runner,
          }),
        ),
        errors.join("\n"),
      ).toBe(0);
      expect(existsSync(join(out, "karst.config.json"))).toBe(false);
      expect(JSON.parse(await readFile(join(out, "package.json"), "utf8")).dependencies.karst).toBe(
        RUNTIME_KARST,
      );
      // The tree holds the runtime archive, never the project's full release archive.
      expect(new Uint8Array(await readFile(join(out, EJECT_RUNTIME_ARCHIVE_PATH)))).toEqual(
        RUNTIME_ARCHIVE,
      );
      expect(existsSync(join(out, ".karst-release/karst.tgz"))).toBe(false);
      expect(await readFile(join(out, "pnpm-lock.yaml"), "utf8")).toBe(DUPLICATED);
      expect(await readFile(join(out, "README.md"), "utf8")).not.toContain("karst start");
    });

    it("writes the same tree through a live service process and offline, the archive included", async () => {
      const selected = await compatibleProject();
      const requests: unknown[] = [];
      const manager = recordingManager();
      const exporter = createProjectExporter(async () => CHECKED, manager.runner);
      const server = await liveServiceProcess(selected, (request) => {
        requests.push(request);
        return exporter({ history: reader(revision()), request, projectRoot: selected.root });
      });
      const parent = await temporary("karst-compatible-paths-");
      const errors: string[] = [];
      const run = (out: string, overrides: Partial<EjectCommandDependencies> = {}) =>
        runEjectCli(
          [out, "--native", "--karst-compatible", "--name", "app"],
          dependencies(selected.root, errors, {
            releasePolicy: async () => CHECKED,
            processRunner: manager.runner,
            ...overrides,
          }),
        );
      try {
        expect(await run(join(parent, "live")), errors.join("\n")).toBe(0);
      } finally {
        await server.close();
      }
      expect(requests).toEqual([{ name: "app", karstConfig: true }]);
      expect(
        await run(join(parent, "offline"), { openHistory: async () => reader(revision()) }),
        errors.join("\n"),
      ).toBe(0);
      expect(manager.seen.archive).toEqual([true, true]);
      const live = await treeOf(join(parent, "live"));
      expect(Object.keys(live)).toEqual(
        expect.arrayContaining([".karst-release/karst.tgz", "karst.config.json", "pnpm-lock.yaml"]),
      );
      expect(live).toEqual(await treeOf(join(parent, "offline")));
    });

    it("refuses a lockfile that would fail the release check, or none, writing nothing", async () => {
      const selected = await compatibleProject();
      const errors: string[] = [];
      const parent = await temporary("karst-compatible-lock-");
      const run = (out: string, recorded: string | null) =>
        runEjectCli(
          [join(parent, out), "--native", "--karst-compatible"],
          dependencies(selected.root, errors, {
            releasePolicy: async () => CHECKED,
            openHistory: async () => reader(revision()),
            processRunner: recordingManager(recorded).runner,
          }),
        );
      expect(await run("duplicated", DUPLICATED)).toBe(1);
      expect(errors.at(-1)).toMatch(
        /^KST_EJECT_PROJECT_NOT_EXPORTABLE the lockfile pnpm recorded .*KST_RELEASE_PACKAGE_ENTRY_INVALID/u,
      );
      expect(await run("absent", null)).toBe(1);
      expect(errors.at(-1)).toMatch(/^KST_EJECT_INTEGRITY_FAILED pnpm wrote no pnpm-lock.yaml/u);
      // Through a live service too; the empty parent shows no target or stage was left behind.
      const exporter = createProjectExporter(
        async () => CHECKED,
        recordingManager(DUPLICATED).runner,
      );
      const requests: unknown[] = [];
      const server = await liveServiceProcess(selected, (request) => {
        requests.push(request);
        return exporter({ history: reader(revision()), request, projectRoot: selected.root });
      });
      try {
        expect(await run("live", DUPLICATED)).toBe(1);
        expect(errors.at(-1)).toMatch(
          /^KST_EJECT_PROJECT_NOT_EXPORTABLE the lockfile pnpm recorded .*KST_RELEASE_PACKAGE_ENTRY_INVALID/u,
        );
        expect(requests).toEqual([{ name: expect.any(String), karstConfig: true }]);
      } finally {
        await server.close();
      }
      expect(await readdir(parent)).toEqual([]);
    });

    it("refuses a release archive in a runtime-archive export's live reply", async () => {
      const selected = await compatibleProject();
      const errors: string[] = [];
      const exporter = createProjectExporter(async () => CHECKED, recordingManager().runner);
      const server = await liveServiceProcess(selected, async (request) => {
        const reply = await exporter({
          history: reader(revision()),
          request,
          projectRoot: selected.root,
        });
        if (reply.outcome !== "exported") return reply;
        const unsolicited = { path: ".karst-release/karst.tgz", bytes: new Uint8Array([1]) };
        return {
          ...reply,
          files: (async function* () {
            yield* reply.files;
            yield unsolicited;
          })(),
        };
      });
      const parent = await temporary("karst-runtime-archive-reply-");
      try {
        const code = await runEjectCli(
          [join(parent, "out"), "--native"],
          dependencies(selected.root, errors, {
            releasePolicy: async () => CHECKED,
            processRunner: recordingManager().runner,
          }),
        );
        expect(code).toBe(1);
        expect(errors.at(-1)).toMatch(/^KST_EJECT_INTEGRITY_FAILED .*output-roster$/u);
      } finally {
        await server.close();
      }
      expect(await readdir(parent)).toEqual([]);
    });

    it("refuses a selected revision whose admission configuration differs from the file, naming the keys, through both paths", async () => {
      const selected = await compatibleProject();
      const other = revision(OTHER_ADMISSION);
      const parent = await temporary("karst-compatible-admission-");
      const errors: string[] = [];
      const manager = recordingManager();
      const refusal =
        /^KST_EJECT_CONFIGURATION_MISMATCH karst\.config\.json differs from the admission configuration of revision apr2_b3:[0-9a-f]+ in delivery\.ssr \(recorded (true|false|absent)\), execution\.interpreterProfile \(recorded "[a-z]+"\); nothing was written$/u;
      const selector = [
        "--revision",
        other.accepted.acceptedRevisionId,
        "--record",
        other.accepted.acceptedRecordId,
      ];
      const run = (out: string, ...extra: string[]) =>
        runEjectCli(
          [join(parent, out), "--native", "--karst-compatible", ...extra],
          dependencies(selected.root, errors, {
            releasePolicy: async () => CHECKED,
            openHistory: async () => reader(other),
            processRunner: manager.runner,
          }),
        );
      // Offline, for `--revision` and for the head alike.
      expect(await run("selected", ...selector)).toBe(1);
      expect(errors.at(-1)).toMatch(refusal);
      expect(await run("head")).toBe(1);
      expect(errors.at(-1)).toMatch(refusal);
      expect(existsSync(join(parent, "selected"))).toBe(false);
      expect(existsSync(join(parent, "head"))).toBe(false);

      const exporter = createProjectExporter(async () => CHECKED, manager.runner);
      const server = await liveServiceProcess(selected, (request) =>
        exporter({ history: reader(other), request, projectRoot: selected.root }),
      );
      try {
        expect(await run("live", ...selector)).toBe(1);
        expect(errors.at(-1)).toMatch(refusal);
        expect(existsSync(join(parent, "live"))).toBe(false);
      } finally {
        await server.close();
      }
      expect(manager.seen.archive).toEqual([]);
      // The typed repair names the keys.
      expect(
        await exporter({
          history: reader(other),
          request: { name: "app", karstConfig: true },
          projectRoot: selected.root,
        }),
      ).toMatchObject({
        outcome: "refused",
        diagnostics: [
          {
            code: "KST_EJECT_CONFIGURATION_MISMATCH",
            repair: {
              id: "align-eject-configuration",
              params: {
                keys: ["delivery.ssr", "execution.interpreterProfile"],
                recorded: {
                  "delivery.ssr": OTHER_ADMISSION.ssr ?? null,
                  "execution.interpreterProfile": OTHER_ADMISSION.interpreterProfile,
                },
              },
            },
          },
        ],
      });
    });

    it("refuses an absent or invalid file coded, never omitting it", async () => {
      const selected = await compatibleProject();
      const request = { name: "app", karstConfig: true } as const;
      const exporter = createProjectExporter(async () => CHECKED, recordingManager().runner);
      const exported = () =>
        exporter({ history: reader(revision()), request, projectRoot: selected.root });
      await writeFile(join(selected.root, "karst.config.json"), "{ not json");
      expect(await exported()).toMatchObject({
        outcome: "refused",
        diagnostics: [
          {
            code: "KST_CONFIGURATION_INVALID",
            message: expect.not.stringMatching(/^KST_CONFIGURATION_INVALID/u),
          },
        ],
      });
      // `karst eject` refuses at `validateProjectRoot` first; a file removed after that, or a
      // direct control request while the service runs, reaches the exporter and the writer.
      await rm(join(selected.root, "karst.config.json"));
      const missing = {
        code: "KST_PROJECT_ROOT_MISSING",
        repair: { id: "run-from-project-root", params: { marker: "karst.config.json" } },
      };
      expect(await exported()).toMatchObject({ outcome: "refused", diagnostics: [missing] });
      const out = join(await temporary("karst-compatible-absent-"), "app");
      expect(
        await ejectFromAcceptedHistory(reader(revision()), {
          name: "app",
          native: COMPATIBLE,
          release: async () => ({ ok: true, policy: CHECKED }),
          projectRoot: selected.root,
          processRunner: recordingManager().runner,
          outDir: out,
        }),
      ).toMatchObject({ ok: false, diagnostics: [missing] });
      expect(existsSync(out)).toBe(false);
      await expect(
        runEjectCli(
          [out, "--native", "--karst-compatible"],
          dependencies(selected.root, [], { openHistory: async () => reader(revision()) }),
        ),
      ).rejects.toMatchObject({ code: "KST_PROJECT_ROOT_MISSING" });
      expect(existsSync(out)).toBe(false);
    });

    it("parses the flag strictly, and takes the configuration bytes exactly when the options ask", async () => {
      const selected = await compatibleProject();
      const errors: string[] = [];
      const parent = await temporary("karst-compatible-usage-");
      const run = (out: string, ...flags: string[]) =>
        runEjectCli([join(parent, out), ...flags], dependencies(selected.root, errors));
      const url = "https://example.test/karst.tgz";
      expect(await run("a", "--native", "--karst-compatible", "--runtime-url", url)).toBe(2);
      expect(await run("b", "--karst-compatible")).toBe(2);
      expect(await run("c", "--runtime-url", url)).toBe(2);
      expect(errors).toHaveLength(3);
      expect(errors.every((message) => message === EJECT_USAGE)).toBe(true);
      expect(EJECT_USAGE).toContain("[--native [--karst-compatible] [--database sqlite|postgres]]");
      for (const out of ["a", "b", "c"]) expect(existsSync(join(parent, out))).toBe(false);

      await expect(eject(revision(), COMPATIBLE)).rejects.toThrow(TypeError);
      await expect(
        ejectAcceptedProjectV2({
          loaded: revision(),
          name: "app",
          stylesheet: null,
          release: RELEASE,
          native: NATIVE,
          karstConfig: encoded(CONFIG),
        }),
      ).rejects.toThrow(TypeError);
      // @ts-expect-error The configuration goes only with the accepted specifier.
      const onRuntimeArchive: NativeEjectOptionsV1 = { ...NATIVE, karstConfig: true };
      // @ts-expect-error The accepted specifier goes only with the configuration.
      const withoutConfig: NativeEjectOptionsV1 = { karst: "accepted" };
      expect([onRuntimeArchive, withoutConfig]).toHaveLength(2);
    });
  });
});

/** The generated `vite.config.ts`, on real Vite and Solid's real directive compiler. */
describe("commit directives in an exported app", () => {
  const ROUTE = `export async function POST() { "use autocommit"; return 1; }
export const PUT = async () => { "use transaction"; return 2; };
export async function GET() { return 3; }
`;
  const FUNCTIONS = `export async function keep() { "use server"; "use autocommit"; return 1; }
export const whole = async () => { "use server"; "use transaction"; return 2; };
export async function plain() { "use server"; return 3; }
`;
  const ADDED_LATER = `"use server";
export async function added() { "use autocommit"; return 1; }
`;
  const plugin = fileURLToPath(
    new URL("../../browser-runtime/node_modules/@solidjs/vite-plugin", import.meta.url),
  );

  async function exportedRoot(
    commit?: "autocommit",
    database: "postgres" | "sqlite" = "postgres",
  ): Promise<string> {
    const sources = [
      { path: "src/App.tsx", kind: "module", text: APP },
      { path: "src/functions.ts", kind: "module", text: FUNCTIONS },
      { path: "src/routes/api/notes.ts", kind: "module", text: ROUTE },
    ];
    const result = await eject(
      loaded(sources, [], {
        ...DEFAULT_ADMISSION_CONFIGURATION_V1,
        routing: { directory: "src/routes", pages: "explicit" },
        ...(commit === undefined ? {} : { commit }),
      }),
      { ...NATIVE, database },
    );
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
    // `src/` stays the accepted bytes: the mode comes from the transform, never a rewrite.
    for (const file of sources) expect(text(result.files.get(file.path))).toBe(file.text);
    const root = await temporary("karst-eject-commit-modes-");
    for (const path of [
      "vite.config.ts",
      "karst/commit-modes.ts",
      "karst/read-grants.ts",
      "karst/authored-throws.ts",
      "karst/lucide-imports.ts",
      "karst/karst-dependencies.ts",
      "karst/db.server.ts",
      "karst/server-config.ts",
      "karst/middleware.ts",
      "karst/http-routes.ts",
      "karst/app.tsx",
      ...[...SANS_FONT_FIXTURE.keys()].map((file) => `karst/fonts/${file}`),
      ...sources.map((file) => file.path),
      ...(database === "sqlite" ? ["karst/db.cloudflare.ts", "karst/migrations.ts"] : []),
    ]) {
      const body = result.files.get(path);
      await mkdir(join(root, path, ".."), { recursive: true });
      await writeFile(join(root, path), typeof body === "string" ? body : body!);
    }
    await mkdir(join(root, "node_modules/karst"), { recursive: true });
    await writeFile(
      join(root, "node_modules/karst/package.json"),
      JSON.stringify({
        name: "karst",
        type: "module",
        exports: {
          "./db/postgres": "./standalone.js",
          "./db/sqlite": "./standalone.js",
          "./db/d1": "./d1.js",
          "./catalog": "./catalog.js",
        },
      }),
    );
    await writeFile(join(root, "node_modules/karst/catalog.js"), "export {};\n");
    await writeFile(
      join(root, "node_modules/karst/standalone.js"),
      "export const declareCommitMode = (target, commit) => globalThis.__exportCommitRows.push([target, commit]);\n" +
        "export const markAuthoredThrow = (value) => (globalThis.__exportThrows?.push(value), value);\n" +
        "export const registerAuthoredClass = (constructor) => globalThis.__exportClasses?.push(constructor);\n",
    );
    const real = await realpath(plugin);
    const peers = join(real, "../..");
    await mkdir(join(root, "node_modules/@solidjs"), { recursive: true });
    await mkdir(join(root, "node_modules/@tailwindcss"), { recursive: true });
    await symlink(real, join(root, "node_modules/@solidjs/vite-plugin"));
    await symlink(join(peers, "@solidjs/web"), join(root, "node_modules/@solidjs/web"));
    // The published package, which has the refresh runtime the plugin pre-bundles: the plugin's own
    // `solid-js` here is the repository's kernel. `karst` depends on the published package at the
    // pinned version; the store may also hold an older version no package links to.
    await symlink(
      await realpath(new URL("../../karst/node_modules/solid-js", import.meta.url)),
      join(root, "node_modules/solid-js"),
    );
    await symlink(join(peers, "vite"), join(root, "node_modules/vite"));
    await mkdir(join(root, "node_modules/@lucide"), { recursive: true });
    await symlink(
      await realpath(new URL("../../catalog/node_modules/@lucide/solid", import.meta.url)),
      join(root, "node_modules/@lucide/solid"),
    );
    await symlink(
      await realpath(
        new URL("../../browser-runtime/node_modules/@tailwindcss/vite", import.meta.url),
      ),
      join(root, "node_modules/@tailwindcss/vite"),
    );
    return root;
  }

  type Dev = {
    environments: {
      ssr: {
        runner: { import(url: string): Promise<Record<string, unknown>> };
        transformRequest(url: string): Promise<{ code: string } | null>;
      };
      client: { transformRequest(url: string): Promise<{ code: string } | null> };
    };
    close(): Promise<void>;
  };
  async function dev(root: string, mode?: string): Promise<Dev> {
    const { createServer } = (await import(
      pathToFileURL(join(root, "node_modules/vite/dist/node/index.js")).href
    )) as { createServer(config: unknown): Promise<Dev> };
    return createServer({
      root,
      configFile: join(root, "vite.config.ts"),
      ...(mode === undefined ? {} : { mode }),
      appType: "custom",
      logLevel: "silent",
      server: { middlewareMode: true, hmr: false, watch: null, ws: false },
    });
  }
  const realm = globalThis as unknown as { __exportCommitRows: [unknown, unknown][] };

  it("serves the app root's font stylesheet with each face at the export's own file", async () => {
    const root = await exportedRoot();
    const server = await dev(root);
    try {
      const { client } = server.environments;
      // The stylesheet first: transformed after the app root, whose imports this server leaves in
      // flight, it never resolved.
      const css = (await client.transformRequest("/karst/fonts/dm-sans.css"))?.code ?? "";
      expect((await client.transformRequest("/karst/app.tsx"))?.code).toContain(
        "/karst/fonts/dm-sans.css",
      );
      const urls = [...css.matchAll(/url\((?:\\?")?([^")\\]+)/gu)].map(([, url]) => url);
      expect(urls).toEqual([
        "/karst/fonts/dm-sans-latin-ext-wght-normal.woff2",
        "/karst/fonts/dm-sans-latin-wght-normal.woff2",
      ]);
      for (const url of urls) {
        expect(new Uint8Array(await readFile(join(root, url!)))).toEqual(
          SANS_FONT_FIXTURE.get(posix.basename(url!)),
        );
      }
    } finally {
      await server.close();
    }
  });

  it("imports each named Lucide icon from its own module; an import naming anything else stays on the barrel", async () => {
    const root = await exportedRoot();
    await writeFile(
      join(root, "src/icons.tsx"),
      'import { Plus, Trash2 as Bin, LucideCheck } from "@lucide/solid";\n' +
        'import {\n  type LucideProps,\n  ArrowUp01,\n} from "@lucide/solid/icons";\n' +
        'import { Icon, House } from "@lucide/solid";\n' +
        "export const props: LucideProps = {};\n" +
        "export default [Plus, Bin, LucideCheck, ArrowUp01, Icon, House];\n",
    );
    const server = await dev(root);
    try {
      const code =
        (await server.environments.client.transformRequest("/src/icons.tsx"))?.code ?? "";
      const imported = [...code.matchAll(/from "([^"]+)"/gu)].map(([, url]) =>
        url!.replace(/^.*\/@lucide\/solid\/dist\/source\//u, "").replace(/\?.*$/u, ""),
      );
      // `Trash2` and `LucideCheck` are aliases: the package's barrel names their icons' modules.
      expect(imported).toEqual(
        expect.arrayContaining([
          "icons/plus.jsx",
          "icons/trash.jsx",
          "icons/check.jsx",
          "icons/arrow-up-0-1.jsx",
          "lucide-solid.jsx",
        ]),
      );
      expect(imported.filter((url) => url === "lucide-solid.jsx")).toHaveLength(1);
      expect(imported.some((url) => url === "icons/house.jsx")).toBe(false);
    } finally {
      await server.close();
    }
  });

  it("pre-bundles at dev startup the karst entries the source imports", async () => {
    const vite = async (sources: Parameters<typeof loaded>[0]) => {
      const result = await eject(loaded(sources), NATIVE);
      if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
      return text(result.files.get("vite.config.ts"));
    };
    // A module that only a route reaches imports them: Vite's startup scan does not follow routes,
    // so without the list the first page load would pre-bundle them late and reload.
    expect(await vite([{ path: "src/routes/schema.ts", kind: "module", text: SCHEMA }])).toContain(
      '  optimizeDeps: { include: ["karst/db"] },\n',
    );
    expect(
      await vite([
        {
          path: "src/App.tsx",
          kind: "module",
          text: "export function App() {\n  return <main />;\n}\n",
        },
      ]),
    ).not.toContain("optimizeDeps");
  });

  it("resolves an import a pre-bundled chunk cannot resolve from where karst is installed", async () => {
    const root = await exportedRoot();
    type Resolved = { readonly id: string } | null;
    type Context = { resolve(source: string, importer: string | undefined): Promise<Resolved> };
    const { karstDependencies } = (await import(
      pathToFileURL(join(root, "karst/karst-dependencies.ts")).href
    )) as {
      karstDependencies(): {
        resolveId(
          this: Context,
          source: string,
          importer: string | undefined,
          options: object,
        ): Promise<Resolved>;
      };
    };
    const plugin = karstDependencies();
    const karst = await realpath(join(root, "node_modules/karst/catalog.js"));
    const deps = join(root, "node_modules/.vite/deps/chunk.js");
    const calls: [string, string | undefined][] = [];
    const context: Context = {
      resolve: async (source, importer) => {
        calls.push([source, importer]);
        return importer === karst ? { id: `${source} from karst` } : null;
      },
    };
    const resolve = (source: string, importer: string | undefined) =>
      plugin.resolveId.call(context, source, importer, {});
    expect(await resolve("@kobalte/core/button", deps)).toEqual({
      id: "@kobalte/core/button from karst",
    });
    expect(calls).toEqual([
      ["@kobalte/core/button", deps],
      ["@kobalte/core/button", karst],
    ]);
    // The project's own modules, relative imports and ids resolve as Vite resolves them.
    calls.length = 0;
    expect(await resolve("@kobalte/core/button", join(root, "src/App.tsx"))).toBeNull();
    expect(await resolve("./chunk-2.js", deps)).toBeNull();
    expect(await resolve("\0virtual", deps)).toBeNull();
    expect(calls).toEqual([]);
  });

  it("grants GET at import to a server function a component hands to query or GET", async () => {
    // Solid's handler answers a GET to `/_server/data/<id>` only for an id a `GET(...)` granted,
    // and one inside a component grants it only while the server renders that component, which a
    // client-mode server never does: each read would answer 405.
    const root = await exportedRoot();
    // The router's server half, as it declares a query: `query(fn)` grants `GET(fn)` when it runs.
    await mkdir(join(root, "node_modules/@solidjs/router"), { recursive: true });
    await writeFile(
      join(root, "node_modules/@solidjs/router/package.json"),
      JSON.stringify({
        name: "@solidjs/router",
        type: "module",
        exports: { solid: "./index.js", default: "./index.js" },
        peerDependencies: { "solid-js": "*" },
      }),
    );
    // Solid's Vite plugin keeps a Solid package its server build bundles, found from the root's dependencies.
    await writeFile(
      join(root, "package.json"),
      JSON.stringify({ name: "app", type: "module", dependencies: { "@solidjs/router": "*" } }),
    );
    await writeFile(
      join(root, "node_modules/@solidjs/router/index.js"),
      'import { GET } from "@solidjs/web/server-functions";\nexport const query = (fn) => GET(fn);\n',
    );
    await writeFile(
      join(root, "src/reads.ts"),
      `import { query } from "@solidjs/router";
import { GET } from "@solidjs/web/server-functions";
export function List() {
  const load = query(async (search: string) => { "use server"; return [search]; }, "list");
  const count = GET(async () => { "use server"; return 1; });
  const save = async (row: string) => { "use server"; return row; };
  const named = async () => { "use server"; return 2; };
  const listed = query(named, "named");
  return [load, count, save, listed];
}
`,
    );
    const server = await dev(root);
    realm.__exportCommitRows = [];
    try {
      const { runner } = server.environments.ssr;
      await runner.import("/src/reads.ts");
      const code = (await server.environments.ssr.transformRequest("/src/reads.ts"))?.code ?? "";
      const ids = [...code.matchAll(/registerServerReference\w*\)?\(\s*"([^"]+)"/gu)].map(
        ([, id]) => id!,
      );
      const id = (name: string) => ids.find((entry) => entry.startsWith(`List.${name}-`))!;
      expect(ids).toHaveLength(4);
      const functions = (await runner.import("@solidjs/web/server-functions/server")) as {
        handleServerFunctionRequest(request: Request): Promise<Response>;
      };
      // A granted read reaches dispatch, which needs the request event the app's server provides;
      // an ungranted one answers 405 before that.
      const status = async (name: string): Promise<number | "dispatched"> => {
        try {
          return (
            await functions.handleServerFunctionRequest(
              // As the page's own fetch sends it, so CSRF admits the request and the method decides.
              new Request(`http://app.test/_server/data/${encodeURIComponent(id(name))}`, {
                headers: { "sec-fetch-site": "same-origin" },
              }),
            )
          ).status;
        } catch (error) {
          if (/No request event provider/u.test((error as Error).message)) return "dispatched";
          throw error;
        }
      };
      expect(await status("load")).toBe("dispatched");
      expect(await status("count")).toBe("dispatched");
      // A function bound to a name, then handed to `query`.
      expect(await status("named")).toBe("dispatched");
      // A function no read declares stays POST-only.
      expect(await status("save")).toBe(405);
    } finally {
      await server.close();
    }
  });

  it("grants GET at import in the Cloudflare tab build too, which runs the same module", async () => {
    const root = await exportedRoot();
    const compilers = createRequire(new URL("../../client-compiler/package.json", import.meta.url));
    const babel = compilers("@babel/core") as TabBuildTools["babel"];
    const { build } = compilers("esbuild") as Pick<TabBuildTools, "build">;
    const server = await babel.transformAsync(
      `import { query } from "@solidjs/router";
import { GET } from "@solidjs/web/server-functions";
export function List() {
  const load = query(async (search) => { "use server"; return [search]; }, "list");
  const count = GET(async () => { "use server"; return 1; });
  const save = async (row) => { "use server"; return row; };
  const named = async () => { "use server"; return 2; };
  const listed = query(named, "named");
  return [load, count, save, listed];
}
`,
      {
        filename: "/build/src/reads.js",
        babelrc: false,
        configFile: false,
        plugins: [
          serverFunctionsPlugin(
            "server",
            "src/reads.js",
            "h",
            (d) => new Error(d),
            () => {},
          ),
        ],
      },
    );
    const transforms = await exportServerTransforms(
      { build, babel },
      (path) => (existsSync(join(root, path)) ? readFileSync(join(root, path), "utf8") : undefined),
      (message) => new Error(message),
    );
    const code = transforms(server!.code!, "src/reads.js");
    // Over stub runtimes that record each grant.
    const stubs: Record<string, string> = {
      "@solidjs/web/server-functions": `export const granted = [];
export const registerServerReference = (id, fn) => ({ id, fn });
export const createServerReference = (record) => Object.assign((...args) => record.fn(...args), { id: record.id });
export const GET = (fn) => { granted.push(fn.id); return fn; };`,
      "@solidjs/router": `export const query = (fn) => fn;`,
    };
    const bundled = await build({
      stdin: {
        contents: `${code}\nexport { granted as __granted } from "@solidjs/web/server-functions";`,
        resolveDir: root,
        loader: "js",
      },
      bundle: true,
      format: "esm",
      write: false,
      plugins: [
        {
          name: "stubs",
          setup(context) {
            context.onResolve({ filter: /^@solidjs\// }, (args) => ({
              path: args.path,
              namespace: "stub",
            }));
            context.onLoad({ filter: /.*/, namespace: "stub" }, (args) => ({
              contents: stubs[args.path]!,
              loader: "js",
            }));
          },
        },
      ],
    });
    const url = `data:text/javascript;base64,${Buffer.from(bundled.outputFiles![0]!.text).toString("base64")}`;
    const granted = [...((await import(url)) as { __granted: string[] }).__granted];
    expect(granted.sort()).toEqual(["List.count-h", "List.load-h", "List.named-h"]);
  });

  /** Server functions that fail as Karst classifies a throw (`markAuthoredThrow`). */
  const ANSWERS = `import { refuse, failPlainly } from "refusals";
import { requireDue } from "./rules.js";
class ValidationError extends Error { name = "ValidationError"; }
export class QuotaError extends ValidationError {}
export async function plain() { "use server"; throw new Error("A due date is required for tasks."); }
export async function subclass() { "use server"; throw new QuotaError("The project is full."); }
export async function engine() { "use server"; const row = undefined; return row.title; }
export async function typed() { "use server"; throw new TypeError("not a task"); }
export async function text() { "use server"; throw "A due date is required."; }
export async function diagnostic() { "use server"; throw Object.assign(new Error("for the model"), { code: "KST_EXAMPLE" }); }
export async function library() { "use server"; failPlainly(); }
export async function refused() { "use server"; try { refuse(); } catch (error) { throw error; } }
export async function caller() { "use server"; try { await plain(); } catch (error) { return [error instanceof Error, error.code ?? null, error.message]; } }
export async function ruled() { "use server"; requireDue(undefined); }
export async function comma() { "use server"; throw (new TypeError("first"), new Error("Pick a project first.")); }
`;
  /** An app module with no server function, which a server function imports. */
  const RULES = `export class RuleError extends Error {}
export function requireDue(due) {
  if (due === undefined) throw new RuleError("A due date is required.");
  return due;
}
`;

  it("answers a server function's own throw with its message in the Cloudflare tab build, as Karst does, and hides a code fault", async () => {
    const root = await exportedRoot(undefined, "sqlite");
    await mkdir(join(root, "db"), { recursive: true });
    await writeFile(join(root, "db/schema.ts"), "export const __karstCollectionDatabase = {};\n");
    const compilers = createRequire(new URL("../../client-compiler/package.json", import.meta.url));
    const babel = compilers("@babel/core") as TabBuildTools["babel"];
    const { build } = compilers("esbuild") as Pick<TabBuildTools, "build">;
    // Solid's directive pass, then the tree's server transforms, as the tab build runs them.
    const compiled = await babel.transformAsync(ANSWERS, {
      filename: "/build/src/answers.js",
      babelrc: false,
      configFile: false,
      plugins: [
        serverFunctionsPlugin(
          "server",
          "src/answers.js",
          "h",
          (d) => new Error(d),
          () => {},
        ),
      ],
    });
    const transforms = await exportServerTransforms(
      { build, babel },
      (path) => (existsSync(join(root, path)) ? readFileSync(join(root, path), "utf8") : undefined),
      (message) => new Error(message),
    );
    const code = transforms(compiled!.code!, "src/answers.js");
    await writeFile(join(root, "rules.js"), transforms(RULES, "src/rules.js"));
    // The Solid an export installs (the published `solid-js`), and the Worker's request scope over
    // Karst's own runtime: `karst/db/sqlite` is the Worker's database module, as the tab build
    // aliases it, whose `karst/db/d1` binds a database that holds nothing.
    const solid = await realpath(
      new URL("../../karst/node_modules/@solidjs/router", import.meta.url),
    );
    const scope = fileURLToPath(new URL("../../db/src/standalone-scope.ts", import.meta.url));
    await writeFile(
      join(root, "d1-scope.ts"),
      `import { installStandaloneEngine } from ${JSON.stringify(scope)};\n` +
        `export * from ${JSON.stringify(scope)};\n` +
        'export const connect = () => installStandaloneEngine({ statement: async () => [], begin: async () => { throw new Error("no transaction"); } }, "transaction");\n',
    );
    // A package's errors: a karst/db refusal (coded and safe for Solid) and a plain Error.
    const refusals =
      'export function refuse() { throw Object.assign(new Error("KST_UNIQUE_FIELD_CONFLICT: email is taken"), { code: "KST_UNIQUE_FIELD_CONFLICT", fault: "user", repair: { id: "x", params: { field: "email" } }, [Symbol.for("solid.SafeError")]: true }); }\n' +
      'export function failPlainly() { throw new Error("connection reset by peer"); }\n';
    const bundled = await build({
      stdin: {
        contents:
          `import "./karst/server-config.ts";\n${code}\n` +
          'export * as functions from "@solidjs/web/server-functions";\n' +
          'export { provideRequestEvent } from "@solidjs/web/storage";\n' +
          // A server-rendered first load: a page whose read calls `plain` directly, under the
          // generated entry's error boundary shape.
          'import { createComponent, createMemo, Errored } from "solid-js";\n' +
          'import { createRequestEvent, renderToStream } from "@solidjs/web";\n' +
          'import { provideRequestEvent as $provide } from "@solidjs/web/storage";\n' +
          "export const firstLoad = () => $provide(createRequestEvent(new Request('http://app.test/')), async () => await renderToStream(() => createComponent(Errored, {\n" +
          "  fallback: (error) => `[${error().message}]`,\n" +
          "  get children() { const due = createMemo(async () => plain()); return createComponent(() => `due ${due()}`, {}); },\n" +
          "})));\n",
        resolveDir: root,
        loader: "js",
      },
      bundle: true,
      format: "esm",
      platform: "node",
      write: false,
      logLevel: "silent",
      plugins: [
        {
          name: "worker",
          setup(context) {
            context.onResolve({ filter: /^(?:@solidjs\/web|solid-js)/ }, (args) =>
              args.pluginData === "solid"
                ? undefined
                : context.resolve(args.path, {
                    resolveDir: solid,
                    kind: args.kind,
                    pluginData: "solid",
                  }),
            );
            context.onResolve({ filter: /^karst\/db\/sqlite$/ }, () => ({
              path: join(root, "karst/db.cloudflare.ts"),
            }));
            context.onResolve({ filter: /^karst\/db\/d1$/ }, () => ({
              path: join(root, "d1-scope.ts"),
            }));
            context.onResolve({ filter: /^refusals$/ }, () => ({
              path: "refusals",
              namespace: "package",
            }));
            context.onLoad({ filter: /.*/, namespace: "package" }, () => ({
              contents: refusals,
              loader: "js",
            }));
          },
        },
      ],
    });
    const worker = join(root, "worker.mjs");
    await writeFile(worker, bundled.outputFiles![0]!.text);
    type Handler = (request: Request) => Promise<Response>;
    const { functions, provideRequestEvent, firstLoad } = (await import(
      pathToFileURL(worker).href
    )) as {
      functions: {
        configureServerFunctionsServer(config: object): void;
        handleServerFunctionRequest: Handler;
      };
      provideRequestEvent: unknown;
      firstLoad: () => Promise<string>;
    };
    // As the Worker's server-function handler configures it (`serverFunctionHandlerCode`).
    functions.configureServerFunctionsServer({ provideEvent: provideRequestEvent });
    // The page's client, as the export's browser build bundles it.
    const browser = await build({
      stdin: {
        contents: 'export * from "@solidjs/web/server-functions";\n',
        resolveDir: solid,
        loader: "js",
      },
      bundle: true,
      format: "esm",
      platform: "browser",
      write: false,
      logLevel: "silent",
    });
    await writeFile(join(root, "client.mjs"), browser.outputFiles![0]!.text);
    const client = (await import(pathToFileURL(join(root, "client.mjs")).href)) as {
      configureServerFunctionsClient(config: object): void;
      createServerReference(id: string): () => Promise<unknown>;
    };
    client.configureServerFunctionsClient({
      fetch: (url: string, init: RequestInit) => {
        const headers = new Headers(init.headers);
        headers.set("sec-fetch-site", "same-origin");
        return functions.handleServerFunctionRequest(
          new Request(`http://app.test${url}`, { ...init, headers }),
        );
      },
    });
    const { actionErrorText, errorStateMessage } =
      await import("../../catalog/src/solid/composite/failure-text.js");
    const failure = async (name: string) => {
      const error = await client
        .createServerReference(`${name}-h`)()
        .then(
          () => undefined,
          (rejected: unknown) => rejected,
        );
      return {
        message: (error as Error).message,
        code: (error as { code?: unknown }).code,
        read: errorStateMessage(error),
        write: actionErrorText(error),
      };
    };

    // A plain Error and an authored subclass show their message, on a write and in ErrorState.
    expect(await failure("plain")).toEqual({
      message: "A due date is required for tasks.",
      code: "KST_UNCAUGHT_THROW",
      read: "A due date is required for tasks.",
      write: "A due date is required for tasks.",
    });
    expect(await failure("subclass")).toEqual({
      message: "The project is full.",
      code: "KST_UNCAUGHT_THROW",
      read: "The project is full.",
      write: "The project is full.",
    });
    // A code fault, a thrown string, an Error with a diagnostic field and a package's Error stay hidden.
    for (const name of ["engine", "typed", "text", "diagnostic", "library"])
      expect(await failure(name), name).toEqual({
        message: "Internal Server Error",
        code: undefined,
        read: undefined,
        write: "The action failed.",
      });
    // A karst/db refusal arrives as it did, also rethrown by the app.
    expect(await failure("refused")).toMatchObject({
      code: "KST_UNIQUE_FIELD_CONFLICT",
      read: undefined,
      write: "Another record already has this email.",
    });
    // An app module without a server function counts as the app's own code.
    expect(await failure("ruled")).toMatchObject({
      code: "KST_UNCAUGHT_THROW",
      read: "A due date is required.",
      write: "A due date is required.",
    });
    // `throw a, b` throws `b`.
    expect(await failure("comma")).toMatchObject({
      code: "KST_UNCAUGHT_THROW",
      read: "Pick a project first.",
    });
    // On a server-rendered first load the boundary's fallback, and the error it hands the client
    // to hydrate, carry the answer a navigation's read gets.
    const html = await firstLoad();
    expect(html).toContain("[A due date is required for tasks.]");
    const hydration: Record<string, unknown> & { Promise: PromiseConstructor } = {
      _$HY: { r: {} },
      Error,
      Promise,
    };
    hydration.self = hydration;
    for (const [, script] of html.matchAll(/<script>([\s\S]*?)<\/script>/gu))
      runInNewContext(script!, hydration);
    const values = Object.values((hydration._$HY as { r: object }).r);
    // The boundary's rejected read, which the page's hydration takes over.
    for (const value of values) if (value instanceof hydration.Promise) value.catch(() => {});
    const hydrated = values.find((value) => value instanceof Error);
    expect(errorStateMessage(hydrated)).toBe((await failure("plain")).read);
    expect(hydrated).toMatchObject({ code: "KST_UNCAUGHT_THROW" });
    // A direct call from another server function catches the thrown Error itself.
    expect(await client.createServerReference("caller-h")()).toEqual([
      true,
      null,
      "A due date is required for tasks.",
    ]);
  }, 60_000);

  /**
   * A CRM app as its export holds it: the empty starter with an AppShell placed around the
   * render prop's `Errored`, a customers page in the shape the CollectionPage and RecordList
   * templates print, and a pipeline page whose server read throws on purpose.
   */
  const CRM_SHELL = `import type { JSX } from "@solidjs/web";
import { useLocation } from "@solidjs/router";
import { AppNav } from "karst/catalog";

/** @template-instance i:kcafe000001 r:00000000000000000000000000000001 */
export function AppShell(props: { readonly children?: JSX.Element }) {
  return (
    <div class="flex min-h-svh flex-col bg-background md:flex-row">
      <a href="#app-content" rel="external" class="fixed top-3 left-3 z-50 -translate-y-20">
        Skip to content
      </a>
      <AppShellNavigation />
      <div id="app-content" tabindex="-1" class="min-w-0 flex-1 outline-none">
        {props.children}
      </div>
    </div>
  );
}
/** @template-instance-member i:kcafe000001 c:navigation 0 */
function AppShellNavigation() {
  const location = useLocation();
  return (
    <AppNav title="Acme CRM" items={[{ label: "Home", href: "/" }, { label: "Customers", href: "/customers" }, { label: "Pipeline", href: "/pipeline" }]} currentPath={() => location.pathname} />
  );
}
`;
  const CRM_HOME = `export default function Home() {
  return <main><h1>Welcome back</h1></main>;
}
`;
  const CRM_CUSTOMERS = `import { Title } from "@solidjs/meta";
import { query, useLocation, useSearchParams } from "@solidjs/router";
import { RecordListView, pageTitle, recordHref } from "karst/catalog";
import { filterBarWhere } from "karst/catalog/logic";
import { count, find } from "karst/db";
import { withLiveRefresh } from "karst/reactive-data";

/** @template-instance i:kcafe000002 r:00000000000000000000000000000002 */
export default function CustomersPage() {
  const location = useLocation();
  const pathname: () => string = () => location.pathname;
  return (
    <main class="mx-auto grid w-full max-w-screen-2xl grid-cols-1 gap-6 px-4 py-8 sm:px-6">
      <Title>{pageTitle("Customers")}</Title>
      <header class="flex min-w-0 flex-wrap items-center justify-between gap-3">
        <h1 class="min-w-0 truncate text-2xl font-semibold tracking-tight">Customers</h1>
      </header>
      <CustomersPageList pathname={pathname} />
    </main>
  );
}
/** @template-instance-member i:kcafe000002 c:list 0 */
function CustomersPageList(props: { pathname: () => string }) {
  const load = withLiveRefresh(
    query(async (search: string, filters: Readonly<Record<string, unknown>>) => {
      "use server";
      const barWhere = filterBarWhere(filters);
      const scoped = [{}, search === "" ? {} : { name: { contains: search } }];
      const rows = await find({ collection: "customers", where: { and: [...scoped, barWhere] } as {}, sort: [{ name: "asc" }], limit: null, labels: true });
      const total = Object.keys(barWhere).length === 0 ? undefined : await count({ collection: "customers", where: { and: scoped } as never });
      return { rows, total };
    }, "RecordList i:kcafe000002/c:list/0;"),
  );
  const searchQuery: () => string = () => "";
  const [searchParams, setSearchParams] = useSearchParams();
  const currentPath: () => string | undefined = props.pathname;
  return (
    <RecordListView
      page={(filters: Readonly<Record<string, unknown>>) => load(searchQuery(), filters)}
      searchParams={searchParams}
      onSearchParamsChange={setSearchParams}
      query={searchQuery}
      titleKey="name"
      columns={[{ key: "name", header: "Name" }, { key: "email", header: "Email" }]}
      sortKey="name"
      bulkActions={(selectedIds: () => readonly string[]) => <></>}
      titleHref={(row: Readonly<Record<string, unknown>> & { readonly id: string }) => recordHref("customers", row, currentPath())}
      rowButtons={(rowId: string, row: Readonly<Record<string, unknown>>) => <></>}
      rowActions={(rowId: string, row: Readonly<Record<string, unknown>>) => <></>}
      toolbarActions={<></>}
    />
  );
}
`;
  const CRM_PIPELINE = `import { query } from "@solidjs/router";
import { createMemo, Loading } from "solid-js";

const stages = query(async (): Promise<string[]> => {
  "use server";
  throw new Error("The pipeline is closed while the quarter is audited.");
}, "pipeline-stages");

export default function PipelinePage() {
  const loaded = createMemo(() => stages());
  return (
    <main>
      <h1>Pipeline</h1>
      <Loading fallback={<p>Loading...</p>}>
        <ul>{loaded().join(", ")}</ul>
      </Loading>
    </main>
  );
}
`;
  const CRM_ROWS = [
    { id: "c1", name: "Ada Lovelace", email: "ada@example.com" },
    { id: "c2", name: "Grace Hopper", email: "grace@example.com" },
  ];

  it("shows a failed read of an exported CRM page in ErrorState under its nav, retries a lost connection, and renders a later navigation", async () => {
    const root = await exportedRoot(undefined, "sqlite");
    await mkdir(join(root, "db"), { recursive: true });
    await writeFile(join(root, "db/schema.ts"), "export const __karstCollectionDatabase = {};\n");
    // The starter's entry, as the fill leaves it after placing an AppShell: the shell wraps the
    // render prop's body, so the `Errored` sits inside it and the nav outside.
    const starter = fileURLToPath(new URL("../../catalog/starters/empty/src/", import.meta.url));
    const entry = readFileSync(join(starter, "app.tsx"), "utf8");
    const placed = entry
      .replace(
        'import { Router } from "./router";',
        'import { Router } from "./router";\nimport { AppShell } from "./app-shell";',
      )
      .replace("{(props) => (\n          <Errored", "{(props) => (\n          <AppShell><Errored")
      .replace("</Errored>\n        )}", "</Errored></AppShell>\n        )}");
    expect(placed.match(/AppShell/gu)).toHaveLength(3);
    const files: Record<string, string> = {
      "src/App.tsx": placed,
      "src/app.css": "",
      "src/app-config.ts":
        'import type { AppConfig } from "karst/catalog";\n\nexport const app: AppConfig = { name: "Acme CRM" };\n',
      "src/router.ts": readFileSync(join(starter, "router.ts"), "utf8"),
      "src/app-shell.tsx": CRM_SHELL,
      "src/routes/index.tsx": CRM_HOME,
      "src/routes/customers.tsx": CRM_CUSTOMERS,
      "src/routes/pipeline.tsx": CRM_PIPELINE,
    };
    for (const [path, body] of Object.entries(files)) {
      await mkdir(join(root, path, ".."), { recursive: true });
      await writeFile(join(root, path), body);
    }
    const pages = pageRoutesOf(
      [
        ["src/routes/index.tsx", "/"],
        ["src/routes/customers.tsx", "/customers"],
        ["src/routes/pipeline.tsx", "/pipeline"],
      ].map(([file, path]) => ({
        file: file!,
        manifestPath: path!,
        id: path!,
        path: path!,
        parent: null,
        config: false,
      })),
      () => [{ name: "default", local: false }],
    );

    const compilers = createRequire(new URL("../../client-compiler/package.json", import.meta.url));
    const { build } = compilers("esbuild") as Pick<TabBuildTools, "build">;
    const karst = createRequire(new URL("../../karst/package.json", import.meta.url));
    const babel = karst("@babel/core") as TabBuildTools["babel"];
    const solidJsx = karst("@solidjs/babel-plugin") as unknown;
    const typescript = karst("@babel/preset-typescript") as unknown;
    const transforms = await exportServerTransforms(
      { build, babel },
      (path) => (existsSync(join(root, path)) ? readFileSync(join(root, path), "utf8") : undefined),
      (message) => new Error(message),
    );
    const jsx = (generate: "dom" | "ssr") => [
      solidJsx,
      {
        moduleName: "@solidjs/web",
        builtIns: [],
        wrapConditionals: true,
        contextToCustomElements: false,
        delegateEvents: true,
        hydratable: false,
        generate,
      },
    ];
    const babelRun = async (
      code: string,
      filename: string,
      plugins: unknown[],
      presets: unknown[] = [],
    ) =>
      (await babel.transformAsync(code, {
        filename,
        babelrc: false,
        configFile: false,
        parserOpts: { plugins: ["jsx"] },
        plugins,
        presets,
      }))!.code!;
    /** A project module as the tab build compiles it for `target`. */
    const compileApp = async (path: string, target: "client" | "server"): Promise<string> => {
      const tree = relative(root, path);
      const source = readFileSync(path, "utf8");
      const plugins: unknown[] = [];
      if (source.includes('"use server"'))
        plugins.push(
          serverFunctionsPlugin(
            target,
            tree,
            createHash("sha256").update(tree).digest("hex").slice(0, 8),
            (detail) => new Error(detail),
            () => {},
          ),
        );
      if (path.endsWith("x")) plugins.push(jsx(target === "client" ? "dom" : "ssr"));
      const code = await stripTypes({ build }, source, path);
      const compiled = plugins.length === 0 ? code : await babelRun(code, path, plugins);
      return target === "server" ? transforms(compiled, tree) : compiled;
    };
    const isApp = (path: string) => path.startsWith(`${root}/`) && !path.includes("/node_modules/");

    // The Worker: the export's server-function handler over the pages' server functions, with the
    // export's server configuration. A page's UI imports are never rendered there (client mode).
    const solid = await realpath(
      new URL("../../karst/node_modules/@solidjs/router", import.meta.url),
    );
    const karstPackage = fileURLToPath(new URL("../../karst/", import.meta.url));
    const reactiveData = join(karstPackage, "src/exports/reactive-data/index.ts");
    const catalogLogic = join(karstPackage, "src/exports/catalog/logic.ts");
    const scope = fileURLToPath(new URL("../../db/src/standalone-scope.ts", import.meta.url));
    await writeFile(
      join(root, "d1-scope.ts"),
      `import { installStandaloneEngine } from ${JSON.stringify(scope)};\n` +
        `export * from ${JSON.stringify(scope)};\n` +
        'export const connect = () => installStandaloneEngine({ statement: async () => [], begin: async () => { throw new Error("no transaction"); } }, "transaction");\n',
    );
    const serverStubs: Record<string, string> = {
      "karst/db":
        "export const find = async () => globalThis.__crmRows;\nexport const count = async () => globalThis.__crmRows.length;\n",
      "karst/catalog":
        "export const RecordListView = () => null;\nexport const pageTitle = (title) => title;\nexport const recordHref = () => undefined;\n",
      "@solidjs/meta": "export const Title = () => null;\n",
    };
    const worker = await build({
      stdin: {
        contents:
          'import "./karst/server-config.ts";\nimport "./src/routes/customers.tsx";\nimport "./src/routes/pipeline.tsx";\n' +
          'export * as functions from "@solidjs/web/server-functions";\n' +
          'export { provideRequestEvent } from "@solidjs/web/storage";\n',
        resolveDir: root,
        loader: "js",
      },
      bundle: true,
      format: "esm",
      platform: "node",
      write: false,
      logLevel: "silent",
      plugins: [
        {
          name: "worker",
          setup(context) {
            context.onResolve({ filter: /^(?:@solidjs\/web|solid-js)/ }, (args) =>
              args.pluginData === "solid"
                ? undefined
                : context.resolve(args.path, {
                    resolveDir: solid,
                    kind: args.kind,
                    pluginData: "solid",
                  }),
            );
            context.onResolve({ filter: /^@solidjs\/router/ }, (args) =>
              args.pluginData === "router"
                ? undefined
                : context.resolve(args.path, {
                    resolveDir: karstPackage,
                    kind: args.kind,
                    pluginData: "router",
                  }),
            );
            context.onResolve({ filter: /^karst\/db\/sqlite$/ }, () => ({
              path: join(root, "karst/db.cloudflare.ts"),
            }));
            context.onResolve({ filter: /^karst\/db\/d1$/ }, () => ({
              path: join(root, "d1-scope.ts"),
            }));
            context.onResolve({ filter: /^karst\/reactive-data$/ }, () => ({ path: reactiveData }));
            context.onResolve({ filter: /^karst\/catalog\/logic$/ }, () => ({
              path: catalogLogic,
            }));
            context.onResolve(
              { filter: /^(?:karst\/db|karst\/catalog|@solidjs\/meta)$/ },
              (args) => ({
                path: args.path,
                namespace: "stub",
              }),
            );
            context.onLoad({ filter: /.*/, namespace: "stub" }, (args) => ({
              contents: serverStubs[args.path]!,
              loader: "js",
            }));
            context.onLoad({ filter: /\/src\/.*\.tsx?$/ }, async (args) =>
              isApp(args.path)
                ? { contents: await compileApp(args.path, "server"), loader: "js" }
                : undefined,
            );
          },
        },
      ],
    });
    await writeFile(join(root, "worker.mjs"), worker.outputFiles![0]!.text);
    const { functions, provideRequestEvent } = (await import(
      pathToFileURL(join(root, "worker.mjs")).href
    )) as {
      functions: {
        configureServerFunctionsServer(config: object): void;
        handleServerFunctionRequest(request: Request): Promise<Response>;
      };
      provideRequestEvent: unknown;
    };
    functions.configureServerFunctionsServer({ provideEvent: provideRequestEvent });
    (globalThis as { __crmRows?: unknown }).__crmRows = CRM_ROWS;

    // The page: the generated client entry and its error boundary, the file routes, the
    // server-function client the build stamps, the app and the catalog, on stock Solid.
    const catalogPackage = fileURLToPath(new URL("../../catalog/", import.meta.url));
    const fromSolid = createRequire(join(karstPackage, "node_modules/solid-js/package.json"));
    const solidPackages: Record<string, string> = {
      "solid-js": await realpath(join(karstPackage, "node_modules/solid-js")),
      "@solidjs/signals": dirname(fromSolid.resolve("@solidjs/signals/package.json")),
      "@solidjs/router": await realpath(join(karstPackage, "node_modules/@solidjs/router")),
      "@solidjs/web": await realpath(join(catalogPackage, "node_modules/@solidjs/web")),
      "@solidjs/meta": await realpath(join(catalogPackage, "node_modules/@solidjs/meta")),
    };
    const browserFiles: Record<string, string> = {};
    for (const [specifier, directory] of Object.entries(solidPackages)) {
      const manifest = JSON.parse(readFileSync(join(directory, "package.json"), "utf8")) as {
        exports?: Record<string, unknown>;
      };
      const target = (entry: unknown): string | undefined => {
        if (typeof entry === "string") return entry;
        if (entry !== null && typeof entry === "object")
          for (const condition of ["browser", "import", "default"]) {
            const found = target((entry as Record<string, unknown>)[condition]);
            if (found !== undefined) return found;
          }
        return undefined;
      };
      for (const [subpath, exported] of Object.entries(manifest.exports ?? {})) {
        const found = subpath.includes("*") ? undefined : target(exported);
        if (found !== undefined)
          browserFiles[specifier + (subpath === "." ? "" : subpath.slice(1))] = join(
            directory,
            found,
          );
      }
    }
    // Each named `karst/catalog` import from the module that defines it, as the tab build maps it.
    const barrel = readFileSync(join(catalogPackage, "src/solid/index.ts"), "utf8");
    const catalogNames = [
      "AppNav",
      "ErrorState",
      "RecordListView",
      "pageTitle",
      "provideApp",
      "recordHref",
    ];
    const catalogModule = catalogNames
      .map((name) => {
        const from = new RegExp(`^export \\{ ${name} \\} from "([^"]+)";$`, "mu").exec(barrel)![1]!;
        return `export { ${name} } from ${JSON.stringify(join(catalogPackage, "src/solid", from))};`;
      })
      .join("\n");
    const appRoot = join(root, "karst/app.tsx");
    const virtual = async (id: string): Promise<string> => {
      if (id === ENTRY_CLIENT_ID)
        return babelRun(entryClientCode(true, appRoot), "entry.jsx", [jsx("dom")]);
      if (id === ERROR_BOUNDARY_ID)
        return babelRun(errorBoundaryCode, "boundary.jsx", [jsx("dom")]);
      if (id === "virtual:file-routes") return fileRoutesModuleCode(pages);
      if (id === "filesystem-routing/flags") return "export const serverRoutes = false;";
      if (id === "karst/catalog") return catalogModule;
      if (id.startsWith(PICK_PREFIX)) return pickModuleCode(id, (file) => join(root, file));
      return clientRuntimeCode(id.slice(CLIENT_RUNTIME_ID.length + 1), "build-1");
    };
    const RUNTIME = "@solidjs/web/server-functions";
    const page = await build({
      entryPoints: [ENTRY_CLIENT_ID],
      bundle: true,
      format: "iife",
      platform: "browser",
      write: false,
      logLevel: "silent",
      define: buildDefines({}, "client", false),
      plugins: [
        {
          name: "page",
          setup(context) {
            context.onResolve({ filter: /.*/ }, (args) => {
              const specifier = args.path;
              if (
                [
                  ENTRY_CLIENT_ID,
                  ERROR_BOUNDARY_ID,
                  "virtual:file-routes",
                  "filesystem-routing/flags",
                  "karst/catalog",
                ].includes(specifier) ||
                specifier.startsWith(PICK_PREFIX) ||
                specifier.startsWith(`${CLIENT_RUNTIME_ID}?`)
              )
                return { path: specifier, namespace: "virtual" };
              // The build's redirect: every import of the runtime but the stamped client's own.
              if (
                (specifier === RUNTIME || specifier === `${RUNTIME}/client`) &&
                !args.importer.startsWith(CLIENT_RUNTIME_ID) &&
                !args.importer.includes("/@solidjs/web/")
              )
                return { path: `${CLIENT_RUNTIME_ID}?${specifier}`, namespace: "virtual" };
              if (specifier === "karst/reactive-data") return { path: reactiveData };
              if (specifier.endsWith(".css")) return { path: specifier, namespace: "empty" };
              const file = browserFiles[specifier];
              return file === undefined ? undefined : { path: file };
            });
            context.onLoad({ filter: /.*/, namespace: "virtual" }, async (args) => ({
              contents: await virtual(args.path),
              loader: "js",
              resolveDir: root,
            }));
            context.onLoad({ filter: /.*/, namespace: "empty" }, () => ({
              contents: "",
              loader: "js",
            }));
            context.onLoad({ filter: /\.tsx?$/ }, async (args) => {
              if (isApp(args.path))
                return { contents: await compileApp(args.path, "client"), loader: "js" };
              if (!args.path.endsWith(".tsx")) return undefined;
              // The catalog's source, as the karst package ships it compiled.
              return {
                contents: await babelRun(
                  readFileSync(args.path, "utf8"),
                  args.path,
                  [jsx("dom")],
                  [[typescript, { isTSX: true, allExtensions: true }]],
                ),
                loader: "js",
              };
            });
          },
        },
      ],
    });

    const { JSDOM } = karst("jsdom") as {
      JSDOM: new (
        html: string,
        options: object,
      ) => { readonly window: Window & typeof globalThis & { eval(source: string): unknown } };
    };
    const dom = new JSDOM("<!doctype html><html><head></head><body></body></html>", {
      runScripts: "outside-only",
      url: "http://app.test/",
    });
    const window = dom.window;
    const network = { down: false, sent: 0 };
    // The page's timers run on the test's clock, which fake timers move.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      Object.assign(window, {
        setTimeout: (run: () => void, ms?: number) => setTimeout(run, ms),
        clearTimeout: (timer: ReturnType<typeof setTimeout>) => clearTimeout(timer),
        Request,
        Response,
        Headers,
        ReadableStream,
        TextEncoder,
        TextDecoder,
        matchMedia: (media: string) => ({
          matches: false,
          media,
          addEventListener: () => undefined,
          removeEventListener: () => undefined,
          addListener: () => undefined,
          removeListener: () => undefined,
        }),
        ResizeObserver: class {
          observe(): void {}
          unobserve(): void {}
          disconnect(): void {}
        },
        IntersectionObserver: class {
          observe(): void {}
          unobserve(): void {}
          disconnect(): void {}
          takeRecords(): unknown[] {
            return [];
          }
        },
        scrollTo: () => undefined,
        // The Worker's server-function endpoint, or no answer while the network is down.
        fetch: async (url: string, init: RequestInit) => {
          network.sent += 1;
          // A browser fetch rejects with the page's own TypeError.
          if (network.down) throw new window.TypeError("Failed to fetch");
          const headers = new Headers(init.headers);
          headers.set("sec-fetch-site", "same-origin");
          return functions.handleServerFunctionRequest(
            new Request(new URL(url, "http://app.test"), {
              method: init.method,
              headers,
              ...(init.body === undefined ? {} : { body: init.body }),
            }),
          );
        },
      });
      // jsdom's performance has no navigation entries, which Router's scroll restoration reads.
      Object.assign(window.performance, { getEntriesByType: () => [] });
      const errors: unknown[] = [];
      window.console.error = (...args: unknown[]) => errors.push(args);
      window.eval(page.outputFiles[0]!.text);
      const body = window.document.body;
      const settle = async () => {
        for (let i = 0; i < 20; i += 1) await vi.advanceTimersByTimeAsync(0);
      };
      const failed = () => body.querySelector('[data-slot="error-state"]');
      // AppNav's sidebar, outside the routed content.
      const NAV_LINKS = '[data-sidebar="sidebar"] a';
      const navLinks = () =>
        [...body.querySelectorAll(NAV_LINKS)].map((link) => link.textContent?.trim());
      const go = async (label: string) => {
        [...body.querySelectorAll<HTMLAnchorElement>(NAV_LINKS)]
          .find((link) => link.textContent?.trim() === label)!
          .click();
        await settle();
      };
      await settle();
      expect(body.textContent).toContain("Welcome back");
      expect(navLinks()).toEqual(["Home", "Customers", "Pipeline"]);

      // (a) The network is down: the list's read is sent 4 times over 5 s, then fails as a
      // server that did not answer, in the list's place; the page's heading and the nav stay.
      network.down = true;
      network.sent = 0;
      await go("Customers");
      await vi.advanceTimersByTimeAsync(4_900);
      expect(failed()).toBeNull();
      await vi.advanceTimersByTimeAsync(100);
      await settle();
      expect(network.sent).toBe(4);
      expect(failed()?.textContent).toBe(
        "Something went wrong.Could not reach the server.Try again",
      );
      expect(body.querySelector("main h1")?.textContent).toBe("Customers");
      expect(navLinks()).toEqual(["Home", "Customers", "Pipeline"]);
      expect(body.textContent).not.toContain("Uncaught Client Exception");
      // The server answers again: Try again shows the rows.
      network.down = false;
      failed()!.querySelector("button")!.click();
      await settle();
      expect(failed()).toBeNull();
      expect(body.textContent).toContain("Ada Lovelace");
      expect(body.textContent).toContain("grace@example.com");

      // (b) A server function's deliberate throw: its message, in the page's place under the nav.
      await go("Pipeline");
      expect(failed()?.textContent).toBe(
        "Something went wrong.The pipeline is closed while the quarter is audited.Try again",
      );
      expect(body.textContent).not.toContain("Loading...");
      expect(navLinks()).toEqual(["Home", "Customers", "Pipeline"]);
      expect(body.textContent).not.toContain("Uncaught Client Exception");

      // A later navigation renders.
      await go("Home");
      expect(failed()).toBeNull();
      expect(body.textContent).toContain("Welcome back");
      expect(body.textContent).not.toContain("Uncaught Client Exception");
      expect(errors).toEqual([]);
    } finally {
      vi.useRealTimers();
      window.close();
      delete (globalThis as { __crmRows?: unknown }).__crmRows;
    }
  }, 120_000);

  it("marks the app's throws in place, keeping each line, and leaves the generated karst/ modules alone", async () => {
    const root = await exportedRoot();
    const compilers = createRequire(new URL("../../client-compiler/package.json", import.meta.url));
    const transforms = await exportServerTransforms(
      {
        build: (compilers("esbuild") as Pick<TabBuildTools, "build">).build,
        babel: compilers("@babel/core") as TabBuildTools["babel"],
      },
      (path) => (existsSync(join(root, path)) ? readFileSync(join(root, path), "utf8") : undefined),
      (message) => new Error(message),
    );
    const source = `export class RuleError extends Error {}
class Other extends RuleError {}
export default class Last extends Other {}
export function check(due) {
  if (due === undefined) throw new RuleError("A due date is required.");
  throw (new TypeError("first"), due);
}
`;
    const marked = transforms(source, "src/rules.js");
    // Each source line stays at its number, the runtime import after the last; `throw a, b` throws
    // the marked `b`.
    expect(marked.split("\n").slice(0, 8)).toEqual([
      "export class RuleError extends Error {};$$karstClass(RuleError);",
      "class Other extends RuleError {};$$karstClass(Other);",
      "export default class Last extends Other {};$$karstClass(Last);",
      "export function check(due) {",
      '  if (due === undefined) throw $$karstThrow((new RuleError("A due date is required.")));',
      '  throw ($$karstThrow((new TypeError("first"), due)));',
      "}",
      "",
    ]);
    // A generated module is Karst's, not the app's.
    expect(transforms(source, "karst/middleware.ts")).toBe(source);
  });

  it("marks each throw and class of the app's server modules in the Node build, and none in the browser's", async () => {
    const root = await exportedRoot();
    await writeFile(
      join(root, "src/answers.ts"),
      `class ValidationError extends Error { name = "ValidationError"; }
export class QuotaError extends ValidationError {}
export function check(due?: string): string {
  if (due === undefined) throw new Error("A due date is required for tasks.");
  return due;
}
`,
    );
    const server = await dev(root);
    const state = globalThis as unknown as {
      __exportThrows?: unknown[];
      __exportClasses?: unknown[];
    };
    state.__exportThrows = [];
    state.__exportClasses = [];
    try {
      const module = await server.environments.ssr.runner.import("/src/answers.ts");
      expect(state.__exportClasses).toEqual([expect.any(Function), module.QuotaError]);
      expect(() => (module.check as () => string)()).toThrow("A due date");
      expect(state.__exportThrows).toEqual([
        expect.objectContaining({ message: "A due date is required for tasks." }),
      ]);
      const client = await server.environments.client.transformRequest("/src/answers.ts");
      expect(client?.code).not.toContain("karstThrow");
    } finally {
      await server.close();
      delete state.__exportThrows;
      delete state.__exportClasses;
    }
  }, 60_000);

  it("passes each directive to the request scope, for functions added after the export too", async () => {
    const root = await exportedRoot();
    await writeFile(join(root, "src/added.ts"), ADDED_LATER);
    const server = await dev(root);
    realm.__exportCommitRows = [];
    try {
      const { runner } = server.environments.ssr;
      const route = await runner.import("/src/routes/api/notes.ts");
      expect(realm.__exportCommitRows).toEqual(
        expect.arrayContaining([
          [route.POST, "autocommit"],
          [route.PUT, "transaction"],
        ]),
      );
      expect(realm.__exportCommitRows.some(([target]) => target === route.GET)).toBe(false);

      realm.__exportCommitRows = [];
      await runner.import("/src/functions.ts");
      const rows = new Map(realm.__exportCommitRows);
      const id = (name: string) => [...rows.keys()].find((key) => String(key).startsWith(name));
      expect(rows.size).toBe(3);
      expect(rows.get(id("keep-"))).toBe("autocommit");
      expect(rows.get(id("whole-"))).toBe("transaction");
      expect(rows.get(id("plain-"))).toBeUndefined();

      realm.__exportCommitRows = [];
      await runner.import("/src/added.ts");
      expect(realm.__exportCommitRows).toEqual([[expect.stringMatching(/^added-/u), "autocommit"]]);

      // The browser build of the same module carries no row.
      const client = await server.environments.client.transformRequest("/src/functions.ts");
      expect(client?.code).not.toContain("karstCommitMode");
    } finally {
      await server.close();
    }
  }, 60_000);

  it.each([
    [
      "a nested function",
      'export function POST() { const inner = () => { "use autocommit"; return 1; }; return inner; }\n',
    ],
    ["the module level", '"use autocommit";\nexport function POST() { return 1; }\n'],
    ["a later statement", 'export function POST() { const a = 1; "use autocommit"; return a; }\n'],
    [
      "two directives",
      'export function POST() { "use autocommit"; "use transaction"; return 1; }\n',
    ],
  ])(
    "fails the build for %s, which would otherwise do nothing",
    async (_, source) => {
      const root = await exportedRoot();
      await writeFile(join(root, "src/misplaced.ts"), source);
      const server = await dev(root);
      try {
        await expect(server.environments.ssr.runner.import("/src/misplaced.ts")).rejects.toThrow(
          "KST_COMMIT_DIRECTIVE_INVALID",
        );
      } finally {
        await server.close();
      }
    },
    60_000,
  );

  it('builds for Cloudflare only with its plugin, refuses a "use transaction" there, and takes the request scope from the Worker\'s binding', async () => {
    const root = await exportedRoot(undefined, "sqlite");
    const later = 'export async function POST() { "use autocommit"; return 1; }\n';
    await writeFile(join(root, "src/later.ts"), later);
    // The Worker's schema module stands in for the generated one, which needs drizzle-orm.
    await mkdir(join(root, "db"), { recursive: true });
    await writeFile(join(root, "db/schema.ts"), "export const __karstCollectionDatabase = {};\n");
    await mkdir(join(root, "drizzle/20000101000000_initial"), { recursive: true });
    await writeFile(
      join(root, "drizzle/20000101000000_initial/migration.sql"),
      "CREATE TABLE `notes` (`id` text PRIMARY KEY);\n",
    );
    await writeFile(
      join(root, "node_modules/karst/d1.js"),
      "export const connect = (schema, options) => { globalThis.__exportCloudflareConnect = options; };\n" +
        "export const declareCommitMode = (target, commit) => globalThis.__exportCommitRows.push([target, commit, 'd1']);\n" +
        "export const commitModeOf = () => undefined;\n" +
        "export const runInRequestScope = () => undefined;\n" +
        "export const wrapServerFunctionInvocation = () => undefined;\n" +
        "export const markAuthoredThrow = (value) => value;\n" +
        "export const registerAuthoredClass = () => undefined;\n" +
        "export const serverErrorAnswer = () => undefined;\n",
    );

    // The export does not depend on the plugin: without it the build names the install command.
    await expect(dev(root, "cloudflare")).rejects.toThrow(
      "KST_CLOUDFLARE_VITE_PLUGIN_MISSING: the Cloudflare build needs @cloudflare/vite-plugin; " +
        "install it with `pnpm add --save-dev --save-exact @cloudflare/vite-plugin@1.68.0 wrangler@4.157.0`",
    );

    // A stand-in plugin that records its options.
    const stub = join(root, "node_modules/@cloudflare/vite-plugin");
    await mkdir(stub, { recursive: true });
    await writeFile(
      join(stub, "package.json"),
      JSON.stringify({ name: "@cloudflare/vite-plugin", type: "module", exports: "./index.js" }),
    );
    await writeFile(
      join(stub, "index.js"),
      "export function cloudflare(options) {\n" +
        "  globalThis.__exportCloudflarePlugin = options;\n" +
        '  return { name: "cloudflare-stand-in" };\n' +
        "}\n",
    );
    const state = globalThis as unknown as {
      __exportCloudflarePlugin?: unknown;
      __exportCloudflareConnect?: { binding: unknown; migrations: Record<string, string> };
    };

    // The Node build keeps the directive.
    const node = await dev(root);
    realm.__exportCommitRows = [];
    try {
      const route = await node.environments.ssr.runner.import("/src/routes/api/notes.ts");
      expect(realm.__exportCommitRows).toContainEqual([route.PUT, "transaction"]);
    } finally {
      await node.close();
    }
    expect(state.__exportCloudflarePlugin).toBeUndefined();

    const worker = await dev(root, "cloudflare");
    realm.__exportCommitRows = [];
    try {
      expect(state.__exportCloudflarePlugin).toEqual({ viteEnvironment: { name: "ssr" } });
      await expect(
        worker.environments.ssr.runner.import("/src/routes/api/notes.ts"),
      ).rejects.toThrow(
        `KST_TRANSACTION_DIRECTIVE_ON_CLOUDFLARE: "use transaction" on PUT in ${join(root, "src/routes/api/notes.ts")}`,
      );
      // A server function asking for a transaction refuses as an HTTP handler does.
      await writeFile(
        join(root, "src/save.ts"),
        'export async function save() { "use server"; "use transaction"; return 1; }\n',
      );
      await expect(worker.environments.ssr.runner.import("/src/save.ts")).rejects.toThrow(
        /KST_TRANSACTION_DIRECTIVE_ON_CLOUDFLARE: "use transaction" on \S+ in \S+src\/save\.ts/,
      );
      // `karst/db/sqlite` resolves to the Worker's database module, which names the D1 binding
      // and passes the migrations Vite collected.
      const added = await worker.environments.ssr.runner.import("/src/later.ts");
      expect(realm.__exportCommitRows).toEqual([[added.POST, "autocommit", "d1"]]);
      expect(state.__exportCloudflareConnect?.binding).toBe("DB");
      expect(Object.keys(state.__exportCloudflareConnect?.migrations ?? {})).toEqual([
        "20000101000000_initial",
      ]);
      expect(state.__exportCloudflareConnect?.migrations["20000101000000_initial"]).toContain(
        "CREATE TABLE",
      );
    } finally {
      await worker.close();
      delete state.__exportCloudflarePlugin;
      delete state.__exportCloudflareConnect;
    }
  }, 60_000);

  it("writes the project default where connect reads it, leaving the schema bytes alone", async () => {
    const plain = await eject(loaded(), NATIVE);
    const immediate = await eject(
      loaded(undefined, undefined, { ...DEFAULT_ADMISSION_CONFIGURATION_V1, commit: "autocommit" }),
      NATIVE,
    );
    if (!plain.ok || !immediate.ok) throw new Error("export refused");
    expect(text(plain.files.get("karst/db.server.ts"))).toContain("await connect(schema);");
    expect(text(immediate.files.get("karst/db.server.ts"))).toContain(
      'await connect(schema, { commit: "autocommit" });',
    );
    expect(text(immediate.files.get(NATIVE_SCHEMA_MODULE_PATH))).toBe(
      text(plain.files.get(NATIVE_SCHEMA_MODULE_PATH)),
    );
    expect(text(immediate.files.get("README.md"))).toContain('"use autocommit"');
  });
});
