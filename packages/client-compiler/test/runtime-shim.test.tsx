// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createComponent,
  createEffect,
  createMemo,
  createProjection,
  createRoot,
  createSignal,
  createSlotNode,
  Errored,
  flatten,
  flush,
  For,
  getOwner,
  Loading,
  NotReadyError,
  onCleanup,
  Reveal,
  runWithOwner,
  Show,
  slotAccessor,
  swapSlotBody,
  untrack,
  type Component,
  type Signal,
} from "solid-js";
import {
  createContext,
  getContext,
  NoOwnerError,
  resetErrorHalt,
  setContext,
} from "@solidjs/signals";
import { identityAt, identityOf, isAuthoredSite, siteIdentity } from "solid-js/instrument";
import { render, type JSX } from "@solidjs/web";

import { type CurrentClientApplicationPlanV1, type SiteRecord, type SlotId } from "@karst/atlas";

import { buildClientLibrary } from "../src/compile/library-bundle";
import { clientLibraryAssemblyFixture } from "./frozen-client-library-fixture";
import { rewriteSpecifiers } from "../src/compile/specifier-rewrite";
import { markClientSlotRef } from "../../client-runtime/src/image/child-owner";
import { currentChain } from "../../client-runtime/src/image/chain";
import {
  bodyForSlotNode,
  currentSlotNode,
  registryForStore,
} from "../../client-runtime/src/image/registry";
import { rewriteChain } from "../../client-runtime/src/image/site-migration";
import { wrapBody } from "../../client-runtime/src/image/faults";
import { isManagedHost } from "../../client-runtime/src/image/stable-host";
import * as backend from "../../client-runtime/src/image/web-backend";
import {
  assertSingleReactiveInstance,
  currentClient,
  installClientExecution,
  clientFaults,
  resolveSite,
  type ClientExecutionContext,
} from "../../client-runtime/src/image/index";
import {
  clearSiteTables,
  lastUnjoinable,
  setSiteModuleUrl,
} from "../../client-runtime/src/image/sites";
import { resetSingleInstanceForTests } from "../../client-runtime/src/image/single-instance";
import {
  assertManagedQueryCapability,
  managedQueryReadBinderFor,
  type ManagedQueryRead,
} from "../../client-runtime/src/image/managed-query-read";
import { createServerIdentityCell } from "../../client-runtime/src/image/server-identities";

const DEF = "app/main.tsx#TaskList";

type PlanOps = Pick<CurrentClientApplicationPlanV1, "renames" | "disposals">;

function site(id: string, span: SiteRecord["span"] = [1, 0, 20, 0]): SiteRecord {
  return { id, nfId: "n", decl: DEF, span };
}

function unwrapStatusError(error: unknown): unknown {
  return error instanceof Error && "cause" in error ? error.cause : error;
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
  while (mounted.length > 0) mounted.pop()!();
  try {
    currentClient().dispose();
  } catch {
    /* no store */
  }
  clearSiteTables();
  setSiteModuleUrl(undefined);
  resetSingleInstanceForTests();
  resetErrorHalt();
  flush();
});

describe("native signal isolation", () => {
  it("isolates two createSignal calls at different sites and keeps getter/setter identity", () => {
    const client = installClientExecution();
    const chains: Array<readonly string[]> = [];
    const pairs: Array<Signal<number>> = [];
    function Inst() {
      chains.push(currentChain());
      const pair = createSignal(0);
      pairs.push(pair);
      return <span>{pair[0]()}</span>;
    }
    const A = client._$at(Inst, site("s1"), "site");
    const B = client._$at(Inst, site("s2"), "site");
    const hostA = mount(() => createComponent(A as Component, {}));
    const hostB = mount(() => createComponent(B as Component, {}));
    flush();
    expect(chains).toEqual([["s1"], ["s2"]]);
    expect(pairs).toHaveLength(2);
    expect(pairs[0]).not.toBe(pairs[1]);
    expect(pairs[0]![0]).not.toBe(pairs[1]![0]);
    expect(pairs[0]![1]).not.toBe(pairs[1]![1]);
    pairs[0]![1]((p) => p + 1);
    flush();
    expect(pairs[0]![0]()).toBe(1);
    expect(pairs[1]![0]()).toBe(0);
    expect(hostA.textContent).toBe("1");
    expect(hostB.textContent).toBe("0");
  });
});

describe("managed query structural ownership", () => {
  it("disposes a ClientRef query binding when a Show branch leaves a live slot", () => {
    let opens = 0;
    let producerDisposals = 0;
    // The release table: the read names its query by id; the version is the table's.
    const identities = createServerIdentityCell({
      revision: 2,
      callables: [{ callableKey: "key:show", serverReferenceId: "ref:show" }],
      actions: [],
      queries: [
        {
          queryId: "query-show",
          queryVersion: "query-show-v1",
          sourceServerReferenceId: "ref:show",
          routerKey: "show",
          declarationId: "decl:show",
        },
      ],
      routes: [],
      optimisticMappings: [],
    });
    const client = installClientExecution(undefined, {
      identities,
      facet: {
        open: (request, sink) => {
          opens += 1;
          sink.publish({
            type: "snapshot",
            generation: request.generation,
            authority: "server-committed",
            completeness: "complete",
            value: "ready",
          });
          return {
            dispose: () => {
              producerDisposals += 1;
            },
          };
        },
      },
    });
    const target = { queryId: "query-show" } as const;
    const [open] = managedQueryReadBinderFor(client)([
      {
        admission: { ...target, arguments: { elements: [] }, result: { kind: "string" } },
        options: { owner: DEF, occurrence: "show-query-use", target },
      },
    ]);
    const [shown, setShown] = createSignal(true);
    function QueryChild() {
      const read = open!() as ManagedQueryRead<string>;
      return <span>{read()}</span>;
    }
    markClientSlotRef(QueryChild);
    const ChildRef = client._$at(QueryChild, site("managed-child"), "site") as Component;
    const ShowAt = client._$at(Show, site("managed-show"), "show") as typeof Show;
    createRoot((dispose) => {
      mounted.push(dispose);
      const slot = createSlotNode(() => (
        <ShowAt when={shown()} fallback={<span>off</span>}>
          <ChildRef />
        </ShowAt>
      ));
      slotAccessor(slot)();
    });
    flush();
    expect(opens).toBe(1);
    expect(producerDisposals).toBe(0);
    setShown(false);
    flush();
    expect(producerDisposals).toBe(1);
    assertManagedQueryCapability(client);
  });
});

function locatorOf(node: object): number | undefined {
  const id = (node as { _nodeId?: unknown })._nodeId;
  return typeof id === "number" ? id : undefined;
}

function expectNotAuthoredSite(node: object, expected?: string): void {
  const id = identityOf(node);
  if (expected !== undefined) expect(id).not.toBe(expected);
  expect(id === undefined || !isAuthoredSite(id)).toBe(true);
  const loc = locatorOf(node);
  expect(id).not.toBe(String(loc));
  if (loc !== undefined) {
    const at = identityAt(loc);
    expect(at === undefined || !isAuthoredSite(at)).toBe(true);
    expect(at).not.toBe(String(loc));
  }
}

