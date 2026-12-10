import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  acquireProjectMutationLease,
  admissionConfirmationsForConfiguration,
  nodeProjectRootFileSystem,
  PRODUCTION_AGENT_PROTOCOL_REGISTRY,
  PRODUCTION_INSTRUCTION_SET_REGISTRY,
  resolveKarstConfiguration,
  validateProjectRoot,
} from "@karst/project-service";
import { createFileAcceptedProjectHistory } from "@karst/authoring/project-session";
import { runCli } from "../src/bin.js";
import { sanitizeInstallEnvironment } from "../src/create.js";
import { packageManagerPolicy } from "../src/create-templates.js";
import { releaseDirectDependencies, type UpgradeDependencies } from "../src/upgrade.js";

const BEFORE = `0.0.0-dev.g${"a".repeat(40)}`;
const AFTER = `0.0.0-dev.g${"b".repeat(40)}`;
/** The new release's resolution cutoff. */
const CUTOFF = "2026-03-01T00:00:00.000Z";
/** A build of a commit whose hash orders above `AFTER`'s. */
const NEWER = `0.0.0-dev.g${"c".repeat(40)}`;
const OLD_PIN = {
  parent: "@kobalte/core",
  parentVersion: "2.0.0-alpha.2",
  dependency: "@floating-ui/dom",
  version: "1.7.6",
};
const NEW_PIN = {
  parent: "@kobalte/core",
  parentVersion: "2.0.0-alpha.3",
  dependency: "@floating-ui/dom",
  version: "1.8.0",
};
/** The running release's direct packages; `@lucide/solid` joined after the fixture was created. */
const RELEASE_DIRECT = releaseDirectDependencies();
const LUCIDE = RELEASE_DIRECT["@lucide/solid"]!;
const OLD_SOLID = "2.0.0-rc.5";
const SIGNALS = RELEASE_DIRECT["@solidjs/signals"]!;
/** A project created by an older release: before Lucide, with that release's Solid. */
const CREATED_DEPENDENCIES = Object.freeze({
  karst: "file:.karst-release/karst.tgz",
  ...Object.fromEntries(
    Object.entries(RELEASE_DIRECT).filter(([name]) => name !== "@lucide/solid"),
  ),
  "@solidjs/signals": OLD_SOLID,
  "solid-js": OLD_SOLID,
});
/** The running release's direct packages with the project's `karst`. */
const UPGRADED_DEPENDENCIES: Readonly<Record<string, string>> = Object.freeze({
  karst: "file:.karst-release/karst.tgz",
  ...RELEASE_DIRECT,
});
/** `karst create` holds `solid-js`'s ranged `@solidjs/signals` edge at the version it declares. */
const WORKSPACE =
  "packages:\n  - .\noverrides:\n  '@kobalte/core@2.0.0-alpha.2>@floating-ui/dom': 1.7.6\n" +
  `  'solid-js>@solidjs/signals': ${OLD_SOLID}\n  'left-pad': 1.3.0\n`;
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const integrityOf = (bytes: string | Buffer) =>
  `sha512-${createHash("sha512").update(bytes).digest("base64")}`;

/** A lockfile as `manager` writes one, locking `karst` to the release archive at `version` and `integrity`. */
function releaseLock(manager: "npm" | "pnpm", version: string, integrity: string): string {
  const specifier = "file:.karst-release/karst.tgz";
  if (manager === "npm")
    return `${JSON.stringify({
      name: "my-project",
      lockfileVersion: 3,
      requires: true,
      packages: {
        "": { name: "my-project", dependencies: { karst: specifier } },
        "node_modules/karst": { version, resolved: specifier, integrity },
      },
    })}\n`;
  return (
    `lockfileVersion: '9.0'\n\nsettings:\n  autoInstallPeers: true\n  excludeLinksFromLockfile: false\n\n` +
    `importers:\n\n  .:\n    dependencies:\n      karst:\n        specifier: ${specifier}\n        version: ${specifier}\n\n` +
    `packages:\n\n  karst@${specifier}:\n    resolution: {integrity: ${integrity}, tarball: ${specifier}}\n    version: ${version}\n\n` +
    `snapshots:\n\n  karst@${specifier}: {}\n`
  );
}

