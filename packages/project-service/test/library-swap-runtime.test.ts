/**
 * Library swaps over the real Node service: a rebuilt `karst/helm` in an overlay is
 * adopted as one `library` revision titled by what the partition read, the shell follows the
 * served release, regenerated catalog values take a `catalog` revision, an unchanged rebuild takes
 * none, a swap writes nothing over a refused save and the repaired save lands on its revision, a
 * broken build keeps the serving owners, a historical view defers the swap, and a start in a
 * historical view after the installed libraries changed returns to latest.
 */
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import type { ProjectHistoryRequestV1 } from "@karst/authoring-surface/project-history-contract";

import { createProjectActivityBus, type ProjectActivityEventV1 } from "../src/activity.js";
import { openProjectAcceptedHistoryReadOnly } from "../src/accepted-history-read-only.js";
import {
  decodeProjectControlReply,
  encodeProjectControlRequest,
  PROJECT_CONTROL_PROTOCOL,
  PROJECT_CONTROL_REVISION,
} from "../src/control-protocol.js";
import {
  startNodeProjectService,
  type RunningNodeProjectService,
} from "../src/node-project-service.js";
import { nodeProjectRootFileSystem } from "../src/node-adapters.js";
import { validateProjectRoot } from "../src/project-root.js";
import { reserveLoopbackPort } from "../src/local-process-lifecycle.js";
import { catalogValuesWithCandidate } from "./catalog-values-fixture.js";
import {
  installTestDependencies,
  installTestReleasePackages,
  TEST_NODE_PROJECT_SERVICE_DEPENDENCIES,
} from "./project-dependencies-fixture.js";

let root: string | undefined;
let service: RunningNodeProjectService | undefined;
afterEach(async () => {
  delete (globalThis as { __karstWorkSinkV1?: unknown }).__karstWorkSinkV1;
  await service?.close();
  service = undefined;
  if (root !== undefined) await rm(root, { recursive: true, force: true });
  root = undefined;
});

/** The shell document's Helm root module (`data-helm-module`). */
const helmModule = (html: string) => /data-helm-module="([^"]+)"/u.exec(html)?.[1];

async function control(path: string, request: Parameters<typeof encodeProjectControlRequest>[0]) {
  const bytes = await new Promise<Uint8Array>((resolve, reject) => {
    const socket = createConnection(path);
    const chunks: Buffer[] = [];
    socket.once("connect", () => socket.end(encodeProjectControlRequest(request)));
    socket.on("data", (chunk: Buffer) => chunks.push(chunk));
    socket.once("end", () => resolve(Buffer.concat(chunks)));
    socket.once("error", reject);
  });
  return decodeProjectControlReply(bytes);
}

