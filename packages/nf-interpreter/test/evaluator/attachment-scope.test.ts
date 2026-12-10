// Attachment hooks in the relaxed evaluator (`RelaxedJsxHost.attachment`): every invocation of a
// component closure asks the host for its registration, intrinsic elements hand the host their
// captured scope with the answer of the nearest tagged scope up its chain, and `attachmentScope`
// issues an accessor over it.

import { describe, expect, test } from "vitest";

import type {
  RelaxedAttachmentHooks,
  RelaxedElementScope,
  RelaxedInterpreterInstance,
  RelaxedJsxHost,
  RelaxedJsxProp,
  RelaxedJsxValue,
} from "../../src/evaluator/index";
import { caught, frameFixture, relaxedHarness } from "./relaxed-harness";

interface Seen {
  readonly tag: string;
  /** The element's lexical host, from its captured scope. */
  readonly host: unknown;
  readonly scope: RelaxedElementScope | undefined;
  /** Every argument after `root`. */
  readonly trailing: readonly unknown[];
}

/** Solid-shaped props: static values plain, dynamic values as getters. */
function hostProps(props: readonly RelaxedJsxProp[], children: readonly RelaxedJsxValue[]): object {
  const out: Record<string, unknown> = {};
  const define = (name: string, value: RelaxedJsxValue): void => {
    if (value.kind === "static") out[name] = value.value;
    else Object.defineProperty(out, name, { get: value.read, enumerable: true });
  };
  for (const prop of props) if (prop.kind === "attr") define(prop.name, prop.value);
  if (children.length === 1) define("children", children[0]!);
  return out;
}

/**
 * An eager JSX host with attachment hooks: each run of a module component is a host named after
 * its declaration (`{ name }`), a nested component hosts nothing (null); dynamic children are read
 * inside the element call. `onElement` sees each element as it is created. `bind` names the
 * instances whose closures it resolves.
 */
function attachmentJsx(options: { hooks?: boolean; onElement?: (seen: Seen) => void } = {}) {
  const instances: RelaxedInterpreterInstance[] = [];
  const seen: Seen[] = [];
  const hooks: RelaxedAttachmentHooks = {
    component: (closure) => {
      for (const instance of instances) {
        const declared = instance.declarationOf(closure);
        if (declared !== undefined) return declared.component ? { name: declared.localName } : null;
      }
      return null;
    },
    row: (_occurrence, single) => (single ? { name: "row" } : null),
  };
  const materialize = (value: RelaxedJsxValue): unknown => {
    if (value.kind === "static") return value.value;
    if (value.condition !== undefined)
      return value.condition.test() ? value.condition.whenTrue() : value.condition.whenFalse();
    return value.read();
  };
  const host: RelaxedJsxHost = {
    ...(options.hooks === false ? {} : { attachment: hooks }),
    element(tag, _props, children, _root, ...trailing) {
      const scope = trailing[1] as RelaxedElementScope | undefined;
      const entry: Seen = { tag, host: scope?.host, scope, trailing };
      seen.push(entry);
      options.onElement?.(entry);
      return { tag, children: children.map(materialize) };
    },
    component(component, props, children) {
      return typeof component === "function" ? component(hostProps(props, children)) : undefined;
    },
    fragment(children) {
      return children.map(materialize);
    },
  };
  const bind = <H extends { readonly instance: unknown }>(harness: H): H => {
    instances.push(harness.instance as RelaxedInterpreterInstance);
    return harness;
  };
  return { host, seen, bind };
}

const accessorOf = (instance: unknown, seen: Seen): Record<string, unknown> =>
  (instance as RelaxedInterpreterInstance).attachmentScope(seen.scope!) as Record<string, unknown>;

