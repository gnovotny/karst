import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { buildDeclIndex, isImmutableNfNode, isServerTierFunction } from "@karst/nf-core";
import {
  enforceServerOperationPlacementV1,
  normalizeProjectModules,
  type NormFile,
} from "../src/project";
import type { NormalizeError } from "../src/proto";
import { enforceServerOperationAdmission } from "../src/server-operation-admission";
import { printProject } from "../src/print-project";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

const helper = `import { find } from "karst/db";
async function readItems() { return await find({ collection: "items" }); }
function forward() { return readItems(); }
export async function listItems() { "use server"; return await forward(); }`;

const normalize = (source: string) =>
  normalizeProjectModules([{ path: "src/operations.tsx", source }], {
    catalogRecords: EMPTY_CATALOG_RECORDS,
  });

test("private async helpers retain ordinary identity inside the server closure", async () => {
  const project = await normalize(helper);
  const declarations = project.files[0]!.nf.children;
  expect(declarations.filter(isServerTierFunction).map((node) => node.atoms[0])).toEqual([
    "listItems",
  ]);
  expect(declarations.find((node) => node.atoms[0] === "readItems")?.atoms).not.toContain("server");
  const printed = printProject(project);
  expect((await normalize(printed[0]!.text)).files[0]!.nf.id).toBe(project.files[0]!.nf.id);
});

test("a module server directive leaves private async helpers private", async () => {
  const project = await normalize(
    `"use server";\n${helper.replace('"use server"; return', "return")}`,
  );
  expect(
    project.files[0]!.nf.children.filter(isServerTierFunction).map((node) => node.atoms[0]),
  ).toEqual(["listItems"]);
});

test.each([
  `${helper}\nexport function App() { return <button onClick={() => forward()}>Read</button>; }`,
  `${helper}\nconst eager = forward();`,
  `${helper}\nforward();`,
  `${helper}\nexport function Client() { return forward(); }\nexport function App() { return <div>{Client()}</div>; }`,
])("shared-client and eager helper reach retain the server placement refusal", async (source) => {
  await expect(normalize(source)).rejects.toMatchObject({ code: "KST_SERVER_FUNCTION_INVALID" });
});

test("lexical shadows do not acquire or invalidate a different helper's ownership", async () => {
  await normalize(
    `${helper}\nexport function App() { const forward = () => "local"; return <div>{forward()}</div>; }`,
  );
  await expect(
    normalize(`import { find } from "karst/db";
async function readItems() { return find({collection:"items"}); }
export async function listItems() { "use server"; const readItems = () => []; return readItems(); }`),
  ).rejects.toMatchObject({ code: "KST_SERVER_FUNCTION_INVALID" });
});

test("canonical project imports propagate server-only helper ownership", async () => {
  await normalizeProjectModules(
    [
      {
        path: "src/helper.ts",
        source: `import { find } from "karst/db"; export async function readItems() { return find({collection:"items"}); }`,
      },
      {
        path: "src/operations.ts",
        source: `import {readItems as load} from "./helper"; export async function listItems() { "use server"; return load(); }`,
      },
    ],
    { catalogRecords: EMPTY_CATALOG_RECORDS },
  );
});

test("helper defaults execute in the owned call; server entry defaults remain outside it", async () => {
  await normalize(`import { find } from "karst/db";
async function readItems(rows = find({collection:"items"})) { return await rows; }
export async function listItems() { "use server"; return readItems(); }`);
  await expect(
    normalize(`import { find } from "karst/db";
async function readItems() { return find({collection:"items"}); }
export async function listItems(rows = readItems()) { "use server"; return rows; }`),
  ).rejects.toMatchObject({ code: "KST_SERVER_FUNCTION_INVALID" });
});

test("a nested marked server body owns helper references independently of its client parent", async () => {
  await normalize(`import { find } from "karst/db";
async function readItems() { return find({collection:"items"}); }
export function App() {
  const load = async () => { "use server"; return readItems(); };
  return <button onClick={() => load()}>Read</button>;
}`);
});

