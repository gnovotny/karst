import { expect, test } from "vitest";
import {
  authenticatedAuthoredSourceOccurrencesOf,
  issuedNormalizationOfV1,
  normalizationSidecarOfV1,
  normalizeProjectModulesSync,
  restoreNormalizedFileV1,
} from "../src/project";
import { bindIssuedCommentBasisV1, printCommentBasisOf, printProject } from "../src/print-project";
import {
  applyNfOperationsV1,
  type NfInstanceMemberAddressV1,
  type NfInstanceNodePairV1,
} from "../src/nf-operations";
import { forEachChild, type NormNode } from "@karst/nf-core";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

const rootMember = { key: "root", use: 0 };
function exactUnchangedPairs(
  previous: NormNode,
  next: NormNode,
  before: NfInstanceMemberAddressV1 = rootMember,
  after: NfInstanceMemberAddressV1 = before,
): NfInstanceNodePairV1[] {
  const collect = (root: NormNode): Map<string, number[][]> => {
    const paths = new Map<string, number[][]>();
    const visit = (node: NormNode, path: number[]): void => {
      paths.set(node.id, [...(paths.get(node.id) ?? []), path]);
      forEachChild(node, (child, index) => visit(child, [...path, index]));
    };
    visit(root, []);
    return paths;
  };
  const oldPaths = collect(previous);
  const newPaths = collect(next);
  return [...oldPaths].flatMap(([id, paths]) => {
    const destinations = newPaths.get(id);
    return paths.length === 1 && destinations?.length === 1 && paths[0]!.length !== 0
      ? [
          {
            previous: { member: before, filledPath: paths[0]! },
            next: { member: after, filledPath: destinations[0]! },
          },
        ]
      : [];
  });
}

