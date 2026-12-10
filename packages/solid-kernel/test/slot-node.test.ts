// @vitest-environment jsdom
// packages/solid-kernel/test/slot-node.test.ts — Karst-authored. Contract for the native
// slot node and the unhandled-error hook.
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createEffect,
  createErrorBoundary,
  createLoadingBoundary,
  createMemo,
  createRenderEffect,
  createRoot,
  createSignal,
  createTrackedEffect,
  flush,
  getOwner,
  isPending,
  latest,
  onCleanup,
  resetErrorHalt,
  setUnhandledErrorHandler,
  createSlotNode,
  swapSlotBody,
  slotAccessor,
  NotASlotNodeError,
  type SlotNode
} from "@solidjs/signals";
import { Loading, resetErrorHalt as resetErrorHaltFromSolid } from "solid-js";
import { $REFRESH, EFFECT_RENDER, STATUS_ERROR } from "../signals/src/core/constants.js";
import { identityOf } from "../signals/src/core/instrument.js";
import { installJournal, readJournal, resetJournal } from "../signals/src/wiring/journal.js";
import { CANONICAL_BUDGET_EXCEEDED } from "../signals/src/wiring/canonical.js";

installJournal({
  limits: {
    closedTransactions: 10_000,
    retainedBytes: 8 * 1024 * 1024,
    activeTransactionBytes: 4 * 1024 * 1024,
    settlingRounds: 100
  },
  canonicalInspection: {
    ownKeys(value, maximumKeys) {
      const keys = Reflect.ownKeys(value);
      return keys.length <= maximumKeys ? keys : CANONICAL_BUDGET_EXCEEDED;
    },
    bigintToString(value, maximumCodeUnits) {
      const spelling = String(value);
      return spelling.length <= maximumCodeUnits ? spelling : CANONICAL_BUDGET_EXCEEDED;
    }
  },
  emit: () => undefined
});

afterEach(() => {
  setUnhandledErrorHandler(null);
  resetErrorHalt();
  resetJournal();
  vi.restoreAllMocks();
});

function nodeOf<T>(acc: { (): T }): { _nodeId: number } {
  return (acc as unknown as { [$REFRESH]: { _nodeId: number } })[$REFRESH];
}

