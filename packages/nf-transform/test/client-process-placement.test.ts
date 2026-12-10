/**
 * Client placement of `process` (KST_CLIENT_READS_PROCESS): which references run
 * in client code. The rule reads NF only, so it is the same for every executor.
 */
import { buildDeclIndex, type RoutingConfigurationV1 } from "@karst/nf-core";
import { describe, expect, test } from "vitest";

import { clientProcessReferencesV1 } from "../src/client-process-placement";
import { normalizeProjectModules } from "../src/project";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

async function clientReads(
  sources: Readonly<Record<string, string>>,
  routing?: RoutingConfigurationV1,
) {
  const project = await normalizeProjectModules(
    Object.entries(sources).map(([path, source]) => ({ path, source })),
    { catalogRecords: EMPTY_CATALOG_RECORDS, ...(routing === undefined ? {} : { routing }) },
  );
  const files = project.files.map((file) => ({
    path: file.path,
    module: file.nf,
    imports: file.imports,
  }));
  return clientProcessReferencesV1(files, () => buildDeclIndex(files), routing);
}

const FILE_PAGES = { directory: "src/routes", pages: "files" } as const;

describe("client placement of process", () => {
  test("refuses a component, module scope and globalThis.process in a client module", async () => {
    expect(
      await clientReads({
        "src/App.tsx":
          "export function App() { const url = process.env.API_URL; return <a href={url}>Docs</a>; }",
      }),
    ).toEqual([{ modulePath: "src/App.tsx", form: "process", declaration: "App" }]);
    expect(
      await clientReads({
        "src/config.ts": "console.log(typeof process);\nexport const ready = true;",
      }),
    ).toEqual([{ modulePath: "src/config.ts", form: "process" }]);
    expect(
      await clientReads({
        "src/App.tsx":
          "export function App() { const mode = String(globalThis.process?.env.MODE); return <p>{mode}</p>; }",
      }),
    ).toEqual([{ modulePath: "src/App.tsx", form: "globalThis.process", declaration: "App" }]);
  });

  test("refuses a helper another module's handler calls: capture admission stops at the module, placement does not", async () => {
    expect(
      await clientReads({
        "src/store.ts": 'export const mode = (): string => process.env.MODE ?? "";',
        "src/App.tsx":
          'import { mode } from "./store";\n' +
          "export function App() { return <button onClick={() => mode()}>Mode</button>; }",
      }),
    ).toEqual([{ modulePath: "src/store.ts", form: "process", declaration: "mode" }]);
  });

  test.each([
    ["(globalThis as any).process.env.SECRET", "globalThis.process"],
    ["globalThis!.process", "globalThis.process"],
    ['(globalThis)["process"]', "globalThis.process"],
    ["globalThis.globalThis.process", "globalThis.globalThis.process"],
    ["(window.self as any).process", "window.self.process"],
    ["(globalThis.window as any)?.process", "globalThis.window.process"],
    ["(globalThis as any)?.window?.process?.env", "globalThis.window.process"],
    ["((globalThis as any)?.window).process", "globalThis.window.process"],
    ["(global as any).process", "global.process"],
    ["(frames as any).process", "frames.process"],
    ["(parent as any).process", "parent.process"],
    ["(top as any).process", "top.process"],
  ])("%s is a process reference", async (read, form) => {
    expect(
      await clientReads({
        "src/App.tsx": `export function App() { const v = String(${read}); return <p>{v}</p>; }`,
      }),
    ).toEqual([{ modulePath: "src/App.tsx", form, declaration: "App" }]);
  });

  test.each([
    ["const { process: p } = globalThis as any;", "globalThis.process"],
    ["const { process } = globalThis!;", "globalThis.process"],
    [
      "const { window: { process: { env } = {} as any } } = globalThis as any;",
      "globalThis.window.process",
    ],
    ["const { a: { process: p } = globalThis as any } = {} as any;", "globalThis.process"],
    ["const [{ process: p } = window as any] = [];", "window.process"],
  ])("%s destructures process from the global object", async (declaration, form) => {
    expect(
      await clientReads({
        "src/App.tsx": `export function App() { ${declaration} return <p>x</p>; }`,
      }),
    ).toEqual([{ modulePath: "src/App.tsx", form, declaration: "App" }]);
  });

  test("a parameter default destructuring process from the global object is a reference", async () => {
    expect(
      await clientReads({
        "src/env.ts": "export const read = ({ process: p }: any = globalThis) => p;",
      }),
    ).toEqual([{ modulePath: "src/env.ts", form: "globalThis.process", declaration: "read" }]);
  });

  test("other members and shadowed globals are not process", async () => {
    expect(
      await clientReads({
        "src/App.tsx": [
          "export function App() { const v = String((globalThis as any).config.process); return <p>{v}</p>; }",
          "export function local() { const window = { process: 1 }; return window.process; }",
          "export function rest() { const { location, ...others } = globalThis; return [location, others]; }",
        ].join("\n"),
      }),
    ).toEqual([]);
  });

  test("a local, parameter or import named process is not the global", async () => {
    expect(
      await clientReads({
        "src/App.tsx": [
          "export function App(props: { process: string }) { return <p>{props.process}</p>; }",
          "export function step(process: number) { return process + 1; }",
          "export function local() { const process = { env: {} }; return process.env; }",
        ].join("\n"),
        "src/proc.ts": 'import { process } from "./steps";\nexport const first = process[0];',
        "src/steps.ts": "export const process = [1, 2];",
      }),
    ).toEqual([]);
  });

  test("admits server function bodies and modules only server code loads", async () => {
    expect(
      await clientReads({
        "src/App.tsx":
          'import { read } from "./ops";\nexport function App() { return <button onClick={() => read()}>Go</button>; }',
        "src/ops.ts":
          'export async function read() { "use server"; return process.env.HOOK_SECRET ?? ""; }',
        // A "use server" module, and the module scope of a module only it imports, run on the server.
        "src/actions.ts":
          '"use server";\nimport { key } from "./stripe";\nconst token = process.env.TOKEN;\nexport async function act() { return token ?? key; }',
        "src/stripe.ts": 'export const key = process.env.STRIPE_KEY ?? "";',
        "src/Panel.tsx":
          'import { act } from "./actions";\nexport function Panel() { return <button onClick={() => act()}>Act</button>; }',
      }),
    ).toEqual([]);
    // A client module loads every module it imports, even one only its server function reads:
    // the compiled client keeps that import.
    expect(
      await clientReads({
        "src/App.tsx":
          'import { read } from "./ops";\nexport function App() { return <button onClick={() => read()}>Go</button>; }',
        "src/ops.ts":
          'import { key } from "./stripe";\nexport async function read() { "use server"; return key; }',
        "src/stripe.ts": 'export const key = process.env.STRIPE_KEY ?? "";',
      }),
    ).toEqual([{ modulePath: "src/stripe.ts", form: "process", declaration: "key" }]);
    // A component module is a client module even when only server code imports it.
    expect(
      await clientReads({
        "src/Badge.tsx":
          "export const label = process.env.LABEL;\nexport function Badge() { return <b>x</b>; }",
        "src/actions.ts":
          '"use server";\nimport { label } from "./Badge";\nexport async function read() { return label ?? ""; }',
      }),
    ).toEqual([{ modulePath: "src/Badge.tsx", form: "process", declaration: "label" }]);
  });

  test("a helper is server-placed only while client code does not reach it", async () => {
    const helper = 'export function secret() { return process.env.SECRET ?? ""; }';
    const server =
      'import { secret } from "./env";\nexport async function read() { "use server"; return secret(); }';
    expect(await clientReads({ "src/env.ts": helper, "src/ops.ts": server })).toEqual([]);
    expect(
      await clientReads({
        "src/env.ts": helper,
        "src/ops.ts": server,
        "src/App.tsx":
          'import { secret } from "./env";\nexport function App() { return <p>{secret()}</p>; }',
      }),
    ).toEqual([{ modulePath: "src/env.ts", form: "process", declaration: "secret" }]);
    // `import()` reads every export: client code reaching the module reaches `secret`.
    expect(
      await clientReads({
        "src/env.ts": helper,
        "src/ops.ts": server,
        "src/App.tsx":
          'export function App() { const load = async () => (await import("./env")).secret(); return <button onClick={load}>Go</button>; }',
      }),
    ).toEqual([{ modulePath: "src/env.ts", form: "process", declaration: "secret" }]);
    // A constant specifier is its literal.
    expect(
      await clientReads({
        "src/env.ts": helper,
        "src/ops.ts": server,
        "src/App.tsx":
          'const ENV = "./env";\nexport function App() { const load = async () => (await import(ENV)).secret(); return <button onClick={load}>Go</button>; }',
      }),
    ).toEqual([{ modulePath: "src/env.ts", form: "process", declaration: "secret" }]);
    // Inside a server body, `import()` keeps the helper on the server.
    expect(
      await clientReads({
        "src/env.ts": helper,
        "src/ops.ts":
          'export async function read() { "use server"; return (await import("./env")).secret(); }',
        "src/App.tsx":
          'import { read } from "./ops";\nexport function App() { return <button onClick={() => read()}>Go</button>; }',
      }),
    ).toEqual([]);
  });

  // A class is one helper under its name; its heritage and static field initializers run at
  // module evaluation, outside it.
  describe("a class is placed as the equivalent helper function", () => {
    const classReads = async (sources: Readonly<Record<string, string>>) => {
      const project = await normalizeProjectModules(
        Object.entries(sources).map(([path, source]) => ({ path, source })),
        { catalogRecords: EMPTY_CATALOG_RECORDS },
      );
      const files = project.files.map((file) => ({
        path: file.path,
        module: file.nf,
        imports: file.imports,
      }));
      return clientProcessReferencesV1(files, () => buildDeclIndex(files), undefined);
    };
    const server = 'export async function read() { "use server"; return secret(); }\n';
    test.each([
      ["server-only", ""],
      ["client-reached", "export function App() { return <p>{secret()}</p>; }\n"],
      [
        "reached through a helper client code calls",
        "function view() { return secret(); }\nexport function App() { return <p>{view()}</p>; }\n",
      ],
    ])("%s", async (label, use) => {
      const asFunction = `export function secret() { return process.env.SECRET ?? ""; }\n${use}${server}`;
      const asClass = `export class Env { static secret() { return process.env.SECRET ?? ""; } }
${(use + server).replaceAll("secret()", "Env.secret()")}`;
      const functionReads = await classReads({ "src/env.tsx": asFunction });
      expect(functionReads).toEqual(
        label === "server-only"
          ? []
          : [{ modulePath: "src/env.tsx", form: "process", declaration: "secret" }],
      );
      expect(await classReads({ "src/env.tsx": asClass })).toEqual(
        functionReads.map((row) => ({ ...row, declaration: "Env" })),
      );
    });

    test.each([
      [
        "a static field initializer calls it through super",
        "class Eager extends Env { static rows = super.secret(); }\n",
      ],
      [
        "a static field initializer calls it through this",
        "class Eager extends Env { static rows = this.secret(); }\n",
      ],
      [
        "a static field initializer constructs this",
        "class Eager extends Env { static one = new this(); }\n",
      ],
      [
        "a member-path heritage runs a static getter that reaches it",
        "class Ns { static get Inner() { void Env.secret(); return Env; } }\nclass D extends Ns.Inner {}\n",
      ],
      [
        "a client component renders a member tag of it",
        "export function App() { return <Env.secret />; }\n",
      ],
    ])("client code reaches a class when %s", async (_label, use) => {
      const env = `class Env { constructor() { void process.env.KEY; } static secret() { return process.env.SECRET ?? ""; } }
export async function read() { "use server"; return Env.secret(); }
`;
      expect(await classReads({ "src/env.tsx": env })).toEqual([]);
      expect(await classReads({ "src/env.tsx": `${env}${use}` })).toEqual([
        { modulePath: "src/env.tsx", form: "process", declaration: "Env" },
      ]);
    });

    test("an instance member and a subclass place by ownership; a static field initializer is module scope", async () => {
      const repo = `class Repo { key = process.env.KEY; read() { return process.env.SECRET; } }
class TaskRepo extends Repo {}
export async function read() { "use server"; return new TaskRepo().read(); }
`;
      expect(await classReads({ "src/repo.tsx": repo })).toEqual([]);
      expect(
        await classReads({
          "src/repo.tsx": `${repo}export function App() { return <p>{new TaskRepo().key}</p>; }\n`,
        }),
      ).toEqual([{ modulePath: "src/repo.tsx", form: "process", declaration: "Repo" }]);
      expect(
        await classReads({
          "src/repo.tsx": `class Repo { static key = process.env.KEY; }
export async function read() { "use server"; return Repo.key; }
`,
        }),
      ).toEqual([{ modulePath: "src/repo.tsx", form: "process", declaration: "Repo" }]);
    });
  });

  test("admits HTTP handlers and route files that hold no page", async () => {
    const routing = { directory: "src/routes", pages: "explicit" } as const;
    expect(
      await clientReads(
        {
          "src/routes/api/hook.ts": [
            'import { signingKey } from "../../lib/keys";',
            "const secret = process.env.HOOK_SECRET;",
            "export async function POST() { return new Response(secret ?? signingKey()); }",
          ].join("\n"),
          "src/lib/keys.ts":
            'export function signingKey() { return process.env.SIGNING_KEY ?? ""; }',
        },
        routing,
      ),
    ).toEqual([]);
    // Outside the route directory the same module is client code.
    expect(
      await clientReads(
        {
          "src/api/hook.ts":
            "export async function POST() { return new Response(process.env.HOOK_SECRET ?? null); }",
        },
        routing,
      ),
    ).toEqual([{ modulePath: "src/api/hook.ts", form: "process", declaration: "POST" }]);
  });

  test("a mixed route file keeps its page and module initialization in the browser", async () => {
    const handler = [
      "const secret = process.env.HOOK_SECRET;",
      "export async function GET() { return new Response(secret ?? process.env.FALLBACK ?? null); }",
    ].join("\n");
    expect(
      await clientReads(
        {
          "src/routes/about.tsx": `${handler}\nexport default function About() { return <p>About</p>; }`,
        },
        FILE_PAGES,
      ),
    ).toEqual([]);
    expect(
      await clientReads(
        {
          "src/routes/about.tsx": `${handler}\nexport default function About() { const title = process.env.TITLE; return <p>{title}</p>; }`,
        },
        FILE_PAGES,
      ),
    ).toEqual([{ modulePath: "src/routes/about.tsx", form: "process", declaration: "About" }]);
    expect(
      await clientReads(
        {
          "src/routes/about.tsx": `${handler}\nconsole.log(process.env.NODE_ENV);\nexport default function About() { return <p>About</p>; }`,
        },
        FILE_PAGES,
      ),
    ).toEqual([{ modulePath: "src/routes/about.tsx", form: "process" }]);
  });
});
