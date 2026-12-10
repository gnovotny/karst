/**
 * A small native class/style pin matrix.
 *
 * The declarations below are evidence about the installed @solidjs/web pin. The browser case
 * goes through normalize -> client input -> emitRevision -> bootClientRevision and then observes
 * the emitted module in Chrome. Keeping the two arms in one fixture makes a runtime tolerance
 * (for example, nullish style removal) visibly different from an authored type admission.
 */
import type { Page } from "playwright";
import type { JSX } from "@solidjs/web";
import { describe, expect, it } from "vitest";

import { nativeInputFor, runNativeBrowserDifferential } from "./native-browser-differential";

type DivProps = JSX.IntrinsicElements["div"];
type DivClass = DivProps["class"];
type DivStyle = DivProps["style"];

// These are intentionally declarations rather than runtime casts. The test file is included by
// packages/client-compiler/tsconfig.json, so the @ts-expect-error rows are checked by the pinned
// TypeScript compiler during the package typecheck.
const PIN_CLASS_VALUES: readonly DivClass[] = [
  "p-4 text-sm",
  { "p-4 text-sm": true, "opacity-50": false },
  7,
  true,
  false,
  null,
  undefined,
  ["array-token", { "array-active": true }, ["nested-token", false]],
];
const PIN_STYLE_VALUES: readonly DivStyle[] = [
  "color: red; --gap: 8px",
  {
    margin: "0",
    "margin-left": "8px",
    "line-height": 1.25,
    opacity: 0,
    "--gap": 8,
  },
  false,
  undefined,
];
// @ts-expect-error ClassValue's object entries are booleans, never class strings.
const INVALID_CLASS_ENTRY: DivClass = { "p-4": "yes" };
// @ts-expect-error CSSProperties uses CSS property spelling; camelCase is not the pinned surface.
const INVALID_STYLE_ENTRY: DivStyle = { backgroundColor: "red" };
// @ts-expect-error CSSProperties values are string/number/undefined, not booleans.
const INVALID_STYLE_VALUE: DivStyle = { "background-color": true };
// @ts-expect-error Unit-bearing properties do not accept arbitrary numbers at this pin.
const INVALID_STYLE_WIDTH: DivStyle = { width: 2 };

const DEF = "app/main.tsx#App";

const SOURCE = `import { createSignal } from "solid-js";

function cn(...values) {
  return values.filter(Boolean).join(" ");
}

export function App(props: { class?: string }) {
  const [active, setActive] = createSignal(false);
  const [mode, setMode] = createSignal("object");
  const [shown, setShown] = createSignal(true);
  const [color, setColor] = createSignal("red");
  const [pointer, setPointer] = createSignal("auto");

  // Zero-argument helpers deliberately read signals internally. They must remain ordinary calls,
  // with Solid owning their dependency tracking, rather than being evaluated during admission.
  function classObject() {
    return {
      "base common": true,
      "active common": active(),
      "gone common": !active(),
    };
  }
  function makeStyle() {
    console.log("ai4:makeStyle");
    return {
      "background-color": color(),
      "--gap": 8,
      margin: "0",
      "margin-left": active() ? "8px" : undefined,
      "pointer-events": pointer(),
    };
  }
  function styleValue() {
    return \`color: \${color()}; --gap: 4px\`;
  }
  const makeTitle = () => color();
  const isHidden = () => active();
  const namedStyle = { color: color() };
  const namedClass = { "named-once": active() };

  return <section>
    {shown() && <div
      id="probe"
      className={mode() === "object" ? classObject() : cn("base", active() && "active", props.class)}
      style={mode() === "object" ? makeStyle() : styleValue()}
    >value</div>}
    <div id="array-class" class={["array-token", { "array-active": active() }, "array common", active() ? [true, 2, 0, ["nested-token", false, null, undefined]] : undefined]}>array</div>
    <div id="scalar-class" class={active() ? true : 2}>scalar</div>
    <div id="false-class" class={active() ? "removable" : false}>false</div>
    <div id="null-class" class={active() ? { nullable: true } : null}>null</div>
    <div id="direct-style" title={makeTitle()} hidden={isHidden()} style={makeStyle()}>direct</div>
    <div id="named-once" class={namedClass} style={namedStyle}>named</div>
    <div id="order-a" style={{ margin: "0", "margin-left": "8px" }}>order-a</div>
    <div id="order-b" style={{ "margin-left": "8px", margin: "0" }}>order-b</div>
    <span id="toggle-active" onClick={() => setActive((value) => !value)}>active</span>
    <span id="toggle-mode" onClick={() => setMode((value) => value === "object" ? "string" : "object")}>mode</span>
    <span id="change-color" onClick={() => setColor("blue")}>color</span>
    <span id="change-pointer" onClick={() => setPointer("none")}>pointer</span>
    <span id="hide" onClick={() => setShown(false)}>hide</span>
  </section>;
}
`;