describe("native slot node", () => {
  it("1 swap in place: id, owner, subscriber identity kept; new body runs; old children disposed", () => {
    let disposed = 0;
    let subRuns = 0;
    let slot!: SlotNode<string>;
    let parent: unknown;
    let subNode: { _nodeId: number } | undefined;
    let firstSubId = -1;

    createRoot(() => {
      parent = getOwner();
      slot = createSlotNode(() => {
        onCleanup(() => {
          disposed += 1;
        });
        return "old";
      });
      const read = slotAccessor(slot);
      const sub = createMemo(() => {
        subRuns += 1;
        const self = getOwner() as unknown as { _nodeId: number };
        if (subNode === undefined) {
          subNode = self;
          firstSubId = self._nodeId;
        }
        return read();
      });
      expect(sub()).toBe("old");
      expect(subNode).toBe(nodeOf(sub));
    });

    const id = slot._nodeId;
    const owner = slot._parent;
    expect(owner).toBe(parent);
    expect(subRuns).toBe(1);
    expect(disposed).toBe(0);

    swapSlotBody(slot, () => "new");
    flush();

    expect(slot).toBe(slot);
    expect(slot._nodeId).toBe(id);
    expect(slot._parent).toBe(owner);
    expect(slotAccessor(slot)()).toBe("new");
    expect(disposed).toBe(1);
    expect(subRuns).toBe(2);
    expect(subNode!._nodeId).toBe(firstSubId);
  });

  it("2 no read tax: subscriber LIST names one dep; signal+memo shape names two", () => {
    let setSrc!: (v: number) => number;
    let slot!: SlotNode<number>;
    let nativeSub!: () => number;
    let taxMemo!: () => number;
    createRoot(() => {
      const pair = createSignal(1);
      setSrc = pair[1];
      const src = pair[0];
      slot = createSlotNode(() => src());
      const slotRead = slotAccessor(slot);
      nativeSub = createMemo(() => slotRead());

      const [holder] = createSignal({ run: () => src() });
      taxMemo = createMemo(() => holder().run());

      expect(nativeSub()).toBe(1);
      expect(taxMemo()).toBe(1);
    });
    flush();
    resetJournal();
    setSrc(2);
    flush();

    const recs = readJournal();
    const nativeId = identityOf(nodeOf(nativeSub))!;
    const taxId = identityOf(nodeOf(taxMemo))!;
    const rec = recs.find(r => r.occurrences[nativeId]) ?? recs[recs.length - 1];
    const nativeList = rec.occurrences[nativeId] ?? [];
    const taxList = rec.occurrences[taxId] ?? [];
    expect(nativeList).toEqual([identityOf(slot)]);
    expect(taxList.length).toBe(2);
    expect(nativeSub()).toBe(2);
    expect(taxMemo()).toBe(2);
  });

  it("3 async body → pending; sync swap is the landing; stale resolve does not write through", async () => {
    let resolveP!: (v: number) => void;
    const hang = new Promise<number>(res => {
      resolveP = res;
    });
    let slot!: SlotNode<number>;
    let read!: () => number;
    let dep!: () => number;

    createRoot(() => {
      slot = createSlotNode(() => 7);
      read = slotAccessor(slot);
      dep = createMemo(() => read());
      expect(read()).toBe(7);
      expect(dep()).toBe(7);
    });

    swapSlotBody(slot, () => hang);
    flush();
    expect(isPending(() => read())).toBe(true);
    expect(isPending(() => dep())).toBe(true);
    expect(latest(() => read())).toBe(7);
    expect(read()).toBe(7);

    swapSlotBody(slot, () => 8);
    flush();
    expect(isPending(() => read())).toBe(false);
    expect(slot._x?._inFlight).toBeNull();
    expect(read()).toBe(8);

    resolveP(99);
    await hang;
    await Promise.resolve();
    await Promise.resolve();
    flush();
    expect(read()).toBe(8);
    expect(slot._x?._inFlight).toBeNull();
  });

  it("4 rejection → Errored, no halt; siblings commit; next swap recovers in one recompute", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    let rejectP!: (e: Error) => void;
    const failing = new Promise<string>((_, rej) => {
      rejectP = rej;
    });
    let hangResolve!: (v: string) => void;
    const hang = new Promise<string>(res => {
      hangResolve = res;
    });
    let slot!: SlotNode<string>;
    let sib!: SlotNode<string>;
    let shown!: () => string;
    let sibRead!: () => string;
    let recoveries = 0;

    createRoot(() => {
      slot = createSlotNode(() => "ok");
      sib = createSlotNode(() => "sib0");
      const read = slotAccessor(slot);
      sibRead = slotAccessor(sib);
      shown = createErrorBoundary(
        () => read(),
        err => "ERR:" + (err() instanceof Error ? (err() as Error).message : String(err()))
      );
      expect(shown()).toBe("ok");
      expect(sibRead()).toBe("sib0");
    });

    flush(() => {
      swapSlotBody(slot, () => failing);
      swapSlotBody(sib, () => hang);
    });
    swapSlotBody(sib, () => "sib1");
    flush();

    const boom = new Error("boom");
    rejectP(boom);
    await failing.catch(() => {});
    await Promise.resolve();
    await Promise.resolve();
    flush();

    expect(shown()).toMatch(/^ERR:boom/);
    expect(slot._statusFlags & STATUS_ERROR).toBeTruthy();
    expect(sibRead()).toBe("sib1");
    expect(spy.mock.calls.some(args => /REACTIVITY_HALTED/.test(String(args[0])))).toBe(false);

    const before = recoveries;
    swapSlotBody(slot, () => {
      recoveries += 1;
      return "healed";
    });
    flush();
    expect(shown()).toBe("healed");
    expect(recoveries).toBe(before + 1);
    void hangResolve;
  });

  it("5 T6 on the native node: write set {0,1,3,5} land 3→1→5→0, 0 torn, hold-and-flip / latest streams", () => {
    const IDS = [0, 1, 2, 3, 4, 5] as const;
    const DEPS: Record<number, number[]> = { 0: [], 1: [0], 2: [1], 3: [], 4: [3], 5: [0, 3] };
    const WRITE = new Set([0, 1, 3, 5]);

    const slots: SlotNode<string>[] = [];
    const reads: Array<() => string> = [];
    const loading: Array<() => string> = [];
    const latestArm: Array<() => string> = [];
    const bare: Array<() => string> = [];

    function body(id: number, version: number) {
      return () => `S${id}v${version}(` + DEPS[id].map(d => reads[d]()).join(",") + `)`;
    }
    function torn(text: string, id: number): boolean {
      if (!WRITE.has(id) || !text.startsWith(`S${id}v1`)) return false;
      return DEPS[id].some(d => WRITE.has(d) && text.includes(`S${d}v0`));
    }
    function snapshot(arm: Array<() => string>) {
      const cells: Record<number, string> = {};
      for (const id of IDS) cells[id] = arm[id]();
      return cells;
    }
    function assertNoTorn(step: string) {
      for (const arm of [loading, latestArm, bare]) {
        for (const id of IDS) {
          const text = arm[id]();
          expect(torn(text, id), `${step} arm cell ${id}: ${text}`).toBe(false);
        }
      }
    }

    createRoot(() => {
      for (const id of IDS) {
        slots[id] = createSlotNode(body(id, 0));
        reads[id] = slotAccessor(slots[id]);
      }
      for (const id of IDS) {
        const r = reads[id];
        loading[id] = createLoadingBoundary(r, () => "PENDING");
        latestArm[id] = () => {
          try {
            return latest(r);
          } catch {
            return "PENDING";
          }
        };
        bare[id] = () => {
          try {
            return r();
          } catch {
            return "PENDING";
          }
        };
        expect(r()).toMatch(new RegExp(`^S${id}v0`));
        // The frame reader: under the hold model a flight nobody renders holds nothing (A29),
        // so without it each landing would publish on its own instead of holding and flipping.
        createRenderEffect(() => loading[id](), () => {});
      }
    });

    flush(() => {
      for (const id of WRITE) {
        const p = new Promise<string>(() => {});
        swapSlotBody(slots[id], () => p);
      }
    });
    assertNoTorn("marked");
    const markedLoading = snapshot(loading);
    const markedBare = snapshot(bare);
    for (const id of IDS) {
      expect(markedLoading[id]).not.toBe("PENDING");
      expect(markedBare[id]).toMatch(new RegExp(`^S${id}v0`));
    }

    function land(id: number) {
      swapSlotBody(slots[id], body(id, 1));
      flush();
    }

    land(3);
    assertNoTorn("land-3");
    expect(latestArm[3]()).toBe("S3v1()");
    expect(latestArm[4]()).toBe("S4v0(S3v1())");
    expect(loading[3]()).toMatch(/^S3v0/);
    expect(bare[3]()).toMatch(/^S3v0/);

    land(1);
    assertNoTorn("land-1");
    expect(loading[1]()).toMatch(/^S1v0/);
    expect(bare[1]()).toMatch(/^S1v0/);

    land(5);
    assertNoTorn("land-5");
    expect(loading[5]()).toMatch(/^S5v0/);
    expect(bare[5]()).toMatch(/^S5v0/);

    land(0);
    assertNoTorn("land-0");
    expect(loading[0]()).toBe("S0v1()");
    expect(loading[1]()).toBe("S1v1(S0v1())");
    expect(loading[2]()).toBe("S2v0(S1v1(S0v1()))");
    expect(loading[3]()).toBe("S3v1()");
    expect(loading[4]()).toBe("S4v0(S3v1())");
    expect(loading[5]()).toBe("S5v1(S0v1(),S3v1())");
    expect(bare[0]()).toBe(loading[0]());
    expect(latestArm[0]()).toBe(loading[0]());
    expect(latestArm[5]()).toBe(loading[5]());
  });

  it("6 refuse a memo that is not a slot node", () => {
    createRoot(() => {
      const memo = createMemo(() => 1);
      const node = nodeOf(memo) as unknown as SlotNode<number>;
      expect(() => swapSlotBody(node, () => 2)).toThrow(NotASlotNodeError);
      expect(memo()).toBe(1);
    });
  });
});

