import {
  collectInlineServerFunctionSites,
  decode,
  deepEqualNode,
  encode,
  type NormNode,
} from "@karst/nf-core";
import { componentParts } from "./support/node-parts";
import { describe, expect, test } from "vitest";

import { collectDeclFreeReferences, collectFreeReferences, validateNode } from "@karst/nf-core";
import {
  inlineServerFunctionSitesOf,
  normalizeSource as normalizeSourceBase,
} from "../src/normalize-source";
import { printModule } from "../src/print";
import { printProject } from "../src/print-project";
import {
  authenticatedInlineServerFunctionSitesOf,
  normalizeProjectModules as normalizeProjectModulesBase,
} from "../src/project";
import { NormalizeError } from "../src/proto";
import {
  querySourceEffectReason,
  reifyServerFunctionTransport,
} from "../src/server-operation-admission";
import { admitWireProject } from "../src/wire-admission";
import { assignIds } from "../src/hash";
import { proto, type ProtoNode } from "../src/proto";
import { withSolidCreateSignalImport } from "./solid-source";
import { SINGLE_SOURCE_PRINT_SPECIFIERS } from "../src/normalize";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

async function refusal(source: string): Promise<NormalizeError> {
  return normalizeSource(source).then(
    () => {
      throw new Error("expected server-operation refusal");
    },
    (caught) => caught as NormalizeError,
  );
}

function collect(node: NormNode, kind: string, out: NormNode[] = []): NormNode[] {
  if (node.kind === kind) out.push(node);
  for (const child of node.children) collect(child, kind, out);
  return out;
}

function normalizeSource(source: string) {
  return normalizeSourceBase(withSolidCreateSignalImport(source), {
    catalogRecords: EMPTY_CATALOG_RECORDS,
  });
}

function normalizeProjectModules(files: Parameters<typeof normalizeProjectModulesBase>[0]) {
  return normalizeProjectModulesBase(
    files.map((file) => ({
      ...file,
      source: withSolidCreateSignalImport(file.source),
    })),
    { catalogRecords: EMPTY_CATALOG_RECORDS },
  );
}

