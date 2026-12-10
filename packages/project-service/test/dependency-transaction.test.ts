/**
 * The dependency transaction with a fake manager and session:
 * operations, approval, refusal write-back, observed changes, restore and serialization.
 */
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

import type { ProjectDependencyFileV1 } from "@karst/atlas";
import type { DependencyOperationV1 } from "@karst/authoring-surface/dependency-change-contract";
import {
  parseProjectManifest,
  type LockedInstance,
  type Lockfile,
} from "@karst/dependencies/lockfile";
import { parseVendorLock } from "@karst/dependencies/vendor";
import type { ProjectActivityEventV1 } from "../src/activity.js";
import { projectInspectDiagnosticFrom } from "../src/control-protocol.js";
import {
  createDependencyTransactions,
  DependencyTurnYieldV1,
  dependencyInstallArgs,
  directDependenciesOf,
  dependencyInstallEnvironment,
  installAcceptedDependencyFiles,
  rebaseReleaseEntries,
  recordInstalledDependencyFiles,
  watchDependencyFiles,
  type DependencyAdmissionOutcomeV1,
  type DependencyAdmissionPortV1,
  type DependencyManagerRunner,
  type DependencyTransactionInput,
  type DependencyTransactionsV1,
} from "../src/dependency-transaction.js";
import { identifyDependencyFiles, readProjectDependencyFiles } from "../src/dependency-files.js";
import { dependencyInstallFailed, projectHistoryStartupUpgradeHeld } from "../src/diagnostics.js";
import { acquireProjectMutationLease } from "../src/mutation-lease.js";
import { nodeProjectRootFileSystem } from "../src/node-adapters.js";
import { startNodeProjectService } from "../src/node-project-service.js";
import { HistoryStateError } from "../src/project-history-diagnostics.js";
import {
  createRepairSectionV1,
  heldStartDependencyExclusiveV1,
  heldStartSettledV1,
  type HeldStartDependencyGateV1,
} from "../src/startup-admission.js";
import { validateProjectRoot } from "../src/project-root.js";
import { urlImportRuleOf, type ProjectDependencies } from "../src/project-dependencies.js";
import {
  startUrlModuleServer,
  URL_IMPORT_ROUTES,
  type UrlModuleServer,
} from "./url-import-fixture.js";

let root: string;
let transactions: DependencyTransactionsV1 | undefined;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "karst-dependency-transaction-"));
});
afterEach(async () => {
  await transactions?.close();
  transactions = undefined;
  await rm(root, { recursive: true, force: true });
});

/**
 * The fake project: `package.json` dependencies and a pnpm lockfile listing `name@version`
 * instances, one per line. `node_modules/installed` records the lockfile the last install
 * installed, so a test sees what the install left.
 */
interface FakeState {
  readonly dependencies: Record<string, string>;
  readonly locked: readonly string[];
}

const LATEST: Record<string, string> = {
  "left-pad": "1.3.0",
  octokit: "4.0.0",
  "@octokit/core": "6.0.0",
  ms: "2.1.3",
  lodash: "4.17.21",
  evil: "1.0.0",
  wide: "1.0.0",
};
/** `wide` brings twelve transitive names: more than the maintainer lookups run at once. */
const WIDE_DEPENDENCIES = Array.from(
  { length: 12 },
  (_, index) => `wide-dep-${String(index).padStart(2, "0")}`,
);
/** Transitive instances a package brings. */
const TRANSITIVE: Record<string, readonly string[]> = {
  octokit: ["@octokit/core@6.0.0"],
  wide: WIDE_DEPENDENCIES.map((name) => `${name}@1.0.0`),
};

async function writeState(state: FakeState): Promise<void> {
  await writeFile(
    join(root, "package.json"),
    `${JSON.stringify({ name: "app", dependencies: state.dependencies })}\n`,
  );
  await writeFile(join(root, "pnpm-lock.yaml"), `${[...state.locked].sort().join("\n")}\n`);
}

async function readState(): Promise<FakeState> {
  const manifest = JSON.parse(await readFile(join(root, "package.json"), "utf8")) as {
    dependencies?: Record<string, string>;
  };
  const locked = (await readFile(join(root, "pnpm-lock.yaml"), "utf8"))
    .split("\n")
    .filter((line) => line !== "");
  return { dependencies: manifest.dependencies ?? {}, locked };
}

const RELEASE_ARCHIVE = ".karst-release/karst.tgz";
const integrityOf = (bytes: string) =>
  `sha512-${createHash("sha512").update(bytes).digest("base64")}`;

/** A project whose `karst` is its release archive, locked as `manager` locks it at the integrity of `build`. */
async function writeReleaseProject(manager: "npm" | "pnpm", build: string): Promise<void> {
  const specifier = `file:${RELEASE_ARCHIVE}`;
  const version = `0.0.0-dev.g${"c".repeat(40)}`;
  const integrity = integrityOf(build);
  await writeFile(
    join(root, "package.json"),
    `${JSON.stringify({ name: "app", dependencies: { karst: specifier } })}\n`,
  );
  if (manager === "npm") {
    await writeFile(
      join(root, "package-lock.json"),
      `${JSON.stringify({
        name: "app",
        lockfileVersion: 3,
        requires: true,
        packages: {
          "": { name: "app", dependencies: { karst: specifier } },
          "node_modules/karst": { version, resolved: specifier, integrity },
        },
      })}\n`,
    );
    return;
  }
  await writeFile(
    join(root, "pnpm-lock.yaml"),
    `lockfileVersion: '9.0'\n\nsettings:\n  autoInstallPeers: true\n  excludeLinksFromLockfile: false\n\n` +
      `importers:\n\n  .:\n    dependencies:\n      karst:\n        specifier: ${specifier}\n        version: ${specifier}\n\n` +
      `packages:\n\n  karst@${specifier}:\n    resolution: {integrity: ${integrity}, tarball: ${specifier}}\n    version: ${version}\n\n` +
      `snapshots:\n\n  karst@${specifier}: {}\n`,
  );
}

const installed = () => readFile(join(root, "node_modules", "installed"), "utf8").catch(() => "");
const sectionDelivery = async (): Promise<never> => {
  throw new Error("the fake restore admissions deliver nothing");
};

function versionFor(range: string | undefined, name: string): string {
  return range === undefined || range.startsWith("^") ? LATEST[name]! : range;
}

interface FakeManager {
  readonly calls: string[];
  /** Fail the next call whose arguments start with this text. */
  failNext?: string;
  /** Runs after the next install, before it returns (an edit during the install). */
  duringInstall?: () => Promise<void>;
}

function fakeManager(): FakeManager & { run: DependencyTransactionInput["runManager"] } {
  const manager: FakeManager = { calls: [] };
  const run: NonNullable<DependencyTransactionInput["runManager"]> = async (_root, name, args) => {
    const command = args.join(" ");
    manager.calls.push(`${name} ${command}`);
    if (manager.failNext !== undefined && command.startsWith(manager.failNext)) {
      manager.failNext = undefined;
      throw dependencyInstallFailed(
        name,
        "install-failed",
        `${name} ${command}`,
        `${name} ${command} exited 1`,
      );
    }
    const lockfileOnly = args.includes("--lockfile-only");
    const state = await readState();
    const dependencies = { ...state.dependencies };
    let locked = [...state.locked];
    const [verb, ...rest] = args.filter((arg) => !arg.startsWith("--"));
    if (verb === "add") {
      for (const spec of rest) {
        const at = spec.lastIndexOf("@");
        const named = at > 0 ? spec.slice(0, at) : spec;
        const range = at > 0 ? spec.slice(at + 1) : undefined;
        const version = versionFor(range, named);
        dependencies[named] = range ?? `^${version}`;
        locked = locked.filter((row) => !row.startsWith(`${named}@`));
        locked.push(`${named}@${version}`, ...(TRANSITIVE[named] ?? []));
      }
    } else if (verb === "remove") {
      for (const named of rest) {
        delete dependencies[named];
        locked = locked.filter(
          (row) => !row.startsWith(`${named}@`) && !(TRANSITIVE[named] ?? []).includes(row),
        );
      }
    } else if (verb === "update") {
      for (const named of rest.length === 0 ? Object.keys(dependencies) : rest) {
        locked = locked.map((row) =>
          row.startsWith(`${named}@`)
            ? `${named}@${LATEST[named] ?? row.slice(named.length + 1)}`
            : row,
        );
      }
    }
    await writeState({ dependencies, locked: [...new Set(locked)] });
    if (!lockfileOnly) {
      await mkdir(join(root, "node_modules"), { recursive: true });
      await writeFile(
        join(root, "node_modules", "installed"),
        await readFile(join(root, "pnpm-lock.yaml"), "utf8"),
      );
      const during = manager.duringInstall;
      manager.duringInstall = undefined;
      await during?.();
    }
  };
  return Object.assign(manager, { run });
}

function identityOf(files: readonly ProjectDependencyFileV1[]): string {
  const hash = createHash("sha256");
  for (const file of files) hash.update(file.path).update(file.bytes);
  return `b3:${hash.digest("hex")}`;
}

async function resolve(files: readonly ProjectDependencyFileV1[]): Promise<ProjectDependencies> {
  const lock = new TextDecoder().decode(
    files.find((file) => file.path === "pnpm-lock.yaml")?.bytes,
  );
  if (lock.includes("solid-js@2.0.0"))
    throw new HistoryStateError("target-mismatch", "release check refused solid-js@2.0.0");
  const instances = new Map<string, LockedInstance>(
    lock
      .split("\n")
      .filter((line) => line !== "")
      .map((line) => {
        const at = line.lastIndexOf("@");
        return [
          line,
          {
            key: line,
            name: line.slice(0, at),
            version: line.slice(at + 1),
            peerDependencies: {},
          } as unknown as LockedInstance,
        ];
      }),
  );
  // Every fake lockfile line is a root instance.
  const lockfile = {
    manager: "pnpm",
    fileName: "pnpm-lock.yaml",
    root: Object.fromEntries([...instances.values()].map((row) => [row.name, row.key])),
    instances,
    patches: [],
  } as unknown as Lockfile;
  const vendor = parseVendorLock(
    files.find((file) => file.path === ".karst/vendor/lock.json")?.bytes ?? null,
  );
  return {
    root,
    manifest: parseProjectManifest(
      files.find((file) => file.path === "package.json")?.bytes ?? new TextEncoder().encode("{}"),
    ),
    identity: identityOf(files),
    lockfile: () => lockfile,
    installedPackageNames: new Set([...instances.values()].map((row) => row.name)),
    vendor,
    releasePackageNames: new Set(["solid-js"]),
  } as unknown as ProjectDependencies;
}

