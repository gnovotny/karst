import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { availableParallelism, cpus, tmpdir, totalmem } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

import { build } from "esbuild";

import {
  assembleProfileReport,
  bindingOrder,
  type DeriveProjectHashingProfileReport,
  type ProfileBinding,
  type ProfileDeriveRound,
  type ProfileTimingRound,
  type ProfileWorkloadInput,
} from "./derive-project-hashing-core";
import type { ProfileDeriveInput, ProfileDeriveResult } from "./derive-project-hashing-worker";
import {
  SMALL_HASHING_PROFILE_ID,
  largeProfileSources,
  type ProfileProjectSource,
} from "../test/support/derive-project-profile-fixtures";

const execFileAsync = promisify(execFile);
const ENCODER = new TextEncoder();
const WARMUP_ROUNDS = 2;
const MEASURED_ROUNDS = 11;
const ISOLATED_PAYLOAD_COUNT = 50_000;
const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const REPORT_PATH = fileURLToPath(
  new URL("../.vitest-reports/derive-project-hashing-profile.json", import.meta.url),
);
const SMALL_MODULE_PATH = fileURLToPath(
  new URL("../test/support/derive-project-hashing-small.tsx", import.meta.url),
);

export interface ProfileWorker {
  readonly resolvedBinding: ProfileBinding;
  deriveOnce(input: ProfileDeriveInput): Promise<ProfileDeriveResult>;
  hashPayloadCorpus(payloads: readonly Uint8Array[]): Promise<number>;
}

function hashingAliasPlugin(binding: ProfileBinding) {
  const bindingPath = fileURLToPath(
    new URL(
      binding === "node" ? "../../crypto/src/node.ts" : "../../crypto/src/browser.ts",
      import.meta.url,
    ),
  );
  return {
    name: `derive-profile-hashing-${binding}`,
    setup(buildContext: {
      onResolve(options: { filter: RegExp }, callback: () => { path: string }): void;
    }) {
      buildContext.onResolve({ filter: /^@karst\/crypto$/ }, () => ({ path: bindingPath }));
    },
  };
}

async function buildWorker(
  binding: ProfileBinding,
  outputDirectory: string,
): Promise<ProfileWorker> {
  const outputPath = join(outputDirectory, `derive-worker-${binding}.mjs`);
  await build({
    entryPoints: [fileURLToPath(new URL("./derive-project-hashing-worker.ts", import.meta.url))],
    outfile: outputPath,
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node24",
    banner: {
      js: [
        'import { createRequire as __profileCreateRequire } from "node:module";',
        'import { fileURLToPath as __profileFileURLToPath } from "node:url";',
        'import { dirname as __profileDirname } from "node:path";',
        "const require = __profileCreateRequire(import.meta.url);",
        "const __filename = __profileFileURLToPath(import.meta.url);",
        "const __dirname = __profileDirname(__filename);",
      ].join("\n"),
    },
    logLevel: "silent",
    plugins: [hashingAliasPlugin(binding)],
  });
  const loaded = (await import(
    `${pathToFileURL(outputPath).href}?binding=${binding}&at=${Date.now()}`
  )) as Partial<ProfileWorker>;
  if (
    loaded.resolvedBinding !== binding ||
    typeof loaded.deriveOnce !== "function" ||
    typeof loaded.hashPayloadCorpus !== "function"
  ) {
    throw new Error(
      `derive hashing profile worker claimed ${String(loaded.resolvedBinding)} instead of ${binding}`,
    );
  }
  return loaded as ProfileWorker;
}

export async function buildBindingWorkers(outputDirectory: string): Promise<{
  readonly node: ProfileWorker;
  readonly browser: ProfileWorker;
}> {
  await mkdir(outputDirectory, { recursive: true });
  const [node, browser] = await Promise.all([
    buildWorker("node", outputDirectory),
    buildWorker("browser", outputDirectory),
  ]);
  return Object.freeze({ node, browser });
}

