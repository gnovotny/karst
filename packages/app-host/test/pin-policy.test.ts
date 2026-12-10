/**
 * Pin-policy artifact + deterministic routing and named resolver.
 * One bad member refuses the whole artifact (KST_PIN_POLICY_INVALID). Bucket
 * from blake3(requestId + policyRef), never randomness.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TEST_EMITTER_ABI } from "./fixtures/test-emitter-abi.js";

import {
  ArtifactStoreError,
  FsArtifactStore,
  admitPinPolicy,
  canPin,
  parsePinPolicy,
  keepForever,
  noFloor,
  policyRefOf,
  resolvePinTarget,
  storeResolver,
  type PinPolicy,
  type VersionArtifact,
} from "@karst/app-host";

const TENANT = "tenant-a";

function fixture(v: string): VersionArtifact {
  return {
    v,
    tenantId: TENANT,
    emitterAbi: TEST_EMITTER_ABI,
    routes: [],
    residue: [],
    nfProto: new Uint8Array([1]),
  };
}

/** Readable image, inadmissible: an asset whose contentId disagrees with its bytes (KST_PREVIEW_ARTIFACT_INVALID). */
function inadmissibleAsset(v: string): VersionArtifact {
  return {
    ...fixture(v),
    assets: [
      {
        path: "index.html",
        contentType: "text/html",
        bytesBase64: "",
        contentId: `b3:${"0".repeat(32)}`,
      },
    ],
  };
}

let root: string;
let store: FsArtifactStore;

// One store for the file: cases only add artifacts or policies under fresh names, and the one
// corrupting case (getPinPolicy verifies content) runs after every reader of that policy.
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "karst-pin-policy-"));
  store = new FsArtifactStore(root);
  await store.publish(fixture("v1"));
  await store.publish(fixture("v2"));
  await store.publish(fixture("v3"));
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

const admitAll = (v: string) =>
  canPin(v, () => Promise.resolve(null), { floor: noFloor, retention: keepForever });

describe("policyRefOf — content addressing", () => {
  it("is stable under object key order and differs on content", async () => {
    const a: PinPolicy = { pins: [{ v: "v2", weight: 10 }], holds: ["v3"] };
    // Same content, keys constructed in a different insertion order.
    const b = JSON.parse(`{"holds":["v3"],"pins":[{"weight":10,"v":"v2"}]}`) as PinPolicy;
    expect(await policyRefOf(a)).toBe(await policyRefOf(b));
    expect(await policyRefOf(a)).toMatch(new RegExp(`^[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}$`));
    expect(await policyRefOf({ pins: [{ v: "v2", weight: 11 }], holds: ["v3"] })).not.toBe(
      await policyRefOf(a),
    );
  });

  it("pin ORDER is identity — cumulative weight ranges depend on it", async () => {
    const ab: PinPolicy = {
      pins: [
        { v: "v1", weight: 10 },
        { v: "v2", weight: 10 },
      ],
    };
    const ba: PinPolicy = {
      pins: [
        { v: "v2", weight: 10 },
        { v: "v1", weight: 10 },
      ],
    };
    expect(await policyRefOf(ab)).not.toBe(await policyRefOf(ba));
  });
});

