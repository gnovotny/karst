import ts from "@typescript/typescript6";
import { expect, test, vi } from "vitest";
import { isImportStatement, instanceMetadataV1, type NormNode } from "@karst/nf-core";
import {
  Attr,
  Call,
  Element,
  VarDecl,
  TypeAliasDecl,
  InterfaceDecl,
  FuncDecl,
  InlineServerCallableDecl,
} from "@karst/nf-core/nodes";
import { printProject } from "../src/print-project";
import { normalizeProjectModulesSync } from "../src/project";
import { placeFilledTemplate, templatePlacementSiteV1 } from "../src/template/place";
import { fillTemplate } from "../src/template/fill";
import { issue } from "../src/nf-operations/tree";
import { prepareTemplate } from "../src/template/prepare";
import {
  applyNfOperationsV1,
  type NfOperationV1,
  type NfFragmentNodeV1,
} from "../src/nf-operations/index";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

vi.mock("@typescript/typescript6", async (importOriginal) => {
  const actual = await importOriginal<{ default: typeof ts }>();
  return {
    default: {
      ...actual.default,
      createSourceFile: vi.fn(actual.default.createSourceFile),
      createScanner: vi.fn(actual.default.createScanner),
    },
  };
});
const path = "app/main.tsx";
const app = { kind: "component", path, name: "App" } as const;
const normalize = (source: string) =>
  normalizeProjectModulesSync([{ path, source }], {
    catalogRecords: EMPTY_CATALOG_RECORDS,
    admitsVehicleSpecifier: () => true,
  });
function element(project: ReturnType<typeof normalize>, tag: string) {
  const found: NormNode[] = [];
  const walk = (node: NormNode): void => {
    if (node.kind === "Element" && node.atoms[0] === tag) found.push(node);
    node.children.forEach(walk);
  };
  walk(project.files.find((file) => file.path === path)!.nf);
  expect(found).toHaveLength(1);
  return { kind: "node", path, id: found[0]!.id } as const;
}
/** The first runtime argument of a Call. */
const firstArgument = (call: NormNode): NormNode => {
  if (!Call.is(call)) throw new Error(`expected a Call, got ${call.kind}`);
  return Call.arg(call, 0);
};
/** The first content child of an Element. */
const firstContent = (element: NormNode): NormNode => {
  if (!Element.is(element)) throw new Error(`expected an Element, got ${element.kind}`);
  return Element.contentChild(element, 0);
};
function apply(
  source: string,
  operation: (project: ReturnType<typeof normalize>) => NfOperationV1,
) {
  const project = normalize(source);
  const outcome = applyNfOperationsV1({
    catalogRecords: EMPTY_CATALOG_RECORDS,
    files: project.files,
    operations: [operation(project)],
  });
  if (outcome.kind !== "applied") throw new Error(JSON.stringify(outcome));
  const changed = outcome.changed[0]!;
  expect(changed.file.nf).toEqual(normalize(changed.text).files[0]!.nf);
  return changed;
}

test.each([
  ["props: { title: string }", "props.title"],
  ["{ title: caption }: { title: string }", "caption"],
])("direct JSX attachment preserves the destination prop namespace: %s", (params, read) => {
  const changed = apply(`export function App(${params}) { return <main />; }`, () => ({
    kind: "jsx.insert",
    parent: app,
    placement: { kind: "last" },
    source: `<b>{${read}}</b>`,
  }));
  expect(changed.text).toContain(read);
});

test("a nested function parameter shadows the destination component's props", () => {
  apply(
    "export function App(props: { title: string }) { function local(props: { title: string }) { return <section />; } return <main>{local(props)}</main>; }",
    (project) => ({
      kind: "jsx.insert",
      parent: element(project, "section"),
      placement: { kind: "last" },
      source: "<b>{props.title}</b>",
    }),
  );
});

test("direct JSX attachment preserves a For template's item binding", () => {
  apply(
    'import { For } from "solid-js"; export function App() { const rows = [{ title: "x" }]; return <For each={rows}>{item => <section />}</For>; }',
    (project) => ({
      kind: "jsx.insert",
      parent: element(project, "section"),
      placement: { kind: "last" },
      source: "<b>{item.title}</b>",
    }),
  );
});

test.each([
  { kind: "jsx.insert", parent: app, placement: { kind: "last" }, source: "<b>{caption}</b>" },
  {
    kind: "declaration.create",
    owner: app,
    placement: { kind: "start" },
    source: 'const next = caption + "!";',
  },
] satisfies NfOperationV1[])(
  "operation $kind parses only its newly authored operand",
  (operation) => {
    const project = normalize(
      'export function App() { const caption = "hello"; return <main />; }',
    );
    vi.mocked(ts.createSourceFile).mockClear();
    vi.mocked(ts.createScanner).mockClear();
    printProject(project, new Set([path]));
    expect(ts.createSourceFile).not.toHaveBeenCalled();
    expect(ts.createScanner).not.toHaveBeenCalled();
    const outcome = applyNfOperationsV1({
      catalogRecords: EMPTY_CATALOG_RECORDS,
      files: project.files,
      operations: [operation],
    });
    expect(outcome.kind, JSON.stringify(outcome)).toBe("applied");
    expect(ts.createSourceFile).toHaveBeenCalledTimes(1);
    const parsed = vi.mocked(ts.createSourceFile).mock.calls[0]![1];
    expect(parsed).toContain(operation.source);
    expect(parsed).not.toContain("export function App");
    expect(ts.createScanner).not.toHaveBeenCalled();
  },
);

test.each(["subject", "given", "token"])(
  "direct operands admit an ordinary binding named %s",
  (name) => {
    const project = normalize("export function App() { return <main />; }");
    const outcome = applyNfOperationsV1({
      catalogRecords: EMPTY_CATALOG_RECORDS,
      files: project.files,
      operations: [
        {
          kind: "declaration.create",
          owner: app,
          placement: { kind: "start" },
          source: `const ${name} = 1;`,
        },
      ],
    });
    expect(outcome.kind, JSON.stringify(outcome)).toBe("applied");
  },
);

test("an inserted token read of a destination module binding applies", () => {
  const project = normalize("const token = 1;\nexport function App() { return <main />; }");
  const outcome = applyNfOperationsV1({
    catalogRecords: EMPTY_CATALOG_RECORDS,
    files: project.files,
    operations: [
      {
        kind: "declaration.create",
        owner: app,
        placement: { kind: "start" },
        source: "const w = token;",
      },
    ],
  });
  expect(outcome.kind, JSON.stringify(outcome)).toBe("applied");
});

test.each([
  ["eval", "KST_RESERVED_BINDING_NAME"],
  ["arguments", "KST_RESERVED_BINDING_NAME"],
])("direct operands refuse reserved binding %s", (name, code) => {
  const project = normalize("export function App() { return <main />; }");
  const outcome = applyNfOperationsV1({
    catalogRecords: EMPTY_CATALOG_RECORDS,
    files: project.files,
    operations: [
      {
        kind: "declaration.create",
        owner: app,
        placement: { kind: "start" },
        source: `const ${name} = 1;`,
      },
    ],
  });
  expect(outcome.kind).toBe("refused");
  if (outcome.kind === "refused") expect(outcome.diagnostic.code).toBe(code);
});

test("malformed newly authored source is refused before attachment", () => {
  const project = normalize("export function App() { return <main />; }");
  const outcome = applyNfOperationsV1({
    catalogRecords: EMPTY_CATALOG_RECORDS,
    files: project.files,
    operations: [
      {
        kind: "declaration.create",
        owner: app,
        placement: { kind: "start" },
        source: "const = ;",
      },
    ],
  });
  expect(outcome.kind).toBe("refused");
  if (outcome.kind === "refused")
    expect(outcome.diagnostic.repair.params).toMatchObject({ reason: "declaration" });
});

test.each(["<T,>(x: T) => x", "{ a: 1 }"])("an expression slot accepts %s", (source) => {
  apply(
    "export function App() { const value = String(1 + 2); return <main>{value}</main>; }",
    (project) => {
      const block = project.files[0]!.nf.children.find(
        (node) => node.kind === "ComponentDecl",
      )!.children.find((node) => node.kind === "Block")!;
      const value = firstArgument(
        block.children.find((node) => node.kind === "VarDecl")!.children[2]!,
      );
      return { kind: "expression.replace", target: { kind: "node", path, id: value.id }, source };
    },
  );
});

test("a statement in an expression slot has a coded shape refusal", () => {
  const project = normalize(
    "export function App() { const value = String(1 + 2); return <main>{value}</main>; }",
  );
  const block = project.files[0]!.nf.children.find(
    (node) => node.kind === "ComponentDecl",
  )!.children.find((node) => node.kind === "Block")!;
  const value = firstArgument(block.children.find((node) => node.kind === "VarDecl")!.children[2]!);
  const outcome = applyNfOperationsV1({
    catalogRecords: EMPTY_CATALOG_RECORDS,
    files: project.files,
    operations: [
      {
        kind: "expression.replace",
        target: { kind: "node", path, id: value.id },
        source: "const other = 1;",
      },
    ],
  });
  expect(outcome.kind).toBe("refused");
  if (outcome.kind === "refused") {
    expect(outcome.diagnostic.code).toBe("KST_SOURCE_OPERATION_INAPPLICABLE");
    expect(outcome.diagnostic.repair.params).toMatchObject({ reason: "expression" });
  }
});

test("a raw multi-root NF operand refuses instead of introducing an implicit fragment", () => {
  const project = normalize("export function App() { return <main />; }");
  const outcome = applyNfOperationsV1({
    catalogRecords: EMPTY_CATALOG_RECORDS,
    files: project.files,
    operations: [
      {
        kind: "jsx.insert",
        parent: app,
        placement: { kind: "last" },
        source: {
          kind: "nf",
          nodes: [
            {
              kind: "Element",
              atoms: ["hr"],
              children: [{ kind: "AttrList", atoms: [], children: [] }, MISSING, MISSING],
            },
            {
              kind: "Element",
              atoms: ["br"],
              children: [{ kind: "AttrList", atoms: [], children: [] }, MISSING, MISSING],
            },
          ],
        },
      },
    ],
  });
  expect(outcome.kind).toBe("refused");
  if (outcome.kind === "refused")
    expect(outcome.diagnostic.repair.params).toMatchObject({ reason: "jsx-form" });
});