interface Harness {
  transactions: DependencyTransactionsV1;
  readonly manager: ReturnType<typeof fakeManager>;
  readonly events: ProjectActivityEventV1[];
  readonly admitted: (readonly ProjectDependencyFileV1[])[];
  readonly order: string[];
  approval: "none" | "explicit";
  accepted: readonly ProjectDependencyFileV1[];
  identity: string;
  refuse?: string;
  /** While set, the session's exclusive section rejects with it. */
  exclusiveFails?: Error;
  historical: boolean;
  /**
   * A held start's session: a refused admission keeps the candidate installed and answers its hold
   * row first; the session's basis files become the candidate's.
   */
  keep?: boolean;
  /** While set, a held start's repair committed and the start has not ended yet. */
  resuming?: Promise<void>;
  /** A held start the session port runs changes against, as the runtime's port does. */
  heldStart?: {
    readonly section: ReturnType<typeof createRepairSectionV1>;
    standing: HeldStartDependencyGateV1 | undefined;
  };
  /** The registry maintainer lookup seam. */
  maintainers: (name: string) => Promise<readonly string[]>;
}

async function start(
  state: FakeState = { dependencies: { ms: "^2.1.2" }, locked: ["ms@2.1.2"] },
): Promise<Harness> {
  await writeState(state);
  const manager = fakeManager();
  const harness: Harness = {
    manager,
    events: [],
    admitted: [],
    order: [],
    approval: "none",
    accepted: await readProjectDependencyFiles(root),
    identity: "",
    historical: false,
    maintainers: async (name) => [`${name}-maintainer`],
    transactions: undefined as unknown as DependencyTransactionsV1,
  };
  harness.identity = identityOf(harness.accepted);
  let revisions = 0;
  harness.transactions = transactions = createDependencyTransactions({
    root,
    release: null,
    approval: () => harness.approval,
    emit: (event) => {
      harness.events.push(event);
    },
    runManager: manager.run,
    resolve,
    maintainers: (name) => harness.maintainers(name),
    session: {
      acceptedFiles: async () => harness.accepted,
      currentIdentity: () => harness.identity,
      settled: () =>
        harness.heldStart === undefined
          ? (harness.resuming ?? Promise.resolve())
          : heldStartSettledV1({
              standing: () => harness.heldStart?.standing,
              acceptedRecord: () => undefined,
            }),
      deferral: async () =>
        harness.historical
          ? new HistoryStateError(
              "historical-mode",
              "Return to latest to change dependencies; the selected historical view keeps serving.",
            )
          : undefined,
      exclusive: (operation, options) =>
        harness.heldStart === undefined
          ? gate(operation)
          : heldStartDependencyExclusiveV1({
              standing: () => harness.heldStart?.standing,
              acceptedRecord: () => undefined,
              section: harness.heldStart.section,
              ...(options?.yieldTurn === true
                ? { resumed: () => new DependencyTurnYieldV1() }
                : {}),
              exclusive: () => gate(operation),
            }),
    },
  });
  return harness;

  /** The gate section: no other gate mutation in flight. */
  async function gate<T>(operation: (admission: DependencyAdmissionPortV1) => Promise<T>) {
    {
      if (harness.exclusiveFails !== undefined) throw harness.exclusiveFails;
      harness.order.push("exclusive-start");
      try {
        return await operation({
          admit: async ({ files, dependencies }): Promise<DependencyAdmissionOutcomeV1> => {
            harness.order.push("admit");
            if (harness.refuse !== undefined && harness.keep === true) {
              harness.accepted = files;
              harness.identity = dependencies.identity;
              return {
                kind: "kept",
                diagnostics: [
                  projectInspectDiagnosticFrom(
                    projectHistoryStartupUpgradeHeld("installed-dependencies", [], undefined),
                  ),
                  {
                    code: "KST_IMPORT_NOT_DIRECT_DEPENDENCY",
                    fault: "user",
                    message: harness.refuse,
                  },
                ],
              };
            }
            if (harness.refuse !== undefined) {
              return {
                kind: "refused",
                diagnostics: [
                  {
                    code: "KST_IMPORT_NOT_DIRECT_DEPENDENCY",
                    fault: "user",
                    message: harness.refuse,
                  },
                ],
              };
            }
            harness.admitted.push(files);
            harness.accepted = files;
            harness.identity = dependencies.identity;
            revisions += 1;
            return {
              kind: "accepted",
              acceptedRevisionId: `apr2_b3:${String(revisions)}`,
              deliver: async () => {
                harness.order.push("deliver");
              },
            };
          },
          adopt: async (dependencies) => {
            const prior = harness.identity;
            harness.identity = dependencies.identity;
            return {
              host: "host",
              derivationContext: "context",
              deliver: sectionDelivery,
              keep: async () => {
                harness.order.push("keep");
              },
              revert: async () => {
                harness.order.push("revert");
                harness.identity = prior;
              },
            };
          },
        });
      } finally {
        harness.order.push("exclusive-end");
      }
    }
  }
}

/**
 * A held start whose repair is open and holds the repair section: `commit` commits it and releases
 * the section, and `end` ends the start (recorded in the harness order).
 */
function repairingStart(harness: Harness) {
  let repaired = false;
  let ended!: () => void;
  const section = createRepairSectionV1();
  harness.heldStart = {
    section,
    standing: {
      head: undefined,
      hold: () => undefined,
      dependencyChange: () => () => undefined,
      repairing: () => !repaired,
      interrupt: () => undefined,
      ended: new Promise<void>((resolve) => {
        ended = resolve;
      }),
    } as unknown as HeldStartDependencyGateV1,
  };
  let release!: () => void;
  const attempt = section(
    () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
  );
  return {
    commit: async () => {
      repaired = true;
      release();
      await attempt;
      await new Promise((resolve) => setTimeout(resolve, 20));
    },
    end: () => {
      harness.order.push("ended");
      harness.heldStart!.standing = undefined;
      ended();
    },
  };
}

const outcomes = (harness: Harness) =>
  harness.events
    .filter(
      (event): event is Extract<ProjectActivityEventV1, { kind: "dependency-change" }> =>
        event.kind === "dependency-change",
    )
    .map((event) => `${event.origin}:${event.outcome}`);

