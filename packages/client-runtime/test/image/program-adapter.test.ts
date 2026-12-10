// @vitest-environment jsdom
/**
 * The program client JSX projection (`createClientInterpreterJsxHost`)
 * on the page's Solid runtime, driven with the classified values the shared
 * evaluator hands it. Native parity of the same mechanics runs in Chrome
 * (`program-constructs.test.ts`).
 */
import * as solid from "solid-js";
import * as solidWeb from "@solidjs/web";
import { createMemo, createRoot, createSignal, flush, isPending, Loading } from "solid-js";
import { afterEach, describe, expect, it } from "vitest";

import {
  createClientInterpreterJsxHost,
  clientSolidWebOf,
  type ClientSolidWeb,
} from "@karst/client-runtime/shared-client-adapter";
import {
  isInterpreterHostAbort,
  type RelaxedJsxProp,
  type RelaxedJsxValue,
} from "@karst/nf-interpreter/evaluator";

const LIBRARY = Object.freeze({ ...solidWeb, ...solid }) as unknown as Readonly<
  Record<string, unknown>
>;

function web(): ClientSolidWeb {
  const bound = clientSolidWebOf(LIBRARY);
  if (!bound.ok) throw new Error(JSON.stringify(bound.diagnostic));
  return bound.web;
}

const literal = (value: unknown): RelaxedJsxValue => ({
  kind: "static",
  value,
  scoped: false,
  literal: true,
});
const dynamic = (read: () => unknown): RelaxedJsxValue => ({
  kind: "dynamic",
  read,
  scoped: false,
});
const attr = (name: string, value: RelaxedJsxValue): RelaxedJsxProp => ({
  kind: "attr",
  name,
  value,
});
/** An evaluator split of one `style={{…}}` / `class={{…}}` member (babel `_styleProperty` / `_classProperty`). */
const split = (
  property: "style" | "class",
  key: string,
  value: RelaxedJsxValue,
): RelaxedJsxProp => ({ kind: "attr", name: key, value, property });

const disposers: (() => void)[] = [];
afterEach(() => {
  for (const dispose of disposers.splice(0)) dispose();
  flush();
});

function inRoot<T>(run: () => T): T {
  return createRoot((dispose) => {
    disposers.push(dispose);
    return run();
  });
}

describe("Program client JSX projection", () => {
  it("writes split class/style members with one effect entry per key", () => {
    const calls: [string, unknown][] = [];
    const base = web();
    const spied: ClientSolidWeb = {
      ...base,
      setStyleProperty: (node, name, value) => {
        calls.push([`style:${name}`, value]);
        base.setStyleProperty(node, name, value);
      },
    };
    const { host } = createClientInterpreterJsxHost(spied, new Set());
    const [color, setColor] = createSignal("red");
    const [active, setActive] = createSignal<unknown>(1);
    const el = inRoot(() =>
      host.element(
        "div",
        [
          attr("class", literal("base")),
          split(
            "style",
            "color",
            dynamic(() => color()),
          ),
          split("style", "width", literal("1px")),
          split(
            "class",
            "active",
            dynamic(() => active()),
          ),
          split("class", "fixed", literal(0)),
        ],
        [],
        true,
      ),
    ) as HTMLElement;
    flush();
    expect(el.outerHTML).toBe('<div class="base active" style="width: 1px; color: red;"></div>');
    calls.length = 0;
    const toggles: string[] = [];
    const toggle = el.classList.toggle.bind(el.classList);
    el.classList.toggle = (token: string, force?: boolean) => {
      toggles.push(`${token}:${String(force)}`);
      return toggle(token, force);
    };

    setColor("blue");
    flush();
    // Only the changed key is written; the class key does not re-apply.
    expect(calls).toEqual([["style:color", "blue"]]);
    expect(toggles).toEqual([]);

    // A class member toggles on its boolean value: a changed truthy value writes nothing.
    setActive(2);
    flush();
    expect(toggles).toEqual([]);
    setActive(0);
    flush();
    expect(toggles).toEqual(["active:false"]);
    expect(calls).toEqual([["style:color", "blue"]]);
    expect(el.outerHTML).toBe('<div class="base" style="width: 1px; color: blue;"></div>');
  });

  it("builds a skeleton once per static shape and binds every clone independently", () => {
    const projection = createClientInterpreterJsxHost(web(), new Set());
    const { host } = projection;
    const [label, setLabel] = createSignal("a");
    const row = (text: string, name: () => unknown) => {
      // `<li class="row"><b>{text}</b> {name()}</li>`: the `<b>` is template content.
      const bold = host.element("b", [], [literal(text)], false);
      return host.element(
        "li",
        [attr("class", literal("row"))],
        [
          { kind: "static", value: bold, scoped: false, literal: false, jsx: true },
          literal(" "),
          dynamic(name),
        ],
        true,
      ) as HTMLElement;
    };
    const first = inRoot(() => row("x", () => label()));
    const second = inRoot(() => row("x", () => `${label()}!`));
    const third = inRoot(() => row("y", () => label()));
    flush();
    expect(projection.unplaced()).toBe(0);
    expect(projection.templates).toEqual({ built: 2, cloned: 3 });
    expect(first.outerHTML).toBe('<li class="row"><b>x</b> <!--$-->a<!--/--></li>');
    expect(second.outerHTML).toBe('<li class="row"><b>x</b> <!--$-->a!<!--/--></li>');
    expect(third.outerHTML).toBe('<li class="row"><b>y</b> <!--$-->a<!--/--></li>');
    expect(first.firstChild).not.toBe(second.firstChild);
    setLabel("b");
    flush();
    expect([first.textContent, second.textContent, third.textContent]).toEqual([
      "x b",
      "x b!",
      "y b",
    ]);
  });

  it("claims a[href] / form[action] after their initial attributes, as compiled output does", () => {
    const claims: string[] = [];
    const owners: unknown[] = [];
    const spied: ClientSolidWeb = {
      ...web(),
      claimElement: (node, owner) => {
        claims.push(`${node.id}:${node.getAttribute("href") ?? node.getAttribute("action")}`);
        owners.push(owner);
      },
    };
    const { host } = createClientInterpreterJsxHost(spied, new Set());
    const [n, setN] = createSignal(1);
    const created = inRoot(() => {
      const owner = solid.getOwner();
      const a1 = host.element(
        "a",
        [attr("id", literal("a1")), attr("href", literal("/x"))],
        [],
        false,
      );
      const a2 = host.element(
        "a",
        [
          attr("id", literal("a2")),
          attr(
            "href",
            dynamic(() => `/n/${n()}`),
          ),
        ],
        [],
        false,
      );
      const f1 = host.element(
        "form",
        [attr("id", literal("f1")), attr("action", literal("/go"))],
        [],
        false,
      );
      const el = host.element(
        "div",
        [],
        [a1, a2, f1].map(
          (child) =>
            ({ kind: "static", value: child, scoped: false, literal: false, jsx: true }) as const,
        ),
        true,
      );
      return { el, owner };
    });
    flush();
    // Without bindings: claimed by a creation op, after the baked attributes. With bindings: the
    // binding effect's last write, after `href` applied, under the creation owner (`_o$`).
    expect(claims).toEqual(["a1:/x", "f1:/go", "a2:/n/1"]);
    expect(owners).toEqual([undefined, undefined, created.owner]);
    setN(2);
    flush();
    // `claimElement` is once per element; a rerun only repeats the call.
    expect(claims.at(-1)).toBe("a2:/n/2");
  });

  it("treats lowercase and namespaced on* names as attributes, not handlers", () => {
    const { host } = createClientInterpreterJsxHost(web(), new Set());
    const el = inRoot(() =>
      host.element(
        "button",
        [attr("onclick", literal("return 1")), attr("on:ping", literal("p"))],
        [],
        true,
      ),
    ) as HTMLElement & Record<string, unknown>;
    flush();
    // `click` is delegated and unregistered: binding it as an event would refuse KST_PROGRAM_CLIENT_RENDER_REFUSED.
    expect(el.outerHTML).toBe('<button onclick="return 1" on:ping="p"></button>');
    expect(el["$$click"]).toBeUndefined();
  });

  it("refuses a delegated event the program did not register at load", () => {
    const { host } = createClientInterpreterJsxHost(web(), new Set(["input"]));
    let refused: unknown;
    try {
      inRoot(() =>
        host.element(
          "button",
          [
            attr(
              "onClick",
              literal(() => undefined),
            ),
          ],
          [],
          true,
        ),
      );
    } catch (error) {
      refused = error;
    }
    expect(isInterpreterHostAbort(refused)).toBe(true);
    expect(refused).toMatchObject({
      code: "KST_PROGRAM_CLIENT_RENDER_REFUSED",
      fault: "system",
      repair: { id: "report-system-fault", params: { reason: "adapter-invariant" } },
    });
  });
});

