import { describe, expect, it } from "vitest";

import { hashCanonicalId } from "@karst/crypto";
import { printProject } from "@karst/nf-transform";
import {
  deriveRetainedCallableFacts,
  INTERPRETER_ORIGIN_NF_READER,
  NO_CATALOG_RECORDS_V1,
} from "@karst/nf-core";
import {
  bindInterpreterUnitSourceOriginsV1,
  buildCanonicalProjectSource,
  composeInterpreterSourceOriginsFromUnitsV1,
  deriveInterpreterStateCorrespondenceFromRecordsV1,
  nfRecordIdOf,
  type AuthoredSiteRosterRow,
  type DeclarationCorrespondence,
  type InterpreterSourceOriginsV1,
} from "@karst/atlas";

import {
  deriveColdSemanticProject,
  normalizedSourceFileForDerivedV1,
} from "../src/project-derive.js";
import { deriveAuthenticatedAuthoredSiteRoster } from "../src/authored-site-occurrences.js";
import { acceptedSourceAuthorImportableMembership } from "../src/accepted-source-membership.js";
import {
  MANAGED_OPTIMISTIC_APP,
  MANAGED_OPTIMISTIC_OPERATIONS,
  MANAGED_OPTIMISTIC_SCHEMA,
} from "../../cli/test/fixtures/managed-optimistic-product.js";
import {
  deriveStructuredAuthoredSiteLineageEvidenceV1,
  declarationCorrespondenceEvidenceV1,
  declarationInventoryEvidenceV1,
  prepareDirectAuthoredSiteCorrespondenceV2,
  prepareStructuredAuthoredSiteCorrespondenceV2,
} from "../src/project-revision-preparer.js";

const declaration = (modulePath = "app/main.tsx") =>
  Object.freeze({
    scope: "module" as const,
    modulePath,
    localName: "App",
  });

const head = (seq: number, projectId: string) =>
  Object.freeze({
    sessionId: "session",
    walEpoch: "wal",
    seq,
    projectId: hashCanonicalId("npr2_b3:", new TextEncoder().encode(projectId)),
  });

async function project(source: string) {
  return deriveColdSemanticProject([{ path: "app/main.tsx", source }], {
    catalogRecords: NO_CATALOG_RECORDS_V1,
  });
}

