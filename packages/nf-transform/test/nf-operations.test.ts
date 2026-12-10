import { describe, expect, test } from "vitest";

import {
  checkModuleDataClassificationV1,
  collectionStatementFromNode,
  normalizeProjectModulesSync,
  type NormProject,
  type ProjectSource,
} from "../src/index";
import {
  applyNfOperationsV1,
  applyNfOperationTreesV1,
  isKeptNfOutcomeV1,
  isTrustedNfOutcomeV1,
  uniqueNfJsxReferenceV1,
  type NfElementTargetV1,
  type NfFragmentNodeV1,
  type NfNodeHandleV1,
  type NfOperandV1,
  type NfOperationsOutcomeV1,
  type NfKeptNodeV1,
  type NfOperationV1,
} from "../src/nf-operations/index";
import { relaxedAmbientNames, nodeAtPath, type NormNode } from "@karst/nf-core";
import { assignIdsSync } from "../src/hash";
import { printProject } from "../src/print-project";
import { issueTrustedNfOperandV1 } from "../src/nf-operations/trusted";
import { referenceSites } from "../src/nf-operations/scope";
import { applyTransform, unapplyTransform, type Transform } from "../src/nf-operations/tree";
import { expectOutcomeColdParity } from "./support/operation-parity";
import { assemblyMarker, assemblyRecordFixture } from "./support/assembly-record";
import { assemblyRecordOfModuleV1 } from "@karst/nf-core";
import { FIXTURE_CATALOG_RECORDS } from "./support/catalog-records";

const MISSING = { kind: "Missing", atoms: [], children: [] } as const;

/** A raw `Element` operand: `[AttrList, TypeArgs|Missing, RefWire|Missing, ...content]`. */
const elementNode = (tag: string, content: readonly NfFragmentNodeV1[] = []): NfFragmentNodeV1 => ({
  kind: "Element",
  atoms: [tag],
  children: [{ kind: "AttrList", atoms: [], children: [] }, MISSING, MISSING, ...content],
});

const normalize = (files: ProjectSource): NormProject =>
  normalizeProjectModulesSync(files, {
    catalogRecords: FIXTURE_CATALOG_RECORDS,
    admitsVehicleSpecifier: () => true,
  });

const CARD = `export function Card(props: { title: string }) {
  return <h1>{props.title}</h1>;
}
`;

const UTIL = `export function helper(n: number): string {
  return String(n);
}

export type Item = {
  id: string;
};
`;

const MAIN = `import { createSignal } from "solid-js";
import { Card } from "./card";
import { helper } from "./util";

// Leading note on App.
export default function App() {
  const [count, setCount] = createSignal(0);
  const label = helper(count()); // trailing note
  return (
    <div class="x">
      <Card title={label} />
      <span>{count() + 1}</span>
    </div>
  );
}
`;

function project(
  main = MAIN,
  extra: ProjectSource = [],
): { sources: ProjectSource; project: NormProject } {
  const sources = [
    { path: "app/card.tsx", source: CARD },
    { path: "app/main.tsx", source: main },
    { path: "app/util.ts", source: UTIL },
    ...extra,
  ];
  return { sources, project: normalize(sources) };
}

function run(operations: readonly NfOperationV1[], fixture = project()): NfOperationsOutcomeV1 {
  return applyNfOperationsV1({
    catalogRecords: FIXTURE_CATALOG_RECORDS,
    files: fixture.project.files,
    operations,
  });
}

type Applied = Extract<NfOperationsOutcomeV1, { kind: "applied" }>;

function applied(outcome: NfOperationsOutcomeV1): Applied {
  if (outcome.kind !== "applied") throw new Error(`refused: ${JSON.stringify(outcome.diagnostic)}`);
  return outcome;
}

/**
 * `parse(print(g)) ≅ g`: normalizing the printed project yields each changed
 * module's record — NF with ids, import manifest and the issued sidecar.
 */
function expectRoundTrip(outcome: Applied, sources: ProjectSource): void {
  expectOutcomeColdParity(outcome, sources, {
    catalogRecords: FIXTURE_CATALOG_RECORDS,
    ...{ admitsVehicleSpecifier: () => true },
  });
}

function textOf(outcome: Applied, path: string): string {
  return outcome.changed.find((entry) => entry.path === path)!.text;
}

function handleOf(
  fixture: ReturnType<typeof project>,
  path: string,
  pick: (node: NormNode) => boolean,
): NfNodeHandleV1 {
  const file = fixture.project.files.find((entry) => entry.path === path)!;
  const found: NormNode[] = [];
  const visit = (node: NormNode): void => {
    if (pick(node)) found.push(node);
    node.children.forEach(visit);
  };
  visit(file.nf);
  if (found.length !== 1) throw new Error(`expected one node, found ${found.length}`);
  return { kind: "node", path, id: found[0]!.id };
}

const element = (tag: string) => (node: NormNode) =>
  node.kind === "Element" && node.atoms[0] === tag;

describe("catalog member operations", () => {
  const fixtureOf = (sources: ProjectSource) => ({ sources, project: normalize(sources) });
  const member = { key: "root", use: 0 };
  const rootHandle = (fixture: ReturnType<typeof fixtureOf>, path: string, name: string) =>
    handleOf(fixture, path, (node) => node.kind === "ComponentDecl" && node.atoms[0] === name);

  test.each([
    {
      declaration: "const removed = 1; export function use() { return removed; }",
      name: "removed",
    },
    { declaration: "type Removed = string; export type Kept = Removed;", name: "Removed" },
    {
      declaration:
        "export function Removed() { return <p />; } export function App() { return <Removed />; }",
      name: "Removed",
    },
  ])("removal refuses a surviving lexical reference: $name", ({ declaration, name }) => {
    const fixture = fixtureOf([{ path: "app/owned.tsx", source: declaration }]);
    const target = handleOf(fixture, "app/owned.tsx", (node) =>
      node.kind === "ComponentDecl"
        ? node.atoms[0] === name
        : node.kind === "TypeAliasDecl"
          ? node.atoms[0] === name
          : node.kind === "VarDecl" && node.children[0]?.atoms[0] === name,
    );
    const before = JSON.stringify(fixture.project.files);
    expect(refused(run([{ kind: "declaration.remove", target }], fixture)).diagnostic.code).toBe(
      "KST_REMOVED_MEMBER_STILL_REFERENCED",
    );
    expect(JSON.stringify(fixture.project.files)).toBe(before);
  });

  test.each([
    'import type { Removed } from "./owned"; export type Kept = Removed;',
    'export type { Removed } from "./owned";',
    'export type Kept = import("./owned").Removed;',
  ])("removal checks surviving imports and type references: %s", (source) => {
    const fixture = fixtureOf([
      { path: "app/owned.ts", source: "export type Removed = string;" },
      { path: "app/consumer.ts", source },
    ]);
    const target = handleOf(fixture, "app/owned.ts", (node) => node.kind === "TypeAliasDecl");
    expect(
      refused(run([{ kind: "declaration.remove", target }], fixture)).diagnostic,
    ).toMatchObject({
      code: "KST_REMOVED_MEMBER_STILL_REFERENCED",
      repair: {
        id: "remove-instance-reference",
        params: { references: ["app/consumer.ts -> app/owned.ts#Removed"] },
      },
    });
  });

  test("removal names every surviving reference, in every module", () => {
    const fixture = fixtureOf([
      {
        path: "app/owned.ts",
        source: "export type Removed = string;\nexport type Gone = number;\n",
      },
      {
        path: "app/first.ts",
        source: 'import type { Removed } from "./owned";\nexport type A = Removed;\n',
      },
      {
        path: "app/second.ts",
        source:
          'export type B = import("./owned").Removed;\nexport type C = import("./owned").Gone;\n',
      },
    ]);
    const target = (name: string) =>
      handleOf(
        fixture,
        "app/owned.ts",
        (node) => node.kind === "TypeAliasDecl" && node.atoms[0] === name,
      );
    const outcome = refused(
      run(
        [
          { kind: "declaration.remove", target: target("Removed") },
          { kind: "declaration.remove", target: target("Gone") },
        ],
        fixture,
      ),
    );
    expect(outcome.diagnostic).toMatchObject({
      code: "KST_REMOVED_MEMBER_STILL_REFERENCED",
      repair: {
        id: "remove-instance-reference",
        params: {
          id: "",
          references: [
            "app/first.ts -> app/owned.ts#Removed",
            "app/second.ts -> app/owned.ts#Gone",
            "app/second.ts -> app/owned.ts#Removed",
          ],
        },
      },
    });
    for (const reference of [
      "app/first.ts still references Removed",
      "app/second.ts still references Removed",
      "app/second.ts still references Gone",
    ])
      expect(outcome.diagnostic.message).toContain(reference);
  });

  test("removal keeps apart the same name removed from two modules", () => {
    const fixture = fixtureOf([
      { path: "app/a.ts", source: "export default function a() { return 1; }\n" },
      { path: "app/b.ts", source: "export default function b() { return 2; }\n" },
      {
        path: "app/use.ts",
        source: 'import A from "./a";\nimport B from "./b";\nexport const total = A() + B();\n',
      },
    ]);
    const target = (path: string) => handleOf(fixture, path, (node) => node.kind === "FuncDecl");
    expect(
      refused(
        run(
          [
            { kind: "declaration.remove", target: target("app/a.ts") },
            { kind: "declaration.remove", target: target("app/b.ts") },
          ],
          fixture,
        ),
      ).diagnostic.repair.params,
    ).toMatchObject({
      references: ["app/use.ts -> app/a.ts#default", "app/use.ts -> app/b.ts#default"],
    });
  });

  test("removal ignores a shadowed name and references removed in the same batch", () => {
    const fixture = fixtureOf([
      {
        path: "app/owned.ts",
        source:
          "function removed() { return removed(); } function consumer() { return removed(); } export function keep(removed: number) { return removed; }",
      },
    ]);
    const handle = (name: string) =>
      handleOf(
        fixture,
        "app/owned.ts",
        (node) => node.kind === "FuncDecl" && node.atoms[0] === name,
      );
    const outcome = applied(
      run(
        [
          { kind: "declaration.remove", target: handle("removed") },
          { kind: "declaration.remove", target: handle("consumer") },
        ],
        fixture,
      ),
    );
    expect(textOf(outcome, "app/owned.ts")).not.toContain("function removed");
    expectRoundTrip(outcome, fixture.sources);
  });

  test("common addresses preserve current binding names, recursive reads and module slots", () => {
    const fixture = fixtureOf([
      {
        path: "app/owned.tsx",
        source:
          "const before = 1; export function Current() { return <Current />; } const after = 2;",
      },
    ]);
    const outcome = applied(
      run(
        [
          {
            kind: "instance.update",
            id: "i:example",
            previous: [{ member, target: rootHandle(fixture, "app/owned.tsx", "Current") }],
            next: [
              { member, source: "function Renamed() { return <section><Renamed /></section>; }" },
            ],
            nodePairs: [],
          },
        ],
        fixture,
      ),
    );
    const text = textOf(outcome, "app/owned.tsx");
    expect(text).toContain("export function Current()");
    expect(text).toContain("<Current />");
    expect(text.indexOf("before")).toBeLessThan(text.indexOf("function Current"));
    expect(text.indexOf("function Current")).toBeLessThan(text.indexOf("after"));
    expectRoundTrip(outcome, fixture.sources);
  });

  test("new members use their destination placement and removed members leave atomically", () => {
    const fixture = fixtureOf([
      {
        path: "app/owned.tsx",
        source: "export function Root() { return <p />; } function Child() { return <aside />; }",
      },
      { path: "app/new.tsx", source: "export function Existing() { return <div />; }" },
    ]);
    const child = { key: "child", use: 0 };
    const fresh = { key: "fresh", use: 0 };
    const outcome = applied(
      run(
        [
          {
            kind: "instance.update",
            id: "i:example",
            previous: [
              { member, target: rootHandle(fixture, "app/owned.tsx", "Root") },
              { member: child, target: rootHandle(fixture, "app/owned.tsx", "Child") },
            ],
            next: [
              { member, source: "export function Root() { return <h1 />; }" },
              {
                member: fresh,
                source: "function Fresh() { return <aside />; }",
                owner: { kind: "module", path: "app/new.tsx" },
                placement: { kind: "start" },
              },
            ],
            nodePairs: [],
          },
        ],
        fixture,
      ),
    );
    expect(textOf(outcome, "app/owned.tsx")).not.toContain("Child");
    expect(textOf(outcome, "app/new.tsx").indexOf("Fresh")).toBeLessThan(
      textOf(outcome, "app/new.tsx").indexOf("Existing"),
    );
    expectRoundTrip(outcome, fixture.sources);
  });

  test("an instance update carries a previous member module's flags to its other member modules", () => {
    const fixture = fixtureOf([
      {
        path: "app/owned.tsx",
        source:
          "export function Root() { return <p />; } export function Other() { return <b />; }",
      },
      { path: "app/new.tsx", source: "export function Existing() { return <div />; }" },
      { path: "app/side.tsx", source: "export function Side() { return <i />; }" },
    ]);
    const trusted = (path: string, source: string) =>
      issueTrustedNfOperandV1([normalize([{ path, source }]).files[0]!.nf.children[0]!]);
    // Trusted members: the root stays in `owned.tsx`, a new member lands in `new.tsx`.
    const update: NfOperationV1 = {
      kind: "instance.update",
      id: "i:example",
      previous: [{ member, target: rootHandle(fixture, "app/owned.tsx", "Root") }],
      next: [
        { member, source: trusted("app/owned.tsx", "export function Root() { return <h1 />; }") },
        {
          member: { key: "fresh", use: 0 },
          source: trusted("app/new.tsx", "function Fresh() { return <aside />; }"),
          owner: { kind: "module", path: "app/new.tsx" },
          placement: { kind: "start" },
        },
      ],
      nodePairs: [],
    };
    const caller = (path: string, tag: string): NfOperationV1 => ({
      kind: "jsx.property.set",
      target: handleOf(fixture, path, element(tag)),
      name: "title",
      valueExpression: '"caller"',
    });
    expect(applied(run([update], fixture)).verification).toBe("trusted");
    // Caller text in a module no member lives in: only that module is direct.
    const beside = applied(run([caller("app/side.tsx", "i"), update], fixture));
    expect(beside.verification).toBe("direct");
    expect(beside.directPaths).toEqual(["app/side.tsx"]);
    expect([...beside.trustedPaths!].sort()).toEqual(["app/new.tsx", "app/owned.tsx"]);
    expectRoundTrip(beside, fixture.sources);
    // Caller text a checked operation writes keeps its module out of directPaths, but not trusted.
    const text: NfOperationV1 = {
      kind: "jsx.content.set",
      target: handleOf(fixture, "app/side.tsx", element("i")),
      content: { kind: "text", text: "caller" },
    };
    const checked = applied(run([caller("app/new.tsx", "div"), text, update], fixture));
    expect(checked.verification).toBe("direct");
    expect(checked.directPaths).toEqual(["app/new.tsx"]);
    expect(checked.trustedPaths).toEqual(["app/owned.tsx"]);
    // Caller text in the previous member's module: that module's comments may land in the new
    // member's module, so it is direct too.
    const carried = applied(run([caller("app/owned.tsx", "b"), update], fixture));
    expect(carried.verification).toBe("direct");
    expect([...carried.directPaths!].sort()).toEqual(["app/new.tsx", "app/owned.tsx"]);
    expectRoundTrip(carried, fixture.sources);
  });

  test("only an exact host-issued operand makes an instance update covered", () => {
    const fixture = fixtureOf([
      { path: "app/owned.tsx", source: "export function Root() { return <p />; }" },
    ]);
    const next = normalize([
      { path: "app/owned.tsx", source: "export function Root() { return <h1 />; }" },
    ]).files[0]!.nf.children[0]!;
    const operand = issueTrustedNfOperandV1([next]);
    const operation = {
      kind: "instance.update" as const,
      id: "i:example",
      previous: [{ member, target: rootHandle(fixture, "app/owned.tsx", "Root") }],
      next: [{ member, source: operand }],
      nodePairs: [],
    };
    const covered = applied(run([operation], fixture));
    expect(covered.verification).toBe("trusted");
    expectRoundTrip(covered, fixture.sources);
    const copied = applied(
      run([{ ...operation, next: [{ member, source: { kind: "nf", nodes: [next] } }] }], fixture),
    );
    expect(copied.verification).toBe("direct");
  });

  test("a host-issued operand reading a name its new module does not bind asks to declare it", () => {
    const fixture = fixtureOf([
      { path: "app/owned.tsx", source: "export function Root() { return <p />; }" },
    ]);
    // Normalized beside its declaration, the operand reads `caption`, which `owned.tsx` lacks.
    const next = normalize([
      {
        path: "app/owned.tsx",
        source: 'const caption = "x";\nexport function Root() { return <h1>{caption}</h1>; }',
      },
    ]).files[0]!.nf.children[1]!;
    const outcome = refused(
      run(
        [
          {
            kind: "instance.update",
            id: "i:example",
            previous: [{ member, target: rootHandle(fixture, "app/owned.tsx", "Root") }],
            next: [{ member, source: issueTrustedNfOperandV1([next]) }],
            nodePairs: [],
          },
        ],
        fixture,
      ),
    );
    expect(outcome.diagnostic).toMatchObject({
      code: "KST_UNRESOLVED_IDENTIFIER",
      message: expect.stringContaining("unresolved identifier caption in an operand placed in"),
      repair: { id: "declare-element-reference", params: { name: "caption" } },
    });
  });

  test.each(["unique", "multiple", "other", "copied"])(
    "covered root props replacement requires its exact unique external mount: %s",
    (scenario) => {
      const fixture = fixtureOf([
        { path: "app/owned.tsx", source: "export function Root() { return <p />; }" },
        {
          path: "app/main.tsx",
          source: `import { Root } from "./owned"; export function Main() { return <main><Root />${scenario === "multiple" ? "<Root />" : ""}<aside /></main>; }`,
        },
      ]);
      const root = rootHandle(fixture, "app/owned.tsx", "Root");
      const next = normalize([
        { path: "app/owned.tsx", source: "export function Root() { return <h1 />; }" },
      ]).files[0]!.nf.children[0]!;
      const mount = handleOf(
        fixture,
        "app/main.tsx",
        scenario === "other" ? element("aside") : element("main"),
      );
      const main = fixture.project.files.find((file) => file.path === "app/main.tsx")!;
      const mounts: { node: NormNode; path: number[] }[] = [];
      const walk = (node: NormNode, path: number[]): void => {
        if (node.kind === "Element" && node.atoms[0] === "Root") mounts.push({ node, path });
        node.children.forEach((child, index) => walk(child, [...path, index]));
      };
      walk(main.nf, []);
      const target: NfNodeHandleV1 =
        scenario === "other"
          ? mount
          : { kind: "node", path: main.path, id: mounts[0]!.node.id, occurrence: mounts[0]!.path };
      const replacement = elementNode(scenario === "other" ? "aside" : "Root");
      const withAttribute: NfFragmentNodeV1 = {
        ...replacement,
        children: [
          {
            kind: "AttrList",
            atoms: [],
            children: [
              {
                kind: "Attr",
                atoms: ["title"],
                children: [{ kind: "StrLit", atoms: ["new"], children: [] }],
              },
            ],
          },
          ...replacement.children.slice(1),
        ],
      };
      const source =
        scenario === "copied"
          ? { kind: "nf" as const, nodes: [withAttribute] }
          : issueTrustedNfOperandV1([withAttribute]);
      const outcome = applied(
        run(
          [
            {
              kind: "instance.update",
              id: "i:example",
              previous: [{ member, target: root }],
              next: [{ member, source: issueTrustedNfOperandV1([next]) }],
              nodePairs: [],
            },
            { kind: "jsx.replace", target, source },
          ],
          fixture,
        ),
      );
      expect(outcome.verification).toBe(scenario === "unique" ? "trusted" : "direct");
      expectRoundTrip(outcome, fixture.sources);
    },
  );

  test("unique JSX query resolves aliases, excludes owned mounts and respects lexical shadowing", () => {
    const fixture = fixtureOf([
      { path: "app/owned.tsx", source: "export function Root() { return <Root />; }" },
      {
        path: "app/main.tsx",
        source:
          'import { Root as Alias } from "./owned"; export function Main() { return <Alias />; } function shadow(Alias: any) { return <Alias />; }',
      },
    ]);
    const target = rootHandle(fixture, "app/owned.tsx", "Root");
    const query = uniqueNfJsxReferenceV1({
      files: fixture.project.files,
      target,
      exclude: [target],
    });
    expect(query).toMatchObject({
      kind: "unique",
      target: { path: "app/main.tsx", occurrence: expect.any(Array) },
    });
    expect(uniqueNfJsxReferenceV1({ files: fixture.project.files, target }).kind).toBe("multiple");
    expect(
      uniqueNfJsxReferenceV1({
        files: fixture.project.files.filter((file) => file.path !== "app/main.tsx"),
        target,
        exclude: [target],
      }),
    ).toEqual({ kind: "none" });
  });

  test("the unique JSX query walks each module tree once, and only an edited module again", () => {
    const fixture = fixtureOf([
      { path: "app/owned.tsx", source: "export function Root() { return <p />; }" },
      {
        path: "app/main.tsx",
        source: 'import { Root } from "./owned"; export function Main() { return <Root />; }',
      },
    ]);
    const target = rootHandle(fixture, "app/owned.tsx", "Root");
    const walked = (run: () => void) => {
      let count = 0;
      const global = globalThis as { __karstWorkSinkV1?: unknown };
      global.__karstWorkSinkV1 = {
        count: (name: string, amount: number) => {
          if (name === "nf.jsx-reference.modules-walked") count += amount;
        },
        span: () => {},
        mark: () => {},
      };
      try {
        run();
      } finally {
        delete global.__karstWorkSinkV1;
      }
      return count;
    };
    const query = () =>
      expect(uniqueNfJsxReferenceV1({ files: fixture.project.files, target }).kind).toBe("unique");
    expect(walked(query)).toBe(2);
    expect(walked(query)).toBe(0);
    // A covered instance.update queries its root's mount over the working modules: the module it
    // rewrote is a new tree, the other is the observed one, already walked.
    const next = normalize([
      { path: "app/owned.tsx", source: "export function Root() { return <h1 />; }" },
    ]).files[0]!.nf.children[0]!;
    expect(
      walked(() =>
        applied(
          run(
            [
              {
                kind: "instance.update",
                id: "i:example",
                previous: [{ member, target }],
                next: [{ member, source: issueTrustedNfOperandV1([next]) }],
                nodePairs: [],
              },
            ],
            fixture,
          ),
        ),
      ),
    ).toBe(1);
  });
});

describe("tree-only application", () => {
  test("applyNfOperationTreesV1 leaves the trees and manifests the full run leaves, and records nothing", () => {
    const fixture = project();
    const operations: NfOperationV1[] = [
      {
        kind: "declaration.create",
        owner: { kind: "component", path: "app/main.tsx", name: "App" },
        placement: { kind: "start" },
        source: "const doubled = count() * 2;",
      },
      { kind: "module.create", path: "app/extra.ts" },
      {
        kind: "declaration.create",
        owner: { kind: "module", path: "app/extra.ts" },
        placement: { kind: "start" },
        source: "export const extra = 1;",
      },
    ];
    const full = applied(run(operations, fixture));
    const input = {
      catalogRecords: FIXTURE_CATALOG_RECORDS,
      files: fixture.project.files,
      operations,
    };
    const trees = applyNfOperationTreesV1(input);
    if (trees.kind !== "applied") throw new Error(JSON.stringify(trees));
    expect(trees.files.map((file) => [file.path, file.nf.id, file.imports])).toEqual(
      full.files.map((file) => [file.path, file.nf.id, file.imports]),
    );
    // An unchanged module is the observed file; a changed one carries no printed source.
    expect(trees.files.find((file) => file.path === "app/card.tsx")).toBe(
      fixture.project.files.find((file) => file.path === "app/card.tsx"),
    );
    expect(
      trees.files.find((file) => file.path === "app/main.tsx")!.sourceComments,
    ).toBeUndefined();
    // A refusal before printing refuses the same way.
    const refusing: NfOperationV1[] = [
      {
        kind: "declaration.create",
        owner: { kind: "module", path: "app/absent.ts" },
        placement: { kind: "start" },
        source: "export const x = 1;",
      },
    ];
    expect(applyNfOperationTreesV1({ ...input, operations: refusing })).toEqual(
      run(refusing, fixture),
    );
  });
});

describe("NF operations", () => {
  test("declaration.create inserts a component-scope declaration and keeps comments", () => {
    const fixture = project();
    const outcome = applied(
      run(
        [
          {
            kind: "declaration.create",
            owner: { kind: "component", path: "app/main.tsx", name: "App" },
            placement: {
              kind: "after",
              target: {
                kind: "declaration",
                scope: "component",
                path: "app/main.tsx",
                component: "App",
                name: "label",
              },
            },
            source: "const doubled = count() * 2;",
          },
        ],
        fixture,
      ),
    );
    expect(outcome.operations[0]!.status).toBe("created");
    const text = textOf(outcome, "app/main.tsx");
    expect(text).toContain("const doubled = count() * 2;");
    expect(text).toContain("// Leading note on App.");
    expect(text).toContain("// trailing note");
    expectRoundTrip(outcome, fixture.sources);
  });
});

const MAIN_PATH = "app/main.tsx";
const APP = { kind: "component", path: MAIN_PATH, name: "App" } as const;
const mainModule = { kind: "module", path: MAIN_PATH } as const;

function refused(
  outcome: NfOperationsOutcomeV1,
): Extract<NfOperationsOutcomeV1, { kind: "refused" }> {
  if (outcome.kind !== "refused") throw new Error("expected a refusal");
  return outcome;
}

function nodeOf(outcome: Applied, ref: { readonly path: string; readonly id: string }): NormNode {
  const file = outcome.files.find((entry) => entry.path === ref.path)!;
  const found: NormNode[] = [];
  const visit = (node: NormNode): void => {
    if (node.id === ref.id) found.push(node);
    node.children.forEach(visit);
  };
  visit(file.nf);
  return found[0]!;
}