describe("authored site identity", () => {
  const SLOT_A: SlotId = "app/main.tsx#TaskList";

  it("maps a native slot node to authored site identity and drops it on dispose and tombstone", () => {
    const client = installClientExecution();
    let node: object | undefined;
    client._$define(SLOT_A, () => {
      node = currentSlotNode();
      return <span>ok</span>;
    });
    const host = mount(() => createComponent(client._$ref(SLOT_A) as Component, {}));
    flush();
    expect(node).toBeTypeOf("object");
    const expected = identityOf(node!)!;
    expect(expected.startsWith(siteIdentity(`${SLOT_A}@~mount#`))).toBe(true);
    expect(isAuthoredSite(identityOf(node!)!)).toBe(true);
    expect(identityOf(node!)).not.toBe(String(locatorOf(node!)));

    const first = node!;
    const entry = registryForStore(client).write(SLOT_A, () => {
      node = currentSlotNode();
      return <span>next</span>;
    });
    for (const live of entry.live) {
      swapSlotBody(live, bodyForSlotNode(live, SLOT_A, entry.body));
    }
    flush();
    expect(host.textContent).toBe("next");
    expect(node).toBe(first);
    expect(identityOf(first)).toBe(expected);

    registryForStore(client).write(SLOT_A, () => null, true);
    expectNotAuthoredSite(first, expected);
    expect(identityOf(first)).not.toBe(expected);

    client.dispose();
    expectNotAuthoredSite(first);
  });

  it("gives simultaneous mounts at one authored site distinct durable identities", () => {
    const client = installClientExecution();
    const nodes = new Set<object>();
    client._$define(SLOT_A, () => {
      const node = currentSlotNode();
      if (node !== undefined) nodes.add(node);
      return <span>ok</span>;
    });
    const Ref = client._$ref(SLOT_A) as Component;
    mount(() => createComponent(Ref, {}));
    mount(() => createComponent(Ref, {}));
    flush();
    const mountedNodes = [...nodes];
    const locators = mountedNodes.map(locatorOf);
    expect(locators[0]).not.toBe(locators[1]);
    const identities = mountedNodes.map(identityOf);
    expect(identities).toHaveLength(2);
    expect(new Set(identities).size).toBe(2);
    expect(locators.map((locator) => identityAt(locator!))).toEqual(identities);
    expect(identities.every((id) => id !== undefined && isAuthoredSite(id))).toBe(true);
  });

  it("keeps mount bookkeeping bounded after repeated For row disposal (#1016)", () => {
    // Observe strong per-site bookkeeping without adding a production inspection API. The
    // DOM, live-node and identity assertions prove that every fresh row actually mounted.
    const books = new Set<Map<unknown, unknown>>();
    const originalSet = Map.prototype.set;
    const probe = vi.spyOn(Map.prototype, "set").mockImplementation(function (
      this: Map<unknown, unknown>,
      key: unknown,
      value: unknown,
    ) {
      if (typeof key === "string" && key.startsWith(`${SLOT_A}@`)) books.add(this);
      return originalSet.call(this, key, value);
    });
    try {
      const client = installClientExecution();
      const registry = registryForStore(client);
      const identities = new Set<ReturnType<typeof identityOf>>();
      client._$define(SLOT_A, () => {
        const identity = identityOf(currentSlotNode()!);
        expect(identity).toBeDefined();
        expect(identities.has(identity)).toBe(false);
        identities.add(identity);
        return <span>row</span>;
      });
      const Row = client._$at(client._$ref(SLOT_A), site("s2"), "site") as Component;
      const ForAt = client._$at(For, site("s1"), "for") as typeof For;
      const [rows, setRows] = createSignal<number[]>([]);
      const appSlot = "app/main.tsx#App";
      client._$define(appSlot, () => <ForAt each={rows()}>{() => <Row />}</ForAt>);
      const host = mount(() => createComponent(client._$ref(appSlot) as Component, {}));
      for (let i = 0; i < 100; i++) {
        setRows([1]);
        flush();
        expect(host.textContent).toBe("row");
        expect(registry.get(SLOT_A)!.live.size).toBe(1);
        setRows([]);
        flush();
        expect(host.textContent).toBe("");
        expect(registry.get(SLOT_A)!.live.size).toBe(0);
      }
      expect(identities.size).toBe(100);
      const retained = [...books]
        .flatMap((book) => [...book.keys()])
        .filter((key) => typeof key === "string" && key.startsWith(`${SLOT_A}@`));
      expect(retained).toHaveLength(0);
    } finally {
      probe.mockRestore();
    }
  });

  it("never reuses a disposed mount's identity at the same site", () => {
    const client = installClientExecution();
    const nodes: object[] = [];
    const identities: ReturnType<typeof identityOf>[] = [];
    client._$define(SLOT_A, () => {
      const node = currentSlotNode()!;
      nodes.push(node);
      identities.push(identityOf(node));
      return <span>row</span>;
    });
    const Row = client._$at(client._$ref(SLOT_A), site("s2"), "site") as Component;
    const ShowAt = client._$at(Show, site("s1"), "show") as typeof Show;
    const [shown, setShown] = createSignal(false);
    const host = mount(() => (
      <ShowAt when={shown()}>
        <Row />
      </ShowAt>
    ));
    for (let i = 0; i < 3; i++) {
      setShown(true);
      flush();
      expect(host.textContent).toBe("row");
      expect(identityAt(locatorOf(nodes[i]!)!)).toBe(identities[i]);
      setShown(false);
      flush();
      expect(host.textContent).toBe("");
      expectNotAuthoredSite(nodes[i]!, identities[i]);
    }
    expect(new Set(identities).size).toBe(3);
    expect(identities.every((id) => id !== undefined && isAuthoredSite(id))).toBe(true);
  });

  it("keeps mount identities distinct across execution stores in one document", () => {
    const first = installClientExecution();
    const second = installClientExecution();
    const nodes: object[] = [];
    const identities: ReturnType<typeof identityOf>[] = [];
    try {
      for (const client of [first, second]) {
        client._$define(SLOT_A, () => {
          const node = currentSlotNode()!;
          nodes.push(node);
          identities.push(identityOf(node));
          return <span>row</span>;
        });
        mount(() => createComponent(client._$ref(SLOT_A) as Component, {}));
        flush();
      }
      expect(identities.every((id) => id !== undefined && isAuthoredSite(id))).toBe(true);
      expect(new Set(identities).size).toBe(2);
      first.dispose();
      expectNotAuthoredSite(nodes[0]!, identities[0]);
      expect(identityAt(locatorOf(nodes[1]!)!)).toBe(identities[1]);
    } finally {
      first.dispose();
      second.dispose();
    }
  });

  it("isolates native signals across two execution stores", () => {
    const first = installClientExecution();
    const pairs: Array<Signal<string>> = [];
    function Probe() {
      const pair = createSignal("seed");
      pairs.push(pair);
      return <span>{pair[0]()}</span>;
    }
    first._$define(SLOT_A, Probe);
    mount(() => createComponent(first._$ref(SLOT_A) as Component, {}));
    flush();
    pairs[0]![1]("first");
    flush();
    expect(pairs[0]![0]()).toBe("first");

    const second = installClientExecution();
    second._$define(SLOT_A, Probe);
    mount(() => createComponent(second._$ref(SLOT_A) as Component, {}));
    flush();
    expect(pairs).toHaveLength(2);
    expect(pairs[1]![0]()).toBe("seed");
    first.dispose();
    expect(pairs[1]![0]()).toBe("seed");
    pairs[1]![1]("second");
    flush();
    expect(pairs[1]![0]()).toBe("second");
    second.dispose();
  });
});

