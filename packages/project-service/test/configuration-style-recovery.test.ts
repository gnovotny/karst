import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { expect, it } from "vitest";
import { reserveLoopbackPort } from "../src/local-process-lifecycle.js";
import { nodeProjectRootFileSystem } from "../src/node-adapters.js";
import {
  startNodeProjectService,
  type RunningNodeProjectService,
} from "../src/node-project-service.js";
import { validateProjectRoot } from "../src/project-root.js";
import { readStarter, starterOpeningText } from "@karst/catalog/starters";
import { CHECKOUT_STARTERS } from "./checkout-starters.js";
import { openFileAcceptedProjectHistory } from "@karst/authoring/project-session";
import {
  installTestDependencies,
  installTestReleasePackages,
  testProjectDependencies,
  TEST_NODE_PROJECT_SERVICE_DEPENDENCIES,
  TEST_RUNTIME_PACKAGE_ROOT,
} from "./project-dependencies-fixture.js";
import {
  HISTORY_SOURCED_ROUTING,
  HOME_PAGE,
  HOME_PAGE_PATH,
  historySourcedFixture,
  replaceFilePatch,
  startHistorySourcedRuntime,
  submitSource,
  waitForServed,
  waitForSourceSynchronized,
} from "./history-sourced-fixture.js";
import { openAgent } from "./helpers/ephemeral-runtime.js";
import { projectSessionReadinessV1 } from "../src/project-readiness.js";
import type { ProjectActivityEventV1 } from "../src/activity.js";
import type { ProjectRuntimeDependencies } from "../src/runtime.js";
import type {
  DependencyInstaller,
  DependencyManagerRunner,
} from "../src/dependency-transaction.js";
import { nodeDuplexChannel } from "@karst/os/node";
import { confirmProjectControl } from "../../cli/src/project/control-client.js";
import {
  ownProjectBrowserBootHoldV1,
  PROJECT_BROWSER_CLIENT_HEADER,
} from "@karst/browser-shell/project-browser-protocol";
import { ownProjectBrowserBootstrapV1 } from "@karst/browser-shell/project-bootstrap-protocol";
import type { ProjectRuntimeState } from "../src/runtime.js";
import { HELD_START_REPAIR_MESSAGE } from "@karst/helm/held-start";
import { gatewayPort, openConversationTab } from "./helpers/conversation-tab.js";
import { classifierRuntime, scriptedClassifier } from "./helpers/program-lifecycle.js";

async function acceptedDerivationContext(root: string): Promise<string> {
  const history = openFileAcceptedProjectHistory(
    join(root, ".karst/state/accepted-history"),
  ).history;
  try {
    expect(await history.recover()).toMatchObject({ kind: "recovered" });
    return history.accepted()!.derivationAuthority.derivationContextId;
  } finally {
    await history.close();
  }
}

/** The accepted head's source material, read from the stopped project's history. */
async function acceptedSource(root: string) {
  const history = openFileAcceptedProjectHistory(
    join(root, ".karst/state/accepted-history"),
  ).history;
  try {
    expect(await history.recover()).toMatchObject({ kind: "recovered" });
    const loaded = await history.loadAcceptedRevision(history.accepted()!);
    if (loaded.kind !== "loaded") throw new Error("the accepted head did not load");
    return loaded.material.source;
  } finally {
    await history.close();
  }
}

/** The lockfile the accepted head records, or undefined when it records none. */
async function acceptedLockfile(root: string): Promise<string | undefined> {
  const lock = (await acceptedSource(root)).dependencies?.find(
    (file) => file.path === "package-lock.json",
  );
  return lock === undefined ? undefined : new TextDecoder().decode(lock.bytes);
}

/** The text of `path` in the accepted head's source. */
async function acceptedSourceText(root: string, path: string): Promise<string | undefined> {
  const file = (await acceptedSource(root)).files.find((entry) => entry.path === path);
  return file === undefined ? undefined : new TextDecoder().decode(file.bytes);
}

// The configuration (delivery.ssr) readmission with a Tailwind stylesheet is in
// ssr-configuration-restart.test.ts; unchanged-source installed readmission runs on the
// history-sourced (native=false) row, and the native folder path on the local-edits row.
// Selecting Strada for history the default tsrs accepted changes the derivation
// context, so startup re-checks before serving. A refused folder save that differs from the
// accepted source leaves the accepted source re-checked alone and served, and the save refused
// as the author's; a refusal of the accepted source itself serves nothing until the folder source
// is repaired (the folder-sourced case at the end of this file).
// The history-sourced path is the case below.
it.each([
  { change: "catalog CSS mode", native: true },
  { change: "installed declarations", native: false },
  { change: "installed declarations with local edits", native: true },
  { change: "invalid saved source", native: true },
  // The reported refusal: a save importing a module that does not exist, refused at preparation.
  { change: "invalid import in saved source", native: true },
  { change: "invalid source under strada", native: true },
])(
  "handles startup $change (native=$native) while preserving source and exact restart",
  async ({ change, native }) => {
    // Each row needs a fresh accepted history to prove its own startup transition.
    const root = await mkdtemp(join(tmpdir(), "karst-styled-configuration-"));
    let service: RunningNodeProjectService | undefined;
    try {
      // The history-sourced row opens the empty starter under its routing.
      const configuration = {
        data: { database: { kind: "pglite" } },
        agent: { protocols: ["patch"] },
        authoring: { nativeFilesystem: native },
        ...(native ? {} : { routing: HISTORY_SOURCED_ROUTING }),
      };
      const source =
        'import "./app.css"; export default function App() { return <main class="p-4">hello</main>; }';
      const refused = change.startsWith("invalid");
      const selected = change.endsWith("under strada") ? ("strada" as const) : undefined;
      const checker = selected !== undefined;
      const css = '@import "tailwindcss";\n';
      await writeFile(join(root, "karst.config.json"), JSON.stringify(configuration));
      if (native) {
        await mkdir(join(root, "src"));
        await writeFile(join(root, "src/app.tsx"), source);
        await writeFile(join(root, "src/app.css"), css);
      } else {
        await mkdir(join(root, ".karst"));
        await writeFile(
          join(root, ".karst/opening.json"),
          starterOpeningText(readStarter("empty", CHECKOUT_STARTERS)),
        );
      }
      await installTestReleasePackages(root);
      const declaration = join(root, "node_modules/karst/dist/catalog/version.d.ts");
      const declarationSource = await readFile(declaration, "utf8");
      const acquire = async (upgraded = false) => {
        await installTestDependencies(root, undefined, { strada: selected === "strada" });
        // An upgrade changes the lockfile: the dependency identity names it, not node_modules bytes.
        if (upgraded) {
          const lockfile = join(root, "package-lock.json");
          await writeFile(
            lockfile,
            (await readFile(lockfile, "utf8")).replace(
              '"sha512-test-karst"',
              '"sha512-test-karst-upgraded"',
            ),
          );
        }
        return testProjectDependencies(root);
      };
      let installed = await acquire();
      const dependencies = () => ({
        projectDependencies: installed,
        installedRuntimePackageRoot: TEST_RUNTIME_PACKAGE_ROOT,
        serverHostChildEntryPath: TEST_NODE_PROJECT_SERVICE_DEPENDENCIES.serverHostChildEntryPath,
        pgliteWorkerEntryPath: TEST_NODE_PROJECT_SERVICE_DEPENDENCIES.pgliteWorkerEntryPath,
        localProcessReadinessTimeoutMs: 120_000,
      });
      const browserPort = await reserveLoopbackPort();
      const start = async () => {
        const project = await validateProjectRoot(root, nodeProjectRootFileSystem);
        service = await startNodeProjectService(project, { browserPort }, dependencies());
        return service.status();
      };
      const opening = await start();
      expect(opening.session).toMatchObject({ kind: "accepted", head: { seq: 0 } });
      await service!.close();
      service = undefined;

      const defaultContext = checker ? await acceptedDerivationContext(root) : undefined;
      if (change === "catalog CSS mode") {
        await writeFile(
          join(root, "karst.config.json"),
          JSON.stringify({
            ...configuration,
            style: { catalogCss: "compiled" },
          }),
        );
      } else if (checker) {
        await writeFile(
          join(root, "karst.config.json"),
          JSON.stringify({
            ...configuration,
            admission: { typeChecker: selected },
          }),
        );
      } else {
        await writeFile(declaration, `${declarationSource}\n// changed installed declaration\n`);
        const previous = installed.identity;
        installed = await acquire(true);
        expect(installed.identity).not.toBe(previous);
      }
      const missingImport = change === "invalid import in saved source";
      const refusalCode = missingImport ? "KST_UNRESOLVED_IMPORT" : "KST_TYPE_ERROR";
      const diskSource = missingImport
        ? `import { missing } from "./missing";\n${source}\nexport const used = missing;\n`
        : refused
          ? `${source}\nexport const invalid: number = "wrong";\n`
          : change.endsWith("local edits")
            ? `${source}\n// saved locally during upgrade\n`
            : source;
      if (native) await writeFile(join(root, "src/app.tsx"), diskSource);
      const enabled = await start();
      // A refused folder save does not hold the upgrade: the accepted source is re-checked alone
      // under the new context and served (#1125).
      expect(enabled.session, JSON.stringify(enabled.diagnostics)).toMatchObject({
        kind: "accepted",
        head: { seq: 1 },
      });
      expect(enabled.promotion.kind, JSON.stringify(enabled.diagnostics)).toBe("served");
      expect(enabled.application.kind, JSON.stringify(enabled.diagnostics)).toBe("active");
      if (refused) {
        // The save is the author's next one: its own refusal (the selected checker's type error,
        // or the missing module), once, as a user fault, and no system fault.
        const refusal = missingImport
          ? expect.objectContaining({ code: "KST_UNRESOLVED_IMPORT", fault: "user" })
          : expect.objectContaining({
              code: "KST_TYPE_ERROR",
              fault: "user",
              repair: expect.objectContaining({
                params: expect.objectContaining({ tsCode: 2322 }),
              }),
            });
        await expect
          .poll(
            async () =>
              (await service!.status()).diagnostics.filter((row) => row.code === refusalCode),
            { timeout: 60_000, interval: 100 },
          )
          .toEqual([refusal]);
        expect(
          (await service!.status()).diagnostics.filter((row) => row.fault === "system"),
        ).toEqual([]);
      }
      expect(enabled.diagnostics.map((row) => row.code)).not.toContain(
        "KST_ACCEPTED_STYLE_RECONSTRUCTION_MISMATCH",
      );
      if (native) {
        expect(await readFile(join(root, "src/app.tsx"), "utf8")).toBe(diskSource);
        expect(await readFile(join(root, "src/app.css"), "utf8")).toBe(css);
      } else {
        await expect(readFile(join(root, "src/app.tsx"))).rejects.toMatchObject({ code: "ENOENT" });
      }
      if (refused) {
        // Restoring the source while the service runs clears the refusal without a restart.
        await writeFile(join(root, "src/app.tsx"), source);
        await expect
          .poll(
            async () =>
              (await service!.status()).diagnostics.filter((row) => row.code === refusalCode),
            { timeout: 60_000, interval: 100 },
          )
          .toEqual([]);
      }
      const settled = await service!.status();
      await service!.close();
      service = undefined;

      const recovered = await start();
      expect(recovered.session).toEqual(settled.session);
      expect(recovered.promotion.kind, JSON.stringify(recovered.diagnostics)).toBe("served");
      expect(recovered.diagnostics.map((row) => row.code)).not.toContain(
        "KST_ACCEPTED_STYLE_RECONSTRUCTION_MISMATCH",
      );
      if (checker) {
        await service!.close();
        service = undefined;
        expect(await acceptedDerivationContext(root)).not.toBe(defaultContext);
      }
    } finally {
      await service?.close();
      await rm(root, { recursive: true, force: true });
    }
  },
  120_000,
);

