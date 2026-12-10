/**
 * Conformance family `component-derive`. Fixtures under
 * `packages/nf-transform/test/fixtures/cc2/`.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { NormNode } from "@karst/nf-core";
import { VarDecl } from "@karst/nf-core/nodes";
import { describe, expect, test } from "vitest";

import {
  authenticatedAuthoredSourceOccurrencesOf,
  normalizeProjectModules,
} from "@karst/nf-transform";
import { derive, deriveModuleFromNorm } from "../src/module";
import { walkAuthoredProject } from "../src/authored-project-inventory";
import { declarationInventoryEvidenceV1 } from "../src/project-revision-preparer";
import {
  checkPlatformControlTier0,
  deriveProject,
  deriveProjectFromRetainedNorm,
  deriveProjectFromTrustedRetainedNorm,
  projectExportRows,
  resolveComponentTag,
  unresolvedElementTagDiagnostic,
} from "../src/project-derive";
import { SOLID_CATALOG_SPECIFIER, SolidCatalogSurface } from "../src/solid-catalog-surface";
import { retainedCompiledCallableNodesOf } from "./retained-closure-test-support.js";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

const CC2 = join(__dirname, "..", "..", "nf-transform", "test", "fixtures", "cc2");
const MAIN = "app/main.tsx";

describe("component-derive — daemon derive family", () => {
  test("a named component default-export alias shares the component span", async () => {
    const project = await deriveProject([
      {
        path: MAIN,
        source: `function helper() { return 1; }\nexport function App() { return <main>Default</main>; }\nexport default App;\n`,
      },
    ]);
    expect(project.files[0]!.module.nf.children).toHaveLength(2);
    expect(project.files[0]!.module.nf.children[1]).toMatchObject({
      kind: "ComponentDecl",
      defaultExport: true,
    });
  });

  test("arrow-const route and JSX components derive as components with component spans (#995)", async () => {
    const source = `import { defineRoutes } from "@solidjs/router";
export const Card = (props: { title: string }) => <p>{props.title}</p>;
const Pair = () => <p>a</p>, Other = () => { return <p>b</p>; };
export const Home = () => <main><Card title="home" /><Pair /><Other /></main>;
export default Home;
export const routes = defineRoutes([{ path: "/", component: Home }]);
`;
    const project = await deriveProject([{ path: MAIN, source }]);
    const module = project.files[0]!.module;
    const components = ["Card", "Home", "Other", "Pair"];
    expect([...module.componentNodes.keys()].sort()).toEqual(components);
    expect([...module.componentSpans.keys()].sort()).toEqual(components);
    expect([...module.fnNodes.keys()]).toEqual([]);
    expect(module.nf.children.find((child) => child.atoms[0] === "Home")).toMatchObject({
      kind: "ComponentDecl",
      defaultExport: true,
    });
    for (const name of components) {
      const span = module.componentSpans.get(name)!;
      expect(source.slice(span.start, span.end)).toContain(`${name} = `);
    }
  });

  test("a const arrow stays a VarDecl(Arrow) and is a client function by name", async () => {
    const source = `export const save = (id: string) => id.length;
const twice = function (n: number) { return n * 2; };
export const Card = () => <p>{save("a")}{twice(1)}</p>;
`;
    const module = (await deriveProject([{ path: MAIN, source }])).files[0]!.module;
    expect(
      module.nf.children.map((child) => [
        child.kind,
        VarDecl.is(child) ? VarDecl.init(child)?.kind : undefined,
      ]),
    ).toEqual([
      ["VarDecl", "Arrow"],
      ["VarDecl", "FunctionExpr"],
      ["ComponentDecl", undefined],
    ]);
    expect([...module.fnNodes.keys()]).toEqual(["save", "twice"]);
    expect([...module.clientHandlerNodes.keys()]).toEqual(["save", "twice"]);
    expect([...module.serverTierFnNodes.keys()]).toEqual([]);
    expect(source.slice(module.fnSpans.get("save")!.start, module.fnSpans.get("save")!.end)).toBe(
      "export const save = (id: string) => id.length;",
    );
    expect([...module.componentNodes.keys()]).toEqual(["Card"]);
    expect(
      source.slice(
        module.componentSpans.get("Card")!.start,
        module.componentSpans.get("Card")!.end,
      ),
    ).toBe('export const Card = () => <p>{save("a")}{twice(1)}</p>;');
  });

  test("declaration spans come from authored occurrences; a callable without one refuses KST_MODULE_DERIVATION_INVARIANT_BROKEN", async () => {
    const source =
      "function helper() { return 1; }\nexport function Card() { return <p>{helper()}</p>; }\n";
    const file = (
      await normalizeProjectModules([{ path: MAIN, source }], {
        catalogRecords: NO_CATALOG_RECORDS_V1,
      })
    ).files[0]!;
    const module = await deriveModuleFromNorm(source, file.nf, MAIN, {
      imports: file.imports,
      authoredOccurrences: authenticatedAuthoredSourceOccurrencesOf(file)!,
    });
    expect(
      source.slice(module.fnSpans.get("helper")!.start, module.fnSpans.get("helper")!.end),
    ).toBe("function helper() { return 1; }");
    expect(
      source.slice(
        module.componentSpans.get("Card")!.start,
        module.componentSpans.get("Card")!.end,
      ),
    ).toBe("export function Card() { return <p>{helper()}</p>; }");
    await expect(
      deriveModuleFromNorm(source, file.nf, MAIN, { imports: file.imports }),
    ).rejects.toMatchObject({
      code: "KST_MODULE_DERIVATION_INVARIANT_BROKEN",
      message: expect.stringContaining('"helper" has no authored source span'),
    });
  });

  test("a file without authenticated authored occurrences for its source refuses KST_MODULE_DERIVATION_INVARIANT_BROKEN", async () => {
    const source =
      "function helper() { return 1; }\nexport function Card() { return <p>{helper()}</p>; }\n";
    const files = [{ path: MAIN, source }];
    const norm = await normalizeProjectModules(files, { catalogRecords: NO_CATALOG_RECORDS_V1 });
    const fault = {
      code: "KST_MODULE_DERIVATION_INVARIANT_BROKEN",
      fault: "system",
      message: expect.stringContaining(`"${MAIN}" has no authenticated authored occurrences`),
    };
    const cloned = { ...norm, files: norm.files.map((file) => Object.freeze({ ...file })) };
    await expect(
      deriveProjectFromRetainedNorm({ sources: files, norm: cloned }),
    ).rejects.toMatchObject(fault);
    // Same path, different text: the occurrences index the source normalization saw.
    await expect(
      deriveProjectFromTrustedRetainedNorm({
        sources: [{ path: MAIN, source: source.replace("return 1", "return 2") }],
        norm,
      }),
    ).rejects.toMatchObject({ ...fault, message: expect.stringContaining("for its source text") });
    await expect(
      deriveProjectFromTrustedRetainedNorm({ sources: files, norm }),
    ).resolves.toBeDefined();
  });

  test("a declarator-typed component derives as a component for same-file JSX, route and cross-file use (#995)", async () => {
    const card =
      'import type { Component } from "solid-js";\n' +
      "export const Card: Component<{ title: string }> = (props) => <p>{props.title}</p>;\n";
    for (const files of [
      [
        {
          path: MAIN,
          source: `${card}export default function App() { return <main><Card title="a" /></main>; }\n`,
        },
      ],
      [
        {
          path: MAIN,
          source:
            `import { defineRoutes } from "@solidjs/router";\n${card}` +
            'export const routes = defineRoutes([{ path: "/", component: Card }]);\n',
        },
      ],
      [
        { path: "app/card.tsx", source: card },
        {
          path: MAIN,
          source:
            'import { Card } from "./card";\n' +
            'export default function App() { return <main><Card title="a" /></main>; }\n',
        },
      ],
    ]) {
      const derived = await deriveProject(files);
      const declaring = derived.files.find((file) => file.path === files[0]!.path)!;
      expect(
        declaring.module.nf.children.some(
          (node) => node.kind === "ComponentDecl" && node.atoms[0] === "Card",
        ),
      ).toBe(true);
    }
  });

  describe("decl → spec projection: native ordinary calls plus the handler (decls-toplevel)", () => {
    test("derive files the handler as FuncDecl", async () => {
      const source = readFileSync(join(CC2, "decls-toplevel", "app", "main.tsx"), "utf8");
      const module = await derive(source);
      expect("declNodes" in module).toBe(false);
      expect([...module.clientHandlerNodes.keys()].sort()).toEqual(["save"]);
      expect(module.clientHandlerNodes.get("save")!.kind).toBe("FuncDecl");
    });
  });

  describe("exported and private native bindings retain authored ownership", () => {
    test("native getter identities are file-qualified and setters remain in the export table", async () => {
      const project = await deriveProject([
        {
          path: MAIN,
          source: `import { createSignal } from "solid-js";
export const [draft, setDraft] = createSignal("");\n`,
        },
        {
          path: "app/aux.tsx",
          source: `import { createSignal } from "solid-js";
const [count, setCount] = createSignal(0);\n`,
        },
      ]);
      expect(
        walkAuthoredProject(project)
          .inventory.declarations.map((row) => row.runtimeIdentity)
          .sort(),
      ).toEqual(["app/aux.tsx#count", "app/main.tsx#draft"]);
      // The export table pins exportedness explicitly (not on the wire NF).
      expect(projectExportRows(project)).toEqual([
        { name: "draft", path: MAIN },
        { name: "setDraft", path: MAIN },
      ]);
    });
  });

  describe("resolution ladder pinned: platform → native → file scope → imports → catalog", () => {
    test("each rung resolves in pinned order", async () => {
      const project = await deriveProject([
        {
          path: MAIN,
          source:
            `import { Shared } from "./lib";\n` +
            `export function Local(props: { label: string }) {\n  return <Text>x</Text>;\n}\n` +
            `const root = <Local label="a" />;\nconst other = <Shared label="b" />;\n`,
        },
        {
          path: "app/lib.tsx",
          source: `export function Shared(props: { label: string }) {\n  return <Text>y</Text>;\n}\n`,
        },
      ]);
      const local = resolveComponentTag(project, MAIN, "Local");
      expect(local).toMatchObject({ kind: "component", path: MAIN });

      // Explicit import rung — Shared is imported from lib.
      const shared = resolveComponentTag(project, MAIN, "Shared");
      expect(shared).toMatchObject({ kind: "component", path: "app/lib.tsx" });

      expect(resolveComponentTag(project, MAIN, "div")).toEqual({ kind: "intrinsic" });
      // The retired storage prefix is not a compatibility key.
      expect(resolveComponentTag(project, MAIN, "html:div")).toEqual({ kind: "unknown" });
      expect(resolveComponentTag(project, MAIN, "Nope")).toEqual({ kind: "unknown" });
    });

    test("a lowercase value import cannot shadow a native JSX tag", async () => {
      const project = await deriveProject([
        {
          path: MAIN,
          source:
            'import { value as input } from "./values";\n' + "export const root = <input />;\n",
        },
        {
          path: "app/values.ts",
          source: "export const value = 1;\n",
        },
      ]);

      expect(resolveComponentTag(project, MAIN, "input")).toEqual({
        kind: "intrinsic",
      });
    });

    test.each(["createContext", "createContext as makeContext"])(
      "a same-module Solid 2 context from %s resolves as a provider (#1024)",
      async (binding) => {
        const creator = binding.includes(" as ") ? "makeContext" : "createContext";
        const project = await deriveProject([
          {
            path: MAIN,
            source: `import { ${binding} } from "solid-js";
const AccountContext = ${creator}({ name: "guest" });
export function App() {
  const account = { name: "member" };
  return <AccountContext value={account}><main>Account</main></AccountContext>;
}
`,
          },
        ]);
        expect(resolveComponentTag(project, MAIN, "AccountContext")).toEqual({
          kind: "lexical-component",
        });
        expect(unresolvedElementTagDiagnostic(project)).toBeNull();
      },
    );

    test("a same-module const from lazy or dynamic resolves as a component", async () => {
      const project = await deriveProject([
        {
          path: MAIN,
          source: `import { lazy as load } from "solid-js";
import { dynamic } from "@solidjs/web";
import { Plain } from "./heavy";
const Heavy = load(() => import("./heavy"), { export: "Heavy" });
const Chosen = dynamic(() => Plain);
export function App() {
  return <main><Heavy /><Chosen /></main>;
}
`,
        },
        {
          path: "app/heavy.tsx",
          source: `export function Heavy() { return <b>heavy</b>; }
export function Plain() { return <i>plain</i>; }
`,
        },
      ]);
      for (const tag of ["Heavy", "Chosen"]) {
        expect(resolveComponentTag(project, MAIN, tag), tag).toEqual({
          kind: "lexical-component",
        });
      }
      expect(unresolvedElementTagDiagnostic(project)).toBeNull();
    });

    test("only a file-pages router root is a createRouter component, in its file or imported", async () => {
      const project = await deriveProject([
        {
          path: MAIN,
          source: `import { Router, Context, Plain } from "./router";
export function App() { return <main><Router /></main>; }
export function Other() { return <main>{String(Plain)}{String(Context)}</main>; }
`,
        },
        {
          path: "app/router.ts",
          source: `import { createRouter } from "@solidjs/router";
import { fileRoutes } from "@solidjs/router/fs";
import { createContext } from "solid-js";
import { pageRoutes } from "virtual:file-routes";
export const Router = createRouter({ routes: fileRoutes(pageRoutes) });
export const Context = createContext(1);
export const Plain = { name: "router" };
`,
        },
      ]);
      expect(resolveComponentTag(project, MAIN, "Router")).toEqual({
        kind: "lexical-component",
      });
      // Another factory const resolves as a component only in its declaring file.
      expect(resolveComponentTag(project, MAIN, "Context")).toEqual({ kind: "unknown" });
      expect(resolveComponentTag(project, MAIN, "Plain")).toEqual({ kind: "unknown" });
      expect(unresolvedElementTagDiagnostic(project)).toBeNull();
    });

    test("a createRouter const over an explicit tree renders like a file-pages one: <Router /> is lexical", async () => {
      const explicit = 'import { createRouter, defineRoutes } from "@solidjs/router";\n';
      // Imported from its own module.
      const imported = await deriveProject([
        {
          path: MAIN,
          source:
            'import { Router } from "./router";\nexport function App() { return <main><Router /></main>; }\n',
        },
        {
          path: "app/router.ts",
          source: `${explicit}export const Router = createRouter({ routes: defineRoutes([]) });\n`,
        },
      ]);
      expect(resolveComponentTag(imported, MAIN, "Router")).toEqual({ kind: "lexical-component" });
      expect(unresolvedElementTagDiagnostic(imported)).toBeNull();
      // In its own file.
      const own = await deriveProject([
        {
          path: MAIN,
          source:
            `${explicit}const Router = createRouter({ routes: defineRoutes([]) });\n` +
            "export function App() { return <main><Router /></main>; }\n",
        },
      ]);
      expect(resolveComponentTag(own, MAIN, "Router")).toEqual({ kind: "lexical-component" });
      // A file-pages router root renders in its own file.
      const local = await deriveProject([
        {
          path: MAIN,
          source:
            'import { createRouter } from "@solidjs/router";\n' +
            'import { fileRoutes } from "@solidjs/router/fs";\nimport { pageRoutes } from "virtual:file-routes";\n' +
            "const Router = createRouter({ routes: fileRoutes(pageRoutes) });\nexport function App() { return <main><Router /></main>; }\n",
        },
      ]);
      expect(resolveComponentTag(local, MAIN, "Router")).toEqual({
        kind: "lexical-component",
      });
    });

    test("context resolution keeps non-Solid factories, plain values and missing tags unknown", async () => {
      const project = await deriveProject([
        {
          path: MAIN,
          source: `import { createContext } from "solid-js";
import { createContext as foreignContext } from "other-package";
const AccountContext = createContext({ name: "guest" });
const ForeignContext = foreignContext({ name: "guest" });
const PlainValue = { name: "guest" };
export function App() {
  return <AccountContext value={{ name: "member" }}><Missing /></AccountContext>;
}
`,
        },
      ]);
      for (const tag of ["ForeignContext", "PlainValue", "Missing"]) {
        expect(resolveComponentTag(project, MAIN, tag), tag).toEqual({
          kind: "unknown",
        });
      }
      expect(unresolvedElementTagDiagnostic(project)).toMatchObject({
        code: "KST_ELEMENT_BINDING_INVALID",
        repair: { id: "fix-element-binding", params: { component: "Missing" } },
      });
    });

    /** `unresolvedElementTagDiagnostic` answers KST_ELEMENT_BINDING_INVALID for the first tag the ladder cannot resolve. */
    describe("an element tag that resolves to nothing", () => {
      const diagnose = async (source: string) =>
        unresolvedElementTagDiagnostic(await deriveProject([{ path: MAIN, source }]));

      test("is KST_ELEMENT_BINDING_INVALID naming the tag, with the commit-side repair", async () => {
        const found = await diagnose(`const root = <Frobnicate value="" />;\n`);
        expect(found).toMatchObject({
          code: "KST_ELEMENT_BINDING_INVALID",
          fault: "user",
          repair: { id: "fix-element-binding", params: { component: "Frobnicate" } },
        });
        expect(found!.message).toContain('unknown component "Frobnicate"');
      });

      /**
       * The catalog cutover was a wipe: the gate keeps no roster of names the
       * catalog used to hold. A name deleted with the old catalog and a name
       * that never existed are the same fact, so any future deletion needs no
       * edit here. Asserted as EQUAL treatment, not as two separate rows — a
       * "did you mean" list would pass two independent rows and fail this.
       */
      test("carries no memory of a deleted name — a former catalog name and an invented one are one fact", async () => {
        const former = await diagnose(`const root = <Input value="" />;\n`);
        const invented = await diagnose(`const root = <Frobnicate value="" />;\n`);
        expect(former).not.toBeNull();
        expect(invented).not.toBeNull();
        expect({ code: former!.code, fault: former!.fault, repair: former!.repair!.id }).toEqual({
          code: invented!.code,
          fault: invented!.fault,
          repair: invented!.repair!.id,
        });
        // The refusal names the tag it fired on and nothing else — no candidates,
        // no roster, no "used to exist".
        expect(Object.keys(former!.repair!.params!).sort()).toEqual(["component", "path", "view"]);
      });

      test("stays silent for every rung that does resolve", async () => {
        expect(await diagnose(`const root = <div>x</div>;\n`)).toBeNull();
        expect(
          await diagnose(
            `export function Local(props: {}) {\n  return <div>x</div>;\n}\n` +
              `const root = <Local />;\n`,
          ),
        ).toBeNull();
        expect(
          await diagnose(
            `import { createSignal, Show } from "solid-js";
const [open, setOpen] = createSignal(false);\n` +
              `const root = <Show when={open()}><div id="a">x</div></Show>;\n`,
          ),
        ).toBeNull();
      });

      test("reaches a ghost nested under a resolving parent, in document order", async () => {
        const found = await diagnose(
          `const root = <div><span id="b">Save</span><Ghost id="c" /><Wraith id="d" /></div>;\n`,
        );
        expect(found).toMatchObject({
          repair: { params: { component: "Ghost" } },
        });
      });
    });

    test("import { Button } from karst/db refuses at import admission", async () => {
      await expect(
        deriveProject([
          {
            path: MAIN,
            source:
              `import { Button } from "karst/db";\n` +
              `export function Card(props: { label: string }) {\n  return <Button />;\n}\n`,
          },
        ]),
      ).rejects.toMatchObject({
        code: "KST_UNRESOLVED_IMPORT",
        repair: {
          id: "fix-import",
          params: {
            name: "Button",
            candidates: [
              "aggregate",
              "collection",
              "count",
              "create",
              "createMany",
              "distinct",
              "drizzle",
              "find",
              "findById",
              "findOne",
              "relationshipOptions",
              "remove",
              "removeMany",
              "transaction",
              "update",
              "updateMany",
            ],
          },
        },
      });
    });

    test("an unimported export is NOT reachable by bare name (no global bypass)", async () => {
      const project = await deriveProject([
        {
          path: MAIN,
          source: `export function keep() { return 1; }\n`,
        },
        {
          path: "app/lib.tsx",
          source: `export function Shared(props: { label: string }) {\n  return <Text>y</Text>;\n}\n`,
        },
      ]);
      // Shared is exported but never imported into main — fail closed.
      expect(resolveComponentTag(project, MAIN, "Shared")).toEqual({ kind: "unknown" });
    });

    test("a private component in another file is not reachable by bare name", async () => {
      const project = await deriveProject([
        {
          path: MAIN,
          source: `export function keep() { return 1; }\n`,
        },
        {
          path: "app/lib.tsx",
          source: `function Hidden(props: { label: string }) {\n  return <Text>y</Text>;\n}\nexport function libKeep() { return 2; }\n`,
        },
      ]);
      // Hidden is private to lib.tsx — from main it does not resolve (no import bypass).
      expect(resolveComponentTag(project, MAIN, "Hidden")).toEqual({ kind: "unknown" });
    });

    test("an imported custom component resolves while an unimported export stays unknown", async () => {
      const withImport = [
        {
          path: MAIN,
          source: `import { Card } from "./card";\nconst root = <Stack><Card id="c1" label="hi" /></Stack>;\n`,
        },
        {
          path: "app/card.tsx",
          source: `export function Card(props: { label: string }) {\n  return <Text>x</Text>;\n}\n`,
        },
      ];
      const project = await deriveProject(withImport);
      expect(resolveComponentTag(project, MAIN, "Card")).toMatchObject({
        kind: "component",
        path: "app/card.tsx",
      });

      const withoutImport = [
        {
          path: MAIN,
          source: `const root = <Stack><Card id="c1" label="hi" /></Stack>;\n`,
        },
        {
          path: "app/card.tsx",
          source: `export function Card(props: { label: string }) {\n  return <Text>x</Text>;\n}\n`,
        },
      ];
      const bare = await deriveProject(withoutImport);
      expect(resolveComponentTag(bare, MAIN, "Card")).toEqual({
        kind: "unknown",
      });
    });

    test("a default import binds the module's default component, under any local name (#1405)", async () => {
      const project = await deriveProject([
        {
          path: MAIN,
          source:
            `import Home from "./home";\n` +
            `import Page from "./home";\n` +
            `import Helper from "./helper";\n` +
            `export default function App() { return <main><Home /><Page /><Helper /></main>; }\n`,
        },
        {
          path: "app/home.tsx",
          source: `export default function Home() { return <main><p>home</p></main>; }\n`,
        },
        {
          path: "app/helper.tsx",
          source: `export default function helper() { return 1; }\n`,
        },
      ]);
      for (const tag of ["Home", "Page"]) {
        expect(resolveComponentTag(project, MAIN, tag)).toEqual({
          kind: "component",
          path: "app/home.tsx",
          exported: true,
        });
      }
      // A default export that is not a component stays unknown.
      expect(resolveComponentTag(project, MAIN, "Helper")).toEqual({ kind: "unknown" });
      expect(unresolvedElementTagDiagnostic(project)?.message).toContain(
        'unknown component "Helper"',
      );
    });
  });

  describe("component exported and private identities are path-qualified", () => {
    test("authored inventory retains both exported and private components", async () => {
      const project = await deriveProject([
        {
          path: MAIN,
          source: `export function TaskTitle(props: { label: string }) {\n  return <span>x</span>;\n}\n`,
        },
        {
          path: "app/aux.tsx",
          source: `function Local(props: { label: string }) {\n  return <span>y</span>;\n}\nexport function keep() { return 1; }\n`,
        },
      ]);
      expect(
        walkAuthoredProject(project)
          .inventory.declarations.filter((row) => row.kind === "component")
          .map((row) => [row.runtimeIdentity, row.exported])
          .sort(),
      ).toEqual([
        ["app/aux.tsx#Local", false],
        ["app/main.tsx#TaskTitle", true],
      ]);
      expect(projectExportRows(project)).toContainEqual({ name: "TaskTitle", path: MAIN });
    });
  });

  // effectiveViewContracts must not fall through unknown
  // resolver results to catalog events (imported non-component aliased to a catalog name).
  describe("an import of a non-component is no component", () => {
    test("imported non-component aliased to a catalog name stays unknown", async () => {
      const sources = [
        {
          path: MAIN,
          // Import binds local name Button to a plain function export — NOT a component.
          source:
            `import { helper as Button } from "./lib";\n` +
            `const root = <Stack><Button id="b1" /></Stack>;\n`,
        },
        {
          path: "app/lib.tsx",
          source: `export function helper() { return 1; }\n`,
        },
      ];
      const project = await deriveProject(sources);
      // Unit pin: ladder returns unknown (import present, target not a component).
      expect(resolveComponentTag(project, MAIN, "Button")).toEqual({ kind: "unknown" });
    });
  });

  describe("direct instantiation projection", () => {
    test("inline Arrow remains a retained component-contract event occurrence", async () => {
      const withArrow =
        `import { createSignal } from "solid-js";
export function SaveBtn(props: { onSave: () => void }) {\n` +
        `  return <Text>x</Text>;\n` +
        `}\n` +
        `const [flag, setFlag] = createSignal(false);\n` +
        `const root = <SaveBtn onSave={() => setFlag(true)} />;\n`;
      const module = await derive(withArrow);
      const root = module.nf.children.find(
        (statement) => statement.kind === "VarDecl" && statement.children[2]?.kind === "Element",
      )!.children[2]!;
      const onSave = root.children[0]!.children.find(
        (child) => child.kind === "Attr" && child.atoms[0] === "onSave",
      )!.children[0]!;
      expect(module.liftedNodes.size).toBe(0);
      expect(retainedCompiledCallableNodesOf(module)).toContain(onSave);
      expect([...module.admittedClosures.values()]).toEqual([
        expect.objectContaining({
          status: "admitted",
          disposition: "retained-compiled",
          occurrence: expect.objectContaining({ role: "callable" }),
          dependencies: [
            expect.objectContaining({
              reference: expect.objectContaining({ name: "setFlag" }),
              resolution: expect.objectContaining({ status: "bound" }),
            }),
          ],
        }),
      ]);
    });

    test("alpha-equivalent sibling <For> handlers retain distinct occurrences", async () => {
      // Two sibling <For> handlers differ only by binder spelling (item.n / row.n).
      // Their source callback occurrences remain distinct even though their bodies
      // are alpha-equivalent; projected identity/effects correspondence is a separate claim.
      const source =
        `import { createSignal, For } from "solid-js";
const [flag, setFlag] = createSignal(0);\n` +
        `const [rows, setRows] = createSignal([]);\n` +
        `const root = (\n` +
        `  <Stack>\n` +
        `    <For id="f1" each={rows()} keyed={(x) => x}>{(item) => <Text id="a" onTap={() => setFlag(item.n)} />}</For>\n` +
        `    <For id="f2" each={rows()} keyed={(y) => y}>{(row) => <Text id="b" onTap={() => setFlag(row.n)} />}</For>\n` +
        `  </Stack>\n` +
        `);\n`;
      const module = await derive(source);
      const actionOccurrences: NormNode[] = [];
      const visit = (node: NormNode): void => {
        if (node.kind === "Attr" && node.atoms[0] === "onTap" && node.children[0] !== undefined) {
          actionOccurrences.push(node.children[0]);
        }
        for (const child of node.children) visit(child);
      };
      visit(module.nf);
      expect(actionOccurrences).toHaveLength(2);
      expect(actionOccurrences[0]).not.toBe(actionOccurrences[1]);
      expect(
        actionOccurrences.every((node) => retainedCompiledCallableNodesOf(module).has(node)),
      ).toBe(true);
      expect(module.liftedNodes.size).toBe(0);
    });
  });
});

