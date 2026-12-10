#!/usr/bin/env node
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  advanceInstalledRevision,
  fetchPublishedProject,
  installedPgliteWorker,
  installedProjectProofFixture,
  startInstalledProjectService,
  stopInstalledProjectService,
} from "../standalone-distribution/harness.mjs";
import { prepareSourceRuntime } from "../../packages/karst/scripts/prepare-source-runtime.mjs";

const REPOSITORY = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

const appSource = (label) =>
  [
    'import { standaloneHelper } from "./standalone-helper";',
    'import "./App.css";',
    "",
    "export default function App() {",
    `  return <main>{standaloneHelper(${JSON.stringify(label)})}</main>;`,
    "}",
    "",
  ].join("\n");

/** Throw unless the browser serves `receipt`'s version and its `src/app.tsx` unit holds `label`. */
async function assertServedApp(browserUrl, receipt, label) {
  const published = await fetchPublishedProject(browserUrl);
  // The interpreted client reads the app's code from its record's units, not the cold module.
  const revision = JSON.parse(published.revisionBytes.toString("utf8"));
  const record = await (await fetch(new URL(revision.interpreted.record.url, browserUrl))).json();
  const unitId = record.units.find((unit) => unit.path === "src/app.tsx").unitId;
  const unit = await fetch(new URL(`/m/${unitId.replaceAll(":", "-")}.json`, browserUrl));
  if (
    published.versionId !== receipt.versionId ||
    !(await unit.text()).includes(JSON.stringify(label))
  ) {
    throw new TypeError(`the browser does not serve "${label}" at version ${receipt.versionId}`);
  }
}

export async function proveSourceProjectLifecycle(proofKind = "no-database-server") {
  const fixture = installedProjectProofFixture(proofKind);
  const prepared = await prepareSourceRuntime();
  const projectPath = await mkdtemp(join(tmpdir(), "tsrc-"));
  const localBin = join(projectPath, "karst");
  await mkdir(join(projectPath, "src"));
  await Promise.all([
    writeFile(
      join(projectPath, "karst.config.json"),
      JSON.stringify({
        data: { database: { kind: "pglite" } },
        agent: { protocols: ["patch"] },
        authoring: { nativeFilesystem: true },
      }),
    ),
    writeFile(join(projectPath, "src/App.css"), '@import "tailwindcss";\n'),
    writeFile(join(projectPath, "src/app.tsx"), appSource("source opening")),
    writeFile(
      localBin,
      `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(join(REPOSITORY, "tools/karst-source.mjs"))} "$@"\n`,
      { mode: 0o755 },
    ),
    ...fixture.sources.map((file) => writeFile(join(projectPath, file.path), file.source)),
  ]);
  let running;
  try {
    const startedAt = Date.now();
    running = await startInstalledProjectService({
      project: { projectPath, localBin },
      repositoryRoot: REPOSITORY,
    });
    const opening = running.opening.receipt;
    await assertServedApp(running.browserUrl, opening, "source opening");
    const openingMs = Date.now() - startedAt;
    process.stderr.write(`source proof: opening served in ${openingMs}ms (${proofKind})\n`);
    const openingWorker =
      fixture.database === "pglite" ? await installedPgliteWorker(projectPath) : undefined;

    const successorStartedAt = Date.now();
    const successor = await advanceInstalledRevision(running, opening, "successor", [
      { path: "src/app.tsx", source: appSource("source successor") },
    ]);
    await assertServedApp(running.browserUrl, successor, "source successor");
    const successorMs = Date.now() - successorStartedAt;
    process.stderr.write(`source proof: successor served in ${successorMs}ms (${proofKind})\n`);
    let worker;
    if (openingWorker !== undefined) {
      worker = await installedPgliteWorker(projectPath);
      if (JSON.stringify(worker) !== JSON.stringify(openingWorker)) {
        throw new TypeError("the successor replaced the project's PGlite worker or data directory");
      }
    }
    const source = /source: checkout=(\S+) source=(sha256:[0-9a-f]{64})/u.exec(running.log());
    if (source?.[1] !== REPOSITORY || source[2] !== prepared.sourceDigest) {
      throw new TypeError("the service did not report this checkout's source digest");
    }
    return Object.freeze({
      schema: "karst.source-project-proof.v1",
      checkout: source[1],
      sourceDigest: source[2],
      opening,
      successor,
      database: fixture.database,
      durationsMs: { opening: openingMs, successor: successorMs },
      ...(worker === undefined ? {} : { worker }),
    });
  } catch (error) {
    throw new Error(`${error.message}\n${running?.log() ?? ""}`, { cause: error });
  } finally {
    if (running !== undefined) await stopInstalledProjectService(running);
    await rm(projectPath, { recursive: true, force: true });
  }
}

const args = process.argv.slice(2);
if (args.length !== 0 && (args.length !== 2 || args[0] !== "--installed-project-proof")) {
  throw new TypeError("usage: run.mjs [--installed-project-proof no-database-server|database]");
}
const proof = await proveSourceProjectLifecycle(args[1]);
process.stdout.write(`${JSON.stringify(proof, null, 2)}\n`);