describe("the chain", () => {
  it("keys one slot body identically across executions despite sibling sites", () => {
    const client = installClientExecution();
    const chains: Array<readonly string[]> = [];
    const siblings = ["s1", "s1o1", "s1o2", "s1o3", "s1o4"].map((id) =>
      client._$at(() => null, site(id), "site"),
    );

    const body = () => {
      chains.push(currentChain());
      for (const Sibling of siblings) {
        // Production createComponent is this untracked direct call; Vitest's
        // DEV branch adds a diagnostic owner that would mask the leak.
        untrack(() => Sibling({}));
      }
      return "body";
    };

    createRoot((dispose) => {
      mounted.push(dispose);
      const slot = createSlotNode(body);
      slotAccessor(slot)();
      swapSlotBody(slot, body);
      flush();
    });

    expect(chains).toEqual([[], []]);
  });

  it("keeps a site link when a sibling owner later renders deferred children", () => {
    const client = installClientExecution();
    let renderDeferred: (() => unknown) | undefined;
    let chain: readonly string[] | undefined;

    const Parent = client._$at(
      authored((props: { children?: unknown }) => {
        renderDeferred = () => props.children;
        return null;
      }),
      site("s1"),
      "site",
    ) as Component<{ children?: unknown }>;
    function Child() {
      chain = currentChain();
      return null;
    }

    createRoot((dispose) => {
      mounted.push(dispose);
      untrack(() =>
        Parent({
          get children() {
            return Child();
          },
        }),
      );
      createRoot(() => renderDeferred?.());
    });

    expect(chain).toEqual(["s1"]);
  });

  it("keeps a site link when a deferred callable child is later invoked", () => {
    const client = installClientExecution();
    let renderChild: (() => unknown) | undefined;
    let chain: readonly string[] | undefined;

    const Parent = client._$at(
      (props: { children?: unknown }) => {
        renderChild = props.children as () => unknown;
        return null;
      },
      site("s1"),
      "site",
    ) as Component<{ children?: unknown }>;

    createRoot((dispose) => {
      mounted.push(dispose);
      untrack(() =>
        Parent({
          get children() {
            return () => {
              chain = currentChain();
              return null;
            };
          },
        }),
      );
      createRoot(() => renderChild?.());
    });

    expect(chain).toEqual(["s1"]);
  });

  it("keeps a site link when a callable inside a plain-object child is later invoked", () => {
    const client = installClientExecution();
    let renderObject: { render: () => unknown } | undefined;
    let chain: readonly string[] | undefined;

    const Parent = client._$at(
      (props: { children?: unknown }) => {
        renderObject = props.children as { render: () => unknown };
        return null;
      },
      site("s1"),
      "site",
    ) as Component<{ children?: unknown }>;

    createRoot((dispose) => {
      mounted.push(dispose);
      untrack(() =>
        Parent({
          get children() {
            return {
              render() {
                chain = currentChain();
                return null;
              },
            };
          },
        }),
      );
      createRoot(() => renderObject?.render());
    });

    expect(chain).toEqual(["s1"]);
  });

  it("gives one shared object a distinct callable view at each site", () => {
    const client = installClientExecution();
    const chains: Array<readonly string[]> = [];
    const render = () => {
      chains.push(currentChain());
      return null;
    };
    const shared = { render };
    const originalDescriptors = Object.getOwnPropertyDescriptors(shared);
    let first: { render: () => unknown } | undefined;
    let second: { render: () => unknown } | undefined;

    const FirstParent = client._$at(
      (props: { children?: unknown }) => {
        first = props.children as { render: () => unknown };
        return null;
      },
      site("s1"),
      "site",
    ) as Component<{ children?: unknown }>;
    const SecondParent = client._$at(
      (props: { children?: unknown }) => {
        second = props.children as { render: () => unknown };
        return null;
      },
      site("s2"),
      "site",
    ) as Component<{ children?: unknown }>;

    createRoot((dispose) => {
      mounted.push(dispose);
      untrack(() => FirstParent({ children: shared }));
      untrack(() => SecondParent({ children: shared }));
      createRoot(() => first?.render());
      createRoot(() => second?.render());
    });

    expect(chains).toEqual([["s1"], ["s2"]]);
    expect(Object.getOwnPropertyDescriptors(shared)).toEqual(originalDescriptors);
  });

  /**
   * Mark a bare test component as an AUTHORED local declaration.
   *
   * `wrapAt`'s site branch has two arms: an admitted ECOSYSTEM child is hoisted out
   * of the authored body into its own detached owner, and an authored LOCAL declaration passes
   * through unchanged on its client slot call. In production the compiler chooses between them —
   * `_$ref(local)` for a declaration, a bare identifier for an import — and the registry marks every
   * `_$ref`. A bare inline function in a test is neither, so it takes the ecosystem arm by default.
   *
   * The cases below are about `linkDeferredProps`: the authored props object handed through
   * untouched, its accessor receiver, and the chain a deferred read re-installs. That is the
   * AUTHORED arm's contract, and the hoisted arm deliberately replaces it with a forwarding view
   * (`child-owner.ts`'s `propsView`), which `child-owner.test.tsx` proves on its own. So these say
   * which arm they mean rather than measuring one contract through the other.
   */
  function authored<T extends object>(component: T): T {
    markClientSlotRef(component);
    return component;
  }

  it("relinks another site's views to the current site and authored receiver", () => {
    const client = installClientExecution();
    const chains: Array<readonly string[]> = [];
    const states = new WeakMap<object, string>();
    const callable = () => {
      chains.push(currentChain());
      return null;
    };
    const child = {
      state(this: object) {
        chains.push(currentChain());
        return states.get(this);
      },
    };
    states.set(child, "authored-state");
    let callableA: typeof callable | undefined;
    let callableB: typeof callable | undefined;
    let childA: typeof child | undefined;
    let childB: typeof child | undefined;

    const AtA = client._$at(
      authored((props: { children?: unknown }) => {
        if (typeof props.children === "function") callableA = props.children as typeof callable;
        else childA = props.children as typeof child;
        return null;
      }),
      site("a"),
      "site",
    ) as Component<{ children?: unknown }>;
    const AtB = client._$at(
      authored((props: { children?: unknown }) => {
        if (typeof props.children === "function") callableB = props.children as typeof callable;
        else childB = props.children as typeof child;
        return null;
      }),
      site("b"),
      "site",
    ) as Component<{ children?: unknown }>;

    createRoot((dispose) => {
      mounted.push(dispose);
      untrack(() => AtA({ children: callable }));
      untrack(() => AtB({ children: callableA }));
      untrack(() => AtA({ children: child }));
      untrack(() => AtB({ children: childA }));
    });

    createRoot(() => callableB?.());
    expect(chains).toEqual([["b"]]);
    expect(createRoot(() => childB?.state())).toBe("authored-state");
    expect(chains).toEqual([["b"], ["b"]]);
    expect(callableB).not.toBe(callableA);
    expect(childB).not.toBe(childA);
  });

  it("leaves a frozen callable on the caller chain without mutating or throwing", () => {
    const client = installClientExecution();
    let chain: readonly string[] | undefined;
    const render = () => {
      chain = currentChain();
      return null;
    };
    const frozen = Object.freeze({ render, label: "frozen" });
    const originalDescriptors = Object.getOwnPropertyDescriptors(frozen);
    let received: { render: () => unknown } | undefined;

    const Parent = client._$at(
      (props: { children?: unknown }) => {
        received = props.children as { render: () => unknown };
        return null;
      },
      site("s1"),
      "site",
    ) as Component<{ children?: unknown }>;

    expect(() => {
      createRoot((dispose) => {
        mounted.push(dispose);
        untrack(() => Parent({ children: frozen }));
      });
    }).not.toThrow();
    createRoot(() => received?.render());

    expect(chain).toEqual([]);
    expect(Object.getOwnPropertyDescriptors(frozen)).toEqual(originalDescriptors);
    expect(frozen.render).toBe(render);
  });

  it("links a callable added to a mutable object after its first read", () => {
    const client = installClientExecution();
    let chain: readonly string[] | undefined;
    const child: { render?: () => unknown } = {};
    let first: typeof child | undefined;
    let second: typeof child | undefined;

    const Parent = client._$at(
      (props: { children?: unknown }) => {
        first = props.children as typeof child;
        second = props.children as typeof child;
        return null;
      },
      site("s1"),
      "site",
    ) as Component<{ children?: unknown }>;

    createRoot((dispose) => {
      mounted.push(dispose);
      untrack(() => Parent({ children: child }));
    });
    const render = () => {
      chain = currentChain();
      return null;
    };
    child.render = render;
    const authoredDescriptors = Object.getOwnPropertyDescriptors(child);
    createRoot(() => first?.render?.());

    expect(chain).toEqual(["s1"]);
    expect(first).toBe(second);
    expect(first).not.toBe(child);
    expect(Object.getOwnPropertyDescriptors(child)).toEqual(authoredDescriptors);
    expect(child.render).toBe(render);
  });

  it("returns the same view when a linked method returns its receiver", () => {
    const client = installClientExecution();
    const child = {
      receiver(this: object) {
        return this;
      },
    };
    let received: typeof child | undefined;

    const Parent = client._$at(
      (props: { children?: unknown }) => {
        received = props.children as typeof child;
        return null;
      },
      site("s1"),
      "site",
    ) as Component<{ children?: unknown }>;

    createRoot((dispose) => {
      mounted.push(dispose);
      untrack(() => Parent({ children: child }));
    });
    const returned = createRoot(() => received?.receiver());

    expect(returned).toBe(received);
  });

  it("does not wrap a same-site view again when a getter feeds it back", () => {
    const client = installClientExecution();
    const child = {
      render() {
        return null;
      },
    };
    let nextChild: unknown = child;
    let first: typeof child | undefined;
    let second: typeof child | undefined;

    const Parent = client._$at(
      (props: { children?: unknown }) => {
        first = props.children as typeof child;
        nextChild = first;
        second = props.children as typeof child;
        return null;
      },
      site("s1"),
      "site",
    ) as Component<{ children?: unknown }>;

    createRoot((dispose) => {
      mounted.push(dispose);
      untrack(() =>
        Parent({
          get children() {
            return nextChild;
          },
        }),
      );
    });

    expect(first).toBeDefined();
    expect(second).toBe(first);
  });

  it("uses the authored object as this for a method read through its view", () => {
    const client = installClientExecution();
    const states = new WeakMap<object, string>();
    const child = {
      state(this: object) {
        return states.get(this);
      },
    };
    states.set(child, "authored-state");
    let received: typeof child | undefined;

    const Parent = client._$at(
      (props: { children?: unknown }) => {
        received = props.children as typeof child;
        return null;
      },
      site("s1"),
      "site",
    ) as Component<{ children?: unknown }>;

    createRoot((dispose) => {
      mounted.push(dispose);
      untrack(() => Parent({ children: child }));
    });

    expect(createRoot(() => received?.state())).toBe("authored-state");
  });

  it("preserves explicit call, apply, and bind receivers while translating the view receiver", () => {
    const client = installClientExecution();
    const states = new WeakMap<object, string>();
    const child = {
      state(this: object) {
        return states.get(this);
      },
    };
    const other = {};
    states.set(child, "authored-state");
    states.set(other, "explicit-state");
    let received: typeof child | undefined;

    const Parent = client._$at(
      (props: { children?: unknown }) => {
        received = props.children as typeof child;
        return null;
      },
      site("s1"),
      "site",
    ) as Component<{ children?: unknown }>;

    createRoot((dispose) => {
      mounted.push(dispose);
      untrack(() => Parent({ children: child }));
    });

    expect(createRoot(() => received?.state.call(other))).toBe("explicit-state");
    expect(createRoot(() => received?.state.apply(other))).toBe("explicit-state");
    expect(createRoot(() => received?.state.bind(other)())).toBe("explicit-state");
    expect(createRoot(() => received?.state())).toBe("authored-state");
  });

  it("resolves replacement and deletion of a callable after issuing the view", () => {
    const client = installClientExecution();
    const calls: string[] = [];
    const child: { render?: (this: object) => unknown } = {
      render() {
        calls.push("initial");
        return this;
      },
    };
    let received: typeof child | undefined;

    const Parent = client._$at(
      (props: { children?: unknown }) => {
        received = props.children as typeof child;
        return null;
      },
      site("s1"),
      "site",
    ) as Component<{ children?: unknown }>;

    createRoot((dispose) => {
      mounted.push(dispose);
      untrack(() => Parent({ children: child }));
    });

    child.render = function replacement(this: object) {
      calls.push("replacement");
      return this;
    };
    const returned = createRoot(() => received?.render?.());
    expect(calls).toEqual(["replacement"]);
    expect(returned).toBe(received);

    delete child.render;
    expect(received?.render).toBeUndefined();
  });

  it("deliberately leaves a callable two object levels deep on the caller chain", () => {
    const client = installClientExecution();
    let renderObject: { nested: { render: () => unknown } } | undefined;
    let chain: readonly string[] | undefined;

    const Parent = client._$at(
      (props: { children?: unknown }) => {
        renderObject = props.children as { nested: { render: () => unknown } };
        return null;
      },
      site("s1"),
      "site",
    ) as Component<{ children?: unknown }>;

    createRoot((dispose) => {
      mounted.push(dispose);
      untrack(() =>
        Parent({
          get children() {
            return {
              nested: {
                render() {
                  chain = currentChain();
                  return null;
                },
              },
            };
          },
        }),
      );
      createRoot(() => renderObject?.nested.render());
    });

    expect(chain).toEqual([]);
  });

  it("attaches post-disposal deferred work to the live caller owner", () => {
    const client = installClientExecution();
    let renderDeferred: (() => unknown) | undefined;
    let disposeSite = () => {};
    let disposeCaller = () => {};
    let chain: readonly string[] | undefined;
    let cleanupCount = 0;

    const Parent = client._$at(
      authored((props: { children?: unknown }) => {
        renderDeferred = () => props.children;
        return null;
      }),
      site("s1"),
      "site",
    ) as Component<{ children?: unknown }>;
    function Child() {
      chain = currentChain();
      onCleanup(() => {
        cleanupCount += 1;
      });
      return null;
    }

    createRoot((dispose) => {
      disposeSite = dispose;
      untrack(() =>
        Parent({
          get children() {
            return Child();
          },
        }),
      );
    });
    disposeSite();

    createRoot((dispose) => {
      disposeCaller = dispose;
      renderDeferred?.();
    });
    expect(chain).toEqual(["s1"]);
    expect(cleanupCount).toBe(0);
    disposeCaller();
    expect(cleanupCount).toBe(1);
  });

  it("preserves generic component props identity and accessor receiver", () => {
    const client = installClientExecution();
    let received: { children?: unknown } | undefined;
    let receiver: unknown;
    const props = {
      get children() {
        receiver = this;
        return null;
      },
    };
    const Parent = client._$at(
      authored((next: { children?: unknown }) => {
        received = next;
        void next.children;
        return null;
      }),
      site("s1"),
      "site",
    ) as Component<{ children?: unknown }>;

    createRoot((dispose) => {
      mounted.push(dispose);
      untrack(() => Parent(props));
    });

    expect(received).toBe(props);
    expect(receiver).toBe(received);
  });

  it.each(["default", "true", "false", "key-function"] as const)(
    "runs standalone For fallback, reconciliation, and cleanup semantics in %s mode",
    (mode) => {
      type Row = { id: string; label: string };
      const a: Row = { id: "a", label: "A" };
      const b: Row = { id: "b", label: "B" };
      const c: Row = { id: "c", label: "C" };
      const [rows, setRows] = createSignal<Row[] | undefined>(undefined);
      let callbackRuns = 0;
      let rowCleanups = 0;
      let fallbackRuns = 0;
      let fallbackCleanups = 0;

      function Fallback() {
        fallbackRuns += 1;
        onCleanup(() => {
          fallbackCleanups += 1;
        });
        return <span>held</span>;
      }
      const rawChild = (item: Row, index: () => number) => {
        callbackRuns += 1;
        onCleanup(() => {
          rowCleanups += 1;
        });
        return (
          <span>
            {item.label}
            {index()}
          </span>
        );
      };
      const indexChild = (item: () => Row, index: number) => {
        callbackRuns += 1;
        onCleanup(() => {
          rowCleanups += 1;
        });
        return (
          <span>
            {item().label}
            {index}
          </span>
        );
      };
      const keyChild = (item: () => Row, index: () => number) => {
        callbackRuns += 1;
        onCleanup(() => {
          rowCleanups += 1;
        });
        return (
          <span>
            {item().label}
            {index()}
          </span>
        );
      };

      const host =
        mode === "default"
          ? mount(() => (
              <For each={rows()} fallback={<Fallback />}>
                {rawChild}
              </For>
            ))
          : mode === "true"
            ? mount(() => (
                <For each={rows()} keyed={true} fallback={<Fallback />}>
                  {rawChild}
                </For>
              ))
            : mode === "false"
              ? mount(() => (
                  <For each={rows()} keyed={false} fallback={<Fallback />}>
                    {indexChild}
                  </For>
                ))
              : mount(() => (
                  <For each={rows()} keyed={(item) => item.id} fallback={<Fallback />}>
                    {keyChild}
                  </For>
                ));
      flush();
      expect(host.textContent).toBe("held");
      expect([fallbackRuns, fallbackCleanups, callbackRuns, rowCleanups]).toEqual([1, 0, 0, 0]);

      setRows([a, b]);
      flush();
      expect(host.textContent).toBe("A0B1");
      expect([fallbackRuns, fallbackCleanups, callbackRuns, rowCleanups]).toEqual([1, 1, 2, 0]);

      // Re-publishing a mutated non-key field on the same object is
      // intentionally invisible: identity modes retain the row, index mode's
      // accessor suppresses an equal reference, and key mode retains the id.
      a.label = "mutated";
      setRows([a, b]);
      flush();
      expect(host.textContent).toBe("A0B1");
      expect([callbackRuns, rowCleanups]).toEqual([2, 0]);

      const a2: Row = { id: "a", label: "A2" };
      setRows([a2, b]);
      flush();
      expect(host.textContent).toBe("A20B1");
      const identityMode = mode === "default" || mode === "true";
      expect([callbackRuns, rowCleanups]).toEqual(identityMode ? [3, 1] : [2, 0]);

      setRows([c, a2, b]);
      flush();
      expect(host.textContent).toBe("C0A21B2");
      expect(callbackRuns).toBe(identityMode ? 4 : 3);

      setRows([b, c, a2]);
      flush();
      expect(host.textContent).toBe("B0C1A22");
      expect(callbackRuns).toBe(identityMode ? 4 : 3);

      setRows([b, a2]);
      flush();
      expect(host.textContent).toBe("B0A21");
      expect(rowCleanups).toBe(identityMode ? 2 : 1);

      setRows([]);
      flush();
      expect(host.textContent).toBe("held");
      expect([fallbackRuns, rowCleanups]).toEqual([2, identityMode ? 4 : 3]);
    },
  );

  it("keeps nested Show and keyed For links through two swaps and late fallbacks", () => {
    const client = installClientExecution();
    const [shown, setShown] = createSignal(true);
    const [rows, setRows] = createSignal([{ id: "todo-1" }]);
    const rowChains: Array<readonly string[]> = [];
    const forFallbackChains: Array<readonly string[]> = [];
    const showFallbackChains: Array<readonly string[]> = [];

    function Row() {
      rowChains.push(currentChain());
      return null;
    }
    function ForFallback() {
      forFallbackChains.push(currentChain());
      return null;
    }
    function ShowFallback() {
      showFallbackChains.push(currentChain());
      return null;
    }

    const ShowAt = client._$at(Show, site("s3"), "show") as typeof Show;
    const ForAt = client._$at(For, site("s4"), "for") as typeof For;
    const body = () =>
      untrack(() =>
        ShowAt({
          get when() {
            return shown();
          },
          get fallback() {
            return untrack(() => ShowFallback());
          },
          get children() {
            return untrack(() =>
              ForAt({
                get each() {
                  return rows();
                },
                keyed: (row: { id: string }) => row.id,
                get fallback() {
                  return untrack(() => ForFallback());
                },
                children: () => untrack(() => Row()),
              }),
            );
          },
        }),
      );

    let read = () => undefined as unknown;
    let owner = getOwner();
    createRoot((dispose) => {
      mounted.push(dispose);
      owner = getOwner();
      const slot = createSlotNode(body);
      read = () => flatten(slotAccessor(slot)(), { skipNonRendered: true });
      read();
      swapSlotBody(slot, body);
      flush();
      read();
      swapSlotBody(slot, body);
      flush();
      read();
    });

    expect(rowChains).toHaveLength(3);
    for (const chain of rowChains) {
      expect(chain[0]).toBe("show:s3:t");
      expect(chain[1]).toMatch(/^s4\[%o\d+\]$/);
    }
    // These swaps have no certified installation attempt: every list is fresh.
    expect(new Set(rowChains.map((chain) => chain[1])).size).toBe(3);

    setRows([]);
    flush();
    runWithOwner(owner, read);
    expect(forFallbackChains).toEqual([["show:s3:t", "s4"]]);

    setShown(false);
    flush();
    runWithOwner(owner, read);
    expect(showFallbackChains).toEqual([["show:s3:f"]]);
  });

  it("is per branch, per keyed row, and per ordinal", () => {
    const client = installClientExecution();
    const showChains: string[] = [];
    const forChains: string[] = [];
    const indexChains: string[] = [];

    function ShowCell() {
      showChains.push(currentChain().join("/"));
      return <span>s</span>;
    }
    function ForCell() {
      forChains.push(currentChain().join("/"));
      return <span>f</span>;
    }
    function IndexCell() {
      indexChains.push(currentChain().join("/"));
      return <span>i</span>;
    }

    const [on, setOn] = createSignal(true);
    const [todos, setTodos] = createSignal([{ id: "todo-1" }]);
    const [rows, setRows] = createSignal(["a"]);

    const ShowAt = client._$at(Show, site("s3"), "show") as typeof Show;
    const ForAt = client._$at(For, site("s4"), "for") as typeof For;
    const IndexAt = client._$at(For, site("s5"), "index") as typeof For;

    mount(() => (
      <>
        <ShowAt when={on()} fallback={<ShowCell />}>
          <ShowCell />
        </ShowAt>
        <ForAt each={todos()} keyed={(t: { id: string }) => t.id}>
          {() => <ForCell />}
        </ForAt>
        <IndexAt each={rows()} keyed={false}>
          {() => <IndexCell />}
        </IndexAt>
      </>
    ));
    flush();

    expect(showChains[0]).toContain("show:s3:t");
    expect(showChains[0]).not.toContain("show:s3:f");
    setOn(false);
    flush();
    expect(showChains[1]).toContain("show:s3:f");
    expect(showChains[1]).not.toBe(showChains[0]);

    expect(forChains[0]).toMatch(/^s4\[%o\d+\]$/);
    const todo1 = forChains[0];
    setTodos([{ id: "todo-9" }, { id: "todo-1" }]);
    flush();
    expect(forChains).toContain(todo1);
    expect(forChains).toHaveLength(2);
    expect(forChains[1]).not.toBe(todo1);

    expect(indexChains).toHaveLength(1);
    expect(indexChains[0]).toContain("s5#0");
    const preOrdinal = indexChains[0]!;
    setRows(["z", "a"]);
    flush();
    expect(indexChains[0]).toBe(preOrdinal);
    expect(indexChains[indexChains.length - 1]).not.toBe(preOrdinal);
    expect(indexChains[indexChains.length - 1]).toContain("s5#1");
  });

  it("renders an unkeyed For over objects instead of refusing its first row (#928)", () => {
    // `keyed` is OPTIONAL on `<For>` (nf-core/src/platform-controls.ts), Solid's default mode
    // diffs rows with `===` (solid-kernel/signals/src/map.ts:76,100), and this is ordinary stock
    // Solid. It used to refuse every row (a retired code) and render an empty list, because the raw
    // object went to `itemKeyOf`, which admits only string and non-NaN number. Doc 96: "Solid is
    // the spec. Where Karst differs, Karst is wrong" - a refusal of valid Solid is a defect.
    const client = installClientExecution();
    const chains: string[] = [];
    function Row(props: { title: string }) {
      chains.push(currentChain().join("/"));
      return <span>{props.title}</span>;
    }
    const ForAt = client._$at(For, site("s4"), "for") as typeof For;
    const host = mount(() => (
      <ForAt each={[{ title: "one" }, { title: "two" }]}>
        {(item: { title: string }) => <Row title={item.title} />}
      </ForAt>
    ));
    flush();

    expect(host.textContent).toBe("onetwo");
    expect(clientFaults()).toEqual([]);
    expect(chains).toHaveLength(2);
    expect(chains[0]).toMatch(/^s4\[%o\d+\]$/);
    expect(chains[0]).not.toBe(chains[1]);
  });

  it("keeps an identity-keyed row's link across an insertion above it (#928)", () => {
    // This is why the row link is a minted identity and not `indexLink`. Solid stays in identity
    // mode - the client does not rewrite `keyed`, because `keyed={false}` would hand the authored
    // callback an accessor - so a reused row's `index` accessor MOVES while its link stays frozen
    // at creation. With ordinals, inserting at the front would give the new row `#0` while the
    // old first row still held `#0`: one chain link, two live rows.
    const client = installClientExecution();
    const chains: string[] = [];
    const a = { title: "a" };
    const b = { title: "b" };
    const c = { title: "c" };
    function Row() {
      chains.push(currentChain().join("/"));
      return <span>r</span>;
    }
    const [rows, setRows] = createSignal<Array<{ title: string }>>([a, b]);
    const ForAt = client._$at(For, site("s4"), "for") as typeof For;
    mount(() => <ForAt each={rows()}>{() => <Row />}</ForAt>);
    flush();
    const before = [...chains];
    expect(before).toHaveLength(2);

    setRows([c, a, b]);
    flush();

    // Only the inserted row re-ran, and it took a key neither survivor holds.
    expect(chains).toHaveLength(3);
    expect(new Set(chains).size).toBe(3);
    expect(chains.slice(0, 2)).toEqual(before);
  });

  it("cannot collide a minted row identity with an authored row key that spells one (#928)", () => {
    // `forItemLink` escapes `%` to `%25`, so `%o` is unreachable from an escaped authored key.
    // A `<For>` mixing string rows with object rows therefore still keys them apart.
    const client = installClientExecution();
    const chains: string[] = [];
    function Row() {
      chains.push(currentChain().join("/"));
      return <span>r</span>;
    }
    const ForAt = client._$at(For, site("s4"), "for") as typeof For;
    mount(() => (
      <ForAt each={["%o0", { title: "obj" }] as Array<string | { title: string }>}>
        {() => <Row />}
      </ForAt>
    ));
    flush();

    expect(chains[0]).toMatch(/^s4\[%o\d+\]$/);
    expect(chains[1]).toMatch(/^s4\[%o\d+\]$/);
    expect(chains[0]).not.toBe(chains[1]);
  });

  it("corresponds a Show branch chain across a site rename (#937)", () => {
    // #937 is CLOSED at 4d54817fe; this asserts its behaviour rather than re-opening it. The
    // branch carries a `show:` link, so the rename mapping can find it - a chain that silently
    // fell back to the containing body could not be corresponded at all.
    const client = installClientExecution();
    const chains: Array<readonly string[]> = [];
    function BranchCell() {
      chains.push(currentChain());
      return <span>t</span>;
    }
    const [on] = createSignal<boolean>(true);
    const ShowAt = client._$at(Show, site("s3"), "show") as typeof Show;
    mount(() => <ShowAt when={on()}>{(..._items: Array<() => boolean>) => <BranchCell />}</ShowAt>);
    flush();

    expect(chains[0]).toEqual(["show:s3:t"]);

    const plan: PlanOps = {
      renames: [
        {
          declarationSlot: DEF,
          from: [{ kind: "show", site: "s3", branch: true }],
          to: [{ kind: "show", site: "s5", branch: true }],
        },
      ],
      disposals: [],
    };
    expect(rewriteChain(["show:s3:t"], plan)).toEqual(["show:s5:t"]);
  });

  it("keys a default-parameter Show child under the branch link (#937)", () => {
    const client = installClientExecution();
    const keys: string[] = [];

    function BranchCell() {
      keys.push(currentChain().join("/"));
      return <span>t</span>;
    }

    const [user] = createSignal<string | undefined>("ada");
    const ShowAt = client._$at(Show, site("s3"), "show") as typeof Show;

    // Solid picks the narrowed-child form with `child.length > 0` - declared arity, and a
    // DEFAULTED parameter declares zero - while its `NonZeroParams` type guard tests
    // `Parameters<F>["length"]`, which is `0 | 1` here and does not extend 0. So this child
    // typechecks, Solid hands it to the renderer as an accessor instead of calling it, and the
    // renderer calls it after the branch link has gone out of scope. (An `?:` parameter is NOT
    // this shape: it compiles to arity 1 and Solid calls it in place.)
    mount(() => <ShowAt when={user()}>{(_name = () => "anon") => <BranchCell />}</ShowAt>);
    flush();

    expect(keys[0]).toContain("show:s3:t");
  });

  it("keys a rest-parameter Show child under the branch link (#937)", () => {
    const client = installClientExecution();
    const keys: string[] = [];

    function BranchCell() {
      keys.push(currentChain().join("/"));
      return <span>t</span>;
    }

    const [on] = createSignal<boolean>(true);
    const ShowAt = client._$at(Show, site("s3"), "show") as typeof Show;

    // The other spelling that passes `NonZeroParams` with runtime `.length === 0`: a rest
    // parameter makes `Parameters<F>["length"]` `number`, which does not extend 0 either.
    mount(() => <ShowAt when={on()}>{(..._items: Array<() => boolean>) => <BranchCell />}</ShowAt>);
    flush();

    expect(keys[0]).toContain("show:s3:t");
  });

  it("does not collide a deferred Show branch chain with the body chain (#937)", () => {
    const client = installClientExecution();
    const chains: Array<readonly string[]> = [];

    function BranchCell() {
      chains.push(currentChain());
      return <span>b</span>;
    }

    const [user] = createSignal<string | undefined>("ada");
    const ShowAt = client._$at(Show, site("s3"), "show") as typeof Show;

    // Without the branch link both executions would share the body's empty chain.
    mount(() => {
      chains.push(currentChain());
      return <ShowAt when={user()}>{(_name = () => "anon") => <BranchCell />}</ShowAt>;
    });
    flush();

    expect(chains).toHaveLength(2);
    expect(chains[0]).not.toEqual(chains[1]);
  });

  it("throws NoOwnerError from an apply-phase chain read rather than aliasing onto the empty chain", () => {
    const client = installClientExecution();
    const errors: unknown[] = [];
    const chains: Array<readonly string[]> = [];
    function Row() {
      createEffect(
        () => true,
        () => {
          try {
            chains.push(currentChain());
          } catch (err) {
            errors.push(err);
          }
        },
      );
      return <span>row</span>;
    }
    const ForAt = client._$at(For, site("s4"), "for") as typeof For;
    mount(() => (
      <ForAt each={[{ id: "todo-1" }, { id: "todo-2" }]} keyed={(t: { id: string }) => t.id}>
        {() => <Row />}
      </ForAt>
    ));
    flush();
    expect(errors).toHaveLength(2);
    expect(errors[0]).toBeInstanceOf(NoOwnerError);
    expect(errors[1]).toBeInstanceOf(NoOwnerError);
    expect(chains).toEqual([]);
  });

  it("a later reactive re-run under Show's value memo still reads the show chain", () => {
    const client = installClientExecution();
    const [tick, setTick] = createSignal(0);
    let rerunChain: string | undefined;
    function Truthy() {
      createMemo(() => {
        const n = tick();
        if (n === 0) return 0;
        rerunChain = currentChain().join("/");
        return n;
      });
      return <span>on</span>;
    }
    const ShowAt = client._$at(Show, site("s3"), "show") as typeof Show;
    mount(() => (
      <ShowAt when={true} fallback={<span>off</span>}>
        <Truthy />
      </ShowAt>
    ));
    flush();
    expect(rerunChain).toBeUndefined();
    setTick(1);
    flush();
    expect(rerunChain).toContain("show:s3:t");
  });

  it("queueMicrotask + runWithOwner still reads the show chain", async () => {
    const client = installClientExecution();
    let microChain: string | undefined;
    function Truthy() {
      const owner = getOwner();
      queueMicrotask(() => {
        runWithOwner(owner, () => {
          microChain = currentChain().join("/");
        });
      });
      return <span>on</span>;
    }
    const ShowAt = client._$at(Show, site("s3"), "show") as typeof Show;
    mount(() => (
      <ShowAt when={true} fallback={<span>off</span>}>
        <Truthy />
      </ShowAt>
    ));
    flush();
    await new Promise<void>((resolve) => {
      queueMicrotask(resolve);
    });
    expect(microChain).toContain("show:s3:t");
  });

  it("gives each For fallback its own site link", () => {
    const client = installClientExecution();
    const chains: Array<readonly string[]> = [];
    function Empty() {
      chains.push(currentChain());
      return <span>empty</span>;
    }
    const ForA = client._$at(For, site("s4"), "for") as typeof For;
    const ForB = client._$at(For, site("s6"), "for") as typeof For;
    mount(() => (
      <>
        <ForA each={[]} fallback={<Empty />}>
          {() => <span />}
        </ForA>
        <ForB each={[]} fallback={<Empty />}>
          {() => <span />}
        </ForB>
      </>
    ));
    flush();
    expect(chains).toHaveLength(2);
    expect(chains[0]).toEqual(["s4"]);
    expect(chains[1]).toEqual(["s6"]);
    expect(chains[0]).not.toEqual(chains[1]);
  });

  it("keeps For fallbacks distinct under a parent site wrap", () => {
    const client = installClientExecution();
    const chains: Array<readonly string[]> = [];
    function Empty() {
      chains.push(currentChain());
      return <span>empty</span>;
    }
    const Parent = client._$at(
      (props: { children?: unknown }) => props.children,
      site("s1"),
      "site",
    ) as Component<{ children?: unknown }>;
    const ForA = client._$at(For, site("s4"), "for") as typeof For;
    const ForB = client._$at(For, site("s6"), "for") as typeof For;
    mount(() => (
      <Parent>
        <ForA each={[]} fallback={<Empty />}>
          {() => <span />}
        </ForA>
        <ForB each={[]} fallback={<Empty />}>
          {() => <span />}
        </ForB>
      </Parent>
    ));
    flush();
    expect(chains).toHaveLength(2);
    expect(chains[0]).toEqual(["s1", "s4"]);
    expect(chains[1]).toEqual(["s1", "s6"]);
    expect(chains[0]).not.toEqual(chains[1]);
  });

  it("accepts object-valued native selectors without a Karst key refusal", () => {
    const client = installClientExecution();
    const ForAt = client._$at(For, site("s4"), "for") as typeof For;
    const host = mount(() => (
      <ForAt each={[{}]} keyed={(row: object) => row}>
        {() => <span>row</span>}
      </ForAt>
    ));
    flush();
    expect(host.textContent).toBe("row");
    expect(clientFaults()).toEqual([]);
  });
});

