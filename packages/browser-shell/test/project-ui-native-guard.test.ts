// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import {
  UI_NATIVE_FRAME_ROOT_ID_V1,
  uiNativeSlotAddressV1,
  type UiPlanV1,
  type UiDeliveryRecordEnvelopeV1,
} from "@karst/atlas";
import { createUiNativeRecordGuard } from "../src/project-ui-native-guard";

const slot = {
  occurrence: {
    declarationSlot: "app.tsx#App",
    siteId: "editor",
    entryKey: "ui/server.js",
    kind: "site",
  },
  inputs: [
    { name: "label", channel: "string" },
    { name: "item", channel: "native-data" },
  ],
  key: "single",
} as unknown as UiPlanV1["slots"][number];
const baseAddress = uiNativeSlotAddressV1(slot);
const address = `${baseAddress}#${encodeURIComponent(baseAddress).replace(
  /%[0-9A-F]{2}/gu,
  (part) => part.toLowerCase(),
)}`;
const plan = { slots: [slot] } as unknown as UiPlanV1;

/** Solid's frame wire for one record: a `start` message, or a batch holding the keyed record. */
function wireMessage(
  type: string,
  key: string | null,
  fields: Record<string, unknown>,
): Record<string, unknown> {
  if (type === "start") return { type, ...fields };
  const value = { kind: "html", value: fields.html };
  switch (type) {
    case "html":
      return { r: { "": value } };
    case "fragment":
      return { r: { [`seg:${key}`]: value } };
    case "hole":
      return { r: { [`hole:${key}`]: value } };
    case "attr":
      return { r: { [`attr:${key}`]: { kind: "attrs", value: fields.attrs } } };
    case "slot":
      return { r: { [`slot:${key}`]: { kind: "slot", ...fields } } };
    case "reveal":
      return {
        r: Object.fromEntries(
          (fields.keys as readonly string[]).map((name) => [`seg:${name}:reveal`, true]),
        ),
      };
    case "complete":
      return { r: { ":complete": true } };
    case "error":
      return { r: { [key === null ? ":error" : `seg:${key}:error`]: fields.error } };
    default:
      throw new Error(`no wire form: ${type}`);
  }
}

function record(
  type: string,
  key: string | null,
  fields: Record<string, unknown> = {},
): Readonly<{
  payload: string;
  envelope: UiDeliveryRecordEnvelopeV1;
}> {
  const payload = JSON.stringify({
    id: UI_NATIVE_FRAME_ROOT_ID_V1,
    version: 1,
    ...wireMessage(type, key, fields),
  });
  return {
    payload,
    envelope: {
      nativeKind: type === "start" ? "start" : "records",
      address: null,
    } as UiDeliveryRecordEnvelopeV1,
  };
}

function guard(html = "") {
  const root = document.createElement("div");
  root.innerHTML = html;
  return { root, admission: createUiNativeRecordGuard(plan, root) };
}

