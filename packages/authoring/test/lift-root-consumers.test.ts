/**
 * Retained compiled read occurrences must not become projected lift identities
 * or disappear from the Tier-0 occurrence projection.
 * Spec: `docs/specs/diagnostics.md` KST_INVALID_JSX_ATTRIBUTE_OR_CHILD.
 */
import { describe, expect, test } from "vitest";
import {
  assignIds,
  authenticatedAuthoredSourceOccurrencesOf,
  normalizeProjectModules,
} from "@karst/nf-transform";
import { buildDeclIndex, type NormNode, NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";
import { Attr, Element } from "@karst/nf-core/nodes";
import { derive, deriveModuleFromNorm } from "../src/module";

const MAIN = "app/main.tsx";
const ADMITS_SOLID = {
  admitsVehicleSpecifier: (specifier: string): boolean => specifier === "solid-js",
};

const ATTR_SRC = (attr: string): string =>
  [
    'import { createSignal } from "solid-js";\nexport function L(props: {}) {',
    "  const [busy, setBusy] = createSignal(false);",
    `  return <Checkbox checked={false} label="D" ${attr} />;`,
    "}",
    "",
  ].join("\n");

const CHILD_SRC = (expr: string): string =>
  [
    'import { createSignal } from "solid-js";\nexport function L(props: {}) {',
    "  const [n, setN] = createSignal(1);",
    `  return <Text>{${expr}}</Text>;`,
    "}",
    "",
  ].join("\n");

type Protoish = {
  readonly kind: string;
  readonly atoms: readonly string[];
  readonly children: readonly Protoish[];
};
const p = (
  kind: string,
  atoms: readonly string[] = [],
  children: readonly Protoish[] = [],
): Protoish => ({ kind, atoms, children });

/** `1 + 2` — no reactive read or call: a constant, retained at its authored site. */
const CONSTANT_NON_LITERAL = p("Binary", ["+"], [p("NumLit", ["1"]), p("NumLit", ["2"])]);
/** A `Call[Ident]` whose `Ident` carries no name — a read edge that names nothing, so KST_INVALID_JSX_ATTRIBUTE_OR_CHILD. */
const UNNAMED_READ_EDGE = p("Call", [], [p("Ident", []), p("Missing")]);

type Derived = Awaited<ReturnType<typeof derive>>;

const findFirstElement = (root: NormNode): NormNode | undefined => {
  if (root.kind === "Element") return root;
  for (const child of root.children) {
    const found = findFirstElement(child);
    if (found !== undefined) return found;
  }
  return undefined;
};

const firstElement = (root: NormNode): NormNode => {
  const element = findFirstElement(root);
  if (element !== undefined) return element;
  throw new Error("fixture has no element");
};

const attrValue = (element: NormNode, name: string): NormNode => {
  if (!Element.is(element)) throw new Error("expected Element");
  const attr = Element.attrs(element).find((child) => Attr.is(child) && Attr.name(child) === name);
  const value = attr !== undefined && Attr.is(attr) ? Attr.value(attr) : undefined;
  if (value === undefined) throw new Error(`missing ${name} attribute`);
  return value;
};

const expressionChild = (element: NormNode): NormNode => {
  if (!Element.is(element)) throw new Error("expected Element");
  const child = Element.content(element).find(
    (node) => node.kind !== "Element" && node.kind !== "JsxText",
  );
  if (child === undefined) throw new Error("missing expression child");
  return child;
};

function expectRetainedRead(
  module: Derived,
  occurrence: NormNode,
  occurrencePath: readonly number[],
  dependencyName: string,
): void {
  expect([...module.admittedClosures.values()]).toEqual([
    expect.objectContaining({
      status: "admitted",
      disposition: "retained-compiled",
      occurrence: {
        owner: { modulePath: MAIN, localName: "L" },
        occurrencePath,
        role: "read",
      },
      dependencies: [
        expect.objectContaining({
          scope: "occurrence",
          reference: expect.objectContaining({
            kind: "call",
            name: dependencyName,
            path: [],
          }),
          resolution: expect.objectContaining({ status: "bound" }),
        }),
      ],
      reachedCallables: [],
      deferredSemanticReferences: [],
    }),
  ]);
  expect([...(module.retainedCompiledExpressions ?? [])]).toEqual([occurrence]);
  expect(module.liftedNodes.size).toBe(0);
}

/**
 * Reach `tryMemo` with `expr` in the `disabled` attr slot. The honest
 * lowering refuses both refusing shapes before an NF exists (see the non-lift-root block), so the
 * only way to observe derive's arm is to hand it a tree lowering did not
 * produce — which is exactly what `deriveProject` does for every file after
 * project-level admission.
 */
async function deriveWithAttrValue(expr: Protoish): Promise<Derived> {
  const source = ATTR_SRC("disabled={!busy()}");
  const project = await normalizeProjectModules([{ path: MAIN, source }], {
    catalogRecords: NO_CATALOG_RECORDS_V1,
    ...ADMITS_SOLID,
  });
  const file = project.files[0]!;
  const honest = file.nf;
  const swap = (n: NormNode): Protoish =>
    n.kind === "Attr" && n.atoms[0] === "disabled"
      ? { kind: n.kind, atoms: n.atoms, children: [expr] }
      : { kind: n.kind, atoms: n.atoms, children: n.children.map(swap) };
  const forged = await assignIds(swap(honest) as Parameters<typeof assignIds>[0]);
  return deriveModuleFromNorm(source, forged, MAIN, {
    authoredOccurrences: authenticatedAuthoredSourceOccurrencesOf(file)!,
    imports: file.imports,
    declIndex: buildDeclIndex([{ path: MAIN, module: forged, imports: file.imports }]),
  });
}

describe("#567 retained reads preserve exact source occurrences", () => {
  test("attribute position `disabled={!busy()}` remains an exact retained occurrence", async () => {
    const module = await derive(ATTR_SRC("disabled={!busy()}"));
    const element = firstElement(module.nf);
    const disabled = attrValue(element, "disabled");
    expectRetainedRead(module, disabled, [2, 1, 0, 0, 2, 0], "busy");
  });

  test("child position `{n() * 2}` remains an exact retained occurrence", async () => {
    const module = await derive(CHILD_SRC("n() * 2"));
    const element = firstElement(module.nf);
    const expression = expressionChild(element);
    expectRetainedRead(module, expression, [2, 1, 0, 3], "n");
  });
});

describe("#567 the non-refusing arms stay non-refusing", () => {
  test("a read edge `disabled={busy()}` remains retained and deferred", async () => {
    const module = await derive(ATTR_SRC("disabled={busy()}"));
    const element = firstElement(module.nf);
    const disabled = attrValue(element, "disabled");
    expectRetainedRead(module, disabled, [2, 1, 0, 0, 2, 0], "busy");
  });

  test.each([
    ["a bare Ident", "disabled={busy}"],
    ["a literal", "disabled={false}"],
    ["a pure ObjectLit", 'style={{ color: "red" }}'],
  ])("an inert %s attr value mints nothing and refuses nothing", async (_l, attr) => {
    const module = await derive(ATTR_SRC(attr));
    expect([...module.liftedNodes.values()]).toHaveLength(0);
  });
});

describe("#567 a genuine non-lift-root refuses CODED at derive, never bare", () => {
  test("a constant computed attr value derives with no lift and keeps its occurrence", async () => {
    const module = await deriveWithAttrValue(CONSTANT_NON_LITERAL);
    expect([...module.liftedNodes.values()]).toHaveLength(0);
    const disabled = attrValue(firstElement(module.nf), "disabled");
    expect(module.retainedCompiledExpressions?.has(disabled)).toBe(true);
  });

  test("a nameless read edge attr value refuses KST_INVALID_JSX_ATTRIBUTE_OR_CHILD with use-propvalue-attr", async () => {
    await expect(deriveWithAttrValue(UNNAMED_READ_EDGE)).rejects.toMatchObject({
      code: "KST_INVALID_JSX_ATTRIBUTE_OR_CHILD",
      repair: { id: "use-propvalue-attr" },
      // The coded refusal carries the reason the classifier already computed.
      message: expect.stringMatching(/refuses bare zero-arg getter Call\[Ident\]/),
    });
  });

  test("the SAME forged tree with a lift root in the slot derives cleanly", async () => {
    const module = await deriveWithAttrValue(
      p("Unary", ["!"], [p("Call", [], [p("Ident", ["busy"]), p("Missing")])]),
    );
    const element = firstElement(module.nf);
    const disabled = attrValue(element, "disabled");
    expectRetainedRead(module, disabled, [2, 1, 0, 0, 2, 0], "busy");
  });
});

describe("#567 reachability of the refusing arms from an authored source", () => {
  test("a constant computed child derives with no lift", async () => {
    const module = await derive(CHILD_SRC("1 + 2"));
    expect([...module.liftedNodes.values()]).toHaveLength(0);
  });

  test("a constant on a catalog component keeps its occurrence", async () => {
    const module = await derive(
      'export function Banner() { return <Checkbox checked={false} label={"D" + "x"} />; }\n',
    );
    expect([...module.liftedNodes.values()]).toHaveLength(0);
    const element = firstElement(module.nf);
    const label = attrValue(element, "label");
    expect(module.retainedCompiledExpressions?.has(label)).toBe(true);
  });
});

describe("pinned open-client ambients at derive", () => {
  test("JSON.stringify of a signal read remains retained without refusing JSON", async () => {
    const module = await derive(CHILD_SRC("JSON.stringify(n())"));
    const element = firstElement(module.nf);
    const expression = expressionChild(element);
    expectRetainedRead(module, expression, [2, 1, 0, 3], "n");
  });

  test("a module helper using JSON.stringify derives without refusing the helper", async () => {
    const src = [
      'import { createSignal } from "solid-js";',
      "function renderRows(value: unknown) { return JSON.stringify(value); }",
      "export function L(props: {}) {",
      "  const [n, setN] = createSignal(1);",
      "  return <Text>{renderRows(n())}</Text>;",
      "}",
      "",
    ].join("\n");
    const module = await derive(src);
    expect(module.nf.kind).toBe("Module");
  });
});