test.each(["insert", "remove"])(
  "instance update carries ordinary statement comments across unrelated %s",
  (change) => {
    const path = "src/root.tsx";
    const source = `// Root note\nexport function Root() { ${change === "remove" ? "if (false) { const optional = 1; } " : ""}const label = 'keep'; // Statement note\n return <p>old</p>; }`;
    const replacement = `export function Root() { ${change === "insert" ? "const inserted = 2; " : ""}const label = 'keep'; return <p>new</p>; }`;
    const project = normalizeProjectModulesSync([{ path, source }], {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const file = project.files[0]!;
    const previous = file.nf.children[0]!;
    const next = normalizeProjectModulesSync([{ path, source: replacement }], {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    }).files[0]!.nf.children[0]!;
    const result = applyNfOperationsV1({
      catalogRecords: EMPTY_CATALOG_RECORDS,
      files: project.files,
      operations: [
        {
          kind: "instance.update",
          id: "i:example",
          previous: [
            {
              member: rootMember,
              target: { kind: "node", path, id: previous.id, occurrence: [0] },
            },
          ],
          next: [{ member: rootMember, source: replacement }],
          nodePairs: [
            {
              previous: { member: rootMember, filledPath: [] },
              next: { member: rootMember, filledPath: [] },
            },
            ...exactUnchangedPairs(previous, next),
          ],
        },
      ],
    });
    expect(result.kind).toBe("applied");
    if (result.kind !== "applied") throw new Error(JSON.stringify(result));
    const changed = result.changed[0]!;
    expect(changed.text).toContain("// Root note");
    expect(changed.text).toContain("// Statement note");
    if (change === "insert")
      expect(changed.text.indexOf("inserted")).toBeLessThan(changed.text.indexOf("Statement note"));
    else expect(changed.text).not.toContain("optional");
    const cold = normalizeProjectModulesSync([{ path, source: changed.text }], {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    }).files[0]!;
    expect(changed.file.nf).toEqual(cold.nf);
    expect(changed.file.sourceComments?.rows.map((row) => row.text)).toEqual(
      cold.sourceComments?.rows.map((row) => row.text),
    );
    expect(printProject({ ...project, files: result.files })[0]!.text).toBe(changed.text);
  },
);

test("an inline child comment moves across modules with its authenticated source slice", () => {
  const sources = [
    { path: "src/root.tsx", source: "export function Root() { return <p />; }" },
    {
      path: "src/child.tsx",
      source:
        "export function Child() { const label = 'keep'; // Child note\n return <aside>{label}</aside>; }",
    },
  ];
  const project = normalizeProjectModulesSync(sources, { catalogRecords: EMPTY_CATALOG_RECORDS });
  const root = project.files.find((file) => file.path === "src/root.tsx")!;
  const child = project.files.find((file) => file.path === "src/child.tsx")!;
  const replacement =
    "export function Root() { const label = 'keep'; return <aside>{label}</aside>; }";
  const next = normalizeProjectModulesSync([{ path: root.path, source: replacement }], {
    catalogRecords: EMPTY_CATALOG_RECORDS,
  }).files[0]!.nf.children[0]!;
  const childMember = { key: "child", use: 0 };
  const result = applyNfOperationsV1({
    catalogRecords: EMPTY_CATALOG_RECORDS,
    files: project.files,
    operations: [
      {
        kind: "instance.update",
        id: "i:example",
        previous: [
          {
            member: rootMember,
            target: { kind: "node", path: root.path, id: root.nf.children[0]!.id, occurrence: [0] },
          },
          {
            member: childMember,
            target: {
              kind: "node",
              path: child.path,
              id: child.nf.children[0]!.id,
              occurrence: [0],
            },
          },
        ],
        next: [{ member: rootMember, source: replacement }],
        nodePairs: exactUnchangedPairs(child.nf.children[0]!, next, childMember, rootMember),
      },
    ],
  });
  expect(result.kind).toBe("applied");
  if (result.kind !== "applied") throw new Error(JSON.stringify(result));
  const changed = result.changed.find((file) => file.path === root.path)!;
  expect(changed.text).toContain("// Child note");
  expect(result.changed.find((file) => file.path === child.path)!.text).not.toContain("Child note");
  const cold = normalizeProjectModulesSync(
    result.changed.map((file) => ({ path: file.path, source: file.text })),
    { catalogRecords: EMPTY_CATALOG_RECORDS },
  );
  expect(changed.file.nf).toEqual(cold.files.find((file) => file.path === root.path)!.nf);
  expect(printCommentBasisOf(changed.file)?.source).toBe(changed.text);
});

test.each([false, true])(
  "unmapped comments refuse unless replacement explicitly discards edits: %s",
  (discardEdits) => {
    const project = normalizeProjectModulesSync(
      [
        {
          path: "src/root.tsx",
          source: "export function Root() { const label = 'old'; // Removed note\n return <p />; }",
        },
      ],
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const file = project.files[0]!;
    const result = applyNfOperationsV1({
      catalogRecords: EMPTY_CATALOG_RECORDS,
      files: project.files,
      operations: [
        {
          kind: "instance.update",
          id: "i:example",
          previous: [
            {
              member: rootMember,
              target: {
                kind: "node",
                path: file.path,
                id: file.nf.children[0]!.id,
                occurrence: [0],
              },
            },
          ],
          next: [{ member: rootMember, source: "export function Root() { return <aside />; }" }],
          nodePairs: [],
          ...(discardEdits ? { discardEdits: true } : {}),
        },
      ],
    });
    if (!discardEdits)
      expect(result).toMatchObject({
        kind: "refused",
        diagnostic: {
          code: "KST_TEMPLATE_INSTANCE_COMMENT_UNPLACEABLE",
          repair: { id: "fix-instance-comment", params: { id: "i:example", path: file.path } },
        },
      });
    else {
      expect(result.kind).toBe("applied");
      if (result.kind === "applied") expect(result.changed[0]!.text).not.toContain("Removed note");
    }
  },
);

test("explicit discard persists comment removal even when the member NF is unchanged", () => {
  const source = "export function Root() { const label = 'keep'; // Discard note\n return <p />; }";
  const replacement = "export function Root() { const label = 'keep'; return <p />; }";
  const project = normalizeProjectModulesSync([{ path: "src/root.tsx", source }], {
    catalogRecords: EMPTY_CATALOG_RECORDS,
  });
  const file = project.files[0]!;
  const result = applyNfOperationsV1({
    catalogRecords: EMPTY_CATALOG_RECORDS,
    files: project.files,
    operations: [
      {
        kind: "instance.update",
        id: "i:example",
        previous: [
          {
            member: rootMember,
            target: { kind: "node", path: file.path, id: file.nf.children[0]!.id, occurrence: [0] },
          },
        ],
        next: [{ member: rootMember, source: replacement }],
        nodePairs: exactUnchangedPairs(file.nf.children[0]!, file.nf.children[0]!),
        discardEdits: true,
      },
    ],
  });
  expect(result.kind).toBe("applied");
  if (result.kind !== "applied") throw new Error(JSON.stringify(result));
  expect(result.changed).toHaveLength(1);
  expect(result.changed[0]!.text).not.toContain("Discard note");
  expect(result.changed[0]!.file.nf).toEqual(file.nf);
  expect(result.changed[0]!.file.sourceComments?.rows ?? []).toHaveLength(0);
});

test("an unplaceable comment keeps KST_COMMENT_PLACEMENT_UNSUPPORTED and its typed repair through operation apply", () => {
  const original = normalizeProjectModulesSync(
    [
      {
        path: "src/App.tsx",
        source: "// landing\nexport default function App() { return <main />; }\n",
      },
    ],
    { catalogRecords: EMPTY_CATALOG_RECORDS },
  ).files[0]!;
  const basis = printCommentBasisOf(original)!;
  const file = { ...original };
  bindIssuedCommentBasisV1(file, {
    source: basis.source,
    table: {
      ...basis.table,
      rows: basis.table.rows.map((row) => ({ ...row, printSupport: "unsupported" })),
    },
  });
  const result = applyNfOperationsV1({
    catalogRecords: EMPTY_CATALOG_RECORDS,
    files: [file],
    operations: [
      {
        kind: "jsx.insert",
        parent: { kind: "component", path: file.path, name: "App" },
        placement: { kind: "last" },
        source: "<aside />",
      },
    ],
  });
  expect(result).toMatchObject({
    kind: "refused",
    diagnostic: {
      code: "KST_COMMENT_PLACEMENT_UNSUPPORTED",
      repair: {
        id: "edit-comment-placement",
        params: {
          path: file.path,
          start: 0,
          end: "// landing".length,
          reason: "unsupported-placement",
        },
      },
    },
  });
});

const barrelFiles = [
  { path: "app/a.ts", source: "export interface A { x: string; }" },
  { path: "app/b.ts", source: "export interface B { y: string; }" },
  { path: "app/barrel.ts", source: 'export type { A } from "./a"; export type { B } from "./b";' },
  {
    path: "app/main.ts",
    source:
      'import type { A, B } from "./barrel"; export function sum(a: A, b: B) { return a.x + b.y; }',
  },
];

test("ordinary barrel printing preserves the combined authored import spelling", () => {
  const project = normalizeProjectModulesSync(barrelFiles, {
    catalogRecords: EMPTY_CATALOG_RECORDS,
  });
  const main = project.files.find((file) => file.path === "app/main.ts")!;
  expect(main.nf.children.filter((node) => node.kind === "ImportDecl")).toHaveLength(1);
  const printed = printProject(project).find((file) => file.path === main.path)!;
  expect(printed.text).toBe(
    'import type { A, B } from "./barrel";\n\n' +
      "export function sum(a: A, b: B) {\n  return a.x + b.y;\n}\n",
  );
  const cold = normalizeProjectModulesSync(
    barrelFiles.map((file) =>
      file.path === main.path ? { path: file.path, source: printed.text } : file,
    ),
    { catalogRecords: EMPTY_CATALOG_RECORDS },
  );
  expect(cold.files.find((file) => file.path === main.path)!.nf).toEqual(main.nf);
});

test("an operation retains exact occurrence paths across a merged barrel import", () => {
  const project = normalizeProjectModulesSync(barrelFiles, {
    catalogRecords: EMPTY_CATALOG_RECORDS,
  });
  const result = applyNfOperationsV1({
    catalogRecords: EMPTY_CATALOG_RECORDS,
    files: project.files,
    operations: [
      {
        kind: "declaration.create",
        owner: { kind: "module", path: "app/main.ts" },
        placement: { kind: "start" },
        source: "const added = 1;",
      },
    ],
  });
  expect(result.kind).toBe("applied");
  if (result.kind !== "applied") return;
  const changed = result.changed.find((file) => file.path === "app/main.ts")!;
  expect(changed.text).toContain('import type { A, B } from "./barrel";');
  const cold = normalizeProjectModulesSync(
    barrelFiles.map((file) =>
      file.path === changed.path ? { path: file.path, source: changed.text } : file,
    ),
    { catalogRecords: EMPTY_CATALOG_RECORDS },
  );
  const expected = cold.files.find((file) => file.path === changed.path)!;
  expect(changed.file.nf).toEqual(expected.nf);
  const occurrenceRows = (file: typeof changed.file) =>
    authenticatedAuthoredSourceOccurrencesOf(file)?.map((row) => ({
      kind: row.kind,
      path: row.occurrencePath,
      start: row.start,
      end: row.end,
    }));
  expect(occurrenceRows(changed.file)).toEqual(occurrenceRows(expected));
});

test.each([
  'import type { A, B } from "./barrel"; import type { A2 } from "./a";',
  'import type { A } from "./barrel"; import type { B } from "./barrel"; import type { A2 } from "./barrel";',
])("an unrelated edit preserves barrel import statements: %s", (imports) => {
  const project = normalizeProjectModulesSync(
    [
      { path: "app/a.ts", source: "export type A = string; export type A2 = string;" },
      { path: "app/b.ts", source: "export type B = string;" },
      {
        path: "app/barrel.ts",
        source: 'export type { A, A2 } from "./a"; export type { B } from "./b";',
      },
      {
        path: "app/main.ts",
        source: `${imports} export function use(a: A, b: B, c: A2) { return a + b + c; }`,
      },
    ],
    { catalogRecords: EMPTY_CATALOG_RECORDS },
  );
  const before = JSON.stringify(project.files);
  const result = applyNfOperationsV1({
    catalogRecords: EMPTY_CATALOG_RECORDS,
    files: project.files,
    operations: [
      {
        kind: "declaration.create",
        owner: { kind: "module", path: "app/main.ts" },
        placement: { kind: "start" },
        source: "const added = 1;",
      },
    ],
  });
  expect(result.kind).toBe("applied");
  if (result.kind !== "applied") return;
  const changed = result.changed.find((file) => file.path === "app/main.ts")!;
  expect(changed.text.split("\n").filter((line) => line.startsWith("import"))).toEqual(
    imports.split("; ").map((line) => (line.endsWith(";") ? line : `${line};`)),
  );
  const cold = normalizeProjectModulesSync(
    project.files.map((file) => ({
      path: file.path,
      source:
        file.path === changed.path
          ? changed.text
          : printProject(project).find((row) => row.path === file.path)!.text,
    })),
    { catalogRecords: EMPTY_CATALOG_RECORDS },
  );
  expect(changed.file.nf).toEqual(cold.files.find((file) => file.path === changed.path)!.nf);
  expect(JSON.stringify(project.files)).toBe(before);
});

test.each(["-2", "01", "Infinity"])(
  "raw numeric atom %s refuses a noncanonical printed identity",
  (atom) => {
    const project = normalizeProjectModulesSync(
      [{ path: "src/value.ts", source: "export const value = 1;" }],
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const file = project.files[0]!;
    const literal = file.nf.children[0]!.children[2]!;
    const result = applyNfOperationsV1({
      catalogRecords: EMPTY_CATALOG_RECORDS,
      files: project.files,
      operations: [
        {
          kind: "expression.replace",
          target: { kind: "node", path: file.path, id: literal.id },
          source: { kind: "nf", nodes: [{ kind: "NumLit", atoms: [atom], children: [] }] },
        },
      ],
    });
    expect(result).toMatchObject({
      kind: "refused",
      diagnostic: {
        code: "KST_EDIT_OPERATION_REFUSED",
        repair: {
          id: "fix-nf-operation",
          params: {
            reason: "unsupported-construct",
            path: file.path,
          },
        },
      },
    });
  },
);

// Each authored statement keeps its place; its unread bindings print as type bindings.
const importLayoutCases: readonly (readonly [string, readonly string[]])[] = [
  [
    'import { a1 } from "./a"; import { a2 } from "./a";',
    ['import { type a1 } from "./a";', 'import { type a2 } from "./a";'],
  ],
  [
    'import { a1 } from "./barrel"; import { a2 } from "./a";',
    ['import { type a1 } from "./barrel";', 'import { type a2 } from "./a";'],
  ],
  [
    'import type { A } from "./barrel"; import { a1 } from "./a";',
    ['import type { A } from "./barrel";', 'import { type a1 } from "./a";'],
  ],
  [
    'import { type A } from "./barrel"; import { a1 } from "./a";',
    ['import { type A } from "./barrel";', 'import { type a1 } from "./a";'],
  ],
  [
    'import { type A, a1 } from "./barrel"; import { a2 } from "./a";',
    ['import { type A, type a1 } from "./barrel";', 'import { type a2 } from "./a";'],
  ],
  [
    'import type { A, B } from "./barrel"; import type { A2 } from "./a";',
    ['import type { A, B } from "./barrel";', 'import type { A2 } from "./a";'],
  ],
];

test.each(importLayoutCases)(
  "authored statement layout survives ensure and use: %s",
  (imports, printed) => {
    const sources = [
      {
        path: "app/a.ts",
        source:
          "export type A = string; export type A2 = string; export const a1 = 1; export const a2 = 2;",
      },
      { path: "app/b.ts", source: "export type B = string;" },
      { path: "app/c.ts", source: "export const c1 = 3;" },
      {
        path: "app/barrel.ts",
        source: 'export { a1, type A, type A2 } from "./a"; export type { B } from "./b";',
      },
      { path: "app/main.ts", source: `${imports} export const v = 0;` },
    ];
    const project = normalizeProjectModulesSync(sources, { catalogRecords: EMPTY_CATALOG_RECORDS });
    const main = project.files.find((file) => file.path === "app/main.ts")!;
    const sidecar = JSON.parse(JSON.stringify(issuedNormalizationOfV1(main)));
    const restored = restoreNormalizedFileV1(
      main.nf,
      sources.at(-1)!.source,
      sidecar,
      main.imports,
    );
    const result = applyNfOperationsV1({
      catalogRecords: EMPTY_CATALOG_RECORDS,
      files: project.files.map((file) => (file === main ? restored : file)),
      operations: [
        {
          kind: "module.import.ensure",
          module: { kind: "module", path: main.path },
          binding: {
            kind: "project",
            declaration: { kind: "declaration", scope: "module", path: "app/c.ts", name: "c1" },
          },
        },
        {
          kind: "declaration.replace",
          target: { kind: "declaration", scope: "module", path: main.path, name: "v" },
          source: "export const v = c1;",
        },
      ],
    });
    expect(result.kind, JSON.stringify(result)).toBe("applied");
    if (result.kind !== "applied") return;
    const changed = result.changed.find((file) => file.path === main.path)!;
    expect(changed.text.split("\n").filter((line) => line.startsWith("import"))).toEqual([
      ...printed,
      'import { c1 } from "./c";',
    ]);
    const cold = normalizeProjectModulesSync(
      sources.map((file) =>
        file.path === changed.path ? { path: file.path, source: changed.text } : file,
      ),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const expected = cold.files.find((file) => file.path === changed.path)!;
    expect(changed.file.nf).toEqual(expected.nf);
  },
);

test("comments after a split barrel import retain their original declaration paths", () => {
  const sources = barrelFiles.map((file) =>
    file.path === "app/main.ts"
      ? {
          ...file,
          source:
            'import type { A, B } from "./barrel";\n// result declaration\nexport function sum(a: A, b: B) { return a.x + b.y; }\n',
        }
      : file,
  );
  const project = normalizeProjectModulesSync(sources, { catalogRecords: EMPTY_CATALOG_RECORDS });
  const result = applyNfOperationsV1({
    catalogRecords: EMPTY_CATALOG_RECORDS,
    files: project.files,
    operations: [
      {
        kind: "declaration.create",
        owner: { kind: "module", path: "app/main.ts" },
        placement: {
          kind: "after",
          target: { kind: "declaration", scope: "module", path: "app/main.ts", name: "sum" },
        },
        source: "const added = 1;",
      },
    ],
  });
  expect(result.kind, JSON.stringify(result)).toBe("applied");
  if (result.kind !== "applied") return;
  const changed = result.changed.find((file) => file.path === "app/main.ts")!;
  expect(changed.text).toContain("// result declaration\nexport function sum");
  const cold = normalizeProjectModulesSync(
    sources.map((file) =>
      file.path === changed.path ? { path: file.path, source: changed.text } : file,
    ),
    { catalogRecords: EMPTY_CATALOG_RECORDS },
  ).files.find((file) => file.path === changed.path)!;
  expect(changed.file.nf).toEqual(cold.nf);
  expect(changed.file.sourceComments).toEqual(cold.sourceComments);
  expect(authenticatedAuthoredSourceOccurrencesOf(changed.file)).toEqual(
    authenticatedAuthoredSourceOccurrencesOf(cold),
  );
  // The issued file prints as the cold file does; a spliced module's text keeps its authored bytes.
  const known = new Set(project.files.map((file) => file.path));
  expect(printProject({ ...project, files: [changed.file] }, known)[0]!.text).toBe(
    printProject({ ...project, files: [cold] }, known)[0]!.text,
  );
});

test("promoting a binding in an existing mixed import computes the canonical combined node", () => {
  const sources = [
    { path: "app/a.ts", source: "export type A = string; export const b = 1;" },
    { path: "app/c.ts", source: "export type C = string;" },
    {
      path: "app/main.ts",
      source:
        'import { createSignal } from "solid-js"; import { type A, b } from "./a"; import type { C } from "./c"; export function f(a: A, c: C) { return a + c; }',
    },
  ];
  const options = { admitsVehicleSpecifier: (specifier: string) => specifier === "solid-js" };
  const project = normalizeProjectModulesSync(sources, {
    catalogRecords: EMPTY_CATALOG_RECORDS,
    ...options,
  });
  const result = applyNfOperationsV1({
    catalogRecords: EMPTY_CATALOG_RECORDS,
    files: project.files,
    operations: [
      {
        kind: "declaration.create",
        owner: { kind: "module", path: "app/main.ts" },
        placement: { kind: "start" },
        // A value read promotes `b`, unread until now and so a type binding.
        source: "const read = b;",
      },
    ],
  });
  expect(result.kind, JSON.stringify(result)).toBe("applied");
  if (result.kind !== "applied") return;
  const changed = result.changed.find((file) => file.path === "app/main.ts")!;
  const cold = normalizeProjectModulesSync(
    sources.map((file) =>
      file.path === changed.path ? { path: file.path, source: changed.text } : file,
    ),
    { catalogRecords: EMPTY_CATALOG_RECORDS, ...options },
  ).files.find((file) => file.path === changed.path)!;
  expect(changed.text).toContain('import { type A, b } from "./a";');
  expect(changed.file.nf).toEqual(cold.nf);
});

const retainedTypeCases = [
  {
    imports: 'import type { A, A2 } from "./a";',
    initial: 'export const first: A = "a";',
    name: "A2",
  },
  { imports: 'import type { A } from "./a";', initial: "export const first = 1;", name: "A" },
  { imports: 'import { type A, a1 } from "./a";', initial: "export const first = a1;", name: "A" },
  {
    imports: 'import type { A, B } from "./barrel";',
    initial: 'export const first: A = "a";',
    name: "B",
  },
  {
    imports: 'import type { A, A2 } from "./barrel";',
    initial: 'export const first: A = "a";',
    name: "A2",
  },
  {
    imports: 'import type { A as LocalA } from "./barrel";',
    initial: "export const first = 1;",
    name: "LocalA",
  },
];

test.each(retainedTypeCases.flatMap((row) => [false, true].map((ensure) => ({ ...row, ensure }))))(
  "first use of recorded type retains its statement ($imports, ensure=$ensure)",
  ({ imports, initial, name, ensure }) => {
    const sources = [
      {
        path: "app/a.ts",
        source: "export type A = string; export type A2 = string; export const a1 = 1;",
      },
      { path: "app/b.ts", source: "export type B = string;" },
      {
        path: "app/barrel.ts",
        source: 'export type { A, A2 } from "./a"; export type { B } from "./b";',
      },
      { path: "app/main.ts", source: `${imports} // source type\n${initial}` },
    ];
    const project = normalizeProjectModulesSync(sources, { catalogRecords: EMPTY_CATALOG_RECORDS });
    const result = applyNfOperationsV1({
      catalogRecords: EMPTY_CATALOG_RECORDS,
      files: project.files,
      operations: [
        ...(ensure
          ? [
              {
                kind: "module.import.ensure" as const,
                module: { kind: "module" as const, path: "app/main.ts" },
                binding: {
                  kind: "project" as const,
                  declaration: {
                    kind: "declaration" as const,
                    scope: "module" as const,
                    path: name === "B" ? "app/b.ts" : "app/a.ts",
                    name: name === "LocalA" ? "A" : name,
                  },
                },
              },
            ]
          : []),
        {
          kind: "declaration.create",
          owner: { kind: "module", path: "app/main.ts" },
          placement: { kind: "start" },
          source: `export const added: ${ensure && name === "LocalA" ? "A" : name} = "a";`,
        },
      ],
    });
    expect(result.kind, JSON.stringify(result)).toBe("applied");
    if (result.kind !== "applied") return;
    const changed = result.changed.find((file) => file.path === "app/main.ts")!;
    const cold = normalizeProjectModulesSync(
      sources.map((file) =>
        file.path === changed.path ? { path: file.path, source: changed.text } : file,
      ),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    ).files.find((file) => file.path === changed.path)!;
    expect(changed.text).toContain(imports);
    expect(changed.file.nf).toEqual(cold.nf);
    expect(changed.file.imports).toEqual(cold.imports);
    expect(changed.file.sourceComments).toEqual(cold.sourceComments);
    expect(changed.text.match(/\/\/ source type/g)).toHaveLength(1);
    expect(authenticatedAuthoredSourceOccurrencesOf(changed.file)).toEqual(
      authenticatedAuthoredSourceOccurrencesOf(cold),
    );
    if (ensure) expect(result.operations[0]).toMatchObject({ status: "unchanged" });
  },
);

test.each([
  { prefix: "", specifier: "./card" },
  { prefix: 'import "./s.css";\n', specifier: "./card" },
  { prefix: 'export { extra } from "./extra";\n', specifier: "./card" },
  { prefix: "", specifier: "./barrel" },
])(
  "first JSX head retains every binding of its authored statement ($prefix$specifier)",
  ({ prefix, specifier }) => {
    const imports = `import { Card, cardTitle, type CardProps } from "${specifier}";`;
    const sources = [
      {
        path: "app/card.tsx",
        source:
          'export function Card() { return <div />; } export type CardProps = string; export const cardTitle = "title";',
      },
      { path: "app/extra.ts", source: "export const extra = 1;" },
      {
        path: "app/barrel.ts",
        source: 'export { Card, type CardProps } from "./card"; export { extra } from "./extra";',
      },
      {
        path: "app/main.tsx",
        source: `${prefix}${specifier === "./barrel" ? imports.replace("cardTitle", "extra") : imports}\nexport function App() { return <div />; }`,
      },
    ];
    const project = normalizeProjectModulesSync(sources, { catalogRecords: EMPTY_CATALOG_RECORDS });
    const result = applyNfOperationsV1({
      catalogRecords: EMPTY_CATALOG_RECORDS,
      files: project.files,
      operations: [
        {
          kind: "jsx.insert",
          parent: { kind: "component", path: "app/main.tsx", name: "App" },
          placement: { kind: "last" },
          source: "<Card />",
        },
      ],
    });
    expect(result.kind, JSON.stringify(result)).toBe("applied");
    if (result.kind !== "applied") return;
    const changed = result.changed.find((file) => file.path === "app/main.tsx")!;
    const cold = normalizeProjectModulesSync(
      sources.map((file) =>
        file.path === changed.path ? { path: file.path, source: changed.text } : file,
      ),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    ).files.find((file) => file.path === changed.path)!;
    expect(changed.file.nf).toEqual(cold.nf);
    expect(changed.file.imports).toEqual(cold.imports);
    expect(authenticatedAuthoredSourceOccurrencesOf(changed.file)).toEqual(
      authenticatedAuthoredSourceOccurrencesOf(cold),
    );
  },
);

test.each(
  [
    { imports: 'import type { A } from "./a";', before: "a: A", after: "" },
    { imports: 'import { type A, a1 } from "./a";', before: "a: A", after: "" },
    { imports: 'import type { A, B } from "./barrel";', before: "a: A, b: B", after: "a: A" },
    { imports: 'import type { A, B } from "./barrel";', before: "a: A, b: B", after: "b: B" },
    {
      imports: 'import type { A } from "./a";\nimport type { A2 } from "./a";',
      before: "a: A, a2: A2",
      after: "a: A",
    },
  ].flatMap((row) => ["leading", "trailing"].map((side) => ({ ...row, side }))),
)(
  "removing a retained import fragment preserves its $side comment ($imports -> $after)",
  ({ imports, before, after, side }) => {
    const sources = [
      {
        path: "app/a.ts",
        source: "export type A = string; export type A2 = string; export const a1 = 1;",
      },
      { path: "app/b.ts", source: "export type B = string;" },
      {
        path: "app/barrel.ts",
        source: 'export type { A } from "./a"; export type { B } from "./b";',
      },
      {
        path: "app/main.ts",
        source: `${side === "leading" ? "// why\n" : ""}${imports}${side === "trailing" ? " // why" : ""}\nexport function use(${before}) { return 1; }`,
      },
    ];
    const project = normalizeProjectModulesSync(sources, { catalogRecords: EMPTY_CATALOG_RECORDS });
    const result = applyNfOperationsV1({
      catalogRecords: EMPTY_CATALOG_RECORDS,
      files: project.files,
      operations: [
        {
          kind: "declaration.replace",
          target: { kind: "declaration", scope: "module", path: "app/main.ts", name: "use" },
          source: `export function use(${after}) { return 1; }`,
        },
      ],
    });
    expect(result.kind, JSON.stringify(result)).toBe("applied");
    if (result.kind !== "applied") return;
    const changed = result.changed.find((file) => file.path === "app/main.ts")!;
    const cold = normalizeProjectModulesSync(
      sources.map((file) =>
        file.path === changed.path ? { path: file.path, source: changed.text } : file,
      ),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    ).files.find((file) => file.path === changed.path)!;
    expect(changed.text.match(/\/\/ why/g)).toHaveLength(1);
    expect(changed.file.nf).toEqual(cold.nf);
    expect(changed.file.sourceComments).toEqual(cold.sourceComments);
    expect(authenticatedAuthoredSourceOccurrencesOf(changed.file)).toEqual(
      authenticatedAuthoredSourceOccurrencesOf(cold),
    );
    // The issued file prints as the cold file does; a spliced module's text keeps its authored bytes.
    const known = new Set(project.files.map((file) => file.path));
    expect(printProject({ ...project, files: [changed.file] }, known)[0]!.text).toBe(
      printProject({ ...project, files: [cold] }, known)[0]!.text,
    );
  },
);

type ParityOperation = Parameters<typeof applyNfOperationsV1>[0]["operations"][number];
const replaceIn = (path: string, name: string, source: string): ParityOperation => ({
  kind: "declaration.replace",
  target: { kind: "declaration", scope: "module", path, name },
  source,
});
const createIn = (path: string, source: string): ParityOperation => ({
  kind: "declaration.create",
  owner: { kind: "module", path },
  placement: { kind: "start" },
  source,
});

/** The edit applies, and every issued fact equals cold normalization of its printed text. */
function expectColdParity(
  sources: readonly { path: string; source: string }[],
  operations: readonly ParityOperation[],
  options?: Parameters<typeof normalizeProjectModulesSync>[1],
) {
  const project = normalizeProjectModulesSync(sources, {
    catalogRecords: EMPTY_CATALOG_RECORDS,
    ...options,
  });
  const result = applyNfOperationsV1({
    catalogRecords: EMPTY_CATALOG_RECORDS,
    files: project.files,
    operations,
  });
  expect(result.kind, JSON.stringify(result)).toBe("applied");
  if (result.kind !== "applied") throw new Error("refused");
  for (const changed of result.changed) {
    const cold = normalizeProjectModulesSync(
      sources.map((file) =>
        file.path === changed.path ? { path: file.path, source: changed.text } : file,
      ),
      { catalogRecords: EMPTY_CATALOG_RECORDS, ...options },
    ).files.find((file) => file.path === changed.path)!;
    expect(changed.file.nf).toEqual(cold.nf);
    // One row constructor: equal comment tables serialize to equal bytes.
    expect(JSON.stringify(changed.file.sourceComments)).toBe(JSON.stringify(cold.sourceComments));
    expect(authenticatedAuthoredSourceOccurrencesOf(changed.file)).toEqual(
      authenticatedAuthoredSourceOccurrencesOf(cold),
    );
    expect(changed.file.imports, changed.path).toEqual(cold.imports);
    expect(normalizationSidecarOfV1(changed.file), changed.path).toEqual(
      normalizationSidecarOfV1(cold),
    );
    const source = sources.find((file) => file.path === changed.path)?.source ?? "";
    for (const [comment] of source.matchAll(/\/\/ [a-z-]+|\/\* [a-z-]+ \*\//gu)) {
      expect(changed.text.split(comment).length - 1, comment).toBe(1);
    }
  }
  return result.changed;
}

test("an enum is a declaration source: replaced and created with cold parity", () => {
  const sources = [
    {
      path: "app/main.ts",
      source: "export enum Color { Red, Blue }\nexport const w = Color.Blue;\n",
    },
  ];
  const [replaced] = expectColdParity(sources, [
    replaceIn("app/main.ts", "Color", 'export enum Color { Red = 2, Blue = Red * 3, Name = "c" }'),
  ]);
  expect(replaced!.text).toContain(
    'export enum Color {\n  Red = 2,\n  Blue = Red * 3,\n  Name = "c",\n}\n',
  );
  const [created] = expectColdParity(sources, [
    createIn("app/main.ts", "const enum Size { S = 1 }"),
  ]);
  expect(created!.text).toContain("const enum Size {\n  S = 1,\n}\n");
});

test("an operation binding Infinity beside an enum member valued Infinity refuses", () => {
  const project = normalizeProjectModulesSync(
    [{ path: "app/main.ts", source: "export enum E { A = 1 / 0 }\n" }],
    { catalogRecords: EMPTY_CATALOG_RECORDS },
  );
  const result = applyNfOperationsV1({
    catalogRecords: EMPTY_CATALOG_RECORDS,
    files: project.files,
    operations: [createIn("app/main.ts", "const Infinity = 5;")],
  });
  expect(result).toMatchObject({
    kind: "refused",
    diagnostic: {
      code: "KST_EDIT_OPERATION_REFUSED",
      message: expect.stringContaining(
        "a member of enum E is Infinity, and this module binds the name Infinity",
      ),
    },
  });
});

const predicateFiles = [
  { path: "app/m.ts", source: "export type A = { x: number };\nexport const b = 1;\n" },
];
test.each([
  {
    label: "function predicate first use",
    main: 'import type { A } from "./m";\nexport const w = 0;\n',
    operation: createIn("app/main.ts", "function z(p: unknown): p is A { return true; }"),
    retained: true,
  },
  {
    label: "arrow predicate first use",
    main: 'import type { A } from "./m";\nexport const w = 0;\n',
    operation: createIn("app/main.ts", "const z = (p: unknown): p is A => true;"),
    retained: true,
  },
  {
    label: "asserts predicate first use",
    main: 'import type { A } from "./m";\nexport const w = 0;\n',
    operation: createIn("app/main.ts", "function z(p: unknown): asserts p is A {}"),
    retained: true,
  },
  {
    label: "removing the only predicate use",
    retained: false,
    main: 'import type { A } from "./m";\nexport function z(p: unknown): p is A { return true; }\nexport const w = 0;\n',
    operation: replaceIn(
      "app/main.ts",
      "z",
      "export function z(p: unknown): boolean { return true; }",
    ),
  },
  {
    label: "removing the only arrow predicate use",
    retained: false,
    main: 'import type { A } from "./m";\nexport const z = (p: unknown): p is A => true;\nexport const w = 0;\n',
    operation: replaceIn("app/main.ts", "z", "export const z = (p: unknown): boolean => true;"),
  },
  {
    label: "a kept predicate keeps the import when another use goes",
    retained: true,
    main: 'import type { A } from "./m";\nexport function z(p: unknown): p is A { return true; }\nexport const w: A | null = null;\n',
    operation: replaceIn("app/main.ts", "w", "export const w = null;"),
  },
])(
  "a type predicate reads its type for import retention: $label",
  ({ main, operation, retained }) => {
    const [changed] = expectColdParity(
      [...predicateFiles, { path: "app/main.ts", source: main }],
      [operation],
    );
    expect(changed!.file.nf.children.some((node) => node.kind === "ImportDecl")).toBe(retained);
  },
);

const scopedNoteFiles = [
  { path: "app/m.tsx", source: "export type A = { x: number };\nexport const b = 1;\n" },
  { path: "app/n.ts", source: "export type N = { n: number };\nexport const n1 = 2;\n" },
];
const twoImports = (note: string, uses: string) =>
  'import { type A, b } from "./m";\n' +
  `${note}import { type N, n1 } from "./n";\nexport const v${uses} = b + n1;\nexport const w = 0;\n`;
const gapNote = (uses: string) =>
  'import { type A, b } from "./m";\nimport { type N, n1 } from "./n";\n\n// gap-note\n\n' +
  `export const v${uses} = b + n1;\nexport const w = 0;\n`;
test.each([
  {
    label: "file header, first use",
    main: `/* lic-header */\n\n${twoImports("", "")}`,
    name: "w",
    source: "export const w: A | null = null;",
  },
  {
    label: "file header, last use",
    main: `/* lic-header */\n\n${twoImports("", ": A | number")}`,
    name: "v",
    source: "export const v = b + n1;",
  },
  {
    label: "line header of the only import, last use",
    main: '// header-x\n\nimport type { A } from "./m";\nexport const v: A | null = null;\nexport const w = 0;\n',
    name: "v",
    source: "export const v = null;",
  },
  {
    label: "gap note, first use of the last import",
    main: gapNote(""),
    name: "w",
    source: "export const w: N | null = null;",
  },
  {
    label: "gap note, last use of the last import",
    main: gapNote(": N | number"),
    name: "v",
    source: "export const v = b + n1;",
  },
  {
    label: "note between imports, first use",
    main: twoImports("\n// between-imports\n\n", ""),
    name: "w",
    source: "export const w: A | null = null;",
  },
  {
    label: "note between imports, last use",
    main: twoImports("\n// between-imports\n\n", ": A | number"),
    name: "v",
    source: "export const v = b + n1;",
  },
  {
    label: "note from an unused import, first use",
    main: 'import { type A, /* inner-x */ b } from "./m";\nexport const v = b;\nexport const w = 0;\n',
    name: "w",
    source: "export const w: A | null = null;",
  },
])("a root note around imports takes its printed anchor: $label", ({ main, name, source }) => {
  expectColdParity(
    [...scopedNoteFiles, { path: "app/main.ts", source: main }],
    [replaceIn("app/main.ts", name, source)],
  );
});

const innerImport = (statement: string, uses: string) =>
  `${statement}\nexport const v${uses};\nexport const w = 0;\n`;
test.each([
  {
    label: "binding slot, unrelated edit",
    main: innerImport('import { type A, /* inner-x */ b } from "./m";', ": A | number = b"),
    operation: createIn("app/main.ts", "const z = 1;"),
  },
  {
    label: "binding slot, last use",
    main: innerImport('import { type A, /* inner-x */ b } from "./m";', ": A | number = b"),
    operation: replaceIn("app/main.ts", "v", "export const v = b;"),
  },
  {
    label: "before from, last use",
    main: innerImport('import type { A } /* inner-y */ from "./m";', ": A | null = null"),
    operation: replaceIn("app/main.ts", "v", "export const v = 1;"),
  },
  {
    label: "line comment, last use",
    main: innerImport('import { b, // inner-z\n  type A } from "./m";', ": A | number = b"),
    operation: replaceIn("app/main.ts", "v", "export const v = b;"),
  },
  {
    label: "barrel binding slot, one fragment of two goes",
    main: innerImport(
      'import { type A, /* inner-n */ type N, b, n1 } from "./bar";',
      ": A | N | number = b + n1",
    ),
    operation: replaceIn("app/main.ts", "v", "export const v: N | number = b + n1;"),
  },
  {
    label: "barrel binding slot, every fragment goes",
    main: innerImport(
      'import { type A, /* inner-n */ type N, b, n1 } from "./bar";',
      ": A | N | number = b + n1",
    ),
    operation: replaceIn("app/main.ts", "v", "export const v = b + n1;"),
  },
])("a comment inside an import follows its statement: $label", ({ main, operation }) => {
  expectColdParity(
    [
      ...scopedNoteFiles,
      {
        path: "app/bar.ts",
        source:
          'export { b } from "./m";\nexport type { A } from "./m";\nexport { n1 } from "./n";\nexport type { N } from "./n";\n',
      },
      { path: "app/main.ts", source: main },
    ],
    [operation],
  );
});

test("reconciling many recorded imports stays linear in rows and nodes", () => {
  // 240 statements and 300 declarations took 6.8 s with per-node owner scans.
  const count = 240;
  const sources = Array.from({ length: count }, (_, at) => ({
    path: `app/m${at}.ts`,
    source: `export type T${at} = { x: number };\nexport const v${at} = ${at};\nexport type U${at} = number;\n`,
  }));
  let main = "";
  for (let at = 0; at < count; at += 1)
    main += `// c${at}\nimport { type T${at}, v${at}, type U${at} } from "./m${at}";\n`;
  for (let at = 0; at < 300; at += 1)
    main += `export const d${at}: T${at % count} | number = v${at % count};\n`;
  const project = normalizeProjectModulesSync(
    [...sources, { path: "app/main.ts", source: `${main}export const w = 0;\n` }],
    { catalogRecords: EMPTY_CATALOG_RECORDS },
  );
  const started = performance.now();
  const result = applyNfOperationsV1({
    catalogRecords: EMPTY_CATALOG_RECORDS,
    files: project.files,
    operations: [replaceIn("app/main.ts", "w", "export const w: U0 | null = null;")],
  });
  expect(result.kind).toBe("applied");
  expect(performance.now() - started).toBeLessThan(3_000);
  // The budget is the apply above; cold normalization of the fixture alone can take seconds.
}, 30_000);

test("a note kept from a replaced declaration serializes as cold normalization does", () => {
  const [changed] = expectColdParity(
    [
      {
        path: "app/main.ts",
        source: "export function f() {\n  // inside-f\n  return 1;\n}\nexport const w = 0;\n",
      },
    ],
    [replaceIn("app/main.ts", "f", "export function f() { return 2; }")],
  );
  expect(changed!.file.sourceComments?.rows[0]).toMatchObject({
    placement: "scoped",
    printAnchorSide: "after",
  });
});

const startOf = (
  owner: Extract<ParityOperation, { kind: "declaration.create" }>["owner"],
  source: string,
): ParityOperation => ({ kind: "declaration.create", owner, placement: { kind: "start" }, source });
/** A node handle on the first block of `source` at `path`. */
const firstBlockOf = (
  path: string,
  source: string,
): Extract<ParityOperation, { kind: "declaration.create" }>["owner"] => {
  type Node = ReturnType<typeof normalizeProjectModulesSync>["files"][number]["nf"];
  const walk = (
    node: Node,
    at: readonly number[],
  ): { id: string; occurrence: number[] } | undefined =>
    node.kind === "Block"
      ? { id: node.id, occurrence: [...at] }
      : node.children.reduce<{ id: string; occurrence: number[] } | undefined>(
          (found, child, index) => found ?? walk(child, [...at, index]),
          undefined,
        );
  return {
    kind: "node",
    path,
    ...walk(
      normalizeProjectModulesSync([{ path, source }], { catalogRecords: EMPTY_CATALOG_RECORDS })
        .files[0]!.nf,
      [],
    )!,
  };
};
const valueImportFiles = [
  { path: "app/m.ts", source: "export type A = { x: number };\nexport const b = 1;\n" },
];
const functionNote = "export function f() {\n  // gap-x\n\n  const a = 1;\n  return a;\n}\n";
test.each([
  {
    label: "module note before the first statement, no imports",
    files: [],
    path: "app/main.ts",
    main: "// gap-x\n\nexport const v = 1;\nexport const w = 0;\n",
    operation: createIn("app/main.ts", "const z = 1;"),
  },
  {
    label: "component body note before the first statement",
    files: [],
    path: "app/main.tsx",
    main: "export function App() {\n  // gap-x\n\n  const a = 1;\n  return <i>{a}</i>;\n}\n",
    operation: startOf({ kind: "component", path: "app/main.tsx", name: "App" }, "const z = 2;"),
  },
  {
    label: "function body note before the first statement",
    files: [],
    path: "app/main.ts",
    main: functionNote,
    operation: startOf(firstBlockOf("app/main.ts", functionNote), "const z = 2;"),
  },
  {
    label: "inline comment of a value-only import",
    files: valueImportFiles,
    path: "app/main.ts",
    main: 'import { /* in-x */ b } from "./m";\nexport const v = b;\nexport const w = 0;\n',
    operation: createIn("app/main.ts", "const z = 1;"),
  },
  {
    label: "inline and trailing comments of a value-only import",
    files: valueImportFiles,
    path: "app/main.ts",
    main: 'import { /* in-x */ b } from "./m"; // tr-x\nexport const v = b;\nexport const w = 0;\n',
    operation: replaceIn("app/main.ts", "w", "export const w = 1;"),
  },
  {
    label: "inline and trailing comments, last type use goes",
    files: valueImportFiles,
    path: "app/main.ts",
    main: 'import { type A, /* in-x */ b } from "./m"; // tr-x\nexport const v: A | number = b;\nexport const w = 0;\n',
    operation: replaceIn("app/main.ts", "v", "export const v = b;"),
  },
  {
    label: "inline and trailing comments of a type-only import, last use goes",
    files: valueImportFiles,
    path: "app/main.ts",
    main: 'import type { /* in-x */ A } from "./m"; // tr-x\nexport const v: A | null = null;\nexport const w = 0;\n',
    operation: replaceIn("app/main.ts", "v", "export const v = null;"),
  },
])(
  "a note keeps the anchor its printed position reads: $label",
  ({ files, path, main, operation }) => {
    const sources = [...files, { path, source: main }];
    const [changed] = expectColdParity(sources, [operation]);
    // The issued module prints as cold normalization of its text does.
    const cold = normalizeProjectModulesSync(
      sources.map((file) => (file.path === path ? { path, source: changed!.text } : file)),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(
      printProject(
        { ...cold, files: [changed!.file] },
        new Set(cold.files.map((file) => file.path)),
      )[0]!.text,
    ).toBe(printProject(cold).find((file) => file.path === path)!.text);
  },
);

const slotFiles = [
  {
    path: "app/m.tsx",
    source:
      "export type A = { x: number };\nexport const b = 1;\n" +
      "export function C() { return <i />; }\nexport function D() { return <u />; }\n",
  },
];
const ensureIn = (name: string): ParityOperation => ({
  kind: "module.import.ensure",
  module: { kind: "module", path: "app/main.tsx" },
  binding: {
    kind: "project",
    declaration: { kind: "declaration", scope: "module", path: "app/m.tsx", name },
  },
});
const app = (inner: string) => `export const el = <div>${inner}</div>;`;
test.each([
  'import { b, /* in-x */ C } from "./m";',
  'import { b, C /* in-x */ } from "./m";',
  'import /* in-x */ { b, C } from "./m";',
  'import { b, C } /* in-x */ from "./m"; // tr-x',
  'import {\n  b, // in-x\n  C,\n} from "./m";',
])(
  "an inline comment of a value-only import keeps its slot through NF operations: %s",
  (statement) => {
    const main = (inner: string) => `${statement}\nexport const v = b;\n${app(inner)}\n`;
    for (const [source, operations] of [
      [main(""), [replaceIn("app/main.tsx", "el", app("<C />"))]],
      [main("<C />"), [replaceIn("app/main.tsx", "el", app(""))]],
      [main(""), [ensureIn("D"), replaceIn("app/main.tsx", "el", app("<D />"))]],
      [
        main(""),
        [ensureIn("A"), replaceIn("app/main.tsx", "v", "export const v: A | null = null;")],
      ],
      [main(""), [replaceIn("app/main.tsx", "v", "export const v = 2;")]],
    ] as const) {
      const [changed] = expectColdParity(
        [...slotFiles, { path: "app/main.tsx", source }],
        operations,
      );
      expect(changed!.text).toContain("in-x");
      expect(changed!.text.indexOf("in-x")).toBeLessThan(changed!.text.indexOf('from "./m"'));
    }
  },
);

const solidUses = {
  v1: ["export const v1 = createMemo(() => 1)();", "export const v1 = 1;"],
  v2: ["export const v2 = createSignal(1)[0]();", "export const v2 = 2;"],
  v3: ["export const v3 = untrack(() => 3);", "export const v3 = 3;"],
  t: ["export const t: JSX.Element | null = null;", "export const t = null;"],
  b: ["export const b1 = b;", "export const b1 = 1;"],
  c: ["export const c1 = c;", "export const c1 = 2;"],
  A: ["export const a1: A | null = null;", "export const a1 = null;"],
} as const;
test.each([
  {
    label: "package binding, comment before it",
    uses: ["v1", "v2", "v3"],
    statement: 'import { createMemo, /* in-x */ createSignal, untrack } from "solid-js";',
    drop: ["v2"],
    printed: 'import { createMemo /* in-x */ , untrack } from "solid-js";',
  },
  {
    label: "package binding, comment after it",
    uses: ["v1", "v2", "v3"],
    statement: 'import { createMemo /* in-x */, createSignal, untrack } from "solid-js";',
    drop: ["v1"],
    printed: 'import { /* in-x */ createSignal, untrack } from "solid-js";',
  },
  {
    label: "package binding, line comment",
    uses: ["v1", "v2"],
    statement: 'import {\n  createMemo, // in-x\n  createSignal,\n} from "solid-js";',
    drop: ["v1"],
    printed: 'import { // in-x\ncreateSignal } from "solid-js";',
  },
  {
    label: "several package bindings in one batch",
    uses: ["v1", "v2", "v3"],
    statement:
      'import { /* in-x */ createMemo, createSignal /* in-y */, untrack } from "solid-js";',
    drop: ["v1", "v2"],
    printed: 'import { /* in-x */ /* in-y */ untrack } from "solid-js";',
  },
  {
    label: "every package binding: the statement goes",
    uses: ["v1", "v2"],
    statement: 'import { createMemo, /* in-x */ createSignal } from "solid-js"; // tr-x',
    drop: ["v1", "v2"],
    printed: "/* in-x */\n\n// tr-x",
  },
  {
    label: "package type binding",
    uses: ["t", "v1"],
    statement: 'import { type /* in-x */ JSX, createMemo } from "solid-js";',
    drop: ["t"],
    printed: 'import { /* in-x */ createMemo } from "solid-js";',
  },
  {
    label: "package type and value bindings: the statement goes",
    uses: ["t", "v1"],
    statement: '// ld-x\nimport { type JSX, createMemo /* in-x */ } from "solid-js";',
    drop: ["t", "v1"],
    printed: "// ld-x\n\n/* in-x */",
  },
  {
    label: "project bindings: the statement goes",
    uses: ["b", "c"],
    statement: 'import { /* in-x */ b, c /* in-y */ } from "./m";',
    drop: ["b", "c"],
    printed: "/* in-x */\n\n/* in-y */",
  },
  {
    label: "barrel bindings: the statement goes",
    uses: ["A", "b", "c"],
    statement: 'import { type A, /* in-x */ b, c } from "./bar";',
    drop: ["A", "b", "c"],
    printed: "/* in-x */",
  },
] as const)(
  "removing the last use of an imported binding keeps its comments: $label",
  ({ statement, uses, drop, printed }) => {
    const source = `${statement}\n${uses.map((name) => solidUses[name][0]).join("\n")}\n`;
    const options = { admitsVehicleSpecifier: (specifier: string) => specifier === "solid-js" };
    const [changed] = expectColdParity(
      [
        {
          path: "app/m.ts",
          source: "export type A = { x: number };\nexport const b = 1;\nexport const c = 2;\n",
        },
        {
          path: "app/bar.ts",
          source: 'export { b, c } from "./m";\nexport type { A } from "./m";\n',
        },
        { path: "app/main.ts", source },
      ],
      drop.map((name) =>
        replaceIn(
          "app/main.ts",
          name === "b" ? "b1" : name === "c" ? "c1" : name === "A" ? "a1" : name,
          solidUses[name][1],
        ),
      ),
      { catalogRecords: EMPTY_CATALOG_RECORDS, ...options },
    );
    expect(changed!.text).toContain(printed);
  },
);

test("a chain of inserts before a module note matches the chain from cold normalization", () => {
  const path = "app/main.ts";
  const [first] = expectColdParity(
    [{ path, source: "// gap-x\n\nexport const v = 1;\nexport const w = 0;\n" }],
    [createIn(path, "const z = 1;")],
  );
  expect(first!.text).toBe(
    "const z = 1;\n\n// gap-x\n\nexport const v = 1;\nexport const w = 0;\n",
  );
  const next: ParityOperation = {
    kind: "declaration.create",
    owner: { kind: "module", path },
    placement: { kind: "after", target: { kind: "declaration", scope: "module", path, name: "z" } },
    source: "const y = 2;",
  };
  const chained = applyNfOperationsV1({
    catalogRecords: EMPTY_CATALOG_RECORDS,
    files: [first!.file],
    operations: [next],
  });
  const fromCold = applyNfOperationsV1({
    catalogRecords: EMPTY_CATALOG_RECORDS,
    files: normalizeProjectModulesSync([{ path, source: first!.text }], {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    }).files,
    operations: [next],
  });
  if (chained.kind !== "applied" || fromCold.kind !== "applied") throw new Error("refused");
  expect(chained.changed[0]!.text).toBe(fromCold.changed[0]!.text);
  expect(JSON.stringify(chained.changed[0]!.file.sourceComments)).toBe(
    JSON.stringify(fromCold.changed[0]!.file.sourceComments),
  );
});

test("jsx.remove prints surviving comments as cold normalization reads them", () => {
  const path = "app/main.tsx";
  const source =
    "export function App() {\n  // body-note\n  return (\n    <div>\n      <b />\n      <span>1</span> {/* after */}\n    </div>\n  );\n}\n";
  let bold: NormNode | undefined;
  const visit = (node: NormNode): void => {
    if (node.kind === "Element" && node.atoms[0] === "b") bold = node;
    forEachChild(node, visit);
  };
  visit(
    normalizeProjectModulesSync([{ path, source }], { catalogRecords: EMPTY_CATALOG_RECORDS })
      .files[0]!.nf,
  );
  const [changed] = expectColdParity(
    [{ path, source }],
    [{ kind: "jsx.remove", target: { kind: "node", path, id: bold!.id } }],
  );
  expect(changed!.text).not.toContain("<b");
});

test.each([
  "{/* call-note */ helper(1)}",
  "{/* member-note */ helper(1).length}",
  "{/* binary-note */ helper(1) + 1}",
  "{/* chain-note */ helper?.(1)}",
  "{/* first-note */ /* second-note */ helper(1)}",
])("a whole-module print starts each span at code after a comment before it: %s", (child) => {
  const path = "app/main.tsx";
  const source = `import { helper } from "./util";\n\nexport function App() {\n  return (\n    <div>\n      <p>${child}</p>\n      <u />\n    </div>\n  );\n}\n`;
  const sources = [
    {
      path: "app/util.ts",
      source: "export function helper(n: number): string {\n  return String(n);\n}\n",
    },
    { path, source },
  ];
  const handles = new Map<string, NormNode>();
  const visit = (node: NormNode): void => {
    if (node.kind === "Element") handles.set(node.atoms[0]!, node);
    forEachChild(node, visit);
  };
  visit(
    normalizeProjectModulesSync(sources, { catalogRecords: EMPTY_CATALOG_RECORDS }).files.find(
      (file) => file.path === path,
    )!.nf,
  );
  const at = (tag: string) => ({ kind: "node", path, id: handles.get(tag)!.id }) as const;
  // The moved element holds the comment, so the module prints whole.
  const [changed] = expectColdParity(sources, [
    { kind: "jsx.move", target: at("p"), parent: at("div"), placement: { kind: "last" } },
  ]);
  expect(changed!.reprinted).toBe("guard:comment");
});

test("jsx.move takes the moved element's comments along and prints them as cold normalization reads them", () => {
  const path = "app/main.tsx";
  const source =
    "export function App() {\n  // body-note\n  return (\n    <div>\n      <section>\n        <b>\n          {/* bold-note */}\n" +
    "          x\n        </b>\n        <s />\n      </section>\n      <main>\n        <i />\n      </main>\n    </div>\n  );\n}\n";
  const handles = new Map<string, NormNode>();
  const visit = (node: NormNode): void => {
    if (node.kind === "Element") handles.set(node.atoms[0]!, node);
    forEachChild(node, visit);
  };
  visit(
    normalizeProjectModulesSync([{ path, source }], { catalogRecords: EMPTY_CATALOG_RECORDS })
      .files[0]!.nf,
  );
  const at = (tag: string) => ({ kind: "node", path, id: handles.get(tag)!.id }) as const;
  const [changed] = expectColdParity(
    [{ path, source }],
    [{ kind: "jsx.move", target: at("b"), parent: at("main"), placement: { kind: "first" } }],
  );
  expect(changed!.reprinted).toBe("guard:comment");
  expect(changed!.text.indexOf("bold-note")).toBeGreaterThan(changed!.text.indexOf("<main>"));
  // Without a comment in the way the same move keeps the element's text.
  const plain = source.replace("          {/* bold-note */}\n", "");
  const [spliced] = expectColdParity(
    [{ path, source: plain }],
    [{ kind: "jsx.move", target: at("s"), parent: at("main"), placement: { kind: "last" } }],
  );
  expect(spliced!.text).toBe(
    plain
      .replace("        <s />\n", "")
      .replace("        <i />\n", "        <i />\n        <s />\n"),
  );
});

test("jsx.property.remove keeps the comments of the other attributes", () => {
  const path = "app/main.tsx";
  const source =
    'export function App() {\n  return (\n    <div>\n      <p /* why-note */ class="a" title="t">\n        x\n      </p>\n    </div>\n  );\n}\n';
  let p: NormNode | undefined;
  const visit = (node: NormNode): void => {
    if (node.kind === "Element" && node.atoms[0] === "p") p = node;
    forEachChild(node, visit);
  };
  visit(
    normalizeProjectModulesSync([{ path, source }], { catalogRecords: EMPTY_CATALOG_RECORDS })
      .files[0]!.nf,
  );
  const [changed] = expectColdParity(
    [{ path, source }],
    [{ kind: "jsx.property.remove", target: { kind: "node", path, id: p!.id }, name: "title" }],
  );
  expect(changed!.text).not.toContain("title");
  expect(changed!.text).toContain('/* why-note */\n        class="a"');
});

test("route.remove prints surviving comments in the routes and menu modules as cold normalization reads them", () => {
  const sources = [
    {
      path: "src/App.tsx",
      source:
        'import { createRouter } from "@solidjs/router";\nimport { Shell } from "./Shell";\nimport { Page } from "./Page";\n' +
        "export function App() { return <h1>Landing</h1>; }\n// table-note\n" +
        'export const Router = createRouter({ routes: [{ component: Shell, children: [{ path: "/", component: App }, { path: "/page", component: Page }] }] });\n',
    },
    {
      path: "src/Shell.tsx",
      source:
        'import { AppNav } from "karst/catalog";\n// menu-note\n' +
        'function ShellNav() { return <AppNav title="App" items={[{ label: "Home", href: "/" }, { label: "Page", href: "/page" }]} currentPath={() => "/"} />; }\n' +
        "export function Shell(props: { children?: any }) { return <div><ShellNav /><main>{props.children}</main></div>; }\n",
    },
    { path: "src/Page.tsx", source: "export function Page() { return <p>Page</p>; }\n" },
  ];
  const changed = expectColdParity(
    sources,
    [
      {
        kind: "route.remove",
        component: { kind: "component", path: "src/Page.tsx", name: "Page" },
      },
    ],
    {
      catalogRecords: EMPTY_CATALOG_RECORDS,
      ...{
        admitsVehicleSpecifier: () => true,
        authorImportableMembership: new Map([["karst/catalog", new Set(["AppNav"])]]),
      },
    },
  );
  expect(changed.map((file) => file.path).sort()).toEqual(["src/App.tsx", "src/Shell.tsx"]);
});

const chainSources = [
  "export function f(x: Record<string, number> | undefined, k: string) { return x?.[k]; }",
  "export function f(x: { a?: { b: number } } | undefined) { return x?.a!.b; }",
  "export function f(x: { a?: (...n: number[]) => number } | undefined, n: number[]) { return x?.a?.(1, ...n)!; }",
  "export function f(x: { a: number[] } | undefined) { return (x?.a)?.[0]; }",
  "export function F(props: { x: Record<string, { label: string } | undefined> | undefined; k: string }) {\n" +
    "  return <b title={props.x?.[props.k]?.label}>{props.x?.[props.k]!.label}</b>;\n}",
];
test.each(
  chainSources.flatMap((source) => [
    { edit: "created", source },
    { edit: "reprinted", source },
  ]),
)(
  "optional-chain segments issue the source-map and use spans of cold normalization (#1077): $edit $source",
  ({ edit, source }) => {
    const path = "app/main.tsx";
    const sources = [
      { path, source: `${edit === "created" ? "" : `${source}\n`}export const w = 0;\n` },
    ];
    const [changed] = expectColdParity(sources, [
      edit === "created" ? createIn(path, source) : replaceIn(path, "w", "export const w = 1;"),
    ]);
    const cold = normalizeProjectModulesSync([{ path, source: changed!.text }], {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    }).files[0]!;
    expect(normalizationSidecarOfV1(changed!.file)).toEqual(normalizationSidecarOfV1(cold));
  },
);

// #1087, #1074: the comment table of a reprint equals cold normalization's for these anchors.
test.each([
  "export function f(x: { a: number[] } | undefined) { return x?.a /* seg-x */ ?.[0]; }",
  "export function f(x: { a: { b: number } } | undefined) { const y = x?.a /* seg-x */ .b; return y; }",
  "export function f(x: { a: number } | undefined) { const y = x?.a /* end-x */; return y; }",
  "export function f(x: { a: number[] }) { const y = x.a[0] /* end-x */; return y; }",
  // #1074: comments beside erased collection options.
  'import { collection } from "karst/db";\n' +
    'export const People = collection("people", { name: { type: "text", required: false /* end-x */ } }, { /* seg-x */ });',
])("a re-anchored comment keeps cold parity through a reprint: %s", (source) => {
  const path = "app/main.ts";
  const [changed] = expectColdParity(
    [{ path, source: `${source}\nexport const w = 0;\n` }],
    [replaceIn(path, "w", "export const w = 1;")],
  );
  expect(changed!.text).toMatch(/\/\* (seg|end)-x \*\//u);
});

test.each([
  { label: "spliced at the element", note: "" },
  { label: "printed whole beside a comment", note: "{/* text-note */}" },
])(
  "jsx.property.set and jsx.content.set issue the rows of cold normalization: $label",
  ({ note }) => {
    const path = "app/main.tsx";
    const source =
      'import { createSignal } from "solid-js";\n\nexport function App(props: { name: string }) {\n  const [x] = createSignal("k");\n' +
      `  return (\n    <div>\n      <p class={x()} title="t">${note}old</p>\n      <b>{x() + props.name}</b>\n    </div>\n  );\n}\n`;
    let p: NormNode | undefined;
    const visit = (node: NormNode): void => {
      if (node.kind === "Element" && node.atoms[0] === "p") p = node;
      forEachChild(node, visit);
    };
    const options = { admitsVehicleSpecifier: () => true };
    visit(
      normalizeProjectModulesSync([{ path, source }], {
        catalogRecords: EMPTY_CATALOG_RECORDS,
        ...options,
      }).files[0]!.nf,
    );
    const target = { kind: "node", path, id: p!.id } as const;
    const [changed] = expectColdParity(
      [{ path, source }],
      [
        { kind: "jsx.property.set", target, name: "title", valueExpression: "props.name + x()" },
        { kind: "jsx.property.set", target, name: "aria-label", valueExpression: '"l"' },
        { kind: "jsx.content.set", target, content: { kind: "text", text: "a < b" } },
      ],
      { catalogRecords: EMPTY_CATALOG_RECORDS, ...options },
    );
    expect(changed!.reprinted).toBe(note === "" ? undefined : "guard:comment");
    expect(changed!.text).toContain(
      `      <p class={x()} title={props.name + x()} aria-label="l">${note}\n        a &lt; b\n      </p>\n`,
    );
  },
);

const collectionPath = "app/schema.ts";
const collectionOptions = { admitsVehicleSpecifier: () => true };
const addPhone: ParityOperation = {
  kind: "collection.field.add",
  module: { kind: "module", path: collectionPath },
  collection: "people",
  fields: [
    { name: "phone", type: "text" },
    { name: "age", type: "number", required: true, default: 0 },
  ],
};
const collectionTeams =
  '// teams-note\nexport const Teams = collection("teams", {\n  label: { type: "text" }, // label-note\n  size: { type: "number" },\n});\n';

const collectionHead = `import { collection } from "karst/db";\n\n${collectionTeams}\n`;

// A field on its own lines is a splice unit.
test.each([
  { label: "an object that ends with a comma keeps it", comma: ",", replaced: "" },
  { label: "an object that ends without a comma gets none", comma: "", replaced: "\n" },
])(
  "collection.field.add adds one line per field to a hand-formatted declaration and keeps every other byte and comment: $label",
  ({ comma, replaced }) => {
    const last = `  team:  { type: "relationship", collection: "teams" }${comma}\n`;
    const source =
      `${collectionHead}// people-note\nexport const People = collection("people", {\n` +
      `  name:  { type: "text", required: true },   // shown in lists\n${last}}, { title: "name" });\n`;
    const [changed] = expectColdParity([{ path: collectionPath, source }], [addPhone], {
      catalogRecords: EMPTY_CATALOG_RECORDS,
      ...collectionOptions,
    });
    expect(changed!.reprinted).toBeUndefined();
    // One comma stands between the old last field and the first new one; the new last field ends as the old one did.
    expect(changed!.text).toBe(
      source.replace(
        last,
        '  team:  { type: "relationship", collection: "teams" },\n' +
          `  phone: { type: "text" },\n  age: { type: "number", required: true, default: 0 }${comma}\n`,
      ),
    );
    // The splice writes the new lines only, after the comma the old last field lacked.
    expect(changed!.hunks).toHaveLength(1);
    const [hunk] = changed!.hunks!;
    expect(source.slice(hunk!.start, hunk!.end)).toBe(replaced);
    expect(hunk!.text).toBe(
      `${comma === "" ? ",\n" : ""}  phone: { type: "text" },\n  age: { type: "number", required: true, default: 0 }${comma}\n`,
    );
  },
);

test.each([
  { label: "spliced at the declaration", leading: "", trailing: "", reprinted: undefined },
  {
    label: "printed whole beside its comments",
    leading: "// people-note\n",
    trailing: " // name-note",
    reprinted: "guard:comment",
  },
])(
  "collection.field.add passes to the statement when the last field shares its line: $label",
  ({ leading, trailing, reprinted }) => {
    const people =
      `export const People = collection("people", {\n  name: { type: "text", required: true },${trailing}\n` +
      '  nick: { type: "text" }, team: { type: "relationship", collection: "teams" },\n}, { title: "name" });\n';
    // A comment between the declaration and a kept neighbour prints the module whole; the comments of `Teams` do not.
    const source = `${collectionHead}${leading}${people}`;
    const [changed] = expectColdParity([{ path: collectionPath, source }], [addPhone], {
      catalogRecords: EMPTY_CATALOG_RECORDS,
      ...collectionOptions,
    });
    expect(changed!.reprinted).toBe(reprinted);
    // The entries that were there come first, as written, and the new ones last.
    expect(changed!.text.replace(/\s+/gu, " ")).toContain(
      `${leading.trim()} export const People = collection("people", { name: { type: "text", required: true },` +
        `${trailing} nick: { type: "text" }, team: { type: "relationship", collection: "teams" }, phone: { type: "text" }, ` +
        'age: { type: "number", required: true, default: 0 } }, { title: "name" });',
    );
    // A splice rewrites the declaration only: every other byte of the module is the observed one.
    if (reprinted === undefined) {
      expect(changed!.hunks).toHaveLength(1);
      const [hunk] = changed!.hunks!;
      expect(source.slice(hunk!.start, hunk!.end)).toBe(people);
      expect(changed!.text).toBe(
        source.slice(0, hunk!.start) + hunk!.text + source.slice(hunk!.end),
      );
    }
  },
);

test.each([
  { label: "on its own line", fields: '  name: { type: "text" },\n  // last-note\n' },
  // After the insert the comment would stand before the new field, not before `}`: its recorded place and
  // the cold one would differ, so the field is no unit and the reprint refuses.
  {
    label: "at the end of the last field's line",
    fields: '  name: { type: "text" }, // last-note\n',
  },
])(
  "collection.field.add refuses a comment after the last entry instead of moving it: $label",
  ({ fields }) => {
    const source = `import { collection } from "karst/db";\n\nexport const People = collection("people", {\n${fields}});\n`;
    const result = applyNfOperationsV1({
      catalogRecords: EMPTY_CATALOG_RECORDS,
      files: normalizeProjectModulesSync([{ path: collectionPath, source }], {
        catalogRecords: EMPTY_CATALOG_RECORDS,
        ...collectionOptions,
      }).files,
      operations: [addPhone],
    });
    expect(result).toMatchObject({
      kind: "refused",
      diagnostic: {
        code: "KST_COMMENT_PLACEMENT_UNSUPPORTED",
        repair: {
          id: "edit-comment-placement",
          params: {
            path: collectionPath,
            start: source.indexOf("// last-note"),
            end: source.indexOf("// last-note") + "// last-note".length,
            reason: "attachment-mismatch",
          },
        },
      },
    });
  },
);

test.each([
  "const o = { m() { return 1; } };",
  "const o = { async m() { return 1; } };",
  "const o = { *m() { yield 1; } };",
  'const o = { "a-b"<T>(x: T): T { return x; } };',
  'const o = { ["k"]() { return 1; } };',
])("an object literal method's facts match cold normalization: %s", (source) => {
  expectColdParity(
    [{ path: "app/main.ts", source: "export const w = 0;\n" }],
    [createIn("app/main.ts", source)],
  );
});

test.each([
  "m() {\n    return 1;\n  }",
  "async m() {\n    return 1;\n  }",
  "*m() {\n    yield 1;\n  }",
  '["k"]() {\n    return 1;\n  }',
])("a whole-module print keeps a comment before an object method before it: %s", (method) => {
  const path = "app/main.tsx";
  const source = `export const o = {\n  // before-m\n  ${method},\n};\n\nexport function App() {\n  return (\n    <div>\n      <p>{/* call-note */ 1}</p>\n      <u />\n    </div>\n  );\n}\n`;
  const handles = new Map<string, NormNode>();
  const visit = (node: NormNode): void => {
    if (node.kind === "Element") handles.set(node.atoms[0]!, node);
    forEachChild(node, visit);
  };
  visit(
    normalizeProjectModulesSync([{ path, source }], { catalogRecords: EMPTY_CATALOG_RECORDS })
      .files[0]!.nf,
  );
  const at = (tag: string) => ({ kind: "node", path, id: handles.get(tag)!.id }) as const;
  const [changed] = expectColdParity(
    [{ path, source }],
    [{ kind: "jsx.move", target: at("p"), parent: at("div"), placement: { kind: "last" } }],
  );
  expect(changed!.reprinted).toBe("guard:comment");
  expect(changed!.text.indexOf("// before-m")).toBeLessThan(
    changed!.text.indexOf(method.split("(")[0]!),
  );
});
