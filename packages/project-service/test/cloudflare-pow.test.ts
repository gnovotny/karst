// The temporary-account proof-of-work: the ported solver answers what wrangler's `createHash`
// chain answers, refuses what wrangler refuses, and solves in its own Worker thread.
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";

import {
  POW_MAX_ITERATIONS,
  solveChallenge,
  solveChallengeOffThread,
  supportedChallenge,
  type PowChallenge,
} from "../src/cloudflare/pow.js";

/** wrangler@4.158.0's `solvePow` and `encodeCheckpoints`, on `node:crypto`. */
function wranglerCheckpoints(seed: Buffer, k: number, g: number): string {
  const checkpoints: Buffer[] = [];
  let h = createHash("sha256").update(seed).digest();
  checkpoints.push(h);
  for (let j = 0; j < k; j++) {
    for (let i = 0; i < g; i++) h = createHash("sha256").update(h).digest();
    checkpoints.push(h);
  }
  return Buffer.concat(checkpoints).toString("base64");
}

/** A recorded challenge's shape: a 32-byte base64url seed, 100 checkpoints of 2,000 hashes. */
const CHALLENGE: PowChallenge = {
  challengeToken: "challenge-token-1",
  seed: Buffer.from(Array.from({ length: 32 }, (_, index) => index * 7)).toString("base64url"),
  k: 100,
  g: 2000,
};

describe("proof-of-work solver", () => {
  it("answers the checkpoints createHash gives, under the challenge's token", () => {
    const solved = solveChallenge(CHALLENGE);
    expect(solved.challengeToken).toBe("challenge-token-1");
    expect(solved.solution.checkpoints).toBe(
      wranglerCheckpoints(Buffer.from(CHALLENGE.seed, "base64url"), CHALLENGE.k, CHALLENGE.g),
    );
    // k + 1 checkpoints of 32 bytes.
    expect(Buffer.from(solved.solution.checkpoints, "base64")).toHaveLength(101 * 32);
  });

  it("takes only what wrangler takes", () => {
    expect(supportedChallenge(CHALLENGE)).toBe(true);
    for (const refused of [
      { ...CHALLENGE, k: 0 },
      { ...CHALLENGE, g: -1 },
      { ...CHALLENGE, k: 1.5 },
      { ...CHALLENGE, k: POW_MAX_ITERATIONS, g: 2 },
      { ...CHALLENGE, seed: Buffer.alloc(31).toString("base64url") },
    ])
      expect(supportedChallenge(refused), JSON.stringify(refused)).toBe(false);
  });

  it("solves in a Worker thread to the same answer", async () => {
    const small = { ...CHALLENGE, k: 4, g: 50 };
    await expect(solveChallengeOffThread(small)).resolves.toEqual(solveChallenge(small));
  });

  // The receipt's chain (k 1000, g 2000): @noble/hashes took 2.2 s on p14s; the bound is 2x.
  it.skipIf(process.env.KARST_RECORD_MEASUREMENTS !== "1")(
    "solves the 2,000,000-hash chain within 4.4 s",
    () => {
      const started = performance.now();
      solveChallenge({ ...CHALLENGE, k: 1000, g: 2000 });
      const elapsed = performance.now() - started;
      console.log(`proof-of-work k=1000 g=2000: ${elapsed.toFixed(0)} ms`);
      expect(elapsed).toBeLessThan(4400);
    },
  );
});