describe("server-operation canonical NF", () => {
  test.each([
    ["an unused parameter", "export function read(ctx) { return 1; }"],
    ["a destructured parameter", "export function read({ ctx }) { return 1; }"],
    ["a module binding", "const ctx = {}; export function read() { return 1; }"],
    [
      "a private function",
      "function ctx() { return null; } export function read() { return ctx(); }",
    ],
  ])("keeps bound ctx ordinary in %s", async (_label, source) => {
    await expect(normalizeSource(source)).resolves.toBeDefined();
  });

  test.each([
    [
      "Storage",
      "karst/storage",
      `export function inspect(blob: { ref: string }) {
  return Storage.metadata(blob);
}
`,
    ],
    [
      "currentUser",
      "karst/auth",
      `export function whoAmI() {
  return currentUser();
}
`,
    ],
  ] as const)(
    "refuses free %s identifier unless the file imports it from %s",
    async (name, specifier, source) => {
      const error = await normalizeSourceBase(source, {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      }).then(
        () => {
          throw new Error(`expected unbound client ${name} refusal`);
        },
        (caught) => caught as NormalizeError,
      );
      expect(error).toMatchObject({
        code: "KST_SERVER_FUNCTION_INVALID",
        fault: "user",
        repair: {
          id: "fix-server-operation",
          params: {
            reason: `free ${name} identifier requires import { ${name} } from "${specifier}"`,
            callSite: name,
          },
        },
      });
    },
  );

  test.each([
    [
      "Storage",
      'import { drizzle as Storage } from "karst/db";\nexport function inspect() { return Storage; }\n',
    ],
    [
      "currentUser",
      'import { drizzle as currentUser } from "karst/db";\nexport function whoAmI() { return currentUser; }\n',
    ],
  ] as const)(
    "refuses Ident %s licensed only by an unrelated package import alias",
    async (name, source) => {
      const error = await normalizeSourceBase(source, {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      }).then(
        () => {
          throw new Error(`expected non-canonical import alias ${name} refusal`);
        },
        (caught) => caught as NormalizeError,
      );
      const specifier = name === "Storage" ? "karst/storage" : "karst/auth";
      expect(error).toMatchObject({
        code: "KST_SERVER_FUNCTION_INVALID",
        repair: {
          id: "fix-server-operation",
          params: {
            reason: `free ${name} identifier requires import { ${name} } from "${specifier}"`,
            callSite: name,
          },
        },
      });
    },
  );

  test.each([
    [
      "Storage",
      `export function inspect(data: string) {
  const Storage = data;
  return Storage;
}
`,
    ],
    [
      "currentUser",
      `export function whoAmI(data: string) {
  const currentUser = data;
  return currentUser;
}
`,
    ],
  ] as const)(
    "keeps a local const %s shadow licensed without a canonical import",
    async (_name, source) => {
      await expect(
        normalizeSourceBase(source, { catalogRecords: EMPTY_CATALOG_RECORDS }),
      ).resolves.toMatchObject({
        children: [expect.objectContaining({ kind: "FuncDecl" })],
      });
    },
  );

  test.each([
    [
      "Storage",
      `export function inspect(Storage: string) {
  return Storage;
}
`,
    ],
    [
      "currentUser",
      `export function whoAmI(currentUser: string) {
  return currentUser;
}
`,
    ],
  ] as const)(
    "keeps a parameter named %s licensed without a canonical import",
    async (_name, source) => {
      await expect(
        normalizeSourceBase(source, { catalogRecords: EMPTY_CATALOG_RECORDS }),
      ).resolves.toMatchObject({
        children: [expect.objectContaining({ kind: "FuncDecl" })],
      });
    },
  );

  test.each([
    ['import { find } from "karst/db";', "find"],
    ['import { find as load } from "karst/db";', "load"],
    ['import * as Data from "karst/db";', "Data.find"],
    ['import { relationshipOptions } from "karst/db";', "relationshipOptions"],
    ['import * as Data from "karst/db";', "Data.relationshipOptions"],
  ])(
    "admits named collection reads only in a marked server function through %s",
    async (dbImport, root) => {
      const body = `return ${root}({ collection: "tasks" });`;
      await expect(
        normalizeSource(
          `${dbImport}
export async function list() { "use server"; ${body} }
`,
        ),
      ).resolves.toBeDefined();
      const error = await refusal(`${dbImport}
export function list() { ${body} }
`);
      expect(error).toMatchObject({
        code: "KST_SERVER_FUNCTION_INVALID",
        fault: "user",
        repair: {
          id: "fix-server-operation",
          params: {
            reason: "imported collection operation requires a compiled server function",
          },
        },
      });
    },
  );

  test.each([
    ['import { create } from "karst/db";', "create"],
    ['import { update as change } from "karst/db";', "change"],
    ['import * as Data from "karst/db";', "Data.remove"],
  ])(
    "admits named writes in a marked server function and refuses client use through %s",
    async (dbImport, root) => {
      const body = `return ${root}({ collection: "tasks", data: { title: "A" }, id: "row" });`;
      await expect(
        normalizeSource(
          `${dbImport}
export async function write() { "use server"; ${body} }
`,
        ),
      ).resolves.toBeDefined();
      await expect(
        refusal(`${dbImport}
export function write() { ${body} }
`),
      ).resolves.toMatchObject({ code: "KST_SERVER_FUNCTION_INVALID" });
    },
  );

  test("permits inert collection declarations at module evaluation through named and namespace imports", async () => {
    await expect(
      normalizeProjectModulesBase(
        [
          {
            path: "app/schema.ts",
            source: `import { collection } from "karst/db";
const Tasks = collection("tasks", { title: { type: "text" } });`,
          },
          {
            path: "app/other.ts",
            source: `import * as Data from "karst/db";
const Users = Data.collection("users", { name: { type: "text" } });`,
          },
        ],
        { catalogRecords: EMPTY_CATALOG_RECORDS },
      ),
    ).resolves.toBeDefined();
  });

  test("refuses a collection operation captured during module evaluation", async () => {
    await expect(
      refusal(`import { find } from "karst/db";
const load = find;
export async function list() { "use server"; return load({ collection: "tasks" }); }
`),
    ).resolves.toMatchObject({
      code: "KST_SERVER_FUNCTION_INVALID",
      repair: {
        id: "fix-server-operation",
        params: { callSite: "find" },
      },
    });
  });

  test("native drizzle and generated tables are server-only", async () => {
    const files = [
      {
        path: "app/schema.ts",
        source: `import { collection } from "karst/db";
const Tasks = collection("tasks", { title: { type: "text" } });`,
      },
      {
        path: "app/read.ts",
        source: `import { drizzle } from "karst/db";
import { tasks } from "karst/db/schema";
export async function list() { "use server"; return drizzle.select().from(tasks); }`,
      },
    ];
    await expect(
      normalizeProjectModulesBase(files, { catalogRecords: EMPTY_CATALOG_RECORDS }),
    ).resolves.toBeDefined();
    await expect(
      normalizeProjectModulesBase(
        [files[0]!, { path: "app/read.ts", source: files[1]!.source.replace('"use server";', "") }],
        { catalogRecords: EMPTY_CATALOG_RECORDS },
      ),
    ).rejects.toMatchObject({
      code: "KST_SERVER_FUNCTION_INVALID",
      repair: {
        id: "fix-server-operation",
        params: { callSite: "drizzle" },
      },
    });
  });

  test("admits the database and currentUser in route-file HTTP handlers and their database helpers", async () => {
    const routing = { directory: "app/routes", pages: "explicit" } as const;
    const route = {
      path: "app/routes/api/tasks.ts",
      source: `import { create, find } from "karst/db";
import { currentUser } from "karst/auth";
function listed() { return find({ collection: "tasks" }); }
export async function GET() { return listed(); }
export async function POST() {
  if (currentUser() !== null) return null;
  return create({ collection: "tasks", data: { title: "A" } });
}
`,
    };
    const schema = {
      path: "app/schema.ts",
      source: `import { collection } from "karst/db";
const Tasks = collection("tasks", { title: { type: "text" } });`,
    };
    await expect(
      normalizeProjectModulesBase([schema, route], {
        catalogRecords: EMPTY_CATALOG_RECORDS,
        ...{ routing },
      }),
    ).resolves.toBeDefined();
    // Without a routing configuration, or outside its directory, the same module is client code.
    await expect(
      normalizeProjectModulesBase([schema, route], { catalogRecords: EMPTY_CATALOG_RECORDS }),
    ).rejects.toMatchObject({
      code: "KST_SERVER_FUNCTION_INVALID",
    });
    await expect(
      normalizeProjectModulesBase([schema, { ...route, path: "app/api/tasks.ts" }], {
        catalogRecords: EMPTY_CATALOG_RECORDS,
        ...{ routing },
      }),
    ).rejects.toMatchObject({ code: "KST_SERVER_FUNCTION_INVALID" });
    // A helper that client code also reaches is not server-owned.
    await expect(
      normalizeProjectModulesBase(
        [
          schema,
          route,
          {
            path: "app/main.ts",
            source: 'import { GET } from "./routes/api/tasks";\nexport const load = () => GET();\n',
          },
        ],
        { catalogRecords: EMPTY_CATALOG_RECORDS, ...{ routing } },
      ),
    ).rejects.toMatchObject({ code: "KST_SERVER_FUNCTION_INVALID" });
    // A handler is anonymous and has no storage capability: Storage refuses in its body.
    await expect(
      normalizeProjectModulesBase(
        [
          schema,
          {
            path: route.path,
            source:
              'import { Storage } from "karst/storage";\nexport async function GET() { return Storage.list(); }\n',
          },
        ],
        { catalogRecords: EMPTY_CATALOG_RECORDS, ...{ routing } },
      ),
    ).rejects.toMatchObject({
      code: "KST_SERVER_FUNCTION_INVALID",
      repair: {
        id: "fix-server-operation",
        params: { reason: "HTTP handlers have no Storage capability", callSite: "Storage" },
      },
    });
    // Module evaluation of a route file is not a handler body.
    await expect(
      normalizeProjectModulesBase(
        [
          schema,
          {
            path: route.path,
            source:
              'import { find } from "karst/db";\nconst rows = find({ collection: "tasks" });\nexport function GET() { return rows; }\n',
          },
        ],
        { catalogRecords: EMPTY_CATALOG_RECORDS, ...{ routing } },
      ),
    ).rejects.toMatchObject({ code: "KST_SERVER_FUNCTION_INVALID" });
  });

  describe("a class is a database helper as a function is", () => {
    const schema = {
      path: "app/schema.ts",
      source: `import { collection } from "karst/db";
const Tasks = collection("tasks", { title: { type: "text" } });`,
    };
    const DB = 'import { create, find } from "karst/db";\n';
    // Every member position that runs when the class is used, not when it is declared.
    const REPO = `class Repo {
  rows = find({ collection: "tasks" });
  constructor() { void find({ collection: "tasks" }); }
  async load(id: string) { return find({ collection: "tasks", where: { id: { equals: id } } }); }
  get all() { return find({ collection: "tasks" }); }
  static list() { return find({ collection: "tasks" }); }
}
class TaskRepo extends Repo {
  save() { return create({ collection: "tasks", data: { title: "A" } }); }
}
`;
    const outcome = (files: readonly { path: string; source: string }[]) =>
      normalizeProjectModulesBase([schema, ...files], {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      }).then(
        () => "admitted",
        (caught: NormalizeError) => `${caught.code} ${String(caught.repair?.params?.callSite)}`,
      );

    test("admits a repository class only server functions reach, through new, a static call and extends", async () => {
      await expect(
        outcome([
          {
            path: "app/tasks.ts",
            source: `${DB}${REPO}export async function getThing(id: string) { "use server"; return new TaskRepo().load(id); }
export async function listAll() { "use server"; return Repo.list(); }
`,
          },
        ]),
      ).resolves.toBe("admitted");
      // Across modules: a server module imports the class.
      await expect(
        outcome([
          {
            path: "app/repo.ts",
            source: `${DB}export ${REPO.replace("class TaskRepo", "export class TaskRepo")}`,
          },
          {
            path: "app/server.ts",
            source: `import { TaskRepo } from "./repo";
export async function getThing(id: string) { "use server"; return new TaskRepo().load(id); }
`,
          },
        ]),
      ).resolves.toBe("admitted");
    });

    test.each([
      ["client code constructs it", "export const view = () => new TaskRepo();\n"],
      ["client code calls a static method", "export const view = () => Repo.list();\n"],
      [
        "a class client code constructs extends it",
        "class View extends Repo {}\nexport const view = () => new View();\n",
      ],
      ["a module-evaluated static field reads it", "class Holder { static repo = Repo; }\n"],
      // A static field initializer reading `this` or `super` runs member bodies at module load.
      [
        "a static field initializer calls it through super",
        "class Eager extends Repo { static rows = super.list(); }\n",
      ],
      [
        "a static field initializer constructs this",
        "class Eager extends TaskRepo { static one = new this(); }\n",
      ],
      [
        "a static field initializer reads a getter through this",
        "class Eager extends Repo { static get rows() { return Repo.list(); } static x = this.rows; }\n",
      ],
      // A member-path heritage reads its root at module load, running a static getter.
      [
        "a member-path heritage runs a static getter that reaches it",
        "class Ns { static get Inner() { void Repo.list(); return Repo; } }\nclass D extends Ns.Inner {}\n",
      ],
      [
        "a client component renders a member tag of it",
        "export function App() { return <Repo.list />; }\n",
      ],
    ])("refuses a repository class when %s", async (_label, client) => {
      await expect(
        outcome([
          {
            path: "app/tasks.tsx",
            source: `${DB}${REPO}${client}export async function getThing(id: string) { "use server"; return new TaskRepo().load(id); }
`,
          },
        ]),
      ).resolves.toBe("KST_SERVER_FUNCTION_INVALID find");
    });

    test("a class member that runs at module evaluation is no helper body", async () => {
      await expect(
        outcome([
          {
            path: "app/tasks.ts",
            source: `${DB}class Repo { static rows = find({ collection: "tasks" }); }
export async function getThing() { "use server"; return Repo.rows; }
`,
          },
        ]),
      ).resolves.toBe("KST_SERVER_FUNCTION_INVALID find");
    });

    // The same ownership graph with each class replaced by a function: the outcomes agree.
    test.each([
      ["server-only", ""],
      ["client-reached", "export const view = () => helper();\n"],
      [
        "reached through a helper client code calls",
        "function view() { return helper(); }\nexport const show = () => view();\n",
      ],
      ["reached at module evaluation", "const held = helper;\n"],
    ])("decides a %s class as the equivalent helper function", async (_label, use) => {
      const server = 'export async function getThing() { "use server"; return helper(); }\n';
      const asFunction = `${DB}function helper() { return find({ collection: "tasks" }); }\n${use}${server}`;
      const asClass = `${DB}class Helper { static run() { return find({ collection: "tasks" }); } }
${use.replaceAll("helper()", "Helper.run()").replaceAll("helper", "Helper")}${server.replace("helper()", "Helper.run()")}`;
      const expected = await outcome([{ path: "app/tasks.ts", source: asFunction }]);
      expect(await outcome([{ path: "app/tasks.ts", source: asClass }])).toBe(expected);
      expect(expected).toBe(
        _label === "server-only" ? "admitted" : "KST_SERVER_FUNCTION_INVALID find",
      );
    });
  });

  test("treats a re-exported HTTP handler as a root and refuses Storage in helpers only handlers reach", async () => {
    const routing = { directory: "app/routes", pages: "explicit" } as const;
    const schema = {
      path: "app/schema.ts",
      source: `import { collection } from "karst/db";
const Tasks = collection("tasks", { title: { type: "text" } });`,
    };
    // A route file that re-exports its handler: the handler's module uses the database.
    const handler = {
      path: "app/lib/h.ts",
      source: `import { find } from "karst/db";
export async function GET() { return find({ collection: "tasks" }); }
`,
    };
    await expect(
      normalizeProjectModulesBase(
        [
          schema,
          handler,
          { path: "app/routes/api/r.ts", source: 'export { GET } from "../../lib/h";\n' },
        ],
        { catalogRecords: EMPTY_CATALOG_RECORDS, ...{ routing } },
      ),
    ).resolves.toBeDefined();
    // Without the re-export the same module is client code.
    await expect(
      normalizeProjectModulesBase([schema, handler], {
        catalogRecords: EMPTY_CATALOG_RECORDS,
        ...{ routing },
      }),
    ).rejects.toMatchObject({ code: "KST_SERVER_FUNCTION_INVALID" });
    // A helper only a handler reaches has no Storage capability either.
    await expect(
      normalizeProjectModulesBase(
        [
          schema,
          {
            path: "app/lib/files.ts",
            source:
              'import { Storage } from "karst/storage";\nexport function list() { return Storage.list(); }\n',
          },
          {
            path: "app/routes/api/files.ts",
            source:
              'import { list } from "../../lib/files";\nexport function GET() { return list(); }\n',
          },
        ],
        { catalogRecords: EMPTY_CATALOG_RECORDS, ...{ routing } },
      ),
    ).rejects.toMatchObject({
      code: "KST_SERVER_FUNCTION_INVALID",
      repair: {
        id: "fix-server-operation",
        params: { reason: "HTTP handlers have no Storage capability", callSite: "Storage" },
      },
    });
  });

  test("checks module-scope Storage and currentUser placement in route files and handler modules", async () => {
    const routing = { directory: "app/routes", pages: "explicit" } as const;
    const handler = "export function GET() { return { ok: true }; }\n";
    for (const [path, source] of [
      [
        "app/routes/api/me.ts",
        `import { currentUser } from "karst/auth";\nconst me = currentUser();\n${handler}`,
      ],
      [
        "app/routes/api/files.ts",
        `import { Storage } from "karst/storage";\nconst s = Storage;\n${handler}`,
      ],
    ] as const) {
      await expect(
        normalizeProjectModulesBase([{ path, source }], {
          catalogRecords: EMPTY_CATALOG_RECORDS,
          ...{ routing },
        }),
        path,
      ).rejects.toMatchObject({
        code: "KST_SERVER_FUNCTION_INVALID",
        repair: { params: { callSite: source.includes("Storage") ? "Storage" : "currentUser" } },
      });
    }
    // The module that declares a re-exported handler runs its module scope on the server too.
    await expect(
      normalizeProjectModulesBase(
        [
          {
            path: "app/lib/h.ts",
            source: `import { currentUser } from "karst/auth";\nconst me = currentUser();\n${handler}`,
          },
          { path: "app/routes/api/r.ts", source: 'export { GET } from "../../lib/h";\n' },
        ],
        { catalogRecords: EMPTY_CATALOG_RECORDS, ...{ routing } },
      ),
    ).rejects.toMatchObject({
      code: "KST_SERVER_FUNCTION_INVALID",
      repair: { params: { callSite: "currentUser" } },
    });
    // So does a module a handler route file imports, whether or not a handler calls into it.
    const clock = {
      path: "app/lib/clock.ts",
      source:
        'import { currentUser } from "karst/auth";\nconst who = currentUser();\nexport function stamp() { return String(who); }\n',
    };
    for (const source of [
      'import { stamp } from "../../lib/clock";\nexport function GET() { return { at: stamp() }; }\n',
      `import "../../lib/clock";\n${handler}`,
    ]) {
      await expect(
        normalizeProjectModulesBase([clock, { path: "app/routes/api/r.ts", source }], {
          catalogRecords: EMPTY_CATALOG_RECORDS,
          ...{ routing },
        }),
        source,
      ).rejects.toMatchObject({
        code: "KST_SERVER_FUNCTION_INVALID",
        repair: { params: { callSite: "currentUser" } },
      });
    }
    // In a handler body `currentUser()` is admitted (it answers null).
    await expect(
      normalizeProjectModulesBase(
        [
          {
            path: "app/routes/api/me.ts",
            source:
              'import { currentUser } from "karst/auth";\nexport function GET() { return { user: currentUser() }; }\n',
          },
        ],
        { catalogRecords: EMPTY_CATALOG_RECORDS, ...{ routing } },
      ),
    ).resolves.toBeDefined();
  });

  test("a local shadow of a named operation remains ordinary", async () => {
    await expect(
      normalizeSource(
        `import { find } from "karst/db";
export function local(find: string) { return find; }
`,
      ),
    ).resolves.toBeDefined();
  });

  test("an inline query refuses a helper call hidden in an ordinary read option", async () => {
    const source = `import { find, create } from "karst/db";
async function helperThatWrites() { "use server";
  return create({ collection: "tasks", data: { title: "hidden" } });
}
async function load() { "use server";
  return find({ collection: "tasks", where: { title: { equals: helperThatWrites() } } });
}`;
    const module = await normalizeSource(source);
    const imports = [
      { local: "find", imported: "find", specifier: "karst/db" },
      { local: "create", imported: "create", specifier: "karst/db" },
    ];
    const declaration = module.children.find(
      (node) => node.kind === "FuncDecl" && node.atoms[0] === "load",
    );
    if (declaration === undefined) throw new Error("query source declaration is absent");
    expect(querySourceEffectReason(declaration, imports)).toContain(
      "callable helperThatWrites is outside the closed observational query envelope",
    );
    const safe = await normalizeSource(
      `import { find } from "karst/db";
async function load() { "use server";
  return find({ collection: "tasks", where: { title: { equals: "visible" } } });
}`,
    );
    const safeDeclaration = safe.children.find(
      (node) => node.kind === "FuncDecl" && node.atoms[0] === "load",
    );
    if (safeDeclaration === undefined) throw new Error("safe query source declaration is absent");
    expect(querySourceEffectReason(safeDeclaration, imports.slice(0, 1))).toBeNull();
  });

  test("an inline query admits relationshipOptions as a read", async () => {
    const module = await normalizeSource(
      `import { relationshipOptions } from "karst/db";
async function load(name: string) { "use server";
  return relationshipOptions({ collection: "deals", field: name as never });
}`,
    );
    const declaration = module.children.find(
      (node) => node.kind === "FuncDecl" && node.atoms[0] === "load",
    );
    if (declaration === undefined) throw new Error("query source declaration is absent");
    expect(
      querySourceEffectReason(declaration, [
        { local: "relationshipOptions", imported: "relationshipOptions", specifier: "karst/db" },
      ]),
    ).toBeNull();
  });

  test.each([
    ["catch binding", "try { return 1; } catch (error) { return error; }", null],
    ["catch pattern", "try { return 1; } catch ({ message }) { return message; }", null],
    ["catch array pattern", "try { return 1; } catch ([message]) { return message; }", null],
    ["optional catch", "try { return 1; } catch { return 2; }", null],
    ["finally", "try { return 1; } finally { const done = true; }", null],
    [
      "writing try",
      "try { helperThatWrites(); } catch (error) { return error; }",
      "callable helperThatWrites",
    ],
    [
      "writing catch",
      "try { return 1; } catch (error) { helperThatWrites(); }",
      "callable helperThatWrites",
    ],
    [
      "writing finally",
      "try { return 1; } catch (error) { return error; } finally { helperThatWrites(); }",
      "callable helperThatWrites",
    ],
    [
      "catch default",
      "try { return 1; } catch ({ value = helperThatWrites() }) { return value; }",
      "callable helperThatWrites",
    ],
    [
      "shadowed read",
      "try { return 1; } catch (find) { return find({ collection: 'tasks' }); }",
      "callable find",
    ],
    [
      "binding outside catch",
      "try { return 1; } catch (error) { return error; } finally { return error; }",
      "free binding error",
    ],
    [
      "shadowed Drizzle",
      "try { return 1; } catch (drizzle) { return drizzle.select(helperThatWrites()); }",
      "member-call capability",
    ],
    [
      "shadowed namespace",
      "try { return 1; } catch (DB) { return DB.drizzle.select(helperThatWrites()); }",
      "member-call capability",
    ],
    ["caught callable", "try { return 1; } catch (error) { return error(); }", "callable error"],
  ] as const)(
    "the closed query envelope handles %s in Try (#1048)",
    async (_name, body, refused) => {
      const imports = [
        { local: "find", imported: "find", specifier: "karst/db" },
        { local: "create", imported: "create", specifier: "karst/db" },
        { local: "drizzle", imported: "drizzle", specifier: "karst/db" },
        { local: "DB", imported: "*", specifier: "karst/db" },
      ];
      const module = await normalizeSource(
        `import { find, create, drizzle } from "karst/db";
import * as DB from "karst/db";
async function helperThatWrites() { "use server"; return create({ collection: "tasks", data: { title: "hidden" } }); }
async function load() { "use server"; ${body} }
`,
      );
      const declaration = module.children.find(
        (node) => node.kind === "FuncDecl" && node.atoms[0] === "load",
      );
      if (declaration === undefined) throw new Error("query source declaration is absent");
      const reason = querySourceEffectReason(declaration, imports);
      if (refused === null) expect(reason).toBeNull();
      else expect(reason).toContain(refused);
    },
  );

  test("an optional call's arguments stay inside the closed query envelope", async () => {
    // `a?.b(effect())` is checked as `a.b(effect())`: the rebuilt Call keeps every argument.
    const imports = [
      { local: "db", imported: "*", specifier: "karst/db" },
      { local: "create", imported: "create", specifier: "karst/db" },
    ];
    const reason = async (argument: string): Promise<string | null> => {
      const module = await normalizeSource(
        `import * as db from "karst/db";
import { create } from "karst/db";
async function helperThatWrites() { "use server";
  return create({ collection: "tasks", data: { title: "hidden" } });
}
async function load() { "use server";
  return db?.find({ collection: "tasks", where: { title: { equals: ${argument} } } });
}`,
      );
      const declaration = module.children.find(
        (node) => node.kind === "FuncDecl" && node.atoms[0] === "load",
      );
      if (declaration === undefined) throw new Error("query source declaration is absent");
      return querySourceEffectReason(declaration, imports);
    };
    expect(await reason('"visible"')).toBeNull();
    expect(await reason("helperThatWrites()")).toContain(
      "callable helperThatWrites is outside the closed observational query envelope",
    );
  });

  test("the closed query envelope walks runtime children beside type edges", async () => {
    // The generic descent skips only type-edge children; an effect in a runtime sibling of
    // an annotation or a type-argument list is still walked.
    const imports = [
      { local: "find", imported: "find", specifier: "karst/db" },
      { local: "create", imported: "create", specifier: "karst/db" },
    ];
    const reason = async (body: string): Promise<string | null> => {
      const module = await normalizeSource(
        `import { find, create } from "karst/db";
async function helperThatWrites() { "use server";
  return create({ collection: "tasks", data: { title: "hidden" } });
}
async function load() { "use server";
${body}
  return find({ collection: "tasks" });
}`,
      );
      const declaration = module.children.find(
        (node) => node.kind === "FuncDecl" && node.atoms[0] === "load",
      );
      if (declaration === undefined) throw new Error("query source declaration is absent");
      return querySourceEffectReason(declaration, imports);
    };
    const refused = "callable helperThatWrites is outside the closed observational query envelope";
    expect(await reason('  const title: string = "visible";')).toBeNull();
    expect(await reason("  const title: string = helperThatWrites();")).toContain(refused);
    const tag = "  const tag = (parts: TemplateStringsArray, value: string) => parts[0] + value;\n";
    expect(await reason(`${tag}  const title = tag<string>\`a${"${"}"visible"}\`;`)).toBeNull();
    expect(
      await reason(`${tag}  const title = tag<string>\`a${"${"}helperThatWrites()}\`;`),
    ).toContain(refused);
    const box = "  const Box = function (value: string) { return value; };\n";
    expect(await reason(`${box}  const boxed = new Box<string>("visible");`)).toBeNull();
    expect(await reason(`${box}  const boxed = new Box<string>(helperThatWrites());`)).toContain(
      refused,
    );
    expect(await reason("  const rows = [helperThatWrites()] as Array<string>;")).toContain(
      refused,
    );
  });

  test("keeps one named representation regardless of annotations", async () => {
    const typed = await normalizeSource(
      `export async function echo(value: string): Promise<string> {
  "use server";
  return value;
}
`,
    );
    const inferred = await normalizeSource(
      `export async function echo(value) {
  "use server";
  return value;
}
`,
    );

    expect(typed.children[0]).toMatchObject({
      kind: "FuncDecl",
      atoms: ["echo", "server", "async"],
      exported: true,
    });
    expect(inferred.children[0]).toMatchObject({
      kind: "FuncDecl",
      atoms: ["echo", "server", "async"],
      exported: true,
    });

    for (const module of [typed, inferred]) {
      const printed = printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
      expect(printed).toContain("export async function echo");
      expect(printed).toContain('  "use server";');
      expect(deepEqualNode(await normalizeSource(printed), module)).toBe(true);
    }
  });

  test("annotations do not change the canonical server-function transport", async () => {
    const typed = await normalizeSource(
      `export async function save(
  id: string,
  form: FormData,
): Promise<string> {
  "use server";
  return id;
}
`,
    );
    const inferred = await normalizeSource(
      `export async function save(id, form) {
  "use server";
  return id;
}
`,
    );

    const canonicalTransport = {
      args: {
        elements: [{ kind: "canonical" }, { kind: "server-function-argument" }],
      },
      result: { kind: "canonical" },
    } as const;
    expect(reifyServerFunctionTransport(typed.children[0]!)).toEqual(canonicalTransport);
    expect(reifyServerFunctionTransport(inferred.children[0]!)).toEqual(canonicalTransport);
  });

  test("annotations outside the transport grammar remain ordinary TypeScript", async () => {
    const module = await normalizeSource(
      `export async function inspect(input: Date): Promise<Date> {
  "use server";
  return new Date(input);
}
`,
    );
    expect(reifyServerFunctionTransport(module.children[0]!)).toEqual({
      args: { elements: [{ kind: "server-function-argument" }] },
      result: { kind: "canonical" },
    });
  });

  test("compiled server functions retain ordinary ambient server authority", async () => {
    await expect(
      normalizeSource(
        `export async function inspect(value) {
  "use server";
  const normalized = value.trim();
  return process.env["PREFIX"] + normalized;
}
`,
      ),
    ).resolves.toMatchObject({
      children: [
        expect.objectContaining({
          kind: "FuncDecl",
          atoms: ["inspect", "server", "async"],
        }),
      ],
    });
  });
});

