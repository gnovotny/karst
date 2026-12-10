/**
 * Control-flow NF conformance. Golden fixtures: `packages/nf-transform/test/fixtures/cc3/`.
 * Round trip: `parse(print(g)) ≅ g`.
 * View-slot narrowing: only a view-typed slot admits a JSX prop value.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import {
  PLATFORM_CONTROLS,
  decode,
  deepEqualNode,
  encode,
  validateNode,
  type NormNode,
} from "@karst/nf-core";
import { Element } from "@karst/nf-core/nodes";
import { componentParts } from "./support/node-parts";

import {
  normalizeProjectModules,
  normalizeSource,
  withSolidCreateSignalImport,
} from "./solid-source";
import { admitWireProject } from "../src/wire-admission";
import { printModule } from "../src/print";
import { NormalizeError } from "../src/proto";
import { SINGLE_SOURCE_PRINT_SPECIFIERS } from "../src/normalize";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

const HERE = dirname(fileURLToPath(import.meta.url));
const cc3 = (...segs: string[]) => join(HERE, "fixtures", "cc3", ...segs);
const readFixture = (...segs: string[]) => readFileSync(cc3(...segs), "utf8");

async function expectFixpoint(source: string): Promise<NormNode> {
  const g = await normalizeSource(withSolidCreateSignalImport(source), {
    catalogRecords: EMPTY_CATALOG_RECORDS,
  });
  const printed = printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
  const reparsed = await normalizeSource(printed, { catalogRecords: EMPTY_CATALOG_RECORDS });
  expect(deepEqualNode(g, reparsed)).toBe(true);
  expect(printModule(reparsed, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toBe(printed);
  return g;
}

const attrOf = (element: NormNode, name: string): NormNode | undefined =>
  (Element.is(element) ? Element.attrs(element) : []).find(
    (c) => c.kind === "Attr" && c.atoms[0] === name,
  );

/** An Element's content children; empty for any other node. */
const contentOf = (node: NormNode): readonly NormNode[] =>
  Element.is(node) ? Element.content(node) : [];