describe("dependency operations", () => {
  test("an add installs only the new package, records a revision and delivers after the exclusive section", async () => {
    const harness = await start();
    const result = await harness.transactions.run({ kind: "add", name: "left-pad" });
    expect(result).toMatchObject({
      outcome: "accepted",
      origin: "add",
      acceptedRevisionId: "apr2_b3:1",
      changed: [{ name: "left-pad", from: null, to: "1.3.0" }],
      diagnostics: [],
    });
    expect(harness.manager.calls).toEqual(["pnpm add left-pad"]);
    expect((await readState()).locked).toEqual(["left-pad@1.3.0", "ms@2.1.2"]);
    expect(result.dependencyIdentity).toBe(identityOf(await readProjectDependencyFiles(root)));
    expect(harness.order).toEqual(["exclusive-start", "admit", "exclusive-end", "deliver"]);
    expect(outcomes(harness)).toEqual(["add:started", "add:accepted"]);
  });

  test("dev, ranged update and remove name the manager's own commands", async () => {
    const harness = await start({
      dependencies: { ms: "^2.1.2", octokit: "^4.0.0" },
      locked: ["ms@2.1.2", "octokit@4.0.0"],
    });
    const changed = async (operation: DependencyOperationV1) =>
      (await harness.transactions.run(operation)).changed;
    // `changed` lists the direct packages whose locked version moved, and only those.
    expect(await changed({ kind: "add", name: "left-pad", range: "1.3.0", dev: true })).toEqual([
      { name: "left-pad", from: null, to: "1.3.0" },
    ]);
    expect(await changed({ kind: "update", name: "ms", range: "2.1.3" })).toEqual([
      { name: "ms", from: "2.1.2", to: "2.1.3" },
    ]);
    await harness.transactions.run({ kind: "update" });
    expect(await changed({ kind: "remove", name: "octokit" })).toEqual([
      { name: "octokit", from: "4.0.0", to: null },
    ]);
    expect(harness.manager.calls).toEqual([
      "pnpm add --save-dev left-pad@1.3.0",
      "pnpm add ms@2.1.3",
      "pnpm update left-pad ms octokit",
      "pnpm remove octokit",
    ]);
  });

  test("an admission refusal writes the kept files back and installs them", async () => {
    const harness = await start();
    harness.refuse = "src/app.tsx imports left-pad/missing";
    const kept = await readFile(join(root, "pnpm-lock.yaml"), "utf8");
    const result = await harness.transactions.run({ kind: "add", name: "left-pad" });
    expect(result.outcome).toBe("refused");
    expect(result.diagnostics.map((row) => row.code)).toEqual([
      "KST_DEPENDENCY_CHANGE_ADMISSION_FAILED",
      "KST_IMPORT_NOT_DIRECT_DEPENDENCY",
    ]);
    expect(result.diagnostics[0]!.repair).toEqual({
      id: "revise-dependency-change",
      params: { changeId: result.changeId, origin: "add" },
    });
    expect(await readFile(join(root, "pnpm-lock.yaml"), "utf8")).toBe(kept);
    expect(await installed()).toBe(kept);
    expect(harness.manager.calls).toEqual([
      "pnpm add left-pad",
      "pnpm install --no-frozen-lockfile --prefer-frozen-lockfile",
    ]);
    expect(harness.identity).toBe(identityOf(harness.accepted));
  });

  test("a failed install refuses with KST_DEPENDENCY_NOT_INSTALLED and leaves the kept files installed", async () => {
    const harness = await start();
    harness.manager.failNext = "add";
    const result = await harness.transactions.run({ kind: "add", name: "left-pad" });
    expect(result.outcome).toBe("refused");
    expect(result.diagnostics.map((row) => row.code)).toEqual(["KST_DEPENDENCY_NOT_INSTALLED"]);
    expect((await readState()).locked).toEqual(["ms@2.1.2"]);
    expect(harness.admitted).toEqual([]);
  });

  test("files the install leaves as they were are unchanged without an admission", async () => {
    const harness = await start({
      dependencies: { "left-pad": "^1.3.0" },
      locked: ["left-pad@1.3.0"],
    });
    const result = await harness.transactions.run({ kind: "update", name: "left-pad" });
    expect(result).toMatchObject({ outcome: "unchanged", diagnostics: [] });
    expect(harness.order).toEqual(["exclusive-start", "exclusive-end"]);
  });

  test("release packages and undeclared names are refused before the manager runs", async () => {
    const harness = await start();
    const release = await harness.transactions.run({
      kind: "add",
      name: "solid-js",
      range: "2.0.0",
    });
    const undeclared = await harness.transactions.run({ kind: "remove", name: "left-pad" });
    expect(release.diagnostics[0]).toMatchObject({
      code: "KST_DEPENDENCY_REQUEST_INVALID",
      repair: {
        id: "fix-dependency-request",
        params: { operation: "add", package: "solid-js", reason: "release-package" },
      },
    });
    expect(undeclared.diagnostics[0]).toMatchObject({
      code: "KST_DEPENDENCY_REQUEST_INVALID",
      repair: { params: { operation: "remove", package: "left-pad", reason: "not-declared" } },
    });
    expect(harness.manager.calls).toEqual([]);
  });

  test("an update without a name names the declared project dependencies, not the release packages", async () => {
    const harness = await start({
      dependencies: { ms: "^2.1.2", "solid-js": "2.0.0-beta.0", karst: "0.1.0" },
      locked: ["ms@2.1.2"],
    });
    await harness.transactions.run({ kind: "update" });
    expect(harness.manager.calls).toEqual(["pnpm update ms"]);
  });

  test("a historical view holds an operation without running the manager", async () => {
    const harness = await start();
    harness.historical = true;
    const result = await harness.transactions.run({ kind: "add", name: "left-pad" });
    expect(result).toMatchObject({
      outcome: "held",
      diagnostics: [
        { code: "KST_HISTORY_STATE_CONFLICT", repair: { params: { reason: "historical-mode" } } },
      ],
    });
    expect(harness.manager.calls).toEqual([]);
  });

  // A held start (design held-start-repair stage 4): nothing serves, so a change whose accepted source
  // still refuses is not written back. The session keeps it installed and answers its hold row first.
  test("a held start keeps an operation its source still refuses installed and writes nothing back", async () => {
    const harness = await start();
    harness.keep = true;
    harness.refuse = "the accepted source still refuses";
    const before = harness.identity;
    const result = await harness.transactions.run({ kind: "add", name: "left-pad" });
    expect(result).toMatchObject({
      outcome: "held",
      acceptedRevisionId: null,
      dependencyIdentity: harness.identity,
      diagnostics: [
        {
          code: "KST_STARTUP_UPGRADE_HELD",
          repair: { id: "repair-held-source", params: { reason: "installed-dependencies" } },
        },
        { code: "KST_IMPORT_NOT_DIRECT_DEPENDENCY" },
      ],
    });
    expect(result.dependencyIdentity).not.toBe(before);
    // Only the operation's own install ran: no write-back of the kept files, no frozen reinstall.
    expect(harness.manager.calls).toEqual(["pnpm add left-pad"]);
    expect((await readState()).locked).toEqual(["left-pad@1.3.0", "ms@2.1.2"]);
    expect(harness.order).not.toContain("revert");
    expect(harness.transactions.diagnostics()).toEqual([]);
  });

  test("transactions run one at a time", async () => {
    const harness = await start();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    harness.manager.duringInstall = () => gate;
    const first = harness.transactions.run({ kind: "add", name: "left-pad" });
    const second = harness.transactions.run({ kind: "add", name: "octokit" });
    // The first holds the manager at its gate; the second waits behind it.
    await expect
      .poll(() => harness.manager.calls, { timeout: 10_000 })
      .toEqual(["pnpm add left-pad"]);
    release();
    expect((await first).outcome).toBe("accepted");
    expect((await second).outcome).toBe("accepted");
    expect(harness.order.filter((row) => row.startsWith("exclusive"))).toEqual([
      "exclusive-start",
      "exclusive-end",
      "exclusive-start",
      "exclusive-end",
    ]);
  });
});

describe("direct dependency list", () => {
  const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
  const at = (version: string) => ({
    version,
    resolved: `https://registry.npmjs.org/x/-/x-${version}.tgz`,
    integrity: "sha512-AAAA",
  });

  test("names each declared package once, with its locked version, dev tag and release flag", () => {
    const declared = {
      dependencies: { "solid-js": "2.0.0-beta.1", zod: "^3.0.0" },
      devDependencies: { vitest: "^3.0.0", "@types/node": "^22.0.0", zod: "^3.0.0" },
      peerDependencies: { vitest: "^3.0.0" },
      optionalDependencies: { fsevents: "^2.0.0" },
    };
    const files: ProjectDependencyFileV1[] = [
      { path: "package.json", kind: "dependency", bytes: encode({ name: "app", ...declared }) },
      {
        path: "package-lock.json",
        kind: "dependency",
        bytes: encode({
          name: "app",
          lockfileVersion: 3,
          requires: true,
          packages: {
            "": { name: "app", ...declared },
            "node_modules/solid-js": at("2.0.0-beta.1"),
            "node_modules/zod": at("3.2.0"),
            "node_modules/vitest": { ...at("3.1.0"), dev: true },
            "node_modules/@types/node": { ...at("22.5.0"), dev: true },
          },
        }),
      },
    ];
    expect(directDependenciesOf(files)).toEqual([
      { name: "@types/node", range: "^22.0.0", version: "22.5.0", dev: true, release: false },
      // Optional and not locked: no version.
      { name: "fsevents", range: "^2.0.0", version: null, dev: false, release: false },
      {
        name: "solid-js",
        range: "2.0.0-beta.1",
        version: "2.0.0-beta.1",
        dev: false,
        release: true,
      },
      // Declared as a peer too: the devDependencies entry installs it.
      { name: "vitest", range: "^3.0.0", version: "3.1.0", dev: true, release: false },
      // Declared under dependencies and devDependencies: not dev.
      { name: "zod", range: "^3.0.0", version: "3.2.0", dev: false, release: false },
    ]);
  });

  test("without a lockfile every version is null; without package.json the list is empty", () => {
    const manifest: ProjectDependencyFileV1 = {
      path: "package.json",
      kind: "dependency",
      bytes: encode({ dependencies: { ms: "^2.0.0" } }),
    };
    expect(directDependenciesOf([manifest])).toEqual([
      { name: "ms", range: "^2.0.0", version: null, dev: false, release: false },
    ]);
    expect(directDependenciesOf([])).toEqual([]);
  });

  test("keeps an empty specifier, which npm reads as `*`", () => {
    const manifest: ProjectDependencyFileV1 = {
      path: "package.json",
      kind: "dependency",
      bytes: encode({ dependencies: { ms: "" } }),
    };
    expect(directDependenciesOf([manifest])).toEqual([
      { name: "ms", range: "", version: null, dev: false, release: false },
    ]);
  });

  test("reads a pnpm v9 lockfile's importer: scoped names, peer-suffixed snapshot keys, dev", () => {
    const manifest = {
      dependencies: { "react-dom": "^18.0.0", "@scope/a": "^1.0.0" },
      devDependencies: { react: "^18.0.0" },
      peerDependencies: { react: "^18" },
    };
    const lock = `lockfileVersion: '9.0'
importers:
  .:
    dependencies:
      '@scope/a':
        specifier: ^1.0.0
        version: 1.2.0
      react-dom:
        specifier: ^18.0.0
        version: 18.3.1(react@18.3.1)
    devDependencies:
      react:
        specifier: ^18.0.0
        version: 18.3.1
packages:
  '@scope/a@1.2.0':
    resolution: {integrity: sha512-AAAA}
  react-dom@18.3.1:
    resolution: {integrity: sha512-AAAA}
    peerDependencies:
      react: ^18.3.1
  react@18.3.1:
    resolution: {integrity: sha512-AAAA}
snapshots:
  '@scope/a@1.2.0': {}
  react-dom@18.3.1(react@18.3.1):
    dependencies:
      react: 18.3.1
  react@18.3.1: {}
`;
    expect(
      directDependenciesOf([
        { path: "package.json", kind: "dependency", bytes: encode(manifest) },
        { path: "pnpm-lock.yaml", kind: "dependency", bytes: new TextEncoder().encode(lock) },
      ]),
    ).toEqual([
      { name: "@scope/a", range: "^1.0.0", version: "1.2.0", dev: false, release: false },
      // Declared as a peer too: the devDependencies entry installs it.
      { name: "react", range: "^18.0.0", version: "18.3.1", dev: true, release: false },
      // Its snapshot key carries the peer suffix; the version does not.
      { name: "react-dom", range: "^18.0.0", version: "18.3.1", dev: false, release: false },
    ]);
  });

  test("a source-only revision's equal dependency files reuse the list; other bytes read it again", async () => {
    const files = (dependencies: Record<string, string>): ProjectDependencyFileV1[] => [
      { path: "package.json", kind: "dependency", bytes: encode({ dependencies }) },
    ];
    // Each read answers a new array, as the runtime does for each accepted revision.
    let accepted = { ms: "^2.0.0" };
    transactions = createDependencyTransactions({
      root,
      release: null,
      approval: () => "none",
      emit: () => undefined,
      session: {
        acceptedFiles: async () => files(accepted),
        currentIdentity: () => "b3:test",
        deferral: async () => undefined,
        exclusive: () => {
          throw new Error("unused");
        },
      },
    });
    const first = await transactions.direct();
    expect(await transactions.direct()).toBe(first);
    accepted = { ms: "^2.1.0" };
    const next = await transactions.direct();
    expect(next).not.toBe(first);
    expect(next).toEqual([
      { name: "ms", range: "^2.1.0", version: null, dev: false, release: false },
    ]);
  });
});