test("replacing an initializer that would change its declaration's canonical kind refuses", () => {
  // A capitalized untyped module `const` arrow is a ComponentDecl, not a VarDecl.
  const project = normalize(
    'const Label = "x";\nexport function App() { return <main>{Label}</main>; }',
  );
  const label = project.files[0]!.nf.children.find((node) => node.kind === "VarDecl")!.children[2]!;
  const outcome = applyNfOperationsV1({
    catalogRecords: EMPTY_CATALOG_RECORDS,
    files: project.files,
    operations: [
      {
        kind: "expression.replace",
        target: { kind: "node", path, id: label.id },
        source: "() => <p />",
      },
    ],
  });
  expect(outcome.kind).toBe("refused");
  if (outcome.kind === "refused") {
    expect(outcome.diagnostic.code).toBe("KST_EDIT_OPERATION_REFUSED");
    expect(outcome.diagnostic.repair.params).toEqual({ reason: "unsupported-construct", path });
    expect(outcome.diagnostic.message).toContain("declaration.replace");
  }
});

test.each([
  [
    "initializer replacement",
    (project: ReturnType<typeof normalize>): NfOperationV1 => ({
      kind: "expression.replace",
      target: {
        kind: "node",
        path,
        id: project.files[0]!.nf.children.find((node) => node.kind === "VarDecl")!.children[2]!.id,
      },
      source: 'async () => { "use server"; return 1; }',
    }),
  ],
  [
    "module declaration",
    (): NfOperationV1 => ({
      kind: "declaration.create",
      owner: { kind: "module", path },
      placement: { kind: "start" },
      source: 'const Card = async () => { "use server"; return 1; };',
    }),
  ],
  [
    "module declaration from NF",
    (): NfOperationV1 => {
      const server = normalize('const load = async () => { "use server"; return 1; };').files[0]!.nf
        .children[0]!;
      const plain = (node: NormNode): NfFragmentNodeV1 => ({
        kind: node.kind,
        atoms: node.atoms,
        children: node.children.map(plain),
      });
      const declaration = plain(server);
      return {
        kind: "declaration.create",
        owner: { kind: "module", path },
        placement: { kind: "start" },
        source: {
          kind: "nf",
          nodes: [
            {
              ...declaration,
              children: [
                { kind: "Ident", atoms: ["Card"], children: [] },
                ...declaration.children.slice(1),
              ],
            },
          ],
        },
      };
    },
  ],
])("a capitalized server arrow const refuses as normalization does: %s", (_label, operation) => {
  const project = normalize(
    'const Label = "x";\nexport function App() { return <main>{Label}</main>; }',
  );
  const outcome = applyNfOperationsV1({
    catalogRecords: EMPTY_CATALOG_RECORDS,
    files: project.files,
    operations: [operation(project)],
  });
  expect(outcome.kind).toBe("refused");
  if (outcome.kind === "refused") {
    expect(outcome.diagnostic.code).toBe("KST_SERVER_FUNCTION_INVALID");
    expect(outcome.diagnostic.message).toContain("a component definition is client");
  }
});

test("replacing a component-body initializer with an arrow keeps the arrow", () => {
  const project = normalize(
    "export function App() { const value = 1 + 2; return <main>{value}</main>; }",
  );
  const block = project.files[0]!.nf.children.find(
    (node) => node.kind === "ComponentDecl",
  )!.children.find((node) => node.kind === "Block")!;
  const value = block.children.find((node) => node.kind === "VarDecl")!.children[2]!;
  const outcome = applyNfOperationsV1({
    catalogRecords: EMPTY_CATALOG_RECORDS,
    files: project.files,
    operations: [
      {
        kind: "expression.replace",
        target: { kind: "node", path, id: value.id },
        source: "(x: number) => x",
      },
    ],
  });
  expect(outcome.kind, JSON.stringify(outcome)).toBe("applied");
  if (outcome.kind === "applied") {
    const nf = outcome.files.find((file) => file.path === path)!.nf;
    const replaced = nf.children
      .find((node) => node.kind === "ComponentDecl")!
      .children.find((node) => node.kind === "Block")!
      .children.find((node) => node.kind === "VarDecl")!;
    expect(replaced.children[2]!.kind).toBe("Arrow");
  }
});

test("expression replacement parses the operand once and never parses printed source", () => {
  const project = normalize(
    'export function App() { const caption = "hello"; return <main>{caption + "!"}</main>; }',
  );
  const component = project.files[0]!.nf.children.find((node) => node.kind === "ComponentDecl")!;
  const block = component.children.find((node) => node.kind === "Block")!;
  const sum = firstContent(block.children.find((node) => node.kind === "Return")!.children[0]!);
  vi.mocked(ts.createSourceFile).mockClear();
  vi.mocked(ts.createScanner).mockClear();
  printProject(project, new Set([path]));
  const outcome = applyNfOperationsV1({
    catalogRecords: EMPTY_CATALOG_RECORDS,
    files: project.files,
    operations: [
      {
        kind: "expression.replace",
        target: { kind: "node", path, id: sum.id },
        source: "caption.toUpperCase()",
      },
    ],
  });
  expect(outcome.kind, JSON.stringify(outcome)).toBe("applied");
  expect(ts.createSourceFile).toHaveBeenCalledTimes(1);
  expect(vi.mocked(ts.createSourceFile).mock.calls[0]![1]).toBe(
    "const __nf_value = (caption.toUpperCase()\n);",
  );
  expect(ts.createScanner).not.toHaveBeenCalled();
});

const handlerSource = (value: string) => `
function save() {}
function makeHandler(n: number) { return save; }
const api = { press: save };
export function App(props: { onSave: () => void }) {
  return <button onClick={${value}}>Press</button>;
}`;

/** Finds a handler or a node inside it, retaining its exact occurrence. */
function handlerTarget(
  project: ReturnType<typeof normalize>,
  pick: (node: NormNode) => boolean = () => true,
) {
  let found: { kind: "node"; path: string; id: string; occurrence: number[] } | undefined;
  const visit = (node: NormNode, occurrence: number[], inHandler: boolean): void => {
    if (found !== undefined) return;
    if (inHandler && pick(node)) {
      found = { kind: "node", path, id: node.id, occurrence };
      return;
    }
    node.children.forEach((child, index) =>
      visit(
        child,
        [...occurrence, index],
        inHandler || (Attr.is(node) && Attr.name(node) === "onClick" && index === Attr.slots.value),
      ),
    );
  };
  visit(project.files[0]!.nf, [], false);
  if (found === undefined) throw new Error("handler target is absent");
  return found;
}

test.each([
  ["7", "KST_INVALID_JSX_ATTRIBUTE_OR_CHILD"],
  ['"save()"', "KST_INVALID_JSX_ATTRIBUTE_OR_CHILD"],
  ["<b />", "KST_INVALID_JSX_ATTRIBUTE_OR_CHILD"],
  ["<>x</>", "KST_INVALID_JSX_ATTRIBUTE_OR_CHILD"],
  ["() => [<div />]", "KST_INLINE_EVENT_HANDLER_FORM_UNSUPPORTED"],
])("a handler replacement refuses %s with its normalization code", (source, code) => {
  expect(() => normalize(handlerSource(source))).toThrow(expect.objectContaining({ code }));
  const project = normalize(handlerSource("() => {}"));
  const before = JSON.stringify(project.files);
  const outcome = applyNfOperationsV1({
    catalogRecords: EMPTY_CATALOG_RECORDS,
    files: project.files,
    operations: [
      {
        kind: "expression.replace",
        target: handlerTarget(project),
        source,
      },
    ],
  });
  expect(outcome).toMatchObject({
    kind: "refused",
    index: 0,
    diagnostic: {
      code,
      repair: {
        id:
          code === "KST_INLINE_EVENT_HANDLER_FORM_UNSUPPORTED"
            ? "name-this-handler"
            : "use-propvalue-attr",
      },
    },
  });
  expect(JSON.stringify(project.files)).toBe(before);
});

test.each([
  "save",
  "api.press",
  "props.onSave",
  "() => save()",
  "makeHandler(1)",
  "async (event: MouseEvent) => { await save(); }",
  "({ type }: { type: string }) => save()",
  "(7 as any)",
  'api["press"]',
  "makeHandler<number>(1)",
  "makeHandler(...[1])",
  "(event = 1) => save()",
  "<T,>(event: T) => save()",
])("a supported handler replacement keeps cold parity without reparsing: %s", (source) => {
  const project = normalize(handlerSource("() => {}"));
  vi.mocked(ts.createSourceFile).mockClear();
  vi.mocked(ts.createScanner).mockClear();
  const outcome = applyNfOperationsV1({
    catalogRecords: EMPTY_CATALOG_RECORDS,
    files: project.files,
    operations: [
      {
        kind: "expression.replace",
        target: handlerTarget(project),
        source,
      },
    ],
  });
  expect(outcome.kind, JSON.stringify(outcome)).toBe("applied");
  expect(ts.createSourceFile).toHaveBeenCalledTimes(1);
  expect(ts.createScanner).not.toHaveBeenCalled();
  if (outcome.kind !== "applied") return;
  const changed = outcome.changed[0]!;
  expect(changed.file.nf).toEqual(normalize(changed.text).files[0]!.nf);
});

test.each([["() => 1", "NumLit", "<div />", "KST_INLINE_EVENT_HANDLER_FORM_UNSUPPORTED"]])(
  "an edit inside handler %s validates the complete attribute",
  (value, kind, source, code) => {
    const project = normalize(handlerSource(value));
    const outcome = applyNfOperationsV1({
      catalogRecords: EMPTY_CATALOG_RECORDS,
      files: project.files,
      operations: [
        {
          kind: "expression.replace",
          target: handlerTarget(project, (node) => node.kind === kind),
          source,
        },
        {
          kind: "declaration.create",
          owner: { kind: "module", path },
          placement: { kind: "start" },
          source: "const later = 2;",
        },
      ],
    });
    expect(outcome).toMatchObject({ kind: "refused", index: 0, diagnostic: { code } });
  },
);

test("a raw NF handler replacement uses the same attribute check without parsing", () => {
  const project = normalize(handlerSource("() => {}"));
  vi.mocked(ts.createSourceFile).mockClear();
  expect(
    applyNfOperationsV1({
      catalogRecords: EMPTY_CATALOG_RECORDS,
      files: project.files,
      operations: [
        {
          kind: "expression.replace",
          target: handlerTarget(project),
          source: { kind: "nf", nodes: [{ kind: "NumLit", atoms: ["7"], children: [] }] },
        },
      ],
    }),
  ).toMatchObject({
    kind: "refused",
    index: 0,
    diagnostic: { code: "KST_INVALID_JSX_ATTRIBUTE_OR_CHILD" },
  });
  expect(ts.createSourceFile).not.toHaveBeenCalled();
});

