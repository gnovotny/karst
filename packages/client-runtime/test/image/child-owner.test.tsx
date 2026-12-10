// @vitest-environment jsdom
//
// The hoisted owner for an admitted ecosystem child.
//
// WHAT THE CHILD IS HERE. The real-Chrome probe's case 3 mounts catalog `Button`, whose instance
// witness is Kobalte `ButtonRoot`'s `ref` signal feeding `createTagName`. `@karst/catalog` is not
// a dependency of this package and adding one is out of scope here, so the unit-scope stand
// -in is a plain Solid component with the same three observables: a construction counter, its own
// `<button>` node, and an internal signal that settles into `type="button"` after mount. It is not
// a stand-in PORT - every client seam below is the real one: `installClientExecution`, the authored emit
// `_$at(..., __SITES.sN, "site")`, `beginPatch`.
//
// WHY `_$at(Widget, site, "site")` IS THE PRODUCTION COMPOSITION. `wrapAt`'s site branch now ends
// in `createComponent(hoistedChild(component, site), linkedProps)`, so the authored emit hoists on
// its own and a caller that ALSO pre-wrapped would double-hoist — the inner claim would run inside
// the outer child's detached root, where the chain is not this site's, and key at the empty chain.
// So the component is handed to `_$at` raw and this file proves the mechanism through the real
// `wrapAt`, the real chain links and the real `linkDeferredProps`. `hoistedChild` is still called
// directly where the assertion is about that function itself.
import { afterEach, describe, expect, it, vi } from "vitest";
import { isPermanentReactiveHalt } from "solid-js/instrument";
import { throwPermanentReactiveHalt } from "../../../solid-kernel/signals/src/wiring/cap.js";
import {
  clearSnapshots,
  markSnapshotScope,
  releaseSnapshotScope,
  setSnapshotCapture,
} from "solid-js/signals";
import {
  createComponent,
  createContext,
  createEffect,
  createMemo,
  createRenderEffect,
  createRoot,
  createSignal,
  Errored,
  getOwner,
  flush,
  For,
  Loading,
  onCleanup,
  resetErrorHalt,
  Show,
  useContext,
  type Component,
} from "solid-js";
import { insert, render, type JSX } from "@solidjs/web";
import {
  Button,
  Combobox,
  ComboboxContent,
  ComboboxControl,
  ComboboxInput,
  ComboboxItem,
  ComboboxItemLabel,
  ComboboxTrigger,
  DatePicker,
  Dialog,
  DialogContent,
  DialogTrigger,
  Pagination,
  PaginationEllipsis,
  PaginationItem,
  PaginationItems,
  PaginationNext,
  PaginationPrevious,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@karst/catalog";

import { type CurrentClientApplicationPlanV1, type SiteRecord, type SlotId } from "@karst/atlas";

import {
  applyChildMigration,
  bindChildRetirementJournal,
  childOwnerKeys,
  hoistedChild,
  isClientSlotRef,
  markClientSlotRef,
  planChildMigration,
  resetChildOwners,
  retireChildOwners,
  sweepChildOwners,
} from "../../src/image/child-owner";
import { currentClient, installClientExecution } from "../../src/image/install";
import { LoaderFailure, type LoaderDiagnostic } from "../../src/image/patch-loader";
import { installClientExecutionErrorHandler } from "../../src/image/unhandled-error";
import { currentChain, installChain } from "../../src/image/chain";
import { beginPatch } from "../../src/image/patch-transaction";
import { createMigrationJournal } from "../../src/image/site-migration";
import { stableClone } from "../../src/image/stable-host";
import { Program } from "../../src/image/program";
import { installProgramHost, type ProgramMountStatus } from "../../src/image/program-host";

type PlanOps = Pick<CurrentClientApplicationPlanV1, "renames" | "disposals">;
const EMPTY_PLAN: PlanOps = Object.freeze({
  renames: Object.freeze([]),
  disposals: Object.freeze([]),
});

const APP: SlotId = "app/main.tsx#App";
const ROW: SlotId = "app/main.tsx#Row";
const SIDE: SlotId = "app/main.tsx#Side";

function site(id: string, decl: SlotId = APP): SiteRecord {
  return { id, nfId: `n-${id}`, decl, span: [1, 0, 20, 0] };
}

/**
 * A child plan row names a live identity: its root instance's key, then the chain text within that
 * root (`chain.ts` "Root instances"). These cases assert the text within the root.
 */
function withinRoot(key: string): string {
  return key.startsWith("\0") ? key.slice(key.indexOf("\0", 1) + 1) : key;
}

function rowsWithinRoot(rows: readonly { readonly from: string; readonly to: string }[]) {
  return rows.map((row) => ({ from: withinRoot(row.from), to: withinRoot(row.to) }));
}

const mounted: Array<() => void> = [];

function mount(fn: () => unknown): HTMLElement {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const dispose = render(() => fn() as never, host);
  mounted.push(() => {
    dispose();
    host.remove();
  });
  return host;
}

afterEach(() => {
  vi.unstubAllGlobals();
  try {
    while (mounted.length > 0) mounted.pop()!();
  } catch {
    /* throwing child disposers must not skip reset */
  }
  try {
    resetChildOwners();
  } catch {
    /* throwing child disposers */
  }
  // Failure-path cases can halt the reactive system; without this the next test's
  // writes are silently ignored and its assertions measure the halt, not the mechanism.
  resetErrorHalt();
  try {
    currentClient().dispose();
  } catch {
    /* no store installed */
  }
});

// ---------------------------------------------------------------------------
// The ecosystem child under test
// ---------------------------------------------------------------------------

interface WidgetLog {
  constructions: number;
  disposals: number;
  nodes: HTMLElement[];
}

function widget(log: WidgetLog, throwOnDispose?: () => void) {
  return function Widget(props: { label?: unknown; children?: unknown }): HTMLElement {
    log.constructions += 1;
    const el = document.createElement("button");
    log.nodes.push(el);
    // Kobalte ButtonRoot's shape: an internal signal that settles after construction and writes
    // the resolved `type`. A remount resets it to "unset" before the effect runs again.
    const [tag, setTag] = createSignal("unset");
    createEffect(
      () => tag(),
      (value) => {
        el.setAttribute("type", value);
      },
    );
    createEffect(
      () => props.label,
      (value) => {
        el.setAttribute("data-label", String((value as string | undefined) ?? ""));
      },
    );
    // What `@solidjs/web`'s `insert` does: resolve an accessor child before writing it.
    createEffect(
      () => {
        const child = props.children;
        return typeof child === "function" ? (child as () => unknown)() : child;
      },
      (value) => {
        el.textContent = String((value as string | undefined) ?? "");
      },
    );
    // Kobalte settles `type` from its own ref signal after construction, in the effect phase.
    createEffect(
      () => el,
      () => {
        setTag("button");
      },
    );
    onCleanup(() => {
      log.disposals += 1;
      throwOnDispose?.();
    });
    return el;
  };
}

function newLog(): WidgetLog {
  return { constructions: 0, disposals: 0, nodes: [] };
}

// ---------------------------------------------------------------------------
// Baseline: the probe's red, reproduced through the production path
// ---------------------------------------------------------------------------

describe("the measured red", () => {
  it("remounts an unhoisted ecosystem child on an owner patch", async () => {
    const store = installClientExecution();
    const log = newLog();
    const Widget = widget(log);
    const [label, setLabel] = createSignal("v1");
    const [count, setCount] = createSignal("c1");
    // UNHOISTED now means "not through `_$at`". The authored emit hoists every admitted ecosystem
    // child, so this red is no longer reachable through it — which is the repair. What
    // this still measures is the CAUSE: a body swap disposes the previous run's owner, the next run
    // calls `createComponent` again, and a child constructed directly in the body is a second
    // instance with a second node and a reset internal signal.
    const body = () => () =>
      createComponent(Widget as Component, {
        get label() {
          return label();
        },
        get children() {
          return count();
        },
      });
    store._$define(APP, body());
    const host = mount(() => createComponent(store._$ref(APP) as Component, {}));
    flush();
    expect(log.constructions).toBe(1);
    const first = host.querySelector("button");
    expect(first?.getAttribute("type")).toBe("button");

    const tx = beginPatch(
      { write: [APP], add: [], remove: [] },
      { store, report: () => undefined },
    );
    tx.land(APP, body());
    await tx.settled;
    flush();

    // Baseline for the children hazard below: with no site link in force there is nothing to
    // re-install, so the `children` getter is read in the body's own tracking scope and stays
    // tracked. The hoisted arm has to retain that exact successor chain when it is reclaimed.
    expect(host.querySelector("button")?.textContent).toBe("c1");
    setCount("c2");
    flush();
    expect(host.querySelector("button")?.textContent).toBe("c2");

    // This is `micro-owner-patch-child-remounted`.
    expect(log.constructions).toBe(2);
    expect(host.querySelector("button")).not.toBe(first);
    setLabel("v2");
    flush();
    expect(host.querySelector("button")?.getAttribute("data-label")).toBe("v2");
  });
});

// ---------------------------------------------------------------------------
// The mechanism
// ---------------------------------------------------------------------------

describe("hoisted ecosystem child", () => {
  it("does not alias repeated deferred subtrees when no list identity is present", () => {
    const store = installClientExecution();
    const log = newLog();
    const Child = widget(log);
    const Parent = (props: { children: JSX.Element }) => <section>{props.children}</section>;
    const Row = (props: { children: JSX.Element }) => <div data-row>{props.children}</div>;
    const [rows, setRows] = createSignal([
      ["one", "two"],
      ["three", "four"],
    ]);
    store._$define(APP, () =>
      createComponent(store._$at(Parent as Component, site("s1"), "site") as Component, {
        get children() {
          return rows().map((labels) =>
            createComponent(store._$at(Row as Component, site("s2"), "site") as Component, {
              get children() {
                return labels.map((label) =>
                  createComponent(store._$at(Child as Component, site("s3"), "site") as Component, {
                    label,
                    children: label,
                  }),
                );
              },
            }),
          );
        },
      }),
    );

    const host = mount(() => createComponent(store._$ref(APP) as Component, {}));
    flush();

    expect([...host.querySelectorAll("button")].map((button) => button.textContent)).toEqual([
      "one",
      "two",
      "three",
      "four",
    ]);
    expect(new Set([...host.querySelectorAll("button")]).size).toBe(4);
    expect(log.constructions).toBe(4);
    expect([...childOwnerKeys().live].sort()).toEqual(["s1", "s1/s2", "s1/s2/s3"]);

    setRows([["five"], ["six", "seven"]]);
    flush();

    expect([...host.querySelectorAll("button")].map((button) => button.textContent)).toEqual([
      "five",
      "six",
      "seven",
    ]);
    expect(new Set([...host.querySelectorAll("button")]).size).toBe(3);
    // Every call of a repeated site constructs: the site was called more than once in a run, so
    // no call resumes the first row's first child ("one" is never handed to "five").
    expect(log.constructions).toBe(7);
    expect([...childOwnerKeys().live].sort()).toEqual(["s1", "s1/s2", "s1/s2/s3"]);
  });

  /**
   * A single-call site keeps its exact instance however its claim reaches it: through the body
   * pass, or outside it (an async memo pending during the pass, a toggle, an expression re-run).
   * Only a site called more than once in one run is repeated: none of its calls is resumed later.
   */
  describe("single-call and repeated sites", () => {
    const wait = () => new Promise<void>((resolve) => setTimeout(resolve, 5));
    async function settle(): Promise<void> {
      for (let turn = 0; turn < 6; turn += 1) {
        await wait();
        flush();
      }
    }
    async function patchApp(
      store: ReturnType<typeof installClientExecution>,
      body: () => unknown,
    ): Promise<unknown> {
      const tx = beginPatch(
        { write: [APP], add: [], remove: [] },
        { store, report: () => undefined },
      );
      tx.land(APP, body);
      let settled: unknown;
      void tx.settled.then((value) => {
        settled = value;
      });
      await settle();
      return settled;
    }

    it("keeps the child when the successor's first claim comes after the pass (async memo)", async () => {
      const store = installClientExecution();
      const log = newLog();
      const Child = widget(log);
      const body = (version: string) => () => {
        const label = createMemo(async () => {
          await wait();
          return version;
        });
        return (
          <main>
            {(() =>
              createComponent(store._$at(Child as Component, site("s1"), "site") as Component, {
                label: label(),
              }))()}
          </main>
        );
      };
      store._$define(APP, body("v1"));
      const host = mount(() => createComponent(store._$ref(APP) as Component, {}));
      await settle();
      const first = host.querySelector("button")!;
      expect(first.getAttribute("data-label")).toBe("v1");

      expect(await patchApp(store, body("v2"))).toEqual({ landed: [APP], failed: [] });

      expect(host.querySelector("button")).toBe(first);
      expect(first.getAttribute("data-label")).toBe("v2");
      expect(log.constructions).toBe(1);
    });

    /**
     * #1165. The successor body's async memo is pending when the patch refreshes the retained
     * `children` memo, so that memo's evaluation claims `Child` and then throws on the pending read;
     * it evaluates again when the memo resolves. Each refresh constructs nothing new.
     */
    it.each([
      ["patched once while pending", ["v2"]],
      ["a second patch superseding the first while pending", ["v2", "v3"]],
    ] as const)(
      "keeps a nested child across a pending async read in retained children (%s)",
      async (_case, versions) => {
        const store = installClientExecution();
        let constructions = 0;
        let disposals = 0;
        const Child = (props: { label?: unknown }) => {
          constructions += 1;
          onCleanup(() => {
            disposals += 1;
          });
          const [count, setCount] = createSignal(0);
          const node = document.createElement("button");
          node.addEventListener("click", () => setCount(count() + 1));
          createEffect(
            () => `${String(props.label)}:${count()}`,
            (text) => {
              node.textContent = text;
            },
          );
          return node;
        };
        const Outer = (props: { children?: unknown }) => {
          const node = document.createElement("section");
          insert(node, () => props.children as JSX.Element);
          return node;
        };
        const body = (version: string) => () => {
          const label = createMemo(async () => {
            await wait();
            return version;
          });
          return createComponent(store._$at(Outer as Component, site("s1"), "site") as Component, {
            get children() {
              const child = createComponent(
                store._$at(Child as Component, site("s2"), "site") as Component,
                {
                  get label() {
                    return label();
                  },
                },
              );
              label();
              return child;
            },
          });
        };
        store._$define(APP, body("v1"));
        const host = mount(() => createComponent(store._$ref(APP) as Component, {}));
        await settle();
        const first = host.querySelector("button")!;
        expect(first.textContent).toBe("v1:0");
        expect(constructions).toBe(1);
        first.click();
        flush();
        expect(first.textContent).toBe("v1:1");

        // Each refresh evaluates and goes pending before the next patch lands.
        const txs = versions.map((version) => {
          const tx = beginPatch(
            { write: [APP], add: [], remove: [] },
            { store, report: () => undefined },
          );
          tx.land(APP, body(version));
          flush();
          return tx.settled;
        });
        await settle();
        for (const settled of txs) expect(await settled).toEqual({ landed: [APP], failed: [] });
        sweepChildOwners();

        expect(host.querySelector("button")).toBe(first);
        expect(first.textContent).toBe(`${versions.at(-1)}:1`);
        expect({ constructions, disposals }).toEqual({ constructions: 1, disposals: 0 });
      },
    );

    /**
     * A superseding patch that reads the pending memo BEFORE claiming: v2 claims `Child` and goes
     * pending; v3 lands while v2 is pending and throws on `label()` before it claims. Releasing
     * v2's uncommitted claim hands `Child` back to v1's parked claim instead of disposing it, so
     * the button stays shown while v3 is pending and v3 reclaims it once the memo resolves.
     */
    it("keeps a retained child shown across a superseding evaluation that goes pending before it claims", async () => {
      const store = installClientExecution();
      let constructions = 0;
      let disposals = 0;
      const Child = (props: { label?: unknown }) => {
        constructions += 1;
        onCleanup(() => {
          disposals += 1;
        });
        const [count, setCount] = createSignal(0);
        const node = document.createElement("button");
        node.addEventListener("click", () => setCount(count() + 1));
        createEffect(
          () => `${String(props.label)}:${count()}`,
          (text) => {
            node.textContent = text;
          },
        );
        return node;
      };
      const Outer = (props: { children?: unknown }) => {
        const node = document.createElement("section");
        insert(node, () => props.children as JSX.Element);
        return node;
      };
      const label = (version: string) =>
        createMemo(async () => {
          await wait();
          return version;
        });
      const claimThenRead = (version: string) => () => {
        const read = label(version);
        return createComponent(store._$at(Outer as Component, site("s1"), "site") as Component, {
          get children() {
            const child = createComponent(
              store._$at(Child as Component, site("s2"), "site") as Component,
              {
                get label() {
                  return read();
                },
              },
            );
            read();
            return child;
          },
        });
      };
      const readThenClaim = (version: string) => () => {
        const read = label(version);
        return createComponent(store._$at(Outer as Component, site("s1"), "site") as Component, {
          get children() {
            const value = read();
            return createComponent(
              store._$at(Child as Component, site("s2"), "site") as Component,
              { label: value },
            );
          },
        });
      };
      store._$define(APP, claimThenRead("v1"));
      const host = mount(() => createComponent(store._$ref(APP) as Component, {}));
      await settle();
      const first = host.querySelector("button")!;
      first.click();
      flush();
      expect(first.textContent).toBe("v1:1");

      const txs = [claimThenRead("v2"), readThenClaim("v3")].map((body) => {
        const tx = beginPatch(
          { write: [APP], add: [], remove: [] },
          { store, report: () => undefined },
        );
        tx.land(APP, body);
        flush();
        return tx.settled;
      });
      // v3 is pending: v1's child is still the one shown.
      expect(host.querySelector("button")).toBe(first);
      expect(disposals).toBe(0);
      await settle();
      for (const settled of txs) expect(await settled).toEqual({ landed: [APP], failed: [] });
      sweepChildOwners();

      expect(host.querySelector("button")).toBe(first);
      expect(first.textContent).toBe("v3:1");
      expect({ constructions, disposals }).toEqual({ constructions: 1, disposals: 0 });
      expect(childOwnerKeys().held).toEqual([]);
    });

    /**
     * #1239. The retained `Loading`'s boundary computation reads its `children`, so the child is
     * claimed one owner below the retained deferred memo: `Child` is claimed, then the pending
     * `read()` throws. Built once, and its state survives the patch.
     */
    it("keeps a child claimed inside a retained Loading before a pending read", async () => {
      const store = installClientExecution();
      let constructions = 0;
      let disposals = 0;
      const Child = (props: { label?: unknown }) => {
        constructions += 1;
        onCleanup(() => {
          disposals += 1;
        });
        const [count, setCount] = createSignal(0);
        const node = document.createElement("button");
        node.addEventListener("click", () => setCount(count() + 1));
        createEffect(
          () => `${String(props.label)}:${count()}`,
          (text) => {
            node.textContent = text;
          },
        );
        return node;
      };
      const body = (version: string) => () => {
        const read = createMemo(async () => {
          await wait();
          return version;
        });
        return createComponent(store._$at(Loading as Component, site("s1"), "site") as Component, {
          get children() {
            return (() => {
              const child = createComponent(
                store._$at(Child as Component, site("s2"), "site") as Component,
                {
                  get label() {
                    return read();
                  },
                },
              );
              read();
              return child;
            })();
          },
        });
      };
      store._$define(APP, body("v1"));
      const host = mount(() => createComponent(store._$ref(APP) as Component, {}));
      await settle();
      const first = host.querySelector("button")!;
      expect(first.textContent).toBe("v1:0");
      expect({ constructions, disposals }).toEqual({ constructions: 1, disposals: 0 });
      first.click();
      flush();
      expect(first.textContent).toBe("v1:1");

      expect(await patchApp(store, body("v2"))).toEqual({ landed: [APP], failed: [] });
      sweepChildOwners();

      expect(host.querySelector("button")).toBe(first);
      expect(first.textContent).toBe("v2:1");
      expect({ constructions, disposals }).toEqual({ constructions: 1, disposals: 0 });
      expect(childOwnerKeys().held).toEqual([]);
    });

    const Outer = (props: { children?: unknown }) => {
      const node = document.createElement("section");
      insert(node, () => props.children as JSX.Element);
      return node;
    };

    /**
     * No patch follows, so nothing sweeps: the evaluation that drops the child disposes it. Under
     * the authored `Loading` the child is held for the boundary computation's next evaluation and
     * disposed when the pass settles.
     */
    it.each([
      ["a retained child's children", Outer, ["s1"]],
      ["an authored Loading", Loading, []],
    ] as const)(
      "disposes a child its pending evaluation claimed when the next evaluation drops it (%s)",
      async (_case, Boundary, live) => {
        const store = installClientExecution();
        const log = newLog();
        const Child = widget(log);
        const [shown, setShown] = createSignal(true);
        store._$define(APP, () => {
          const label = createMemo(async () => {
            await wait();
            return "x";
          });
          return createComponent(
            store._$at(Boundary as Component, site("s1"), "site") as Component,
            {
              get children() {
                const child = shown()
                  ? createComponent(
                      store._$at(Child as Component, site("s2"), "site") as Component,
                      {
                        label: "x",
                      },
                    )
                  : null;
                label();
                return child;
              },
            },
          );
        });
        const host = mount(() => createComponent(store._$ref(APP) as Component, {}));
        flush();
        expect(log.constructions).toBe(1);

        setShown(false);
        flush();
        await settle();
        expect(host.querySelector("button")).toBeNull();
        expect(log).toMatchObject({ constructions: 1, disposals: 1 });
        expect(childOwnerKeys()).toEqual({ live, held: [] });
      },
    );

    it("disposes a child claimed inside a retained Loading when a patch removes it", async () => {
      const store = installClientExecution();
      const log = newLog();
      const Child = widget(log);
      const body = (claims: boolean) => () => {
        const read = createMemo(async () => {
          await wait();
          return "x";
        });
        return createComponent(store._$at(Loading as Component, site("s1"), "site") as Component, {
          get children() {
            const child = claims
              ? createComponent(store._$at(Child as Component, site("s2"), "site") as Component, {
                  get label() {
                    return read();
                  },
                })
              : null;
            read();
            return child;
          },
        });
      };
      store._$define(APP, body(true));
      const host = mount(() => createComponent(store._$ref(APP) as Component, {}));
      await settle();
      expect(host.querySelector("button")).not.toBeNull();
      expect(log).toMatchObject({ constructions: 1, disposals: 0 });

      expect(await patchApp(store, body(false))).toEqual({ landed: [APP], failed: [] });
      sweepChildOwners();

      expect(host.querySelector("button")).toBeNull();
      expect(log).toMatchObject({ constructions: 1, disposals: 1 });
      expect(childOwnerKeys()).toEqual({ live: [], held: [] });
    });

    it("keeps a toggled child across a later patch", async () => {
      const store = installClientExecution();
      const log = newLog();
      const Child = widget(log);
      const [shown, setShown] = createSignal(true);
      const body = () => () => (
        <main>
          {shown() &&
            createComponent(store._$at(Child as Component, site("s1"), "site") as Component, {
              label: "x",
            })}
        </main>
      );
      store._$define(APP, body());
      const host = mount(() => createComponent(store._$ref(APP) as Component, {}));
      flush();
      setShown(false);
      flush();
      expect(host.querySelector("button")).toBeNull();
      setShown(true);
      flush();
      const shownAgain = host.querySelector("button")!;

      expect(await patchApp(store, body())).toEqual({ landed: [APP], failed: [] });

      expect(host.querySelector("button")).toBe(shownAgain);
    });

    it("keeps a child across plain re-runs of its expression and a later patch", async () => {
      const store = installClientExecution();
      const log = newLog();
      const Child = widget(log);
      const [tick, setTick] = createSignal(0);
      const body = () => () => (
        <main>
          {(() => {
            tick();
            return createComponent(
              store._$at(Child as Component, site("s1"), "site") as Component,
              { label: "x" },
            );
          })()}
        </main>
      );
      store._$define(APP, body());
      const host = mount(() => createComponent(store._$ref(APP) as Component, {}));
      flush();
      const first = host.querySelector("button")!;
      for (const value of [1, 2, 3]) {
        setTick(value);
        flush();
        expect(host.querySelector("button")).toBe(first);
      }

      expect(await patchApp(store, body())).toEqual({ landed: [APP], failed: [] });

      expect(host.querySelector("button")).toBe(first);
      expect(log.constructions).toBe(1);
    });

    it("resets every call of a repeated site on a patch: dropping the first never hands its child on", async () => {
      const store = installClientExecution();
      const log = newLog();
      const Child = widget(log);
      const body = (labels: readonly string[]) => () => (
        <main>
          {labels.map((label) =>
            createComponent(store._$at(Child as Component, site("s1"), "site") as Component, {
              label,
            }),
          )}
        </main>
      );
      store._$define(APP, body(["a", "b", "c"]));
      const host = mount(() => createComponent(store._$ref(APP) as Component, {}));
      flush();
      const before = [...host.querySelectorAll("button")];

      expect(await patchApp(store, body(["b", "c"]))).toEqual({ landed: [APP], failed: [] });

      const after = [...host.querySelectorAll("button")];
      expect(after.map((button) => button.getAttribute("data-label"))).toEqual(["b", "c"]);
      for (const button of after) expect(before).not.toContain(button);
    });
  });

  it("keeps one instance per call when a body-level Array.map of one site re-runs outside a body pass", () => {
    // `items()` re-runs in the body's insert effect, outside any body pass. The site has no row
    // link: the calls have no persistent identity to reclaim.
    const store = installClientExecution();
    const log = newLog();
    const Child = widget(log);
    const [items, setItems] = createSignal(["a", "b", "c"]);
    store._$define(APP, () => (
      <main>
        {items().map((label) =>
          createComponent(store._$at(Child as Component, site("s1"), "site") as Component, {
            label,
            children: label,
          }),
        )}
      </main>
    ));
    const host = mount(() => createComponent(store._$ref(APP) as Component, {}));
    flush();
    const labels = () => [...host.querySelectorAll("button")].map((button) => button.textContent);
    expect(labels()).toEqual(["a", "b", "c"]);

    setItems(["c", "a", "b"]);
    flush();

    expect(labels()).toEqual(["c", "a", "b"]);
    expect(new Set(host.querySelectorAll("button")).size).toBe(3);

    // The first run's retained instance was released by the re-run; a later re-run does not
    // resume it for its first call.
    const retained = host.querySelector("button");
    setItems(["b", "c"]);
    flush();
    expect(labels()).toEqual(["b", "c"]);
    expect(new Set(host.querySelectorAll("button")).size).toBe(2);
    expect(host.querySelector("button")).not.toBe(retained);
  });

  it("keeps compiled callable-prop slot results on stock lifetime", () => {
    const store = installClientExecution();
    const log = newLog();
    const Child = widget(log);
    const List = (props: {
      readonly items: readonly string[];
      readonly itemComponent: (label: string) => JSX.Element;
    }) => <section>{(() => props.items.map(props.itemComponent)) as never}</section>;
    const [items, setItems] = createSignal(["one", "two", "three"]);
    store._$define(SIDE, (props: { label: string }) =>
      createComponent(store._$at(Child as Component, site("s3", SIDE), "site") as Component, {
        label: props.label,
        children: props.label,
      }),
    );
    store._$define(APP, () =>
      createComponent(store._$at(List as Component, site("s1"), "site") as Component, {
        get items() {
          return items();
        },
        itemComponent: (label: string) =>
          createComponent(
            store._$at(store._$ref(SIDE) as Component, site("s2"), "site") as Component,
            {
              label,
            },
          ),
      }),
    );

    const host = mount(() => createComponent(store._$ref(APP) as Component, {}));
    flush();
    expect([...host.querySelectorAll("button")].map((button) => button.textContent)).toEqual([
      "one",
      "two",
      "three",
    ]);
    expect(new Set([...host.querySelectorAll("button")]).size).toBe(3);
    expect(childOwnerKeys().live).toEqual(["s1"]);

    setItems(["four", "five"]);
    flush();
    expect([...host.querySelectorAll("button")].map((button) => button.textContent)).toEqual([
      "four",
      "five",
    ]);
    expect(new Set([...host.querySelectorAll("button")]).size).toBe(2);
    expect(log.constructions).toBe(5);
    expect(childOwnerKeys().live).toEqual(["s1"]);
  });

  it("keeps installed-style Pagination items distinct and current", () => {
    const store = installClientExecution();
    store._$define(ROW, () =>
      createComponent(store._$at(Pagination as Component, site("s1", ROW), "site") as Component, {
        count: 5,
        itemComponent: (props: { page: number }) =>
          createComponent(
            store._$at(PaginationItem as Component, site("s2", ROW), "site") as Component,
            {
              page: props.page,
              children: props.page,
            },
          ),
        ellipsisComponent: () =>
          createComponent(
            store._$at(PaginationEllipsis as Component, site("s3", ROW), "site") as Component,
            {},
          ),
        get children() {
          return [
            createComponent(
              store._$at(PaginationPrevious as Component, site("s4", ROW), "site") as Component,
              {},
            ),
            createComponent(
              store._$at(PaginationItems as Component, site("s5", ROW), "site") as Component,
              {},
            ),
            createComponent(
              store._$at(PaginationNext as Component, site("s6", ROW), "site") as Component,
              {},
            ),
          ];
        },
      }),
    );
    store._$define(APP, () =>
      createComponent(
        store._$at(store._$ref(ROW) as Component, site("s21"), "site") as Component,
        {},
      ),
    );

    const host = mount(() => createComponent(store._$ref(APP) as Component, {}));
    flush();

    const pages = [...host.querySelectorAll<HTMLButtonElement>("button")];
    expect(pages.map((button) => button.textContent?.trim())).toEqual([
      "Previous",
      "1",
      "2",
      "3",
      "4",
      "5",
      "Next",
    ]);
    expect(host.querySelector('button[aria-current="page"]')?.textContent).toBe("1");
  });

  it("keeps the instance and its node across an owner patch while props keep updating", async () => {
    const store = installClientExecution();
    const log = newLog();
    const Child = widget(log);
    const [label, setLabel] = createSignal("v1");
    const body = () => () =>
      createComponent(store._$at(Child as Component, site("s1"), "site") as Component, {
        get label() {
          return label();
        },
      });
    store._$define(APP, body());
    const host = mount(() => createComponent(store._$ref(APP) as Component, {}));
    flush();
    expect(log.constructions).toBe(1);
    const first = host.querySelector("button")!;
    expect(first.getAttribute("type")).toBe("button");
    expect(first.getAttribute("data-label")).toBe("v1");

    const [next, setNext] = createSignal("patched");
    const successor = () => () =>
      createComponent(store._$at(Child as Component, site("s1"), "site") as Component, {
        get label() {
          return next();
        },
      });
    const tx = beginPatch(
      { write: [APP], add: [], remove: [] },
      { store, report: () => undefined },
    );
    tx.land(APP, successor());
    await tx.settled;
    flush();
    sweepChildOwners();

    expect(log.constructions).toBe(1);
    expect(log.disposals).toBe(0);
    expect(host.querySelector("button")).toBe(first);
    // The settled internal state survived: a remount would have reset `tag` to "unset".
    expect(first.getAttribute("type")).toBe("button");
    // The successor body's prop is what the child now reads.
    expect(first.getAttribute("data-label")).toBe("patched");

    setNext("later");
    flush();
    expect(first.getAttribute("data-label")).toBe("later");
    // The superseded body's signal no longer reaches the child.
    setLabel("stale");
    flush();
    expect(first.getAttribute("data-label")).toBe("later");
  });

  it("lands a child's write to its props on the current props, as stock createComponent does", async () => {
    const store = installClientExecution();
    const [tick, setTick] = createSignal(0);
    let constructions = 0;
    const seen: { props?: { ref?: unknown }; el?: HTMLElement }[] = [];
    // solid-three's `useRef`: assign the element to `props.ref` when `ref` is not a function.
    function Assigning(props: { ref?: unknown }): HTMLElement {
      constructions += 1;
      const el = document.createElement("output");
      seen.push({ props, el });
      createRenderEffect(
        () => el,
        (value) => {
          if (typeof props.ref !== "function") props.ref = value;
        },
      );
      createEffect(
        () => (tick(), props.ref),
        (ref) => {
          el.textContent = ref === el ? "own" : String(ref);
        },
      );
      return el;
    }
    // Stock: the props object is plain, so a read after the write returns the written value.
    mount(() => createComponent(Assigning as Component, {}));
    flush();
    expect(seen[0]!.props!.ref).toBe(seen[0]!.el);

    const body = () => () =>
      createComponent(store._$at(Assigning as Component, site("s1"), "site") as Component, {});
    store._$define(APP, body());
    const host = mount(() => createComponent(store._$ref(APP) as Component, {}));
    flush();
    const { props, el } = seen[1]!;
    expect(props!.ref).toBe(el);
    setTick(1);
    flush();
    expect(host.querySelector("output")!.textContent).toBe("own");

    // The next body's props do not carry the write: the reader of `ref` re-runs and sees none.
    const tx = beginPatch(
      { write: [APP], add: [], remove: [] },
      { store, report: () => undefined },
    );
    tx.land(APP, body());
    await tx.settled;
    flush();
    sweepChildOwners();
    expect(constructions).toBe(2);
    expect(host.querySelector("output")).toBe(el);
    expect(props!.ref).toBeUndefined();
    expect(el!.textContent).toBe("undefined");
    // A delete lands too; defining a property still refuses.
    props!.ref = 1;
    expect(delete props!.ref).toBe(true);
    expect("ref" in props!).toBe(false);
    expect(() => Object.defineProperty(props, "ref", { value: 1 })).toThrow(TypeError);
  });

  it("keeps the instance when an insertion renumbers the site, after the roster migration", async () => {
    const store = installClientExecution();
    const log = newLog();
    const Child = widget(log);
    const [count, setCount] = createSignal(1);
    const bodyAt = (id: string) => () =>
      createComponent(store._$at(Child as Component, site(id), "site") as Component, {
        get label() {
          return id;
        },
        get children() {
          return count();
        },
      });
    store._$define(APP, bodyAt("s1"));
    const host = mount(() => createComponent(store._$ref(APP) as Component, {}));
    flush();
    const first = host.querySelector("button")!;
    expect(childOwnerKeys().live).toEqual(["s1"]);

    const roster: PlanOps = {
      renames: [
        {
          from: [{ kind: "site", site: "s1" }],
          to: [{ kind: "site", site: "s2" }],
          declarationSlot: APP,
        },
      ],
      disposals: [],
    };
    const plan = planChildMigration(roster);
    expect(plan.refusals).toEqual([]);
    expect(rowsWithinRoot(plan.moves)).toEqual([{ from: "s1", to: "s2" }]);
    applyChildMigration(plan);
    expect(childOwnerKeys().live).toEqual(["s2"]);

    const tx = beginPatch(
      { write: [APP], add: [], remove: [] },
      { store, report: () => undefined },
    );
    tx.land(APP, bodyAt("s2"));
    await tx.settled;
    flush();
    sweepChildOwners();

    expect(log.constructions).toBe(1);
    expect(log.disposals).toBe(0);
    expect(host.querySelector("button")).toBe(first);
    expect(first.getAttribute("data-label")).toBe("s2");
    setCount(2);
    flush();
    expect(first.textContent).toBe("2");
  });

  it("inherits a provider context into a nested hoisted ecosystem child", () => {
    const store = installClientExecution();
    const Context = createContext<string>();
    const Parent = (props: { children?: unknown }) =>
      createComponent(Context, {
        value: "inside",
        get children() {
          return props.children as never;
        },
      });
    const Child = () => {
      const el = document.createElement("span");
      el.textContent = useContext(Context);
      return el;
    };
    store._$define(APP, () =>
      createComponent(store._$at(Parent as Component, site("s1"), "site") as Component, {
        get children() {
          return createComponent(
            store._$at(Child as Component, site("s2"), "site") as Component,
            {},
          );
        },
      }),
    );

    const host = mount(() => createComponent(store._$ref(APP) as Component, {}));
    flush();
    expect(host.querySelector("span")?.textContent).toBe("inside");
  });

  // BUGS #6617. Solid's provider reads `value` once, when it is built, and a consumer reads the
  // context once too. A provider kept across a body re-run that passes another value would keep
  // serving the previous run's value, whose memos that run's disposal froze.
  describe("a context provider at a re-run site", () => {
    const Context = createContext<{ label: () => string }>();
    function consumer(constructions: { count: number }) {
      return () => {
        constructions.count += 1;
        const ctx = useContext(Context);
        const el = document.createElement("span");
        createRenderEffect(
          () => ctx.label(),
          (value) => {
            el.textContent = value;
          },
        );
        return el;
      };
    }
    function body(value: { label: () => string }, Child: Component) {
      return () =>
        createComponent(store()._$at(Context as never, site("s1"), "site") as Component, {
          value,
          get children() {
            return createComponent(store()._$at(Child, site("s2"), "site") as Component, {});
          },
        });
    }
    let installed: ReturnType<typeof installClientExecution> | undefined;
    const store = () => installed!;

    it("mounts again with the successor's value, and so do the consumers under it", async () => {
      installed = installClientExecution();
      const constructions = { count: 0 };
      const Child = consumer(constructions);
      const [before] = createSignal("v1");
      store()._$define(APP, body({ label: before }, Child));
      const host = mount(() => createComponent(store()._$ref(APP) as Component, {}));
      flush();
      expect(host.querySelector("span")?.textContent).toBe("v1");

      const [after, setAfter] = createSignal("v2");
      const tx = beginPatch(
        { write: [APP], add: [], remove: [] },
        { store: store(), report: () => undefined },
      );
      tx.land(APP, body({ label: after }, Child));
      await tx.settled;
      flush();
      sweepChildOwners();
      expect(host.querySelectorAll("span")).toHaveLength(1);
      expect(host.querySelector("span")?.textContent).toBe("v2");
      setAfter("v3");
      flush();
      expect(host.querySelector("span")?.textContent).toBe("v3");
      expect(constructions.count).toBe(2);
    });

    it("keeps its instance and its consumers when the successor passes the same value", async () => {
      installed = installClientExecution();
      const constructions = { count: 0 };
      const Child = consumer(constructions);
      const [label, setLabel] = createSignal("v1");
      const value = { label };
      store()._$define(APP, body(value, Child));
      const host = mount(() => createComponent(store()._$ref(APP) as Component, {}));
      flush();
      const first = host.querySelector("span");

      const tx = beginPatch(
        { write: [APP], add: [], remove: [] },
        { store: store(), report: () => undefined },
      );
      tx.land(APP, body(value, Child));
      await tx.settled;
      flush();
      sweepChildOwners();
      expect(host.querySelector("span")).toBe(first);
      setLabel("v2");
      flush();
      expect(first?.textContent).toBe("v2");
      expect(constructions.count).toBe(1);
    });

    it("keeps its instance when the successor passes `NaN` again", async () => {
      installed = installClientExecution();
      const constructions = { count: 0 };
      const Child = () => {
        constructions.count += 1;
        return document.createElement("span");
      };
      store()._$define(APP, body(NaN as never, Child));
      const host = mount(() => createComponent(store()._$ref(APP) as Component, {}));
      flush();
      const first = host.querySelector("span");

      const tx = beginPatch(
        { write: [APP], add: [], remove: [] },
        { store: store(), report: () => undefined },
      );
      tx.land(APP, body(NaN as never, Child));
      await tx.settled;
      flush();
      sweepChildOwners();
      expect(host.querySelector("span")).toBe(first);
      expect(constructions.count).toBe(1);
    });

    it("reads a getter `value` once per claim and serves the value it compared", async () => {
      installed = installClientExecution();
      const made: { label: () => string }[] = [];
      const served: unknown[] = [];
      const Child = () => {
        served.push(useContext(Context));
        return document.createElement("span");
      };
      const getterBody = () => () =>
        createComponent(store()._$at(Context as never, site("s1"), "site") as Component, {
          get value() {
            const value = { label: () => `v${made.length}` };
            made.push(value);
            return value;
          },
          get children() {
            return createComponent(store()._$at(Child, site("s2"), "site") as Component, {});
          },
        });
      store()._$define(APP, getterBody());
      mount(() => createComponent(store()._$ref(APP) as Component, {}));
      flush();
      expect(made).toHaveLength(1);
      expect(served).toEqual([made[0]]);

      const tx = beginPatch(
        { write: [APP], add: [], remove: [] },
        { store: store(), report: () => undefined },
      );
      tx.land(APP, getterBody());
      await tx.settled;
      flush();
      sweepChildOwners();
      expect(made).toHaveLength(2);
      expect(served).toHaveLength(2);
      expect(served[1]).toBe(made[1]);
    });
  });

  it("preserves an outer Errored queue across a nested hoisted Loading child", () => {
    const store = installClientExecution();
    const failure = Object.freeze({
      code: "KST_QUERY_PRODUCER_INVARIANT_BROKEN",
      message: "query failed",
    });
    const [failed, setFailed] = createSignal(false);
    store._$define(APP, () => {
      const value = createMemo(() => {
        if (failed()) throw failure;
        return "ready";
      });
      const ErroredAt = store._$at(Errored as Component, site("s1"), "site") as Component;
      const LoadingAt = store._$at(Loading as Component, site("s2"), "site") as Component;
      return createComponent(ErroredAt, {
        fallback: (error: () => unknown) => <span data-error>{JSON.stringify(error())}</span>,
        get children() {
          return createComponent(LoadingAt, {
            fallback: <span>loading</span>,
            get children() {
              return <main>{value()}</main>;
            },
          });
        },
      });
    });

    const host = mount(() => createComponent(store._$ref(APP) as Component, {}));
    flush();
    expect(host.querySelector("main")?.textContent).toBe("ready");

    setFailed(true);
    flush();
    expect(host.querySelector("[data-error]")?.textContent).toBe(JSON.stringify(failure));
  });

  it("recovers wrapped boundaries after a failed load is retried through a keyed Show", async () => {
    const store = installClientExecution();
    const [version, setVersion] = createSignal(1);
    const [attempt, setAttempt] = createSignal(1);
    store._$define(APP, () => {
      const rows = createMemo(() =>
        version() === 1 ? Promise.reject(new Error("offline")) : Promise.resolve(["a"]),
      );
      const remaining = createMemo(() => rows().length);
      const ShowAt = store._$at(Show as Component, site("s1"), "show") as typeof Show;
      const ErroredAt = store._$at(Errored as Component, site("s2"), "site") as typeof Errored;
      const LoadingAt = store._$at(Loading as Component, site("s3"), "site") as typeof Loading;
      const ForAt = store._$at(For as Component, site("s4"), "for") as typeof For;
      return (
        <section>
          <ShowAt when={attempt()} keyed>
            {(_attempt) => (
              <ErroredAt fallback={<div role="alert">failed</div>}>
                <LoadingAt fallback={<p>loading</p>}>
                  <p>{remaining()} left</p>
                  {remaining() === 0 ? <p>none</p> : null}
                  <ul>
                    <ForAt each={rows()} keyed={(row) => row}>
                      {(row) => <li>{row()}</li>}
                    </ForAt>
                  </ul>
                </LoadingAt>
              </ErroredAt>
            )}
          </ShowAt>
        </section>
      );
    });

    const host = mount(() => createComponent(store._$ref(APP) as Component, {}));
    await vi.waitFor(() => expect(host.querySelector('[role="alert"]')).not.toBeNull());

    setVersion(2);
    setAttempt(2);
    await vi.waitFor(() =>
      expect(host.querySelector("section")?.innerHTML).toBe(
        "<p><!--$-->1<!--/--> left</p><ul><li>a</li></ul>",
      ),
    );
  });

  it("disposes exactly once when the site leaves the successor body", async () => {
    const store = installClientExecution();
    const log = newLog();
    const Child = widget(log);
    const withChild = () => () =>
      createComponent(store._$at(Child as Component, site("s1"), "site") as Component, {});
    store._$define(APP, withChild());
    const host = mount(() => createComponent(store._$ref(APP) as Component, {}));
    flush();
    expect(log.constructions).toBe(1);

    const tx = beginPatch(
      { write: [APP], add: [], remove: [] },
      { store, report: () => undefined },
    );
    tx.land(APP, () => document.createElement("span"));
    await tx.settled;
    flush();
    // Successful reveal that dropped the site must sweep the hold itself. A later remount
    // of the same site is a new instance, not the held predecessor.
    expect(log.disposals).toBe(1);
    expect(childOwnerKeys()).toEqual({ live: [], held: [] });
    expect(sweepChildOwners()).toEqual([]);
    expect(host.querySelector("button")).toBeNull();

    // Re-adding the site builds a NEW instance rather than resurrecting the disposed one.
    const back = beginPatch(
      { write: [APP], add: [], remove: [] },
      { store, report: () => undefined },
    );
    back.land(APP, withChild());
    await back.settled;
    flush();
    expect(log.constructions).toBe(2);
    expect(log.disposals).toBe(1);
  });

  it("retains the last-good child through a failed patch and reclaims it on the retry", async () => {
    const store = installClientExecution();
    const log = newLog();
    const Child = widget(log);
    const body = (mark: string) => () =>
      createComponent(store._$at(Child as Component, site("s1"), "site") as Component, {
        get label() {
          return mark;
        },
      });
    store._$define(APP, body("v1"));
    const host = mount(() => createComponent(store._$ref(APP) as Component, {}));
    flush();
    const first = host.querySelector("button")!;

    const failed = beginPatch(
      { write: [APP], add: [], remove: [] },
      { store, report: () => undefined },
    );
    // A shape failure: the delta is not a function.
    failed.land(APP, null);
    await failed.settled;
    flush();
    // No sweep on a failed patch. The child is held, not disposed.
    expect(log.disposals).toBe(0);
    expect(childOwnerKeys().held).toEqual(["s1"]);

    const retry = beginPatch(
      { write: [APP], add: [], remove: [] },
      { store, report: () => undefined },
    );
    retry.land(APP, body("v2"));
    await retry.settled;
    flush();
    sweepChildOwners();
    expect(log.constructions).toBe(1);
    expect(log.disposals).toBe(0);
    expect(host.querySelector("button")).toBe(first);
    expect(first.getAttribute("data-label")).toBe("v2");
  });

  it("builds a new child instead of reclaiming a held one whose error a disposed Errored caught", async () => {
    // While held, the child reports to the failed patch's predecessor body, whose `Errored` is
    // disposed: the error is recorded there and shown nowhere. Reclaiming the errored instance
    // would show its stale node under the retry's `Errored`; a new instance raises the error again.
    const store = installClientExecution();
    const [boom, setBoom] = createSignal(false);
    let constructions = 0;
    const Child = () => {
      constructions += 1;
      const node = document.createElement("span");
      createRenderEffect(
        () => {
          if (boom()) throw new Error("boom");
          return "ok";
        },
        (value) => {
          node.textContent = value;
        },
      );
      return node;
    };
    const body = (mark: string) => () =>
      createComponent(store._$at(Errored as Component, site("s2"), "site") as Component, {
        fallback: () => `failed-${mark}`,
        get children() {
          return createComponent(
            store._$at(Child as Component, site("s1"), "site") as Component,
            {},
          );
        },
      });
    store._$define(APP, body("v1"));
    const host = mount(() => createComponent(store._$ref(APP) as Component, {}));
    flush();
    expect(host.innerHTML).toBe("<span>ok</span>");

    const failed = beginPatch(
      { write: [APP], add: [], remove: [] },
      { store, report: () => undefined },
    );
    failed.land(APP, null);
    await failed.settled;
    flush();
    expect(childOwnerKeys().held).toEqual(["s2/s1"]);
    setBoom(true);
    flush();

    const retry = beginPatch(
      { write: [APP], add: [], remove: [] },
      { store, report: () => undefined },
    );
    retry.land(APP, body("v2"));
    await retry.settled;
    flush();
    sweepChildOwners();
    expect(host.innerHTML).toBe("failed-v2");
    expect(constructions).toBe(2);
    setBoom(false);
    flush();
    expect(host.innerHTML).toBe("<span>ok</span>");
  });

  it("restores a read deferred child after a failed successor reveal", async () => {
    const store = installClientExecution();
    const constructed: HTMLButtonElement[] = [];
    const disposed: HTMLButtonElement[] = [];
    const Child = (props: { children?: unknown }) => {
      const node = document.createElement("button");
      constructed.push(node);
      createEffect(
        () => props.children,
        (value) => {
          node.textContent = String((value as string | undefined) ?? "");
        },
      );
      onCleanup(() => {
        disposed.push(node);
      });
      return node;
    };
    let parentProps: { children?: unknown } | undefined;
    let candidateReads = 0;
    const [original, setOriginal] = createSignal("before");
    const Parent = (props: { children?: unknown }) => {
      parentProps = props;
      return <section>{props.children as JSX.Element}</section>;
    };
    const body = (candidate: boolean) => () => {
      const rendered = createComponent(
        store._$at(Parent as Component, site("s1"), "site") as Component,
        {
          get children() {
            if (candidate) candidateReads += 1;
            return createComponent(
              store._$at(Child as Component, site("s2"), "site") as Component,
              {
                get children() {
                  return candidate ? "candidate" : original();
                },
              },
            );
          },
        },
      );
      if (candidate) {
        // The candidate must evaluate its new getter before failing; a shape failure would never
        // exercise rollback of an already-created retained children memo.
        void parentProps?.children;
        throw new Error("candidate-reveal-failed");
      }
      return rendered;
    };
    store._$define(APP, body(false));
    const host = mount(() => createComponent(store._$ref(APP) as Component, {}));
    flush();
    const first = host.querySelector("button")!;
    expect(first.textContent).toBe("before");

    const tx = beginPatch(
      { write: [APP], add: [], remove: [] },
      { store, report: () => undefined, mode: "prepare" },
    );
    tx.land(APP, body(true));
    await tx.settled;
    expect(() => tx.commit()).toThrow();
    flush();
    expect(candidateReads).toBeGreaterThan(0);
    expect(host.querySelector("button")).toBe(first);
    expect(first.textContent).toBe("before");
    expect(disposed).not.toContain(first);

    setOriginal("after");
    flush();
    expect(host.querySelector("button")).toBe(first);
    expect(first.textContent).toBe("after");
    expect(disposed).not.toContain(first);

    mounted.pop()!();
    sweepChildOwners();
    expect(constructed[0]).toBe(first);
    expect(disposed.filter((node) => node === first)).toHaveLength(1);
  });

  it("disposes once and rebuilds when the binding at the site changes", async () => {
    const store = installClientExecution();
    const first = newLog();
    const second = newLog();
    const A = widget(first);
    const B = widget(second);
    const body = (Child: unknown) => () =>
      createComponent(store._$at(Child as Component, site("s1"), "site") as Component, {});
    store._$define(APP, body(A));
    mount(() => createComponent(store._$ref(APP) as Component, {}));
    flush();
    expect(first.constructions).toBe(1);

    const tx = beginPatch(
      { write: [APP], add: [], remove: [] },
      { store, report: () => undefined },
    );
    tx.land(APP, body(B));
    await tx.settled;
    flush();
    sweepChildOwners();

    expect(first.disposals).toBe(1);
    expect(second.constructions).toBe(1);
    expect(second.disposals).toBe(0);
    expect(childOwnerKeys().live).toEqual(["s1"]);
  });

  it("contains a construction throw at the project component and leaves no reclaimable entry", () => {
    const store = installClientExecution();
    let attempts = 0;
    let released = 0;
    const Child = () => {
      attempts += 1;
      // Registered before the throw, so a root left undisposed is observable here rather than as
      // an invisible leak: a half-built child owns whatever it registered before it failed.
      onCleanup(() => {
        released += 1;
      });
      throw new Error("child init");
    };
    store._$define(APP, () =>
      createComponent(store._$at(Child as Component, site("s1"), "site") as Component, {}),
    );
    const diagnostics: LoaderDiagnostic[] = [];
    const handler = installClientExecutionErrorHandler({
      emit: (diagnostic) => diagnostics.push(diagnostic),
    });
    try {
      const host = mount(() => createComponent(store._$ref(APP) as Component, {}));
      flush();
      expect(host.querySelector(`[data-component-error="${APP}"]`)?.textContent).toBe(
        "This section could not render.",
      );
      expect(diagnostics).toEqual([
        expect.objectContaining({
          code: "KST_UNCAUGHT_REACTIVE_ERROR",
          fault: "user",
          repairId: "fix-node-body",
          params: expect.objectContaining({ slot: APP }),
        }),
      ]);
      expect(attempts).toBe(1);
      expect(released).toBe(1);
      expect(childOwnerKeys()).toEqual({ live: [], held: [] });
    } finally {
      handler.uninstall();
    }
  });

  it("disposes a Show-branch child on the flip instead of holding it", () => {
    const store = installClientExecution();
    const log = newLog();
    const Child = widget(log);
    const [open, setOpen] = createSignal(true);
    store._$define(APP, () =>
      createComponent(store._$at(Show as Component, site("s1"), "show") as Component, {
        get when() {
          return open();
        },
        get children() {
          return createComponent(
            store._$at(Child as Component, site("s2"), "site") as Component,
            {},
          );
        },
      }),
    );
    mount(() => createComponent(store._$ref(APP) as Component, {}));
    flush();
    expect(log.constructions).toBe(1);
    expect(childOwnerKeys().live).toEqual(["show:s1:t/s2"]);

    setOpen(false);
    flush();
    // A branch flip is a real removal: disposed at once, never held, so re-opening cannot inherit
    // the deleted branch's instance.
    expect(log.disposals).toBe(1);
    expect(childOwnerKeys()).toEqual({ live: [], held: [] });

    setOpen(true);
    flush();
    expect(log.constructions).toBe(2);
  });

  /**
   * A conditional expression has no control-flow link, so its child's chain is body-level. Hiding
   * it re-runs only the expression: no body pass of the slot node follows to reclaim the child, so
   * it is disposed at once rather than held for a patch's sweep (forever on an unpatched page).
   */
  it.each(["the body", "a hoisted child's children"])(
    "disposes a conditional child in %s when the condition hides it",
    (where) => {
      const store = installClientExecution();
      const log = newLog();
      const Child = widget(log);
      const Outer = (props: { children: JSX.Element }) => <section>{props.children}</section>;
      const [shown, setShown] = createSignal(true);
      const conditional = () =>
        shown() &&
        createComponent(store._$at(Child as Component, site("s2"), "site") as Component, {
          label: "x",
        });
      store._$define(
        APP,
        where === "the body"
          ? () => <main>{conditional()}</main>
          : () =>
              createComponent(store._$at(Outer as Component, site("s1"), "site") as Component, {
                get children() {
                  return conditional();
                },
              }),
      );
      const host = mount(() => createComponent(store._$ref(APP) as Component, {}));
      flush();
      const key = where === "the body" ? "s2" : "s1/s2";
      expect(childOwnerKeys().live).toContain(key);

      setShown(false);
      flush();
      expect(host.querySelector("button")).toBeNull();
      expect(log.disposals).toBe(1);
      expect(childOwnerKeys().held).toEqual([]);
      expect(childOwnerKeys().live).not.toContain(key);

      setShown(true);
      flush();
      expect(log.constructions).toBe(2);
      expect(host.querySelector("button")).toBe(log.nodes[1]);
    },
  );

  it("disposes a nested child with its parent when a patch changes the parent's binding", async () => {
    const store = installClientExecution();
    const log = newLog();
    const Child = widget(log);
    const Outer = (props: { children: JSX.Element }) => <section>{props.children}</section>;
    const Other = (props: { children: JSX.Element }) => <article>{props.children}</article>;
    const body = (Parent: Component<{ children: JSX.Element }>) => () =>
      createComponent(store._$at(Parent as Component, site("s1"), "site") as Component, {
        get children() {
          return createComponent(store._$at(Child as Component, site("s2"), "site") as Component, {
            label: "x",
          });
        },
      });
    store._$define(APP, body(Outer));
    const host = mount(() => createComponent(store._$ref(APP) as Component, {}));
    flush();
    expect(log.constructions).toBe(1);

    const tx = beginPatch(
      { write: [APP], add: [], remove: [] },
      { store, report: () => undefined },
    );
    tx.land(APP, body(Other));
    await tx.settled;
    flush();

    expect(host.querySelector("article > button")).toBe(log.nodes[1]);
    expect(log.constructions).toBe(2);
    expect(log.disposals).toBe(1);
    expect(childOwnerKeys()).toEqual({ live: expect.arrayContaining(["s1", "s1/s2"]), held: [] });
  });

  it("keeps a reactive children prop live across the patch", async () => {
    const store = installClientExecution();
    const log = newLog();
    const Child = widget(log);
    const [count, setCount] = createSignal(1);
    const body = () => () =>
      createComponent(store._$at(Child as Component, site("s1"), "site") as Component, {
        get children() {
          return count();
        },
      });
    store._$define(APP, body());
    const host = mount(() => createComponent(store._$ref(APP) as Component, {}));
    flush();
    const first = host.querySelector("button")!;
    expect(first.textContent).toBe("1");
    setCount(2);
    flush();
    expect(first.textContent).toBe("2");

    const tx = beginPatch(
      { write: [APP], add: [], remove: [] },
      { store, report: () => undefined },
    );
    tx.land(APP, body());
    await tx.settled;
    flush();
    sweepChildOwners();
    expect(log.constructions).toBe(1);
    expect(host.querySelector("button")).toBe(first);
    setCount(3);
    flush();
    expect(first.textContent).toBe("3");
  });

  it("keeps an open catalog Dialog open and re-renders its portal body across the patch", async () => {
    // BUG-027. Kobalte's controllable `open` is a writable derived signal over the absent `open`
    // prop. Invalidating every prop reader on a body swap recomputed it to `defaultOpen` and closed
    // the Dialog; only readers of props the successor resolves differently may re-run. The trigger
    // node pins the presence/value split: a descriptor read inside Polymorphic's rendering memo
    // must not rebuild the button when only `children` changed.
    const store = installClientExecution();
    const body = (trigger: string, text: string) => () =>
      createComponent(store._$at(Dialog as Component, site("s1"), "site") as Component, {
        get children() {
          return [
            createComponent(
              store._$at(DialogTrigger as Component, site("s2"), "site") as Component,
              {
                as: Button,
                children: trigger,
              },
            ),
            createComponent(
              store._$at(DialogContent as Component, site("s3"), "site") as Component,
              {
                children: text,
              },
            ),
          ];
        },
      });
    store._$define(APP, body("Open", "Hello"));
    const host = mount(() => createComponent(store._$ref(APP) as Component, {}));
    flush();
    const trigger = host.querySelector("button")!;
    trigger.click();
    flush();
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("Hello");

    const tx = beginPatch(
      { write: [APP], add: [], remove: [] },
      { store, report: () => undefined },
    );
    tx.land(APP, body("Next", "Successor"));
    await tx.settled;
    flush();
    sweepChildOwners();

    expect(host.querySelector("button")).toBe(trigger);
    expect(trigger.textContent).toBe("Next");
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    const dialogs = document.querySelectorAll('[role="dialog"]');
    expect(dialogs).toHaveLength(1);
    expect(dialogs[0]!.textContent).toContain("Successor");
    expect(dialogs[0]!.textContent).not.toContain("Hello");
  });

  it("keeps a catalog DatePicker content reactive after an enclosing patch", async () => {
    // A lazy catalog export: its implementation loads on first render. A successor must keep the
    // open popover and its calendar's owners, so month navigation still updates the same nodes.
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    const store = installClientExecution();
    store._$define(
      ROW,
      () => () =>
        createComponent(store._$at(DatePicker as Component, site("s1", ROW), "site") as Component, {
          label: "Due",
        }),
    );
    const app = () =>
      createComponent(
        store._$at(store._$ref(ROW) as Component, site("s0"), "site") as Component,
        {},
      );
    store._$define(APP, app);
    const host = mount(() => createComponent(store._$ref(APP) as Component, {}));
    const settle = async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      flush();
    };
    const trigger = await vi.waitFor(
      () => {
        flush();
        const found = host.querySelector<HTMLButtonElement>(
          'button[aria-label="Open Due calendar"]',
        );
        if (found === null) throw new Error("date picker not rendered");
        return found;
      },
      { timeout: 10_000 },
    );
    trigger.click();
    await settle();
    const content = await vi.waitFor(() => {
      const found = document.querySelector<HTMLElement>('[role="dialog"]');
      if (found?.querySelector('[role="grid"]') == null) throw new Error("calendar not open");
      return found;
    });
    const month = () =>
      [
        ...content.querySelectorAll(
          '[role="gridcell"] > [role="button"]:not([data-outside-month])',
        ),
      ].map((cell) => cell.getAttribute("data-value")!.slice(0, 7))[0];
    const next = () => content.querySelector<HTMLButtonElement>('button[aria-label="Next"]')!;
    const baseline = month();
    next().click();
    await settle();
    expect(month()).not.toBe(baseline);

    const tx = beginPatch(
      { write: [APP], add: [], remove: [] },
      { store, report: () => undefined },
    );
    tx.land(APP, app);
    await tx.settled;
    flush();
    sweepChildOwners();
    await settle();
    expect(host.querySelector('button[aria-label="Open Due calendar"]')).toBe(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(content.isConnected).toBe(true);
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
    const before = month();
    next().click();
    await settle();
    expect(month()).not.toBe(before);
  });

  it("keeps catalog Combobox option selection live after an enclosing patch", async () => {
    const scrollIntoView = Object.getOwnPropertyDescriptor(Element.prototype, "scrollIntoView");
    Object.defineProperty(Element.prototype, "scrollIntoView", {
      configurable: true,
      value: () => undefined,
    });
    mounted.push(() => {
      if (scrollIntoView === undefined) Reflect.deleteProperty(Element.prototype, "scrollIntoView");
      else Object.defineProperty(Element.prototype, "scrollIntoView", scrollIntoView);
    });
    const store = installClientExecution();
    const family = () => () =>
      createComponent(store._$at(Combobox as Component, site("s1", ROW), "site") as Component, {
        options: ["Apple", "Banana"],
        itemComponent: (props: { item: unknown }) =>
          createComponent(
            store._$at(ComboboxItem as Component, site("s2", ROW), "site") as Component,
            {
              item: props.item,
              get children() {
                return createComponent(
                  store._$at(ComboboxItemLabel as Component, site("s3", ROW), "site") as Component,
                  { children: (props.item as { rawValue: string }).rawValue },
                );
              },
            },
          ),
        get children() {
          return [
            createComponent(
              store._$at(ComboboxControl as Component, site("s4", ROW), "site") as Component,
              {
                "aria-label": "Fruit",
                get children() {
                  return [
                    createComponent(
                      store._$at(ComboboxInput as Component, site("s5", ROW), "site") as Component,
                      {},
                    ),
                    createComponent(
                      store._$at(
                        ComboboxTrigger as Component,
                        site("s6", ROW),
                        "site",
                      ) as Component,
                      {},
                    ),
                  ];
                },
              },
            ),
            createComponent(
              store._$at(ComboboxContent as Component, site("s7", ROW), "site") as Component,
              {},
            ),
          ];
        },
      });
    store._$define(ROW, family());
    const app = () =>
      createComponent(
        store._$at(store._$ref(ROW) as Component, site("s0"), "site") as Component,
        {},
      );
    store._$define(APP, app);
    const host = mount(() => createComponent(store._$ref(APP) as Component, {}));
    const settle = async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      flush();
    };
    const input = host.querySelector<HTMLInputElement>("input")!;
    const trigger = host.querySelector<HTMLButtonElement>("button")!;
    trigger.click();
    input.value = "Ban";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await settle();
    expect(
      [...document.querySelectorAll('[role="option"]')].map((option) => option.textContent?.trim()),
    ).toEqual(["Banana"]);
    document.querySelector<HTMLElement>('[role="option"]')?.click();
    await settle();
    expect(input.value).toBe("Banana");

    const tx = beginPatch(
      { write: [APP], add: [], remove: [] },
      { store, report: () => undefined },
    );
    tx.land(APP, app);
    await tx.settled;
    flush();
    sweepChildOwners();
    input.value = "App";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await settle();
    expect(
      [...document.querySelectorAll('[role="option"]')].map((option) => option.textContent?.trim()),
    ).toEqual(["Apple"]);
    document.querySelector<HTMLElement>('[role="option"]')?.click();
    await settle();
    expect(input.value).toBe("Apple");
  });

  it("updates catalog Select value after an enclosing patch", async () => {
    const scrollIntoView = Object.getOwnPropertyDescriptor(Element.prototype, "scrollIntoView");
    Object.defineProperty(Element.prototype, "scrollIntoView", {
      configurable: true,
      value: () => undefined,
    });
    mounted.push(() => {
      if (scrollIntoView === undefined) Reflect.deleteProperty(Element.prototype, "scrollIntoView");
      else Object.defineProperty(Element.prototype, "scrollIntoView", scrollIntoView);
    });
    const store = installClientExecution();
    let valueCleanups = 0;
    const family = () => () =>
      createComponent(store._$at(Select as Component, site("s1", ROW), "site") as Component, {
        options: ["Apple", "Banana"],
        placeholder: "Choose a fruit",
        itemComponent: (props: { item: unknown }) =>
          createComponent(
            store._$at(SelectItem as Component, site("s2", ROW), "site") as Component,
            { item: props.item, children: (props.item as { rawValue: string }).rawValue },
          ),
        get children() {
          return [
            createComponent(
              store._$at(SelectTrigger as Component, site("s3", ROW), "site") as Component,
              {
                "aria-label": "Fruit",
                get children() {
                  return createComponent(
                    store._$at(SelectValue as Component, site("s4", ROW), "site") as Component,
                    {
                      children: (state: { selectedOption: () => string | undefined }) => {
                        onCleanup(() => {
                          valueCleanups += 1;
                        });
                        return state.selectedOption();
                      },
                    },
                  );
                },
              },
            ),
            createComponent(
              store._$at(SelectContent as Component, site("s5", ROW), "site") as Component,
              {},
            ),
          ];
        },
      });
    store._$define(ROW, family());
    const app = () =>
      createComponent(
        store._$at(store._$ref(ROW) as Component, site("s0"), "site") as Component,
        {},
      );
    store._$define(APP, app);
    const host = mount(() => createComponent(store._$ref(APP) as Component, {}));
    const settle = async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      flush();
    };
    const trigger = host.querySelector<HTMLButtonElement>('button[aria-label="Fruit"]')!;
    const choose = async (name: string) => {
      trigger.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0 }));
      await settle();
      const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
        (candidate) => candidate.textContent?.trim() === name,
      );
      expect(option).toBeDefined();
      option!.click();
      await settle();
      expect(trigger.textContent?.trim()).toContain(name);
    };
    await choose("Banana");
    await choose("Apple");

    const tx = beginPatch(
      { write: [APP], add: [], remove: [] },
      { store, report: () => undefined },
    );
    tx.land(APP, app);
    await tx.settled;
    flush();
    sweepChildOwners();
    expect(host.querySelector<HTMLButtonElement>('button[aria-label="Fruit"]')).toBe(trigger);
    await choose("Banana");
    const beforeUnmount = valueCleanups;
    mounted.pop()!();
    sweepChildOwners();
    expect(trigger.isConnected).toBe(false);
    expect(valueCleanups).toBeGreaterThan(beforeUnmount);
  });

  it("tracks a deferred callable once per update under its authored chain", () => {
    const store = installClientExecution();
    const [value, setValue] = createSignal(0);
    const calls: string[][] = [];
    const nested: string[][] = [];
    let cleanups = 0;
    const Reader = (props: { children?: () => number }) => {
      const node = document.createElement("span");
      createRoot(
        () => {
          installChain(["foreign"]);
          createEffect(
            () => props.children?.(),
            (next) => {
              node.textContent = String(next);
            },
          );
        },
        { transparent: true },
      );
      return node;
    };
    store._$define(APP, () =>
      createComponent(store._$at(Reader as Component, site("s1"), "site") as Component, {
        children: () => {
          calls.push([...currentChain()]);
          createRoot(() => {
            nested.push([...currentChain()]);
          });
          onCleanup(() => {
            cleanups += 1;
          });
          return value();
        },
      }),
    );
    const host = mount(() => createComponent(store._$ref(APP) as Component, {}));
    flush();
    expect(host.textContent).toBe("0");
    expect(calls).toEqual([["s1"]]);
    expect(nested).toEqual([["s1"]]);

    setValue(1);
    flush();
    expect(host.textContent).toBe("1");
    expect(calls).toEqual([["s1"], ["s1"]]);
    expect(nested).toEqual([["s1"], ["s1"]]);
    expect(cleanups).toBe(1);

    mounted.pop()!();
    sweepChildOwners();
    expect(cleanups).toBe(2);
  });

  it("carries an authored slot's host inside a hoisted child's children across an enclosing patch", async () => {
    // `<Theme value="dark"><Nested /></Theme>`: the provider is hoisted, `Nested` is an authored
    // slot evaluated by the provider's retained `children` memo. A successor of the enclosing body
    // re-evaluates that memo, which mints a new `Nested` slot node; its intrinsic host must still be
    // the exact predecessor node, as for an authored slot directly in the patched body.
    const store = installClientExecution();
    const Parent = (props: { children?: unknown }) => {
      const node = document.createElement("section");
      insert(node, () => props.children as JSX.Element);
      return node;
    };
    let rows = 0;
    store._$define(ROW, () => {
      rows += 1;
      return stableClone(() => document.createElement("input"));
    });
    const body = () => () =>
      createComponent(store._$at(Parent as Component, site("s1"), "site") as Component, {
        get children() {
          return createComponent(
            store._$at(store._$ref(ROW) as Component, site("s2"), "site") as Component,
            {},
          );
        },
      });
    store._$define(APP, body());
    const host = mount(() => createComponent(store._$ref(APP) as Component, {}));
    flush();
    const section = host.querySelector("section")!;
    const input = host.querySelector("input")!;
    input.value = "typed";
    expect(rows).toBe(1);

    const tx = beginPatch(
      { write: [APP], add: [], remove: [] },
      { store, report: () => undefined },
    );
    tx.land(APP, body());
    await tx.settled;
    flush();
    sweepChildOwners();
    // The successor did re-evaluate the authored children; only identity is carried.
    expect(rows).toBe(2);
    expect(host.querySelector("section")).toBe(section);
    expect(host.querySelector("input")).toBe(input);
    expect(input.isConnected).toBe(true);
    expect(input.value).toBe("typed");
    expect(host.querySelectorAll("input")).toHaveLength(1);
  });

  it("evaluates nested authored children under the site chain, not the detached root", async () => {
    const store = installClientExecution();
    const log = newLog();
    const Child = widget(log);
    let chain: readonly string[] = [];
    store._$define(ROW, () => {
      chain = currentChain();
      return "nested";
    });
    const body = () => () =>
      createComponent(store._$at(Child as Component, site("s1"), "site") as Component, {
        get children() {
          return createComponent(
            store._$at(store._$ref(ROW) as Component, site("s2"), "site") as Component,
            {},
          );
        },
      });
    store._$define(APP, body());
    const host = mount(() => createComponent(store._$ref(APP) as Component, {}));
    flush();
    const first = host.querySelector("button")!;
    // The nested authored slot keys under the ecosystem site's own chain. An empty chain here
    // would mean the children were evaluated inside the hoisted root and every nested occupancy
    // key had collapsed onto the declaration.
    expect(chain).toEqual(["s1", "s2"]);
    expect(log.constructions).toBe(1);

    const tx = beginPatch(
      { write: [APP], add: [], remove: [] },
      { store, report: () => undefined },
    );
    tx.land(APP, body());
    await tx.settled;
    flush();
    sweepChildOwners();
    expect(log.constructions).toBe(1);
    expect(host.querySelector("button")).toBe(first);
    expect(chain).toEqual(["s1", "s2"]);
  });

  it("keys one child per keyed row and survives a reorder", () => {
    const store = installClientExecution();
    const log = newLog();
    const Child = widget(log);
    const [rows, setRows] = createSignal([{ id: "a" }, { id: "b" }]);
    store._$define(APP, () =>
      createComponent(store._$at(For as Component, site("s1"), "for") as Component, {
        get each() {
          return rows();
        },
        keyed: (row: { id: string }) => row.id,
        children: (row: () => { id: string }) =>
          createComponent(store._$at(Child as Component, site("s2"), "site") as Component, {
            get label() {
              return row().id;
            },
          }),
      }),
    );
    mount(() => createComponent(store._$ref(APP) as Component, {}));
    flush();
    expect(log.constructions).toBe(2);
    const rowKeys = [...childOwnerKeys().live];
    expect(rowKeys).toHaveLength(2);
    expect(new Set(rowKeys).size).toBe(2);

    setRows([{ id: "b" }, { id: "a" }]);
    flush();
    // A reorder moves rows; it does not rebuild them.
    expect(log.constructions).toBe(2);
    expect(log.disposals).toBe(0);

    setRows([{ id: "a" }]);
    flush();
    // A removed row is a real removal, disposed at once.
    expect(log.disposals).toBe(1);
    expect(childOwnerKeys().live).toEqual([rowKeys[0]]);
  });

  it("releases a child under a disposed slot node instead of holding it for a sweep", () => {
    const store = installClientExecution();
    const log = newLog();
    const Child = widget(log);
    const [open, setOpen] = createSignal(true);
    store._$define(ROW, () =>
      createComponent(store._$at(Child as Component, site("s3", ROW), "site") as Component, {}),
    );
    store._$define(APP, () =>
      createComponent(store._$at(Show as Component, site("s1"), "show") as Component, {
        get when() {
          return open();
        },
        get children() {
          return createComponent(
            store._$at(store._$ref(ROW) as Component, site("s2"), "site") as Component,
            {},
          );
        },
      }),
    );
    mount(() => createComponent(store._$ref(APP) as Component, {}));
    flush();
    expect(log.constructions).toBe(1);
    // Body-level WITHIN `Row` - the chain shape alone would hold this one across the branch flip,
    // and holding it would let the re-opened branch inherit the deleted instance.
    expect(childOwnerKeys().live).toEqual(["show:s1:t/s2/s3"]);

    setOpen(false);
    flush();
    // The branch flip DISPOSES `Row`'s slot node, and a disposed node is not a re-run, so the
    // child is released at once instead of waiting for a sweep that a flip never triggers.
    expect(log.disposals).toBe(1);
    expect(childOwnerKeys()).toEqual({ live: [], held: [] });

    setOpen(true);
    flush();
    expect(log.constructions).toBe(2);
    expect(childOwnerKeys()).toEqual({ live: ["show:s1:t/s2/s3"], held: [] });
  });

  it("carries the key through two successive migrations", async () => {
    const store = installClientExecution();
    const log = newLog();
    const Child = widget(log);
    const bodyAt = (id: string) => () =>
      createComponent(store._$at(Child as Component, site(id), "site") as Component, {});
    store._$define(APP, bodyAt("s1"));
    const host = mount(() => createComponent(store._$ref(APP) as Component, {}));
    flush();
    const first = host.querySelector("button")!;

    const rename = (from: string, to: string): PlanOps => ({
      renames: [
        {
          from: [{ kind: "site", site: from }],
          to: [{ kind: "site", site: to }],
          declarationSlot: APP,
        },
      ],
      disposals: [],
    });

    for (const [from, to] of [
      ["s1", "s2"],
      ["s2", "s3"],
    ] as const) {
      const plan = planChildMigration(rename(from, to));
      expect(rowsWithinRoot(plan.moves)).toEqual([{ from, to }]);
      applyChildMigration(plan);
      expect(childOwnerKeys().live).toEqual([to]);
      const tx = beginPatch(
        { write: [APP], add: [], remove: [] },
        { store, report: () => undefined },
      );
      tx.land(APP, bodyAt(to));
      await tx.settled;
      flush();
      sweepChildOwners();
    }

    expect(log.constructions).toBe(1);
    expect(log.disposals).toBe(0);
    expect(host.querySelector("button")).toBe(first);
  });

  it("refuses a convergent rename instead of overwriting one child owner with another", () => {
    const store = installClientExecution();
    const log = newLog();
    const Child = widget(log);
    store._$define(APP, () => [
      createComponent(store._$at(Child as Component, site("s1"), "site") as Component, {}),
      createComponent(store._$at(Child as Component, site("s2"), "site") as Component, {}),
    ]);
    mount(() => createComponent(store._$ref(APP) as Component, {}));
    flush();
    expect(childOwnerKeys().live).toEqual(["s1", "s2"]);

    // Both live sites renamed onto one key. The two-pass re-key would `set("s3", ...)` twice and
    // the second write would silently drop the first owner's whole subtree.
    const converge: PlanOps = {
      renames: [
        {
          from: [{ kind: "site", site: "s1" }],
          to: [{ kind: "site", site: "s3" }],
          declarationSlot: APP,
        },
        {
          from: [{ kind: "site", site: "s2" }],
          to: [{ kind: "site", site: "s3" }],
          declarationSlot: APP,
        },
      ],
      disposals: [],
    };
    const plan = planChildMigration(converge);
    expect(rowsWithinRoot(plan.collisions)).toEqual([
      { from: "s1", to: "s3" },
      { from: "s2", to: "s3" },
    ]);
    expect(applyChildMigration(plan)).toBe(false);
    expect(childOwnerKeys().live).toEqual(["s1", "s2"]);
    expect(log.disposals).toBe(0);

    // A rename onto a key this SAME plan vacates is not a collision: `s1 -> s2` while `s2 -> s4`.
    const chained: PlanOps = {
      renames: [
        {
          from: [{ kind: "site", site: "s1" }],
          to: [{ kind: "site", site: "s2" }],
          declarationSlot: APP,
        },
        {
          from: [{ kind: "site", site: "s2" }],
          to: [{ kind: "site", site: "s4" }],
          declarationSlot: APP,
        },
      ],
      disposals: [],
    };
    const ok = planChildMigration(chained);
    expect(ok.collisions).toEqual([]);
    expect(applyChildMigration(ok)).toBe(true);
    expect(childOwnerKeys().live).toEqual(["s2", "s4"]);
    expect(log.disposals).toBe(0);
  });

  it("disposes a child and renames another onto that target without overwriting", () => {
    const store = installClientExecution();
    const log = newLog();
    const Child = widget(log);
    store._$define(APP, () => [
      createComponent(store._$at(Child as Component, site("s1"), "site") as Component, {}),
      createComponent(store._$at(Child as Component, site("s2"), "site") as Component, {}),
    ]);
    const host = mount(() => createComponent(store._$ref(APP) as Component, {}));
    flush();
    expect(log.constructions).toBe(2);
    const first = log.nodes[0]!;
    const second = log.nodes[1]!;
    expect(host.querySelectorAll("button")[0]).toBe(first);
    expect(host.querySelectorAll("button")[1]).toBe(second);

    const plan = planChildMigration({
      renames: [
        {
          from: [{ kind: "site", site: "s2" }],
          to: [{ kind: "site", site: "s1" }],
          declarationSlot: APP,
        },
      ],
      disposals: [{ path: [{ kind: "site", site: "s1" }], declarationSlot: APP }],
    });
    expect(plan.collisions).toEqual([]);
    expect(plan.disposed.map(withinRoot)).toEqual(["s1"]);
    expect(rowsWithinRoot(plan.moves)).toEqual([{ from: "s2", to: "s1" }]);
    expect(applyChildMigration(plan)).toBe(true);
    expect(childOwnerKeys()).toEqual({ live: ["s1"], held: [] });
    expect(log.disposals).toBe(1);
    expect(log.constructions).toBe(2);
  });

  it("keeps the shifted child through beginPatch dispose+rename", async () => {
    const store = installClientExecution();
    const log = newLog();
    const Child = widget(log);
    store._$define(APP, () => [
      createComponent(store._$at(Child as Component, site("s1"), "site") as Component, {}),
      createComponent(store._$at(Child as Component, site("s2"), "site") as Component, {}),
    ]);
    const host = mount(() => createComponent(store._$ref(APP) as Component, {}));
    flush();
    expect(log.constructions).toBe(2);
    const second = log.nodes[1]!;
    const sites: PlanOps = {
      renames: [
        {
          from: [{ kind: "site", site: "s2" }],
          to: [{ kind: "site", site: "s1" }],
          declarationSlot: APP,
        },
      ],
      disposals: [{ path: [{ kind: "site", site: "s1" }], declarationSlot: APP }],
    };
    const tx = beginPatch(
      { write: [APP], add: [], remove: [] },
      { store, applicationPlan: sites, report: () => undefined },
    );
    tx.land(APP, () =>
      createComponent(store._$at(Child as Component, site("s1"), "site") as Component, {}),
    );
    await tx.settled;
    flush();
    expect(log.constructions).toBe(2);
    expect(log.disposals).toBe(1);
    expect(host.querySelector("button")).toBe(second);
    expect(Object.is(host.querySelector("button"), second)).toBe(true);
    expect(childOwnerKeys()).toEqual({ live: ["s1"], held: [] });
  });

  it("inverts a vacant rename on journal rollback and refuses an occupied target", () => {
    const store = installClientExecution();
    const log = newLog();
    const Child = widget(log);
    store._$define(APP, () => [
      createComponent(store._$at(Child as Component, site("s1"), "site") as Component, {}),
      createComponent(store._$at(Child as Component, site("s2"), "site") as Component, {}),
    ]);
    const host = mount(() => createComponent(store._$ref(APP) as Component, {}));
    flush();
    const first = host.querySelectorAll("button")[0]!;
    const second = host.querySelectorAll("button")[1]!;

    const occupied = planChildMigration({
      renames: [
        {
          from: [{ kind: "site", site: "s1" }],
          to: [{ kind: "site", site: "s2" }],
          declarationSlot: APP,
        },
      ],
      disposals: [],
    });
    expect(rowsWithinRoot(occupied.collisions)).toEqual([{ from: "s1", to: "s2" }]);
    expect(applyChildMigration(occupied)).toBe(false);
    expect([...childOwnerKeys().live].sort()).toEqual(["s1", "s2"]);
    expect(host.querySelectorAll("button")[0]).toBe(first);
    expect(host.querySelectorAll("button")[1]).toBe(second);

    const journal = createMigrationJournal();
    const vacant = planChildMigration({
      renames: [
        {
          from: [{ kind: "site", site: "s1" }],
          to: [{ kind: "site", site: "s3" }],
          declarationSlot: APP,
        },
      ],
      disposals: [],
    });
    expect(applyChildMigration(vacant, journal)).toBe(true);
    expect([...childOwnerKeys().live].sort()).toEqual(["s2", "s3"]);
    journal.rollback();
    expect([...childOwnerKeys().live].sort()).toEqual(["s1", "s2"]);
    expect(host.querySelectorAll("button")[0]).toBe(first);
    expect(host.querySelectorAll("button")[1]).toBe(second);
    expect(log.disposals).toBe(0);
  });

  it("restores last-good child identity when rollback unparks a dispose+rename", () => {
    const store = installClientExecution();
    const log = newLog();
    const Child = widget(log);
    store._$define(APP, () => [
      createComponent(store._$at(Child as Component, site("s1"), "site") as Component, {}),
      createComponent(store._$at(Child as Component, site("s2"), "site") as Component, {}),
    ]);
    const host = mount(() => createComponent(store._$ref(APP) as Component, {}));
    flush();
    const first = host.querySelectorAll("button")[0]!;
    const second = host.querySelectorAll("button")[1]!;
    const journal = createMigrationJournal();
    const plan = planChildMigration({
      renames: [
        {
          from: [{ kind: "site", site: "s2" }],
          to: [{ kind: "site", site: "s1" }],
          declarationSlot: APP,
        },
      ],
      disposals: [{ path: [{ kind: "site", site: "s1" }], declarationSlot: APP }],
    });
    expect(applyChildMigration(plan, journal)).toBe(true);
    expect(childOwnerKeys()).toEqual({ live: ["s1"], held: [] });
    expect(second.isConnected).toBe(true);
    journal.rollback();
    expect([...childOwnerKeys().live].sort()).toEqual(["s1", "s2"]);
    expect(host.querySelectorAll("button")[0]).toBe(first);
    expect(host.querySelectorAll("button")[1]).toBe(second);
    expect(first.isConnected).toBe(true);
    expect(second.isConnected).toBe(true);
    expect(log.disposals).toBe(0);
  });

  it("disposes parked children on commit so a later rollback cannot restore them", () => {
    const store = installClientExecution();
    const log = newLog();
    const Child = widget(log);
    store._$define(APP, () => [
      createComponent(store._$at(Child as Component, site("s1"), "site") as Component, {}),
      createComponent(store._$at(Child as Component, site("s2"), "site") as Component, {}),
    ]);
    mount(() => createComponent(store._$ref(APP) as Component, {}));
    flush();
    const journal = createMigrationJournal();
    const plan = planChildMigration({
      renames: [
        {
          from: [{ kind: "site", site: "s2" }],
          to: [{ kind: "site", site: "s1" }],
          declarationSlot: APP,
        },
      ],
      disposals: [{ path: [{ kind: "site", site: "s1" }], declarationSlot: APP }],
    });
    expect(applyChildMigration(plan, journal)).toBe(true);
    expect(log.disposals).toBe(0);
    journal.commit();
    expect(log.disposals).toBe(1);
    expect(childOwnerKeys()).toEqual({ live: ["s1"], held: [] });
    journal.rollback();
    expect(log.disposals).toBe(1);
    expect(childOwnerKeys()).toEqual({ live: ["s1"], held: [] });
  });

  it("treats a held child as occupancy that collides with a rename onto its key", async () => {
    // One root instance: occupancy is per root (see the next case).
    const store = installClientExecution();
    const log = newLog();
    const Child = widget(log);
    store._$define(APP, () => [
      createComponent(store._$at(Child as Component, site("s1"), "site") as Component, {}),
      createComponent(store._$at(Child as Component, site("s2"), "site") as Component, {}),
    ]);
    mount(() => createComponent(store._$ref(APP) as Component, {}));
    flush();
    expect([...childOwnerKeys().live].sort()).toEqual(["s1", "s2"]);

    const failed = beginPatch(
      { write: [APP], add: [], remove: [] },
      { store, report: () => undefined },
    );
    failed.land(APP, null);
    await failed.settled;
    flush();
    expect([...childOwnerKeys().held].sort()).toEqual(["s1", "s2"]);
    expect(childOwnerKeys().live).toEqual([]);

    const plan = planChildMigration({
      renames: [
        {
          from: [{ kind: "site", site: "s2" }],
          to: [{ kind: "site", site: "s1" }],
          declarationSlot: APP,
        },
      ],
      disposals: [],
    });
    expect(rowsWithinRoot(plan.collisions)).toEqual([{ from: "s2", to: "s1" }]);
    expect(applyChildMigration(plan)).toBe(false);
    expect([...childOwnerKeys().held].sort()).toEqual(["s1", "s2"]);
    expect(log.disposals).toBe(0);
  });

  it("never lets one root instance reclaim another root's child at the same site text", () => {
    // Site ids are numbered per declaration, so both bodies place their child at `s1`. Keyed by
    // chain text alone, B's claim reclaimed A's live instance: one construction, and A's button
    // moved into B with no diagnostic.
    const store = installClientExecution();
    const log = newLog();
    const Child = widget(log);
    const box = (name: string, decl: SlotId) => () => {
      const node = document.createElement("section");
      node.dataset.decl = name;
      insert(
        node,
        createComponent(store._$at(Child as Component, site("s1", decl), "site") as Component, {
          label: name,
          children: name,
        }),
      );
      return node;
    };
    store._$define(ROW, box("A", ROW));
    store._$define(SIDE, box("B", SIDE));
    const host = mount(() => (
      <>
        {createComponent(store._$ref(ROW) as Component, {})}
        {createComponent(store._$ref(SIDE) as Component, {})}
      </>
    ));
    flush();

    expect(log.constructions).toBe(2);
    expect(host.querySelector('[data-decl="A"] > button')?.textContent).toBe("A");
    expect(host.querySelector('[data-decl="B"] > button')?.textContent).toBe("B");
    expect(childOwnerKeys().live).toEqual(["s1", "s1"]);
  });

  it("plans the entry's rows in the entry's root only: another root's equal text neither moves nor collides", () => {
    // APP is the entry, the root the rows are anchored at. SIDE is another root instance with a
    // child at the rename's source text AND one at its target text. Applied there by text, SIDE's
    // `s1` would move onto its own live `s2` (a collision) or, with shared keys, APP's move would
    // collide with SIDE's `s2`.
    const store = installClientExecution();
    const log = newLog();
    const Child = widget(log);
    store._$define(APP, () =>
      createComponent(store._$at(Child as Component, site("s1"), "site") as Component, {
        label: "app",
      }),
    );
    store._$define(SIDE, () => [
      createComponent(store._$at(Child as Component, site("s1", SIDE), "site") as Component, {
        label: "side-1",
      }),
      createComponent(store._$at(Child as Component, site("s2", SIDE), "site") as Component, {
        label: "side-2",
      }),
    ]);
    // Two bare mounts: two root instances.
    const host = mount(() => (
      <>
        {createComponent(store._$ref(APP) as Component, {})}
        {createComponent(store._$ref(SIDE) as Component, {})}
      </>
    ));
    flush();
    const buttons = [...host.querySelectorAll("button")];

    const plan = planChildMigration({
      renames: [
        {
          from: [{ kind: "site", site: "s1" }],
          to: [{ kind: "site", site: "s2" }],
          declarationSlot: APP,
        },
      ],
      disposals: [],
    });
    expect(plan.collisions).toEqual([]);
    expect(rowsWithinRoot(plan.moves)).toEqual([{ from: "s1", to: "s2" }]);
    expect(applyChildMigration(plan)).toBe(true);
    expect([...childOwnerKeys().live].sort()).toEqual(["s1", "s2", "s2"]);
    expect([...host.querySelectorAll("button")]).toEqual(buttons);
    expect(log.disposals).toBe(0);
  });

  it("keeps another root's child when a patch disposes the entry's child at the same text", async () => {
    const store = installClientExecution();
    const log = newLog();
    const Child = widget(log);
    store._$define(APP, () =>
      createComponent(store._$at(Child as Component, site("s1"), "site") as Component, {
        label: "app",
      }),
    );
    store._$define(SIDE, () =>
      createComponent(store._$at(Child as Component, site("s1", SIDE), "site") as Component, {
        label: "side",
      }),
    );
    const host = mount(() => (
      <>
        {createComponent(store._$ref(APP) as Component, {})}
        {createComponent(store._$ref(SIDE) as Component, {})}
      </>
    ));
    flush();
    const side = host.querySelector('[data-label="side"]');
    expect(side).not.toBeNull();

    const tx = beginPatch(
      { write: [APP], add: [], remove: [] },
      {
        store,
        report: () => undefined,
        applicationPlan: {
          renames: [],
          disposals: [{ path: [{ kind: "site", site: "s1" }], declarationSlot: APP }],
        },
      },
    );
    tx.land(APP, () => null);
    expect(await tx.settled).toEqual({ landed: [APP], failed: [] });
    flush();

    expect(host.querySelector('[data-label="app"]')).toBeNull();
    expect(host.querySelector('[data-label="side"]')).toBe(side);
    expect(childOwnerKeys()).toEqual({ live: ["s1"], held: [] });
    expect(log.disposals).toBe(1);
  });

  it("does not let an entry row reach a held child's occupancy in another root", async () => {
    // The two-declaration shape: APP's child is held after a failed patch, SIDE (another root) has
    // a live child at `s2`. A row anchored at APP renaming `s2 -> s1` names nothing in APP's root,
    // so it neither moves SIDE's child nor reports a collision with APP's held one.
    const store = installClientExecution();
    const log = newLog();
    const Child = widget(log);
    store._$define(APP, () =>
      createComponent(store._$at(Child as Component, site("s1"), "site") as Component, {}),
    );
    store._$define(SIDE, () =>
      createComponent(store._$at(Child as Component, site("s2", SIDE), "site") as Component, {}),
    );
    mount(() => (
      <>
        {createComponent(store._$ref(APP) as Component, {})}
        {createComponent(store._$ref(SIDE) as Component, {})}
      </>
    ));
    flush();
    expect([...childOwnerKeys().live].sort()).toEqual(["s1", "s2"]);

    const failed = beginPatch(
      { write: [APP], add: [], remove: [] },
      { store, report: () => undefined },
    );
    failed.land(APP, null);
    await failed.settled;
    flush();
    expect(childOwnerKeys().held).toEqual(["s1"]);
    expect(childOwnerKeys().live).toEqual(["s2"]);

    const plan = planChildMigration({
      renames: [
        {
          from: [{ kind: "site", site: "s2" }],
          to: [{ kind: "site", site: "s1" }],
          declarationSlot: APP,
        },
      ],
      disposals: [],
    });
    expect(plan.moves).toEqual([]);
    expect(plan.collisions).toEqual([]);
    expect(applyChildMigration(plan)).toBe(true);
    expect(childOwnerKeys().held).toEqual(["s1"]);
    expect(childOwnerKeys().live).toEqual(["s2"]);
    expect(log.disposals).toBe(0);
  });

  it("does not resurrect a held child after a successful patch removed the site", async () => {
    const store = installClientExecution();
    const log = newLog();
    const Child = widget(log);
    const withChild = () => () =>
      createComponent(store._$at(Child as Component, site("s1"), "site") as Component, {});
    store._$define(APP, withChild());
    const host = mount(() => createComponent(store._$ref(APP) as Component, {}));
    flush();
    const first = host.querySelector("button");
    expect(log.constructions).toBe(1);

    const gone = beginPatch(
      { write: [APP], add: [], remove: [] },
      { store, report: () => undefined },
    );
    gone.land(APP, () => document.createElement("span"));
    await gone.settled;
    flush();
    expect(childOwnerKeys(store)).toEqual({ live: [], held: [] });
    expect(log.disposals).toBe(1);

    const back = beginPatch(
      { write: [APP], add: [], remove: [] },
      { store, report: () => undefined },
    );
    back.land(APP, withChild());
    await back.settled;
    flush();
    expect(log.constructions).toBe(2);
    expect(log.disposals).toBe(1);
    expect(host.querySelector("button")).not.toBe(first);
  });

  it("removes remint DOM residue when rollback restores the predecessor child", async () => {
    const store = installClientExecution();
    const log = newLog();
    const Child = widget(log);
    store._$define(APP, () =>
      createComponent(store._$at(Child as Component, site("s1"), "site") as Component, {
        label: "orig",
      }),
    );
    store._$define(SIDE, () => "side");
    const host = mount(() => (
      <>
        {createComponent(store._$ref(APP) as Component, {})}
        {createComponent(store._$ref(SIDE) as Component, {})}
      </>
    ));
    flush();
    const original = host.querySelector("button");
    expect(log.constructions).toBe(1);

    const sites: PlanOps = {
      renames: [
        {
          from: [{ kind: "site", site: "s1" }],
          to: [{ kind: "site", site: "s2" }],
          declarationSlot: APP,
        },
      ],
      disposals: [],
    };
    const tx = beginPatch(
      { write: [APP, SIDE], add: [], remove: [] },
      { store, applicationPlan: sites, report: () => undefined },
    );
    tx.land(APP, () => [
      createComponent(store._$at(Child as Component, site("s1"), "site") as Component, {
        label: "remint",
      }),
      createComponent(store._$at(Child as Component, site("s2"), "site") as Component, {
        label: "moved",
      }),
    ]);
    flush();
    tx.fail(SIDE, new LoaderFailure(SIDE, "<delta>", "<delta>", "shape"));
    await tx.settled;
    flush();

    expect(childOwnerKeys(store).live).toEqual(["s1"]);
    expect(childOwnerKeys(store).held).toEqual([]);
    expect(host.querySelectorAll("button")).toHaveLength(1);
    expect(host.querySelector("button")).toBe(original);
    expect(original?.isConnected).toBe(true);
    expect(log.disposals).toBe(1);
  });

  it("disposes every child a removed declaration wrote", async () => {
    const store = installClientExecution();
    const log = newLog();
    const Child = widget(log);
    store._$define(ROW, () =>
      createComponent(store._$at(Child as Component, site("s1", ROW), "site") as Component, {}),
    );
    store._$define(APP, () =>
      createComponent(
        store._$at(store._$ref(ROW) as Component, site("s1"), "site") as Component,
        {},
      ),
    );
    mount(() => createComponent(store._$ref(APP) as Component, {}));
    flush();
    expect(log.constructions).toBe(1);

    retireChildOwners(ROW);
    expect(log.disposals).toBe(1);
    expect(childOwnerKeys()).toEqual({ live: [], held: [] });
  });

  it("early retire cleanup throw still disposes later children of the same declaration", () => {
    const store = installClientExecution();
    const early = newLog();
    const later = newLog();
    const Early = widget(early, () => {
      throw new Error("early-retire-boom");
    });
    const Later = widget(later);
    store._$define(ROW, () => [
      createComponent(store._$at(Early as Component, site("s1", ROW), "site") as Component, {}),
      createComponent(store._$at(Later as Component, site("s2", ROW), "site") as Component, {}),
    ]);
    store._$define(APP, () =>
      createComponent(
        store._$at(store._$ref(ROW) as Component, site("s1"), "site") as Component,
        {},
      ),
    );
    const host = mount(() => createComponent(store._$ref(APP) as Component, {}));
    flush();
    expect(early.constructions).toBe(1);
    expect(later.constructions).toBe(1);
    const first = host.querySelectorAll("button")[0];
    const second = host.querySelectorAll("button")[1];
    expect(first).not.toBeNull();
    expect(second).not.toBeNull();

    let thrown: unknown;
    try {
      retireChildOwners(ROW, store);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).message).toBe("early-retire-boom");
    expect(early.disposals).toBe(1);
    expect(later.disposals).toBe(1);
    expect(childOwnerKeys(store)).toEqual({ live: [], held: [] });
    expect(first!.isConnected).toBe(false);
    expect(second!.isConnected).toBe(false);
  });

  it("permanent halt during retire aborts without disposing later children", () => {
    const store = installClientExecution();
    const early = newLog();
    const later = newLog();
    const Early = widget(early, () => {
      throwPermanentReactiveHalt();
    });
    const Later = widget(later);
    store._$define(ROW, () => [
      createComponent(store._$at(Early as Component, site("s1", ROW), "site") as Component, {}),
      createComponent(store._$at(Later as Component, site("s2", ROW), "site") as Component, {}),
    ]);
    store._$define(APP, () =>
      createComponent(
        store._$at(store._$ref(ROW) as Component, site("s1"), "site") as Component,
        {},
      ),
    );
    mount(() => createComponent(store._$ref(APP) as Component, {}));
    flush();
    const before = childOwnerKeys(store);

    let thrown: unknown;
    try {
      retireChildOwners(ROW, store);
    } catch (error) {
      thrown = error;
    }
    expect(isPermanentReactiveHalt(thrown)).toBe(true);
    expect(early.disposals).toBe(1);
    expect(later.disposals).toBe(0);
    expect(childOwnerKeys(store).live).toEqual(before.live.slice(1));
    expect(later.nodes[0]?.isConnected).toBe(true);
  });

  it("parks retired children on a journal and restores original identity on rollback", () => {
    const store = installClientExecution();
    const log = newLog();
    const Child = widget(log);
    store._$define(ROW, () =>
      createComponent(store._$at(Child as Component, site("s1", ROW), "site") as Component, {}),
    );
    store._$define(APP, () =>
      createComponent(
        store._$at(store._$ref(ROW) as Component, site("s1"), "site") as Component,
        {},
      ),
    );
    const host = mount(() => createComponent(store._$ref(APP) as Component, {}));
    flush();
    const first = host.querySelector("button");
    const before = childOwnerKeys(store);
    expect(before.live.length).toBe(1);
    expect(log.constructions).toBe(1);

    const journal = createMigrationJournal();
    retireChildOwners(ROW, store, journal);
    expect(log.disposals).toBe(0);
    expect(childOwnerKeys(store)).toEqual({ live: [], held: [] });
    expect(first?.isConnected).toBe(true);

    journal.rollback();
    expect(childOwnerKeys(store)).toEqual(before);
    expect(host.querySelector("button")).toBe(first);
    expect(first?.isConnected).toBe(true);
    expect(log.constructions).toBe(1);
    expect(log.disposals).toBe(0);
  });

  it("disposes parked retired children on journal commit so a later rollback cannot restore them", () => {
    const store = installClientExecution();
    const log = newLog();
    const Child = widget(log);
    store._$define(ROW, () =>
      createComponent(store._$at(Child as Component, site("s1", ROW), "site") as Component, {}),
    );
    store._$define(APP, () =>
      createComponent(
        store._$at(store._$ref(ROW) as Component, site("s1"), "site") as Component,
        {},
      ),
    );
    mount(() => createComponent(store._$ref(APP) as Component, {}));
    flush();

    const journal = createMigrationJournal();
    retireChildOwners(ROW, store, journal);
    expect(log.disposals).toBe(0);
    journal.commit();
    expect(log.disposals).toBe(1);
    expect(childOwnerKeys(store)).toEqual({ live: [], held: [] });
    journal.rollback();
    expect(log.disposals).toBe(1);
    expect(childOwnerKeys(store)).toEqual({ live: [], held: [] });
  });

  it("overlapping retirement binds cannot steal or delete another journal", () => {
    const store = installClientExecution();
    const rowLog = newLog();
    const sideLog = newLog();
    const RowChild = widget(rowLog);
    const SideChild = widget(sideLog);
    store._$define(ROW, () =>
      createComponent(store._$at(RowChild as Component, site("s1", ROW), "site") as Component, {}),
    );
    store._$define(SIDE, () =>
      createComponent(
        store._$at(SideChild as Component, site("s2", SIDE), "site") as Component,
        {},
      ),
    );
    const host = mount(() => (
      <>
        {createComponent(store._$ref(ROW) as Component, {})}
        {createComponent(store._$ref(SIDE) as Component, {})}
      </>
    ));
    flush();
    const first = host.querySelectorAll("button")[0];
    const second = host.querySelectorAll("button")[1];
    const before = childOwnerKeys(store);
    expect([...before.live].sort()).toEqual(["s1", "s2"]);

    const journalA = createMigrationJournal();
    const journalB = createMigrationJournal();
    const unbindA = bindChildRetirementJournal(journalA, store);
    retireChildOwners(ROW, store);
    const unbindB = bindChildRetirementJournal(journalB, store);
    unbindA();
    retireChildOwners(SIDE, store);
    unbindB();
    expect(rowLog.disposals).toBe(0);
    expect(sideLog.disposals).toBe(0);
    expect(childOwnerKeys(store)).toEqual({ live: [], held: [] });
    expect(first?.isConnected).toBe(true);
    expect(second?.isConnected).toBe(true);

    journalA.rollback();
    expect(childOwnerKeys(store).live).toEqual(["s1"]);
    expect(childOwnerKeys(store).held).toEqual([]);
    expect(first?.isConnected).toBe(true);
    expect(second?.isConnected).toBe(true);
    expect(sideLog.disposals).toBe(0);

    journalB.rollback();
    expect([...childOwnerKeys(store).live].sort()).toEqual(["s1", "s2"]);
    expect(childOwnerKeys(store).held).toEqual([]);
    expect(host.querySelectorAll("button")[0]).toBe(first);
    expect(host.querySelectorAll("button")[1]).toBe(second);
    expect(first?.isConnected).toBe(true);
    expect(second?.isConnected).toBe(true);
    expect(rowLog.constructions).toBe(1);
    expect(sideLog.constructions).toBe(1);
    expect(rowLog.disposals).toBe(0);
    expect(sideLog.disposals).toBe(0);
  });

  it("rename-plus-remove rollback on one journal restores exactly one original child identity", () => {
    const store = installClientExecution();
    const log = newLog();
    const Child = widget(log);
    store._$define(APP, () =>
      createComponent(store._$at(Child as Component, site("s1"), "site") as Component, {}),
    );
    const host = mount(() => createComponent(store._$ref(APP) as Component, {}));
    flush();
    const first = host.querySelector("button");
    const before = childOwnerKeys(store);
    expect(before.live).toEqual(["s1"]);
    expect(log.constructions).toBe(1);

    const journal = createMigrationJournal();
    const plan = planChildMigration(
      {
        renames: [
          {
            from: [{ kind: "site", site: "s1" }],
            to: [{ kind: "site", site: "s2" }],
            declarationSlot: APP,
          },
        ],
        disposals: [],
      },
      store,
    );
    const unbind = bindChildRetirementJournal(journal, store);
    try {
      expect(applyChildMigration(plan, journal, store)).toBe(true);
      expect(childOwnerKeys(store).live).toEqual(["s2"]);
      retireChildOwners(APP, store);
    } finally {
      unbind();
    }
    expect(log.disposals).toBe(0);
    expect(childOwnerKeys(store)).toEqual({ live: [], held: [] });
    expect(first?.isConnected).toBe(true);

    journal.rollback();
    expect(childOwnerKeys(store)).toEqual(before);
    expect(childOwnerKeys(store).live).toEqual(["s1"]);
    expect(host.querySelector("button")).toBe(first);
    expect(first?.isConnected).toBe(true);
    expect(log.constructions).toBe(1);
    expect(log.disposals).toBe(0);
  });

  it("scopes child tables per store so disposing A cannot erase B", () => {
    const storeA = installClientExecution();
    const logA = newLog();
    const ChildA = widget(logA);
    storeA._$define(APP, () =>
      createComponent(storeA._$at(ChildA as Component, site("s1"), "site") as Component, {}),
    );
    mount(() => createComponent(storeA._$ref(APP) as Component, {}));
    flush();
    expect(childOwnerKeys(storeA).live).toEqual(["s1"]);

    const storeB = installClientExecution();
    const logB = newLog();
    const ChildB = widget(logB);
    storeB._$define(APP, () =>
      createComponent(storeB._$at(ChildB as Component, site("s1"), "site") as Component, {}),
    );
    const hostB = mount(() => createComponent(storeB._$ref(APP) as Component, {}));
    flush();
    const nodeB = hostB.querySelector("button");
    expect(childOwnerKeys(storeB).live).toEqual(["s1"]);
    expect(logA.constructions).toBe(1);
    expect(logB.constructions).toBe(1);

    storeA.dispose();
    expect(logA.disposals).toBe(1);
    expect(logB.disposals).toBe(0);
    expect(childOwnerKeys(storeB).live).toEqual(["s1"]);
    expect(hostB.querySelector("button")).toBe(nodeB);
  });

  it("routes a post-mount throw the same way hoisted and unhoisted", () => {
    // The hoisted child's detached root must retain the project component's error routing.
    // Both arms should show the same automatic fallback and publish the same attributed repair.
    const run = (hoist: boolean): void => {
      const store = installClientExecution();
      const [boom, setBoom] = createSignal(false);
      const raw = (props: { boom?: unknown }) => {
        const el = document.createElement("button");
        createEffect(
          () => props.boom,
          (value) => {
            if (value) throw new Error("child effect");
            el.setAttribute("data-ok", "1");
          },
        );
        return el;
      };
      // `_$at` hoists and a bare `createComponent` does not, so that IS the difference between
      // the arms now that `wrapAt` owns the hoisting.
      const props = () => ({
        get boom() {
          return boom();
        },
      });
      store._$define(APP, () =>
        hoist
          ? createComponent(store._$at(raw as Component, site("s1"), "site") as Component, props())
          : createComponent(raw as Component, props()),
      );
      const diagnostics: LoaderDiagnostic[] = [];
      const handler = installClientExecutionErrorHandler({
        emit: (diagnostic) => diagnostics.push(diagnostic),
      });
      try {
        const host = mount(() => createComponent(store._$ref(APP) as Component, {}));
        flush();
        expect(host.querySelector("button")?.getAttribute("data-ok")).toBe("1");
        expect(diagnostics).toEqual([]);
        setBoom(true);
        flush();
        expect(host.querySelector("button")).toBeNull();
        expect(host.querySelector(`[data-component-error="${APP}"]`)?.textContent).toBe(
          "This section could not render.",
        );
        expect(diagnostics).toEqual([
          expect.objectContaining({
            code: "KST_UNCAUGHT_REACTIVE_ERROR",
            fault: "user",
            repairId: "fix-node-body",
            params: expect.objectContaining({ slot: APP }),
          }),
        ]);
      } finally {
        handler.uninstall();
        resetErrorHalt();
        resetChildOwners();
        store.dispose();
      }
    };
    run(false);
    run(true);
  });

  it("leaves an authored local slot on its client slot call", () => {
    const store = installClientExecution();
    const ref = store._$ref(ROW);
    markClientSlotRef(ref);
    expect(isClientSlotRef(ref)).toBe(true);
    expect(hoistedChild(ref as never, site("s1"))).toBe(ref);
    expect(isClientSlotRef(widget(newLog()))).toBe(false);
  });

  it("plans a certified disposal without re-deciding correspondence", () => {
    const store = installClientExecution();
    const log = newLog();
    const Child = widget(log);
    store._$define(APP, () =>
      createComponent(store._$at(Child as Component, site("s1"), "site") as Component, {}),
    );
    mount(() => createComponent(store._$ref(APP) as Component, {}));
    flush();

    expect(planChildMigration(EMPTY_PLAN)).toEqual({
      moves: [],
      disposed: [],
      refusals: [],
      collisions: [],
    });

    const removal: PlanOps = {
      renames: [],
      disposals: [{ path: [{ kind: "site", site: "s1" }], declarationSlot: APP }],
    };
    const plan = planChildMigration(removal);
    expect(plan.disposed.map(withinRoot)).toEqual(["s1"]);
    expect(plan.collisions).toEqual([]);
    expect(applyChildMigration(plan)).toBe(true);
    expect(log.disposals).toBe(1);
    expect(childOwnerKeys()).toEqual({ live: [], held: [] });
  });
});