describe("each operation applies and round-trips", () => {
  test("an operand's import type resolves against its own module outside app/", () => {
    const fixture = project(MAIN, [
      { path: "lib/types.ts", source: "export type Row = { id: string };\n" },
      { path: "lib/use.ts", source: "export const ready = true;\n" },
    ]);
    const outcome = applied(
      run(
        [
          {
            kind: "declaration.create",
            owner: { kind: "module", path: "lib/use.ts" },
            placement: { kind: "start" },
            source: 'export type Alias = import("./types").Row;',
          },
        ],
        fixture,
      ),
    );
    const use = outcome.files.find((file) => file.path === "lib/use.ts")!;
    const importTypes = (node: NormNode): NormNode[] => [
      ...(node.kind === "ImportType" ? [node] : []),
      ...node.children.flatMap(importTypes),
    ];
    expect(importTypes(use.nf).map((node) => node.atoms.slice(0, 2))).toEqual([
      ["project", "lib/types.ts"],
    ]);
    expect(textOf(outcome, "lib/use.ts")).toContain('export type Alias = import("./types").Row;');
    expectRoundTrip(outcome, fixture.sources);
  });

  test("module.create, module.import.ensure and declaration.create build a new module", () => {
    const fixture = project();
    const outcome = applied(
      run(
        [
          { kind: "module.create", path: "app/extra.tsx", as: "extra" },
          {
            kind: "module.import.ensure",
            module: { kind: "module", path: "app/extra.tsx" },
            binding: {
              kind: "project",
              declaration: {
                kind: "declaration",
                scope: "module",
                path: "app/util.ts",
                name: "helper",
              },
            },
          },
          {
            kind: "declaration.create",
            owner: { kind: "alias", name: "extra" },
            placement: { kind: "start" },
            source: "export function Extra() { return <p>{helper(1)}</p>; }",
            as: "decl",
          },
        ],
        fixture,
      ),
    );
    expect(outcome.operations.map((row) => row.status)).toEqual(["created", "created", "created"]);
    expect(outcome.aliases.extra).toEqual({ kind: "module", path: "app/extra.tsx" });
    expect(outcome.aliases.decl).toMatchObject({ kind: "node", path: "app/extra.tsx" });
    const extra = outcome.changed.find((entry) => entry.path === "app/extra.tsx")!;
    expect(extra.created).toBe(true);
    expect(extra.text).toContain('import { helper } from "./util";');
    expect(extra.text).toContain("export function Extra()");
    expect(outcome.changed.map((entry) => entry.path)).toEqual(["app/extra.tsx"]);
    expectRoundTrip(outcome, fixture.sources);
  });

  test("module.import.ensure reuses an equivalent binding", () => {
    const outcome = applied(
      run([
        {
          kind: "module.import.ensure",
          module: mainModule,
          binding: {
            kind: "project",
            declaration: {
              kind: "declaration",
              scope: "module",
              path: "app/util.ts",
              name: "helper",
            },
          },
        },
      ]),
    );
    expect(outcome.operations[0]!.status).toBe("unchanged");
    expect(outcome.changed).toEqual([]);
  });

  test("a component head import becomes a retained ImportDecl", () => {
    const fixture = project();
    const outcome = applied(
      run(
        [
          {
            kind: "module.import.ensure",
            module: mainModule,
            binding: { kind: "package", packageName: "@acme/ui", exportName: "Badge" },
          },
          {
            kind: "jsx.insert",
            parent: APP,
            placement: { kind: "first" },
            source: '<Badge tone="info">{label}</Badge>',
            as: "badge",
          },
          {
            kind: "jsx.insert",
            parent: APP,
            placement: { kind: "after", sibling: { kind: "alias", name: "badge" } },
            source: "<><hr /><br /></>",
          },
        ],
        fixture,
      ),
    );
    const text = textOf(outcome, MAIN_PATH);
    expect(text).toContain('import { Badge } from "@acme/ui";');
    expect(text.indexOf("<Badge")).toBeLessThan(text.indexOf("<hr"));
    expect(text.indexOf("<br")).toBeLessThan(text.indexOf("<Card"));
    expect(outcome.operations[2]!.refs).toHaveLength(1);
    const main = outcome.files.find((file) => file.path === MAIN_PATH)!;
    expect(
      main.nf.children.some((node) => node.kind === "ImportDecl" && node.atoms[1] === "@acme/ui"),
    ).toBe(true);
    expectRoundTrip(outcome, fixture.sources);
  });

  test("an ensured project type joins the same-target statement as a type binding", () => {
    const fixture = project();
    const outcome = applied(
      run(
        [
          {
            kind: "module.import.ensure",
            module: mainModule,
            binding: {
              kind: "project",
              declaration: {
                kind: "declaration",
                scope: "module",
                path: "app/util.ts",
                name: "Item",
              },
            },
          },
          {
            kind: "declaration.create",
            owner: mainModule,
            placement: { kind: "start" },
            source: 'const first: Item = { id: "1" };',
          },
        ],
        fixture,
      ),
    );
    expect(textOf(outcome, MAIN_PATH)).toContain('import { type Item, helper } from "./util";');
    expectRoundTrip(outcome, fixture.sources);
  });

  test("declaration.replace keeps leading comments and relocates inner ones as scoped notes", () => {
    const util = `// Formats a count.
export function helper(n: number): string {
  // inner note
  return String(n);
}
`;
    const fixture = project(MAIN, []);
    const sources = fixture.sources.map((file) =>
      file.path === "app/util.ts" ? { ...file, source: util } : file,
    );
    const withNote = { sources, project: normalize(sources) };
    const outcome = applied(
      run(
        [
          {
            kind: "declaration.replace",
            target: { kind: "declaration", scope: "module", path: "app/util.ts", name: "helper" },
            source: "export function helper(n: number): string { return `#${n}`; }",
          },
        ],
        withNote,
      ),
    );
    expect(outcome.operations[0]).toMatchObject({ status: "changed", commentsScoped: 1 });
    const text = textOf(outcome, "app/util.ts");
    expect(text.startsWith("// Formats a count.\nexport function helper")).toBe(true);
    expect(text.indexOf("// inner note")).toBeGreaterThan(text.indexOf("return `#${n}`"));
    expectRoundTrip(outcome, sources);
  });

  test("declaration.replace with identical code is unchanged", () => {
    const outcome = applied(
      run([
        {
          kind: "declaration.replace",
          target: { kind: "declaration", scope: "module", path: "app/util.ts", name: "helper" },
          source: "export function helper(n: number): string { return String(n); }",
        },
      ]),
    );
    expect(outcome.operations[0]!.status).toBe("unchanged");
    expect(outcome.changed).toEqual([]);
  });

  test("declaration.replace keeps category and names", () => {
    const target = {
      kind: "declaration",
      scope: "component",
      path: MAIN_PATH,
      component: "App",
      name: "label",
    } as const;
    expect(
      refused(run([{ kind: "declaration.replace", target, source: "let label = 'x';" }])).diagnostic
        .repair.params,
    ).toMatchObject({ reason: "declaration" });
    expect(
      refused(run([{ kind: "declaration.replace", target, source: "const caption = 'x';" }]))
        .diagnostic.code,
    ).toBe("KST_SOURCE_OPERATION_INAPPLICABLE");
    const fixture = project();
    const outcome = applied(
      run(
        [{ kind: "declaration.replace", target, source: "const label = `n=${count()}`;" }],
        fixture,
      ),
    );
    expect(textOf(outcome, MAIN_PATH)).toContain("const label = `n=${count()}`; // trailing note");
    expectRoundTrip(outcome, fixture.sources);
  });

  test("jsx.replace through a node handle drops a component head import that nothing uses", () => {
    const fixture = project();
    const outcome = applied(
      run(
        [
          {
            kind: "jsx.replace",
            target: handleOf(fixture, MAIN_PATH, element("Card")),
            source: "<em>{label}</em>",
          },
        ],
        fixture,
      ),
    );
    const main = outcome.files.find((file) => file.path === MAIN_PATH)!;
    expect(
      main.nf.children.some(
        (node) => node.kind === "ImportDecl" && node.atoms[1] === "app/card.tsx",
      ),
    ).toBe(false);
    expect(textOf(outcome, MAIN_PATH)).not.toContain('"./card"');
    expectRoundTrip(outcome, fixture.sources);
  });

  test("jsx.replace of a component's returned root uses the expression slot", () => {
    const fixture = project();
    const outcome = applied(
      run(
        [
          {
            kind: "jsx.replace",
            target: handleOf(fixture, MAIN_PATH, element("div")),
            source: "<section><Card title={label} /></section>",
          },
        ],
        fixture,
      ),
    );
    expect(textOf(outcome, MAIN_PATH)).toContain("<section>");
    expectRoundTrip(outcome, fixture.sources);
  });

  test("expression.replace through a node handle", () => {
    const fixture = project();
    const target = handleOf(
      fixture,
      MAIN_PATH,
      (node) => node.kind === "Binary" && node.atoms[0] === "+",
    );
    const outcome = applied(
      run([{ kind: "expression.replace", target, source: "count() * 10" }], fixture),
    );
    expect(textOf(outcome, MAIN_PATH)).toContain("{count() * 10}");
    const ref = outcome.operations[0]!.refs![0] as { path: string; id: string };
    expect(nodeOf(outcome, ref).atoms).toEqual(["*"]);
    expectRoundTrip(outcome, fixture.sources);
    expect(
      applied(run([{ kind: "expression.replace", target, source: "count() + 1" }], fixture))
        .operations[0]!.status,
    ).toBe("unchanged");
  });

  test("an NF fragment operand equals the TSX operand's result", () => {
    const tsx = applied(
      run([
        {
          kind: "jsx.insert",
          parent: APP,
          placement: { kind: "last" },
          source: "<footer>{label}</footer>",
        },
      ]),
    );
    const inserted = nodeOf(tsx, tsx.operations[0]!.refs![0] as NfNodeHandleV1);
    const nf = applied(
      run([
        {
          kind: "jsx.insert",
          parent: APP,
          placement: { kind: "last" },
          source: { kind: "nf", nodes: [inserted] },
        },
      ]),
    );
    expect(nf.changed[0]!.text).toBe(tsx.changed[0]!.text);
    expect(nf.changed[0]!.file.nf).toEqual(tsx.changed[0]!.file.nf);

    const declaration = applied(
      run([
        {
          kind: "declaration.create",
          owner: APP,
          placement: { kind: "start" },
          source: "const tag = 'x';",
        },
      ]),
    );
    const node = nodeOf(declaration, declaration.operations[0]!.refs![0] as NfNodeHandleV1);
    const fromNf = applied(
      run([
        {
          kind: "declaration.create",
          owner: APP,
          placement: { kind: "start" },
          source: { kind: "nf", nodes: [node] },
        },
      ]),
    );
    expect(fromNf.changed[0]!.file.nf).toEqual(declaration.changed[0]!.file.nf);
  });
});

describe("addressing", () => {
  test("a node handle whose id is absent refuses as stale with KST_SOURCE_TARGET_STALE", () => {
    const outcome = refused(
      run([
        {
          kind: "jsx.replace",
          target: { kind: "node", path: MAIN_PATH, id: "b3:00000000000000000000000000000000" },
          source: "<i />",
        },
      ]),
    );
    expect(outcome.diagnostic.code).toBe("KST_SOURCE_TARGET_STALE");
    expect(outcome.diagnostic.repair.params).toMatchObject({
      reason: "node-handle",
      path: MAIN_PATH,
      index: 0,
    });
  });

  test("a node handle matching several nodes refuses as ambiguous", () => {
    const fixture = project();
    const main = fixture.project.files.find((file) => file.path === MAIN_PATH)!;
    // App's body, `label`'s initializer `helper(count())`, its argument `count()`, that call's callee.
    const count = main.nf.children.find((node) => node.kind === "ComponentDecl")!.children[2]!
      .children[1]!.children[2]!.children[2]!.children[0]!;
    expect(count.kind).toBe("Ident");
    const outcome = refused(
      run(
        [
          {
            kind: "expression.replace",
            target: { kind: "node", path: MAIN_PATH, id: count.id },
            source: "total",
          },
        ],
        fixture,
      ),
    );
    expect(outcome.diagnostic.code).toBe("KST_EDIT_OPERATION_REFUSED");
    expect(outcome.diagnostic.repair.params).toEqual({ reason: "ambiguous-node", path: MAIN_PATH });
  });

  test("a node replaced earlier in the batch cannot be targeted again", () => {
    const fixture = project();
    const card = handleOf(fixture, MAIN_PATH, element("Card"));
    const outcome = refused(
      run(
        [
          { kind: "jsx.replace", target: card, source: "<em />" },
          { kind: "jsx.replace", target: card, source: "<b />" },
        ],
        fixture,
      ),
    );
    expect(outcome.index).toBe(1);
    expect(outcome.diagnostic.code).toBe("KST_SOURCE_OPERATION_INAPPLICABLE");
  });

  test("a node handle survives earlier insertions", () => {
    const fixture = project();
    const span = handleOf(fixture, MAIN_PATH, element("span"));
    const outcome = applied(
      run(
        [
          { kind: "jsx.insert", parent: APP, placement: { kind: "first" }, source: "<hr />" },
          { kind: "jsx.replace", target: span, source: "<strong>{count()}</strong>" },
        ],
        fixture,
      ),
    );
    const text = textOf(outcome, MAIN_PATH);
    expect(text).toContain("<strong>");
    expect(text).not.toContain("<span>");
    expectRoundTrip(outcome, fixture.sources);
  });

  test("text-position handles refuse in NF operations", () => {
    const address = refused(
      run([{ kind: "jsx.replace", target: "b3:9eeb:app/main.tsx#App:s3", source: "<i />" }]),
    );
    expect(address.diagnostic.repair.params).toEqual({ reason: "text-handle", path: MAIN_PATH });
    const expression = refused(
      run([
        {
          kind: "expression.replace",
          target: {
            kind: "expression",
            path: MAIN_PATH,
            sourceHash: "b3:00",
            start: 1,
            end: 2,
            expressionKind: "Identifier",
          } as never,
          source: "1",
        },
      ]),
    );
    expect(expression.diagnostic.repair.params).toEqual({ reason: "text-handle", path: MAIN_PATH });
  });

  test("aliases are kind-checked and must be defined earlier", () => {
    expect(
      refused(
        run([{ kind: "jsx.replace", target: { kind: "alias", name: "missing" }, source: "<i />" }]),
      ).diagnostic.repair.params,
    ).toMatchObject({ reason: "alias" });
    expect(
      refused(
        run([
          { kind: "module.create", path: "app/x.tsx", as: "x" },
          { kind: "jsx.replace", target: { kind: "alias", name: "x" }, source: "<i />" },
        ]),
      ).index,
    ).toBe(1);
  });
});

describe("names and capture", () => {
  test("declaration.create refuses a name bound in its owner", () => {
    const outcome = refused(
      run([
        {
          kind: "declaration.create",
          owner: APP,
          placement: { kind: "start" },
          source: "const label = 1;",
        },
      ]),
    );
    expect(outcome.diagnostic.repair.params).toEqual({ reason: "name-collision", path: MAIN_PATH });
    expect(
      refused(
        run([
          {
            kind: "declaration.create",
            owner: mainModule,
            placement: { kind: "start" },
            source: "const Card = 1;",
          },
        ]),
      ).diagnostic.repair.params,
    ).toMatchObject({ reason: "name-collision" });
  });

  test("declaration.create refuses to capture reads that resolve elsewhere", () => {
    const outcome = refused(
      run([
        {
          kind: "declaration.create",
          owner: APP,
          placement: { kind: "start" },
          source: "const helper = (n: number) => `${n}`;",
        },
      ]),
    );
    expect(outcome.diagnostic.repair.params).toEqual({ reason: "capture", path: MAIN_PATH });
    const global = refused(
      run([
        {
          kind: "declaration.create",
          owner: { kind: "module", path: "app/util.ts" },
          placement: { kind: "start" },
          source: "const String = (n: number) => `${n}`;",
        },
      ]),
    );
    expect(global.diagnostic.repair.params).toEqual({ reason: "capture", path: "app/util.ts" });
  });

  test("a declaration may bind an unbound read inserted earlier in the batch", () => {
    const fixture = project();
    const footer = elementNode("footer", [{ kind: "Ident", atoms: ["total"], children: [] }]);
    const outcome = applied(
      run(
        [
          {
            kind: "jsx.insert",
            parent: APP,
            placement: { kind: "last" },
            source: { kind: "nf", nodes: [footer] },
          },
          {
            kind: "declaration.create",
            owner: APP,
            placement: {
              kind: "after",
              target: {
                kind: "declaration",
                scope: "component",
                path: MAIN_PATH,
                component: "App",
                name: "label",
              },
            },
            source: "const total = count() * 2;",
          },
        ],
        fixture,
      ),
    );
    expect(textOf(outcome, MAIN_PATH)).toContain("{total}");
    expectRoundTrip(outcome, fixture.sources);
  });

  test("module.import.ensure refuses a local bound in the module or shadowing a global it reads", () => {
    expect(
      refused(
        run([
          {
            kind: "module.import.ensure",
            module: mainModule,
            binding: { kind: "package", packageName: "@acme/ui", exportName: "label" },
          },
        ]),
      ).diagnostic.repair.params,
    ).toEqual({ reason: "name-collision", path: MAIN_PATH });
    expect(
      refused(
        run([
          {
            kind: "module.import.ensure",
            module: { kind: "module", path: "app/util.ts" },
            binding: { kind: "package", packageName: "@acme/ui", exportName: "String" },
          },
        ]),
      ).diagnostic.repair.params,
    ).toEqual({ reason: "name-collision", path: "app/util.ts" });
    expect(
      refused(
        run([
          {
            kind: "module.import.ensure",
            module: mainModule,
            binding: { kind: "package", packageName: "./ui", exportName: "Badge" },
          },
        ]),
      ).diagnostic.code,
    ).toBe("KST_SOURCE_REQUEST_INVALID");
  });

  test.each([null, undefined])(
    "declaration.create refuses placement %s as a request shape",
    (placement) => {
      const outcome = refused(
        run([
          {
            kind: "declaration.create",
            owner: mainModule,
            placement: placement as unknown as Extract<
              NfOperationV1,
              { kind: "declaration.create" }
            >["placement"],
            source: "const z = 1;",
          },
        ]),
      );
      expect(outcome.diagnostic).toMatchObject({
        code: "KST_SOURCE_REQUEST_INVALID",
        repair: { params: { reason: "request-shape", field: "placement" } },
      });
    },
  );

  test("module.create refuses an existing or ambiguous path", () => {
    expect(
      refused(run([{ kind: "module.create", path: MAIN_PATH }])).diagnostic.repair.params,
    ).toEqual({ reason: "name-collision", path: MAIN_PATH });
    expect(
      refused(run([{ kind: "module.create", path: "app/util.tsx" }])).diagnostic.repair.params,
    ).toMatchObject({ reason: "name-collision" });
    expect(refused(run([{ kind: "module.create", path: "../x.tsx" }])).diagnostic.code).toBe(
      "KST_SOURCE_REQUEST_INVALID",
    );
    const empty = refused(run([{ kind: "module.create", path: "app/empty.tsx" }]));
    expect(empty.index).toBe(0);
    expect(empty.diagnostic.repair.params).toMatchObject({ reason: "empty-module" });
  });
});

describe("class declarations", () => {
  const SHAPES = `export class Shape {
  area(): number {
    return 0;
  }
}

export function largest(shapes: Shape[]): Shape | undefined {
  return shapes[0];
}

export function fetched(): Response | undefined {
  return undefined;
}
`;
  const shapes = () => project(MAIN, [{ path: "app/shapes.ts", source: SHAPES }]);
  const shape = {
    kind: "declaration",
    scope: "module",
    path: "app/shapes.ts",
    name: "Shape",
  } as const;
  const module = { kind: "module", path: "app/shapes.ts" } as const;

  test("declaration.replace keeps a class a class", () => {
    const fixture = shapes();
    const outcome = applied(
      run(
        [
          {
            kind: "declaration.replace",
            target: shape,
            source: "export class Shape { area(): number { return 1; } }",
          },
        ],
        fixture,
      ),
    );
    expect(textOf(outcome, "app/shapes.ts")).toContain("    return 1;");
    expectRoundTrip(outcome, fixture.sources);
    expect(
      refused(
        run(
          [
            {
              kind: "declaration.replace",
              target: shape,
              source: "export function Shape(): number { return 1; }",
            },
          ],
          fixture,
        ),
      ).diagnostic.repair.params,
    ).toMatchObject({ reason: "declaration" });
  });

  test("declaration.create of a class refuses to capture a type read that resolves elsewhere", () => {
    const fixture = shapes();
    expect(
      refused(
        run(
          [
            {
              kind: "declaration.create",
              owner: module,
              placement: { kind: "start" },
              source: "class Response {}",
            },
          ],
          fixture,
        ),
      ).diagnostic.repair.params,
    ).toEqual({ reason: "capture", path: "app/shapes.ts" });
    const outcome = applied(
      run(
        [
          {
            kind: "declaration.create",
            owner: module,
            placement: { kind: "after", target: shape },
            source: "export class Circle extends Shape {}",
          },
        ],
        fixture,
      ),
    );
    expect(textOf(outcome, "app/shapes.ts")).toContain("export class Circle extends Shape {}");
    expectRoundTrip(outcome, fixture.sources);
  });

  test("declaration.remove of a class still read as a type refuses", () => {
    const fixture = shapes();
    expect(
      refused(run([{ kind: "declaration.remove", target: shape }], fixture)).diagnostic.code,
    ).toBe("KST_REMOVED_MEMBER_STILL_REFERENCED");
  });
});

describe("operand shape", () => {
  test("operands follow the structural rules", () => {
    expect(
      refused(
        run([
          {
            kind: "declaration.create",
            owner: APP,
            placement: { kind: "start" },
            source: "const a = 1; const b = 2;",
          },
        ]),
      ).diagnostic.repair.params,
    ).toMatchObject({ reason: "declaration" });
    expect(
      refused(
        run([
          {
            kind: "jsx.insert",
            parent: APP,
            placement: { kind: "last" },
            source: "<a /><b />",
            as: "two",
          },
        ]),
      ).diagnostic.repair.params,
    ).toMatchObject({ reason: "jsx-form" });
    const fixture = project();
    const card = handleOf(fixture, MAIN_PATH, element("Card"));
    expect(
      refused(run([{ kind: "jsx.replace", target: card, source: "<a /><b />" }], fixture))
        .diagnostic.repair.params,
    ).toMatchObject({ reason: "jsx-form" });
    const sum = handleOf(fixture, MAIN_PATH, (node) => node.kind === "Binary");
    expect(
      refused(run([{ kind: "expression.replace", target: sum, source: "1), (2" }], fixture))
        .diagnostic.repair.params,
    ).toMatchObject({ reason: "expression" });
  });

  test("a batch refuses whole", () => {
    const outcome = refused(
      run([
        { kind: "jsx.insert", parent: APP, placement: { kind: "last" }, source: "<hr />" },
        {
          kind: "declaration.create",
          owner: APP,
          placement: { kind: "start" },
          source: "const label = 1;",
        },
      ]),
    );
    expect(outcome.index).toBe(1);
  });
});

describe("comments", () => {
  test("an operand comment refuses rather than being dropped", () => {
    expect(
      refused(
        run([
          {
            kind: "jsx.insert",
            parent: APP,
            placement: { kind: "last" },
            source: "<p>{/* note */}</p>",
          },
        ]),
      ).diagnostic.repair.params,
    ).toEqual({ reason: "comment-placement", path: MAIN_PATH });
  });

  test("replacing code that holds a comment refuses comment-placement", () => {
    const main = MAIN.replace("helper(count())", "helper(/* n */ count())");
    const fixture = project(main);
    const call = handleOf(
      fixture,
      MAIN_PATH,
      (node) => node.kind === "Call" && node.children[0]?.atoms[0] === "helper",
    );
    expect(
      refused(
        run([{ kind: "expression.replace", target: call, source: "String(count())" }], fixture),
      ).diagnostic.repair.params,
    ).toEqual({ reason: "comment-placement", path: MAIN_PATH });
  });

  test("a result can be edited again without losing its comments", () => {
    const fixture = project();
    const first = applied(
      run(
        [{ kind: "jsx.insert", parent: APP, placement: { kind: "first" }, source: "<hr />" }],
        fixture,
      ),
    );
    const second = applied(
      applyNfOperationsV1({
        catalogRecords: FIXTURE_CATALOG_RECORDS,
        files: first.files,
        operations: [
          {
            kind: "declaration.create",
            owner: APP,
            placement: { kind: "start" },
            source: "const tag = 'x';",
          },
        ],
      }),
    );
    const text = textOf(second, MAIN_PATH);
    expect(text).toContain("// Leading note on App.");
    expect(text).toContain("// trailing note");
    expect(text).toContain("<hr />");
    expectRoundTrip(second, fixture.sources);
  });

  test("a file whose comments cannot be authenticated refuses when edited", () => {
    const fixture = project();
    const files = fixture.project.files.map((file) =>
      file.path === MAIN_PATH ? { ...file } : file,
    );
    expect(
      refused(
        applyNfOperationsV1({
          catalogRecords: FIXTURE_CATALOG_RECORDS,
          files,
          operations: [
            {
              kind: "jsx.insert",
              parent: APP,
              placement: { kind: "first" },
              source: { kind: "nf", nodes: [elementNode("hr")] },
            },
          ],
        }),
      ).diagnostic.repair.params,
    ).toEqual({ reason: "comment-placement", path: MAIN_PATH });
  });
});

describe("inputs", () => {
  test("the observed project is not modified", () => {
    const fixture = project();
    const before = fixture.project.files.map((file) => ({
      file,
      nf: file.nf,
      imports: [...file.imports],
    }));
    applied(
      run(
        [
          {
            kind: "module.import.ensure",
            module: mainModule,
            binding: { kind: "package", packageName: "@acme/ui", exportName: "Badge" },
          },
          { kind: "jsx.insert", parent: APP, placement: { kind: "first" }, source: "<Badge />" },
        ],
        fixture,
      ),
    );
    fixture.project.files.forEach((file, index) => {
      expect(file).toBe(before[index]!.file);
      expect(file.nf).toBe(before[index]!.nf);
      expect(file.imports).toEqual(before[index]!.imports);
    });
  });
});