test("an ordinary helper function keeps the component value context used by source normalization", () => {
  apply(
    "function helper() { return <section />; } export function App() { return <main>{helper()}</main>; }",
    (project) => ({
      kind: "jsx.insert",
      parent: element(project, "section"),
      placement: { kind: "last" },
      source: "<><b>Content</b></>",
    }),
  );
});

test("a .ts expression operand uses TypeScript syntax rather than TSX ambiguity", () => {
  const targetPath = "app/util.ts";
  const project = normalizeProjectModulesSync(
    [{ path: targetPath, source: "export const value = String(1 + 2);" }],
    { catalogRecords: EMPTY_CATALOG_RECORDS },
  );
  const value = firstArgument(
    project.files[0]!.nf.children.find((node) => node.kind === "VarDecl")!.children[2]!,
  );
  const outcome = applyNfOperationsV1({
    catalogRecords: EMPTY_CATALOG_RECORDS,
    files: project.files,
    operations: [
      {
        kind: "expression.replace",
        target: { kind: "node", path: targetPath, id: value.id },
        source: "<T>(x: T) => x",
      },
    ],
  });
  expect(outcome.kind, JSON.stringify(outcome)).toBe("applied");
  if (outcome.kind === "applied")
    expect(outcome.changed[0]!.file.nf).toEqual(
      normalizeProjectModulesSync([{ path: targetPath, source: outcome.changed[0]!.text }], {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      }).files[0]!.nf,
    );
});

test("unsupported direct component declarations keep their coded normalization refusal", () => {
  const project = normalize("export function App() { return <main />; }");
  const outcome = applyNfOperationsV1({
    catalogRecords: EMPTY_CATALOG_RECORDS,
    files: project.files,
    operations: [
      {
        kind: "declaration.create",
        owner: app,
        placement: { kind: "start" },
        source: "const next = 1n;",
      },
    ],
  });
  expect(outcome.kind).toBe("refused");
  if (outcome.kind === "refused")
    expect(outcome.diagnostic.code).toBe("KST_UNSUPPORTED_SOURCE_FORM");
});

test("a mutable arrow declaration keeps its VarDecl form at direct component placement", () => {
  const changed = apply("export function App() { return <main />; }", () => ({
    kind: "declaration.create",
    owner: app,
    placement: { kind: "start" },
    source: "let next = (x: number) => x;",
  }));
  const component = changed.file.nf.children.find((node) => node.kind === "ComponentDecl")!;
  const block = component.children.find((node) => node.kind === "Block")!;
  expect(block.children[0]!.kind).toBe("VarDecl");
  expect(block.children[0]!.atoms).toEqual(["let"]);
  expect(block.children[0]!.children[2]!.kind).toBe("Arrow");
});

test("a var operand keeps the normal form's coded unsupported declaration refusal", () => {
  const project = normalize("export function App() { return <main />; }");
  const outcome = applyNfOperationsV1({
    catalogRecords: EMPTY_CATALOG_RECORDS,
    files: project.files,
    operations: [
      {
        kind: "declaration.create",
        owner: app,
        placement: { kind: "start" },
        source: "var next = (x: number) => x;",
      },
    ],
  });
  expect(outcome.kind).toBe("refused");
  if (outcome.kind === "refused")
    expect(outcome.diagnostic.code).toBe("KST_UNSUPPORTED_SOURCE_FORM");
});

/** Raw declaration fixtures include the format's inert instance child. */
function withInstanceSlot(node: NfFragmentNodeV1): NfFragmentNodeV1 {
  const slot = VarDecl.is(node)
    ? VarDecl.slots.instance
    : TypeAliasDecl.is(node)
      ? TypeAliasDecl.slots.instance
      : InterfaceDecl.is(node)
        ? InterfaceDecl.slots.instance
        : FuncDecl.is(node)
          ? FuncDecl.slots.instance
          : InlineServerCallableDecl.is(node)
            ? InlineServerCallableDecl.slots.instance
            : undefined;
  return slot === node.children.length
    ? { ...node, children: [...node.children, { kind: "Missing", atoms: [], children: [] }] }
    : node;
}

const rawDeclaration = (node: NfFragmentNodeV1) =>
  ({
    kind: "declaration.create",
    owner: { kind: "module", path },
    placement: { kind: "start" },
    source: { kind: "nf", nodes: [withInstanceSlot(node)] },
  }) as const;
const MISSING: NfFragmentNodeV1 = { kind: "Missing", atoms: [], children: [] };
const raw = (
  kind: NfFragmentNodeV1["kind"],
  atoms: readonly string[] = [],
  children: readonly NfFragmentNodeV1[] = [],
): NfFragmentNodeV1 => ({ kind, atoms, children });
const keyword = (name: string): NfFragmentNodeV1 => raw("TypeKeyword", [name]);
const typeQuery = (...name: string[]): NfFragmentNodeV1 => raw("TypeQuery", name);
const typeAlias = (type: NfFragmentNodeV1): NfFragmentNodeV1 => ({
  kind: "TypeAliasDecl",
  atoms: ["Typed"],
  children: [raw("TypeAnn", [], [type]), MISSING],
  exported: true,
});
const rawInterface = (type: NfFragmentNodeV1): NfFragmentNodeV1 => ({
  kind: "InterfaceDecl",
  atoms: ["Shape"],
  children: [raw("InterfaceMembers", [], [raw("PropertySig", ["n"], [type])]), MISSING, MISSING],
  exported: true,
});

// Type nodes carry no opaque text: a text atom or a spelling outside a kind's grammar refuses.
test.each([
  {
    kind: "TypeAliasDecl",
    atoms: ["Typed"],
    exported: true,
    children: [raw("TypeAnn", ["number;\nexport const injected2 = 3"]), MISSING],
  } satisfies NfFragmentNodeV1,
  rawInterface(keyword("number }\nexport const injected = 2;\ninterface Z { z: 1")),
  typeAlias(raw("TypeRef", ["A;\nexport const injected3 = 3"])),
  typeAlias(raw("LiteralType", ["number", "01"])),
])("raw type nodes cannot escape or change canonical spelling: %#", (node) => {
  const project = normalize("export function App() { return <main />; }");
  const outcome = applyNfOperationsV1({
    catalogRecords: EMPTY_CATALOG_RECORDS,
    files: project.files,
    operations: [rawDeclaration(node)],
  });
  expect(outcome.kind).toBe("refused");
  if (outcome.kind === "refused") {
    expect(outcome.diagnostic.code).toBe("KST_EDIT_OPERATION_REFUSED");
    expect(outcome.diagnostic.repair).toEqual({
      id: "fix-nf-operation",
      params: { reason: "unsupported-construct", path },
    });
  }
});

test.each([
  rawInterface(keyword("number")),
  typeAlias(raw("UnionType", [], [keyword("number"), keyword("string")])),
])("canonical raw type nodes apply without changing NF: %#", (node) => {
  const changed = apply("export function App() { return <main />; }", () => rawDeclaration(node));
  const declaration = changed.file.nf.children.find(
    (candidate) => candidate.atoms[0] === node.atoms[0],
  )!;
  expect(declaration.children).toMatchObject(withInstanceSlot(node).children);
});

test.each(["AsExpr", "Element", "TaggedTemplate", "TypeParam"] as const)(
  "raw %s type nodes are validated at their operand boundary",
  (kind) => {
    const bad = raw("TypeAnn", [], [raw("TypeRef", ["number;\nexport const injected = 2"])]);
    const badTypeArgs = raw("TypeArgs", [], [bad]);
    const node: NfFragmentNodeV1 =
      kind === "TypeParam"
        ? {
            kind: "TypeAliasDecl",
            atoms: ["Typed"],
            exported: true,
            children: [
              raw("TypeAnn", [], [raw("TypeRef", ["T"])]),
              raw(
                "TypeParams",
                [],
                [raw("TypeParam", ["T"], [raw("TypeAnn", [], [keyword("number")]), bad])],
              ),
            ],
          }
        : {
            kind: "VarDecl",
            atoms: ["const"],
            children: [
              { kind: "Ident", atoms: ["value"], children: [] },
              MISSING,
              kind === "AsExpr"
                ? raw(kind, [], [raw("NumLit", ["1"]), bad])
                : kind === "Element"
                  ? raw(kind, ["main"], [raw("AttrList"), badTypeArgs, MISSING])
                  : raw(
                      kind,
                      [],
                      [raw("Ident", ["String"]), badTypeArgs, raw("TemplateLit", ["x"])],
                    ),
            ],
          };
    const project = normalize("export function App() { return <main />; }");
    const outcome = applyNfOperationsV1({
      catalogRecords: EMPTY_CATALOG_RECORDS,
      files: project.files,
      operations: [rawDeclaration(node)],
    });
    expect(outcome).toMatchObject({
      kind: "refused",
      diagnostic: { code: "KST_EDIT_OPERATION_REFUSED" },
    });
  },
);

test("raw type nodes need no type-text parse at the operand boundary", () => {
  const project = normalize("export function App() { return <main />; }");
  const node: NfFragmentNodeV1 = {
    kind: "TypeAliasDecl",
    atoms: ["Typed"],
    exported: true,
    children: [
      raw("TypeAnn", [], [raw("TypeRef", ["T"])]),
      raw(
        "TypeParams",
        [],
        [
          raw(
            "TypeParam",
            ["T"],
            [raw("TypeAnn", [], [keyword("number")]), raw("TypeAnn", [], [keyword("number")])],
          ),
        ],
      ),
    ],
  };
  vi.mocked(ts.createSourceFile).mockClear();
  const outcome = applyNfOperationsV1({
    catalogRecords: EMPTY_CATALOG_RECORDS,
    files: project.files,
    operations: [rawDeclaration(node)],
  });
  expect(outcome.kind, JSON.stringify(outcome)).toBe("applied");
  expect(
    vi.mocked(ts.createSourceFile).mock.calls.filter((call) => call[0] === "module.ts"),
  ).toEqual([]);
});