function payloadCorpus(count: number, seed: number): readonly Uint8Array[] {
  let state = seed >>> 0 || 1;
  const next = () => {
    state ^= state << 13;
    state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return state;
  };
  return Object.freeze(
    Array.from({ length: count }, () => {
      const length = 16 + (next() % 24) + 32 * (next() % 4);
      const payload = new Uint8Array(length);
      for (let index = 0; index < length; index += 1) {
        payload[index] = next() & 0xff;
      }
      return payload;
    }),
  );
}

function lineCount(sources: readonly ProfileProjectSource[]): number {
  return sources.reduce((total, { source }) => total + source.trimEnd().split("\n").length, 0);
}

function sourceBytes(sources: readonly ProfileProjectSource[]): number {
  return sources.reduce((total, { source }) => total + ENCODER.encode(source).length, 0);
}

async function loadWorkloads(): Promise<
  readonly {
    readonly id: ProfileWorkloadInput["id"];
    readonly input: ProfileDeriveInput;
    readonly shape: Omit<ProfileWorkloadInput["shape"], "nfNodes">;
  }[]
> {
  const smallSource = await readFile(SMALL_MODULE_PATH, "utf8");
  const smallSources = Object.freeze([
    Object.freeze({
      path: "app/main.tsx",
      source: smallSource,
    }),
  ]);

  const largeSources = largeProfileSources({
    path: "app/main.tsx",
    source: "export function value() { return 1; }\n",
  });

  return Object.freeze([
    Object.freeze({
      id: SMALL_HASHING_PROFILE_ID,
      input: Object.freeze({
        sources: smallSources,
        options: Object.freeze({
          artifactPins: Object.freeze({
            programId: "program:derive-hashing-small",
            activationId: "activation:derive-hashing-small",
          }),
        }),
      }),
      shape: Object.freeze({
        fileCount: smallSources.length,
        lineCount: lineCount(smallSources),
        sourceBytes: sourceBytes(smallSources),
      }),
    }),
    Object.freeze({
      id: "large-100x500" as const,
      input: Object.freeze({ sources: largeSources }),
      shape: Object.freeze({
        fileCount: largeSources.length,
        lineCount: lineCount(largeSources),
        sourceBytes: sourceBytes(largeSources),
      }),
    }),
  ]);
}

async function cleanRevision(): Promise<string> {
  const [{ stdout: status }, { stdout: commit }] = await Promise.all([
    execFileAsync("git", ["status", "--porcelain"], { cwd: REPO_ROOT }),
    execFileAsync("git", ["rev-parse", "HEAD"], { cwd: REPO_ROOT }),
  ]);
  if (status.trim().length > 0) {
    throw new Error(
      "derive hashing profile refuses a dirty checkout; commit the exact source state first",
    );
  }
  return commit.trim();
}

async function measuredWorkload(
  workers: Readonly<Record<ProfileBinding, ProfileWorker>>,
  workload: Awaited<ReturnType<typeof loadWorkloads>>[number],
): Promise<ProfileWorkloadInput> {
  let warmIdentity: ProfileDeriveResult["identity"] | undefined;
  for (let round = 0; round < WARMUP_ROUNDS; round += 1) {
    for (const binding of bindingOrder(round)) {
      const result = await workers[binding].deriveOnce(workload.input);
      warmIdentity ??= result.identity;
    }
  }
  if (warmIdentity === undefined) {
    throw new Error(`${workload.id} warm-up produced no identity`);
  }

  const rounds: ProfileDeriveRound[] = [];
  for (let round = 0; round < MEASURED_ROUNDS; round += 1) {
    const order = bindingOrder(round);
    const first = await workers[order[0]].deriveOnce(workload.input);
    const second = await workers[order[1]].deriveOnce(workload.input);
    rounds.push(
      Object.freeze({
        round,
        samples: Object.freeze([first, second] as const),
      }),
    );
  }
  return Object.freeze({
    id: workload.id,
    shape: Object.freeze({ ...workload.shape, nfNodes: warmIdentity.nfNodes }),
    rounds: Object.freeze(rounds),
  });
}