// History-sourced source has no folder to edit: a start whose selected type checker refuses the
// accepted source holds with KST_STARTUP_UPGRADE_HELD `type-checker` and the checker's rows, and
// the agent repairs it in place. Its attach succeeds; an engine submit refuses with the hold; the
// first passing draft edit commits as the upgrade under the selected checker and serves.
// tsrs accepts the untyped destructured default at the gate; Strada refuses it (TS2339).
it("keeps history-sourced source repairable after the selected type checker refuses it at startup", async () => {
  const root = await mkdtemp(join(tmpdir(), "karst-history-type-checker-"));
  let service: Awaited<ReturnType<typeof startHistorySourcedRuntime>>["service"] | undefined;
  try {
    const configuration = {
      data: { database: { kind: "pglite" } },
      agent: { protocols: ["patch"] },
      authoring: { nativeFilesystem: false },
      routing: HISTORY_SOURCED_ROUTING,
    };
    const select = (typeChecker: "strada" | "tsrs") =>
      writeFile(
        join(root, "karst.config.json"),
        JSON.stringify({ ...configuration, admission: { typeChecker } }),
      );
    const page = (parameter: string) =>
      `function load(${parameter}) {\n  return limit;\n}\n\nexport default function Home() {\n  return <main>{String(load())}</main>;\n}\n`;
    await select("tsrs");
    await mkdir(join(root, ".karst"));
    await writeFile(
      join(root, ".karst/opening.json"),
      starterOpeningText(readStarter("empty", CHECKOUT_STARTERS)),
    );
    await installTestReleasePackages(root);
    const installed = await installTestDependencies(root, undefined, { strada: true });
    const browserPort = await reserveLoopbackPort();
    const start = async () => {
      const started = await startHistorySourcedRuntime({
        root,
        project: await validateProjectRoot(root, nodeProjectRootFileSystem),
        installed,
        browserPort,
      });
      service = started.service;
      return started.runtime;
    };
    const stop = async () => {
      await service!.close();
      service = undefined;
    };

    const opened = await start();
    const seeded = await submitSource(
      opened,
      HOME_PAGE_PATH,
      page("{ limit } = {}"),
      "tsrs-accepted-untyped-default",
    );
    expect(seeded.kind, JSON.stringify(seeded)).toBe("accepted");
    await waitForServed(opened, 1);
    await stop();
    const tsrsContext = await acceptedDerivationContext(root);

    await select("strada");
    const held = await start();
    const refused = await held.status();
    expect(refused.session, JSON.stringify(refused.diagnostics)).toMatchObject({
      kind: "accepted",
      head: { seq: 1 },
    });
    // The hold names the cause; the type error it reports follows.
    expect(refused.diagnostics, JSON.stringify(refused.diagnostics)).toEqual([
      historyHold("type-checker"),
      expect.objectContaining({
        code: "KST_TYPE_ERROR",
        repair: expect.objectContaining({ params: expect.objectContaining({ tsCode: 2339 }) }),
      }),
    ]);
    // This session serves nothing.
    expect(refused.promotion, JSON.stringify(refused)).toEqual({ kind: "none" });
    expect(refused.application.kind, JSON.stringify(refused)).not.toBe("active");
    // An invocation-engine submit, as program promotion makes, refuses with the hold.
    await expect(
      submitSource(held, HOME_PAGE_PATH, page("{ limit }: { limit?: number } = {}"), "engine"),
    ).rejects.toMatchObject(historyHold("type-checker"));

    const agent = await openAgent(await validateProjectRoot(root, nodeProjectRootFileSystem));
    try {
      const repaired = await agent.call(
        "apply_patch",
        {
          target: { kind: "project" },
          patch: replaceFilePatch(
            HOME_PAGE_PATH,
            page("{ limit } = {}"),
            page("{ limit }: { limit?: number } = {}"),
          ),
        },
        1,
      );
      expect(repaired, JSON.stringify(repaired)).toMatchObject({ status: "saved" });
    } finally {
      agent.close();
    }
    await waitForServed(held, 2);
    expect((await held.status()).promotion).toMatchObject({
      kind: "served",
      availability: "active",
      acceptedHead: { seq: 2 },
    });
    await stop();
    expect(await acceptedDerivationContext(root)).not.toBe(tsrsContext);
  } finally {
    await service?.close();
    await rm(root, { recursive: true, force: true });
  }
}, 240_000);

/** An npm package outside the release partition: the project's library extension builds it. */
const FIXTURE_LIBRARY = "karst-fixture-greet";

/**
 * Install `FIXTURE_LIBRARY` beside the fixture's packages and record it in `package.json` and the
 * lockfile, in one of the states a release or `node_modules` change made while the service was
 * stopped can leave it: `file-removed`, its entry imports a file the installation no longer holds;
 * `export-removed`, the new version no longer exports `greet` (its runtime and declarations).
 * Each state locks another integrity, so the dependency identity names it.
 */
async function installFixtureLibrary(
  root: string,
  state: "whole" | "file-removed" | "export-removed",
): Promise<void> {
  const packageRoot = join(root, "node_modules", FIXTURE_LIBRARY);
  await rm(packageRoot, { recursive: true, force: true });
  await mkdir(packageRoot, { recursive: true });
  await writeFile(
    join(packageRoot, "package.json"),
    JSON.stringify({
      name: FIXTURE_LIBRARY,
      version: "1.0.0",
      type: "module",
      main: "index.js",
      types: "index.d.ts",
    }),
  );
  const exported = state === "export-removed" ? "welcome" : "greet";
  await writeFile(join(packageRoot, "index.js"), `export { ${exported} } from "./greet.js";\n`);
  await writeFile(
    join(packageRoot, "index.d.ts"),
    `export declare function ${exported}(): string;\n`,
  );
  if (state !== "file-removed")
    await writeFile(
      join(packageRoot, "greet.js"),
      `export function ${exported}() {\n  return "hello";\n}\n`,
    );
  const manifestPath = join(root, "package.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as {
    dependencies: Record<string, string>;
  };
  manifest.dependencies[FIXTURE_LIBRARY] = "1.0.0";
  await writeFile(manifestPath, JSON.stringify(manifest));
  const lockPath = join(root, "package-lock.json");
  const lock = JSON.parse(await readFile(lockPath, "utf8")) as {
    packages: Record<string, Record<string, unknown>>;
  };
  (lock.packages[""]!.dependencies as Record<string, string>)[FIXTURE_LIBRARY] = "1.0.0";
  lock.packages[`node_modules/${FIXTURE_LIBRARY}`] = {
    name: FIXTURE_LIBRARY,
    version: "1.0.0",
    integrity: `sha512-test-${FIXTURE_LIBRARY}-${state}`,
  };
  await writeFile(lockPath, JSON.stringify(lock));
}

/** The refusal a broken fixture library leaves on source that imports `greet` from it. */
function dependencyRefusal(change: "file-removed" | "export-removed") {
  return change === "file-removed"
    ? expect.objectContaining({
        code: "KST_DEPENDENCY_IMPORT_UNRESOLVED",
        fault: "user",
        repair: {
          id: "replace-dependency",
          params: { package: FIXTURE_LIBRARY, version: "1.0.0" },
        },
      })
    : expect.objectContaining({
        code: "KST_TYPE_ERROR",
        fault: "user",
        repair: expect.objectContaining({
          params: expect.objectContaining({ tsCode: 2305 }),
        }),
      });
}

/** The hold row of a held folder start. */
function folderHold(reason: "installed-dependencies" | "type-checker" | "admission-configuration") {
  return expect.objectContaining({
    code: "KST_STARTUP_UPGRADE_HELD",
    fault: "user",
    repair: { id: "repair-held-source", params: { reason, sourceMode: "folder" } },
  });
}

// A dependency change made while the service was stopped leaves a folder project's source
// refused: the package's entry imports a file it no longer holds (refused at preparation), or the
// new version no longer exports the imported name (refused by the checker). The start holds:
// nothing serves, status lists the hold row and then the refusal, once, with no system fault.
// Each save to the folder is assessed in place: a still-broken one replaces the refusal, the
// first passing one is committed as the upgrade and served, without a restart.
it.each(["file-removed", "export-removed"] as const)(
  "repairs a folder start held by a dependency change in place (%s)",
  async (change) => {
    const root = await mkdtemp(join(tmpdir(), "karst-dependency-held-folder-"));
    let service: Awaited<ReturnType<typeof startHistorySourcedRuntime>>["service"] | undefined;
    try {
      await writeFile(
        join(root, "karst.config.json"),
        JSON.stringify({
          data: { database: { kind: "pglite" } },
          agent: { protocols: ["patch"] },
          authoring: { nativeFilesystem: true },
        }),
      );
      const path = "src/app.tsx";
      const using = `import { greet } from "${FIXTURE_LIBRARY}";\n\nexport default function App() {\n  return <main>{greet()}</main>;\n}\n`;
      const stillBroken =
        'export default function App() {\n  const count: number = "none";\n  return <main>{count}</main>;\n}\n';
      const repaired = "export default function App() {\n  return <main>repaired</main>;\n}\n";
      await mkdir(join(root, "src"));
      await writeFile(join(root, path), using);
      await installTestReleasePackages(root);
      await installTestDependencies(root);
      await installFixtureLibrary(root, "whole");
      const browserPort = await reserveLoopbackPort();
      const events: ProjectActivityEventV1[] = [];
      const start = async () => {
        const started = await startHistorySourcedRuntime(
          {
            root,
            project: await validateProjectRoot(root, nodeProjectRootFileSystem),
            installed: await testProjectDependencies(root),
            browserPort,
          },
          events,
        );
        service = started.service;
        return started.runtime;
      };
      await waitForServed(await start(), 0);
      await service!.close();
      service = undefined;

      await installFixtureLibrary(root, change);
      const held = await start();
      const status = await held.status();
      expect(status.diagnostics, JSON.stringify(status.diagnostics)).toEqual([
        folderHold("installed-dependencies"),
        dependencyRefusal(change),
      ]);
      expect(status.promotion, JSON.stringify(status)).toEqual({ kind: "none" });
      expect(status.application.kind, JSON.stringify(status)).not.toBe("active");
      // The page's boot hold carries the same rows, which Helm's notice lists.
      expect(await bootHold(held)).toMatchObject({
        diagnostic: folderHold("installed-dependencies"),
        causes: [dependencyRefusal(change)],
      });
      // An agent's attach refuses, naming the hold; the person repairs the folder.
      await expect(
        openAgent(await validateProjectRoot(root, nodeProjectRootFileSystem)),
      ).rejects.toMatchObject({
        code: "KST_AGENT_ATTACHMENT_REFUSED",
        repair: { params: { reason: "no-accepted-head" } },
      });

      // A save that still refuses replaces the refusal under the hold, and serves nothing.
      const refusedLines = () =>
        events.filter((event) => event.kind === "workspace-status" && event.phase === "refused");
      await writeFile(join(root, path), stillBroken);
      const typeError = expect.objectContaining({
        code: "KST_TYPE_ERROR",
        fault: "user",
        repair: expect.objectContaining({ params: expect.objectContaining({ tsCode: 2322 }) }),
      });
      await expect
        .poll(async () => (await held.status()).diagnostics, { timeout: 60_000, interval: 100 })
        .toEqual([folderHold("installed-dependencies"), typeError]);
      expect(refusedLines()).toHaveLength(1);
      const stillHeld = await held.status();
      expect(stillHeld.promotion).toEqual({ kind: "none" });
      expect(stillHeld.session).toMatchObject({ kind: "accepted", head: { seq: 0 } });
      // The page follows the replaced rows.
      await expect
        .poll(() => bootHold(held), { timeout: 30_000, interval: 100 })
        .toMatchObject({ diagnostic: folderHold("installed-dependencies"), causes: [typeError] });

      // The repaired save is the upgrade: it serves, and the folder keeps the person's bytes.
      await writeFile(join(root, path), repaired);
      await waitForServed(held, 1);
      await waitForSourceSynchronized(held, 1);
      const served = await held.status();
      expect(served.diagnostics, JSON.stringify(served.diagnostics)).toEqual([]);
      expect(served.session).toMatchObject({ kind: "accepted", head: { seq: 1 } });
      // The hold lifted: the page's feed opens, and the notice goes.
      expect(await bootHold(held)).toBe(200);
      expect(await readFile(join(root, path), "utf8")).toBe(repaired);
      expect(refusedLines()).toHaveLength(1);
      // Authoring is open: the folder binding gates the next save as any other.
      await writeFile(join(root, path), repaired.replace("repaired", "edited"));
      await waitForServed(held, 2);
    } finally {
      await service?.close();
      await rm(root, { recursive: true, force: true });
    }
  },
  240_000,
);

