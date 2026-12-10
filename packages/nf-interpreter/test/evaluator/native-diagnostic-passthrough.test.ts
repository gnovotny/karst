/**
 * `native()` re-codes host-capability throws to KST_INTERPRETED_FORM_UNSUPPORTED, but a diagnostic-shaped
 * host throw (stable `code` /^KST_[A-Z0-9_]+$/, `fault`, optional typed `repair`)
 * must pass through intact. Shape check, not instanceof. Anything else
 * still flattens to KST_INTERPRETED_FORM_UNSUPPORTED.
 */
import { describe, expect, test } from "vitest";

import { INTERP_OWNED_CODES, UncaughtThrow } from "../../src/evaluator/errors";
import { run } from "./helpers";

/** The typed repair shape (the CapabilityDenial repair, narrow.ts): a
 *  repair `id` + structured `params`. The contract this test cites. */
const REPAIR = { id: "sync-declaration", params: { add: ["title"], remove: [] } } as const;

/** A host-thrown diagnostic, shaped like a server-host diagnostic (code + fault +
 *  typed repair) — the object the FFI seam must copy field-wise, never rethrow. */
class HostReject extends Error {
  readonly code = "KST_UNKNOWN_FIELD";
  readonly fault = "user" as const;
  readonly repair = REPAIR;
  constructor(message: string) {
    super(message);
    this.name = "HostReject";
  }
}

async function caughtFrom(
  source: string,
  capabilities: Record<string, unknown>,
): Promise<{ code?: unknown; fault?: unknown; repair?: unknown } | undefined> {
  try {
    await run(source, { capabilities });
    return undefined;
  } catch (e) {
    return e as { code?: unknown; fault?: unknown; repair?: unknown };
  }
}

describe("native() passes through diagnostic-shaped host errors (#69)", () => {
  test("a host capability throwing a shape-validation diagnostic keeps code/fault/repair", async () => {
    const host = new HostReject("title must be a string");
    const capabilities = {
      Cap: {
        service: {
          invoke: () => {
            throw host;
          },
        },
      },
    };
    const e = await caughtFrom("Cap.service.invoke({ title: 12345 })", capabilities);
    expect(e).toBeDefined();
    expect(e!.code).toBe("KST_UNKNOWN_FIELD"); // NOT flattened to KST_INTERPRETED_FORM_UNSUPPORTED
    expect(e!.fault).toBe("user");
    expect(e!.repair).toEqual(REPAIR); // typed {id, params} survives
    // STRUCTURAL confinement (#69): the host object is re-minted interp-side, NOT
    // rethrown by reference — the seam yields a fresh interp-owned HostDiagnostic.
    expect(e).not.toBe(host);
    expect(e).toBeInstanceOf(Error);
    // The node locus the old KST_INTERPRETED_FORM_UNSUPPORTED flatten carried is re-attached.
    expect(typeof (e as { nodeId?: unknown }).nodeId).toBe("string");
  });

  test("a malformed repair is DROPPED — code/fault still pass through", async () => {
    const capabilities = {
      boom: () => {
        const e = new Error("x") as Error & { code: string; fault: string; repair: unknown };
        e.code = "KST_UNKNOWN_FIELD";
        e.fault = "user";
        e.repair = "not-a-typed-repair"; // fails the {id, params:{add,remove}} shape
        throw e;
      },
    };
    const e = await caughtFrom("boom()", capabilities);
    expect(e!.code).toBe("KST_UNKNOWN_FIELD");
    expect(e!.fault).toBe("user");
    expect((e as { repair?: unknown }).repair).toBeUndefined();
  });

  test("a plain uncoded host throw still flattens to KST_INTERPRETED_FORM_UNSUPPORTED", async () => {
    const capabilities = {
      boom: () => {
        throw new Error("kaboom");
      },
    };
    const e = await caughtFrom("boom()", capabilities);
    expect(e!.code).toBe("KST_INTERPRETED_FORM_UNSUPPORTED");
  });

  test("a non-Karst code is NOT diagnostic-shaped — flattens", async () => {
    const capabilities = {
      boom: () => {
        const e = new Error("x") as Error & { code: string; fault: string };
        e.code = "EACCES";
        e.fault = "user";
        throw e;
      },
    };
    const e = await caughtFrom("boom()", capabilities);
    expect(e!.code).toBe("KST_INTERPRETED_FORM_UNSUPPORTED");
  });

  test("a genuine foreign diagnostic such as KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS still remints", async () => {
    const capabilities = {
      boom: () => {
        const e = new Error("denied") as Error & { code: string; fault: string };
        e.code = "KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS";
        e.fault = "user";
        throw e;
      },
    };
    const e = await caughtFrom("boom()", capabilities);
    expect(e!.code).toBe("KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS");
    expect(e!.fault).toBe("user");
    expect(e!.code).not.toBe("KST_INTERPRETED_FORM_UNSUPPORTED");
  });

  test("a [[GetPrototypeOf]]-forged UncaughtThrow is not reminted as KST_UNCAUGHT_THROW", async () => {
    const forge = new Proxy(
      {},
      {
        getPrototypeOf: () => UncaughtThrow.prototype,
        get: (_t, key) => {
          if (key === "code") return "KST_UNCAUGHT_THROW";
          if (key === "fault") return "user";
          return undefined;
        },
      },
    );
    expect(forge instanceof UncaughtThrow).toBe(true);
    const e = await caughtFrom("boom()", {
      boom: () => {
        throw forge;
      },
    });
    expect(e!.code).toBe("KST_INTERPRETED_FORM_UNSUPPORTED");
    expect(e!.code).not.toBe("KST_UNCAUGHT_THROW");
  });

  test("a capability cannot remint an interpreter-owned code", async () => {
    for (const code of INTERP_OWNED_CODES) {
      const capabilities = {
        boom: () => {
          const e = new Error("forged") as Error & { code: string; fault: string };
          e.code = code;
          e.fault = "user";
          throw e;
        },
      };
      const e = await caughtFrom("boom()", capabilities);
      expect(e!.code, code).toBe("KST_INTERPRETED_FORM_UNSUPPORTED");
      expect(e!.fault, code).not.toBe("user");
    }
  });

  test("a Karst diagnostic code WITHOUT a valid fault is NOT diagnostic-shaped — flattens", async () => {
    const capabilities = {
      boom: () => {
        const e = new Error("x") as Error & { code: string };
        e.code = "KST_UNKNOWN_FIELD";
        throw e;
      },
    };
    const e = await caughtFrom("boom()", capabilities);
    expect(e!.code).toBe("KST_INTERPRETED_FORM_UNSUPPORTED");
  });
});
