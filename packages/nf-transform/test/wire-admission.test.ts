import { decode, encode, type NormNode } from "@karst/nf-core";
import { callParts } from "./support/node-parts";
import { describe, expect, test } from "vitest";

import { normalizeSource, normalizeProjectModules } from "./solid-source";
import { NormalizeError } from "../src/proto";
import { admitWireProject, type WireAdmissionFile } from "../src/wire-admission";
import { assignIds } from "../src/hash";
import { proto, type ProtoNode } from "../src/proto";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

const PATH = "app/main.tsx";
const admitsSolidJs = (specifier: string) => specifier === "solid-js";

async function wireFiles(
  text: string,
  deferred: readonly string[] = [],
): Promise<readonly WireAdmissionFile[]> {
  const names = new Set(deferred);
  const project = await normalizeProjectModules([{ path: PATH, source: text }], {
    catalogRecords: EMPTY_CATALOG_RECORDS,
    admitsVehicleSpecifier: admitsSolidJs,
    ...(names.size === 0
      ? {}
      : { isDeferredCapabilityNamespace: (name: string) => names.has(name) }),
  });
  return project.files.map(({ path, nf, imports }) => ({ path, nf, imports }));
}

function expectWireRefusal(promise: Promise<unknown>): Promise<void> {
  return expect(promise).rejects.toMatchObject({
    code: "KST_MALFORMED_WIRE_INPUT",
    fault: "user",
    repair: { id: "refuse-wire" },
  } satisfies Partial<NormalizeError>) as Promise<void>;
}

function cloneWithoutIds(node: NormNode): ProtoNode {
  return proto(
    node.kind,
    node.atoms,
    node.children.map(cloneWithoutIds),
    (node as { readonly exported?: true }).exported === true ? { exported: true } : undefined,
  );
}

function rewriteIdent(node: NormNode, from: string, to: string): ProtoNode {
  return proto(
    node.kind,
    node.kind === "Ident" && node.atoms[0] === from ? [to] : node.atoms,
    node.children.map((child) => rewriteIdent(child, from, to)),
    (node as { readonly exported?: true }).exported === true ? { exported: true } : undefined,
  );
}