describe("authored-site preparation", () => {
  it("derives the two-update managed action roster from the installed authored source", async () => {
    const sources = [
      { path: "src/App.tsx", source: MANAGED_OPTIMISTIC_APP },
      { path: "src/operations.tsx", source: MANAGED_OPTIMISTIC_OPERATIONS },
      { path: "src/schema.tsx", source: MANAGED_OPTIMISTIC_SCHEMA },
    ];
    const derived = await deriveColdSemanticProject(sources, {
      catalogRecords: NO_CATALOG_RECORDS_V1,
    });
    const action = derived.files
      .find((file) => file.path === "src/App.tsx")
      ?.module.nf.children.find(
        (node) => node.kind === "RouterServerActionDecl" && node.atoms[0] === "create",
      );
    expect(action?.children.map((child) => child.kind)).toEqual(["Call", "ObjectLit", "Missing"]);
    const roster = deriveAuthenticatedAuthoredSiteRoster(derived, head(0, derived.id));
    expect(
      roster.rows.some(
        (row) =>
          row.kind === "declaration" &&
          row.nfKind === "RouterServerActionDecl" &&
          row.declarations.some((decl) => decl.localName === "create"),
      ),
    ).toBe(true);
    const printed = printProject({
      files: derived.files.map(normalizedSourceFileForDerivedV1),
      autofixCount: derived.autofixCount,
      rewrites: derived.rewrites,
      classDegrades: [],
    });
    const reparsed = await deriveColdSemanticProject(
      printed.map((file) => ({
        path: file.path,
        source: file.text,
      })),
      { catalogRecords: NO_CATALOG_RECORDS_V1 },
    );
    expect(reparsed.files.map((file) => file.module.nf.id)).toEqual(
      derived.files.map((file) => file.module.nf.id),
    );
    expect(
      deriveRetainedCallableFacts({
        files: derived.files.map((file) => ({
          path: file.path,
          module: file.module.nf,
          imports: file.imports,
        })),
      }).status,
    ).toBe("admitted");
  });

  it("resolves an imported Solid control to its canonical head identity", async () => {
    const derived = await project(
      'import { Errored } from "solid-js";\n' +
        "export function App() { return <Errored fallback={<p>failed</p>}><main /></Errored>; }",
    );
    const roster = deriveAuthenticatedAuthoredSiteRoster(derived, head(0, derived.id));

    expect(
      roster.rows.find(
        (row) =>
          row.kind === "element" &&
          row.head.kind === "control-flow" &&
          row.head.binding === "Errored",
      ),
    ).toMatchObject({
      kind: "element",
      head: { kind: "control-flow", binding: "Errored" },
    });
  });

  it("gives an interface one declaration row and no rows for its members or heritage", async () => {
    const derived = await project(
      "interface Base<T> { value: T }\n" +
        "export interface Props extends Base<string> {\n  // label comment\n  label: string;\n  count?: number;\n}\n" +
        "export function App(props: Props) { return <p>{props.label}</p>; }",
    );
    const roster = deriveAuthenticatedAuthoredSiteRoster(derived, head(0, derived.id));
    const interfaces = roster.rows.filter(
      (row) => row.kind === "declaration" && row.nfKind === "InterfaceDecl",
    );
    expect(
      interfaces.map((row) =>
        row.kind === "declaration" ? row.declarations.map((decl) => decl.localName) : [],
      ),
    ).toEqual([["Base"], ["Props"]]);
    expect(
      roster.rows.filter((row) =>
        row.occurrencePath.some((step) => step.parentKind === "InterfaceDecl"),
      ),
    ).toEqual([]);
  });

  it("gives merged interfaces one declaration ref, on the first declaration", async () => {
    const derived = await project(
      "interface Card { title: string }\n" +
        "export function App(props: Card) { return <p>{props.title}{props.size}</p>; }\n" +
        "interface Card { size: number }\n",
    );
    const roster = deriveAuthenticatedAuthoredSiteRoster(derived, head(0, derived.id));
    expect(
      roster.rows
        .filter((row) => row.kind === "declaration" && row.nfKind === "InterfaceDecl")
        .map((row) =>
          row.kind === "declaration" ? row.declarations.map((decl) => decl.localName) : [],
        ),
    ).toEqual([["Card"], []]);
    expect(
      declarationInventoryEvidenceV1(derived)
        .filter((row) => row.localName === "Card")
        .map((row) => row.declarationKind),
    ).toHaveLength(1);
  });

  it.each([
    [
      "value first",
      'export const Status = { open: "open" } as const;\nexport type Status = (typeof Status)[keyof typeof Status];\n',
      "Status",
      "VarDecl",
    ],
    [
      "type first",
      'export type Status = (typeof Status)[keyof typeof Status];\nexport const Status = { open: "open" } as const;\n',
      "Status",
      "VarDecl",
    ],
    [
      "type-only import",
      'import type { JSX } from "solid-js";\nfunction JSX() { return <main />; }\nexport function App() { return <JSX />; }\n',
      "JSX",
      "ComponentDecl",
    ],
    [
      "type-only import binding",
      'import { type Component, createSignal } from "solid-js";\nexport const Component = createSignal(1)[0];\n',
      "Component",
      "VarDecl",
    ],
  ])(
    "roots a name bound as a value and a type at the value (%s)",
    async (_, source, name, kind) => {
      // #1199: the type row shared the value's declaration ref, and derivation threw KST_MALFORMED_WIRE_INPUT; a
      // type-only import binding did the same ("declaration root app/main.tsx#JSX is duplicated").
      const derived = await project(source);
      const roster = deriveAuthenticatedAuthoredSiteRoster(derived, head(0, derived.id));
      const owners = roster.rows.flatMap((row) =>
        row.kind === "declaration" && row.declarations.some((decl) => decl.localName === name)
          ? [row.nfKind]
          : [],
      );
      expect(owners).toEqual([kind]);
      for (const row of roster.rows) {
        if (row.kind === "element" && row.head.kind === "component")
          expect(row.head.binding).toEqual({
            scope: "module",
            modulePath: "app/main.tsx",
            localName: name,
          });
      }
      if (name === "Status")
        expect(
          roster.rows.find((row) => row.kind === "declaration" && row.nfKind === "TypeAliasDecl"),
        ).toMatchObject({ declarations: [] });
    },
  );

  // A component-body type whose name the component binds as a value binds no ref, as at module
  // scope; a lone one binds a component-scope ref. A `declare global` block is a statement row and
  // its declarations bind no ref.
  it("roots a component-body type at its same-named value, and binds no ref in declare global", async () => {
    const derived = await project(
      "declare global {\n  interface Window { karstFlag: number }\n}\n" +
        "export function App() {\n  type Status = number;\n  const Status = 1;\n  type Label = string;\n" +
        '  const label: Label = "x";\n  return <p>{label}{Status}</p>;\n}\n',
    );
    const roster = deriveAuthenticatedAuthoredSiteRoster(derived, head(0, derived.id));
    const declared = roster.rows.flatMap((row) =>
      row.kind === "declaration"
        ? [[row.nfKind, row.declarations.map((decl) => `${decl.scope}:${decl.localName}`)]]
        : [],
    );
    expect(declared).toEqual([
      ["InterfaceDecl", []],
      ["ComponentDecl", ["module:App"]],
      ["TypeAliasDecl", []],
      ["VarDecl", ["component:Status"]],
      ["TypeAliasDecl", ["component:Label"]],
      ["VarDecl", ["component:label"]],
    ]);
    expect(
      roster.rows.filter((row) => row.kind === "statement").map((row) => row.nfKind),
    ).toContain("GlobalAugmentation");
  });

  it.each([
    ['import { Dialog } from "@kobalte/core/dialog";', "Dialog.Trigger", "Dialog", ["Trigger"]],
    ['import * as K from "@kobalte/core/button";', "K.Button", "K", ["Button"]],
    ['import * as K from "@kobalte/core/button";', "K . Button", "K", ["Button"]],
    [
      'import { Button, type ButtonRootProps } from "@kobalte/core/button";',
      "Button",
      "Button",
      undefined,
    ],
  ] as const)(
    "retains installed heads through print and roster: %s",
    async (imports, tag, local, members) => {
      const derived = await project(
        `${imports} export function App() { return <${tag}>open</${tag}>; }`,
      );
      const roster = deriveAuthenticatedAuthoredSiteRoster(derived, head(0, derived.id));
      const element = roster.rows.find((row) => row.kind === "element");
      expect(element).toMatchObject({
        head: {
          kind: "component",
          binding: {
            scope: "module",
            modulePath: "app/main.tsx",
            localName: local,
          },
          ...(members === undefined ? {} : { members }),
        },
      });
      const printed = printProject({
        files: derived.files.map(normalizedSourceFileForDerivedV1),
        autofixCount: derived.autofixCount,
        rewrites: derived.rewrites,
        classDegrades: [],
      });
      const reparsed = await deriveColdSemanticProject(
        printed.map((file) => ({ path: file.path, source: file.text })),
        { catalogRecords: NO_CATALOG_RECORDS_V1 },
      );
      expect(reparsed.files.map((file) => file.module.nf.id)).toEqual(
        derived.files.map((file) => file.module.nf.id),
      );
      expect(
        deriveAuthenticatedAuthoredSiteRoster(reparsed, head(0, derived.id))
          .rows.filter((row) => row.kind === "element")
          .map((row) => row.head),
      ).toEqual([element?.kind === "element" ? element.head : undefined]);
    },
  );

  it("does not preserve a component site when only its member path changes", async () => {
    const sources = (member: string) =>
      project(
        'import { Dialog } from "@kobalte/core/dialog"; ' +
          `export function App() { return <Dialog.${member} />; }`,
      );
    const before = await sources("Trigger");
    const after = await sources("Close");
    const result = await prepareDirectAuthoredSiteCorrespondenceV2({
      carriedModulePaths: [],
      previous: before,
      next: after,
      previousHead: head(0, before.id),
      nextHead: head(1, after.id),
      declarations: ["App", "Dialog"].map((localName) => ({
        previous: { ...declaration(), localName },
        next: { ...declaration(), localName },
        identity: localName === "App" ? "break" : "equal",
        evidence: "name-contract",
      })),
    });
    const element = result.previousRoster.rows.find((row) => row.kind === "element")!;
    expect(
      result.correspondence.authoredSites.find(
        (row) => "previous" in row && JSON.stringify(row.previous) === JSON.stringify(element.ref),
      )?.kind,
    ).toBe("break");
  });

  it("projects ingress facts to origin-neutral V2 without candidate or patch identity", async () => {
    const before = await project('export const App = <main><span id="a" /></main>;');
    const after = await project('export const App = <main><span id="a" /><b id="b" /></main>;');
    const declarations = Object.freeze([
      Object.freeze({
        previous: declaration(),
        next: declaration(),
        identity: "equal" as const,
        evidence: "name-contract" as const,
      }),
    ]);
    const neutral = {
      previous: before,
      next: after,
      previousHead: head(0, before.id),
      nextHead: head(1, after.id),
      declarations,
      declarationCandidates: Object.freeze([]),
      retainedEvidence: Object.freeze([]),
      carriedModulePaths: [],
    };

    const native = await prepareDirectAuthoredSiteCorrespondenceV2(neutral);

    expect(native.diagnostics).toEqual([]);
    expect(native.correspondence).not.toHaveProperty("candidateKey");
    expect(native.correspondence).not.toHaveProperty("patchId");
  });

  it("accepts indistinguishable JSX insertion with complete remove/add and bounded ambiguity", async () => {
    const before = await project('export const App = <main><span id="a" /><span id="b" /></main>;');
    const after = await project(
      'export const App = <main><span id="x" /><span id="y" /><span id="z" /></main>;',
    );
    const result = await prepareDirectAuthoredSiteCorrespondenceV2({
      carriedModulePaths: [],
      previous: before,
      next: after,
      previousHead: head(0, before.id),
      nextHead: head(1, after.id),
      declarations: [
        Object.freeze({
          previous: declaration(),
          next: declaration(),
          identity: "equal",
          evidence: "name-contract",
        }),
      ],
    });

    expect(result.ambiguity.groupCount).toBeGreaterThan(0);
    expect(
      result.ambiguity.groups.some(
        (group) =>
          group.rowKind === "element" && group.previousCount === 2 && group.nextCount === 3,
      ),
    ).toBe(true);
    expect(result.diagnostics).toEqual([
      {
        code: "KST_AUTHORED_SITE_MATCH_AMBIGUOUS",
        fault: "user",
        report: result.ambiguity,
      },
    ]);
    const rows = result.correspondence.authoredSites;
    expect(rows.filter((row) => row.kind === "remove")).toHaveLength(2);
    expect(rows.filter((row) => row.kind === "add")).toHaveLength(3);
  });

  it("matches descendants of a declaration that breaks by the name contract", async () => {
    const before = await project('export const App = <main><span id="a" /></main>;');
    const after = await project('export const App = <main><span id="a" /><b id="b" /></main>;');
    const result = await prepareDirectAuthoredSiteCorrespondenceV2({
      carriedModulePaths: [],
      previous: before,
      next: after,
      previousHead: head(0, before.id),
      nextHead: head(1, after.id),
      declarations: [
        Object.freeze({
          previous: declaration(),
          next: declaration(),
          identity: "break",
          evidence: "name-contract",
        }),
      ],
    });
    const tags = (kind: "preserve" | "add") =>
      result.correspondence.authoredSites
        .flatMap((row) => {
          if (row.kind !== kind) return [];
          const found = result.nextRoster.rows.find(
            (candidate) => JSON.stringify(candidate.ref) === JSON.stringify(row.next),
          );
          return found?.kind === "element" && found.head.kind === "intrinsic"
            ? [found.head.tag]
            : [];
        })
        .sort();

    // The declaration row itself stays `break`; its sites pair under the existing rungs.
    expect(result.correspondence.authoredSites).toContainEqual(
      expect.objectContaining({
        kind: "break",
        evidence: expect.objectContaining({ kind: "declaration" }),
      }),
    );
    expect(tags("preserve")).toEqual(["main", "span"]);
    expect(tags("add")).toEqual(["b"]);
    expect(result.correspondence.authoredSites.some((row) => row.kind === "remove")).toBe(false);
  });

  it("hides descendants behind an explicit declaration break", async () => {
    const before = await project('export const App = <main><span id="a" /></main>;');
    const after = await project('export const App = <main><span id="a" /><b id="b" /></main>;');
    const result = await prepareDirectAuthoredSiteCorrespondenceV2({
      carriedModulePaths: [],
      previous: before,
      next: after,
      previousHead: head(0, before.id),
      nextHead: head(1, after.id),
      declarations: [
        Object.freeze({
          previous: declaration(),
          next: declaration(),
          identity: "break",
          evidence: "explicit-break",
        }),
      ],
    });

    expect(
      result.correspondence.authoredSites.some(
        (row) => row.kind === "preserve" && row.previous.container.kind === "declaration",
      ),
    ).toBe(false);
    expect(result.correspondence.authoredSites.some((row) => row.kind === "remove")).toBe(true);
    expect(result.correspondence.authoredSites.some((row) => row.kind === "add")).toBe(true);
  });

  it("does not pair JSX through a block-scoped const paired by content", async () => {
    // `App` is unchanged but its module is not (`N` changed), so `App` pairs `equal` without being
    // carried. The `const view = <i />` row pairs by content, but a content pair is no chain
    // link: the `<i>` it holds is removed and added, not preserved.
    const source = (value: number) =>
      `export const N = ${value};\nexport function App(p: { a?: boolean }) { if (p.a) { const view = <i />; return <b>{view}</b>; } return <p />; }`;
    const before = await project(source(1));
    const after = await project(source(2));
    const result = await prepareDirectAuthoredSiteCorrespondenceV2({
      carriedModulePaths: [],
      previous: before,
      next: after,
      previousHead: head(0, before.id),
      nextHead: head(1, after.id),
      declarations: [
        Object.freeze({
          previous: declaration(),
          next: declaration(),
          identity: "equal",
          evidence: "name-contract",
        }),
        Object.freeze({
          previous: { ...declaration(), localName: "N" },
          next: { ...declaration(), localName: "N" },
          identity: "break",
          evidence: "name-contract",
        }),
      ],
    });
    const unnamed = result.previousRoster.rows.find(
      (row) => row.kind === "declaration" && row.declarations.length === 0,
    )!;
    expect(
      result.correspondence.authoredSites.find(
        (row) => "previous" in row && JSON.stringify(row.previous) === JSON.stringify(unnamed.ref),
      ),
    ).toMatchObject({ kind: "preserve", evidence: { kind: "structural" } });
    const tag = (row: (typeof result.previousRoster.rows)[number]) =>
      row.kind === "element" && row.head.kind === "intrinsic" ? row.head.tag : undefined;
    const inner = result.previousRoster.rows.find((row) => tag(row) === "i")!;
    expect(
      result.correspondence.authoredSites.find(
        (row) => "previous" in row && JSON.stringify(row.previous) === JSON.stringify(inner.ref),
      )?.kind,
    ).toBe("remove");
  });

  it("does not invent correspondence for changed source-only statements", async () => {
    const before = await project(
      'export function App() { console.log("before"); return <main />; }',
    );
    const after = await project('export function App() { console.log("after"); return <main />; }');
    const result = await prepareDirectAuthoredSiteCorrespondenceV2({
      carriedModulePaths: [],
      previous: before,
      next: after,
      previousHead: head(0, before.id),
      nextHead: head(1, after.id),
      declarations: [
        Object.freeze({
          previous: declaration(),
          next: declaration(),
          identity: "equal",
          evidence: "name-contract",
        }),
      ],
    });
    const previousStatement = result.previousRoster.rows.find(
      (row) => row.kind === "statement" && row.nfKind === "ExprStmt",
    );
    const nextStatement = result.nextRoster.rows.find(
      (row) => row.kind === "statement" && row.nfKind === "ExprStmt",
    );

    expect(previousStatement).toBeDefined();
    expect(nextStatement).toBeDefined();
    expect(result.correspondence.authoredSites).toContainEqual({
      kind: "remove",
      previous: previousStatement!.ref,
    });
    expect(result.correspondence.authoredSites).toContainEqual({
      kind: "add",
      next: nextStatement!.ref,
    });
  });

  describe("component-scoped declaration correspondence", () => {
    const editor = (binder: string, setter: string, label: string) =>
      `import { createSignal } from "solid-js";

export function Editor(props: {}) {
  const [${binder}, ${setter}] = createSignal("");
  return <input value={${binder}()} placeholder="${label}" onInput={(e) => ${setter}(e.target.value)} />;
}
`;
    const componentRef = (localName: string) =>
      Object.freeze({
        scope: "component" as const,
        modulePath: "app/main.tsx",
        componentName: "Editor",
        localName,
      });
    const editorDeclaration = Object.freeze({
      scope: "module" as const,
      modulePath: "app/main.tsx",
      localName: "Editor",
    });
    const editorBreak = Object.freeze({
      previous: editorDeclaration,
      next: editorDeclaration,
      identity: "break" as const,
      evidence: "name-contract" as const,
    });
    const equalPair = (localName: string) =>
      Object.freeze({
        previous: componentRef(localName),
        next: componentRef(localName),
        identity: "equal" as const,
        evidence: "exact-content" as const,
      });
    const componentRow = (roster: { readonly rows: readonly AuthoredSiteRosterRow[] }) =>
      roster.rows.find(
        (row) =>
          row.kind === "declaration" &&
          row.declarations.some((value) => value.scope === "component"),
      )!;

    async function prepare(
      previousSource: string,
      nextSource: string,
      declarations: readonly DeclarationCorrespondence[],
    ) {
      const previous = await project(previousSource);
      const next = await project(nextSource);
      return prepareDirectAuthoredSiteCorrespondenceV2({
        carriedModulePaths: [],
        previous,
        next,
        previousHead: head(0, previous.id),
        nextHead: head(1, next.id),
        declarations,
      });
    }

    it("pairs a component-body declaration by component and binder name", async () => {
      // `Editor` is edited, so its own identity breaks by the name contract.
      // The `const` inside is byte-identical and pairs on exact content, and
      // BOTH of its bindings are paired: the certifier refuses a source row
      // that is only partially paired.
      const prepared = await prepare(
        editor("label", "setLabel", "a"),
        editor("label", "setLabel", "b"),
        [editorBreak, equalPair("label"), equalPair("setLabel")],
      );
      const previousRow = componentRow(prepared.previousRoster);
      const nextRow = componentRow(prepared.nextRoster);
      // The chain above it broke by the name contract, which stays continuous,
      // so the unchanged row preserves, with both bindings named.
      expect(prepared.correspondence.authoredSites).toContainEqual({
        kind: "preserve",
        previous: previousRow.ref,
        next: nextRow.ref,
        evidence: {
          kind: "declaration",
          pairs: [
            { previous: componentRef("label"), next: componentRef("label") },
            { previous: componentRef("setLabel"), next: componentRef("setLabel") },
          ],
        },
      });
    });

    it("gives a renamed component-body binder a remove and an add", async () => {
      // Component-scoped declarations are never matched structurally, so a
      // rename is not a relocation: it is a remove plus an add, and the signal
      // under it resets.
      const prepared = await prepare(
        editor("label", "setLabel", "a"),
        editor("value", "setValue", "a"),
        [editorBreak],
      );
      const previousRow = componentRow(prepared.previousRoster);
      const nextRow = componentRow(prepared.nextRoster);
      expect(prepared.correspondence.declarations).toEqual([editorBreak]);
      expect(prepared.declarationCandidates).toEqual([]);
      expect(prepared.correspondence.authoredSites).toContainEqual({
        kind: "remove",
        previous: previousRow.ref,
      });
      expect(prepared.correspondence.authoredSites).toContainEqual({
        kind: "add",
        next: nextRow.ref,
      });
    });

    it("pairs neither binding when only one of a multi-binding row keeps its name", async () => {
      // `setLabel` becomes `setLabelValue`. Pairing `label` alone would make the
      // certifier refuse the whole transition, so the statement pairs as a
      // whole or not at all.
      const prepared = await prepare(
        editor("label", "setLabel", "a"),
        editor("label", "setLabelValue", "a"),
        [editorBreak],
      );
      const previousRow = componentRow(prepared.previousRoster);
      const nextRow = componentRow(prepared.nextRoster);
      expect(prepared.correspondence.declarations).toEqual([editorBreak]);
      expect(prepared.correspondence.authoredSites).toContainEqual({
        kind: "remove",
        previous: previousRow.ref,
      });
      expect(prepared.correspondence.authoredSites).toContainEqual({
        kind: "add",
        next: nextRow.ref,
      });
    });
  });

  describe("module-scoped multi-binding declaration correspondence", () => {
    // `const [count, setCount] = createSignal(0)` at module scope binds two
    // names; only the getter owns the declaration, so only `count` is a
    // declaration-inventory row. The roster row binds both, and the certifier
    // refuses a source row that is only partially paired, so the statement
    // pairs as a whole or not at all.
    const counter = (initial: string, label: string, setter = "setCount") =>
      `import { createSignal } from "solid-js";

const [count, ${setter}] = createSignal(${initial});

export function App(props: {}) {
  return <button onClick={() => ${setter}(count() + 1)}>${label}{count()}</button>;
}
`;
    const moduleRef = (localName: string, modulePath = "app/main.tsx") =>
      Object.freeze({
        scope: "module" as const,
        modulePath,
        localName,
      });
    const samePath = (
      localName: string,
      identity: "equal" | "break",
      evidence: DeclarationCorrespondence["evidence"],
    ): DeclarationCorrespondence =>
      Object.freeze({
        previous: moduleRef(localName),
        next: moduleRef(localName),
        identity,
        evidence,
      });
    const rowBinding = (
      roster: { readonly rows: readonly AuthoredSiteRosterRow[] },
      localName: string,
    ) =>
      roster.rows.find(
        (row) =>
          row.kind === "declaration" &&
          row.declarations.some((value) => value.localName === localName),
      )!;

    async function prepare(
      previousSource: string,
      nextSource: string,
      declarations: readonly DeclarationCorrespondence[],
    ) {
      const previous = await project(previousSource);
      const next = await project(nextSource);
      return prepareDirectAuthoredSiteCorrespondenceV2({
        carriedModulePaths: [],
        previous,
        next,
        previousHead: head(0, previous.id),
        nextHead: head(1, next.id),
        declarations,
      });
    }

    it("pairs both binders of an unchanged module statement", async () => {
      const source = counter("0", "a");
      const prepared = await prepare(source, source, [
        samePath("App", "equal", "exact-content"),
        samePath("count", "equal", "exact-content"),
        samePath("setCount", "equal", "exact-content"),
      ]);

      expect(prepared.correspondence.authoredSites).toContainEqual({
        kind: "preserve",
        previous: rowBinding(prepared.previousRoster, "setCount").ref,
        next: rowBinding(prepared.nextRoster, "setCount").ref,
        evidence: {
          kind: "declaration",
          pairs: [
            { previous: moduleRef("count"), next: moduleRef("count") },
            { previous: moduleRef("setCount"), next: moduleRef("setCount") },
          ],
        },
      });
    });

    it("keeps the statement paired when the edit is elsewhere in the file", async () => {
      const prepared = await prepare(counter("0", "a"), counter("0", "b"), [
        samePath("App", "break", "name-contract"),
        samePath("count", "equal", "exact-content"),
        samePath("setCount", "equal", "exact-content"),
      ]);

      expect(prepared.correspondence.authoredSites).toContainEqual({
        kind: "preserve",
        previous: rowBinding(prepared.previousRoster, "setCount").ref,
        next: rowBinding(prepared.nextRoster, "setCount").ref,
        evidence: {
          kind: "declaration",
          pairs: [
            { previous: moduleRef("count"), next: moduleRef("count") },
            { previous: moduleRef("setCount"), next: moduleRef("setCount") },
          ],
        },
      });
    });

    it("breaks both binders by the name contract when the statement itself is edited", async () => {
      const prepared = await prepare(counter("0", "a"), counter("1", "a"), [
        samePath("App", "equal", "exact-content"),
        samePath("count", "break", "name-contract"),
        samePath("setCount", "break", "name-contract"),
      ]);

      expect(prepared.correspondence.authoredSites).toContainEqual({
        kind: "break",
        previous: rowBinding(prepared.previousRoster, "setCount").ref,
        next: rowBinding(prepared.nextRoster, "setCount").ref,
        evidence: {
          kind: "declaration",
          pairs: [
            { previous: moduleRef("count"), next: moduleRef("count") },
            { previous: moduleRef("setCount"), next: moduleRef("setCount") },
          ],
        },
      });
    });

    it("pairs neither binder when only the setter is renamed", async () => {
      // Pairing `count` alone would make the certifier refuse the whole
      // transition. The statement is a remove plus an add instead.
      const prepared = await prepare(counter("0", "a"), counter("0", "a", "setCounter"), [
        samePath("App", "break", "name-contract"),
      ]);

      expect(prepared.correspondence.declarations).toEqual([
        samePath("App", "break", "name-contract"),
      ]);
      expect(prepared.correspondence.authoredSites).toContainEqual({
        kind: "remove",
        previous: rowBinding(prepared.previousRoster, "setCount").ref,
      });
      expect(prepared.correspondence.authoredSites).toContainEqual({
        kind: "add",
        next: rowBinding(prepared.nextRoster, "setCounter").ref,
      });
    });

    it("pairs nothing when one binder becomes two, or two become one", async () => {
      // `const count = createSignal(0)` binds no inventory row at all (only the
      // tuple getter owns a native signal), so a memo is the one-binder shape
      // that reaches the rule.
      const memo = (label: string) => `import { createMemo } from "solid-js";

const count = createMemo(() => 0);

export function App(props: {}) {
  return <p>${label}{count()}</p>;
}
`;
      const signal = (label: string) => `import { createSignal } from "solid-js";

const [count, setCount] = createSignal(0);

export function App(props: {}) {
  return <p onClick={() => setCount(1)}>${label}{count()}</p>;
}
`;
      const grown = await prepare(memo("a"), signal("a"), [
        samePath("App", "break", "name-contract"),
      ]);
      expect(grown.correspondence.declarations).toEqual([
        samePath("App", "break", "name-contract"),
      ]);
      expect(grown.correspondence.authoredSites).toContainEqual({
        kind: "remove",
        previous: rowBinding(grown.previousRoster, "count").ref,
      });

      const shrunk = await prepare(signal("a"), memo("a"), [
        samePath("App", "break", "name-contract"),
      ]);
      expect(shrunk.correspondence.declarations).toEqual([
        samePath("App", "break", "name-contract"),
      ]);
      expect(shrunk.correspondence.authoredSites).toContainEqual({
        kind: "add",
        next: rowBinding(shrunk.nextRoster, "count").ref,
      });
    });

    it("leaves a non-native multi-binding module statement unpaired", async () => {
      const destructured = (label: string) => `const [first, second] = [1, 2];

export function App(props: {}) {
  return <p>${label}{first}{second}</p>;
}
`;
      const prepared = await prepare(destructured("a"), destructured("b"), [
        samePath("App", "break", "name-contract"),
      ]);

      expect(prepared.correspondence.declarations).toEqual([
        samePath("App", "break", "name-contract"),
      ]);
      expect(prepared.correspondence.authoredSites).toContainEqual({
        kind: "remove",
        previous: rowBinding(prepared.previousRoster, "first").ref,
      });
      expect(prepared.correspondence.authoredSites).toContainEqual({
        kind: "add",
        next: rowBinding(prepared.nextRoster, "first").ref,
      });
    });
  });

  describe("package import bindings", () => {
    // A component imported from a package is headed by its import binding. Each binding is its
    // own declaration row, identified by the package and the name it imports.
    type Sources = readonly { readonly path: string; readonly source: string }[];
    const LIST = "app/task-list.tsx";
    const taskList = (imports: string, tag = "Button") =>
      `${imports}\nexport function TaskList() { return <section><${tag}><b>Open</b></${tag}></section>; }\n`;
    const sources = (list: string, other = "one"): Sources => [
      {
        path: "app/main.tsx",
        source: `import { TaskList } from "./task-list";\nexport function App() { return <main><TaskList /></main>; }\n`,
      },
      { path: LIST, source: list },
      {
        path: "app/other.tsx",
        source: `export function Other() { return <div>${other}</div>; }\n`,
      },
    ];
    const derive = (files: Sources) =>
      deriveColdSemanticProject(files, {
        catalogRecords: NO_CATALOG_RECORDS_V1,
        authorImportableMembership: acceptedSourceAuthorImportableMembership(),
      });

    /** The accepted preparer's declaration pairing, carried modules and site matching. */
    async function prepare(previousSources: Sources, nextSources: Sources) {
      const [previous, next] = await Promise.all([derive(previousSources), derive(nextSources)]);
      const heads = {
        previous,
        next,
        previousHead: head(0, previous.id),
        nextHead: head(1, next.id),
      };
      const { rows, candidates } = declarationCorrespondenceEvidenceV1(heads);
      return prepareDirectAuthoredSiteCorrespondenceV2({
        ...heads,
        carriedModulePaths: previousSources
          .filter((file) =>
            nextSources.some((row) => row.path === file.path && row.source === file.source),
          )
          .map((file) => file.path)
          .sort(),
        declarations: rows,
        declarationCandidates: candidates,
      });
    }
    /** Each previous `TaskList` element's outcome, by its head. */
    const listElements = (prepared: Awaited<ReturnType<typeof prepare>>) =>
      prepared.correspondence.authoredSites.flatMap((row) => {
        if (row.kind === "add") return [];
        const site = prepared.previousRoster.rows.find(
          (entry) => JSON.stringify(entry.ref) === JSON.stringify(row.previous),
        )!;
        if (site.kind !== "element") return [];
        const container = site.ref.container;
        if (container.kind !== "declaration" || container.declaration.modulePath !== LIST)
          return [];
        const label =
          site.head.kind === "intrinsic"
            ? site.head.tag
            : site.head.kind === "component"
              ? site.head.binding.localName
              : site.head.kind;
        return [`${label}:${row.kind}`];
      });
    const binding = (localName: string) =>
      Object.freeze({ scope: "module" as const, modulePath: LIST, localName });

    it("preserves a package-headed element in a module the edit did not touch", async () => {
      const list = taskList(`import { Button } from "karst/catalog";`);
      const prepared = await prepare(sources(list, "one"), sources(list, "two"));
      expect(listElements(prepared)).toEqual(["section:preserve", "Button:preserve", "b:preserve"]);
      expect(prepared.ambiguity.groupCount).toBe(0);
      expect(prepared.correspondence.declarations).toContainEqual({
        previous: binding("Button"),
        next: binding("Button"),
        identity: "equal",
        evidence: "exact-content",
      });
    });

    it("keeps a binding's heads when its import statement gains a binding", async () => {
      const prepared = await prepare(
        sources(taskList(`import { Button } from "karst/catalog";`)),
        sources(taskList(`import { Badge, Button } from "karst/catalog";`)),
      );
      expect(listElements(prepared)).toEqual(["section:preserve", "Button:preserve", "b:preserve"]);
      expect(prepared.ambiguity.groupCount).toBe(0);
    });

    it("breaks the heads of a re-pointed binding", async () => {
      const prepared = await prepare(
        sources(taskList(`import { Button } from "karst/catalog";`)),
        sources(taskList(`import { Badge as Button } from "karst/catalog";`)),
      );
      expect(listElements(prepared)).toEqual(["section:preserve", "Button:break", "b:remove"]);
      expect(
        prepared.correspondence.declarations.filter((row) => row.previous.modulePath === LIST),
      ).toEqual([
        expect.objectContaining({ previous: binding("TaskList"), next: binding("TaskList") }),
      ]);
    });

    it("pairs a renamed local alias structurally", async () => {
      const prepared = await prepare(
        sources(taskList(`import { Button } from "karst/catalog";`)),
        sources(taskList(`import { Button as Action } from "karst/catalog";`, "Action")),
      );
      expect(prepared.correspondence.declarations).toContainEqual({
        previous: binding("Button"),
        next: binding("Action"),
        identity: "equal",
        evidence: "structural",
      });
      expect(listElements(prepared)).toEqual(["section:preserve", "Button:preserve", "b:preserve"]);
    });

    it("continues a head in the interpreter state relation exactly when the accepted relation preserves it", async () => {
      const BUTTON = `import { Button } from "karst/catalog";`;
      const edits: readonly (readonly [string, Sources, Sources])[] = [
        ["unchanged module", sources(taskList(BUTTON), "one"), sources(taskList(BUTTON), "two")],
        [
          "gained binding",
          sources(taskList(BUTTON)),
          sources(taskList(`import { Badge, Button } from "karst/catalog";`)),
        ],
        [
          "re-pointed binding",
          sources(taskList(BUTTON)),
          sources(taskList(`import { Badge as Button } from "karst/catalog";`)),
        ],
        [
          "renamed alias",
          sources(taskList(BUTTON)),
          sources(taskList(`import { Button as Action } from "karst/catalog";`, "Action")),
        ],
      ];
      const outcomes = await Promise.all(
        edits.map(async ([label, before, after]) => {
          const prepared = await prepare(before, after);
          const [previous, next] = await Promise.all([derive(before), derive(after)]);
          const material = (
            derived: typeof previous,
            roster: typeof prepared.previousRoster,
          ): InterpreterSourceOriginsV1 =>
            composeInterpreterSourceOriginsFromUnitsV1({
              rosterId: roster.rosterId,
              units: derived.files.map((file) =>
                bindInterpreterUnitSourceOriginsV1({
                  path: file.path,
                  module: file.module.nf,
                  sites: roster.rows.filter(
                    (row) =>
                      (row.ref.container.kind === "module"
                        ? row.ref.container.modulePath
                        : row.ref.container.declaration.modulePath) === file.path,
                  ),
                  reader: INTERPRETER_ORIGIN_NF_READER,
                }),
              ),
            });
          const previousOrigins = material(previous, prepared.previousRoster);
          const nextOrigins = material(next, prepared.nextRoster);
          const use = (origins: InterpreterSourceOriginsV1) =>
            origins.origins.find((row) => row.kind === "component" && row.modulePath === LIST)!;
          const [from, to] = [label, `${label} next`].map((text) =>
            nfRecordIdOf(new TextEncoder().encode(text)),
          );
          const carried = deriveInterpreterStateCorrespondenceFromRecordsV1({
            previous: { recordId: from!, origins: previousOrigins },
            next: { recordId: to!, origins: nextOrigins },
            evidence: { previous: from!, next: to!, step: "accepted", breaks: [] },
          }).pairs.some(
            (pair) =>
              pair.previous === use(previousOrigins).originId &&
              pair.next === use(nextOrigins).originId,
          );
          return [label, listElements(prepared)[1], carried] as const;
        }),
      );
      expect(outcomes).toEqual([
        ["unchanged module", "Button:preserve", true],
        ["gained binding", "Button:preserve", true],
        ["re-pointed binding", "Button:break", false],
        ["renamed alias", "Button:preserve", true],
      ]);
    });

    it("pairs and offers import bindings only within their module when modules move", async () => {
      // Every module imports the same package names, so their ids are equal project-wide; a
      // cross-module candidate per pair would grow with the square of the modules moved.
      const modules = (directory: string): Sources =>
        Array.from({ length: 4 }, (_, index) => ({
          path: `app/${directory}/m${String(index)}.tsx`,
          source: `import { Badge, Button } from "karst/catalog";\nexport function M${String(index)}() { return <Button><Badge>${String(index)}</Badge></Button>; }\n`,
        }));
      const [previous, next] = await Promise.all([
        derive(modules("before")),
        derive(modules("after")),
      ]);
      const heads = {
        previous,
        next,
        previousHead: head(0, previous.id),
        nextHead: head(1, next.id),
      };
      const { rows, candidates } = declarationCorrespondenceEvidenceV1(heads);
      const imported = new Set(["Badge", "Button"]);
      expect(candidates.filter((edge) => imported.has(edge.previous.localName))).toEqual([]);
      expect(rows.filter((row) => imported.has(row.previous.localName))).toEqual([]);
      // The components themselves move structurally.
      expect(rows).toHaveLength(4);
      await expect(
        prepareDirectAuthoredSiteCorrespondenceV2({
          ...heads,
          carriedModulePaths: [],
          declarations: rows,
          declarationCandidates: candidates,
        }),
      ).resolves.toBeDefined();
    });

    it("gives a type-only import binding no row", async () => {
      const project = await derive(
        sources(
          taskList(`import { Button } from "karst/catalog";\nimport { type JSX } from "solid-js";`),
        ),
      );
      const names = declarationInventoryEvidenceV1(project)
        .filter((row) => row.modulePath === LIST)
        .map((row) => `${row.localName}:${row.declarationKind}`)
        .sort();
      expect(names).toEqual(["Button:import", "TaskList:component"]);
    });
  });

  describe("module declaration statements", () => {
    // A module declaration no authored kind classifies (a plain const or let, a destructuring
    // const, a type alias, an interface) is one declaration row, identified by its content id.
    type Sources = readonly { readonly path: string; readonly source: string }[];
    const LIMITS = "app/limits.tsx";
    const STATEMENTS = [
      `const LIMIT = 10;`,
      `let counter = 0;`,
      `const config = { size: 3, label: () => { const text = "n"; return text; } };`,
      `const { low, high } = { low: 1, high: 2 };`,
      `type Range = { low: number; high: number };`,
      `interface Named { name: string }`,
      `export function read(): Range & Named { counter += 1; return { low, high, name: config.label() + String(LIMIT) }; }`,
    ];
    const sources = (limits: string, other = "one"): Sources => [
      { path: LIMITS, source: limits },
      {
        path: "app/main.tsx",
        source: `export function App() { return <main>${other}</main>; }\n`,
      },
    ];
    const derive = (files: Sources) =>
      deriveColdSemanticProject(files, {
        catalogRecords: NO_CATALOG_RECORDS_V1,
        authorImportableMembership: acceptedSourceAuthorImportableMembership(),
      });
    async function prepare(previousSources: Sources, nextSources: Sources) {
      const [previous, next] = await Promise.all([derive(previousSources), derive(nextSources)]);
      const heads = {
        previous,
        next,
        previousHead: head(0, previous.id),
        nextHead: head(1, next.id),
      };
      const { rows, candidates } = declarationCorrespondenceEvidenceV1(heads);
      return prepareDirectAuthoredSiteCorrespondenceV2({
        ...heads,
        carriedModulePaths: previousSources
          .filter((file) =>
            nextSources.some((row) => row.path === file.path && row.source === file.source),
          )
          .map((file) => file.path)
          .sort(),
        declarations: rows,
        declarationCandidates: candidates,
      });
    }
    /** Each previous row of the limits module and its outcome. */
    const outcomes = (prepared: Awaited<ReturnType<typeof prepare>>) =>
      prepared.correspondence.authoredSites.flatMap((row) => {
        if (row.kind === "add") return [];
        const site = prepared.previousRoster.rows.find(
          (entry) => JSON.stringify(entry.ref) === JSON.stringify(row.previous),
        )!;
        const container = site.ref.container;
        const path =
          container.kind === "module" ? container.modulePath : container.declaration.modulePath;
        if (path !== LIMITS) return [];
        // A declaration nested in a body binds no ref; it is labelled by its kind.
        const label =
          site.kind === "declaration" && site.declarations.length > 0
            ? site.declarations.map((declaration) => declaration.localName).join(",")
            : site.kind === "statement" || site.kind === "declaration"
              ? site.nfKind
              : site.kind;
        return [`${label}:${row.kind}`];
      });
    const binding = (localName: string) =>
      Object.freeze({ scope: "module" as const, modulePath: LIMITS, localName });
    const module = (statements: readonly string[]) => `${statements.join("\n")}\n`;

    it("preserves every row of a module the edit did not touch", async () => {
      const limits = module(STATEMENTS);
      const prepared = await prepare(sources(limits, "one"), sources(limits, "two"));
      expect(outcomes(prepared)).toEqual([
        "LIMIT:preserve",
        "counter:preserve",
        "config:preserve",
        "block:preserve",
        "VarDecl:preserve",
        "Return:preserve",
        "low,high:preserve",
        "Range:preserve",
        "Named:preserve",
        "read:preserve",
        "block:preserve",
        "ExprStmt:preserve",
        "Return:preserve",
      ]);
      expect(prepared.ambiguity.groupCount).toBe(0);
      expect(prepared.correspondence.declarations).toEqual(
        expect.arrayContaining(
          ["LIMIT", "counter", "config", "low", "high", "Range", "Named"].map((name) => ({
            previous: binding(name),
            next: binding(name),
            identity: "equal",
            evidence: "exact-content",
          })),
        ),
      );
    });

    it("pairs an edited statement by name as an edited function pairs", async () => {
      const edited = STATEMENTS.map((statement) =>
        statement
          .replace("size: 3", "size: 4")
          .replace("LIMIT = 10", "LIMIT = 20")
          .replace("counter += 1", "counter += 2"),
      );
      const prepared = await prepare(sources(module(STATEMENTS)), sources(module(edited)));
      const byName = (name: string) =>
        prepared.correspondence.declarations.find((row) => row.previous.localName === name);
      for (const name of ["LIMIT", "config", "read"]) {
        expect(byName(name)).toEqual({
          previous: binding(name),
          next: binding(name),
          identity: "break",
          evidence: "name-contract",
        });
      }
      // An edited const's rows break and its body restarts, as the edited function's do, except
      // an unchanged binderless declaration in it, which pairs by content (`lockUnchangedRows`).
      expect(outcomes(prepared)).toEqual([
        "LIMIT:break",
        "counter:preserve",
        "config:break",
        "block:remove",
        "VarDecl:preserve",
        "Return:remove",
        "low,high:preserve",
        "Range:preserve",
        "Named:preserve",
        "read:break",
        "block:remove",
        "ExprStmt:remove",
        "Return:remove",
      ]);
    });

    it("treats a renamed statement as a renamed function", async () => {
      const renamed = STATEMENTS.map((statement) =>
        statement.replaceAll("LIMIT", "MAX").replace("function read", "function load"),
      );
      const prepared = await prepare(sources(module(STATEMENTS)), sources(module(renamed)));
      const names = prepared.correspondence.declarations.map(
        (row) => `${row.previous.localName}>${row.next.localName}`,
      );
      expect(names).not.toContain("LIMIT>MAX");
      expect(names).not.toContain("read>load");
      expect(outcomes(prepared).filter((row) => /^(LIMIT|read):/.test(row))).toEqual([
        "LIMIT:remove",
        "read:remove",
      ]);
    });

    it("pairs a multi-binder statement only with the same binders", async () => {
      const edited = STATEMENTS.map((statement) => statement.replace("low: 1", "low: 0"));
      const kept = await prepare(sources(module(STATEMENTS)), sources(module(edited)));
      expect(
        kept.correspondence.declarations.filter((row) =>
          ["low", "high"].includes(row.previous.localName),
        ),
      ).toEqual(
        ["low", "high"].map((name) => ({
          previous: binding(name),
          next: binding(name),
          identity: "break",
          evidence: "name-contract",
        })),
      );
      expect(outcomes(kept)).toContain("low,high:break");

      const rebound = STATEMENTS.map((statement) =>
        statement
          .replace("const { low, high }", "const { low, high: top }")
          .replace("return { low, high,", "return { low, high: top,"),
      );
      const changed = await prepare(sources(module(STATEMENTS)), sources(module(rebound)));
      expect(
        changed.correspondence.declarations.filter((row) =>
          ["low", "high"].includes(row.previous.localName),
        ),
      ).toEqual([]);
      expect(outcomes(changed)).toContain("low,high:remove");
    });

    describe("merged interfaces", () => {
      // Interfaces of one name merge into one binding: one declaration row names it, on the first
      // declaration; the later declaration's row binds nothing.
      const FIRST = "interface Card { title: string }";
      const SECOND = "interface Card { size: number }";
      const USE =
        "export function read(card: Card): string { return card.title + String(card.size); }";
      const cardRows = (prepared: Awaited<ReturnType<typeof prepare>>) =>
        outcomes(prepared).filter((row) => /^(Card|InterfaceDecl):/.test(row));
      const cardPair = (prepared: Awaited<ReturnType<typeof prepare>>) =>
        prepared.correspondence.declarations.filter((row) => row.previous.localName === "Card");

      it("preserves both rows when another module changes", async () => {
        const limits = module([FIRST, SECOND, USE]);
        const prepared = await prepare(sources(limits, "one"), sources(limits, "two"));
        expect(cardRows(prepared)).toEqual(["Card:preserve", "InterfaceDecl:preserve"]);
        expect(cardPair(prepared)).toEqual([
          {
            previous: binding("Card"),
            next: binding("Card"),
            identity: "equal",
            evidence: "exact-content",
          },
        ]);
      });

      // An edit to either declaration edits the one binding, as an edited statement does: the
      // binding pairs by name and its binderless second row restarts. A reorder is such an edit.
      it.each([
        [
          "edits the first",
          [FIRST.replace("title: string", "title: string; id: number"), SECOND, USE],
        ],
        [
          "edits the second",
          [FIRST, SECOND.replace("size: number", "size: number; id: number"), USE],
        ],
        ["removes the second", [FIRST, USE.replace(" + String(card.size)", "")]],
        ["removes the first", [SECOND, USE.replace("card.title + ", "")]],
        [
          "renames the second",
          [FIRST, SECOND.replace("Card", "Deck"), USE.replace("card: Card", "card: Card & Deck")],
        ],
        ["reorders them", [SECOND, FIRST, USE]],
      ] as const)("keeps the binding's identity when an edit %s", async (_label, next) => {
        const prepared = await prepare(
          sources(module([FIRST, SECOND, USE])),
          sources(module(next)),
        );
        expect(cardRows(prepared)).toEqual(["Card:break", "InterfaceDecl:remove"]);
        expect(cardPair(prepared)).toEqual([
          {
            previous: binding("Card"),
            next: binding("Card"),
            identity: "break",
            evidence: "name-contract",
          },
        ]);
        expect(prepared.ambiguity.groupCount).toBe(0);
      });
    });

    describe("modules moved at once", () => {
      // Every module declares the same type alias, so its content id recurs project-wide.
      const modules = (directory: string, count: number): Sources =>
        Array.from({ length: count }, (_, index) => ({
          path: `app/${directory}/m${String(index)}.tsx`,
          source: `type Props = { label: string };\nexport function M${String(index)}(props: Props) { return <b>{props.label}</b>; }\n`,
        }));
      async function moved(count: number, hinted: boolean) {
        const [previous, next] = await Promise.all([
          derive(modules("before", count)),
          derive(modules("after", count)),
        ]);
        const heads = {
          previous,
          next,
          previousHead: head(0, previous.id),
          nextHead: head(1, next.id),
        };
        const hints = hinted
          ? modules("before", count).map((file, index) => ({
              previous: { kind: "file" as const, path: file.path },
              next: { kind: "file" as const, path: modules("after", count)[index]!.path },
              intent: "preserve" as const,
            }))
          : [];
        const { rows, candidates } = declarationCorrespondenceEvidenceV1({ ...heads, hints });
        const prepared = await prepareDirectAuthoredSiteCorrespondenceV2({
          ...heads,
          carriedModulePaths: [],
          declarations: rows,
          declarationCandidates: candidates,
        });
        return { rows, candidates, prepared };
      }

      it("offers no cross-module candidates for content held in several modules", async () => {
        const { rows, candidates, prepared } = await moved(8, false);
        expect(candidates.filter((edge) => edge.previous.localName === "Props")).toEqual([]);
        expect(rows.filter((row) => row.previous.localName === "Props")).toEqual([]);
        // The components move structurally.
        expect(rows).toHaveLength(8);
        expect(prepared.ambiguity.groupCount).toBe(0);
      });

      it("moves a statement whose content is in one module", async () => {
        const { rows } = await moved(1, false);
        expect(rows).toContainEqual({
          previous: { scope: "module", modulePath: "app/before/m0.tsx", localName: "Props" },
          next: { scope: "module", modulePath: "app/after/m0.tsx", localName: "Props" },
          identity: "equal",
          evidence: "structural",
        });
      });

      it("pairs statements by name inside a file hint", async () => {
        const { rows, candidates } = await moved(8, true);
        expect(candidates).toEqual([]);
        expect(rows.filter((row) => row.previous.localName === "Props")).toEqual(
          Array.from({ length: 8 }, (_, index) => ({
            previous: {
              scope: "module",
              modulePath: `app/before/m${String(index)}.tsx`,
              localName: "Props",
            },
            next: {
              scope: "module",
              modulePath: `app/after/m${String(index)}.tsx`,
              localName: "Props",
            },
            identity: "equal",
            evidence: "structural",
          })),
        );
      });
    });
  });

  it("rejects asserted retained evidence before it can enter a certificate", async () => {
    const before = await project("export const App = <main />;");
    const after = await project("export const App = <main />;");
    await expect(
      prepareDirectAuthoredSiteCorrespondenceV2({
        carriedModulePaths: [],
        previous: before,
        next: after,
        previousHead: head(0, before.id),
        nextHead: head(1, after.id),
        declarations: [
          Object.freeze({
            previous: declaration(),
            next: declaration(),
            identity: "equal",
            evidence: "exact-content",
          }),
        ],
        retainedEvidence: [
          Object.freeze({
            kind: "lineage",
            witness: Object.freeze({}),
            basis: Object.freeze({}),
          }),
        ] as never,
      }),
    ).rejects.toThrow();
  });

  it("routes checked semantic carried-origin intent through the shared lineage matcher", async () => {
    const beforeSource = "export function App() { return <><main><span /></main><aside /></>; }";
    const afterSource = "export function App() { return <><main /><aside><span /></aside></>; }";
    const before = await project(beforeSource);
    const after = await project(afterSource);
    const previousHead = head(0, before.id);
    const nextHead = head(1, after.id);
    const declarations = [
      Object.freeze({
        previous: declaration(),
        next: declaration(),
        identity: "equal" as const,
        evidence: "name-contract" as const,
      }),
    ];
    const neutral = await prepareDirectAuthoredSiteCorrespondenceV2({
      carriedModulePaths: [],
      previous: before,
      next: after,
      previousHead,
      nextHead,
      declarations,
    });
    const previousSpan = neutral.previousRoster.rows.find(
      (row) => row.kind === "element" && row.head.kind === "intrinsic" && row.head.tag === "span",
    )!;
    const nextSpan = neutral.nextRoster.rows.find(
      (row) => row.kind === "element" && row.head.kind === "intrinsic" && row.head.tag === "span",
    )!;
    const previousSourceTree = await buildCanonicalProjectSource({
      revision: 1,
      files: [
        { path: "app/main.tsx", kind: "module", bytes: new TextEncoder().encode(beforeSource) },
      ],
    });
    const nextSourceTree = await buildCanonicalProjectSource({
      revision: 1,
      files: [
        { path: "app/main.tsx", kind: "module", bytes: new TextEncoder().encode(afterSource) },
      ],
    });
    const result = await prepareStructuredAuthoredSiteCorrespondenceV2({
      previous: before,
      next: after,
      previousHead,
      nextHead,
      declarations,
      previousSource: previousSourceTree,
      nextSource: nextSourceTree,
      authenticatedOriginMaps: [
        [
          {
            previous: { modulePath: "app/main.tsx", ...previousSpan.span },
            next: { modulePath: "app/main.tsx", ...nextSpan.span },
          },
        ],
      ],
    });

    expect(result.retainedEvidence).toHaveLength(1);
    expect(result.retainedEvidence[0]).toMatchObject({ kind: "lineage" });
    expect(result.correspondence.authoredSites).toContainEqual({
      kind: "preserve",
      previous: previousSpan.ref,
      next: nextSpan.ref,
      evidence: {
        kind: "lineage",
        witnessId:
          result.retainedEvidence[0]!.kind === "lineage"
            ? result.retainedEvidence[0]!.witness.witnessId
            : "unreachable",
      },
    });
  });

  it("selects the same lineage witnesses from rosters whose rows are not in canonical order", async () => {
    // `<b />` keeps its offsets and the pools pair it anyway; only the moved `<span />` needs a
    // witness. Selection reads the matcher's pairs by ref, whatever order the input rows are in.
    const beforeSource =
      "export function App() { return <><b /><main><span /></main><aside /></>; }";
    const afterSource =
      "export function App() { return <><b /><main /><aside><span /></aside></>; }";
    const before = await project(beforeSource);
    const after = await project(afterSource);
    const declarations = [
      Object.freeze({
        previous: declaration(),
        next: declaration(),
        identity: "equal" as const,
        evidence: "name-contract" as const,
      }),
    ];
    const neutral = await prepareDirectAuthoredSiteCorrespondenceV2({
      carriedModulePaths: [],
      previous: before,
      next: after,
      previousHead: head(0, before.id),
      nextHead: head(1, after.id),
      declarations,
    });
    const element = (roster: typeof neutral.previousRoster, tag: string) =>
      roster.rows.find(
        (row) => row.kind === "element" && row.head.kind === "intrinsic" && row.head.tag === tag,
      )!;
    const source = (text: string) =>
      buildCanonicalProjectSource({
        revision: 1,
        files: [{ path: "app/main.tsx", kind: "module", bytes: new TextEncoder().encode(text) }],
      });
    const previousSource = await source(beforeSource);
    const nextSource = await source(afterSource);
    const segment = (tag: string) => ({
      previous: { modulePath: "app/main.tsx", ...element(neutral.previousRoster, tag).span },
      next: { modulePath: "app/main.tsx", ...element(neutral.nextRoster, tag).span },
    });
    const witnessIds = async (reorder: boolean) => {
      const spelled = (roster: typeof neutral.previousRoster) =>
        reorder ? { ...roster, rows: [...roster.rows].reverse() } : roster;
      const selection = await deriveStructuredAuthoredSiteLineageEvidenceV1({
        previousRoster: spelled(neutral.previousRoster),
        nextRoster: spelled(neutral.nextRoster),
        previousSource,
        nextSource,
        declarations,
        declarationCandidates: [],
        authenticatedOriginMaps: [[segment("b"), segment("span")]],
        carriedModulePaths: [],
      });
      return selection.retainedEvidence.map((evidence) => evidence.witness.witnessId);
    };
    const canonicalIds = await witnessIds(false);
    expect(canonicalIds).toHaveLength(1);
    expect(await witnessIds(true)).toEqual(canonicalIds);
  });
});
