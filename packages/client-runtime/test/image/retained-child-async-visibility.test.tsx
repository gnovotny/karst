// @vitest-environment jsdom
import { afterEach, expect, test } from "vitest";
import { createComponent, createMemo, flush, Loading, Show, type Component } from "solid-js";
import { render, type JSX } from "@solidjs/web";
import { DataTable } from "@karst/catalog";
import type { SiteRecord, SlotId } from "@karst/atlas";
import { installClientExecution } from "../../src/image/install";
import { beginPatch } from "../../src/image/patch-transaction";
import { resetChildOwners } from "../../src/image/child-owner";

const APP: SlotId = "app/main.tsx#App";
const SITE: SiteRecord = { id: "s1", nfId: "n-s1", decl: APP, span: [1, 0, 20, 0] };
type Row = { readonly id: string; readonly title: string };
const disposers: Array<() => void> = [];

afterEach(() => {
  while (disposers.length > 0) disposers.pop()!();
  resetChildOwners();
  document.body.replaceChildren();
});

async function settle(): Promise<void> {
  for (let turn = 0; turn < 6; turn += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    flush();
  }
}

function mount(body: () => JSX.Element): HTMLElement {
  const host = document.createElement("div");
  document.body.appendChild(host);
  disposers.push(render(body, host));
  return host;
}

test.each([false, true])(
  "async Show and table props share Solid's visible frame (retained=%s)",
  async (retained) => {
    const store = installClientExecution();
    disposers.push(() => store.dispose());
    const Table = (
      retained ? store._$at(DataTable<Row>, SITE, "site") : DataTable<Row>
    ) as typeof DataTable<Row>;
    const body = () => {
      const rows = createMemo(async () => {
        await Promise.resolve();
        return [{ id: "1", title: "Visible row" }];
      });
      return (
        <Loading fallback={<i>waiting</i>}>
          <Show when={rows() !== undefined}>
            <Table data={rows()} columns={[{ key: "title", header: "Title" }]} />
          </Show>
        </Loading>
      );
    };
    store._$define(APP, body);
    const host = mount(() => createComponent(store._$ref(APP) as Component, {}));
    await settle();
    expect(host.querySelector("td")?.textContent).toBe("Visible row");
  },
);

test("a reclaimed table keeps its DOM and reads the successor's async props", async () => {
  const store = installClientExecution();
  disposers.push(() => store.dispose());
  let constructions = 0;
  const Child = (props: { readonly data: readonly Row[] }) => {
    constructions += 1;
    return <DataTable data={props.data} columns={[{ key: "title", header: "Title" }]} />;
  };
  const Table = store._$at(Child, SITE, "site") as typeof Child;
  const body = (title: string) => () => {
    const rows = createMemo(async () => {
      await Promise.resolve();
      return [{ id: "1", title }];
    });
    return (
      <main>
        {(() => {
          rows();
          return <Table data={rows()} />;
        })()}
      </main>
    );
  };
  store._$define(APP, body("Before"));
  const host = mount(() => createComponent(store._$ref(APP) as Component, {}));
  await settle();
  const table = host.querySelector("table");
  expect(host.querySelector("td")?.textContent).toBe("Before");
  const count = constructions;

  const tx = beginPatch({ write: [APP], add: [], remove: [] }, { store, report: () => undefined });
  tx.land(APP, body("After"));
  await settle();
  expect(await tx.settled).toEqual({ landed: [APP], failed: [] });
  expect(host.querySelector("table")).toBe(table);
  expect(host.querySelector("td")?.textContent).toBe("After");
  expect(constructions).toBe(count);
});