describe("explicit approval", () => {
  test("a new transitive name asks with versions and maintainers; confirm installs the resolved files", async () => {
    const harness = await start();
    harness.approval = "explicit";
    const held = await harness.transactions.run({ kind: "add", name: "octokit" });
    expect(held.outcome).toBe("confirmation-required");
    expect(held.newPackages).toEqual([
      { name: "@octokit/core", versions: ["6.0.0"], maintainers: ["@octokit/core-maintainer"] },
      { name: "octokit", versions: ["4.0.0"], maintainers: ["octokit-maintainer"] },
    ]);
    expect(harness.manager.calls).toEqual(["pnpm add octokit --lockfile-only"]);
    expect(await installed()).toBe("");
    expect(harness.transactions.status().pending?.changeId).toBe(held.changeId);
    expect(harness.events).toContainEqual(
      expect.objectContaining({
        kind: "confirmation-required",
        source: "dependency-change",
        operationId: held.changeId,
      }),
    );
    // The identical request answers with the held change.
    expect(await harness.transactions.run({ kind: "add", name: "octokit" })).toBe(held);
    const confirmed = await harness.transactions.confirm(held.changeId, true);
    expect(confirmed).toMatchObject({ outcome: "accepted", changeId: held.changeId });
    expect(harness.manager.calls.at(-1)).toBe(
      "pnpm install --no-frozen-lockfile --prefer-frozen-lockfile",
    );
    expect(await installed()).toContain("octokit@4.0.0");
    expect(harness.transactions.status()).toMatchObject({
      pending: null,
      last: { outcome: "accepted" },
      // How the held change ended outlives the next change's `last`.
      ended: [{ outcome: "accepted", changeId: held.changeId }],
    });
    await harness.transactions.run({ kind: "remove", name: "octokit" });
    expect(harness.transactions.status().ended).toEqual([confirmed]);
  });

  test("maintainer lookups run eight at a time and keep name order", async () => {
    const harness = await start();
    harness.approval = "explicit";
    let inFlight = 0;
    let most = 0;
    harness.maintainers = async (name) => {
      inFlight += 1;
      most = Math.max(most, inFlight);
      // Later names answer first.
      await new Promise((resolve) =>
        setTimeout(resolve, name === "wide" ? 30 : 30 - 2 * Number(name.slice(-2))),
      );
      inFlight -= 1;
      return [`${name}-a`, `${name}-b`];
    };
    const held = await harness.transactions.run({ kind: "add", name: "wide" });
    expect(held.outcome).toBe("confirmation-required");
    const names = ["wide", ...WIDE_DEPENDENCIES];
    expect(held.newPackages).toEqual(
      names.map((name) => ({ name, versions: ["1.0.0"], maintainers: [`${name}-a`, `${name}-b`] })),
    );
    expect(harness.events).toContainEqual(
      expect.objectContaining({
        kind: "confirmation-required",
        reasons: names.map((name) => `${name}@1.0.0 (maintainers: ${name}-a, ${name}-b)`),
      }),
    );
    expect(most).toBe(8);
  });

  test("a failed maintainer lookup refuses with the first failing name in order", async () => {
    const harness = await start();
    harness.approval = "explicit";
    const kept = await readProjectDependencyFiles(root);
    const looked: string[] = [];
    const failed = (name: string) =>
      dependencyInstallFailed(
        "pnpm",
        "install-failed",
        `registry ${name}`,
        `${name} lookup failed`,
      );
    harness.maintainers = async (name) => {
      looked.push(name);
      // wide-dep-06 fails first in time; wide-dep-02 fails later but comes first in name order.
      if (name === "wide-dep-06") throw failed(name);
      await new Promise((resolve) => setTimeout(resolve, name === "wide-dep-02" ? 20 : 5));
      if (name === "wide-dep-02") throw failed(name);
      return [];
    };
    const refused = await harness.transactions.run({ kind: "add", name: "wide" });
    expect(refused.outcome).toBe("refused");
    expect(refused.diagnostics[0]).toMatchObject({
      code: "KST_DEPENDENCY_NOT_INSTALLED",
      message:
        "KST_DEPENDENCY_NOT_INSTALLED: Dependency change not installed (install-failed): wide-dep-02 lookup failed",
      repair: {
        id: "reinstall-dependencies",
        params: { manager: "pnpm", reason: "install-failed", command: "registry wide-dep-02" },
      },
    });
    // The first eight names started together; none started after the failure.
    expect(looked).toEqual(["wide", ...WIDE_DEPENDENCIES.slice(0, 7)]);
    expect(await readProjectDependencyFiles(root)).toEqual(kept);
  });

  test("a version-only update does not ask", async () => {
    const harness = await start();
    harness.approval = "explicit";
    const result = await harness.transactions.run({ kind: "update", name: "ms" });
    expect(result.outcome).toBe("accepted");
    expect(harness.manager.calls).toEqual([
      "pnpm update ms --lockfile-only",
      "pnpm install --no-frozen-lockfile --prefer-frozen-lockfile",
    ]);
  });

  test("a confirm that throws leaves nothing waiting", async () => {
    const harness = await start();
    harness.approval = "explicit";
    const held = await harness.transactions.run({ kind: "add", name: "left-pad" });
    harness.exclusiveFails = new Error("session closed");
    await expect(harness.transactions.confirm(held.changeId, true)).rejects.toThrow(
      "session closed",
    );
    expect(harness.transactions.status()).toMatchObject({ pending: null, waiting: [], ended: [] });
  });

  test("a declined change writes the kept files back without an install", async () => {
    const harness = await start();
    harness.approval = "explicit";
    const kept = await readProjectDependencyFiles(root);
    const held = await harness.transactions.run({ kind: "add", name: "left-pad" });
    expect(harness.transactions.status().waiting).toEqual([held.changeId]);
    const declined = await harness.transactions.confirm(held.changeId, false);
    expect(declined.outcome).toBe("declined");
    expect(harness.transactions.status().waiting).toEqual([]);
    expect(declined.diagnostics[0]).toMatchObject({
      code: "KST_DEPENDENCY_CHANGE_NOT_APPROVED",
      repair: {
        id: "request-dependency-approval",
        params: { changeId: held.changeId, reason: "declined" },
      },
    });
    expect(await readProjectDependencyFiles(root)).toEqual(kept);
    expect(harness.manager.calls).toEqual(["pnpm add left-pad --lockfile-only"]);
    await expect(harness.transactions.confirm(held.changeId, true)).rejects.toBeInstanceOf(
      HistoryStateError,
    );
    expect(harness.transactions.status().ended).toEqual([declined]);
  });

  test("a newer request supersedes the held change and asks again", async () => {
    const harness = await start();
    harness.approval = "explicit";
    const first = await harness.transactions.run({ kind: "add", name: "left-pad" });
    const second = await harness.transactions.run({ kind: "add", name: "octokit" });
    expect(second.outcome).toBe("confirmation-required");
    expect(second.changeId).not.toBe(first.changeId);
    expect(second.newPackages.map((row) => row.name)).toEqual(["@octokit/core", "octokit"]);
    expect(outcomes(harness)).toContain("add:superseded");
    expect(harness.transactions.status().ended).toMatchObject([
      { outcome: "superseded", changeId: first.changeId },
    ]);
    // The superseded change's lockfile-only bytes were written back before the newer one resolved.
    expect((await readState()).dependencies).toEqual({ ms: "^2.1.2", octokit: "^4.0.0" });
    await expect(harness.transactions.confirm(first.changeId, true)).rejects.toBeInstanceOf(
      HistoryStateError,
    );
    expect(await installed()).toBe("");
  });

  test("a confirmation in a historical view is held and the change keeps waiting", async () => {
    const harness = await start();
    harness.approval = "explicit";
    const waiting = await harness.transactions.run({ kind: "add", name: "left-pad" });
    harness.historical = true;
    const held = await harness.transactions.confirm(waiting.changeId, true);
    expect(held).toMatchObject({
      outcome: "held",
      diagnostics: [{ code: "KST_HISTORY_STATE_CONFLICT" }],
    });
    expect(harness.transactions.status().pending?.changeId).toBe(waiting.changeId);
    expect(harness.admitted).toEqual([]);
    harness.historical = false;
    expect(await harness.transactions.confirm(waiting.changeId, true)).toMatchObject({
      outcome: "accepted",
    });
  });

  test("an operation after a superseded observed change asks for every name the accepted lockfile lacks", async () => {
    const harness = await start();
    harness.approval = "explicit";
    await writeState({
      dependencies: { ms: "^2.1.2", evil: "^1.0.0" },
      locked: ["evil@1.0.0", "ms@2.1.2"],
    });
    await harness.transactions.check();
    expect(harness.transactions.status().pending?.newPackages.map((row) => row.name)).toEqual([
      "evil",
    ]);
    const asked = await harness.transactions.run({ kind: "add", name: "lodash" });
    expect(asked.outcome).toBe("confirmation-required");
    expect(asked.newPackages.map((row) => row.name)).toEqual(["evil", "lodash"]);
    // Declined, the accepted files return: the unapproved name is neither installed nor kept.
    await harness.transactions.confirm(asked.changeId, false);
    expect(await readProjectDependencyFiles(root)).toEqual(harness.accepted);
    expect(await installed()).toBe("");
  });

  test("a file change while a change waits supersedes it; confirming it then installs nothing", async () => {
    const harness = await start();
    harness.approval = "explicit";
    const held = await harness.transactions.run({ kind: "add", name: "left-pad" });
    await writeState({
      dependencies: { ms: "^2.1.2", other: "^1.0.0" },
      locked: ["ms@2.1.2", "other@1.0.0"],
    });
    const late = await harness.transactions.confirm(held.changeId, true);
    expect(late.outcome).toBe("superseded");
    expect(await installed()).toBe("");
    expect(harness.admitted).toEqual([]);
  });
});