// With `admission.confirmations` on, a held start's repair asks: the head was never recovered under
// the new dependencies, so the repair's impact on it is unknown (`impact-gaps-relevant`). The
// person's `karst confirm` commits it as the upgrade, serves it and lifts the hold.
it("asks for a confirmation for a folder repair held by a dependency change", async () => {
  const root = await mkdtemp(join(tmpdir(), "karst-dependency-held-folder-confirm-"));
  let service: Awaited<ReturnType<typeof startHistorySourcedRuntime>>["service"] | undefined;
  try {
    await writeFile(
      join(root, "karst.config.json"),
      JSON.stringify({
        data: { database: { kind: "pglite" } },
        agent: { protocols: ["patch"] },
        authoring: { nativeFilesystem: true },
        admission: { confirmations: true },
      }),
    );
    const path = "src/app.tsx";
    await mkdir(join(root, "src"));
    await writeFile(
      join(root, path),
      `import { greet } from "${FIXTURE_LIBRARY}";\n\nexport default function App() {\n  return <main>{greet()}</main>;\n}\n`,
    );
    await installTestReleasePackages(root);
    await installTestDependencies(root);
    await installFixtureLibrary(root, "whole");
    const browserPort = await reserveLoopbackPort();
    const start = async () => {
      const started = await startHistorySourcedRuntime({
        root,
        project: await validateProjectRoot(root, nodeProjectRootFileSystem),
        installed: await testProjectDependencies(root),
        browserPort,
      });
      service = started.service;
      return started.runtime;
    };
    await waitForServed(await start(), 0);
    await service!.close();
    service = undefined;

    await installFixtureLibrary(root, "file-removed");
    const held = await start();
    expect((await held.status()).diagnostics[0]).toEqual(folderHold("installed-dependencies"));
    await writeFile(
      join(root, path),
      "export default function App() {\n  return <main>repaired</main>;\n}\n",
    );
    await expect
      .poll(async () => (await held.status()).confirmation, { timeout: 60_000, interval: 100 })
      .toMatchObject({ kind: "required" });
    const asking = await held.status();
    expect(asking.diagnostics, JSON.stringify(asking.diagnostics)).toEqual([
      folderHold("installed-dependencies"),
    ]);
    expect(asking.promotion).toEqual({ kind: "none" });
    if (asking.confirmation.kind !== "required") throw new Error("no confirmation");
    const confirmed = await confirmProjectControl(
      service!.project,
      nodeDuplexChannel,
      asking.confirmation.patchId,
    );
    expect(confirmed.outcome).toMatchObject({ kind: "accepted", acceptedHead: { seq: 1 } });
    await waitForServed(held, 1);
    // Serving lifts first; authoring lifts once the binding resumed on the repair.
    await expect
      .poll(async () => (await held.status()).diagnostics, { timeout: 60_000, interval: 100 })
      .toEqual([]);
  } finally {
    await service?.close();
    await rm(root, { recursive: true, force: true });
  }
}, 240_000);

/** Counts the product's `name` work count (`@karst/crypto/work`) until `stop`. */
function countedWork(name: string) {
  const sink = globalThis as { __karstWorkSinkV1?: unknown };
  let counted = 0;
  sink.__karstWorkSinkV1 = {
    count: (counter: string, amount: number) => {
      if (counter === name) counted += amount;
    },
    span: () => undefined,
    mark: () => undefined,
  };
  return { count: () => counted, stop: () => delete sink.__karstWorkSinkV1 };
}

/** The browser client id a document of `runtime` is issued. */
async function browserClientOf(runtime: ProjectRuntimeState): Promise<string> {
  const html = await (await fetch(runtime.browserUrl)).text();
  return ownProjectBrowserBootstrapV1(
    JSON.parse(/data-project-bootstrap>([^<]+)<\/script>/.exec(html)![1]!),
  ).browserClientId;
}

/**
 * The boot hold a page's feed reads while nothing serves (`ownProjectBrowserBootHoldV1`), or the
 * feed's status once it answers otherwise (200 once a release serves).
 */
async function bootHold(runtime: ProjectRuntimeState) {
  const origin = new URL(runtime.browserUrl).origin;
  const carrier = (path: string, init: RequestInit = {}) =>
    fetch(new URL(path, origin), {
      ...init,
      headers: { ...Object.fromEntries(new Headers(init.headers)), origin },
    });
  const bootstrap = ownProjectBrowserBootstrapV1(
    JSON.parse(
      /data-project-bootstrap>([^<]+)<\/script>/.exec(await (await carrier("/")).text())![1]!,
    ),
  );
  const response = await carrier(bootstrap.paths.events, {
    headers: {
      accept: "text/event-stream",
      [PROJECT_BROWSER_CLIENT_HEADER]: bootstrap.browserClientId,
    },
  });
  if (
    response.status === 503 &&
    response.headers.get("content-type")?.startsWith("application/json")
  )
    return ownProjectBrowserBootHoldV1(await response.json());
  await response.body?.cancel();
  return response.status;
}

/** The hold row of a held history-sourced start. */
function historyHold(
  reason: "installed-dependencies" | "type-checker" | "admission-configuration",
) {
  return expect.objectContaining({
    code: "KST_STARTUP_UPGRADE_HELD",
    fault: "user",
    repair: { id: "repair-held-source", params: { reason, sourceMode: "history" } },
  });
}

/**
 * A history-sourced project whose home page imports `greet` from the whole fixture library, with
 * the `created` modules beside it.
 */
/** The fixture library's source after a version that renamed `greet` to `welcome`. */
const USING_WELCOME = `import { welcome } from "${FIXTURE_LIBRARY}";\n\nexport default function App() {\n  return <main>{welcome()}</main>;\n}\n`;

/**
 * A folder project whose accepted revision 0 imports the fixture library, stopped. Its
 * dependency transactions run with `runManager` (the test writes `node_modules` itself).
 */
async function folderLibraryProject(
  prefix: string,
  runManager: DependencyManagerRunner = async () => undefined,
) {
  const root = await mkdtemp(join(tmpdir(), prefix));
  let service: Awaited<ReturnType<typeof startHistorySourcedRuntime>>["service"] | undefined;
  await writeFile(
    join(root, "karst.config.json"),
    JSON.stringify({
      data: { database: { kind: "pglite" } },
      agent: { protocols: ["patch"] },
      authoring: { nativeFilesystem: true },
    }),
  );
  const path = "src/app.tsx";
  const using = `import { greet } from "${FIXTURE_LIBRARY}";\n\nexport default function App() {\n  return <main>{greet()}</main>;\n}\n`;
  await mkdir(join(root, "src"));
  await writeFile(join(root, path), using);
  await installTestReleasePackages(root);
  await installTestDependencies(root);
  await installFixtureLibrary(root, "whole");
  const browserPort = await reserveLoopbackPort();
  const events: ProjectActivityEventV1[] = [];
  const start = async () => {
    const started = await startHistorySourcedRuntime(
      {
        root,
        project: await validateProjectRoot(root, nodeProjectRootFileSystem),
        installed: await testProjectDependencies(root),
        browserPort,
      },
      events,
      undefined,
      undefined,
      undefined,
      { dependencyChanges: { runManager, quietMs: 50, auditMs: 0 } },
    );
    service = started.service;
    return started.runtime;
  };
  const stop = async () => {
    await service?.close();
    service = undefined;
  };
  await waitForServed(await start(), 0);
  await stop();
  return {
    root,
    path,
    using,
    events,
    start,
    stop,
    /** The dependency changes that ended, in order. */
    dependencyChanges: () =>
      events.filter(
        (event): event is Extract<ProjectActivityEventV1, { kind: "dependency-change" }> =>
          event.kind === "dependency-change" && event.outcome !== "started",
      ),
    remove: async () => {
      await stop();
      await rm(root, { recursive: true, force: true });
    },
  };
}

// Design held-start-repair stage 4 (D3): a dependency change made while a folder start is held runs
// as it does unheld. One the accepted source still fails under stays installed: nothing serves, so
// nothing is written back, and its rows become the hold's. Restoring the package lifts the hold on
// the accepted head itself, since the head's own context is the session's again; or a save written
// for the new version is the upgrade and records the kept dependency files.
it.each(["restore", "save"] as const)(
  "runs a folder project's dependency change while held and lifts the hold by a %s",
  async (lift) => {
    const project = await folderLibraryProject("karst-dependency-change-held-folder-");
    const { root, path, using, dependencyChanges } = project;
    try {
      await installFixtureLibrary(root, "file-removed");
      const held = await project.start();
      // The open's check of the changed files runs under the hold, and the session keeps them.
      await expect
        .poll(() => dependencyChanges().length, { timeout: 60_000, interval: 100 })
        .toBe(1);
      expect(dependencyChanges()[0]).toMatchObject({ outcome: "held", origin: "observed" });
      expect((await held.status()).diagnostics).toEqual([
        folderHold("installed-dependencies"),
        dependencyRefusal("file-removed"),
      ]);

      // A change the source still fails under keeps the hold with its own rows; the person's
      // files stay as written.
      await installFixtureLibrary(root, "export-removed");
      const lock = await readFile(join(root, "package-lock.json"), "utf8");
      await expect
        .poll(async () => (await held.status()).diagnostics, { timeout: 60_000, interval: 100 })
        .toEqual([folderHold("installed-dependencies"), dependencyRefusal("export-removed")]);
      expect(dependencyChanges().map((event) => (event as { outcome: string }).outcome)).toEqual([
        "held",
        "held",
      ]);
      const stillHeld = await held.status();
      expect(stillHeld.promotion).toEqual({ kind: "none" });
      expect(stillHeld.session).toMatchObject({ kind: "accepted", head: { seq: 0 } });
      expect(await readFile(join(root, "package-lock.json"), "utf8")).toBe(lock);
      expect(await readFile(join(root, path), "utf8")).toBe(using);

      if (lift === "restore") {
        // The package is back: the head passes under its own context, which the session selects
        // again, and serves with no new revision.
        await installFixtureLibrary(root, "whole");
        // Serving lifts first; authoring lifts once the binding resumed on the head.
        await expect
          .poll(async () => (await held.status()).diagnostics, { timeout: 60_000, interval: 100 })
          .toEqual([]);
        const served = await held.status();
        expect(served.promotion).toMatchObject({ kind: "served", acceptedHead: { seq: 0 } });
        expect(served.session).toMatchObject({ kind: "accepted", head: { seq: 0 } });
        expect(dependencyChanges().at(-1)).toMatchObject({
          outcome: "accepted",
          origin: "observed",
        });
      } else {
        // A save written for the new version builds on the kept dependencies: it is the upgrade.
        await writeFile(join(root, path), USING_WELCOME);
        await waitForServed(held, 1);
        await waitForSourceSynchronized(held, 1);
        await expect
          .poll(async () => (await held.status()).diagnostics, { timeout: 60_000, interval: 100 })
          .toEqual([]);
        const served = await held.status();
        expect(served.session).toMatchObject({ kind: "accepted", head: { seq: 1 } });
        expect(await readFile(join(root, path), "utf8")).toBe(USING_WELCOME);
      }
      // Authoring is open: the folder binding gates the next save as any other.
      const edited = (lift === "restore" ? using : USING_WELCOME).replace(
        "<main>",
        "<main>edited ",
      );
      await writeFile(join(root, path), edited);
      await waitForServed(held, lift === "restore" ? 1 : 2);
      await project.stop();
      // The accepted head records the installed dependency files.
      expect(await acceptedLockfile(root)).toBe(
        await readFile(join(root, "package-lock.json"), "utf8"),
      );
    } finally {
      await project.remove();
    }
  },
  240_000,
);

