// Relaxed components and JSX.
// Each JSX position is classified with the installed Solid compiler's rules;
// dynamic positions re-evaluate their NF expression under a fresh entry.

import { declarationLocalNames, encodeToString, type NormNode } from "@karst/nf-core";
import { Element } from "@karst/nf-core/nodes";
import { describe, expect, test } from "vitest";

import { isClosure, isInterpError, type RelaxedSourceOccurrence } from "../../src/evaluator/index";
import { occurrenceRecordView } from "../../src/evaluator/occurrence-view";
import {
  attr,
  caught,
  dynamic,
  EAGER_FOR,
  eagerJsx,
  EQUAL_OCCURRENCES,
  fakeJsx,
  readBranch,
  relaxedHarness,
  staticValue,
  type ComponentCall,
  type Rendered,
} from "./relaxed-harness";

const PANEL = `
  import { For, Show } from "solid-js";
  import { Ctx, count, fmt } from "app-state";
  export function Row(props: { label: string }) { return <li>{props.label}</li>; }
  export function Panel(props: { name: string; rows: () => unknown[]; children?: unknown }) {
    let x = 1;
    const cls = "a";
    return (
      <div class={cls} id={x} onClick={() => { x = x + 1; }}>
        static text
        {count()}
        {props.name}
        {x}
        {fmt(x)}
        <span>{props.children}</span>
        <Row label={props.name} />
        <Row label={x} />
        <For each={props.rows()}>{(row) => <b>{row.name}</b>}</For>
        {count() > 1 && <b>big</b>}
        {count() ? <b>yes</b> : <i>no</i>}
        {count() ? "odd" : "even"}
        <Show when={count()} fallback={<p>none</p>}>{props.name}</Show>
        <Ctx.Provider value={1}><Row label="z" /></Ctx.Provider>
        {() => x}
      </div>
    );
  }
`;

function panelHost() {
  const signal = { value: 2 };
  const values = {
    For: function For() {},
    Show: function Show() {},
    Ctx: { Provider: function Provider() {} },
    count: () => signal.value,
    fmt: (value: number) => `#${value}`,
  };
  return { signal, values };
}

