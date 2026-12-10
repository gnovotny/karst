// @vitest-environment jsdom
//
// While a hoisted child's claimant has a pending pass, Solid keeps the previous view shown. That
// view's frame is parked, but nothing replaces it yet: a component it mounts renders, and a patch
// re-runs the components it shows.
import { afterEach, expect, it } from "vitest";
import {
  createComponent,
  createMemo,
  createSignal,
  flush,
  resetErrorHalt,
  type Component,
} from "solid-js";
import { render } from "@solidjs/web";
import type { SiteRecord, SlotId } from "@karst/atlas";
import { resetChildOwners } from "../../src/image/child-owner";
import { clearFaults } from "../../src/image/faults";
import { currentClient, installClientExecution } from "../../src/image/install";
import { beginPatch } from "../../src/image/patch-transaction";
import { insert, template } from "../../src/image/web-backend";

const S0: SlotId = "app/main.tsx#S0";
const S1: SlotId = "app/main.tsx#S1";
const S2: SlotId = "app/main.tsx#S2";
const site = (id: string, decl: SlotId): SiteRecord => ({
  id,
  nfId: `n-${id}`,
  decl,
  span: [1, 0, 20, 0],
});

async function settle(): Promise<void> {
  for (let i = 0; i < 6; i++) {
    await new Promise<void>((resolve) => setTimeout(resolve, 5));
    flush();
  }
}

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  dispose = undefined;
  resetChildOwners();
  resetErrorHalt();
  try {
    currentClient().dispose();
  } catch {
    // No client installed.
  }
  clearFaults();
  flush();
});

const p = template(`<p></p>`);
const panel = (text: string) => () => {
  const el = p() as HTMLElement;
  insert(el, text);
  return el;
};

/** S1 shows S0 (`{view() === 0 ? <S0 /> : other()}`, `other` loading); S0 opens the panel S2. */
async function setup() {
  const store = installClientExecution();
  const [view, setView] = createSignal(0);
  const [open, setOpen] = createSignal(false);
  store._$define(S2, panel("panel"));
  const div = template(`<div></div>`);
  store._$define(S0, () => {
    const el = div() as HTMLElement;
    insert(el, () =>
      open()
        ? createComponent(store._$at(store._$ref(S2), site("s3", S0), "site") as Component, {})
        : "closed",
    );
    return el;
  });
  const main = template(`<main></main>`);
  store._$define(S1, () => {
    const other = createMemo(async () => {
      if (view() !== 0) await new Promise<void>(() => undefined);
      return "other";
    });
    const el = main() as HTMLElement;
    insert(el, () =>
      view() !== 0
        ? other()
        : createComponent(store._$at(store._$ref(S0), site("s2", S1), "site") as Component, {}),
    );
    return el;
  });
  const host = document.createElement("div");
  document.body.appendChild(host);
  dispose = render(() => createComponent(store._$ref(S1) as Component, {}) as never, host);
  await settle();
  expect(host.textContent).toBe("closed");
  return { store, host, setView, setOpen };
}

it("a component the shown view mounts while its claimant's next pass is pending renders", async () => {
  const { host, setView, setOpen } = await setup();
  setView(1);
  await settle();
  expect(host.textContent).toBe("closed");
  setOpen(true);
  await settle();
  expect(host.textContent).toBe("panel");

  setView(0);
  await settle();
  expect(host.textContent).toBe("panel");
});

it("a patch re-runs a component the shown view shows while its claimant's next pass is pending", async () => {
  const { store, host, setView, setOpen } = await setup();
  setOpen(true);
  await settle();
  setView(1);
  await settle();
  expect(host.textContent).toBe("panel");

  const reports: unknown[] = [];
  const tx = beginPatch(
    { write: [S2], add: [], remove: [] },
    { store, report: (diagnostic) => reports.push(diagnostic), mode: "prepare" },
  );
  tx.land(S2, panel("panel-v2"));
  await tx.settled;
  expect(() => tx.commit()).not.toThrow();
  flush();

  expect(reports).toEqual([]);
  expect(host.textContent).toBe("panel-v2");
});