describe("observed dependency changes", () => {
  test("a change on disk is installed and recorded; an edit during the install is installed again", async () => {
    const harness = await start();
    await writeState({
      dependencies: { ms: "^2.1.2", "left-pad": "^1.3.0" },
      locked: ["left-pad@1.3.0", "ms@2.1.2"],
    });
    harness.manager.duringInstall = () =>
      writeState({
        dependencies: { ms: "^2.1.2", "left-pad": "^1.3.0" },
        locked: ["left-pad@1.3.0", "ms@2.1.3"],
      });
    await harness.transactions.check();
    expect(harness.manager.calls).toEqual([
      "pnpm install --no-frozen-lockfile --prefer-frozen-lockfile",
      "pnpm install --no-frozen-lockfile --prefer-frozen-lockfile",
    ]);
    expect(harness.admitted).toHaveLength(1);
    expect(
      new TextDecoder().decode(
        harness.admitted[0]!.find((file) => file.path === "pnpm-lock.yaml")!.bytes,
      ),
    ).toContain("ms@2.1.3");
    expect(outcomes(harness)).toEqual(["observed:started", "observed:accepted"]);
  });

  test("files equal to the accepted ones are not a change", async () => {
    const harness = await start();
    await harness.transactions.check(true);
    expect(harness.manager.calls).toEqual([]);
    expect(harness.events).toEqual([]);
  });

  test("a failed install writes the accepted files back, holds KST_DEPENDENCY_NOT_INSTALLED and a retry runs the change again", async () => {
    const harness = await start();
    const accepted = await readProjectDependencyFiles(root);
    await writeState({
      dependencies: { ms: "^2.1.2", "left-pad": "^1.3.0" },
      locked: ["left-pad@1.3.0", "ms@2.1.2"],
    });
    harness.manager.failNext = "install";
    await harness.transactions.check();
    expect(await readProjectDependencyFiles(root)).toEqual(accepted);
    expect(harness.transactions.status().last).toMatchObject({
      outcome: "refused",
      origin: "observed",
    });
    expect(harness.transactions.status().last?.diagnostics[0]?.code).toBe(
      "KST_DEPENDENCY_NOT_INSTALLED",
    );
  });

  test("a release refusal of the observed files refuses before the install", async () => {
    const harness = await start();
    await writeState({
      dependencies: { ms: "^2.1.2", "solid-js": "2.0.0" },
      locked: ["ms@2.1.2", "solid-js@2.0.0"],
    });
    await harness.transactions.check();
    expect(harness.manager.calls).toEqual([
      "pnpm install --no-frozen-lockfile --prefer-frozen-lockfile",
    ]);
    expect(harness.transactions.status().last).toMatchObject({ outcome: "refused" });
    expect((await readState()).locked).toEqual(["ms@2.1.2"]);
  });

  test("a historical view holds the change without an install until latest", async () => {
    const harness = await start();
    harness.historical = true;
    await writeState({
      dependencies: { ms: "^2.1.2", "left-pad": "^1.3.0" },
      locked: ["left-pad@1.3.0", "ms@2.1.2"],
    });
    await harness.transactions.check();
    expect(harness.manager.calls).toEqual([]);
    expect(harness.transactions.diagnostics().map((row) => row.code)).toHaveLength(1);
    harness.historical = false;
    await harness.transactions.check(true);
    expect(harness.admitted).toHaveLength(1);
    expect(harness.transactions.diagnostics()).toEqual([]);
  });

  // A held start's session keeps an observed change its accepted source still refuses: the files
  // stay as the person wrote them, and an unchanged folder is no change again.
  test("a held start keeps an observed change its source still refuses; the same files are no change again", async () => {
    const harness = await start();
    harness.keep = true;
    harness.refuse = "the accepted source still refuses";
    await writeState({
      dependencies: { ms: "^2.1.2", "left-pad": "^1.3.0" },
      locked: ["left-pad@1.3.0", "ms@2.1.2"],
    });
    const edited = await readProjectDependencyFiles(root);
    await harness.transactions.check();
    expect(harness.transactions.status().last).toMatchObject({
      outcome: "held",
      origin: "observed",
      diagnostics: [
        { code: "KST_STARTUP_UPGRADE_HELD" },
        { code: "KST_IMPORT_NOT_DIRECT_DEPENDENCY" },
      ],
    });
    expect(await readProjectDependencyFiles(root)).toEqual(edited);
    expect(harness.manager.calls).toEqual([
      "pnpm install --no-frozen-lockfile --prefer-frozen-lockfile",
    ]);
    // Readiness lists the hold's rows; the transaction holds nothing of its own.
    expect(harness.transactions.diagnostics()).toEqual([]);
    await harness.transactions.check(true);
    expect(harness.manager.calls).toHaveLength(1);
    expect(outcomes(harness)).toEqual(["observed:started", "observed:held"]);
  });

  test("under explicit approval an observed new name waits; decline writes the accepted files back and installs them", async () => {
    const harness = await start();
    harness.approval = "explicit";
    const accepted = await readProjectDependencyFiles(root);
    await writeState({
      dependencies: { ms: "^2.1.2", "left-pad": "^1.3.0" },
      locked: ["left-pad@1.3.0", "ms@2.1.2"],
    });
    await harness.transactions.check();
    const pending = harness.transactions.status().pending!;
    expect(pending).toMatchObject({ outcome: "confirmation-required", origin: "observed" });
    // A check of the same files keeps the held change.
    await harness.transactions.check(true);
    expect(harness.transactions.status().pending?.changeId).toBe(pending.changeId);
    const declined = await harness.transactions.confirm(pending.changeId, false);
    expect(declined.outcome).toBe("declined");
    expect(await readProjectDependencyFiles(root)).toEqual(accepted);
    expect(harness.manager.calls.at(-1)).toBe(
      "pnpm install --no-frozen-lockfile --prefer-frozen-lockfile",
    );
  });
});