describe("relaxed component classification", () => {
  test("each census position gets the compiler's static/dynamic/scoped/condition shape", async () => {
    const { signal, values } = panelHost();
    const harness = await relaxedHarness(PANEL, values);
    const props = { name: "Ada", rows: () => [{ name: "r1" }], children: "kids" };
    const div = harness.invoke("Panel", props) as Rendered;

    expect(div.tag).toBe("div");
    expect(div.root).toBe(true);
    // `const cls = "a"` is confident (Babel `evaluate()`), so the compiler bakes it.
    expect(attr(div, "class")).toEqual({
      kind: "static",
      value: "a",
      scoped: false,
      literal: true,
    });
    expect(staticValue(attr(div, "id"))).toBe(1);
    const onClick = staticValue(attr(div, "onClick"));
    expect(typeof onClick).toBe("function");
    expect(isClosure(onClick)).toBe(false);

    const [
      text,
      countHole,
      nameHole,
      xHole,
      fmtHole,
      span,
      rowDynamic,
      rowStatic,
      forCall,
      andHole,
      ternaryJsx,
      ternaryText,
      showCall,
      provider,
      arrowHole,
    ] = div.children;
    expect(text).toEqual({ kind: "static", value: "static text", scoped: false, literal: true });

    expect(dynamic(countHole).scoped).toBe(true);
    expect(dynamic(countHole).condition).toBeUndefined();
    expect(dynamic(countHole).read()).toBe(2);
    expect(dynamic(nameHole).scoped).toBe(false);
    expect(dynamic(nameHole).read()).toBe("Ada");
    expect(xHole).toEqual({ kind: "static", value: 1, scoped: false, literal: false });
    expect(dynamic(fmtHole).scoped).toBe(true);
    expect(dynamic(fmtHole).read()).toBe("#1");

    const spanElement = staticValue(span) as Rendered;
    expect(spanElement.root).toBe(false);
    expect(dynamic(spanElement.children[0]).scoped).toBe(true);
    expect(dynamic(spanElement.children[0]).read()).toBe("kids");

    const row = staticValue(rowDynamic) as ComponentCall;
    expect(typeof row.component).toBe("function");
    expect(isClosure(row.component)).toBe(false);
    expect(dynamic(attr(row, "label")).read()).toBe("Ada");
    expect(staticValue(attr(staticValue(rowStatic) as ComponentCall, "label"))).toBe(1);

    const forComponent = staticValue(forCall) as ComponentCall;
    expect(forComponent.component).toBe(values.For);
    expect(dynamic(attr(forComponent, "each")).read()).toEqual([{ name: "r1" }]);
    const rowCallback = staticValue(forComponent.children[0]) as (item: unknown) => Rendered;
    expect(isClosure(rowCallback)).toBe(false);
    const item = { name: "r1" };
    const rendered = rowCallback(item);
    expect(rendered.root).toBe(true);
    expect(dynamic(rendered.children[0]).read()).toBe("r1");
    item.name = "r2";
    expect(dynamic(rendered.children[0]).read()).toBe("r2");

    const andCondition = dynamic(andHole).condition!;
    expect(andCondition.test()).toBe(true);
    expect((readBranch(andCondition.whenTrue) as Rendered).tag).toBe("b");
    expect(readBranch(andCondition.whenFalse)).toBe(false);
    const ternary = dynamic(ternaryJsx).condition!;
    expect(ternary.test()).toBe(2);
    expect((readBranch(ternary.whenTrue) as Rendered).tag).toBe("b");
    expect((readBranch(ternary.whenFalse) as Rendered).tag).toBe("i");
    expect(dynamic(ternaryText).condition).toBeUndefined();
    expect(dynamic(ternaryText).read()).toBe("odd");

    const show = staticValue(showCall) as ComponentCall;
    expect(show.component).toBe(values.Show);
    expect(dynamic(attr(show, "when")).read()).toBe(2);
    const fallback = dynamic(attr(show, "fallback"));
    expect(fallback.jsx).toBe(true);
    expect((fallback.read() as Rendered).root).toBe(true);
    expect(dynamic(show.children[0]).read()).toBe("Ada");
    expect(dynamic(show.children[0]).jsx).toBeUndefined();

    const ctx = staticValue(provider) as ComponentCall;
    expect(ctx.component).toBe(values.Ctx.Provider);
    expect(staticValue(attr(ctx, "value"))).toBe(1);
    expect(dynamic(ctx.children[0]).jsx).toBe(true);

    const arrow = arrowHole as { kind: string; value: unknown; scoped: boolean };
    expect(arrow.kind).toBe("static");
    expect(arrow.scoped).toBe(true);
    expect((arrow.value as () => unknown)()).toBe(1);

    // Later host signal change and later scope mutation both reach `read`.
    signal.value = 3;
    expect(dynamic(countHole).read()).toBe(3);
    (onClick as () => void)();
    expect(dynamic(fmtHole).read()).toBe("#2");
    expect((arrow.value as () => unknown)()).toBe(2);
    expect(staticValue(xHole)).toBe(1);
  });

  test("a prop read inside a child component re-reads the parent's live props", async () => {
    const { values } = panelHost();
    const harness = await relaxedHarness(PANEL, values, {
      jsx: fakeJsx(
        (component) =>
          component !== values.For &&
          component !== values.Show &&
          component !== values.Ctx.Provider,
      ),
    });
    const props = { name: "Ada", rows: () => [], children: undefined };
    const div = harness.invoke("Panel", props) as Rendered;
    const row = staticValue(div.children[6]) as ComponentCall;
    const li = row.rendered as Rendered;

    expect(li.tag).toBe("li");
    expect(dynamic(li.children[0]).read()).toBe("Ada");
    props.name = "Grace";
    expect(dynamic(li.children[0]).read()).toBe("Grace");
  });

  test("a component declared in a component body is a component value, as the compiler emits", async () => {
    // Solid compiles the nested function to a plain function and
    // `createComponent(Inner, { get label() { return props.name; } })`.
    const harness = await relaxedHarness(
      `export function Outer(props: { name: string }) {
        function Inner(inner: { label: string }) { return <b>{inner.label}</b>; }
        return <div><Inner label={props.name} /></div>;
      }`,
      {},
      { jsx: fakeJsx(() => true) },
    );
    const props = { name: "Ada" };
    const div = harness.invoke("Outer", props) as Rendered;
    const call = staticValue(div.children[0]) as ComponentCall;
    expect(typeof call.component).toBe("function");
    expect(isClosure(call.component)).toBe(false);
    expect((call.component as Function).name).toBe("Inner");
    const b = call.rendered as Rendered;
    expect(b.tag).toBe("b");
    expect(dynamic(b.children[0]).read()).toBe("Ada");
    props.name = "Grace";
    expect(dynamic(b.children[0]).read()).toBe("Grace");
  });

  test("static values mark compiler-baked literals and evaluated JSX", async () => {
    const harness = await relaxedHarness(
      `const K = "k";
      const T = \`t-\${K}\`;
      let mutable = "m";
      export function Label() { return "label"; }
      export function View() {
        return (
          <div title="t" data-n={1} hidden={true} id={K} lang={mutable} dir={T} style={{ color: "red", width: 1 }}>
            text{"s"}{K}{T}{mutable}{true}<Label /><b />
          </div>
        );
      }
      export function Frag() { return <>x<i /></>; }`,
      {},
    );
    const div = harness.invoke("View") as Rendered;
    const literal = (value: unknown) => (value as { literal: boolean }).literal;
    const jsx = (value: unknown) => (value as { jsx?: true }).jsx;

    // A `const` with a confident initializer is baked like a literal; a `let` is not.
    expect(
      ["title", "data-n", "hidden", "id", "lang", "dir", "style"].map((name) =>
        literal(attr(div, name)),
      ),
    ).toEqual([true, true, true, true, false, true, true]);
    const [text, str, constant, template, local, bool, label, bold] = div.children;
    expect([text, str, constant, template, local, bool, label, bold].map(literal)).toEqual([
      true,
      true,
      true,
      true,
      false,
      false,
      false,
      false,
    ]);
    expect([text, str, constant, label, bold].map(jsx)).toEqual([
      undefined,
      undefined,
      undefined,
      true,
      true,
    ]);
    expect((staticValue(label) as ComponentCall).component).toBeTypeOf("function");

    const fragment = harness.invoke("Frag") as { fragment: unknown[] };
    expect(fragment.fragment.map(literal)).toEqual([true, false]);
    expect(fragment.fragment.map(jsx)).toEqual([undefined, true]);
  });

  test("a const initializer is judged in its declaring scope, not at a shadowing use site", async () => {
    // The installed compiler resolves `cls` to `a + "b"` in the declarator's
    // scope, where `a` is the confident const: `class="ab"` and a baked child.
    const harness = await relaxedHarness(
      `export function View(props: { a: string }) {
        const a = "a";
        const cls = a + "b";
        const inner = (a: string) => <div class={cls}>{cls}</div>;
        return inner(props.a);
      }`,
      {},
    );
    const div = harness.invoke("View", { a: "shadow" }) as Rendered;
    expect(attr(div, "class")).toEqual({
      kind: "static",
      value: "ab",
      scoped: false,
      literal: true,
    });
    expect(div.children[0]).toEqual({ kind: "static", value: "ab", scoped: false, literal: true });
  });

  test("intrinsic class/style are effects unless the compiler folds them", async () => {
    const harness = await relaxedHarness(
      `import { classes, theme } from "app-state";
      const K = "k";
      let mutable = "m";
      const objectConst = { a: true };
      export function View() {
        return (
          <div>
            <p class="a" style={{ color: "red", width: 1 }} />
            <p class={K} style={\`w-\${K}\`} />
            <p class={classes} style={theme} />
            <p class={mutable} style={objectConst} />
            <p class={[mutable]} style={{ [mutable]: "x" }} />
            <p title={classes} id={classes} />
          </div>
        );
      }`,
      { classes: ["x", "y"], theme: { color: "blue" } },
    );
    const div = harness.invoke("View") as Rendered;
    const [literal, folded, imported, local, objects, other] = div.children.map(
      (child) => staticValue(child) as Rendered,
    );

    expect(attr(literal!, "class").kind).toBe("static");
    expect(attr(literal!, "style").kind).toBe("static");
    expect(attr(folded!, "class").kind).toBe("static");
    expect(attr(folded!, "style").kind).toBe("static");
    expect(dynamic(attr(imported!, "class")).read()).toEqual(["x", "y"]);
    expect(dynamic(attr(imported!, "style")).read()).toEqual({ color: "blue" });
    expect(dynamic(attr(local!, "class")).read()).toBe("m");
    // A const bound to a confident object literal folds: no effect, but not baked.
    expect(attr(local!, "style")).toEqual({
      kind: "static",
      value: { a: true },
      scoped: false,
      literal: false,
    });
    // Shapes the compiler does not split stay whole-value effects.
    expect(dynamic(attr(objects!, "class")).read()).toEqual(["m"]);
    expect(dynamic(attr(objects!, "style")).read()).toEqual({ m: "x" });
    // Only the exact `class`/`style` names get the effect rule.
    expect(attr(other!, "title").kind).toBe("static");
    expect(attr(other!, "id").kind).toBe("static");
  });

  test("a whole namespace-import member read is static, as the compiler emits", async () => {
    // `@solidjs/babel-plugin` rc.21 `isDynamic` keeps `ns.x`, and `ns[k]` with a non-dynamic
    // key, static as the entire expression when `ns` is an unshadowed `import * as`. View
    // compiles to `setAttribute(el, "title", ns.title)` once, `insert(el, ns["body"])`, `insert(el, ns[K])`, `insert(el, ns[ns.key])`,
    // `createComponent(Comp, { side: ns.DoubleSide })`, and `class`/`style` in the element's
    // effect (`readShallow(ns.cls)`: not confident); `ns[K.length]`, `ns.title + "!"` and
    // `ns.nested.title` are dynamic, and `ns.flag ? <i /> : <b />` takes no condition memo.
    // A local `ns` keeps `effect(() => ns.title, …)`. The module is decoded from wire bytes,
    // so the three equal `<p title={ns.title} />` elements are one shared node.
    const kit = {
      title: "T",
      cls: "c",
      style: { color: "red" },
      attrs: { id: "i" },
      body: "B",
      key: "body",
      nested: { title: "N" },
      flag: true,
      DoubleSide: 2,
    };
    let received: object | undefined;
    const Comp = (props: object) => {
      received = props;
      return null;
    };
    const harness = await relaxedHarness(
      `import * as ns from "kit";
      import { Comp } from "app-state";
      const K = "body";
      export function View() {
        return (
          <div title={ns.title} class={ns.cls} style={ns.style}>
            {ns["body"]}
            {ns[K]}
            {ns[ns.key]}
            {ns[K.length]}
            {ns.title + "!"}
            {ns.nested.title}
            {ns.flag ? <i /> : <b />}
            <Comp side={ns.DoubleSide} />
            <p title={ns.title} />
          </div>
        );
      }
      export function Shadowed() {
        const ns = { title: "local" };
        return <p title={ns.title} />;
      }
      export function titled(ns: { title: string }) {
        return <p title={ns.title} />;
      }
      export function defaulted(p = <p title={ns.title} />, ns = { title: "later" }) {
        return p;
      }`,
      { ns: kit, Comp },
      { jsx: fakeJsx((component) => component === Comp), wire: true },
    );
    const div = harness.invoke("View") as Rendered;

    expect(attr(div, "title")).toEqual({
      kind: "static",
      value: "T",
      scoped: false,
      literal: false,
    });
    expect(dynamic(attr(div, "class")).read()).toBe("c");
    expect(dynamic(attr(div, "style")).read()).toEqual({ color: "red" });

    const [body, keyed, nestedKey, dynamicKey, sum, nested, condition, component, shared] =
      div.children;
    expect(staticValue(body)).toBe("B");
    expect(staticValue(keyed)).toBe("B");
    expect(staticValue(nestedKey)).toBe("B");
    expect(dynamic(dynamicKey).read()).toBeUndefined();
    expect(dynamic(sum).read()).toBe("T!");
    expect(dynamic(nested).read()).toBe("N");
    expect(dynamic(condition).condition).toBeUndefined();
    expect((dynamic(condition).read() as Rendered).tag).toBe("i");

    const call = staticValue(component) as ComponentCall;
    expect(call.component).toBe(Comp);
    expect(staticValue(attr(call, "side"))).toBe(2);
    expect(Object.getOwnPropertyDescriptor(received, "side")).toMatchObject({ value: 2 });
    expect(staticValue(attr(staticValue(shared) as Rendered, "title"))).toBe("T");

    const shadowed = harness.invoke("Shadowed") as Rendered;
    expect(dynamic(attr(shadowed, "title")).read()).toBe("local");
    const param = harness.invoke("titled", { title: "P" }) as Rendered;
    expect(dynamic(attr(param, "title")).read()).toBe("P");
    // A later parameter binds `ns` for an earlier default, as Babel's scope does.
    const defaulted = harness.invoke("defaulted") as Rendered;
    expect(dynamic(attr(defaulted, "title")).read()).toBe("later");
  });

  test("class and style beside a spread join the spread object by isDynamic alone, as the compiler emits", async () => {
    // `@solidjs/babel-plugin` rc.21 compiles each element to one `spread(el, [source, {…}], false)`:
    // `{ class: ns.cls, style: ns.style }`, `{ class: x, style: x }`, `{ class: "k", style: { color: "k" } }`
    // as plain values (no `class`/`style` effect), and `{ get class() { return x(); } }`.
    const attrs = { id: "i" };
    const x = Object.assign(() => "called", { toString: () => "x" });
    const harness = await relaxedHarness(
      `import * as ns from "kit";
      import { a, x } from "kit2";
      const K = "k";
      export function View() {
        return (
          <section>
            <div {...ns.attrs} class={ns.cls} style={ns.style} />
            <div {...a} class={x} style={x} />
            <div {...a} class={K} style={{ color: K }} />
            <div {...a} class={x()} />
          </section>
        );
      }`,
      { ns: { attrs, cls: "c", style: { color: "red" } }, a: attrs, x },
    );
    const section = harness.invoke("View") as Rendered;
    const [namespaced, imported, folded, called] = section.children.map(
      (child) => staticValue(child) as Rendered,
    );
    expect(staticValue(namespaced!.props.find((prop) => prop.kind === "spread")?.value)).toBe(
      attrs,
    );
    expect(staticValue(attr(namespaced!, "class"))).toBe("c");
    expect(staticValue(attr(namespaced!, "style"))).toEqual({ color: "red" });
    expect(staticValue(attr(imported!, "class"))).toBe(x);
    expect(staticValue(attr(imported!, "style"))).toBe(x);
    expect(staticValue(attr(folded!, "class"))).toBe("k");
    expect(staticValue(attr(folded!, "style"))).toEqual({ color: "k" });
    expect(dynamic(attr(called!, "class")).read()).toBe("called");
  });

  test("style and class object literals split per key where the compiler splits them", async () => {
    const harness = await relaxedHarness(
      `import { on, c, o, m } from "app-state";
      const W = "1px";
      export function View(props: { k: string }) {
        return (
          <div>
            <p style={{ color: c(), width: "1px", height: W, top: 2, left: undefined, right: null, margin: m }} id="a" />
            <p class={{ active: on(), fixed: true, off: false, member: o.on, local: m }} />
            <p class={["x y", { z: on(), w: true }]} />
            <p style={{ [props.k]: "x", color: c() }} />
            <p class={{ "a b": on() }} style="color: blue; " />
            <p class={["x", { x: on() }]} />
          </div>
        );
      }
      export function Misspliced(props: { k: string }) {
        return <p style={{ color: c(), [props.k]: "x", width: c() }} />;
      }
      export function EmptyKey() {
        return <p class={{ "": on() }} />;
      }
      export function Spread(props: object) {
        return <p {...props} style={{ color: c() }} class={{ a: on() }} />;
      }`,
      { on: () => true, c: () => "red", o: { on: 1 }, m: "m" },
    );
    const div = harness.invoke("View", { k: "gap" }) as Rendered;
    const [style, klass, array, computed, unsplit, overlap] = div.children.map(
      (child) => staticValue(child) as Rendered,
    );
    const shape = (element: Rendered) =>
      element.props.map((prop) => {
        if (prop.kind !== "attr") return prop.kind;
        const value = prop.value;
        const kind = value.kind === "static" ? `static:${JSON.stringify(value.value)}` : "dynamic";
        return `${prop.property === undefined ? "" : `${prop.property}:`}${prop.name}=${kind}`;
      });

    // Confident members inline into one style text after every other
    // attribute; `undefined`/`null` members drop; the rest split per key.
    expect(shape(style!)).toEqual([
      "style:color=dynamic",
      'style:margin=static:"m"',
      'id=static:"a"',
      'style=static:"width:1px;height:1px;top:2"',
    ]);
    expect(
      dynamic((style!.props[0] as { readonly value: Parameters<typeof dynamic>[0] }).value).read(),
    ).toBe("red");
    // Confident truthy keys join the static class; falsy ones drop.
    expect(shape(klass!)).toEqual([
      'class=static:"fixed"',
      "class:active=dynamic",
      "class:member=dynamic",
      'class:local=static:"m"',
    ]);
    // A class array led by string literals splits its final object.
    expect(shape(array!)).toEqual(['class=static:"x y w"', "class:z=dynamic"]);
    // A computed key stays in the whole object.
    expect(shape(computed!)).toEqual(["style=dynamic", "style:color=dynamic"]);
    expect(dynamic(attr(computed!, "style")).read()).toEqual({ gap: "x" });
    // A key with a space does not split; a style string inlines.
    expect(shape(unsplit!)).toEqual(["class=dynamic", 'style=static:"color: blue; "']);
    // A static class naming an object key does not split the array.
    expect(shape(overlap!)).toEqual(["class=dynamic"]);

    // Shapes program qualification refuses stay refused here (defensive guards).
    expect(caught(() => harness.invoke("Misspliced", { k: "gap" }))).toMatchObject({
      code: "KST_INTERPRETER_EVALUATION_INVALID",
    });
    expect(caught(() => harness.invoke("EmptyKey"))).toMatchObject({
      code: "KST_INTERPRETER_EVALUATION_INVALID",
    });

    // After a spread nothing splits.
    const spread = harness.invoke("Spread", {}) as Rendered;
    expect(shape(spread)).toEqual(["spread", "style=dynamic", "class=dynamic"]);
  });

  test("a style object with a spread member stays whole after inlining", async () => {
    const harness = await relaxedHarness(
      `import { c } from "app-state";
      export function View(props: { style: object }) {
        return (
          <div>
            <p style={{ ...props.style, color: c() }} />
            <p style={{ ...props.style, color: "red" }} />
          </div>
        );
      }`,
      { c: () => "blue" },
    );
    const div = harness.invoke("View", { style: { color: "green", width: "1px" } }) as Rendered;
    const [computed, literal] = div.children.map((child) => staticValue(child) as Rendered);
    const shape = (element: Rendered) =>
      element.props.map((prop) =>
        prop.kind === "attr"
          ? `${prop.property === undefined ? "" : `${prop.property}:`}${prop.name}=${prop.value.kind}`
          : prop.kind,
      );

    // No split member: the object is one whole `style`, later-wins inside it.
    expect(shape(computed!)).toEqual(["style=dynamic"]);
    expect(dynamic(attr(computed!, "style")).read()).toEqual({ color: "blue", width: "1px" });
    // The literal member inlines as static text; the spread stays whole without it.
    expect(shape(literal!)).toEqual(["style=dynamic", "style=static"]);
    expect(dynamic(attr(literal!, "style")).read()).toEqual({ color: "green", width: "1px" });
    expect(literal!.props[1]).toMatchObject({ value: { kind: "static", value: "color:red" } });
  });

  test("destructured props are read once at entry, as native code does", async () => {
    let reads = 0;
    const harness = await relaxedHarness(
      `export function Tag({ label, count: c }: { label: string; count: number }) {
        return <em title={label}>{label}{c}</em>;
      }`,
      {},
    );
    const props = {
      get label() {
        reads += 1;
        return "x";
      },
      count: 4,
    };
    const em = harness.invoke("Tag", props) as Rendered;

    expect(reads).toBe(1);
    expect(staticValue(attr(em, "title"))).toBe("x");
    expect(staticValue(em.children[0])).toBe("x");
    expect(staticValue(em.children[1])).toBe(4);
  });

  test("fragment children: JSX built eagerly, expressions as reads", async () => {
    const harness = await relaxedHarness(
      `import { count } from "app-state";
      export function Frag() { return <>{count()}<i />text</>; }`,
      { count: () => 7 },
    );
    const fragment = harness.invoke("Frag") as { fragment: unknown[] };
    const [hole, italic, text] = fragment.fragment as Parameters<typeof dynamic>[0][];

    expect(dynamic(hole).scoped).toBe(false);
    expect(dynamic(hole).read()).toBe(7);
    expect((staticValue(italic) as Rendered).root).toBe(true);
    expect(staticValue(text)).toBe("text");
  });

  test("an assignable ref receives the element; a function ref does not", async () => {
    const harness = await relaxedHarness(
      `let el: unknown = undefined;
      export function Box() { return <div ref={el}><p ref={(node: unknown) => node} /></div>; }
      export function current() { return el; }`,
      {},
    );
    const div = harness.invoke("Box") as Rendered;
    const ref = div.props.find((prop) => prop.kind === "ref")!;
    const node = { host: "node" };

    expect(ref.kind === "ref" && ref.assign).toBeTypeOf("function");
    if (ref.kind === "ref") ref.assign!(node);
    expect(harness.invoke("current")).toBe(node);
    const inner = staticValue(div.children[0]) as Rendered;
    const innerRef = inner.props.find((prop) => prop.kind === "ref")!;
    expect(innerRef.kind === "ref" && innerRef.assign).toBeUndefined();
    expect(typeof staticValue(innerRef.value)).toBe("function");
  });
});