describe("admitPinPolicy — all-or-nothing KST_PIN_POLICY_INVALID", () => {
  const deps = () => ({ resolver: storeResolver(store, TENANT), canPin: admitAll });

  it("a well-formed policy over published versions admits with zero failures", async () => {
    const p: PinPolicy = { pins: [{ v: "v2", weight: 25 }], holds: ["v3"] };
    expect(await admitPinPolicy(p, deps())).toEqual([]);
  });

  it("an unknown pin version refuses the whole artifact", async () => {
    const p: PinPolicy = { pins: [{ v: "vGhost", weight: 25 }] };
    const failures = await admitPinPolicy(p, deps());
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatchObject({
      code: "KST_PIN_POLICY_INVALID",
      detail: "unknown-version",
    });
  });

  it("an unknown HOLD version refuses too (holds are warm slots — they materialize)", async () => {
    const p: PinPolicy = { pins: [{ v: "v2", weight: 25 }], holds: ["vGhost"] };
    const failures = await admitPinPolicy(p, deps());
    expect(failures[0]).toMatchObject({
      code: "KST_PIN_POLICY_INVALID",
      detail: "unknown-version",
    });
  });

  it("non-integer / out-of-range weights are malformed", async () => {
    for (const weight of [0.5, 0, -1, 101, Number.NaN]) {
      const failures = await admitPinPolicy({ pins: [{ v: "v2", weight }] }, deps());
      expect(failures[0]).toMatchObject({
        code: "KST_PIN_POLICY_INVALID",
        detail: "malformed-weight",
      });
    }
  });

  it("weights summing past 100 refuse", async () => {
    const p: PinPolicy = {
      pins: [
        { v: "v2", weight: 60 },
        { v: "v3", weight: 41 },
      ],
    };
    const failures = await admitPinPolicy(p, deps());
    expect(failures[0]).toMatchObject({
      code: "KST_PIN_POLICY_INVALID",
      detail: "weight-sum-exceeded",
    });
  });

  it("a duplicate pin version refuses (one cumulative range per version)", async () => {
    const p: PinPolicy = {
      pins: [
        { v: "v2", weight: 10 },
        { v: "v2", weight: 10 },
      ],
    };
    const failures = await admitPinPolicy(p, deps());
    expect(failures[0]).toMatchObject({
      code: "KST_PIN_POLICY_INVALID",
      detail: "duplicate-version",
    });
  });

  it("a canPin-refused member (e.g. below the shape floor) refuses the whole artifact", async () => {
    const refuse = (v: string) =>
      Promise.resolve(v === "v2" ? ({ v, detail: "below-shape-floor" } as const) : null);
    const p: PinPolicy = {
      pins: [
        { v: "v3", weight: 10 },
        { v: "v2", weight: 10 },
      ],
    };
    const failures = await admitPinPolicy(p, {
      resolver: storeResolver(store, TENANT),
      canPin: refuse,
    });
    expect(failures[0]).toMatchObject({ code: "KST_PIN_POLICY_INVALID", detail: "canpin-refused" });
  });
});

describe("resolvePinTarget — deterministic weighted routing", () => {
  it("null policy always resolves the default pin, no policyRef", async () => {
    const t = await resolvePinTarget("req-1", null, "vCur");
    expect(t).toEqual({ v: "vCur", source: "default" });
  });

  it("a 100%-weight policy routes every request to the pin with provenance", async () => {
    const policy: PinPolicy = { pins: [{ v: "v2", weight: 100 }] };
    const policyRef = await policyRefOf(policy);
    for (const rid of ["a", "b", "c"]) {
      expect(await resolvePinTarget(rid, policy, "v1")).toEqual({
        v: "v2",
        source: "policy",
        policyRef,
      });
    }
  });

  it("a partial weight splits deterministically; the remainder bucket is the default pin", async () => {
    const policy: PinPolicy = { pins: [{ v: "v2", weight: 50 }] };
    const sources = new Set<string>();
    for (let i = 0; i < 64; i++) {
      const first = await resolvePinTarget(`req-${i}`, policy, "v1");
      const second = await resolvePinTarget(`req-${i}`, policy, "v1");
      expect(second).toEqual(first); // stable per requestId
      sources.add(first.source);
      if (first.source === "policy") expect(first.v).toBe("v2");
      else expect(first).toEqual({ v: "v1", source: "default" }); // remainder → default, no policyRef
    }
    expect(sources).toEqual(new Set(["policy", "default"])); // both buckets hit across 64 ids
  });

  it("re-keying by policyRef: the same requestId may land differently under a different policy", async () => {
    const p50: PinPolicy = { pins: [{ v: "v2", weight: 50 }] };
    const p50b: PinPolicy = { pins: [{ v: "v2", weight: 50 }], holds: ["v3"] };
    let differs = false;
    for (let i = 0; i < 64 && !differs; i++) {
      const a = await resolvePinTarget(`req-${i}`, p50, "v1");
      const b = await resolvePinTarget(`req-${i}`, p50b, "v1");
      differs = a.source !== b.source;
    }
    expect(differs).toBe(true); // bucket assignment is (requestId, policyRef)-keyed
  });
});

describe("storeResolver — the resolver seam", () => {
  it("resolves a published version to its artifact", async () => {
    const r = storeResolver(store, TENANT);
    expect((await r.resolve("v2")).artifact.v).toBe("v2");
  });

  it("an unknown version surfaces the store's coded KST_VERSION_NOT_FOUND", async () => {
    const r = storeResolver(store, TENANT);
    await expect(r.resolve("vGhost")).rejects.toBeInstanceOf(ArtifactStoreError);
  });
});