describe("dependency restore", () => {
  const restoreFiles = async (state: FakeState) => {
    const kept = await readProjectDependencyFiles(root);
    await writeState(state);
    const files = await readProjectDependencyFiles(root);
    await writeFile(
      join(root, "package.json"),
      kept.find((file) => file.path === "package.json")!.bytes,
    );
    await writeFile(
      join(root, "pnpm-lock.yaml"),
      kept.find((file) => file.path === "pnpm-lock.yaml")!.bytes,
    );
    return files;
  };

  test("installs the target's files under the adopted state and keeps it when the restore commits", async () => {
    const harness = await start({
      dependencies: { ms: "^2.1.2", "left-pad": "^1.3.0" },
      locked: ["left-pad@1.3.0", "ms@2.1.2"],
    });
    const target = await restoreFiles({ dependencies: { ms: "^2.1.2" }, locked: ["ms@2.1.2"] });
    const seen: unknown[] = [];
    const value = await harness.transactions.restore({
      files: target,
      admit: async ({ host, derivationContext, files, deliver }) => {
        seen.push(host, derivationContext, identityOf(files), deliver);
        return { acceptedRevisionId: "apr2_b3:restored" };
      },
      committed: () => true,
    });
    expect(value).toEqual({ acceptedRevisionId: "apr2_b3:restored" });
    // The restore delivers inside the exclusive section, through the adopted state's delivery.
    expect(seen).toEqual(["host", "context", identityOf(target), sectionDelivery]);
    expect(harness.order).toEqual(["exclusive-start", "keep", "exclusive-end"]);
    expect(harness.transactions.status().last).toMatchObject({
      outcome: "accepted",
      origin: "restore",
      changed: [],
    });
  });

  test("a refused restore admission serves the prior state and writes the kept files back", async () => {
    const harness = await start();
    const kept = await readProjectDependencyFiles(root);
    const target = await restoreFiles({
      dependencies: { ms: "^2.1.2", "left-pad": "^1.3.0" },
      locked: ["left-pad@1.3.0", "ms@2.1.2"],
    });
    await expect(
      harness.transactions.restore({
        files: target,
        admit: async () => {
          throw new HistoryStateError("target-mismatch", "restore admission held");
        },
        committed: () => true,
      }),
    ).rejects.toBeInstanceOf(HistoryStateError);
    expect(harness.order).toEqual(["exclusive-start", "revert", "exclusive-end"]);
    expect(await readProjectDependencyFiles(root)).toEqual(kept);
    expect(await installed()).toBe(
      new TextDecoder().decode(kept.find((file) => file.path === "pnpm-lock.yaml")!.bytes),
    );
  });

  test("a restore over unaccepted dependency files refuses and keeps them; the held change stays held", async () => {
    const harness = await start();
    harness.approval = "explicit";
    const target = await restoreFiles({ dependencies: {}, locked: [] });
    await writeState({
      dependencies: { ms: "^2.1.2", "left-pad": "^1.3.0" },
      locked: ["left-pad@1.3.0", "ms@2.1.2"],
    });
    const edited = await readProjectDependencyFiles(root);
    await harness.transactions.check();
    const held = harness.transactions.status().pending;
    expect(held?.newPackages.map((row) => row.name)).toEqual(["left-pad"]);
    const admit = vi.fn(async () => ({ acceptedRevisionId: "apr2_b3:restored" }));
    await expect(
      harness.transactions.restore({ files: target, admit, committed: () => true }),
    ).rejects.toMatchObject({ reason: "dirty-workspace" });
    expect(admit).not.toHaveBeenCalled();
    expect(await readProjectDependencyFiles(root)).toEqual(edited);
    expect(await installed()).toBe("");
    expect(harness.transactions.status().pending?.changeId).toBe(held?.changeId);
    // Declined, the accepted files return and the restore runs from them.
    await harness.transactions.confirm(held!.changeId, false);
    await harness.transactions.restore({ files: target, admit, committed: () => true });
    expect(admit).toHaveBeenCalledOnce();
  });

  test("the restored manifest takes the running release-package specifiers", () => {
    const encode = (value: object) => new TextEncoder().encode(`${JSON.stringify(value)}\n`);
    const restored = [
      {
        path: "package.json",
        kind: "dependency" as const,
        bytes: encode({ dependencies: { karst: "0.1.0", "solid-js": "1.9.0", ms: "^2.1.2" } }),
      },
    ];
    const current = [
      {
        path: "package.json",
        kind: "dependency" as const,
        bytes: encode({ dependencies: { karst: "0.2.0", "solid-js": "1.9.9" } }),
      },
    ];
    const rebased = rebaseReleaseEntries(restored, current);
    expect(JSON.parse(new TextDecoder().decode(rebased[0]!.bytes))).toEqual({
      dependencies: { karst: "0.2.0", "solid-js": "1.9.9", ms: "^2.1.2" },
    });
    expect(rebaseReleaseEntries(current, current)).toBe(current);
  });

  test("the restored lock takes the running release entries at the locations the running lock records", () => {
    const encode = (value: object) => new TextEncoder().encode(`${JSON.stringify(value)}\n`);
    const file = (path: string, value: object) => ({
      path,
      kind: "dependency" as const,
      bytes: encode(value),
    });
    const entry = (version: string, integrity: string) => ({
      version,
      resolved: "file:.karst-release/karst.tgz",
      integrity,
    });
    const restored = [
      file("package.json", {
        dependencies: { karst: "file:old.tgz", ms: "^2.1.2", lowered: "1.0.0" },
      }),
      file("package-lock.json", {
        lockfileVersion: 3,
        packages: {
          "": { dependencies: { karst: "file:old.tgz", ms: "^2.1.2", lowered: "1.0.0" } },
          "node_modules/karst": entry("0.1.0", "sha512-old"),
          "node_modules/ms": entry("2.1.2", "sha512-ms"),
          "node_modules/lowered": entry("1.0.0", "sha512-l1"),
          "node_modules/x/node_modules/karst": entry("0.0.1", "sha512-x"),
        },
      }),
    ];
    const current = [
      file("package.json", { dependencies: { karst: "file:new.tgz", lowered: "1.1.0" } }),
      file("package-lock.json", {
        lockfileVersion: 3,
        packages: {
          "": { dependencies: { karst: "file:new.tgz", lowered: "1.1.0" } },
          "node_modules/karst": entry("0.2.0", "sha512-new"),
          "node_modules/lowered": entry("1.1.0", "sha512-l2"),
        },
      }),
    ];
    // `lowered` is a release package only where the caller names it (karstbox's lowered packages).
    const json = (files: readonly { path: string; bytes: Uint8Array }[], path: string) =>
      JSON.parse(new TextDecoder().decode(files.find((row) => row.path === path)!.bytes));
    const rebased = rebaseReleaseEntries(restored, current, new Set(["karst", "lowered"]));
    expect(json(rebased, "package.json").dependencies).toEqual({
      karst: "file:new.tgz",
      ms: "^2.1.2",
      lowered: "1.1.0",
    });
    const lock = json(rebased, "package-lock.json").packages;
    expect(lock[""].dependencies).toEqual({
      karst: "file:new.tgz",
      ms: "^2.1.2",
      lowered: "1.1.0",
    });
    expect(lock["node_modules/karst"]).toEqual(entry("0.2.0", "sha512-new"));
    expect(lock["node_modules/lowered"]).toEqual(entry("1.1.0", "sha512-l2"));
    expect(lock["node_modules/ms"]).toEqual(entry("2.1.2", "sha512-ms"));
    // A location the running lock does not record keeps its entry; the install completes the lockfile.
    expect(lock["node_modules/x/node_modules/karst"]).toEqual(entry("0.0.1", "sha512-x"));
    expect(json(rebaseReleaseEntries(restored, current), "package.json").dependencies.lowered).toBe(
      "1.0.0",
    );
  });

  test("a release package's platform builds follow it; a package it lists that the project installs on its own stays", () => {
    const file = (path: string, value: object) => ({
      path,
      kind: "dependency" as const,
      bytes: new TextEncoder().encode(`${JSON.stringify(value)}\n`),
    });
    const entry = (version: string, extra: object = {}) => ({
      version,
      integrity: `sha512-${version}`,
      ...extra,
    });
    const lockOf = (packages: object) =>
      file("package-lock.json", { lockfileVersion: 3, packages });
    const manifest = file("package.json", { dependencies: { compiler: "1.0.0", ws: "^8.0.0" } });
    const optional = { "compiler-linux": "1.0.0", ws: "^8.0.0" };
    const restored = [
      manifest,
      lockOf({
        "": { dependencies: { compiler: "1.0.0", ws: "^8.0.0" } },
        "node_modules/compiler": entry("1.0.0", { optionalDependencies: optional }),
        "node_modules/compiler-linux": entry("1.0.0", { optional: true }),
        "node_modules/ws": entry("8.1.0"),
      }),
    ];
    const current = [
      manifest,
      lockOf({
        "": { dependencies: { compiler: "1.0.0", ws: "^8.0.0" } },
        "node_modules/compiler": entry("1.1.0", { optionalDependencies: optional }),
        "node_modules/compiler-linux": entry("1.1.0", { optional: true }),
        "node_modules/ws": entry("8.9.0"),
      }),
    ];
    const lock = JSON.parse(
      new TextDecoder().decode(
        rebaseReleaseEntries(restored, current, new Set(["compiler"])).find(
          (row) => row.path === "package-lock.json",
        )!.bytes,
      ),
    ).packages;
    expect(lock["node_modules/compiler"].version).toBe("1.1.0");
    expect(lock["node_modules/compiler-linux"].version).toBe("1.1.0");
    // The running lock installs `ws` for the project, not only as the release package's option.
    expect(lock["node_modules/ws"].version).toBe("8.1.0");
  });

  test("a release package's npm override takes the running value with its specifier", () => {
    // `karst create` holds `@solidjs/signals` with a top-level override at the version it declares.
    // A specifier rebased alone (2.0.0 -> 2.0.4) leaves the override holding the direct dependency
    // at another spec, which npm and the Karst installer refuse (KST_OVERRIDE_CONFLICTS_DIRECT_DEPENDENCY).
    const encode = (value: object) => new TextEncoder().encode(`${JSON.stringify(value)}\n`);
    const manifest = (value: object) => [
      { path: "package.json", kind: "dependency" as const, bytes: encode(value) },
    ];
    const restored = manifest({
      dependencies: { "@solidjs/signals": "2.0.0", ms: "^2.1.2" },
      overrides: { "dep@^1.0.0": "1.0.0", "@solidjs/signals": "2.0.0", ws: "8.0.0", ms: "2.1.2" },
    });
    const current = manifest({
      dependencies: { "@solidjs/signals": "2.0.4" },
      overrides: { "dep@^1.0.0": "1.0.0", "@solidjs/signals": "2.0.4", ws: "8.22.0" },
    });
    const rebased = JSON.parse(
      new TextDecoder().decode(rebaseReleaseEntries(restored, current)[0]!.bytes),
    );
    expect(rebased.dependencies).toEqual({ "@solidjs/signals": "2.0.4", ms: "^2.1.2" });
    // Key order stays: the closure pins lead, as the export checks. Overrides of packages that are
    // not release packages stay as the project has them.
    expect(Object.entries(rebased.overrides)).toEqual([
      ["dep@^1.0.0", "1.0.0"],
      ["@solidjs/signals", "2.0.4"],
      ["ws", "8.0.0"],
      ["ms", "2.1.2"],
    ]);
  });
});