describe("held writes (Solid 2.0.0 #4872, as compiled grouped effects)", () => {
  const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

  /** `<div><input value={q()} /><ul class={{ stale: isPending(results) }}>{list}</ul></div>`. */
  async function typeMug(sanitize: (value: string) => string = (value) => value) {
    const { host } = createClientInterpreterJsxHost(web(), new Set());
    const [q, setQ] = createSignal("");
    const results = createMemo(() => {
      const text = q();
      if (!text) return [] as string[];
      return new Promise<string[]>((resolve) => setTimeout(() => resolve([`${text}-1`]), 50));
    });
    const root = inRoot(() => {
      const input = host.element(
        "input",
        [
          attr(
            "value",
            dynamic(() => q()),
          ),
        ],
        [],
        false,
      );
      const list = solid.createComponent(Loading, {
        fallback: "…",
        get children() {
          return results().join(",");
        },
      });
      const ul = host.element(
        "ul",
        [
          split(
            "class",
            "stale",
            dynamic(() => isPending(results)),
          ),
        ],
        [{ kind: "static", value: list, scoped: false, literal: false }],
        false,
      );
      return host.element(
        "div",
        [],
        [
          { kind: "static", value: input, scoped: false, literal: false, jsx: true },
          { kind: "static", value: ul, scoped: false, literal: false, jsx: true },
        ],
        true,
      ) as HTMLElement;
    });
    document.body.append(root);
    flush();
    const field = root.querySelector("input")!;
    const seen: string[] = [];
    for (const ch of "mug") {
      field.value += ch;
      setQ(sanitize(field.value));
      flush();
      await tick(10);
      flush();
      seen.push(field.value);
    }
    return { root, field, seen };
  }

  it("a sibling's re-run during the hold keeps every typed character", async () => {
    const { root, field, seen } = await typeMug();
    expect(seen).toEqual(["m", "mu", "mug"]);
    await tick(80);
    flush();
    expect(field.value).toBe("mug");
    expect(root.querySelector("ul")!.textContent).toBe("mug-1");
    root.remove();
  });

  it("the hold's landing writes the bound value over the typed text", async () => {
    const { root, field, seen } = await typeMug((value) => value.toUpperCase());
    expect(seen).toEqual(["m", "mu", "mug"]);
    await tick(80);
    flush();
    expect(field.value).toBe("MUG");
    root.remove();
  });
});
