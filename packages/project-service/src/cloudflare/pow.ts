/**
 * Cloudflare's temporary-account proof-of-work, ported from wrangler@4.158.0 (`solvePow`,
 * `encodeCheckpoints`, `solveChallenge` and the challenge checks of `requestPowSolution`), with
 * `@noble/hashes`' synchronous SHA-256 in place of `node:crypto`: the guest has no native hash, and
 * `crypto.subtle` awaited per hash takes ten times as long. The solve runs in its own Worker thread
 * (`solveChallengeOffThread`), so the thread that asked keeps serving through the 2 s chain.
 */
import { Worker } from "node:worker_threads";
import { sha256 } from "@karst/crypto/sha2";

/** wrangler's bound on `k * g`. */
export const POW_MAX_ITERATIONS = 64e6;

/** `POST /provisioning/previews/challenge`'s `result`. */
export interface PowChallenge {
  readonly challengeToken: string;
  /** 32 bytes, base64url. */
  readonly seed: string;
  /** Checkpoints after the first. */
  readonly k: number;
  /** Hashes between two checkpoints. */
  readonly g: number;
}

/** The previews request's `challengeToken` and `solution`. */
export interface PowSolution {
  readonly challengeToken: string;
  readonly solution: { readonly checkpoints: string };
}

/** Whether this solver takes `challenge`: wrangler's check before it solves. */
export function supportedChallenge(challenge: PowChallenge): boolean {
  const { k, g, seed } = challenge;
  return !(
    !Number.isInteger(k) ||
    !Number.isInteger(g) ||
    k <= 0 ||
    g <= 0 ||
    k * g > POW_MAX_ITERATIONS ||
    Buffer.from(seed, "base64url").length !== 32
  );
}

export function solvePow(seed: Uint8Array, k: number, g: number): Uint8Array[] {
  const checkpoints = new Array<Uint8Array>(k + 1);
  let h = sha256(seed);
  checkpoints[0] = h;
  for (let j = 0; j < k; j++) {
    for (let i = 0; i < g; i++) {
      h = sha256(h);
    }
    checkpoints[j + 1] = h;
  }
  return checkpoints;
}

export function encodeCheckpoints(checkpoints: readonly Uint8Array[]): string {
  return Buffer.concat(checkpoints).toString("base64");
}

export function solveChallenge(challenge: PowChallenge): PowSolution {
  const checkpoints = solvePow(Buffer.from(challenge.seed, "base64url"), challenge.k, challenge.g);
  return {
    challengeToken: challenge.challengeToken,
    solution: { checkpoints: encodeCheckpoints(checkpoints) },
  };
}

/**
 * The solver's Worker entry. Source-tree execution starts the TypeScript entry through tsx, as
 * `clientTransformWorkerLaunch` does; the release starts its bundled `cloudflare-pow-worker.js`.
 */
function powWorkerLaunch(): Readonly<{ url: URL; execArgv?: string[] }> {
  const fromTypeScript = import.meta.url.endsWith(".ts");
  const url = new URL(
    fromTypeScript ? "./pow-worker.ts" : "./cloudflare-pow-worker.js",
    import.meta.url,
  );
  return fromTypeScript ? { url, execArgv: ["--import", import.meta.resolve("tsx")] } : { url };
}

/** Solves `challenge` in a Worker thread of its own, which ends with the answer. */
export function solveChallengeOffThread(challenge: PowChallenge): Promise<PowSolution> {
  const launch = powWorkerLaunch();
  const worker = new Worker(launch.url, {
    name: "karst-cloudflare-pow",
    workerData: challenge,
    ...(launch.execArgv === undefined ? {} : { execArgv: launch.execArgv }),
  });
  return new Promise<PowSolution>((resolve, reject) => {
    worker.once("message", (solution: PowSolution) => {
      resolve(solution);
      void worker.terminate();
    });
    worker.once("error", reject);
    worker.once("exit", (code) => {
      reject(new Error(`the proof-of-work Worker exited with code ${String(code)}`));
    });
  });
}
