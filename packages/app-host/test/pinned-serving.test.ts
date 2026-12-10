import type { PgClient } from "../src/write-stage.js";
/** Pinned-serving conformance: HTTP policy, request provenance and drain. */
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { Signature } from "@karst/nf-effects";
import { nativeModuleFields, nativeModuleProjection } from "./fixtures/native-module.js";
import { applicationDatabasePortForClient } from "./fixtures/application-database-port.js";
import { TEST_EMITTER_ABI } from "./fixtures/test-emitter-abi.js";

import {
  FsArtifactStore,
  PinSetFullError,
  REQUEST_RECORD_COLUMNS,
  resolvePinTarget,
  ServerHost,
  ServingState,
  type HostConfig,
  type RouteEntry,
  type VersionArtifact,
} from "@karst/app-host";

const TENANT = "acme";
const TOKEN = "shared-bearer-secret";

const sig = (name: string, effects: Signature["effects"] = []): Signature => ({ name, effects });

// ── native module fixtures (echo served v; drainFn holds until the test releases it) ──

const pinModule = (v: string): string => `
import { existsSync, writeFileSync } from "node:fs";
export function who() { return { served: ${JSON.stringify(v)} }; }
export async function drainFn(args) {
  if (args && typeof args.signalDir === "string") {
    writeFileSync(args.signalDir + "/entered", ${JSON.stringify(v)});
    while (!existsSync(args.signalDir + "/release")) await new Promise((resolve) => setTimeout(resolve, 5));
  }
  return { served: ${JSON.stringify(v)}, drained: true };
}
`;

const pinRoutes = (): RouteEntry[] => [
  {
    path: "who",
    handler: { kind: "module", module: "module.js", export: "who", id: "who" },
    envelope: sig("who"),
    ...nativeModuleProjection(),
  },
  {
    path: "drainFn",
    handler: { kind: "module", module: "module.js", export: "drainFn", id: "drainFn" },
    envelope: sig("drainFn"),
    ...nativeModuleProjection(["args"]),
  },
];

/**
 * Stateful module-level counter — proof that re-materialize resets module state.
 * Per-version `served` tag so a broken NO-OP reactivate (still on v2, whose fresh
 * counter is coincidentally also 1) cannot masquerade as v1's generation reset.
 */
const statefulBumpModule = (v: string): string => `
let n = 0;
export function bump() { return { served: ${JSON.stringify(v)}, n: ++n }; }
`;

const bumpRoutes = (): RouteEntry[] => [
  {
    path: "bump",
    handler: { kind: "module", module: "module.js", export: "bump", id: "bump" },
    envelope: sig("bump"),
    ...nativeModuleProjection(),
  },
];

function artifact(v: string, routes: RouteEntry[], moduleSource: string): VersionArtifact {
  return {
    v,
    tenantId: TENANT,
    emitterAbi: TEST_EMITTER_ABI,
    routes,
    ...nativeModuleFields(
      moduleSource,
      routes.flatMap((route) => (route.handler.kind === "module" ? [route.handler.export] : [])),
    ),
    nfProto: new Uint8Array([1, 2, 3]),
  };
}

// ── local host harness (mirror host.e2e.test.ts — no shared builder) ─────────

interface Harness {
  host: ServerHost;
  port: number;
  writes: Array<{ entity: string; op: string; values: Record<string, unknown> }>;
  recorded: Array<{ text: string; values: readonly unknown[] }>;
  releaseGate: () => void;
  /** True once a gated module has entered the test drain gate — predicate for waitFor. */
  gateEntered: () => boolean;
}

interface Resp {
  status: number;
  body: any;
}

let root: string;
let store: FsArtifactStore;
const openHosts: ServerHost[] = [];

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "svh-pinned-"));
  store = new FsArtifactStore(root);
});

afterEach(async () => {
  for (const h of openHosts.splice(0)) await h.close();
  await rm(root, { recursive: true, force: true });
});