// A reactive value handed back as a Show/For child or fallback (a nested Show, a nested For, a
// component that returns a memo, or Loading's own boundary accessor) is itself a zero-arity
// function - `Show`, `For` and `createLoadingBoundary` all return `createMemo(...)`/`mapArray(...)`
// rather than a plain element. `showBranch` and the `For` fallback call site hand that function
// to `linkDeferredChild` (chain.ts), whose Proxy `apply` trap used to run the call under
// `withChain`, which `createRoot`s a detached, untracked scope - so whatever the accessor read
// inside never registered as a dependency of the caller (the renderer's own insert effect), and the
// slot rendered once and never updated. Regression for the `withTrackedChain` fix.
describe("a reactive value returned as a Show/For child updates (deferred zero-arity chain wrap)", () => {
  async function settle() {
    await Promise.resolve();
    await Promise.resolve();
    flush();
  }

  function Sec() {
    const proj = createProjection(
      async (draft: { value: number }) => {
        await Promise.resolve();
        draft.value = 1;
      },
      { value: 0 },
    );
    return <span id="ready">{proj.value}</span>;
  }

  it("Show>Loading>async child reveals once its projection settles (toggle starts true)", async () => {
    const client = installClientExecution();
    const ShowAt = client._$at(Show, site("s3"), "show") as typeof Show;
    const host = mount(() => (
      <ShowAt when={true}>
        <Loading fallback={<i id="wait" />}>
          <Sec />
        </Loading>
      </ShowAt>
    ));
    flush();
    expect(host.querySelector("#wait")).not.toBeNull();
    expect(host.querySelector("#ready")).toBeNull();

    await settle();

    expect(host.querySelector("#wait")).toBeNull();
    expect(host.querySelector("#ready")?.textContent).toBe("1");
  });

  it("Show>Loading>async child reveals after the branch mounts later (toggle false to true)", async () => {
    const client = installClientExecution();
    const [on, setOn] = createSignal(false);
    const ShowAt = client._$at(Show, site("s3"), "show") as typeof Show;
    const host = mount(() => (
      <ShowAt when={on()} fallback={<span id="off" />}>
        <Loading fallback={<i id="wait" />}>
          <Sec />
        </Loading>
      </ShowAt>
    ));
    flush();
    expect(host.querySelector("#off")).not.toBeNull();

    setOn(true);
    flush();
    expect(host.querySelector("#wait")).not.toBeNull();

    await settle();

    expect(host.querySelector("#ready")?.textContent).toBe("1");
  });

  it("Show>Show inner toggle updates the nested branch", () => {
    const client = installClientExecution();
    const [inner, setInner] = createSignal(false);
    const ShowAt = client._$at(Show, site("s3"), "show") as typeof Show;
    const host = mount(() => (
      <ShowAt when={true}>
        <Show when={inner()} fallback={<span id="inner-off" />}>
          <span id="inner-on" />
        </Show>
      </ShowAt>
    ));
    flush();
    expect(host.querySelector("#inner-off")).not.toBeNull();

    setInner(true);
    flush();
    expect(host.querySelector("#inner-on")).not.toBeNull();
    expect(host.querySelector("#inner-off")).toBeNull();
  });

  it("Show>For growing list renders newly added rows", () => {
    const client = installClientExecution();
    const [items, setItems] = createSignal<number[]>([1]);
    const ShowAt = client._$at(Show, site("s3"), "show") as typeof Show;
    const host = mount(() => (
      <ShowAt when={true}>
        <For each={items()}>{(n) => <span class="row">{n}</span>}</For>
      </ShowAt>
    ));
    flush();
    expect(host.querySelectorAll(".row")).toHaveLength(1);

    setItems([1, 2, 3]);
    flush();
    expect(host.querySelectorAll(".row")).toHaveLength(3);
  });

  it("Show>component returning a memo updates when its source changes", () => {
    const client = installClientExecution();
    const [n, setN] = createSignal(0);
    function MemoChild(): JSX.Element {
      return createMemo(() => n()) as unknown as JSX.Element;
    }
    const ShowAt = client._$at(Show, site("s3"), "show") as typeof Show;
    const host = mount(() => (
      <ShowAt when={true}>
        <MemoChild />
      </ShowAt>
    ));
    flush();
    expect(host.textContent).toBe("0");

    setN(1);
    flush();
    expect(host.textContent).toBe("1");
  });

  it("Show fallback returning a memo updates when its source changes", () => {
    const client = installClientExecution();
    const [n, setN] = createSignal(0);
    function MemoChild(): JSX.Element {
      return createMemo(() => n()) as unknown as JSX.Element;
    }
    const ShowAt = client._$at(Show, site("s3"), "show") as typeof Show;
    const host = mount(() => (
      <ShowAt when={false} fallback={createComponent(MemoChild, {}) as never}>
        <span>on</span>
      </ShowAt>
    ));
    flush();
    expect(host.textContent).toBe("0");

    setN(1);
    flush();
    expect(host.textContent).toBe("1");
  });

  it("For fallback returning a memo updates when its source changes", () => {
    const client = installClientExecution();
    const [n, setN] = createSignal(0);
    function MemoChild(): JSX.Element {
      return createMemo(() => n()) as unknown as JSX.Element;
    }
    const ForAt = client._$at(For, site("s4"), "for") as typeof For;
    const host = mount(() => (
      <ForAt each={[]} fallback={createComponent(MemoChild, {}) as never}>
        {() => <span />}
      </ForAt>
    ));
    flush();
    expect(host.textContent).toBe("0");

    setN(1);
    flush();
    expect(host.textContent).toBe("1");
  });

  // A site-kind wrap (`_$at(Comp, site, "site")`) runs `linkDeferredProps` over its own props, and
  // `Reveal`/`Loading` both stay in the authored tree (`staysInAuthoredTree`), so wrapping the OUTER
  // `Reveal` reaches `evaluate`'s chain read of its `children` getter.
  //
  // NOT A FAIL-BEFORE/PASS-AFTER CASE, despite exercising the same `evaluate` seam the
  // `withTrackedChain` fix touches: instrumenting `evaluate` here shows it is called exactly ONCE
  // for this shape, synchronously, from `createRevealOrder`'s eager `const value = fn()`
  // (`packages/solid-kernel/signals/src/boundaries.ts`), still inside the same `withLink`-installed
  // root - so `currentChain() === chain` at that call and `withChain`'s early-return already skips
  // the extra root regardless of which helper `evaluate` uses. This passes identically with
  // `withChain` and with `withTrackedChain`; kept as a parity/coverage case for the composition, not
  // as proof of the fix. A reachable regression for `evaluate` needs a LATER re-read of the same
  // getter under a mismatched chain (for example across a successor/patch reload); this test does
  // not construct one.
  it("wrapped Reveal + raw Loading reveals an async child once its projection settles", async () => {
    const client = installClientExecution();
    const RevealAt = client._$at(
      Reveal as unknown as (props: Record<string, unknown>) => unknown,
      site("s2"),
      "site",
    ) as (props: { children?: unknown }) => JSX.Element;
    // Identity-transform emits an explicit `get children()` for every authored JSX prop (matching
    // `wrapAt`'s own Show/For branches above) - force that shape here rather than relying on this
    // test file's own JSX transform to pick a getter vs. a plain value for a literal element child,
    // so this exercises `linkDeferredProps`'s `evaluate`, not `linkDeferredValue`'s value branch.
    const host = mount(() =>
      createComponent(RevealAt as unknown as Component<{ children?: unknown }>, {
        get children() {
          return (
            <Loading fallback={<i id="wait" />}>
              <Sec />
            </Loading>
          );
        },
      }),
    );
    flush();
    expect(host.querySelector("#wait")).not.toBeNull();
    expect(host.querySelector("#ready")).toBeNull();

    await settle();

    expect(host.querySelector("#wait")).toBeNull();
    expect(host.querySelector("#ready")?.textContent).toBe("1");
  });

  // `withTrackedChain` used to restore the WHOLE `owner._context` record in its `finally`, which
  // would discard a context write the deferred render made directly on that same owner (no child
  // owner is created here - `withChain`'s root is exactly what this function exists to avoid). The
  // fix restores only the ChainContext entry.
  it("does not discard a context write made on the caller owner during a deferred Show child's render", () => {
    const client = installClientExecution();
    const Marker = createContext<string | undefined>(undefined);
    let capturedOwner: ReturnType<typeof getOwner> = null;

    function BranchCell() {
      capturedOwner = getOwner();
      setContext(Marker, "set-during-render");
      return <span>b</span>;
    }
    const ShowAt = client._$at(Show, site("s3"), "show") as typeof Show;
    // Rest-parameter shape (as in the #937 tests above): declared arity 0, so this reaches
    // `linkDeferredChild`, whose Proxy `apply` runs `BranchCell` under `withTrackedChain` on the
    // owner active at call time.
    mount(() => <ShowAt when={true}>{(..._items: Array<() => boolean>) => <BranchCell />}</ShowAt>);
    flush();

    expect(capturedOwner).not.toBeNull();
    expect(getContext(Marker, capturedOwner!)).toBe("set-during-render");
  });
});