describe("attachment hooks: captured scope and accessor", () => {
  test("a destructured prop alias reads its snapshot entry, never an outer binding of that name", async () => {
    const jsx = attachmentJsx();
    const harness = jsx.bind(
      await relaxedHarness(
        `
        const label = "module";
        const title = "module title";
        export function Card({ title: label }: { title: string }) {
          return <h1>{label}</h1>;
        }
      `,
        {},
        { jsx: jsx.host },
      ),
    );
    harness.invoke("Card", { title: "Ada" });
    const h1 = jsx.seen.find((entry) => entry.tag === "h1")!;
    const scope = accessorOf(harness.instance, h1);
    expect(scope.label).toBe("Ada");
    expect("label" in scope).toBe(true);
    // Neither the prop key nor a module binding is declaration-local.
    expect(scope.title).toBeUndefined();
    expect("title" in scope).toBe(false);
    // A prop alias is read-only.
    expect(
      caught(() => {
        "use strict";
        scope.label = "x";
      }),
    ).toBeInstanceOf(TypeError);
  });

  test("innermost shadowing; only an admitted let takes a write; writes reach the binding", async () => {
    const jsx = attachmentJsx();
    const harness = jsx.bind(
      await relaxedHarness(
        `
        export function List(props: { rows: string[] }) {
          let count = 1;
          const read = () => count;
          return <ul onClick={read}>{props.rows.map((count) => <li>{count}</li>)}</ul>;
        }
      `,
        {},
        { jsx: jsx.host },
      ),
    );
    const props = { rows: ["a", "b"] };
    harness.invoke("List", props);
    const ul = accessorOf(
      harness.instance,
      jsx.seen.find((entry) => entry.tag === "ul")!,
    );
    const lis = jsx.seen.filter((entry) => entry.tag === "li");
    expect(lis.map((entry) => accessorOf(harness.instance, entry).count)).toEqual(["a", "b"]);
    expect(ul.count).toBe(1);
    expect(ul.props).toBe(props);
    const read = ul.read as () => number;
    ul.count = 5;
    expect(read()).toBe(5);
    expect(ul.count).toBe(5);
    // A const, a parameter and a row binder are not settable.
    const li = accessorOf(harness.instance, lis[0]!);
    for (const [target, key] of [
      [ul, "read"],
      [ul, "props"],
      [li, "count"],
    ] as const)
      expect(
        caught(() => {
          target[key] = 0;
        }),
      ).toBeInstanceOf(TypeError);
    expect(ul.count).toBe(5);
    expect(Reflect.deleteProperty(ul, "count")).toBe(false);
    expect(Reflect.defineProperty(ul, "count", { value: 1 })).toBe(false);
  });

  test("a binding in its temporal dead zone throws ReferenceError, as native code does", async () => {
    const reads: unknown[] = [];
    let instance: unknown;
    const jsx = attachmentJsx({
      onElement: (seen) => {
        if (seen.tag !== "p") return;
        const scope = accessorOf(instance, seen);
        reads.push(caught(() => scope.later));
      },
    });
    const harness = jsx.bind(
      await relaxedHarness(
        `
        export function Late() {
          const el = <p />;
          const later = 2;
          return el;
        }
      `,
        {},
        { jsx: jsx.host },
      ),
    );
    instance = harness.instance;
    harness.invoke("Late");
    expect(reads).toHaveLength(1);
    expect(reads[0]).toBeInstanceOf(ReferenceError);
    // Initialized now.
    expect(
      accessorOf(
        instance,
        jsx.seen.find((entry) => entry.tag === "p")!,
      ).later,
    ).toBe(2);
  });

  test("a closure crosses as a host function bound to its creating run: retired, it refuses KST_INTERPRETER_EVALUATION_INVALID", async () => {
    const jsx = attachmentJsx();
    const harness = jsx.bind(
      await relaxedHarness(
        `
        export function Button() {
          let count = 1;
          const label = "hi";
          const handler = () => label;
          return <button />;
        }
      `,
        {},
        { jsx: jsx.host },
      ),
    );
    const instance = harness.instance as RelaxedInterpreterInstance;
    const run = instance.runLifetime();
    instance.invoke("Button", [], frameFixture(), run);
    const scope = accessorOf(
      instance,
      jsx.seen.find((entry) => entry.tag === "button")!,
    );
    const handler = scope.handler as () => string;
    expect(typeof handler).toBe("function");
    expect(handler()).toBe("hi");
    run.retire();
    const refusal = {
      code: "KST_INTERPRETER_EVALUATION_INVALID",
      message: expect.stringContaining("superseded-run"),
    };
    expect(caught(() => handler())).toMatchObject(refusal);
    // Read again after retirement: still the run's closure, still refused.
    expect(caught(() => (scope.handler as () => string)())).toMatchObject(refusal);
    // Plain values stay readable; a `let` write refuses like the run's closures.
    expect(scope.label).toBe("hi");
    expect(scope.count).toBe(1);
    expect(
      caught(() => {
        scope.count = 2;
      }),
    ).toMatchObject(refusal);
    expect(scope.count).toBe(1);
  });

  // A save that displaces a preview reverts the runs the preview started; one whose component the
  // save keeps stays on screen, so its closures and its element's `let` writes run on.
  test("a run a revert retired, whose component is still current, keeps its closures and writes", async () => {
    const jsx = attachmentJsx();
    const harness = jsx.bind(
      await relaxedHarness(
        `
        export function Button() {
          let count = 1;
          const handler = () => count;
          return <button />;
        }
      `,
        {},
        { jsx: jsx.host },
      ),
    );
    const instance = harness.instance as RelaxedInterpreterInstance;
    const run = instance.runLifetime();
    instance.invoke("Button", [], frameFixture(), run);
    const scope = accessorOf(
      instance,
      jsx.seen.find((entry) => entry.tag === "button")!,
    );
    const handler = scope.handler as () => number;
    run.revert();
    scope.count = 2;
    expect(scope.count).toBe(2);
    expect(handler()).toBe(2);
  });

  test("JSX read through a children getter belongs to its lexical host, not the host reading it", async () => {
    const jsx = attachmentJsx();
    const harness = jsx.bind(
      await relaxedHarness(
        `
        export function Card(props: { children?: unknown }) { return <div>{props.children}</div>; }
        export function Page() { return <Card><span /></Card>; }
      `,
        {},
        { jsx: jsx.host },
      ),
    );
    harness.invoke("Page");
    const tags = jsx.seen.map((entry) => entry.tag);
    // The span evaluated lazily, inside the div's read of `props.children`.
    expect(tags).toEqual(["div", "span"]);
    const [div, span] = jsx.seen;
    expect(div!.host).toEqual({ name: "Card" });
    expect(span!.host).toEqual({ name: "Page" });
    // Each element's scope is its own component's.
    expect("props" in accessorOf(harness.instance, div!)).toBe(true);
    expect(accessorOf(harness.instance, div!).props).toHaveProperty("children");
  });

  test("a render prop's JSX belongs to the component that wrote it, not the one calling it", async () => {
    const jsx = attachmentJsx();
    const harness = jsx.bind(
      await relaxedHarness(
        `
        function List(props: { render: (x: string) => unknown }) {
          return <ul>{props.render("r")}</ul>;
        }
        export function App() {
          const kind = "app";
          return <List render={(x: string) => <li>{x}</li>} />;
        }
      `,
        {},
        { jsx: jsx.host },
      ),
    );
    harness.invoke("App");
    expect(jsx.seen.map((entry) => entry.tag)).toEqual(["ul", "li"]);
    const [ul, li] = jsx.seen;
    expect(ul!.host).toEqual({ name: "List" });
    expect(li!.host).toEqual({ name: "App" });
    expect(accessorOf(harness.instance, li!).kind).toBe("app");
  });

  test("JSX a kept closure evaluates later, outside any run, keeps its lexical host", async () => {
    const jsx = attachmentJsx();
    const harness = jsx.bind(
      await relaxedHarness(
        `
        let kept: (() => unknown) | undefined;
        export function App() {
          kept = () => <i />;
          return <b />;
        }
        export function later() { return (kept as () => unknown)(); }
        export function free() { return <p />; }
      `,
        {},
        { jsx: jsx.host },
      ),
    );
    const app = { name: "App" };
    harness.invoke("App");
    // As a memo recomputed in a flush: no component runs for this call.
    harness.invoke("later");
    // A module helper hosts nothing.
    harness.invoke("free");
    expect(jsx.seen.map((entry) => [entry.tag, entry.host])).toEqual([
      ["b", app],
      ["i", app],
      ["p", undefined],
    ]);
  });

  test("a function declared in a component body is an arbitrary callback of the component's host", async () => {
    const jsx = attachmentJsx();
    const harness = jsx.bind(
      await relaxedHarness(
        `
          export function App() {
            function Inner() { return <i />; }
            return <div><Inner /></div>;
          }
        `,
        {},
        { jsx: jsx.host },
      ),
    );
    harness.invoke("App");
    // `<Inner />` renders eagerly, before the <div> it is a child of.
    expect(jsx.seen.map((entry) => [entry.tag, entry.host])).toEqual([
      ["i", { name: "App" }],
      ["div", { name: "App" }],
    ]);
  });

  test("hooks off: no element scope is captured", async () => {
    const jsx = attachmentJsx({ hooks: false });
    const harness = jsx.bind(
      await relaxedHarness(
        `
        export function Card(props: { children?: unknown }) { return <div>{props.children}</div>; }
        export function Page() { return <Card><span /></Card>; }
      `,
        {},
        { jsx: jsx.host },
      ),
    );
    harness.invoke("Page");
    // Without occurrences the element call takes exactly its four JSX arguments.
    expect(jsx.seen.map((entry) => entry.trailing)).toEqual([[], []]);
  });

  test("a scope another instance captured is refused", async () => {
    const jsx = attachmentJsx();
    const source = `export function A() { const x = 1; return <i />; }`;
    const first = jsx.bind(await relaxedHarness(source, {}, { jsx: jsx.host }));
    const second = await relaxedHarness(source, {}, { jsx: jsx.host });
    first.invoke("A");
    expect(caught(() => accessorOf(second.instance, jsx.seen[0]!))).toMatchObject({
      code: "KST_INTERPRETER_EVALUATION_INVALID",
    });
  });
});
