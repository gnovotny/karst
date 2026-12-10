// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
import { createRequire } from "node:module";
import { transformSync, type PluginItem } from "@babel/core";
import { createComponent, flush, onCleanup, resetErrorHalt, type Component } from "solid-js";
import { Dynamic, render } from "@solidjs/web";
import { type SiteRecord, type SlotId } from "@karst/atlas";
import { installClientExecution } from "../../client-runtime/src/image/install";
import { resetChildOwners } from "../../client-runtime/src/image/child-owner";
import { beginPatch } from "../../client-runtime/src/image/patch-transaction";
import * as backend from "../../client-runtime/src/image/web-backend";
import { JSX_BACKEND_OPTIONS } from "../src/compile/contracts";

const APP: SlotId = "app/main.tsx#App";
const SITE: SiteRecord = { id: "s1", nfId: "n-s1", decl: APP, span: [1, 0, 20, 0] };
let unmount: (() => void) | undefined;
let disposeClient: (() => void) | undefined;
afterEach(() => {
  unmount?.();
  unmount = undefined;
  resetChildOwners();
  resetErrorHalt();
  disposeClient?.();
  disposeClient = undefined;
});

it("the current compiler gives adjacent expressions separate marker regions", () => {
  const require = createRequire(import.meta.url);
  const plugin = require("@solidjs/babel-plugin") as PluginItem;
  const emitted = transformSync('const A = () => <main>{f("a")}{f("b")}</main>', {
    babelrc: false,
    configFile: false,
    plugins: [[plugin, JSX_BACKEND_OPTIONS]],
  })!.code!;
  expect(emitted).toContain("<main><!$><!/><!$><!/>");
  expect(emitted.match(/= _\$getNextMarker\(/g)).toHaveLength(2);
});

it("current marker output removes both repeated Dynamic predecessors on patch", async () => {
  const store = installClientExecution();
  disposeClient = () => store.dispose();
  const disposed: string[] = [];
  const reports: unknown[] = [];
  const Panel = (props: { label: string }) => {
    const panel = document.createElement("section");
    panel.setAttribute("data-label", props.label);
    panel.appendChild(document.createElement("input"));
    onCleanup(() => disposed.push(props.label));
    return panel;
  };
  // Exact current JSX helper shape, asserted above. The wrappers are the production
  // library exports; ordinary test JSX imports the native renderer directly.
  const mainBoth = backend.template("<main><!$><!/><!$><!/>");
  const mainOne = backend.template("<main><!$><!/>");
  const f = (label: string) =>
    createComponent(store._$at(Dynamic as Component, SITE, "site") as Component, {
      component: Panel,
      label,
    });
  const body = (both: boolean) => () => {
    const parent = backend.getNextElement(both ? mainBoth : mainOne);
    const first = parent.firstChild!;
    const [firstEnd, firstInitial] = backend.getNextMarker(first.nextSibling!);
    if (both) {
      const second = firstEnd.nextSibling!;
      const [secondEnd, secondInitial] = backend.getNextMarker(second.nextSibling!);
      backend.insert(
        parent,
        backend.scope(() => f("a")),
        firstEnd,
        firstInitial,
      );
      backend.insert(
        parent,
        backend.scope(() => f("b")),
        secondEnd,
        secondInitial,
      );
    } else
      backend.insert(
        parent,
        backend.scope(() => f("b")),
        firstEnd,
        firstInitial,
      );
    return parent;
  };
  store._$define(APP, body(true));
  const host = document.createElement("div");
  document.body.appendChild(host);
  const dispose = render(() => createComponent(store._$ref(APP) as Component, {}), host);
  unmount = () => {
    dispose();
    host.remove();
  };
  flush();
  const predecessors = [...host.querySelectorAll("section")];
  expect(predecessors.map((node) => node.getAttribute("data-label"))).toEqual(["a", "b"]);
  predecessors[0]!.querySelector("input")!.value = "a state";
  predecessors[1]!.querySelector("input")!.value = "b state";
  const tx = beginPatch(
    { write: [APP], add: [], remove: [] },
    { store, report: (value) => reports.push(value) },
  );
  tx.land(APP, body(false));
  for (let turn = 0; turn < 6; turn += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
    flush();
  }
  expect(await tx.settled).toEqual({ landed: [APP], failed: [] });
  expect(reports).toEqual([]);
  expect(disposed.sort()).toEqual(["a", "b"]);
  expect(predecessors.every((node) => !node.isConnected)).toBe(true);
  expect(
    [...host.querySelectorAll("section")].map((node) => node.getAttribute("data-label")),
  ).toEqual(["b"]);
  expect(host.querySelector("input")!.value).toBe("");
});