async function makeHost(overrides: Partial<HostConfig> = {}): Promise<Harness> {
  const writes: Harness["writes"] = [];
  const recorded: Harness["recorded"] = [];
  let releaseGate: () => void = () => {};
  let gateEntered = false;
  const gate = new Promise<void>((r) => (releaseGate = r));

  const pgClient: PgClient = {
    async query(text, values) {
      recorded.push({ text, values: values ?? [] });
      return { rows: [] };
    },
  };

  const host = new ServerHost({
    tenantId: TENANT,
    artifactRoot: root,
    port: 0,
    pg: { host: "127.0.0.1", port: 5432, user: "u", password: "p", database: "d" },
    authToken: TOKEN,
    budgets: { allocPerRequest: 0, residueDeadlineMs: 2000 },
    applicationDatabasePort:
      overrides.applicationDatabasePort ?? applicationDatabasePortForClient(pgClient),
    ctxCaps: {
      gate: () => {
        gateEntered = true;
        return gate;
      },
    },
    ...overrides,
  });
  openHosts.push(host);
  await host.listen();
  return { host, port: host.port(), writes, recorded, releaseGate, gateEntered: () => gateEntered };
}

async function pinHost(overrides: Partial<HostConfig> = {}): Promise<Harness> {
  const h = await makeHost({ pinPolicyEnabled: true, ...overrides });
  await store.publish(artifact("v1", pinRoutes(), pinModule("v1")));
  await store.publish(artifact("v2", pinRoutes(), pinModule("v2")));
  await h.host.activate("v1");
  return h;
}

async function post(
  port: number,
  path: string,
  args: unknown,
  opts: { token?: string | null; headers?: Record<string, string> } = {},
): Promise<Resp> {
  const token = opts.token === undefined ? TOKEN : opts.token;
  const headers: Record<string, string> = {
    "content-type": "application/json",
    ...opts.headers,
  };
  if (token !== null) headers.authorization = `Bearer ${token}`;
  const res = await fetch(`http://127.0.0.1:${port}${path}`, {
    method: "POST",
    headers,
    body: JSON.stringify(args),
  });
  const text = await res.text();
  return { status: res.status, body: text === "" ? undefined : JSON.parse(text) };
}

async function postPlatform(
  port: number,
  body: unknown,
  key: string | null = TOKEN,
): Promise<Resp> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (key !== null) headers["x-api-key"] = key;
  const res = await fetch(`http://127.0.0.1:${port}/platform/pin-policy`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text === "" ? undefined : JSON.parse(text) };
}

/** Latest host-appended request_records row for a route (bound values align to REQUEST_RECORD_COLUMNS). */
function lastRecordForRoute(h: Harness, route: string): readonly unknown[] | undefined {
  const routeCol = REQUEST_RECORD_COLUMNS.indexOf("route");
  for (let i = h.recorded.length - 1; i >= 0; i--) {
    const rec = h.recorded[i]!;
    if (
      (rec.text.includes("karst.request_records") ||
        /"karst"\."request_records"/i.test(rec.text)) &&
      rec.values[routeCol] === route
    ) {
      return rec.values;
    }
  }
  return undefined;
}

function pinOf(row: readonly unknown[]): Record<string, unknown> {
  const pinCol = REQUEST_RECORD_COLUMNS.indexOf("pin");
  return JSON.parse(row[pinCol] as string) as Record<string, unknown>;
}

function vOf(row: readonly unknown[]): string {
  return row[REQUEST_RECORD_COLUMNS.indexOf("v")] as string;
}

/** Assert RequestPin shape: exact keys for source, `p` always absent. */
function expectExactPin(
  pin: Record<string, unknown>,
  expected:
    | { source: "default" }
    | { source: "policy"; policyRef: string }
    | { source: "operator" },
): void {
  expect(pin).toEqual(expected);
  expect(pin).not.toHaveProperty("p");
  if (expected.source === "default" || expected.source === "operator") {
    expect(pin).not.toHaveProperty("policyRef");
  }
}