describe("FsArtifactStore pin-policy persistence", () => {
  it("publishPinPolicy is content-addressed and round-trips", async () => {
    const p: PinPolicy = { pins: [{ v: "v2", weight: 25 }], holds: ["v3"] };
    const ref = await store.publishPinPolicy(TENANT, p);
    expect(ref).toBe(await policyRefOf(p));
    expect(await store.getPinPolicy(TENANT, ref)).toEqual(p);
  });

  it("re-publish is idempotent; an unknown ref reads null (getActive precedent)", async () => {
    const p: PinPolicy = { pins: [{ v: "v2", weight: 25 }] };
    const ref1 = await store.publishPinPolicy(TENANT, p);
    const ref2 = await store.publishPinPolicy(TENANT, p);
    expect(ref1).toBe(ref2);
    expect(await store.getPinPolicy(TENANT, "0".repeat(CANONICAL_DIGEST_HEX_LENGTH))).toBeNull();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Resolver admission, fault-honest refusals,
// policy identity hardening.
// ─────────────────────────────────────────────────────────────────────────────

describe("storeResolver admission", () => {
  it("an INADMISSIBLE published artifact refuses at resolve (KST_PREVIEW_ARTIFACT_INVALID), not later at warm", async () => {
    await store.publish(inadmissibleAsset("vExposed"));
    const r = storeResolver(store, TENANT);
    await expect(r.resolve("vExposed")).rejects.toMatchObject({
      code: "KST_PREVIEW_ARTIFACT_INVALID",
    });
  });

  it("admitPinPolicy maps an inadmissible member to its own coded detail, not unknown-version", async () => {
    await store.publish(inadmissibleAsset("vExposed2"));
    const failures = await admitPinPolicy(
      { pins: [{ v: "vExposed2", weight: 10 }] },
      { resolver: storeResolver(store, TENANT), canPin: admitAll },
    );
    expect(failures[0]).toMatchObject({
      code: "KST_PIN_POLICY_INVALID",
      detail: "inadmissible-version",
    });
  });

  it("SYSTEM faults from the resolver propagate — never laundered into KST_PIN_POLICY_INVALID", async () => {
    const eacces = Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
    const broken = { resolve: () => Promise.reject(eacces) };
    await expect(
      admitPinPolicy({ pins: [{ v: "v2", weight: 10 }] }, { resolver: broken, canPin: admitAll }),
    ).rejects.toBe(eacces);
  });
});

describe("policy shape strictness + identity hardening", () => {
  const deps = () => ({ resolver: storeResolver(store, TENANT), canPin: admitAll });

  it("malformed shapes refuse coded (malformed-shape), never an uncoded TypeError", async () => {
    for (const bad of [
      null,
      42,
      { pins: null },
      { pins: [{ v: 7, weight: 10 }] },
      { pins: [{ v: "v2", weight: 10, extra: 1 }] },
      { pins: [{ v: "v2", weight: 10 }], holds: [3] },
      { pins: [{ v: "v2", weight: 10 }], extra: true },
    ]) {
      const failures = await admitPinPolicy(bad, deps());
      expect(failures[0]).toMatchObject({
        code: "KST_PIN_POLICY_INVALID",
        detail: "malformed-shape",
      });
    }
  });

  it("an own __proto__ key changes identity instead of vanishing (no hash collision)", async () => {
    const clean: PinPolicy = { pins: [{ v: "v2", weight: 10 }] };
    const hostile = JSON.parse(
      '{"pins":[{"v":"v2","weight":10}],"__proto__":{"polluted":1}}',
    ) as PinPolicy;
    expect(await policyRefOf(hostile)).not.toBe(await policyRefOf(clean));
    expect(({} as Record<string, unknown>).polluted).toBeUndefined(); // and no pollution
  });

  it("publishPinPolicy hashes and writes ONE snapshot — a mutating getter cannot split ref from bytes", async () => {
    let reads = 0;
    const shifty = {
      get pins() {
        reads += 1;
        return reads === 1 ? [{ v: "v2", weight: 5 }] : [{ v: "v3", weight: 5 }];
      },
    } as unknown as PinPolicy;
    const ref = await store.publishPinPolicy(TENANT, shifty);
    const back = await store.getPinPolicy(TENANT, ref);
    expect(back).toEqual({ pins: [{ v: "v2", weight: 5 }] }); // the FIRST snapshot
    expect(await policyRefOf(back!)).toBe(ref); // and bytes still hash to the ref
  });

  it("getPinPolicy verifies content against the ref — a corrupted file refuses loudly", async () => {
    const p: PinPolicy = { pins: [{ v: "v2", weight: 25 }] };
    const ref = await store.publishPinPolicy(TENANT, p);
    const { writeFile } = await import("node:fs/promises");
    await writeFile(
      join(root, TENANT, "pin-policy", `${ref}.json`),
      '{"pins":[{"v":"v3","weight":25}]}',
      "utf8",
    );
    await expect(store.getPinPolicy(TENANT, ref)).rejects.toThrow(/mismatch/);
  });
});

describe("routing golden vector (delimiter + bucket math frozen)", () => {
  it("fixed inputs route identically forever — blake3(requestId ':' policyRef) mod 100", async () => {
    const policy: PinPolicy = { pins: [{ v: "v2", weight: 50 }] };
    const got = await Promise.all(
      ["req-0", "req-1", "req-2", "req-3", "req-4", "req-5", "req-6", "req-7"].map(async (rid) => {
        const t = await resolvePinTarget(rid, policy, "v1");
        return `${rid}:${t.v}`;
      }),
    );
    // Golden — regenerate ONLY on a deliberate, recorded routing-identity change.
    expect(got).toEqual([
      "req-0:v2",
      "req-1:v2",
      "req-2:v2",
      "req-3:v1",
      "req-4:v2",
      "req-5:v2",
      "req-6:v1",
      "req-7:v2",
    ]);
  });
});

describe("self-consistent identity + strict refs", () => {
  it("mutating an unfrozen policy between resolutions cannot split ref from routing (WeakMap attack dead)", async () => {
    const mutable: { pins: { v: string; weight: number }[] } = { pins: [{ v: "v2", weight: 100 }] };
    const first = await resolvePinTarget("req-A", mutable as PinPolicy, "v1");
    expect(first).toMatchObject({ v: "v2", source: "policy" });

    mutable.pins = [{ v: "v3", weight: 100 }]; // the reviewer's replay
    const second = await resolvePinTarget("req-A", mutable as PinPolicy, "v1");
    expect(second.v).toBe("v3");
    // The recorded ref MUST be the ref of what actually routed — the mutated content.
    expect(second.policyRef).toBe(await policyRefOf({ pins: [{ v: "v3", weight: 100 }] }));
    expect(second.policyRef).not.toBe(first.policyRef);
  });

  it("a FROZEN policy (the parsePinPolicy product) rides the cached path deterministically", async () => {
    const frozen = parsePinPolicy({ pins: [{ v: "v2", weight: 100 }] });
    expect(frozen).not.toBeNull();
    const a = await resolvePinTarget("req-B", frozen!, "v1");
    const b = await resolvePinTarget("req-B", frozen!, "v1");
    expect(a).toEqual(b);
    expect(a.policyRef).toBe(await policyRefOf(frozen!));
  });

  it("a structurally malformed policy at resolution fails CLOSED, never routes", async () => {
    await expect(
      resolvePinTarget("req-C", { pins: null } as unknown as PinPolicy, "v1"),
    ).rejects.toThrow(/malformed/);
  });

  it("empty or path-hostile version refs are malformed-shape, not an uncoded store error", async () => {
    const deps = { resolver: storeResolver(store, TENANT), canPin: admitAll };
    for (const v of ["", "a/b", "..", "a\\b"]) {
      const failures = await admitPinPolicy({ pins: [{ v, weight: 10 }] }, deps);
      expect(failures[0]).toMatchObject({
        code: "KST_PIN_POLICY_INVALID",
        detail: "malformed-shape",
      });
    }
    const holdFailures = await admitPinPolicy(
      { pins: [{ v: "v2", weight: 10 }], holds: [""] },
      deps,
    );
    expect(holdFailures[0]).toMatchObject({
      code: "KST_PIN_POLICY_INVALID",
      detail: "malformed-shape",
    });
  });

  it("refusals carry the house fault axis", async () => {
    const failures = await admitPinPolicy(null, {
      resolver: storeResolver(store, TENANT),
      canPin: admitAll,
    });
    expect(failures[0]).toMatchObject({ code: "KST_PIN_POLICY_INVALID", fault: "system" });
  });
});
