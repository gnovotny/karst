// packages/solid-kernel/test/wiring-journal.test.ts — Karst-authored. Wiring journal fixtures.
// Ports the wiring spike's fixtures 00–07 (history keeps the originals). Cap-breach is last: a breach leaves the heap dirty by design.
import { describe, expect, it } from "vitest";
import {
  action,
  createEffect,
  createMemo,
  createRoot,
  createSignal,
  flush,
  getOwner,
  onCleanup,
  resetErrorHalt
} from "@solidjs/signals";
import { dirtyQueue } from "../signals/src/core/scheduler.js";
import {
  __setJournalIdCountersForTest,
  beginStimulus,
  beginSuccessor,
  encodeCanonicalReactiveValue,
  endStimulus,
  installJournal as installKernelJournal,
  journalStorageBytes,
  markReactiveScope,
  readJournal,
  readJournalProof,
  recountedJournalStorageBytes,
  resetJournal,
  setCertificationMode,
  TERMINAL_BREACH_SITE_LIMITS,
  UNHASHABLE,
  valueHash,
  wiringInstalled
} from "../signals/src/wiring/journal.js";
import {
  CANONICAL_BUDGET_EXCEEDED,
  hashCanonicalReactiveValueWithin
} from "../signals/src/wiring/canonical.js";
import { withStimulus } from "../signals/src/wiring/stimulus.js";
import { wiring } from "../signals/src/wiring/slot.js";
import { walk } from "../signals/src/wiring/walker.js";
import {
  bindIdentity,
  cellIdentity,
  identityAt,
  identityOf,
  nodeForAccessor,
  nodeIdCount,
  retireIdentity,
  resetNodeIds,
  siteIdentity,
  unbindIdentity
} from "../signals/src/core/instrument.js";

const TEST_JOURNAL_CONFIG = Object.freeze({
  limits: Object.freeze({
    closedTransactions: 10_000,
    retainedBytes: 8 * 1024 * 1024,
    activeTransactionBytes: 4 * 1024 * 1024,
    settlingRounds: 100
  }),
  emit: () => undefined
});

const TEST_CANONICAL_INSPECTION = Object.freeze({
  ownKeys(value: object, maximumKeys: number) {
    // This fixture exercises the host-owned boundary. Reflect scratch is outside journal A; this
    // test helper does not claim a whole-process bound. Production needs pre-admission metadata.
    const keys = Reflect.ownKeys(value);
    return keys.length <= maximumKeys ? keys : CANONICAL_BUDGET_EXCEEDED;
  },
  bigintToString(value: bigint, maximumCodeUnits: number) {
    const spelling = String(value);
    return spelling.length <= maximumCodeUnits ? spelling : CANONICAL_BUDGET_EXCEEDED;
  }
});

function installJournal(
  config: Omit<Parameters<typeof installKernelJournal>[0], "canonicalInspection">
) {
  return installKernelJournal(config && {
    ...config,
    canonicalInspection: TEST_CANONICAL_INSPECTION
  });
}

let journalSession = installJournal(TEST_JOURNAL_CONFIG);

function edgeKey(e: { consumer: string; producer: string }): string {
  return `${e.consumer}->${e.producer}`;
}

function netOf(records: readonly { edgesAdded: { consumer: string; producer: string }[]; edgesRemoved: { consumer: string; producer: string }[] }[]): Set<string> {
  const net = new Set<string>();
  for (const r of records) {
    for (const e of r.edgesAdded) net.add(edgeKey(e));
    for (const e of r.edgesRemoved) net.delete(edgeKey(e));
  }
  return net;
}

function walkKeys(roots: unknown[]): Set<string> {
  return new Set(walk(roots).edges.map(edgeKey));
}

/** ownedWrite + block-body apply: DEV forbids owned writes; `v => set(v)` is stored as _cleanup. */
function cascade() {
  const [a, setA] = createSignal(0, { ownedWrite: true });
  const [b, setB] = createSignal(0, { ownedWrite: true });
  const [c, setC] = createSignal(0, { ownedWrite: true });
  const seen: number[] = [];
  createEffect(() => a(), v => { setB(v); });
  createEffect(() => b(), v => { setC(v); });
  createEffect(() => c(), v => { seen.push(v); });
  flush();
  return { setA, seen };
}

const normalize = (r: unknown) => JSON.parse(JSON.stringify(r, (k, v) => (k === "txnId" ? 0 : v)));

describe("canonical reactive values", () => {
  it("admits an exactly budgeted bounded hash and refuses one byte below", () => {
    // Streaming charges: no container builds its string, so a component string is
    // charged once at two bytes per code unit, whatever its depth.
    const exactStringBytes = (value: string) => {
      const quoted = JSON.stringify(value);
      // 64 hash + 24 cycle table + quoted component.
      return 64 + 24 + 2 * quoted.length;
    };
    expect(exactStringBytes("a")).toBe(94);
    for (const value of ["a", "\u0000\n\\", "\ud800"]) {
      const exact = exactStringBytes(value);
      expect(hashCanonicalReactiveValueWithin(value, exact, TEST_CANONICAL_INSPECTION))
        .toBe(valueHash(value));
      expect(hashCanonicalReactiveValueWithin(value, exact - 1, TEST_CANONICAL_INSPECTION))
        .toBe(CANONICAL_BUDGET_EXCEEDED);
    }
    // Nested [["a"]]: fixed 88; each array owns a 16-byte seen entry, a 32-byte own-key vector,
    // a 24-byte ordered index-key vector and one 32-byte descriptor. The string is 6.
    const exactNestedBytes = 88 + 2 * (16 + 32 + 24 + 32) + 6;
    expect(exactNestedBytes).toBe(302);
    expect(hashCanonicalReactiveValueWithin(
      [["a"]],
      exactNestedBytes,
      TEST_CANONICAL_INSPECTION
    )).toBe(valueHash([["a"]]));
    expect(hashCanonicalReactiveValueWithin(
      [["a"]],
      exactNestedBytes - 1,
      TEST_CANONICAL_INSPECTION
    )).toBe(CANONICAL_BUDGET_EXCEEDED);
    // Map(["a", true]): fixed 88 + seen 16 + empty own-key vector 16 + entries/iterator pairs 56 +
    // the materialized entry: its chunk vector 16 + four chunk slots 32 + key string 6 + the
    // joined `s:"a":b:1` 2 * 9.
    const exactMapBytes = 88 + 16 + 16 + 56 + 16 + 32 + 6 + 18;
    const map = new Map([["a", true]]);
    expect(exactMapBytes).toBe(248);
    expect(hashCanonicalReactiveValueWithin(map, exactMapBytes, TEST_CANONICAL_INSPECTION))
      .toBe(valueHash(map));
    expect(hashCanonicalReactiveValueWithin(map, exactMapBytes - 1, TEST_CANONICAL_INSPECTION))
      .toBe(CANONICAL_BUDGET_EXCEEDED);
    for (const value of [
      null,
      undefined,
      true,
      1,
      "text",
      12345678901234567890n,
      new Date(0),
      { b: 1, a: 2 },
      [1, "two"],
      new Map<unknown, unknown>([
        [12345678901234567890n, 1],
        [new Date(0), 2],
        ["a", 3]
      ]),
      new Set(["b", "a"])
    ]) {
      expect(hashCanonicalReactiveValueWithin(value, 4096, TEST_CANONICAL_INSPECTION))
        .toBe(valueHash(value));
    }
  });

  it("bounded hashing refuses every shape refused by the public encoder", () => {
    const hidden = {};
    Object.defineProperty(hidden, "hidden", { value: 1 });
    const symbol = { visible: 1 } as Record<PropertyKey, unknown>;
    symbol[Symbol("hidden")] = 2;
    const accessor = {};
    Object.defineProperty(accessor, "value", { enumerable: true, get: () => 1 });
    const sparse = new Array(2);
    sparse[1] = 1;
    for (const value of [hidden, symbol, accessor, sparse]) {
      expect(valueHash(value)).toBe(UNHASHABLE);
      expect(hashCanonicalReactiveValueWithin(value, 4096, TEST_CANONICAL_INSPECTION))
        .toBe(UNHASHABLE);
    }
  });

  it("plain objects with different key insertion order encode and hash equal", () => {
    expect(encodeCanonicalReactiveValue({ b: 1, a: 2 })).toBe(encodeCanonicalReactiveValue({ a: 2, b: 1 }));
    expect(valueHash({ b: 1, a: 2 })).toBe(valueHash({ a: 2, b: 1 }));
  });

  it("Date is type-tagged and distinct from an empty object", () => {
    expect(valueHash(new Date(0))).not.toBe(valueHash(new Date(1)));
    expect(valueHash(new Date(0))).not.toBe(valueHash({}));
    expect(encodeCanonicalReactiveValue(new Date(0)).startsWith("d:")).toBe(true);
  });

  it("Map and Set with simple keys sort canonically and stay type-tagged", () => {
    expect(valueHash(new Map([["b", 1], ["a", 2]]))).toBe(valueHash(new Map([["a", 2], ["b", 1]])));
    expect(valueHash(new Set(["b", "a"]))).toBe(valueHash(new Set(["a", "b"])));
    expect(valueHash(new Map())).not.toBe(valueHash(new Set()));
    expect(valueHash(new Map())).not.toBe(valueHash({}));
    expect(valueHash(new Set([new Date(0), 1]))).toBe(valueHash(new Set([1, new Date(0)])));
  });

  it("refusal materializes the unhashable marker and is not a silent skip", () => {
    const getter = {};
    Object.defineProperty(getter, "x", { get: () => 1, enumerable: true });
    const cyclic: { self?: unknown } = {};
    cyclic.self = cyclic;
    class Point { constructor(readonly x: number) {} }
    expect(valueHash(getter)).toBe(UNHASHABLE);
    expect(valueHash(cyclic)).toBe(UNHASHABLE);
    expect(valueHash(new Point(1))).toBe(UNHASHABLE);
    expect(valueHash(Symbol("x"))).toBe(UNHASHABLE);
    expect(valueHash(() => 1)).toBe(UNHASHABLE);
    expect(valueHash(new Map([[{}, 1]]))).toBe(UNHASHABLE);
    expect(valueHash(/x/)).toBe(UNHASHABLE);
    expect(encodeCanonicalReactiveValue(getter)).toBe(UNHASHABLE);
  });

  it("refuses lossy built-in shapes and negative zero", () => {
    const arrayWithExtra = [1];
    Object.defineProperty(arrayWithExtra, "extra", { value: 2, enumerable: true });
    const hidden = {};
    Object.defineProperty(hidden, "x", { value: 1, enumerable: false });
    class ArraySubclass<T> extends Array<T> {}
    class DateSubclass extends Date {}
    expect(valueHash(-0)).toBe(UNHASHABLE);
    expect(valueHash(arrayWithExtra)).toBe(UNHASHABLE);
    expect(valueHash(hidden)).toBe(UNHASHABLE);
    expect(valueHash(new ArraySubclass(1))).toBe(UNHASHABLE);
    expect(valueHash(new DateSubclass(0))).toBe(UNHASHABLE);
  });
});

