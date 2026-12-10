import { describe, expect, it, beforeEach, afterEach } from "vitest";
import { createRoot, createSignal, createMemo, createEffect, flush, getOwner, latest } from "../signals/src/index.js";
import {
  nextNodeId,
  nodeIdCount,
  resetNodeIds,
  isLatestReadActive,
  nodeForAccessor,
  bindIdentity,
  unbindIdentity,
  identityOf,
  identityAt,
  cellIdentity,
  siteIdentity
} from "../signals/src/core/instrument.js";
import {
  beginStimulus,
  endStimulus,
  installJournal as installKernelJournal,
  journalStorageBytes,
  readJournal,
  resetJournal,
  wiringInstalled
} from "../signals/src/wiring/journal.js";
import { CANONICAL_BUDGET_EXCEEDED } from "../signals/src/wiring/canonical.js";
import { releaseWiring, wiring } from "../signals/src/wiring/slot.js";
import * as signalsBarrel from "../signals/src/index.js";
import * as solidBarrel from "../solid/src/index.js";
import {
  beginDelegatedEvent,
  setDelegatedEventEnter
} from "../web/delegated-event-slot.js";

const TEST_JOURNAL_CONFIG = Object.freeze({
  limits: Object.freeze({
    closedTransactions: 10_000,
    retainedBytes: 8 * 1024 * 1024,
    activeTransactionBytes: 4 * 1024 * 1024
  }),
  emit: () => undefined
});
const TEST_CANONICAL_INSPECTION = Object.freeze({
  ownKeys(value: object, maximumKeys: number) {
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
describe("node ids", () => {
  beforeEach(() => resetNodeIds());
  it("allocates monotonically from 1", () => { expect(nextNodeId()).toBe(1); expect(nextNodeId()).toBe(2); expect(nodeIdCount()).toBe(2); });
  it("a computation node carries a numeric private _nodeId (reached via getOwner inside its body)", () => createRoot(() => {
    let node: any; const m = createMemo(() => { node = getOwner(); return 1; }); m();
    expect(typeof node._nodeId).toBe("number"); expect(node._nodeId).toBeGreaterThan(0);
  }));
  it("a signal, a memo and an effect each take exactly one id", () => createRoot(() => { const [s] = createSignal(0); createMemo(() => s()); createEffect(() => s(), () => {}); flush(); expect(nodeIdCount()).toBe(3); }));
  it("ids are not inheritId — upstream's `id` slot is never a number", () => createRoot(() => {
    let node: any; const m = createMemo(() => { node = getOwner(); return 1; }); m();
    expect(typeof node.id).not.toBe("number");
  }));
  it("disposal does not reuse ids", () => { createRoot(d => { createSignal(0); d(); }); createRoot(() => createSignal(0)); expect(nodeIdCount()).toBe(2); });
  it("resetNodeIds restarts the counter (tests only)", () => { nextNodeId(); resetNodeIds(); expect(nodeIdCount()).toBe(0); });
  it("importing slot.ts and journal.ts leaves wiring null until a claim", () => {
    expect(wiring).toBeNull();
    expect(wiringInstalled()).toBe(false);
  });
  it("isLatestReadActive is false outside latest and true inside it", () => createRoot(() => {
    expect(isLatestReadActive()).toBe(false);
    let seen = false;
    latest(() => { seen = isLatestReadActive(); });
    expect(seen).toBe(true);
    expect(isLatestReadActive()).toBe(false);
  }));
  it("isLatestReadActive restores across nested latest", () => createRoot(() => {
    latest(() => {
      expect(isLatestReadActive()).toBe(true);
      latest(() => { expect(isLatestReadActive()).toBe(true); });
      expect(isLatestReadActive()).toBe(true);
    });
    expect(isLatestReadActive()).toBe(false);
  }));
});

describe("reactive identity", () => {
  beforeEach(() => resetNodeIds());

  it("nodeForAccessor returns the node for a signal accessor and undefined otherwise", () => createRoot(() => {
    const [s] = createSignal(0);
    const node = nodeForAccessor(s) as { _nodeId: number } | undefined;
    expect(node && typeof node._nodeId).toBe("number");
    expect(nodeForAccessor(1)).toBeUndefined();
    expect(nodeForAccessor({})).toBeUndefined();
    expect(nodeForAccessor(() => 1)).toBeUndefined();
  }));

  it("bind/unbind/lookup agree by accessor, node, and locator", () => createRoot(() => {
    const [s] = createSignal(0);
    const id = cellIdentity("app#draft@s1");
    bindIdentity(s, id);
    const node = nodeForAccessor(s) as { _nodeId: number };
    expect(identityOf(s)).toBe(id);
    expect(identityOf(node)).toBe(id);
    expect(identityAt(node._nodeId)).toBe(id);
    unbindIdentity(s);
    expect(identityOf(s)).toBeUndefined();
    expect(identityAt(node._nodeId)).toBeUndefined();
  }));

  it("one authored identity may name live nodes in separate execution sessions", () => createRoot(() => {
    const [a] = createSignal(0);
    const [b] = createSignal(1);
    const id = cellIdentity("app#draft@s1");
    bindIdentity(a, id);
    bindIdentity(b, id);
    expect(identityOf(a)).toBe(id);
    expect(identityOf(b)).toBe(id);
    const locA = (nodeForAccessor(a) as { _nodeId: number })._nodeId;
    const locB = (nodeForAccessor(b) as { _nodeId: number })._nodeId;
    expect(identityAt(locA)).toBe(id);
    expect(identityAt(locB)).toBe(id);
  }));

  it("reset epochs refuse stale nodes even when their locator is reused", () => createRoot(() => {
    const [old] = createSignal(0);
    bindIdentity(old, cellIdentity("old"));
    const oldNode = nodeForAccessor(old) as { _nodeId: number };
    expect(oldNode._nodeId).toBe(1);
    resetNodeIds();
    const [next] = createSignal(0);
    const nextNode = nodeForAccessor(next) as { _nodeId: number };
    expect(nextNode._nodeId).toBe(1);
    bindIdentity(next, cellIdentity("next"));
    expect(identityOf(old)).toBeUndefined();
    expect(() => bindIdentity(old, cellIdentity("old-again"))).toThrow(/reset locator epoch/);
    expect(identityAt(1)).toBe(cellIdentity("next"));
  }));

  it("identity strings are never the raw locator", () => createRoot(() => {
    const [s] = createSignal(0);
    bindIdentity(s, cellIdentity("k"));
    const loc = (nodeForAccessor(s) as { _nodeId: number })._nodeId;
    expect(identityOf(s)).not.toBe(String(loc));
    expect(identityAt(loc)).not.toBe(String(loc));
    expect(identityAt(loc)).not.toBe(loc as unknown as string);
  }));

  it("unbound memo under a bound site owner gets framework structural identity", () => createRoot(() => {
    bindIdentity(getOwner() as object, siteIdentity("app/main.tsx#App"));
    const m = createMemo(() => 1);
    const id = identityOf(m);
    expect(id && id.startsWith("fw:site:app/main.tsx#App~memo#")).toBe(true);
    const loc = (nodeForAccessor(m) as { _nodeId: number })._nodeId;
    expect(id).not.toBe(String(loc));
    expect(identityAt(loc)).toBe(id);
  }));

  it("site bind on a root does not require a numeric locator", () => createRoot(() => {
    const owner = getOwner() as object;
    const id = siteIdentity("slot:app/main.tsx#App");
    bindIdentity(owner, id);
    expect(identityOf(owner)).toBe(id);
    unbindIdentity(owner);
    expect(identityOf(owner)).toBeUndefined();
  }));
});

describe("delegated-event wrap slot", () => {
  afterEach(() => setDelegatedEventEnter(null));

  it("is not a solid-js export", () => {
    expect("setDelegatedEventEnter" in solidBarrel).toBe(false);
    expect("beginDelegatedEvent" in solidBarrel).toBe(false);
  });

  it("beginDelegatedEvent returns the installed closer", () => {
    expect(beginDelegatedEvent()).toBeUndefined();
    const order: string[] = [];
    setDelegatedEventEnter(() => {
      order.push("enter");
      return () => {
        order.push("exit");
      };
    });
    const exit = beginDelegatedEvent();
    expect(order).toEqual(["enter"]);
    exit?.();
    expect(order).toEqual(["enter", "exit"]);
  });
});

describe("journal session authority", () => {
  let session: ReturnType<typeof installJournal> | undefined;
  afterEach(() => {
    session?.dispose();
    session = undefined;
    resetJournal();
  });

  it("first claim installs the journal", () => {
    expect(wiring).toBeNull();
    session = installJournal(TEST_JOURNAL_CONFIG);
    expect(wiringInstalled()).toBe(true);
    expect(wiring).not.toBeNull();
    session.dispose();
    expect(wiring).toBeNull();
    expect(wiringInstalled()).toBe(false);
  });

  it("requires valid host limits before claiming the wiring slot", () => {
    expect(() => installJournal(undefined as never)).toThrow(/host configuration/);
    expect(() => installKernelJournal({
      limits: { closedTransactions: 1, retainedBytes: 1024 * 1024, activeTransactionBytes: 128 },
      emit: () => undefined
    } as never)).toThrow(/host configuration/);
    expect(() => installJournal({
      limits: { closedTransactions: 1, retainedBytes: 1024, activeTransactionBytes: 128 },
      emit: () => undefined
    })).toThrow(/empty journal storage/);
    expect(wiring).toBeNull();
  });

  it("accepts the exact empty/envelope bounds and rejects one byte below or Int32 overflow", () => {
    session = installJournal(TEST_JOURNAL_CONFIG);
    const emptyBytes = journalStorageBytes().total;
    session.dispose();

    session = installJournal({
      limits: { closedTransactions: 1, retainedBytes: emptyBytes, activeTransactionBytes: 48 },
      emit: () => undefined
    });
    session.withStimulus("flush", () => undefined);
    expect(readJournal()[0]).toMatchObject({ complete: true });
    expect(journalStorageBytes().total).toBeLessThanOrEqual(emptyBytes);
    session.dispose();

    expect(() => installJournal({
      limits: { closedTransactions: 1, retainedBytes: emptyBytes - 1, activeTransactionBytes: 48 },
      emit: () => undefined
    })).toThrow(/empty journal storage/);
    expect(() => installJournal({
      limits: { closedTransactions: 1, retainedBytes: emptyBytes, activeTransactionBytes: 47 },
      emit: () => undefined
    })).toThrow(/overflow marker/);
    expect(() => installJournal({
      limits: { closedTransactions: 1, retainedBytes: emptyBytes, activeTransactionBytes: 0x80000000 },
      emit: () => undefined
    })).toThrow(/not representable/);
    expect(wiring).toBeNull();
  });

  it("clones host limits so later caller mutation cannot raise retention", () => {
    const config = {
      limits: {
        closedTransactions: 2,
        retainedBytes: 1024 * 1024,
        activeTransactionBytes: 1024
      },
      emit: () => undefined
    };
    session = installJournal(config);
    config.limits.closedTransactions = 100;
    session.withStimulus("one", () => {});
    session.withStimulus("two", () => {});
    session.withStimulus("three", () => {});
    expect(readJournal()).toHaveLength(2);
  });

  it("rejects a competing active installation", () => {
    session = installJournal(TEST_JOURNAL_CONFIG);
    expect(() => installJournal(TEST_JOURNAL_CONFIG)).toThrow(/competing installation/);
    expect(wiringInstalled()).toBe(true);
  });

  it("refuses a foreign dispose and keeps the claim", () => {
    session = installJournal(TEST_JOURNAL_CONFIG);
    expect(() => releaseWiring({})).toThrow(/foreign dispose/);
    expect(wiringInstalled()).toBe(true);
  });

  it("owned dispose is idempotent", () => {
    session = installJournal(TEST_JOURNAL_CONFIG);
    session.dispose();
    session.dispose();
    expect(wiring).toBeNull();
    expect(wiringInstalled()).toBe(false);
  });

  it("refuses disposal while its stimulus is active", () => {
    session = installJournal(TEST_JOURNAL_CONFIG);
    const token = session.beginStimulus("active");
    expect(() => session!.dispose()).toThrow(/active stimulus/);
    expect(wiringInstalled()).toBe(true);
    session.endStimulus(token);
    session.dispose();
    expect(wiringInstalled()).toBe(false);
  });

  it("reinstalls after an owned dispose", () => {
    const first = installJournal(TEST_JOURNAL_CONFIG);
    first.dispose();
    session = installJournal(TEST_JOURNAL_CONFIG);
    expect(wiringInstalled()).toBe(true);
    expect(wiring).not.toBeNull();
  });

  it("a replacement session starts with an empty tape", () => {
    const first = installJournal(TEST_JOURNAL_CONFIG);
    const [value, setValue] = createSignal(0);
    bindIdentity(value, cellIdentity("session-one"));
    first.withStimulus("first", () => {
      setValue(1);
      flush();
    });
    expect(readJournal()).toHaveLength(1);
    first.dispose();
    session = installJournal(TEST_JOURNAL_CONFIG);
    expect(readJournal()).toEqual([]);
  });

  it("is not a solid-js or signals public export", () => {
    expect("installJournal" in solidBarrel).toBe(false);
    expect("withStimulus" in solidBarrel).toBe(false);
    expect("beginStimulus" in solidBarrel).toBe(false);
    expect("endStimulus" in solidBarrel).toBe(false);
    expect("claimWiring" in solidBarrel).toBe(false);
    expect("installJournal" in signalsBarrel).toBe(false);
    expect("withStimulus" in signalsBarrel).toBe(false);
    expect("beginStimulus" in signalsBarrel).toBe(false);
    expect("endStimulus" in signalsBarrel).toBe(false);
    expect("claimWiring" in signalsBarrel).toBe(false);
  });

  it("nested stimulus end refuses a foreign or outer token", () => {
    session = installJournal(TEST_JOURNAL_CONFIG);
    const outer = beginStimulus("outer");
    const inner = beginStimulus("inner");
    expect(() => endStimulus(outer)).toThrow(/not the active scope/);
    endStimulus(inner);
    expect(() => endStimulus(inner)).toThrow(/not the active scope/);
    endStimulus(outer);
  });
});