describe("native lifetime", () => {
  it("re-initialises a Show branch because native signals die with their owner", () => {
    const client = installClientExecution();
    let setN: ((v: string) => void) | undefined;
    let read: (() => string) | undefined;
    let cleanups = 0;

    function Truthy() {
      const [v, setV] = createSignal("init");
      setN = setV;
      read = v;
      onCleanup(() => {
        cleanups += 1;
      });
      return <span>{v()}</span>;
    }

    const [on, setOn] = createSignal(true);
    const ShowAt = client._$at(Show, site("s3"), "show") as typeof Show;
    const host = mount(() => (
      <ShowAt when={on()} fallback={<span>off</span>}>
        <Truthy />
      </ShowAt>
    ));
    flush();
    expect(host.textContent).toBe("init");
    expect(read!()).toBe("init");
    setN!("dirty");
    flush();
    expect(host.textContent).toBe("dirty");
    expect(cleanups).toBe(0);

    setOn(false);
    flush();
    expect(host.textContent).toBe("off");
    expect(cleanups).toBe(1);

    setOn(true);
    flush();
    expect(host.textContent).toBe("init");
    expect(read!()).toBe("init");
    expect(cleanups).toBe(1);
  });

  it("re-initialises a For row because native signals die with their owner", () => {
    const client = installClientExecution();
    const seen: string[] = [];
    let setN: ((v: string) => void) | undefined;
    let read: (() => string) | undefined;
    let cleanups = 0;

    function Row() {
      const [v, setV] = createSignal("init");
      setN = setV;
      read = v;
      seen.push("init");
      onCleanup(() => {
        cleanups += 1;
      });
      return <span>{v()}</span>;
    }

    const [todos, setTodos] = createSignal([{ id: "todo-1" }]);
    const ForAt = client._$at(For, site("s4"), "for") as typeof For;
    const host = mount(() => (
      <ForAt each={todos()} keyed={(t: { id: string }) => t.id}>
        {() => <Row />}
      </ForAt>
    ));
    flush();
    expect(seen).toEqual(["init"]);
    expect(host.textContent).toBe("init");
    setN!("dirty");
    flush();
    expect(host.textContent).toBe("dirty");
    expect(cleanups).toBe(0);

    setTodos([]);
    flush();
    expect(host.textContent).toBe("");
    expect(cleanups).toBe(1);

    setTodos([{ id: "todo-1" }]);
    flush();
    expect(seen).toEqual(["init", "init"]);
    expect(host.textContent).toBe("init");
    expect(read!()).toBe("init");
    expect(cleanups).toBe(1);
  });
});