describe("vendoring URL imports", () => {
  // A loopback fixture server, started once for these cases; each answers in milliseconds.
  let server: UrlModuleServer;
  beforeAll(async () => {
    server = await startUrlModuleServer(URL_IMPORT_ROUTES);
  });
  afterAll(async () => {
    await server.close();
  });
  const vendorFiles = (files: readonly ProjectDependencyFileV1[]) =>
    files.filter((file) => file.path.startsWith(".karst/vendor/")).map((file) => file.path);

  test("accepts the fetched files as a revision without a manager run and does not wait for delivery", async () => {
    const harness = await start();
    const url = `${server.origin}/lib/a.js`;
    const result = await harness.transactions.vendor([url]);
    expect(result).toMatchObject({
      outcome: "accepted",
      origin: "vendor",
      acceptedRevisionId: "apr2_b3:1",
      diagnostics: [],
    });
    expect(result.warnings.map((row) => [row.code, row.repair])).toEqual([
      ["KST_URL_IMPORT_UNTYPED", { id: "accept-untyped-url-import", params: { url } }],
    ]);
    expect(harness.manager.calls).toEqual([]);
    const host = `127.0.0.1_${new URL(server.origin).port}`;
    expect(vendorFiles(harness.admitted[0]!)).toEqual([
      `.karst/vendor/${host}/lib/a.js`,
      `.karst/vendor/${host}/lib/b.js`,
      `.karst/vendor/${host}/lib/c.js`,
      ".karst/vendor/lock.json",
    ]);
    expect(outcomes(harness)).toEqual(["vendor:started", "vendor:accepted"]);
  });

  // Review of stage 4: a change that passed `settled` while the repair was open and waited for the
  // repair section behind an attempt that committed leaves its turn, waits for the start to end and
  // commits after it: committing at once moved the head under the start's recovery.
  test("a change that waited for the repair section behind a committed repair commits only after the start ended", async () => {
    const harness = await start();
    const repair = repairingStart(harness);
    const change = harness.transactions.run({ kind: "add", name: "left-pad" });
    await vi.waitFor(() => expect(outcomes(harness)).toEqual(["add:started"]));
    await repair.commit();
    expect(harness.order).toEqual([]);
    repair.end();
    expect(await change).toMatchObject({ outcome: "accepted", origin: "add" });
    expect(harness.order).toEqual([
      "ended",
      "exclusive-start",
      "admit",
      "exclusive-end",
      "deliver",
    ]);
    expect(harness.manager.calls).toEqual(["pnpm add left-pad"]);
    expect(outcomes(harness)).toEqual(["add:started", "add:accepted"]);
  });

  test("a confirmation that yields its turn to a resuming start stays held until the next turn takes it", async () => {
    const harness = await start();
    harness.approval = "explicit";
    const held = await harness.transactions.run({ kind: "add", name: "octokit" });
    expect(held.outcome).toBe("confirmation-required");
    const repair = repairingStart(harness);
    const confirmed = harness.transactions.confirm(held.changeId, true);
    await vi.waitFor(() => expect(outcomes(harness)).toContain("add:started"));
    await repair.commit();
    expect(harness.transactions.status().pending?.changeId).toBe(held.changeId);
    repair.end();
    expect(await confirmed).toMatchObject({ outcome: "accepted", changeId: held.changeId });
    expect(harness.order).toEqual([
      "ended",
      "exclusive-start",
      "admit",
      "exclusive-end",
      "deliver",
    ]);
    expect(harness.events.filter((event) => event.kind === "confirmation-resolved")).toHaveLength(
      1,
    );
    expect(outcomes(harness).filter((row) => row === "add:started")).toHaveLength(1);
  });

  test("a yielded turn under explicit approval leaves a newer save of the dependency files in place", async () => {
    const harness = await start({ dependencies: { ms: "^2.1.2" }, locked: ["ms@2.1.2"] });
    harness.approval = "explicit";
    const repair = repairingStart(harness);
    const change = harness.transactions.run({ kind: "remove", name: "ms" });
    await vi.waitFor(() => expect(outcomes(harness)).toEqual(["remove:started"]));
    // The person saves package.json while the change waits for the repair section.
    const saved = { dependencies: { ms: "^2.1.2", lodash: "^4.17.21" }, locked: [] };
    await writeFile(
      join(root, "package.json"),
      `${JSON.stringify({ name: "app", dependencies: saved.dependencies })}\n`,
    );
    await repair.commit();
    expect((await readState()).dependencies).toEqual(saved.dependencies);
    repair.end();
    await change;
  });

  test("a confirmation superseded after its turn yielded is announced cleared, never confirmed", async () => {
    const harness = await start();
    harness.approval = "explicit";
    const held = await harness.transactions.run({ kind: "add", name: "octokit" });
    const repair = repairingStart(harness);
    const confirmed = harness.transactions.confirm(held.changeId, true);
    await vi.waitFor(() => expect(outcomes(harness)).toContain("add:started"));
    await repair.commit();
    // Vendoring does not wait for the start: it supersedes the change waiting again.
    harness.approval = "none";
    await harness.transactions.vendor([`${server.origin}/lib/a.js`]);
    repair.end();
    await expect(confirmed).rejects.toBeInstanceOf(HistoryStateError);
    expect(
      harness.events
        .filter((event) => event.kind === "confirmation-resolved")
        .map((event) => (event as { resolution: string }).resolution),
    ).toEqual(["cleared"]);
  });

  test("a change whose turn yielded keeps its id and announces its start once", async () => {
    const harness = await start();
    const repair = repairingStart(harness);
    const change = harness.transactions.run({ kind: "add", name: "left-pad" });
    await vi.waitFor(() => expect(outcomes(harness)).toEqual(["add:started"]));
    await repair.commit();
    // A vendored revision moves the accepted files before the next turn.
    await harness.transactions.vendor([`${server.origin}/lib/a.js`]);
    repair.end();
    const result = await change;
    expect(result.outcome).toBe("accepted");
    expect(
      harness.events
        .filter(
          (event) =>
            event.kind === "dependency-change" &&
            event.origin === "add" &&
            event.outcome === "started",
        )
        .map((event) => (event as { changeId: string }).changeId),
    ).toEqual([result.changeId]);
  });

  // Review of stage 4: a change that arrives while a held start resumes its repair waits for the
  // start to end before its turn, so vendoring (a resumed folder save's URL imports, which the
  // start's end waits for) is not queued behind it.
  test("vendors while an agent's change waits for a held start's repair to end", async () => {
    const harness = await start();
    let ended!: () => void;
    harness.resuming = new Promise<void>((resolve) => {
      ended = resolve;
    });
    let waited = false;
    const change = harness.transactions.check(true).then(() => {
      waited = true;
    });
    const vendored = await harness.transactions.vendor([`${server.origin}/lib/a.js`]);
    expect(vendored).toMatchObject({ outcome: "accepted", origin: "vendor" });
    expect(waited).toBe(false);
    ended();
    await change;
    expect(waited).toBe(true);
  });

  test("a refused admission removes the fetched files and runs no install", async () => {
    const harness = await start();
    harness.refuse = "src/app.tsx: greet is not exported";
    const kept = await readProjectDependencyFiles(root);
    const result = await harness.transactions.vendor([`${server.origin}/lib/a.js`]);
    expect(result.outcome).toBe("refused");
    expect(result.diagnostics.map((row) => row.code)).toEqual([
      "KST_DEPENDENCY_CHANGE_ADMISSION_FAILED",
      "KST_IMPORT_NOT_DIRECT_DEPENDENCY",
    ]);
    expect(result.diagnostics[0]!.repair).toEqual({
      id: "revise-dependency-change",
      params: { changeId: result.changeId, origin: "vendor" },
    });
    expect(await readProjectDependencyFiles(root)).toEqual(kept);
    expect(harness.manager.calls).toEqual([]);
  });

  test("an unaccepted dependency-file edit on disk holds vendoring and stays on disk", async () => {
    const harness = await start();
    const edited = `${JSON.stringify({ name: "app", dependencies: { ms: "^2.1.2", zod: "^3" } })}\n`;
    await writeFile(join(root, "package.json"), edited);
    server.requests.clear();
    const result = await harness.transactions.vendor([`${server.origin}/lib/a.js`]);
    expect(result).toMatchObject({ outcome: "held", origin: "vendor" });
    expect(result.diagnostics[0]!.repair).toMatchObject({ params: { reason: "dirty-workspace" } });
    expect(await readFile(join(root, "package.json"), "utf8")).toBe(edited);
    expect(server.requests.size).toBe(0);
    expect(harness.admitted).toEqual([]);
  });

  test("a module that cannot be fetched refuses with KST_URL_VENDORING_FAILED", async () => {
    const harness = await start();
    const result = await harness.transactions.vendor([`${server.origin}/broken/root.js`]);
    expect(result.outcome).toBe("refused");
    expect(result.diagnostics.map((row) => [row.code, row.repair])).toEqual([
      [
        "KST_URL_VENDORING_FAILED",
        {
          id: "fix-url-import",
          params: { url: `${server.origin}/broken/gone.js`, reason: "status" },
        },
      ],
    ]);
    expect(harness.admitted).toEqual([]);
  });

  test("restoring a revision with vendored files needs no network", async () => {
    const harness = await start();
    const before = harness.accepted;
    const url = `${server.origin}/lib/a.js`;
    await harness.transactions.vendor([url]);
    const vendored = harness.accepted;
    const restore = (files: readonly ProjectDependencyFileV1[]) =>
      harness.transactions.restore({
        files,
        admit: async ({ files: restored, committed }) => {
          await committed();
          harness.accepted = restored;
          return { acceptedRevisionId: "apr2_b3:restored" };
        },
        committed: () => true,
      });
    await restore(before);
    expect(vendorFiles(await readProjectDependencyFiles(root))).toEqual([]);
    // The fixture server stops: the restore reads the revision's own files.
    await server.close();
    await restore(vendored);
    expect(await readProjectDependencyFiles(root)).toEqual(vendored);
    // The restored lock records the URL, so admission does not ask to vendor it again.
    const dependencies = await resolve(await readProjectDependencyFiles(root));
    expect(urlImportRuleOf(dependencies, "local")(url, [url])).toBeUndefined();
    server = await startUrlModuleServer(URL_IMPORT_ROUTES);
  });
});