describe("component-derive — solid catalog surface resolution", () => {
  const surface = SolidCatalogSurface.open();

  async function projectWithImport(binding: {
    local: string;
    imported: string;
    specifier: string;
  }) {
    const base = await deriveProject([
      { path: MAIN, source: `export function keep() { return 1; }\n` },
    ]);
    return {
      ...base,
      files: base.files.map((file) =>
        file.path === MAIN ? { ...file, imports: [...file.imports, binding] } : file,
      ),
    };
  }

  test("exact named imports resolve as catalog components when hasComponent(imported) is true", async () => {
    const project = await projectWithImport({
      local: "Button",
      imported: "Button",
      specifier: SOLID_CATALOG_SPECIFIER,
    });
    expect(resolveComponentTag(project, MAIN, "Button", surface)).toEqual({
      kind: "catalog-membership",
    });
  });

  test("local aliases match on the imported name (import { Dialog as D } resolves <D/>)", async () => {
    const project = await projectWithImport({
      local: "D",
      imported: "Dialog",
      specifier: SOLID_CATALOG_SPECIFIER,
    });
    expect(resolveComponentTag(project, MAIN, "D", surface)).toEqual({
      kind: "catalog-membership",
    });
  });

  test("lowercase cn stays an intrinsic JSX key, never a catalog component", async () => {
    const project = await projectWithImport({
      local: "cn",
      imported: "cn",
      specifier: SOLID_CATALOG_SPECIFIER,
    });
    expect(resolveComponentTag(project, MAIN, "cn", surface)).toEqual({
      kind: "intrinsic",
    });
    expect(surface.hasUtility("cn")).toBe(true);
    expect(surface.hasComponent("cn")).toBe(false);
  });

  test("a wrong specifier never resolves through the surface", async () => {
    const project = await projectWithImport({
      local: "Button",
      imported: "Button",
      specifier: "evil-pkg",
    });
    expect(resolveComponentTag(project, MAIN, "Button", surface)).toEqual({
      kind: "unknown",
    });
  });

  test("an unclassified name stays unknown and a missing surface resolves nothing", async () => {
    const ghost = await projectWithImport({
      local: "Ghost",
      imported: "Ghost",
      specifier: SOLID_CATALOG_SPECIFIER,
    });
    expect(resolveComponentTag(ghost, MAIN, "Ghost", surface)).toEqual({
      kind: "unknown",
    });
    const button = await projectWithImport({
      local: "Button",
      imported: "Button",
      specifier: SOLID_CATALOG_SPECIFIER,
    });
    expect(resolveComponentTag(button, MAIN, "Button")).toEqual({ kind: "unknown" });
  });

  test("Dialog, DialogTrigger and DialogContent ride the same membership snapshot", async () => {
    for (const name of ["Dialog", "DialogTrigger", "DialogContent"] as const) {
      const project = await projectWithImport({
        local: name,
        imported: name,
        specifier: SOLID_CATALOG_SPECIFIER,
      });
      expect(resolveComponentTag(project, MAIN, name, surface), name).toEqual({
        kind: "catalog-membership",
      });
    }
  });

  test("unresolvedElementTagDiagnostic honors the surface rung", async () => {
    const elementProjectOf = async (name: string) => {
      const base = await deriveProject([
        {
          path: MAIN,
          source: `export function App(props: {}) {\n  return <${name} />;\n}\n`,
        },
      ]);
      return {
        ...base,
        files: base.files.map((file) =>
          file.path === MAIN
            ? {
                ...file,
                imports: [
                  ...file.imports,
                  { local: name, imported: name, specifier: SOLID_CATALOG_SPECIFIER },
                ],
              }
            : file,
        ),
      };
    };

    const button = await elementProjectOf("Button");
    expect(unresolvedElementTagDiagnostic(button)).not.toBeNull();
    expect(unresolvedElementTagDiagnostic(button, surface)).toBeNull();

    const ghost = await elementProjectOf("Ghost");
    expect(unresolvedElementTagDiagnostic(ghost, surface)).not.toBeNull();
  });

  describe("native ordinary-call inventory and source ownership", () => {
    const NATIVE = [
      'import { createSignal, createMemo, createEffect } from "solid-js";',
      "export const [count, setCount] = createSignal(0);",
      "export const label = createMemo(() => count());",
      "export const watcher = createEffect(() => { count(); });",
      "export function keep() { return count(); }",
      "",
    ].join("\n");

    test("authored inventory and correspondence include native signal/memo/effect without declNodes", async () => {
      const project = await deriveProject([{ path: MAIN, source: NATIVE }]);
      expect("declNodes" in project.files[0]!.module).toBe(false);
      const rows = walkAuthoredProject(project)
        .inventory.declarations.filter((row) => row.ref.scope === "module")
        .map((row) => [row.ref.localName, row.kind] as const)
        .sort((left, right) => left[0].localeCompare(right[0]));
      expect(rows).toEqual([
        ["count", "signal"],
        ["keep", "fn"],
        ["label", "createMemo"],
        ["watcher", "effect"],
      ]);
      // Package import bindings are correspondence rows too, but no authored declaration.
      const correspondence = declarationInventoryEvidenceV1(project)
        .filter((row) => row.declarationKind !== "import")
        .map((row) => [row.localName, row.declarationKind] as const)
        .sort((left, right) => left[0].localeCompare(right[0]));
      expect(correspondence).toEqual([
        ["count", "signal"],
        ["keep", "fn"],
        ["label", "createMemo"],
        ["watcher", "effect"],
      ]);
      expect(correspondence.some((row) => row[0] === "setCount")).toBe(false);
    });

    test("component inventory classifies each local binding, not one kind for the whole statement", async () => {
      const project = await deriveProject([
        {
          path: MAIN,
          source: [
            'import { createSignal, createMemo } from "solid-js";',
            "export function App() {",
            "  const [visible, setVisible] = createSignal(false);",
            '  const title = createMemo(() => visible() ? "on" : "off");',
            "  return <span>{title()}</span>;",
            "}",
            "",
          ].join("\n"),
        },
      ]);
      const body = walkAuthoredProject(project).inventory.declarations.filter(
        (row) => row.ref.scope === "component",
      );
      expect(body.map((row) => [row.ref.localName, row.kind]).sort()).toEqual([
        ["title", "createMemo"],
        ["visible", "signal"],
      ]);
    });
  });
});