// Review of stage 4: a folder edited while the service was stopped holds on its own capture; a
// dependency change that lifts the hold serves the head, and the resumed binding then gates the
// folder's edit as the next save. Karst writes none of the person's files.
it("gates a held folder's edit as a save after a dependency change lifts the hold", async () => {
  const project = await folderLibraryProject("karst-dependency-lift-drifted-folder-");
  const { root, path, using } = project;
  try {
    const edited = using.replace("<main>", "<main>edited while stopped ");
    await writeFile(join(root, path), edited);
    await installFixtureLibrary(root, "file-removed");
    const held = await project.start();
    await expect
      .poll(async () => (await held.status()).diagnostics, { timeout: 60_000, interval: 100 })
      .toEqual([folderHold("installed-dependencies"), dependencyRefusal("file-removed")]);
    await installFixtureLibrary(root, "whole");
    await expect
      .poll(async () => (await held.status()).diagnostics, { timeout: 60_000, interval: 100 })
      .toEqual([]);
    // The folder's edit is the next accepted revision, and the folder keeps its bytes.
    await waitForServed(held, 1);
    await waitForSourceSynchronized(held, 1);
    expect(await readFile(join(root, path), "utf8")).toBe(edited);
    const served = await held.status();
    expect(served.promotion).toMatchObject({ kind: "served", acceptedHead: { seq: 1 } });
    await project.stop();
    expect(await acceptedSourceText(root, path)).toBe(edited);
  } finally {
    await project.remove();
  }
}, 240_000);

// `[HUMAN]` 2026-11-28: a held folder project's dependency change that ends in a Karst fault reverts
// as unheld: the previous package.json and lockfile are written back and installed again. The
// fault is the change's answer, not a row of the hold.
it("reverts a held folder project's dependency change that ends in a Karst fault", async () => {
  /** The next manager run fails; the one after it is the revert's install of the kept files. */
  let manager: "install" | "fail" | "revert" = "install";
  let projectRoot = "";
  const project = await folderLibraryProject("karst-dependency-fault-held-folder-", async () => {
    if (manager === "fail") {
      manager = "revert";
      throw new Error("the package manager crashed");
    }
    if (manager === "revert") {
      manager = "install";
      await installFixtureLibrary(projectRoot, "file-removed");
    }
  });
  projectRoot = project.root;
  const { root, dependencyChanges } = project;
  try {
    await installFixtureLibrary(root, "file-removed");
    const held = await project.start();
    await expect.poll(() => dependencyChanges().length, { timeout: 60_000, interval: 100 }).toBe(1);
    const kept = await readFile(join(root, "package-lock.json"), "utf8");
    manager = "fail";
    await installFixtureLibrary(root, "export-removed");
    await expect.poll(() => dependencyChanges().length, { timeout: 60_000, interval: 100 }).toBe(2);
    expect(dependencyChanges()[1]).toMatchObject({ outcome: "refused", origin: "observed" });
    // The lockfile went back to the state the session holds.
    expect(await readFile(join(root, "package-lock.json"), "utf8")).toBe(kept);
    // The fault is the change's own answer, not a row behind the hold: the rows behind it are the
    // refusal's user rows. (The folder loop may have judged a capture taken mid-change, so which
    // refusal rows they are is not pinned here.)
    expect(JSON.stringify(dependencyChanges()[1])).toContain("the package manager crashed");
    const rows = (await held.status()).diagnostics;
    const behind = rows.slice(rows.findIndex((row) => row.code === "KST_STARTUP_UPGRADE_HELD"));
    expect(behind[0]).toEqual(folderHold("installed-dependencies"));
    expect(behind.length).toBeGreaterThan(1);
    expect(behind.every((row) => row.fault === "user")).toBe(true);
    expect(JSON.stringify(behind)).not.toContain("the package manager crashed");
  } finally {
    await project.remove();
  }
}, 240_000);

async function historySourcedLibraryProject(
  prefix: string,
  created: readonly { readonly path: string; readonly text: string }[] = [],
  dependencyChanges?: () => ProjectRuntimeDependencies["dependencyChanges"],
) {
  const root = await mkdtemp(join(tmpdir(), prefix));
  await writeFile(
    join(root, "karst.config.json"),
    JSON.stringify({
      data: { database: { kind: "pglite" } },
      agent: { protocols: ["patch"] },
      authoring: { nativeFilesystem: false },
      routing: HISTORY_SOURCED_ROUTING,
    }),
  );
  await mkdir(join(root, ".karst"));
  await writeFile(
    join(root, ".karst/opening.json"),
    starterOpeningText(readStarter("empty", CHECKOUT_STARTERS)),
  );
  await installTestReleasePackages(root);
  await installTestDependencies(root);
  await installFixtureLibrary(root, "whole");
  const browserPort = await reserveLoopbackPort();
  let service: Awaited<ReturnType<typeof startHistorySourcedRuntime>>["service"] | undefined;
  const start = async (overrides: Parameters<typeof startHistorySourcedRuntime>[5] = {}) => {
    const changes = dependencyChanges?.();
    const started = await startHistorySourcedRuntime(
      {
        root,
        project: await validateProjectRoot(root, nodeProjectRootFileSystem),
        installed: await testProjectDependencies(root),
        browserPort,
      },
      events,
      undefined,
      undefined,
      undefined,
      changes === undefined ? overrides : { ...overrides, dependencyChanges: changes },
    );
    service = started.service;
    return started.runtime;
  };
  const stop = async () => {
    await service?.close();
    service = undefined;
  };
  const events: ProjectActivityEventV1[] = [];
  const using = `import { greet } from "${FIXTURE_LIBRARY}";\n\nexport default function App() {\n  return <main>{greet()}</main>;\n}\n`;
  const opened = await start();
  const seeded = await submitSource(
    opened,
    HOME_PAGE_PATH,
    using,
    "import-fixture-library",
    created,
  );
  expect(seeded.kind, JSON.stringify(seeded)).toBe("accepted");
  await waitForServed(opened, 1);
  await stop();
  return {
    root,
    using,
    start,
    stop,
    events,
    agent: async () => openAgent(await validateProjectRoot(root, nodeProjectRootFileSystem)),
    remove: async () => {
      await stop();
      await rm(root, { recursive: true, force: true });
    },
  };
}

// BACKLOG #1125: the same dependency change on a history-sourced project. The start holds:
// nothing serves, and status lists the hold row and then the refusal, once, with no system fault.
// The agent attaches while held and repairs the source in its working draft: a still-broken edit
// answers `drafted` with its refusal and commits nothing, and the first passing edit commits as the
// `project-upgrade` successor under the new dependencies and serves, without a restart.
it.each(["file-removed", "export-removed"] as const)(
  "repairs a history-sourced start held by a dependency change in place (%s)",
  async (change) => {
    const project = await historySourcedLibraryProject("karst-dependency-breaks-source-");
    try {
      const path = HOME_PAGE_PATH;
      const stillBroken =
        'export default function App() {\n  const count: number = "none";\n  return <main>{count}</main>;\n}\n';
      const repaired = "export default function App() {\n  return <main>repaired</main>;\n}\n";
      const acceptedContext = await acceptedDerivationContext(project.root);
      await installFixtureLibrary(project.root, change);
      const held = await project.start();
      const status = await held.status();
      expect(status.diagnostics, JSON.stringify(status.diagnostics)).toEqual([
        historyHold("installed-dependencies"),
        dependencyRefusal(change),
      ]);
      expect(status.promotion, JSON.stringify(status)).toEqual({ kind: "none" });
      expect(status.application.kind, JSON.stringify(status)).not.toBe("active");
      // The page's boot hold carries the same rows, which Helm's notice lists.
      expect(await bootHold(held)).toEqual({
        revision: 2,
        kind: "boot-held",
        stage: "serving-ready",
        diagnostic: historyHold("installed-dependencies"),
        causes: [dependencyRefusal(change)],
      });

      // The agent attaches while held; only its draft tools write.
      const agent = await project.agent();
      try {
        const written = await agent.call(
          "application_write",
          { operations: [{ kind: "app.update", name: "Held" }] },
          1,
        );
        expect(JSON.stringify(written)).toContain("KST_STARTUP_UPGRADE_HELD");
        // A program write, an unnamed create included, refuses with the hold too.
        const program = await agent.call(
          "apply_patch",
          {
            target: { kind: "program" },
            basis: { kind: "program", intent: "create", head: null, persistence: "ephemeral" },
            patch:
              "*** Begin Patch\n*** Add File: karst-programs/badge/Badge.tsx\n+export default function Badge() {\n+  return <span>badge</span>;\n+}\n*** End Patch\n",
          },
          11,
        );
        expect(JSON.stringify(program)).toContain("KST_STARTUP_UPGRADE_HELD");
        // The attach's prompt carries the held block: the hold row, then the refusal's rows.
        const promptsDirectory = join(project.root, ".karst/logs/agent-prompts");
        const prompts = await Promise.all(
          (await readdir(promptsDirectory)).map((name) =>
            readFile(join(promptsDirectory, name), "utf8"),
          ),
        );
        const prompt = prompts.find((text) => text.includes("Held start: nothing serves."));
        expect(prompt, prompts.join("\n---\n")).toBeDefined();
        expect(prompt).toMatch(
          new RegExp(
            `fails or asks for a confirmation:\\n- KST_STARTUP_UPGRADE_HELD: [^\\n]+\\n- ${change === "file-removed" ? "KST_DEPENDENCY_IMPORT_UNRESOLVED" : "KST_TYPE_ERROR"}: `,
            "u",
          ),
        );
        expect(prompt).not.toContain("App settings now");
        const broken = await agent.call(
          "apply_patch",
          {
            target: { kind: "project" },
            patch: replaceFilePatch(path, project.using, stillBroken),
          },
          2,
        );
        expect(broken, JSON.stringify(broken)).toMatchObject({ status: "drafted" });
        expect(broken.diagnostics).toContainEqual(
          expect.objectContaining({
            code: "KST_TYPE_ERROR",
            fault: "user",
            repair: expect.objectContaining({ params: expect.objectContaining({ tsCode: 2322 }) }),
          }),
        );
        // Nothing committed; status keeps the accepted source's rows.
        const stillHeld = await held.status();
        expect(stillHeld.session).toMatchObject({ kind: "accepted", head: { seq: 1 } });
        expect(stillHeld.promotion).toEqual({ kind: "none" });
        expect(stillHeld.diagnostics).toEqual(status.diagnostics);

        // The next edit builds on the dirty draft and passes: it is the upgrade, and it serves.
        // Confirmations are off, so its unknown impact on the unrecovered head does not ask.
        const fixed = await agent.call(
          "apply_patch",
          { target: { kind: "project" }, patch: replaceFilePatch(path, stillBroken, repaired) },
          3,
        );
        expect(fixed, JSON.stringify(fixed)).toMatchObject({ status: "saved" });
        // Revision 2 is accepted under the new dependencies' context.
        const repairedContext = (fixed as { basis: { snapshot: { derivationContextId: string } } })
          .basis.snapshot.derivationContextId;
        expect(repairedContext).not.toBe(acceptedContext);
        await waitForServed(held, 2);
        const served = await held.status();
        expect(served.diagnostics, JSON.stringify(served.diagnostics)).toEqual([]);
        expect(served.session).toMatchObject({ kind: "accepted", head: { seq: 2 } });
        // The hold lifted: the page's feed opens, and the notice goes.
        expect(await bootHold(held)).toBe(200);
        // Authoring is open: the next edit is an ordinary save.
        const edited = await agent.call(
          "apply_patch",
          {
            target: { kind: "project" },
            patch: replaceFilePatch(path, repaired, repaired.replace("repaired", "edited")),
          },
          4,
        );
        expect(edited, JSON.stringify(edited)).toMatchObject({ status: "saved" });
        await waitForServed(held, 3);
      } finally {
        agent.close();
      }
      await project.stop();
      expect(await acceptedDerivationContext(project.root)).not.toBe(acceptedContext);
    } finally {
      await project.remove();
    }
  },
  240_000,
);