describe("review regressions", () => {
  test("a declaration does not capture an inserted read of a library global", () => {
    const outcome = refused(
      run([
        {
          kind: "jsx.insert",
          parent: APP,
          placement: { kind: "last" },
          source: "<p>{String(count())}</p>",
        },
        {
          kind: "declaration.create",
          owner: APP,
          placement: { kind: "start" },
          source: "const String = (n: number) => 'captured';",
        },
      ]),
    );
    expect(outcome.index).toBe(1);
    expect(outcome.diagnostic.repair.params).toEqual({ reason: "capture", path: MAIN_PATH });
  });

  const OTHER = `import { helper } from "./util";
function Other() {
  return <p>{helper(1)}</p>;
}
export default function App() {
  return <div><Other /></div>;
}
`;
  const renameHelper = {
    kind: "module.import.ensure",
    module: mainModule,
    binding: {
      kind: "project",
      declaration: { kind: "declaration", scope: "module", path: "app/util.ts", name: "helper" },
      localName: "h",
    },
  } as const;

  test("a renamed import cannot be shadowed by a declaration of its local", () => {
    const fixture = project(OTHER);
    const tsx = refused(
      run(
        [
          renameHelper,
          {
            kind: "declaration.create",
            owner: APP,
            placement: { kind: "start" },
            source: "const helper = (n: number) => 'local';",
          },
          {
            kind: "jsx.insert",
            parent: APP,
            placement: { kind: "last" },
            source: "<span>{h(3)}</span>",
          },
        ],
        fixture,
      ),
    );
    expect(tsx.index).toBe(1);
    expect(tsx.diagnostic.repair.params).toEqual({ reason: "name-collision", path: MAIN_PATH });
    const spelled = refused(
      run(
        [
          renameHelper,
          {
            kind: "jsx.insert",
            parent: APP,
            placement: { kind: "last" },
            source: "<span>{helper(1)}{h(2)}</span>",
          },
        ],
        fixture,
      ),
    );
    expect(spelled.diagnostic.repair.params).toMatchObject({ reason: "alias" });
    expect(spelled.diagnostic.message).toContain("requested as h");
    const arrow = elementNode("span", [
      {
        kind: "Call",
        atoms: [],
        children: [
          {
            kind: "Arrow",
            atoms: [],
            children: [
              {
                kind: "ParamList",
                atoms: [],
                children: [{ kind: "Param", atoms: ["helper"], children: [MISSING, MISSING] }],
              },
              MISSING,
              {
                kind: "Call",
                atoms: [],
                children: [
                  { kind: "Ident", atoms: ["h"], children: [] },
                  MISSING,
                  { kind: "NumLit", atoms: ["1"], children: [] },
                ],
              },
              MISSING,
            ],
          },
          MISSING,
          { kind: "NumLit", atoms: ["0"], children: [] },
        ],
      },
    ]);
    expect(
      refused(
        run(
          [
            renameHelper,
            {
              kind: "jsx.insert",
              parent: APP,
              placement: { kind: "last" },
              source: { kind: "nf", nodes: [arrow] },
            },
          ],
          fixture,
        ),
      ).diagnostic.repair.params,
    ).toMatchObject({ reason: "alias" });
    const local = {
      kind: "VarDecl",
      atoms: ["const"],
      children: [
        { kind: "Ident", atoms: ["helper"], children: [] },
        { kind: "Missing", atoms: [], children: [] },
        { kind: "StrLit", atoms: ["local"], children: [] },
        MISSING,
      ],
    } as const;
    const nf = refused(
      run(
        [
          renameHelper,
          {
            kind: "declaration.create",
            owner: APP,
            placement: { kind: "start" },
            source: { kind: "nf", nodes: [local] },
          },
          {
            kind: "jsx.insert",
            parent: APP,
            placement: { kind: "last" },
            source: "<span>{h(3)}</span>",
          },
        ],
        fixture,
      ),
    );
    expect(nf.index).toBe(1);
    expect(nf.diagnostic.repair.params).toMatchObject({ reason: "alias" });
  });

  test("an import whose existing local a module binding shadows is not reused", () => {
    const shadowed = OTHER.replace(
      "return <div><Other /></div>;",
      "const helper = 1;\n  return <div><Other />{helper}</div>;",
    );
    const outcome = refused(
      run(
        [
          renameHelper,
          {
            kind: "jsx.insert",
            parent: APP,
            placement: { kind: "last" },
            source: "<span>{h(3)}</span>",
          },
        ],
        project(shadowed),
      ),
    );
    expect(outcome.index).toBe(0);
    expect(outcome.diagnostic.repair.params).toMatchObject({ reason: "import-binding" });
  });

  test("an untrusted NF operand is validated directly", () => {
    const cardHandle = { kind: "component", path: "app/card.tsx", name: "Card" } as const;
    const member = elementNode("b", [
      {
        kind: "Member",
        atoms: ["title"],
        children: [{ kind: "Ident", atoms: ["props"], children: [] }],
      },
    ]);
    expect(
      refused(
        run([
          {
            kind: "jsx.insert",
            parent: cardHandle,
            placement: { kind: "last" },
            source: { kind: "nf", nodes: [member] },
          },
        ]),
      ).diagnostic.repair.params,
    ).toEqual({ reason: "unsupported-construct", path: "app/card.tsx" });
    const unresolved = elementNode("b", [{ kind: "Ident", atoms: ["nowhere"], children: [] }]);
    const unresolvedFixture = project();
    const unresolvedOutcome = refused(
      run(
        [
          {
            kind: "jsx.insert",
            parent: APP,
            placement: { kind: "last" },
            source: { kind: "nf", nodes: [unresolved] },
          },
        ],
        unresolvedFixture,
      ),
    );
    expect(unresolvedOutcome.index).toBe(0);
    expect(unresolvedOutcome.diagnostic.code).toBe("KST_UNRESOLVED_IDENTIFIER");
    const fixture = project();
    const util = fixture.project.files.find((file) => file.path === "app/util.ts")!;
    const { exported: _exported, ...unexported } = util.nf.children[0]!;
    expect(
      refused(
        run(
          [
            {
              kind: "declaration.replace",
              target: { kind: "declaration", scope: "module", path: "app/util.ts", name: "helper" },
              source: { kind: "nf", nodes: [unexported] },
            },
          ],
          fixture,
        ),
      ).diagnostic.code,
    ).toBe("KST_UNRESOLVED_IMPORT");
  });

  test("a raw NF operand with an unknown kind or bad local shape refuses at intake", () => {
    const ident = (name: string): NfFragmentNodeV1 => ({
      kind: "Ident",
      atoms: [name],
      children: [],
    });
    const missing: NfFragmentNodeV1 = { kind: "Missing", atoms: [], children: [] };
    const bogus = {
      kind: "Bogus",
      atoms: [],
      children: [ident("x")],
    } as unknown as NfFragmentNodeV1;
    const cases: readonly [NfFragmentNodeV1, string][] = [
      [
        { kind: "VarDecl", atoms: ["const"], children: [ident("t"), missing, bogus, missing] },
        "KST_MALFORMED_WIRE_INPUT: bad child 2 (Bogus) for VarDecl",
      ],
      [bogus, "KST_MALFORMED_WIRE_INPUT: unknown kind Bogus"],
      [
        {
          kind: "VarDecl",
          atoms: ["const"],
          children: [ident("t"), missing, { kind: "Call", atoms: [], children: [] }, missing],
        },
        "KST_MALFORMED_WIRE_INPUT: bad child count for Call: 0",
      ],
      [
        {
          kind: "VarDecl",
          atoms: ["const"],
          children: [
            ident("t"),
            missing,
            { kind: "Ident", atoms: [1], children: [] } as unknown as NfFragmentNodeV1,
            missing,
          ],
        },
        "a raw NF node is { kind, atoms: string[], children }",
      ],
    ];
    for (const [node, message] of cases) {
      const outcome = refused(
        run([
          {
            kind: "declaration.create",
            owner: APP,
            placement: { kind: "start" },
            source: { kind: "nf", nodes: [node] },
          },
        ]),
      );
      expect(outcome.diagnostic.code).toBe("KST_EDIT_OPERATION_REFUSED");
      expect(outcome.diagnostic.message).toBe(`KST_EDIT_OPERATION_REFUSED: ${message}`);
      expect(outcome.diagnostic.repair).toEqual({
        id: "fix-nf-operation",
        params: { reason: "unsupported-construct", path: "app/main.tsx" },
      });
    }
  });

  test("only host-issued fill fragments skip verification", () => {
    const hr = elementNode("hr");
    const plain = applied(
      run([
        {
          kind: "jsx.insert",
          parent: APP,
          placement: { kind: "last" },
          source: { kind: "nf", nodes: [hr] },
        },
      ]),
    );
    expect(plain.verification).toBe("direct");
    const issued = issueTrustedNfOperandV1([hr]);
    const fixture = project();
    const trusted = applied(
      run(
        [{ kind: "jsx.insert", parent: APP, placement: { kind: "last" }, source: issued }],
        fixture,
      ),
    );
    expect(trusted.verification).toBe("trusted");
    expect(trusted.changed[0]!.file.nf).toEqual(plain.changed[0]!.file.nf);
    expectRoundTrip(trusted, fixture.sources);
    const forged = applied(
      run([
        {
          kind: "jsx.insert",
          parent: APP,
          placement: { kind: "last" },
          source: { ...(issued as Exclude<typeof issued, string>) },
        },
      ]),
    );
    expect(forged.verification).toBe("direct");
    const mixed = applied(
      run([
        { kind: "jsx.insert", parent: APP, placement: { kind: "last" }, source: issued },
        { kind: "jsx.insert", parent: APP, placement: { kind: "first" }, source: "<br />" },
      ]),
    );
    expect(mixed.verification).toBe("direct");
    expect(applied(run([])).verification).toBe("none");
  });

  test("a batch of operand-free removals is checked and its exact outcome kept", () => {
    const fixture = project();
    const removal: NfOperationV1 = {
      kind: "jsx.remove",
      target: handleOf(fixture, MAIN_PATH, element("span")),
    };
    const checked = applied(run([removal], fixture));
    expect(checked.verification).toBe("checked");
    expect(isKeptNfOutcomeV1(checked)).toBe(true);
    expect(isTrustedNfOutcomeV1(checked)).toBe(false);
    expectRoundTrip(checked, fixture.sources);
    // A copy carries the field but is not the executor's outcome.
    expect(isKeptNfOutcomeV1({ ...checked })).toBe(false);
    // Caller text beside the removal makes the batch `direct`.
    const withText = applied(
      run(
        [
          removal,
          { kind: "jsx.insert", parent: APP, placement: { kind: "last" }, source: "<br />" },
        ],
        fixture,
      ),
    );
    expect(withText.verification).toBe("direct");
    expect(isKeptNfOutcomeV1(withText)).toBe(false);
    // An assembly record (outside the set) does too.
    const recorded = applied(
      run(
        [
          {
            kind: "module.assembly.set",
            module: { kind: "module", path: "app/util.ts" },
            record: assemblyRecordFixture("a:checked"),
          },
        ],
        fixture,
      ),
    );
    expect(recorded.verification).toBe("direct");
    // A trusted outcome is kept as well.
    const trusted = applied(
      run(
        [
          {
            kind: "jsx.insert",
            parent: APP,
            placement: { kind: "last" },
            source: issueTrustedNfOperandV1([elementNode("hr")]),
          },
        ],
        fixture,
      ),
    );
    expect(isKeptNfOutcomeV1(trusted)).toBe(true);
    expect(isKeptNfOutcomeV1({ ...trusted })).toBe(false);
  });

  test("printProject with default arguments keeps the comments of a trusted outcome file", () => {
    const fixture = project();
    const outcome = applied(
      run(
        [
          {
            kind: "jsx.insert",
            parent: APP,
            placement: { kind: "last" },
            source: issueTrustedNfOperandV1([elementNode("hr")]),
          },
        ],
        fixture,
      ),
    );
    expect(outcome.verification).toBe("trusted");
    const file = outcome.changed[0]!.file;
    const text = printProject(
      { files: [file], autofixCount: 0, rewrites: [], classDegrades: [] },
      new Set(outcome.files.map((entry) => entry.path)),
    )[0]!.text;
    expect(text).toContain("// trailing note");
    // The outcome's own text is spliced: the authored line beside the insert keeps its bytes.
    expect(outcome.changed[0]!.text).toContain("      <span>{count() + 1}</span>\n      <hr />\n");
  });

  test("an ensured import that nothing reads is created as a type binding and matches normalization", () => {
    const fixture = project();
    const outcome = applied(
      run(
        [
          {
            kind: "module.import.ensure",
            module: mainModule,
            binding: { kind: "package", packageName: "@acme/ui", exportName: "Badge" },
          },
        ],
        fixture,
      ),
    );
    expect(outcome.operations[0]!.status).toBe("created");
    expect(textOf(outcome, MAIN_PATH)).toContain(
      'import { helper } from "./util";\nimport { type Badge } from "@acme/ui";\n',
    );
    expectRoundTrip(outcome, fixture.sources);
  });

  test("an ensured import that an inserted read keeps reports created", () => {
    const fixture = project();
    const outcome = applied(
      run(
        [
          {
            kind: "module.import.ensure",
            module: mainModule,
            binding: { kind: "package", packageName: "@acme/ui", exportName: "Badge" },
          },
          { kind: "jsx.insert", parent: APP, placement: { kind: "last" }, source: "<Badge />" },
        ],
        fixture,
      ),
    );
    expect(outcome.operations[0]!.status).toBe("created");
    expectRoundTrip(outcome, fixture.sources);
  });

  test("a trusted fill that reads a destination parameter is refused", () => {
    const memberRead = elementNode("b", [
      {
        kind: "Member",
        atoms: ["title"],
        children: [{ kind: "Ident", atoms: ["props"], children: [] }],
      },
    ]);
    const outcome = refused(
      run([
        {
          kind: "jsx.insert",
          parent: { kind: "component", path: "app/card.tsx", name: "Card" },
          placement: { kind: "last" },
          source: issueTrustedNfOperandV1([memberRead]),
        },
      ]),
    );
    expect(outcome.diagnostic.code).toBe("KST_EDIT_OPERATION_REFUSED");
    expect(outcome.diagnostic.repair.params).toMatchObject({
      reason: "unsupported-construct",
      path: "app/card.tsx",
    });
  });

  test("a trusted fill that reads a body local and a known global stays trusted", () => {
    const fixture = project();
    const outcome = applied(
      run(
        [
          {
            kind: "jsx.insert",
            parent: APP,
            placement: { kind: "last" },
            source: issueTrustedNfOperandV1([
              elementNode("b", [
                { kind: "Ident", atoms: ["label"], children: [] },
                { kind: "Ident", atoms: ["undefined"], children: [] },
              ]),
            ]),
          },
        ],
        fixture,
      ),
    );
    expect(outcome.verification).toBe("trusted");
    expectRoundTrip(outcome, fixture.sources);
  });

  test("a trusted fill with an unresolved read is refused as normalization would", () => {
    const outcome = refused(
      run([
        {
          kind: "jsx.insert",
          parent: APP,
          placement: { kind: "last" },
          source: issueTrustedNfOperandV1([
            elementNode("b", [{ kind: "Ident", atoms: ["nowhere"], children: [] }]),
          ]),
        },
      ]),
    );
    expect(outcome.index).toBe(0);
    expect(outcome.diagnostic.code).toBe("KST_UNRESOLVED_IDENTIFIER");
  });

  test("a trusted fragment used to replace a declaration is verified", () => {
    const fixture = project();
    const util = fixture.project.files.find((file) => file.path === "app/util.ts")!.nf.children[0]!;
    const unexported = issueTrustedNfOperandV1([
      { ...(util as NfFragmentNodeV1), exported: undefined },
    ]);
    // Only verification sees that main.tsx's import of helper no longer resolves.
    const outcome = refused(
      run(
        [
          {
            kind: "declaration.replace",
            target: { kind: "declaration", scope: "module", path: "app/util.ts", name: "helper" },
            source: unexported,
          },
        ],
        fixture,
      ),
    );
    expect(outcome.diagnostic.code).toBe("KST_UNRESOLVED_IMPORT");
  });

  test("a value import that becomes a component head reuses its static-import row", () => {
    const main = MAIN.replace("// trailing note", "// trailing note\n  const C = Card;").replace(
      "<Card title={label} />",
      "<C title={label} />",
    );
    const fixture = project(main);
    const outcome = applied(
      run(
        [
          {
            kind: "jsx.insert",
            parent: APP,
            placement: { kind: "last" },
            source: '<Card title="x" />',
          },
        ],
        fixture,
      ),
    );
    expect(textOf(outcome, MAIN_PATH)).not.toContain("import {}");
    expectRoundTrip(outcome, fixture.sources);
  });

  test("removing the last read of a retained type import matches normalization", () => {
    const main = MAIN.replace(
      'import { helper } from "./util";',
      'import { helper } from "./util";\nimport type { Item } from "./util";',
    ).replace("// Leading note", 'const first: Item = { id: "1" };\n\n// Leading note');
    const fixture = project(main);
    const outcome = applied(
      run(
        [
          {
            kind: "declaration.replace",
            target: { kind: "declaration", scope: "module", path: MAIN_PATH, name: "first" },
            source: 'const first = { id: "1" };',
          },
        ],
        fixture,
      ),
    );
    expectRoundTrip(outcome, fixture.sources);
  });

  test("expression.replace refuses a binding position", () => {
    const fixture = project(MAIN.replace("const label =", "const unused = 1;\n  const label ="));
    const binding = handleOf(
      fixture,
      MAIN_PATH,
      (node) => node.kind === "Ident" && node.atoms[0] === "unused",
    );
    for (const source of [
      "label",
      { kind: "nf", nodes: [{ kind: "Ident", atoms: ["renamed"], children: [] }] },
    ] as const) {
      const outcome = refused(
        run([{ kind: "expression.replace", target: binding, source }], fixture),
      );
      expect(outcome.diagnostic.code).toBe("KST_SOURCE_OPERATION_INAPPLICABLE");
      expect(outcome.diagnostic.repair.params).toMatchObject({ reason: "expression" });
    }
  });

  test("a declaration in a function body cannot collide with its parameters", () => {
    const main = MAIN.replace(
      "export default function App() {",
      "export default function App() {\n  function f(n: number) {\n    return n;\n  }",
    );
    const fixture = project(main);
    const block = handleOf(
      fixture,
      MAIN_PATH,
      (node) =>
        node.kind === "Block" &&
        node.children.length === 1 &&
        node.children[0]!.kind === "Return" &&
        node.children[0]!.children[0]?.atoms[0] === "n",
    );
    expect(
      refused(
        run(
          [
            {
              kind: "declaration.create",
              owner: block,
              placement: { kind: "start" },
              source: "const n = 2;",
            },
          ],
          fixture,
        ),
      ).diagnostic.repair.params,
    ).toEqual({ reason: "name-collision", path: MAIN_PATH });
  });
});

describe("a free read that cold normalization supplies an import for", () => {
  // `helper` is a value app/util.ts exports; `untrack` and `Show` are known Solid exports.
  const UNIMPORTED = MAIN.replace('import { createSignal } from "solid-js";\n', "")
    .replace('import { helper } from "./util";\n', "")
    .replace("const [count, setCount] = createSignal(0);", "const count = () => 1;")
    .replace("helper(count())", "String(count())");
  const reads = [
    {
      source: "<p>{helper(2)}</p>",
      candidate: "./util#helper",
      name: "helper",
      ensure: {
        kind: "project",
        declaration: { kind: "declaration", scope: "module", path: "app/util.ts", name: "helper" },
      },
    },
    {
      source: "<p>{untrack(count)}</p>",
      candidate: "solid-js#untrack",
      name: "untrack",
      ensure: { kind: "package", packageName: "solid-js", exportName: "untrack" },
    },
    {
      source: "<Show when={count() > 1}>x</Show>",
      candidate: "solid-js#Show",
      name: "Show",
      ensure: { kind: "package", packageName: "solid-js", exportName: "Show" },
    },
  ] as const;

  test.each(reads)(
    "$name refuses KST_UNRESOLVED_IMPORT at its operation, as cold normalization refuses the print",
    (read) => {
      const fixture = project(UNIMPORTED);
      const insert = {
        kind: "jsx.insert",
        parent: APP,
        placement: { kind: "last" },
        source: read.source,
      } as const;
      const outcome = refused(
        run(
          [
            { kind: "jsx.insert", parent: APP, placement: { kind: "first" }, source: "<hr />" },
            insert,
          ],
          fixture,
        ),
      );
      expect(outcome.index).toBe(1);
      expect(outcome.diagnostic).toMatchObject({
        code: "KST_UNRESOLVED_IMPORT",
        repair: {
          id: "fix-import",
          params: { name: read.name, candidates: [read.candidate], candidateFile: MAIN_PATH },
        },
      });
      // Cold normalization of the source the edit would print refuses with the same repair.
      const printed = fixture.sources
        .find((file) => file.path === MAIN_PATH)!
        .source.replace("</div>", `  ${read.source}\n    </div>`);
      expect(() =>
        normalize(
          fixture.sources.map((file) =>
            file.path === MAIN_PATH ? { ...file, source: printed } : file,
          ),
        ),
      ).toThrow(
        expect.objectContaining({
          code: "KST_UNRESOLVED_IMPORT",
          repair: expect.objectContaining({
            params: expect.objectContaining({ name: read.name, candidates: [read.candidate] }),
          }),
        }),
      );
      // The repair: ensuring the candidate import first applies the edit.
      const repaired = applied(
        run(
          [{ kind: "module.import.ensure", module: mainModule, binding: read.ensure }, insert],
          fixture,
        ),
      );
      expect(repaired.operations[0]!.status).toBe("created");
      expectRoundTrip(repaired, fixture.sources);
    },
  );

  // #1243: a read nothing binds and no global table admits refuses at the operation that inserted it.
  test("an inserted read nothing binds refuses KST_UNRESOLVED_IDENTIFIER at its operation", () => {
    const outcome = refused(
      run(
        [
          { kind: "jsx.insert", parent: APP, placement: { kind: "first" }, source: "<hr />" },
          { kind: "jsx.insert", parent: APP, placement: { kind: "last" }, source: "<p>{zz}</p>" },
        ],
        project(UNIMPORTED),
      ),
    );
    expect(outcome.index).toBe(1);
    expect(outcome.diagnostic).toMatchObject({
      code: "KST_UNRESOLVED_IDENTIFIER",
      repair: { id: "declare-element-reference", params: { name: "zz", candidateFile: MAIN_PATH } },
    });
  });

  // #1243: the pre-check drops a free read of a global as cold normalization does, on the union of
  // every table that admits one, whatever module the read is in. `process` is outside
  // `isKnownGlobal` (the relaxed ambient table and the Node server tier admit it); `escape` only the
  // Node server tier admits.
  test.each(["process", "escape"])(
    "a value the batch newly exports named like the global %s applies where a module reads it free",
    (name) => {
      const late = { path: "app/late.ts", source: `export const late = () => ${name};\n` };
      const fixture = project(MAIN, [late]);
      const outcome = applied(
        run(
          [
            {
              kind: "declaration.create",
              owner: { kind: "module", path: "app/util.ts" },
              placement: { kind: "start" },
              source: `export const ${name} = 1;`,
            },
          ],
          fixture,
        ),
      );
      expect(outcome.changed.map((entry) => entry.path)).toEqual(["app/util.ts"]);
      expectRoundTrip(outcome, fixture.sources);
      const sources = fixture.sources.map((file) =>
        file.path === "app/util.ts" ? { ...file, source: textOf(outcome, "app/util.ts") } : file,
      );
      for (const cold of [
        normalize(sources),
        normalizeProjectModulesSync(sources, {
          catalogRecords: FIXTURE_CATALOG_RECORDS,
          admitsVehicleSpecifier: () => true,
          programAmbient: { modulePaths: new Set([late.path]), names: relaxedAmbientNames() },
        }),
      ]) {
        expect(cold.files.find((file) => file.path === late.path)!.imports).toEqual([]);
      }
    },
  );

  const CHECKS = "nf.operations.imported-reads.modules-checked";
  const createInUtil = (source: string): NfOperationV1 => ({
    kind: "declaration.create",
    owner: { kind: "module", path: "app/util.ts" },
    placement: { kind: "start" },
    source,
  });

  // Normalization never accepts a free read nothing binds (KST_UNRESOLVED_IDENTIFIER), so the basis is built by
  // dropping `widget`'s declaration from a normalized `app/late.ts`: its read of `widget` is left
  // free, as in a module accepted before the name was exported.
  test("a batch that newly exports a name refuses an unchanged module's free read of it KST_UNRESOLVED_IMPORT", () => {
    const late = {
      path: "app/late.ts",
      source: "const widget = () => 1;\nexport const late = () => widget();\n",
    };
    const fixture = project(MAIN, [late]);
    const files = fixture.project.files.map((file) =>
      file.path === late.path
        ? { ...file, nf: assignIdsSync({ ...file.nf, children: file.nf.children.slice(1) }) }
        : file,
    );
    let outcome: NfOperationsOutcomeV1 | undefined;
    const checks = counted(CHECKS, () => {
      outcome = applyNfOperationsV1({
        catalogRecords: FIXTURE_CATALOG_RECORDS,
        files,
        operations: [createInUtil("export const widget = 2;")],
      });
    });
    // Modules are checked in path order: `app/card.tsx`, reading no new name, is skipped, and
    // `app/late.ts` is checked and refuses before `app/main.tsx` and `app/util.ts` are reached.
    expect(checks).toBe(1);
    expect(refused(outcome!).diagnostic).toMatchObject({
      code: "KST_UNRESOLVED_IMPORT",
      repair: {
        id: "fix-import",
        params: { name: "widget", candidates: ["./util#widget"], candidateFile: late.path },
      },
    });
  });

  // An unbound component tag is a reference site, so a module whose tag names a new export is
  // checked as before. Cold normalization offers a project export only to a free read, never to
  // a tag (`decideKnownImportRewrites` skips a project export name), so the check applies the
  // batch, as the full walk did. The basis drops `Widget`'s declaration from a normalized module.
  test("an unchanged module's unbound component tag of a new export is checked and applies", () => {
    const late = {
      path: "app/late.tsx",
      source:
        "function Widget() {\n  return <p />;\n}\n\nexport function Late() {\n  return <Widget />;\n}\n",
    };
    const fixture = project(MAIN, [late]);
    const files = fixture.project.files.map((file) =>
      file.path === late.path
        ? { ...file, nf: assignIdsSync({ ...file.nf, children: file.nf.children.slice(1) }) }
        : file,
    );
    let outcome: NfOperationsOutcomeV1 | undefined;
    const checks = counted(CHECKS, () => {
      outcome = applyNfOperationsV1({
        catalogRecords: FIXTURE_CATALOG_RECORDS,
        files,
        operations: [
          {
            kind: "declaration.create",
            owner: { kind: "module", path: "app/card.tsx" },
            placement: { kind: "start" },
            source: "export function Widget() {\n  return <hr />;\n}",
          },
        ],
      });
    });
    // `app/card.tsx` (changed) and `app/late.tsx` (its tag); not `app/main.tsx` or `app/util.ts`.
    expect(checks).toBe(2);
    expect(applied(outcome!).changed.map((entry) => entry.path)).toEqual(["app/card.tsx"]);
  });

  test("an unchanged module with no free read of a new name is not checked", () => {
    const fixture = project();
    let outcome: NfOperationsOutcomeV1 | undefined;
    expect(
      counted(CHECKS, () => (outcome = run([createInUtil("export const fresh = 2;")], fixture))),
    ).toBe(1);
    expect(applied(outcome!).changed.map((entry) => entry.path)).toEqual(["app/util.ts"]);
  });
});

/** `run`'s total of the work counter `name`. */
function counted(name: string, run: () => void): number {
  let count = 0;
  const global = globalThis as { __karstWorkSinkV1?: unknown };
  global.__karstWorkSinkV1 = {
    count: (counter: string, amount: number) => {
      if (counter === name) count += amount;
    },
    span: () => {},
    mark: () => {},
  };
  try {
    run();
  } finally {
    delete global.__karstWorkSinkV1;
  }
  return count;
}

describe("the classification check of unchanged modules", () => {
  const CHECKS = "nf.operations.reclassify.modules-checked";
  const server = {
    path: "app/server.ts",
    source:
      'export async function fetchX(id: string) {\n  "use server";\n  return id;\n}\n\n' +
      "export const other = 1;\n",
  };
  const hop = { path: "app/hop.ts", source: 'export { fetchX } from "./server";\n' };
  const load = {
    path: "app/load.ts",
    source:
      'import { query } from "@solidjs/router";\nimport { fetchX } from "./hop";\n\n' +
      'export const load = query(fetchX, "load");\n',
  };
  // Imports the changed module, but not the name whose classification changed.
  const bystander = {
    path: "app/bystander.ts",
    source: 'import { other } from "./server";\n\nexport const twice = other * 2;\n',
  };
  const unserve = (
    sources: ProjectSource,
    basis: (project: NormProject) => NormProject = (project) => project,
  ) => {
    const fixture = { sources, project: basis(normalize(sources)) };
    return () =>
      run(
        [
          {
            kind: "declaration.replace",
            target: handleOf(fixture, server.path, (node) => node.kind === "FuncDecl"),
            source: "export async function fetchX(id: string) {\n  return id;\n}",
          },
        ],
        fixture,
      );
  };

  test("a surface change re-checks an unchanged importer through a re-export and rewrites its kind", () => {
    let outcome: NfOperationsOutcomeV1 | undefined;
    const apply = unserve([server, hop, load, bystander]);
    // The re-export and its importer; not the module importing `other`.
    expect(counted(CHECKS, () => (outcome = apply()))).toBe(2);
    const { changed } = applied(outcome!);
    expect(changed.map((entry) => entry.path)).toEqual([load.path, server.path]);
    const rewritten = changed.find((entry) => entry.path === load.path)!;
    expect(rewritten.text).toBe(load.source);
    expect(rewritten.file.nf.children.map((node) => node.kind)).toContain("RouterClientQueryDecl");
  });

  // The bystander's basis already holds a kind mismatch (its server query written as a client
  // query), which the full walk would refuse KST_UNSUPPORTED_SOURCE_FORM; the batch does not reach it, so it applies.
  test("a module importing nothing the delta names is not checked", () => {
    const mismatched = {
      path: bystander.path,
      source:
        'import { query } from "@solidjs/router";\nimport { other } from "./server";\n\n' +
        'async function local(): Promise<number> {\n  "use server";\n  return other;\n}\n\n' +
        'export const q = query(local, "q");\n',
    };
    const clientQuery = (project: NormProject): NormProject => ({
      ...project,
      files: project.files.map((file) =>
        file.path !== mismatched.path
          ? file
          : {
              ...file,
              nf: assignIdsSync({
                ...file.nf,
                children: file.nf.children.map((statement) =>
                  statement.kind === "RouterServerQueryDecl"
                    ? { ...statement, kind: "RouterClientQueryDecl" }
                    : statement,
                ),
              }),
            },
      ),
    });
    const basis = clientQuery(normalize([server, mismatched]));
    const nfAt = (path: string) => basis.files.find((file) => file.path === path)?.nf;
    expect(() =>
      checkModuleDataClassificationV1(mismatched.path, nfAt(mismatched.path)!, nfAt),
    ).toThrow(expect.objectContaining({ code: "KST_UNSUPPORTED_SOURCE_FORM" }));
    let outcome: NfOperationsOutcomeV1 | undefined;
    const apply = unserve([server, mismatched], clientQuery);
    expect(counted(CHECKS, () => (outcome = apply()))).toBe(0);
    expect(applied(outcome!).changed.map((entry) => entry.path)).toEqual([server.path]);
  });
});

describe("import statements are NF nodes", () => {
  const labelTarget = {
    kind: "declaration",
    scope: "component",
    path: MAIN_PATH,
    component: "App",
    name: "label",
  } as const;
  const withMain = (main: string) => project(main);
  const ensure = (
    binding: Extract<NfOperationV1, { kind: "module.import.ensure" }>["binding"],
  ): NfOperationV1 => ({ kind: "module.import.ensure", module: mainModule, binding });

  test("ensure merges into the statement of the same target", () => {
    const fixture = project();
    const outcome = applied(
      run(
        [ensure({ kind: "package", packageName: "solid-js", exportName: "createMemo" })],
        fixture,
      ),
    );
    expect(outcome.operations[0]!.status).toBe("created");
    const text = textOf(outcome, MAIN_PATH);
    // Nothing reads `createMemo`: it merges as a type binding.
    expect(text).toContain(
      'import { type createMemo, createSignal } from "solid-js";\nimport { Card } from "./card";',
    );
    expectRoundTrip(outcome, fixture.sources);
  });

  test("namespace ensure reuses a binding and remaps requested JSX heads", () => {
    const fixture = withMain(
      'import * as ui from "ui-kit"; export function App() { return <ui.Card />; }',
    );
    const binding = {
      kind: "package",
      packageName: "ui-kit",
      exportName: "*",
      localName: "UI",
    } as const;
    const outcome = applied(
      run(
        [
          ensure(binding),
          ensure(binding),
          { kind: "jsx.insert", parent: APP, placement: { kind: "last" }, source: "<UI.Button />" },
        ],
        fixture,
      ),
    );
    expect(outcome.operations.map((operation) => operation.status)).toEqual([
      "unchanged",
      "unchanged",
      "created",
    ]);
    expect(textOf(outcome, MAIN_PATH)).toContain('import * as ui from "ui-kit";');
    expect(textOf(outcome, MAIN_PATH)).toContain("<ui.Button />");
    expectRoundTrip(outcome, fixture.sources);
  });

  test.each([false, true])(
    "namespace ensure creates a separate statement and derives its members in a new module: %s",
    (newModule) => {
      const fixture = withMain(
        'import { Button } from "ui-kit"; export function App() { return <Button />; }',
      );
      const path = newModule ? "app/extra.tsx" : MAIN_PATH;
      const outcome = applied(
        run(
          [
            ...(newModule ? [{ kind: "module.create" as const, path }] : []),
            {
              kind: "module.import.ensure",
              module: { kind: "module", path },
              binding: { kind: "package", packageName: "ui-kit", exportName: "*", localName: "UI" },
            },
            ...(newModule
              ? [
                  {
                    kind: "declaration.create" as const,
                    owner: { kind: "module" as const, path },
                    placement: { kind: "start" as const },
                    source: "export function Extra() { return <UI.Card />; }",
                  },
                ]
              : [
                  {
                    kind: "jsx.insert" as const,
                    parent: APP,
                    placement: { kind: "last" as const },
                    source: "<UI.Card />",
                  },
                ]),
          ],
          fixture,
        ),
      );
      expect(textOf(outcome, path)).toContain('import * as UI from "ui-kit";');
      expect(
        outcome.files
          .find((file) => file.path === path)!
          .nf.children.find((node) => node.kind === "NamespaceImportDecl"),
      ).toMatchObject({ atoms: ["package", "ui-kit", "value", "UI", "Card"] });
      expectRoundTrip(outcome, fixture.sources);
    },
  );

  test("ensure appends a statement when the same-target one is `import type` or a re-export", () => {
    const typed = withMain(
      MAIN.replace(
        'import { helper } from "./util";',
        'import { helper } from "./util";\nimport type { Item } from "./util";',
      ).replace("const label = helper(count());", "const label = String(count());"),
    );
    const removedHelper = applied(
      run(
        [
          ensure({
            kind: "project",
            declaration: {
              kind: "declaration",
              scope: "module",
              path: "app/util.ts",
              name: "helper",
            },
          }),
        ],
        typed,
      ),
    );
    // The value statement is still there: ensure reuses its local.
    expect(removedHelper.operations[0]!.status).toBe("unchanged");
    const typeOnly = withMain(
      MAIN.replace(
        'import { helper } from "./util";',
        'import type { Item } from "./util";',
      ).replace("const label = helper(count());", "const label = String(count());"),
    );
    const appended = applied(
      run(
        [
          ensure({
            kind: "project",
            declaration: {
              kind: "declaration",
              scope: "module",
              path: "app/util.ts",
              name: "helper",
            },
          }),
        ],
        typeOnly,
      ),
    );
    expect(textOf(appended, MAIN_PATH)).toContain(
      'import type { Item } from "./util";\nimport { type helper } from "./util";\n\n',
    );
    expectRoundTrip(appended, typeOnly.sources);
    const reexport = withMain(
      `${MAIN.replace('import { helper } from "./util";\n', "").replace(
        "const label = helper(count());",
        "const label = String(count());",
      )}export { helper } from "./util";\n`,
    );
    const beside = applied(
      run(
        [
          ensure({
            kind: "project",
            declaration: {
              kind: "declaration",
              scope: "module",
              path: "app/util.ts",
              name: "helper",
            },
          }),
        ],
        reexport,
      ),
    );
    const text = textOf(beside, MAIN_PATH);
    expect(text).toContain(
      'import { Card } from "./card";\nimport { type helper } from "./util";\n',
    );
    expect(text).toContain('export { helper } from "./util";');
    expectRoundTrip(beside, reexport.sources);
  });

  test("removing the last use removes the binding, and the statement when it was the last", () => {
    const shared = withMain(
      MAIN.replace(
        'import { createSignal } from "solid-js";',
        'import { createMemo, createSignal } from "solid-js";',
      ).replace(
        "const label = helper(count());",
        "const label = createMemo(() => helper(count()))();",
      ),
    );
    const binding = applied(
      run(
        [
          {
            kind: "declaration.replace",
            target: labelTarget,
            source: "const label = helper(count());",
          },
        ],
        shared,
      ),
    );
    expect(textOf(binding, MAIN_PATH)).toContain('import { createSignal } from "solid-js";');
    expectRoundTrip(binding, shared.sources);
    const fixture = project();
    const statement = applied(
      run(
        [
          {
            kind: "declaration.replace",
            target: labelTarget,
            source: "const label = String(count());",
          },
        ],
        fixture,
      ),
    );
    expect(textOf(statement, MAIN_PATH)).not.toContain('"./util"');
    expect(statement.changed[0]!.file.imports.map((row) => row.local)).toEqual([
      "createSignal",
      "Card",
    ]);
    expectRoundTrip(statement, fixture.sources);
  });

  test("an unused authored import survives an unrelated edit", () => {
    const fixture = withMain(
      MAIN.replace(
        'import { helper } from "./util";',
        'import { helper } from "./util";\nimport type { Item } from "./util";\nimport { untrack } from "solid-js";',
      ),
    );
    const outcome = applied(
      run(
        [{ kind: "jsx.insert", parent: APP, placement: { kind: "last" }, source: "<hr />" }],
        fixture,
      ),
    );
    const text = textOf(outcome, MAIN_PATH);
    expect(text).toContain(
      'import type { Item } from "./util";\nimport { untrack } from "solid-js";',
    );
    expectRoundTrip(outcome, fixture.sources);
  });

  test("comments on a removed statement become notes at its place", () => {
    const fixture = withMain(
      MAIN.replace(
        'import { helper } from "./util";',
        '// about util\nimport { helper } from "./util"; // why util',
      ),
    );
    const outcome = applied(
      run(
        [
          {
            kind: "declaration.replace",
            target: labelTarget,
            source: "const label = String(count());",
          },
        ],
        fixture,
      ),
    );
    const text = textOf(outcome, MAIN_PATH);
    expect(text).not.toContain('"./util"');
    expect(text.indexOf("// about util")).toBeGreaterThan(text.indexOf('from "./card"'));
    expect(text).toContain("// why util");
    expect(
      outcome.changed[0]!.file.sourceComments!.rows.filter((row) => row.placement === "scoped"),
    ).toHaveLength(2);
    expectRoundTrip(outcome, fixture.sources);
  });

  test("namespace import members follow JSX member heads the batch adds and removes", () => {
    const main =
      'import * as UI from "ui-kit";\nexport function App() {\n  return <div><UI.Button /><UI.Card /></div>;\n}\n';
    const fixture = withMain(main);
    const removed = applied(
      run(
        [
          {
            kind: "jsx.replace",
            target: handleOf(fixture, MAIN_PATH, element("UI.Card")),
            source: "<hr />",
          },
        ],
        fixture,
      ),
    );
    expect(removed.changed[0]!.file.nf.children[0]).toMatchObject({
      kind: "NamespaceImportDecl",
      atoms: ["package", "ui-kit", "value", "UI", "Button"],
    });
    expectRoundTrip(removed, fixture.sources);
    const added = applied(
      run(
        [{ kind: "jsx.insert", parent: APP, placement: { kind: "last" }, source: "<UI.Badge />" }],
        fixture,
      ),
    );
    expect(added.changed[0]!.file.nf.children[0]).toMatchObject({
      kind: "NamespaceImportDecl",
      atoms: ["package", "ui-kit", "value", "UI", "Badge", "Button", "Card"],
    });
    expectRoundTrip(added, fixture.sources);
  });

  test("a created collection declaration imports its marker from karst/db", () => {
    const strip = (node: NormNode): NfFragmentNodeV1 => ({
      kind: node.kind,
      atoms: node.atoms,
      children: node.children.map(strip),
      ...(node.exported === true ? { exported: true as const } : {}),
    });
    const declared = normalize([
      {
        path: "app/x.ts",
        source:
          'import { collection } from "karst/db";\nexport const Todos = collection("todos", { title: { type: "text", required: true } });\n',
      },
    ]).files[0]!.nf.children.find((node) => node.kind === "VarDecl")!;
    const collectionNode = strip(declared);
    const fixture = project();
    const outcome = applied(
      run(
        [
          { kind: "module.create", path: "app/todos.ts" },
          {
            kind: "declaration.create",
            owner: { kind: "module", path: "app/todos.ts" },
            placement: { kind: "start" },
            source: { kind: "nf", nodes: [collectionNode] },
          },
        ],
        fixture,
      ),
    );
    const text = textOf(outcome, "app/todos.ts");
    expect(text).toContain('import { collection } from "karst/db";');
    expectRoundTrip(outcome, fixture.sources);
  });
});