describe("server-operation exact refusal grammar", () => {
  test("leaves a member method named action as an ordinary Call node", async () => {
    const module = await normalizeSource(
      `const helpers = { action: (value: unknown) => value };
function saveTodo() {}
export function ordinary() {
  const value = helpers.action(saveTodo);
  return value;
}
`,
    );
    expect(collect(module, "ActionDecl")).toHaveLength(0);
    expect(collect(module, "Call")).toContainEqual(
      expect.objectContaining({
        children: expect.arrayContaining([
          expect.objectContaining({
            kind: "Member",
            atoms: ["action"],
          }),
        ]),
      }),
    );
  });

  test.each([
    [
      "generator",
      `export async function* saveTodo(title: string): Promise<string> {
  "use server";
  return title;
}
`,
    ],
    [
      "default parameter",
      `export async function saveTodo(title: string = ""): Promise<string> {
  "use server";
  return title;
}
`,
    ],
    [
      "destructured parameter",
      `export async function saveTodo({ title }: { title: string }): Promise<string> {
  "use server";
  return title;
}
`,
    ],
    [
      "overload",
      `export function saveTodo(title: string): Promise<string>;
export async function saveTodo(title: string): Promise<string> {
  "use server";
  return title;
}
`,
    ],
    [
      "default export",
      `export default async function saveTodo(title: string): Promise<string> {
  "use server";
  return title;
}
`,
    ],
  ])(
    "%s refuses through KST_SERVER_FUNCTION_INVALID declaration repair",
    async (_label, source) => {
      const error = await refusal(source);
      expect(error).toMatchObject({
        code: "KST_SERVER_FUNCTION_INVALID",
        repair: {
          id: "fix-server-operation",
          params: { reason: expect.any(String), declaration: expect.any(String) },
        },
      });
    },
  );

  // Parameter annotations are optional, while the named shape (with an optional named rest
  // parameter) remains part of server-function admission.
  test.each([
    [
      "unannotated default parameter",
      `export async function saveTodo(title = "") {
  "use server";
  return title;
}
`,
    ],
    [
      "unannotated object-destructured parameter",
      `export async function saveTodo({ title }) {
  "use server";
  return title;
}
`,
    ],
    [
      "unannotated array-destructured parameter",
      `export async function saveTodo([title]) {
  "use server";
  return title;
}
`,
    ],
  ])(
    "%s refuses KST_SERVER_FUNCTION_INVALID and names the supported parameter shape",
    async (_label, source) => {
      const error = await refusal(source);
      expect(error.code).toBe("KST_SERVER_FUNCTION_INVALID");
      expect(error.detail).toMatch(/server parameters must be named parameters/);
      expect(error.repair).toMatchObject({
        id: "fix-server-operation",
        params: { reason: expect.any(String), declaration: expect.any(String) },
      });
    },
  );

  test.each([
    [
      "module server export",
      '"use server";\nexport const save = async function (this: void, a: number): Promise<number> { return a; };\n',
    ],
    [
      "named server function",
      'export async function save(this: void, a: number): Promise<number> {\n  "use server";\n  return a;\n}\n',
    ],
  ])("a %s with a `this` parameter refuses KST_SERVER_FUNCTION_INVALID", async (_label, source) => {
    const error = await refusal(source);
    expect(error.code).toBe("KST_SERVER_FUNCTION_INVALID");
    expect(error.repair).toMatchObject({ id: "fix-server-operation" });
  });

  test("validation refuses a `this` parameter on a module server export", async () => {
    const module = await normalizeSource(
      '"use server";\nexport const save = async function (self: void, a: number): Promise<number> { return a; };\n',
    );
    const renamed = (node: NormNode): NormNode => ({
      ...node,
      atoms: node.atoms.map((atom) => (atom === "self" ? "this" : atom)),
      children: node.children.map(renamed),
    });
    expect(() => validateNode(renamed(module))).toThrowError(
      /KST_MALFORMED_WIRE_INPUT.*a server function has no `this` parameter/,
    );
  });

  test("computed type keys do not alter runtime transport", async () => {
    const module = await normalizeSource(
      `export async function inspect(
  input: { ["title"]: string },
): Promise<string> {
  "use server";
  return input.title;
}
`,
    );
    expect(reifyServerFunctionTransport(module.children[0]!)).toEqual({
      args: { elements: [{ kind: "server-function-argument" }] },
      result: { kind: "canonical" },
    });
  });

  test("a module-wide use server directive admits the same declaration as the function-scoped spelling", async () => {
    const moduleScoped = await normalizeSource(
      `"use server";
export async function echo(value: string): Promise<string> {
  return value;
}
`,
    );
    const fnScoped = await normalizeSource(
      `export async function echo(value: string): Promise<string> {
  "use server";
  return value;
}
`,
    );
    expect(moduleScoped.children.map((child) => child.kind)).toEqual(["FuncDecl"]);
    expect(fnScoped.children.map((child) => child.kind)).toEqual(["FuncDecl"]);
    // Only the module's placement atom differs.
    expect(moduleScoped.children[0]!.id).toBe(fnScoped.children[0]!.id);
    expect(moduleScoped.atoms).toEqual(["server-module"]);
    expect(fnScoped.atoms).toEqual([]);
  });
});