// D7 and D8: Helm's repair button sends HELD_START_REPAIR_MESSAGE as the person's message in a Helm
// chat. On the project's default route (`agent`) it reaches the agent (the fake Pi answers it). On
// `classifier-then-agent` the classifier runs first, as for any message: its catalog read refuses
// with the hold row, and the turn hands off to the agent (`[HUMAN]` 2026-11-28).
it("sends the held-start repair message to the agent, also after the classifier on classifier-then-agent", async () => {
  const project = await historySourcedLibraryProject("karst-held-repair-turn-");
  try {
    await installFixtureLibrary(project.root, "export-removed");
    const asked: string[] = [];
    const overrides = await classifierRuntime(
      { project: await validateProjectRoot(project.root, nodeProjectRootFileSystem) },
      scriptedClassifier(() => undefined, asked),
    );
    const held = await project.start(overrides);
    expect((await held.status()).diagnostics[0]).toEqual(historyHold("installed-dependencies"));
    expect(await bootHold(held)).toMatchObject({
      diagnostic: historyHold("installed-dependencies"),
    });
    const port = gatewayPort(held.browserUrl);
    const tab = await openConversationTab(port, await browserClientOf(held));
    /** A new Helm chat on `route` with the repair message sent, as the composer sends it. */
    const sendRepair = async (route: "agent" | "classifier-then-agent") => {
      const created = await port.create(tab.clientId, {
        id: `create-${route}`,
        kind: "helm",
        route,
      });
      if (!created.ok) throw new Error(JSON.stringify(created.error));
      const chat = created.conversationId;
      await expect.poll(() => tab.has(chat), { timeout: 30_000 }).toBe(true);
      await expect.poll(() => tab.state(chat).contextReady, { timeout: 60_000 }).toBe(true);
      const token = tab.state(chat).contextToken;
      const sent = await port.command(tab.clientId, chat, {
        id: `repair-${route}`,
        command: { type: "prompt", message: HELD_START_REPAIR_MESSAGE, noApp: true },
        ...(token === null ? {} : { expectedContextToken: token }),
      });
      expect(sent, JSON.stringify(sent)).toMatchObject({ ok: true });
      return chat;
    };
    const text = (message: { readonly parts: readonly unknown[] }) => JSON.stringify(message.parts);
    try {
      // The default route: the person's message, then the agent's answer.
      const direct = await sendRepair("agent");
      await expect
        .poll(
          () =>
            tab
              .state(direct)
              .messages.some(
                (message) => message.role === "assistant" && text(message).includes("hello"),
              ),
          { timeout: 120_000, interval: 200 },
        )
        .toBe(true);
      expect(
        tab
          .state(direct)
          .messages.some(
            (message) => message.role === "user" && text(message).includes("Held start"),
          ),
      ).toBe(true);

      // The classifier route: the classifier's catalog read refuses with the hold row, and it hands
      // the request to the agent, which answers.
      const routed = await sendRepair("classifier-then-agent");
      const record = () =>
        tab
          .state(routed)
          .messages.flatMap((message) =>
            message.role === "custom" && message.customType === "karst-classifier"
              ? [message.details as { readonly outcome?: { readonly next?: string } }]
              : [],
          )[0];
      await expect
        .poll(
          () =>
            tab
              .state(routed)
              .messages.some(
                (message) => message.role === "assistant" && text(message).includes("hello"),
              ),
          { timeout: 120_000, interval: 200 },
        )
        .toBe(true);
      expect(record()?.outcome?.next, JSON.stringify(record())).toBe("handoff");
      expect(JSON.stringify(record())).toContain("Handed to Pi");
      // Nothing committed: the hold stands.
      expect((await held.status()).diagnostics[0]).toEqual(historyHold("installed-dependencies"));
    } finally {
      tab.close();
    }
  } finally {
    await project.remove();
  }
}, 300_000);

// Design held-start-repair stage 4 (D3) on a history-sourced project (karstbox's path): the agent's
// dependency tools run while held, through an installer that only Karst runs (the browser
// runtime's in production). A `dependency_update` the source still fails under stays installed and
// answers `held` with the hold row first and the new rows; the hold lists them. Then either an
// update that restores the package lifts the hold on the accepted head, or a draft edit written
// for the new version is the upgrade and records the kept dependency files.
it.each(["restore", "edit"] as const)(
  "runs a history-sourced project's dependency tool while held and lifts the hold by an %s",
  async (lift) => {
    /** The fixture state the next `dependency_update` installs. */
    let next: "whole" | "file-removed" | "export-removed" = "whole";
    let root = "";
    /** The seeding start runs no dependency transaction; the held one does. */
    let transactions = false;
    const installer: DependencyInstaller = Object.freeze({
      check: () => undefined,
      installAsFound: async () => undefined,
      resolveOnly: async () => {
        throw new Error("approval is off");
      },
      apply: async () => {
        await installFixtureLibrary(root, next);
      },
    });
    const project = await historySourcedLibraryProject("karst-dependency-tool-held-", [], () =>
      transactions ? { installer, observeFiles: false } : undefined,
    );
    root = project.root;
    transactions = true;
    try {
      await installFixtureLibrary(project.root, "file-removed");
      const held = await project.start();
      const dependencyChanges = () =>
        project.events.filter(
          (event) => event.kind === "dependency-change" && event.outcome !== "started",
        );
      // The open's check of the changed files runs under the hold, and the session keeps them.
      await expect
        .poll(() => dependencyChanges().length, { timeout: 60_000, interval: 100 })
        .toBe(1);
      expect(dependencyChanges()[0]).toMatchObject({ outcome: "held", origin: "observed" });
      expect((await held.status()).diagnostics).toEqual([
        historyHold("installed-dependencies"),
        dependencyRefusal("file-removed"),
      ]);
      const agent = await project.agent();
      try {
        next = "export-removed";
        const kept = (await agent.call(
          "dependency_update",
          { name: FIXTURE_LIBRARY, range: "1.0.0" },
          1,
        )) as { outcome?: string; diagnostics?: unknown[] };
        expect(kept, JSON.stringify(kept)).toMatchObject({
          outcome: "held",
          acceptedRevisionId: null,
          diagnostics: [historyHold("installed-dependencies"), dependencyRefusal("export-removed")],
        });
        const stillHeld = await held.status();
        expect(stillHeld.diagnostics).toEqual([
          historyHold("installed-dependencies"),
          dependencyRefusal("export-removed"),
        ]);
        expect(stillHeld.session).toMatchObject({ kind: "accepted", head: { seq: 1 } });
        expect(stillHeld.promotion).toEqual({ kind: "none" });
        if (lift === "restore") {
          next = "whole";
          const restored = await agent.call(
            "dependency_update",
            { name: FIXTURE_LIBRARY, range: "1.0.0" },
            2,
          );
          // It answers once the start lifted the hold on the accepted head: no new revision.
          expect(restored, JSON.stringify(restored)).toMatchObject({ outcome: "accepted" });
          const served = await held.status();
          expect(served.diagnostics, JSON.stringify(served.diagnostics)).toEqual([]);
          expect(served.promotion).toMatchObject({ kind: "served", acceptedHead: { seq: 1 } });
          expect(served.session).toMatchObject({ kind: "accepted", head: { seq: 1 } });
        } else {
          const fixed = await agent.call(
            "apply_patch",
            {
              target: { kind: "project" },
              patch: replaceFilePatch(HOME_PAGE_PATH, project.using, USING_WELCOME),
            },
            2,
          );
          expect(fixed, JSON.stringify(fixed)).toMatchObject({ status: "saved" });
          await waitForServed(held, 2);
          const served = await held.status();
          expect(served.diagnostics, JSON.stringify(served.diagnostics)).toEqual([]);
          expect(served.session).toMatchObject({ kind: "accepted", head: { seq: 2 } });
        }
      } finally {
        agent.close();
      }
      await project.stop();
      // The accepted head records the installed dependency files.
      expect(await acceptedLockfile(project.root)).toBe(
        await readFile(join(project.root, "package-lock.json"), "utf8"),
      );
    } finally {
      await project.remove();
    }
  },
  240_000,
);

// With `admission.confirmations` on, a held history-sourced repair asks as a folder one does: the
// edit answers `confirmation-required`, an unanswered request keeps the hold, and the agent relays
// the person's approval with `accept_draft {confirmation}`, which commits, serves and lifts.
it("takes the agent's accept_draft confirmation for a held history-sourced repair", async () => {
  const project = await historySourcedLibraryProject("karst-dependency-repair-confirm-", [
    { path: "src/extra.tsx", text: "export function Extra() {\n  return <p>extra</p>;\n}\n" },
  ]);
  try {
    // Confirmations are policy, not admission configuration: only the dependency change holds.
    const configPath = join(project.root, "karst.config.json");
    await writeFile(
      configPath,
      JSON.stringify({
        ...(JSON.parse(await readFile(configPath, "utf8")) as object),
        admission: { confirmations: { enabled: true, removals: true } },
      }),
    );
    await installFixtureLibrary(project.root, "file-removed");
    const held = await project.start();
    const status = await held.status();
    expect(status.diagnostics[0]).toEqual(historyHold("installed-dependencies"));
    const agent = await project.agent();
    try {
      // The repair also deletes the authored module `src/extra.tsx`.
      const asking = await agent.call(
        "apply_patch",
        {
          target: { kind: "project" },
          patch: `${replaceFilePatch(
            HOME_PAGE_PATH,
            project.using,
            "export default function App() {\n  return <main>repaired</main>;\n}\n",
          ).replace("*** End Patch\n", "")}*** Delete File: src/extra.tsx\n*** End Patch\n`,
        },
        1,
      );
      expect(asking, JSON.stringify(asking)).toMatchObject({
        status: "confirmation-required",
        confirmation: { reasons: ["impact-gaps-relevant"] },
      });
      // Unanswered, the request keeps the hold.
      const waiting = await held.status();
      expect(waiting.promotion).toEqual({ kind: "none" });
      expect(waiting.diagnostics).toEqual(status.diagnostics);
      const confirmed = await agent.call(
        "accept_draft",
        {
          target: { kind: "project" },
          confirmation: {
            assessmentId: asking.confirmation.assessmentId,
            reasons: asking.confirmation.reasons,
          },
        },
        2,
      );
      expect(confirmed, JSON.stringify(confirmed)).toMatchObject({ status: "saved" });
      await waitForServed(held, 2);
      expect((await held.status()).diagnostics).toEqual([]);
    } finally {
      agent.close();
    }
  } finally {
    await project.remove();
  }
}, 240_000);

// Review of stage 4: a repair candidate commits only under the dependency state it was assessed
// under. A `dependency_update` the session keeps between a confirmation request and its answer
// makes the confirmation stale; the fresh one commits under the kept dependencies.
it("asks a held repair's confirmation again after a dependency change kept a new state", async () => {
  let next: "whole" | "file-removed" | "export-removed" = "export-removed";
  let root = "";
  let transactions = false;
  const installer: DependencyInstaller = Object.freeze({
    check: () => undefined,
    installAsFound: async () => undefined,
    resolveOnly: async () => {
      throw new Error("approval is off");
    },
    apply: async () => {
      await installFixtureLibrary(root, next);
    },
  });
  const project = await historySourcedLibraryProject(
    "karst-dependency-repair-confirm-kept-",
    [{ path: "src/extra.tsx", text: "export function Extra() {\n  return <p>extra</p>;\n}\n" }],
    () => (transactions ? { installer, observeFiles: false } : undefined),
  );
  root = project.root;
  transactions = true;
  try {
    const configPath = join(project.root, "karst.config.json");
    await writeFile(
      configPath,
      JSON.stringify({
        ...(JSON.parse(await readFile(configPath, "utf8")) as object),
        admission: { confirmations: { enabled: true, removals: true } },
      }),
    );
    await installFixtureLibrary(project.root, "file-removed");
    const held = await project.start();
    await expect
      .poll(async () => (await held.status()).diagnostics, { timeout: 60_000, interval: 100 })
      .toEqual([historyHold("installed-dependencies"), dependencyRefusal("file-removed")]);
    const agent = await project.agent();
    try {
      const asking = await agent.call(
        "apply_patch",
        {
          target: { kind: "project" },
          patch: `${replaceFilePatch(
            HOME_PAGE_PATH,
            project.using,
            "export default function App() {\n  return <main>repaired</main>;\n}\n",
          ).replace("*** End Patch\n", "")}*** Delete File: src/extra.tsx\n*** End Patch\n`,
        },
        1,
      );
      expect(asking, JSON.stringify(asking)).toMatchObject({ status: "confirmation-required" });
      const kept = await agent.call(
        "dependency_update",
        { name: FIXTURE_LIBRARY, range: "1.0.0" },
        2,
      );
      expect(kept, JSON.stringify(kept)).toMatchObject({ outcome: "held" });
      const stale = await agent.call(
        "accept_draft",
        {
          target: { kind: "project" },
          confirmation: {
            assessmentId: asking.confirmation.assessmentId,
            reasons: asking.confirmation.reasons,
          },
        },
        3,
      );
      // The confirmation was for the candidate under the earlier state: the draft is assessed
      // again under the kept dependencies and asks again.
      expect(stale, JSON.stringify(stale)).toMatchObject({
        status: "confirmation-required",
        diagnostics: [{ code: "KST_CONFIRMATION_STALE" }],
      });
      expect((await held.status()).session).toMatchObject({ kind: "accepted", head: { seq: 1 } });
      const confirmed = await agent.call(
        "accept_draft",
        {
          target: { kind: "project" },
          confirmation: {
            assessmentId: stale.confirmation.assessmentId,
            reasons: stale.confirmation.reasons,
          },
        },
        4,
      );
      expect(confirmed, JSON.stringify(confirmed)).toMatchObject({ status: "saved" });
      await expect
        .poll(async () => (await held.status()).diagnostics, { timeout: 60_000, interval: 100 })
        .toEqual([]);
      expect((await held.status()).session).toMatchObject({ kind: "accepted", head: { seq: 2 } });
    } finally {
      agent.close();
    }
    await project.stop();
    expect(await acceptedLockfile(project.root)).toBe(
      await readFile(join(project.root, "package-lock.json"), "utf8"),
    );
  } finally {
    await project.remove();
  }
}, 240_000);