test.each([1, 2])(
  "exact rejected run %i server and schema source passes helper placement",
  async (run) => {
    const files = ["operations.tsx", "schema.tsx"].map((name) => ({
      path: `src/${name}`,
      source: readFileSync(
        new URL(`./fixtures/server-private-helpers/run${run}/${name}.txt`, import.meta.url),
        "utf8",
      ),
    }));
    const project = await normalizeProjectModules(files, { catalogRecords: EMPTY_CATALOG_RECORDS });
    expect(
      project.files
        .find((file) => file.path === "src/operations.tsx")!
        .nf.children.filter(isServerTierFunction).length,
    ).toBeGreaterThan(0);
    const printed = printProject(project);
    const reparsed = await normalizeProjectModules(
      printed.map((file) => ({ path: file.path, source: file.text })),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(reparsed.files.map((file) => file.nf.id)).toEqual(
      project.files.map((file) => file.nf.id),
    );
  },
);

test("a client import cannot borrow another module's server-only helper ownership", async () => {
  await expect(
    normalizeProjectModules(
      [
        {
          path: "src/helper.ts",
          source: `import {find} from "karst/db"; export async function readItems() { return find({collection:"items"}); }`,
        },
        {
          path: "src/operations.ts",
          source: `import {readItems} from "./helper"; export async function listItems() { "use server"; return readItems(); }`,
        },
        {
          path: "src/App.tsx",
          source: `import {readItems as load} from "./helper"; export function App() { return <button onClick={() => load()}>Read</button>; }`,
        },
      ],
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    ),
  ).rejects.toMatchObject({ code: "KST_SERVER_FUNCTION_INVALID" });
});

test("a client import() of another module's server-only helper refuses, its specifier literal or constant", async () => {
  const files = (app: string) => [
    {
      path: "app/lib.ts",
      source: `import { find } from "karst/db"; export function rows() { return find({ collection: "items" }); }`,
    },
    {
      path: "app/main.ts",
      source: `import { rows } from "./lib"; export async function list() { "use server"; return rows(); }`,
    },
    { path: "app/App.tsx", source: app },
  ];
  for (const app of [
    `export function App() { return <button onClick={() => import("./lib")}>Load</button>; }`,
    `const P = "./lib";\nexport function App() { return <button onClick={() => import(P)}>Load</button>; }`,
  ]) {
    await expect(
      normalizeProjectModules(files(app), { catalogRecords: EMPTY_CATALOG_RECORDS }),
    ).rejects.toMatchObject({ code: "KST_SERVER_FUNCTION_INVALID" });
  }
});

test("an unchanged module is judged against the project's current ownership", async () => {
  const project = await normalizeProjectModules(
    [
      {
        path: "src/helper.ts",
        source: `import {find} from "karst/db"; export async function readItems() { return find({collection:"items"}); }`,
      },
      {
        path: "src/operations.ts",
        source: `import {readItems} from "./helper"; export async function listItems() { "use server"; return readItems(); }`,
      },
    ],
    { catalogRecords: EMPTY_CATALOG_RECORDS },
  );
  const helperModule = project.files.find((file) => file.path === "src/helper.ts")!;
  enforceServerOperationPlacementV1(project.files);
  // The same helper module without its server importer: no server code reaches `readItems`.
  expect(() => enforceServerOperationPlacementV1([helperModule])).toThrow(
    expect.objectContaining({ code: "KST_SERVER_FUNCTION_INVALID" }),
  );
  enforceServerOperationPlacementV1(project.files);
});

const ROUTING = { directory: "src/routes", pages: "explicit" } as const;

test("a re-read of admitted source does not judge placement under a moved route directory", async () => {
  // Admitted under `src/routes`; the project now routes `src/api`, so this handler is no route.
  const handler = {
    path: "src/routes/api/items.ts",
    source: `import { create } from "karst/db"; export async function POST() { await create({ collection: "items", data: {} }); return { ok: true }; }`,
  };
  const moved = { directory: "src/api", pages: "explicit" } as const;
  await expect(
    normalizeProjectModules([handler], { catalogRecords: EMPTY_CATALOG_RECORDS, routing: moved }),
  ).rejects.toMatchObject({ code: "KST_SERVER_FUNCTION_INVALID" });
  const reread = await normalizeProjectModules([handler], {
    catalogRecords: EMPTY_CATALOG_RECORDS,
    routing: moved,
    rereadAdmitted: true,
  });
  expect(reread.files.map((file) => file.path)).toEqual([handler.path]);
  // The repair: the handler under the new route directory.
  await normalizeProjectModules([{ ...handler, path: "src/api/items.ts" }], {
    catalogRecords: EMPTY_CATALOG_RECORDS,
    routing: moved,
  });
});

/** One immutable module of `source` at `path`, normalized alone. */
async function moduleOf(path: string, source: string): Promise<NormFile> {
  const file = (
    await normalizeProjectModules([{ path, source }], {
      catalogRecords: EMPTY_CATALOG_RECORDS,
      routing: ROUTING,
    })
  ).files[0]!;
  expect(isImmutableNfNode(file.nf)).toBe(true);
  return file;
}

/** The module at `path` of a project normalized with `library` standing in for its import. */
async function importerOf(
  library: { readonly path: string; readonly source: string },
  path: string,
  source: string,
): Promise<NormFile> {
  const project = await normalizeProjectModules([library, { path, source }], {
    catalogRecords: EMPTY_CATALOG_RECORDS,
    routing: ROUTING,
  });
  return project.files.find((file) => file.path === path)!;
}

/** KST_SERVER_FUNCTION_INVALID placement over exactly `files` under `ROUTING`: the refusal's reason, or "ok". */
function placementOf(files: readonly NormFile[]): string {
  const placed = files.map((file) => ({ path: file.path, module: file.nf, imports: file.imports }));
  try {
    enforceServerOperationAdmission([], buildDeclIndex([]), undefined, ROUTING, {
      files: placed,
      index: () => buildDeclIndex(placed),
    });
    return "ok";
  } catch (error) {
    expect(error).toMatchObject({ code: "KST_SERVER_FUNCTION_INVALID" });
    const { reason, callSite } = (error as NormalizeError).repair.params as Record<string, string>;
    return `${callSite}: ${reason}`;
  }
}

test("an unchanged module's Storage/currentUser uses are judged against the modules that load it now", async () => {
  const library = {
    path: "src/lib/who.ts",
    source: `import { currentUser } from "karst/auth";\nexport function who() { return currentUser(); }\n`,
  };
  const stand = { path: library.path, source: "export function who() { return null; }\n" };
  const server = await importerOf(
    stand,
    "src/ops.ts",
    `import { who } from "./lib/who";\nexport async function op() { "use server"; return who(); }\n`,
  );
  const client = await importerOf(
    stand,
    "src/app.tsx",
    `import { who } from "./lib/who";\nexport function App() { return <p>{String(who())}</p>; }\n`,
  );
  const refused = "currentUser: imported currentUser is not an admitted server-operation placement";
  // Client-only first, then server-loaded, and the reverse, each on one warm module.
  const first = await moduleOf(library.path, library.source);
  expect([client, server, client].map((importer) => placementOf([first, importer]))).toEqual([
    "ok",
    refused,
    "ok",
  ]);
  const second = await moduleOf(library.path, library.source);
  expect([server, client, server].map((importer) => placementOf([second, importer]))).toEqual([
    refused,
    "ok",
    refused,
  ]);
});

test("an unchanged module's uses in a handler-reached body are judged against the current handlers", async () => {
  const route = (name: string) =>
    `import { ${name} } from "../../lib/use";\nexport function GET() { return ${name}(); }\n`;
  const server = (name: string) =>
    `import { ${name} } from "./lib/use";\nexport async function op() { "use server"; return ${name}(); }\n`;
  const cases = [
    {
      name: "who",
      source: `import { currentUser } from "karst/auth";\nexport function who() { return currentUser(); }\n`,
      // An HTTP handler is anonymous: `currentUser()` answers null there.
      inHandler: "ok",
      elsewhere: "currentUser: imported currentUser is not an admitted server-operation placement",
    },
    {
      name: "list",
      source: `import { Storage } from "karst/storage";\nexport function list() { return Storage.list(); }\n`,
      inHandler: "Storage: HTTP handlers have no Storage capability",
      elsewhere: "Storage: imported Storage is not an admitted server-operation placement",
    },
  ];
  for (const { name, source, inHandler, elsewhere } of cases) {
    const stand = {
      path: "src/lib/use.ts",
      source: `export function ${name}() { return null; }\n`,
    };
    const handler = await importerOf(stand, "src/routes/api/use.ts", route(name));
    const importer = await importerOf(stand, "src/ops.ts", server(name));
    const first = await moduleOf(stand.path, source);
    expect([handler, importer, handler].map((other) => placementOf([first, other]))).toEqual([
      inHandler,
      elsewhere,
      inHandler,
    ]);
    const second = await moduleOf(stand.path, source);
    expect([importer, handler, importer].map((other) => placementOf([second, other]))).toEqual([
      elsewhere,
      inHandler,
      elsewhere,
    ]);
  }
});