describe("installed props annotation derivation", () => {
  test.each(["ButtonRootProps", "ButtonRootProps as Props"])(
    "retains %s and unused type siblings",
    async (binding) => {
      const local = binding.includes(" as ") ? "Props" : "ButtonRootProps";
      const project = await deriveProject(
        [
          {
            path: MAIN,
            source: `import { Button, type ${binding}, type ButtonRootCommonProps } from "@kobalte/core/button";
export function Wrapped(props: ${local}) { return <Button disabled={props.disabled}>Go</Button>; }
export function App() { return <Wrapped disabled>Go</Wrapped>; }
`,
          },
        ],
        {
          routing: undefined,
          authorImportableMembership: new Map([["@kobalte/core/button", new Set(["Button"])]]),
        },
      );
      const module = project.files[0]!.module;
      expect(module.componentNodes.get("Wrapped")?.nf.kind).toBe("ComponentDecl");
      expect(module.nf.children.find((node) => node.kind === "ImportDecl")?.atoms).toEqual([
        "package",
        "@kobalte/core/button",
        "value",
        "Button",
        "Button",
        "type",
        "ButtonRootCommonProps",
        "ButtonRootCommonProps",
        "type",
        "ButtonRootProps",
        local,
      ]);
      expect(resolveComponentTag(project, MAIN, "Wrapped")).toMatchObject({ kind: "component" });
    },
  );
});