async function measuredIsolatedHashing(
  workers: Readonly<Record<ProfileBinding, ProfileWorker>>,
): Promise<ProfileTimingRound[]> {
  const payloads = payloadCorpus(ISOLATED_PAYLOAD_COUNT, ISOLATED_PAYLOAD_COUNT + 7);
  for (const binding of bindingOrder(0)) {
    await workers[binding].hashPayloadCorpus(payloads.slice(0, 100));
  }

  const rounds: ProfileTimingRound[] = [];
  for (let round = 0; round < MEASURED_ROUNDS; round += 1) {
    const order = bindingOrder(round);
    const first = Object.freeze({
      binding: order[0],
      elapsedMs: await workers[order[0]].hashPayloadCorpus(payloads),
    });
    const second = Object.freeze({
      binding: order[1],
      elapsedMs: await workers[order[1]].hashPayloadCorpus(payloads),
    });
    rounds.push(
      Object.freeze({
        round,
        samples: Object.freeze([first, second] as const),
      }),
    );
  }
  return rounds;
}

async function dependencyVersions(): Promise<{
  readonly hashWasm: string;
  readonly nobleHashes: string;
}> {
  const packagePath = fileURLToPath(new URL("../../crypto/package.json", import.meta.url));
  const parsed = JSON.parse(await readFile(packagePath, "utf8")) as {
    readonly dependencies?: Readonly<Record<string, unknown>>;
  };
  const hashWasm = parsed.dependencies?.["hash-wasm"];
  const nobleHashes = parsed.dependencies?.["@noble/hashes"];
  if (typeof hashWasm !== "string" || typeof nobleHashes !== "string") {
    throw new Error("@karst/crypto package pins are missing");
  }
  return Object.freeze({ hashWasm, nobleHashes });
}

async function writeReport(report: DeriveProjectHashingProfileReport): Promise<void> {
  await mkdir(dirname(REPORT_PATH), { recursive: true });
  const temporary = `${REPORT_PATH}.${process.pid}.tmp`;
  await writeFile(temporary, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  await rename(temporary, REPORT_PATH);
}

function printReport(report: DeriveProjectHashingProfileReport): void {
  const rows = report.workloads.map(({ id, summary }) => ({
    workload: id,
    wasmMs: summary.wasmMedianMs.toFixed(3),
    jsMs: summary.jsMedianMs.toFixed(3),
    deltaMs: summary.medianDeltaMs.toFixed(3),
    deltaPct: `${(summary.relativeDelta * 100).toFixed(2)}%`,
    madMs: summary.medianAbsoluteDeviationMs.toFixed(3),
    disposition: summary.disposition,
  }));
  console.table(rows);
  console.log(
    `isolated ratio ${report.isolatedHashing.ratio.toFixed(3)}x · recommendation ${report.recommendation}`,
  );
  console.log(`report ${REPORT_PATH}`);
}

export async function runProfile(): Promise<DeriveProjectHashingProfileReport> {
  const commit = await cleanRevision();
  const outputDirectory = await mkdtemp(join(tmpdir(), "karst-derive-hashing-bundles-"));
  try {
    const workers = await buildBindingWorkers(outputDirectory);
    const workloads = await loadWorkloads();
    const measured: ProfileWorkloadInput[] = [];
    for (const workload of workloads) {
      measured.push(await measuredWorkload(workers, workload));
    }
    const report = assembleProfileReport({
      revision: { commit, dirty: false },
      environment: {
        cpuModel: cpus()[0]?.model ?? "unknown",
        logicalCpus: availableParallelism(),
        totalMemoryBytes: totalmem(),
        nodeVersion: process.version,
        dependencies: await dependencyVersions(),
      },
      warmupRounds: WARMUP_ROUNDS,
      isolatedRounds: await measuredIsolatedHashing(workers),
      workloads: measured,
    });
    await writeReport(report);
    printReport(report);
    return report;
  } finally {
    await rm(outputDirectory, { recursive: true, force: true });
  }
}

const invokedPath = process.argv[1];
if (invokedPath !== undefined && pathToFileURL(resolve(invokedPath)).href === import.meta.url) {
  runProfile().catch((error: unknown) => {
    console.error(error instanceof Error ? (error.stack ?? error.message) : error);
    process.exitCode = 1;
  });
}