describe("server-operation project/wire admission", () => {
  test("refuses an uncalled currentUser helper default in a sibling server-tier file", async () => {
    const error = await normalizeProjectModules([
      {
        path: "app/helpers.tsx",
        source: `import { currentUser } from "karst/auth";
export function helper(f = currentUser()) { return f; }
export async function ping(): Promise<string> {
  "use server";
  return "ok";
}
`,
      },
      {
        path: "app/main.tsx",
        source: `import { helper } from "./helpers";
export async function whoAmI(): Promise<string> {
  "use server";
  return "ok";
}
`,
      },
    ]).then(
      () => {
        throw new Error("expected cross-file uncalled helper default refusal");
      },
      (caught) => caught as NormalizeError,
    );
    expect(error).toMatchObject({
      code: "KST_SERVER_FUNCTION_INVALID",
      repair: {
        id: "fix-server-operation",
        params: {
          reason: "imported currentUser is not an admitted server-operation placement",
          callSite: "currentUser",
        },
      },
    });
  });

  test("refuses asSystem outside a server body, as currentUser refuses", async () => {
    const error = await normalizeProjectModules([
      {
        path: "app/main.ts",
        source: `import { asSystem } from "karst/auth";
const rows = asSystem(() => 1);
export async function run() { "use server"; return rows; }
`,
      },
    ]).then(
      () => {
        throw new Error("expected a placement refusal");
      },
      (caught) => caught as NormalizeError,
    );
    expect(error).toMatchObject({
      code: "KST_SERVER_FUNCTION_INVALID",
      repair: {
        id: "fix-server-operation",
        params: {
          reason: "imported asSystem is not an admitted server-operation placement",
          callSite: "asSystem",
        },
      },
    });
  });

  async function projectPlacementRefusal(
    files: Parameters<typeof normalizeProjectModules>[0],
  ): Promise<NormalizeError> {
    return normalizeProjectModules(files).then(
      () => {
        throw new Error("expected cross-file placement refusal");
      },
      (caught) => caught as NormalizeError,
    );
  }

  const placementCurrentUser = {
    code: "KST_SERVER_FUNCTION_INVALID",
    repair: {
      id: "fix-server-operation",
      params: {
        reason: "imported currentUser is not an admitted server-operation placement",
        callSite: "currentUser",
      },
    },
  } as const;

  const placementStorage = {
    code: "KST_SERVER_FUNCTION_INVALID",
    repair: {
      id: "fix-server-operation",
      params: {
        reason: "imported Storage is not an admitted server-operation placement",
        callSite: "Storage",
      },
    },
  } as const;

  // A same-name parameter shadows the import inside its own default, so these helpers also read
  // the import where it is admitted; the import stays a value binding and the shadowed default
  // is what the placement check refuses.
  const CURRENT_USER_SERVER_READ = `export async function who(): Promise<string> {
  "use server";
  return String(await currentUser());
}
`;
  const STORAGE_SERVER_READ = `export async function drop(): Promise<void> {
  "use server";
  await Storage.delete({ ref: "other" });
}
`;

  test("the added server reads alone are admitted placements", async () => {
    for (const [head, read] of [
      ['import { currentUser } from "karst/auth";', CURRENT_USER_SERVER_READ],
      ['import { Storage } from "karst/storage";', STORAGE_SERVER_READ],
    ]) {
      await expect(
        normalizeProjectModules([
          {
            path: "app/helpers.tsx",
            source: `${head}\nexport function helper(x = 1) { return x; }\n${read}`,
          },
          {
            path: "app/main.tsx",
            source: `import { helper } from "./helpers";
export async function whoAmI(): Promise<string> {
  "use server";
  return String(helper());
}
`,
          },
        ]),
      ).resolves.toBeDefined();
    }
  });

  test("refuses a direct client helper default currentUser imported by a server file", async () => {
    const error = await projectPlacementRefusal([
      {
        path: "app/helpers.tsx",
        source: `import { currentUser } from "karst/auth";
export function helper(f = currentUser()) { return f; }
`,
      },
      {
        path: "app/main.tsx",
        source: `import { helper } from "./helpers";
export async function whoAmI(): Promise<string> {
  "use server";
  return String(helper());
}
`,
      },
    ]);
    expect(error).toMatchObject(placementCurrentUser);
  });

  describe("a project with both a karst/db and a currentUser placement refusal", () => {
    const dbRefusal = `import { find } from "karst/db";
export function list() { return find({ collection: "tasks" }); }
`;
    const currentUserRefusal = `import { currentUser } from "karst/auth";
export function helper(f = currentUser()) { return f; }
export async function whoAmI(): Promise<string> {
  "use server";
  return "ok";
}
`;

    test("reports the currentUser refusal when the karst/db one is in an earlier module", async () => {
      const error = await projectPlacementRefusal([
        { path: "app/a.tsx", source: dbRefusal },
        { path: "app/main.tsx", source: currentUserRefusal },
      ]);
      expect(error).toMatchObject(placementCurrentUser);
    });

    test("reports the currentUser refusal when the karst/db one comes first in its module", async () => {
      const error = await projectPlacementRefusal([
        {
          path: "app/main.tsx",
          source: `${dbRefusal.split("\n")[0]}\n${currentUserRefusal.split("\n")[0]}\n${[
            dbRefusal.split("\n")[1],
            ...currentUserRefusal.split("\n").slice(1),
          ].join("\n")}`,
        },
      ]);
      expect(error).toMatchObject(placementCurrentUser);
    });
  });

  test("a side-effect import puts its project target in the server closure", async () => {
    const helpers = {
      path: "app/helpers.tsx",
      source: `import { currentUser } from "karst/auth";
export function helper(f = currentUser()) { return f; }
`,
    };
    const main = (head: string) => ({
      path: "app/main.tsx",
      source: `${head}export async function whoAmI(): Promise<string> {
  "use server";
  return "ok";
}
`,
    });
    // Outside the closure the client helper is not a server placement.
    await expect(normalizeProjectModules([helpers, main("")])).resolves.toBeDefined();
    // `import "./helpers"` evaluates it with the server module.
    expect(await projectPlacementRefusal([helpers, main('import "./helpers";\n')])).toMatchObject(
      placementCurrentUser,
    );
  });

  // `import()` and a re-export evaluate their target on the server too (#1196).
  test("a dynamic import or a re-export puts its project target in the server closure", async () => {
    const audit = {
      path: "app/audit.ts",
      source: `import { currentUser } from "karst/auth";
const who = currentUser();
export function record() { return String(who); }
`,
    };
    const dynamic = {
      path: "app/main.ts",
      source: `"use server";
export async function save(): Promise<string> {
  const { record } = await import("./audit");
  return record();
}
`,
    };
    expect(await projectPlacementRefusal([audit, dynamic])).toMatchObject(placementCurrentUser);
    // A constant specifier is its literal.
    const constant = {
      path: "app/main.ts",
      source: `"use server";
const AUDIT = "./audit";
export async function save(): Promise<string> {
  const { record } = await import(AUDIT);
  return record();
}
`,
    };
    expect(await projectPlacementRefusal([audit, constant])).toMatchObject(placementCurrentUser);
    const barrel = {
      path: "app/barrel.ts",
      source: `export { record } from "./audit";
export function label() { return "tasks"; }
`,
    };
    const reExported = {
      path: "app/main.ts",
      source: `"use server";
import { label } from "./barrel";
export async function save(): Promise<string> { return label(); }
`,
    };
    expect(await projectPlacementRefusal([audit, barrel, reExported])).toMatchObject(
      placementCurrentUser,
    );
  });

  test("refuses a direct client helper body currentUser imported by a server file", async () => {
    const error = await projectPlacementRefusal([
      {
        path: "app/helpers.tsx",
        source: `import { currentUser } from "karst/auth";
export function helper() { return currentUser(); }
`,
      },
      {
        path: "app/main.tsx",
        source: `import { helper } from "./helpers";
export async function whoAmI(): Promise<string> {
  "use server";
  return String(helper());
}
`,
      },
    ]);
    expect(error).toMatchObject(placementCurrentUser);
  });

  test("refuses a direct client top-level currentUser() imported by a server file", async () => {
    const error = await projectPlacementRefusal([
      {
        path: "app/helpers.tsx",
        source: `import { currentUser } from "karst/auth";
export const leaked = currentUser();
`,
      },
      {
        path: "app/main.tsx",
        source: `import { leaked } from "./helpers";
export async function whoAmI(): Promise<string> {
  "use server";
  return String(leaked);
}
`,
      },
    ]);
    expect(error).toMatchObject(placementCurrentUser);
  });

  test("refuses a same-name client helper default Storage.delete imported by a server file", async () => {
    const error = await projectPlacementRefusal([
      {
        path: "app/helpers.tsx",
        source: `import { Storage } from "karst/storage";
export function helper(Storage = Storage.delete({ ref: "secret" })) { return Storage; }
${STORAGE_SERVER_READ}`,
      },
      {
        path: "app/main.tsx",
        source: `import { helper } from "./helpers";
export async function whoAmI(): Promise<string> {
  "use server";
  return helper();
}
`,
      },
    ]);
    expect(error).toMatchObject(placementStorage);
  });

  test.each([
    [
      "a same-name IIFE param default currentUser",
      `import { currentUser } from "karst/auth";
export function helper(currentUser = (() => currentUser())()) { return currentUser; }
${CURRENT_USER_SERVER_READ}`,
      "helper",
      placementCurrentUser,
    ],
    [
      "a same-name IIFE param default Storage.delete",
      `import { Storage } from "karst/storage";
export function helper(Storage = (() => Storage.delete({ ref: "secret" }))()) { return Storage; }
${STORAGE_SERVER_READ}`,
      "helper",
      placementStorage,
    ],
    [
      "a same-name IIFE destructuring default currentUser",
      `import { currentUser } from "karst/auth";
export function helper({ currentUser = (() => currentUser())() }) { return currentUser; }
${CURRENT_USER_SERVER_READ}`,
      "helper",
      placementCurrentUser,
    ],
  ])("refuses %s imported by a server file", async (_label, helperSource, imported, expected) => {
    const error = await projectPlacementRefusal([
      { path: "app/helpers.tsx", source: helperSource },
      {
        path: "app/main.tsx",
        source: `import { ${imported} } from "./helpers";
export async function whoAmI(): Promise<string> {
  "use server";
  return String(${imported}());
}
`,
      },
    ]);
    expect(error).toMatchObject(expected);
  });

  test("refuses a transitive client top-level currentUser() imported by a server file", async () => {
    const error = await projectPlacementRefusal([
      {
        path: "app/leaf.tsx",
        source: `import { currentUser } from "karst/auth";
export const leaked = currentUser();
`,
      },
      {
        path: "app/mid.tsx",
        source: `import { leaked } from "./leaf";
export function mid() { return leaked; }
`,
      },
      {
        path: "app/main.tsx",
        source: `import { mid } from "./mid";
export async function whoAmI(): Promise<string> {
  "use server";
  return String(mid());
}
`,
      },
    ]);
    expect(error).toMatchObject(placementCurrentUser);
  });

  test("refuses a cycle client top-level currentUser() imported by a server file", async () => {
    const error = await projectPlacementRefusal([
      {
        path: "app/a.tsx",
        source: `import { b } from "./b";
export function a() { return b; }
export async function whoAmI(): Promise<string> {
  "use server";
  return "ok";
}
`,
      },
      {
        path: "app/b.tsx",
        source: `import { a } from "./a";
import { currentUser } from "karst/auth";
export const leaked = currentUser();
export function b() { return a; }
`,
      },
    ]);
    expect(error).toMatchObject(placementCurrentUser);
  });

  test("keeps a client-only currentUser helper unused by any server file", async () => {
    const project = await normalizeProjectModules([
      {
        path: "app/client.tsx",
        source: `import { currentUser } from "karst/auth";
export function whoAmI() { return currentUser(); }
`,
      },
      {
        path: "app/main.tsx",
        source: `export async function ping(): Promise<string> {
  "use server";
  return "ok";
}
`,
      },
    ]);
    expect(project.files.map((file) => file.path)).toEqual(["app/client.tsx", "app/main.tsx"]);
    expect(project.files[0]!.nf.children.find((node) => node.kind === "FuncDecl")).toMatchObject({
      kind: "FuncDecl",
      atoms: ["whoAmI"],
    });
  });

  test("an untyped server export selected by a query or action root refuses at the declaration", async () => {
    // The evaluated server-module export has no function type contract, so its transport refuses.
    const server = {
      path: "app/load.ts",
      source: '"use server";\nexport const load = async () => "ok";\n',
    };
    const consumer = (declaration: string) => ({
      path: "app/main.tsx",
      source: `import { action, query } from "@solidjs/router";\nimport { load } from "./load";\n${declaration}\n`,
    });
    const refusalOf = (declaration: string) =>
      normalizeProjectModulesBase([server, consumer(declaration)], {
        catalogRecords: EMPTY_CATALOG_RECORDS,
        ...{
          admitsServerTierSpecifier: () => true,
          admitsVehicleSpecifier: () => true,
        },
      }).then(
        () => {
          throw new Error("expected refusal");
        },
        (caught) => caught as NormalizeError,
      );
    for (const declaration of [
      'export const q = query(load, "k");',
      "export const a = action(load);",
    ]) {
      expect(await refusalOf(declaration)).toMatchObject({
        code: "KST_SERVER_FUNCTION_INVALID",
        repair: { params: { declaration: "load" } },
      });
    }
  });

  test("forged operation shapes refuse as KST_MALFORMED_WIRE_INPUT at wire admission", async () => {
    const forged = await assignIds(
      proto(
        "Module",
        [],
        [
          proto(
            "InlineServerCallableDecl",
            ["saveTodo"],
            [proto("ParamList"), proto("Missing"), proto("Block"), proto("Missing")],
          ),
        ],
      ),
    );
    await expect(
      admitWireProject([{ path: "app/main.tsx", nf: forged }], "wire"),
    ).rejects.toMatchObject({
      code: "KST_MALFORMED_WIRE_INPUT",
      fault: "user",
      repair: { id: "refuse-wire" },
    });
  });
});

const inlineCarrier = (
  owner: string,
  params: string,
  result: string,
  body: string,
): string => `import { query as routerQuery } from "@solidjs/router";
export const ${owner} = routerQuery(async (${params}): Promise<${result}> => {
  "use server";
  ${body}
}, "${owner}");
`;