test("Show leaves opaque and inline prop members to the checker", async () => {
  for (const annotation of ["ButtonRootProps", "{ disabled?: boolean }"]) {
    const project = await deriveProject([
      {
        path: MAIN,
        source: `import type { ButtonRootProps } from "@kobalte/core/button";
import { Show } from "solid-js";
export function Wrapped(props: ${annotation}) { return <Show when={props.typo}><span>Shown</span></Show>; }
`,
      },
    ]);
    const module = project.files[0]!.module;
    const component = module.componentNodes.get("Wrapped")!;
    const findShow = (node: NormNode): NormNode | undefined =>
      node.kind === "Element" && node.atoms[0] === "Show"
        ? node
        : node.children.map(findShow).find((child) => child !== undefined);
    expect(
      checkPlatformControlTier0("Show", {
        project,
        filePath: MAIN,
        element: findShow(component.nf)!,
        retainedCompiledExpressions: module.retainedCompiledExpressions,
      }).ok,
    ).toBe(true);
  }
});

describe("Karst package components", () => {
  test("<Program> and its alias resolve as installed components", async () => {
    const project = await deriveProject([
      {
        path: MAIN,
        source: `import { Program, Program as Panel } from "karst/programs";
export function App() { return <main><Program name="orders" /><Panel id="orders" /></main>; }
`,
      },
    ]);
    expect(resolveComponentTag(project, MAIN, "Program")).toEqual({
      kind: "installed-component",
    });
    expect(resolveComponentTag(project, MAIN, "Panel")).toEqual({
      kind: "installed-component",
    });
    expect(unresolvedElementTagDiagnostic(project)).toBeNull();
    const mounted = await deriveProject([
      {
        path: MAIN,
        source: `import { Program } from "karst/programs";
export function App() { return <main><Program id="orders" /></main>; }
`,
      },
    ]);
    expect(unresolvedElementTagDiagnostic(mounted)).toBeNull();
  });
});