describe("relaxed reactive reads", () => {
  test("a deferred component prop method keeps its receiver", async () => {
    const harness = await relaxedHarness(
      `import { For } from "solid-js";
      export function View(props: { columns: { hideable: boolean }[] }) {
        return <For each={props.columns.filter(column => column.hideable)}>{column => <b />}</For>;
      }`,
      { For: function For() {} },
    );
    const visible = { hideable: true };
    const props = { columns: [visible, { hideable: false }] };
    const view = harness.invoke("View", props) as ComponentCall;
    const each = dynamic(attr(view, "each"));
    expect(each.read()).toEqual([visible]);
    props.columns = [];
    expect(each.read()).toEqual([]);
  });

  test("prop methods retain receivers while destructured and detached calls stay unbound", async () => {
    const harness = await relaxedHarness(
      `export function Member(props: { method: () => unknown }) { return <b>{props.method()}</b>; }
      export function Destructured({ method }: { method: () => unknown }) {
        const value = method();
        return <b>{value}</b>;
      }
      export function Detached(props: { method: () => unknown }) {
        const method = props.method;
        return <b>{method()}</b>;
      }
      export function Optional(props: { nested: { method: () => unknown } }) {
        return <b>{props.nested.method?.()}</b>;
      }`,
      {},
    );
    const method = function (this: unknown) {
      return this;
    };
    const props = { method };
    const read = (name: string, input: unknown) => {
      const value = (harness.invoke(name, input) as Rendered).children[0]!;
      return value.kind === "dynamic" ? value.read() : value.value;
    };
    expect(read("Member", props)).toBe(props);
    expect(read("Destructured", props)).toBeUndefined();
    expect(read("Detached", props)).toBeUndefined();
    let reads = 0;
    expect(
      read("Optional", {
        get nested() {
          reads++;
          return props;
        },
      }),
    ).toBe(props);
    expect(reads).toBe(1);
  });

  test("a For row method retains the row receiver", async () => {
    const harness = await relaxedHarness(
      `import { For } from "solid-js";
      export function Rows() { return <For each={[]}>{row => <b>{row.method()}</b>}</For>; }`,
      { For: function For() {} },
    );
    const list = harness.invoke("Rows") as ComponentCall;
    const render = staticValue(list.children[0]) as (row: unknown) => Rendered;
    const row = {
      method() {
        return this;
      },
    };
    expect(dynamic(render(row).children[0]).read()).toBe(row);
  });

  test("substring renders a mail preview inside a host For callback", async () => {
    const harness = await relaxedHarness(
      `import { For } from "solid-js";
      export function MailList() {
        return <For each={[]}>{item => <span>{item.text.substring(0, 300)}</span>}</For>;
      }`,
      { For: function For() {} },
    );
    const list = harness.invoke("MailList") as ComponentCall;
    const row = staticValue(list.children[0]) as (item: unknown) => Rendered;
    const item = { text: "mail body ".repeat(40) };
    const preview = dynamic(row(item).children[0]);

    expect(preview.read()).toBe(item.text.substring(0, 300));
    item.text = "short mail";
    expect(preview.read()).toBe("short mail");
  });

  test("each read takes one fresh entry and refuses after instance disposal", async () => {
    const { values } = panelHost();
    const harness = await relaxedHarness(PANEL, values);
    const div = harness.invoke("Panel", { name: "Ada", rows: () => [] }) as Rendered;
    const countHole = dynamic(div.children[1]);
    const before = harness.entries.count;

    countHole.read();
    countHole.read();
    expect(harness.entries.count).toBe(before + 2);
    expect(new Set(harness.frames).size).toBe(harness.frames.length);

    harness.instance.dispose();
    const refused = caught(() => countHole.read());
    expect(isInterpError(refused) && refused.code).toBe("KST_INTERPRETER_EVALUATION_INVALID");
    expect(harness.entries.count).toBe(before + 2);
  });

  test("condition parts and ref assignment refuse after instance disposal", async () => {
    const harness = await relaxedHarness(
      `import { count } from "app-state";
      let el: unknown = undefined;
      export function View() { return <div ref={el}>{count() ? <b /> : <i />}</div>; }`,
      { count: () => 1 },
    );
    const div = harness.invoke("View") as Rendered;
    const condition = dynamic(div.children[0]).condition!;
    const ref = div.props.find((prop) => prop.kind === "ref")!;
    const assign = ref.kind === "ref" ? ref.assign! : () => undefined;
    harness.instance.dispose();

    for (const part of [
      condition.test,
      () => readBranch(condition.whenTrue),
      () => readBranch(condition.whenFalse),
      () => assign({}),
    ]) {
      const refused = caught(part);
      expect(isInterpError(refused) && refused.code).toBe("KST_INTERPRETER_EVALUATION_INVALID");
    }
  });

  test("`scoped` follows the condition rewrite of a non-boolean `&&`", async () => {
    const harness = await relaxedHarness(
      `import { a, o, user } from "app-state";
      export function View() { return <div>{a() && o.b}{user() && user().name}{a() > 1 && o.b}{o.b}</div>; }`,
      { a: () => 2, o: { b: "b" }, user: () => ({ name: "n" }) },
    );
    const div = harness.invoke("View") as Rendered;
    const [andMember, andCall, booleanAnd, member] = div.children.map(dynamic);

    expect(andMember.condition).toBeDefined();
    expect(andMember.scoped).toBe(true);
    expect(andCall.scoped).toBe(true);
    expect(booleanAnd.condition).toBeDefined();
    expect(booleanAnd.scoped).toBe(false);
    expect(member.scoped).toBe(false);
  });

  test("a host throw inside a read escapes as the same object", async () => {
    const pending = new Error("pending");
    const harness = await relaxedHarness(
      `import { count } from "app-state";
      export function View() { return <b>{count()}</b>; }`,
      {
        count: (): never => {
          throw pending;
        },
      },
    );
    const view = harness.invoke("View") as Rendered;

    expect(caught(() => dynamic(view.children[0]).read())).toBe(pending);
  });

  test("staticReactiveReads evaluates every position once", async () => {
    const { signal, values } = panelHost();
    const harness = await relaxedHarness(PANEL, values, {
      controls: { staticReactiveReads: true },
    });
    const div = harness.invoke("Panel", { name: "Ada", rows: () => [] }) as Rendered;

    expect(div.children[1]).toEqual({ kind: "static", value: 2, scoped: false, literal: false });
    signal.value = 5;
    expect(staticValue(div.children[1])).toBe(2);
    expect(staticValue(div.children[2])).toBe("Ada");
  });

  test("a condition in a conditional branch is a nested condition, as the compiler rewrites it", async () => {
    // `@solidjs/babel-plugin` `transformCondition(…, true)`: `c() ? memo(() => !!(c() > 1))() ? <b /> : c() > 1 : null`
    // for the boolean-left `&&` keeps `c() > 1 && <b />`; a chain nests in the alternate.
    const count = { value: 2 };
    const harness = await relaxedHarness(
      `import { count, label } from "app-state";
      export function View() {
        return <div>{count() ? count() > 1 && <b /> : null}{count() ? <b /> : label() ? <i /> : null}{count() ? (label() && <u />) : <s />}</div>;
      }`,
      { count: () => count.value, label: () => (count.value > 2 ? "x" : "") },
    );
    const div = harness.invoke("View") as Rendered;
    const [andInBranch, chain, andValue] = div.children.map((child) => dynamic(child).condition!);

    const inner = andInBranch.whenTrue;
    expect(typeof inner).toBe("object");
    expect((readBranch(inner) as Rendered).tag).toBe("b");
    count.value = 1;
    expect(readBranch(inner)).toBe(false);
    expect(readBranch(andInBranch.whenFalse)).toBe(null);

    expect(typeof chain.whenTrue).toBe("function");
    expect(typeof chain.whenFalse).toBe("object");
    expect(readBranch(chain.whenFalse)).toBe(null);
    count.value = 3;
    expect((readBranch(chain.whenFalse) as Rendered).tag).toBe("i");

    // A non-boolean left: `memo(() => !!label())() ? <u /> : label()`.
    expect((readBranch(andValue.whenTrue) as Rendered).tag).toBe("u");
    count.value = 2;
    expect(readBranch(andValue.whenTrue)).toBe("");
    // Scoped after the rewrite: the `<u />` branch is an element.
    expect(dynamic(div.children[2]).scoped).toBe(true);
  });

  test("a memoized `&&` under `||` refuses, also in a branch", async () => {
    for (const body of [
      `{(count() && <b />) || "none"}`,
      `{count() ? (count() && <b />) || "none" : null}`,
    ]) {
      const underOr = await relaxedHarness(
        `import { count } from "app-state";
        export function View() { return <div>${body}</div>; }`,
        { count: () => 1 },
      );
      const orRefusal = caught(() => underOr.invoke("View"));
      expect(isInterpError(orRefusal) && orRefusal.code).toBe("KST_INTERPRETER_EVALUATION_INVALID");
      expect((orRefusal as Error).message).toMatch(/memoized `&&` condition under/);
    }
  });
});