describe("dependency install", () => {
  test("installs the files as they are, updating the lockfile only when it does not satisfy the manifest", async () => {
    expect(dependencyInstallArgs("pnpm", root)).toEqual([
      "install",
      "--no-frozen-lockfile",
      "--prefer-frozen-lockfile",
    ]);
    expect(dependencyInstallArgs("npm", root)).toEqual(["ci", "--no-audit", "--no-fund"]);
    await mkdir(join(root, "node_modules"));
    expect(dependencyInstallArgs("npm", root)).toEqual(["install", "--no-audit", "--no-fund"]);
  });

  test("an npm lockfile-only pass drops the hidden lockfile it rewrote, so the install reads the installed tree", async () => {
    await writeFile(
      join(root, "package.json"),
      `${JSON.stringify({ name: "app", dependencies: { ms: "^2.1.2" } })}\n`,
    );
    await writeFile(join(root, "package-lock.json"), "{}\n");
    await mkdir(join(root, "node_modules"));
    await writeFile(join(root, "node_modules", ".package-lock.json"), "{}");
    const accepted = await readProjectDependencyFiles(root);
    const calls: string[] = [];
    const hidden: boolean[] = [];
    const npmLockfile = {
      manager: "npm",
      instances: new Map([["ms", { name: "ms", version: "2.1.2" }]]),
    } as unknown as Lockfile;
    transactions = createDependencyTransactions({
      root,
      release: null,
      approval: () => "explicit",
      emit: () => undefined,
      runManager: async (_root, manager, args) => {
        calls.push(`${manager} ${args.join(" ")}`);
        hidden.push(
          await readFile(join(root, "node_modules", ".package-lock.json")).then(
            () => true,
            () => false,
          ),
        );
        if (args.includes("--package-lock-only"))
          await writeFile(join(root, "node_modules", ".package-lock.json"), "{}");
      },
      resolve: async (files) =>
        ({
          root,
          identity: identityOf(files),
          lockfile: () => npmLockfile,
          installedPackageNames: new Set(["ms"]),
        }) as unknown as ProjectDependencies,
      maintainers: async () => [],
      session: {
        acceptedFiles: async () => accepted,
        currentIdentity: () => "",
        deferral: async () => undefined,
        exclusive: (operation) =>
          operation({
            admit: async () => ({
              kind: "accepted",
              acceptedRevisionId: "apr2_b3:1",
              deliver: async () => undefined,
            }),
            adopt: async () => {
              throw new Error("unused");
            },
          }),
      },
    });
    await transactions.run({ kind: "update", name: "ms" });
    expect(calls).toEqual([
      "npm update --no-audit --no-fund ms --package-lock-only",
      "npm install --no-audit --no-fund",
    ]);
    expect(hidden).toEqual([true, false]);
  });

  test("start installs the accepted files and keeps the edited ones on disk for the observed change", async () => {
    await writeState({ dependencies: { ms: "^2.1.2" }, locked: ["ms@2.1.2"] });
    const accepted = await identifyDependencyFiles(await readProjectDependencyFiles(root));
    await writeState({
      dependencies: { ms: "^2.1.2", evil: "^1.0.0" },
      locked: ["evil@1.0.0", "ms@2.1.2"],
    });
    const edited = await readProjectDependencyFiles(root);
    const manager = fakeManager();
    const checked: string[] = [];
    const files = await installAcceptedDependencyFiles({
      root,
      accepted,
      runManager: manager.run!,
      check: async (candidate) => {
        checked.push(identityOf(candidate.files));
      },
    });
    expect(files).toEqual(accepted);
    expect(checked).toEqual([identityOf(accepted.files)]);
    expect(await installed()).toBe("ms@2.1.2\n");
    expect(await readProjectDependencyFiles(root)).toEqual(edited);
    // A failed install refuses the start and leaves the edited files on disk.
    manager.failNext = "install";
    await expect(
      installAcceptedDependencyFiles({
        root,
        accepted,
        runManager: manager.run!,
        check: async () => undefined,
      }),
    ).rejects.toMatchObject({ code: "KST_DEPENDENCY_NOT_INSTALLED" });
    expect(await readProjectDependencyFiles(root)).toEqual(edited);
  });

  test("a start with unchanged dependency files runs no manager once an install recorded them", async () => {
    await writeState({ dependencies: { ms: "^2.1.2" }, locked: ["ms@2.1.2"] });
    const accepted = await identifyDependencyFiles(await readProjectDependencyFiles(root));
    const manager = fakeManager();
    const start = () =>
      installAcceptedDependencyFiles({
        root,
        accepted,
        runManager: manager.run!,
        check: async () => undefined,
      });
    // No record yet (a tree no Karst install wrote): the start installs and records it.
    expect(await start()).toEqual(accepted);
    expect(manager.calls).toEqual(["pnpm install --no-frozen-lockfile --prefer-frozen-lockfile"]);
    expect(await start()).toEqual(accepted);
    expect(manager.calls).toHaveLength(1);
    // Accepted files without ids (their tree no longer retained) still compare by bytes.
    const unidentified = await installAcceptedDependencyFiles({
      root,
      accepted: { files: accepted.files, contentIds: new Map() },
      runManager: manager.run!,
      check: async () => undefined,
    });
    expect(unidentified.files).toBe(accepted.files);
    expect(unidentified.contentIds).toEqual(accepted.contentIds);
    expect(manager.calls).toHaveLength(1);
    // An install that fails leaves no record, so the next start installs again.
    await writeState({
      dependencies: { ms: "^2.1.2", evil: "^1.0.0" },
      locked: ["evil@1.0.0", "ms@2.1.2"],
    });
    const edited = await identifyDependencyFiles(await readProjectDependencyFiles(root));
    manager.failNext = "install";
    await expect(
      installAcceptedDependencyFiles({
        root,
        accepted: edited,
        runManager: manager.run!,
        check: async () => undefined,
      }),
    ).rejects.toMatchObject({ code: "KST_DEPENDENCY_NOT_INSTALLED" });
    await writeState({ dependencies: { ms: "^2.1.2" }, locked: ["ms@2.1.2"] });
    await start();
    expect(manager.calls).toHaveLength(3);
    // Removing node_modules removes the record with it.
    await rm(join(root, "node_modules"), { recursive: true, force: true });
    await start();
    expect(manager.calls).toHaveLength(4);
  });

  test("a first start without an accepted revision runs no manager on the files karst create installed", async () => {
    await writeState({ dependencies: { ms: "^2.1.2" }, locked: ["ms@2.1.2"] });
    // `karst create` installs, then records the files it installed.
    await mkdir(join(root, "node_modules"));
    await recordInstalledDependencyFiles(root);
    const found = await identifyDependencyFiles(await readProjectDependencyFiles(root));
    const manager = fakeManager();
    const start = () =>
      installAcceptedDependencyFiles({
        root,
        accepted: null,
        runManager: manager.run!,
        check: async () => undefined,
      });
    // The caller's read of the returned files is their release check.
    expect(await start()).toEqual(found);
    expect(manager.calls).toEqual([]);
    // Files that differ from the record install.
    await writeState({
      dependencies: { ms: "^2.1.2", evil: "^1.0.0" },
      locked: ["evil@1.0.0", "ms@2.1.2"],
    });
    await start();
    expect(manager.calls).toEqual(["pnpm install --no-frozen-lockfile --prefer-frozen-lockfile"]);
  });

  test("start keeps a copy of the edited files when it cannot write them back", async () => {
    await writeState({ dependencies: { ms: "^2.1.2" }, locked: ["ms@2.1.2"] });
    const accepted = await identifyDependencyFiles(await readProjectDependencyFiles(root));
    await writeState({
      dependencies: { ms: "^2.1.2", evil: "^1.0.0" },
      locked: ["evil@1.0.0", "ms@2.1.2"],
    });
    const edited = await readProjectDependencyFiles(root);
    // The install leaves a directory where package.json was, so no write-back can replace it.
    const runManager: DependencyManagerRunner = async () => {
      await rm(join(root, "package.json"));
      await mkdir(join(root, "package.json", "blocked"), { recursive: true });
    };
    const error = await installAcceptedDependencyFiles({
      root,
      accepted,
      runManager,
      check: async () => undefined,
    }).then(
      () => undefined,
      (caught: unknown) => caught,
    );
    expect(error).toMatchObject({
      code: "KST_DEPENDENCY_FILE_UNUSABLE",
      repair: { params: { reason: "write-back-failed" } },
    });
    const kept = (error as { repair: { params: { file: string } } }).repair.params.file;
    expect(kept.startsWith(".karst/state/dependency-edits/")).toBe(true);
    expect(await readProjectDependencyFiles(join(root, ...kept.split("/")))).toEqual(edited);
  });

  test.each(["npm", "pnpm"] as const)(
    "%s: start refuses an accepted lockfile whose karst entry names another build than the project's archive, before installing",
    async (manager) => {
      // `karst create` writes the pair: the archive, and a lock of its integrity it installs.
      await mkdir(join(root, ".karst-release"));
      await writeFile(join(root, RELEASE_ARCHIVE), "build B");
      await writeReleaseProject(manager, "build B");
      await mkdir(join(root, "node_modules/karst"), { recursive: true });
      await writeFile(join(root, "node_modules/karst/build"), "B");
      await recordInstalledDependencyFiles(root);
      const created = await identifyDependencyFiles(await readProjectDependencyFiles(root));
      // A history carried from another build (#6549: a karstbox backup's), whose lock names it.
      await writeReleaseProject(manager, "build A");
      const carried = await identifyDependencyFiles(await readProjectDependencyFiles(root));
      await writeReleaseProject(manager, "build B");
      const calls: string[] = [];
      const start = (accepted: typeof created) =>
        installAcceptedDependencyFiles({
          root,
          accepted,
          runManager: async (_root, name, args) => {
            calls.push(`${name} ${args.join(" ")}`);
          },
          check: async () => undefined,
        });
      await expect(start(carried)).rejects.toMatchObject({
        code: "KST_RELEASE_ARCHIVE_MISMATCH",
        repair: {
          id: "upgrade-project-release",
          params: {
            file: manager === "npm" ? "package-lock.json" : "pnpm-lock.yaml",
            reason: "integrity",
            recorded: integrityOf("build A"),
            archive: integrityOf("build B"),
          },
        },
      });
      // Nothing installed, and the files on disk are back.
      expect(calls).toEqual([]);
      expect(await readFile(join(root, "node_modules/karst/build"), "utf8")).toBe("B");
      expect(await readProjectDependencyFiles(root)).toEqual(created.files);
      // An install of the pair runs (here without an install record, as after a manual install).
      await rm(join(root, "node_modules/.karst-installed.json"));
      await start(created);
      expect(calls).toHaveLength(1);
      // A lock entry for an archive the project lacks names a build it cannot check.
      await rm(join(root, "node_modules/.karst-installed.json"), { force: true });
      await rm(join(root, RELEASE_ARCHIVE));
      await expect(start(created)).rejects.toMatchObject({
        code: "KST_RELEASE_ARCHIVE_MISMATCH",
        repair: { params: { reason: "missing", archive: null } },
      });
      expect(calls).toHaveLength(1);
    },
  );

  test("karst start holds the mutation lease through the install, without accepted history", async () => {
    await writeFile(
      join(root, "karst.config.json"),
      `${JSON.stringify({
        data: { database: { kind: "pglite" } },
        agent: { protocols: ["patch"] },
      })}\n`,
    );
    await writeFile(
      join(root, "package.json"),
      `${JSON.stringify({ name: "app", dependencies: {} })}\n`,
    );
    await writeFile(
      join(root, "package-lock.json"),
      `${JSON.stringify({
        name: "app",
        lockfileVersion: 3,
        requires: true,
        packages: { "": { name: "app" } },
      })}\n`,
    );
    const project = await validateProjectRoot(root, nodeProjectRootFileSystem);
    const probes: unknown[] = [];
    const runManager: DependencyManagerRunner = async (_root, manager) => {
      probes.push(
        await acquireProjectMutationLease(project).then(
          async (lease) => {
            await lease.close();
            return "acquired";
          },
          (error: unknown) => error,
        ),
      );
      throw dependencyInstallFailed(manager, "install-failed", manager, `${manager} exited 1`);
    };
    await expect(
      startNodeProjectService(
        project,
        {},
        { clientTransform: "in-process", observeDependencyChanges: { runManager } },
      ),
    ).rejects.toMatchObject({
      code: "KST_DEPENDENCY_NOT_INSTALLED",
      repair: { params: { reason: "install-failed" } },
    });
    expect(probes).toEqual([expect.objectContaining({ code: "KST_MUTATION_LEASE_UNAVAILABLE" })]);
    // The refused start released the lease.
    await (await acquireProjectMutationLease(project)).close();
  });

  test("runs with strict script policy off and without a parent manager's settings", () => {
    const environment = dependencyInstallEnvironment({
      PATH: "/bin",
      npm_config_user_agent: "pnpm",
      npm_execpath: "/x",
      NODE_OPTIONS: "--inspect",
      UNSPLASH_ACCESS_KEY: "host-only",
      HOME: "/home",
    });
    expect(environment).toEqual({
      PATH: "/bin",
      HOME: "/home",
      npm_config_strict_allow_scripts: "false",
      pnpm_config_strict_dep_builds: "false",
    });
  });

  test("a file event schedules the check after its quiet period", async () => {
    await writeState({ dependencies: {}, locked: [] });
    const checks: boolean[] = [];
    const watcher = watchDependencyFiles({
      root,
      quietMs: 30,
      auditMs: 0,
      check: async (retry) => {
        checks.push(retry);
      },
    });
    try {
      await writeFile(join(root, "package.json"), "{}\n");
      await vi.waitFor(() => expect(checks).toEqual([false]));
    } finally {
      watcher.close();
    }
  });
});