// A held repair cannot answer rename questions (D6): one that renames a collection the database
// holds answers `drafted` with KST_RENAME_ANSWERS_INVALID `separate-saves`. `discard_draft` drops
// it and commits nothing; a repair that keeps the name is the upgrade, and the row survives.
it("refuses a held history-sourced repair that renames, and discards its draft", async () => {
  const notes = (name: string) =>
    'import { collection } from "karst/db";\n' +
    `export const Note = collection("${name}", { value: { type: "text" } });\n`;
  const project = await historySourcedLibraryProject("karst-dependency-repair-rename-", [
    { path: "src/notes.ts", text: notes("note") },
  ]);
  try {
    const databasePath = join(project.root, ".karst", "runtime", "pglite");
    const id = `${"1".repeat(8)}-0000-4000-8000-000000000000`;
    const database = new PGlite(databasePath);
    try {
      await database.query("INSERT INTO public.note (id, value) VALUES ($1, 'first')", [id]);
    } finally {
      await database.close();
    }
    await installFixtureLibrary(project.root, "file-removed");
    const held = await project.start();
    const status = await held.status();
    expect(status.diagnostics[0]).toEqual(historyHold("installed-dependencies"));
    const repaired = "export default function App() {\n  return <main>repaired</main>;\n}\n";
    const agent = await project.agent();
    try {
      const renamed = await agent.call(
        "apply_patch",
        {
          target: { kind: "project" },
          patch: `${replaceFilePatch(HOME_PAGE_PATH, project.using, repaired).replace(
            "*** End Patch\n",
            "",
          )}${replaceFilePatch("src/notes.ts", notes("note"), notes("post")).replace(
            "*** Begin Patch\n",
            "",
          )}`,
        },
        1,
      );
      expect(renamed, JSON.stringify(renamed)).toMatchObject({ status: "drafted" });
      expect(renamed.diagnostics).toContainEqual(
        expect.objectContaining({
          code: "KST_RENAME_ANSWERS_INVALID",
          fault: "user",
          repair: expect.objectContaining({
            params: expect.objectContaining({ ways: ["separate-saves"] }),
          }),
        }),
      );
      const discarded = await agent.call("discard_draft", { target: { kind: "project" } }, 2);
      expect(discarded, JSON.stringify(discarded)).not.toMatchObject({ status: "refused" });
      const stillHeld = await held.status();
      expect(stillHeld.session).toMatchObject({ kind: "accepted", head: { seq: 1 } });
      expect(stillHeld.diagnostics).toEqual(status.diagnostics);
      // The draft is clean again: the repair edits the accepted bytes.
      const fixed = await agent.call(
        "apply_patch",
        {
          target: { kind: "project" },
          patch: replaceFilePatch(HOME_PAGE_PATH, project.using, repaired),
        },
        3,
      );
      expect(fixed, JSON.stringify(fixed)).toMatchObject({ status: "saved" });
      await waitForServed(held, 2);
    } finally {
      agent.close();
    }
    await project.stop();
    const after = new PGlite(databasePath);
    try {
      expect((await after.query("SELECT id, value FROM public.note")).rows).toEqual([
        { id, value: "first" },
      ]);
    } finally {
      await after.close();
    }
  } finally {
    await project.remove();
  }
}, 240_000);

// A restart mid-repair keeps the refused draft: the next start holds again with the same rows,
// and after attach `accept_draft` retries it. Here the restart installs the library version that
// exports `welcome`, which the draft imports, so the retried draft passes (the head still does not)
// and commits as the upgrade under the draft's title.
it("keeps a refused history-sourced repair draft across a restart", async () => {
  const project = await historySourcedLibraryProject("karst-dependency-repair-restart-");
  try {
    const welcoming = `import { welcome } from "${FIXTURE_LIBRARY}";\n\nexport default function App() {\n  return <main>{welcome()}</main>;\n}\n`;
    await installFixtureLibrary(project.root, "file-removed");
    await project.start();
    const first = await project.agent();
    try {
      const refused = await first.call(
        "apply_patch",
        {
          target: { kind: "project" },
          patch: replaceFilePatch(HOME_PAGE_PATH, project.using, welcoming),
        },
        1,
      );
      expect(refused, JSON.stringify(refused)).toMatchObject({ status: "drafted" });
    } finally {
      first.close();
    }
    await project.stop();

    await installFixtureLibrary(project.root, "export-removed");
    const held = await project.start();
    const status = await held.status();
    expect(status.diagnostics, JSON.stringify(status.diagnostics)).toEqual([
      historyHold("installed-dependencies"),
      dependencyRefusal("export-removed"),
    ]);
    const agent = await project.agent();
    try {
      const accepted = await agent.call(
        "accept_draft",
        { target: { kind: "project" }, metadata: { title: "Use the welcome greeting" } },
        2,
      );
      expect(accepted, JSON.stringify(accepted)).toMatchObject({ status: "saved" });
    } finally {
      agent.close();
    }
    await waitForServed(held, 2);
    expect((await held.status()).diagnostics).toEqual([]);
    if (held.session.kind !== "ready") throw new Error("no ready session");
    const page = await held.session.acceptedHistory.readHistoryPage({ limit: 1 });
    expect(page.entries[0]).toMatchObject({
      sequence: 2,
      annotation: { title: "Use the welcome greeting", titleSource: "supplied" },
    });
  } finally {
    await project.remove();
  }
}, 240_000);

// A held authoring readiness lists its rows once, as readiness holds them: nothing wraps the held
// value in a second, system KST_PROJECT_HOST_OPERATION_FAILED "final authoring operation failed" row (BACKLOG #1125). Here the
// folder's acknowledgement record is unreadable, so the native synchronization proof holds with
// its coded row.
it("lists a held native authoring readiness once, without a wrapper row", async () => {
  const root = await mkdtemp(join(tmpdir(), "karst-native-authoring-held-"));
  let service: Awaited<ReturnType<typeof startHistorySourcedRuntime>>["service"] | undefined;
  try {
    await writeFile(
      join(root, "karst.config.json"),
      JSON.stringify({
        data: { database: { kind: "pglite" } },
        agent: { protocols: ["patch"] },
        authoring: { nativeFilesystem: true },
      }),
    );
    await mkdir(join(root, "src"));
    await writeFile(
      join(root, "src/app.tsx"),
      "export default function App() {\n  return <main>hello</main>;\n}\n",
    );
    await installTestReleasePackages(root);
    await installTestDependencies(root);
    const browserPort = await reserveLoopbackPort();
    const start = async () => {
      const started = await startHistorySourcedRuntime({
        root,
        project: await validateProjectRoot(root, nodeProjectRootFileSystem),
        installed: await testProjectDependencies(root),
        browserPort,
      });
      service = started.service;
      return started.runtime;
    };
    await waitForServed(await start(), 0);
    await service!.close();
    service = undefined;
    const acknowledgements = join(root, ".karst/state/source/project-content-acknowledgements");
    for (const name of await readdir(acknowledgements)) {
      await rm(join(acknowledgements, name));
      await mkdir(join(acknowledgements, name));
    }

    const held = await start();
    if (held.session.kind !== "ready") throw new Error("the restarted session is not ready");
    const { readiness } = projectSessionReadinessV1(held.session);
    await expect
      .poll(() => readiness.observe().milestones["authoring-ready"].state, {
        timeout: 60_000,
        interval: 100,
      })
      .toBe("held");
    const [holdRow, ...others] = readiness.observe().milestones["authoring-ready"].diagnostics;
    expect(holdRow).toMatchObject({
      code: "KST_RUNTIME_OPERATION_FAILED",
      repair: { params: { component: "native-binding" } },
    });
    expect(others).toEqual([]);
    // Status lists the hold's row once and no "final authoring operation failed" wrapper. The
    // folder binding reports the same unreadable record on its own: as an uncoded workspace error,
    // a KST_PROJECT_HOST_OPERATION_FAILED `session-state-failed` row (`inspectWorkspaceDiagnostic`), and delivery
    // holds the accepted source's installation (KST_SOURCE_INSTALL_HELD). BACKLOG #6475 names that repeat.
    const listed = (await held.status()).diagnostics;
    const unreadable = expect.stringContaining("EISDIR");
    expect(listed, JSON.stringify(listed)).toEqual([
      {
        code: "KST_PROJECT_HOST_OPERATION_FAILED",
        fault: "system",
        message: unreadable,
        repair: {
          id: "report-system-fault",
          params: { component: "project-foundation", reason: "session-state-failed" },
        },
      },
      {
        code: "KST_SOURCE_INSTALL_HELD",
        fault: "user",
        message: expect.any(String),
        repair: {
          id: "apply-source-plan-manually",
          params: {
            component: "project-source-installation",
            path: "src/app.tsx",
            reason: "new-plan-required",
          },
        },
      },
      holdRow,
    ]);
    expect(holdRow!.message).toEqual(unreadable);
  } finally {
    await service?.close();
    await rm(root, { recursive: true, force: true });
  }
}, 240_000);