test.each(["caption.toUpperCase() // note", "caption.toUpperCase() /* note */"])(
  "a commented expression reports comment placement: %s",
  (source) => {
    const project = normalize(
      'export function App() { const caption = "hello"; return <main>{caption + "!"}</main>; }',
    );
    const component = project.files[0]!.nf.children.find((node) => node.kind === "ComponentDecl")!;
    const block = component.children.find((node) => node.kind === "Block")!;
    const value = firstContent(block.children.find((node) => node.kind === "Return")!.children[0]!);
    const outcome = applyNfOperationsV1({
      catalogRecords: EMPTY_CATALOG_RECORDS,
      files: project.files,
      operations: [
        { kind: "expression.replace", target: { kind: "node", path, id: value.id }, source },
      ],
    });
    expect(outcome.kind).toBe("refused");
    if (outcome.kind === "refused")
      expect(outcome.diagnostic.repair.params).toMatchObject({ reason: "comment-placement" });
  },
);

test("annotated bare props remains an ordinary Ident in source and raw NF operands", () => {
  for (const source of [
    "<section data-value={props} />",
    {
      kind: "nf",
      nodes: [
        {
          kind: "Element",
          atoms: ["section"],
          children: [
            {
              kind: "AttrList",
              atoms: [],
              children: [
                {
                  kind: "Attr",
                  atoms: ["data-value"],
                  children: [{ kind: "Ident", atoms: ["props"], children: [] }],
                },
              ],
            },
            MISSING,
            MISSING,
          ],
        },
      ],
    },
  ] as const)
    apply("export function App(props: { title: string }) { return <main />; }", () => ({
      kind: "jsx.insert",
      parent: app,
      placement: { kind: "last" },
      source,
    }));
});

test("Node ambient reads in an ordinary server declaration match normal normalization", () => {
  apply(
    'export function read() { "use server"; return process.env.X; } export function App() { return <main />; }',
    () => ({
      kind: "declaration.create",
      owner: { kind: "module", path },
      placement: { kind: "start" },
      source: 'export function next() { "use server"; return process.env.Y; }',
    }),
  );
});

test.each([
  "export async function next(id: string) { return id; }",
  "export const fmt = (n: number) => n;",
])(
  'a declaration created in a "use server" module lowers under the module directive: %s',
  (source) => {
    const changed = apply(
      '"use server"; export async function read(id: string) { return id; }',
      () => ({
        kind: "declaration.create",
        owner: { kind: "module", path },
        placement: { kind: "start" },
        source,
      }),
    );
    expect(changed.file.nf.atoms).toEqual(["server-module"]);
    expect(changed.text.match(/"use server"/g)).toHaveLength(1);
  },
);

test("dropping the last type-only import use removes the authored type statement", () => {
  const sources = [
    { path: "app/types.ts", source: "export interface Item { n: number; }" },
    {
      path,
      source:
        'import type { Item } from "./types"; export interface Shape { item: Item; } export function App() { return <main />; }',
    },
  ];
  const project = normalizeProjectModulesSync(sources, { catalogRecords: EMPTY_CATALOG_RECORDS });
  const outcome = applyNfOperationsV1({
    catalogRecords: EMPTY_CATALOG_RECORDS,
    files: project.files,
    operations: [
      {
        kind: "declaration.replace",
        target: { kind: "declaration", scope: "module", path, name: "Shape" },
        source: "export interface Shape { n: number; }",
      },
    ],
  });
  expect(outcome.kind, JSON.stringify(outcome)).toBe("applied");
  if (outcome.kind === "applied") {
    const changed = outcome.changed.find((file) => file.path === path)!;
    expect(changed.text).not.toContain("import");
    expect(changed.file.nf.children.filter(isImportStatement)).toHaveLength(0);
    expect(changed.file.nf).toEqual(
      normalizeProjectModulesSync(
        sources.map((file) => (file.path === path ? { path, source: changed.text } : file)),
        { catalogRecords: EMPTY_CATALOG_RECORDS },
      ).files.find((file) => file.path === path)!.nf,
    );
  }
});

test("removing a value import's last use removes the statement, not degrading it to a side-effect import", () => {
  const sources = [
    { path: "app/types.ts", source: "export const Item = 1;" },
    {
      path,
      source:
        'import { Item } from "./types"; export function App() { const x: typeof Item = Item; return <main />; }',
    },
  ];
  const project = normalizeProjectModulesSync(sources, { catalogRecords: EMPTY_CATALOG_RECORDS });
  const outcome = applyNfOperationsV1({
    catalogRecords: EMPTY_CATALOG_RECORDS,
    files: project.files,
    operations: [
      {
        kind: "declaration.replace",
        target: { kind: "declaration", scope: "component", path, component: "App", name: "x" },
        source: "const x: number = 1;",
      },
    ],
  });
  expect(outcome.kind, JSON.stringify(outcome)).toBe("applied");
  if (outcome.kind === "applied") {
    const changed = outcome.changed.find((file) => file.path === path)!;
    expect(changed.text).not.toContain('"./types"');
    expect(changed.file.nf.children.filter(isImportStatement)).toEqual([]);
  }
});

test.each([
  "<b title={navigator.language}>{location.href}</b>",
  {
    kind: "nf",
    nodes: [
      {
        kind: "Element",
        atoms: ["b"],
        children: [
          {
            kind: "AttrList",
            atoms: [],
            children: [
              {
                kind: "Attr",
                atoms: ["title"],
                children: [
                  {
                    kind: "Member",
                    atoms: ["language"],
                    children: [{ kind: "Ident", atoms: ["navigator"], children: [] }],
                  },
                ],
              },
            ],
          },
          MISSING,
          MISSING,
          {
            kind: "Member",
            atoms: ["href"],
            children: [{ kind: "Ident", atoms: ["location"], children: [] }],
          },
        ],
      },
    ],
  },
] as const)(
  "ordinary operands keep the relaxed ambient namespace for gate validation: %#",
  (source) => {
    const programPath = "karst-programs/demo/Main.tsx";
    const options = {
      programAmbient: {
        modulePaths: new Set([programPath]),
        names: new Set(["navigator", "location"]),
      },
    };
    const project = normalizeProjectModulesSync(
      [{ path: programPath, source: "export function View() { return <main />; }" }],
      { catalogRecords: EMPTY_CATALOG_RECORDS, ...options },
    );
    const outcome = applyNfOperationsV1({
      catalogRecords: EMPTY_CATALOG_RECORDS,
      files: project.files,
      operations: [
        {
          kind: "jsx.insert",
          parent: { kind: "component", path: programPath, name: "View" },
          placement: { kind: "last" },
          source,
        },
      ],
    });
    expect(outcome.kind, JSON.stringify(outcome)).toBe("applied");
    if (outcome.kind === "applied")
      expect(outcome.changed[0]!.file.nf).toEqual(
        normalizeProjectModulesSync([{ path: programPath, source: outcome.changed[0]!.text }], {
          catalogRecords: EMPTY_CATALOG_RECORDS,
          ...options,
        }).files[0]!.nf,
      );
  },
);

test("covered grammar NF fills do not print or parse an isolation module", () => {
  const templatePath = "app/template.tsx";
  const project = normalizeProjectModulesSync(
    [
      {
        path: templatePath,
        source:
          'import { hole } from "karst/templates"; export function Template() { const value: number = hole<number>("value"); return <main>{value}</main>; }',
      },
    ],
    { catalogRecords: EMPTY_CATALOG_RECORDS, admitsVehicleSpecifier: () => true },
  );
  const prepared = prepareTemplate(project.files[0]!, "Template");
  if (!prepared.ok) throw new Error(JSON.stringify(prepared));
  const table = prepared.table;
  const value = { kind: "NumLit", atoms: ["1"], children: [] } as const;
  // Clear normalization/preparation calls; only filling a caller's existing NF is observed.
  vi.mocked(ts.createSourceFile).mockClear();
  vi.mocked(ts.createScanner).mockClear();
  const outcome = fillTemplate(
    table,
    { value: { kind: "expression", nf: issue(value) } },
    { program: null, instanceKey: "fillspy" },
  );
  expect(outcome, JSON.stringify(outcome)).toMatchObject({ kind: "filled", covered: true });
  expect(ts.createSourceFile).not.toHaveBeenCalled();
  expect(ts.createScanner).not.toHaveBeenCalled();
});

test("raw member names cannot print an extra declaration", () => {
  const project = normalize("export function App() { return <main />; }");
  const node: NfFragmentNodeV1 = {
    kind: "VarDecl",
    atoms: ["const"],
    children: [
      { kind: "Ident", atoms: ["value"], children: [] },
      { kind: "Missing", atoms: [], children: [] },
      {
        kind: "Member",
        atoms: ["PI;\nexport const injected = 2"],
        children: [{ kind: "Ident", atoms: ["Math"], children: [] }],
      },
    ],
  };
  const outcome = applyNfOperationsV1({
    catalogRecords: EMPTY_CATALOG_RECORDS,
    files: project.files,
    operations: [rawDeclaration(node)],
  });
  expect(outcome).toMatchObject({
    kind: "refused",
    diagnostic: { code: "KST_EDIT_OPERATION_REFUSED" },
  });
});

test("a grammar field with a non-identifier member atom is uncovered without printing it", () => {
  const templatePath = "app/template.tsx";
  const project = normalizeProjectModulesSync(
    [
      {
        path: templatePath,
        source:
          'import { hole } from "karst/templates"; export function Template() { const value = hole<(row: { "bad-key": string }) => string>("value"); return <main />; }',
      },
    ],
    { catalogRecords: EMPTY_CATALOG_RECORDS, admitsVehicleSpecifier: () => true },
  );
  const prepared = prepareTemplate(project.files[0]!, "Template");
  if (!prepared.ok) throw new Error(JSON.stringify(prepared));
  const value = issue({
    kind: "Arrow",
    atoms: [],
    children: [
      {
        kind: "ParamList",
        atoms: [],
        children: [{ kind: "Param", atoms: ["row"], children: [MISSING, MISSING] }],
      },
      MISSING,
      {
        kind: "Member",
        atoms: ["bad-key"],
        children: [{ kind: "Ident", atoms: ["row"], children: [] }],
      },
      MISSING,
    ],
  });
  const outcome = fillTemplate(
    prepared.table,
    { value: { kind: "expression", nf: value } },
    { program: null, instanceKey: "membergrammar" },
  );
  expect(outcome).toMatchObject({
    kind: "filled",
    covered: false,
    uncovered: [{ slot: "value", reason: "the expression is not canonical grammar NF" }],
  });
});