describe("unhandled-error hook", () => {
  for (const site of ["children", "on"] as const) {
    for (const decision of ["recover", "halt", null] as const) {
      it(`Loading ${site} error uses ${decision ?? "default halt"} without an Errored boundary`, () => {
        const logged = vi.spyOn(console, "error").mockImplementation(() => {});
        const boom = new Error(`Loading ${site} failed`);
        const seen: Array<{ error: unknown; node: ReturnType<typeof getOwner> }> = [];
        const sourceOwners: Array<ReturnType<typeof getOwner>> = [];
        const [unrelated, setUnrelated] = createSignal(0);
        const updates: number[] = [];
        const disposers: Array<() => void> = [];
        createRoot(dispose => {
          disposers.push(dispose);
          createEffect(unrelated, value => { updates.push(value); });
        });
        flush();
        if (decision !== null) setUnhandledErrorHandler((error, node) => {
          expect(logged.mock.calls.some(args => /REACTIVITY_HALTED/.test(String(args[0])))).toBe(false);
          seen.push({ error, node });
          return decision;
        });
        const fail = () => {
          sourceOwners.push(getOwner());
          throw boom;
        };
        const mount = () => createRoot(dispose => {
          disposers.push(dispose);
          // Read the boundary through a render effect, as `insert` does: effects are the
          // only escalation channel, so an errored boundary nobody reads escalates nothing.
          if (site === "children") {
            const view = Loading({ get children() { return fail(); }, fallback: "pending" }) as unknown as () => unknown;
            createRenderEffect(() => view(), () => {});
          } else Loading({ get on() { return fail(); }, children: "ready", fallback: "pending" });
        });
        try {
          let thrown: unknown;
          try { mount(); } catch (error) { thrown = error; }
          // The `on` pass escalates inside its own computation, whose pass absorbs the
          // rethrow: the halt is logged and reactivity stops, but the mount returns.
          if (decision === "recover" || site === "on") expect(thrown).toBeUndefined();
          else {
            // rc.16+: the rethrow is the author's error, not the StatusError wrapper.
            expect(thrown).toBe(boom);
          }
          expect(seen).toHaveLength(decision === null ? 0 : 1);
          if (decision !== null) {
            expect(seen[0]!.error).toBe(boom);
            expect(seen[0]!.node).not.toBeNull();
            // `on` forwards its own node; a child's error reaches the hook through the
            // render effect that reads the boundary.
            if (site === "on") expect(seen[0]!.node).toBe(sourceOwners[0]);
            else expect((seen[0]!.node as { _type?: number })._type).toBe(EFFECT_RENDER);
          }
          setUnrelated(1);
          flush();
          setUnrelated(2);
          flush();
          expect(updates).toEqual(decision === "recover" ? [0, 1, 2] : [0]);
          const halted = logged.mock.calls.filter(args => /REACTIVITY_HALTED/.test(String(args[0])));
          expect(halted.length > 0).toBe(decision !== "recover");
          if (decision !== "recover") expect(halted[0]![1]).toBe(boom);
        } finally { for (const dispose of disposers) dispose(); }
      });
    }
  }

  it("7 no handler: all four sites halt+throw; T2-unbounded and T3 reproduce", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});

    // site 1 — render-effect notify (T2 unbounded)
    {
      const [s, setS] = createSignal(0);
      const [sib, setSib] = createSignal(0);
      let sibSeen = 0;
      createRoot(() => {
        createRenderEffect(() => {
          if (s() === 1) throw new Error("throw-6");
          return s();
        }, () => {});
        createRenderEffect(sib, () => {
          sibSeen += 1;
        });
      });
      flush();
      const before = sibSeen;
      expect(() => {
        setS(1);
        setSib(1);
        flush();
      }).toThrow("throw-6");
      expect(spy.mock.calls.some(args => /REACTIVITY_HALTED/.test(String(args[0])))).toBe(true);
      expect(sibSeen).toBe(before);
      resetErrorHalt();
      spy.mockClear();
    }

    // site 2 — user-effect error-handler throw
    {
      const [s, setS] = createSignal(0);
      createRoot(() => {
        createEffect(
          () => {
            if (s() === 1) throw new Error("compute-boom");
            return s();
          },
          {
            effect: () => {},
            error: () => {
              throw new Error("handler-boom");
            }
          }
        );
      });
      flush();
      expect(() => {
        setS(1);
        flush();
      }).toThrow("handler-boom");
      expect(spy.mock.calls.some(args => /REACTIVITY_HALTED/.test(String(args[0])))).toBe(true);
      resetErrorHalt();
      spy.mockClear();
    }

    // site 3 — effect-phase throw (T3)
    {
      const [tick, setTick] = createSignal(0);
      const [body, setBody] = createSignal("init");
      const seen: string[] = [];
      createRoot(() => {
        createEffect(tick, v => {
          if (v > 0) throw new Error("halt");
        });
        createEffect(body, v => {
          seen.push(v);
        });
      });
      flush();
      seen.length = 0;
      expect(() => {
        setTick(1);
        flush();
      }).toThrow("halt");
      setBody("after");
      flush();
      expect(seen).toEqual([]);
      resetErrorHalt();
      spy.mockClear();
    }

    // site 4 — tracked-effect notify
    {
      const [s, setS] = createSignal(0);
      createRoot(() => {
        createTrackedEffect(() => {
          if (s() === 1) throw new Error("tracked-boom");
        });
      });
      flush();
      expect(() => {
        setS(1);
        flush();
      }).toThrow("tracked-boom");
      expect(spy.mock.calls.some(args => /REACTIVITY_HALTED/.test(String(args[0])))).toBe(true);
    }
  });

  it("8 handler returning halt runs before haltReactivity and sees the effect node", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const seen: Array<{ error: unknown; node: unknown }> = [];
    setUnhandledErrorHandler((error, node) => {
      seen.push({ error, node });
      return "halt";
    });
    const [s, setS] = createSignal(0);
    createRoot(() => {
      createEffect(s, v => {
        if (v === 1) throw new Error("halt-me");
      });
    });
    flush();
    expect(() => {
      setS(1);
      flush();
    }).toThrow("halt-me");
    expect(seen).toHaveLength(1);
    expect((seen[0].error as Error).message).toBe("halt-me");
    expect(seen[0].node).toBeTruthy();
    expect(typeof (seen[0].node as { _type?: number })._type).toBe("number");
    expect(spy.mock.calls.some(args => /REACTIVITY_HALTED/.test(String(args[0])))).toBe(true);
  });

  it("9 handler returning recover leaves STATUS_ERROR, does not halt or rethrow; siblings run", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const seen: unknown[] = [];
    setUnhandledErrorHandler((error, node) => {
      seen.push(error);
      expect((node as unknown as { _statusFlags: number })._statusFlags & STATUS_ERROR).toBeTruthy();
      return "recover";
    });
    const [a, setA] = createSignal(0);
    const [b, setB] = createSignal(0);
    const seenB: number[] = [];
    createRoot(() => {
      createEffect(a, v => {
        if (v === 1) throw new Error("boom");
      });
      createEffect(b, v => {
        seenB.push(v);
      });
    });
    flush();
    seenB.length = 0;
    expect(() => {
      setA(1);
      setB(3);
      flush();
    }).not.toThrow();
    expect(seen).toHaveLength(1);
    expect(seenB).toEqual([3]);
    setB(4);
    flush();
    expect(seenB).toEqual([3, 4]);
    expect(spy.mock.calls.some(args => /REACTIVITY_HALTED/.test(String(args[0])))).toBe(false);
  });

  it("10 resetErrorHalt is importable from solid-js", () => {
    expect(typeof resetErrorHaltFromSolid).toBe("function");
    expect(resetErrorHaltFromSolid).toBe(resetErrorHalt);
  });
});