// ---------------------------------------------------------------------------
// Hydration-id alignment after whole-root hydration has ended
// ---------------------------------------------------------------------------

describe("hoisted child in an id-carrying tree", () => {
  // A hydrated document's owners all carry ids (`hydrate` roots the tree at the render id); a plain
  // CSR `render` tree carries none. An id-carrying root that is not hydrating is the page after
  // hydration ended. The hoisted child's detached root and its deferred-children memo allocate ids
  // through `_idParent`; every owner created below them must still find an id.
  function mountWithIds(fn: () => unknown): HTMLElement {
    const host = document.createElement("div");
    document.body.appendChild(host);
    createRoot(
      (dispose) => {
        insert(host, fn as never);
        mounted.push(() => {
          dispose();
          host.remove();
        });
      },
      { id: "t" },
    );
    return host;
  }

  function Provider(props: { children?: unknown }): HTMLElement {
    const el = document.createElement("section");
    insert(el, () => props.children);
    return el;
  }

  it("constructs a new hoisted child whose children create owners", () => {
    const store = installClientExecution();
    const [open, setOpen] = createSignal(false);
    const [inner] = createSignal(true);
    store._$define(APP, () =>
      createComponent(store._$at(Show as Component, site("s1"), "show") as Component, {
        get when() {
          return open();
        },
        get children() {
          return createComponent(
            store._$at(Provider as Component, site("s2"), "site") as Component,
            {
              get children() {
                return createComponent(
                  store._$at(Show as Component, site("s3"), "show") as Component,
                  {
                    get when() {
                      return inner();
                    },
                    children: "inner",
                  },
                );
              },
            },
          );
        },
      }),
    );
    const host = mountWithIds(() => createComponent(store._$ref(APP) as Component, {}));
    flush();
    expect(host.textContent).toBe("");
    // The provider site is new after the tree was built: a fresh entry, not a hydration claim.
    setOpen(true);
    flush();
    expect(host.textContent).toBe("inner");
  });

  it("reruns a hoisted child's deferred children that create an owner", () => {
    const store = installClientExecution();
    const [n, setN] = createSignal(1);
    store._$define(APP, () =>
      createComponent(store._$at(Provider as Component, site("s1"), "site") as Component, {
        get children() {
          const value = n();
          const doubled = createMemo(() => value * 2);
          return String(doubled());
        },
      }),
    );
    const host = mountWithIds(() => createComponent(store._$ref(APP) as Component, {}));
    flush();
    expect(host.textContent).toBe("2");
    setN(2);
    flush();
    expect(host.textContent).toBe("4");
  });

  // Native hydration marks the hydrate root as a snapshot scope: computations created under it
  // read the server snapshot until `releaseSnapshotScope` walks `_firstChild` and clears them. A
  // detached hoisted root is not reachable that way, so it must never be flagged in the first
  // place - else writes during the pass leave it stale forever. Both cases below compare the
  // hoisted child against the same component inline.
  function snapshotPass(hoisted: boolean, pass: (root: object) => void): void {
    const store = installClientExecution();
    let root: NonNullable<ReturnType<typeof getOwner>> | undefined;
    setSnapshotCapture(true);
    try {
      createRoot(
        () => {
          root = getOwner()!;
          markSnapshotScope(root);
          const binding = hoisted
            ? hoistedChild(snapshotWidget as never, site("s1"))
            : snapshotWidget;
          createComponent(binding as Component, {});
        },
        { id: "t" },
      );
      flush();
      pass(root!);
    } finally {
      setSnapshotCapture(false);
      clearSnapshots();
    }
    mounted.push(() => store.dispose());
  }
  let snapshotWidget: () => Node = () => document.createElement("div");

  for (const hoisted of [false, true]) {
    const label = hoisted ? "hoisted" : "inline";

    it(`delivers a write made during the hydration pass (${label})`, () => {
      const [n, setN] = createSignal(1);
      const seen: number[] = [];
      snapshotWidget = () => {
        const tenfold = createMemo(() => n() * 10);
        createEffect(
          () => tenfold(),
          (value) => {
            seen.push(value);
          },
        );
        return document.createElement("div");
      };
      snapshotPass(hoisted, (root) => {
        setN(2);
        flush();
        releaseSnapshotScope(root as never);
        flush();
      });
      setN(3);
      flush();
      expect(seen).toEqual([10, 20, 30]);
    });

    it(`sees its own mount-effect write after the pass (${label})`, () => {
      let shown = "";
      snapshotWidget = () => {
        const [ready, setReady] = createSignal(false);
        const text = createMemo(() => (ready() ? "mounted" : "pending"));
        createEffect(
          () => text(),
          (value) => {
            shown = value;
          },
        );
        createEffect(
          () => 0,
          () => {
            setReady(true);
          },
        );
        return document.createElement("div");
      };
      snapshotPass(hoisted, (root) => {
        releaseSnapshotScope(root as never);
        flush();
      });
      flush();
      expect(shown).toBe("mounted");
    });
  }
});