const CLASS_SOURCE = `export function App() { return <div class={{ "p-4 text-sm": true }} />; }\n`;
const CLASS_NAME_SOURCE = `export function App() { return <div className={{ "p-4 text-sm": true }} />; }\n`;
const STYLE_ORDER_A = `export function App() { return <div style={{ margin: "0", "margin-left": "8px" }} />; }\n`;
const STYLE_ORDER_B = `export function App() { return <div style={{ "margin-left": "8px", margin: "0" }} />; }\n`;

function stockBaselineSource(source: string): string {
  // Match the complete authored expression structure; only Karst's input-only alias differs.
  return source.replace("      className={", "      class={");
}

async function observeMountedPage(page: Page, helperCalls: () => number) {
  const read = async () => ({
    ...(await page.evaluate(() => {
      const node = document.querySelector<HTMLElement>("#probe");
      const arrayClass = document.querySelector<HTMLElement>("#array-class");
      const nullClass = document.querySelector<HTMLElement>("#null-class");
      const direct = document.querySelector<HTMLElement>("#direct-style");
      const orderA = document.querySelector<HTMLElement>("#order-a");
      const orderB = document.querySelector<HTMLElement>("#order-b");
      return {
        className: node?.getAttribute("class") ?? null,
        // The stored `className` alias never reaches the DOM as an attribute.
        classNameAttribute: node?.getAttribute("classname") ?? null,
        style: node?.getAttribute("style") ?? null,
        background: node?.style.getPropertyValue("background-color") ?? null,
        gap: node?.style.getPropertyValue("--gap") ?? null,
        marginLeft: node?.style.getPropertyValue("margin-left") ?? null,
        pointerEvents: node?.style.getPropertyValue("pointer-events") ?? null,
        arrayClassName: arrayClass?.getAttribute("class") ?? null,
        scalarClassName: document.querySelector("#scalar-class")?.getAttribute("class") ?? null,
        falseClassName: document.querySelector("#false-class")?.getAttribute("class") ?? null,
        nullClassName: nullClass?.getAttribute("class") ?? null,
        directBackground: direct?.style.getPropertyValue("background-color") ?? null,
        directGap: direct?.style.getPropertyValue("--gap") ?? null,
        directTitle: direct?.title ?? null,
        directHidden: direct?.hidden ?? null,
        namedColor: document.querySelector<HTMLElement>("#named-once")?.style.color ?? null,
        namedClass: document.querySelector("#named-once")?.getAttribute("class") ?? null,
        orderAMarginLeft: orderA?.style.getPropertyValue("margin-left") ?? null,
        orderBMarginLeft: orderB?.style.getPropertyValue("margin-left") ?? null,
        exists: node !== null,
      };
    })),
    helperCalls: helperCalls(),
  });
  const initial = await read();
  await page.locator("#toggle-active").click();
  const active = await read();
  await page.locator("#toggle-active").click();
  const inactiveAgain = await read();
  await page.locator("#change-color").click();
  const blue = await read();
  await page.locator("#change-pointer").click();
  const pointer = await read();
  await page.locator("#toggle-mode").click();
  const stringMode = await read();
  await page.locator("#toggle-mode").click();
  const objectMode = await read();
  await page.locator("#hide").click();
  const removed = await read();
  return { initial, active, inactiveAgain, blue, pointer, stringMode, objectMode, removed };
}

async function browserObservation(source: string) {
  // This is focused emitted-browser evidence (normalize -> client input -> emit -> boot); the
  // Session/checker product admission trace remains a separate contract owned by the product tests.
  let helperCalls = 0;
  const observed = await runNativeBrowserDifferential({
    source,
    stockSource: stockBaselineSource(source),
    projectId: "ai4",
    configurePage: (page) => {
      page.on("console", (message) => {
        if (message.text() === "ai4:makeStyle") helperCalls += 1;
      });
    },
    observe: async (page) => {
      await page.locator("#probe").waitFor({ state: "attached", timeout: 2_000 });
      return observeMountedPage(page, () => helperCalls);
    },
    beforeStockObservation: () => {
      helperCalls = 0;
    },
  });
  return { ...observed.emitted, stock: observed.stock, errors: observed.errors };
}