describe("platform contracts + view-valued prop slots", () => {
  const SHOW_FALLBACK_SRC = [
    "function beginEdit() {}",
    "const root = (",
    "  <Show fallback={<Text onTap={beginEdit}>alt</Text>}>",
    '    <Stack id="s">on</Stack>',
    "  </Show>",
    ");",
    "",
  ].join("\n");

  const FOR_FALLBACK_SRC = [
    "const items = createMemo(() => []);",
    "const root = (",
    "  <For each={items()} fallback={<Text>none</Text>}>",
    "    {(item) => <Text>{item}</Text>}",
    "  </For>",
    ");",
    "",
  ].join("\n");

  test("Show.fallback={<…/>} lowers the subtree into the prop slot and round-trips", async () => {
    const g = await expectFixpoint(SHOW_FALLBACK_SRC);
    const root = g.children[1]!;
    expect(root.kind).toBe("VarDecl");
    const show = root.children[2]!;
    expect(show.kind).toBe("Element");
    expect(show.atoms[0]).toBe("Show");
    const fallback = attrOf(show, "fallback");
    expect(fallback).toBeDefined();
    const subtree = fallback!.children[0]!;
    expect(subtree.kind).toBe("Element");
    expect(subtree.atoms[0]).toBe("Text");
    expect(Element.attrs(subtree as NormNode & { kind: "Element" }).map((c) => c.kind)).toEqual([
      "Attr",
    ]);
    expect(contentOf(subtree).map((c) => c.kind)).toEqual(["JsxText"]);
    // The ordinary Show children stay ordinary element children.
    const stack = contentOf(show).find((c) => c.kind === "Element");
    expect(stack?.atoms[0]).toBe("Stack");
    // Print regenerates the view-valued prop spelling.
    expect(printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain("fallback={");
  });

  test("For.fallback={<…/>} lowers the empty-list view into the prop slot and round-trips", async () => {
    const g = await expectFixpoint(FOR_FALLBACK_SRC);
    const root = g.children[g.children.length - 1]!;
    expect(root.kind).toBe("VarDecl");
    const forEl = root.children[2]!;
    expect(forEl.kind).toBe("Element");
    expect(forEl.atoms[0]).toBe("For");
    const fallback = attrOf(forEl, "fallback");
    expect(fallback).toBeDefined();
    expect(fallback!.children[0]!.kind).toBe("Element");
    expect(fallback!.children[0]!.atoms[0]).toBe("Text");
    expect(attrOf(forEl, "each")!.children[0]!.kind).toBe("Call");
    expect(forEl.children.some((child) => child.kind === "Arrow")).toBe(true);
    expect(printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain("fallback={");
    expect(printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
      "each={items()}",
    );
  });

  test.each([
    ["default", "", "(item, index) => <Text>{index()}{item}</Text>"],
    ["keyed true", "keyed={true}", "(item, index) => <Text>{index()}{item}</Text>"],
    ["keyed false", "keyed={false}", "(item, index) => <Text>{index}{item()}</Text>"],
    ["key selector", "keyed={(row) => row}", "(item, index) => <Text>{index()}{item()}</Text>"],
  ] as const)("For.fallback composes with %s item/index children", async (_label, keyed, child) => {
    const g = await expectFixpoint(
      [
        "const items = createMemo(() => []);",
        "const root = (",
        `  <For each={items()} ${keyed} fallback={<Text>none</Text>}>`,
        `    {${child}}`,
        "  </For>",
        ");",
        "",
      ].join("\n"),
    );
    const forEl = g.children[g.children.length - 1]!.children[2]!;
    expect(attrOf(forEl, "fallback")!.children[0]!.kind).toBe("Element");
    expect(forEl.children.some((childNode) => childNode.kind === "Arrow")).toBe(true);
  });

  test("a JSX-valued attribute in module-scope JSX is a component value on any prop", async () => {
    await expectFixpoint(
      "export function Card(props: { title: unknown }) {\n  return <Text>{props.title}</Text>;\n}\n" +
        'const root = <Card id="c" title={<Text>alt</Text>} />;\n',
    );
    await expectFixpoint("const root = <div title={<span>x</span>} />;\n");
    await expectFixpoint(
      "const root = (\n  <Show bogus={<Text>x</Text>}>\n" +
        '    <Stack id="s">on</Stack>\n  </Show>\n);\n',
    );
  });

  describe("admissibility is contract-driven: only a view-typed slot admits a JSX prop value (PLATFORM_CONTROLS is the sole source)", () => {
    test("PLATFORM_CONTROLS declares every current fallback view slot", () => {
      const viewSlots: string[] = [];
      for (const [tag, contract] of PLATFORM_CONTROLS) {
        for (const [slot, spec] of Object.entries(contract.slots)) {
          if (spec.kind === "view") viewSlots.push(`${tag}.${slot}`);
        }
      }
      expect(viewSlots).toEqual([
        "Show.fallback",
        "For.fallback",
        "Switch.fallback",
        "Loading.fallback",
      ]);
    });

    test("Errored declares its error/reset callback fallback separately from ordinary SolidElement slots", () => {
      expect(PLATFORM_CONTROLS.get("Errored")?.slots.fallback?.kind).toBe("errorFallback");
    });
  });

  test("Errored fallback callback preserves error/reset scope and round-trips", async () => {
    const source = [
      'import { Errored } from "solid-js";',
      "export function App(props: {}) {",
      "  return (",
      "    <Errored fallback={(error, reset) => (",
      "      <section><p>{JSON.stringify(error())}</p><button onClick={reset}>Retry</button></section>",
      "    )}>",
      "      <main>ready</main>",
      "    </Errored>",
      "  );",
      "}",
      "",
    ].join("\n");
    const graph = await expectFixpoint(source);
    const arrow = (() => {
      const visit = (node: NormNode): NormNode | undefined =>
        node.kind === "Arrow"
          ? node
          : node.children.map(visit).find((candidate) => candidate !== undefined);
      return visit(graph);
    })();
    expect(arrow?.children[0]?.children.map((parameter) => parameter.atoms[0])).toEqual([
      "error",
      "reset",
    ]);
    expect(printModule(graph, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
      "onClick={reset}",
    );
  });

  test.each([
    [
      "function expression",
      "function (error, reset) { return <button onClick={reset}>{String(error())}</button>; }",
    ],
    ["named local function", "renderError"],
    ["prop callback", "props.renderError"],
  ])(
    "Errored fallback preserves the %s spelling through one canonical graph",
    async (_label, fallback) => {
      const declarations =
        fallback === "renderError"
          ? "  function renderError(error, reset) { return <button onClick={reset}>{String(error())}</button>; }\n"
          : "";
      const graph = await expectFixpoint(
        "export function App(props: { renderError: (error: () => unknown, reset: () => void) => unknown }) {\n" +
          declarations +
          `  return <Errored fallback={${fallback}}><main>ready</main></Errored>;\n` +
          "}\n",
      );
      expect(graph.kind).toBe("Module");
    },
  );

  test("Errored fallback retains ordinary Solid values", async () => {
    await expectFixpoint(
      'export function App(props: {}) { return <Errored fallback="loading"><main>ready</main></Errored>; }\n',
    );
  });

  test("a For parameter shadows a same-named local fallback declaration", async () => {
    const source = [
      'import { Errored, For } from "solid-js";',
      "export function App(props: { fallbacks: Array<(error: () => unknown, reset: () => void) => unknown> }) {",
      '  function renderError(error, reset) { return "outer"; }',
      "  return <For each={props.fallbacks}>{(renderError) => (",
      "    <Errored fallback={renderError}><main>ready</main></Errored>",
      "  )}</For>;",
      "}",
      "",
    ].join("\n");
    const graph = await expectFixpoint(source);
    expect(printModule(graph, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
      "fallback={renderError}",
    );
  });

  test.each([
    ["Show", "when={props.ready}"],
    ["Switch", ""],
    ["Loading", ""],
  ])(
    "%s fallback retains callback structure for installed type admission",
    async (tag, required) => {
      await expectFixpoint(
        `export function App(props: { ready: boolean }) { return <${tag} ${required} fallback={(error, reset) => <div />}>x</${tag}>; }\n`,
      );
    },
  );

  test("For.fallback retains callback structure for installed type admission", async () => {
    await expectFixpoint(
      "export function App(props: { ready: boolean }) { return <For each={[]} fallback={(error, reset) => <div />}>{(item) => <div />}</For>; }\n",
    );
  });

  test("fixpoint: parse ∘ print over the fallback-bearing source is identity", async () => {
    await expectFixpoint(SHOW_FALLBACK_SRC);
  });
});

describe("Show/For parse, reserved names, read-slot spellings, pinned print", () => {
  test("<Show> round-trips over show-basic: when={editing()} lowers to a zero-arg read call, fallback rides the view slot", async () => {
    const g = await expectFixpoint(readFixture("show-basic", "app", "main.tsx"));
    const component = g.children.find((c) => c.kind === "ComponentDecl")!;
    const show = componentParts(component).block.children.find((child) => child.kind === "Return")!
      .children[0]!;
    expect(show.atoms[0]).toBe("Show");
    const when = attrOf(show, "when")!.children[0]!;
    expect(when.kind).toBe("Call");
    // `[callee, TypeArgs|Missing]`: a zero-argument call without type arguments.
    expect(when.children.map((child) => child.kind)).toEqual(["Ident", "Missing"]);
    expect(when.children[0]!.kind).toBe("Ident");
    expect(when.children[0]!.atoms[0]).toBe("editing");
    expect(attrOf(show, "fallback")!.children[0]!.kind).toBe("Element");
    const printed = printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
    expect(printed).toContain("when={editing()}");
  });

  test("<For> round-trips over for-entities: each={taskList()} + the template arrow child", async () => {
    const g = await expectFixpoint(readFixture("for-entities", "app", "main.tsx"));
    const root = g.children[g.children.length - 1]!;
    const forEl = root.children[2]!;
    expect(forEl.atoms[0]).toBe("For");
    const each = attrOf(forEl, "each")!.children[0]!;
    expect(each.kind).toBe("Call");
    expect(each.children[0]!.atoms[0]).toBe("taskList");
    const template = contentOf(forEl).find((c) => c.kind === "Arrow")!;
    expect(template).toBeDefined();
    const body = template.children[2]!;
    expect(body.kind).toBe("Element");
    expect(body.atoms[0]).toBe("TaskCard");
    // The item read `task={task}` inside the template is a zero-length prop-path read.
    const itemRead = attrOf(body, "task")!.children[0]!;
    expect(itemRead.kind).toBe("PropRead");
    expect(itemRead.atoms).toEqual(["task"]);
    expect(printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
      "each={taskList()}",
    );
  });

  test("when={someAction()} is an ordinary truthy value in module-scope JSX", async () => {
    const src = [
      "function someAction() {}",
      "const root = (",
      "  <Show when={someAction()}>",
      '    <Stack id="s">on</Stack>',
      "  </Show>",
      ");",
      "",
    ].join("\n");
    await expectFixpoint(src);
  });

  test("native component Show retains ordinary local function calls", async () => {
    const source = [
      "function Panel(props: { label: string }) {",
      "  function toggle() {}",
      "  return (",
      "    <Show when={toggle()}>",
      "      <Stack>on</Stack>",
      "    </Show>",
      "  );",
      "}",
      "",
    ].join("\n");
    await expectFixpoint(source);
  });

  // Flip annotation (#114①): this test was the prop-position fence
  // placeholder. The fence is discharged — general value
  // slots now admit the zero-arg getter read and lower to Call (same wire form
  // as platform read slots). bind-position call shape remains permanently fenced.
  test("value={editing()} on a catalog component admits — #114① general prop-position sugar (fence discharged)", async () => {
    const src = [
      'import { createSignal } from "solid-js";',
      "const [editing, setEditing] = createSignal(false);",
      "const root = <Input value={editing()} />;",
      "",
    ].join("\n");
    const g = await expectFixpoint(src);
    const rootDecl = g.children.find(
      (c) => c.kind === "VarDecl" && c.children[2]?.kind === "Element",
    )!;
    const el = rootDecl.children[2]!;
    expect(el.kind).toBe("Element");
    expect(el.atoms[0]).toBe("Input");
    const value = attrOf(el, "value")!.children[0]!;
    expect(value.kind).toBe("Call");
    expect(value.children.map((child) => child.kind)).toEqual(["Ident", "Missing"]);
    expect(value.children[0]!.kind).toBe("Ident");
    expect(value.children[0]!.atoms[0]).toBe("editing");
    expect(printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
      "value={editing()}",
    );
  });

  test("each={props.item.children} — a $prop path read admits in a platform read slot (tree-recursive) and the whole fixture round-trips", async () => {
    const g = await expectFixpoint(readFixture("tree-recursive", "app", "main.tsx"));
    // Template identities are DERIVED, never stored — the only ComponentDecl in
    // the NF is the authored TreeNode definition.
    const component = g.children.find((c) => c.kind === "ComponentDecl")!;
    expect(component).toBeDefined();
    const printed = printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
    expect(printed).toContain("each={props.item.children}");
    expect(printed).toContain("when={open()}");
    expect(printed).toContain("keyed={(child) => child.label}");
    // The nested For's each slot carries the PropRead (root `item`, path `children`).
    const findFor = (node: NormNode): NormNode | undefined => {
      if (node.kind === "Element" && node.atoms[0] === "For") return node;
      for (const child of node.children) {
        const hit = findFor(child);
        if (hit) return hit;
      }
      return undefined;
    };
    const forEl = findFor(component)!;
    const each = attrOf(forEl, "each")!.children[0]!;
    expect(each.kind).toBe("PropRead");
    expect(each.atoms).toEqual(["item", "children"]);
  });

  const UI_MODULE = {
    path: "app/ui.tsx",
    source: "export function Spinner() {\n  return <div />;\n}\nexport default Spinner;\n",
  };
  test.each([
    [
      "module component (invalid/component-named-show)",
      "Show",
      readFixture("invalid", "component-named-show.tsx"),
    ],
    [
      "module arrow component",
      "For",
      "export const For = (props: { each: string[] }) => <ul>{props.each}</ul>;\n",
    ],
    ["module function", "Switch", "export function Switch() {\n  return <div />;\n}\n"],
    [
      "project named import alias",
      "Loading",
      'import { Spinner as Loading } from "./ui";\nexport const x = <Loading />;\n',
    ],
    [
      "project default import",
      "Errored",
      'import Errored from "./ui";\nexport const x = <Errored />;\n',
    ],
    [
      "solid-js namespace import",
      "Show",
      'import * as Show from "solid-js";\nexport const x = Show;\n',
    ],
    [
      "another solid-js export",
      "Show",
      'import { For as Show } from "solid-js";\nexport const x = Show;\n',
    ],
    [
      "@solidjs/web re-export of another control",
      "Show",
      'import { For as Show } from "@solidjs/web";\nexport const x = Show;\n',
    ],
    [
      "local binding where the tag is used",
      "Show",
      [
        'import { createSignal } from "solid-js";',
        "export function Panel() {",
        "  const [on] = createSignal(true);",
        "  const Show = (props: { when: boolean }) => <div>{props.when}</div>;",
        "  return <Show when={on()}>hi</Show>;",
        "}",
        "",
      ].join("\n"),
    ],
    [
      "destructured parameter",
      "For",
      "export function Row({ For }: { For: string }) {\n  return <div>{For}</div>;\n}\n",
    ],
  ])(
    "a %s named after a platform control refuses KST_RESERVED_BINDING_NAME",
    async (_label, name, source) => {
      const thrown = await normalizeProjectModules([{ path: "app/main.tsx", source }, UI_MODULE], {
        catalogRecords: EMPTY_CATALOG_RECORDS,
        admitsVehicleSpecifier: () => true,
      }).then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(thrown).toBeInstanceOf(NormalizeError);
      const err = thrown as NormalizeError;
      expect(err.code).toBe("KST_RESERVED_BINDING_NAME");
      expect(err.repair.id).toBe("rename-declaration");
      expect(err.repair.params).toMatchObject({ name, candidateFile: "app/main.tsx" });
    },
  );

  // `@solidjs/web` re-exports `solid-js`'s controls.
  test.each(["solid-js", "@solidjs/web"])(
    "Solid's own control imports from %s and same-named types admit",
    async (specifier) => {
      const source = [
        'import { createSignal } from "solid-js";',
        `import { For, Show } from "${specifier}";`,
        "export type Switch = string;",
        "export interface Loading { readonly busy: boolean }",
        "export function Panel() {",
        "  const [items] = createSignal(['a']);",
        "  return (",
        "    <Show when={items().length > 0}>",
        "      <For each={items()}>{(item) => <span>{item}</span>}</For>",
        "    </Show>",
        "  );",
        "}",
        "",
      ].join("\n");
      await expect(
        normalizeProjectModules([{ path: "app/main.tsx", source }], {
          catalogRecords: EMPTY_CATALOG_RECORDS,
          admitsVehicleSpecifier: () => true,
        }),
      ).resolves.toBeDefined();
    },
  );

  test("print regenerates exactly when/each/key spellings and the pinned template form; fixpoint over for-keyed", async () => {
    const g = await expectFixpoint(readFixture("for-keyed", "app", "main.tsx"));
    const printed = printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
    expect(printed).toBe(
      [
        'import { createMemo } from "solid-js";',
        "",
        'const labels = createMemo(() => ["alpha", "beta", "gamma"]);',
        "const root = (",
        "  <For each={labels()} keyed={(label) => label}>",
        "    {(label) => (",
        "      <Text>",
        "        {label}",
        "      </Text>",
        "    )}",
        "  </For>",
        ");",
        "",
      ].join("\n"),
    );
  });
});

describe("For template arrows", () => {
  /** Every For template Arrow in the NF, pre-order. */
  const forTemplates = (g: NormNode): NormNode[] => {
    const out: NormNode[] = [];
    const walk = (n: NormNode): void => {
      if (n.kind === "Element" && n.atoms[0] === "For") {
        const t = contentOf(n).find((c) => c.kind === "Arrow");
        if (t) out.push(t);
      }
      for (const c of n.children) walk(c);
    };
    walk(g);
    return out;
  };

  const forTemplate = (g: NormNode): NormNode => {
    const findFor = (node: NormNode): NormNode | undefined => {
      if (node.kind === "Element" && node.atoms[0] === "For") return node;
      for (const child of node.children) {
        const hit = findFor(child);
        if (hit) return hit;
      }
      return undefined;
    };
    const forEl = findFor(g);
    expect(forEl).toBeDefined();
    const arrow = contentOf(forEl!).find((c) => c.kind === "Arrow");
    expect(arrow).toBeDefined();
    return arrow!;
  };

  test("a template hoists no declaration: no ComponentDecl in the NF and statement count matches source", async () => {
    const src = [
      "const items = createMemo(() => []);",
      "const root = <For each={items()}>{(task) => <TaskCard task={task} />}</For>;",
      "",
    ].join("\n");
    const g = await normalizeSource(src, { catalogRecords: EMPTY_CATALOG_RECORDS });
    // Exactly the two authored statements — no hidden lifted declarations
    // (regression: hoisted decls broke daemon span alignment, KST_MALFORMED_WIRE_INPUT).
    expect(g.children).toHaveLength(2);
    expect(g.children.some((c) => c.kind === "ComponentDecl")).toBe(false);
  });

  test("item reads {task.title} inside the template lower via the $prop path — marker equality with an equivalent named component", async () => {
    const template = await normalizeSource(
      [
        "const items = createMemo(() => []);",
        "const root = (",
        "  <For each={items()}>",
        "    {(task) => <Text>{task.title}</Text>}",
        "  </For>",
        ");",
        "",
      ].join("\n"),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const named = await normalizeSource(
      [
        "function Card(props: { task: { title: string } }) {",
        "  return <Text>{props.task.title}</Text>;",
        "}",
        "",
      ].join("\n"),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const arrow = forTemplate(template);
    const tmplRead = contentOf(arrow.children[2]!).find((c) => c.kind === "PropRead")!;
    expect(tmplRead.atoms).toEqual(["task", "title"]);
    const card = named.children.find((c) => c.kind === "ComponentDecl")!;
    const findPropRead = (node: NormNode): NormNode | undefined =>
      node.kind === "PropRead"
        ? node
        : node.children.map(findPropRead).find((candidate) => candidate !== undefined);
    const namedRead = findPropRead(componentParts(card).block)!;
    expect(namedRead.atoms).toEqual(["task", "title"]);
    // Marker equality: same PropRead atoms + same content id (path is the identity).
    expect(tmplRead.id).toBe(namedRead.id);
  });

  test("bare-param read {label} inside the template lowers as the zero-length $prop path (for-keyed)", async () => {
    const g = await normalizeSource(readFixture("for-keyed", "app", "main.tsx"), {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const arrow = forTemplate(g);
    const body = arrow.children[2]!;
    expect(body.kind).toBe("Element");
    const bare = contentOf(body).find((c) => c.kind === "PropRead")!;
    expect(bare.atoms).toEqual(["label"]);
  });

  test("print regenerates the template arrow in place, never a named decl (fixpoint over for-entities)", async () => {
    const g = await expectFixpoint(readFixture("for-entities", "app", "main.tsx"));
    const printed = printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
    expect(printed).not.toContain("__t_");
    expect(printed).toContain("{(task) => (");
  });

  test.each([
    ["three", "(item, index, extra) => <b>{item}</b>"],
    ["an optional", "(item?) => <b>{item}</b>"],
    ["a rest", "(...args) => <b>{args.length}</b>"],
    ["a generic", "<T,>(item: T) => <b>{String(item)}</b>"],
  ])(
    "a template arrow with %s parameter list round-trips; the installed For type checks it",
    async (_label, template) => {
      const g = await expectFixpoint(
        [
          'import { For } from "solid-js";',
          "export function App(props: { items: string[] }) {",
          `  return <For each={props.items}>{${template}}</For>;`,
          "}",
          "",
        ].join("\n"),
      );
      expect(() => validateNode(g)).not.toThrow();
      expect(deepEqualNode(decode(encode(g)), g)).toBe(true);
    },
  );

  test.each([
    ["element", "<Text>ignored</Text>"],
    ["fragment", "<><Text>ignored</Text></>"],
    ["scalar", '"ignored"'],
    ["block", '{ const label = "ignored"; return <Text>{label}</Text>; }'],
  ])(
    "a zero-parameter template preserves its %s result without a synthetic binder",
    async (_label, body) => {
      const g = await expectFixpoint(`const root = <For each={[1, 2]}>{() => ${body}}</For>;\n`);
      const arrow = forTemplate(g);
      expect(arrow.children[0]!.children).toEqual([]);
      expect(printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain("{() => ");
      expect(deepEqualNode(decode(encode(g)), g)).toBe(true);
    },
  );

  test("a zero-parameter nested template retains an enclosing item and component prop", async () => {
    const source =
      "export function App(props: { label: string; rows: { name: string }[] }) { return <For each={props.rows}>{(row) => <For each={[1]}>{() => <b title={props.label}>{row.name}</b>}</For>}</For>; }\n";
    const project = await normalizeProjectModules([{ path: "app/main.tsx", source }], {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    expect(
      forTemplates(project.files[0]!.nf).map((arrow) => arrow.children[0]!.children.length),
    ).toEqual([1, 0]);
    expect(
      deepEqualNode(
        await normalizeSource(
          printModule(project.files[0]!.nf, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }),
          { catalogRecords: EMPTY_CATALOG_RECORDS },
        ),
        project.files[0]!.nf,
      ),
    ).toBe(true);
    await expect(
      admitWireProject(
        project.files.map((file) => ({ path: file.path, nf: file.nf, imports: file.imports })),
        "wire",
      ),
    ).resolves.toMatchObject({ projectId: expect.any(String) });
  });

  test("a template arrow admits item plus index parameters", async () => {
    const g = await expectFixpoint(
      'const root = <For each={["a"]}>{(item, index) => <Text>{item}{index()}</Text>}</For>;\n',
    );
    const arrow = contentOf(g.children[0]!.children[2]!).find((child) => child.kind === "Arrow")!;
    expect(arrow.children[0]!.children.map((param) => param.atoms[0])).toEqual(["item", "index"]);
  });

  test("destructured template parameters with defaults round-trip beside the index parameter", async () => {
    const g = await expectFixpoint(
      [
        'const root = <For each={[["all", "All"], ["done", "Done"]]}>{([key, label = "?"], index) => (',
        "  <Text id={key}>{label}{index()}</Text>",
        ")}</For>;",
        'const rows = <For each={[{ id: "a", name: "b" }]}>{({ id, name: title = id }) => <Text id={id}>{title}</Text>}</For>;',
        "",
      ].join("\n"),
    );
    const [tuple, record] = forTemplates(g);
    // PatternParam is `(type|Missing, pattern, default|Missing)`; Param names itself in atoms.
    expect(
      tuple!.children[0]!.children.map((param) =>
        param.kind === "PatternParam" ? param.children[1]!.kind : param.atoms[0],
      ),
    ).toEqual(["ArrayPattern", "index"]);
    expect(record!.children[0]!.children[0]!.children[1]!.kind).toBe("ObjectPattern");
  });

  test("a nested destructured template reading its outer item in a default survives wire admission", async () => {
    const project = await normalizeProjectModules(
      [
        {
          path: "app/main.tsx",
          source: [
            "export function App(props: { groups: { name: string; rows: { label?: string }[] }[] }) {",
            "  return <div><For each={props.groups}>{(group) => (",
            "    <For each={group.rows}>{({ label = group.name }, i) => <span>{label}{i()}</span>}</For>",
            "  )}</For></div>;",
            "}",
            "",
          ].join("\n"),
        },
      ],
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const reparsed = await normalizeSource(
      printModule(project.files[0]!.nf, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(deepEqualNode(reparsed, project.files[0]!.nf)).toBe(true);
    await expect(
      admitWireProject(
        project.files.map((file) => ({
          path: file.path,
          nf: file.nf,
          imports: file.imports,
        })),
        "wire",
      ),
    ).resolves.toMatchObject({ projectId: expect.any(String) });
  });

  test("undefined in a template read preserves source, wire and lexical binding identity", async () => {
    for (const [binder, value] of [
      ["task", "task.notes ?? undefined"],
      ["undefined", "undefined.notes"],
    ]) {
      const project = await normalizeProjectModules(
        [
          {
            path: "app/main.tsx",
            source: `export function App(props: { tasks: { notes?: string }[] }) {
          return <For each={props.tasks}>{(${binder}) => <Show when={${value}}><p>notes</p></Show>}</For>;
        }`,
          },
        ],
        { catalogRecords: EMPTY_CATALOG_RECORDS },
      );
      const root = project.files[0]!.nf;
      const template = forTemplate(root);
      const when = attrOf(template.children[2]!, "when")!.children[0]!;
      if (binder === "task") {
        expect(when.kind).toBe("Logical");
        expect(when.children[1]).toMatchObject({ kind: "Ident", atoms: ["undefined"] });
      } else {
        expect(when).toMatchObject({ kind: "PropRead", atoms: ["undefined", "notes"] });
      }
      expect(
        deepEqualNode(
          await normalizeSource(printModule(root, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }), {
            catalogRecords: EMPTY_CATALOG_RECORDS,
          }),
          root,
        ),
      ).toBe(true);
      expect(deepEqualNode(decode(encode(root)), root)).toBe(true);
      await expect(
        admitWireProject(
          project.files.map((file) => ({
            path: file.path,
            nf: file.nf,
            imports: file.imports,
          })),
          "wire",
        ),
      ).resolves.toMatchObject({ projectId: expect.any(String) });
    }
  });

  test("a component prop read named like an enclosing template binder refuses rather than printing as the binder", async () => {
    for (const binder of ["label", "[key, label]"]) {
      const source = [
        "function App(props: { label: string; rows: string[][] }) {",
        `  return <div><For each={props.rows}>{(${binder}) => <b title={props.label}>x</b>}</For></div>;`,
        "}",
        "",
      ].join("\n");
      const thrown = await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS }).then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(thrown, binder).toBeInstanceOf(NormalizeError);
      const err = thrown as NormalizeError;
      expect(err.code).toBe("KST_INVALID_JSX_ATTRIBUTE_OR_CHILD");
      expect(err.detail).toContain("rename the template binder");
      expect(
        source.slice(
          Number(err.repair?.params?.candidateStart),
          Number(err.repair?.params?.candidateEnd),
        ),
      ).toBe("props.label");
    }
  });

  test("typed and defaulted template item parameters round-trip", async () => {
    const typed = [
      "const items = createMemo(() => []);",
      "const root = <For each={items()}>{(task: unknown) => <Text>x</Text>}</For>;",
      "",
    ].join("\n");
    await expectFixpoint(typed);
    await expectFixpoint("const root = <For each={[]}>{(task = 1) => task}</For>;\n");
  });

  test("For.each preserves a template accessor call", async () => {
    const src = [
      "const group = createMemo(() => []);",
      "const groups = createMemo(() => []);",
      "const root = (",
      "  <For each={groups()} keyed={(g) => g}>",
      "    {(group) => (",
      "      <Stack>",
      "        <For each={group()} keyed={(r) => r}>",
      "          {(row) => <Text>{row.label}</Text>}",
      "        </For>",
      "      </Stack>",
      "    )}",
      "  </For>",
      ");",
      "",
    ].join("\n");
    await expectFixpoint(src);
  });

  test("nested For accessors resolve in read attributes and children", async () => {
    const src = [
      'import { createMemo } from "solid-js";',
      "const api = createMemo(() => ({ weeks: [] }));",
      "const root = (",
      "  <For each={api().weeks} keyed={false}>",
      "    {(week) => (",
      "      <For each={week()} keyed={false}>",
      "        {(day) => (",
      "          <DatePickerTableCell value={day()}>",
      "            <DatePickerTableCellTrigger>{day().day}</DatePickerTableCellTrigger>",
      "          </DatePickerTableCell>",
      "        )}",
      "      </For>",
      "    )}",
      "  </For>",
      ");",
      "",
    ].join("\n");
    await expectFixpoint(src);
  });

  test.each([
    [
      "default item bindings",
      [
        "  <For each={api().weeks}>",
        "    {(week) => (",
        "      <For each={week}>",
        "        {(day) => <DatePickerTableCell value={day}>{day.day}</DatePickerTableCell>}",
        "      </For>",
        "    )}",
        "  </For>",
      ],
    ],
    [
      "key function item bindings",
      [
        "  <For each={api().weeks} keyed={(week) => week.id}>",
        "    {(week) => (",
        "      <For each={week} keyed={(day) => day.id}>",
        "        {(day) => <DatePickerTableCell value={day}>{day.day}</DatePickerTableCell>}",
        "      </For>",
        "    )}",
        "  </For>",
      ],
    ],
  ])("nested For keeps %s distinct from accessor bindings", async (_label, body) => {
    const src = [
      'import { createMemo } from "solid-js";',
      "const api = createMemo(() => ({ weeks: [] }));",
      "const root = (",
      ...body,
      ");",
      "",
    ].join("\n");
    await expectFixpoint(src);
  });

  test("sibling and nested For scopes may reuse a binder spelling", async () => {
    const src = [
      'import { createMemo } from "solid-js";',
      "const api = createMemo(() => ({ weeks: [] }));",
      "const root = (",
      "  <For each={api().weeks} keyed={false}>",
      "    {(day) => (",
      "      <Stack>",
      "        <For each={day()} keyed={false}>",
      "          {(day) => <DatePickerTableCell value={day()}>{day().day}</DatePickerTableCell>}",
      "        </For>",
      "        <For each={day()} keyed={false}>",
      "          {(day) => <DatePickerTableCell value={day()}>{day().day}</DatePickerTableCell>}",
      "        </For>",
      "      </Stack>",
      "    )}",
      "  </For>",
      ");",
      "",
    ].join("\n");
    await expectFixpoint(src);
  });

  test("a nested For masks an outer same-spelled declaration only inside the nested scope", async () => {
    const nested = [
      'import { createMemo, createSignal } from "solid-js";',
      "const [day, setDay] = createSignal(1);",
      "const rows = createMemo(() => []);",
      "const nested = (",
      "  <For each={rows()} keyed={false}>",
      "    {(day) => <Show when={day}><Text>inside</Text></Show>}",
      "  </For>",
      ");",
      "",
    ].join("\n");
    await expect(
      normalizeSource(nested, { catalogRecords: EMPTY_CATALOG_RECORDS }),
    ).resolves.toBeDefined();
    const sibling = `${nested}const sibling = <Show when={day}><Text>outside</Text></Show>;\n`;
    await expect(
      normalizeSource(sibling, { catalogRecords: EMPTY_CATALOG_RECORDS }),
    ).rejects.toMatchObject({
      code: "KST_INVALID_JSX_ATTRIBUTE_OR_CHILD",
      detail: expect.stringContaining('names "day" without reading it'),
    });
  });

  test("rejects an accessor getter outside its nested For scope", async () => {
    const src = [
      "const api = createMemo(() => ({ weeks: [] }));",
      "const root = (",
      "  <For each={api().weeks} keyed={false}>",
      "    {(week) => <DatePickerTableCell value={day()}>{day().day}</DatePickerTableCell>}",
      "  </For>",
      ");",
      "",
    ].join("\n");
    await expect(
      normalizeSource(src, { catalogRecords: EMPTY_CATALOG_RECORDS }),
    ).rejects.toMatchObject({
      code: "KST_UNRESOLVED_IDENTIFIER",
      detail: expect.stringContaining("day"),
    });
  });

  test("a return annotation on a template arrow round-trips", async () => {
    const returnAnnotated = [
      "const items = createMemo(() => []);",
      "const root = <For each={items()}>{(task): unknown => <Text>x</Text>}</For>;",
      "",
    ].join("\n");
    await expectFixpoint(returnAnnotated);
  });

  test("a block-bodied closure inside a template subtree participates in canonical identity", async () => {
    const src = [
      "const groups = createMemo(() => []);",
      "const root = (",
      "  <For each={groups()} keyed={(g) => g}>",
      "    {(group) => (",
      "      <Stack>",
      "        <For each={group.rows} keyed={(row) => (() => { return row; })()}>",
      "          {(row) => <Text>{row.label}</Text>}",
      "        </For>",
      "      </Stack>",
      "    )}",
      "  </For>",
      ");",
      "",
    ].join("\n");
    await expectFixpoint(src);
  });

  test("native when={props()} retains the props binding for installed type admission", async () => {
    const src = [
      "const props = createMemo(() => false);",
      "export function Card(props: { open: boolean }) {",
      "  return <Show when={props()}><Text>x</Text></Show>;",
      "}",
      "const root = <Card open={true} />;",
      "",
    ].join("\n");
    const graph = await expectFixpoint(src);
    const component = graph.children.find((node) => node.kind === "ComponentDecl")!;
    const returned = componentParts(component).block.children.find(
      (node) => node.kind === "Return",
    )!;
    expect(attrOf(returned.children[0]!, "when")!.children[0]).toMatchObject({
      kind: "Call",
      children: [{ kind: "Ident", atoms: ["props"] }, { kind: "Missing" }],
    });
  });

  test("type annotations inside a template subtree round-trip", async () => {
    const src = [
      "const group = createMemo(() => []);",
      "const groups = createMemo(() => []);",
      "const root = (",
      "  <For each={groups()} keyed={(g) => g}>",
      "    {(item) => (",
      "      <Stack>",
      "        <For each={item.rows} keyed={(row: typeof group) => row}>",
      "          {(row) => <Text>{row.label}</Text>}",
      "        </For>",
      "      </Stack>",
      "    )}",
      "  </For>",
      ");",
      "",
    ].join("\n");
    await expectFixpoint(src);
  });

  test("an ancestor template binder cannot masquerade as a Show readable", async () => {
    const src = [
      "const group = createMemo(() => []);",
      "const groups = createMemo(() => []);",
      "const root = (",
      "  <For each={groups()} keyed={(g) => g}>",
      "    {(group) => (",
      "      <Stack>",
      "        <For each={group.rows} keyed={(r) => r}>",
      "          {(row) => (",
      "            <Stack>",
      "              <Show when={group()}>",
      "                <Text>{row.label}</Text>",
      "              </Show>",
      "            </Stack>",
      "          )}",
      "        </For>",
      "      </Stack>",
      "    )}",
      "  </For>",
      ");",
      "",
    ].join("\n");
    await expect(
      normalizeSource(src, { catalogRecords: EMPTY_CATALOG_RECORDS }),
    ).rejects.toMatchObject({
      code: "KST_INVALID_JSX_ATTRIBUTE_OR_CHILD",
      detail: expect.stringContaining("prop-path read"),
    });
  });

  test("a nested template can capture an enclosing item read", async () => {
    const src = [
      "const groups = createMemo(() => []);",
      "const root = (",
      "  <For each={groups()} keyed={(g) => g}>",
      "    {(group) => (",
      "      <Stack>",
      "        <For each={group.rows} keyed={(r) => r}>",
      "          {(row) => <Text>{group.name}</Text>}",
      "        </For>",
      "      </Stack>",
      "    )}",
      "  </For>",
      ");",
      "",
    ].join("\n");
    await expectFixpoint(src);
  });

  test.each([
    ["string", '"row"'],
    ["number", "1"],
    ["null", "null"],
    ["fragment", "<><Text>x</Text></>"],
    ["block", "{ const label = item; return <Text>{label}</Text>; }"],
  ])("For callback admits %s component results", async (_label, body) => {
    await expectFixpoint(`const root = <For each={["a"]}>{(item) => ${body}}</For>;\n`);
  });
});

// `keyed={false}` was once admitted only under `{ executor: "solid" }`
// and refused KST_INVALID_JSX_ATTRIBUTE_OR_CHILD otherwise. The option is gone and there is one client
// backend, so the index form is admitted on every parse. The former
// interpreter-refusal case is inverted rather than deleted.
describe("For keyed slot rename and index form", () => {
  test("vehicle <For each keyed={arrow}> normalizes and round-trips", async () => {
    const src = [
      'const labels = createMemo(() => ["a"]);',
      "const root = <For each={labels()} keyed={(label) => label}>{(label) => <Text>{label}</Text>}</For>;",
      "",
    ].join("\n");
    const g = await expectFixpoint(src);
    const root = g.children.at(-1)!;
    const forEl = root.children[2]!;
    expect(forEl.atoms[0]).toBe("For");
    const keyed = attrOf(forEl, "keyed");
    expect(keyed?.children[0]?.kind).toBe("Arrow");
    expect(attrOf(forEl, "key")).toBeUndefined();
  });

  test("vehicle <For each keyed={false}> is the index form and round-trips", async () => {
    const src = [
      'const labels = createMemo(() => ["a"]);',
      "const root = <For each={labels()} keyed={false}>{(label) => <Text>{label}</Text>}</For>;",
      "",
    ].join("\n");
    const g = await expectFixpoint(src);
    const keyed = attrOf(g.children.at(-1)!.children[2]!, "keyed");
    expect(keyed?.children[0]?.kind).toBe("BoolLit");
    expect(keyed?.children[0]?.atoms[0]).toBe("false");
  });

  test("<For each keyed={false}> is admitted with no executor option", async () => {
    // The former default (interpreter) parse refused this exact source KST_INVALID_JSX_ATTRIBUTE_OR_CHILD.
    const src = [
      'const labels = createMemo(() => ["a"]);',
      "const root = <For each={labels()} keyed={false}>{(label) => <Text>{label}</Text>}</For>;",
      "",
    ].join("\n");
    const g = await expectFixpoint(src);
    const keyed = attrOf(g.children.at(-1)!.children[2]!, "keyed");
    expect(keyed?.children[0]?.kind).toBe("BoolLit");
    expect(keyed?.children[0]?.atoms[0]).toBe("false");
  });

  test("old spelling <For each key={arrow}> remains KST_INVALID_JSX_ATTRIBUTE_OR_CHILD", async () => {
    const src = [
      'const labels = createMemo(() => ["a"]);',
      "const root = <For each={labels()} key={(label) => label}>{(label) => <Text>{label}</Text>}</For>;",
      "",
    ].join("\n");
    await expect(
      normalizeSource(src, { catalogRecords: EMPTY_CATALOG_RECORDS }),
    ).rejects.toMatchObject({ code: "KST_INVALID_JSX_ATTRIBUTE_OR_CHILD" });
  });

  test("the for-keyed fixture moved to keyed= — no key= spelling remains", async () => {
    const source = readFixture("for-keyed", "app", "main.tsx");
    expect(source).toContain("keyed={(label) => label}");
    expect(source).not.toContain("key={(label) => label}");
    const g = await expectFixpoint(source);
    const printed = printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
    expect(printed).toContain("keyed={(label) => label}");
    expect(printed).not.toContain(" key=");
    expect(attrOf(g.children.at(-1)!.children[2]!, "key")).toBeUndefined();
    expect(attrOf(g.children.at(-1)!.children[2]!, "keyed")?.children[0]?.kind).toBe("Arrow");
  });

  test("component-nf / control-flow-nf families still admit the unchanged forms", async () => {
    const show = [
      "function beginEdit() {}",
      "const root = (",
      "  <Show fallback={<Text onTap={beginEdit}>alt</Text>}>",
      '    <Stack id="s">on</Stack>',
      "  </Show>",
      ");",
      "",
    ].join("\n");
    await expectFixpoint(show);
    const effect = "const watcher = effect(() => {\n  draft();\n});\n";
    await normalizeSource(effect, { catalogRecords: EMPTY_CATALOG_RECORDS });
  });
});

describe("Show.keyed keeps the ordinary-attribute normal form", () => {
  const show = (attr: string): string =>
    `import { createSignal } from "solid-js";\nexport function App() {\n  const [count] = createSignal(1);\n  return <Show when={count()} ${attr}><span>ok</span></Show>;\n}\n`;

  test("bare keyed and keyed={true} are one BoolLit node with one id, and round-trip", async () => {
    const bare = await expectFixpoint(show("keyed"));
    const explicit = await normalizeSource(show("keyed={true}"), {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    expect(bare.id).toBe(explicit.id);
    expect(printModule(bare, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
      "<Show when={count()} keyed>",
    );
    expect(
      (await normalizeSource(show("keyed={false}"), { catalogRecords: EMPTY_CATALOG_RECORDS })).id,
    ).not.toBe(bare.id);
  });
});