async function normalizeInlineCarriers(
  source: string,
  _owners: readonly string[],
): Promise<NormNode> {
  const project = await normalizeProjectModulesBase([{ path: "app/main.tsx", source }], {
    catalogRecords: EMPTY_CATALOG_RECORDS,
    ...{
      admitsVehicleSpecifier: (specifier) => specifier === "@solidjs/router",
    },
  });
  return project.files[0]!.nf;
}

function normalizeInlineNativeProject(files: Parameters<typeof normalizeProjectModulesBase>[0]) {
  return normalizeProjectModulesBase(files, {
    catalogRecords: EMPTY_CATALOG_RECORDS,
    ...{
      admitsVehicleSpecifier: (specifier) => specifier === "@solidjs/router",
    },
  });
}

function findKind(node: NormNode, kind: string): NormNode | undefined {
  if (node.kind === kind) return node;
  for (const child of node.children) {
    const hit = findKind(child, kind);
    if (hit !== undefined) return hit;
  }
  return undefined;
}

test.each([
  [
    "CoreActionDecl",
    "none",
    'import { action as coreAction } from "solid-js";\nexport const native = coreAction(async function* task(): AsyncGenerator<void, number, void> { yield; return 1; });\n',
  ],
  [
    "RouterClientActionDecl",
    "none",
    'import { action as routerAction } from "@solidjs/router";\nexport const native = routerAction(async () => 1);\n',
  ],
  [
    "RouterServerActionDecl",
    "named-use-server",
    'import { action as routerAction } from "@solidjs/router";\nasync function save(): Promise<number> { "use server"; return 1; }\nexport const native = routerAction(save);\n',
  ],
  [
    "RouterClientQueryDecl",
    "none",
    'import { query as routerQuery } from "@solidjs/router";\nexport const native = routerQuery(async () => 1, "native");\n',
  ],
  [
    "RouterServerQueryDecl",
    "inline-use-server",
    'import { query as routerQuery } from "@solidjs/router";\nexport const native = routerQuery(async (): Promise<number> => { "use server"; return 1; }, "native");\n',
  ],
  [
    "RouterServerQueryDecl",
    "explicit-get-use-server",
    'import { query as routerQuery } from "@solidjs/router";\nimport { GET } from "@solidjs/web/server-functions";\nasync function read(): Promise<number> { "use server"; return 1; }\nconst getLoad = GET(read);\nexport const native = routerQuery(getLoad, "native");\n',
  ],
] as const)(
  "native Solid %s is one exact Call leaf and survives print/re-lower",
  async (kind, serverCandidate, source) => {
    const project = await normalizeProjectModulesBase([{ path: "app/main.tsx", source }], {
      catalogRecords: EMPTY_CATALOG_RECORDS,
      ...{
        admitsVehicleSpecifier: (specifier) =>
          specifier === "solid-js" ||
          specifier === "@solidjs/router" ||
          specifier === "@solidjs/web/server-functions",
      },
    });
    const leaf = project.files[0]!.nf.children.find((node) => node.kind === kind)!;
    expect(leaf.atoms).toEqual(["native"]);
    // A router declaration's absent `options` field is `Missing`; CoreActionDecl has none.
    expect(leaf.children.map((child) => child.kind)).toEqual(
      kind === "CoreActionDecl" ? ["Call"] : ["Call", "Missing", "Missing"],
    );
    if (kind === "CoreActionDecl") {
      expect(leaf.children[0]!.children[2]).toMatchObject({
        kind: "FunctionExpr",
        atoms: ["async-generator", "task"],
      });
    }

    const printed = printProject(project)[0]!.text;
    const relowered = await normalizeProjectModulesBase(
      [{ path: "app/main.tsx", source: printed }],
      {
        catalogRecords: EMPTY_CATALOG_RECORDS,
        ...{
          admitsVehicleSpecifier: (specifier) =>
            specifier === "solid-js" ||
            specifier === "@solidjs/router" ||
            specifier === "@solidjs/web/server-functions",
        },
      },
    );
    expect(relowered.files[0]!.nf.id).toBe(project.files[0]!.nf.id);
    await expect(
      admitWireProject(
        project.files.map(({ path, nf, imports }) => ({
          path,
          nf: decode(encode(nf)),
          imports,
        })),
        "wire",
      ),
    ).resolves.toBeDefined();
  },
);

test.each([
  [
    "Router query missing key",
    'import { query } from "@solidjs/router";\nasync function client(): Promise<number> { return 1; }\nexport const native = query(client, "key");\n',
    "RouterClientQueryDecl",
    "query",
  ],
  [
    "Router action extra arguments",
    'import { action } from "@solidjs/router";\nasync function client(): Promise<number> { return 1; }\nexport const native = action(client);\n',
    "RouterClientActionDecl",
    "action",
  ],
] as const)("native Solid wire correspondence refuses %s", async (_name, source, kind, form) => {
  const project = await normalizeProjectModulesBase([{ path: "app/main.tsx", source }], {
    catalogRecords: EMPTY_CATALOG_RECORDS,
    ...{
      admitsVehicleSpecifier: (specifier) => specifier === "@solidjs/router",
    },
  });
  const file = project.files[0]!;
  const index = file.nf.children.findIndex((node) => node.kind === kind);
  const leaf = file.nf.children[index]!;
  const call = leaf.children[0]!;
  const forgedCall = {
    ...call,
    children:
      form === "query"
        ? call.children.slice(0, 2)
        : [...call.children, proto("StrLit", ["name"]), proto("StrLit", ["extra"])],
    id: undefined,
  } as unknown as ProtoNode;
  const forgedLeaf = {
    ...leaf,
    children: [forgedCall],
    id: undefined,
  } as unknown as ProtoNode;
  const forged = await assignIds({
    ...file.nf,
    children: file.nf.children.map((node, childIndex) =>
      childIndex === index ? forgedLeaf : node,
    ),
    id: undefined,
  } as unknown as ProtoNode);
  await expect(
    admitWireProject([{ path: file.path, nf: forged, imports: file.imports }], "wire"),
  ).rejects.toMatchObject({
    code: "KST_MALFORMED_WIRE_INPUT",
    detail: expect.stringContaining(
      form === "query"
        ? "Router query requires exactly source and key arguments"
        : "Router action requires source and optional name-or-options only",
    ),
  });
});

test("native Solid namespace bracket call remains outside pinned declaration syntax", async () => {
  const source = [
    'import * as Router from "@solidjs/router";',
    "function client(): number { return 1; }",
    'export const native = Router["action"](client);',
    "",
  ].join("\n");
  const project = await normalizeProjectModulesBase([{ path: "app/main.tsx", source }], {
    catalogRecords: EMPTY_CATALOG_RECORDS,
    ...{
      admitsVehicleSpecifier: (specifier) => specifier === "@solidjs/router",
    },
  });
  expect(findKind(project.files[0]!.nf, "RouterClientActionDecl")).toBeUndefined();
});

test.each([
  [
    "annotated component parameter",
    [
      'import { action } from "@solidjs/router";',
      "function client(): number { return 1; }",
      "export function App(action: (fn: () => number) => unknown) {",
      "  const native = action(client);",
      "  return <div />;",
      "}",
      "",
    ].join("\n"),
  ],
  [
    "destructured component parameter",
    [
      'import { action } from "@solidjs/router";',
      "function client(): number { return 1; }",
      "export function App({ action }: { action: (fn: () => number) => unknown }) {",
      "  const native = action(client);",
      "  return <div />;",
      "}",
      "",
    ].join("\n"),
  ],
] as const)("native Solid %s shadow remains ordinary", async (_name, source) => {
  const project = await normalizeProjectModulesBase([{ path: "app/main.tsx", source }], {
    catalogRecords: EMPTY_CATALOG_RECORDS,
    ...{
      admitsVehicleSpecifier: (specifier: string) => specifier === "@solidjs/router",
    },
  });
  const component = project.files[0]!.nf.children.find((node) => node.kind === "ComponentDecl")!;
  expect(
    componentParts(component).block.children.some(
      (node) => node.kind === "VarDecl" && node.children[0]?.atoms[0] === "native",
    ),
  ).toBe(true);
  expect(findKind(component, "RouterClientActionDecl")).toBeUndefined();
});

test("native Solid exact resolved declarations classify without a roster", async () => {
  const source = [
    'import { action } from "@solidjs/router";',
    'async function save(): Promise<number> { "use server"; return 1; }',
    "export const native = action(save);",
    "",
  ].join("\n");
  const project = await normalizeProjectModulesBase([{ path: "app/main.tsx", source }], {
    catalogRecords: EMPTY_CATALOG_RECORDS,
    ...{
      admitsVehicleSpecifier: (specifier) => specifier === "@solidjs/router",
    },
  });
  expect(findKind(project.files[0]!.nf, "RouterServerActionDecl")?.atoms).toEqual(["native"]);
});

test("native Solid optional query call refuses without erasing source syntax", async () => {
  const source =
    'import { query } from "@solidjs/router";\nfunction client(): number { return 1; }\nexport const native = query?.(client, "key");\n';
  await expect(
    normalizeProjectModulesBase([{ path: "app/main.tsx", source }], {
      catalogRecords: EMPTY_CATALOG_RECORDS,
      ...{
        admitsVehicleSpecifier: (specifier) => specifier === "@solidjs/router",
      },
    }),
  ).rejects.toMatchObject({
    code: "KST_UNSUPPORTED_SOURCE_FORM",
    repair: { id: "fix-parse-error" },
    detail: expect.stringContaining("require a plain non-optional call"),
  });
});

test.each([
  [
    "core action zero arguments",
    'import { action } from "solid-js";\nexport const native = action();\n',
    "CoreActionDecl",
  ],
  [
    "core action extra argument",
    'import { action } from "solid-js";\nfunction client(): number { return 1; }\nexport const native = action(client, "extra");\n',
    "CoreActionDecl",
  ],
  [
    "Router action zero arguments",
    'import { action } from "@solidjs/router";\nexport const native = action();\n',
    "RouterClientActionDecl",
  ],
  [
    "Router action extra argument",
    'import { action } from "@solidjs/router";\nfunction client(): number { return 1; }\nexport const native = action(client, "name", "extra");\n',
    "RouterClientActionDecl",
  ],
  [
    "Router action unrelated option",
    'import { action } from "@solidjs/router";\nfunction client(): number { return 1; }\nexport const native = action(client, { name: "save", method: "post" });\n',
    "RouterClientActionDecl",
  ],
  [
    "Router query missing key",
    'import { query } from "@solidjs/router";\nfunction client(): number { return 1; }\nexport const native = query(client);\n',
    "RouterClientQueryDecl",
  ],
  [
    "Router query extra argument",
    'import { query } from "@solidjs/router";\nfunction client(): number { return 1; }\nexport const native = query(client, "key", "extra");\n',
    "RouterClientQueryDecl",
  ],
  [
    "Router query object key",
    'import { query } from "@solidjs/router";\nfunction client(): number { return 1; }\nexport const native = query(client, { key: "value" });\n',
    "RouterClientQueryDecl",
  ],
] as const)(
  "native Solid exact grammar refuses %s before leaf creation",
  async (_name, source, _kind) => {
    await expect(
      normalizeProjectModulesBase([{ path: "app/main.tsx", source }], {
        catalogRecords: EMPTY_CATALOG_RECORDS,
        ...{
          admitsVehicleSpecifier: (specifier) =>
            specifier === "solid-js" || specifier === "@solidjs/router",
        },
      }),
    ).rejects.toMatchObject({ code: "KST_UNSUPPORTED_SOURCE_FORM" });
  },
);

test.each([
  ["string name", '"save"'],
  ["empty options", "{}"],
  ["named options", '{ name: "save" }'],
] as const)(
  "native Router action admits pinned %s and survives public wire",
  async (_name, option) => {
    const source = [
      'import { action } from "@solidjs/router";',
      "async function client(): Promise<number> { return 1; }",
      `export const native = action(client, ${option});`,
      "",
    ].join("\n");
    const project = await normalizeProjectModulesBase([{ path: "app/main.tsx", source }], {
      catalogRecords: EMPTY_CATALOG_RECORDS,
      ...{
        admitsVehicleSpecifier: (specifier) => specifier === "@solidjs/router",
      },
    });
    await expect(
      admitWireProject(
        project.files.map(({ path, nf, imports }) => ({ path, nf, imports })),
        "wire",
      ),
    ).resolves.toBeDefined();
  },
);

test("native Router query retains the pinned dynamic key subset without managed authority", async () => {
  const source = [
    'import { query } from "@solidjs/router";',
    "async function client(): Promise<number> { return 1; }",
    'function key(): string { return "key"; }',
    "export const native = query(client, key());",
    "",
  ].join("\n");
  const project = await normalizeProjectModulesBase([{ path: "app/main.tsx", source }], {
    catalogRecords: EMPTY_CATALOG_RECORDS,
    ...{
      admitsVehicleSpecifier: (specifier) => specifier === "@solidjs/router",
    },
  });
  await expect(
    admitWireProject(
      project.files.map(({ path, nf, imports }) => ({ path, nf, imports })),
      "wire",
    ),
  ).resolves.toBeDefined();
});