// A refused admission configuration change holds a history-sourced start, as a dependency change
// does, and the agent repairs it in place. Here `delivery.ssr` turns on, and SSR does not render
// the starter's interpreted modules (KST_EXECUTION_PROFILE_UNSUPPORTED, one row per module). The
// head keeps the configuration that accepted it, and its facts are recovered under it: with
// confirmations on, a repair asks only for an impact those facts show, so adding `"use esm"` saves
// without asking. The repair commits under the new configuration and serves, and the next edit is
// an ordinary save.
it("repairs a history-sourced start held by a configuration change in place", async () => {
  const root = await mkdtemp(join(tmpdir(), "karst-history-admission-configuration-"));
  let service: Awaited<ReturnType<typeof startHistorySourcedRuntime>>["service"] | undefined;
  try {
    const configuration = {
      data: { database: { kind: "pglite" } },
      agent: { protocols: ["patch"] },
      authoring: { nativeFilesystem: false },
      routing: HISTORY_SOURCED_ROUTING,
      admission: { confirmations: { enabled: true } },
    };
    await writeFile(join(root, "karst.config.json"), JSON.stringify(configuration));
    await mkdir(join(root, ".karst"));
    await writeFile(
      join(root, ".karst/opening.json"),
      starterOpeningText(readStarter("empty", CHECKOUT_STARTERS)),
    );
    await installTestReleasePackages(root);
    const installed = await installTestDependencies(root);
    const browserPort = await reserveLoopbackPort();
    const start = async () => {
      const started = await startHistorySourcedRuntime({
        root,
        project: await validateProjectRoot(root, nodeProjectRootFileSystem),
        installed,
        browserPort,
      });
      service = started.service;
      return started.runtime;
    };

    const seededPage = "export default function Home(){return <main>seeded</main>}\n";
    const opened = await start();
    // Not in printed form, so a reprint has a change to submit.
    const seeded = await submitSource(opened, HOME_PAGE_PATH, seededPage, "unprinted-seed");
    expect(seeded.kind, JSON.stringify(seeded)).toBe("accepted");
    await waitForServed(opened, 1);
    await service!.close();
    service = undefined;
    const acceptedContext = await acceptedDerivationContext(root);

    await writeFile(
      join(root, "karst.config.json"),
      JSON.stringify({ ...configuration, delivery: { ssr: true } }),
    );
    const held = await start();
    const status = await held.status();
    // The hold names the cause; the refusal of the head under SSR follows. No system fault.
    const [holdRow, ...refusal] = status.diagnostics;
    expect(holdRow, JSON.stringify(status.diagnostics)).toEqual(
      historyHold("admission-configuration"),
    );
    expect(refusal.map((row) => [row.code, row.fault])).toEqual(
      refusal.map(() => ["KST_EXECUTION_PROFILE_UNSUPPORTED", "user"]),
    );
    const interpreted = refusal.map((row) => String(row.repair?.params.modulePath));
    expect(interpreted).toContain(HOME_PAGE_PATH);
    if (held.session.kind !== "ready") throw new Error("the held session is not ready");
    const head = await held.session.acceptedHistory.loadAcceptedRevision(
      held.session.acceptedSnapshot().accepted,
    );
    if (head.kind !== "loaded") throw new Error(JSON.stringify(head));
    const headFiles = head.material.source.files;
    const textOf = (path: string) =>
      new TextDecoder().decode(headFiles.find((file) => file.path === path)!.bytes);
    /** One patch that adds `"use esm"` to each of `paths` in the accepted source. */
    const useEsm = (paths: readonly string[]) =>
      `*** Begin Patch\n${paths
        .map((path) =>
          replaceFilePatch(path, textOf(path), `"use esm";\n${textOf(path)}`)
            .replace("*** Begin Patch\n", "")
            .replace("*** End Patch\n", ""),
        )
        .join("")}*** End Patch\n`;
    expect(status.session).toMatchObject({ kind: "accepted", head: { seq: 1 } });
    expect(status.promotion, JSON.stringify(status)).toEqual({ kind: "none" });
    expect(status.application.kind, JSON.stringify(status)).not.toBe("active");
    // An invocation-engine submit, as program promotion makes, refuses with the hold.
    await expect(
      submitSource(held, HOME_PAGE_PATH, HOME_PAGE("Engine"), "engine-under-ssr"),
    ).rejects.toMatchObject(historyHold("admission-configuration"));

    const agent = await openAgent(await validateProjectRoot(root, nodeProjectRootFileSystem));
    try {
      // Reprint is no repair: it refuses with the hold.
      const reprinted = await agent.call("reprint", { paths: [HOME_PAGE_PATH] }, 1);
      expect(JSON.stringify(reprinted)).toContain("KST_STARTUP_UPGRADE_HELD");
      // The attach's prompt carries the held block, with no app settings.
      const promptsDirectory = join(root, ".karst/logs/agent-prompts");
      const prompts = await Promise.all(
        (await readdir(promptsDirectory)).map((name) =>
          readFile(join(promptsDirectory, name), "utf8"),
        ),
      );
      const prompt = prompts.find((text) => text.includes("Held start: nothing serves."));
      expect(prompt, prompts.join("\n---\n")).toMatch(
        /fails or asks for a confirmation:\n- KST_STARTUP_UPGRADE_HELD: [^\n]+\n- KST_EXECUTION_PROFILE_UNSUPPORTED: /u,
      );
      expect(prompt).not.toContain("App settings now");
      // A draft edit that moves only the home page to ESM still refuses for the other modules:
      // it answers `drafted`.
      const broken = await agent.call(
        "apply_patch",
        { target: { kind: "project" }, patch: useEsm([HOME_PAGE_PATH]) },
        2,
      );
      expect(broken, JSON.stringify(broken)).toMatchObject({ status: "drafted" });
      const stillInterpreted = (broken.diagnostics as { code: string; repair?: unknown }[])
        .filter((row) => row.code === "KST_EXECUTION_PROFILE_UNSUPPORTED")
        .map((row) => (row.repair as { params: { modulePath: string } }).params.modulePath);
      expect([...stillInterpreted].sort()).toEqual(
        interpreted.filter((path) => path !== HOME_PAGE_PATH).sort(),
      );
      const stillHeld = await held.status();
      expect(stillHeld.session).toMatchObject({ kind: "accepted", head: { seq: 1 } });
      expect(stillHeld.diagnostics).toEqual(status.diagnostics);

      // The next edit builds on the draft and passes: it is the upgrade, and it serves.
      const fixed = await agent.call(
        "apply_patch",
        { target: { kind: "project" }, patch: useEsm(stillInterpreted) },
        3,
      );
      expect(fixed, JSON.stringify(fixed)).toMatchObject({ status: "saved" });
      await waitForServed(held, 2);
      const served = await held.status();
      expect(served.diagnostics, JSON.stringify(served.diagnostics)).toEqual([]);
      expect(served.session).toMatchObject({ kind: "accepted", head: { seq: 2 } });
      // Authoring is open: the next edit is an ordinary save from the upgrade's kept facts, so the
      // project target recovers nothing first.
      const recoveries = countedWork("project-service.source-target.recoveries");
      let edited: Awaited<ReturnType<typeof agent.call>>;
      try {
        edited = await agent.call(
          "apply_patch",
          {
            target: { kind: "project" },
            patch: replaceFilePatch(
              HOME_PAGE_PATH,
              `"use esm";\n${seededPage}`,
              `"use esm";\n${HOME_PAGE("Edited")}`,
            ),
          },
          4,
        );
      } finally {
        recoveries.stop();
      }
      expect(edited, JSON.stringify(edited)).toMatchObject({ status: "saved" });
      expect(recoveries.count()).toBe(0);
      await waitForServed(held, 3);
    } finally {
      agent.close();
    }
    await service!.close();
    service = undefined;
    expect(await acceptedDerivationContext(root)).not.toBe(acceptedContext);
  } finally {
    await service?.close();
    await rm(root, { recursive: true, force: true });
  }
}, 240_000);

// A configuration change can leave the accepted source passing but asking for a confirmation. With
// `admission.effectsAnalysis: false` the head's policy facts record no effects, so turning analysis
// on shows its inline server function's `currentUser()` edge as new, and the start's own candidate,
// the head's source unchanged, asks `external-auth-effect-widening`. The start holds with the
// reasons in its hold row. The agent has nothing to edit: accept_draft on its clean draft submits
// the head unchanged and answers `confirmation-required`, an unanswered request keeps the hold, and
// accept_draft with the confirmation commits it as the upgrade and serves.
it("takes the agent's confirmation for a history-sourced start whose unchanged source asks after a configuration change", async () => {
  const selected = await historySourcedFixture({
    opening: true,
    confirmations: true,
    effectsAnalysis: false,
  });
  let service: Awaited<ReturnType<typeof startHistorySourcedRuntime>>["service"] | undefined;
  const start = async () => {
    const started = await startHistorySourcedRuntime(selected);
    service = started.service;
    return started.runtime;
  };
  try {
    const opened = await start();
    const seeded = await submitSource(
      opened,
      HOME_PAGE_PATH,
      'import { currentUser } from "karst/auth";\n\nexport default function Home() {\n' +
        '  return (\n    <main>\n      <button onClick={() => void (async () => {\n        "use server";\n' +
        "        return currentUser() !== null;\n      })()}>Me</button>\n    </main>\n  );\n}\n",
      "seed-current-user",
    );
    expect(seeded.kind, JSON.stringify(seeded)).toBe("accepted");
    await waitForServed(opened, 1);
    await service!.close();
    service = undefined;

    const configPath = join(selected.root, "karst.config.json");
    const configuration = JSON.parse(await readFile(configPath, "utf8")) as {
      admission: object;
    };
    await writeFile(
      configPath,
      JSON.stringify({ ...configuration, admission: { confirmations: true } }),
    );
    const held = await start();
    const status = await held.status();
    // Only the hold row: nothing refused, and its message names the reasons.
    expect(status.diagnostics, JSON.stringify(status.diagnostics)).toEqual([
      historyHold("admission-configuration"),
    ]);
    expect(status.diagnostics[0]!.message).toContain(
      "asks for a confirmation (external-auth-effect-widening)",
    );
    expect(status.session).toMatchObject({ kind: "accepted", head: { seq: 1 } });
    expect(status.promotion, JSON.stringify(status)).toEqual({ kind: "none" });

    const agent = await openAgent(selected.project);
    try {
      const asking = await agent.call("accept_draft", { target: { kind: "project" } }, 1);
      expect(asking, JSON.stringify(asking)).toMatchObject({
        status: "confirmation-required",
        confirmation: { reasons: ["external-auth-effect-widening"] },
        draft: { dirty: false },
      });
      // Unanswered, the request keeps the hold.
      const waiting = await held.status();
      expect(waiting.session).toMatchObject({ kind: "accepted", head: { seq: 1 } });
      expect(waiting.promotion).toEqual({ kind: "none" });
      expect(waiting.diagnostics).toEqual(status.diagnostics);
      const confirmed = await agent.call(
        "accept_draft",
        {
          target: { kind: "project" },
          confirmation: {
            assessmentId: asking.confirmation.assessmentId,
            reasons: asking.confirmation.reasons,
          },
        },
        2,
      );
      expect(confirmed, JSON.stringify(confirmed)).toMatchObject({ status: "saved" });
      await waitForServed(held, 2);
      const served = await held.status();
      expect(served.diagnostics, JSON.stringify(served.diagnostics)).toEqual([]);
      expect(served.session).toMatchObject({ kind: "accepted", head: { seq: 2 } });
    } finally {
      agent.close();
    }
  } finally {
    await service?.close();
    await rm(selected.root, { recursive: true, force: true });
  }
}, 240_000);

// A folder-sourced project repairs its folder: a refused startup re-check holds the start with
// KST_STARTUP_UPGRADE_HELD and the re-check's own rows, not a system fault, and the first save that
// passes serves. tsrs accepts the untyped destructured default; Strada refuses it (TS2339).
it("holds a folder start the selected type checker refuses until a save passes", async () => {
  const root = await mkdtemp(join(tmpdir(), "karst-folder-type-checker-"));
  let service: Awaited<ReturnType<typeof startHistorySourcedRuntime>>["service"] | undefined;
  try {
    const configuration = {
      data: { database: { kind: "pglite" } },
      agent: { protocols: ["patch"] },
      authoring: { nativeFilesystem: true },
    };
    const select = (typeChecker: "strada" | "tsrs") =>
      writeFile(
        join(root, "karst.config.json"),
        JSON.stringify({ ...configuration, admission: { typeChecker } }),
      );
    await select("tsrs");
    await mkdir(join(root, "src"));
    await writeFile(
      join(root, "src/app.tsx"),
      'import "./app.css";\n\nfunction load({ limit } = {}) {\n  return limit;\n}\n\nexport default function App() {\n  return <main>{String(load())}</main>;\n}\n',
    );
    await writeFile(join(root, "src/app.css"), "main { padding: 1rem; }\n");
    await installTestReleasePackages(root);
    const installed = await installTestDependencies(root, undefined, { strada: true });
    const browserPort = await reserveLoopbackPort();
    const start = async () => {
      const started = await startHistorySourcedRuntime({
        root,
        project: await validateProjectRoot(root, nodeProjectRootFileSystem),
        installed,
        browserPort,
      });
      service = started.service;
      return started.runtime;
    };

    const opened = await start();
    expect((await opened.status()).session).toMatchObject({ kind: "accepted", head: { seq: 0 } });
    await service!.close();
    service = undefined;

    await select("strada");
    const held = await start();
    const status = await held.status();
    const recheck = expect.objectContaining({
      code: "KST_TYPE_ERROR",
      fault: "user",
      repair: expect.objectContaining({ params: expect.objectContaining({ tsCode: 2339 }) }),
    });
    // The held start lists its hold row, then the author's refusal: no system fault and no
    // wrapper row.
    expect(status.diagnostics, JSON.stringify(status.diagnostics)).toEqual([
      folderHold("type-checker"),
      recheck,
    ]);

    // An authoring request answers with the hold and its rows.
    const submitted = await submitSource(
      held,
      "src/app.tsx",
      'import "./app.css";\n\nexport default function App() {\n  return <main>Repair</main>;\n}\n',
      "repair-under-strada",
    ).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(submitted).toMatchObject({ code: "KST_STARTUP_UPGRADE_HELD", fault: "user" });
    expect((submitted as { diagnostics: readonly unknown[] }).diagnostics).toContainEqual(recheck);
    // Authoring is held, so an agent's attach refuses as not ready, naming the hold.
    await expect(
      openAgent(await validateProjectRoot(root, nodeProjectRootFileSystem)),
    ).rejects.toMatchObject({
      code: "KST_AGENT_ATTACHMENT_REFUSED",
      fault: "user",
      repair: { params: { reason: "no-accepted-head" } },
    });

    // The person's save that passes under Strada is the upgrade: it serves without a restart.
    await writeFile(
      join(root, "src/app.tsx"),
      'import "./app.css";\n\nfunction load({ limit }: { limit?: number } = {}) {\n  return limit;\n}\n\nexport default function App() {\n  return <main>{String(load())}</main>;\n}\n',
    );
    await waitForServed(held, 1);
    // The folder already holds the repair: delivery acknowledges it, and the resumed binding finds
    // it synchronized, so no copy of the head is committed.
    await waitForSourceSynchronized(held, 1);
    const served = await held.status();
    expect(served.diagnostics, JSON.stringify(served.diagnostics)).toEqual([]);
    expect(served.session).toMatchObject({ kind: "accepted", head: { seq: 1 } });
  } finally {
    await service?.close();
    await rm(root, { recursive: true, force: true });
  }
}, 240_000);