/** Poll until predicate is true (no fixed sleeps for park detection). */
async function waitFor(
  predicate: () => boolean,
  opts: { timeoutMs?: number; intervalMs?: number; label?: string } = {},
): Promise<void> {
  const timeoutMs = opts.timeoutMs ?? 2000;
  const intervalMs = opts.intervalMs ?? 5;
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error(
        `waitFor timed out after ${timeoutMs}ms${opts.label ? `: ${opts.label}` : ""}`,
      );
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
}

// ═══════════════════════════════════════════════════════════════════════════════

describe("pinned-serving", () => {
  // ── Default-pin stability under concurrent advance ────────────────────────
  describe("1. default-pin stability under concurrent advance", () => {
    it("request enters on v1; activate(v2) mid-flight; request completes on v1", async () => {
      // Sharpens contract-#8 drain into the explicit family member: the pinned
      // version is frozen for the request's lifetime even as current advances.
      const h = await makeHost();
      await store.publish(artifact("v1", pinRoutes(), pinModule("v1")));
      // v2 drops drainFn, so after the drain no new request can reach v1's route.
      await store.publish(
        artifact("v2", [pinRoutes()[0]!], `export function who() { return { served: "v2" }; }`),
      );
      await h.host.activate("v1");

      // The handler holds until released, so activate(v2) runs while the request is pinned on v1.
      // Fixed sleeps let activate(v2) run first, or the hold end first, under full-lane load.
      const signalDir = mkdtempSync(join(tmpdir(), "pinned-serving-drain-"));
      const inFlight = post(h.port, "/drainFn", { signalDir });
      const deadline = Date.now() + 10_000;
      while (!existsSync(join(signalDir, "entered"))) {
        if (Date.now() > deadline) throw new Error("drainFn never entered");
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      expect(readFileSync(join(signalDir, "entered"), "utf8")).toBe("v1");

      try {
        await h.host.activate("v2");

        // New pins serve v2 while the in-flight hold remains on v1.
        const fresh = await post(h.port, "/who", {});
        expect(fresh.status).toBe(200);
        expect(fresh.body.value.served).toBe("v2");
        expect(h.host.livePinSet().current).toBe("v2");
        expect(h.host.livePinSet().draining).toContain("v1");
      } finally {
        writeFileSync(join(signalDir, "release"), "");
      }
      const drained = await inFlight;
      await rm(signalDir, { recursive: true, force: true });
      expect(drained.status).toBe(200);
      expect(drained.body.value.served).toBe("v1");
      expect(drained.body.value.drained).toBe(true);

      // Record provenance for the drained request still names v1 (not the new current).
      const row = lastRecordForRoute(h, "drainFn");
      expect(row).toBeDefined();
      expect(vOf(row!)).toBe("v1");
      expectExactPin(pinOf(row!), { source: "default" });

      // v1 retired with its drain; v2 has no drainFn route.
      const gone = await post(h.port, "/drainFn", {});
      expect(gone.status).toBe(404);
    });
  });

  // ── Policy honored / refused at full W / drain under load ─────────────────
  describe("2. policy honored / refused-coded at full W / drain under load", () => {
    it("weighted policy: 50/50 distribution + remainder→default provenance + resolvePinTarget determinism", async () => {
      // (a) Distribution — both pins appear; every served v ∈ {v1,v2}; policy provenance.
      const h = await pinHost();
      const applied = await postPlatform(h.port, {
        policy: {
          pins: [
            { v: "v1", weight: 50 },
            { v: "v2", weight: 50 },
          ],
        },
      });
      expect(applied.status).toBe(200);
      expect(applied.body.ok).toBe(true);
      const ref = applied.body.value.policyRef as string;
      expect(ref).toMatch(new RegExp(`^[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}$`));

      const served = new Set<string>();
      for (let i = 0; i < 50; i++) {
        const r = await post(h.port, "/who", {});
        expect(r.status).toBe(200);
        const v = r.body.value.served as string;
        expect(["v1", "v2"]).toContain(v);
        served.add(v);
        const row = lastRecordForRoute(h, "who");
        expect(row).toBeDefined();
        expect(vOf(row!)).toBe(v);
        expectExactPin(pinOf(row!), { source: "policy", policyRef: ref });
      }
      // Kills always-first / ignore-weights-to-one implementations.
      expect(served.has("v1")).toBe(true);
      expect(served.has("v2")).toBe(true);

      // (b) Remainder→default: weight-30 on v2, remainder 70 → default v1.
      const h2 = await pinHost();
      const applied2 = await postPlatform(h2.port, {
        policy: { pins: [{ v: "v2", weight: 30 }] },
      });
      expect(applied2.status).toBe(200);
      const ref2 = applied2.body.value.policyRef as string;

      let sawPolicyV2 = false;
      let sawDefaultV1 = false;
      for (let i = 0; i < 50; i++) {
        const r = await post(h2.port, "/who", {});
        expect(r.status).toBe(200);
        const v = r.body.value.served as string;
        const row = lastRecordForRoute(h2, "who");
        expect(row).toBeDefined();
        expect(vOf(row!)).toBe(v);
        const pin = pinOf(row!);
        if (v === "v2") {
          expectExactPin(pin, { source: "policy", policyRef: ref2 });
          sawPolicyV2 = true;
        } else {
          expect(v).toBe("v1");
          expectExactPin(pin, { source: "default" });
          sawDefaultV1 = true;
        }
      }
      expect(sawPolicyV2).toBe(true);
      expect(sawDefaultV1).toBe(true);

      // (c) Per-request determinism is pinned in pin-policy.test.ts.
      const policy30 = { pins: [{ v: "v2", weight: 30 }] };
      // (d) Weight PROPORTION honored (kills a weight-IGNORING router — fixed-cutoff or
      // parity — which routes ~50% to v2 under ANY policy). NOTE: changing the weights also
      // changes the content-addressed policyRef (the hash seed), so we CANNOT isolate weight
      // by comparing the same id across two policies (that id would route differently just
      // from the seed change). Instead observe the ACTUAL routing PROPORTION for each policy
      // independently: the declared weight sets the cutoff, so a 30/70 policy must route a
      // meaningfully SMALLER fraction to v2 than a 50/50 one. A weight-ignoring router gives
      // ~equal fractions and fails the ordering below.
      const policy50 = { pins: [{ v: "v2", weight: 50 }] };
      const v2Fraction = async (policy: {
        pins: { v: string; weight: number }[];
      }): Promise<number> => {
        const N = 300;
        let v2 = 0;
        for (let i = 0; i < N; i++) {
          if ((await resolvePinTarget(`req-frac-${i}`, policy, "v1")).v === "v2") v2 += 1;
        }
        return v2 / N;
      };
      const frac30 = await v2Fraction(policy30);
      const frac50 = await v2Fraction(policy50);
      expect(frac30).toBeGreaterThan(0.2);
      expect(frac30).toBeLessThan(0.4);
      expect(frac50).toBeGreaterThan(0.4);
      expect(frac50).toBeLessThan(0.6);
      // The load-bearing weight-sensitivity assertion: the smaller declared weight routes a
      // materially smaller share to v2 (true gap ≈ 0.2; a weight-ignoring router gives ≈ 0).
      expect(frac50 - frac30).toBeGreaterThan(0.08);
    });

    it("adversarial: applyPolicy past W refuses KST_PIN_SET_FULL with prior holds INTACT (all-or-nothing)", async () => {
      // ServingState-level: fill W with current + one committed policy hold,
      // then transactionally request a wider policy. Ordinary activation is
      // independently capped by the server-module live-worker policy, so an
      // over-width live set is no longer a legal way to construct this proof.
      await store.publish(artifact("v1", pinRoutes(), pinModule("v1")));
      await store.publish(artifact("v2", pinRoutes(), pinModule("v2")));
      await store.publish(artifact("v3", pinRoutes(), pinModule("v3")));

      const s = new ServingState(store, TENANT, { width: 2 });
      await s.activate("v1");
      await s.applyPolicy(["v2"]);
      expect(s.liveSet()).toEqual({ current: "v1", draining: [], policy: ["v2"] });

      let err: unknown;
      try {
        await s.applyPolicy(["v2", "v3"]); // resulting {v1,v2,v3}=3 > 2
      } catch (e) {
        err = e;
      }
      expect(err).toBeInstanceOf(PinSetFullError);
      expect((err as PinSetFullError).code).toBe("KST_PIN_SET_FULL");
      expect((err as PinSetFullError).fault).toBe("system");
      expect((err as PinSetFullError).name).toBe("PinSetFullError");
      // Prior hold survives, current is untouched, and the refused
      // candidate never enters any live-set classification.
      expect(s.liveSet()).toEqual({ current: "v1", draining: [], policy: ["v2"] });
      expect(s.isLive("v3")).toBe(false);

      // Host-level mount: width refusal leaves committed policy intact + v3 never leaks.
      const h = await pinHost({ livePinWidth: 2 });
      await store.publish(artifact("v3", pinRoutes(), pinModule("v3")));
      const ok = await postPlatform(h.port, { policy: { pins: [{ v: "v2", weight: 100 }] } });
      expect(ok.status).toBe(200);
      const over = await postPlatform(h.port, {
        policy: {
          pins: [
            { v: "v2", weight: 50 },
            { v: "v3", weight: 50 },
          ],
        },
      });
      expect(over.status).toBe(400);
      expect(over.body).toMatchObject({ ok: false, code: "KST_PIN_SET_FULL", fault: "system" });
      // Complete live set deep-equals expected; v3 absent from every classification.
      expect(h.host.livePinSet()).toEqual({ current: "v1", draining: [], policy: ["v2"] });
      const classifications = [
        h.host.livePinSet().current,
        ...h.host.livePinSet().draining,
        ...h.host.livePinSet().policy,
      ];
      expect(classifications).not.toContain("v3");
      expect((await post(h.port, "/who", {})).body.value.served).toBe("v2");
    });

    it("drain under load: hold release retires only at count 0; re-materialize resets compartment state", async () => {
      await store.publish(artifact("v1", pinRoutes(), pinModule("v1")));
      await store.publish(artifact("v2", pinRoutes(), pinModule("v2")));

      const s = new ServingState(store, TENANT);
      const retired: string[] = [];
      s.onRetire((v) => {
        retired.push(v);
      });

      // Fresh identity each materialize — pinning must not strengthen module-state lifetime.
      const instances: VersionArtifact[] = [];
      const counting = async (v: string) => {
        const resolved = await store.getImage(TENANT, v);
        const base = resolved.artifact;
        const fresh: VersionArtifact = {
          ...base,
          residue: base.residue.map((r) => ({ ...r })),
          nfProto: new Uint8Array(base.nfProto),
        };
        instances.push(fresh);
        return {
          artifact: fresh,
          releaseImageId: resolved.releaseImageId,
          materialize: async () => {},
        };
      };

      await s.activate("v1", counting);
      await s.warm("v2", counting);
      s.setPolicyHolds(["v2"]);
      const held = s.pinTo("v2");
      expect(held.v).toBe("v2");
      expect(s.inflight("v2")).toBe(1);
      const artWhileHeld = held.artifact;

      // Release the policy hold while count > 0 — must NOT retire (pin lifetime wins).
      s.setPolicyHolds([]);
      expect(retired).not.toContain("v2");
      expect(s.isLive("v2")).toBe(true);
      expect(s.inflight("v2")).toBe(1);

      // Last release at count 0 → retire + onRetire fires; slot deleted.
      held.release();
      expect(retired).toContain("v2");
      expect(s.isLive("v2")).toBe(false);
      expect(s.inflight("v2")).toBe(0);

      // Re-materialize yields a DISTINCT instance (module state reset — disposal not strengthened).
      const before = instances.length;
      await s.warm("v2", counting);
      expect(instances.length).toBe(before + 1);
      const reheld = s.pinTo("v2");
      expect(reheld.artifact).not.toBe(artWhileHeld);
      expect(reheld.artifact.v).toBe("v2");
      reheld.release();

      // HOST-level disposal proof: stateful module `let n` resets after retire + re-activate.
      // Mirror host.e2e:399. Per-version `served` tag + current-pointer assertions so a
      // broken NO-OP reactivate (staying on v2, whose fresh counter is coincidentally 1)
      // cannot masquerade as v1's reset.
      const bumpRoot = await mkdtemp(join(root, "bump-"));
      const bumpStore = new FsArtifactStore(bumpRoot);
      const h = await makeHost({ artifactRoot: bumpRoot });
      await bumpStore.publish(artifact("v1", bumpRoutes(), statefulBumpModule("v1")));
      await bumpStore.publish(artifact("v2", bumpRoutes(), statefulBumpModule("v2")));
      await h.host.activate("v1");

      const b1 = await post(h.port, "/bump", {});
      expect(b1.status).toBe(200);
      expect(b1.body.value.served).toBe("v1");
      expect(b1.body.value.n).toBe(1);
      const b2 = await post(h.port, "/bump", {});
      expect(b2.status).toBe(200);
      expect(b2.body.value.n).toBe(2);

      // Swap away with no inflight on v1 → v1 retires at count 0.
      await h.host.activate("v2");
      expect(h.host.livePinSet().current).toBe("v2");
      expect(h.host.livePinSet().draining).not.toContain("v1");
      // v2 serves its OWN fresh compartment (n=1, served v2) — independent of v1's counter,
      // so v1's re-activate result below cannot be v2 coincidentally reading 1.
      const bv2 = await post(h.port, "/bump", {});
      expect(bv2.body.value.served).toBe("v2");
      expect(bv2.body.value.n).toBe(1);

      // Re-activate v1 → fresh compartment; module `let n` must reset (not continue at 3).
      await h.host.activate("v1");
      expect(h.host.livePinSet().current).toBe("v1"); // reactivate is NOT a no-op
      const b3 = await post(h.port, "/bump", {});
      expect(b3.status).toBe(200);
      expect(b3.body.value.served).toBe("v1"); // genuinely v1 (not v2 masquerading)
      expect(b3.body.value.n).toBe(1); // NOT 3 — compartment let reset post-retire
    });

    it("holds canary slot: warm+live+unrouted incl. the remainder bucket", async () => {
      // Holds = warm-only, kept LIVE, NO traffic routed — NOT EVEN the remainder bucket.
      // weight 60 on v1 leaves a 40-point remainder → default (also v1); a broken router
      // that routed remainder traffic to the hold v2 would be caught here (100% would not).
      const h = await pinHost();
      const applied = await postPlatform(h.port, {
        policy: { pins: [{ v: "v1", weight: 60 }], holds: ["v2"] },
      });
      expect(applied.status).toBe(200);
      expect(applied.body.ok).toBe(true);
      // v2 among policy/live; not retired.
      expect(h.host.livePinSet().policy).toContain("v2");
      expect(h.host.livePinSet().current).toBe("v1");
      expect(h.host.livePinSet().draining).not.toContain("v2");

      // Fire enough that both the 60% pin bucket AND the 40% remainder are exercised; every
      // request serves v1 (pin or remainder→default), NEVER the hold v2.
      const seenSources = new Set<string>();
      for (let i = 0; i < 60; i++) {
        const r = await post(h.port, "/who", {});
        expect(r.status).toBe(200);
        expect(r.body.value.served).toBe("v1"); // never v2 — hold is unrouted
        const row = lastRecordForRoute(h, "who");
        seenSources.add(pinOf(row!).source as string);
      }
      // Both provenance buckets appear — proving the remainder path was actually exercised
      // (policy pin v1 AND remainder→default v1), and neither routed to the hold.
      expect(seenSources.has("policy")).toBe(true);
      expect(seenSources.has("default")).toBe(true);
      // v2 stays live afterward (canary/rollback slot).
      expect(h.host.livePinSet().policy).toContain("v2");
    });
  });

  // ── adversarial ────────────────────────────────────────────────────────
  describe("an environment apply under an applied policy", () => {
    const NAME = "KARST_PINNED_ENV_APPLY";
    const envModule = (v: string): string =>
      `export function who() { return { served: ${JSON.stringify(v)}, value: process.env.${NAME} ?? null }; }\n` +
      "export function drainFn() { return null; }\n";
    afterEach(() => {
      delete process.env[NAME];
    });

    it("applies the policy again: the policy-held image the apply retired serves the next policy-routed request on the new value", async () => {
      process.env[NAME] = "sk_test_value_0";
      const h = await makeHost({ pinPolicyEnabled: true });
      await store.publish(artifact("v1", pinRoutes(), envModule("v1")));
      await store.publish(artifact("v2", pinRoutes(), envModule("v2")));
      await h.host.activate("v1");
      // Every request routes to v2, which the policy holds beside the current v1.
      const applied = await postPlatform(h.port, { policy: { pins: [{ v: "v2", weight: 100 }] } });
      expect(applied.status).toBe(200);
      const ref = applied.body.value.policyRef as string;
      expect((await post(h.port, "/who", {})).body.value).toEqual({
        served: "v2",
        value: "sk_test_value_0",
      });
      const held = { current: "v1", draining: [], policy: ["v2"] };
      expect(h.host.livePinSet()).toEqual(held);
      // The apply replaces v1's generation and retires v2's whole; nothing applies the policy
      // by hand afterwards.
      await expect(
        h.host.applyEnvironment({ changes: [[NAME, "sk_test_value_1"]], names: [NAME] }),
      ).resolves.toEqual({ outcome: "generation", serverSide: expect.any(String) });
      expect(h.host.livePinSet()).toEqual(held);
      const next = await post(h.port, "/who", {});
      expect(next.status).toBe(200);
      expect(next.body.value).toEqual({ served: "v2", value: "sk_test_value_1" });
      expectExactPin(pinOf(lastRecordForRoute(h, "who")!), { source: "policy", policyRef: ref });
    });
  });

  describe("3. adversarial — no tenant input is ever read for version selection", () => {
    it("x-karst-version, ?v=, body pin and body v are ignored: every request serves default with source:default", async () => {
      // One host; each probe is a read that leaves the live set unchanged. The plain
      // request is the source:"default" provenance row.
      const h = await pinHost();
      const probes: ReadonlyArray<{
        readonly label: string;
        readonly path: string;
        readonly body: unknown;
        readonly headers?: Record<string, string>;
      }> = [
        { label: "no selector", path: "/who", body: {} },
        {
          label: "x-karst-version header",
          path: "/who",
          body: {},
          headers: { "x-karst-version": "v2" },
        },
        { label: "?v= query param", path: "/who?v=v2", body: {} },
        // F11: body `pin` and body `v` are each refused independently of the other.
        { label: "body pin alone", path: "/who", body: { pin: { v: "v2" } } },
        { label: "body v alone", path: "/who", body: { v: "v2" } },
      ];
      for (const probe of probes) {
        const recordedBefore = h.recorded.length;
        const r = await post(h.port, probe.path, probe.body, { headers: probe.headers });
        expect(r.status, probe.label).toBe(200);
        expect(r.body.value.served, probe.label).toBe("v1");
        const row = lastRecordForRoute(h, "who");
        expect(row, probe.label).toBeDefined();
        expect(h.recorded.length, probe.label).toBeGreaterThan(recordedBefore);
        expect(vOf(row!), probe.label).toBe("v1");
        expectExactPin(pinOf(row!), { source: "default" });
      }
      expect(h.host.livePinSet()).toEqual({ current: "v1", draining: [], policy: [] });
      const operatorKeyOnAuthoredRoute = await post(
        h.port,
        "/who",
        {},
        {
          token: null,
          headers: { "x-api-key": TOKEN },
        },
      );
      expect(operatorKeyOnAuthoredRoute.status).toBe(401);
      expect(operatorKeyOnAuthoredRoute.body).toEqual({
        ok: false,
        code: "UNAUTHORIZED",
        fault: "user",
      });
    });

    it("platform/pin-policy without the platform key: byte-pinned 401 posture", async () => {
      const h = await pinHost();
      const anon = await postPlatform(h.port, { policy: { pins: [] } }, null);
      expect(anon.status).toBe(401);
      expect(anon.body).toEqual({ ok: false, code: "UNAUTHORIZED", fault: "user" });
      const wrong = await postPlatform(h.port, { policy: { pins: [] } }, "wrong-key");
      expect(wrong.status).toBe(401);
      expect(wrong.body).toEqual({ ok: false, code: "UNAUTHORIZED", fault: "user" });
    });

    it("PIN_POLICY_ENABLED unset: mount absent-behaving (404/401)", async () => {
      // Flag OFF (default): pinPolicyEnabled unset — unpinned perimeter posture.
      const h = await makeHost();
      await store.publish(artifact("v1", pinRoutes(), pinModule("v1")));
      await h.host.activate("v1");

      const anon = await postPlatform(h.port, { policy: { pins: [] } }, null);
      expect(anon.status).toBe(401);
      expect(anon.body).toEqual({ ok: false, code: "UNAUTHORIZED", fault: "user" });
      // Keyed but flag off → x-api-key is not a general credential → uniform 401.
      const keyed = await postPlatform(h.port, { policy: { pins: [] } });
      expect(keyed.status).toBe(401);
      expect(keyed.body).toEqual({ ok: false, code: "UNAUTHORIZED", fault: "user" });
      // Bearer probe: route falls through as unknown path → 404 KST_SERVER_OPERATION_ROUTE_NOT_FOUND.
      const bearer = await post(h.port, "/platform/pin-policy", { policy: { pins: [] } });
      expect(bearer.status).toBe(404);
      expect(bearer.body.code).toBe("KST_SERVER_OPERATION_ROUTE_NOT_FOUND");
      const removedPush = await post(h.port, "/push", {});
      expect(removedPush.status).toBe(404);
      expect(removedPush.body.code).toBe("KST_SERVER_OPERATION_ROUTE_NOT_FOUND");
    });

    it("boot-refuse: pinPolicyEnabled:true with empty authToken throws at construction", () => {
      // Ctor-level assertion for direct embedders (host.e2e).
      expect(
        () =>
          new ServerHost({
            tenantId: TENANT,
            artifactRoot: root,
            port: 0,
            pg: { host: "127.0.0.1", port: 5432, user: "u", password: "p", database: "d" },
            authToken: "",
            budgets: { allocPerRequest: 0, residueDeadlineMs: 2000 },
            pinPolicyEnabled: true,
          }),
      ).toThrow(/authToken/);
    });
  });

  // ── Cold operator pin out-of-band ─────────────────────────────────────────
  describe("5. cold warm out-of-band", () => {
    it("tenant path on current never blocks while cold materialization is gated", async () => {
      // (i) Gate the REAL materialize path (store.get), not an injected warm seam.
      // (ii) Evict v2 first so operator pin must RE-materialize (not first-load only).
      await store.publish(artifact("v1", pinRoutes(), pinModule("v1")));
      await store.publish(artifact("v2", pinRoutes(), pinModule("v2")));

      let releaseV2!: () => void;
      const v2Gate = new Promise<void>((r) => {
        releaseV2 = r;
      });
      let v2MaterializeStarted = false;
      const gated = async (v: string) => {
        if (v === "v2") {
          v2MaterializeStarted = true;
          await v2Gate;
        }
        const resolved = await store.getImage(TENANT, v);
        return { ...resolved, materialize: async () => {} };
      };

      const s = new ServingState(store, TENANT);
      await s.activate("v1", gated);

      // Operator-equivalent cold warm of published-but-not-live v2 — parks on gate.
      const coldWarm = s.warm("v2", gated);
      await waitFor(() => v2MaterializeStarted, { label: "v2MaterializeStarted" });
      expect(v2MaterializeStarted).toBe(true);

      // Concurrent "tenant" pin on current completes WITHOUT waiting on the cold path.
      const tenantPin = s.pin();
      expect(tenantPin.v).toBe("v1");
      expect(s.inflight("v1")).toBe(1);
      tenantPin.release();

      releaseV2();
      await coldWarm;
      expect(s.isLive("v2")).toBe(true);
      expect(s.liveSet().current).toBe("v1"); // warm never flips current
    });
  });
});