test("component capture admission recognizes a direct native Router query read", async () => {
  const source = [
    'import { query } from "@solidjs/router";',
    "async function load(_client: string): Promise<readonly string[]> { return []; }",
    'export const tasks = query(load, "tasks");',
    'export default function App() { return <main>{tasks("browser")}</main>; }',
    "",
  ].join("\n");
  const project = await normalizeProjectModulesBase([{ path: "app/main.tsx", source }], {
    catalogRecords: EMPTY_CATALOG_RECORDS,
    ...{
      admitsVehicleSpecifier: (specifier) => specifier === "@solidjs/router",
    },
  });
  expect(
    project.files[0]?.nf.children.some(
      (node) => node.kind === "RouterClientQueryDecl" && node.atoms[0] === "tasks",
    ),
  ).toBe(true);
});

test("native Solid local and const-barrel callee aliases survive public wire admission", async () => {
  const local = [
    'import * as Router from "@solidjs/router";',
    "const aliased = Router.action;",
    "function client(): number { return 1; }",
    "export const native = aliased(client);",
    "",
  ].join("\n");
  const localProject = await normalizeProjectModulesBase(
    [{ path: "app/main.tsx", source: local }],
    {
      catalogRecords: EMPTY_CATALOG_RECORDS,
      ...{
        admitsVehicleSpecifier: (specifier) => specifier === "@solidjs/router",
      },
    },
  );
  await expect(
    admitWireProject(
      localProject.files.map(({ path, nf, imports }) => ({ path, nf, imports })),
      "wire",
    ),
  ).resolves.toBeDefined();

  const componentLocal = [
    'import * as Router from "@solidjs/router";',
    "function client(): number { return 1; }",
    "export function App(props: {}) {",
    "  const aliased = Router.action;",
    "  const native = aliased(client);",
    "  return <div />;",
    "}",
    "",
  ].join("\n");
  const componentProject = await normalizeProjectModulesBase(
    [{ path: "app/main.tsx", source: componentLocal }],
    {
      catalogRecords: EMPTY_CATALOG_RECORDS,
      ...{
        admitsVehicleSpecifier: (specifier) => specifier === "@solidjs/router",
      },
    },
  );
  await expect(
    admitWireProject(
      componentProject.files.map(({ path, nf, imports }) => ({ path, nf, imports })),
      "wire",
    ),
  ).resolves.toBeDefined();

  const barrel = [
    'import { action as importedAction } from "@solidjs/router";',
    "export const routerAction = importedAction;",
    "",
  ].join("\n");
  const consumer = [
    'import { routerAction } from "./barrel";',
    "function client(): number { return 1; }",
    "export const native = routerAction(client);",
    "",
  ].join("\n");
  const barrelProject = await normalizeProjectModulesBase(
    [
      { path: "app/barrel.ts", source: barrel },
      { path: "app/main.tsx", source: consumer },
    ],
    {
      catalogRecords: EMPTY_CATALOG_RECORDS,
      ...{
        admitsVehicleSpecifier: (specifier) => specifier === "@solidjs/router",
      },
    },
  );
  await expect(
    admitWireProject(
      barrelProject.files.map(({ path, nf, imports }) => ({ path, nf, imports })),
      "wire",
    ),
  ).resolves.toBeDefined();
});

test("native Solid wire admission independently rejects a client-to-server leaf relabel", async () => {
  const source = [
    'import { action as routerAction } from "@solidjs/router";',
    "function client(): number { return 1; }",
    "export const native = routerAction(client);",
    "",
  ].join("\n");
  const project = await normalizeProjectModulesBase([{ path: "app/main.tsx", source }], {
    catalogRecords: EMPTY_CATALOG_RECORDS,
    ...{
      admitsVehicleSpecifier: (specifier) => specifier === "@solidjs/router",
    },
  });
  const file = project.files[0]!;
  const index = file.nf.children.findIndex((node) => node.kind === "RouterClientActionDecl");
  const leaf = file.nf.children[index]!;
  const children = [...file.nf.children];
  children[index] = {
    ...leaf,
    kind: "RouterServerActionDecl",
    id: undefined,
  } as unknown as NormNode;
  const forged = await assignIds({
    ...file.nf,
    children,
    id: undefined,
  } as unknown as ProtoNode);
  await expect(
    admitWireProject([{ path: file.path, nf: forged, imports: file.imports }], "wire"),
  ).rejects.toMatchObject({ code: "KST_MALFORMED_WIRE_INPUT" });
});

test("native Solid component-param shadow forgery refuses at internal and public wire", async () => {
  const source = [
    'import { action } from "@solidjs/router";',
    "function client(): number { return 1; }",
    "export function App({ injected }: { injected: unknown }) {",
    "  const native = action(client);",
    "  return <div />;",
    "}",
    // A second reader keeps `action` a value binding once the forged parameter shadows it in App.
    "export function Other() {",
    "  const second = action(client);",
    "  return <div />;",
    "}",
    "",
  ].join("\n");
  const project = await normalizeProjectModulesBase([{ path: "app/main.tsx", source }], {
    catalogRecords: EMPTY_CATALOG_RECORDS,
    ...{
      admitsVehicleSpecifier: (specifier) => specifier === "@solidjs/router",
    },
  });
  const file = project.files[0]!;
  const componentIndex = file.nf.children.findIndex((node) => node.kind === "ComponentDecl");
  const component = file.nf.children[componentIndex]!;
  const params = component.children[0]!;
  const forgedParams = {
    ...params,
    atoms: ["injected", "action"],
    id: undefined,
  } as unknown as ProtoNode;
  const forgedComponent = {
    ...component,
    children: [forgedParams, ...component.children.slice(1)],
    id: undefined,
  } as unknown as ProtoNode;
  const forged = await assignIds({
    ...file.nf,
    children: file.nf.children.map((node, index) =>
      index === componentIndex ? forgedComponent : node,
    ),
    id: undefined,
  } as unknown as ProtoNode);
  const wire = [{ path: file.path, nf: forged, imports: file.imports }];
  await expect(admitWireProject(wire, "internal")).rejects.toMatchObject({
    code: "KST_INTERNAL_FAULT",
    fault: "system",
    detail: expect.stringContaining("project fixpoint"),
  });
  await expect(admitWireProject(wire, "wire")).rejects.toMatchObject({
    code: "KST_MALFORMED_WIRE_INPUT",
    fault: "user",
    detail: expect.stringContaining(
      'native data leaf RouterClientActionDecl "native" classifies as ordinary',
    ),
  });
});

test("native leaf does not authorize an unrelated Router redirect Call at public wire", async () => {
  const source = [
    'import { action, redirect } from "@solidjs/router";',
    "async function client(): Promise<number> { return 1; }",
    "export const native = action(client);",
    'export const unrelated = redirect("/other");',
    "",
  ].join("\n");
  const project = await normalizeProjectModulesBase([{ path: "app/main.tsx", source }], {
    catalogRecords: EMPTY_CATALOG_RECORDS,
    ...{
      admitsVehicleSpecifier: (specifier) => specifier === "@solidjs/router",
    },
  });
  await expect(
    admitWireProject(
      project.files.map(({ path, nf, imports }) => ({ path, nf, imports })),
      "wire",
    ),
  ).rejects.toMatchObject({
    code: "KST_MALFORMED_WIRE_INPUT",
    detail: expect.stringContaining("cannot authorize unrelated @solidjs/router redirect Call"),
  });
});

test.each([
  [
    "Router redirect",
    [
      'import { action, redirect } from "@solidjs/router";',
      "async function client(): Promise<number> { return 1; }",
      "export const native = action(client);",
      "function unrelated(): unknown {",
      "  const go = redirect;",
      '  return go("/other");',
      "}",
      "",
    ].join("\n"),
    "RouterClientActionDecl",
    "none",
    "@solidjs/router redirect Call",
  ],
  [
    "server-functions GET",
    [
      'import { query } from "@solidjs/router";',
      'import { GET } from "@solidjs/web/server-functions";',
      'async function load(): Promise<number> { "use server"; return 1; }',
      "const owned = GET(load);",
      'export const native = query(owned, "key");',
      "function unrelated(): unknown {",
      "  const other = GET;",
      "  return other(load);",
      "}",
      "",
    ].join("\n"),
    "RouterServerQueryDecl",
    "explicit-get-use-server",
    "@solidjs/web/server-functions GET Call",
  ],
] as const)(
  "function-local %s alias refuses in internal and public admission",
  async (_name, source, kind, serverCandidate, detail) => {
    const options = {
      admitsVehicleSpecifier: (specifier: string) =>
        specifier === "@solidjs/router" || specifier === "@solidjs/web/server-functions",
    };
    const project = await normalizeProjectModulesBase([{ path: "app/main.tsx", source }], {
      catalogRecords: EMPTY_CATALOG_RECORDS,
      ...options,
    });
    const wire = project.files.map(({ path, nf, imports }) => ({ path, nf, imports }));
    await expect(admitWireProject(wire, "internal", options)).rejects.toMatchObject({
      code: "KST_INTERNAL_FAULT",
      fault: "system",
      detail: expect.stringContaining(`cannot authorize unrelated ${detail}`),
    });
    await expect(admitWireProject(wire, "wire")).rejects.toMatchObject({
      code: "KST_MALFORMED_WIRE_INPUT",
      fault: "user",
      detail: expect.stringContaining(`cannot authorize unrelated ${detail}`),
    });
  },
);

test("a decoded unrelated Router Call equal to a native leaf's Call is still unrelated", async () => {
  const source = [
    'import { action } from "@solidjs/router";',
    "async function client(): Promise<number> { return 1; }",
    "export const native = action(client);",
    "function unrelated(): unknown { return action(client); }",
    "",
  ].join("\n");
  const options = {
    admitsVehicleSpecifier: (specifier: string) => specifier === "@solidjs/router",
  };
  const project = await normalizeProjectModulesBase([{ path: "app/main.tsx", source }], {
    catalogRecords: EMPTY_CATALOG_RECORDS,
    ...options,
  });
  // Decoding shares equal subtrees, so the leaf's Call and the unrelated one arrive as one object;
  // the allowance is keyed by occurrence, never by that object.
  const wire = project.files.map(({ path, nf, imports }) => ({
    path,
    nf: decode(encode(nf)),
    imports,
  }));
  await expect(admitWireProject(wire, "internal", options)).rejects.toMatchObject({
    code: "KST_INTERNAL_FAULT",
    fault: "system",
    detail: expect.stringContaining("cannot authorize unrelated @solidjs/router action Call"),
  });
  await expect(admitWireProject(wire, "wire")).rejects.toMatchObject({
    code: "KST_MALFORMED_WIRE_INPUT",
    fault: "user",
    detail: expect.stringContaining("cannot authorize unrelated @solidjs/router action Call"),
  });
});

test("function-local ordinary aliases remain ordinary under package occurrence audit", async () => {
  const source = [
    'import { action } from "@solidjs/router";',
    "async function client(): Promise<number> { return 1; }",
    "export const native = action(client);",
    "function local(fn: () => Promise<number>): Promise<number> { return fn(); }",
    "function ordinary(): Promise<number> {",
    "  const go = local;",
    "  return go(client);",
    "}",
    "",
  ].join("\n");
  const options = {
    admitsVehicleSpecifier: (specifier: string) => specifier === "@solidjs/router",
  };
  const project = await normalizeProjectModulesBase([{ path: "app/main.tsx", source }], {
    catalogRecords: EMPTY_CATALOG_RECORDS,
    ...options,
  });
  const wire = project.files.map(({ path, nf, imports }) => ({ path, nf, imports }));
  await expect(admitWireProject(wire, "internal", options)).resolves.toBeDefined();
  await expect(admitWireProject(wire, "wire")).resolves.toBeDefined();
});

test.each([
  [
    "Router action",
    [
      'import { action as operation } from "@solidjs/router";',
      "async function client(): Promise<number> { return 1; }",
      "export const native = operation(client);",
      "function unrelated(): unknown { return operation?.(client); }",
      "",
    ].join("\n"),
    "RouterClientActionDecl",
    "none",
    "@solidjs/router action Call",
  ],
  [
    "server-functions GET",
    [
      'import { query } from "@solidjs/router";',
      'import * as SF from "@solidjs/web/server-functions";',
      'async function load(): Promise<number> { "use server"; return 1; }',
      "const owned = SF.GET(load);",
      'export const native = query(owned, "key");',
      "function unrelated(): unknown { return SF.GET?.(load); }",
      "",
    ].join("\n"),
    "RouterServerQueryDecl",
    "explicit-get-use-server",
    "@solidjs/web/server-functions GET Call",
  ],
] as const)(
  "unrelated optional %s refuses in internal and public admission",
  async (_name, source, kind, serverCandidate, detail) => {
    const options = {
      admitsVehicleSpecifier: (specifier: string) =>
        specifier === "@solidjs/router" || specifier === "@solidjs/web/server-functions",
    };
    const project = await normalizeProjectModulesBase([{ path: "app/main.tsx", source }], {
      catalogRecords: EMPTY_CATALOG_RECORDS,
      ...options,
    });
    const wire = project.files.map(({ path, nf, imports }) => ({ path, nf, imports }));
    await expect(admitWireProject(wire, "internal", options)).rejects.toMatchObject({
      code: "KST_INTERNAL_FAULT",
      fault: "system",
      detail: expect.stringContaining(`cannot authorize unrelated ${detail}`),
    });
    await expect(admitWireProject(wire, "wire")).rejects.toMatchObject({
      code: "KST_MALFORMED_WIRE_INPUT",
      fault: "user",
      detail: expect.stringContaining(`cannot authorize unrelated ${detail}`),
    });
  },
);