it("swaps rebuilt libraries as library revisions whose shell follows the served release", async () => {
  const directory = (root = await mkdtemp(join(tmpdir(), "karst-library-swap-")));
  await mkdir(join(directory, "src"));
  const appPath = join(directory, "src/app.tsx");
  // A stylesheet import selects a style corpus, so edits prepare their styles warm.
  const app = (text: string, classes = "") =>
    `import "./App.css";\nexport default function App() { return <main class="${classes}">${text}</main>; }\n`;
  await writeFile(
    join(directory, "src/App.css"),
    '@import "tailwindcss";\n@import "karst/catalog/theme.css";\n',
  );
  await writeFile(appPath, app("swap"));
  await writeFile(
    join(directory, "karst.config.json"),
    JSON.stringify({
      data: { database: { kind: "pglite" } },
      agent: { protocols: ["patch"] },
      authoring: { nativeFilesystem: true },
    }),
  );
  const project = await validateProjectRoot(directory, nodeProjectRootFileSystem);
  await installTestReleasePackages(directory);
  const installed = await installTestDependencies(directory);
  let holdPublication = false;
  const dependencies = {
    ...TEST_NODE_PROJECT_SERVICE_DEPENDENCIES,
    projectDependencies: installed,
    // A released hold serves on the next retry; a short first delay keeps the test off the 5 s one.
    deliveryRetryBaseMs: 50,
    deliveryFaults: {
      async afterPublicationActivation() {
        if (holdPublication) throw new Error("injected swap publication hold");
      },
    },
  };
  const activity = createProjectActivityBus();
  const notes: Extract<ProjectActivityEventV1, { kind: "note" }>[] = [];
  activity.subscribe((event) => {
    if (event.kind === "note") notes.push(event);
  });
  const browserPort = await reserveLoopbackPort();
  service = await startNodeProjectService(project, { browserPort, activity }, dependencies);
  const status = () => service!.status();
  const before = (await status()).session;
  if (before.kind !== "accepted") throw new Error("the fixture has no accepted revision");
  const opening = (await status()).promotion;
  if (opening.kind !== "served") throw new Error("the fixture opening did not serve");
  const shell = async () => helmModule(await (await fetch(service!.browserUrl)).text());
  const shellBefore = await shell();
  expect(shellBefore).toBeDefined();
  const served = async () => {
    const promotion = (await status()).promotion;
    return promotion.kind === "served" ? promotion.acceptedRevisionId : null;
  };

  // The watcher's overlay: the package's own dist/helm and dist/catalog, Helm rebuilt. Catalog
  // files the partition does not read differ (one is missing, one added): they name no change.
  const karstRoot = join(directory, "node_modules/karst");
  const overlay = join(directory, "overlay-1");
  for (const library of ["helm", "catalog"]) {
    await cp(join(karstRoot, "dist", library), join(overlay, "dist", library), {
      recursive: true,
    });
  }
  for (const name of await readdir(join(overlay, "dist/catalog"))) {
    if (name.endsWith(".d.ts") || name === "server.js")
      await rm(join(overlay, "dist/catalog", name));
  }
  await writeFile(join(overlay, "dist/catalog/unread.d.ts"), "export declare const unread: 1;\n");
  const helmPath = join(overlay, "dist/helm/index.js");
  await writeFile(helmPath, `${await readFile(helmPath, "utf8")}\nexport const rebuilt = 1;\n`);

  // The swap keeps the dependency state, so the serving checker stays: neither the relink nor the
  // next edit starts a checker backend.
  const counts = new Map<string, number>();
  (globalThis as { __karstWorkSinkV1?: unknown }).__karstWorkSinkV1 = {
    count: (name: string, amount: number) => {
      counts.set(name, (counts.get(name) ?? 0) + amount);
    },
    span: () => {},
    mark: () => {},
  };
  // A held delivery keeps the served release, so the shell stays the old partition's.
  holdPublication = true;
  const accepted = await service.swapInstalledLibraries({ overlayRoot: overlay });
  expect(accepted).toMatchObject({
    outcome: "accepted",
    libraries: ["helm"],
    servingOverlayRoot: overlay,
  });
  if (accepted.outcome !== "accepted") throw new Error(JSON.stringify(accepted));
  const timing = notes.find(
    (note) => note.component === "library-swap" && note.message.startsWith("library swap accepted"),
  );
  // The context is unchanged: the swap relinks the accepted source warm, with no upgrade.
  expect(timing?.detail).toMatchObject({
    outcome: "accepted",
    timings: {
      "prepare.authorities": expect.any(Number),
      "prepare.shell": expect.any(Number),
      "prepare.owners": expect.any(Number),
      "admit.adopt": expect.any(Number),
      "admit.relink": expect.any(Number),
      "admit.commit": expect.any(Number),
      deliver: expect.any(Number),
    },
  });
  expect((timing?.detail as { timings?: object } | undefined)?.timings).not.toHaveProperty([
    "admit.assess",
  ]);
  console.info(timing!.message);
  expect((await status()).session).toMatchObject({ head: { seq: before.head.seq + 1 } });
  await expect
    .poll(async () => (await status()).delivery, { timeout: 60_000, interval: 100 })
    .toMatchObject({ kind: "held", acceptedRevisionId: accepted.acceptedRevisionId });
  expect(await served()).toBe(opening.acceptedRevisionId);
  expect(await shell()).toBe(shellBefore);

  // The next delivered release is on the new partition: the shell switches with it.
  holdPublication = false;
  // The swap replaced the style owners and kept the accepted style evidence of the replaced
  // runtime: the edit's styles prepare cold on the new one rather than refusing KST_STYLE_TRANSFER_INVARIANT_BROKEN.
  await writeFile(appPath, app("after swap", "text-7xl animate-pulse"));
  await expect
    .poll(
      async () => {
        const current = await status();
        return {
          promotion: current.promotion,
          diagnostics: current.diagnostics.map((row) => row.code),
        };
      },
      { timeout: 60_000, interval: 100 },
    )
    .toMatchObject({
      promotion: { kind: "served", acceptedHead: { seq: before.head.seq + 2 } },
      diagnostics: [],
    });
  delete (globalThis as { __karstWorkSinkV1?: unknown }).__karstWorkSinkV1;
  expect(counts.get("installed-checker.source-paths-read")).toBeGreaterThan(0);
  expect(counts.get("installed-checker.backend-starts") ?? 0).toBe(0);
  const shellAfter = await shell();
  expect(shellAfter).not.toBe(shellBefore);

  // The same build again names the same installed authority: no revision.
  const copy = join(directory, "overlay-2");
  await cp(overlay, copy, { recursive: true });
  expect(await service.swapInstalledLibraries({ overlayRoot: copy })).toEqual({
    outcome: "unchanged",
    servingOverlayRoot: overlay,
  });

  // A refused save is on disk, unadmitted, when the next swap lands.
  const brokenApp = `const broken: number = "text";\n${app("broken")}`;
  await writeFile(appPath, brokenApp);
  await expect
    .poll(async () => (await status()).diagnostics.map((row) => row.code), {
      timeout: 60_000,
      interval: 100,
    })
    .toContain("KST_TYPE_ERROR");

  // Regenerated catalog values alone change the style authority: a `catalog` revision. It keeps
  // the accepted source, so it writes nothing over the refused save, also when a held delivery
  // installs it again on retry.
  holdPublication = true;
  const restyled = await service.swapInstalledLibraries({
    overlayRoot: copy,
    catalogValues: JSON.parse(JSON.stringify(catalogValuesWithCandidate("swap-test-candidate"))),
  });
  expect(restyled).toMatchObject({
    outcome: "accepted",
    libraries: ["catalog"],
    servingOverlayRoot: copy,
  });
  if (restyled.outcome !== "accepted") throw new Error(JSON.stringify(restyled));
  await expect
    .poll(async () => (await status()).delivery, { timeout: 60_000, interval: 100 })
    .toMatchObject({ kind: "held", acceptedRevisionId: restyled.acceptedRevisionId });
  expect(await readFile(appPath, "utf8")).toBe(brokenApp);
  holdPublication = false;
  await expect.poll(served, { timeout: 60_000 }).toBe(restyled.acceptedRevisionId);
  // Catalog values are a context input: another context is an upgrade, not a relink.
  const swapTimings = () =>
    notes
      .filter(
        (note) =>
          note.component === "library-swap" && note.message.startsWith("library swap accepted"),
      )
      .map((note) => (note.detail as { timings: Record<string, number> }).timings);
  expect(swapTimings().at(-1)).toHaveProperty(["admit.assess"]);
  expect(swapTimings().at(-1)).not.toHaveProperty(["admit.relink"]);
  expect(await readFile(appPath, "utf8")).toBe(brokenApp);

  // The repaired save lands as its own revision on the swap's revision.
  await writeFile(appPath, app("after catalog swap"));
  await expect
    .poll(async () => (await status()).promotion, { timeout: 60_000, interval: 100 })
    .toMatchObject({ kind: "served", acceptedHead: { seq: before.head.seq + 4 } });
  const repaired = await served();

  // A build without Helm cannot be prepared; the swapped owners keep serving. The shell's panel
  // library reports it uncoded, so the swap fails with the system fault KST_SWAP_ADOPTION_FAILED.
  const broken = join(directory, "overlay-3");
  await cp(join(karstRoot, "dist/catalog"), join(broken, "dist/catalog"), { recursive: true });
  const refused = await service.swapInstalledLibraries({ overlayRoot: broken });
  expect(refused).toMatchObject({
    outcome: "refused",
    servingOverlayRoot: copy,
    diagnostics: [
      {
        code: "KST_SWAP_ADOPTION_FAILED",
        fault: "system",
        repair: { id: "report-system-fault", params: { component: "library-swap" } },
      },
    ],
  });
  if (refused.outcome === "refused") expect(refused.diagnostics).toHaveLength(1);
  // A catalog theme its style contract does not name would be compiled twice: KST_STYLE_COMPILER_PIN_MISMATCH, a system
  // fault, which KST_SWAP_ADOPTION_FAILED follows.
  const rethemed = join(directory, "overlay-4");
  await cp(overlay, rethemed, { recursive: true });
  await writeFile(
    join(rethemed, "dist/catalog/theme.css"),
    `${await readFile(join(rethemed, "dist/catalog/theme.css"), "utf8")}\n:root { --swap-test: 1px; }\n`,
  );
  expect(await service.swapInstalledLibraries({ overlayRoot: rethemed })).toMatchObject({
    outcome: "refused",
    diagnostics: [
      { code: "KST_SWAP_ADOPTION_FAILED", fault: "system", repair: { id: "report-system-fault" } },
      { code: "KST_STYLE_COMPILER_PIN_MISMATCH", fault: "system" },
    ],
  });
  expect(await served()).toBe(repaired);
  const swappedSeq = before.head.seq + 4;
  expect((await status()).session).toMatchObject({ head: { seq: swappedSeq } });

  // A historical view defers a swap; it runs on return to latest.
  const view = async (
    target: Extract<ProjectHistoryRequestV1, { kind: "view_revision" }>["target"],
    operationId: string,
  ) => {
    const reply = await control(service!.controlSocketPath, {
      protocol: PROJECT_CONTROL_PROTOCOL,
      revision: PROJECT_CONTROL_REVISION,
      method: "history",
      request: { kind: "view_revision", operationId, target },
    });
    if (!reply.ok || reply.result.kind !== "history" || reply.result.result.outcome !== "served") {
      throw new Error(`history request failed: ${JSON.stringify(reply)}`);
    }
  };
  const openingSelector = {
    acceptedRevisionId: opening.acceptedRevisionId,
    acceptedRecordId: opening.acceptedRecordId,
  };
  await view({ kind: "revision", selector: openingSelector }, "swap-view-opening");
  const later = join(directory, "overlay-5");
  await cp(copy, later, { recursive: true });
  await writeFile(
    join(later, "dist/helm/index.js"),
    `${await readFile(join(later, "dist/helm/index.js"), "utf8")}\nexport const deferred = 1;\n`,
  );
  expect(await service.swapInstalledLibraries({ overlayRoot: later })).toEqual({
    outcome: "deferred",
    servingOverlayRoot: copy,
  });
  await view({ kind: "latest" }, "swap-view-latest");
  await expect
    .poll(() => notes.find((note) => note.message === "deferred library swap accepted")?.detail, {
      timeout: 120_000,
    })
    .toMatchObject({ outcome: "accepted", libraries: ["helm"], servingOverlayRoot: later });
  expect((await status()).session).toMatchObject({ head: { seq: swappedSeq + 1 } });
  // The repaired save after the catalog upgrade retained its facts again: the deferred swap relinks warm.
  expect(swapTimings().at(-1)).toHaveProperty(["admit.relink"]);
  expect(swapTimings().at(-1)).not.toHaveProperty(["admit.assess"]);

  // A catalog body edit: the rebuilt catalog's regenerated values equal the serving ones (the style
  // contract id does not hash catalog sources), so it is a `catalog` library revision on the warm
  // relink path. The catalog is the partition's core group, so its libraries' roots and ids move, yet
  // the derivation context does not. A JavaScript export appended to the overlay's catalog entry
  // changes the module the partition reads and nothing the style authority names.
  const catalogEdit = join(directory, "overlay-6");
  await cp(later, catalogEdit, { recursive: true });
  const catalogEntry = join(catalogEdit, "dist/catalog/index.js");
  await writeFile(
    catalogEntry,
    `${await readFile(catalogEntry, "utf8")}\nexport const catalogBodyEdit = 1;\n`,
  );
  const swapsBefore = swapTimings().length;
  const catalogSwapped = await service.swapInstalledLibraries({
    overlayRoot: catalogEdit,
    catalogValues: JSON.parse(JSON.stringify(catalogValuesWithCandidate("swap-test-candidate"))),
  });
  expect(catalogSwapped).toMatchObject({
    outcome: "accepted",
    libraries: ["catalog"],
    servingOverlayRoot: catalogEdit,
  });
  expect(swapTimings()).toHaveLength(swapsBefore + 1);
  expect(swapTimings().at(-1)).toHaveProperty(["admit.relink"]);
  expect(swapTimings().at(-1)).not.toHaveProperty(["admit.assess"]);
  expect((await status()).session).toMatchObject({ head: { seq: swappedSeq + 2 } });
  if (catalogSwapped.outcome !== "accepted") throw new Error(JSON.stringify(catalogSwapped));
  await expect.poll(served, { timeout: 60_000 }).toBe(catalogSwapped.acceptedRevisionId);

  // A start in a historical view after the installed libraries changed returns to latest.
  await view({ kind: "revision", selector: openingSelector }, "swap-view-before-restart");
  await service.close();
  service = undefined;
  const installedHelm = join(karstRoot, "dist/helm/index.js");
  await writeFile(
    installedHelm,
    `${await readFile(installedHelm, "utf8")}\nexport const reinstalled = 1;\n`,
  );
  notes.length = 0;
  service = await startNodeProjectService(project, { browserPort, activity }, dependencies);
  expect((await status()).viewing?.selection).toMatchObject({ mode: "latest" });
  expect(notes).toContainEqual(expect.objectContaining({ component: "history", level: "warn" }));
  const restarted = (await status()).session;
  await service.close();
  service = undefined;

  // A partition-only change keeps the derivation context; the start upgrades because the accepted
  // link differs, and recovery then accepts the re-emitted modules.
  await writeFile(
    installedHelm,
    `${await readFile(installedHelm, "utf8")}\nexport const relinked = 1;\n`,
  );
  service = await startNodeProjectService(project, { browserPort, activity }, dependencies);
  if (restarted.kind !== "accepted") throw new Error("the restart has no accepted revision");
  expect((await status()).session).toMatchObject({
    kind: "accepted",
    head: { seq: restarted.head.seq + 1 },
  });
  await service.close();
  service = undefined;

  const history = await openProjectAcceptedHistoryReadOnly(project);
  try {
    const page = await history.readHistoryPage({ limit: 16 });
    const titles = page.entries.map((entry) => entry.annotation?.title);
    expect(titles).toEqual(
      expect.arrayContaining(["Helm library updated", "Catalog library updated"]),
    );
    // The partition-only start is the latest revision, a library revision of unknown libraries.
    expect(titles[0]).toBe("Helm and catalog libraries updated");
  } finally {
    await history.close();
  }
}, 480_000);