describe("canonical wire admission", () => {
  test("re-admits a direct event factory Call without rewriting its evaluation site", async () => {
    const nf = await normalizeSource(
      [
        "function handler() {}",
        "function makeHandler(value: () => void) { return value; }",
        "const root = <button onClick={makeHandler(handler)} />;",
        "",
      ].join("\n"),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );

    await expect(admitWireProject([{ path: PATH, nf }], "wire")).resolves.toMatchObject({
      projectId: expect.stringMatching(/^prj_[0-9a-f]+$/),
    });
  });

  test("re-admits a member handler and refuses one whose root resolves to nothing", async () => {
    const nf = await normalizeSource(
      ["const api = { press: () => {} };", "const root = <button onClick={api.press} />;", ""].join(
        "\n",
      ),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    await expect(admitWireProject([{ path: PATH, nf }], "wire")).resolves.toMatchObject({
      projectId: expect.stringMatching(/^prj_[0-9a-f]+$/),
    });

    const forged = await assignIds(
      proto(nf.kind, nf.atoms, [
        cloneWithoutIds(nf.children[0]!),
        rewriteIdent(nf.children[1]!, "api", "missing"),
      ]),
    );
    await expectWireRefusal(admitWireProject([{ path: PATH, nf: forged }], "wire"));
  });

  test("a bound local Promise shadow remains an ordinary compiled-client capture", async () => {
    const honest = await normalizeSource(
      [
        "function compute() { return {}; }",
        "const Promise = compute();",
        "const root = <button onClick={async () => { await Infinity; }} />;",
        "",
      ].join("\n"),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const forged = await assignIds(rewriteIdent(honest, "Infinity", "Promise"));

    await expect(admitWireProject([{ path: PATH, nf: forged }], "wire")).resolves.toBeTruthy();
  });

  test("an imported Promise shadow remains an ordinary compiled-client capture", async () => {
    const project = await normalizeProjectModules(
      [
        { path: "app/state.tsx", source: "export let Promise = 1;\n" },
        {
          path: PATH,
          source: [
            'import { Promise } from "./state";',
            "const root = <button onClick={async () => { await Promise; }} />;",
            "",
          ].join("\n"),
        },
      ],
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const projectFiles = project.files.map(({ path, nf, imports }) => ({ path, nf, imports }));

    await expect(admitWireProject(projectFiles, "wire")).resolves.toBeTruthy();
  });

  test("a bound local JSON shadow remains an ordinary compiled-client capture", async () => {
    const honest = await normalizeSource(
      [
        "function compute() { return {}; }",
        "const JSON = compute();",
        "const root = <Text onTap={() => Infinity} />;",
        "",
      ].join("\n"),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const forged = await assignIds(rewriteIdent(honest, "Infinity", "JSON"));

    await expect(admitWireProject([{ path: PATH, nf: forged }], "wire")).resolves.toBeTruthy();
  });

  test("an imported JSON shadow remains an ordinary compiled-client capture", async () => {
    const project = await normalizeProjectModules(
      [
        { path: "app/state.tsx", source: "export let JSON = 1;\n" },
        {
          path: PATH,
          source: [
            'import { JSON } from "./state";',
            "function render() { return JSON + 0; }",
            "const root = <Text>{render()}</Text>;",
            "",
          ].join("\n"),
        },
      ],
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const projectFiles = project.files.map(({ path, nf, imports }) => ({ path, nf, imports }));

    await expect(admitWireProject(projectFiles, "wire")).resolves.toBeTruthy();
  });

  test("walks inline handlers across the complete component block", async () => {
    const nf = await normalizeSource(
      [
        "function App(props: { ok: boolean }) {",
        "  const localView = <Button onTap={() => 3} />;",
        "  if (props.ok) return <Button onTap={() => 1} />;",
        "  return <Button onTap={() => 2} />;",
        "}",
        "",
      ].join("\n"),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );

    await expect(admitWireProject([{ path: PATH, nf }], "wire")).resolves.toMatchObject({
      projectId: expect.stringMatching(/^prj_[0-9a-f]+$/),
    });
  });

  test("canonical re-admission refuses unresolved nested component-block callables", async () => {
    const invalid = [
      "function App(props: { ok: boolean }) {",
      "  if (props.ok) {",
      "    function nested() { missing; }",
      "  }",
      "  return <Text />;",
      "}",
      "",
    ].join("\n");
    await expect(
      normalizeProjectModules([{ path: PATH, source: invalid }], {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      }),
    ).rejects.toMatchObject({
      code: "KST_UNRESOLVED_IDENTIFIER",
    });

    const sourceFiles = await wireFiles(invalid.replace("missing;", "Infinity;"));
    const projectedFiles = await Promise.all(
      sourceFiles.map(async (file) => ({
        ...file,
        nf: await assignIds(rewriteIdent(file.nf, "Infinity", "missing")),
      })),
    );

    await expectWireRefusal(admitWireProject(projectedFiles, "wire"));
  });
});

describe("wire-carried exportedness admission", () => {
  test("admits decoded v2 flags and projects the exact export set", async () => {
    const honest = await normalizeSource("export const Public = 1;\nconst Private = 1;\n", {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const decoded = decode(encode(honest));

    const admitted = await admitWireProject([{ path: PATH, nf: decoded }], "wire");

    expect(decoded.children.map((child) => child.exported === true)).toEqual([true, false]);
    expect([...(admitted.exportsByPath.get(PATH) ?? [])]).toEqual(["Public"]);
  });

  test("refuses an id-preserving omission from a decoded v2 export table", async () => {
    const honest = encode(
      await normalizeSource("export const Public = 1;\n", {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      }),
    );
    const forged = decode({ ...honest, exports: [] });

    await expectWireRefusal(admitWireProject([{ path: PATH, nf: forged }], "wire"));
  });
});

describe("wire-carried import manifests", () => {
  const files = [
    {
      path: "app/api.ts",
      source: "export function load() { return 1; }\nexport function save() { return 2; }\n",
    },
    { path: "app/barrel.ts", source: 'export { load, save } from "./api";\n' },
    { path: "app/other.ts", source: "export function ping() { return 3; }\n" },
    {
      path: PATH,
      source: 'import { load as fetch } from "./barrel";\nexport const value = fetch();\n',
    },
  ];
  const project = async () =>
    (await normalizeProjectModules(files, { catalogRecords: EMPTY_CATALOG_RECORDS })).files.map(
      ({ path, nf, imports }) => ({
        path,
        nf,
        imports,
      }),
    );
  const withMainImports = (
    claimed: readonly WireAdmissionFile[],
    imports: WireAdmissionFile["imports"],
  ) => claimed.map((file) => (file.path === PATH ? { ...file, imports } : file));

  test("the manifest is derived from the import nodes, routed across the claimed project", async () => {
    const claimed = await project();
    expect(claimed.find((file) => file.path === PATH)!.imports).toEqual([
      { local: "fetch", imported: "load", specifier: "./api.ts" },
    ]);
    // Carried and omitted manifests both admit: admission derives the same manifest.
    await expect(admitWireProject(claimed, "wire")).resolves.toBeDefined();
    await expect(
      admitWireProject(
        claimed.map(({ path, nf }) => ({ path, nf })),
        "wire",
      ),
    ).resolves.toBeDefined();
  });

  test("#133: a manifest rebinding an alias under byte-identical NF is refused", async () => {
    const claimed = await project();
    for (const forged of [
      [{ local: "fetch", imported: "save", specifier: "./api" }],
      [{ local: "fetch", imported: "load", specifier: "./other" }],
      // The authored (unrouted) spelling is not the manifest either.
      [{ local: "fetch", imported: "load", specifier: "./barrel" }],
      // A superset that also rebinds the alias, and an omission.
      [
        { local: "fetch", imported: "load", specifier: "./api" },
        { local: "fetch", imported: "save", specifier: "./api" },
      ],
      [],
    ]) {
      await expectWireRefusal(admitWireProject(withMainImports(claimed, forged), "wire"));
    }
  });
});

describe("the removed requires vocabulary is ordinary at the wire re-check", () => {
  const body = (line: string): string =>
    [
      "function createTodo() {",
      `  ${line}`,
      "  return true;",
      "}",
      "const root = <Text>x</Text>;",
      "",
    ].join("\n");

  test.each(["requires", "serverOnly", "subject", "given"])(
    "an unbound %s refuses like any unresolved name",
    async (name) => {
      await expect(
        normalizeProjectModules([{ path: PATH, source: body(`${name}(1);`) }], {
          catalogRecords: EMPTY_CATALOG_RECORDS,
        }),
      ).rejects.toMatchObject({ code: "KST_UNRESOLVED_IDENTIFIER" });
      const files = await wireFiles(body("Infinity(1);"));
      const projected = await Promise.all(
        files.map(async (file) => ({
          ...file,
          nf: await assignIds(rewriteIdent(file.nf, "Infinity", name)),
        })),
      );

      await expectWireRefusal(admitWireProject(projected, "wire"));
    },
  );
});

describe("retained compiled closure placement", () => {
  test("admits an assignment that wire moves into a read slot", async () => {
    const honest = await normalizeSource(
      [
        "let value = 0;",
        "const root = <button onClick={() => { value = 1; }}>Save</button>;",
        "",
      ].join("\n"),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    let rewritten = false;
    const assignmentIn = (node: NormNode): NormNode | undefined =>
      node.kind === "Assign"
        ? node
        : node.children.map(assignmentIn).find((candidate) => candidate !== undefined);
    const visit = (node: NormNode): ProtoNode => {
      if (!rewritten && node.kind === "Attr" && node.atoms[0] === "onClick") {
        const assignment = assignmentIn(node);
        if (assignment === undefined) throw new Error("expected handler assignment");
        rewritten = true;
        return proto("Attr", ["title"], [cloneWithoutIds(assignment)]);
      }
      return proto(
        node.kind,
        node.atoms,
        node.children.map(visit),
        node.exported === true ? { exported: true } : undefined,
      );
    };
    const forged = await assignIds(visit(honest));
    expect(rewritten).toBe(true);

    await expect(admitWireProject([{ path: PATH, nf: forged }], "wire")).resolves.toBeDefined();
  });
});

describe("two-phase createEffect Call on the wire", () => {
  test("a two-argument createEffect Call survives canonical wire re-validation", async () => {
    const nf = await normalizeSource(
      'import { createEffect } from "solid-js";\nconst watcher = createEffect(() => {}, () => {});\n',
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    await expect(admitWireProject([{ path: PATH, nf }], "wire")).resolves.toBeDefined();
  });

  test("type arguments do not add a third runtime argument to two-phase createEffect", async () => {
    const nf = await normalizeSource(
      'import { createEffect } from "solid-js";\nconst watcher = createEffect<number>(() => 1, value => value);\n',
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const decl = nf.children.find((child) => child.kind === "VarDecl")!;
    const call = decl.children[2]!;
    expect(call.kind).toBe("Call");
    expect(call.children.map((child) => child.kind)).toEqual([
      "Ident",
      "TypeArgs",
      "Arrow",
      "Arrow",
    ]);
    expect(callParts(call)!.runtimeArguments.map((child) => child.kind)).toEqual([
      "Arrow",
      "Arrow",
    ]);
    await expect(admitWireProject([{ path: PATH, nf }], "wire")).resolves.toBeDefined();
  });
});
