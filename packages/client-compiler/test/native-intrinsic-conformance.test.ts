/**
 * Native intrinsic parity proof.
 *
 * Installed JSX declarations select the accepted surface below. The behavior fixture then follows
 * normalize -> canonical print/reparse -> client emit/boot and is compared with the exact stock
 * Solid JSX backend in real Chrome.
 */
import type { JSX } from "@solidjs/web";
import { deepEqualNode, type NormNode, NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";
import { normalizeProjectModules, printProject } from "@karst/nf-transform";
import type { Page } from "playwright";
import { describe, expect, it } from "vitest";

import {
  nativeProjectFor,
  parity,
  runNativeBrowserDifferential,
  texts,
} from "./native-browser-differential";
import { NATIVE_INTRINSIC_SOURCE } from "./native-intrinsic-fixture";

type ButtonProps = JSX.IntrinsicElements["button"];
type SvgProps = JSX.IntrinsicElements["svg"];
type ForeignObjectProps = JSX.IntrinsicElements["foreignObject"];
type TextareaProps = JSX.IntrinsicElements["textarea"];

const PIN_VALID_BUTTONS = [
  { disabled: false },
  { disabled: true },
  { disabled: undefined },
  { onClick: (event) => event.currentTarget.disabled },
  { ref: (element) => element.disabled },
] satisfies readonly ButtonProps[];
const PIN_VALID_SVG = { viewBox: "0 0 10 10" } satisfies SvgProps;
const PIN_VALID_FOREIGN_OBJECT = {
  x: "1",
  y: "1",
  width: "8",
  height: "8",
} satisfies ForeignObjectProps;
const PIN_VALID_PROPERTY = { "prop:selectionStart": 1 } satisfies TextareaProps;

// @ts-expect-error native disabled is boolean/removal, not the string "false".
const PIN_INVALID_BOOLEAN: ButtonProps = { disabled: "false" };
// @ts-expect-error a keyboard-event handler is not a native button click handler.
const PIN_INVALID_HANDLER: ButtonProps = { onClick: (_event: KeyboardEvent) => undefined };
// @ts-expect-error a button ref receives HTMLButtonElement, not SVGSVGElement.
const PIN_INVALID_REF: ButtonProps = { ref: (_element: SVGSVGElement) => undefined };
// @ts-expect-error SVG camel-case attribute spelling is identity-bearing at the installed pin.
const PIN_INVALID_SVG_CASE: SvgProps = { viewbox: "0 0 10 10" };
// @ts-expect-error selectionStart is the installed writable property; made-up properties refuse.
const PIN_INVALID_PROPERTY: TextareaProps = { "prop:notAProperty": 1 };

const VEHICLE = Object.freeze({
  catalogRecords: NO_CATALOG_RECORDS_V1,
  admitsVehicleSpecifier: () => true,
});

function elementTags(root: NormNode): string[] {
  const tags: string[] = [];
  const visit = (node: NormNode): void => {
    if (node.kind === "Element") tags.push(node.atoms[0]!);
    for (const child of node.children) visit(child);
  };
  visit(root);
  return tags;
}

interface BooleanObservation {
  readonly property: boolean;
  readonly attribute: string | null;
}

async function observe(page: Page) {
  const read = () =>
    page.evaluate(() => {
      const booleanAt = (id: string): BooleanObservation => {
        const element = document.querySelector<HTMLButtonElement>(`#${id}`);
        if (element === null) throw new Error(`missing #${id}`);
        return { property: element.disabled, attribute: element.getAttribute("disabled") };
      };
      const svg = document.querySelector<SVGSVGElement>("#svg-root");
      const foreignObject = document.querySelector<SVGForeignObjectElement>("#foreign-object");
      const foreignHtml = document.querySelector<HTMLElement>("#foreign-html");
      const callbackRef = document.querySelector<HTMLButtonElement>("#callback-ref");
      const strings = document.querySelector<HTMLElement>("#string-values");
      const property = document.querySelector<HTMLTextAreaElement>("#property-value");
      return {
        literalFalse: booleanAt("literal-false"),
        literalTrue: booleanAt("literal-true"),
        signal: booleanAt("signal-disabled"),
        memo: booleanAt("memo-disabled"),
        helper: booleanAt("helper-disabled"),
        dataState: strings?.getAttribute("data-state") ?? null,
        ariaHidden: strings?.getAttribute("aria-hidden") ?? null,
        stringText: strings?.textContent ?? null,
        selectionStart: property?.selectionStart ?? null,
        eventLog: document.querySelector("#event-log")?.textContent ?? null,
        rootTitle: document.querySelector("#native-root")?.getAttribute("title") ?? null,
        literalTitle: document.querySelector("#literal-title")?.getAttribute("title") ?? null,
        namedTitle: document.querySelector("#named-title")?.getAttribute("title") ?? null,
        svgNamespace: svg?.namespaceURI ?? null,
        svgViewBox: svg?.getAttribute("viewBox") ?? null,
        svgLowerViewbox: svg?.getAttribute("viewbox") ?? null,
        foreignObjectNamespace: foreignObject?.namespaceURI ?? null,
        foreignHtmlNamespace: foreignHtml?.namespaceURI ?? null,
        callbackRefTag: callbackRef?.dataset.refTag ?? null,
        callbackRefActual: callbackRef?.dataset.refActual ?? null,
        callbackRefConnected: callbackRef?.dataset.refConnected ?? null,
      };
    });

  const initial = await read();
  await page.locator("#variable-ref").click();
  const namedEvent = await read();
  await page.locator("#inline-event").click();
  const inlineEvent = await read();
  await page.locator("#toggle-disabled").click();
  const disabled = await read();
  await page.locator("#toggle-disabled").click();
  const removedAgain = await read();
  await page.locator("#update-strings").click();
  const stringsUpdated = await read();
  await page.locator("#remove-strings").click();
  const stringsRemoved = await read();
  return {
    initial,
    namedEvent,
    inlineEvent,
    disabled,
    removedAgain,
    stringsUpdated,
    stringsRemoved,
  };
}

describe("native intrinsic parity", () => {
  it("takes valid and invalid native forms from the exact installed Solid declarations", () => {
    expect(PIN_VALID_BUTTONS).toHaveLength(5);
    expect(PIN_VALID_SVG.viewBox).toBe("0 0 10 10");
    expect(PIN_VALID_FOREIGN_OBJECT.width).toBe("8");
    expect(PIN_VALID_PROPERTY["prop:selectionStart"]).toBe(1);
    expect(PIN_INVALID_BOOLEAN.disabled).toBe("false");
    expect(PIN_INVALID_HANDLER.onClick).toBeTypeOf("function");
    expect(PIN_INVALID_REF.ref).toBeTypeOf("function");
    expect(PIN_INVALID_SVG_CASE).toEqual({ viewbox: "0 0 10 10" });
    expect(PIN_INVALID_PROPERTY).toEqual({ "prop:notAProperty": 1 });
  });

  it("preserves the representative matrix through canonical print and reparse", async () => {
    const admitted = await nativeProjectFor(NATIVE_INTRINSIC_SOURCE);
    const tags = elementTags(admitted.files[0]!.nf);
    expect(tags).toEqual(expect.arrayContaining(["main", "button", "svg", "foreignObject", "div"]));
    expect(tags.some((tag) => tag.startsWith("html:"))).toBe(false);
    const printed = printProject(admitted);
    expect(printed).toHaveLength(1);
    expect(printed[0]!.text).toContain('viewBox="0 0 10 10"');
    expect(printed[0]!.text).toContain("<foreignObject");
    expect(printed[0]!.text).toContain("prop:selectionStart={selectionStart()}");

    const reparsed = await normalizeProjectModules(
      printed.map(({ path, text }) => ({ path, source: text })),
      VEHICLE,
    );
    expect(reparsed.files[0]!.nf.id).toBe(admitted.files[0]!.nf.id);
    expect(deepEqualNode(reparsed.files[0]!.nf, admitted.files[0]!.nf)).toBe(true);
    expect(printProject(reparsed)).toEqual(printed);
  });

  it("matches exact-pin stock Solid for namespace, values, events, refs, and reactivity", async () => {
    const observed = await runNativeBrowserDifferential({
      source: NATIVE_INTRINSIC_SOURCE,
      projectId: "ai7-native-intrinsics",
      observe,
    });
    expect(observed.errors).toEqual([]);

    expect(observed.emitted.initial.literalFalse).toEqual({ property: false, attribute: null });
    expect(observed.emitted.initial.literalTrue).toEqual({ property: true, attribute: "" });
    for (const key of ["signal", "memo", "helper"] as const) {
      expect(observed.emitted.initial[key], key).toEqual({ property: false, attribute: null });
      expect(observed.emitted.disabled[key], key).toEqual({ property: true, attribute: "" });
      expect(observed.emitted.removedAgain[key], key).toEqual({ property: false, attribute: null });
    }
    expect(observed.emitted.initial.dataState).toBe("false");
    expect(observed.emitted.initial.ariaHidden).toBe("false");
    expect(observed.emitted.stringsUpdated.dataState).toBe("true");
    expect(observed.emitted.stringsUpdated.ariaHidden).toBe("true");
    expect(observed.emitted.stringsRemoved.dataState).toBe(null);
    expect(observed.emitted.stringsRemoved.ariaHidden).toBe(null);
    expect(observed.emitted.stringsRemoved.stringText).toBe("removed");
    expect(observed.emitted.initial.selectionStart).toBe(1);
    expect(observed.emitted.disabled.selectionStart).toBe(2);
    expect(observed.emitted.removedAgain.selectionStart).toBe(1);

    expect(observed.emitted.initial.eventLog).toBe("none");
    expect(observed.emitted.namedEvent.eventLog).toBe("named:click:BUTTON:0:1:true:true");
    expect(observed.emitted.inlineEvent.eventLog).toBe("inline:click:BUTTON:0:1:true:true");
    expect(observed.emitted.initial.callbackRefTag).toBe("BUTTON");
    expect(observed.emitted.initial.callbackRefActual).toBe("true");
    expect(observed.emitted.initial.callbackRefConnected).toBe("false");

    expect(observed.emitted.initial.rootTitle).toBe("prop-default");
    expect(observed.emitted.initial.literalTitle).toBe("literal-value");
    expect(observed.emitted.initial.namedTitle).toBe("named-value");
    expect(observed.emitted.initial.svgNamespace).toBe("http://www.w3.org/2000/svg");
    expect(observed.emitted.initial.foreignObjectNamespace).toBe("http://www.w3.org/2000/svg");
    expect(observed.emitted.initial.foreignHtmlNamespace).toBe("http://www.w3.org/1999/xhtml");
    expect(observed.emitted.initial.svgViewBox).toBe("0 0 10 10");
    expect(observed.emitted.initial.svgLowerViewbox).toBe(null);

    expect(observed.emitted).toEqual(observed.stock);
  }, 30_000);
});

describe("module-scope JSX", () => {
  it("renders where a component reads it, under stock, ESM and interpreted clients", async () => {
    const source = `import { createSignal } from "solid-js";
const [count, setCount] = createSignal(0);
const header = <h1 id="header">Title</h1>;
const parts = { footer: <p id="footer">End</p> };
const rows = ["a", "b"].map((label) => <li id={"row-" + label}>{label}</li>);
const bump = <button id="bump" onClick={() => setCount(count() + 1)}>+</button>;
const items = [{ id: "x", icon: <i id="icon">I</i> }];
const ids = items.map((item) => item.id);
const label = "ids:" + ids.join(",");
export function App() {
  return <main>{header}<ul>{rows}</ul>{parts.footer}{bump}<span id="count">{count()}</span><span id="ids">{label}</span>{items[0].icon}</main>;
}`;
    const observe = async (page: Page) => {
      const initial = await texts(page);
      await page.locator("#bump").click();
      await page.locator("#count").getByText("1", { exact: true }).waitFor();
      return { initial, clicked: await texts(page) };
    };
    const observed = await parity({ source, projectId: "module-scope-jsx", observe });
    expect(observed.initial).toMatchObject({
      header: "Title",
      "row-a": "a",
      "row-b": "b",
      footer: "End",
      count: "0",
      ids: "ids:x",
      icon: "I",
    });
    expect(observed.clicked.count).toBe("1");
  }, 60_000);
});