// A configuration change alone that the head's source does not pass: `delivery.ssr` turns on,
// and SSR does not render the interpreted page (KST_EXECUTION_PROFILE_UNSUPPORTED). The start
// admits the accepted source, refused at the gate, and parks. A repair save cannot answer rename
// questions, so one that also renames a collection the database holds is refused, coded
// `separate-saves`, and commits nothing. The next save that passes is the upgrade and serves,
// without a restart, and the collection's rows stay where they were.
it("repairs a folder start held by a configuration change in place, refusing a save that renames", async () => {
  const root = await mkdtemp(join(tmpdir(), "karst-folder-configuration-held-"));
  let service: Awaited<ReturnType<typeof startHistorySourcedRuntime>>["service"] | undefined;
  try {
    const configuration = {
      data: { database: { kind: "pglite" } },
      agent: { protocols: ["patch"] },
      authoring: { nativeFilesystem: true },
    };
    const notes = (name: string) =>
      'import { collection } from "karst/db";\n' +
      `export const Note = collection("${name}", { value: { type: "text" } });\n`;
    const app = (directive: string) =>
      `${directive}export default function App() {\n  return <main>held</main>;\n}\n`;
    await writeFile(join(root, "karst.config.json"), JSON.stringify(configuration));
    await mkdir(join(root, "src"));
    await writeFile(join(root, "src/app.tsx"), app(""));
    await writeFile(join(root, "src/notes.ts"), notes("note"));
    await installTestReleasePackages(root);
    const installed = await installTestDependencies(root);
    const browserPort = await reserveLoopbackPort();
    const start = async () => {
      const started = await startHistorySourcedRuntime({
        root,
        project: await validateProjectRoot(root, nodeProjectRootFileSystem),
        installed,
        browserPort,
      });
      service = started.service;
      return started.runtime;
    };
    await waitForServed(await start(), 0);
    await service!.close();
    service = undefined;
    const databasePath = join(root, ".karst", "runtime", "pglite");
    const id = `${"1".repeat(8)}-0000-4000-8000-000000000000`;
    const database = new PGlite(databasePath);
    try {
      await database.query("INSERT INTO public.note (id, value) VALUES ($1, 'first')", [id]);
    } finally {
      await database.close();
    }

    await writeFile(
      join(root, "karst.config.json"),
      JSON.stringify({ ...configuration, delivery: { ssr: true } }),
    );
    const held = await start();
    const status = await held.status();
    expect(status.diagnostics[0], JSON.stringify(status.diagnostics)).toEqual(
      folderHold("admission-configuration"),
    );
    expect(status.diagnostics.map((row) => row.code)).toContain(
      "KST_EXECUTION_PROFILE_UNSUPPORTED",
    );
    expect(status.diagnostics.filter((row) => row.fault === "system")).toEqual([]);
    expect(status.promotion).toEqual({ kind: "none" });

    // Rename the collection, then make the page ESM: the save passes the gate and is refused
    // for its open rename question.
    await writeFile(join(root, "src/notes.ts"), notes("post"));
    await writeFile(join(root, "src/app.tsx"), app('"use esm";\n'));
    await expect
      .poll(async () => (await held.status()).diagnostics, { timeout: 60_000, interval: 100 })
      .toEqual([
        folderHold("admission-configuration"),
        expect.objectContaining({
          code: "KST_RENAME_ANSWERS_INVALID",
          fault: "user",
          repair: {
            id: "answer-shape-rename-questions",
            params: expect.objectContaining({
              reason: "unanswered-rename-questions",
              ways: ["separate-saves"],
            }),
          },
        }),
      ]);
    expect((await held.status()).session).toMatchObject({ kind: "accepted", head: { seq: 0 } });

    // Keep the collection's name: the save passes and is the upgrade.
    await writeFile(join(root, "src/notes.ts"), notes("note"));
    await waitForServed(held, 1);
    await waitForSourceSynchronized(held, 1);
    const served = await held.status();
    expect(served.diagnostics, JSON.stringify(served.diagnostics)).toEqual([]);
    expect(served.session).toMatchObject({ kind: "accepted", head: { seq: 1 } });
    await service!.close();
    service = undefined;
    const after = new PGlite(databasePath);
    try {
      expect((await after.query("SELECT id, value FROM public.note")).rows).toEqual([
        { id, value: "first" },
      ]);
    } finally {
      await after.close();
    }
  } finally {
    await service?.close();
    await rm(root, { recursive: true, force: true });
  }
}, 240_000);

// With `admission.confirmations` on, a held repair save that removes an authored component asks
// for the person's confirmation, as a running folder save does: status lists the request beside
// the hold, whose row says the save waits for it. Confirming commits the repair as the upgrade,
// serves it and lifts the hold.
it("asks for and takes a confirmation for a held folder repair", async () => {
  const root = await mkdtemp(join(tmpdir(), "karst-folder-confirmation-held-"));
  let service: Awaited<ReturnType<typeof startHistorySourcedRuntime>>["service"] | undefined;
  try {
    const configuration = {
      data: { database: { kind: "pglite" } },
      agent: { protocols: ["patch"] },
      authoring: { nativeFilesystem: true },
      admission: { confirmations: { enabled: true, removals: true } },
    };
    const extra = "export function Extra() {\n  return <p>extra</p>;\n}\n";
    const app = (directive: string, rest: string) =>
      `${directive}export default function App() {\n  return <main>held</main>;\n}\n${rest}`;
    await writeFile(join(root, "karst.config.json"), JSON.stringify(configuration));
    await mkdir(join(root, "src"));
    await writeFile(join(root, "src/app.tsx"), app("", extra));
    await installTestReleasePackages(root);
    const installed = await installTestDependencies(root);
    const browserPort = await reserveLoopbackPort();
    const start = async () => {
      const started = await startHistorySourcedRuntime({
        root,
        project: await validateProjectRoot(root, nodeProjectRootFileSystem),
        installed,
        browserPort,
      });
      service = started.service;
      return started.runtime;
    };
    await waitForServed(await start(), 0);
    await service!.close();
    service = undefined;

    await writeFile(
      join(root, "karst.config.json"),
      JSON.stringify({ ...configuration, delivery: { ssr: true } }),
    );
    const held = await start();
    expect((await held.status()).diagnostics[0]).toEqual(folderHold("admission-configuration"));

    // The repair makes the page ESM and removes `Extra`: it passes and asks for a confirmation.
    await writeFile(join(root, "src/app.tsx"), app('"use esm";\n', ""));
    await expect
      .poll(async () => (await held.status()).confirmation, { timeout: 60_000, interval: 100 })
      .toMatchObject({ kind: "required" });
    const asking = await held.status();
    expect(asking.diagnostics, JSON.stringify(asking.diagnostics)).toEqual([
      folderHold("admission-configuration"),
    ]);
    expect(asking.diagnostics[0]!.message).toContain("asks for a confirmation");
    expect(asking.session).toMatchObject({ kind: "accepted", head: { seq: 0 } });
    expect(asking.promotion).toEqual({ kind: "none" });
    // `karst confirm` sends only for a candidate in this phase, as for a running folder save.
    expect(asking.bindingPhase).toBe("awaiting-confirmation");
    if (asking.confirmation.kind !== "required") throw new Error("no confirmation");

    // The `karst confirm <patchId>` client path.
    const confirmed = await confirmProjectControl(
      service!.project,
      nodeDuplexChannel,
      asking.confirmation.patchId,
    );
    expect(confirmed.outcome).toMatchObject({ kind: "accepted", acceptedHead: { seq: 1 } });
    await waitForServed(held, 1);
    await waitForSourceSynchronized(held, 1);
    const served = await held.status();
    expect(served.diagnostics, JSON.stringify(served.diagnostics)).toEqual([]);
    expect(served.confirmation).toEqual({ kind: "none" });
  } finally {
    await service?.close();
    await rm(root, { recursive: true, force: true });
  }
}, 240_000);

// A `routing.directory` change moves a route handler that writes with `karst/db` out of the route
// directory, so its placement refuses (KST_SERVER_FUNCTION_INVALID) and the start holds. The
// upgrade derives the head only to verify its identities, without judging placement, so the save
// that moves the handler under the new directory passes and serves without a restart.
it("repairs a folder start held by a routing directory change in place", async () => {
  const root = await mkdtemp(join(tmpdir(), "karst-folder-routing-held-"));
  let service: Awaited<ReturnType<typeof startHistorySourcedRuntime>>["service"] | undefined;
  try {
    const configuration = (directory: string) =>
      JSON.stringify({
        data: { database: { kind: "pglite" } },
        agent: { protocols: ["patch"] },
        authoring: { nativeFilesystem: true },
        routing: { directory, pages: "explicit" },
      });
    const handler =
      'import { create } from "karst/db";\n' +
      "export async function POST() {\n" +
      '  await create({ collection: "notes", data: { title: "posted" } });\n' +
      "  return { ok: true };\n" +
      "}\n";
    await writeFile(join(root, "karst.config.json"), configuration("src/routes"));
    await mkdir(join(root, "src/routes/api"), { recursive: true });
    await writeFile(
      join(root, "src/app.tsx"),
      "export default function App() {\n  return <main>routes</main>;\n}\n",
    );
    await writeFile(
      join(root, "src/notes.ts"),
      'import { collection } from "karst/db";\n' +
        'export const Notes = collection("notes", { title: { type: "text" } });\n',
    );
    await writeFile(join(root, "src/routes/api/notes.ts"), handler);
    await installTestReleasePackages(root);
    const installed = await installTestDependencies(root);
    const browserPort = await reserveLoopbackPort();
    const events: ProjectActivityEventV1[] = [];
    const start = async () => {
      const started = await startHistorySourcedRuntime(
        {
          root,
          project: await validateProjectRoot(root, nodeProjectRootFileSystem),
          installed,
          browserPort,
        },
        events,
      );
      service = started.service;
      return started.runtime;
    };
    await waitForServed(await start(), 0);
    await service!.close();
    service = undefined;

    await writeFile(join(root, "karst.config.json"), configuration("src/api"));
    const held = await start();
    const status = await held.status();
    expect(status.diagnostics[0], JSON.stringify(status.diagnostics)).toEqual(
      folderHold("admission-configuration"),
    );
    expect(status.diagnostics.map((row) => row.code)).toContain("KST_SERVER_FUNCTION_INVALID");
    expect(status.diagnostics.filter((row) => row.fault === "system")).toEqual([]);

    // Move the handler under the new directory: add it there, then remove the old file.
    await mkdir(join(root, "src/api"), { recursive: true });
    await writeFile(join(root, "src/api/notes.ts"), handler);
    await rm(join(root, "src/routes"), { recursive: true, force: true });
    await waitForServed(held, 1);
    await waitForSourceSynchronized(held, 1);
    const served = await held.status();
    expect(served.diagnostics, JSON.stringify(served.diagnostics)).toEqual([]);
    expect(served.session).toMatchObject({ kind: "accepted", head: { seq: 1 } });
  } finally {
    await service?.close();
    await rm(root, { recursive: true, force: true });
  }
}, 240_000);
