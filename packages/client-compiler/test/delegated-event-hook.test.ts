// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { createComponent } from "solid-js";
import { sharedConfig } from "solid-js/internal";
import type { ClientDiagnosticParams } from "@karst/atlas";

import {
  beginDelegatedEvent,
  setDelegatedEventEnter,
} from "../../solid-kernel/web/delegated-event-slot.js";
import {
  addEvent,
  delegateEvents,
  Portal,
  render,
  runHydrationEvents,
  template,
} from "../../solid-kernel/web/web.js";
import { setClientDiagnosticSink } from "../../client-runtime/src/image/faults";
import {
  emitClientReactiveJournalDiagnostic,
  installClientReactiveJournal,
} from "../../client-runtime/src/image/reactive-journal";
import { frozenClientLibraryFixture } from "./frozen-client-library-fixture";

const HOOK_EXPORTS = [
  "emitClientReactiveJournalDiagnostic",
  "KST_SETTLING_ROUND_LIMIT_EXCEEDED",
  "KST_REACTIVE_EVIDENCE_LIMIT_EXCEEDED",
  "installClientReactiveJournal",
  "registerClientReactiveJournal",
  "decideClientReactiveJournal",
  "installJournal",
  "DEFAULT_SETTLING_ROUNDS",
  "TERMINAL_BREACH_SITE_LIMITS",
  "CANONICAL_BUDGET_EXCEEDED",
  "CanonicalValueInspection",
  "readJournal",
  "readJournalProof",
  "journalStorageBytes",
  "journalCompactedBefore",
  "JournalConfig",
  "JournalLimits",
  "JournalOverflowDiagnostic",
  "JournalSession",
  "StimulusToken",
  "TxnRecord",
  "RetentionHole",
  "JournalProofRequest",
  "JournalProofResult",
  "JournalStorageUsage",
  "withClientReactiveStimulus",
  "beginClientReactiveStimulus",
  "endClientReactiveStimulus",
  "setDelegatedEventEnter",
  "beginDelegatedEvent",
  "setDelegatedEventWrap",
  "wrapDelegatedListener",
  "delegatedEventWrap",
  "runDelegatedEvent",
] as const;
const HOOK_EXPORT_PATTERN = new RegExp(HOOK_EXPORTS.join("|"));

type JournalDiagnostic = Parameters<typeof emitClientReactiveJournalDiagnostic>[0];

const TEST_CANONICAL_BUDGET_EXCEEDED = Symbol("test-canonical-budget-exceeded");

type JournalConfig = {
  readonly limits: {
    readonly closedTransactions: number;
    readonly retainedBytes: number;
    readonly activeTransactionBytes: number;
    readonly settlingRounds?: number;
  };
  readonly recordFrameworkIdentities?: boolean;
  readonly canonicalInspection: {
    readonly ownKeys: (
      value: object,
      maximumKeys: number,
    ) => PropertyKey[] | typeof TEST_CANONICAL_BUDGET_EXCEEDED;
    readonly bigintToString: (
      value: bigint,
      maximumCodeUnits: number,
    ) => string | typeof TEST_CANONICAL_BUDGET_EXCEEDED;
  };
  readonly emit: (diagnostic: JournalDiagnostic) => void;
};

const OVERFLOW_DIAGNOSTIC: JournalDiagnostic = {
  code: "KST_REACTIVE_EVIDENCE_LIMIT_EXCEEDED",
  fault: "user",
  repairId: "reduce-reactive-transaction",
  params: {
    transaction: "7",
    recordedBytes: "128",
    limit: "1024",
    operation: "commit",
    reason: "value-hash-budget",
    cause: "explicit",
    site: "delegated-event",
    identity: "cell:src/App.tsx#App/s1",
    valueKind: "array",
    availableBytes: "896",
    attemptedBytes: "4000",
    scratchBytesUsed: "88",
    hashBudgetBytes: "864",
  },
};

const mounted: Array<() => void> = [];

function installHook(log: string[]): void {
  setDelegatedEventEnter(() => {
    log.push("enter");
    return () => {
      log.push("exit");
    };
  });
}