describe("native Solid class/style pin", () => {
  it("records the exact installed declaration forms and keeps runtime tolerance separate", () => {
    expect(PIN_CLASS_VALUES).toHaveLength(8);
    expect(PIN_STYLE_VALUES).toHaveLength(4);
    expect(INVALID_CLASS_ENTRY).toEqual({ "p-4": "yes" });
    expect(INVALID_STYLE_ENTRY).toEqual({ backgroundColor: "red" });
    expect(INVALID_STYLE_VALUE).toEqual({ "background-color": true });
    expect(INVALID_STYLE_WIDTH).toEqual({ width: 2 });
  });

  it("normalizes className as class and keeps style entry order identity-bearing", async () => {
    const classInput = await nativeInputFor(CLASS_SOURCE, "ai4");
    const classNameInput = await nativeInputFor(CLASS_NAME_SOURCE, "ai4");
    const classDecl = classInput.declarations.find((decl) => decl.def === DEF);
    const classNameDecl = classNameInput.declarations.find((decl) => decl.def === DEF);
    expect(classDecl?.source).toBe(classNameDecl?.source);

    const ordered = (await nativeInputFor(STYLE_ORDER_A, "ai4")).declarations.find(
      (decl) => decl.def === DEF,
    );
    const reversed = (await nativeInputFor(STYLE_ORDER_B, "ai4")).declarations.find(
      (decl) => decl.def === DEF,
    );
    if (ordered === undefined || reversed === undefined)
      throw new Error("style declaration missing");
    expect(ordered.source).toContain('margin: "0"');
    expect(ordered.source.indexOf('margin: "0"')).toBeLessThan(
      ordered.source.indexOf('"margin-left": "8px"'),
    );
    expect(reversed.source.indexOf('"margin-left": "8px"')).toBeLessThan(
      reversed.source.indexOf('margin: "0"'),
    );
    expect(ordered.source).not.toBe(reversed.source);
  });

  it("runs the emitted module through real client boot and compares native browser semantics", async () => {
    const observed = await browserObservation(SOURCE);
    expect(observed.errors).toEqual([]);
    expect(observed.initial.exists).toBe(true);
    expect(observed.initial.className).toContain("base");
    expect(observed.initial.className).toContain("common");
    expect(observed.initial.className).toContain("gone");
    expect(observed.initial.className).not.toContain("active");
    expect(observed.initial.classNameAttribute).toBe(null);
    expect(observed.active.classNameAttribute).toBe(null);
    expect(observed.initial.background).toBe("red");
    expect(observed.initial.gap).toBe("8");
    expect(observed.initial.marginLeft).toBe("0px");
    expect(observed.initial.style).not.toContain("8px");
    expect(observed.initial.pointerEvents).toBe("auto");
    expect(observed.initial.arrayClassName).toContain("array-token");
    expect(observed.initial.arrayClassName).toContain("array");
    expect(observed.initial.arrayClassName).not.toContain("array-active");
    expect(observed.initial.scalarClassName).toBe("2");
    expect(observed.initial.falseClassName).toBe(null);
    expect(observed.initial.nullClassName).toBe(null);
    expect(observed.initial.directBackground).toBe("red");
    expect(observed.initial.directGap).toBe("8");
    expect(observed.initial.directTitle).toBe("red");
    expect(observed.initial.directHidden).toBe(false);
    expect(observed.initial.orderAMarginLeft).toBe("8px");
    expect(observed.initial.orderBMarginLeft).toBe("0px");

    expect(observed.active.className).toContain("active");
    expect(observed.active.className).not.toContain("gone");
    expect(observed.active.className).toContain("common");
    expect(observed.active.marginLeft).toBe("8px");
    expect(observed.active.directHidden).toBe(true);
    expect(observed.active.arrayClassName).toContain("array-active");
    expect(observed.active.arrayClassName?.split(" ")).toEqual(
      expect.arrayContaining(["2", "0", "nested-token"]),
    );
    expect(observed.active.arrayClassName?.split(" ")).not.toContain("true");
    expect(observed.active.scalarClassName).toBe(null);
    expect(observed.active.falseClassName).toBe("removable");
    expect(observed.active.nullClassName).toContain("nullable");
    expect(observed.inactiveAgain.className).toContain("gone");
    expect(observed.inactiveAgain.className).not.toContain("active");
    expect(observed.inactiveAgain.marginLeft).toBe("");
    expect(observed.inactiveAgain.directHidden).toBe(false);
    expect(observed.inactiveAgain.style).not.toContain("8px");
    expect(observed.inactiveAgain.arrayClassName).not.toContain("array-active");
    expect(observed.inactiveAgain.nullClassName).toBe(null);
    expect(observed.inactiveAgain.falseClassName).toBe(null);
    expect(observed.blue.background).toBe("blue");
    expect(observed.blue.directBackground).toBe("blue");
    expect(observed.blue.directTitle).toBe("blue");
    expect(observed.blue.namedColor).toBe("red");
    expect(observed.active.namedClass).toBe(null);
    expect(observed.pointer.pointerEvents).toBe("none");

    expect(observed.stringMode.className).toContain("base");
    expect(observed.stringMode.className).not.toContain("active");
    expect(observed.stringMode.gap).toBe("4px");
    expect(observed.objectMode.gap).toBe("8");
    expect(observed.objectMode.background).toBe("blue");
    expect(observed.removed.exists).toBe(false);

    // The same authored fixture through the stock pinned JSX backend must agree on the DOM
    // observations that establish class/style semantics. The Karst arm above additionally proves
    // the emitted boot path; this comparison keeps it from being a runtime-only oracle.
    for (const phase of [
      "initial",
      "active",
      "inactiveAgain",
      "blue",
      "pointer",
      "stringMode",
      "objectMode",
      "removed",
    ] as const) {
      expect(observed[phase], phase).toEqual(observed.stock[phase]);
    }
  }, 30_000);
});