test.each([
  [rawInterface(typeQuery("Math", "PI")), "export interface Shape {\n    n: typeof Math.PI;\n}"],
  [typeAlias(typeQuery("Math", "PI")), "export type Typed = typeof Math.PI;"],
  [
    {
      kind: "InterfaceDecl",
      atoms: ["Shape"],
      exported: true,
      children: [
        raw("InterfaceMembers"),
        raw("InterfaceHeritageList", [], [raw("TypeRef", ["Array"], [typeQuery("Math", "PI")])]),
        MISSING,
      ],
    },
    "export interface Shape extends Array<typeof Math.PI> {}",
  ],
] satisfies readonly (readonly [NfFragmentNodeV1, string])[])(
  "a raw declared TypeQuery is admitted as normalization admits it: %#",
  (node, source) => {
    const changed = apply("export function App() { return <main />; }", () => rawDeclaration(node));
    expect(changed.text).toContain(source);
  },
);

test("a raw ordinary variable annotation retains its admitted TypeQuery", () => {
  const declaration: NfFragmentNodeV1 = {
    kind: "VarDecl",
    atoms: ["const"],
    children: [
      { kind: "Ident", atoms: ["value"], children: [] },
      raw("TypeAnn", [], [typeQuery("Math", "PI")]),
      {
        kind: "Member",
        atoms: ["PI"],
        children: [{ kind: "Ident", atoms: ["Math"], children: [] }],
      },
    ],
  };
  apply("export function App() { return <main />; }", () => rawDeclaration(declaration));
});

const rawValue = (value: NfFragmentNodeV1): NfFragmentNodeV1 => ({
  kind: "VarDecl",
  atoms: ["const"],
  children: [
    { kind: "Ident", atoms: ["rawValue"], children: [] },
    { kind: "Missing", atoms: [], children: [] },
    value,
  ],
});

test.each([
  { kind: "Ident", atoms: ["a;\nexport const injected = 3"], children: [] },
  { kind: "Ident", atoms: ["\\u0061"], children: [] },
  ...["true", "false", "null", "this", "super", "new", "class", "return", "await", "import"].map(
    (atom) => ({ kind: "Ident" as const, atoms: [atom], children: [] }),
  ),
  ...["1;\nexport const injected = 3", "1.0", "0x10", "-1", "Infinity"].map((atom) => ({
    kind: "NumLit" as const,
    atoms: [atom],
    children: [],
  })),
  { kind: "TemplateLit", atoms: ["plain text"], children: [] },
] satisfies NfFragmentNodeV1[])(
  "raw value atom or shape cannot change the emitted code: %#",
  (value) => {
    const project = normalize("export function App() { return <main />; }");
    const outcome = applyNfOperationsV1({
      catalogRecords: EMPTY_CATALOG_RECORDS,
      files: project.files,
      operations: [rawDeclaration(rawValue(value))],
    });
    expect(outcome).toMatchObject({
      kind: "refused",
      diagnostic: {
        code: "KST_EDIT_OPERATION_REFUSED",
        repair: { id: "fix-nf-operation", params: { reason: "unsupported-construct", path } },
      },
    });
  },
);

test("raw identifier injection is also refused in expression replacement", () => {
  const project = normalize("export function read() { return 1; }");
  const target = project.files[0]!.nf.children[0]!.children[2]!.children[0]!.children[0]!;
  expect(
    applyNfOperationsV1({
      catalogRecords: EMPTY_CATALOG_RECORDS,
      files: project.files,
      operations: [
        {
          kind: "expression.replace",
          target: { kind: "node", path, id: target.id },
          source: {
            kind: "nf",
            nodes: [{ kind: "Ident", atoms: ["a;\nexport const injected = 3"], children: [] }],
          },
        },
      ],
    }),
  ).toMatchObject({ kind: "refused", diagnostic: { code: "KST_EDIT_OPERATION_REFUSED" } });
});

test("raw property and string atoms are escaped and retain their identities", () => {
  const text = 'x";\nexport const injected = 3; // ${escape} `';
  apply("export function App() { return <main />; }", () =>
    rawDeclaration(
      rawValue({
        kind: "ObjectLit",
        atoms: [],
        children: [
          {
            kind: "Prop",
            atoms: [text],
            children: [{ kind: "StrLit", atoms: [text], children: [] }],
          },
        ],
      }),
    ),
  );
});

test.each([
  {
    kind: "Element",
    atoms: ["main><script>bad</script><main"],
    children: [{ kind: "AttrList", atoms: [], children: [] }, MISSING, MISSING],
  },
  {
    kind: "Element",
    atoms: ["main"],
    children: [
      {
        kind: "AttrList",
        atoms: [],
        children: [
          {
            kind: "Attr",
            atoms: ['x" bad={evil}'],
            children: [{ kind: "StrLit", atoms: ["safe"], children: [] }],
          },
        ],
      },
      MISSING,
      MISSING,
    ],
  },
] satisfies NfFragmentNodeV1[])("raw JSX names retain their printer grammar fence: %#", (value) => {
  const project = normalize("export function App() { return <main />; }");
  expect(
    applyNfOperationsV1({
      catalogRecords: EMPTY_CATALOG_RECORDS,
      files: project.files,
      operations: [
        {
          kind: "jsx.insert",
          parent: app,
          placement: { kind: "last" },
          source: { kind: "nf", nodes: [value] },
        },
      ],
    }).kind,
  ).toBe("refused");
});

test("normalized inline server transport type atoms can be copied as raw NF", () => {
  const original = normalize(
    'export async function echo() { return (async (value: { a: number }): Promise<{ a: number }> => { "use server"; return value; })({ a: 1 }); }',
  );
  const declaration = original.files[0]!.nf.children[0]!;
  apply("export function App() { return <main />; }", () => rawDeclaration(declaration));
});

test("a tagged template without substitutions retains its TemplateLit child", () => {
  const original = normalize(
    'export function raw() { "use server"; return String.raw`plain text`; }',
  );
  apply("export function App() { return <main />; }", () =>
    rawDeclaration(original.files[0]!.nf.children[0]!),
  );
});

test.each(["new", "class", "return", "await", "import"])(
  "raw reference keyword %s cannot change a replaced expression's grammar",
  (name) => {
    const project = normalize("export const value = 1;");
    const value = project.files[0]!.nf.children[0]!.children[2]!;
    expect(
      applyNfOperationsV1({
        catalogRecords: EMPTY_CATALOG_RECORDS,
        files: project.files,
        operations: [
          {
            kind: "expression.replace",
            target: { kind: "node", path, id: value.id },
            source: { kind: "nf", nodes: [{ kind: "Ident", atoms: [name], children: [] }] },
          },
        ],
      }),
    ).toMatchObject({
      kind: "refused",
      diagnostic: {
        code: "KST_EDIT_OPERATION_REFUSED",
        repair: { id: "fix-nf-operation", params: { reason: "unsupported-construct", path } },
      },
    });
  },
);

test.each(["type", "async", "of"])(
  "raw contextual reference %s retains its source identity outside a generator",
  (name) => {
    // The module declares the name, so the replaced read is bound (#1243).
    apply(`export function read() { return 1; }\nconst ${name} = "v";`, (project) => ({
      kind: "expression.replace",
      target: {
        kind: "node",
        path,
        id: project.files[0]!.nf.children[0]!.children[2]!.children[0]!.children[0]!.id,
      },
      source: { kind: "nf", nodes: [{ kind: "Ident", atoms: [name], children: [] }] },
    }));
  },
);

test.each(["new", "class", "return", "await", "yield", "import"])(
  "raw Member keyword property %s remains a property name",
  (name) => {
    apply("export function read() { return Math.PI; }", (project) => ({
      kind: "expression.replace",
      target: {
        kind: "node",
        path,
        id: project.files[0]!.nf.children[0]!.children[2]!.children[0]!.children[0]!.id,
      },
      source: {
        kind: "nf",
        nodes: [
          {
            kind: "Member",
            atoms: [name],
            children: [{ kind: "Ident", atoms: ["Math"], children: [] }],
          },
        ],
      },
    }));
  },
);

test.each([
  ["async function read", "await"],
  ["function* read", "yield"],
  ["async function* read", "await"],
  ["async function* read", "yield"],
] as const)("raw %s body cannot reinterpret Ident(%s) as a keyword expression", (header, name) => {
  const project = normalize(`export ${header}() { return 1; }`);
  const value = project.files[0]!.nf.children[0]!.children[2]!.children[0]!.children[0]!;
  expect(
    applyNfOperationsV1({
      catalogRecords: EMPTY_CATALOG_RECORDS,
      files: project.files,
      operations: [
        {
          kind: "expression.replace",
          target: { kind: "node", path, id: value.id },
          source: { kind: "nf", nodes: [{ kind: "Ident", atoms: [name], children: [] }] },
        },
      ],
    }),
  ).toMatchObject({ kind: "refused", diagnostic: { code: "KST_EDIT_OPERATION_REFUSED" } });
});

test("a named raw server callable uses its printed async grammar", () => {
  const project = normalize("export function App() { return <main />; }");
  const node: NfFragmentNodeV1 = {
    kind: "InlineServerCallableDecl",
    atoms: ["rawServer"],
    children: [
      { kind: "ParamList", atoms: [], children: [] },
      { kind: "Missing", atoms: [], children: [] },
      {
        kind: "Block",
        atoms: [],
        children: [
          {
            kind: "Return",
            atoms: [],
            children: [{ kind: "Ident", atoms: ["await"], children: [] }],
          },
        ],
      },
      MISSING,
    ],
  };
  expect(
    applyNfOperationsV1({
      catalogRecords: EMPTY_CATALOG_RECORDS,
      files: project.files,
      operations: [rawDeclaration(node)],
    }),
  ).toMatchObject({ kind: "refused", diagnostic: { code: "KST_EDIT_OPERATION_REFUSED" } });
});

test("normalized async server declarations remain valid raw operands", () => {
  const original = normalize(
    'export async function read() { "use server"; await Promise.resolve(1); return 1; }',
  );
  apply("export function App() { return <main />; }", () =>
    rawDeclaration(original.files[0]!.nf.children[0]!),
  );
});