// ---------------------------------------------------------------------------
// A lifted `<Program>` placed by a re-running application body
// ---------------------------------------------------------------------------

/**
 * One page host for this file (`installProgramHost` is document state). Each mount request
 * records its container and whether it was disposed; the mount's state lives behind the handle, so
 * "mounted once, never disposed, same container" is exactly "the program's state carried".
 */
const programMounts: Array<{ container: Element; disposed: boolean }> = [];
const PROGRAM_RUNNING: ProgramMountStatus = Object.freeze({
  phase: "running",
  settledHead: null,
  compatibility: "eligible",
  runningRevision: null,
  streaming: false,
  error: null,
  resetSignals: Object.freeze([]),
});
let programHostInstalled = false;
function installProgramTestHost(): void {
  programMounts.length = 0;
  if (programHostInstalled) return;
  programHostInstalled = true;
  installProgramHost({
    mount(request) {
      const row = { container: request.container, disposed: false };
      programMounts.push(row);
      request.container.textContent = `mounted ${programMounts.length}`;
      return {
        status: () => PROGRAM_RUNNING,
        subscribe: () => () => undefined,
        dispose() {
          row.disposed = true;
        },
      };
    },
  });
}

describe("a lifted Program across its application body's re-run", () => {
  it("keeps the mount, its container and its activation when the placing body is patched unchanged", async () => {
    installProgramTestHost();
    const store = installClientExecution();
    // `programId` is a module-scope const of App; the compiled read is a getter over its record.
    const programId = "tool";
    // The compiled ESM shape: the site wrapper is minted per body run, `id` is a plain value and
    // the compiler adds a fresh `__karstProgramSite` literal on every run.
    const body = () => () => {
      const At = store._$at(Program as Component, site("s1"), "site");
      const section = document.createElement("section");
      insert(
        section,
        createComponent(At as Component, {
          id: programId,
          __karstProgramSite: {
            container: {
              kind: "declaration",
              declaration: { scope: "module", modulePath: "app/main.tsx", localName: "App" },
            },
            siteId: "s1",
          },
        }),
      );
      return section;
    };
    store._$define(APP, body());
    const host = mount(() => createComponent(store._$ref(APP) as Component, {}));
    flush();
    expect(programMounts).toHaveLength(1);
    const container = programMounts[0]!.container;
    expect(host.contains(container)).toBe(true);

    const tx = beginPatch(
      { write: [APP], add: [], remove: [] },
      { store, report: () => undefined },
    );
    tx.land(APP, body());
    await tx.settled;
    flush();

    expect(programMounts.map((row) => row.disposed)).toEqual([false]);
    expect(host.contains(container)).toBe(true);
    expect(container.textContent).toBe("mounted 1");
  });
});