function mount(fn: () => Node): HTMLElement {
  delegateEvents(["click"]);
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
  vi.useRealTimers();
  setClientDiagnosticSink(undefined);
  setDelegatedEventEnter(null);
  while (mounted.length > 0) mounted.pop()!();
  sharedConfig.events = undefined;
  sharedConfig.completed = undefined;
});

describe("delegated-event hook", () => {
  it("freezes the host config, publishes overflow diagnostics, and rejects a second journal", () => {
    vi.useFakeTimers();
    let installs = 0;
    let received: JournalConfig | undefined;
    const install = (config: JournalConfig) => {
      installs++;
      received = config;
      config.emit(OVERFLOW_DIAGNOSTIC);
      let transaction = 0;
      return {
        withStimulus<T>(_site: string, fn: () => T): T {
          return fn();
        },
        beginStimulus(site: string) {
          return { site, transaction: ++transaction };
        },
        beginSuccessor(parent: { transaction: number }) {
          return { site: "async-successor", transaction: parent.transaction + 1 };
        },
        endStimulus() {},
      };
    };
    const setEnter = () => {};
    const reports: Array<{
      readonly code: string;
      readonly fault: "user" | "system";
      readonly repairId: string;
      readonly params: ClientDiagnosticParams;
    }> = [];
    setClientDiagnosticSink((diagnostic) => reports.push(diagnostic));
    const config: JournalConfig = {
      limits: {
        closedTransactions: 10_000,
        retainedBytes: 8 * 1024 * 1024,
        activeTransactionBytes: 4 * 1024 * 1024,
        settlingRounds: 100,
      },
      canonicalInspection: {
        ownKeys(value, maximumKeys) {
          const keys = Reflect.ownKeys(value);
          return keys.length <= maximumKeys ? keys : TEST_CANONICAL_BUDGET_EXCEEDED;
        },
        bigintToString(value, maximumCodeUnits) {
          const spelling = String(value);
          return spelling.length <= maximumCodeUnits ? spelling : TEST_CANONICAL_BUDGET_EXCEEDED;
        },
      },
      emit: emitClientReactiveJournalDiagnostic,
    };
    installClientReactiveJournal(install, setEnter, () => {}, config);
    expect(received).toBeDefined();
    expect(received).not.toBe(config);
    expect(received!.limits).not.toBe(config.limits);
    expect(Object.isFrozen(received)).toBe(true);
    expect(received!.recordFrameworkIdentities).toBe(true);
    expect(Object.isFrozen(received!.limits)).toBe(true);
    expect(received!.limits.settlingRounds).toBe(100);
    expect(Object.isFrozen(received!.canonicalInspection)).toBe(true);
    expect(reports).toEqual([
      {
        code: "KST_REACTIVE_EVIDENCE_LIMIT_EXCEEDED",
        fault: "user",
        repairId: "reduce-reactive-transaction",
        params: {
          transaction: "7",
          recordedBytes: "128",
          limit: "1024",
          operation: "commit",
          reason: "value-hash-budget",
          cause: "explicit",
          site: "delegated-event",
          identity: "cell:src/App.tsx#App/s1",
          valueKind: "array",
          availableBytes: "896",
          attemptedBytes: "4000",
          scratchBytesUsed: "88",
          hashBudgetBytes: "864",
        },
      },
    ]);
    for (let transaction = 8; transaction <= 1007; transaction++) {
      received!.emit({
        ...OVERFLOW_DIAGNOSTIC,
        params: {
          ...OVERFLOW_DIAGNOSTIC.params,
          transaction: String(transaction),
          ...(transaction === 1007
            ? {
                site: "another-event",
                identity: "cell:src/App.tsx#App/s2",
              }
            : {}),
        },
      });
    }
    expect(reports).toHaveLength(1);
    vi.advanceTimersByTime(1000);
    expect(reports).toHaveLength(2);
    expect(reports[1]).toMatchObject({
      code: "KST_REACTIVE_EVIDENCE_LIMIT_EXCEEDED",
      repairId: "reduce-reactive-transaction",
      params: {
        report: "summary",
        occurrences: 1001,
        firstTransaction: "7",
        lastTransaction: "1007",
        sitesVaried: true,
        identitiesVaried: true,
      },
    });
    setClientDiagnosticSink(() => {
      throw new Error("diagnostic sink failed");
    });
    expect(() => received!.emit(OVERFLOW_DIAGNOSTIC)).not.toThrow();
    expect(() => installClientReactiveJournal(install, setEnter, () => {}, config)).toThrow(
      "client reactive journal is already installed",
    );
    expect(installs).toBe(1);
  });

  it("adapts settling halts with truthful completeness without stringifying values", () => {
    const reports: Array<{
      readonly code: string;
      readonly fault: "user" | "system";
      readonly repairId: string;
      readonly params: ClientDiagnosticParams;
    }> = [];
    setClientDiagnosticSink((diagnostic) => reports.push(diagnostic));
    const sites = ["app/main.tsx#App@site"];

    emitClientReactiveJournalDiagnostic({
      code: "KST_SETTLING_ROUND_LIMIT_EXCEEDED",
      fault: "user",
      repairId: "break-write-cycle",
      params: { transaction: "tx:7", rounds: 3, limit: 2, sites, sitesComplete: false },
    });

    expect(reports).toEqual([
      {
        code: "KST_SETTLING_ROUND_LIMIT_EXCEEDED",
        fault: "user",
        repairId: "break-write-cycle",
        params: {
          transaction: "tx:7",
          rounds: 3,
          limit: 2,
          sites: ["app/main.tsx#App@site"],
          sitesComplete: false,
        },
      },
    ]);
    expect(reports[0]!.params.sites).not.toBe(sites);
    expect(Object.isFrozen(reports[0]!.params.sites)).toBe(true);
    expect(reports[0]!.params.rounds).toBe(3);
    expect(reports[0]!.params.sitesComplete).toBe(false);
  });

  it("one bubbling click opens once around child then parent", () => {
    const log: string[] = [];
    installHook(log);
    const host = mount(() => {
      const parent = template("<div>")();
      const child = template("<button>go")();
      addEvent(parent, "click", () => log.push("parent"), true);
      addEvent(child, "click", () => log.push("child"), true);
      parent.appendChild(child);
      return parent;
    });
    host.querySelector("button")!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(log).toEqual(["enter", "child", "parent", "exit"]);
  });

  it("forwards handler data through the stock eventHandler path", () => {
    const log: string[] = [];
    installHook(log);
    let seen: unknown;
    const host = mount(() => {
      const btn = template("<button>go")();
      addEvent(
        btn,
        "click",
        [
          (data: unknown) => {
            seen = data;
            log.push("handler");
          },
          "payload",
        ],
        true,
      );
      return btn;
    });
    host.querySelector("button")!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(seen).toBe("payload");
    expect(log).toEqual(["enter", "handler", "exit"]);
  });

  it("stopPropagation still stops the walk and stays one wrap", () => {
    const log: string[] = [];
    installHook(log);
    const host = mount(() => {
      const parent = template("<div>")();
      const child = template("<button>go")();
      addEvent(parent, "click", () => log.push("parent"), true);
      addEvent(
        child,
        "click",
        (e: Event) => {
          log.push("child");
          e.stopPropagation();
        },
        true,
      );
      parent.appendChild(child);
      return parent;
    });
    host.querySelector("button")!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(log).toEqual(["enter", "child", "exit"]);
  });

  it("one Portal/composed click enters the wrap once", () => {
    const log: string[] = [];
    installHook(log);
    const portalMount = document.createElement("div");
    document.body.appendChild(portalMount);
    mounted.push(() => portalMount.remove());
    mount(() => {
      return createComponent(Portal, {
        get mount() {
          return portalMount;
        },
        get children() {
          const parent = template("<div>")();
          const child = template("<button>go")();
          addEvent(parent, "click", () => log.push("parent"), true);
          addEvent(child, "click", () => log.push("child"), true);
          parent.appendChild(child);
          return parent;
        },
      }) as unknown as Node;
    });
    const btn = portalMount.querySelector("button");
    expect(btn).not.toBeNull();
    btn!.dispatchEvent(new MouseEvent("click", { bubbles: true, composed: true }));
    expect(log).toEqual(["enter", "child", "parent", "exit"]);
  });

  it("direct native listener inside the Solid root with no _$$click creates zero hook entries", () => {
    const log: string[] = [];
    installHook(log);
    let nativeRan = false;
    const host = mount(() => {
      const button = document.createElement("button");
      button.addEventListener("click", () => {
        nativeRan = true;
        log.push("native");
      });
      return button;
    });
    const btn = host.querySelector("button")!;
    expect((btn as unknown as { _$$click?: unknown })._$$click).toBeUndefined();
    btn.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(nativeRan).toBe(true);
    expect(log).toEqual(["native"]);
  });

  it("removeEventListener still detaches the stock callback after dispose", () => {
    const log: string[] = [];
    installHook(log);
    const host = mount(() => {
      const btn = template("<button>go")();
      addEvent(btn, "click", () => log.push("click"), true);
      return btn;
    });
    const btn = host.querySelector("button")!;
    btn.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(log).toEqual(["enter", "click", "exit"]);
    while (mounted.length > 0) mounted.pop()!();
    log.length = 0;
    btn.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(log).toEqual([]);
  });

  it("uninstalled hook is a no-op passthrough", () => {
    expect(beginDelegatedEvent()).toBeUndefined();
    const log: string[] = [];
    const host = mount(() => {
      const btn = template("<button>go")();
      addEvent(btn, "click", () => log.push("click"), true);
      return btn;
    });
    host.querySelector("button")!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(log).toEqual(["click"]);
  });

  it("hydration replay's direct eventHandler call passes through the same hook", async () => {
    const log: string[] = [];
    installHook(log);
    const host = mount(() => {
      const btn = template("<button>go")();
      addEvent(btn, "click", () => log.push("hydrated"), true);
      return btn;
    });
    const btn = host.querySelector("button")!;
    const e = new MouseEvent("click", { bubbles: true });
    Object.defineProperty(e, "target", { configurable: true, value: btn });
    const events = [[btn, e]] as unknown as Array<[Element, Event]> & { queued?: boolean };
    sharedConfig.events = events;
    sharedConfig.completed = new Set([btn]);
    runHydrationEvents();
    await new Promise<void>((resolve) => {
      queueMicrotask(resolve);
    });
    expect(log).toEqual(["enter", "hydrated", "exit"]);
  });

  it("handler throw still closes the wrap", () => {
    const log: string[] = [];
    setDelegatedEventEnter(() => {
      log.push("enter");
      return () => {
        log.push("exit");
      };
    });
    const host = mount(() => {
      const btn = template("<button>go")();
      addEvent(
        btn,
        "click",
        () => {
          log.push("boom");
          throw new Error("handler-boom");
        },
        true,
      );
      return btn;
    });
    const errors: unknown[] = [];
    const onError = (event: ErrorEvent) => {
      errors.push(event.error);
      event.preventDefault();
    };
    window.addEventListener("error", onError);
    try {
      host.querySelector("button")!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    } finally {
      window.removeEventListener("error", onError);
    }
    expect(errors).toHaveLength(1);
    expect(log).toEqual(["enter", "boom", "exit"]);
  });

  it("the wrap is absent from authored solid-js, @solidjs/web, and library exports", async () => {
    const web = await import("../../solid-kernel/web/web.js");
    const solid = await import("solid-js");
    for (const name of HOOK_EXPORTS) {
      expect(name in web, name).toBe(false);
      expect(name in solid, name).toBe(false);
    }
    const nodeEncoding = await import("node:util");
    const browserEncoder = globalThis.TextEncoder;
    const browserDecoder = globalThis.TextDecoder;
    const browserBytes = globalThis.Uint8Array;
    try {
      globalThis.TextEncoder = nodeEncoding.TextEncoder;
      globalThis.TextDecoder = nodeEncoding.TextDecoder as typeof TextDecoder;
      globalThis.Uint8Array = new nodeEncoding.TextEncoder().encode("")
        .constructor as typeof Uint8Array;
      const library = await frozenClientLibraryFixture();
      const source = new nodeEncoding.TextDecoder().decode(library.bytes);
      const exported = /export\s*\{[\s\S]*?\};?\s*$/.exec(source.trimEnd());
      expect(exported, "library bundle has no export list").not.toBeNull();
      expect(exported![0]).not.toMatch(HOOK_EXPORT_PATTERN);
    } finally {
      globalThis.TextEncoder = browserEncoder;
      globalThis.TextDecoder = browserDecoder;
      globalThis.Uint8Array = browserBytes;
    }
  }, 60_000);
});