describe("native record ownership guard", () => {
  it("refuses a clean record end while the native Frame is still open", () => {
    const open = guard().admission;
    const start = record("start", null);
    open.accept(start.payload, start.envelope);
    expect(() => open.closeRecords()).toThrow(/did not complete/);
    for (const closing of [
      record("complete", null),
      record("error", null, { error: { message: "x" } }),
    ]) {
      const closed = guard().admission;
      closed.accept(start.payload, start.envelope);
      closed.accept(closing.payload, closing.envelope);
      expect(() => closed.closeRecords()).not.toThrow();
    }
    const keyed = guard().admission;
    keyed.accept(start.payload, start.envelope);
    const keyedError = record("error", "seg", { error: { message: "x" } });
    keyed.accept(keyedError.payload, keyedError.envelope);
    expect(() => keyed.closeRecords()).toThrow(/did not complete/);
  });

  it("admits RC9's canonical static slot key in its slot record and HTML markers", () => {
    const staticSlot = { ...slot, inputs: [] };
    const staticPlan = { slots: [staticSlot] } as unknown as UiPlanV1;
    const admission = createUiNativeRecordGuard(staticPlan, document.createElement("div"));
    const nativeSlot = record("slot", address, { args: {} });
    const nativeHtml = record("html", null, {
      html: `<main><!--slot:${address}:start--><!--slot:${address}:end--></main>`,
    });
    expect(() => admission.accept(nativeSlot.payload, nativeSlot.envelope)).not.toThrow();
    expect(() => admission.accept(nativeHtml.payload, nativeHtml.envelope)).not.toThrow();
    for (const invalid of [baseAddress, `${baseAddress}#other`]) {
      const bad = record("slot", invalid, { args: {} });
      expect(() =>
        createUiNativeRecordGuard(staticPlan, document.createElement("div")).accept(
          bad.payload,
          bad.envelope,
        ),
      ).toThrow(/outside the admitted island map/);
    }
  });

  it("admits only paired plan slots in root, fragment, and hole HTML", () => {
    const admitted = guard().admission;
    const valid = `<!--slot:${address}:start--><p>server placeholder</p><!--slot:${address}:end-->`;
    const html = record("html", null, { html: valid });
    expect(() => admitted.accept(html.payload, html.envelope)).not.toThrow();
    for (const type of ["html", "fragment", "hole"] as const) {
      const key = type === "html" ? null : type === "fragment" ? "seg" : "lh:1";
      const unknown = record(type, key, {
        html: "<!--slot:unadmitted:start--><!--slot:unadmitted:end-->",
      });
      expect(() => guard().admission.accept(unknown.payload, unknown.envelope)).toThrow(
        /unadmitted/,
      );
      const unpaired = record(type, key, { html: `<!--slot:${address}:start-->` });
      expect(() => guard().admission.accept(unpaired.payload, unpaired.envelope)).toThrow(
        /unpaired/,
      );
    }
  });

  it("refuses an unadmitted HTML slot before any slot record can invoke it", () => {
    const native = record("html", null, { html: "<!--slot:alien:start--><!--slot:alien:end-->" });
    expect(() => guard().admission.accept(native.payload, native.envelope)).toThrow(
      expect.objectContaining({
        code: "KST_UI_SLOT_BINDING_MISMATCH_BEFORE_APPLY",
        reason: "slot-binding",
      }),
    );
  });

  it("checks the complete slot input set and each typed native channel", () => {
    const args = { label: "row", item: { $ref: `arg:${address}:item` } };
    const admitted = guard().admission;
    const good = record("slot", address, { args });
    expect(() => admitted.accept(good.payload, good.envelope)).not.toThrow();
    for (const invalid of [
      { label: "row" },
      { ...args, extra: true },
      { ...args, label: 5 },
      { ...args, item: { $ref: "arg:other:item" } },
      { ...args, item: { $frame: "other" } },
    ]) {
      const native = record("slot", address, { args: invalid });
      expect(() => guard().admission.accept(native.payload, native.envelope)).toThrow(
        /input|argument/,
      );
    }
    for (const channel of ["native-async", "native-reference"] as const) {
      const unsupported = { ...slot, inputs: [{ name: "item", channel }] };
      const unsupportedPlan = { slots: [unsupported] } as unknown as UiPlanV1;
      const native = record("slot", address, { args: { item: { $ref: `arg:${address}:item` } } });
      expect(() =>
        createUiNativeRecordGuard(unsupportedPlan, document.createElement("div")).accept(
          native.payload,
          native.envelope,
        ),
      ).toThrow(/channel/);
    }
  });

  it("accepts RC9's empty and percent-encoded entity keys while rejecting noncanonical escapes", () => {
    const entity = { ...slot, key: "entity" as const, entityKey: { input: "item", path: ["id"] } };
    const entityPlan = { slots: [entity] } as unknown as UiPlanV1;
    for (const key of ["s:", "s:a%3ab", "n:0"]) {
      const occurrence = `${baseAddress}#${key}`;
      const native = record("slot", occurrence, {
        args: { label: "row", item: { $ref: `arg:${occurrence}:item` } },
      });
      expect(() =>
        createUiNativeRecordGuard(entityPlan, document.createElement("div")).accept(
          native.payload,
          native.envelope,
        ),
      ).not.toThrow();
    }
    const malformed = `${baseAddress}#s:a%3Ab`;
    const native = record("slot", malformed, {
      args: { label: "row", item: { $ref: `arg:${malformed}:item` } },
    });
    expect(() =>
      createUiNativeRecordGuard(entityPlan, document.createElement("div")).accept(
        native.payload,
        native.envelope,
      ),
    ).toThrow(/outside the admitted island map/);
  });

  it("refuses attr and hole writes inside a live client slot", () => {
    const html = `<!--slot:${address}:start--><div data-lha="a"><!--lh:1--><!--lh:/1--></div><!--slot:${address}:end-->`;
    for (const native of [
      record("attr", "a", { attrs: " class=wrong" }),
      record("hole", "lh:1", { html: "<b>wrong</b>" }),
    ]) {
      expect(() => guard(html).admission.accept(native.payload, native.envelope)).toThrow(
        expect.objectContaining({
          code: "KST_UI_NATIVE_WRITE_IN_ISLAND_BEFORE_APPLY",
          reason: "protected-range",
        }),
      );
    }
  });

  it("holds unresolved attr and hole targets until later markup proves their ownership", () => {
    for (const native of [
      record("attr", "a", { attrs: " class=ready" }),
      record("hole", "lh:1", { html: "<b>ready</b>" }),
    ]) {
      const target = native.payload.includes('"attr:')
        ? "<div data-lha=a></div>"
        : "<!--lh:1--><!--lh:/1-->";
      const protectedMarkup = `<!--slot:${address}:start-->${target}<!--slot:${address}:end-->`;
      const rejected = guard().admission;
      rejected.accept(native.payload, native.envelope);
      const future = record("html", null, { html: protectedMarkup });
      expect(() => rejected.accept(future.payload, future.envelope)).toThrow(
        /pending native write/,
      );

      const accepted = guard();
      accepted.admission.accept(native.payload, native.envelope);
      const safe = record("html", null, { html: target });
      accepted.admission.accept(safe.payload, safe.envelope);
      accepted.root.innerHTML = target;
      expect(() => accepted.admission.complete()).not.toThrow();
    }
  });

  it("rejects an attr queued before a protected fragment introduces its target", () => {
    const admission = guard().admission;
    const pendingAttr = record("attr", "a", { attrs: " class=wrong" });
    admission.accept(pendingAttr.payload, pendingAttr.envelope);
    const fragment = record("fragment", "segment", {
      html: `<!--slot:${address}:start--><div data-lha="a"></div><!--slot:${address}:end-->`,
    });
    expect(() => admission.accept(fragment.payload, fragment.envelope)).toThrow(
      /pending native write/,
    );
  });

  it("refuses fragment and reveal targets inside a live island placeholder", () => {
    const protectedMarkup =
      `<!--slot:${address}:start--><template id="pl-segment"></template>` +
      `<!--pl-segment--><!--slot:${address}:end-->`;
    const fragment = record("fragment", "segment", { html: "<b>server</b>" });
    const reveal = record("reveal", null, { keys: ["segment"], fallback: false });
    for (const native of [fragment, reveal]) {
      expect(() =>
        guard(protectedMarkup).admission.accept(native.payload, native.envelope),
      ).toThrow(/client slot/);
    }
  });

  it("refuses an unresolved reveal when later markup places its placeholder in an island", () => {
    const admission = guard().admission;
    const reveal = record("reveal", null, { keys: ["segment"], fallback: false });
    admission.accept(reveal.payload, reveal.envelope);
    const protectedMarkup =
      `<!--slot:${address}:start--><template id="pl-segment"></template>` +
      `<!--pl-segment--><!--slot:${address}:end-->`;
    const html = record("html", null, { html: protectedMarkup });
    expect(() => admission.accept(html.payload, html.envelope)).toThrow(/pending native write/);
  });

  /** One wire batch holding several keyed records, as the sink flushes settled sections. */
  const batch = (r: Record<string, unknown>) => ({
    payload: JSON.stringify({ id: UI_NATIVE_FRAME_ROOT_ID_V1, version: 1, r }),
    envelope: { nativeKind: "records", address: null } as UiDeliveryRecordEnvelopeV1,
  });
  const html = (value: string) => ({ kind: "html", value });

  it("admits a reveal of a segment the sink inlined, which never has a placeholder", () => {
    const admission = guard("<main>inlined</main>").admission;
    const reveal = record("reveal", null, { keys: ["inlined"], fallback: false });
    admission.accept(reveal.payload, reveal.envelope);
    expect(() => admission.complete()).not.toThrow();
  });

  it("still requires a placeholder for a segment's own markup", () => {
    const admission = guard("<main></main>").admission;
    const fragment = record("fragment", "lost", { html: "<b>server</b>" });
    admission.accept(fragment.payload, fragment.envelope);
    expect(() => admission.complete()).toThrow(/never admitted/);
  });

  it("admits a nested section whose placeholder its own batch writes and reveals", () => {
    const admission = guard('<template id="pl-02"></template><!--pl-02-->').admission;
    const nested = batch({
      "seg:02": html('<p>outer</p><template id="pl-02000"></template><!--pl-02000-->'),
      "seg:02:reveal": true,
      "seg:02000": html("<p>inner</p>"),
      "seg:02000:reveal": true,
    });
    admission.accept(nested.payload, nested.envelope);
    // The Frame revealed both in one flush, so the nested placeholder is gone from the document.
    expect(() => admission.complete()).not.toThrow();
  });

  it("refuses a batch before it lands when its own markup puts its target in an island", () => {
    const { root, admission } = guard('<template id="pl-02"></template><!--pl-02-->');
    const before = root.innerHTML;
    const escaping = batch({
      "seg:02": html(
        `<!--slot:${address}:start--><template id="pl-9"></template><!--pl-9-->` +
          `<!--slot:${address}:end-->`,
      ),
      "seg:9": html("<b>server</b>"),
      "seg:9:reveal": true,
    });
    expect(() => admission.accept(escaping.payload, escaping.envelope)).toThrow(/client slot/);
    expect(root.innerHTML).toBe(before);
  });
});