describe("store contract", () => {
  it("does not wrap or re-export Solid's latest", async () => {
    const nodeEncoding = await import("node:util");
    const browserEncoder = globalThis.TextEncoder;
    const browserDecoder = globalThis.TextDecoder;
    const browserBytes = globalThis.Uint8Array;
    try {
      globalThis.TextEncoder = nodeEncoding.TextEncoder;
      globalThis.TextDecoder = nodeEncoding.TextDecoder as typeof TextDecoder;
      globalThis.Uint8Array = new nodeEncoding.TextEncoder().encode("")
        .constructor as typeof Uint8Array;
      const library = await buildClientLibrary({
        dev: true,
        inputs: await clientLibraryAssemblyFixture(),
      });
      const source = new nodeEncoding.TextDecoder().decode(library.bytes);
      expect(source).not.toMatch(/\bclientLatest\b/);
      const exported = /export\s*\{[\s\S]*?\};?\s*$/.exec(source.trimEnd());
      expect(exported, "library bundle has no export list").not.toBeNull();
      const list = exported![0];
      const latestLocal =
        /([A-Za-z0-9_$]+)\s+as\s+latest\b/.exec(list)?.[1] ??
        (/(?:^|[,{]\s*)latest\s*[,}]/.test(list) ? "latest" : undefined);
      expect(latestLocal, "library does not export latest").toBeTruthy();
      expect(latestLocal).not.toBe("clientLatest");
    } finally {
      globalThis.TextEncoder = browserEncoder;
      globalThis.TextDecoder = browserDecoder;
      globalThis.Uint8Array = browserBytes;
    }
  }, 30_000);

  it("specifier rewrite changes only the source URL for named, aliased, and namespace latest", () => {
    const urls = new Map<string, string>([
      ["solid-js", "/m/lib.js"],
      ["@solidjs/signals", "/m/lib.js"],
    ]);
    const authored = rewriteSpecifiers(
      `import { latest, Show } from "solid-js";\nimport { latest as L } from "@solidjs/signals";\n`,
      urls,
      DEF,
    );
    expect(authored.code).toContain('import { latest, Show } from "/m/lib.js"');
    expect(authored.code).toContain('import { latest as L } from "/m/lib.js"');
    const namespaced = rewriteSpecifiers(`import * as Solid from "solid-js";\n`, urls, DEF);
    expect(namespaced.code).toContain('import * as Solid from "/m/lib.js"');
    const eco = rewriteSpecifiers(
      `import { latest, Show } from "solid-js";\n`,
      urls,
      "<ecosystem>",
    );
    expect(eco.code).toContain('import { latest, Show } from "/m/lib.js"');
  });

  it("one Solid latest identity: barrels, namespace, and destructure are the same function", async () => {
    const solid = await import("solid-js");
    const signals = await import("solid-js/signals");
    const { latest: named } = solid;
    const { latest: fromSignals } = signals;
    const ns = solid;
    const { latest: destructured } = ns;
    expect(named).toBe(fromSignals);
    expect(named).toBe(ns.latest);
    expect(named).toBe(destructured);
    const wrap = (fn: () => number) => named(fn);
    expect(wrap(() => 7)).toBe(7);
  });

  it("installClientExecution twice gives two stores; duplicate define is KST_DUPLICATE_SLOT_DEFINITION; barrel exports no _$", async () => {
    const a = installClientExecution();
    const b = installClientExecution();
    expect(a).not.toBe(b);
    a._$define(DEF, () => null);
    expect(() => a._$define(DEF, () => null)).toThrow(/KST_DUPLICATE_SLOT_DEFINITION/);
    b._$define(DEF, () => null);

    const runtime = await import("../../client-runtime/src/image/index");
    expect(Object.keys(runtime).filter((k) => k.startsWith("_$"))).toEqual([]);

    const entry = (client: ClientExecutionContext) => {
      const { _$at, _$define, _$ref, _$sites } = client;
      expect(typeof _$at).toBe("function");
      expect(typeof _$define).toBe("function");
      expect(typeof _$ref).toBe("function");
      expect(typeof _$sites).toBe("function");
    };
    entry(installClientExecution());
  });
});