async function fixture(manager: "npm" | "pnpm" = "pnpm") {
  const cwd = await mkdtemp(join(tmpdir(), "trl-upgrade-"));
  roots.push(cwd);
  const root = join(cwd, "my project");
  await mkdir(join(root, ".karst/state"), { recursive: true });
  await mkdir(join(root, "src"));
  await mkdir(join(root, "node_modules/karst"), { recursive: true });
  await mkdir(join(root, ".karst-release"));
  await writeFile(
    join(root, "karst.config.json"),
    JSON.stringify({
      data: { database: { kind: "pglite" } },
      agent: { protocols: ["patch"] },
      // A folder-sourced project under test: its `src/` is what upgrade must preserve.
      authoring: { nativeFilesystem: true },
    }),
  );
  const manifest = JSON.stringify({
    name: "my-project",
    private: true,
    karst: { createdWith: { packageManager: `${manager}@12.0.0` } },
    dependencies: CREATED_DEPENDENCIES,
    scripts: { start: "karst start" },
    ...(manager === "npm"
      ? {
          overrides: {
            "@floating-ui/dom@^1.7.6": "1.7.6",
            "@solidjs/signals": OLD_SOLID,
            "left-pad": "1.3.0",
          },
        }
      : {}),
  });
  const lock = manager === "pnpm" ? "pnpm-lock.yaml" : "package-lock.json";
  await writeFile(join(root, "package.json"), manifest);
  const previousLock = releaseLock(manager, BEFORE, integrityOf("previous archive"));
  await writeFile(join(root, lock), previousLock);
  await writeFile(join(root, ".karst-release/karst.tgz"), "previous archive");
  await writeFile(
    join(root, "node_modules/karst/package.json"),
    JSON.stringify({ name: "karst", version: BEFORE }),
  );
  await writeFile(
    join(root, "node_modules/karst/release-metadata.json"),
    JSON.stringify({ libraryPartition: { pins: [OLD_PIN] } }),
  );
  if (manager === "pnpm") await writeFile(join(root, "pnpm-workspace.yaml"), WORKSPACE);
  await writeFile(join(root, "src/App.tsx"), "saved source");
  await writeFile(join(root, ".karst/state/history.db"), "durable history and data");
  const archive = Buffer.from("new archive");
  const archivePath = join(cwd, "new.tgz");
  await writeFile(archivePath, archive);
  const notes: string[] = [];
  /** The lockfile the manager's install saw, and the one it writes. */
  const locks = { seen: "", written: releaseLock(manager, AFTER, integrityOf(archive)) };
  const run = vi.fn(async (_command: string, args: readonly string[], childCwd: string) => {
    if (args[0] === "--version") return { exitCode: 0, stdout: "12.0.0\n" };
    // npm's own bound: none configured.
    if (args[0] === "config") return { exitCode: 0, stdout: "before=null\nmin-release-age=null\n" };
    const dependency = args.find((arg) => arg.startsWith("karst@"));
    if (dependency !== undefined || args[0] === "update") {
      const current = JSON.parse(await readFile(join(childCwd, "package.json"), "utf8"));
      if (dependency !== undefined) current.dependencies.karst = dependency.slice("karst@".length);
      await writeFile(join(childCwd, "package.json"), JSON.stringify(current));
      locks.seen = await readFile(join(childCwd, lock), "utf8");
      await writeFile(join(childCwd, lock), locks.written);
      await writeFile(
        join(childCwd, "node_modules/karst/package.json"),
        JSON.stringify({ name: "karst", version: AFTER }),
      );
    }
    return { exitCode: 0, stdout: "" };
  });
  const warm = vi.fn(async () => {});
  const readmit = vi.fn(async () => {});
  const dependencies: UpgradeDependencies = {
    cwd,
    releaseVersion: AFTER,
    closurePins: [NEW_PIN],
    resolutionCutoff: CUTOFF,
    directReleasePackages: RELEASE_DIRECT,
    // The fixture project carries no release patches; the patch case sets both sides.
    releasePatches: [],
    localRelease: {
      path: archivePath,
      version: AFTER,
      integrity: integrityOf(archive),
    },
    processRunner: { run },
    warmReleaseCompileCache: warm,
    readmit,
    io: { out: (message) => notes.push(message), error: (message) => notes.push(message) },
  };
  return {
    cwd,
    root,
    lock,
    previousLock,
    locks,
    manifest,
    archive,
    dependencies,
    notes,
    run,
    warm,
    readmit,
  };
}