test("ordinary raw identifiers need no additional parser calls", () => {
  const project = normalize('export function read() { return 1; }\nconst async = "a";');
  const value = project.files[0]!.nf.children[0]!.children[2]!.children[0]!.children[0]!;
  vi.mocked(ts.createSourceFile).mockClear();
  const outcome = applyNfOperationsV1({
    catalogRecords: EMPTY_CATALOG_RECORDS,
    files: project.files,
    operations: [
      {
        kind: "expression.replace",
        target: { kind: "node", path, id: value.id },
        source: {
          kind: "nf",
          nodes: [
            {
              kind: "ArrayLit",
              atoms: [],
              children: [
                { kind: "Ident", atoms: ["async"], children: [] },
                { kind: "Ident", atoms: ["async"], children: [] },
              ],
            },
          ],
        },
      },
    ],
  });
  expect(outcome.kind, JSON.stringify(outcome)).toBe("applied");
  expect(vi.mocked(ts.createSourceFile).mock.calls.map((call) => call[1])).toEqual([]);
});

test.each([
  "await",
  "yield",
  "let",
  "static",
  "implements",
  "interface",
  "package",
  "private",
  "protected",
  "public",
])("strict module reference %s refuses in authored source and raw NF", (name) => {
  expect(() => normalize(`export function read() { return ${name}; }`)).toThrow(
    /strict external module/,
  );
  const project = normalize("export function read() { return 1; }");
  const value = project.files[0]!.nf.children[0]!.children[2]!.children[0]!.children[0]!;
  expect(
    applyNfOperationsV1({
      catalogRecords: EMPTY_CATALOG_RECORDS,
      files: project.files,
      operations: [
        {
          kind: "expression.replace",
          target: { kind: "node", path, id: value.id },
          source: { kind: "nf", nodes: [{ kind: "Ident", atoms: [name], children: [] }] },
        },
      ],
    }),
  ).toMatchObject({ kind: "refused", diagnostic: { code: "KST_EDIT_OPERATION_REFUSED" } });
});

test.each([
  "export async function read() { return [1, 2]; }",
  'export async function read() { "use server"; return [1, 2]; }',
  "export function* read() { return [1, 2]; }",
])("source suspension operands use the destination callable flavor: %s", (source) => {
  apply(source, (project) => ({
    kind: "expression.replace",
    target: {
      kind: "node",
      path,
      id: project.files[0]!.nf.children[0]!.children[2]!.children[0]!.children[0]!.children[1]!.id,
    },
    source: source.includes("function*") ? "yield 2" : "await 2",
  }));
});

test.each([false, true])(
  "a placed string expression cannot become a function directive (raw: %s)",
  (raw) => {
    const project = normalize("export function read() { Math.random(); return 1; }");
    const call = project.files[0]!.nf.children[0]!.children[2]!.children[0]!.children[0]!;
    for (const text of ["use server", "use client", "use memo", "ordinary string"]) {
      expect(
        applyNfOperationsV1({
          catalogRecords: EMPTY_CATALOG_RECORDS,
          files: project.files,
          operations: [
            {
              kind: "expression.replace",
              target: { kind: "node", path, id: call.id },
              source: raw
                ? { kind: "nf", nodes: [{ kind: "StrLit", atoms: [text], children: [] }] }
                : JSON.stringify(text),
            },
          ],
        }),
      ).toMatchObject({ kind: "refused", diagnostic: { code: "KST_EDIT_OPERATION_REFUSED" } });
    }
  },
);

// In a function without the flavor, `await` and `yield` are no keywords: `await <b />` would
// print and not parse, and `await (x)` would read as a call.
test.each([
  ["export function read() { return await 2; }", "outside an async function"],
  ['export function read() { "use server"; return await 2; }', "outside an async function"],
  ["export async function read() { return () => await 2; }", "outside an async function"],
  ["export function read() { for await (const x of []) {} }", "outside an async function"],
  ["export function read() { return yield 2; }", "outside a generator function"],
  ["export async function read() { return yield 2; }", "outside a generator function"],
  ["export function* read() { return () => yield 2; }", "outside a generator function"],
] as const)("source %s refuses: %s", (source, message) => {
  expect(() => normalize(source)).toThrow(
    expect.objectContaining({
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      message: expect.stringContaining(message),
    }),
  );
});

test.each([
  "export async function read() { return [await 2, () => 1]; }",
  "export const read = async () => { for await (const x of []) {} };",
  "export function* read() { yield 2; }",
  "export async function* read() { yield await 2; }",
  "export class Store {\n  async load() {\n    return await 2;\n  }\n}",
])("source admits a suspension in its function flavor: %s", (source) => {
  expect(() => normalize(source)).not.toThrow();
});

test.each([
  ["export function read() { return 1; }", "Await"],
  ['export function read() { "use server"; return 1; }', "Await"],
  ["export async function read() { return 1; }", "Yield"],
] as const)("an operand placed in %s outside its function flavor refuses: %s", (source, kind) => {
  const project = normalize(source);
  const value = project.files[0]!.nf.children[0]!.children[2]!.children[0]!.children[0]!;
  const keyword = kind === "Await" ? "await" : "yield";
  for (const operand of [
    `${keyword} 2`,
    {
      kind: "nf",
      nodes: [{ kind, atoms: [], children: [{ kind: "NumLit", atoms: ["2"], children: [] }] }],
    },
  ] satisfies (string | { kind: "nf"; nodes: NfFragmentNodeV1[] })[]) {
    expect(
      applyNfOperationsV1({
        catalogRecords: EMPTY_CATALOG_RECORDS,
        files: project.files,
        operations: [
          {
            kind: "expression.replace",
            target: { kind: "node", path, id: value.id },
            source: operand,
          },
        ],
      }),
      JSON.stringify(operand),
    ).toMatchObject({ kind: "refused", diagnostic: { code: "KST_UNSUPPORTED_SOURCE_FORM" } });
  }
});

test("moving JSX that awaits out of its async function refuses", () => {
  const project = normalize(
    "export const load = async () => (\n  <div>\n    <b>{await Promise.resolve(1)}</b>\n  </div>\n);\n" +
      "export function App() {\n  return <main />;\n}\n",
  );
  expect(
    applyNfOperationsV1({
      catalogRecords: EMPTY_CATALOG_RECORDS,
      files: project.files,
      operations: [
        {
          kind: "jsx.move",
          target: element(project, "b"),
          parent: element(project, "main"),
          placement: { kind: "last" },
        },
      ],
    }),
  ).toMatchObject({ kind: "refused", diagnostic: { code: "KST_UNSUPPORTED_SOURCE_FORM" } });
});

test.each([
  ["Await", "await"],
  ["Yield", "yield"],
] as const)(
  "a module top-level %s refuses in source, source and raw NF operands",
  (kind, keyword) => {
    expect(() => normalize(`export const later = ${keyword} 2;`)).toThrow(
      expect.objectContaining({
        code: "KST_UNSUPPORTED_SOURCE_FORM",
        message: expect.stringContaining(`top-level ${keyword}`),
      }),
    );
    const project = normalize("export const later = 1;");
    const value = project.files[0]!.nf.children[0]!.children[2]!;
    for (const source of [
      `${keyword} 2`,
      {
        kind: "nf",
        nodes: [{ kind, atoms: [], children: [{ kind: "NumLit", atoms: ["2"], children: [] }] }],
      },
    ] satisfies (string | { kind: "nf"; nodes: NfFragmentNodeV1[] })[]) {
      expect(
        applyNfOperationsV1({
          catalogRecords: EMPTY_CATALOG_RECORDS,
          files: project.files,
          operations: [
            { kind: "expression.replace", target: { kind: "node", path, id: value.id }, source },
          ],
        }),
      ).toMatchObject({ kind: "refused", diagnostic: { code: "KST_UNSUPPORTED_SOURCE_FORM" } });
    }
  },
);

test.each(["if", "yield", "await", "let"])("raw type alias name %s is a binding name", (name) => {
  const project = normalize("export function App() { return <main />; }");
  expect(
    applyNfOperationsV1({
      catalogRecords: EMPTY_CATALOG_RECORDS,
      files: project.files,
      operations: [rawDeclaration({ ...typeAlias(keyword("number")), atoms: [name] })],
    }),
  ).toMatchObject({ kind: "refused", diagnostic: { code: "KST_EDIT_OPERATION_REFUSED" } });
});

test.each(["Comp.a-b", "this.X"])("raw element tag %s cannot change its tag grammar", (tag) => {
  const project = normalize("export function App() { return <main />; }\nconst Comp = {};");
  expect(
    applyNfOperationsV1({
      catalogRecords: EMPTY_CATALOG_RECORDS,
      files: project.files,
      operations: [
        {
          kind: "jsx.insert",
          parent: app,
          placement: { kind: "last" },
          source: {
            kind: "nf",
            nodes: [
              {
                kind: "Element",
                atoms: [tag],
                children: [{ kind: "AttrList", atoms: [], children: [] }, MISSING, MISSING],
              },
            ],
          },
        },
      ],
    }),
  ).toMatchObject({ kind: "refused", diagnostic: { code: "KST_EDIT_OPERATION_REFUSED" } });
});

test.each([false, true])(
  "a top-level string replacement cannot create a module directive (raw: %s)",
  (raw) => {
    const project = normalize("Math.random(); export const value = 1;");
    const value = project.files[0]!.nf.children[0]!.children[0]!;
    expect(
      applyNfOperationsV1({
        catalogRecords: EMPTY_CATALOG_RECORDS,
        files: project.files,
        operations: [
          {
            kind: "expression.replace",
            target: { kind: "node", path, id: value.id },
            source: raw
              ? { kind: "nf", nodes: [{ kind: "StrLit", atoms: ["use server"], children: [] }] }
              : '"use server"',
          },
        ],
      }),
    ).toMatchObject({ kind: "refused", diagnostic: { code: "KST_EDIT_OPERATION_REFUSED" } });
  },
);

test("a raw interface heritage root must be a binding identifier", () => {
  const project = normalize("export function App() { return <main />; }");
  const node = rawInterface(keyword("number"));
  expect(
    applyNfOperationsV1({
      catalogRecords: EMPTY_CATALOG_RECORDS,
      files: project.files,
      operations: [
        rawDeclaration({
          ...node,
          children: [
            node.children[0]!,
            raw("InterfaceHeritageList", [], [raw("TypeRef", ["if"])]),
            MISSING,
          ],
        }),
      ],
    }),
  ).toMatchObject({ kind: "refused", diagnostic: { code: "KST_EDIT_OPERATION_REFUSED" } });
});