describe("wrapper", () => {
  it("rethrows the authored object and filters NotReadyError", () => {
    const thrown = new Error("authored");
    const wrapped = wrapBody(DEF, () => {
      throw thrown;
    }) as () => void;
    let caught: unknown;
    try {
      wrapped();
    } catch (e) {
      caught = e;
    }
    expect(caught).toBe(thrown);
    expect(clientFaults()).toHaveLength(1);
    expect(clientFaults()[0]!.slot).toBe(DEF);
    expect(clientFaults()[0]!.error).toBe(thrown);

    let fromMemo: unknown;
    createRoot((dispose) => {
      const mem = createMemo(() => {
        wrapped();
        return 0;
      });
      try {
        mem();
      } catch (e) {
        fromMemo = e;
      }
      dispose();
    });
    expect(fromMemo).not.toBe(thrown);
    expect(unwrapStatusError(fromMemo)).toBe(thrown);

    const pending = new NotReadyError({});
    const ready = wrapBody(`${DEF}#nr`, () => {
      throw pending;
    }) as () => void;
    const before = clientFaults().length;
    try {
      ready();
    } catch (e) {
      expect(e).toBe(pending);
    }
    expect(clientFaults()).toHaveLength(before);

    const raw = () => {
      throw thrown;
    };
    const wrappedAgain = wrapBody(`${DEF}#side`, raw) as () => void;
    let rawCaught: unknown;
    let wrapCaught: unknown;
    createRoot((dispose) => {
      const rawMemo = createMemo(() => {
        raw();
        return 0;
      });
      const wrapMemo = createMemo(() => {
        wrappedAgain();
        return 0;
      });
      try {
        rawMemo();
      } catch (e) {
        rawCaught = e;
      }
      try {
        wrapMemo();
      } catch (e) {
        wrapCaught = e;
      }
      dispose();
    });
    expect(unwrapStatusError(rawCaught)).toBe(thrown);
    expect(unwrapStatusError(wrapCaught)).toBe(thrown);
    expect(unwrapStatusError(wrapCaught)).toBe(unwrapStatusError(rawCaught));

    const noOwner = new NoOwnerError();
    const loud = wrapBody(`${DEF}#owner`, () => {
      throw noOwner;
    }) as () => void;
    const beforeOwner = clientFaults().length;
    try {
      loud();
    } catch (e) {
      expect(e).toBe(noOwner);
    }
    expect(clientFaults()).toHaveLength(beforeOwner + 1);
    expect(clientFaults()[beforeOwner]!.error).toBe(noOwner);
  });
});