describe("route-level native record guard", () => {
  const levelId = "trr1_0123456789abcdef0123456789abcdef:0123456789abcdef0123456789abcdef";
  const levelRecord = (
    type: string,
    key: string | null,
    fields: Record<string, unknown> = {},
    id = levelId,
  ) => {
    const payload = JSON.stringify({ id, version: 1, ...wireMessage(type, key, fields) });
    return {
      payload,
      envelope: {
        nativeKind: type === "start" ? "start" : "records",
        address: null,
      } as UiDeliveryRecordEnvelopeV1,
    };
  };
  const levelGuard = (slots: ReadonlySet<string> = new Set(), live?: ParentNode) =>
    createUiNativeRecordGuard(plan, document.createElement("div"), {
      frameId: levelId,
      slots,
      root: () => live,
    });

  it("admits only records addressed to the level Frame", () => {
    const own = levelRecord("start", null);
    expect(() => levelGuard().accept(own.payload, own.envelope)).not.toThrow();
    for (const id of [
      UI_NATIVE_FRAME_ROOT_ID_V1,
      "trr1_ffffffffffffffffffffffffffffffff:0123456789abcdef0123456789abcdef",
    ]) {
      const other = levelRecord("start", null, {}, id);
      expect(() => levelGuard().accept(other.payload, other.envelope)).toThrow(
        /differs from its admitted envelope/,
      );
    }
  });

  it("admits Router's children outlet without arguments and only this level's island slots", () => {
    const outlet = levelRecord("html", null, {
      html: "<section><!--slot:children:start--><!--slot:children:end--></section>",
    });
    const outletSlot = levelRecord("slot", "children", { args: {} });
    const guard = levelGuard();
    expect(() => guard.accept(outlet.payload, outlet.envelope)).not.toThrow();
    expect(() => guard.accept(outletSlot.payload, outletSlot.envelope)).not.toThrow();
    const outletArgs = levelRecord("slot", "children", { args: { x: 1 } });
    expect(() => levelGuard().accept(outletArgs.payload, outletArgs.envelope)).toThrow(
      /outlet takes no arguments/,
    );
    const island = levelRecord("slot", address, {
      args: { label: "row", item: { $ref: `arg:${address}:item` } },
    });
    expect(() => levelGuard().accept(island.payload, island.envelope)).toThrow(
      /outside the admitted island map/,
    );
    expect(() =>
      levelGuard(new Set([baseAddress])).accept(island.payload, island.envelope),
    ).not.toThrow();
  });

  it("checks targets against the delivery's own markup before Router mounts the level", () => {
    const markup = levelRecord("html", null, {
      html: `<div data-lha="own"></div><!--slot:children:start--><div data-lha="child"></div><!--slot:children:end-->`,
    });
    const guard = levelGuard();
    guard.accept(markup.payload, markup.envelope);
    const own = levelRecord("attr", "own", { attrs: " class=ok" });
    expect(() => guard.accept(own.payload, own.envelope)).not.toThrow();
    const child = levelRecord("attr", "child", { attrs: " class=wrong" });
    expect(() => guard.accept(child.payload, child.envelope)).toThrow(
      expect.objectContaining({
        code: "KST_UI_NATIVE_WRITE_IN_ISLAND_BEFORE_APPLY",
        reason: "protected-range",
      }),
    );
  });

  it("never reaches into a nested level Frame through the live boundary", () => {
    const live = document.createElement("div");
    live.innerHTML = `<div data-fid="trr1_nested"><div data-lha="nested"></div></div>`;
    const guard = levelGuard(new Set(), live);
    const nested = levelRecord("attr", "nested", { attrs: " class=wrong" });
    guard.accept(nested.payload, nested.envelope);
    expect(() => guard.complete()).toThrow(/never admitted by markup/);
  });
});