test("a raw try statement requires catch or finally", () => {
  const project = normalize("export function App() { return <main />; }");
  expect(
    applyNfOperationsV1({
      catalogRecords: EMPTY_CATALOG_RECORDS,
      files: project.files,
      operations: [
        rawDeclaration({
          kind: "FuncDecl",
          atoms: ["raw"],
          children: [
            { kind: "ParamList", atoms: [], children: [] },
            { kind: "Missing", atoms: [], children: [] },
            {
              kind: "Block",
              atoms: [],
              children: [
                {
                  kind: "Try",
                  atoms: [],
                  children: [
                    { kind: "Block", atoms: [], children: [] },
                    ...Array.from({ length: 4 }, (): NfFragmentNodeV1 => MISSING),
                  ],
                },
              ],
            },
            MISSING,
          ],
        }),
      ],
    }),
  ).toMatchObject({ kind: "refused", diagnostic: { code: "KST_EDIT_OPERATION_REFUSED" } });
});

test.each(["a\\nb", "\r\n", "\\u", "${value}", "`"])(
  "raw tagged-template text %j cannot change its raw strings",
  (text) => {
    const project = normalize("export function App() { return <main />; }");
    expect(
      applyNfOperationsV1({
        catalogRecords: EMPTY_CATALOG_RECORDS,
        files: project.files,
        operations: [
          rawDeclaration({
            kind: "FuncDecl",
            atoms: ["raw", "server"],
            children: [
              { kind: "ParamList", atoms: [], children: [] },
              { kind: "Missing", atoms: [], children: [] },
              {
                kind: "Block",
                atoms: [],
                children: [
                  {
                    kind: "Return",
                    atoms: [],
                    children: [
                      {
                        kind: "TaggedTemplate",
                        atoms: [],
                        children: [
                          {
                            kind: "Member",
                            atoms: ["raw"],
                            children: [{ kind: "Ident", atoms: ["String"], children: [] }],
                          },
                          MISSING,
                          { kind: "TemplateLit", atoms: [text], children: [] },
                        ],
                      },
                    ],
                  },
                ],
              },
              MISSING,
            ],
          }),
        ],
      }),
    ).toMatchObject({ kind: "refused", diagnostic: { code: "KST_EDIT_OPERATION_REFUSED" } });
  },
);

test("a raw tagged template needs the compiled server vehicle", () => {
  const original = normalize(
    'export function tagged() { "use server"; return String.raw`plain`; }',
  );
  const project = normalize("export function App() { return <main />; }");
  const declaration = original.files[0]!.nf.children[0]!;
  expect(
    applyNfOperationsV1({
      catalogRecords: EMPTY_CATALOG_RECORDS,
      files: project.files,
      operations: [rawDeclaration({ ...declaration, atoms: ["tagged"] })],
    }),
  ).toMatchObject({ kind: "refused", diagnostic: { code: "KST_UNSUPPORTED_SOURCE_FORM" } });
});

test("a raw synchronous arrow carrying await refuses in an async function", () => {
  const project = normalize("export async function read() { return 1; }");
  const value = project.files[0]!.nf.children[0]!.children[2]!.children[0]!.children[0]!;
  expect(
    applyNfOperationsV1({
      catalogRecords: EMPTY_CATALOG_RECORDS,
      files: project.files,
      operations: [
        {
          kind: "expression.replace",
          target: { kind: "node", path, id: value.id },
          source: {
            kind: "nf",
            nodes: [
              {
                kind: "Arrow",
                atoms: [],
                children: [
                  { kind: "ParamList", atoms: [], children: [] },
                  MISSING,
                  {
                    kind: "Await",
                    atoms: [],
                    children: [{ kind: "NumLit", atoms: ["2"], children: [] }],
                  },
                  MISSING,
                ],
              },
            ],
          },
        },
      ],
    }),
  ).toMatchObject({ kind: "refused", diagnostic: { code: "KST_UNSUPPORTED_SOURCE_FORM" } });
});

test.each([
  "export function* read() { return () => yield; }",
  "export function read(x = yield) { return x; }",
  "export async function read() { return (x = await) => x; }",
])("strict module references refuse in nested/default positions: %s", (source) => {
  expect(() => normalize(source)).toThrow();
});

test.each([
  ["async function", "await", "Await"],
  ["function*", "yield", "Yield"],
] as const)("a %s parameter default keeps %s for the type checker", (header, keyword, kind) => {
  for (const source of [
    `${keyword} 2`,
    {
      kind: "nf",
      nodes: [{ kind, atoms: [], children: [{ kind: "NumLit", atoms: ["2"], children: [] }] }],
    },
  ] satisfies (string | { kind: "nf"; nodes: NfFragmentNodeV1[] })[]) {
    const project = normalize(`export ${header} read(x = 1) { return x; }`);
    const value = project.files[0]!.nf.children[0]!.children[0]!.children[0]!.children[1]!;
    expect(
      applyNfOperationsV1({
        catalogRecords: EMPTY_CATALOG_RECORDS,
        files: project.files,
        operations: [
          { kind: "expression.replace", target: { kind: "node", path, id: value.id }, source },
        ],
      }),
    ).toMatchObject({ kind: "applied" });
  }
});

test("non-directive statements between strings prevent a directive prologue", () => {
  apply("export function read() { Math.random(); Math.random(); return 1; }", (project) => ({
    kind: "expression.replace",
    target: {
      kind: "node",
      path,
      id: project.files[0]!.nf.children[0]!.children[2]!.children[1]!.children[0]!.id,
      occurrence: [0, 2, 1, 0],
    },
    source: '"ordinary string"',
  }));
});

function replaceLaterStatement(scope: "module" | "callable", text: string, raw: boolean) {
  const project = normalize(
    scope === "module"
      ? "export const keep = 1; Math.random(); Math.random();"
      : "export function read() { Math.random(); Math.random(); return 1; }",
  );
  const occurrence = scope === "module" ? [2, 0] : [0, 2, 1, 0];
  let target = project.files[0]!.nf;
  for (const index of occurrence) target = target.children[index]!;
  return applyNfOperationsV1({
    catalogRecords: EMPTY_CATALOG_RECORDS,
    files: project.files,
    operations: [
      {
        kind: "expression.replace",
        target: { kind: "node", path, id: target.id, occurrence },
        source: raw
          ? { kind: "nf", nodes: [{ kind: "StrLit", atoms: [text], children: [] }] }
          : JSON.stringify(text),
      },
      {
        kind: "declaration.create",
        owner: { kind: "module", path },
        placement: { kind: "start" },
        source: "const next = 2;",
      },
    ],
  });
}

test.each([false, true])(
  "later marker strings refuse at their inserting operation (raw: %s)",
  (raw) => {
    for (const [scope, text, code] of [
      ["module", "use server", "KST_SERVER_FUNCTION_INVALID"],
      ["module", "use client", "KST_UNSUPPORTED_SOURCE_FORM"],
      ["module", "use strict", "KST_UNSUPPORTED_SOURCE_FORM"],
      ["callable", "use server", "KST_SERVER_FUNCTION_INVALID"],
    ] as const) {
      expect(replaceLaterStatement(scope, text, raw)).toMatchObject({
        kind: "refused",
        index: 0,
        diagnostic: { code },
      });
    }
  },
);

test.each([false, true])(
  "later callable strings other than the server marker stay ordinary statements (raw: %s)",
  (raw) => {
    for (const text of ["use client", "use strict", "use esm", "hello"]) {
      const outcome = replaceLaterStatement("callable", text, raw);
      if (outcome.kind !== "applied") throw new Error(JSON.stringify(outcome));
      const changed = outcome.changed[0]!;
      expect(changed.text).toContain(`Math.random();\n  ${JSON.stringify(text)};`);
      expect(changed.file.nf).toEqual(normalize(changed.text).files[0]!.nf);
    }
  },
);

test("a complete callable operand keeps a later non-server string statement", () => {
  for (const text of ["use client", "use strict", "use esm"]) {
    apply("export function read() { return 1; }", () => ({
      kind: "declaration.replace",
      target: { kind: "declaration", scope: "module", path, name: "read" },
      source: `export function read() { Math.random(); ${JSON.stringify(text)}; return 2; }`,
    }));
  }
});

test.each([{ kind: "end" }, { kind: "after" }, { kind: "before", target: null }])(
  "declaration.create refuses placement %j as a request-shape error",
  (placement) => {
    const project = normalize("export const keep = 1;");
    expect(
      applyNfOperationsV1({
        catalogRecords: EMPTY_CATALOG_RECORDS,
        files: project.files,
        operations: [
          {
            kind: "declaration.create",
            owner: { kind: "module", path },
            placement: placement as never,
            source: "const next = 2;",
          },
        ],
      }),
    ).toMatchObject({
      kind: "refused",
      index: 0,
      diagnostic: {
        code: "KST_SOURCE_REQUEST_INVALID",
        repair: {
          id: "fix-source-request",
          params: { reason: "request-shape", field: "placement", index: 0 },
        },
      },
    });
  },
);

test.each(["ArrayPattern", "ObjectPattern"] as const)(
  "raw %s bindings must be unique within the complete pattern",
  (kind) => {
    const ident: NfFragmentNodeV1 = { kind: "Ident", atoms: ["duplicate"], children: [] };
    const missing: NfFragmentNodeV1 = { kind: "Missing", atoms: [], children: [] };
    const binding: NfFragmentNodeV1 = {
      kind,
      atoms: [],
      children:
        kind === "ArrayPattern"
          ? [ident, ident]
          : [
              { kind: "PatternProp", atoms: ["p"], children: [ident, missing] },
              { kind: "PatternProp", atoms: ["q"], children: [ident, missing] },
            ],
    };
    const project = normalize("export function App() { return <main />; }");
    expect(
      applyNfOperationsV1({
        catalogRecords: EMPTY_CATALOG_RECORDS,
        files: project.files,
        operations: [
          rawDeclaration({
            kind: "VarDecl",
            atoms: ["const"],
            children: [binding, missing, { kind: "ArrayLit", atoms: [], children: [] }],
          }),
        ],
      }),
    ).toMatchObject({
      kind: "refused",
      index: 0,
      diagnostic: {
        code: "KST_EDIT_OPERATION_REFUSED",
        message: expect.stringContaining("duplicate binding"),
      },
    });
  },
);