describe("_$ref", () => {
  it("passes Promise component results to the renderer without suspending the containing slot", () => {
    const client = installClientExecution();
    const promiseSlot = "app/main.tsx#PromiseResult" as SlotId;
    client._$define(promiseSlot, () => Promise.resolve(null));
    const PromiseResult = client._$ref(promiseSlot) as Component;
    client._$define(DEF, () => <main>before{createComponent(PromiseResult, {})}after</main>);

    const host = mount(() => createComponent(client._$ref(DEF) as Component, {}));
    flush();

    expect(host.textContent).toBe("beforeafter");
  });

  it("returns a component that re-runs when the registry signal is replaced", () => {
    const client = installClientExecution();
    let n = 0;
    client._$define(DEF, () => {
      n += 1;
      return <span>{n}</span>;
    });
    const Comp = client._$ref(DEF);
    expect(typeof Comp).toBe("function");
    expect(Comp.length).toBeGreaterThan(0);

    mount(() => createComponent(Comp as Component, {}));
    flush();
    expect(n).toBe(1);

    createRoot((dispose) => {
      const [plain, setPlain] = createSignal(0);
      expect(() => setPlain(1)).toThrow(/REACTIVE_WRITE_IN_OWNED_SCOPE/);
      expect(plain()).toBe(0);
      setSiteModuleUrl("http://owned-write.js");
      expect(() => client._$sites(DEF, {})).not.toThrow();
      setSiteModuleUrl(undefined);
      dispose();
    });
    flush();
    expect(n).toBe(2);
  });

  it("tracks the registry signal and untracks the entry body", () => {
    const client = installClientExecution();
    const [ext, setExt] = createSignal(0);
    const locals: number[] = [];
    client._$define(DEF, () => {
      locals.push(ext());
      const [n] = createSignal(0);
      return <span>{n()}</span>;
    });
    mount(() => createComponent(client._$ref(DEF) as Component, {}));
    flush();
    expect(locals).toEqual([0]);
    setExt(1);
    flush();
    expect(locals).toEqual([0]);
  });

  it("fails closed with KST_SLOT_NOT_DEFINED when the slot is missing", () => {
    const client = installClientExecution();
    const Comp = client._$ref("missing#X");
    let caught: unknown;
    function App() {
      return (
        <Errored
          fallback={(err) => {
            caught = err();
            return <span>err</span>;
          }}
        >
          {createComponent(Comp as Component, {})}
        </Errored>
      );
    }
    mount(() => <App />);
    flush();
    const raw = unwrapStatusError(caught) ?? caught;
    expect(raw).toBeInstanceOf(Error);
    expect(String(raw)).toMatch(/KST_SLOT_NOT_DEFINED/);
    expect(clientFaults().some((f) => f.slot === "missing#X")).toBe(true);
  });
});

describe("resolveSite", () => {
  it("joins a frame inside a registered table and returns undefined outside", () => {
    const client = installClientExecution();
    const record = site("s3", [10, 0, 12, 8]);
    setSiteModuleUrl("http://cold.js");
    client._$sites(DEF, { s3: record });
    setSiteModuleUrl(undefined);
    expect(resolveSite("http://cold.js", 11, 2)).toEqual({
      slot: DEF,
      site: "s3",
      record,
    });
    expect(resolveSite("http://cold.js", 1, 1)).toBeUndefined();
    expect(lastUnjoinable()?.code).toBe("KST_FAULT_SITE_UNJOINABLE");
    expect(
      clientFaults().some(
        (f) => f.error instanceof Error && String(f.error).includes("KST_FAULT_SITE_UNJOINABLE"),
      ),
    ).toBe(true);
  });

  it("refuses _$sites while the module URL is unset", () => {
    const client = installClientExecution();
    const record = site("s3", [10, 0, 12, 8]);
    expect(() => client._$sites(DEF, { s3: record })).toThrow(/KST_SITE_TABLE_MODULE_URL_MISSING/);
    expect(resolveSite("http://cold.js", 11, 2)).toBeUndefined();
    expect(resolveSite("http://evil.example/not-the-module.js", 11, 2)).toBeUndefined();
  });

  it("refuses a foreign URL at an inside point when the table captured a module URL", () => {
    const client = installClientExecution();
    const record = site("s3", [10, 0, 12, 8]);
    setSiteModuleUrl("http://cold.js");
    client._$sites(DEF, { s3: record });
    setSiteModuleUrl(undefined);
    expect(resolveSite("http://cold.js", 11, 2)).toEqual({
      slot: DEF,
      site: "s3",
      record,
    });
    expect(resolveSite("http://evil.example/not-the-module.js", 11, 2)).toBeUndefined();
    expect(lastUnjoinable()?.code).toBe("KST_FAULT_SITE_UNJOINABLE");
    expect(
      clientFaults().some(
        (f) => f.error instanceof Error && String(f.error).includes("KST_FAULT_SITE_UNJOINABLE"),
      ),
    ).toBe(true);
  });

  it("replaces the previous table for a slot rather than appending", () => {
    const client = installClientExecution();
    const first = site("s3", [10, 0, 12, 8]);
    const second = site("s3", [40, 0, 42, 8]);
    setSiteModuleUrl("http://cold.js");
    client._$sites(DEF, { s3: first });
    client._$sites(DEF, { s3: second });
    setSiteModuleUrl(undefined);
    expect(resolveSite("http://cold.js", 11, 2)).toBeUndefined();
    expect(resolveSite("http://cold.js", 41, 2)).toEqual({
      slot: DEF,
      site: "s3",
      record: second,
    });
  });

  it("keeps store A's joins after installClientExecution() of store B", () => {
    const a = installClientExecution();
    const record = site("s3", [10, 0, 12, 8]);
    setSiteModuleUrl("http://a.js");
    a._$sites(DEF, { s3: record });
    setSiteModuleUrl(undefined);
    const b = installClientExecution();
    expect(a).not.toBe(b);
    expect(resolveSite("http://a.js", 11, 2)).toEqual({
      slot: DEF,
      site: "s3",
      record,
    });
    a.dispose();
    expect(resolveSite("http://a.js", 11, 2)).toBeUndefined();
  });
});

describe("sentinel", () => {
  it("throws KST_DUPLICATE_REACTIVE_LIBRARY when the symbol already names a different instance, sequential and concurrent", async () => {
    const key = Symbol.for("karst.solid");
    const other = { tag: "other-library" };
    (globalThis as Record<symbol, unknown>)[key] = other;
    expect(() => assertSingleReactiveInstance()).toThrow(/KST_DUPLICATE_REACTIVE_LIBRARY/);
    expect(() => assertSingleReactiveInstance()).toThrow(/KST_DUPLICATE_REACTIVE_LIBRARY/);

    const results = await Promise.allSettled([
      Promise.resolve().then(() => assertSingleReactiveInstance()),
      Promise.resolve().then(() => assertSingleReactiveInstance()),
    ]);
    expect(results.every((r) => r.status === "rejected")).toBe(true);

    resetSingleInstanceForTests();
    expect(() => assertSingleReactiveInstance()).not.toThrow();
    expect(() => assertSingleReactiveInstance()).not.toThrow();
  });
});

describe("web-backend insert marker", () => {
  it("records a trailing dynamic child whose Solid marker is null on a managed host", () => {
    // The JSX plugin emits `_$insert(parent, value, null)` for a last-child dynamic insert.
    // `noteInsert` used `marker === undefined`, so null took `null.previousSibling` and threw
    // KST_FAULT_SITE_UNJOINABLE on nested last-child Buttons (ShownFlag/RowDone). The wrapper must pass null to
    // host tracking as undefined so the trailing slot is claimed and survives the render sweep.
    const client = installClientExecution();
    const trailing = document.createElement("span");
    trailing.className = "toggle-done";
    trailing.textContent = "done";
    client._$define(DEF, () => {
      const root = backend.template(`<div><span>static</span></div>`)();
      backend.insert(root, () => trailing, null);
      return root;
    });
    const Comp = client._$at(client._$ref(DEF), site("s1"), "site") as Component;
    const host = mount(() => createComponent(Comp, {}));
    flush();
    expect(clientFaults()).toEqual([]);
    const root = host.firstElementChild as HTMLElement;
    expect(isManagedHost(root)).toBe(true);
    expect(root.lastChild).toBe(trailing);
    expect(root.textContent).toBe("staticdone");
  });
});