describe("authored identity in the journal", () => {
  it("stateRoot is authored-cell commits only", () => {
    const run = (write: (setA: (v: unknown) => unknown, setB: (v: number) => number) => void) => {
      resetJournal();
      resetNodeIds();
      let setA!: (v: unknown) => unknown;
      let setB!: (v: number) => number;
      createRoot(() => {
        const [a, set] = createSignal(0 as unknown);
        const [b, setb] = createSignal(0);
        setA = set;
        setB = setb;
        bindIdentity(a, cellIdentity("only"));
        createEffect(() => a(), () => {});
        createEffect(() => b(), () => {});
        flush();
      });
      resetJournal();
      withStimulus("root", () => { write(setA, setB); flush(); });
      return readJournal()[0].stateRoot;
    };
    const unhashable = {};
    Object.defineProperty(unhashable, "x", { get: () => 1, enumerable: true });
    const authoredUnhash = run(setA => setA(unhashable));
    const frameworkOnly = run((_a, setB) => setB(9));
    const authoredA = run(setA => setA(1));
    const authoredAIgnoreB = run((setA, setB) => { setA(1); setB(99); });
    expect(authoredUnhash).not.toBe(frameworkOnly);
    expect(authoredA).toBe(authoredAIgnoreB);
    expect(authoredA).not.toBe(frameworkOnly);
  });

  it("stateRoot is deterministic across object insertion order", () => {
    const run = (make: () => Record<string, number>) => {
      resetJournal();
      resetNodeIds();
      let setA!: (v: Record<string, number>) => Record<string, number>;
      createRoot(() => {
        const [a, set] = createSignal({} as Record<string, number>);
        setA = set;
        bindIdentity(a, cellIdentity("obj"));
        createEffect(() => a(), () => {});
        flush();
      });
      resetJournal();
      withStimulus("obj", () => { setA(make()); flush(); });
      return readJournal()[0].stateRoot;
    };
    expect(run(() => ({ b: 1, a: 2 }))).toBe(run(() => ({ a: 2, b: 1 })));
  });

  it("unbound framework nodes get structural identity under the nearest bound owner", () => {
    resetJournal();
    resetNodeIds();
    let setS!: (v: number) => number;
    let memo: (() => number) | undefined;
    createRoot(() => {
      bindIdentity(getOwner() as object, siteIdentity("app/main.tsx#App"));
      const [s, set] = createSignal(0);
      setS = set;
      memo = createMemo(() => s() + 1);
      createEffect(() => memo!(), () => {});
      flush();
    });
    resetJournal();
    withStimulus("fw", () => { setS(1); flush(); });
    const memoId = identityOf(memo);
    expect(memoId && memoId.startsWith("fw:site:app/main.tsx#App~memo#")).toBe(true);
    const rec = readJournal()[0];
    expect(rec.commits.some(c => c.cell === memoId)).toBe(true);
    expect(rec.commits.some(c => c.cell.startsWith("fw:site:app/main.tsx#App~"))).toBe(true);
  });

  it("can declare authored-only coverage without minting framework identities", () => {
    journalSession.dispose();
    journalSession = installJournal({
      ...TEST_JOURNAL_CONFIG,
      recordFrameworkIdentities: false
    });
    try {
      resetJournal();
      resetNodeIds();
      let setSource!: (value: number) => number;
      let memoLocator = 0;
      createRoot(() => {
        bindIdentity(getOwner() as object, siteIdentity("app/main.tsx#App"));
        const [source, set] = createSignal(0);
        setSource = set;
        bindIdentity(source, cellIdentity("app#source@s1"));
        const memo = createMemo(() => source() + 1);
        memoLocator = (nodeForAccessor(memo) as { _nodeId: number })._nodeId;
        createEffect(() => memo(), () => {});
        flush();
      });
      expect(identityAt(memoLocator)).toBeUndefined();

      resetJournal();
      withStimulus("authored-only", () => { setSource(1); flush(); });
      const rec = readJournal()[0];
      expect(rec.frameworkIdentitiesOmitted).toBe(true);
      expect(rec.commits.some(commit => commit.cell === "cell:app#source@s1")).toBe(true);
      expect(JSON.stringify(rec)).not.toContain("fw:");
      journalSession.dispose();
      expect(readJournal()[0]?.frameworkIdentitiesOmitted).toBe(true);
    } finally {
      journalSession.dispose();
      journalSession = installJournal(TEST_JOURNAL_CONFIG);
    }
  });

  describe("host reactive scopes", () => {
    function withEmits(run: (emitted: unknown[]) => void): void {
      const emitted: unknown[] = [];
      journalSession.dispose();
      journalSession = installJournal({ ...TEST_JOURNAL_CONFIG, emit: diagnostic => { emitted.push(diagnostic); } });
      try {
        resetJournal();
        resetNodeIds();
        run(emitted);
      } finally {
        journalSession.dispose();
        journalSession = installJournal(TEST_JOURNAL_CONFIG);
      }
    }

    it("leaves a host scope out: no transaction, no hash, no KST_REACTIVE_EVIDENCE_LIMIT_EXCEEDED; authored nodes are recorded", () => {
      withEmits((emitted) => {
        let setHost!: (value: number) => number;
        let setLarge!: (value: unknown) => unknown;
        let setAuthored!: (value: number) => number;
        let hostMemo!: () => number;
        let authoredMemo!: () => number;
        let authoredSource!: () => number;
        createRoot(() => {
          markReactiveScope(getOwner() as object, "host");
          const [host, set] = createSignal(0);
          setHost = set;
          hostMemo = createMemo(() => host() + 1);
          createEffect(() => hostMemo(), () => {});
          const [large, setL] = createSignal<unknown>(null);
          setLarge = setL;
          createEffect(() => large(), () => {});
        });
        createRoot(() => {
          const [source, set] = createSignal(0);
          authoredSource = source;
          setAuthored = set;
          authoredMemo = createMemo(() => source() + 1);
          createEffect(() => authoredMemo(), () => {});
        });
        flush();
        resetJournal();

        setAuthored(1);
        flush();
        // 3 000 000 units hash past the 4 MiB active limit if they were recorded.
        setHost(1);
        setLarge({ text: "x".repeat(3_000_000) });
        flush();
        setAuthored(2);
        flush();

        expect(emitted).toEqual([]);
        const records = readJournal();
        expect(records.map(record => record.txnId)).toEqual([records[0].txnId, records[0].txnId + 1]);
        const hostIds = [identityOf(hostMemo)];
        for (const record of records) {
          expect(record.complete).toBe(true);
          const cells = record.commits.map(commit => commit.cell);
          expect(cells).toContain(identityOf(authoredSource));
          expect(cells).toContain(identityOf(authoredMemo));
          expect(cells.every(cell => !hostIds.includes(cell))).toBe(true);
        }
        expect(identityOf(authoredSource)).toMatch(/^fw:~signal#\d+$/);
      });
    });

    it("records an authored scope marked inside a host scope, and host producers of authored consumers", () => {
      withEmits((emitted) => {
        let setHost!: (value: number) => number;
        let hostSource!: () => number;
        let setInner!: (value: number) => number;
        let innerMemo!: () => number;
        let reader!: () => number;
        createRoot(() => {
          markReactiveScope(getOwner() as object, "host");
          const [host, set] = createSignal(0);
          hostSource = host;
          setHost = set;
          createRoot(() => {
            markReactiveScope(getOwner() as object, "authored");
            const [inner, setI] = createSignal(0);
            setInner = setI;
            innerMemo = createMemo(() => inner() + 1);
            createEffect(() => innerMemo(), () => {});
          });
        });
        createRoot(() => {
          reader = createMemo(() => hostSource() * 2);
          createEffect(() => reader(), () => {});
        });
        flush();
        resetJournal();

        setInner(1);
        flush();
        setHost(1);
        flush();

        expect(emitted).toEqual([]);
        const [inner, read] = readJournal();
        expect(inner.commits.map(commit => commit.cell)).toContain(identityOf(innerMemo));
        // The host write itself is not recorded; the authored consumer's recompute and its
        // dependency on the host producer are.
        expect(read.commits.map(commit => commit.cell)).not.toContain(identityOf(hostSource));
        expect(read.commits.map(commit => commit.cell)).toContain(identityOf(reader));
        expect(read.occurrences[identityOf(reader)!]).toEqual([identityOf(hostSource)]);
      });
    });

    it("never drops a host-only transaction whose id a stimulus token names", () => {
      withEmits(() => {
        let setHost!: (value: number) => number;
        let token: ReturnType<typeof beginStimulus> | undefined;
        createRoot(() => {
          markReactiveScope(getOwner() as object, "host");
          const [host, set] = createSignal(0);
          setHost = set;
          // A host effect joins the open flush transaction with a stimulus, as the patch loader's
          // accepted-revision stimulus may.
          createEffect(() => host(), (value) => {
            if (value === 0) return;
            const joined = beginStimulus("accepted-revision");
            endStimulus(joined);
            token = joined;
          });
        });
        flush();
        resetJournal();

        setHost(1);
        flush();
        const successor = beginSuccessor(token!);
        endStimulus(successor);

        const records = readJournal();
        expect(records.map(record => record.txnId)).toEqual([token!.transaction, token!.transaction + 1]);
        expect(records[1].cause).toEqual({ kind: "async-resume", txn: token!.transaction });
      });
    });
  });

  it("gives sibling framework nodes unique identities when owner children prepend", () => {
    resetJournal();
    resetNodeIds();
    createRoot(() => {
      bindIdentity(getOwner() as object, siteIdentity("app/main.tsx#App"));
      const first = createMemo(() => 1);
      const second = createMemo(() => 2);
      expect(first()).toBe(1);
      expect(second()).toBe(2);
      expect(identityOf(first)).not.toBe(identityOf(second));
      const keys = new Set(readJournal().flatMap(record => Object.keys(record.occurrences)));
      expect(keys.has(identityOf(first)!)).toBe(true);
      expect(keys.has(identityOf(second)!)).toBe(true);
    });
  });

  it("read/write/commit identity fields never materialize the raw locator", () => {
    resetJournal();
    resetNodeIds();
    let setS!: (v: Record<string, number>) => Record<string, number>;
    let loc = 0;
    createRoot(() => {
      const [s, set] = createSignal({ z: 1, a: 2 });
      setS = set;
      loc = (nodeForAccessor(s) as { _nodeId: number })._nodeId;
      bindIdentity(s, cellIdentity("app#draft@s1"));
      bindIdentity(getOwner() as object, siteIdentity("app/main.tsx#App"));
      const m = createMemo(() => s());
      createEffect(() => m(), () => {});
      flush();
    });
    resetJournal();
    withStimulus("id", () => { setS({ a: 2, z: 1 }); flush(); });
    const rec = readJournal()[0];
    expect(rec.commits.length).toBeGreaterThan(0);
    for (const c of rec.commits) {
      expect(typeof c.cell).toBe("string");
      expect(c.cell.startsWith("cell:") || c.cell.startsWith("site:") || c.cell.startsWith("fw:")).toBe(true);
      expect(c.cell).not.toBe(String(loc));
    }
    for (const e of [...rec.edgesAdded, ...rec.edgesRemoved]) {
      expect(typeof e.consumer).toBe("string");
      expect(typeof e.producer).toBe("string");
      expect(e.consumer).not.toBe(String(loc));
      expect(e.producer).not.toBe(String(loc));
    }
    const dumped = JSON.stringify(rec.commits.map(c => c.cell));
    expect(dumped.includes(`"${loc}"`)).toBe(false);
    expect(rec.commits.some(c => c.cell === "cell:app#draft@s1")).toBe(true);
  });

  it("unhashable authored values are included in the commit and the state root", () => {
    resetJournal();
    resetNodeIds();
    let setA!: (v: unknown) => unknown;
    createRoot(() => {
      const [a, set] = createSignal(0 as unknown);
      setA = set;
      bindIdentity(a, cellIdentity("u"));
      createEffect(() => a(), () => {});
      flush();
    });
    resetJournal();
    const bad = {};
    Object.defineProperty(bad, "x", { get: () => 1, enumerable: true });
    withStimulus("u", () => { setA(bad); flush(); });
    const rec = readJournal()[0];
    const authored = rec.commits.filter(c => c.cell === "cell:u");
    expect(authored.length).toBeGreaterThan(0);
    expect(authored.every(c => c.valueHash === UNHASHABLE)).toBe(true);
    expect(rec.stateRoot).not.toBe("");
  });

  it("closed history keeps the event-time identity after rekey and unbind", () => {
    resetJournal();
    resetNodeIds();
    let signal!: () => number;
    let setSignal!: (v: number) => number;
    createRoot(() => {
      [signal, setSignal] = createSignal(0);
      bindIdentity(signal, cellIdentity("before"));
      createEffect(() => signal(), () => {});
      flush();
    });
    resetJournal();
    withStimulus("snapshot", () => { setSignal(1); flush(); });
    const before = structuredClone(readJournal()[0]);
    bindIdentity(signal, cellIdentity("after"));
    expect(readJournal()[0]).toEqual(before);
    expect(readJournal()[0].commits.some(c => c.cell === "cell:before")).toBe(true);
    unbindIdentity(signal);
    expect(readJournal()[0]).toEqual(before);
  });

  it("a transaction without an authored commit keeps its predecessor state root", () => {
    resetJournal();
    resetNodeIds();
    let setAuthored!: (v: number) => number;
    let setFramework!: (v: number) => number;
    createRoot(() => {
      const [authored, setA] = createSignal(0);
      const [framework, setF] = createSignal(0);
      setAuthored = setA;
      setFramework = setF;
      bindIdentity(authored, cellIdentity("root"));
      createEffect(() => authored(), () => {});
      createEffect(() => framework(), () => {});
      flush();
    });
    resetJournal();
    withStimulus("authored", () => { setAuthored(1); flush(); });
    withStimulus("framework", () => { setFramework(1); flush(); });
    const records = readJournal();
    expect(records).toHaveLength(2);
    expect(records[0].stateRoot).not.toBe("");
    expect(records[1].stateRoot).toBe(records[0].stateRoot);
  });
});

describe("wiring journal", () => {
  it("installJournal claims the slot for this file", () => {
    resetJournal();
    expect(wiringInstalled()).toBe(true);
    expect(nodeIdCount()).toBeGreaterThanOrEqual(0);
  });

  it("snapshots the host settling-round limit once", () => {
    journalSession.dispose();
    const limits = {
      closedTransactions: 10,
      retainedBytes: 1024 * 1024,
      activeTransactionBytes: 4096,
      settlingRounds: 7
    };
    journalSession = installJournal({ limits, emit: () => undefined });
    try {
      const token = journalSession.beginStimulus("configured-cap");
      for (let round = 0; round < 6; round++) wiring!._round();
      expect(wiring!._overCap()).toBe(false);
      limits.settlingRounds = 1;
      wiring!._round();
      expect(wiring!._overCap()).toBe(true);
      journalSession.endStimulus(token);
      expect(readJournal()[0]).toMatchObject({ rounds: 7, capValue: 7 });
    } finally {
      journalSession.dispose();
      journalSession = installJournal(TEST_JOURNAL_CONFIG);
    }
  });

  it("nested explicit stimulus scopes are one transaction", () => {
    resetJournal();
    createRoot(() => {
      const { setA } = cascade();
      resetJournal();
      withStimulus("mount", () => {
        withStimulus("patch", () => {
          setA(1);
          flush();
        });
      });
      const j = readJournal();
      expect(j.length).toBe(1);
      expect(j[0].cause).toEqual({ kind: "explicit", site: "mount" });
      expect(j[0].rounds).toBe(3);
    });
  });

  it("sequential public drains inside one explicit stimulus stay one transaction", () => {
    const [first, setFirst] = createSignal(0);
    const [second, setSecond] = createSignal(0);
    createEffect(() => first(), () => {});
    createEffect(() => second(), () => {});
    flush();
    resetJournal();
    withStimulus("accepted-revision", () => {
      setFirst(1);
      flush();
      setSecond(1);
      flush();
    });
    expect(readJournal()).toHaveLength(1);
    expect(readJournal()[0].cause).toEqual({ kind: "explicit", site: "accepted-revision" });
    expect(readJournal()[0].rounds).toBe(2);
  });

  it("split begin/end token is one explicit transaction", () => {
    resetJournal();
    createRoot(() => {
      const { setA } = cascade();
      resetJournal();
      const token = journalSession.beginStimulus("delegated-dispatch");
      try {
        setA(1);
        flush();
      } finally {
        journalSession.endStimulus(token);
      }
      const j = readJournal();
      expect(j.length).toBe(1);
      expect(j[0].cause).toEqual({ kind: "explicit", site: "delegated-dispatch" });
    });
  });

  it("host-admitted successor links to its closed parent transaction", () => {
    const [value, setValue] = createSignal(0);
    createEffect(() => value(), () => {});
    flush();
    resetJournal();
    const parent = journalSession.beginStimulus("accepted-revision");
    journalSession.endStimulus(parent);
    const successor = journalSession.beginSuccessor(parent);
    try {
      setValue(1);
      flush();
    } finally {
      journalSession.endStimulus(successor);
    }

    const records = readJournal();
    expect(records).toHaveLength(2);
    expect(records[0].cause).toEqual({ kind: "explicit", site: "accepted-revision" });
    expect(records[1].cause).toEqual({ kind: "async-resume", txn: parent.transaction });
  });

  it("nested stimulus end refuses a foreign or outer token", () => {
    resetJournal();
    const outer = beginStimulus("outer");
    const inner = beginStimulus("inner");
    expect(() => endStimulus(outer)).toThrow(/not the active scope/);
    endStimulus(inner);
    expect(() => endStimulus(inner)).toThrow(/not the active scope/);
    endStimulus(outer);
  });

  it("deep nested scopes keep journal storage constant while token authority stays LIFO", () => {
    resetJournal();
    const outer = beginStimulus("outer");
    const oneScopeBytes = journalStorageBytes().total;
    const nested: ReturnType<typeof beginStimulus>[] = [];
    for (let i = 0; i < 1000; i++) {
      nested.push(beginStimulus("nested"));
      expect(journalStorageBytes().total).toBe(oneScopeBytes);
    }
    expect(() => endStimulus(outer)).toThrow(/not the active scope/);
    expect(() => endStimulus({ site: "nested", transaction: nested.at(-1)!.transaction }))
      .toThrow(/not the active scope/);
    for (let i = nested.length - 1; i >= 0; i--) endStimulus(nested[i]!);
    endStimulus(outer);
    expect(() => endStimulus(nested[0]!)).toThrow(/not the active scope/);
  });

  it("one explicit stimulus → one txn, rounds 3", () => {
    resetJournal();
    createRoot(() => {
      const { setA } = cascade();
      resetJournal();
      withStimulus("test", () => { setA(1); flush(); });
      const j = readJournal();
      expect(j.length).toBe(1);
      expect(j[0].rounds).toBe(3);
      expect(j[0].cause.kind).toBe("explicit");
    });
  });

  it("retains ordered repeated reads for certification", () => {
    resetJournal();
    let setTrigger!: (value: number) => number;
    const triggerIdentity = cellIdentity("ordered-trigger");
    const firstIdentity = cellIdentity("ordered-first");
    const secondIdentity = cellIdentity("ordered-second");
    const consumerIdentity = siteIdentity("ordered-reader");

    createRoot(() => {
      const [trigger, set] = createSignal(0);
      const [first] = createSignal(2);
      const [second] = createSignal(3);
      setTrigger = set;
      bindIdentity(trigger, triggerIdentity);
      bindIdentity(first, firstIdentity);
      bindIdentity(second, secondIdentity);
      const repeated = createMemo(() => {
        trigger();
        return first() + second() + first();
      });
      bindIdentity(repeated, consumerIdentity);
      createEffect(() => repeated(), () => undefined);
      flush();
    });

    resetJournal();
    let reads: readonly { consumer: string; producer: string }[] | undefined;
    setCertificationMode(true);
    try {
      withStimulus("ordered-repeated-reads", () => {
        setTrigger(1);
        flush();
      });
      reads = readJournal()[0]!.reads;
    } finally {
      setCertificationMode(false);
    }

    expect(
      reads?.filter((read) => read.consumer === consumerIdentity).map((read) => read.producer),
    ).toEqual([triggerIdentity, firstIdentity, secondIdentity, firstIdentity]);
  });

  it("lazy open is unattributed", () => {
    resetJournal();
    createRoot(() => {
      const { setA } = cascade();
      resetJournal();
      setA(2);
      flush();
      expect(readJournal()[0].cause.kind).toBe("unattributed");
    });
  });

  it("net recorded edges == walker edges", () => {
    resetJournal();
    createRoot(() => {
      resetJournal();
      const [s] = createSignal(1);
      const m = createMemo(() => s() * 2);
      createEffect(() => m(), () => {});
      flush();
      const j = readJournal();
      const net = netOf(j);
      const walked = walkKeys([getOwner()]);
      expect(net.size).toBe(walked.size);
      for (const x of net) expect(walked.has(x)).toBe(true);
    });
  });

  it("two runs identical with ids normalized", () => {
    resetJournal();
    const run = () => {
      resetJournal();
      resetNodeIds();
      return createRoot(d => {
        const { setA } = cascade();
        resetJournal();
        withStimulus("d", () => { setA(1); flush(); });
        const rec = readJournal().map(normalize);
        d();
        return rec;
      });
    };
    expect(JSON.stringify(run())).toBe(JSON.stringify(run()));
  });

  it("heapEmptyAtExit on every record of a successful cascade", () => {
    resetJournal();
    createRoot(() => {
      resetJournal();
      const { setA } = cascade();
      withStimulus("h", () => { setA(1); flush(); });
      withStimulus("h2", () => { setA(2); flush(); });
      expect(readJournal().every(r => r.heapEmptyAtExit)).toBe(true);
    });
  });

  it("01-cascade: one txn, rounds === 3, stateRoot advances, edges net == walk delta", () => {
    resetJournal();
    let setA!: (v: number) => number;
    let owner: unknown;
    createRoot(() => {
      const [a, set] = createSignal(0);
      const [b, setB] = createSignal(0, { ownedWrite: true });
      const [c, setC] = createSignal(0, { ownedWrite: true });
      bindIdentity(a, cellIdentity("cascade-a"));
      bindIdentity(b, cellIdentity("cascade-b"));
      bindIdentity(c, cellIdentity("cascade-c"));
      setA = set;
      createEffect(() => a(), v => { setB(v); });
      createEffect(() => b(), v => { setC(v); });
      createEffect(() => c(), () => {});
      flush();
      owner = getOwner();
    });
    const before = walkKeys([owner]);
    resetJournal();
    withStimulus("cascade", () => { setA(1); flush(); });
    const txn = readJournal();
    expect(txn.length).toBe(1);
    expect(txn[0].rounds).toBe(3);
    expect(txn[0].stateRoot).not.toBe("");
    // One commit per round, in round order — the record's `round` field is the materialized
    // key readers use (a rename once turned it into `_round` and nothing here noticed).
    expect(txn[0].commits.map(c => c.round)).toEqual([1, 2, 3]);
    expect(new Set(txn[0].commits.map(c => c.cell)).size).toBe(3);
    const after = walkKeys([owner]);
    const added = [...after].filter(k => !before.has(k));
    const removed = [...before].filter(k => !after.has(k));
    const delta = new Set(added);
    for (const k of removed) delta.delete(k);
    const net = netOf(txn);
    expect(net.size).toBe(delta.size);
    for (const k of net) expect(delta.has(k)).toBe(true);
  });

  it("03-parked-transition: N commits empty [opened, parked]; N+1 commit + completed", async () => {
    resetJournal();
    let resolveP!: (v?: unknown) => void;
    const p = new Promise(r => { resolveP = r; });
    let act!: () => void;
    createRoot(() => {
      const [x, setX] = createSignal(0);
      createEffect(() => x(), () => {});
      flush();
      act = action(function* () {
        setX(1);
        yield p;
      });
    });
    resetJournal();
    withStimulus("park", () => { act(); flush(); });
    const parked = readJournal();
    expect(parked.length).toBeGreaterThanOrEqual(1);
    expect(parked[0].commits.length).toBe(0);
    const kindsN = parked[0].transitions.map(t => t.kind);
    expect(kindsN).toEqual(["opened", "parked"]);
    resolveP();
    await p;
    await Promise.resolve();
    await Promise.resolve();
    flush();
    const txn = readJournal();
    expect(txn.length).toBeGreaterThanOrEqual(2);
    expect(txn[1].commits.length).toBeGreaterThan(0);
    expect(txn[1].transitions.some(t => t.kind === "completed")).toBe(true);
  });

  it("04-pull-outside-flush: unattributed vs explicit, rounds 0, edges recorded", () => {
    resetJournal();
    createRoot(() => {
      const [s] = createSignal(1);
      const lazyUna = createMemo(() => s() * 2, { lazy: true });
      const lazyExp = createMemo(() => s() * 3, { lazy: true });
      resetJournal();
      lazyUna();
      const una = readJournal();
      const unaPull = una.find(r => r.edgesAdded.length > 0) ?? una[0];
      expect(unaPull).toBeTruthy();
      expect(unaPull.cause.kind).toBe("unattributed");
      expect(unaPull.rounds).toBe(0);
      expect(unaPull.edgesAdded.length).toBeGreaterThan(0);
      resetJournal();
      withStimulus("handler", () => { lazyExp(); });
      const exp = readJournal();
      const expPull = exp.find(r => r.cause.kind === "explicit") ?? exp[0];
      expect(expPull.cause.kind).toBe("explicit");
      expect(expPull.cause.kind === "explicit" && expPull.cause.site).toBe("handler");
      expect(expPull.rounds).toBe(0);
      expect(expPull.edgesAdded.length).toBeGreaterThan(0);
    });
  });

  it("05-async-resume: N lists a suspension; N+1 cause async-resume links to N", async () => {
    resetJournal();
    let resolveP!: (v: number) => void;
    const promise = new Promise<number>(r => { resolveP = r; });
    createRoot(() => {
      resetJournal();
      withStimulus("async", () => {
        const m = createMemo(() => promise);
        createEffect(() => {
          try { return m(); } catch { return "pending"; }
        }, () => {});
        flush();
      });
    });
    const afterSuspend = readJournal();
    expect(afterSuspend.length).toBeGreaterThanOrEqual(1);
    expect(afterSuspend[0].suspensions.length).toBeGreaterThan(0);
    const nId = afterSuspend[0].txnId;
    resolveP(7);
    await promise;
    await Promise.resolve();
    await Promise.resolve();
    flush();
    const txn = readJournal();
    const recNp1 = txn.find(r => r.cause && r.cause.kind === "async-resume");
    expect(recNp1).toBeTruthy();
    expect(recNp1 && recNp1.cause.kind === "async-resume" && recNp1.cause.txn).toBe(nId);
  });

  it("rejected async settlement links its error transaction to the suspension", async () => {
    resetJournal();
    let rejectP!: (error: Error) => void;
    const promise = new Promise<number>((_resolve, reject) => { rejectP = reject; });
    void promise.catch(() => undefined);
    createRoot(() => {
      withStimulus("async-reject", () => {
        const memo = createMemo(() => promise);
        createEffect(() => memo(), { effect: () => {}, error: () => {} });
        flush();
      });
    });
    const parent = readJournal()[0].txnId;

    rejectP(new Error("expected rejection"));
    await Promise.resolve();
    await Promise.resolve();
    flush();

    expect(readJournal().some((record) => (
      record.cause.kind === "async-resume" && record.cause.txn === parent
    ))).toBe(true);
  });

  it("rejected async settlement closes before the next explicit stimulus", async () => {
    resetJournal();
    let rejectP!: (error: Error) => void;
    const promise = new Promise<number>((_resolve, reject) => { rejectP = reject; });
    void promise.catch(() => undefined);
    createRoot(() => {
      withStimulus("async-reject", () => {
        const memo = createMemo(() => promise);
        createEffect(() => memo(), { effect: () => {}, error: () => {} });
        flush();
      });
    });

    rejectP(new Error("expected rejection"));
    await Promise.resolve();
    await Promise.resolve();
    withStimulus("after-rejection", () => flush());

    expect(readJournal().some((record) => (
      record.cause.kind === "explicit" && record.cause.site === "after-rejection"
    ))).toBe(true);
  });

  it("synchronous thenable rejection stays in its active host stimulus", () => {
    resetJournal();
    const rejected: PromiseLike<number> = {
      then<TResult1 = number, TResult2 = never>(
        _resolve?: ((value: number) => TResult1 | PromiseLike<TResult1>) | null,
        reject?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null
      ): PromiseLike<TResult1 | TResult2> {
        reject?.(new Error("expected rejection"));
        return rejected as PromiseLike<TResult1 | TResult2>;
      }
    };

    createRoot(() => {
      withStimulus("accepted-revision", () => {
        const memo = createMemo(() => rejected);
        createEffect(() => memo(), { effect: () => {}, error: () => {} });
        flush();
      });
    });

    const records = readJournal();
    expect(records[0].cause).toEqual({ kind: "explicit", site: "accepted-revision" });
    expect(records.some(record => record.cause.kind === "async-resume")).toBe(false);
  });

  it("synchronous thenable rejection outside a host does not open an async resume", () => {
    resetJournal();
    const rejected: PromiseLike<number> = {
      then<TResult1 = number, TResult2 = never>(
        _resolve?: ((value: number) => TResult1 | PromiseLike<TResult1>) | null,
        reject?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null
      ): PromiseLike<TResult1 | TResult2> {
        reject?.(new Error("expected rejection"));
        return rejected as PromiseLike<TResult1 | TResult2>;
      }
    };

    createRoot(() => {
      const memo = createMemo(() => rejected);
      expect(() => memo()).toThrow("expected rejection");
    });
    withStimulus("after-sync-rejection", () => flush());

    const records = readJournal();
    expect(records.some(record => record.cause.kind === "async-resume")).toBe(false);
    expect(records.some(record => (
      record.cause.kind === "explicit" && record.cause.site === "after-sync-rejection"
    ))).toBe(true);
  });

  it("06-dispose-cohort: flip show false disposes the cohort; walk has no live child", () => {
    resetJournal();
    let setShow!: (v: boolean) => boolean;
    let memoId: string | undefined;
    let childIds: string[] = [];
    let root: unknown;
    createRoot(() => {
      const [show, set] = createSignal(true);
      setShow = set;
      const subtree = () => {
        createEffect(() => 1, () => {});
        createEffect(() => 2, () => {});
        const owner = getOwner() as unknown as { _firstChild?: object & { _nextSibling?: unknown } | null };
        memoId = identityOf(owner);
        childIds = [];
        for (let c = owner._firstChild; c; c = c._nextSibling as typeof c) {
          const identity = identityOf(c);
          if (identity !== undefined) childIds.push(identity);
        }
        return "on";
      };
      const m = createMemo(() => (show() ? subtree() : null));
      createEffect(() => m(), () => {});
      flush();
      root = getOwner();
    });
    expect(childIds.length).toBeGreaterThanOrEqual(2);
    resetJournal();
    withStimulus("hide", () => { setShow(false); flush(); });
    const rec = readJournal().at(-1);
    expect(rec).toBeTruthy();
    for (const id of childIds) expect(rec!.disposed).toContain(id);
    const after = walk([root]);
    const liveIds = new Set<string>(
      after.nodes.map(identityOf).filter((id): id is NonNullable<typeof id> => id !== undefined),
    );
    const memoNode = after.nodes.find((n: unknown) => identityOf(n) === memoId) as
      | { _firstChild?: object & { _nextSibling?: unknown } | null }
      | undefined;
    const liveChildren: string[] = [];
    if (memoNode) {
      for (let c = memoNode._firstChild; c; c = c._nextSibling as typeof c) {
        const identity = identityOf(c);
        if (identity !== undefined) liveChildren.push(identity);
      }
    }
    expect(liveChildren.length).toBe(0);
    expect(childIds.every(id => !liveIds.has(id))).toBe(true);
  });

  it("executor terminal retirement records the bound cell without Solid owner disposal", () => {
    const [cell] = createSignal("draft");
    const identity = cellIdentity("Slot#draft@");
    bindIdentity(cell, identity);
    resetJournal();
    withStimulus("executor-retire", () => retireIdentity(cell));
    expect(readJournal()).toHaveLength(1);
    expect(readJournal()[0].disposed).toEqual([identity]);
  });

  it("deduplicates one authored identity retired by two live node bindings", () => {
    const [first] = createSignal("first");
    const [second] = createSignal("second");
    const identity = cellIdentity("Slot#duplicate@");
    bindIdentity(first, identity);
    bindIdentity(second, identity);
    resetJournal();
    withStimulus("executor-retire-duplicate", () => {
      retireIdentity(first);
      retireIdentity(second);
    });
    expect(readJournal()[0].disposed).toEqual([identity]);
  });

  it("migration unbind does not invent a terminal disposal", () => {
    const [cell] = createSignal("draft");
    const identity = cellIdentity("Slot#migrating@");
    bindIdentity(cell, identity);
    resetJournal();
    withStimulus("migration-unbind", () => unbindIdentity(cell));
    expect(readJournal()).toHaveLength(1);
    expect(readJournal()[0].disposed).toEqual([]);
  });

  it("folds the last discarded LIST at the exact retained boundary", () => {
    journalSession.dispose();
    journalSession = installJournal({
      limits: { closedTransactions: 1, retainedBytes: 8 * 1024 * 1024, activeTransactionBytes: 4096 },
      emit: () => undefined
    });
    try {
      const a = { _nodeId: 970_001 };
      const b = { _nodeId: 970_002 };
      const c = { _nodeId: 970_003 };
      const consumer = { _nodeId: 970_004, _deps: { _dep: a, _nextDep: null } };
      const aId = cellIdentity("fold-a");
      const bId = cellIdentity("fold-b");
      const cId = cellIdentity("fold-c");
      bindIdentity(a, aId);
      bindIdentity(b, bId);
      bindIdentity(c, cId);
      bindIdentity(consumer, siteIdentity("fold-consumer"));
      withStimulus("baseline", () => {
        const mark = wiring!._recomputeEnter(consumer);
        wiring!._edge();
        wiring!._recomputeExit(consumer, mark);
      });
      resetJournal();

      consumer._deps = { _dep: b, _nextDep: null };
      withStimulus("one", () => {
        const mark = wiring!._recomputeEnter(consumer);
        wiring!._edge();
        wiring!._recomputeExit(consumer, mark);
      });
      consumer._deps = { _dep: c, _nextDep: null };
      withStimulus("two", () => {
        const mark = wiring!._recomputeEnter(consumer);
        wiring!._edge();
        wiring!._recomputeExit(consumer, mark);
      });

      const retained = readJournal()[0];
      expect(retained.edgesRemoved.map(edge => edge.producer)).toContain(bId);
      expect(retained.edgesRemoved.map(edge => edge.producer)).not.toContain(aId);
      expect(retained.edgesAdded.map(edge => edge.producer)).toContain(cId);
    } finally {
      journalSession.dispose();
      journalSession = installJournal(TEST_JOURNAL_CONFIG);
    }
  });

  it("applies disposal at its tape position without rewriting an earlier retained delta", () => {
    const a = { _nodeId: 971_001 };
    const b = { _nodeId: 971_002 };
    const consumer = { _nodeId: 971_003, _deps: { _dep: a, _nextDep: null } };
    const aId = cellIdentity("dispose-base-a");
    bindIdentity(a, aId);
    bindIdentity(b, cellIdentity("dispose-base-b"));
    bindIdentity(consumer, siteIdentity("dispose-base-consumer"));
    withStimulus("baseline", () => {
      const mark = wiring!._recomputeEnter(consumer);
      wiring!._edge();
      wiring!._recomputeExit(consumer, mark);
    });
    resetJournal();

    consumer._deps = { _dep: b, _nextDep: null };
    withStimulus("change", () => {
      const mark = wiring!._recomputeEnter(consumer);
      wiring!._edge();
      wiring!._recomputeExit(consumer, mark);
    });
    withStimulus("dispose", () => {
      wiring!._disposeEnter(consumer, true);
      wiring!._disposeExit();
    });
    expect(readJournal()[0].edgesRemoved.map(edge => edge.producer)).toContain(aId);
  });

  it("poisons dependency evidence after partial overflow until an authoritative resync", () => {
    journalSession.dispose();
    journalSession = installJournal({
      limits: { closedTransactions: 10, retainedBytes: 1024 * 1024, activeTransactionBytes: 700 },
      emit: () => undefined
    });
    try {
      const a = { _nodeId: 972_001 };
      const b = { _nodeId: 972_002 };
      const c = { _nodeId: 972_003 };
      const d = { _nodeId: 972_004 };
      const huge = { _nodeId: 972_005 };
      const consumer = { _nodeId: 972_006, _deps: { _dep: a, _nextDep: null } };
      for (const [node, name] of [[a, "a"], [b, "b"], [c, "c"], [d, "d"]] as const) {
        bindIdentity(node, cellIdentity(`poison-${name}`));
      }
      bindIdentity(huge, cellIdentity("x".repeat(2000)));
      bindIdentity(consumer, siteIdentity("poison-consumer"));
      withStimulus("baseline", () => {
        const mark = wiring!._recomputeEnter(consumer);
        wiring!._edge();
        wiring!._recomputeExit(consumer, mark);
      });
      resetJournal();

      consumer._deps = { _dep: b, _nextDep: null };
      withStimulus("flush", () => {
        let mark = wiring!._recomputeEnter(consumer);
        wiring!._edge();
        wiring!._recomputeExit(consumer, mark);
        wiring!._read(huge, consumer);
        consumer._deps = { _dep: c, _nextDep: null };
        mark = wiring!._recomputeEnter(consumer);
        wiring!._edge();
        wiring!._recomputeExit(consumer, mark);
      });
      consumer._deps = { _dep: d, _nextDep: null };
      withStimulus("flush", () => {
        const mark = wiring!._recomputeEnter(consumer);
        wiring!._edge();
        wiring!._recomputeExit(consumer, mark);
      });

      const records = readJournal();
      expect(records[0].complete).toBe(false);
      expect(records[1]).toMatchObject({
        complete: true,
        dependencyHistoryUnavailable: { since: 1, diagnostic: "KST_REACTIVE_EVIDENCE_LIMIT_EXCEEDED" },
        edgesAdded: [],
        edgesRemoved: [],
        occurrences: {}
      });
      const proof = readJournalProof({ from: 2, through: 2 });
      expect(proof.kind).toBe("incomplete");
      if (proof.kind === "incomplete") {
        expect(proof.interruptions).toContainEqual({
          kind: "dependency-history-unavailable",
          since: 1,
          diagnostic: "KST_REACTIVE_EVIDENCE_LIMIT_EXCEEDED"
        });
      }
      resetJournal();
      withStimulus("flush", () => undefined);
      expect(readJournal()[0].dependencyHistoryUnavailable).toEqual({
        since: 1,
        diagnostic: "KST_REACTIVE_EVIDENCE_LIMIT_EXCEEDED"
      });
    } finally {
      journalSession.dispose();
      journalSession = installJournal(TEST_JOURNAL_CONFIG);
    }
  });

  it("rebases unavailable history when reset restarts transaction ids", () => {
    journalSession.dispose();
    journalSession = installJournal({
      limits: { closedTransactions: 10, retainedBytes: 1024 * 1024, activeTransactionBytes: 128 },
      emit: () => undefined
    });
    try {
      withStimulus("flush", () => undefined);
      withStimulus("x".repeat(1000), () => undefined);
      expect(readJournal()[1]).toMatchObject({
        txnId: 2,
        complete: false,
        stateRootUnavailable: { since: 2 }
      });

      resetJournal();
      withStimulus("flush", () => undefined);
      expect(readJournal()[0]).toMatchObject({
        txnId: 1,
        stateRootUnavailable: { since: 1 },
        dependencyHistoryUnavailable: { since: 1 }
      });
      withStimulus("later", () => undefined);
      const latest = readJournalProof({ from: 1, through: "latest" });
      expect(latest.kind).toBe("incomplete");
      if (latest.kind === "incomplete") {
        expect(latest.observations.map(record => record.txnId)).toEqual([1, 2]);
      }
      expect(readJournalProof({ from: 1, through: 1 }).kind).toBe("incomplete");
    } finally {
      journalSession.dispose();
      journalSession = installJournal(TEST_JOURNAL_CONFIG);
    }
  });

  it("compacts a count-bound journal to a quarter below the bound, not one record per close", () => {
    journalSession.dispose();
    journalSession = installJournal({
      limits: { closedTransactions: 8, retainedBytes: 8 * 1024 * 1024, activeTransactionBytes: 1024 * 1024 },
      emit: () => undefined
    });
    try {
      for (let i = 1; i <= 8; i++) withStimulus(`t${i}`, () => {});
      expect(readJournal().map(record => record.txnId)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
      withStimulus("t9", () => {});
      expect(readJournal().map(record => record.txnId)).toEqual([4, 5, 6, 7, 8, 9]);
      withStimulus("t10", () => {});
      withStimulus("t11", () => {});
      expect(readJournal().map(record => record.txnId)).toEqual([4, 5, 6, 7, 8, 9, 10, 11]);
      const crossed = readJournalProof({ from: 1, through: "latest" });
      expect(crossed.kind).toBe("incomplete");
      if (crossed.kind === "incomplete") {
        expect(crossed.interruptions).toContainEqual({
          kind: "retention-hole", first: 1, last: 3, reasons: ["count"], before: null, after: 4
        });
      }
      expect(readJournalProof({ from: 4, through: "latest" }).kind).toBe("complete");
    } finally {
      journalSession.dispose();
      journalSession = installJournal(TEST_JOURNAL_CONFIG);
    }
  });

  it("keeps its tracked storage bytes equal to a full recount across compactions", () => {
    journalSession.dispose();
    journalSession = installJournal({
      limits: { closedTransactions: 4, retainedBytes: 8 * 1024 * 1024, activeTransactionBytes: 1024 * 1024 },
      emit: () => undefined
    });
    try {
      const graph = createRoot(dispose => {
        const [flag, setFlag] = createSignal(true);
        const [text, setText] = createSignal("a");
        const [shape, setShape] = createSignal({ n: 0 });
        const picked = createMemo(() => (flag() ? text() : shape().n));
        createEffect(() => picked(), () => {});
        return { dispose, setFlag, setText, setShape };
      });
      flush();
      for (let i = 0; i < 40; i++) {
        // Toggling `flag` replaces the memo's dependency list; string and object commits charge
        // retained values. Every fifth close compacts the count-bound journal.
        withStimulus(`step${i}`, () => {
          if (i % 3 === 0) graph.setFlag(value => !value);
          graph.setText(`v${i}`.repeat((i % 5) + 1));
          graph.setShape({ n: i });
          flush();
        });
        expect(journalStorageBytes().total).toBe(recountedJournalStorageBytes());
      }
      resetJournal();
      expect(journalStorageBytes().total).toBe(recountedJournalStorageBytes());
      graph.dispose();
    } finally {
      journalSession.dispose();
      journalSession = installJournal(TEST_JOURNAL_CONFIG);
    }
  });

  it("compacts only closed transactions and fails proof closed across the counted hole", () => {
    journalSession.dispose();
    journalSession = installJournal({
      limits: {
        closedTransactions: 2,
        retainedBytes: 8 * 1024 * 1024,
        activeTransactionBytes: 1024 * 1024
      },
      emit: () => undefined
    });
    try {
      withStimulus("one", () => {});
      withStimulus("two", () => {});
      const active = journalSession.beginStimulus("three");
      expect(readJournal()).toHaveLength(2);
      const whileOpen = readJournalProof({ from: 1, through: "latest" });
      expect(whileOpen.kind).toBe("incomplete");
      if (whileOpen.kind === "incomplete") {
        expect(whileOpen.interruptions).toContainEqual({ kind: "open-transaction", transaction: 3 });
      }
      journalSession.endStimulus(active);
      const retained = readJournal();
      expect(retained.map(record => record.txnId)).toEqual([2, 3]);
      const crossed = readJournalProof({ from: 1, through: "latest" });
      expect(crossed.kind).toBe("incomplete");
      if (crossed.kind === "incomplete") {
        expect(crossed.interruptions).toContainEqual({
          kind: "retention-hole",
          first: 1,
          last: 1,
          reasons: ["count"],
          before: null,
          after: 2
        });
      }
      const afterHole = readJournalProof({ from: 2, through: 3 });
      expect(afterHole.kind).toBe("complete");
      expect(journalStorageBytes().total).toBeLessThanOrEqual(8 * 1024 * 1024);
    } finally {
      journalSession.dispose();
      journalSession = installJournal(TEST_JOURNAL_CONFIG);
    }
  });

  it("overflows one active transaction once, lets Solid continue, and poisons later root proof", () => {
    journalSession.dispose();
    const diagnostics: unknown[] = [];
    journalSession = installJournal({
      limits: {
        closedTransactions: 100,
        retainedBytes: 1024 * 1024,
        activeTransactionBytes: 128
      },
      emit: diagnostic => diagnostics.push(diagnostic)
    });
    try {
      let setValue!: (value: string) => string;
      const seen: string[] = [];
      createRoot(() => {
        const [value, set] = createSignal("");
        setValue = set;
        bindIdentity(value, cellIdentity("overflow-value"));
        createEffect(() => value(), next => { seen.push(next); });
        flush();
      });
      diagnostics.length = 0;
      resetJournal();
      withStimulus("overflow-test", () => {
        setValue("x".repeat(10_000));
        flush();
        setValue("still-runs");
        flush();
      });
      expect(seen.at(-1)).toBe("still-runs");
      expect(diagnostics).toHaveLength(1);
      expect(diagnostics[0]).toMatchObject({
        code: "KST_REACTIVE_EVIDENCE_LIMIT_EXCEEDED",
        params: {
          transaction: "1",
          limit: "128",
          operation: "recompute",
          reason: "active-byte-limit",
          cause: "explicit",
          site: "overflow-test",
          identity: expect.stringMatching(/^fw:~effect#/),
          availableBytes: expect.any(String),
          attemptedBytes: expect.any(String)
        }
      });
      const overflow = readJournal()[0];
      expect(overflow.complete).toBe(false);
      expect(overflow.overflow).toMatchObject({ limit: 128, diagnostic: "KST_REACTIVE_EVIDENCE_LIMIT_EXCEEDED" });
      expect(overflow.stateRoot).toBeNull();
      expect(readJournalProof({ from: 1, through: 1 }).kind).toBe("incomplete");

      withStimulus("overflow-test", () => {});
      const next = readJournal()[1];
      expect(next.complete).toBe(true);
      expect(next.stateRoot).toBeNull();
      expect(next.stateRootUnavailable).toEqual({ since: 1, diagnostic: "KST_REACTIVE_EVIDENCE_LIMIT_EXCEEDED" });
      expect(readJournalProof({ from: 2, through: 2 }).kind).toBe("incomplete");
      expect(journalStorageBytes().total).toBeLessThanOrEqual(1024 * 1024);
    } finally {
      journalSession.dispose();
      journalSession = installJournal(TEST_JOURNAL_CONFIG);
    }
  });

  it("uses the 48-byte envelope as the sole overflow marker at exact fit and one below", () => {
    journalSession.dispose();
    const site = "exact-site";
    const exact = 48 + 8 + 16 + site.length;
    journalSession = installJournal({
      limits: { closedTransactions: 10, retainedBytes: 1024 * 1024, activeTransactionBytes: exact },
      emit: () => undefined
    });
    try {
      withStimulus(site, () => undefined);
      expect(readJournal()[0]).toMatchObject({ complete: true, cause: { site } });

      journalSession.dispose();
      const diagnostics: unknown[] = [];
      journalSession = installJournal({
        limits: { closedTransactions: 10, retainedBytes: 1024 * 1024, activeTransactionBytes: exact - 1 },
        emit: diagnostic => diagnostics.push(diagnostic)
      });
      withStimulus(site, () => {
        wiring!._transition(0, {});
        wiring!._transition(0, {});
      });
      const overflow = readJournal()[0];
      expect(overflow.complete).toBe(false);
      expect(overflow.overflow).toEqual({ recordedBytes: 48, limit: exact - 1, diagnostic: "KST_REACTIVE_EVIDENCE_LIMIT_EXCEEDED" });
      expect(diagnostics).toHaveLength(1);
      expect(diagnostics[0]).toMatchObject({ params: {
        recordedBytes: "48",
        operation: "stimulus",
        reason: "active-byte-limit",
        cause: "explicit",
        site,
        availableBytes: String(exact - 1 - 48),
        attemptedBytes: String(exact - 48)
      } });
    } finally {
      journalSession.dispose();
      journalSession = installJournal(TEST_JOURNAL_CONFIG);
    }
  });

  it("bounds canonical hashing scratch before a huge authored object can allocate journal detail", () => {
    journalSession.dispose();
    const diagnostics: unknown[] = [];
    journalSession = installJournal({
      limits: { closedTransactions: 10, retainedBytes: 1024 * 1024, activeTransactionBytes: 512 },
      emit: diagnostic => diagnostics.push(diagnostic)
    });
    try {
      const commit = { _nodeId: 960_001, _pendingValue: new Array(20_000).fill(1) };
      bindIdentity(commit, cellIdentity("huge-object"));
      withStimulus("flush", () => wiring!._commit(commit));
      expect(readJournal()[0]).toMatchObject({ complete: false, commits: [] });
      expect(diagnostics).toHaveLength(1);
      expect(diagnostics[0]).toMatchObject({ params: {
        operation: "commit",
        reason: "value-hash-budget",
        identity: "cell:huge-object",
        valueKind: "array",
        scratchBytesUsed: expect.any(String)
      } });
      expect(Number((diagnostics[0] as { params: { scratchBytesUsed: string } }).params.scratchBytesUsed))
        .toBeGreaterThan(0);

      const [value, setValue] = createSignal(0);
      setValue(1);
      flush();
      expect(value()).toBe(1);
    } finally {
      journalSession.dispose();
      journalSession = installJournal(TEST_JOURNAL_CONFIG);
    }
  });

  it("reports the rejected hash charge for a large string without recording its contents", () => {
    journalSession.dispose();
    const diagnostics: unknown[] = [];
    journalSession = installJournal({
      limits: { closedTransactions: 10, retainedBytes: 1024 * 1024, activeTransactionBytes: 512 },
      emit: diagnostic => diagnostics.push(diagnostic)
    });
    try {
      const commit = { _nodeId: 960_050, _pendingValue: "x".repeat(10_000) };
      bindIdentity(commit, cellIdentity("large-draft"));
      withStimulus("input", () => wiring!._commit(commit));
      expect(diagnostics).toHaveLength(1);
      const diagnostic = diagnostics[0] as { params: Record<string, string> };
      expect(diagnostic.params).toMatchObject({
        operation: "commit",
        reason: "value-hash-budget",
        site: "input",
        identity: "cell:large-draft",
        valueKind: "string"
      });
      expect(Number(diagnostic.params.attemptedBytes)).toBeGreaterThan(
        Number(diagnostic.params.hashBudgetBytes)
      );
      expect(Number(diagnostic.params.scratchBytesUsed)).toBeGreaterThan(0);
      expect(JSON.stringify(diagnostic)).not.toContain("x".repeat(32));
      expect(readJournal()[0]).toMatchObject({ complete: false, commits: [] });
    } finally {
      journalSession.dispose();
      journalSession = installJournal(TEST_JOURNAL_CONFIG);
    }
  });

  it("preserves BigInt correspondence and preflights array extras", () => {
    journalSession.dispose();
    const diagnostics: unknown[] = [];
    journalSession = installJournal({
      limits: { closedTransactions: 10, retainedBytes: 1024 * 1024, activeTransactionBytes: 512 },
      emit: diagnostic => diagnostics.push(diagnostic)
    });
    try {
      const bigintCommit = { _nodeId: 960_101, _pendingValue: 12345678901234567890n };
      bindIdentity(bigintCommit, cellIdentity("huge-bigint"));
      withStimulus("flush", () => wiring!._commit(bigintCommit));
      expect(readJournal()[0]).toMatchObject({
        complete: true,
        commits: [expect.objectContaining({ valueHash: valueHash(bigintCommit._pendingValue) })]
      });

      const hugeBigintCommit = { _nodeId: 960_102, _pendingValue: 1n << 100_000n };
      bindIdentity(hugeBigintCommit, cellIdentity("huge-bigint"));
      withStimulus("flush", () => wiring!._commit(hugeBigintCommit));
      expect(readJournal()[1]).toMatchObject({ complete: false, commits: [] });

      const extra: unknown[] = [1];
      for (let i = 0; i < 10_000; i++) {
        Object.defineProperty(extra, `extra-${i}`, { value: i, enumerable: true });
      }
      const extraCommit = { _nodeId: 960_103, _pendingValue: extra };
      bindIdentity(extraCommit, cellIdentity("array-extras"));
      withStimulus("flush", () => wiring!._commit(extraCommit));
      expect(readJournal()[2]).toMatchObject({
        complete: false,
        commits: []
      });
      expect(diagnostics).toHaveLength(2);
    } finally {
      journalSession.dispose();
      journalSession = installJournal(TEST_JOURNAL_CONFIG);
    }
  });

  it("covers tape-block allocation slack while open and restores the closed R bound", () => {
    journalSession.dispose();
    const retainedBytes = 320_000;
    const activeTransactionBytes = 400_000;
    journalSession = installJournal({
      limits: { closedTransactions: 100, retainedBytes, activeTransactionBytes },
      emit: () => undefined
    });
    try {
      const producer = { _nodeId: 961_001 };
      const consumer = { _nodeId: 961_002 };
      bindIdentity(producer, cellIdentity("block-producer"));
      bindIdentity(consumer, siteIdentity("block-consumer"));
      const token = journalSession.beginStimulus("flush");
      for (let i = 0; i < 21_844; i++) wiring!._read(producer, consumer);
      const beforeExactRecompute = journalStorageBytes().tape;
      const mark = wiring!._recomputeEnter(consumer);
      wiring!._recomputeExit(consumer, mark);
      expect(journalStorageBytes().tape).toBe(beforeExactRecompute);
      for (let i = 0; i < 6; i++) wiring!._read(producer, consumer);
      expect(journalStorageBytes().total).toBeLessThanOrEqual(
        retainedBytes + activeTransactionBytes + (1 << 16) * 4
      );
      expect(readJournalProof({ from: 1, through: 1 }).kind).toBe("incomplete");
      journalSession.endStimulus(token);
      expect(journalStorageBytes().total).toBeLessThanOrEqual(retainedBytes);
    } finally {
      journalSession.dispose();
      journalSession = installJournal(TEST_JOURNAL_CONFIG);
    }
  });

  it("charges the value-block reference and header at its exact growth boundary", () => {
    journalSession.dispose();
    const retainedBytes = 320_000;
    const activeTransactionBytes = 3_000_000;
    journalSession = installJournal({
      limits: { closedTransactions: 10, retainedBytes, activeTransactionBytes },
      emit: () => undefined
    });
    try {
      const commit = { _nodeId: 961_101, _pendingValue: 1 };
      bindIdentity(commit, cellIdentity("value-block"));
      const token = journalSession.beginStimulus("flush");
      for (let i = 0; i < 65_536; i++) wiring!._commit(commit);
      const before = journalStorageBytes().values;
      wiring!._commit(commit);
      expect(journalStorageBytes().values - before).toBe(8 + 16 + 8);
      expect(journalStorageBytes().total).toBeLessThanOrEqual(
        retainedBytes + activeTransactionBytes + (1 << 16) * 4
      );
      journalSession.endStimulus(token);
      expect(journalStorageBytes().total).toBeLessThanOrEqual(retainedBytes);
    } finally {
      journalSession.dispose();
      journalSession = installJournal(TEST_JOURNAL_CONFIG);
    }
  });

  it("keeps the closed bound across the 256-row envelope growth boundary", () => {
    journalSession.dispose();
    const retainedBytes = 320_000;
    journalSession = installJournal({
      limits: { closedTransactions: 1000, retainedBytes, activeTransactionBytes: 48 },
      emit: () => undefined
    });
    try {
      for (let i = 0; i < 257; i++) {
        withStimulus("flush", () => undefined);
        expect(journalStorageBytes().total).toBeLessThanOrEqual(retainedBytes);
      }
    } finally {
      journalSession.dispose();
      journalSession = installJournal(TEST_JOURNAL_CONFIG);
    }
  });

  it("restores initial resident capacities before reinstalling at the exact empty bound", () => {
    journalSession.dispose();
    journalSession = installJournal(TEST_JOURNAL_CONFIG);
    const emptyBytes = journalStorageBytes().total;
    const emptyDependencyBytes = journalStorageBytes().dependencyState;
    const producer = { _nodeId: 963_000 };
    bindIdentity(producer, cellIdentity("reinstall-grow-producer"));
    withStimulus("grow-lists", () => {
      for (let i = 0; i <= 4096; i++) {
        const consumer = { _nodeId: 964_000 + i, _deps: { _dep: producer, _nextDep: null } };
        bindIdentity(consumer, siteIdentity(`reinstall-grow-${i}`));
        const mark = wiring!._recomputeEnter(consumer);
        wiring!._edge();
        wiring!._recomputeExit(consumer, mark);
      }
    });
    expect(journalStorageBytes().dependencyState).toBeGreaterThan(emptyDependencyBytes);
    for (let i = 0; i < 257; i++) withStimulus("flush", () => undefined);
    expect(journalStorageBytes().envelopes).toBeGreaterThan(12 * 256 * 4);
    journalSession.dispose();

    journalSession = installJournal({
      limits: { closedTransactions: 1, retainedBytes: emptyBytes, activeTransactionBytes: 48 },
      emit: () => undefined
    });
    expect(journalStorageBytes().total).toBe(emptyBytes);
    withStimulus("flush", () => undefined);
    expect(journalStorageBytes().total).toBeLessThanOrEqual(emptyBytes);
  });

  it("rebuilds all retained tables under the byte limit and merges one prefix hole", () => {
    journalSession.dispose();
    const retainedBytes = 312_000;
    journalSession = installJournal({
      limits: {
        closedTransactions: 1000,
        retainedBytes,
        activeTransactionBytes: 4096
      },
      emit: () => undefined
    });
    try {
      for (let i = 0; i < 240; i++) {
        withStimulus(`byte-site-${i}-${"x".repeat(96)}`, () => {});
        expect(journalStorageBytes().total).toBeLessThanOrEqual(retainedBytes);
      }
      const proof = readJournalProof({ from: 1, through: "latest" });
      expect(proof.kind).toBe("incomplete");
      if (proof.kind === "incomplete") {
        const holes = proof.interruptions.filter(row => row.kind === "retention-hole");
        expect(holes).toHaveLength(1);
        expect(holes[0].reasons).toContain("bytes");
        expect(holes[0].first).toBe(1);
        expect(holes[0].after).toBe(holes[0].last + 1);
      }
    } finally {
      journalSession.dispose();
      journalSession = installJournal(TEST_JOURNAL_CONFIG);
    }
  });

  it("contains a throwing overflow diagnostic sink", () => {
    journalSession.dispose();
    journalSession = installJournal({
      limits: {
        closedTransactions: 100,
        retainedBytes: 1024 * 1024,
        activeTransactionBytes: 128
      },
      emit: () => { throw new Error("sink failed"); }
    });
    try {
      expect(() => withStimulus("x".repeat(10_000), () => {})).not.toThrow();
      expect(readJournal()[0].complete).toBe(false);
      expect(journalStorageBytes().sites).toBeLessThan(10_000);
    } finally {
      journalSession.dispose();
      journalSession = installJournal(TEST_JOURNAL_CONFIG);
    }
  });

  it("marks a dependency LIST larger than one tape block incomplete without mutating Solid", () => {
    journalSession.dispose();
    const diagnostics: unknown[] = [];
    journalSession = installJournal({
      limits: {
        closedTransactions: 100,
        retainedBytes: 2 * 1024 * 1024,
        activeTransactionBytes: 1024 * 1024
      },
      emit: diagnostic => diagnostics.push(diagnostic)
    });
    try {
      const dependency = { _nodeId: 910_002 };
      bindIdentity(dependency, cellIdentity("wide-dependency"));
      let deps: { _dep: typeof dependency; _nextDep: unknown } | null = null;
      for (let i = 0; i < 65_534; i++) deps = { _dep: dependency, _nextDep: deps };
      const consumer = { _nodeId: 910_001, _deps: deps };
      bindIdentity(consumer, siteIdentity("wide-consumer"));
      expect(() => {
        const mark = wiring!._recomputeEnter(consumer);
        wiring!._edge();
        wiring!._recomputeExit(consumer, mark);
      }).not.toThrow();
      expect(readJournal()[0].complete).toBe(false);
      expect(diagnostics).toHaveLength(1);

      const [value, setValue] = createSignal(0);
      setValue(1);
      flush();
      expect(value()).toBe(1);
    } finally {
      journalSession.dispose();
      journalSession = installJournal(TEST_JOURNAL_CONFIG);
    }
  });

  it("keeps terminal breach attribution truthful after detail and terminal-envelope overflow", () => {
    journalSession.dispose();
    const diagnostics: unknown[] = [];
    journalSession = installJournal({
      limits: { closedTransactions: 10, retainedBytes: 1024 * 1024, activeTransactionBytes: 128 },
      emit: diagnostic => diagnostics.push(diagnostic)
    });
    try {
      const overflowProducer = { _nodeId: 962_001 };
      const overflowConsumer = { _nodeId: 962_002 };
      bindIdentity(overflowProducer, cellIdentity("x".repeat(20_000)));
      bindIdentity(overflowConsumer, siteIdentity("overflow-consumer"));
      wiring!._read(overflowProducer, overflowConsumer);

      const short = { _nodeId: 962_003, _nextHeap: undefined };
      const oversized = { _nodeId: 962_004, _nextHeap: undefined };
      bindIdentity(short, siteIdentity("short"));
      bindIdentity(
        oversized,
        siteIdentity("x".repeat(TERMINAL_BREACH_SITE_LIMITS.utf8Bytes)),
      );
      const identityBytes = journalStorageBytes().identities;
      const heap = { _heap: [short, oversized, short], _max: 2 };
      expect(() => wiring!._breach(heap, false)).not.toThrow();
      expect(readJournal()[0]).toMatchObject({
        complete: false,
        halt: {
          diagnostic: "KST_SETTLING_ROUND_LIMIT_EXCEEDED",
          sites: [siteIdentity("short")],
          sitesComplete: false
        }
      });
      expect(diagnostics).toHaveLength(2);
      expect(diagnostics).toEqual([
        expect.objectContaining({ code: "KST_REACTIVE_EVIDENCE_LIMIT_EXCEEDED" }),
        expect.objectContaining({
          code: "KST_SETTLING_ROUND_LIMIT_EXCEEDED",
          params: expect.objectContaining({
            sites: [siteIdentity("short")],
            sitesComplete: false
          })
        })
      ]);
      expect(journalStorageBytes().identities).toBe(identityBytes);

      resetJournal();
      diagnostics.length = 0;
      const countBounded = Array.from(
        { length: TERMINAL_BREACH_SITE_LIMITS.count + 1 },
        (_, index) => {
          const node = { _nodeId: 963_000 + index, _nextHeap: undefined };
          bindIdentity(node, siteIdentity(`count-${String(index).padStart(3, "0")}`));
          return node;
        },
      );
      wiring!._breach({ _heap: countBounded, _max: countBounded.length - 1 }, false);
      const countRecord = readJournal()[0];
      expect(countRecord.halt?.sites).toHaveLength(TERMINAL_BREACH_SITE_LIMITS.count);
      expect(countRecord.halt?.sitesComplete).toBe(false);
      expect(countRecord.halt?.sites).toEqual([...(countRecord.halt?.sites ?? [])].sort());
      expect(new Set(countRecord.halt?.sites).size).toBe(TERMINAL_BREACH_SITE_LIMITS.count);
      expect(diagnostics).toEqual([
        expect.objectContaining({
          code: "KST_SETTLING_ROUND_LIMIT_EXCEEDED",
          params: expect.objectContaining({ sitesComplete: false })
        })
      ]);

      const [value, setValue] = createSignal(0);
      setValue(2);
      flush();
      expect(value()).toBe(2);
    } finally {
      journalSession.dispose();
      journalSession = installJournal(TEST_JOURNAL_CONFIG);
    }
  });

  it("preflights an oversized identity before retaining it", () => {
    journalSession.dispose();
    const diagnostics: unknown[] = [];
    journalSession = installJournal({
      limits: {
        closedTransactions: 100,
        retainedBytes: 1024 * 1024,
        activeTransactionBytes: 128
      },
      emit: diagnostic => diagnostics.push(diagnostic)
    });
    try {
      const [value, setValue] = createSignal("");
      bindIdentity(value, cellIdentity("i".repeat(10_000)));
      withStimulus("i", () => {
        setValue("solid-continued");
        flush();
      });
      expect(value()).toBe("solid-continued");
      expect(readJournal()[0].complete).toBe(false);
      expect(diagnostics).toHaveLength(1);
      const diagnostic = diagnostics[0] as { params: { identity: string; identityTruncated: boolean } };
      expect(diagnostic.params.identity).toHaveLength(512);
      expect(diagnostic.params.identityTruncated).toBe(true);
      expect(journalStorageBytes().identities).toBeLessThan(10_000);
    } finally {
      journalSession.dispose();
      journalSession = installJournal(TEST_JOURNAL_CONFIG);
    }
  });

  it("drops all detail when folded dependency baseline alone exceeds retained bytes", () => {
    journalSession.dispose();
    const retainedBytes = 309_000;
    journalSession = installJournal({
      limits: {
        closedTransactions: 1,
        retainedBytes,
        activeTransactionBytes: 512
      },
      emit: () => undefined
    });
    try {
      let droppedAll = false;
      for (let i = 0; i < 300 && !droppedAll; i++) {
        const dependency = { _nodeId: 920_000 + i * 2 };
        const consumer = { _nodeId: 920_001 + i * 2, _deps: { _dep: dependency, _nextDep: null } };
        bindIdentity(dependency, cellIdentity(`baseline-dependency-${i}`));
        bindIdentity(consumer, siteIdentity(`baseline-consumer-${i}`));
        withStimulus("baseline", () => {
          const mark = wiring!._recomputeEnter(consumer);
          wiring!._edge();
          wiring!._recomputeExit(consumer, mark);
        });
        expect(journalStorageBytes().total).toBeLessThanOrEqual(retainedBytes);
        droppedAll = readJournal().length === 0;
      }
      expect(droppedAll).toBe(true);
      const proof = readJournalProof({ from: 1, through: "latest" });
      expect(proof.kind).toBe("incomplete");
      if (proof.kind === "incomplete") {
        expect(proof.interruptions).toContainEqual(expect.objectContaining({
          kind: "retention-hole",
          first: 1,
          after: null
        }));
      }
      withStimulus("fitting-successor", () => {});
      const successor = readJournal();
      expect(successor).toHaveLength(1);
      const successorProof = readJournalProof({ from: 1, through: "latest" });
      expect(successorProof.kind).toBe("incomplete");
      if (successorProof.kind === "incomplete") {
        const hole = successorProof.interruptions.find(row => row.kind === "retention-hole");
        expect(hole).toEqual(expect.objectContaining({ after: successor[0]!.txnId }));
      }
    } finally {
      journalSession.dispose();
      journalSession = installJournal(TEST_JOURNAL_CONFIG);
    }
  });

  it("replays disposal state across two compactions before a same-identity successor", () => {
    journalSession.dispose();
    journalSession = installJournal({
      limits: {
        closedTransactions: 1,
        retainedBytes: 8 * 1024 * 1024,
        activeTransactionBytes: 4096
      },
      emit: () => undefined
    });
    try {
      const producer = { _nodeId: 930_001 };
      const firstConsumer = {
        _nodeId: 930_002,
        _deps: { _dep: producer, _nextDep: null }
      };
      const consumerIdentity = siteIdentity("reused-consumer");
      const producerIdentity = cellIdentity("reused-producer");
      bindIdentity(producer, producerIdentity);
      bindIdentity(firstConsumer, consumerIdentity);

      withStimulus("establish", () => {
        const mark = wiring!._recomputeEnter(firstConsumer);
        wiring!._edge();
        wiring!._recomputeExit(firstConsumer, mark);
      });
      withStimulus("dispose", () => {
        wiring!._disposeEnter(firstConsumer, true);
        wiring!._disposeExit();
      });

      const successor = { _nodeId: 930_003, _deps: null };
      bindIdentity(successor, consumerIdentity);
      withStimulus("successor", () => {
        const mark = wiring!._recomputeEnter(successor);
        wiring!._recomputeExit(successor, mark);
      });

      const records = readJournal();
      expect(records).toHaveLength(1);
      expect(records[0]!.occurrences[consumerIdentity]).toEqual([]);
      expect(records[0]!.edgesAdded.some(edge => edge.producer === producerIdentity)).toBe(false);
      expect(records[0]!.edgesRemoved.some(edge => edge.producer === producerIdentity)).toBe(false);
      const proof = readJournalProof({ from: 1, through: "latest" });
      expect(proof.kind).toBe("incomplete");
      if (proof.kind === "incomplete") {
        expect(proof.interruptions).toContainEqual(expect.objectContaining({
          kind: "retention-hole",
          first: 1,
          last: 2,
          after: 3
        }));
      }
    } finally {
      journalSession.dispose();
      journalSession = installJournal(TEST_JOURNAL_CONFIG);
    }
  });

  it("consumes suspension ancestry once, including synchronous settlement and repeated resume", () => {
    resetJournal();
    const node = { _nodeId: 940_001, _statusFlags: 1, _deps: null };
    const identity = siteIdentity("resumed-once");
    bindIdentity(node, identity);
    withStimulus("suspend", () => {
      const mark = wiring!._recomputeEnter(node);
      wiring!._edge();
      wiring!._recomputeExit(node, mark);
    });
    const withSuspension = journalStorageBytes().dependencyState;

    withStimulus("synchronous-settlement", () => wiring!._asyncResume(node));
    expect(journalStorageBytes().dependencyState).toBeLessThan(withSuspension);
    expect(readJournal().some(record => record.cause.kind === "async-resume")).toBe(false);

    wiring!._asyncResume(node);
    wiring!._drainClose({ _heap: [], _max: -1 }, false);
    const records = readJournal();
    expect(records.at(-1)!.cause).toEqual({ kind: "async-resume", txn: 2 });
    expect(records.at(-1)!.cause).not.toEqual({ kind: "async-resume", txn: 1 });
  });

  it("does not fabricate async ancestry after full-drop removes a suspension", () => {
    journalSession.dispose();
    journalSession = installJournal(TEST_JOURNAL_CONFIG);
    const emptyBytes = journalStorageBytes().total;
    journalSession.dispose();
    journalSession = installJournal({
      limits: { closedTransactions: 1, retainedBytes: emptyBytes + 64, activeTransactionBytes: 4096 },
      emit: () => undefined
    });
    try {
      const node = { _nodeId: 940_101, _statusFlags: 1, _deps: null };
      bindIdentity(node, siteIdentity("full-drop-resume"));
      withStimulus("suspend", () => {
        const mark = wiring!._recomputeEnter(node);
        wiring!._edge();
        wiring!._recomputeExit(node, mark);
      });
      expect(readJournal()).toEqual([]);
      withStimulus("flush", () => undefined);
      const unrelated = readJournal()[0]!.txnId;

      wiring!._asyncResume(node);
      wiring!._drainClose({ _heap: [], _max: -1 }, false);
      const resumed = readJournal().at(-1)!;
      expect(resumed.cause).toEqual({ kind: "async-resume-unavailable" });
      expect(resumed.cause).not.toEqual({ kind: "async-resume", txn: unrelated });
      const proof = readJournalProof({ from: resumed.txnId, through: resumed.txnId });
      expect(proof.kind).toBe("incomplete");
      if (proof.kind === "incomplete") {
        expect(proof.interruptions).toContainEqual({
          kind: "async-cause-unavailable",
          transaction: resumed.txnId
        });
      }
    } finally {
      journalSession.dispose();
      journalSession = installJournal(TEST_JOURNAL_CONFIG);
    }
  });

  it("fails proof closed before transaction or transition ids can wrap Int32", () => {
    resetJournal();
    __setJournalIdCountersForTest(0x7fffffff, 0x7fffffff);
    withStimulus("flush", () => undefined);
    expect(readJournal()[0]!.txnId).toBe(0x7fffffff);
    withStimulus("flush", () => undefined);
    const transactionProof = readJournalProof({ from: 0x7fffffff, through: "latest" });
    expect(transactionProof.kind).toBe("incomplete");
    if (transactionProof.kind === "incomplete") {
      expect(transactionProof.interruptions).toContainEqual({
        kind: "transaction-identifier-space-unavailable",
        since: 0x80000000
      });
    }

    resetJournal();
    __setJournalIdCountersForTest(1, 0x7fffffff);
    withStimulus("transitions", () => {
      wiring!._transition(0, {});
      wiring!._transition(0, {});
    });
    expect(readJournal()[0]).toMatchObject({
      complete: false,
      objectIdentifierSpaceUnavailable: { since: 1 }
    });
    const objectProof = readJournalProof({ from: 1, through: 1 });
    expect(objectProof.kind).toBe("incomplete");
    if (objectProof.kind === "incomplete") {
      expect(objectProof.interruptions).toContainEqual({
        kind: "object-identifier-space-unavailable",
        since: 1
      });
    }
  });

  it("poisons roots and dependency evidence when object ids omit later events", () => {
    resetJournal();
    __setJournalIdCountersForTest(1, 0x7fffffff);
    const cell = { _nodeId: 975_001, _pendingValue: 1 };
    const firstTransition = {};
    bindIdentity(cell, cellIdentity("object-id-cell"));
    withStimulus("exhaust-object-ids", () => {
      wiring!._commit(cell);
      wiring!._transition(0, firstTransition);
      cell._pendingValue = 2;
      wiring!._transition(0, {});
      wiring!._commit(cell);
    });
    withStimulus("later", () => undefined);

    const records = readJournal();
    expect(records[0]).toMatchObject({
      complete: false,
      commits: [expect.objectContaining({ valueHash: valueHash(1) })],
      stateRoot: null,
      stateRootUnavailable: { since: 1, reason: "object-identifier-space-unavailable" },
      dependencyHistoryUnavailable: {
        since: 1,
        reason: "object-identifier-space-unavailable"
      }
    });
    expect(records[0].overflow).toBeUndefined();
    expect(records[0].stateRootUnavailable).not.toHaveProperty("diagnostic");
    expect(records[0].dependencyHistoryUnavailable).not.toHaveProperty("diagnostic");
    expect(records[1]).toMatchObject({
      complete: true,
      stateRoot: null,
      stateRootUnavailable: { since: 1, reason: "object-identifier-space-unavailable" },
      dependencyHistoryUnavailable: {
        since: 1,
        reason: "object-identifier-space-unavailable"
      }
    });
    const proof = readJournalProof({ from: 1, through: "latest" });
    expect(proof.kind).toBe("incomplete");
    if (proof.kind === "incomplete") {
      expect(proof.interruptions).toContainEqual({
        kind: "state-root-unavailable",
        since: 1,
        reason: "object-identifier-space-unavailable"
      });
      expect(proof.interruptions).toContainEqual({
        kind: "dependency-history-unavailable",
        since: 1,
        reason: "object-identifier-space-unavailable"
      });
      expect(proof.observations.map(record => record.txnId)).toEqual([1, 2]);
    }
  });

  it("clears suspension ancestry on overflowed disposal before same-identity rebind", () => {
    journalSession.dispose();
    journalSession = installJournal({
      limits: {
        closedTransactions: 100,
        retainedBytes: 1024 * 1024,
        activeTransactionBytes: 512
      },
      emit: () => undefined
    });
    try {
      const node = { _nodeId: 950_001, _statusFlags: 1, _deps: null };
      const identity = siteIdentity("disposed-resume");
      bindIdentity(node, identity);
      withStimulus("suspend", () => {
        const mark = wiring!._recomputeEnter(node);
        wiring!._edge();
        wiring!._recomputeExit(node, mark);
      });
      const withSuspension = journalStorageBytes().dependencyState;
      const hugeProducer = { _nodeId: 950_002 };
      bindIdentity(hugeProducer, cellIdentity("x".repeat(1000)));
      withStimulus("dispose-overflow", () => {
        wiring!._read(hugeProducer, node);
        wiring!._disposeEnter(node, true);
        wiring!._disposeExit();
      });
      expect(journalStorageBytes().dependencyState).toBeLessThan(withSuspension);

      const successor = { _nodeId: 950_003, _deps: null };
      bindIdentity(successor, identity);
      wiring!._asyncResume(successor);
      wiring!._drainClose({ _heap: [], _max: -1 }, false);
      const resumed = readJournal().at(-1)!;
      expect(resumed.cause).toEqual({ kind: "async-resume", txn: 2 });
      expect(resumed.cause).not.toEqual({ kind: "async-resume", txn: 1 });
    } finally {
      journalSession.dispose();
      journalSession = installJournal(TEST_JOURNAL_CONFIG);
    }
  });

  it("releases completed transition keys from retained accounting", () => {
    const transition = {};
    withStimulus("transition-open", () => wiring!._transition(0, transition));
    const whileOpen = journalStorageBytes().dependencyState;
    withStimulus("transition-complete", () => wiring!._transition(2, transition));
    expect(journalStorageBytes().dependencyState).toBe(whileOpen - 2 * 16);
  });

  it("07-errored-memo: staleConservative, previous edges retained, recovery works", () => {
    resetJournal();
    let setX!: (v: number) => number;
    let memo!: () => number;
    let owner: unknown;
    let boom = false;
    createRoot(() => {
      const [x, set] = createSignal(1);
      setX = set;
      owner = getOwner();
      memo = createMemo(() => {
        if (boom) throw new Error("boom");
        return x();
      });
      createEffect(() => {
        try { return memo(); } catch (e) { return "ERR:" + (e as Error).message; }
      }, () => {});
      flush();
    });
    resetJournal();
    boom = true;
    withStimulus("err", () => { setX(2); flush(); });
    const rec = readJournal().at(-1);
    expect(rec && rec.staleConservative.length > 0).toBe(true);
    const memoId = rec!.staleConservative[0];
    const retained = walk([owner]).edges.filter(e => e.consumer === memoId);
    expect(retained.length).toBeGreaterThan(0);
    boom = false;
    withStimulus("ok", () => { setX(3); flush(); });
    expect(memo()).toBe(3);
  });

  // LAST: a permanent halt intentionally leaves this file's module-local scheduler dirty.
  it("02-cap-breach: the scheduler microtask consumes only the terminal halt after emission", async () => {
    journalSession.dispose();
    const terminalDiagnostics: unknown[] = [];
    journalSession = installJournal({
      ...TEST_JOURNAL_CONFIG,
      emit: diagnostic => terminalDiagnostics.push(diagnostic)
    });
    resetJournal();
    resetNodeIds();
    let setA!: (v: number) => number;
    let setSibling!: (v: number) => number;
    let seen!: number[];
    const siblingSeen: number[] = [];
    let cleanupRuns = 0;
    let finalEffectId: string | undefined;
    const values: Array<() => number> = [];
    createRoot(() => {
      const setters: Array<(value: number) => number> = [];
      for (let i = 0; i <= 100; i++) {
        const [value, setValue] = createSignal(0, { ownedWrite: i !== 0 });
        values.push(value);
        setters.push(setValue);
      }
      const [sibling, setOther] = createSignal(0);
      setA = setters[0]!;
      setSibling = setOther;
      seen = [];
      for (let i = 0; i < 100; i++) {
        createEffect(() => values[i]!(), v => { setters[i + 1]!(v); });
      }
      createEffect(() => values[100]!(), v => { seen.push(v); });
      createEffect(() => sibling(), v => { siblingSeen.push(v); });
      onCleanup(() => { cleanupRuns++; });
      flush();
      const owner = getOwner();
      const graph = walk([owner]);
      const finalIdentity = identityOf(values[100]);
      const consumers = graph.edges.filter(e => e.producer === finalIdentity).map(e => e.consumer);
      finalEffectId = consumers[consumers.length - 1];
    });
    siblingSeen.length = 0;
    resetJournal();
    setA(5);
    await new Promise(resolve => setTimeout(resolve, 0));
    const r = readJournal()[0];
    expect(r.capVerdict).toBe("breached");
    expect(r.capValue).toBe(100);
    expect(r.rounds).toBe(100);
    expect(r.halt?.sites.length).toBeGreaterThan(0);
    expect(r.halt?.sitesComplete).toBe(true);
    expect(seen.includes(5)).toBe(false);
    // The hundredth round committed the penultimate link and scheduled the final value, but the
    // cap stops before that pending value commits. Both states remain exactly as observed then.
    expect(values[99]!()).toBe(5);
    expect(values[100]!()).toBe(0);
    expect(typeof finalEffectId).toBe("string");
    expect(r.halt?.sites).toContain(finalEffectId);
    expect(r.halt?.sites).toEqual([...(r.halt?.sites ?? [])].sort());
    expect(terminalDiagnostics).toEqual([
      expect.objectContaining({
        code: "KST_SETTLING_ROUND_LIMIT_EXCEEDED",
        fault: "user",
        repairId: "break-write-cycle",
        params: expect.objectContaining({
          transaction: "1",
          rounds: 100,
          limit: 100,
          sites: r.halt?.sites,
          sitesComplete: true
        })
      })
    ]);
    expect(dirtyQueue._max).toBeGreaterThanOrEqual(dirtyQueue._min);
    expect(cleanupRuns).toBe(0);

    resetErrorHalt();
    setSibling(9);
    flush();
    expect(siblingSeen).toEqual([]);
    expect(cleanupRuns).toBe(0);
  });
});