describe("collection declarations stay canonical", () => {
  const SCHEMA = {
    path: "app/schema.ts",
    source:
      'import { collection } from "karst/db";\n' +
      'export const People = collection("people", { name: { type: "text" } }, { title: "name" });\n',
  };
  const options = (node: NormNode) =>
    node.kind === "ObjectLit" &&
    node.children.length === 1 &&
    node.children[0]!.kind === "Prop" &&
    node.children[0]!.atoms[0] === "title";
  const strip = (node: NormNode): NfFragmentNodeV1 => ({
    kind: node.kind,
    atoms: node.atoms,
    children: node.children.map(strip),
    ...(node.exported === true ? { exported: true as const } : {}),
  });
  /** An NF operand for `export const Tags = collection("tags", { label: … }, <options>)`. */
  const tags = (optionsNode: NfFragmentNodeV1): NfFragmentNodeV1 => {
    const declared = strip(
      normalize([
        {
          path: "app/x.ts",
          source:
            'import { collection } from "karst/db";\n' +
            'export const Tags = collection("tags", { label: { type: "text" } }, { title: "label" });\n',
        },
      ]).files[0]!.nf.children.find((node) => node.kind === "VarDecl")!,
    );
    const call = declared.children[2]!;
    return {
      ...declared,
      children: declared.children.map((child, index) =>
        index !== 2
          ? child
          : {
              ...call,
              children: call.children.map((operand, at) => (at === 2 ? optionsNode : operand)),
            },
      ),
    };
  };
  const SCHEMA_MODULE = { kind: "module", path: "app/schema.ts" } as const;

  test("an operation that leaves a non-canonical collection declaration refuses coded", () => {
    const fixture = project(MAIN, [SCHEMA]);
    // An empty options object would print as `collection(n, f, {})`, which reparses without it.
    const outcome = refused(
      run(
        [
          {
            kind: "expression.replace",
            target: handleOf(fixture, "app/schema.ts", options),
            source: "{}",
          },
        ],
        fixture,
      ),
    );
    expect(outcome.diagnostic.code).toBe("KST_EDIT_OPERATION_REFUSED");
    expect(outcome.diagnostic.repair.params).toMatchObject({
      reason: "unsupported-construct",
      path: "app/schema.ts",
    });
    const declared = refused(
      run(
        [
          {
            kind: "declaration.create",
            owner: SCHEMA_MODULE,
            placement: { kind: "start" },
            source: { kind: "nf", nodes: [tags({ kind: "ObjectLit", atoms: [], children: [] })] },
          },
        ],
        fixture,
      ),
    );
    expect(declared.diagnostic.code).toBe("KST_EDIT_OPERATION_REFUSED");
    for (const refusal of [outcome, declared])
      expect(refusal.diagnostic.message).toContain("collection declaration must be canonical");
  });

  test("canonical collection declarations apply and round-trip", () => {
    const fixture = project(MAIN, [SCHEMA]);
    const target = handleOf(fixture, "app/schema.ts", options);
    expect(
      applied(run([{ kind: "expression.replace", target, source: '{ title: "name" }' }], fixture))
        .operations[0]!.status,
    ).toBe("unchanged");
    for (const optionsNode of [
      { kind: "Missing", atoms: [], children: [] },
      {
        kind: "ObjectLit",
        atoms: [],
        children: [
          {
            kind: "Prop",
            atoms: ["title"],
            children: [{ kind: "StrLit", atoms: ["label"], children: [] }],
          },
        ],
      },
    ] as const) {
      const outcome = applied(
        run(
          [
            {
              kind: "declaration.create",
              owner: SCHEMA_MODULE,
              placement: { kind: "start" },
              source: { kind: "nf", nodes: [tags(optionsNode)] },
            },
          ],
          fixture,
        ),
      );
      expect(textOf(outcome, "app/schema.ts").includes('{ title: "label" });')).toBe(
        optionsNode.kind === "ObjectLit",
      );
      expectRoundTrip(outcome, fixture.sources);
    }
  });

  // #1075: a text operand resolves `collection` through the module's imports, as normalization does.
  test("a text collection declaration lowers to a CollectionDecl through the module's import", () => {
    const NAMESPACE = {
      path: "app/schema.ts",
      source:
        'import * as db from "karst/db";\n' +
        'export const People = db.collection("people", { name: { type: "text" } });\n',
    };
    for (const [schema, callee] of [
      [SCHEMA, "collection"],
      [NAMESPACE, "db.collection"],
    ] as const) {
      const fixture = project(MAIN, [schema]);
      const outcome = applied(
        run(
          [
            {
              kind: "declaration.create",
              owner: SCHEMA_MODULE,
              placement: { kind: "start" },
              source: `export const Tags = ${callee}("tags", { label: { type: "text" } });`,
            },
          ],
          fixture,
        ),
      );
      const declared = outcome.changed[0]!.file.nf.children.find(
        (node) => node.kind === "VarDecl",
      )!;
      expect(declared.children[2]!.kind).toBe("CollectionDecl");
      expectRoundTrip(outcome, fixture.sources);
    }
    const fixture = project(MAIN, [SCHEMA]);
    const outcome = refused(
      run(
        [
          {
            kind: "declaration.create",
            owner: SCHEMA_MODULE,
            placement: { kind: "start" },
            source: 'export const Tags = collection("tags", { label: { type: "text" } }, {});',
          },
        ],
        fixture,
      ),
    );
    expect(outcome.diagnostic.message).toContain("collection declaration must be canonical");
    for (const source of [
      'export const Tags = collection("tags", { label: { type: "colour" } });',
      'export let Tags = collection("tags", { label: { type: "text" } });',
    ]) {
      const invalid = refused(
        run(
          [
            {
              kind: "declaration.create",
              owner: SCHEMA_MODULE,
              placement: { kind: "start" },
              source,
            },
          ],
          fixture,
        ),
      );
      expect(invalid.diagnostic.code, source).toBe("KST_COLLECTION_DECLARATION_NOT_REPRESENTABLE");
    }
  });
});