test.each([
  [
    "static Router bracket",
    [
      'import * as Router from "@solidjs/router";',
      "async function client(): Promise<number> { return 1; }",
      "export const native = Router.action(client);",
      'function unrelated(): unknown { return Router["redirect"]("/other"); }',
      "",
    ].join("\n"),
    "RouterClientActionDecl",
    "none",
    "@solidjs/router redirect Call",
  ],
  [
    "static server-functions bracket",
    [
      'import { query } from "@solidjs/router";',
      'import * as SF from "@solidjs/web/server-functions";',
      'async function load(): Promise<number> { "use server"; return 1; }',
      "const owned = SF.GET(load);",
      'export const native = query(owned, "key");',
      'function unrelated(): unknown { return SF["POST"](load); }',
      "",
    ].join("\n"),
    "RouterServerQueryDecl",
    "explicit-get-use-server",
    "@solidjs/web/server-functions POST Call",
  ],
  [
    "dynamic Router bracket",
    [
      'import * as Router from "@solidjs/router";',
      "async function client(): Promise<number> { return 1; }",
      "export const native = Router.action(client);",
      'const member = "redirect";',
      'function unrelated(): unknown { return Router[member]("/other"); }',
      "",
    ].join("\n"),
    "RouterClientActionDecl",
    "none",
    "@solidjs/router dynamic-index Call",
  ],
  [
    "dynamic server-functions bracket",
    [
      'import { query } from "@solidjs/router";',
      'import * as SF from "@solidjs/web/server-functions";',
      'async function load(): Promise<number> { "use server"; return 1; }',
      "const owned = SF.GET(load);",
      'export const native = query(owned, "key");',
      'const member = "POST";',
      "function unrelated(): unknown { return SF[member](load); }",
      "",
    ].join("\n"),
    "RouterServerQueryDecl",
    "explicit-get-use-server",
    "@solidjs/web/server-functions dynamic-index Call",
  ],
] as const)(
  "%s package Call refuses in internal and public admission",
  async (_name, source, kind, serverCandidate, detail) => {
    const options = {
      admitsVehicleSpecifier: (specifier: string) =>
        specifier === "@solidjs/router" || specifier === "@solidjs/web/server-functions",
    };
    const project = await normalizeProjectModulesBase([{ path: "app/main.tsx", source }], {
      catalogRecords: EMPTY_CATALOG_RECORDS,
      ...options,
    });
    const wire = project.files.map(({ path, nf, imports }) => ({ path, nf, imports }));
    await expect(admitWireProject(wire, "internal", options)).rejects.toMatchObject({
      code: "KST_INTERNAL_FAULT",
      fault: "system",
      detail: expect.stringContaining(`cannot authorize unrelated ${detail}`),
    });
    await expect(admitWireProject(wire, "wire")).rejects.toMatchObject({
      code: "KST_MALFORMED_WIRE_INPUT",
      fault: "user",
      detail: expect.stringContaining(`cannot authorize unrelated ${detail}`),
    });
  },
);

const routerOccurrenceSource = (body: string): string =>
  [
    'import { action as operation } from "@solidjs/router";',
    "async function client(): Promise<number> { return 1; }",
    "export const native = operation(client);",
    "function local(): number { return 1; }",
    body,
    "",
  ].join("\n");

test.each([
  [
    "outer ForOf iterable",
    `function inspect(): void {
  for (const item of operation("/items")) { break; }
}`,
  ],
  [
    "switch discriminant",
    `function inspect(): number {
  switch (operation("/route")) {
    case 1:
      const operation = local;
      return operation();
    default:
      return 0;
  }
}`,
  ],
  [
    "try block outside catch shadow",
    `function inspect(): unknown {
  try {
    return operation("/try");
  } catch (operation) {
    return 0;
  }
}`,
  ],
  [
    "finally block outside catch shadow",
    `function inspect(): unknown {
  try {
    return 0;
  } catch (operation) {
    return 1;
  } finally {
    operation("/finally");
  }
}`,
  ],
] as const)(
  "control-flow lexical scope resolves imported Router Call in %s",
  async (_name, body) => {
    const source = routerOccurrenceSource(body);
    const options = {
      admitsVehicleSpecifier: (specifier: string) => specifier === "@solidjs/router",
    };
    const project = await normalizeProjectModulesBase([{ path: "app/main.tsx", source }], {
      catalogRecords: EMPTY_CATALOG_RECORDS,
      ...options,
    });
    const wire = project.files.map(({ path, nf, imports }) => ({ path, nf, imports }));
    await expect(admitWireProject(wire, "internal", options)).rejects.toMatchObject({
      code: "KST_INTERNAL_FAULT",
      fault: "system",
      detail: expect.stringContaining("cannot authorize unrelated @solidjs/router action Call"),
    });
    await expect(admitWireProject(wire, "wire")).rejects.toMatchObject({
      code: "KST_MALFORMED_WIRE_INPUT",
      fault: "user",
      detail: expect.stringContaining("cannot authorize unrelated @solidjs/router action Call"),
    });
  },
);

test.each([
  [
    "ForOf body binder",
    `const items = [local];
function inspect(): number {
  for (const operation of items) { return operation(); }
  return 0;
}`,
  ],
  [
    "ForOf RHS TDZ binder",
    `function inspect(): void {
  for (const operation of operation()) { break; }
}`,
  ],
  [
    "same switch clause",
    `function inspect(): number {
  switch (1) {
    case 1:
      const operation = local;
      return operation();
    default:
      return 0;
  }
}`,
  ],
  [
    "cross-clause switch binder",
    `function inspect(): unknown {
  switch (1) {
    case 0:
      const operation = local;
      break;
    case 1:
      return operation();
  }
}`,
  ],
  [
    "ForOf binding-pattern default",
    `const items = [[]];
function inspect(): number {
  for (const [operation = operation()] of items) { return 0; }
  return 0;
}`,
  ],
  [
    "catch binder",
    `function inspect(): unknown {
  try {
    return 0;
  } catch (operation) {
    return operation();
  }
}`,
  ],
] as const)("control-flow lexical scope preserves valid %s shadow", async (_name, body) => {
  const source = routerOccurrenceSource(body);
  const options = {
    admitsVehicleSpecifier: (specifier: string) => specifier === "@solidjs/router",
  };
  const project = await normalizeProjectModulesBase([{ path: "app/main.tsx", source }], {
    catalogRecords: EMPTY_CATALOG_RECORDS,
    ...options,
  });
  const wire = project.files.map(({ path, nf, imports }) => ({ path, nf, imports }));
  await expect(admitWireProject(wire, "internal", options)).resolves.toBeDefined();
  await expect(admitWireProject(wire, "wire")).resolves.toBeDefined();
});

test("explicit GET query does not authorize another GET Call at public wire", async () => {
  const source = [
    'import { query } from "@solidjs/router";',
    'import { GET } from "@solidjs/web/server-functions";',
    'async function load(): Promise<number> { "use server"; return 1; }',
    "const getLoad = GET(load);",
    "export const unrelated = GET(load);",
    'export const native = query(getLoad, "key");',
    "",
  ].join("\n");
  const project = await normalizeProjectModulesBase([{ path: "app/main.tsx", source }], {
    catalogRecords: EMPTY_CATALOG_RECORDS,
    ...{
      admitsVehicleSpecifier: (specifier) =>
        specifier === "@solidjs/router" || specifier === "@solidjs/web/server-functions",
    },
  });
  await expect(
    admitWireProject(
      project.files.map(({ path, nf, imports }) => ({ path, nf, imports })),
      "wire",
    ),
  ).rejects.toMatchObject({
    code: "KST_MALFORMED_WIRE_INPUT",
    detail: expect.stringContaining(
      "cannot authorize unrelated @solidjs/web/server-functions GET Call",
    ),
  });
});

test("namespace GET is admitted only as the exact query-owned wrapper", async () => {
  const source = [
    'import { query } from "@solidjs/router";',
    'import * as SF from "@solidjs/web/server-functions";',
    'async function load(): Promise<number> { "use server"; return 1; }',
    'export const native = query(SF.GET(load), "key");',
    "",
  ].join("\n");
  const project = await normalizeProjectModulesBase([{ path: "app/main.tsx", source }], {
    catalogRecords: EMPTY_CATALOG_RECORDS,
    ...{
      admitsVehicleSpecifier: (specifier) =>
        specifier === "@solidjs/router" || specifier === "@solidjs/web/server-functions",
    },
  });
  await expect(
    admitWireProject(
      project.files.map(({ path, nf, imports }) => ({ path, nf, imports })),
      "wire",
    ),
  ).resolves.toBeDefined();
});

test.each(["GET", "POST"] as const)(
  "namespace GET query does not authorize unrelated SF.%s Call",
  async (member) => {
    const source = [
      'import { query } from "@solidjs/router";',
      'import * as SF from "@solidjs/web/server-functions";',
      'async function load(): Promise<number> { "use server"; return 1; }',
      `export const unrelated = SF.${member}(load);`,
      'export const native = query(SF.GET(load), "key");',
      "",
    ].join("\n");
    const project = await normalizeProjectModulesBase([{ path: "app/main.tsx", source }], {
      catalogRecords: EMPTY_CATALOG_RECORDS,
      ...{
        admitsVehicleSpecifier: (specifier) =>
          specifier === "@solidjs/router" || specifier === "@solidjs/web/server-functions",
      },
    });
    await expect(
      admitWireProject(
        project.files.map(({ path, nf, imports }) => ({ path, nf, imports })),
        "wire",
      ),
    ).rejects.toMatchObject({
      code: "KST_MALFORMED_WIRE_INPUT",
      detail: expect.stringContaining(
        `cannot authorize unrelated @solidjs/web/server-functions ${member} Call`,
      ),
    });
  },
);

test("explicit GET aliases retain their provenance through internal and public wire fixpoints", async () => {
  const source = [
    'import { query } from "@solidjs/router";',
    'import { GET } from "@solidjs/web/server-functions";',
    'async function load(): Promise<number> { "use server"; return 1; }',
    "const got = GET(load);",
    "const alias = got;",
    'export const native = query(alias, "key");',
    "",
  ].join("\n");
  const options = {
    admitsVehicleSpecifier: (specifier: string) =>
      specifier === "@solidjs/router" || specifier === "@solidjs/web/server-functions",
  };
  const project = await normalizeProjectModulesBase([{ path: "app/main.tsx", source }], {
    catalogRecords: EMPTY_CATALOG_RECORDS,
    ...options,
  });
  const wire = project.files.map(({ path, nf, imports }) => ({ path, nf, imports }));
  await expect(admitWireProject(wire, "internal", options)).resolves.toBeDefined();
  await expect(admitWireProject(wire, "wire")).resolves.toBeDefined();
  expect(findKind(project.files[0]!.nf, "RouterServerQueryDecl")?.atoms).toEqual(["native"]);
});