describe("karst upgrade", () => {
  it.each(["npm", "pnpm"] as const)(
    "upgrades an explicit directory with %s and preserves source/state and prior install inputs",
    async (manager) => {
      const f = await fixture(manager);
      expect(await runCli(["upgrade", "my project"], { upgrade: f.dependencies })).toBe(0);
      const manifest = JSON.parse(await readFile(join(f.root, "package.json"), "utf8"));
      // Every release package takes the release version: the one added since creation and the
      // older release's Solid, which the release check would refuse.
      expect(manifest.dependencies).toEqual(UPGRADED_DEPENDENCIES);
      expect(f.notes).toContain(
        `Declaring release packages: @lucide/solid@${LUCIDE}, @solidjs/signals@${SIGNALS}, ` +
          `solid-js@${RELEASE_DIRECT["solid-js"]}`,
      );
      expect(await readFile(join(f.root, manifest.dependencies.karst.slice(5)))).toEqual(f.archive);
      expect(await readFile(join(f.root, "src/App.tsx"), "utf8")).toBe("saved source");
      expect(await readFile(join(f.root, ".karst/state/history.db"), "utf8")).toBe(
        "durable history and data",
      );
      const backups = await readdir(join(f.root, ".karst/upgrades"));
      expect(backups).toHaveLength(1);
      const backup = join(f.root, ".karst/upgrades", backups[0]!);
      expect(await readFile(join(backup, "package.json"), "utf8")).toBe(f.manifest);
      expect(await readFile(join(backup, f.lock), "utf8")).toBe(f.previousLock);
      expect(await readFile(join(backup, "karst.tgz"), "utf8")).toBe("previous archive");
      // npm updated without the lock's `karst` entry, so it read the archive; pnpm's lock stayed.
      if (manager === "npm")
        expect(JSON.parse(f.locks.seen).packages).toEqual({
          "": { name: "my-project", dependencies: { karst: "file:.karst-release/karst.tgz" } },
        });
      else expect(f.locks.seen).toBe(f.previousLock);
      // The installed release's closure pins are replaced by the new release's, and a release
      // package's override takes the release version (npm refuses one that holds a direct
      // dependency at another spec); other overrides stay.
      if (manager === "pnpm") {
        expect(await readFile(join(f.root, "pnpm-workspace.yaml"), "utf8")).toBe(
          "packages:\n  - .\noverrides:\n  '@kobalte/core@2.0.0-alpha.3>@floating-ui/dom': 1.8.0\n" +
            `  'solid-js>@solidjs/signals': ${SIGNALS}\n  'left-pad': 1.3.0\n`,
        );
        expect(await readFile(join(backup, "pnpm-workspace.yaml"), "utf8")).toBe(WORKSPACE);
      } else {
        // The pin rules come first: npm takes the first rule a key matches.
        expect(Object.entries(manifest.overrides as object)).toEqual([
          ["@floating-ui/dom@^1.8.0", "1.8.0"],
          ["@solidjs/signals", SIGNALS],
          ["left-pad", "1.3.0"],
        ]);
      }
      expect(f.warm).toHaveBeenCalledWith(f.root);
      expect(f.readmit).toHaveBeenCalledOnce();
      expect(f.run.mock.calls.every((call) => call[2] === f.root)).toBe(true);
      // npm's install and frozen check resolve within the new release's cutoff; pnpm's take
      // pnpm's own release age.
      const installs = f.run.mock.calls.filter(
        (call) => call[1][0] !== "--version" && call[1][0] !== "config",
      );
      expect(installs).toHaveLength(2);
      for (const call of installs) {
        const environment = (call as unknown[])[3] as NodeJS.ProcessEnv;
        if (manager === "npm") expect(environment.npm_config_before).toBe(CUTOFF);
        else
          expect(
            Object.keys(environment).filter((key) =>
              /^(?:npm_config_before|pnpm_config_minimum_release_age.*)$/iu.test(key),
            ),
          ).toEqual([]);
      }
      expect(f.notes.join("\n")).toContain(`Upgraded ${f.root} to ${AFTER}`);
    },
  );

  // A start refuses a lock whose `karst` names another build than the archive, so upgrade, the
  // repair it names, refuses to end with one, even when the installed version matches.
  it.each(["npm", "pnpm"] as const)(
    "fails when %s locks karst at another build than the release archive",
    async (manager) => {
      const f = await fixture(manager);
      const other = integrityOf("another build");
      f.locks.written = releaseLock(manager, AFTER, other);
      expect(await runCli(["upgrade", f.root], { upgrade: f.dependencies })).toBe(1);
      expect(f.notes.join("\n")).toContain(
        `KST_PROJECT_UPGRADE_FAILED: ${f.lock} locks karst at ${other}, not the release archive's ${f.dependencies.localRelease!.integrity}`,
      );
      expect(f.readmit).not.toHaveBeenCalled();
    },
  );

  it("holds a release package at the release version in the group the project declares it in", async () => {
    const f = await fixture("pnpm");
    const manifest = JSON.parse(f.manifest);
    manifest.devDependencies = { "@lucide/solid": "1.0.0" };
    await writeFile(join(f.root, "package.json"), JSON.stringify(manifest));
    expect(await runCli(["upgrade", f.root], { upgrade: f.dependencies })).toBe(0);
    const after = JSON.parse(await readFile(join(f.root, "package.json"), "utf8"));
    const { "@lucide/solid": _lucide, ...runtime } = UPGRADED_DEPENDENCIES;
    expect(after.dependencies).toEqual(runtime);
    expect(after.devDependencies).toEqual({ "@lucide/solid": LUCIDE });
  });

  it("declares nothing for a project that holds every release package at the release version", async () => {
    const f = await fixture("pnpm");
    const manifest = JSON.parse(f.manifest);
    manifest.dependencies = UPGRADED_DEPENDENCIES;
    await writeFile(join(f.root, "package.json"), JSON.stringify(manifest));
    expect(await runCli(["upgrade", f.root], { upgrade: f.dependencies })).toBe(0);
    expect(f.notes.join("\n")).not.toContain("Declaring release packages");
  });

  it.each(["npm", "pnpm"] as const)(
    "rewrites the %s project's release patches to exactly the new release's",
    async (manager) => {
      const patch = (name: string, version: string, content: string) => ({
        name,
        version,
        path: `patches/${name.replace("/", "__")}@${version}.patch`,
        content,
      });
      const kept = patch("solid-js", "2.0.0", "old solid-js patch\n");
      const dropped = patch("@earendil-works/pi-agent-core", "1.7.0", "old pi patch\n");
      const changed = patch("solid-js", "2.0.0", "new solid-js patch\n");
      const added = patch("@kobalte/core", "2.1.0", "new kobalte patch\n");
      const f = await fixture(manager);
      // The project as `karst create` wrote it under the older release, plus a patch of its own.
      for (const file of packageManagerPolicy(manager, undefined, [], [], [dropped, kept])) {
        if (file.path === ".npmrc") continue;
        const path = join(f.root, file.path);
        const text =
          file.path === "pnpm-workspace.yaml"
            ? `${WORKSPACE}${file.content.slice(file.content.indexOf("patchedDependencies:"))}`
            : file.content;
        await mkdir(join(path, ".."), { recursive: true });
        await writeFile(path, text);
      }
      await writeFile(join(f.root, "patches/own.patch"), "the project's own patch\n");
      const workspaceBefore =
        manager === "pnpm" ? await readFile(join(f.root, "pnpm-workspace.yaml"), "utf8") : "";
      const applierBefore =
        manager === "npm" ? await readFile(join(f.root, "patches/apply.mjs"), "utf8") : "";

      expect(
        await runCli(["upgrade", f.root], {
          upgrade: { ...f.dependencies, releasePatches: [changed, added] },
        }),
      ).toBe(0);
      const expected = packageManagerPolicy(manager, undefined, [], [], [changed, added]);
      const patchFiles = (await readdir(join(f.root, "patches"))).sort();
      expect(patchFiles).toEqual(
        [
          "own.patch",
          ...expected
            .filter((file) => file.path.startsWith("patches/"))
            .map((f) => f.path.slice(8)),
        ].sort(),
      );
      for (const file of expected.filter((file) => file.path.startsWith("patches/")))
        expect(await readFile(join(f.root, file.path), "utf8"), file.path).toBe(file.content);
      expect(await readFile(join(f.root, "patches/own.patch"), "utf8")).toBe(
        "the project's own patch\n",
      );
      const backup = join(
        f.root,
        ".karst/upgrades",
        (await readdir(join(f.root, ".karst/upgrades")))[0]!,
      );
      expect(await readFile(join(backup, dropped.path), "utf8")).toBe(dropped.content);
      expect(await readFile(join(backup, kept.path), "utf8")).toBe(kept.content);
      if (manager === "pnpm") {
        const workspace = await readFile(join(f.root, "pnpm-workspace.yaml"), "utf8");
        const policy = expected.find((file) => file.path === "pnpm-workspace.yaml")!.content;
        expect(workspace.slice(workspace.indexOf("patchedDependencies:"))).toBe(
          policy.slice(policy.indexOf("patchedDependencies:")),
        );
        expect(workspace).toContain(
          `  'solid-js>@solidjs/signals': ${SIGNALS}\n  'left-pad': 1.3.0\n`,
        );
        expect(await readFile(join(backup, "pnpm-workspace.yaml"), "utf8")).toBe(workspaceBefore);
      } else {
        expect(await readFile(join(backup, "patches/apply.mjs"), "utf8")).toBe(applierBefore);
      }
    },
  );

  // Each shape defeats the line rewrite: an inline map or a commented key line leaves a second
  // `patchedDependencies` key, CRLF endings hide the key line, and a column-0 comment ends the
  // rewritten block early so a stale entry stays.
  const OLD_ENTRY = "'solid-js@2.0.0': patches/solid-js@2.0.0.patch";
  it.each([
    ["an inline map", `${WORKSPACE}patchedDependencies: {${OLD_ENTRY}}\n`],
    ["a comment on the key line", `${WORKSPACE}patchedDependencies: # release\n  ${OLD_ENTRY}\n`],
    ["CRLF endings", `${WORKSPACE}patchedDependencies:\n  ${OLD_ENTRY}\n`.replaceAll("\n", "\r\n")],
    [
      "a column-0 comment inside the block",
      `${WORKSPACE}patchedDependencies:\n  'a@1.0.0': patches/a.patch\n# note\n  ${OLD_ENTRY}\n`,
    ],
  ])("refuses a pnpm workspace with %s, writing nothing", async (_shape, workspace) => {
    const f = await fixture("pnpm");
    await writeFile(join(f.root, "pnpm-workspace.yaml"), workspace);
    const releasePatches = [
      { name: "solid-js", version: "2.0.5", path: "patches/solid-js@2.0.5.patch", content: "x\n" },
    ];
    expect(
      await runCli(["upgrade", f.root], { upgrade: { ...f.dependencies, releasePatches } }),
    ).toBe(1);
    expect(f.notes.join("\n")).toContain("KST_PROJECT_UPGRADE_FAILED");
    expect(f.notes.join("\n")).toContain("patchedDependencies");
    expect(await readFile(join(f.root, "pnpm-workspace.yaml"), "utf8")).toBe(workspace);
    expect(await readFile(join(f.root, "package.json"), "utf8")).toBe(f.manifest);
    expect(await readdir(f.root)).not.toContain("patches");
    expect(await readdir(join(f.root, ".karst"))).not.toContain("upgrades");
    expect(f.run.mock.calls.filter((call) => call[1][0] !== "--version")).toEqual([]);
  });

  it("uses the current directory without a positional argument", async () => {
    const f = await fixture();
    expect(await runCli(["upgrade"], { upgrade: { ...f.dependencies, cwd: f.root } })).toBe(0);
  });

  it("never rewrites karst.config.json, so omitted keys keep taking the release defaults", async () => {
    const f = await fixture();
    const path = join(f.root, "karst.config.json");
    const before = await readFile(path, "utf8");
    expect(await runCli(["upgrade", "my project"], { upgrade: f.dependencies })).toBe(0);
    expect(await readFile(path, "utf8")).toBe(before);
    // An existing file without the key reads as admission confirmations off.
    // The explicit source mode survives as written.
    const project = await validateProjectRoot(f.root, nodeProjectRootFileSystem);
    expect(project.configuration.authoring).toEqual({ nativeFilesystem: true });
    expect(admissionConfirmationsForConfiguration(project.configuration)).toBe(false);
    expect(
      resolveKarstConfiguration(
        project.configuration,
        {
          protocols: PRODUCTION_AGENT_PROTOCOL_REGISTRY,
          instructionSets: PRODUCTION_INSTRUCTION_SET_REGISTRY,
        },
        "native",
      ),
    ).toMatchObject({
      admissionConfirmations: false,
    });
  });

  // One npm proof exists repo-wide, so the real-manager arm runs pnpm only.
  it("refreshes a same-path archive with the real pnpm manager", async () => {
    const f = await fixture("pnpm");
    const exec = promisify(execFile);
    const environment = sanitizeInstallEnvironment();
    const pack = join(f.cwd, "package");
    await mkdir(pack);
    const run = async (command: string, args: readonly string[], cwd: string) => {
      const result = await exec(command, [...args], { cwd, env: environment });
      return { exitCode: 0, stdout: result.stdout };
    };
    for (const version of [BEFORE, AFTER]) {
      await writeFile(join(pack, "package.json"), JSON.stringify({ name: "karst", version }));
      await writeFile(
        join(pack, "release-metadata.json"),
        JSON.stringify({ libraryPartition: { pins: [] } }),
      );
      await run("pnpm", ["pack", "--pack-destination", f.cwd], pack);
    }
    const oldArchive = await readFile(join(f.cwd, `karst-${BEFORE}.tgz`));
    const newArchive = await readFile(join(f.cwd, `karst-${AFTER}.tgz`));
    await writeFile(join(f.root, ".karst-release/karst.tgz"), oldArchive);
    const manifest = JSON.parse(f.manifest);
    delete manifest.dependencies["solid-js"];
    await writeFile(join(f.root, "package.json"), JSON.stringify(manifest));
    await rm(join(f.root, f.lock));
    await rm(join(f.root, "node_modules"), { recursive: true });
    await writeFile(join(f.root, "pnpm-workspace.yaml"), "packages:\n  - .\n");
    await run("pnpm", ["install", "--ignore-scripts"], f.root);
    const before = JSON.parse(
      await readFile(join(f.root, "node_modules/karst/package.json"), "utf8"),
    );
    expect(before.version).toBe(BEFORE);
    const dependencies: UpgradeDependencies = {
      ...f.dependencies,
      closurePins: [],
      // The fake release depends on nothing; declaring release packages would fetch them.
      directReleasePackages: {},
      processRunner: { run },
      localRelease: {
        version: AFTER,
        path: join(f.cwd, `karst-${AFTER}.tgz`),
        integrity: integrityOf(newArchive),
      },
    };
    expect(await runCli(["upgrade", f.root], { upgrade: dependencies }), f.notes.join("\n")).toBe(
      0,
    );
    expect(
      JSON.parse(await readFile(join(f.root, "node_modules/karst/package.json"), "utf8")).version,
    ).toBe(AFTER);
    expect(await runCli(["upgrade"], { upgrade: { ...dependencies, cwd: f.root } })).toBe(0);
    expect(await readFile(join(f.root, "src/App.tsx"), "utf8")).toBe("saved source");
    expect(await readFile(join(f.root, ".karst/state/history.db"), "utf8")).toBe(
      "durable history and data",
    );
  });

  // #6549's repair: npm and pnpm install a `file:` tarball from their cache by the lock's
  // integrity, and `karst upgrade`'s `update karst` must install the archive on disk all the same,
  // here another build at the same version, which the installed-version check cannot tell apart,
  // or at a version above the release's, which `npm update` keeps (a dev version orders by its
  // commit hash, so a project can hold a release whose version is above the one it upgrades to).
  it.each([
    ["npm", AFTER],
    ["npm", NEWER],
    ["pnpm", AFTER],
    ["pnpm", NEWER],
  ] as const)(
    "with the real %s manager, replaces another build locked at %s",
    async (manager, locked) => {
      const f = await fixture(manager);
      const exec = promisify(execFile);
      const environment = sanitizeInstallEnvironment();
      const run = async (command: string, args: readonly string[], cwd: string) => {
        const result = await exec(command, [...args], { cwd, env: environment });
        return { exitCode: 0, stdout: result.stdout };
      };
      const archives: Record<string, Buffer> = {};
      for (const [build, version] of [
        ["browser", locked],
        ["native", AFTER],
      ] as const) {
        const pack = join(f.cwd, build);
        await mkdir(pack);
        await writeFile(
          join(pack, "package.json"),
          JSON.stringify({ name: "karst", version, build }),
        );
        await writeFile(
          join(pack, "release-metadata.json"),
          JSON.stringify({ libraryPartition: { pins: [] } }),
        );
        await run("npm", ["pack", "--pack-destination", pack], pack);
        archives[build] = await readFile(join(pack, `karst-${version}.tgz`));
      }
      // A project installed from the other build, so the manager's cache holds it under the lock's
      // integrity.
      await writeFile(join(f.root, ".karst-release/karst.tgz"), archives.browser!);
      await writeFile(
        join(f.root, "package.json"),
        JSON.stringify({
          name: "my-project",
          private: true,
          dependencies: { karst: "file:.karst-release/karst.tgz" },
        }),
      );
      await rm(join(f.root, f.lock));
      await rm(join(f.root, "node_modules"), { recursive: true });
      if (manager === "pnpm") {
        await writeFile(join(f.root, "pnpm-workspace.yaml"), "packages:\n  - .\n");
        await run("pnpm", ["install", "--ignore-scripts"], f.root);
      } else await run("npm", ["install", "--ignore-scripts", "--no-audit", "--no-fund"], f.root);
      expect(await readFile(join(f.root, f.lock), "utf8")).toContain(
        integrityOf(archives.browser!),
      );
      const build = async () =>
        (
          JSON.parse(await readFile(join(f.root, "node_modules/karst/package.json"), "utf8")) as {
            build: string;
          }
        ).build;
      expect(await build()).toBe("browser");
      const nativePath = join(f.cwd, "native", `karst-${AFTER}.tgz`);
      const dependencies: UpgradeDependencies = {
        ...f.dependencies,
        closurePins: [],
        directReleasePackages: {},
        processRunner: { run },
        localRelease: {
          version: AFTER,
          path: nativePath,
          integrity: integrityOf(archives.native!),
        },
      };
      expect(await runCli(["upgrade", f.root], { upgrade: dependencies }), f.notes.join("\n")).toBe(
        0,
      );
      expect(await build()).toBe("native");
      // The lock now names the archive's build, so no install refuses KST_RELEASE_ARCHIVE_MISMATCH.
      const lock = await readFile(join(f.root, f.lock), "utf8");
      expect(lock).toContain(integrityOf(archives.native!));
      expect(lock).not.toContain(integrityOf(archives.browser!));
    },
  );

  it("retains registry dependency form and installs the running exact release", async () => {
    const f = await fixture("npm");
    const manifest = JSON.parse(f.manifest);
    manifest.dependencies.karst = BEFORE;
    await writeFile(join(f.root, "package.json"), JSON.stringify(manifest));
    // A registry `karst` is published after its cutoff, and npm cannot exempt it: npm's cutoff
    // is the release's publish time, as `npm view` reads it under the project's config.
    const published = "2026-03-01T04:00:00.000Z";
    const run: typeof f.run = vi.fn(async (command, args, cwd) =>
      args.join(" ") === `view karst@${AFTER} time --json`
        ? { exitCode: 0, stdout: JSON.stringify({ [AFTER]: published }) }
        : f.run(command, args, cwd),
    );
    expect(
      await runCli(["upgrade", f.root], { upgrade: { ...f.dependencies, processRunner: { run } } }),
    ).toBe(0);
    const view = run.mock.calls.find((call) => call[1][0] === "view");
    expect(view?.[2]).toBe(f.root);
    const install = run.mock.calls.find((call) => call[1][0] === "install");
    expect(((install as unknown[])[3] as NodeJS.ProcessEnv).npm_config_before).toBe(published);
    expect(
      JSON.parse(await readFile(join(f.root, "package.json"), "utf8")).dependencies.karst,
    ).toBe(AFTER);
  });

  it("refuses an unreadable publish time before changing installation inputs", async () => {
    const f = await fixture("npm");
    const manifest = JSON.parse(f.manifest);
    manifest.dependencies.karst = BEFORE;
    const manifestText = JSON.stringify(manifest);
    await writeFile(join(f.root, "package.json"), manifestText);
    const run: typeof f.run = vi.fn(async (command, args, cwd) =>
      args[0] === "view"
        ? {
            exitCode: 1,
            stdout: JSON.stringify({ error: { code: "E401", summary: "Unable to authenticate" } }),
          }
        : f.run(command, args, cwd),
    );
    expect(
      await runCli(["upgrade", f.root], { upgrade: { ...f.dependencies, processRunner: { run } } }),
    ).toBe(1);
    expect(f.notes.join("\n")).toContain("failed with exit code 1: E401 Unable to authenticate");
    expect(await readFile(join(f.root, "package.json"), "utf8")).toBe(manifestText);
    await expect(readdir(join(f.root, ".karst/upgrades"))).rejects.toThrow();
  });

  it("refuses a live project before changing installation inputs", async () => {
    const f = await fixture();
    const lease = await acquireProjectMutationLease({
      root: f.root,
      karstDirectory: join(f.root, ".karst"),
    });
    try {
      expect(await runCli(["upgrade", f.root], { upgrade: f.dependencies })).toBe(1);
      expect(f.notes.join("\n")).toContain("KST_MUTATION_LEASE_UNAVAILABLE");
      expect(await readFile(join(f.root, "package.json"), "utf8")).toBe(f.manifest);
      expect(f.run).not.toHaveBeenCalled();
    } finally {
      await lease.close();
    }
  });

  it("refuses a source-mode mismatch with its own code before changing installation inputs", async () => {
    const f = await fixture();
    await createFileAcceptedProjectHistory(join(f.root, ".karst/state/accepted-history"), {
      sessionId: "upgrade-mode-session",
      walEpoch: "upgrade-mode-epoch",
      mode: "serving",
      nativeFilesystem: false,
    }).history.close();
    expect(await runCli(["upgrade", f.root], { upgrade: f.dependencies })).toBe(1);
    expect(f.notes.join("\n")).toContain("KST_SOURCE_MODE_MISMATCH");
    expect(f.notes.join("\n")).toContain("repair=set-native-filesystem");
    expect(await readFile(join(f.root, "package.json"), "utf8")).toBe(f.manifest);
    expect(f.run).not.toHaveBeenCalled();
    expect(f.readmit).not.toHaveBeenCalled();
  });

  it("refuses a missing local release without switching a local project to a registry", async () => {
    const f = await fixture();
    expect(
      await runCli(["upgrade", f.root], {
        upgrade: { ...f.dependencies, localRelease: undefined },
      }),
    ).toBe(1);
    expect(f.notes.join("\n")).toContain("local release archive");
    expect(f.run).not.toHaveBeenCalled();
  });

  it("refuses changed archive bytes before package-manager mutation", async () => {
    const f = await fixture();
    await writeFile(f.dependencies.localRelease!.path, "wrong archive");
    expect(await runCli(["upgrade", f.root], { upgrade: f.dependencies })).toBe(1);
    expect(f.notes.join("\n")).toContain("integrity");
    expect(await readFile(join(f.root, "package.json"), "utf8")).toBe(f.manifest);
  });

  it("retains the pre-upgrade inputs and reports failure when installation fails", async () => {
    const f = await fixture();
    f.run.mockImplementation(async (_command, args) =>
      args[0] === "--version" ? { exitCode: 0, stdout: "12.0.0\n" } : { exitCode: 1, stdout: "" },
    );
    expect(await runCli(["upgrade", f.root], { upgrade: f.dependencies })).toBe(1);
    expect(f.notes.join("\n")).toContain("backup");
    expect(f.notes.join("\n")).not.toContain("Upgraded");
    expect(f.warm).not.toHaveBeenCalled();
    expect(await readFile(join(f.root, ".karst/state/history.db"), "utf8")).toBe(
      "durable history and data",
    );
  });

  it("does not report success if the package manager retains the old version", async () => {
    const f = await fixture();
    f.run.mockImplementation(async () => ({ exitCode: 0, stdout: "12.0.0\n" }));
    expect(await runCli(["upgrade", f.root], { upgrade: f.dependencies })).toBe(1);
    expect(f.notes.join("\n")).toContain(BEFORE);
    expect(f.notes.join("\n")).not.toContain("Upgraded");
  });

  it("rejects extra arguments before touching a project", async () => {
    const f = await fixture();
    expect(await runCli(["upgrade", f.root, "extra"], { upgrade: f.dependencies })).toBe(2);
    expect(f.notes.join("\n")).toContain("usage: karst upgrade [project-directory]");
    expect(f.run).not.toHaveBeenCalled();
  });

  it("does not report success when re-admission fails", async () => {
    const f = await fixture();
    f.readmit.mockRejectedValue(new Error("new compiler refused source"));
    expect(await runCli(["upgrade", f.root], { upgrade: f.dependencies })).toBe(1);
    expect(f.notes.join("\n")).toContain("new compiler refused source");
    expect(f.notes.join("\n")).not.toContain("Upgraded");
  });
});
