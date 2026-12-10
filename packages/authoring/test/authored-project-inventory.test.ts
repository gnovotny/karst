import { decodeAuthoredSiteRoster, encodeAuthoredSiteRoster } from "@karst/atlas";
import { describe, expect, test } from "vitest";

import { deriveAuthoredSiteRoster } from "../src/authored-project-inventory";
import {
  bindNormalizedSourceFileForDerivedV1,
  deriveColdSemanticProject,
  deriveProject,
  normalizedSourceFileForDerivedV1,
} from "../src/project-derive";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

const digest = (byte: string): string => byte.repeat(32);
const head = (seq = 0) => ({
  sessionId: "authored-sites",
  walEpoch: "wal-1",
  seq,
  projectId: `npr2_b3:${digest("a")}` as const,
});

describe("canonical authored-site roster derivation", () => {
  test("enumerates every source-backed selected kind with owner-local paths and bindings", async () => {
    const source = `import { createEffect, createSignal, Show } from "solid-js";
const [outside, setOutside] = createSignal(0);
createEffect(() => outside());
outside();
export function Child(props: { label: string }) {
  return <span>{props.label}</span>;
}
export function App(props: { ready: boolean }) {
  const [count, setCount] = createSignal(0);
  function helper() {
    if (props.ready) {
      const nested = 1;
      return <><span>A</span><span>A</span></>;
    }
    return <div />;
  }
  if (props.ready) {
    return <Show when={props.ready}><Child label="x" /></Show>;
  }
  return helper();
}
`;
    const project = await deriveProject([{ path: "app/main.tsx", source }]);
    const roster = deriveAuthoredSiteRoster(project, head());

    expect(new Set(roster.rows.map((row) => row.kind))).toEqual(
      new Set(["declaration", "statement", "block", "element"]),
    );
    const moduleRows = roster.rows.filter((row) => row.ref.container.kind === "module");
    const appRows = roster.rows.filter(
      (row) =>
        row.ref.container.kind === "declaration" &&
        row.ref.container.declaration.localName === "App",
    );
    expect(moduleRows.map((row) => row.ref.siteId)).toEqual(
      moduleRows.map((_, index) => `s${index}`),
    );
    expect(appRows.map((row) => row.ref.siteId)).toEqual(appRows.map((_, index) => `s${index}`));

    const outside = roster.rows.find(
      (row) =>
        row.kind === "declaration" &&
        row.nfKind === "VarDecl" &&
        row.declarations.some((binding) => binding.localName === "outside"),
    );
    expect(outside).toMatchObject({
      declarations: [
        { scope: "module", modulePath: "app/main.tsx", localName: "outside" },
        { scope: "module", modulePath: "app/main.tsx", localName: "setOutside" },
      ],
    });
    const count = roster.rows.find(
      (row) =>
        row.kind === "declaration" &&
        row.declarations.some((binding) => binding.localName === "count"),
    );
    expect(count).toMatchObject({
      declarations: [
        {
          scope: "component",
          modulePath: "app/main.tsx",
          componentName: "App",
          localName: "count",
        },
        {
          scope: "component",
          modulePath: "app/main.tsx",
          componentName: "App",
          localName: "setCount",
        },
      ],
    });
    const helper = roster.rows.find(
      (row) =>
        row.kind === "declaration" &&
        row.nfKind === "FuncDecl" &&
        source.slice(row.span.start, row.span.end).startsWith("function helper"),
    );
    expect(helper).toMatchObject({
      declarations: [{ scope: "component", componentName: "App", localName: "helper" }],
    });
    const nested = roster.rows.find(
      (row) =>
        row.kind === "declaration" &&
        row.nfKind === "VarDecl" &&
        source.slice(row.span.start, row.span.end) === "const nested = 1;",
    );
    expect(nested).toMatchObject({ declarations: [] });
    expect(
      roster.rows.some(
        (row) =>
          row.kind === "statement" &&
          row.nfKind === "ExprStmt" &&
          source.slice(row.span.start, row.span.end) === "outside();",
      ),
    ).toBe(true);
    expect(
      roster.rows.some(
        (row) =>
          row.kind === "statement" &&
          row.nfKind === "ExprStmt" &&
          source.slice(row.span.start, row.span.end) === "createEffect(() => outside());",
      ),
    ).toBe(true);

    const elementHeads = roster.rows.flatMap((row) =>
      row.kind === "element" ? [row.head.kind] : [],
    );
    expect(new Set(elementHeads)).toEqual(
      new Set(["intrinsic", "component", "control-flow", "fragment"]),
    );
    const fragments = roster.rows.filter(
      (row) => row.kind === "element" && row.head.kind === "fragment",
    );
    expect(fragments).toHaveLength(1);
    const fragment = fragments[0]!;
    if (fragment.kind !== "element") throw new Error("expected fragment element row");
    expect(source.slice(fragment.span.start, fragment.span.end)).toBe(
      "<><span>A</span><span>A</span></>",
    );
    const fragmentSourceParent = roster.rows.find(
      (row) =>
        row.ref.container.kind === fragment.sourceParent?.container.kind &&
        row.ref.siteId === fragment.sourceParent?.siteId &&
        JSON.stringify(row.ref.container) === JSON.stringify(fragment.sourceParent?.container),
    );
    expect(fragmentSourceParent).toMatchObject({ kind: "statement", nfKind: "Return" });
    expect(fragment.occurrencePath.at(-1)).toMatchObject({
      parentKind: "Return",
      role: "value",
      index: 0,
    });
    const equalSpans = roster.rows.filter(
      (row) =>
        row.kind === "element" &&
        row.head.kind === "intrinsic" &&
        row.head.tag === "span" &&
        source.slice(row.span.start, row.span.end) === "<span>A</span>",
    );
    expect(equalSpans).toHaveLength(2);
    expect(equalSpans[0]!.ref).not.toEqual(equalSpans[1]!.ref);
    expect(
      equalSpans.every(
        (row) => row.kind === "element" && row.syntacticParent?.siteId === fragment.ref.siteId,
      ),
    ).toBe(true);
    expect(roster.rows.every((row) => row.occurrencePath[0]?.parentKind === "Module")).toBe(true);
  });

  test("a module-scope element keeps its module-container site across unrelated edits", async () => {
    const main = (body: string) =>
      `const header = <h1 class="title">Hi</h1>;\nexport function App() {\n  return <main>${body}{header}</main>;\n}\n`;
    const other = (label: string) => `export function Other() {\n  return <p>${label}</p>;\n}\n`;
    const headerRow = async (mainSource: string, otherSource: string) => {
      const project = await deriveProject([
        { path: "app/main.tsx", source: mainSource },
        { path: "app/other.tsx", source: otherSource },
      ]);
      const row = deriveAuthoredSiteRoster(project, head()).rows.find(
        (candidate) =>
          candidate.kind === "element" &&
          candidate.head.kind === "intrinsic" &&
          candidate.head.tag === "h1",
      );
      if (row === undefined) throw new Error("expected the module-scope h1 row");
      const file = project.files.find((candidate) => candidate.path === "app/main.tsx")!;
      const header = file.module.nf.children.find((statement) => statement.kind === "VarDecl")!;
      return { ref: row.ref, occurrencePath: row.occurrencePath, nodeId: header.children[2]!.id };
    };

    const before = await headerRow(main(""), other("a"));
    expect(before.ref.container).toEqual({ kind: "module", modulePath: "app/main.tsx" });
    // An edit in the same module's component body, and one in another module.
    expect(await headerRow(main("<p>new</p>"), other("a"))).toEqual(before);
    expect(await headerRow(main(""), other("b"))).toEqual(before);
  });

  test("resolves a project import to its source declaration; an unimported tag refuses with its candidates", async () => {
    const child = {
      path: "app/child.tsx",
      source: "export function Child() { return <span />; }\n",
    };
    const main = {
      path: "app/main.tsx",
      source:
        'import { Child as Card } from "./child";\n' +
        "export function App() { return <Card />; }\n",
    };
    const explicit = await deriveProject([child, main]);
    const explicitRoster = deriveAuthoredSiteRoster(explicit, head());
    const reversed = await deriveProject([main, child]);
    expect(deriveAuthoredSiteRoster(reversed, head())).toEqual(explicitRoster);
    const card = explicitRoster.rows.find(
      (row) =>
        row.kind === "element" &&
        row.head.kind === "component" &&
        row.head.binding.localName === "Child" &&
        row.ref.container.kind === "declaration" &&
        row.ref.container.declaration.localName === "App",
    );
    expect(card).toMatchObject({
      head: {
        binding: { scope: "module", modulePath: "app/child.tsx", localName: "Child" },
      },
    });
    // The head binds the target declaration, so the project import statement is no roster row.
    expect(
      explicitRoster.rows.some((row) => row.kind === "declaration" && row.nfKind === "ImportDecl"),
    ).toBe(false);

    // No lookup resolves a project declaration by bare name: a tag no import binds is
    // a missing import, and the roster refuses it with every module that exports the name.
    const unimported = {
      path: "app/main.tsx",
      source: "export function App() { return <Child />; }\n",
    };
    const refusal = (files: Parameters<typeof deriveProject>[0]) =>
      deriveColdSemanticProject(files, {
        catalogRecords: NO_CATALOG_RECORDS_V1,
        observeParseVisit: () => {},
      }).then((project) => {
        try {
          deriveAuthoredSiteRoster(project, head());
        } catch (error) {
          return error;
        }
        return undefined;
      });
    expect(await refusal([child, unimported])).toMatchObject({
      code: "KST_UNRESOLVED_IMPORT",
      fault: "user",
      repair: {
        id: "fix-import",
        params: { name: "Child", candidates: ["./child#Child"], candidateFile: "app/main.tsx" },
      },
    });
    // A stale aliased import must be replaced, not supplemented with another local binding.
    const stale = { ...main, source: main.source.replace("./child", "./old-child") };
    const staleError = (await refusal([child, stale])) as { message: string };
    expect(staleError).toMatchObject({
      code: "KST_UNRESOLVED_IMPORT",
      fault: "user",
      repair: {
        id: "fix-import",
        params: {
          name: "Card",
          reason: "missing-module",
          specifier: "./old-child",
          candidates: ["./child#Child"],
          candidateFile: main.path,
          candidateStart: stale.source.indexOf("<Card"),
          candidateEnd: stale.source.indexOf("<Card") + "<Card />".length,
        },
      },
    });
    expect(staleError.message).toContain("replace or correct the existing import");
    expect(staleError.message).not.toContain("has no import");
    expect(await refusal([stale])).toMatchObject({
      code: "KST_UNRESOLVED_IMPORT",
      repair: { params: { reason: "missing-module", candidates: [] } },
    });
    const missingExport = {
      path: "app/old-child.tsx",
      source: "export function Other() { return <b />; }\n",
    };
    expect(await refusal([child, stale, missingExport])).toMatchObject({
      code: "KST_UNRESOLVED_IMPORT",
      repair: {
        params: {
          reason: "missing-export",
          targetFile: missingExport.path,
          candidates: ["./child#Child"],
        },
      },
    });
    const other = {
      path: "app/other/child.tsx",
      source: "export function Child() { return <b />; }\n",
    };
    expect(await refusal([child, other, unimported])).toMatchObject({
      code: "KST_UNRESOLVED_IMPORT",
      repair: {
        id: "fix-import",
        params: { candidates: ["./child#Child", "./other/child#Child"] },
      },
    });
    // The sorted repair keeps at most 40 candidates and counts the rest (diagnostics.md KST_UNRESOLVED_IMPORT).
    const exporters = Array.from({ length: 43 }, (_, index) => ({
      path: `app/c${String(index).padStart(2, "0")}/child.tsx`,
      source: child.source,
    }));
    const capped = (await refusal([...exporters, unimported])) as { message: string };
    expect(capped).toMatchObject({
      code: "KST_UNRESOLVED_IMPORT",
      repair: {
        id: "fix-import",
        params: {
          name: "Child",
          candidates: exporters
            .slice(0, 40)
            .map((file) => `./${file.path.slice("app/".length, -".tsx".length)}#Child`),
          omittedCandidates: 3,
        },
      },
    });
    expect(capped.message).toContain('"./c39/child" and 3 more');
    expect(capped.message).not.toContain("./c40/child");
    // A tag that nothing binds or exports is the author's unresolved reference, not a system fault.
    expect(
      await refusal([
        child,
        { path: "app/main.tsx", source: "export function App() { return <Nope />; }\n" },
      ]),
    ).toMatchObject({
      code: "KST_UNRESOLVED_IDENTIFIER",
      fault: "user",
      repair: {
        id: "declare-element-reference",
        params: { name: "Nope", candidateFile: "app/main.tsx" },
      },
    });

    await expect(
      deriveProject([
        child,
        {
          path: "app/main.tsx",
          source:
            'import * as UI from "./child";\n' + "export function App() { return <UI.Child />; }\n",
        },
      ]),
    ).rejects.toMatchObject({ code: "KST_IMPORT_EXPORT_FORM_UNSUPPORTED" });
  });

  test("binds explicit component-import target choice into project identity", async () => {
    const declarations = [
      { path: "app/alpha.tsx", source: "export function Alpha() { return <i />; }\n" },
      { path: "app/beta.tsx", source: "export function Beta() { return <b />; }\n" },
    ];
    const sourceFor = (target: "Alpha" | "Beta", path: "alpha" | "beta") => ({
      path: "app/main.tsx",
      source:
        `import { ${target} as Card } from "./${path}";\n` +
        "export function App() { return <Card />; }\n",
    });
    const alpha = await deriveProject([...declarations, sourceFor("Alpha", "alpha")]);
    const beta = await deriveProject([...declarations, sourceFor("Beta", "beta")]);

    expect(alpha.id).not.toBe(beta.id);
    const alphaRoster = deriveAuthoredSiteRoster(alpha, head());
    const betaRoster = deriveAuthoredSiteRoster(beta, head());
    const componentBinding = (rows: typeof alphaRoster.rows) =>
      rows.find(
        (row) =>
          row.kind === "element" &&
          row.head.kind === "component" &&
          row.ref.container.kind === "declaration" &&
          row.ref.container.declaration.localName === "App",
      );
    expect(componentBinding(alphaRoster.rows)).toMatchObject({
      head: { binding: { modulePath: "app/alpha.tsx", localName: "Alpha" } },
    });
    expect(componentBinding(betaRoster.rows)).toMatchObject({
      head: { binding: { modulePath: "app/beta.tsx", localName: "Beta" } },
    });
    expect(componentBinding(alphaRoster.rows)?.contentId).toBe(
      componentBinding(betaRoster.rows)?.contentId,
    );
  });

  test("resolves a named catalog tag through its complete ImportDecl row and refuses namespace tags", async () => {
    const options = {
      authorImportableMembership: new Map([["karst/catalog", new Set(["Stack", "format"])]]),
      solidCatalogMembership: {
        packageSpecifier: "karst/catalog",
        componentNames: ["Stack"],
      },
    };
    const project = await deriveProject(
      [
        {
          path: "app/main.tsx",
          source:
            'import { Stack, format } from "karst/catalog";\n' +
            "export function App() { return <Stack />; }\n",
        },
      ],
      { routing: undefined, ...options },
    );
    const roster = deriveAuthoredSiteRoster(project, head());
    const imported = roster.rows.find(
      (row) => row.kind === "declaration" && row.nfKind === "ImportDecl",
    );
    expect(imported).toMatchObject({
      declarations: [
        { scope: "module", modulePath: "app/main.tsx", localName: "Stack" },
        { scope: "module", modulePath: "app/main.tsx", localName: "format" },
      ],
    });
    const stack = roster.rows.find(
      (row) => row.kind === "element" && row.head.kind === "component",
    );
    expect(stack).toMatchObject({
      head: {
        binding: { scope: "module", modulePath: "app/main.tsx", localName: "Stack" },
      },
    });

    const shadowed = await deriveProject(
      [
        {
          path: "app/main.tsx",
          source:
            'import { Stack } from "karst/catalog";\n' +
            "export function App() {\n" +
            "  function Stack() { return <em />; }\n" +
            "  return <Stack />;\n" +
            "}\n",
        },
      ],
      { routing: undefined, ...options },
    );
    const shadowedRoster = deriveAuthoredSiteRoster(shadowed, head());
    const shadowedHead = shadowedRoster.rows.find(
      (row) =>
        row.kind === "element" &&
        row.head.kind === "component" &&
        row.ref.container.kind === "declaration" &&
        row.ref.container.declaration.localName === "App",
    );
    expect(shadowedHead).toMatchObject({
      head: {
        binding: {
          scope: "component",
          modulePath: "app/main.tsx",
          componentName: "App",
          localName: "Stack",
        },
      },
    });

    await expect(
      deriveProject(
        [
          {
            path: "app/main.tsx",
            source:
              'import * as UI from "karst/catalog";\n' +
              "export function App() { return <UI.Stack />; }\n",
          },
        ],
        { routing: undefined, ...options },
      ),
    ).rejects.toMatchObject({ code: "KST_IMPORT_EXPORT_FORM_UNSUPPORTED" });
  });

  test("binds installed package component heads to their retained ImportDecl row", async () => {
    const files = [
      {
        path: "app/main.tsx",
        source:
          'import { Show, For as Each, createSignal } from "solid-js";\n' +
          'import { Button as Press } from "@kobalte/core/button";\n' +
          'import { Badge } from "@kobalte/core/badge";\n' +
          "export function App() {\n" +
          "  const [ready] = createSignal(true);\n" +
          "  return <main><Show when={ready()}><Press>go</Press></Show><Each each={[1]}>{(n) => <i>{n}</i>}</Each><Badge>x</Badge></main>;\n" +
          "}\n",
      },
    ];
    const project = await deriveProject(files);
    const roster = deriveAuthoredSiteRoster(project, head());
    const imports = roster.rows.flatMap((row) =>
      row.kind === "declaration" && row.nfKind === "ImportDecl" ? row.declarations : [],
    );
    // Only an import statement a component head binds is a roster row; solid-js binds no head.
    expect(imports).toEqual([
      { scope: "module", modulePath: "app/main.tsx", localName: "Press" },
      { scope: "module", modulePath: "app/main.tsx", localName: "Badge" },
    ]);
    const heads = roster.rows.flatMap((row) =>
      row.kind === "element" && row.head.kind !== "intrinsic" ? [row.head] : [],
    );
    expect(heads).toEqual([
      { kind: "control-flow", binding: "Show" },
      {
        kind: "component",
        binding: { scope: "module", modulePath: "app/main.tsx", localName: "Press" },
      },
      { kind: "control-flow", binding: "For" },
      {
        kind: "component",
        binding: { scope: "module", modulePath: "app/main.tsx", localName: "Badge" },
      },
    ]);
    const again = await deriveProject(files);
    expect(deriveAuthoredSiteRoster(again, head()).rosterId).toBe(roster.rosterId);
  });

  test("selects an import statement as a row only when a component head binds it", async () => {
    const project = await deriveProject([
      { path: "app/setup.ts", source: "export const ready = true;\n" },
      { path: "app/util.ts", source: 'export const label = "x";\n' },
      {
        path: "app/main.tsx",
        source:
          'import "./setup";\n' +
          'import { label } from "./util";\n' +
          'import { Button } from "@kobalte/core/button";\n' +
          "export const title = label;\n" +
          "export function App() { return <Button>{title}</Button>; }\n",
      },
    ]);
    const roster = deriveAuthoredSiteRoster(project, head());
    const moduleRows = roster.rows.filter(
      (row) =>
        row.ref.container.kind === "module" && row.ref.container.modulePath === "app/main.tsx",
    );
    expect(
      moduleRows.map((row) => [
        row.ref.siteId,
        row.kind === "declaration" || row.kind === "statement" ? row.nfKind : row.kind,
      ]),
    ).toEqual([
      ["s0", "ImportDecl"],
      ["s1", "VarDecl"],
      ["s2", "ComponentDecl"],
    ]);
    expect(moduleRows[0]).toMatchObject({
      declarations: [{ scope: "module", modulePath: "app/main.tsx", localName: "Button" }],
    });
  });

  test("keeps @solidjs/web control flow out of the declaration rows", async () => {
    const project = await deriveProject([
      {
        path: "app/main.tsx",
        source:
          'import { Show, For } from "@solidjs/web";\n' +
          'import { createSignal } from "solid-js";\n' +
          "export function App() {\n" +
          "  const [ready] = createSignal(true);\n" +
          "  return <main><Show when={ready()}><p>a</p></Show><For each={[1]}>{(n) => <i>{n}</i>}</For></main>;\n" +
          "}\n",
      },
    ]);
    const roster = deriveAuthoredSiteRoster(project, head());
    // Control-flow heads bind no import, so neither import statement is a roster row.
    expect(
      roster.rows.some((row) => row.kind === "declaration" && row.nfKind === "ImportDecl"),
    ).toBe(false);
    expect(
      roster.rows.flatMap((row) =>
        row.kind === "element" && row.head.kind !== "intrinsic" ? [row.head] : [],
      ),
    ).toEqual([
      { kind: "control-flow", binding: "Show" },
      { kind: "control-flow", binding: "For" },
    ]);
  });

  test("refuses hydration-island heads with a coded authoring diagnostic", async () => {
    for (const [specifier, name] of [
      ["solid-js", "NoHydration"],
      ["@solidjs/web", "Hydration"],
      ["@solidjs/web", "HydrationScript"],
    ] as const) {
      await expect(
        deriveProject([
          {
            path: "app/main.tsx",
            source:
              `import { ${name} as Island } from "${specifier}";\n` +
              "export function App() { return <main><Island /></main>; }\n",
          },
        ]),
      ).rejects.toMatchObject({
        code: "KST_UNSUPPORTED_SOURCE_FORM",
        fault: "user",
        repair: {
          params: { candidateFile: "app/main.tsx", candidateLine: 2, candidateColumn: 39 },
        },
      });
    }
  });

  test("binds installed component member tags to their import and member path", async () => {
    const project = await deriveProject([
      {
        path: "app/main.tsx",
        source:
          'import { Tabs } from "@kobalte/core/tabs";\n' +
          "export function App() { return <Tabs><Tabs.List>x</Tabs.List></Tabs>; }\n",
      },
    ]);
    const roster = deriveAuthoredSiteRoster(project, head());
    expect(roster.rows.flatMap((row) => (row.kind === "element" ? [row.head] : []))).toEqual([
      {
        kind: "component",
        binding: { scope: "module", modulePath: "app/main.tsx", localName: "Tabs" },
      },
      {
        kind: "component",
        binding: { scope: "module", modulePath: "app/main.tsx", localName: "Tabs" },
        members: ["List"],
      },
    ]);
  });

  test("binds the exact accepted head and refuses copied derived carriers without provenance", async () => {
    const project = await deriveProject([
      {
        path: "app/main.tsx",
        source: "export function App() { return <main />; }\n",
      },
    ]);
    const first = deriveAuthoredSiteRoster(project, head(0));
    const second = deriveAuthoredSiteRoster(project, head(1));
    expect(first.rosterId).not.toBe(second.rosterId);
    expect(first.rows).toEqual(second.rows);

    const copied = {
      ...project,
      files: project.files.map((file) => ({ ...file })),
    };
    try {
      deriveAuthoredSiteRoster(copied, head());
      throw new Error("expected copied carrier refusal");
    } catch (error) {
      expect(error).toMatchObject({
        code: "KST_INTERNAL_FAULT",
        fault: "system",
        repair: { id: "report-system-fault" },
      });
      expect(String(error)).toMatch(/no normalized-source provenance/);
    }

    const mutable = project.files[0]!.module as unknown as {
      source: string;
      componentNodes: Map<string, unknown>;
    };
    const originalSource = mutable.source;
    mutable.source = `${originalSource}// detached source\n`;
    expect(() => deriveAuthoredSiteRoster(project, head())).toThrow(/source mismatch/);
    mutable.source = originalSource;

    const beforeClearingDerivedLookup = deriveAuthoredSiteRoster(project, head());
    mutable.componentNodes.clear();
    expect(deriveAuthoredSiteRoster(project, head())).toEqual(beforeClearingDerivedLookup);
  });

  test("accepts exact retained NF clones but rejects copied ids with structural mutation", async () => {
    const project = await deriveProject([
      {
        path: "app/main.tsx",
        source:
          'export function App() { return <main><span id="child" /></main>; }\n' +
          "export const stable = 1;\n",
      },
    ]);
    const sourceFile = project.files[0]!;
    const normalized = normalizedSourceFileForDerivedV1(sourceFile);
    const exactFile = {
      ...sourceFile,
      module: { ...sourceFile.module, nf: structuredClone(sourceFile.module.nf) },
    };
    bindNormalizedSourceFileForDerivedV1(normalized, exactFile);
    expect(deriveAuthoredSiteRoster({ files: [exactFile] }, head())).toEqual(
      deriveAuthoredSiteRoster(project, head()),
    );

    const mismatchedSourceFile = {
      ...exactFile,
      module: { ...exactFile.module, source: `${exactFile.module.source}// mutation\n` },
    };
    expect(() => bindNormalizedSourceFileForDerivedV1(normalized, mismatchedSourceFile)).toThrow(
      /source mismatch/,
    );

    const forgedNf = structuredClone(sourceFile.module.nf);
    const visit = (node: typeof forgedNf): boolean => {
      if (node.kind === "Element" && node.atoms[0] === "span") {
        (node.atoms as string[])[0] = "aside";
        return true;
      }
      return node.children.some((child) => visit(child as typeof forgedNf));
    };
    expect(visit(forgedNf)).toBe(true);
    const forgedFile = {
      ...sourceFile,
      module: { ...sourceFile.module, nf: forgedNf },
    };
    expect(() => bindNormalizedSourceFileForDerivedV1(normalized, forgedFile)).toThrow(
      /retained NF identity|NF structure mismatch/,
    );

    const reorderedNf = structuredClone(sourceFile.module.nf);
    (reorderedNf.children as unknown[]).reverse();
    const reorderedFile = {
      ...sourceFile,
      module: { ...sourceFile.module, nf: reorderedNf },
    };
    expect(() => bindNormalizedSourceFileForDerivedV1(normalized, reorderedFile)).toThrow(
      /retained NF identity|NF structure mismatch/,
    );
  });

  test("records a head read from a parameter or nested declaration as a lexical head", async () => {
    const heads = async (source: string) => {
      const project = await deriveProject([{ path: "app/main.tsx", source }]);
      const roster = deriveAuthoredSiteRoster(project, head());
      // Round-trip: the lexical head is part of the canonical roster carrier.
      expect(decodeAuthoredSiteRoster(encodeAuthoredSiteRoster(roster))).toEqual(roster);
      // Roster rows are in canonical ref order; read them in source order.
      return [...roster.rows]
        .sort((left, right) => left.span.start - right.span.start)
        .flatMap((row) =>
          row.kind === "element"
            ? [[source.slice(row.span.start, row.span.end).split(/[\s>]/u)[0], row.head] as const]
            : [],
        );
    };
    const Dot = { scope: "module", modulePath: "app/main.tsx", localName: "Dot" };
    const dot = "function Dot() { return <span>.</span>; }\n";

    // A `const` in a callback's block body (backlog #1091).
    expect(
      await heads(
        'import { For } from "solid-js";\n' +
          dot +
          "export default function App() {\n" +
          "  const items = [{ icon: Dot }];\n" +
          "  return (\n    <For each={items}>\n" +
          "      {(item) => {\n        const Icon = item.icon;\n        return <Icon />;\n      }}\n" +
          "    </For>\n  );\n}\n",
      ),
    ).toEqual([
      ["<span", { kind: "intrinsic", tag: "span" }],
      ["<For", { kind: "control-flow", binding: "For" }],
      ["<Icon", { kind: "lexical", name: "Icon" }],
    ]);

    // A member of a callback parameter and of the component's own props parameter.
    expect(
      await heads(
        'import { For } from "solid-js";\n' +
          dot +
          "export default function App(props: { icon: typeof Dot }) {\n" +
          "  const items = [{ icon: Dot }];\n" +
          "  return <main><props.icon /><For each={items}>{(item) => <item.icon />}</For></main>;\n}\n",
      ),
    ).toEqual([
      ["<span", { kind: "intrinsic", tag: "span" }],
      ["<main", { kind: "intrinsic", tag: "main" }],
      ["<props.icon", { kind: "lexical", name: "props", members: ["icon"] }],
      ["<For", { kind: "control-flow", binding: "For" }],
      ["<item.icon", { kind: "lexical", name: "item", members: ["icon"] }],
    ]);

    // The same alias directly in the component body is a declaration and keeps its component head.
    expect(
      await heads(
        dot +
          "export default function App(props: { icon: typeof Dot }) {\n" +
          "  const Icon = props.icon;\n  return <Icon />;\n}\n",
      ),
    ).toEqual([
      ["<span", { kind: "intrinsic", tag: "span" }],
      [
        "<Icon",
        {
          kind: "component",
          binding: {
            scope: "component",
            modulePath: "app/main.tsx",
            componentName: "App",
            localName: "Icon",
          },
        },
      ],
    ]);

    // A nested binding shadows a module declaration of its name.
    expect(
      await heads(
        'import { Show } from "solid-js";\n' +
          dot +
          "export default function App() {\n" +
          "  const row = (Dot: () => unknown) => <i><Dot /></i>;\n" +
          "  return <Show when={true}><Dot />{row(Dot)}</Show>;\n}\n",
      ),
    ).toEqual([
      ["<span", { kind: "intrinsic", tag: "span" }],
      ["<i", { kind: "intrinsic", tag: "i" }],
      ["<Dot", { kind: "lexical", name: "Dot" }],
      ["<Show", { kind: "control-flow", binding: "Show" }],
      ["<Dot", { kind: "component", binding: Dot }],
    ]);

    // A block-scoped declaration shadows the component-body declaration of its name inside the
    // block only. A block-scoped `const` and a loop binding are lexical the same way.
    expect(
      await heads(
        dot +
          "export function App(props: { on: boolean }) {\n" +
          "  function Stack() { return <em />; }\n" +
          "  if (props.on) {\n    function Stack() { return <strong />; }\n    return <Stack />;\n  }\n" +
          "  if (!props.on) {\n    const Icon = Dot;\n    return <Icon />;\n  }\n" +
          "  const out: unknown[] = [];\n  for (const Each of [Dot]) out.push(<Each />);\n" +
          "  return <Stack />;\n}\n",
      ),
    ).toEqual([
      ["<span", { kind: "intrinsic", tag: "span" }],
      ["<em", { kind: "intrinsic", tag: "em" }],
      ["<strong", { kind: "intrinsic", tag: "strong" }],
      ["<Stack", { kind: "lexical", name: "Stack" }],
      ["<Icon", { kind: "lexical", name: "Icon" }],
      ["<Each", { kind: "lexical", name: "Each" }],
      [
        "<Stack",
        {
          kind: "component",
          binding: {
            scope: "component",
            modulePath: "app/main.tsx",
            componentName: "App",
            localName: "Stack",
          },
        },
      ],
    ]);
  });

  test("records source spans as UTF-16 code-unit offsets", async () => {
    const source =
      'const marker = "😀";\n' + "export function App() { return <main>café</main>; }\n";
    const project = await deriveProject([{ path: "app/main.tsx", source }]);
    const roster = deriveAuthoredSiteRoster(project, head());
    const element = roster.rows.find((row) => row.kind === "element");
    if (element?.kind !== "element") throw new Error("expected element row");

    expect(element.span.start).toBe(source.indexOf("<main>"));
    expect(source.slice(element.span.start, element.span.end)).toBe("<main>café</main>");
  });
});
