import type { NormNode } from "@karst/nf-core";
import { describe, expect, test } from "vitest";

import { normalizeSource } from "../src/normalize-source";
import { normalizeProjectModules } from "../src/project";
import { printModule } from "../src/print";
import { NormalizeError } from "../src/proto";
import { SINGLE_SOURCE_PRINT_SPECIFIERS } from "../src/normalize";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

// `import.meta.env` is one NF expression, `ImportMetaEnv`.

const print = (root: NormNode): string =>
  printModule(root, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });

const returned = (root: NormNode): NormNode => {
  const fn = root.children.find((node) => node.kind === "FuncDecl")!;
  const body = fn.children.find((node) => node.kind === "Block")!;
  return body.children.find((node) => node.kind === "Return")!.children[0]!;
};

const shape = (node: NormNode): unknown =>
  node.children.length === 0 && node.atoms.length === 0
    ? node.kind
    : { kind: node.kind, atoms: node.atoms, children: node.children.map(shape) };

const refusal = async (source: string): Promise<unknown> =>
  normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS }).then(
    () => null,
    (caught: unknown) => caught,
  );

describe("import.meta.env normalizes as ImportMetaEnv", () => {
  test.each([
    [
      "import.meta.env.PUBLIC_DOCS_URL",
      { kind: "Member", atoms: ["PUBLIC_DOCS_URL"], children: ["ImportMetaEnv"] },
    ],
    [
      "import.meta.env[name]",
      {
        kind: "Index",
        atoms: [],
        children: ["ImportMetaEnv", { kind: "Ident", atoms: ["name"], children: [] }],
      },
    ],
    [
      'import.meta.env["PUBLIC_X"]',
      {
        kind: "Index",
        atoms: [],
        children: ["ImportMetaEnv", { kind: "StrLit", atoms: ["PUBLIC_X"], children: [] }],
      },
    ],
    ["import.meta.env", "ImportMetaEnv"],
  ])("%s", async (expression, expected) => {
    const root = await normalizeSource(
      `export function read(name: string) { return ${expression}; }`,
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(shape(returned(root))).toEqual(expected);
  });

  test("an optional chain over import.meta.env keeps it as the chain base", async () => {
    const root = await normalizeSource(
      "export function read() { return import.meta.env?.PUBLIC_X; }",
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const chain = returned(root);
    expect(chain.kind).toBe("OptionalChain");
    expect(chain.children[0]!.kind).toBe("ImportMetaEnv");
    expect(chain.children[1]!).toMatchObject({
      kind: "ChainMember",
      atoms: expect.arrayContaining(["PUBLIC_X"]),
    });
  });

  test("parse(print(g)) is g for every admitted form", async () => {
    const source = [
      "export function read(name: string) {",
      "  const env = import.meta.env;",
      "  const { PUBLIC_A, ...rest } = import.meta.env;",
      "  return [import.meta.env.PUBLIC_DOCS_URL, import.meta.env[name], import.meta.env?.PUBLIC_B, (import.meta.env).PUBLIC_C, env, PUBLIC_A, rest];",
      "}",
      "export const App = () => <a href={import.meta.env.PUBLIC_DOCS_URL}>Docs</a>;",
    ].join("\n");
    const root = await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS });
    const printed = print(root);
    expect(printed).toContain("import.meta.env.PUBLIC_DOCS_URL");
    expect(printed).toContain("import.meta.env[name]");
    expect(printed).toContain("import.meta.env?.PUBLIC_B");
    expect(printed).toContain("import.meta.env.PUBLIC_C");
    const again = await normalizeSource(printed, { catalogRecords: EMPTY_CATALOG_RECORDS });
    expect(again.id).toBe(root.id);
    expect(print(again)).toBe(printed);
  });

  test("a server module reading a PUBLIC_ name normalizes", async () => {
    const project = await normalizeProjectModules(
      [
        {
          path: "src/server/env.ts",
          source:
            '"use server";\nexport async function docsUrl() { return import.meta.env.PUBLIC_DOCS_URL ?? ""; }\n',
        },
      ],
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(print(project.files[0]!.nf)).toContain("import.meta.env.PUBLIC_DOCS_URL");
  });
});

describe("refusals", () => {
  test.each([
    ["import.meta.env.SECRET", "SECRET", "import.meta.env.SECRET"],
    ['import.meta.env["SECRET"]', "SECRET", 'import.meta.env["SECRET"]'],
    ["import.meta.env?.SECRET", "SECRET", "import.meta.env?.SECRET"],
  ])(
    "%s refuses KST_IMPORT_META_ENV_ACCESS_INVALID non-public-name",
    async (expression, name, span) => {
      const source = `export function read() { return ${expression}; }`;
      const error = await refusal(source);
      expect(error).toBeInstanceOf(NormalizeError);
      expect(error).toMatchObject({
        code: "KST_IMPORT_META_ENV_ACCESS_INVALID",
        fault: "user",
        repair: {
          id: "use-public-env-name",
          params: {
            name,
            reason: "non-public-name",
            candidateStart: source.indexOf(span),
            candidateEnd: source.indexOf(span) + span.length,
          },
        },
      });
    },
  );

  test("a destructured non-public key refuses KST_IMPORT_META_ENV_ACCESS_INVALID", async () => {
    await expect(
      refusal(
        "export function read() { const { PUBLIC_A, SECRET: s } = import.meta.env; return [PUBLIC_A, s]; }",
      ),
    ).resolves.toMatchObject({
      code: "KST_IMPORT_META_ENV_ACCESS_INVALID",
      repair: { params: { name: "SECRET", reason: "non-public-name" } },
    });
  });

  // Type assertions and non-null wrappers are still the same object.
  test.each([
    "export function read() { return (import.meta.env as any).SECRET; }",
    'export function read() { return (import.meta.env as any)["SECRET"]; }',
    "export function read() { return import.meta.env!.SECRET; }",
    "export function read() { return (import.meta.env as any)?.SECRET; }",
    "export function read() { const { SECRET } = import.meta.env as any; return SECRET; }",
    "export function read({ SECRET }: any = import.meta.env) { return SECRET; }",
    "export const read = ({ SECRET }: any = import.meta.env!) => SECRET;",
    "export function read({ env: { SECRET } = import.meta.env as any }: any) { return SECRET; }",
    "export function read() { const [{ SECRET } = import.meta.env as any] = []; return SECRET; }",
  ])("%s refuses KST_IMPORT_META_ENV_ACCESS_INVALID non-public-name", async (source) => {
    await expect(refusal(source)).resolves.toMatchObject({
      code: "KST_IMPORT_META_ENV_ACCESS_INVALID",
      repair: { params: { name: "SECRET", reason: "non-public-name" } },
    });
  });

  test("wrapped PUBLIC_ reads and destructures normalize", async () => {
    await expect(
      normalizeSource(
        [
          "export function read({ PUBLIC_A }: any = import.meta.env) {",
          "  const { PUBLIC_B } = import.meta.env as any;",
          "  return [PUBLIC_A, PUBLIC_B, (import.meta.env as any).PUBLIC_C, import.meta.env!.PUBLIC_D];",
          "}",
        ].join("\n"),
        { catalogRecords: EMPTY_CATALOG_RECORDS },
      ),
    ).resolves.toBeDefined();
  });

  test("an assignment through a wrapper refuses KST_IMPORT_META_ENV_ACCESS_INVALID", async () => {
    await expect(
      refusal("export function write() { (import.meta.env as any).PUBLIC_X = 1; }"),
    ).resolves.toMatchObject({
      code: "KST_IMPORT_META_ENV_ACCESS_INVALID",
      repair: { params: { name: "PUBLIC_X", reason: "assignment" } },
    });
  });

  test.each([
    ["import.meta.env.PUBLIC_X = 1", "PUBLIC_X"],
    ["import.meta.env.PUBLIC_X += 1", "PUBLIC_X"],
    ["import.meta.env.PUBLIC_X++", "PUBLIC_X"],
    ["import.meta.env[key] = 1", null],
    ["import.meta.env = {}", null],
  ])("%s refuses KST_IMPORT_META_ENV_ACCESS_INVALID assignment", async (statement, name) => {
    await expect(
      refusal(`export function write(key: string) { ${statement}; }`),
    ).resolves.toMatchObject({
      code: "KST_IMPORT_META_ENV_ACCESS_INVALID",
      repair: { id: "use-public-env-name", params: { name, reason: "assignment" } },
    });
  });

  test.each(["import.meta.url", "import.meta", "import.meta?.env", 'import.meta.resolve("./x")'])(
    "%s stays KST_UNSUPPORTED_SOURCE_FORM",
    async (expression) => {
      const source = `export function read() { return ${expression}; }`;
      await expect(refusal(source)).resolves.toMatchObject({
        code: "KST_UNSUPPORTED_SOURCE_FORM",
        repair: {
          id: "fix-parse-error",
          params: { candidateStart: source.indexOf("import.meta") },
        },
      });
    },
  );

  test("a project refusal names the module", async () => {
    const error = await normalizeProjectModules(
      [
        {
          path: "src/app.tsx",
          source: "export default function App() { return <p>{import.meta.env.SECRET}</p>; }\n",
        },
      ],
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    ).then(
      () => null,
      (caught: unknown) => caught,
    );
    expect(error).toMatchObject({
      code: "KST_IMPORT_META_ENV_ACCESS_INVALID",
      repair: {
        params: { name: "SECRET", reason: "non-public-name", candidateFile: "src/app.tsx" },
      },
    });
    expect((error as Error).message).toContain("(candidate src/app.tsx:1:");
  });
});