test.each(["use strict", "x"])(
  "complete callable operands preserve leading %j statements",
  (text) => {
    for (const raw of [false, true]) {
      const source = `export function read() { ${JSON.stringify(text)}; return 2; }`;
      const fragment = normalize(source).files[0]!.nf.children[0]!;
      apply("export function read() { return 1; }", () => ({
        kind: "declaration.replace",
        target: { kind: "declaration", scope: "module", path, name: "read" },
        source: raw ? { kind: "nf", nodes: [fragment] } : source,
      }));
    }
  },
);

test('a raw complete callable cannot lead with "use strict" after non-simple parameters', () => {
  // The fragment is normalized with simple parameters, then given a default.
  const fragment = normalize('export function read(a: number) { ("use strict"); return a; }')
    .files[0]!.nf.children[0]!;
  const params = fragment.children[0]!;
  const param = params.children[0]!;
  const one: NfFragmentNodeV1 = { kind: "NumLit", atoms: ["1"], children: [] };
  const defaulted = {
    ...fragment,
    children: [
      { ...params, children: [{ ...param, children: [param.children[0]!, one] }] },
      ...fragment.children.slice(1),
    ],
  } as unknown as NfFragmentNodeV1;
  const project = normalize("export function read(a = 0) { return a; }");
  expect(
    applyNfOperationsV1({
      catalogRecords: EMPTY_CATALOG_RECORDS,
      files: project.files,
      operations: [
        {
          kind: "declaration.replace",
          target: { kind: "declaration", scope: "module", path, name: "read" },
          source: { kind: "nf", nodes: [defaulted] },
        },
      ],
    }),
  ).toMatchObject({
    kind: "refused",
    diagnostic: {
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      message: expect.stringContaining('"use strict" cannot'),
    },
  });
});

test("reserved source references carry reference diagnostics and expression repair", () => {
  expect(() => normalize("export function read() { return interface; }")).toThrow(
    expect.objectContaining({
      code: "KST_RESERVED_WORD_REFERENCE",
      detail: expect.stringContaining("reference name"),
      repair: expect.objectContaining({
        id: "fix-parse-error",
        params: expect.objectContaining({ name: "interface" }),
      }),
    }),
  );
});

test("a later nested insertion reports its own operation instead of its container's creation", () => {
  const project = normalize("export function App() { return <main />; }");
  expect(
    applyNfOperationsV1({
      catalogRecords: EMPTY_CATALOG_RECORDS,
      files: project.files,
      operations: [
        {
          kind: "jsx.insert",
          parent: app,
          placement: { kind: "last" },
          source: "<section />",
          as: "container",
        },
        {
          kind: "jsx.insert",
          parent: { kind: "alias", name: "container" },
          placement: { kind: "last" },
          source: {
            kind: "nf",
            nodes: [
              {
                kind: "Element",
                atoms: ["b"],
                children: [
                  {
                    kind: "AttrList",
                    atoms: [],
                    children: [
                      {
                        kind: "Attr",
                        atoms: ["onClick"],
                        children: [{ kind: "StrLit", atoms: ["go"], children: [] }],
                      },
                    ],
                  },
                  MISSING,
                  MISSING,
                ],
              },
            ],
          },
        },
      ],
    }),
  ).toMatchObject({
    kind: "refused",
    index: 1,
    diagnostic: { code: "KST_INVALID_JSX_ATTRIBUTE_OR_CHILD" },
  });
});

test.each([
  "const okay = (implements: string) => implements;",
  "const okay: (x: string) => string = (implements: string) => implements;",
  "export function App() { const okay = (implements: string) => implements; return <main />; }",
])("arrow binding admission precedes reads of that binding in its body: %s", (source) => {
  expect(() => normalize(source)).toThrow(
    expect.objectContaining({
      code: "KST_RESERVED_BINDING_NAME",
      detail: 'binding name "implements" is invalid in the canonical strict external module',
      repair: expect.objectContaining({
        id: "rename-declaration",
        params: expect.objectContaining({ name: "implements" }),
      }),
    }),
  );
});

test.each([
  {
    params: "",
    rowParams: "rowId: string",
    invocation: '"one"',
    read: { kind: "Ident", atoms: ["rowId"] },
  },
  {
    params: "{ id: rowId }: { id: string }",
    rowParams: "",
    invocation: "",
    read: { kind: "PropRead", atoms: ["id"] },
  },
])(
  "an action in a RecordList row binds root props without reparsing ($params)",
  ({ params, rowParams, invocation, read }) => {
    const templatePath = "app/action.tsx";
    const source = `export function RecordList(${params}) {
    const refresh: () => void = () => undefined;
    const rowActions = (${rowParams}) => <section />;
    return <main>{rowActions(${invocation})}</main>;
  }`;
    const project = normalizeProjectModulesSync(
      [
        { path, source },
        {
          path: templatePath,
          source: `
    import { hole } from "karst/templates";
    export function Action() {
      const rowId: string = hole<string>("rowId", { kind: "scope-binding" });
      const refresh: () => void = hole<() => void>("refresh", { kind: "scope-binding" });
      return <button onClick={() => refresh()}>{rowId}</button>;
    }`,
        },
      ],
      { catalogRecords: EMPTY_CATALOG_RECORDS, admitsVehicleSpecifier: () => true },
    );
    const prepared = prepareTemplate(
      project.files.find((file) => file.path === templatePath)!,
      "Action",
    );
    if (!prepared.ok) throw new Error(JSON.stringify(prepared));
    const placement = {
      kind: "jsx",
      path,
      parent: element(project, "section"),
      placement: { kind: "last" },
    } as const;
    vi.mocked(ts.createSourceFile).mockClear();
    const fill = fillTemplate(
      prepared.table,
      {
        rowId: { kind: "scope-binding", name: "rowId" },
        refresh: { kind: "scope-binding", name: "refresh" },
      },
      {
        program: null,
        instanceKey: "rowaction",
        site: templatePlacementSiteV1(project.files, placement),
        installedChecker: () => ({ ok: true }),
      },
    );
    expect(fill.kind, JSON.stringify(fill)).toBe("filled");
    if (fill.kind !== "filled") return;
    expect(fill.covered).toBe(true);
    expect(fill.props.map(({ name, value }) => [name, value.kind, value.atoms])).toEqual([
      ["refresh", "Ident", ["refresh"]],
      ["rowId", read.kind, read.atoms],
    ]);
    const outcome = applyNfOperationsV1({
      catalogRecords: EMPTY_CATALOG_RECORDS,
      files: project.files,
      operations: placeFilledTemplate(fill, placement),
    });
    expect(outcome.kind, JSON.stringify(outcome)).toBe("applied");
    expect(ts.createSourceFile).not.toHaveBeenCalled();
    if (outcome.kind !== "applied") return;
    expect(outcome.verification).toBe("trusted");
    const changed = outcome.changed[0]!;
    expect(changed.text).toContain("<Action refresh={refresh} rowId={rowId} />");
    const again = normalizeProjectModulesSync(
      [
        { path, source: changed.text },
        {
          path: templatePath,
          source: `
    import { hole } from "karst/templates";
    export function Action() {
      const rowId: string = hole<string>("rowId", { kind: "scope-binding" });
      const refresh: () => void = hole<() => void>("refresh", { kind: "scope-binding" });
      return <button onClick={() => refresh()}>{rowId}</button>;
    }`,
        },
      ],
      { catalogRecords: EMPTY_CATALOG_RECORDS, admitsVehicleSpecifier: () => true },
    );
    expect(changed.file.nf).toEqual(again.files.find((file) => file.path === path)!.nf);
  },
);

test("a covered fill whose import ensure reuses a type binding upgrades it as cold normalization does", () => {
  const templatePath = "app/counter.tsx";
  const template = {
    path: templatePath,
    source:
      'import { hole } from "karst/templates";\nimport { createSignal } from "solid-js";\n' +
      "export function Counter() {\n" +
      '  const label: string = hole<string>("label");\n' +
      "  const [n] = createSignal(0);\n" +
      "  return <button>{label}{n()}</button>;\n}\n",
  };
  const main =
    'import { createSignal } from "solid-js";\nexport type S = typeof createSignal;\n' +
    "export function App() { return <main><section /></main>; }\n";
  const options = { catalogRecords: EMPTY_CATALOG_RECORDS, admitsVehicleSpecifier: () => true };
  const project = normalizeProjectModulesSync([{ path, source: main }, template], options);
  expect(project.files.find((file) => file.path === path)!.imports).toEqual([]);
  const prepared = prepareTemplate(
    project.files.find((file) => file.path === templatePath)!,
    "Counter",
  );
  if (!prepared.ok) throw new Error(JSON.stringify(prepared));
  const placement = {
    kind: "jsx",
    path,
    parent: element(project, "section"),
    placement: { kind: "last" },
  } as const;
  const fill = fillTemplate(
    prepared.table,
    { label: { kind: "literal", value: "go" } },
    {
      program: null,
      instanceKey: "counter",
      site: templatePlacementSiteV1(project.files, placement),
      installedChecker: () => ({ ok: true }),
    },
  );
  expect(fill.kind, JSON.stringify(fill)).toBe("filled");
  if (fill.kind !== "filled") return;
  expect(fill.covered).toBe(true);
  const outcome = applyNfOperationsV1({
    catalogRecords: EMPTY_CATALOG_RECORDS,
    files: project.files,
    operations: placeFilledTemplate(fill, placement),
  });
  expect(outcome.kind, JSON.stringify(outcome)).toBe("applied");
  if (outcome.kind !== "applied") return;
  expect(outcome.verification).toBe("trusted");
  const changed = outcome.changed.find((file) => file.path === path)!;
  expect(changed.text).toContain('import { createSignal } from "solid-js";');
  const again = normalizeProjectModulesSync([{ path, source: changed.text }, template], options);
  const cold = again.files.find((file) => file.path === path)!;
  expect(cold.imports.map((row) => row.local)).toEqual(["createSignal"]);
  expect(changed.file.nf).toEqual(cold.nf);
});

test("a direct Module declaration operand lifts its catalog marker", () => {
  const changed = apply("export const existing = 1;", () => ({
    kind: "declaration.create",
    owner: { kind: "module", path },
    placement: { kind: "start" },
    source: "/** @template-instance-member i:operand c:child 0 */\nexport const member = 2;",
  }));
  const member = changed.file.nf.children.find((node) => instanceMetadataV1(node) !== undefined)!;
  expect(instanceMetadataV1(member)?.kind).toBe("InstanceMember");
  expect(changed.text).toContain("@template-instance-member i:operand c:child 0");
});