describe("exact source occurrences (runtime tracking)", () => {
  const nodeAt = (root: NormNode, path: readonly number[]): NormNode =>
    path.reduce((node, index) => node.children[index]!, root);

  /** Each entry's `<li>` occurrences in call order, on a wire-decoded record. */
  async function liOccurrences(occurrences: boolean) {
    const jsx = eagerJsx();
    const harness = await relaxedHarness(EQUAL_OCCURRENCES, EAGER_FOR, {
      jsx: jsx.host,
      wire: true,
      occurrences,
    });
    const byEntry: Record<string, unknown[][]> = {};
    const call = (label: string, entry: string, ...args: unknown[]) => {
      const from = jsx.calls.length;
      harness.invoke(entry, ...args);
      jsx.drain();
      byEntry[label] = jsx.calls
        .slice(from)
        .filter((hit) => hit.tag === "li")
        .map((hit) => [...hit.trailing]);
    };
    call("Siblings", "Siblings");
    call("Branch:true", "Branch", { on: true });
    call("Branch:false", "Branch", { on: false });
    call("Rows", "Rows", { rows: [1, 2, 3] });
    call("Passed", "Passed");
    return { harness, jsx, byEntry };
  }

  test("equal elements in one module resolve to distinct authored paths; For rows share their callback's", async () => {
    const { harness, jsx, byEntry } = await liOccurrences(true);
    const root = harness.view.project.files[0]!.module;
    const wire = encodeToString(root);
    // Every JSX call carries an occurrence.
    expect(jsx.calls.every((hit) => hit.trailing.length === 1 && hit.trailing[0] !== null)).toBe(
      true,
    );
    const paths: Record<string, string[]> = {};
    const nodes = new Set<NormNode>();
    for (const [label, hits] of Object.entries(byEntry)) {
      const declaration = root.children.findIndex(
        (statement) =>
          statement.kind !== "ImportDecl" &&
          declarationLocalNames(statement).includes(label.split(":")[0]!),
      );
      paths[label] = hits.map(([hit]) => {
        const occurrence = hit as RelaxedSourceOccurrence;
        expect(occurrence.modulePath).toBe("app.tsx");
        // The decoded module root the record view held, not the view's copy.
        expect(occurrence.root).toBe(root);
        // Under the entry's own declaration, also where another component renders it.
        expect(occurrence.path[0]).toBe(declaration);
        const node = nodeAt(root, occurrence.path);
        expect(node.kind === "Element" && Element.tag(node)).toBe("li");
        nodes.add(node);
        return occurrence.path.join(".");
      });
    }
    // One shared decoded `<li>Item</li>` node behind all eight authored occurrences.
    expect(nodes.size).toBe(1);
    expect(new Set(paths.Siblings).size).toBe(2);
    expect(paths["Branch:true"]).toHaveLength(1);
    expect(paths["Branch:true"]).not.toEqual(paths["Branch:false"]);
    // The trailing `<li>` renders with its template; the three rows render later through `For`.
    const [trailing, ...rows] = paths.Rows!;
    expect(rows).toHaveLength(3);
    expect(new Set(rows).size).toBe(1);
    expect(rows[0]).not.toBe(trailing);
    // The passed child is the Passed declaration's own occurrence, rendered by Card.
    expect(new Set(paths.Passed).size).toBe(2);
    expect(new Set(Object.values(paths).flat()).size).toBe(8);
    // Evaluation leaves the decoded module's wire bytes unchanged.
    expect(encodeToString(root)).toBe(wire);
  });

  test("off by default: the host gets no trailing occurrence argument", async () => {
    const { jsx } = await liOccurrences(false);
    expect(jsx.calls.length).toBeGreaterThan(0);
    expect(jsx.calls.every((hit) => hit.trailing.length === 0)).toBe(true);
  });

  test("the occurrence view copies only JSX paths and encodes to the same NF bytes", async () => {
    const { harness } = await liOccurrences(false);
    const recordView = harness.view;
    const root = recordView.project.files[0]!.module;
    const view = occurrenceRecordView(recordView);
    const viewRoot = view.project.files[0]!.module;
    expect(occurrenceRecordView(recordView)).toBe(view);
    expect(occurrenceRecordView(view)).toBe(view);
    expect(viewRoot).not.toBe(root);
    expect(viewRoot.id).toBe(root.id);
    expect(encodeToString(viewRoot)).toBe(encodeToString(root));
    // A JSX-free statement (the import) stays the decoded object; module bodies are root children.
    expect(viewRoot.children[0]).toBe(root.children[0]);
    expect(view.modules[0]!.body).toEqual(viewRoot.children);
    expect(
      view.modules[0]!.body.every((statement, index) => statement === viewRoot.children[index]),
    ).toBe(true);
  });
});

describe("relaxed regex literals", () => {
  test("a static attribute holds a fresh realm RegExp per render; dynamic positions re-evaluate", async () => {
    const harness = await relaxedHarness(
      `
      export function Grey(props: { name: string }) {
        const RegExp = "shadowed";
        return (
          <p pattern={/a+/i} title={/Grey_-_(\\d+)/.exec(props.name)?.[1]}>
            {/x/.test(props.name) ? RegExp : "-"}
          </p>
        );
      }
    `,
      {},
    );
    const first = harness.invoke("Grey", { name: "Grey_-_42x" }) as Rendered;
    const second = harness.invoke("Grey", { name: "Grey_-_42x" }) as Rendered;
    const pattern = staticValue(attr(first, "pattern"));
    expect(pattern).toBeInstanceOf(RegExp);
    expect([(pattern as RegExp).source, (pattern as RegExp).flags]).toEqual(["a+", "i"]);
    expect(staticValue(attr(second, "pattern"))).not.toBe(pattern);
    expect(dynamic(attr(first, "title")).read()).toBe("42");
    expect(dynamic(first.children[0]).read()).toBe("shadowed");
  });
});