describe("removal operations", () => {
  const routedNormalize = (files: ProjectSource): NormProject =>
    normalizeProjectModulesSync(files, {
      catalogRecords: FIXTURE_CATALOG_RECORDS,
      admitsVehicleSpecifier: () => true,
      authorImportableMembership: new Map([["karst/catalog", new Set(["AppNav"])]]),
    });
  const PAGE = { kind: "component", path: "src/Page.tsx", name: "Page" } as const;
  const routedApp = (rows: string) => ({
    path: "src/App.tsx",
    source:
      'import { createRouter } from "@solidjs/router";\n' +
      'import { Shell } from "./Shell";\nimport { Page } from "./Page";\nimport { Other } from "./Other";\n' +
      "export function App() { return <h1>Landing</h1>; }\n" +
      `export const Router = createRouter({ routes: [{ component: Shell, children: [{ path: "/", component: App }, ${rows}] }] });\n`,
  });
  const ITEMS =
    '[{ label: "Home", href: "/" }, { label: "Page", href: "/page" }, { label: "Other", href: "/other" }]';
  const routed = (
    rows = '{ path: "/page", component: Page }, { path: "/other", component: Other }',
    items = ITEMS,
    prelude = "",
  ) => {
    const sources = [
      routedApp(rows),
      {
        path: "src/Shell.tsx",
        source:
          `import { AppNav } from "karst/catalog";\n${prelude}` +
          `function ShellNav() { return <AppNav title="App" items={${items}} currentPath={() => "/"} />; }\n` +
          "export function Shell(props: { children?: any }) { return <div><ShellNav /><main>{props.children}</main></div>; }\n",
      },
      { path: "src/Page.tsx", source: "export function Page() { return <p>Page</p>; }\n" },
      { path: "src/Other.tsx", source: "export function Other() { return <p>Other</p>; }\n" },
    ];
    return { sources, project: routedNormalize(sources) };
  };
  /** Each changed module normalizes back from its printed text, without the removed modules. */
  const expectRemovedRoundTrip = (outcome: Applied, sources: ProjectSource): void => {
    const texts = new Map(sources.map((file) => [file.path, file.source]));
    for (const path of outcome.removed ?? []) texts.delete(path);
    for (const changed of outcome.changed) texts.set(changed.path, changed.text);
    const again = routedNormalize([...texts].map(([path, source]) => ({ path, source })));
    for (const changed of outcome.changed)
      expect(again.files.find((file) => file.path === changed.path)!.nf).toEqual(changed.file.nf);
  };

  test("route.remove removes the route, its link and the page import, and leaves the others", () => {
    const fixture = routed();
    const outcome = applied(run([{ kind: "route.remove", component: PAGE }], fixture));
    expect(outcome.operations[0]!.status).toBe("changed");
    const app = textOf(outcome, "src/App.tsx");
    expect(app).not.toContain("Page");
    expect(app).toContain('import { Other } from "./Other";');
    expect(app).toContain('path: "/other", component: Other');
    const shell = textOf(outcome, "src/Shell.tsx");
    expect(shell).not.toContain('"/page"');
    expect(shell).toContain('{ label: "Home", href: "/" }');
    expect(shell).toContain('{ label: "Other", href: "/other" }');
    expectRemovedRoundTrip(outcome, fixture.sources);
  });

  test("route.remove keeps the links when the row has no path of its own or another row keeps its path", () => {
    for (const rows of [
      '{ component: Page }, { path: "/other", component: Other }',
      '{ path: "/page", component: Page }, { path: "/page", component: Other }',
    ]) {
      const fixture = routed(rows);
      const outcome = applied(run([{ kind: "route.remove", component: PAGE }], fixture));
      expect(outcome.changed.map((file) => file.path)).toEqual(["src/App.tsx"]);
      expect(textOf(outcome, "src/App.tsx")).toContain("component: Other");
      expectRemovedRoundTrip(outcome, fixture.sources);
    }
  });

  test("route.remove refuses KST_REMOVAL_LEAVES_DEPENDENTS menu when the menu cannot be read", () => {
    const fixture = routed(undefined, "LINKS", `const LINKS = ${ITEMS};\n`);
    expect(
      refused(run([{ kind: "route.remove", component: PAGE }], fixture)).diagnostic,
    ).toMatchObject({
      code: "KST_REMOVAL_LEAVES_DEPENDENTS",
      repair: { id: "fix-route-removal", params: { path: "/page", reason: "menu" } },
    });
  });

  test("route.remove removes the link from a menu in the routes module", () => {
    const app = {
      path: "src/App.tsx",
      source:
        'import { createRouter } from "@solidjs/router";\nimport { AppNav } from "karst/catalog";\n' +
        'import { Page } from "./Page";\nimport { Other } from "./Other";\n' +
        `export function Layout(props: { children?: any }) { return <div><AppNav title="App" items={${ITEMS}} currentPath={() => "/"} />` +
        "<main>{props.children}</main></div>; }\nexport function App() { return <h1>Landing</h1>; }\n" +
        'export const Router = createRouter({ routes: [{ component: Layout, children: [{ path: "/", component: App }, ' +
        '{ path: "/page", component: Page }, { path: "/other", component: Other }] }] });\n',
    };
    const sources = [
      app,
      ...routed().sources.filter(
        (file) => file.path !== "src/App.tsx" && file.path !== "src/Shell.tsx",
      ),
    ];
    const outcome = applied(
      run([{ kind: "route.remove", component: PAGE }], {
        sources,
        project: routedNormalize(sources),
      }),
    );
    const text = textOf(outcome, "src/App.tsx");
    expect(text).not.toContain("Page");
    expect(text).toContain('{ label: "Other", href: "/other" }');
    expect(text).toContain('path: "/other", component: Other');
    expectRemovedRoundTrip(outcome, sources);
  });

  test("route.remove refuses a comment trailing the removed row or link item and keeps one on the next line", () => {
    const trailingRow = routed(
      '{ path: "/page", component: Page }, // the page\n{ path: "/other", component: Other }',
    );
    const trailingItem = routed(
      undefined,
      '[{ label: "Home", href: "/" }, { label: "Page", href: "/page" }, // page link\n' +
        '{ label: "Other", href: "/other" }]',
    );
    const lastRow = routed(
      '{ path: "/other", component: Other }, { path: "/page", component: Page }, // the page\n',
    );
    for (const [fixture, comment] of [
      [trailingRow, "the page"],
      [trailingItem, "page link"],
      [lastRow, "the page"],
    ] as const) {
      expect(
        refused(run([{ kind: "route.remove", component: PAGE }], fixture)).diagnostic,
      ).toMatchObject({
        code: "KST_EDIT_OPERATION_REFUSED",
        message: expect.stringContaining(`// ${comment}`),
        repair: { params: { reason: "comment-placement" } },
      });
    }
    const nextLine = routed(
      '{ path: "/page", component: Page },\n// the other page\n{ path: "/other", component: Other }',
    );
    const outcome = applied(run([{ kind: "route.remove", component: PAGE }], nextLine));
    expect(textOf(outcome, "src/App.tsx")).toMatch(/\/\/ the other page\s*\{ path: "\/other"/u);
    expectRemovedRoundTrip(outcome, nextLine.sources);
  });

  test("a route created and removed in one batch leaves the routes and the menu as they were", () => {
    const fixture = routed(
      '{ path: "/other", component: Other }',
      '[{ label: "Home", href: "/" }, { label: "Other", href: "/other" }]',
    );
    const outcome = applied(
      run(
        [
          { kind: "route.create", path: "/page", component: PAGE, link: {} },
          { kind: "route.remove", component: PAGE },
        ],
        fixture,
      ),
    );
    expect(outcome.operations[0]!.link).toBe("added");
    const before = new Map(fixture.project.files.map((file) => [file.path, file.nf.id]));
    for (const file of outcome.files) expect(file.nf.id, file.path).toBe(before.get(file.path));
  });

  test("route.remove refuses KST_REMOVAL_LEAVES_DEPENDENTS for a route with child routes and target for an unrouted component", () => {
    const parent = routed(
      '{ path: "/page", component: Page, children: [{ path: "nested", component: Other }] }',
    );
    expect(
      refused(run([{ kind: "route.remove", component: PAGE }], parent)).diagnostic,
    ).toMatchObject({
      code: "KST_REMOVAL_LEAVES_DEPENDENTS",
      repair: { id: "fix-route-removal", params: { path: "/page", reason: "child-routes" } },
    });
    const unrouted = routed('{ path: "/other", component: Other }');
    expect(
      refused(run([{ kind: "route.remove", component: PAGE }], unrouted)).diagnostic,
    ).toMatchObject({
      code: "KST_SOURCE_OPERATION_INAPPLICABLE",
      repair: { params: { reason: "target" } },
    });
  });

  test("a page toggle removes the route, the page component and the module the page leaves empty", () => {
    const fixture = routed();
    const page = handleOf(
      fixture,
      PAGE.path,
      (node) => node.kind === "ComponentDecl" && node.atoms[0] === "Page",
    );
    const outcome = applied(
      run(
        [
          { kind: "route.remove", component: PAGE },
          { kind: "declaration.remove", target: page },
          { kind: "module.remove", path: PAGE.path },
        ],
        fixture,
      ),
    );
    expect(outcome.removed).toEqual([PAGE.path]);
    expect(outcome.files.map((file) => file.path)).not.toContain(PAGE.path);
    expect(outcome.changed.map((file) => file.path).sort()).toEqual([
      "src/App.tsx",
      "src/Shell.tsx",
    ]);
    expectRemovedRoundTrip(outcome, fixture.sources);
  });

  test("module.remove removes an import-only module and refuses one with a declaration or an importer", () => {
    const fixture = routed();
    const lonely = {
      ...fixture,
      sources: [...fixture.sources, { path: "src/Lonely.ts", source: 'import "./Other";\n' }],
    };
    const withLonely = { ...lonely, project: routedNormalize(lonely.sources) };
    const outcome = applied(run([{ kind: "module.remove", path: "src/Lonely.ts" }], withLonely));
    expect(outcome).toMatchObject({
      verification: "checked",
      changed: [],
      removed: ["src/Lonely.ts"],
    });
    expect(outcome.files.map((file) => file.path)).not.toContain("src/Lonely.ts");
    const declarations = refused(run([{ kind: "module.remove", path: PAGE.path }], fixture));
    expect(declarations).toMatchObject({
      index: 0,
      diagnostic: {
        code: "KST_REMOVAL_LEAVES_DEPENDENTS",
        repair: { id: "fix-route-removal", params: { path: PAGE.path, reason: "declarations" } },
      },
    });
    // The route row still reads Page, so the routes module keeps importing its module.
    const page = handleOf(
      fixture,
      PAGE.path,
      (node) => node.kind === "ComponentDecl" && node.atoms[0] === "Page",
    );
    const importers = refused(
      run(
        [
          { kind: "declaration.remove", target: page },
          { kind: "module.remove", path: PAGE.path },
        ],
        fixture,
      ),
    );
    expect(importers).toMatchObject({
      index: 1,
      diagnostic: {
        code: "KST_REMOVAL_LEAVES_DEPENDENTS",
        repair: { params: { path: PAGE.path, reason: "importers" } },
      },
    });
  });

  test("jsx.remove removes exactly one element and keeps comments on surviving code", () => {
    const fixture = project(MAIN.replace("</span>", "</span>\n      {/* about the count */}"));
    const outcome = applied(
      run([{ kind: "jsx.remove", target: handleOf(fixture, MAIN_PATH, element("Card")) }], fixture),
    );
    const text = textOf(outcome, MAIN_PATH);
    expect(text).not.toContain("<Card");
    expect(text).not.toContain('"./card"');
    expect(text).toContain("<span>");
    for (const note of ["// Leading note on App.", "// trailing note", "/* about the count */"])
      expect(text).toContain(note);
    expectRoundTrip(outcome, fixture.sources);
  });

  test("jsx.remove refuses to join the text around the element", () => {
    const fixture = project(
      MAIN.replace("<span>{count() + 1}</span>", "<span>a <b>b</b> c</span>"),
    );
    expect(
      refused(
        run([{ kind: "jsx.remove", target: handleOf(fixture, MAIN_PATH, element("b")) }], fixture),
      ).diagnostic,
    ).toMatchObject({
      code: "KST_SOURCE_OPERATION_INAPPLICABLE",
      repair: { params: { reason: "joined-text" } },
    });
  });

  test("jsx.remove refuses a returned root and an element that holds a comment", () => {
    const fixture = project();
    expect(
      refused(
        run(
          [{ kind: "jsx.remove", target: handleOf(fixture, MAIN_PATH, element("div")) }],
          fixture,
        ),
      ).diagnostic,
    ).toMatchObject({
      code: "KST_SOURCE_OPERATION_INAPPLICABLE",
      repair: { params: { reason: "jsx-holder" } },
    });
    const commented = project(
      MAIN.replace("<span>{count() + 1}</span>", "<span>{/* why */}{count() + 1}</span>"),
    );
    expect(
      refused(
        run(
          [{ kind: "jsx.remove", target: handleOf(commented, MAIN_PATH, element("span")) }],
          commented,
        ),
      ).diagnostic,
    ).toMatchObject({
      code: "KST_EDIT_OPERATION_REFUSED",
      repair: { params: { reason: "comment-placement" } },
    });
  });

  describe('comments: "remove"', () => {
    const OWNED = "app/owned.tsx";
    const owned = (source: string) => ({
      sources: [{ path: OWNED, source }],
      project: normalize([{ path: OWNED, source }]),
    });
    const declaration = (fixture: ReturnType<typeof owned>, name: string) =>
      handleOf(
        fixture,
        OWNED,
        (node) =>
          (node.kind === "ComponentDecl" || node.kind === "FuncDecl") && node.atoms[0] === name,
      );

    test("declaration.remove drops the comments it owns and holds, and keeps the others", () => {
      const fixture = owned(
        "export function Kept() { return <p />; } // trails kept\n\n" +
          "/** About Removed. */\nexport function Removed() {\n  // inside removed\n  return <p>{/* jsx in removed */}x</p>;\n} // trails removed\n\n" +
          "// a note between them\n\nexport function Last() { return <p />; }\n",
      );
      const operation = {
        kind: "declaration.remove",
        target: declaration(fixture, "Removed"),
      } as const;
      expect(refused(run([operation], fixture)).diagnostic).toMatchObject({
        code: "KST_EDIT_OPERATION_REFUSED",
        repair: { params: { reason: "comment-placement" } },
      });
      const outcome = applied(run([{ ...operation, comments: "remove" }], fixture));
      const text = textOf(outcome, OWNED);
      for (const gone of ["Removed", "inside removed", "jsx in removed", "trails removed"])
        expect(text).not.toContain(gone);
      for (const kept of ["// trails kept", "// a note between them", "export function Last"])
        expect(text).toContain(kept);
      expect(text.indexOf("// a note between them")).toBeLessThan(
        text.indexOf("export function Last"),
      );
      expectRoundTrip(outcome, fixture.sources);
    });

    test("an area record attached to a removed declaration refuses, alone in its module or not", () => {
      const record = '/** @area-record {"slug":"tasks","name":"Tasks"} */\n';
      const beside = owned(
        `export function Kept() { return <p />; }\n\n${record}export function Removed() { return <p />; }\n`,
      );
      expect(
        refused(
          run(
            [
              {
                kind: "declaration.remove",
                target: declaration(beside, "Removed"),
                comments: "remove",
              },
            ],
            beside,
          ),
        ).diagnostic,
      ).toMatchObject({
        code: "KST_EDIT_OPERATION_REFUSED",
        message: expect.stringContaining("@area-record"),
        repair: { params: { reason: "comment-placement" } },
      });
      const alone = owned(`${record}export function Removed() { return <p />; }\n`);
      expect(
        refused(
          run(
            [
              {
                kind: "declaration.remove",
                target: declaration(alone, "Removed"),
                comments: "remove",
              },
              { kind: "module.remove", path: OWNED, comments: "remove" },
            ],
            alone,
          ),
        ).diagnostic,
      ).toMatchObject({
        code: "KST_EDIT_OPERATION_REFUSED",
        message: expect.stringContaining("@area-record"),
        repair: { params: { reason: "comment-placement" } },
      });
      // An `@area` tag only tagged the removed declaration, and goes with it.
      const tagged = owned(
        "export function Kept() { return <p />; }\n\n/** @area tasks */\nexport function Removed() { return <p />; }\n",
      );
      expect(
        textOf(
          applied(
            run(
              [
                {
                  kind: "declaration.remove",
                  target: declaration(tagged, "Removed"),
                  comments: "remove",
                },
              ],
              tagged,
            ),
          ),
          OWNED,
        ),
      ).not.toContain("@area");
    });

    test("a note anchored at the first statement removed stays before the next one", () => {
      const fixture = owned(
        "// module note\n\nexport function Removed() { return <p />; }\nexport function Kept() { return <p />; }\n",
      );
      const outcome = applied(
        run(
          [
            {
              kind: "declaration.remove",
              target: declaration(fixture, "Removed"),
              comments: "remove",
            },
          ],
          fixture,
        ),
      );
      expect(textOf(outcome, OWNED)).toMatch(/^\/\/ module note\n\nexport function Kept/u);
      expectRoundTrip(outcome, fixture.sources);
    });

    test("a module note with no statement left beside it stays a note of the module, which module.remove takes", () => {
      const fixture = owned("export function Removed() { return <p />; }\n\n// module note\n");
      const remove = {
        kind: "declaration.remove",
        target: declaration(fixture, "Removed"),
        comments: "remove",
      } as const;
      const outcome = applied(run([remove], fixture));
      expect(textOf(outcome, OWNED)).toMatch(/^\/\/ module note\n(?:\nexport \{\};\n)?$/u);
      expectRoundTrip(outcome, fixture.sources);
      expect(
        applied(
          run([remove, { kind: "module.remove", path: OWNED, comments: "remove" }], fixture),
        ).files.map((file) => file.path),
      ).not.toContain(OWNED);
    });

    test("jsx.remove drops the comments of the removed element and keeps the comments around it", () => {
      const fixture = project(
        MAIN.replace(
          "<span>{count() + 1}</span>",
          "<span>{/* why */}{count() + 1}</span>\n      {/* after the span */}",
        ),
      );
      const target = handleOf(fixture, MAIN_PATH, element("span"));
      expect(refused(run([{ kind: "jsx.remove", target }], fixture)).diagnostic).toMatchObject({
        code: "KST_EDIT_OPERATION_REFUSED",
        repair: { params: { reason: "comment-placement" } },
      });
      const outcome = applied(run([{ kind: "jsx.remove", target, comments: "remove" }], fixture));
      const text = textOf(outcome, MAIN_PATH);
      expect(text).not.toContain("why");
      expect(text).not.toContain("<span>");
      for (const note of ["// Leading note on App.", "// trailing note", "/* after the span */"])
        expect(text).toContain(note);
      expectRoundTrip(outcome, fixture.sources);
      // A JSX comment trails the removed element only when it follows it on its line.
      const widget = (content: string) =>
        project(MAIN.replace("<span>{count() + 1}</span>", content));
      const before = widget("<h1>T</h1>{/* about h1 */}\n      <em>w</em>");
      // It stays; with no element after it the print cannot place it, and says so.
      expect(
        refused(
          run(
            [
              {
                kind: "jsx.remove",
                target: handleOf(before, MAIN_PATH, element("em")),
                comments: "remove",
              },
            ],
            before,
          ),
        ).diagnostic,
      ).toMatchObject({
        code: "KST_COMMENT_PLACEMENT_UNSUPPORTED",
        repair: {
          params: {
            reason: "unsupported-placement",
            start: before.sources[1]!.source.indexOf("/* about h1 */"),
          },
        },
      });
      const after = widget("<b>T</b>\n      {/* a */}{/* b */}");
      const pair = textOf(
        applied(
          run(
            [
              {
                kind: "jsx.remove",
                target: handleOf(after, MAIN_PATH, element("b")),
                comments: "remove",
              },
            ],
            after,
          ),
        ),
        MAIN_PATH,
      );
      for (const note of ["/* a */", "/* b */"]) expect(pair).toContain(note);
      // A JSX comment on its own line after the last element does not trail it, with or without the flag.
      const plain = project(MAIN.replace("</span>", "</span>\n      {/* after the span */}"));
      const last = applied(
        run([{ kind: "jsx.remove", target: handleOf(plain, MAIN_PATH, element("span")) }], plain),
      );
      expect(textOf(last, MAIN_PATH)).toContain("/* after the span */");
      expectRoundTrip(last, plain.sources);
    });

    test("route.remove drops the comments of the removed row and link item and keeps the next line's", () => {
      const fixture = routed(
        '{ path: "/page", component: Page }, // trails the page\n// the other page\n' +
          '{ path: "/other", component: Other }',
        '[{ label: "Home", href: "/" }, { label: "Page", href: "/page" }, // page link\n' +
          '{ label: "Other", href: "/other" }]',
      );
      expect(
        refused(run([{ kind: "route.remove", component: PAGE }], fixture)).diagnostic,
      ).toMatchObject({
        code: "KST_EDIT_OPERATION_REFUSED",
        repair: { params: { reason: "comment-placement" } },
      });
      const outcome = applied(
        run([{ kind: "route.remove", component: PAGE, comments: "remove" }], fixture),
      );
      const app = textOf(outcome, "src/App.tsx");
      for (const gone of ["trails the page", "Page"]) expect(app).not.toContain(gone);
      expect(app).toMatch(/\/\/ the other page\s*\{ path: "\/other"/u);
      const shell = textOf(outcome, "src/Shell.tsx");
      expect(shell).not.toContain("page link");
      expect(shell).toContain('{ label: "Other", href: "/other" }');
      expectRemovedRoundTrip(outcome, fixture.sources);
    });

    test("module.remove takes the module's comments along, but refuses an area record", () => {
      const lonely = (source: string) => {
        const sources = [...routed().sources, { path: "src/Lonely.ts", source }];
        return { sources, project: routedNormalize(sources) };
      };
      const commented = lonely('// side effects\nimport "./Other";\n');
      expect(
        refused(run([{ kind: "module.remove", path: "src/Lonely.ts" }], commented)).diagnostic,
      ).toMatchObject({
        code: "KST_EDIT_OPERATION_REFUSED",
        repair: { params: { reason: "comment-placement", path: "src/Lonely.ts" } },
      });
      expect(
        applied(
          run([{ kind: "module.remove", path: "src/Lonely.ts", comments: "remove" }], commented),
        ).removed,
      ).toEqual(["src/Lonely.ts"]);
      const recorded = lonely('/** @area-record {"slug":"tasks"} */\n\nimport "./Other";\n');
      expect(
        refused(
          run([{ kind: "module.remove", path: "src/Lonely.ts", comments: "remove" }], recorded),
        ).diagnostic,
      ).toMatchObject({
        code: "KST_EDIT_OPERATION_REFUSED",
        message: expect.stringContaining("@area-record"),
        repair: { params: { reason: "comment-placement" } },
      });
    });

    test("module.remove follows an area.record.remove of the module", () => {
      const lonely = (source: string) => {
        const sources = [...routed().sources, { path: "src/Lonely.ts", source }];
        return { sources, project: routedNormalize(sources) };
      };
      const module = { kind: "module", path: "src/Lonely.ts" } as const;
      const removeRecord = (slug: string): NfOperationV1 => ({
        kind: "area.record.remove",
        module,
        slug,
      });
      const remove: NfOperationV1 = { kind: "module.remove", path: "src/Lonely.ts" };
      // The record is the module's only comment: the module goes without `comments: "remove"`.
      const recorded = lonely('/** @area-record {"slug":"tasks"} */\n\nimport "./Other";\n');
      const outcome = applied(run([removeRecord("tasks"), remove], recorded));
      expect(outcome.removed).toEqual(["src/Lonely.ts"]);
      expect(outcome.operations.map((result) => result.status)).toEqual(["changed", "changed"]);
      // A record another block keeps, or a record of another slug, still refuses.
      const two = lonely(
        '/** @area-record {"slug":"tasks"} */\n\n/** @area-record {"slug":"crm"} */\n\nimport "./Other";\n',
      );
      expect(
        refused(run([removeRecord("tasks"), { ...remove, comments: "remove" }], two)).diagnostic,
      ).toMatchObject({
        code: "KST_EDIT_OPERATION_REFUSED",
        message: expect.stringContaining("crm"),
        repair: { params: { reason: "comment-placement" } },
      });
      expect(
        applied(run([removeRecord("tasks"), removeRecord("crm"), remove], two)).removed,
      ).toEqual(["src/Lonely.ts"]);
      // Text the record block keeps is a comment.
      const documented = lonely(
        '/**\n * Tasks.\n * @area-record {"slug":"tasks"}\n */\n\nimport "./Other";\n',
      );
      expect(refused(run([removeRecord("tasks"), remove], documented)).diagnostic).toMatchObject({
        code: "KST_EDIT_OPERATION_REFUSED",
        repair: { params: { reason: "comment-placement" } },
      });
      expect(
        applied(run([removeRecord("tasks"), { ...remove, comments: "remove" }], documented))
          .removed,
      ).toEqual(["src/Lonely.ts"]);
      // The removal is checked before the module goes; a record set would be lost with it.
      expect(refused(run([removeRecord("crm"), remove], recorded))).toMatchObject({
        index: 0,
        diagnostic: {
          code: "KST_SOURCE_OPERATION_INAPPLICABLE",
          repair: { params: { reason: "target" } },
        },
      });
      expect(
        refused(
          run(
            [
              { kind: "area.record.set", module, record: { slug: "crm" } },
              removeRecord("tasks"),
              remove,
            ],
            recorded,
          ),
        ),
      ).toMatchObject({
        index: 2,
        diagnostic: {
          code: "KST_EDIT_OPERATION_REFUSED",
          repair: { params: { reason: "comment-placement" } },
        },
      });
      expect(refused(run([remove, removeRecord("tasks")], recorded))).toMatchObject({ index: 0 });
      // A second comment holding the slug, which the area reader ignores, is not removed with the record.
      const trailing = lonely(
        '/** @area-record {"slug":"tasks"} */\n\nimport "./Other"; /** @area-record {"slug":"tasks"} */\n',
      );
      expect(refused(run([removeRecord("tasks"), remove], trailing)).diagnostic).toMatchObject({
        code: "KST_EDIT_OPERATION_REFUSED",
        repair: { params: { reason: "comment-placement" } },
      });
    });

    test("a page removal with the flag on each operation removes a commented page module", () => {
      const sources = routed().sources.map((file) =>
        file.path === PAGE.path
          ? {
              ...file,
              source:
                "// the page module\n/** The page. */\nexport function Page() { return <p>Page</p>; }\n",
            }
          : file,
      );
      const fixture = { sources, project: routedNormalize(sources) };
      const page = handleOf(
        fixture,
        PAGE.path,
        (node) => node.kind === "ComponentDecl" && node.atoms[0] === "Page",
      );
      const operations = [
        { kind: "route.remove", component: PAGE, comments: "remove" },
        { kind: "declaration.remove", target: page, comments: "remove" },
        { kind: "module.remove", path: PAGE.path, comments: "remove" },
      ] as const;
      const outcome = applied(run(operations, fixture));
      expect(outcome.removed).toEqual([PAGE.path]);
      expectRemovedRoundTrip(outcome, fixture.sources);
    });
  });
});

describe("unapplyTransform", () => {
  const forward = (path: number[], transform: Transform) => {
    const tracker = { path: [...path], role: "ref" as const };
    applyTransform(tracker, transform);
    return tracker.path;
  };
  test.each<[string, Transform, number[][], number[][]]>([
    [
      "insert",
      { kind: "insert", parent: [0], index: 1, count: 2 },
      [[], [0], [0, 0], [0, 1], [0, 1, 4], [1, 1]],
      [
        [0, 1],
        [0, 2],
        [0, 2, 0],
      ],
    ],
    [
      "remove",
      { kind: "remove", parent: [0], index: 1 },
      [[0], [0, 0], [0, 2], [0, 3, 1], [1, 1]],
      [],
    ],
    [
      "replace",
      { kind: "replace", at: [0, 1] },
      [[0], [0, 0], [0, 2], [1, 1]],
      [
        [0, 1],
        [0, 1, 0],
      ],
    ],
    [
      "nest",
      { kind: "nest", parent: [0], to: [0, 0] },
      [[], [0], [0, 0], [0, 2], [0, 2, 1], [1, 0]],
      [[0, 0]],
    ],
    [
      "move",
      { kind: "move", from: [0, 1], to: [2, 0] },
      [[0], [0, 0], [0, 1], [0, 1, 3], [0, 2], [2], [2, 0], [2, 1]],
      [],
    ],
    [
      "move within one parent",
      { kind: "move", from: [0, 1], to: [0, 3] },
      [
        [0, 0],
        [0, 1],
        [0, 1, 2],
        [0, 2],
        [0, 3],
        [0, 4],
      ],
      [],
    ],
  ])("%s: reads back every surviving node, and none it made", (_name, transform, kept, made) => {
    for (const path of kept) {
      const after = forward(path, transform);
      expect(after, String(path)).not.toBeNull();
      expect(unapplyTransform(after!, transform), String(path)).toEqual(path);
    }
    for (const path of made) expect(unapplyTransform(path, transform), String(path)).toBeNull();
  });
});

describe("jsx.move", () => {
  const MOVE = `import { For } from "solid-js";
import { Card } from "./card";
import { helper } from "./util";

export function shared(n: number): string {
  return String(n);
}

function own(n: number): string {
  return String(n);
}

const rows = [{ name: "a" }];

export default function App(props: { title: string }) {
  const [count, setCount] = createSignal(0);
  return (
    <div>
      <Card title="fixed" />
      <span>{count() + 1}</span>
      <p>{helper(1)}</p>
      <em>{shared(1)}</em>
      <u>{own(1)}</u>
      <h2 onClick={() => setCount(props.title.length)}>{props.title}</h2>
      <ul>
        <For each={rows}>{(row) => (
          <li>
            <b>{row.name}</b>
          </li>
        )}</For>
      </ul>
    </div>
  );
}

export function Side(props: { title: string }) {
  const count = () => 2;
  return (
    <aside>
      <hr />
    </aside>
  );
}
`;
  const SIDE = {
    path: "app/side.tsx",
    source:
      "export function Side() {\n  return (\n    <aside>\n      <hr />\n    </aside>\n  );\n}\n",
  };
  const moving = (main = MOVE, side = SIDE.source) =>
    project(`import { createSignal } from "solid-js";\n${main}`, [
      { path: SIDE.path, source: side },
    ]);
  const local = { kind: "component", path: MAIN_PATH, name: "Side" } as const;
  const other = { kind: "component", path: SIDE.path, name: "Side" } as const;
  const move = (
    target: NfElementTargetV1,
    parent: Extract<NfOperationV1, { kind: "jsx.move" }>["parent"],
    placement: Extract<NfOperationV1, { kind: "jsx.move" }>["placement"] = { kind: "last" },
  ): NfOperationV1 => ({ kind: "jsx.move", target, parent, placement });
  const reason = (code: string, name: string) => ({
    diagnostic: { code, repair: { params: { reason: name } } },
  });

  test("an element moves among its siblings; its result names it in its new place", () => {
    const fixture = moving();
    const span = handleOf(fixture, MAIN_PATH, element("span"));
    const outcome = applied(
      run([move(span, handleOf(fixture, MAIN_PATH, element("div")), { kind: "first" })], fixture),
    );
    const text = textOf(outcome, MAIN_PATH);
    expect(text.indexOf("<span>")).toBeLessThan(text.indexOf("<Card"));
    expect(outcome.operations[0]).toMatchObject({
      status: "changed",
      refs: [{ kind: "node", path: MAIN_PATH, id: span.id }],
    });
    // A move is in the checked set: the gate keeps its NF.
    expect(outcome.verification).toBe("checked");
    expectRoundTrip(outcome, fixture.sources);
  });

  test("the result names the nodes the batch kept, each at its observed and final place", () => {
    const fixture = moving();
    const observed = fixture.project.files.find((file) => file.path === MAIN_PATH)!.nf;
    const span = handleOf(fixture, MAIN_PATH, element("span"));
    const p = handleOf(fixture, MAIN_PATH, element("p"));
    const em = handleOf(fixture, MAIN_PATH, element("em"));
    const ul = handleOf(fixture, MAIN_PATH, element("ul"));
    const div = handleOf(fixture, MAIN_PATH, element("div"));
    const outcome = applied(
      run([move(span, ul, { kind: "first" }), { kind: "jsx.remove", target: p }], fixture),
    );
    const changed = outcome.changed.find((entry) => entry.path === MAIN_PATH)!;
    const kept = changed.kept!;
    // Every row names its node on both sides.
    for (const row of kept) {
      expect((nodeAtPath(observed, row.observed) as NormNode).id).toBe(row.observedId);
      expect((nodeAtPath(changed.file.nf, row.occurrence) as NormNode).id).toBe(row.id);
    }
    const of = (id: string) => {
      const rows = kept.filter((row) => row.observedId === id);
      expect(rows, id).toHaveLength(1);
      return rows[0]!;
    };
    // The moved element at its new place, a child of the `ul`, and the edited holders, whose
    // content changed.
    expect(of(span.id).occurrence.slice(0, -1)).toEqual(of(ul.id).occurrence);
    expect(of(ul.id).id).not.toBe(ul.id);
    expect(of(div.id).id).not.toBe(div.id);
    // A sibling whose index both edits shifted.
    expect(of(em.id).occurrence.at(-1)).toBe(of(em.id).observed.at(-1)! - 2);
    // A removed node has no row; the untouched module reports none.
    expect(kept.filter((row) => row.observedId === p.id)).toEqual([]);
    expect(outcome.changed.find((entry) => entry.path === SIDE.path)).toBeUndefined();
    expectRoundTrip(outcome, fixture.sources);
  });

  test("a replaced node is reported as a place, never as removed", () => {
    const fixture = moving();
    const div = handleOf(fixture, MAIN_PATH, element("div"));
    const p = handleOf(fixture, MAIN_PATH, element("p"));
    const em = handleOf(fixture, MAIN_PATH, element("em"));
    const u = handleOf(fixture, MAIN_PATH, element("u"));
    const replace: NfOperationV1 = { kind: "jsx.replace", target: p, source: '<p class="k">x</p>' };
    const changedOf = (operations: readonly NfOperationV1[]) =>
      applied(run(operations, fixture)).changed.find((entry) => entry.path === MAIN_PATH)!;
    const of = (kept: readonly NfKeptNodeV1[], id: string) =>
      kept.filter((row) => row.observedId === id);
    for (const operations of [
      [replace],
      // A removal under the same parent: its removed child is the only one without a row.
      [replace, { kind: "jsx.remove", target: u } as const],
    ]) {
      const changed = changedOf(operations);
      const kept = changed.kept!;
      // The parent holds the edited list; the replaced child is a place whose final node is the
      // replacement (the replaced `p` held the only use of an import, which the batch drops).
      expect(of(kept, div.id)).toMatchObject([{ holder: true }]);
      const [place] = of(kept, p.id);
      expect(place).toMatchObject({ replaced: true });
      expect(place!.holder).toBeUndefined();
      expect(place!.occurrence.slice(1)).toEqual(place!.observed.slice(1));
      expect((nodeAtPath(changed.file.nf, place!.occurrence) as NormNode).id).toBe(place!.id);
      expect(place!.id).not.toBe(p.id);
      expect(of(kept, em.id)).toHaveLength(1);
    }
    expect(of(changedOf([replace, { kind: "jsx.remove", target: u }]).kept!, u.id)).toEqual([]);
  });

  // The premise the accepted matcher's kept positions rest on: below a kept node that neither
  // holds an edited child list nor is a replaced place, every node keeps its NF id at its kept
  // node's final place plus the same relative path.
  test("below a kept node that holds no edit and is no place, every node is unchanged at its final place", () => {
    const fixture = moving();
    const observed = fixture.project.files.find((file) => file.path === MAIN_PATH)!.nf;
    const at = (tag: string) => handleOf(fixture, MAIN_PATH, element(tag));
    const batches: readonly (readonly NfOperationV1[])[] = [
      [{ kind: "jsx.property.set", target: at("span"), name: "class", valueExpression: '"x"' }],
      [{ kind: "jsx.property.set", target: at("Card"), name: "title", valueExpression: '"y"' }],
      [move(at("span"), at("div"), { kind: "first" })],
      [move(at("span"), at("ul"))],
      [{ kind: "jsx.remove", target: at("u") }],
      [{ kind: "jsx.replace", target: at("p"), source: '<p class="k">x</p>' }],
      [{ kind: "jsx.insert", parent: at("ul"), placement: { kind: "last" }, source: "<i>y</i>" }],
      [
        {
          kind: "declaration.create",
          owner: { kind: "module", path: MAIN_PATH },
          placement: { kind: "start" },
          source: "export function extra() {\n  return 1;\n}",
        },
      ],
      [
        move(at("em"), at("div"), { kind: "first" }),
        { kind: "jsx.property.set", target: at("em"), name: "class", valueExpression: '"x"' },
        { kind: "jsx.remove", target: at("h2") },
      ],
    ];
    for (const operations of batches) {
      const changed = applied(run(operations, fixture)).changed.find(
        (entry) => entry.path === MAIN_PATH,
      )!;
      const kept = changed.kept!;
      const byPath = new Map(kept.map((node) => [node.observed.join("."), node]));
      let checked = 0;
      const visit = (node: NormNode, path: readonly number[]): void => {
        let deepest: NfKeptNodeV1 | undefined;
        for (let depth = 0; depth <= path.length; depth += 1)
          deepest = byPath.get(path.slice(0, depth).join(".")) ?? deepest;
        if (
          deepest !== undefined &&
          deepest.holder !== true &&
          deepest.replaced !== true &&
          deepest.observed.length < path.length
        ) {
          const final = [...deepest.occurrence, ...path.slice(deepest.observed.length)];
          expect((nodeAtPath(changed.file.nf, final) as NormNode).id, JSON.stringify(path)).toBe(
            node.id,
          );
          checked += 1;
        }
        node.children.forEach((child, index) => visit(child, [...path, index]));
      };
      visit(observed, []);
      expect(checked).toBeGreaterThan(0);
    }
  });

  test("a later operation follows the moved element through its observed handle", () => {
    const fixture = moving();
    const span = handleOf(fixture, MAIN_PATH, element("span"));
    const outcome = applied(
      run(
        [
          move(span, handleOf(fixture, MAIN_PATH, element("ul")), { kind: "first" }),
          { kind: "jsx.property.set", target: span, name: "class", valueExpression: '"x"' },
        ],
        fixture,
      ),
    );
    expect(textOf(outcome, MAIN_PATH)).toContain('      <ul>\n        <span class="x">');
    expect(outcome.operations[0]!.refs).toEqual(outcome.operations[1]!.refs);
    expectRoundTrip(outcome, fixture.sources);
  });

  test("the current position is unchanged; a destination inside the element and a returned root refuse", () => {
    const fixture = moving();
    const card = handleOf(fixture, MAIN_PATH, element("Card"));
    const div = handleOf(fixture, MAIN_PATH, element("div"));
    for (const placement of [
      { kind: "first" },
      { kind: "before", sibling: card },
      { kind: "after", sibling: card },
      { kind: "before", sibling: handleOf(fixture, MAIN_PATH, element("span")) },
    ] as const) {
      expect(
        applied(run([move(card, div, placement)], fixture)),
        JSON.stringify(placement),
      ).toMatchObject({
        verification: "none",
        changed: [],
        operations: [{ status: "unchanged", refs: [card] }],
      });
    }
    expect(
      refused(
        run(
          [
            move(
              handleOf(fixture, MAIN_PATH, element("ul")),
              handleOf(fixture, MAIN_PATH, element("li")),
            ),
          ],
          fixture,
        ),
      ),
    ).toMatchObject(reason("KST_SOURCE_OPERATION_INAPPLICABLE", "placement"));
    expect(refused(run([move(div, local)], fixture))).toMatchObject(
      reason("KST_SOURCE_OPERATION_INAPPLICABLE", "jsx-holder"),
    );
  });

  test("a move that would join the text around the element refuses joined-text", () => {
    const fixture = moving(MOVE.replace("<span>{count() + 1}</span>", "<span>a <i>b</i> c</span>"));
    expect(
      refused(run([move(handleOf(fixture, MAIN_PATH, element("i")), local)], fixture)),
    ).toMatchObject(reason("KST_SOURCE_OPERATION_INAPPLICABLE", "joined-text"));
  });

  test("a {props.title} read refuses a move to another component, in its module or another, and moves within its own", () => {
    const fixture = moving();
    const h2 = handleOf(fixture, MAIN_PATH, element("h2"));
    // Side also has a `props.title`, which is another component's prop.
    for (const parent of [local, other]) {
      expect(refused(run([move(h2, parent)], fixture)), parent.path).toMatchObject(
        reason("KST_EDIT_OPERATION_REFUSED", "capture"),
      );
    }
    const kept = applied(
      run([move(h2, handleOf(fixture, MAIN_PATH, element("div")), { kind: "first" })], fixture),
    );
    expect(textOf(kept, MAIN_PATH)).toContain(
      "    <div>\n      <h2 onClick={() => setCount(props.title.length)}>{props.title}</h2>\n",
    );
    expectRoundTrip(kept, fixture.sources);
  });

  test("a <For> item read refuses a move out of its template", () => {
    const fixture = moving();
    expect(
      refused(
        run(
          [
            move(
              handleOf(fixture, MAIN_PATH, element("b")),
              handleOf(fixture, MAIN_PATH, element("div")),
            ),
          ],
          fixture,
        ),
      ),
    ).toMatchObject(reason("KST_EDIT_OPERATION_REFUSED", "capture"));
  });

  test("a local read refuses a destination where it resolves to another binding or none", () => {
    const fixture = moving();
    const span = handleOf(fixture, MAIN_PATH, element("span"));
    // Side declares its own `count`; side.tsx declares none.
    for (const parent of [local, other]) {
      expect(refused(run([move(span, parent)], fixture)), parent.path).toMatchObject(
        reason("KST_EDIT_OPERATION_REFUSED", "capture"),
      );
    }
  });

  test("an element moved to another module takes its imports and exported module reads along", () => {
    const fixture = moving();
    const outcome = applied(
      run(
        [
          move(handleOf(fixture, MAIN_PATH, element("Card")), other),
          move(handleOf(fixture, MAIN_PATH, element("p")), other),
          move(handleOf(fixture, MAIN_PATH, element("em")), other, { kind: "first" }),
        ],
        fixture,
      ),
    );
    const side = textOf(outcome, SIDE.path);
    expect(side.split("\n").filter((line) => line.startsWith("import"))).toEqual([
      'import { Card } from "./card";',
      'import { helper } from "./util";',
      'import { shared } from "./main";',
    ]);
    expect(side).toContain(
      '    <aside>\n      <em>{shared(1)}</em>\n      <hr />\n      <Card title="fixed" />\n      <p>{helper(1)}</p>\n',
    );
    const main = textOf(outcome, MAIN_PATH);
    for (const gone of ['"./card"', '"./util"', "<Card", "<p>", "<em>"])
      expect(main).not.toContain(gone);
    expect(outcome.operations.map((row) => row.refs?.[0]?.path)).toEqual([
      SIDE.path,
      SIDE.path,
      SIDE.path,
    ]);
    expectRoundTrip(outcome, fixture.sources);
  });

  describe("unexported declarations the element reads", () => {
    const u = (fixture: ReturnType<typeof moving>) =>
      move(handleOf(fixture, MAIN_PATH, element("u")), other);
    const moved = (name: string, change: "moved" | "exported" = "moved") => ({
      name,
      change,
      from: MAIN_PATH,
      to: SIDE.path,
    });

    test("a declaration only the element reads moves with it", () => {
      const fixture = moving();
      const outcome = applied(run([u(fixture)], fixture));
      expect(outcome.operations[0]!.declarations).toEqual([moved("own")]);
      expect(textOf(outcome, SIDE.path)).toMatch(
        /^function own\(n: number\): string \{\n {2}return String\(n\);\n\}\n/u,
      );
      expect(textOf(outcome, MAIN_PATH)).not.toContain("function own");
      // One blank line stays where it stood.
      expect(textOf(outcome, MAIN_PATH)).toContain("return String(n);\n}\n\nconst rows");
      expectRoundTrip(outcome, fixture.sources);
    });

    test("a declaration that code staying behind reads is exported and imported", () => {
      const fixture = moving(
        MOVE.replace(
          "  const [count, setCount] = createSignal(0);\n",
          "  const [count, setCount] = createSignal(0);\n  const label = own(2);\n",
        ).replace("<span>", "<span title={label}>"),
      );
      const outcome = applied(run([u(fixture)], fixture));
      expect(outcome.operations[0]!.declarations).toEqual([moved("own", "exported")]);
      expect(textOf(outcome, MAIN_PATH)).toContain("export function own(n: number): string {");
      expect(textOf(outcome, SIDE.path)).toContain('import { own } from "./main";\n');
      expectRoundTrip(outcome, fixture.sources);
    });

    test("a moving declaration takes its own reads along: helpers move, imports follow, shared ones are exported", () => {
      const fixture = moving(
        MOVE.replace(
          "function own(n: number): string {\n  return String(n);\n}\n",
          "const base = 10;\n\n// Formats one number.\nfunction format(n: number): string {\n  return helper(n + base);\n}\n\n" +
            "// Section note.\n\nfunction own(n: number): string {\n  return format(n);\n}\n",
        ).replace("<span>", "<span title={String(base)}>"),
      );
      const outcome = applied(run([u(fixture)], fixture));
      expect(outcome.operations[0]!.declarations).toEqual([
        moved("format"),
        moved("own"),
        moved("base", "exported"),
      ]);
      const side = textOf(outcome, SIDE.path);
      expect(side).toContain('import { helper } from "./util";\nimport { base } from "./main";\n');
      expect(side.indexOf("// Formats one number.\nfunction format")).toBeGreaterThan(0);
      expect(side.indexOf("function format")).toBeLessThan(side.indexOf("function own"));
      const main = textOf(outcome, MAIN_PATH);
      expect(main).toContain("export const base = 10;");
      expect(side).toContain("// Section note.");
      for (const gone of ["function format", "function own", "Formats one number", "Section note"])
        expect(main).not.toContain(gone);
      expectRoundTrip(outcome, fixture.sources);
    });

    test("a destructured declaration moves as one statement, and is exported whole when another of its names stays read", () => {
      const level = (main: string) =>
        main
          .replace("const rows", "const [level, setLevel] = createSignal(0);\n\nconst rows")
          .replace("<u>{own(1)}</u>", "<u onClick={() => setLevel(level() + 1)}>{level()}</u>");
      const fixture = moving(level(MOVE));
      const outcome = applied(run([u(fixture)], fixture));
      expect(outcome.operations[0]!.declarations).toEqual([moved("level"), moved("setLevel")]);
      expect(textOf(outcome, SIDE.path)).toContain(
        'import { createSignal } from "solid-js";\nconst [level, setLevel] = createSignal(0);\n',
      );
      expectRoundTrip(outcome, fixture.sources);
      const shared = moving(level(MOVE).replace("<span>", "<span title={String(level())}>"));
      const exported = applied(run([u(shared)], shared));
      expect(exported.operations[0]!.declarations).toEqual([
        moved("level", "exported"),
        moved("setLevel", "exported"),
      ]);
      expect(textOf(exported, MAIN_PATH)).toContain(
        "export const [level, setLevel] = createSignal(0);",
      );
      expect(textOf(exported, SIDE.path)).toContain('import { level, setLevel } from "./main";\n');
      expectRoundTrip(exported, shared.sources);
    });

    test("a moving name the destination binds refuses name-collision; an assigned let that stays refuses capture", () => {
      const bound = moving(
        MOVE,
        SIDE.source.replace(
          "export function Side",
          "function own() {\n  return 1;\n}\n\nexport function Side",
        ),
      );
      expect(refused(run([u(bound)], bound))).toMatchObject(
        reason("KST_EDIT_OPERATION_REFUSED", "name-collision"),
      );
      const hits = moving(
        MOVE.replace("const rows", "let hits = 0;\n\nconst rows")
          .replace("<u>{own(1)}</u>", "<u onClick={() => hits++}>{own(1)}</u>")
          .replace("<span>", "<span title={String(hits)}>"),
      );
      expect(refused(run([u(hits)], hits))).toMatchObject(
        reason("KST_EDIT_OPERATION_REFUSED", "capture"),
      );
    });

    test("a declaration that reads a project import or staying code while its module loads is exported, not moved", () => {
      const ownLabel = (main: string) => main.replace("<u>{own(1)}</u>", "<u>{label}</u>");
      // `K` is the destination's own export: moved above it, `label` would read it before it exists.
      const fromSide = moving(
        ownLabel(MOVE).replace(
          "const rows",
          'import { K } from "./side";\n\nconst label = String(K);\n\nconst rows',
        ),
        `${SIDE.source}\nexport const K = 1;\n`,
      );
      // `base` stays in the source: moved, `label` would read it through an import cycle before the source runs.
      const fromSource = moving(
        ownLabel(MOVE)
          .replace("const rows", "const base = 1;\n\nconst label = String(base);\n\nconst rows")
          .replace("<span>", "<span title={String(base)}>"),
      );
      const outcome = applied(run([u(fromSource)], fromSource));
      expect(outcome.operations[0]!.declarations).toEqual([moved("label", "exported")]);
      expect(textOf(outcome, MAIN_PATH)).toMatch(/^export const label = String\(base\);$/mu);
      expect(textOf(outcome, SIDE.path)).toContain('import { label } from "./main";\n');
      expectRoundTrip(outcome, fromSource.sources);
      // Exported instead, `label` would close the cycle main -> side -> main and read `K` as main loads.
      expect(refused(run([u(fromSide)], fromSide))).toMatchObject(
        reason("KST_EDIT_OPERATION_REFUSED", "import-cycle"),
      );
    });

    test("a new import that closes a cycle refuses only when a module of the cycle reads another while loading", () => {
      // side -> list is new, list -> side exists, and list reads `K` from side as it loads.
      const list = {
        path: "app/list.tsx",
        source:
          'import { K } from "./side";\n\nconst label = String(K);\n\n' +
          "export function List() {\n  return (\n    <div>\n      <u>{label}</u>\n    </div>\n  );\n}\n",
      };
      const probe = project(
        'import { Side } from "./side";\nimport { List } from "./list";\n\nexport default function App() {\n' +
          "  return (\n    <main>\n      <Side />\n      <List />\n    </main>\n  );\n}\n",
        [{ path: SIDE.path, source: `${SIDE.source}\nexport const K = 1;\n` }, list],
      );
      expect(
        refused(run([move(handleOf(probe, list.path, element("u")), other)], probe)),
      ).toMatchObject(reason("KST_EDIT_OPERATION_REFUSED", "import-cycle"));
      // main -> side exists and side -> main is new, but each reads the other only as it renders.
      const extra = `${SIDE.source}\nexport function Extra() {\n  return <i />;\n}\n`;
      const renders = moving(
        MOVE.replace('<Card title="fixed" />', '<Card title="fixed" />\n      <Extra />').replace(
          "const rows",
          'import { Extra } from "./side";\n\nconst rows',
        ),
        extra,
      );
      const outcome = applied(
        run([move(handleOf(renders, MAIN_PATH, element("em")), other)], renders),
      );
      expect(textOf(outcome, SIDE.path)).toContain('import { shared } from "./main";');
      expectRoundTrip(outcome, renders.sources);
    });

    test("in a new cycle, a function or component declaration read but not called as its module loads is safe", () => {
      const side = `${SIDE.source}\nexport function Extra() {\n  return <i />;\n}\n\nexport function count() {\n  return 1;\n}\n`;
      const withSide = (main: string) =>
        main.replace("const rows", 'import { Extra, count } from "./side";\n\nconst rows');
      // The route table names `Extra` as main loads; the move makes side import `shared` from main.
      const routed = moving(
        withSide(`import { createRouter } from "@solidjs/router";\n${MOVE}`).replace(
          "const rows",
          'export const Router = createRouter({ routes: [{ path: "/", component: Extra }] });\n\nconst rows',
        ),
        side,
      );
      const outcome = applied(
        run([move(handleOf(routed, MAIN_PATH, element("em")), other)], routed),
      );
      expect(textOf(outcome, SIDE.path)).toContain('import { shared } from "./main";');
      expectRoundTrip(outcome, routed.sources);
      // Called as main loads, `count` runs, and could read side before it has run.
      const called = moving(
        withSide(MOVE)
          .replace("const rows", "const total = count();\n\nconst rows")
          .replace("<span>", "<span title={String(total)}>"),
        side,
      );
      expect(
        refused(run([move(handleOf(called, MAIN_PATH, element("em")), other)], called)),
      ).toMatchObject(reason("KST_EDIT_OPERATION_REFUSED", "import-cycle"));
    });

    test("a destination no function holds refuses, in the element's module or another", () => {
      const banner = "\nexport const banner = (\n  <nav>\n    <hr />\n  </nav>\n);\n";
      const fixture = moving(`${MOVE}${banner}`, `${SIDE.source}${banner}`);
      for (const path of [MAIN_PATH, SIDE.path]) {
        expect(
          refused(
            run(
              [
                move(
                  handleOf(fixture, MAIN_PATH, element("u")),
                  handleOf(fixture, path, element("nav")),
                ),
              ],
              fixture,
            ),
          ),
        ).toMatchObject(reason("KST_EDIT_OPERATION_REFUSED", "load-time-holder"));
      }
    });

    test("an import with only inline type bindings still loads its module, and can close a cycle", () => {
      // side -> main is new; main -> list holds only an inline type binding; list reads `S` from side as it loads.
      const list = {
        path: "app/list.ts",
        source:
          'import { S } from "./side";\n\nexport type Kind = string;\n\nexport const L = String(S);\n',
      };
      const fixture = project(
        `import { createSignal } from "solid-js";\n${MOVE.replace(
          "const rows",
          'import { type Kind } from "./list";\n\n' +
            'export const kind: Kind = "a";\n\nconst rows',
        )}`,
        [{ path: SIDE.path, source: `${SIDE.source}\nexport const S = 1;\n` }, list],
      );
      expect(
        refused(run([move(handleOf(fixture, MAIN_PATH, element("em")), other)], fixture)),
      ).toMatchObject(reason("KST_EDIT_OPERATION_REFUSED", "import-cycle"));
    });

    test("a component referenced through a barrel resolves to its declaring module", () => {
      const side = `${SIDE.source}\nexport function Extra() {\n  return <i />;\n}\n`;
      const routed = project(
        `import { createSignal } from "solid-js";\nimport { createRouter } from "@solidjs/router";\n${MOVE}`.replace(
          "const rows",
          'import { Extra } from "./barrel";\n\nexport const Router = createRouter({ routes: [{ path: "/", component: Extra }] });\n\nconst rows',
        ),
        [
          { path: SIDE.path, source: side },
          { path: "app/barrel.ts", source: 'export { Extra } from "./side";\n' },
        ],
      );
      const outcome = applied(
        run([move(handleOf(routed, MAIN_PATH, element("em")), other)], routed),
      );
      expect(textOf(outcome, SIDE.path)).toContain('import { shared } from "./main";');
      expectRoundTrip(outcome, routed.sources);
    });

    // `base` stays in the source (the span reads it), so each `label` below reads it while loading.
    test.each([
      ["an immediately called arrow", "const label = (() => String(base))();"],
      ["a called arrow", "const f = () => String(base);\n\nconst label = f();"],
      [
        "a called function declaration",
        "function f() {\n  return String(base);\n}\n\nconst label = f();",
      ],
      ["a function passed to createMemo", "const label = createMemo(() => String(base));"],
      ["a function passed to map", "const label = [1].map(() => String(base));"],
      [
        "an object method called while loading",
        "const o = {\n  m() {\n    return String(base);\n  },\n};\n\nconst label = o.m();",
      ],
    ])(
      "a declaration whose load runs %s over staying code is exported, not moved",
      (_shape, declarations) => {
        const fixture = moving(
          `import { createMemo } from "solid-js";\n${MOVE}`
            .replace("const rows", `const base = 1;\n\n${declarations}\n\nconst rows`)
            .replace("<u>{own(1)}</u>", "<u>{String(label)}</u>")
            .replace("<span>", "<span title={String(base)}>"),
        );
        const outcome = applied(run([u(fixture)], fixture));
        expect(outcome.operations[0]!.declarations).toEqual([moved("label", "exported")]);
        expect(textOf(outcome, MAIN_PATH)).toMatch(/^export const label = /mu);
        expect(textOf(outcome, SIDE.path)).not.toContain("String(base)");
        expectRoundTrip(outcome, fixture.sources);
      },
    );

    test("a function-valued declaration moves while its body reads staying code", () => {
      const fixture = moving(
        MOVE.replace(
          "const rows",
          "const base = 1;\n\nfunction f() {\n  return String(base);\n}\n\nconst g = () => f();\n\nconst rows",
        )
          .replace("<u>{own(1)}</u>", "<u>{g()}</u>")
          .replace("<span>", "<span title={String(base)}>"),
      );
      const outcome = applied(run([u(fixture)], fixture));
      expect(outcome.operations[0]!.declarations).toEqual([
        moved("f"),
        moved("g"),
        moved("base", "exported"),
      ]);
      expect(textOf(outcome, SIDE.path)).toContain('import { base } from "./main";');
      expect(textOf(outcome, SIDE.path)).toContain("return String(base);");
      expectRoundTrip(outcome, fixture.sources);
    });

    test("declarations that read each other while their module loads move in their order", () => {
      const fixture = moving(
        MOVE.replace(
          "const rows",
          "const step = 1;\nconst start = step + 1;\n\nconst rows",
        ).replace("<u>{own(1)}</u>", "<u>{start}</u>"),
      );
      const outcome = applied(run([u(fixture)], fixture));
      expect(outcome.operations[0]!.declarations).toEqual([moved("step"), moved("start")]);
      expect(textOf(outcome, SIDE.path)).toMatch(/^const step = 1;\nconst start = step \+ 1;\n/u);
      expectRoundTrip(outcome, fixture.sources);
    });

    test("a value and a type of one name move or stay by namespace, and share their fate when one is exported", () => {
      const tone = (main: string) =>
        main
          .replace("const rows", 'const Tone = "a";\n\ntype Tone = "a" | "b";\n\nconst rows')
          .replace("<span>", "<span title={String(Tone)}>");
      // The element reads the type only: the type moves, the value stays unexported.
      const typed = moving(tone(MOVE).replace("<u>{own(1)}</u>", "<u>{helper(1) as Tone}</u>"));
      const moves = applied(run([u(typed)], typed));
      expect(moves.operations[0]!.declarations).toEqual([moved("Tone")]);
      expect(textOf(moves, SIDE.path)).toContain('type Tone = "a" | "b";');
      expect(textOf(moves, MAIN_PATH)).toContain('const Tone = "a";');
      expect(textOf(moves, MAIN_PATH)).not.toContain("type Tone");
      expectRoundTrip(moves, typed.sources);
      // It reads both, and staying code reads the value: both are exported.
      const both = moving(
        tone(MOVE).replace("<u>{own(1)}</u>", "<u>{helper(Tone.length) as Tone}</u>"),
      );
      const exported = applied(run([u(both)], both));
      expect(exported.operations[0]!.declarations).toEqual([
        moved("Tone", "exported"),
        moved("Tone", "exported"),
      ]);
      expect(textOf(exported, MAIN_PATH)).toContain('export const Tone = "a";');
      expect(textOf(exported, MAIN_PATH)).toContain('export type Tone = "a" | "b";');
      expectRoundTrip(exported, both.sources);
    });

    test("an export name the source already gives refuses", () => {
      const reexported = moving(
        MOVE.replace('import { helper } from "./util";', 'export { helper } from "./util";')
          .replace("<p>{helper(1)}</p>", "<p>{1}</p>")
          .replace("const rows", "const helper = 2;\n\nconst rows")
          .replace("<u>{own(1)}</u>", "<u>{helper}</u>")
          .replace("<span>", "<span title={String(helper)}>"),
      );
      expect(refused(run([u(reexported)], reexported))).toMatchObject(
        reason("KST_EDIT_OPERATION_REFUSED", "name-collision"),
      );
    });
    test("exporting a component refuses when it changes which component the client entry selects", () => {
      // Without a default export, `App` exported in the entry module becomes the entry.
      const app = (main: string) =>
        main
          .replace("<u>{own(1)}</u>", "<u>\n        <App />\n      </u>")
          .replace('<Card title="fixed" />', '<Card title="fixed" />\n      <App />')
          .replace("const rows", "function App() {\n  return <i>app</i>;\n}\n\nconst rows");
      const unrouted = moving(
        app(MOVE.replace("export default function App(props", "export function Main(props")),
      );
      expect(refused(run([u(unrouted)], unrouted))).toMatchObject(
        reason("KST_EDIT_OPERATION_REFUSED", "reserved-export"),
      );
      const defaulted = moving(
        app(
          MOVE.replace("export default function App(props", "export default function Main(props"),
        ),
      );
      const outcome = applied(run([u(defaulted)], defaulted));
      expect(outcome.operations[0]!.declarations).toEqual([moved("App", "exported")]);
      expectRoundTrip(outcome, defaulted.sources);
    });

    test.each([
      ["directly", "submit(save)"],
      ["through as", "submit(save as typeof save)"],
      ["through a non-null assertion", "submit(save!)"],
      ["through a const alias", "submit(alias)"],
      ["in an object", "submit({ run: save })"],
      ["in an optional call", "submit?.(save)"],
    ])("exporting a function that receives a Router action %s refuses", (_how, call) => {
      const fixture = moving(
        `import { action } from "@solidjs/router";\n${MOVE}`
          .replace(
            "const rows",
            'const save = action(async (n: number) => n, "save");\n\nconst alias = save;\n\n' +
              "function submit(act: unknown) {\n  return act;\n}\n\nconst rows",
          )
          .replace("<u>{own(1)}</u>", `<u onClick={() => ${call}}>{own(1)}</u>`)
          .replace("<span>", `<span onClick={() => ${call}}>`),
      );
      expect(refused(run([u(fixture)], fixture))).toMatchObject(
        reason("KST_EDIT_OPERATION_REFUSED", "reserved-export"),
      );
    });
  });

  test("a dynamic import or an import type keeps its module when the element or a declaration moves to another directory", () => {
    const deep = {
      path: "app/sub/deep.tsx",
      source:
        "export function Deep() {\n  return (\n    <nav>\n      <hr />\n    </nav>\n  );\n}\n",
    };
    const main = MOVE.replace(
      "<u>{own(1)}</u>",
      '<u onClick={() => load()}>{own(1) as ReturnType<typeof import("./util").helper>}</u>\n      <s onClick={() => import("./util")} />',
    ).replace(
      "const rows",
      'function load(): Promise<typeof import("./card")> {\n  return import("./card");\n}\n\nconst rows',
    );
    const fixture = project(`import { createSignal } from "solid-js";\n${main}`, [SIDE, deep]);
    const nav = { kind: "component", path: deep.path, name: "Deep" } as const;
    const outcome = applied(
      run(
        [
          move(handleOf(fixture, MAIN_PATH, element("s")), nav),
          move(handleOf(fixture, MAIN_PATH, element("u")), nav),
        ],
        fixture,
      ),
    );
    const text = textOf(outcome, deep.path);
    expect(text).toContain('import("../util")');
    expect(text).toContain('import("../card")');
    expect(text).toContain('typeof import("../util").helper');
    expect(text).toContain('typeof import("../card")>');
    expect(text).not.toContain('"./');
    expectRoundTrip(outcome, fixture.sources);
  });

  test("a result ref names the node's occurrence in the final module, after a move too", () => {
    const fixture = moving();
    const outcome = applied(
      run([move(handleOf(fixture, MAIN_PATH, element("em")), other)], fixture),
    );
    const ref = outcome.operations[0]!.refs![0]! as NfNodeHandleV1;
    expect(ref.occurrence).toBeDefined();
    const file = outcome.files.find((entry) => entry.path === SIDE.path)!;
    expect(nodeAtPath(file.nf, ref.occurrence!)?.id).toBe(ref.id);
    expect((nodeAtPath(file.nf, ref.occurrence!) as NormNode).atoms[0]).toBe("em");
  });

  test("a <For> inside the element moves with its item reads, in its module and to another", () => {
    const fixture = moving(MOVE.replace("const rows", "export const rows"));
    const ul = handleOf(fixture, MAIN_PATH, element("ul"));
    for (const parent of [local, other]) {
      const outcome = applied(run([move(ul, parent)], fixture));
      expect(textOf(outcome, parent.path), parent.path).toContain("<b>{row.name}</b>");
      expectRoundTrip(outcome, fixture.sources);
    }
    expect(
      textOf(applied(run([move(ul, other)], fixture)), SIDE.path)
        .split("\n")
        .filter((line) => line.startsWith("import")),
    ).toEqual(['import { For } from "solid-js";', 'import { rows } from "./main";']);
  });

  test("a prop read refuses a destination where a local of the same name shadows its component's parameter", () => {
    const fixture = moving(
      MOVE.replace("      <ul>\n", "      {rows.map((props) => <ol><i /></ol>)}\n      <ul>\n"),
    );
    expect(
      refused(
        run(
          [
            move(
              handleOf(fixture, MAIN_PATH, element("h2")),
              handleOf(fixture, MAIN_PATH, element("ol")),
            ),
          ],
          fixture,
        ),
      ),
    ).toMatchObject(reason("KST_EDIT_OPERATION_REFUSED", "capture"));
  });

  test("after a move to another module, a handle to the element refuses moved and an alias follows it", () => {
    const fixture = moving();
    const em = handleOf(fixture, MAIN_PATH, element("em"));
    expect(
      refused(
        run(
          [
            move(em, other),
            { kind: "jsx.property.set", target: em, name: "class", valueExpression: '"x"' },
          ],
          fixture,
        ),
      ),
    ).toMatchObject({ index: 1, ...reason("KST_SOURCE_OPERATION_INAPPLICABLE", "moved") });
    const added = { kind: "alias", name: "added" } as const;
    const outcome = applied(
      run(
        [
          {
            kind: "jsx.insert",
            parent: handleOf(fixture, MAIN_PATH, element("div")),
            placement: { kind: "first" },
            source: "<s />",
            as: "added",
          },
          move(added, other),
          { kind: "jsx.property.set", target: added, name: "class", valueExpression: '"x"' },
        ],
        fixture,
      ),
    );
    expect(textOf(outcome, SIDE.path)).toContain('      <s class="x" />\n');
    expect(outcome.aliases.added).toMatchObject({ path: SIDE.path });
    expectRoundTrip(outcome, fixture.sources);
  });

  test("an import moves under its local name, or under the destination's local for the same binding", () => {
    const renamed = MOVE.replace(
      'import { Card } from "./card";',
      'import { Card as C } from "./card";',
    ).replace("<Card ", "<C ");
    const bare = moving(renamed);
    const kept = applied(run([move(handleOf(bare, MAIN_PATH, element("C")), other)], bare));
    expect(textOf(kept, SIDE.path)).toContain('import { Card as C } from "./card";\n');
    expect(textOf(kept, SIDE.path)).toContain('      <C title="fixed" />\n');
    expectRoundTrip(kept, bare.sources);
    const importing = moving(
      renamed,
      `import { Card } from "./card";\n${SIDE.source.replace("<hr />", '<Card title="own" />')}`,
    );
    const reused = applied(
      run([move(handleOf(importing, MAIN_PATH, element("C")), other)], importing),
    );
    expect(textOf(reused, SIDE.path)).toContain('      <Card title="fixed" />\n');
    expect(textOf(reused, SIDE.path)).not.toContain(" as C");
    expectRoundTrip(reused, importing.sources);
  });

  test("a type-only import moves as a type import", () => {
    const fixture = moving(
      MOVE.replace(
        'import { helper } from "./util";',
        'import { helper, type Item } from "./util";',
      ).replace("<p>{helper(1)}</p>", "<p>{(helper(1) as unknown as Item).id}</p>"),
    );
    const outcome = applied(
      run([move(handleOf(fixture, MAIN_PATH, element("p")), other)], fixture),
    );
    expect(textOf(outcome, SIDE.path)).toContain(
      'import type { Item } from "./util";\nimport { helper } from "./util";\n',
    );
    expectRoundTrip(outcome, fixture.sources);
  });

  test("a read of the destination's own declaration needs no import; under another local name it refuses", () => {
    const side = `${SIDE.source}\nexport function Thing() {\n  return <i />;\n}\n`;
    const fixture = moving(
      MOVE.replace('import { helper } from "./util";', 'import { Thing } from "./side";').replace(
        "<p>{helper(1)}</p>",
        "<p><Thing /></p>",
      ),
      side,
    );
    const outcome = applied(
      run([move(handleOf(fixture, MAIN_PATH, element("p")), other)], fixture),
    );
    expect(textOf(outcome, SIDE.path)).not.toContain("import");
    expect(textOf(outcome, MAIN_PATH)).not.toContain('"./side"');
    expectRoundTrip(outcome, fixture.sources);
    const aliased = moving(
      MOVE.replace(
        'import { helper } from "./util";',
        'import { Thing as T } from "./side";',
      ).replace("<p>{helper(1)}</p>", "<p><T /></p>"),
      side,
    );
    expect(
      refused(run([move(handleOf(aliased, MAIN_PATH, element("p")), other)], aliased)),
    ).toMatchObject(reason("KST_EDIT_OPERATION_REFUSED", "capture"));
  });

  test("an import whose local the destination binds otherwise refuses name-collision", () => {
    const fixture = moving(
      MOVE,
      SIDE.source.replace(
        "export function Side",
        "function helper() {\n  return 1;\n}\n\nexport function Side",
      ),
    );
    expect(
      refused(run([move(handleOf(fixture, MAIN_PATH, element("p")), other)], fixture)),
    ).toMatchObject(reason("KST_EDIT_OPERATION_REFUSED", "name-collision"));
  });

  test("the reference walk with prop reads adds them and keeps every other site, a component's parameter types included", () => {
    const fixture = moving(
      `${MOVE}\ntype Tone = "a";\n\nexport function Badge(props: { tone: Tone }) {\n  return <i>{props.tone}</i>;\n}\n`,
    );
    const nf = fixture.project.files.find((file) => file.path === MAIN_PATH)!.nf;
    const plain = referenceSites(nf, new Set());
    const withProps = referenceSites(nf, new Set(), true);
    expect(withProps.filter((site) => site.prop !== true)).toEqual(plain);
    expect(plain.some((site) => site.name === "Tone" && site.namespace === "type")).toBe(true);
    expect(withProps.filter((site) => site.prop === true).map((site) => site.name)).toEqual([
      "props",
      "props",
      "row",
      "props",
    ]);
  });

  test("a last child holding a JSX comment moves with it, in its module and to another", () => {
    const fixture = moving(
      MOVE.replace(
        "      <u>{own(1)}</u>\n",
        "      <dl>\n        <s />\n        <dd>{/* dd-inner */} x</dd>\n      </dl>\n",
      ),
    );
    const dd = handleOf(fixture, MAIN_PATH, element("dd"));
    for (const parent of [local, other]) {
      const outcome = applied(run([move(dd, parent)], fixture));
      expect(textOf(outcome, parent.path), parent.path).toContain("/* dd-inner */");
      expectRoundTrip(outcome, fixture.sources);
    }
  });

  test("a comment after the text that follows a last child refuses its removal or move", () => {
    const fixture = moving(
      MOVE.replace(
        "      <u>{own(1)}</u>\n",
        "      <dl>\n        <s />\n        <dt /> {/* t-note */}\n      </dl>\n",
      ),
    );
    const dt = handleOf(fixture, MAIN_PATH, element("dt"));
    for (const operation of [
      { kind: "jsx.remove", target: dt } as const,
      move(dt, local),
      move(dt, other),
    ]) {
      expect(refused(run([operation], fixture)), operation.kind).toMatchObject(
        reason("KST_EDIT_OPERATION_REFUSED", "comment-placement"),
      );
    }
  });

  test.each([
    {
      label: "a JSX comment child",
      from: "<p>{helper(1)}</p>",
      to: "<p>\n        {/* why */}\n        {helper(1)}\n      </p>",
    },
    {
      label: "a comment before a call",
      from: "<p>{helper(1)}</p>",
      to: "<p>{/* why */ helper(1)}</p>",
    },
    {
      label: "a comment in an attribute",
      from: '<Card title="fixed" />',
      to: '<Card title={/* why */ "fixed"} />',
    },
  ])("$label inside the element moves with it, in its module and to another", ({ from, to }) => {
    const fixture = moving(MOVE.replace(from, to));
    const target = handleOf(fixture, MAIN_PATH, element(from.startsWith("<p") ? "p" : "Card"));
    for (const parent of [local, other]) {
      const outcome = applied(run([move(target, parent)], fixture));
      const text = textOf(outcome, parent.path);
      expect(text.indexOf("/* why */"), parent.path).toBeGreaterThan(text.indexOf("<aside>"));
      expect(text.split("/* why */"), parent.path).toHaveLength(2);
      if (parent.path !== MAIN_PATH) expect(textOf(outcome, MAIN_PATH)).not.toContain("/* why */");
      expectRoundTrip(outcome, fixture.sources);
    }
  });
});

describe("assembly record operations", () => {
  const record = assemblyRecordFixture();
  const path = "app/Issues.assembly.ts";
  const module = { kind: "module", path } as const;

  test("a created module that holds only its record is not empty", () => {
    const fixture = project();
    const outcome = applied(
      run(
        [
          { kind: "module.create", path },
          { kind: "module.assembly.set", module, record },
        ],
        fixture,
      ),
    );
    expect(outcome.operations.map((row) => row.status)).toEqual(["created", "created"]);
    expect(outcome.changed).toHaveLength(1);
    const created = outcome.changed[0]!;
    expect(created).toMatchObject({ path, created: true });
    expect(created.file.nf.children.map((node) => node.kind)).toEqual(["Assembly"]);
    expect(assemblyRecordOfModuleV1(created.file.nf)).toEqual(record);
    expect(created.text).toBe(`${assemblyMarker(record)}\n`);
    expectRoundTrip(outcome, fixture.sources);
    // Without a record, or once the batch removes it again, the created module is still empty.
    for (const operations of [
      [{ kind: "module.create", path }],
      [
        { kind: "module.create", path },
        { kind: "module.assembly.set", module, record },
        { kind: "module.assembly.set", module },
      ],
    ] as const) {
      expect(refused(run(operations, fixture))).toMatchObject({
        index: 0,
        diagnostic: { repair: { params: { reason: "empty-module" } } },
      });
    }
  });

  test("the record is set, replaced and removed on a module with code, which keeps its comments", () => {
    const fixture = project();
    const set = applied(
      run(
        [{ kind: "module.assembly.set", module: { kind: "module", path: MAIN_PATH }, record }],
        fixture,
      ),
    );
    const text = textOf(set, MAIN_PATH);
    expect(text.startsWith("/** @assembly a:fixture r:")).toBe(true);
    for (const note of ["// Leading note on App.", "// trailing note"])
      expect(text).toContain(note);
    expectRoundTrip(set, fixture.sources);
    const held = project(text);
    expect(
      applied(
        run(
          [{ kind: "module.assembly.set", module: { kind: "module", path: MAIN_PATH }, record }],
          held,
        ),
      ),
    ).toMatchObject({ verification: "none", changed: [], operations: [{ status: "unchanged" }] });
    const next = assemblyRecordFixture("a:fixture", { collection: "tasks" });
    const replaced = applied(
      run(
        [
          {
            kind: "module.assembly.set",
            module: { kind: "module", path: MAIN_PATH },
            record: next,
          },
        ],
        held,
      ),
    );
    expect(replaced.operations[0]!.status).toBe("changed");
    expect(assemblyRecordOfModuleV1(replaced.changed[0]!.file.nf)).toEqual(next);
    expectRoundTrip(replaced, held.sources);
    const removed = applied(
      run([{ kind: "module.assembly.set", module: { kind: "module", path: MAIN_PATH } }], held),
    );
    expect(textOf(removed, MAIN_PATH)).toBe(
      printProject(fixture.project).find((file) => file.path === MAIN_PATH)!.text,
    );
    expectRoundTrip(removed, held.sources);
  });

  test("code a batch adds lands before the record, and the record blocks no other operation", () => {
    const fixture = project(`${assemblyMarker(record)}\n${MAIN}`);
    const main = { kind: "module", path: MAIN_PATH } as const;
    const app = handleOf(
      fixture,
      MAIN_PATH,
      (node) => node.kind === "ComponentDecl" && node.atoms[0] === "App",
    );
    const outcome = applied(
      run(
        [
          {
            kind: "declaration.create",
            owner: main,
            placement: { kind: "after", target: app },
            source: "export const last = 1;",
          },
          {
            kind: "declaration.create",
            owner: main,
            placement: { kind: "start" },
            source: "const first = 0;",
          },
          {
            kind: "module.import.ensure",
            module: main,
            binding: { kind: "package", packageName: "@acme/ui", exportName: "Badge" },
          },
          { kind: "jsx.insert", parent: APP, placement: { kind: "last" }, source: "<Badge />" },
        ],
        fixture,
      ),
    );
    const file = outcome.changed.find((row) => row.path === MAIN_PATH)!.file;
    expect(file.nf.children.map((node) => node.kind)).toEqual([
      "ImportDecl",
      "ImportDecl",
      "ImportDecl",
      "ImportDecl",
      "VarDecl",
      "ComponentDecl",
      "VarDecl",
      "Assembly",
    ]);
    expect(assemblyRecordOfModuleV1(file.nf)).toEqual(record);
    expectRoundTrip(outcome, fixture.sources);
    // The record is no declaration, element or expression target.
    const handle = handleOf(fixture, MAIN_PATH, (node) => node.kind === "Assembly");
    expect(
      refused(run([{ kind: "declaration.remove", target: handle }], fixture)).diagnostic,
    ).toMatchObject({
      code: "KST_SOURCE_OPERATION_INAPPLICABLE",
      repair: { params: { reason: "declaration" } },
    });
    expect(
      refused(run([{ kind: "expression.replace", target: handle, source: "1" }], fixture))
        .diagnostic,
    ).toMatchObject({
      code: "KST_SOURCE_OPERATION_INAPPLICABLE",
      repair: { params: { reason: "expression" } },
    });
  });

  test("a record nested in a declaration is the module's: edits and removal of that declaration keep it", () => {
    const fixture = project(
      `${MAIN}export function Holder() {\n  ${assemblyMarker(record)}\n  return 1;\n}\n`,
    );
    const main = { kind: "module", path: MAIN_PATH } as const;
    const holder = handleOf(
      fixture,
      MAIN_PATH,
      (node) => node.atoms[0] === "Holder" && node.kind.endsWith("Decl"),
    );
    const next = assemblyRecordFixture("a:fixture", { collection: "tasks" });
    for (const [operations, expected] of [
      [
        [{ kind: "jsx.insert", parent: APP, placement: { kind: "last" }, source: "<b>new</b>" }],
        record,
      ],
      [[{ kind: "module.assembly.set", module: main, record: next }], next],
      [[{ kind: "declaration.remove", target: holder }], record],
    ] as const) {
      const outcome = applied(run(operations, fixture));
      const text = textOf(outcome, MAIN_PATH);
      expect(
        assemblyRecordOfModuleV1(outcome.changed.find((row) => row.path === MAIN_PATH)!.file.nf),
      ).toEqual(expected);
      // A change prints the record once, at the module's top.
      expect(text.startsWith("/** @assembly a:"), operations[0].kind).toBe(true);
      expect(text.match(/@assembly/gu), operations[0].kind).toHaveLength(1);
      expect(text.includes("Holder"), operations[0].kind).toBe(
        operations[0].kind !== "declaration.remove",
      );
      expectRoundTrip(outcome, fixture.sources);
    }
  });

  test("a malformed record, or one whose seal does not match its fields, refuses as a request shape", () => {
    // A write never leaves a diverged record: well-formed fields under a stale seal refuse too.
    for (const unsealed of [
      { ...record, id: "i:fixture" },
      { ...record, params: { collection: "tasks" } },
      { ...record, id: "a:other" },
    ]) {
      const outcome = refused(
        run([
          {
            kind: "module.assembly.set",
            module: { kind: "module", path: MAIN_PATH },
            record: unsealed,
          },
        ]),
      );
      expect(outcome).toMatchObject({
        index: 0,
        diagnostic: {
          code: "KST_SOURCE_REQUEST_INVALID",
          repair: { params: { reason: "request-shape", field: "record" } },
        },
      });
    }
  });

  test("operation source that carries a record refuses and says why", () => {
    const main = { kind: "module", path: MAIN_PATH } as const;
    for (const operation of [
      {
        kind: "declaration.create",
        owner: main,
        placement: { kind: "start" },
        source: `${assemblyMarker(record)}\nexport const first = 0;`,
      },
      {
        kind: "jsx.insert",
        parent: APP,
        placement: { kind: "last" },
        source: `<b>{${assemblyMarker(record)} 1}</b>`,
      },
    ] as const) {
      const outcome = refused(run([operation]));
      expect(outcome.diagnostic).toMatchObject({
        code: "KST_ASSEMBLY_RECORD_INVALID",
        repair: { id: "fix-assembly-record", params: { reason: "operand" } },
      });
      expect(outcome.diagnostic.message).toContain(
        "operation source cannot carry an assembly record",
      );
    }
  });

  test("module.remove refuses a module that holds a record until the batch removes the record", () => {
    const fixture = project(MAIN, [{ path, source: `${assemblyMarker(record)}\n` }]);
    expect(refused(run([{ kind: "module.remove", path }], fixture))).toMatchObject({
      index: 0,
      diagnostic: {
        code: "KST_REMOVAL_LEAVES_DEPENDENTS",
        repair: { id: "fix-route-removal", params: { path, reason: "assembly-record" } },
      },
    });
    const outcome = applied(
      run(
        [
          { kind: "module.assembly.set", module },
          { kind: "module.remove", path },
        ],
        fixture,
      ),
    );
    expect(outcome).toMatchObject({ changed: [], removed: [path] });
  });
});

describe("element property and text operations", () => {
  const BUTTON =
    "export function Button(props: { class?: string; onClick?: () => void; children?: unknown }) {\n" +
    "  return <button class={props.class} onClick={props.onClick}>{props.children}</button>;\n}\n";
  const EDIT = `import { createSignal } from "solid-js";
import { Button } from "./button";

function save() {}

export default function App(props: { name: string; rest: { id: string } }) {
  const [count] = createSignal(0);
  return (
    <div>
      <p class="a" title="t">Hello</p>
      <b {...props.rest} class="a" />
      <i class="a" {...props.rest} />
      <Button class="bg-green-500" onClick={save}>Save</Button>
      <span>Hello {props.name}</span>
      <style>a</style>
      <>
        <hr />
      </>
      {count()}
    </div>
  );
}
`;
  const edited = (main = EDIT) => project(main, [{ path: "app/button.tsx", source: BUTTON }]);
  const at = (fixture: ReturnType<typeof project>, tag: string) =>
    handleOf(fixture, MAIN_PATH, element(tag));
  const fragment = (fixture: ReturnType<typeof project>) =>
    handleOf(fixture, MAIN_PATH, (node) => node.kind === "Fragment");
  const reason = (code: string, name: string) => ({
    diagnostic: { code, repair: { params: { reason: name } } },
  });
  /** The final element an operation result names. */
  const resultElement = (outcome: Applied, index = 0): NormNode => {
    const ref = outcome.operations[index]!.refs![0]!;
    if (ref.kind !== "node") throw new Error("expected a node ref");
    return nodeOf(outcome, ref);
  };

  test.each<{ label: string; tag: string; name: string; value: NfOperandV1; opening: string }>([
    {
      label: "an explicit property in place",
      tag: "p",
      name: "class",
      value: '"b"',
      opening: '<p class="b" title="t">',
    },
    {
      label: "an explicit property after a spread",
      tag: "b",
      name: "class",
      value: '"b"',
      opening: '<b {...props.rest} class="b" />',
    },
    {
      label: "an explicit property before a spread, which stays after it",
      tag: "i",
      name: "class",
      value: '"b"',
      opening: '<i class="b" {...props.rest} />',
    },
    {
      label: "a missing property after the last attribute, a spread included",
      tag: "i",
      name: "title",
      value: '"b"',
      opening: '<i class="a" {...props.rest} title="b" />',
    },
    {
      label: "className as class",
      tag: "Button",
      name: "className",
      value: '"bg-red-500"',
      opening: '<Button class="bg-red-500" onClick={save}>',
    },
    {
      label: "a reactive expression",
      tag: "p",
      name: "class",
      value: 'count() > 1 ? "x" : "y"',
      opening: '<p class={count() > 1 ? "x" : "y"} title="t">',
    },
    {
      label: "a prop read",
      tag: "p",
      name: "title",
      value: "props.name",
      opening: '<p class="a" title={props.name}>',
    },
    {
      label: "a namespaced name",
      tag: "p",
      name: "prop:title",
      value: "save",
      opening: '<p class="a" title="t" prop:title={save}>',
    },
    {
      label: "an NF operand",
      tag: "p",
      name: "aria-label",
      value: { kind: "nf", nodes: [{ kind: "StrLit", atoms: ['say "hi"'], children: [] }] },
      opening: '<p class="a" title="t" aria-label="say &quot;hi&quot;">',
    },
  ])("jsx.property.set writes $label", ({ tag, name, value, opening }) => {
    const fixture = edited();
    const outcome = applied(
      run(
        [{ kind: "jsx.property.set", target: at(fixture, tag), name, valueExpression: value }],
        fixture,
      ),
    );
    expect(textOf(outcome, MAIN_PATH)).toContain(`      ${opening}\n`);
    expect(outcome.operations[0]!.status).toBe("changed");
    expect(resultElement(outcome)).toMatchObject({ kind: "Element", atoms: [tag] });
    expect(outcome.verification).toBe("direct");
    expectRoundTrip(outcome, fixture.sources);
  });

  test("jsx.property.set never leaves a batch trusted, with a host-issued value appended or replaced", () => {
    for (const name of ["ref", "title"]) {
      const fixture = edited();
      const outcome = applied(
        run(
          [
            {
              kind: "jsx.property.set",
              target: at(fixture, "p"),
              name,
              valueExpression: issueTrustedNfOperandV1([
                { kind: "StrLit", atoms: ["s"], children: [] },
              ]),
            },
          ],
          fixture,
        ),
      );
      expect(outcome.verification, name).toBe("direct");
    }
  });

  test.each([
    { label: "an attribute among others", tag: "p", name: "title", opening: '<p class="a">' },
    {
      label: "the last attribute, which leaves none",
      tag: "p",
      name: "class",
      opening: '<p title="t">',
    },
    {
      label: "className as class",
      tag: "Button",
      name: "className",
      opening: "<Button onClick={save}>",
    },
    {
      label: "an explicit attribute after a spread, which stays",
      tag: "b",
      name: "class",
      opening: "<b {...props.rest} />",
    },
  ])("jsx.property.remove removes $label", ({ tag, name, opening }) => {
    const fixture = edited();
    const outcome = applied(
      run([{ kind: "jsx.property.remove", target: at(fixture, tag), name }], fixture),
    );
    expect(textOf(outcome, MAIN_PATH)).toContain(`      ${opening}`);
    expect(outcome.operations[0]!.status).toBe("changed");
    expect(resultElement(outcome)).toMatchObject({ kind: "Element", atoms: [tag] });
    expectRoundTrip(outcome, fixture.sources);
  });

  test("jsx.property.remove refuses an absent property, one a spread may supply, a fragment and a comment at the property", () => {
    const fixture = edited();
    const remove = (target: NfElementTargetV1, name: string, from = fixture) =>
      refused(run([{ kind: "jsx.property.remove", target, name }], from));
    expect(remove(at(fixture, "span"), "title")).toMatchObject({
      index: 0,
      ...reason("KST_SOURCE_OPERATION_INAPPLICABLE", "absent-property"),
    });
    expect(remove(at(fixture, "b"), "title")).toMatchObject({
      index: 0,
      ...reason("KST_SOURCE_OPERATION_INAPPLICABLE", "spread-property"),
    });
    expect(remove(fragment(fixture), "class")).toMatchObject(
      reason("KST_SOURCE_OPERATION_INAPPLICABLE", "jsx-form"),
    );
    expect(remove(at(fixture, "p"), "bad name")).toMatchObject({
      diagnostic: { code: "KST_SOURCE_REQUEST_INVALID" },
    });
    for (const comment of ['<p class={/* note */ "a"}', '<p /* note */ class="a"']) {
      const commented = edited(EDIT.replace('<p class="a"', comment));
      expect(remove(at(commented, "p"), "class", commented), comment).toMatchObject(
        reason("KST_EDIT_OPERATION_REFUSED", "comment-placement"),
      );
    }
  });

  test("jsx.property.remove keeps a comment at the same property of a child element", () => {
    const fixture = edited(
      EDIT.replace("    <div>\n", '    <div class="outer">\n').replace(
        '<p class="a"',
        '<p class={/* note */ "a"}',
      ),
    );
    const outcome = applied(
      run([{ kind: "jsx.property.remove", target: at(fixture, "div"), name: "class" }], fixture),
    );
    const text = textOf(outcome, MAIN_PATH);
    expect(text).toContain("    <div>\n");
    expect(text).toContain("/* note */");
    expectRoundTrip(outcome, fixture.sources);
  });

  test("jsx.property.remove keeps a JSX comment elsewhere in the component and refuses one inside the removed property", () => {
    // An attribute has no observed source row, so every JSX comment of an enclosing element
    // counted as possibly trailing it.
    const fixture = edited(EDIT.replace("    <div>\n", "    <div>\n      {/* note */}\n"));
    const outcome = applied(
      run([{ kind: "jsx.property.remove", target: at(fixture, "p"), name: "class" }], fixture),
    );
    const text = textOf(outcome, MAIN_PATH);
    expect(text).toContain('{/* note */}\n      <p title="t">');
    expectRoundTrip(outcome, fixture.sources);
    const inside = edited(
      EDIT.replace("    <div>\n", "    <div>\n      {/* note */}\n").replace(
        "onClick={save}",
        "onClick={() => {\n        // why\n        save();\n      }}",
      ),
    );
    const refusal = refused(
      run([{ kind: "jsx.property.remove", target: at(inside, "Button"), name: "onClick" }], inside),
    );
    expect(refusal).toMatchObject(reason("KST_EDIT_OPERATION_REFUSED", "comment-placement"));
    expect(refusal.diagnostic.message).toContain("// why");
  });

  test("jsx.property.set with the value an attribute already has is unchanged", () => {
    const fixture = edited();
    const outcome = applied(
      run(
        [
          {
            kind: "jsx.property.set",
            target: at(fixture, "p"),
            name: "class",
            valueExpression: "'a'",
          },
        ],
        fixture,
      ),
    );
    expect(outcome).toMatchObject({
      verification: "none",
      changed: [],
      operations: [{ status: "unchanged", refs: [at(fixture, "p")] }],
    });
  });

  test("jsx.property.set refuses a fragment, a bad name and a value that is not one admitted expression", () => {
    const fixture = edited();
    const p = at(fixture, "p");
    const set = (target: NfElementTargetV1, name: string, valueExpression: NfOperandV1) =>
      refused(run([{ kind: "jsx.property.set", target, name, valueExpression }], fixture));
    expect(set(fragment(fixture), "class", '"b"')).toMatchObject({
      index: 0,
      ...reason("KST_SOURCE_OPERATION_INAPPLICABLE", "jsx-form"),
    });
    expect(
      set(
        handleOf(fixture, MAIN_PATH, (node) => node.kind === "StrLit" && node.atoms[0] === "t"),
        "class",
        '"b"',
      ),
    ).toMatchObject(reason("KST_SOURCE_OPERATION_INAPPLICABLE", "target"));
    expect(
      set("b3:0123456789abcdef0123456789abcdef:app/main.tsx#Element:0", "class", '"b"'),
    ).toMatchObject(reason("KST_EDIT_OPERATION_REFUSED", "text-handle"));
    for (const name of ["bad name", "1x", "a:b:c", ""]) {
      expect(set(p, name, '"b"'), name).toMatchObject({
        index: 0,
        diagnostic: {
          code: "KST_SOURCE_REQUEST_INVALID",
          repair: { params: { reason: "invalid-identifier", field: "name" } },
        },
      });
    }
    // One expression only: a second expression or a second attribute cannot ride in the value.
    for (const value of ["1 2", '"a"} title={"c"', "", { kind: "nf" as const, nodes: [] }]) {
      expect(set(p, "class", value), JSON.stringify(value)).toMatchObject(
        reason("KST_SOURCE_OPERATION_INAPPLICABLE", "expression"),
      );
    }
    expect(set(p, "class", '/* note */ "b"')).toMatchObject(
      reason("KST_EDIT_OPERATION_REFUSED", "comment-placement"),
    );
    // The value keeps the forms normalization gives an attribute: this refuses as its source does.
    expect(set(at(fixture, "Button"), "onClick", '"go"').diagnostic.code).toBe(
      "KST_INVALID_JSX_ATTRIBUTE_OR_CHILD",
    );
    // A lowercase event name is a plain attribute in Solid 2.0: a function value there is refused with the handler name.
    expect(set(p, "onclick", "() => save()")).toMatchObject({
      diagnostic: {
        code: "KST_LOWERCASE_EVENT_ATTRIBUTE",
        repair: {
          id: "rename-event-attribute",
          params: { name: "onclick", replacement: "onClick" },
        },
      },
    });
  });

  test("jsx.property.set keeps a comment beside the value and refuses to drop one inside it", () => {
    const beside = edited(EDIT.replace('<p class="a"', '<p class={/* note */ "a"}'));
    const kept = applied(
      run(
        [
          {
            kind: "jsx.property.set",
            target: at(beside, "p"),
            name: "class",
            valueExpression: '"b"',
          },
        ],
        beside,
      ),
    );
    expect(textOf(kept, MAIN_PATH)).toContain('class={/* note */ "b"}');
    expectRoundTrip(kept, beside.sources);
    const inside = edited(EDIT.replace('<p class="a"', "<p class={String(/* note */ count())}"));
    expect(
      refused(
        run(
          [
            {
              kind: "jsx.property.set",
              target: at(inside, "p"),
              name: "class",
              valueExpression: '"b"',
            },
          ],
          inside,
        ),
      ),
    ).toMatchObject(reason("KST_EDIT_OPERATION_REFUSED", "comment-placement"));
  });

  test("no element holds a repeated property name for jsx.property.set to meet", () => {
    const id = (value: string): NfFragmentNodeV1 => ({
      kind: "Attr",
      atoms: ["id"],
      children: [{ kind: "StrLit", atoms: [value], children: [] }],
    });
    const twice: NfFragmentNodeV1 = {
      kind: "Element",
      atoms: ["hr"],
      children: [{ kind: "AttrList", atoms: [], children: [id("1"), id("2")] }, MISSING, MISSING],
    };
    const fixture = edited();
    expect(
      refused(
        run(
          [
            {
              kind: "jsx.insert",
              parent: APP,
              placement: { kind: "last" },
              source: { kind: "nf", nodes: [twice] },
              as: "twice",
            },
            {
              kind: "jsx.property.set",
              target: { kind: "alias", name: "twice" },
              name: "id",
              valueExpression: '"3"',
            },
          ],
          fixture,
        ),
      ),
    ).toMatchObject({ index: 0, ...reason("KST_EDIT_OPERATION_REFUSED", "unsupported-construct") });
    expect(() =>
      normalize([
        { path: MAIN_PATH, source: 'export function App() { return <hr id="1" id="2" />; }' },
      ]),
    ).toThrow(/KST_INVALID_JSX_ATTRIBUTE_OR_CHILD/u);
  });

  test.each([
    {
      label: "one text child",
      tag: "p",
      text: "Welcome home!",
      lines: '<p class="a" title="t">Welcome home!</p>',
    },
    {
      label: "a component's text child",
      tag: "Button",
      text: "The Orders, 2026!",
      lines: '<Button class="bg-green-500" onClick={save}>The Orders, 2026!</Button>',
    },
    {
      label: "an element with no content",
      tag: "b",
      text: "Go",
      lines: '<b {...props.rest} class="a">\n        Go\n      </b>',
    },
    {
      label: "JSX syntax characters as text",
      tag: "p",
      text: "a < b & {c}",
      lines: '<p class="a" title="t">a &lt; b &amp; &#123;c&#125;</p>',
    },
    {
      label: "edge and repeated spaces",
      tag: "p",
      text: " lead  and trail ",
      lines: '<p class="a" title="t"> lead &#32;and trail </p>',
    },
    {
      // A blank text spans its start, as normalization spans it (the parity assert compares).
      label: "a blank text",
      tag: "p",
      text: " ",
      lines: '<p class="a" title="t"> </p>',
    },
    {
      label: "a line break and a tab",
      tag: "p",
      text: "one\n\ttwo",
      lines: '<p class="a" title="t">one&#10;&#9;two</p>',
    },
    {
      label: "plain text under a raw-text element",
      tag: "style",
      text: "b",
      lines: "<style>b</style>",
    },
  ])("jsx.content.set writes $label", ({ tag, text, lines }) => {
    const fixture = edited();
    const outcome = applied(
      run(
        [{ kind: "jsx.content.set", target: at(fixture, tag), content: { kind: "text", text } }],
        fixture,
      ),
    );
    expect(textOf(outcome, MAIN_PATH)).toContain(lines);
    expect(outcome.operations[0]!.status).toBe("changed");
    const final = resultElement(outcome);
    expect(final).toMatchObject({ kind: "Element", atoms: [tag] });
    expect(final.children.slice(3)).toMatchObject([{ kind: "JsxText", atoms: [text] }]);
    expectRoundTrip(outcome, fixture.sources);
  });

  test("jsx.content.set with the text an element already has is unchanged", () => {
    const fixture = edited();
    const outcome = applied(
      run(
        [
          {
            kind: "jsx.content.set",
            target: at(fixture, "p"),
            content: { kind: "text", text: "Hello" },
          },
        ],
        fixture,
      ),
    );
    expect(outcome).toMatchObject({
      verification: "none",
      changed: [],
      operations: [{ status: "unchanged", refs: [at(fixture, "p")] }],
    });
  });

  test("jsx.content.set refuses other content, a fragment and a content that is not text", () => {
    const fixture = edited();
    const set = (target: NfNodeHandleV1, content: unknown) =>
      refused(run([{ kind: "jsx.content.set", target, content } as NfOperationV1], fixture));
    const hi = { kind: "text", text: "Hi" };
    // Text beside an expression, element children, and a fragment.
    for (const target of [at(fixture, "span"), at(fixture, "div"), fragment(fixture)]) {
      expect(set(target, hi)).toMatchObject({
        index: 0,
        ...reason("KST_SOURCE_OPERATION_INAPPLICABLE", "jsx-form"),
      });
    }
    for (const content of [
      { kind: "expression", expression: "count()" },
      { kind: "text" },
      { kind: "text", text: 1 },
      undefined,
    ]) {
      expect(set(at(fixture, "p"), content), JSON.stringify(content)).toMatchObject({
        index: 0,
        diagnostic: {
          code: "KST_SOURCE_REQUEST_INVALID",
          repair: { params: { reason: "request-shape", field: "content" } },
        },
      });
    }
  });

  test.each([
    { label: "an empty text", tag: "p", text: "" },
    { label: "a lone surrogate", tag: "p", text: "a\ud800b" },
    { label: "a character reference under a raw-text element", tag: "style", text: "a > b" },
    { label: "two spaces under a raw-text element", tag: "style", text: "a  b" },
    { label: "a brace under a raw-text element", tag: "style", text: "{" },
    {
      label: "an instance marker comment",
      tag: "p",
      text: `/** @template-instance i:x r:${"0".repeat(32)} */`,
    },
    {
      label: "an instance member marker after other text",
      tag: "p",
      text: "see /** @template-instance-member i:x root 0 */",
    },
    {
      label: "an assembly record comment",
      tag: "p",
      text: ` /** @assembly a:x r:${"0".repeat(32)} */`,
    },
    { label: "a doc comment", tag: "p", text: "/** note */" },
    { label: "an unterminated doc comment opener", tag: "p", text: "/** hi" },
  ])(
    "jsx.content.set refuses a text that does not print back to itself or holds a marker opener: $label",
    ({ tag, text }) => {
      const fixture = edited();
      expect(
        refused(
          run(
            [
              {
                kind: "jsx.content.set",
                target: at(fixture, tag),
                content: { kind: "text", text },
              },
            ],
            fixture,
          ),
        ),
      ).toMatchObject({
        index: 0,
        diagnostic: {
          code: "KST_EDIT_OPERATION_REFUSED",
          repair: {
            id: "fix-nf-operation",
            params: { reason: "unsupported-construct", path: MAIN_PATH },
          },
        },
      });
    },
  );

  test("comment-like text without a doc comment opener is text", () => {
    const fixture = edited();
    for (const text of [
      "/* note */",
      "// not a comment /* nor this */",
      "@assembly",
      `/ ** @assembly a:x r:${"0".repeat(32)} */`,
    ]) {
      const outcome = applied(
        run(
          [{ kind: "jsx.content.set", target: at(fixture, "p"), content: { kind: "text", text } }],
          fixture,
        ),
      );
      expect(resultElement(outcome).children.slice(3)).toMatchObject([
        { kind: "JsxText", atoms: [text] },
      ]);
      expectRoundTrip(outcome, fixture.sources);
    }
  });

  test("one batch sets a property and the text of one element, and of an element it inserted", () => {
    const fixture = edited();
    const p = at(fixture, "p");
    const added = { kind: "alias", name: "added" } as const;
    const outcome = applied(
      run(
        [
          { kind: "jsx.property.set", target: p, name: "class", valueExpression: '"text-2xl"' },
          { kind: "jsx.content.set", target: p, content: { kind: "text", text: "Welcome home!" } },
          {
            kind: "jsx.insert",
            parent: APP,
            placement: { kind: "last" },
            source: "<em />",
            as: "added",
          },
          { kind: "jsx.property.set", target: added, name: "title", valueExpression: "props.name" },
          { kind: "jsx.content.set", target: added, content: { kind: "text", text: "new" } },
        ],
        fixture,
      ),
    );
    const text = textOf(outcome, MAIN_PATH);
    expect(text).toContain(
      '      <p class="text-2xl" title="t">\n        Welcome home!\n      </p>\n',
    );
    expect(text).toContain("      <em title={props.name}>\n        new\n      </em>\n");
    expect(outcome.operations.map((row) => row.status)).toEqual([
      "changed",
      "changed",
      "created",
      "changed",
      "changed",
    ]);
    // Both results of one element name its final node.
    expect(outcome.operations[0]!.refs).toEqual(outcome.operations[1]!.refs);
    expect(outcome.aliases.added).toEqual(outcome.operations[4]!.refs![0]);
    expectRoundTrip(outcome, fixture.sources);
  });

  test("caller text beside a host-issued fill fragment is not a trusted batch", () => {
    const fixture = edited();
    const outcome = applied(
      run(
        [
          {
            kind: "jsx.insert",
            parent: APP,
            placement: { kind: "last" },
            source: issueTrustedNfOperandV1([elementNode("hr")]),
          },
          {
            kind: "jsx.content.set",
            target: at(fixture, "p"),
            content: { kind: "text", text: "Hi" },
          },
        ],
        fixture,
      ),
    );
    expect(outcome.verification).toBe("direct");
  });

  test("both operations apply to a program module", () => {
    const path = "karst-programs/demo/Main.tsx";
    const options = {
      programAmbient: { modulePaths: new Set([path]), names: new Set(["navigator"]) },
    };
    const sources = [
      {
        path,
        source:
          'export function View() {\n  return (\n    <main>\n      <h1 class="text-xl">{navigator.language}</h1>\n      <p>Hello</p>\n    </main>\n  );\n}\n',
      },
    ];
    const files = normalizeProjectModulesSync(sources, {
      catalogRecords: FIXTURE_CATALOG_RECORDS,
      ...options,
    }).files;
    const pick = (tag: string): NfNodeHandleV1 => {
      const found: NormNode[] = [];
      const visit = (node: NormNode): void => {
        if (element(tag)(node)) found.push(node);
        node.children.forEach(visit);
      };
      visit(files[0]!.nf);
      return { kind: "node", path, id: found[0]!.id };
    };
    const outcome = applied(
      applyNfOperationsV1({
        catalogRecords: FIXTURE_CATALOG_RECORDS,
        files,
        operations: [
          {
            kind: "jsx.property.set",
            target: pick("h1"),
            name: "class",
            valueExpression: '"text-2xl"',
          },
          {
            kind: "jsx.content.set",
            target: pick("p"),
            content: { kind: "text", text: "Welcome home!" },
          },
        ],
      }),
    );
    expect(textOf(outcome, path)).toContain(
      '      <h1 class="text-2xl">\n        {navigator.language}\n      </h1>\n      <p>Welcome home!</p>\n',
    );
    expectOutcomeColdParity(outcome, sources, {
      catalogRecords: FIXTURE_CATALOG_RECORDS,
      ...options,
    });
  });
  test("a direct batch names the modules caller content wrote", () => {
    const CARD_PARENT = { kind: "component", path: "app/card.tsx", name: "Card" } as const;
    const BUTTON_PARENT = { kind: "component", path: "app/button.tsx", name: "Button" } as const;
    const fill = (parent: Extract<NfOperationV1, { kind: "jsx.insert" }>["parent"]) =>
      ({
        kind: "jsx.insert",
        parent,
        placement: { kind: "last" },
        source: issueTrustedNfOperandV1([elementNode("hr")]),
      }) as const satisfies NfOperationV1;
    // A trusted fill in the card and a caller expression in the app: only the app is direct.
    const fixture = edited();
    const text = applied(
      run(
        [
          fill(CARD_PARENT),
          {
            kind: "jsx.property.set",
            target: at(fixture, "p"),
            name: "title",
            valueExpression: "1",
          },
        ],
        fixture,
      ),
    );
    expect(text.verification).toBe("direct");
    expect(text.changed.map((row) => row.path).sort()).toEqual(["app/card.tsx", MAIN_PATH]);
    expect(text.directPaths).toEqual([MAIN_PATH]);
    expectRoundTrip(text, fixture.sources);
    // Caller text a checked operation wrote beside the fill: no module is direct.
    const checkedText = applied(
      run(
        [
          fill(CARD_PARENT),
          {
            kind: "jsx.content.set",
            target: at(fixture, "p"),
            content: { kind: "text", text: "Hi" },
          },
        ],
        fixture,
      ),
    );
    expect(checkedText.verification).toBe("direct");
    expect(checkedText.directPaths).toEqual([]);
    expectRoundTrip(checkedText, fixture.sources);
    // A move writes its source and its destination; beside trusted fills in both, both are direct.
    const moved = applied(
      run(
        [
          fill(CARD_PARENT),
          fill(APP),
          fill(BUTTON_PARENT),
          {
            kind: "jsx.move",
            target: at(fixture, "p"),
            parent: BUTTON_PARENT,
            placement: { kind: "last" },
          },
        ],
        fixture,
      ),
    );
    expect(moved.verification).toBe("direct");
    expect([...moved.directPaths!].sort()).toEqual(["app/button.tsx", MAIN_PATH]);
    expectRoundTrip(moved, fixture.sources);
    // Moved code keeps where it came from: inserted by the caller or by a fill and moved to
    // another module, also through a second move, it makes its destination direct.
    const carried = (
      source: NfOperandV1,
      moves: readonly Extract<NfOperationV1, { kind: "jsx.move" }>["parent"][],
    ) =>
      applied(
        run(
          [
            { kind: "jsx.insert", parent: APP, placement: { kind: "last" }, source, as: "moved" },
            ...moves.map((parent): NfOperationV1 => ({
              kind: "jsx.move",
              target: { kind: "alias", name: "moved" },
              parent,
              placement: { kind: "last" },
            })),
          ],
          fixture,
        ),
      );
    for (const source of ["<em>caller</em>", issueTrustedNfOperandV1([elementNode("hr")])]) {
      const once = carried(source, [BUTTON_PARENT]);
      expect(once.verification).toBe("direct");
      expect(once.directPaths).toContain("app/button.tsx");
      expectRoundTrip(once, fixture.sources);
      const twice = carried(source, [BUTTON_PARENT, CARD_PARENT]);
      expect(twice.directPaths).toContain("app/card.tsx");
      expectRoundTrip(twice, fixture.sources);
    }
    // A trusted or checked batch names none.
    const trusted = applied(run([fill(CARD_PARENT), fill(APP)], fixture));
    expect(trusted.verification).toBe("trusted");
    expect(trusted.directPaths).toBeUndefined();
    const checked = applied(
      run(
        [
          {
            kind: "jsx.move",
            target: at(fixture, "p"),
            parent: BUTTON_PARENT,
            placement: { kind: "last" },
          },
        ],
        fixture,
      ),
    );
    expect(checked.verification).toBe("checked");
    expect(checked.directPaths).toBeUndefined();
  });
  test.each<Extract<NfOperationV1, { kind: "component.extract" }>["destination"]>([
    { kind: "new-module", path: "app/note.tsx" },
    {
      kind: "existing-module",
      module: { kind: "module", path: "app/card.tsx" },
      placement: { kind: "start" },
    },
  ])("a direct component.extract names its destination: $kind", (destination) => {
    // A refactor is its batch's only operation, so no earlier operation wrote the code it moves:
    // the destination takes the extract's own flags. A written prop type is caller text.
    const fixture = edited();
    const into = destination.kind === "new-module" ? destination.path : destination.module.path;
    const extract = (tag: string, types?: Readonly<Record<string, string>>): NfOperationV1 => ({
      kind: "component.extract",
      target: at(fixture, tag),
      name: "Note",
      destination,
      ...(types === undefined ? {} : { types }),
    });
    // `<p>` reads nothing from outside itself: the extract is checked.
    const checked = applied(run([extract("p")], fixture));
    expect(checked.verification).toBe("checked");
    expect(checked.directPaths).toBeUndefined();
    const direct = applied(run([extract("span", { name: "string" })], fixture));
    expect(direct.verification).toBe("direct");
    expect([...direct.directPaths!].sort()).toEqual([into, MAIN_PATH].sort());
    expect(direct.changed.map((row) => row.path).sort()).toEqual([into, MAIN_PATH].sort());
    expectRoundTrip(direct, fixture.sources);
    // Beside another operation it refuses, so nothing can have written its source first.
    expect(
      refused(
        run(
          [
            {
              kind: "jsx.content.set",
              target: at(fixture, "p"),
              content: { kind: "text", text: "Hi" },
            },
            extract("span", { name: "string" }),
          ],
          fixture,
        ),
      ).diagnostic.code,
    ).toBe("KST_SOURCE_REQUEST_INVALID");
  });
});

describe("collection.field.add", () => {
  const PATH = "app/schema.ts";
  const PEOPLE = `// The people of the directory.
export const People = collection("people", {
  name: { type: "text", required: true }, // shown as the title
  team: { type: "relationship", collection: "teams" },
  ownerId: { type: "text" },
}, { title: "name" });
`;
  const SCHEMA = `import { collection } from "karst/db";\n\n${PEOPLE}\nexport const Teams = collection("teams", { label: { type: "text" } });\n`;
  const SCHEMA_MODULE = { kind: "module", path: PATH } as const;
  const schema = (source = SCHEMA) => project(MAIN, [{ path: PATH, source }]);
  type Fields = Extract<NfOperationV1, { kind: "collection.field.add" }>["fields"];
  type Descriptor = Omit<Fields[number], "name">;
  const add = (fields: Fields, collection = "teams", fixture = schema()) =>
    run([{ kind: "collection.field.add", module: SCHEMA_MODULE, collection, fields }], fixture);
  /** The decoded declaration of `collection` in the changed schema module. */
  const declared = (outcome: Applied, collection: string) =>
    outcome.changed[0]!.file.nf.children.flatMap(
      (node) => collectionStatementFromNode(node) ?? [],
    ).find((row) => row.name === collection)!;
  const refusal = (reason: string, collection: string, field?: string, rule?: string) => ({
    index: 0,
    diagnostic: {
      code: "KST_COLLECTION_FIELD_ADD_REFUSED",
      repair: {
        id: "fix-collection-field",
        params: {
          path: PATH,
          collection,
          reason,
          ...(field === undefined ? {} : { field }),
          ...(rule === undefined ? {} : { rule }),
        },
      },
    },
  });

  test.each<{ label: string; name: string; field: Descriptor; written: string; stored: object }>([
    {
      label: "text",
      name: "phone",
      field: { type: "text" },
      written: '{ type: "text" }',
      stored: { type: { kind: "string" }, optional: true },
    },
    {
      label: "number",
      name: "age",
      field: { type: "number" },
      written: '{ type: "number" }',
      stored: { type: { kind: "number" }, optional: true },
    },
    {
      label: "boolean",
      name: "active",
      field: { type: "boolean" },
      written: '{ type: "boolean" }',
      stored: { type: { kind: "boolean" }, optional: true },
    },
    {
      label: "date",
      name: "birthday",
      field: { type: "date" },
      written: '{ type: "date" }',
      stored: { type: { kind: "date" }, optional: true },
    },
    {
      label: "blob",
      name: "photo",
      field: { type: "blob" },
      written: '{ type: "blob" }',
      stored: { type: { kind: "blob" }, optional: true },
    },
    {
      label: "json",
      name: "meta",
      field: { type: "json" },
      written: '{ type: "json" }',
      stored: { type: { kind: "json" }, optional: true },
    },
    {
      label: "enum",
      name: "status",
      field: { type: "enum", values: ["open", "closed"] },
      written: '{ type: "enum", values: ["open", "closed"] }',
      stored: { type: { kind: "enum", values: ["open", "closed"] }, optional: true },
    },
    {
      label: "enum with colors",
      name: "status",
      field: { colors: { closed: "gray" }, type: "enum", values: ["open", "closed"] },
      written: '{ type: "enum", values: ["open", "closed"], colors: { closed: "gray" } }',
      stored: {
        type: { kind: "enum", values: ["open", "closed"], colors: { closed: "gray" } },
        optional: true,
      },
    },
    {
      label: "unique text",
      name: "email",
      field: { unique: true, type: "text" },
      written: '{ type: "text", unique: true }',
      stored: { type: { kind: "string" }, optional: true, unique: true },
    },
    // The members are written in the decoder's order, whatever order the request holds them in.
    {
      label: "required text with a default",
      name: "phone",
      field: { default: "", required: true, type: "text" },
      written: '{ type: "text", required: true, default: "" }',
      stored: { type: { kind: "string" }, default: "" },
    },
    {
      label: "required number with a negative default",
      name: "age",
      field: { type: "number", required: true, default: -1 },
      written: '{ type: "number", required: true, default: -1 }',
      stored: { type: { kind: "number" }, default: -1 },
    },
    {
      label: "required boolean with a default",
      name: "active",
      field: { type: "boolean", required: true, default: false },
      written: '{ type: "boolean", required: true, default: false }',
      stored: { type: { kind: "boolean" }, default: false },
    },
    {
      label: "required date with a default",
      name: "birthday",
      field: { type: "date", required: true, default: 0 },
      written: '{ type: "date", required: true, default: 0 }',
      stored: { type: { kind: "date" }, default: 0 },
    },
    {
      label: "required enum with a default",
      name: "status",
      field: { type: "enum", required: true, default: "open", values: ["open", "closed"] },
      written: '{ type: "enum", values: ["open", "closed"], required: true, default: "open" }',
      stored: { type: { kind: "enum", values: ["open", "closed"] }, default: "open" },
    },
    {
      label: "required json with a default",
      name: "meta",
      field: { type: "json", required: true, default: { "a b": [1, null, true], c: "x" } },
      written: '{ type: "json", required: true, default: { "a b": [1, null, true], c: "x" } }',
      stored: { type: { kind: "json" }, default: { "a b": [1, null, true], c: "x" } },
    },
    // Explicit descriptor defaults are not written: the declaration stays canonical.
    {
      label: "text with an explicit required: false and unique: false",
      name: "phone",
      field: { type: "text", required: false, unique: false },
      written: '{ type: "text" }',
      stored: { type: { kind: "string" }, optional: true },
    },
  ])("adds a $label field last", ({ name, field, written, stored }) => {
    const fixture = schema();
    const outcome = applied(add([{ name, ...field }], "teams", fixture));
    const text = textOf(outcome, PATH);
    expect(text).toContain(
      `export const Teams = collection("teams", { label: { type: "text" }, ${name}: ${written} });\n`,
    );
    // The other declaration, its comments included, keeps its bytes.
    expect(text).toContain(PEOPLE);
    expect(outcome.operations).toMatchObject([
      { index: 0, status: "changed", refs: [{ kind: "node", path: PATH }] },
    ]);
    expect(nodeOf(outcome, outcome.operations[0]!.refs![0] as NfNodeHandleV1)).toMatchObject({
      kind: "VarDecl",
      exported: true,
    });
    expect(outcome.verification).toBe("checked");
    const statement = declared(outcome, "teams");
    expect(Object.keys(statement.fields)).toEqual(["label", name]);
    expect(statement.fields[name]).toEqual(stored);
    expectRoundTrip(outcome, fixture.sources);
  });

  test("an enum field's colors stay when another field is added", () => {
    const source = SCHEMA.replace(
      'collection("teams", { label: { type: "text" } })',
      'collection("teams", { label: { type: "text" }, stage: { type: "enum", values: ["new", "done"], colors: { done: "green" } } })',
    );
    const fixture = schema(source);
    const outcome = applied(add([{ name: "size", type: "number" }], "teams", fixture));
    expect(textOf(outcome, PATH)).toContain(
      'stage: { type: "enum", values: ["new", "done"], colors: { done: "green" } }, size: { type: "number" } });',
    );
    expect(declared(outcome, "teams").fields.stage).toEqual({
      type: { kind: "enum", values: ["new", "done"], colors: { done: "green" } },
      optional: true,
    });
    expectRoundTrip(outcome, fixture.sources);
  });

  test("adds a date that stamps when an existing field reaches a value, and checks the value", () => {
    const source = SCHEMA.replace(
      'collection("teams", { label: { type: "text" } })',
      'collection("teams", { label: { type: "text" }, stage: { type: "enum", values: ["new", "done"] } })',
    );
    const fixture = schema(source);
    const outcome = applied(
      add([{ name: "doneAt", type: "date", stampWhen: { stage: "done" } }], "teams", fixture),
    );
    expect(textOf(outcome, PATH)).toContain(
      'doneAt: { type: "date", stampWhen: { stage: "done" } }',
    );
    expect(declared(outcome, "teams").fields.doneAt).toEqual({
      type: { kind: "date" },
      optional: true,
      stampWhen: { field: "stage", value: "done" },
    });
    expectRoundTrip(outcome, fixture.sources);
    expect(
      refused(
        add([{ name: "doneAt", type: "date", stampWhen: { stage: "closed" } }], "teams", fixture),
      ),
    ).toMatchObject(refusal("invalid-field", "teams", "doneAt", "invalid-stamp"));
  });

  test("adds a date stamped when a record is created", () => {
    const fixture = schema();
    const outcome = applied(
      add([{ name: "createdAt", type: "date", stampWhen: "create" }], "teams", fixture),
    );
    expect(textOf(outcome, PATH)).toContain('createdAt: { type: "date", stampWhen: "create" }');
    expect(declared(outcome, "teams").fields.createdAt).toEqual({
      type: { kind: "date" },
      optional: true,
      stampWhen: "create",
    });
    expectRoundTrip(outcome, fixture.sources);
  });

  test("adds a link and a join, which the decoder reads back as relations", () => {
    const fixture = schema();
    const outcome = applied(
      add(
        [
          { name: "lead", collection: "people", type: "relationship", unique: true },
          { name: "members", type: "join", on: "team", collection: "people", hasMany: true },
        ],
        "teams",
        fixture,
      ),
    );
    expect(textOf(outcome, PATH)).toContain(
      'export const Teams = collection("teams", { label: { type: "text" }, ' +
        'lead: { type: "relationship", collection: "people", unique: true }, members: { type: "join", collection: "people", on: "team" } });\n',
    );
    const statement = declared(outcome, "teams");
    // A link `lead` is stored as `leadId`.
    expect(statement.fields).toMatchObject({
      leadId: { type: { kind: "reference", entity: "people" }, optional: true, unique: true },
    });
    expect(statement.relations).toMatchObject({
      lead: { kind: "relationship", target: "people", required: false },
      members: { kind: "join", target: "people", on: "team", hasMany: true },
    });
    expectRoundTrip(outcome, fixture.sources);
  });

  test("several fields go last in the order given, after the entries that were there", () => {
    const fixture = schema();
    const outcome = applied(
      add(
        [
          { name: "phone", type: "text" },
          { name: "email", type: "text" },
          { name: "birthday", type: "date" },
          { name: "self", type: "relationship", collection: "people" },
        ],
        "people",
        fixture,
      ),
    );
    const statement = declared(outcome, "people");
    expect(Object.keys(statement.fields)).toEqual([
      "name",
      "teamId",
      "ownerId",
      "phone",
      "email",
      "birthday",
      "selfId",
    ]);
    expect(statement.title).toBe("name");
    // The entries that were there keep their NF.
    const before = collectionStatementFromNode(
      fixture.project.files
        .find((file) => file.path === PATH)!
        .nf.children.find((node) => node.kind === "VarDecl")!,
    )!;
    for (const [name, field] of Object.entries(before.fields))
      expect(statement.fields[name], name).toEqual(field);
    expect(textOf(outcome, PATH)).toContain(
      'export const Teams = collection("teams", { label: { type: "text" } });\n',
    );
    expectRoundTrip(outcome, fixture.sources);
  });

  test("a field on its own line is a unit: each new field adds one line, and fields on one line pass to their statement", () => {
    const fixture = schema();
    const phone: Fields = [
      { name: "phone", type: "text" },
      { name: "email", type: "text", unique: true },
    ];
    const outcome = applied(
      run(
        [
          {
            kind: "collection.field.add",
            module: SCHEMA_MODULE,
            collection: "people",
            fields: phone,
          },
          {
            kind: "collection.field.add",
            module: SCHEMA_MODULE,
            collection: "teams",
            fields: [{ name: "size", type: "number" }],
          },
        ],
        fixture,
      ),
    );
    // `People` keeps its comments, its lines and its trailing comma; `Teams`, written on one line, is printed again.
    const text = SCHEMA.replace(
      '  ownerId: { type: "text" },\n',
      '  ownerId: { type: "text" },\n  phone: { type: "text" },\n  email: { type: "text", unique: true },\n',
    ).replace(
      '{ label: { type: "text" } }',
      '{ label: { type: "text" }, size: { type: "number" } }',
    );
    expect(textOf(outcome, PATH)).toBe(text);
    const changed = outcome.changed.find((entry) => entry.path === PATH)!;
    expect(changed.reprinted).toBeUndefined();
    expect(changed.hunks!.map((hunk) => [SCHEMA.slice(hunk.start, hunk.end), hunk.text])).toEqual([
      ["", '  phone: { type: "text" },\n  email: { type: "text", unique: true },\n'],
      [
        'export const Teams = collection("teams", { label: { type: "text" } });\n',
        'export const Teams = collection("teams", { label: { type: "text" }, size: { type: "number" } });\n',
      ],
    ]);
    expect(Object.keys(declared(outcome, "people").fields)).toEqual([
      "name",
      "teamId",
      "ownerId",
      "phone",
      "email",
    ]);
    expectRoundTrip(outcome, fixture.sources);
  });

  test("an empty fields object and a declaration without a binding take fields", () => {
    const fixture = schema('import { collection } from "karst/db";\n\ncollection("notes", {});\n');
    const outcome = applied(add([{ name: "body", type: "text" }], "notes", fixture));
    expect(textOf(outcome, PATH)).toBe(
      'import { collection } from "karst/db";\n\ncollection("notes", { body: { type: "text" } });\n',
    );
    expectRoundTrip(outcome, fixture.sources);
  });

  test("two operations of one batch add to one declaration in turn", () => {
    const fixture = schema();
    const phone = {
      kind: "collection.field.add",
      module: SCHEMA_MODULE,
      collection: "teams",
      fields: [{ name: "phone", type: "text" }],
    } as const;
    const outcome = applied(
      run(
        [
          phone,
          {
            kind: "collection.field.add",
            module: SCHEMA_MODULE,
            collection: "teams",
            fields: [{ name: "email", type: "text" }],
          },
        ],
        fixture,
      ),
    );
    expect(Object.keys(declared(outcome, "teams").fields)).toEqual(["label", "phone", "email"]);
    expect(outcome.operations[0]!.refs).toEqual(outcome.operations[1]!.refs);
    expectRoundTrip(outcome, fixture.sources);
    expect(refused(run([phone, phone], fixture))).toMatchObject({
      ...refusal("name-taken", "teams", "phone"),
      index: 1,
    });
  });

  test("never leaves a batch trusted beside a host-issued fill fragment", () => {
    const fixture = schema();
    const outcome = applied(
      run(
        [
          {
            kind: "jsx.insert",
            parent: APP,
            placement: { kind: "last" },
            source: issueTrustedNfOperandV1([elementNode("hr")]),
          },
          {
            kind: "collection.field.add",
            module: SCHEMA_MODULE,
            collection: "teams",
            fields: [{ name: "phone", type: "text" }],
          },
        ],
        fixture,
      ),
    );
    expect(outcome.verification).toBe("direct");
  });

  test("refuses a collection the named module does not declare", () => {
    const phone = [{ name: "phone", type: "text" }];
    expect(refused(add(phone, "nobody"))).toMatchObject(refusal("no-declaration", "nobody"));
    // The declaration is looked up in the named module only.
    expect(
      refused(
        run(
          [
            {
              kind: "collection.field.add",
              module: mainModule,
              collection: "teams",
              fields: phone,
            },
          ],
          schema(),
        ),
      ),
    ).toMatchObject({
      index: 0,
      diagnostic: {
        code: "KST_COLLECTION_FIELD_ADD_REFUSED",
        repair: { params: { path: MAIN_PATH, collection: "teams", reason: "no-declaration" } },
      },
    });
    expect(
      refused(
        run(
          [
            {
              kind: "collection.field.add",
              module: { kind: "module", path: "app/absent.ts" },
              collection: "teams",
              fields: phone,
            },
          ],
          schema(),
        ),
      ),
    ).toMatchObject({
      index: 0,
      diagnostic: {
        code: "KST_SOURCE_OPERATION_INAPPLICABLE",
        repair: { params: { reason: "target" } },
      },
    });
  });

  test.each<{
    label: string;
    fields: (strip: (node: NormNode) => NfFragmentNodeV1, object: NormNode) => NfFragmentNodeV1;
  }>([
    { label: "a reference", fields: () => ({ kind: "Ident", atoms: ["FIELDS"], children: [] }) },
    {
      label: "a spread",
      fields: (strip, object) => ({
        ...strip(object),
        children: [
          ...object.children.map(strip),
          {
            kind: "Spread",
            atoms: [],
            children: [{ kind: "Ident", atoms: ["FIELDS"], children: [] }],
          },
        ],
      }),
    },
    {
      label: "a computed key",
      fields: (strip, object) => ({
        ...strip(object),
        children: [
          {
            kind: "ComputedProp",
            atoms: [],
            children: [
              { kind: "StrLit", atoms: ["label"], children: [] },
              strip(object.children[0]!.children[0]!),
            ],
          },
        ],
      }),
    },
  ])(
    "refuses a fields argument that is not an object literal of keyed members: $label",
    ({ fields }) => {
      const strip = (node: NormNode): NfFragmentNodeV1 => ({
        kind: node.kind,
        atoms: node.atoms,
        children: node.children.map(strip),
        ...(node.exported === true ? { exported: true as const } : {}),
      });
      const fixture = schema();
      const teams = fixture.project.files
        .find((file) => file.path === PATH)!
        .nf.children.filter((node) => node.kind === "VarDecl")[1]!;
      const call = teams.children[2]!;
      // `export const Tags = collection("tags", <fields>)` as NF: source of this form does not normalize.
      const tags: NfFragmentNodeV1 = {
        ...strip(teams),
        children: [
          { kind: "Ident", atoms: ["Tags"], children: [] },
          strip(teams.children[1]!),
          {
            ...strip(call),
            children: [
              { kind: "StrLit", atoms: ["tags"], children: [] },
              fields(strip, call.children[1]!),
              ...call.children.slice(2).map(strip),
            ],
          },
          ...teams.children.slice(3).map(strip),
        ],
      };
      expect(
        refused(
          run(
            [
              {
                kind: "declaration.create",
                owner: SCHEMA_MODULE,
                placement: { kind: "start" },
                source: "const FIELDS = {};",
              },
              {
                kind: "declaration.create",
                owner: SCHEMA_MODULE,
                placement: { kind: "start" },
                source: { kind: "nf", nodes: [tags] },
              },
              {
                kind: "collection.field.add",
                module: SCHEMA_MODULE,
                collection: "tags",
                fields: [{ name: "phone", type: "text" }],
              },
            ],
            fixture,
          ),
        ),
      ).toMatchObject({ ...refusal("fields-form", "tags"), index: 2 });
    },
  );

  test.each<{ label: string; collection: string; fields: Fields; field: string }>([
    {
      label: "a declared field",
      collection: "teams",
      fields: [{ name: "label", type: "number" }],
      field: "label",
    },
    {
      label: "a declared link",
      collection: "people",
      fields: [{ name: "team", type: "text" }],
      field: "team",
    },
    {
      label: "the stored key of a declared link",
      collection: "people",
      fields: [{ name: "teamId", type: "text" }],
      field: "teamId",
    },
    {
      label: "a link whose stored key is a declared field",
      collection: "people",
      fields: [{ name: "owner", type: "relationship", collection: "people" }],
      field: "owner",
    },
    { label: "id", collection: "teams", fields: [{ name: "id", type: "text" }], field: "id" },
    {
      label: "a name starting with _",
      collection: "teams",
      fields: [{ name: "_rank", type: "number" }],
      field: "_rank",
    },
    {
      label: "a name the operation repeats",
      collection: "teams",
      fields: [
        { name: "phone", type: "text" },
        { name: "phone", type: "text" },
      ],
      field: "phone",
    },
    {
      label: "a link and its stored key in one operation",
      collection: "teams",
      fields: [
        { name: "leadId", type: "text" },
        { name: "lead", type: "relationship", collection: "people" },
      ],
      field: "lead",
    },
  ])("refuses a name or stored key that is taken: $label", ({ collection, fields, field }) => {
    expect(refused(add(fields, collection))).toMatchObject(
      refusal("name-taken", collection, field),
    );
  });

  test("refuses a required field without a default, and a required link", () => {
    const required: Descriptor[] = [
      { type: "text", required: true },
      { type: "blob", required: true },
      { type: "relationship", collection: "people", required: true },
    ];
    for (const field of required) {
      expect(refused(add([{ name: "extra", ...field }])), JSON.stringify(field)).toMatchObject(
        refusal("required-without-default", "teams", "extra"),
      );
    }
    // A link has no default to give.
    expect(
      refused(
        add([
          {
            name: "extra",
            type: "relationship",
            collection: "people",
            required: true,
            default: "p1",
          },
        ]),
      ),
    ).toMatchObject(refusal("invalid-field", "teams", "extra", "invalid-descriptor"));
  });

  test("refuses a relationship or join whose target the revision does not declare", () => {
    expect(
      refused(add([{ name: "office", type: "relationship", collection: "offices" }])),
    ).toMatchObject(refusal("missing-target", "teams", "office"));
    expect(
      refused(add([{ name: "desks", type: "join", collection: "desks", on: "team" }])),
    ).toMatchObject(refusal("missing-target", "teams", "desks"));
    // A collection may link to itself.
    expect(
      applied(add([{ name: "parent", type: "relationship", collection: "teams" }])).operations[0]!
        .status,
    ).toBe("changed");
  });

  test.each<{ rule: string; name: string; field: Descriptor }>([
    { rule: "invalid-name", name: "bad name", field: { type: "text" } },
    { rule: "invalid-type", name: "extra", field: { type: "colour" } },
    { rule: "invalid-descriptor", name: "extra", field: { type: "text", values: ["a"] } },
    { rule: "invalid-member", name: "extra", field: { type: "text", unique: "yes" } },
    {
      rule: "relationship-name",
      name: "extraId",
      field: { type: "relationship", collection: "people" },
    },
    { rule: "invalid-enum-values", name: "extra", field: { type: "enum", values: [] } },
    {
      rule: "invalid-enum-colors",
      name: "extra",
      field: { type: "enum", values: ["a"], colors: { b: "blue" } },
    },
    {
      rule: "invalid-enum-colors",
      name: "extra",
      field: { type: "enum", values: ["a"], colors: { a: "cyan" } },
    },
    { rule: "invalid-default", name: "extra", field: { type: "date", default: "2026-01-01" } },
    {
      rule: "invalid-default",
      name: "extra",
      field: { type: "enum", values: ["a"], default: "b" },
    },
    // A JSON default the decoder admits and a literal cannot spell.
    {
      rule: "invalid-default",
      name: "extra",
      field: {
        type: "json",
        default: JSON.parse('{"__proto__":1}') as { readonly [key: string]: number },
      },
    },
  ])("refuses a descriptor the decoder's rules refuse: $rule", ({ rule, name, field }) => {
    expect(refused(add([{ name, ...field }]))).toMatchObject(
      refusal("invalid-field", "teams", name, rule),
    );
  });

  test("refuses a request that names no collection or no fields as a request shape", () => {
    const shape = (operation: object, field: string) =>
      expect(
        refused(
          run(
            [
              {
                kind: "collection.field.add",
                module: SCHEMA_MODULE,
                collection: "teams",
                fields: [{ name: "phone", type: "text" }],
                ...operation,
              } as NfOperationV1,
            ],
            schema(),
          ),
        ),
        field,
      ).toMatchObject({
        index: 0,
        diagnostic: {
          code: "KST_SOURCE_REQUEST_INVALID",
          repair: { params: { reason: "request-shape", field } },
        },
      });
    shape({ collection: "" }, "collection");
    shape({ collection: undefined }, "collection");
    for (const fields of [[], undefined, { phone: { type: "text" } }, [{ type: "text" }], [null]])
      shape({ fields }, "fields");
    // A field without a type is the decoder's refusal.
    expect(refused(add([{ name: "phone" }]))).toMatchObject(
      refusal("invalid-field", "teams", "phone", "invalid-type"),
    );
  });

  test("one refused field refuses the whole operation", () => {
    expect(
      refused(
        add([
          { name: "phone", type: "text" },
          { name: "label", type: "text" },
        ]),
      ),
    ).toMatchObject(refusal("name-taken", "teams", "label"));
  });
});

describe("default-only declarations", () => {
  const SETTINGS = {
    path: "src/Settings.tsx",
    source: "export default function Settings() { return <p>Settings</p>; }\n",
  };
  const routedSources = (): ProjectSource => [
    {
      path: "src/App.tsx",
      source:
        'import { createRouter } from "@solidjs/router";\n' +
        "export function App() { return <h1>Landing</h1>; }\n" +
        'export const Router = createRouter({ routes: [{ path: "/", component: App }] });\n',
    },
    SETTINGS,
  ];
  const fixtureOf = (sources: ProjectSource) => ({ sources, project: normalize(sources) });
  const settings = {
    kind: "declaration",
    scope: "module",
    path: SETTINGS.path,
    name: "Settings",
  } as const;

  test("module.import.ensure binds a default-only declaration as a default import and reuses one", () => {
    const fixture = fixtureOf([
      { path: "src/Shell.tsx", source: "export function Shell() { return <main />; }\n" },
      SETTINGS,
    ]);
    const shell = { kind: "module", path: "src/Shell.tsx" } as const;
    const created = applied(
      run(
        [
          {
            kind: "module.import.ensure",
            module: shell,
            binding: { kind: "project", declaration: settings },
          },
        ],
        fixture,
      ),
    );
    expect(created.operations[0]!.status).toBe("created");
    // Nothing reads `Settings`: an unread default binding is a type binding.
    expect(textOf(created, "src/Shell.tsx")).toContain(
      'import { type default as Settings } from "./Settings";',
    );
    expectRoundTrip(created, fixture.sources);
    const aliased = fixtureOf([
      {
        path: "src/Shell.tsx",
        source:
          'import Page from "./Settings";\nexport function Shell() { return <main><Page /></main>; }\n',
      },
      SETTINGS,
    ]);
    const reused = applied(
      run(
        [
          {
            kind: "module.import.ensure",
            module: shell,
            binding: { kind: "project", declaration: settings },
          },
        ],
        aliased,
      ),
    );
    expect(reused.operations[0]!.status).toBe("unchanged");
    expect(reused.changed).toEqual([]);
  });

  test("route.create routes a default-only page through a default import", () => {
    const fixture = fixtureOf(routedSources());
    const outcome = applied(
      run(
        [
          {
            kind: "route.create",
            path: "/settings",
            component: { kind: "component", path: SETTINGS.path, name: "Settings" },
          },
        ],
        fixture,
      ),
    );
    const app = textOf(outcome, "src/App.tsx");
    expect(app).toContain('import Settings from "./Settings";');
    expect(app).toContain('path: "/settings", component: Settings');
    expectRoundTrip(outcome, fixture.sources);
  });

  test("an element moved to another module carries its default-imported component as a default import", () => {
    const fixture = fixtureOf([
      SETTINGS,
      {
        path: "src/App.tsx",
        source:
          'import Shown from "./Settings";\nexport default function App() { return <main><section><Shown /></section></main>; }\n',
      },
      {
        path: "src/Side.tsx",
        source:
          "export function Side() {\n  return (\n    <aside>\n      <hr />\n    </aside>\n  );\n}\n",
      },
    ]);
    const outcome = applied(
      run(
        [
          {
            kind: "jsx.move",
            target: handleOf(fixture, "src/App.tsx", element("section")),
            parent: { kind: "component", path: "src/Side.tsx", name: "Side" },
            placement: { kind: "last" },
          },
        ],
        fixture,
      ),
    );
    expect(textOf(outcome, "src/Side.tsx")).toContain('import Shown from "./Settings";');
    expect(textOf(outcome, "src/App.tsx")).not.toContain("./Settings");
    expectRoundTrip(outcome, fixture.sources);
  });
});
