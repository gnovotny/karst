// packages/solid-kernel/test/solid-ecosystem-diff.gate.test.ts — Karst-authored. The ecosystem probe as a CI gate.
// Runs only under SOLID_ECOSYSTEM_DIFF=1 (the solid-kernel CI job); needs tools/solid-ecosystem-diff installed. Three assertions or it is not the gate.
// The harness call is inside beforeAll on purpose: describe.skipIf still runs the suite factory (vitest 4).
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
const ENABLED = process.env.SOLID_ECOSYSTEM_DIFF === "1";
const REPO = fileURLToPath(new URL("../../..", import.meta.url));
describe.skipIf(!ENABLED)("solid-ecosystem-diff gate", () => {
  let out: any;
  // Serial build+run of both arms takes ~20s; the default 10s hook timeout has no margin.
  beforeAll(() => {
    out = JSON.parse(execFileSync(process.execPath, ["tools/solid-ecosystem-diff/gate.mjs", "--json"], { cwd: REPO, encoding: "utf8", maxBuffer: 64 << 20 }));
  }, 180_000);
  it("the stock arm is the pin (reconstructed and hash-verified)", () => expect(out.stockVerified).toBe(true));
  it("ran all 20 Router, Kobalte, Solid Primitives, and Floating UI steps in both arms", () => {
    // 20 includes 06b-dialog-escape, where Escape closes Kobalte's Dialog on both arms.
    expect(out.steps).toMatchObject({ stock: 20, fork: 20 });
  });
  it("fork vs stock: 0 divergences", () => expect(out.divergences.forkVsStock).toBe(0));
  it("liveness: node ids allocated inside third-party code (>= 100; stage 0 recorded 698)", () => expect(out.liveness.fork.nodeIds).toBeGreaterThanOrEqual(100));
  it("known-good baseline: every stock expectation holds", () => expect(out.baseline.stepsPassed).toBe(out.baseline.stepsTotal));
  it("known-good baseline: stock error log empty", () => expect(out.baseline.errors).toEqual([]));
});