describe("inline-source carrier", () => {
  test("non-carrier module calls retain their ordinary expression lowering", async () => {
    await expect(
      normalizeSourceBase('const routerModule = import("@solidjs/router");\n', {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      }),
    ).resolves.toMatchObject({ kind: "Module" });
  });

  test("parse(print(g)) ≅ g for zero, one, and multiple params plus nested blocks", async () => {
    const sources = [
      ["empty", inlineCarrier("empty", "", "string", 'return "ok";')],
      ["one", inlineCarrier("one", "title: string", "string", "return title;")],
      [
        "many",
        inlineCarrier(
          "many",
          "projectId: string, input: string",
          "string",
          "if (projectId) { return input; }\n  return projectId;",
        ),
      ],
    ] as const;
    for (const [owner, source] of sources) {
      const project = await normalizeInlineNativeProject([{ path: "app/main.tsx", source }]);
      const g = project.files[0]!.nf;
      const printed = printProject(project)[0]!.text;
      const reparsed = await normalizeInlineCarriers(printed, [owner]);
      expect(deepEqualNode(reparsed, g)).toBe(true);
      expect(reparsed.id).toBe(g.id);
      expect(printModule(reparsed, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toBe(
        printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }),
      );
      const marked = findKind(g, "InlineServerFunction");
      expect(marked?.atoms).toEqual(["async"]);
    }
  });

  test("comments and formatting do not change occurrence subject or declaration id", async () => {
    const compact = inlineCarrier("todos", "title: string", "string", "return title;");
    const noisy = `import { query as routerQuery } from "@solidjs/router";
export const todos = routerQuery(async (title: string): Promise<string> => {
  // keep subject
  "use server";

  return title;
}, "todos");
`;
    const compactNf = await normalizeInlineCarriers(compact, ["todos"]);
    const noisyNf = await normalizeInlineCarriers(noisy, ["todos"]);
    expect(findKind(compactNf, "InlineServerFunction")!.id).toBe(
      findKind(noisyNf, "InlineServerFunction")!.id,
    );
    expect(collectInlineServerFunctionSites(compactNf, "app/main.tsx")[0]!.subject).toEqual(
      collectInlineServerFunctionSites(noisyNf, "app/main.tsx")[0]!.subject,
    );
  });

  test("body edit changes declaration id and preserves occurrence subject; rename changes subject", async () => {
    const original = await normalizeInlineCarriers(
      inlineCarrier("todos", "title: string", "string", "return title;"),
      ["todos"],
    );
    const edited = await normalizeInlineCarriers(
      inlineCarrier("todos", "title: string", "string", 'return title + "!";'),
      ["todos"],
    );
    const renamed = await normalizeInlineCarriers(
      inlineCarrier("rows", "title: string", "string", "return title;"),
      ["rows"],
    );
    const originalSite = collectInlineServerFunctionSites(original, "app/main.tsx")[0]!;
    const editedSite = collectInlineServerFunctionSites(edited, "app/main.tsx")[0]!;
    const renamedSite = collectInlineServerFunctionSites(renamed, "app/main.tsx")[0]!;
    expect(editedSite.subject).toEqual(originalSite.subject);
    expect(editedSite.declarationId).not.toBe(originalSite.declarationId);
    expect(renamedSite.declarationId).toBe(originalSite.declarationId);
    expect(renamedSite.subject.ownerName).toBe("rows");
  });

  test("owner reference is a module const, not a recursive self-binding", async () => {
    const module = await normalizeInlineCarriers(
      inlineCarrier("todos", "title: string", "string", "return todos;"),
      ["todos"],
    );
    const marked = findKind(module, "InlineServerFunction")!;
    expect(marked.atoms).toEqual(["async"]);
    expect(collectDeclFreeReferences(marked)).toEqual(["todos"]);
    expect(collectFreeReferences(module).includes("todos")).toBe(false);
  });

  test("source sidecar carries offsets, subject, path, and declaration id", async () => {
    const source = inlineCarrier("todos", "title: string", "string", "return title;");
    const file = (await normalizeInlineNativeProject([{ path: "app/main.tsx", source }])).files[0]!;
    const sites = authenticatedInlineServerFunctionSitesOf(file)!;
    expect(sites).toHaveLength(1);
    expect(sites[0]!.startOffset).toBeGreaterThanOrEqual(0);
    expect(sites[0]!.endOffset).toBeGreaterThan(sites[0]!.startOffset);
    expect(source.slice(sites[0]!.startOffset, sites[0]!.endOffset)).toContain("use server");
    expect(sites[0]!.subject).toEqual({
      modulePath: "app/main.tsx",
      ownerName: "todos",
      slot: "initializer-argument-0",
    });
    // Statement 1 after the import: VarDecl → initializer Call → its first argument
    // (after the callee and type arguments).
    expect(sites[0]!.nodePath).toEqual([1, 0, 2]);
    expect(sites[0]!.declarationId).toBe(findKind(file.nf, "InlineServerFunction")!.id);
  });

  test("missing result annotation and await retain the same inline carrier", async () => {
    const missingContract = await normalizeSource(
      `const todos = wrap(async (title: string) => {
  "use server";
  return title;
});
`,
    );
    const awaited = await normalizeSource(
      `const todos = wrap(async (title: string): Promise<string> => {
  "use server";
  return await title;
});
`,
    );
    expect(findKind(missingContract, "InlineServerFunction")).toBeDefined();
    expect(findKind(awaited, "InlineServerFunction")).toBeDefined();
  });

  test("duplicate use-server directives refuse instead of creating a second carrier identity", async () => {
    const duplicate = await refusal(`const todos = wrap(async (title: string): Promise<string> => {
  "use server";
  "use server";
  return title;
});
`);
    expect(duplicate).toMatchObject({
      code: "KST_SERVER_FUNCTION_INVALID",
      repair: { id: "fix-server-operation" },
    });
  });

  test.each([
    [
      "later argument",
      `const todos = wrap(1, async (title: string): Promise<string> => {
  "use server";
  return title;
});
`,
    ],
    [
      "wrapped nested call",
      `const todos = wrap(inner(async (title: string): Promise<string> => {
  "use server";
  return title;
}));
`,
    ],
    [
      "let owner",
      `let todos = wrap(async (title: string): Promise<string> => {
  "use server";
  return title;
});
`,
    ],
    [
      "pattern owner",
      `const [todos] = wrap(async (title: string): Promise<string> => {
  "use server";
  return title;
});
`,
    ],
  ])("source placement %s records its directive-bearing function site", async (_label, source) => {
    const module = await normalizeSource(source);
    expect(inlineServerFunctionSitesOf(module, "app/main.tsx")).toHaveLength(1);
  });

  test.each([
    [
      "module statement",
      `async (title: string): Promise<string> => {
  "use server";
  return title;
};
`,
    ],
    [
      "function-local",
      `function inner() {
  const todos = wrap(async (title: string): Promise<string> => {
    "use server";
    return title;
  });
  return todos;
}
`,
    ],
  ])(
    "source placement %s refuses outside the admitted expression graph",
    async (_label, source) => {
      await expect(normalizeSource(source)).rejects.toMatchObject({
        code: expect.stringMatching(/^(?:KST_MALFORMED_WIRE_INPUT|KST_UNRESOLVED_IDENTIFIER)$/u),
      });
    },
  );

  test("wire admission reconstructs sites, dedups identical bodies, and refuses a supplied sidecar", async () => {
    const second = inlineCarrier("second", "title: string", "string", "return title;").replace(
      'import { query as routerQuery } from "@solidjs/router";\n',
      "",
    );
    const source = `${inlineCarrier("first", "title: string", "string", "return title;")}${second}`;
    const module = await normalizeInlineCarriers(source, ["first", "second"]);
    const sites = collectInlineServerFunctionSites(module, "app/main.tsx");
    expect(sites).toHaveLength(2);
    expect(sites[0]!.declarationId).toBe(sites[1]!.declarationId);
    expect(sites[0]!.subject.ownerName).toBe("first");
    expect(sites[1]!.subject.ownerName).toBe("second");
    const wire = encode(module);
    const serverFunctionNodes = wire.nodes.filter(
      (node) => wire.strings[node[0]] === "InlineServerFunction",
    );
    expect(serverFunctionNodes).toHaveLength(1);
    const decoded = decode(wire);
    const imports = [
      {
        local: "routerQuery",
        imported: "query",
        specifier: "@solidjs/router",
      },
    ];
    await admitWireProject([{ path: "app/main.tsx", nf: decoded, imports }], "wire");
    expect(collectInlineServerFunctionSites(decoded, "app/main.tsx")).toEqual(sites);
    await expect(
      admitWireProject(
        [
          {
            path: "app/main.tsx",
            nf: decoded,
            imports,
            inlineServerFunctionSites: sites,
          } as Parameters<typeof admitWireProject>[0][number],
        ],
        "wire",
      ),
    ).rejects.toMatchObject({
      code: "KST_MALFORMED_WIRE_INPUT",
      repair: { id: "refuse-wire" },
    });
  });

  test("wire admission re-lowers the exact Router query carrier from its bounded import manifest", async () => {
    const project = await normalizeInlineNativeProject([
      {
        path: "app/main.tsx",
        source: `import { query } from "@solidjs/router";

export const todos = query(async (projectId: string): Promise<string> => {
  "use server";
  return projectId;
}, "todos");
`,
      },
    ]);
    const file = project.files[0]!;
    const decoded = decode(encode(file.nf));

    await expect(
      admitWireProject(
        [
          {
            path: file.path,
            nf: decoded,
            imports: file.imports,
          },
        ],
        "wire",
      ),
    ).resolves.toBeDefined();

    const forgedImports = file.imports.map((binding) =>
      binding.specifier === "@solidjs/router" ? { ...binding, imported: "action" } : binding,
    );
    await expect(
      admitWireProject(
        [
          {
            path: file.path,
            nf: decoded,
            imports: forgedImports,
          },
        ],
        "wire",
      ),
    ).rejects.toMatchObject({
      code: "KST_MALFORMED_WIRE_INPUT",
      fault: "user",
      repair: { id: "refuse-wire" },
    });

    const widened = await normalizeInlineNativeProject([
      {
        path: "app/main.tsx",
        source: `import { query } from "@solidjs/router";

export const todos = query(async (projectId: string): Promise<string> => {
  "use server";
  return projectId;
}, "todos");
void import("@solidjs/router");
`,
      },
    ]);
    await expect(
      admitWireProject(
        widened.files.map(({ path, nf, imports }) => ({
          path,
          nf: decode(encode(nf)),
          imports,
        })),
        "wire",
      ),
    ).rejects.toMatchObject({
      code: "KST_MALFORMED_WIRE_INPUT",
      fault: "user",
      repair: { id: "refuse-wire" },
    });
  });

  test("wire admission re-lowers the exact Router action carrier from its bounded import manifest", async () => {
    const project = await normalizeInlineNativeProject([
      {
        path: "app/main.tsx",
        source: `import { action as routerAction } from "@solidjs/router";

export const save = routerAction(async (title: string): Promise<string> => {
  "use server";
  return title;
});
`,
      },
    ]);

    await expect(
      admitWireProject(
        project.files.map(({ path, nf, imports }) => ({
          path,
          nf: decode(encode(nf)),
          imports,
        })),
        "wire",
      ),
    ).resolves.toBeDefined();
  });

  test("wire admission resolves an exact Router query alias and module const string key", async () => {
    const project = await normalizeInlineNativeProject([
      {
        path: "app/main.tsx",
        source: `import { query as routerQuery } from "@solidjs/router";

const BASE_KEY = "todos";
const QUERY_KEY = BASE_KEY;
export const todos = routerQuery(async (projectId: string): Promise<string> => {
  "use server";
  return projectId;
}, QUERY_KEY);
`,
      },
    ]);

    await expect(
      admitWireProject(
        project.files.map(({ path, nf, imports }) => ({
          path,
          nf: decode(encode(nf)),
          imports,
        })),
        "wire",
      ),
    ).resolves.toBeDefined();
  });

  test("wire admission resolves a no-substitution template const query key", async () => {
    const project = await normalizeInlineNativeProject([
      {
        path: "app/main.tsx",
        source: `import { query } from "@solidjs/router";
const QUERY_KEY = \`todos\`;
export const todos = query(async (projectId: string): Promise<string> => {
  "use server";
  return projectId;
}, QUERY_KEY);
`,
      },
    ]);

    await expect(
      admitWireProject(
        project.files.map(({ path, nf, imports }) => ({
          path,
          nf: decode(encode(nf)),
          imports,
        })),
        "wire",
      ),
    ).resolves.toBeDefined();
  });

  test("wire admission resolves an imported exported const query key", async () => {
    const project = await normalizeInlineNativeProject([
      {
        path: "app/keys.ts",
        source: `export const TODOS_KEY = "todos";\n`,
      },
      {
        path: "app/main.tsx",
        source: `import { query } from "@solidjs/router";
import { TODOS_KEY as QUERY_KEY } from "./keys";

export const todos = query(async (projectId: string): Promise<string> => {
  "use server";
  return projectId;
}, QUERY_KEY);
`,
      },
    ]);

    await expect(
      admitWireProject(
        project.files.map(({ path, nf, imports }) => ({
          path,
          nf: decode(encode(nf)),
          imports,
        })),
        "wire",
      ),
    ).resolves.toBeDefined();
  });

  test("a lookalike callee shadowing the Router alias stays an ordinary call", async () => {
    const source = `import { query as routerQuery } from "@solidjs/router";
const query = (source: unknown, _key: string) => source;
export const todos = query(async (projectId: string): Promise<string> => {
  "use server";
  return projectId;
}, "todos");
void routerQuery;
`;
    const project = await normalizeInlineNativeProject([{ path: "app/main.tsx", source }]);
    expect(findKind(project.files[0]!.nf, "RouterServerQueryDecl")).toBeUndefined();
  });

  test("wire admission refuses a forged imported const key binding", async () => {
    const project = await normalizeInlineNativeProject([
      {
        path: "app/keys.ts",
        source: `export const TODOS_KEY = "todos";\n`,
      },
      {
        path: "app/main.tsx",
        source: `import { query } from "@solidjs/router";
import { TODOS_KEY as QUERY_KEY } from "./keys";
export const todos = query(async (projectId: string): Promise<string> => {
  "use server";
  return projectId;
}, QUERY_KEY);
`,
      },
    ]);
    const forged = project.files.map(({ path, nf, imports }) => ({
      path,
      nf: decode(encode(nf)),
      imports: imports.map((binding) =>
        binding.specifier === "./keys.ts" ? { ...binding, imported: "MISSING_KEY" } : binding,
      ),
    }));

    await expect(admitWireProject(forged, "wire")).rejects.toMatchObject({
      code: "KST_MALFORMED_WIRE_INPUT",
      fault: "user",
      repair: { id: "refuse-wire" },
    });
  });
});
