import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, expect, it } from "vitest";

import { nodeProjectRootFileSystem } from "../../../project-service/src/node-adapters.js";
import {
  startNodeProjectService,
  type RunningNodeProjectService,
} from "../../../project-service/src/node-project-service.js";
import { reserveLoopbackPort } from "../../../project-service/src/local-process-lifecycle.js";
import { validateProjectRoot } from "../../../project-service/src/project-root.js";
import { openProjectAcceptedHistoryReadOnly } from "../../../project-service/src/accepted-history-read-only.js";
import { acquireProjectMutationLease } from "../../../project-service/src/mutation-lease.js";
import { readStarter, starterOpeningText, startersDirectory } from "@karst/catalog/starters";
import {
  installTestDependencies,
  installTestReleasePackages,
  TEST_NODE_PROJECT_SERVICE_DEPENDENCIES,
} from "../../../project-service/test/project-dependencies-fixture.js";
import {
  resolveAcceptedHistory,
  resolveAcceptedHistoryForVersion,
  type AcceptedHistorySelector,
} from "../../src/replay/accepted-history-resolver.js";

let temporaryRoot: string | undefined;
let service: RunningNodeProjectService | undefined;

afterEach(async () => {
  await service?.close();
  service = undefined;
  if (temporaryRoot !== undefined) {
    await rm(temporaryRoot, { recursive: true, force: true });
    temporaryRoot = undefined;
  }
});

async function filesystemSnapshot(root: string): Promise<Readonly<Record<string, string>>> {
  const snapshot: Record<string, string> = {};
  const walk = async (directory: string, prefix: string): Promise<void> => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      const name = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
      if (entry.isDirectory()) {
        snapshot[`${name}/`] = "directory";
        await walk(path, name);
      } else {
        const metadata = await stat(path, { bigint: true });
        snapshot[name] = JSON.stringify({
          size: metadata.size.toString(),
          bytes: (await readFile(path)).toString("hex"),
        });
      }
    }
  };
  await walk(root, "");
  return Object.freeze(snapshot);
}

it("loads the exact final accepted material and replay artifact from production history", async () => {
  temporaryRoot = await mkdtemp(join(tmpdir(), "karst-final-replay-"));
  // History-sourced (no `nativeFilesystem` key): the service opens the empty starter under its
  // routing.
  const starter = readStarter("empty", startersDirectory());
  await mkdir(join(temporaryRoot, ".karst"));
  await writeFile(
    join(temporaryRoot, "karst.config.json"),
    JSON.stringify({
      data: { database: { kind: "pglite" } },
      agent: { protocols: ["patch"] },
      routing: starter.routing,
    }),
  );
  await writeFile(join(temporaryRoot, ".karst/opening.json"), starterOpeningText(starter));
  await installTestReleasePackages(temporaryRoot);
  const installed = await installTestDependencies(temporaryRoot);
  const project = await validateProjectRoot(temporaryRoot, nodeProjectRootFileSystem);
  service = await startNodeProjectService(
    project,
    {
      browserPort: await reserveLoopbackPort(),
    },
    {
      projectDependencies: installed,
      installedRuntimePackageRoot:
        TEST_NODE_PROJECT_SERVICE_DEPENDENCIES.installedRuntimePackageRoot,
      serverHostChildEntryPath: TEST_NODE_PROJECT_SERVICE_DEPENDENCIES.serverHostChildEntryPath,
      pgliteWorkerEntryPath: TEST_NODE_PROJECT_SERVICE_DEPENDENCIES.pgliteWorkerEntryPath,
      localProcessReadinessTimeoutMs:
        TEST_NODE_PROJECT_SERVICE_DEPENDENCIES.localProcessReadinessTimeoutMs,
    },
  );
  const status = await service.status();
  expect(status.delivery.kind).toBe("served");
  expect(status.promotion.kind).toBe("served");
  if (status.delivery.kind !== "served" || status.promotion.kind !== "served") {
    throw new Error("production fixture did not serve its opening");
  }
  const delivery = status.delivery;
  const promotion = status.promotion;
  const selector: AcceptedHistorySelector = Object.freeze({
    head: delivery.acceptedHead as AcceptedHistorySelector["head"],
    acceptedRevisionId: delivery.acceptedRevisionId,
    acceptedRecordId: delivery.acceptedRecordId,
  });
  await service.close();
  service = undefined;

  const historyRoot = join(project.karstDirectory, "state", "accepted-history");
  const before = await filesystemSnapshot(historyRoot);
  const history = await openProjectAcceptedHistoryReadOnly(project);
  await expect(acquireProjectMutationLease(project)).rejects.toMatchObject({
    code: "KST_MUTATION_LEASE_UNAVAILABLE",
    repair: { params: { reason: "held" } },
  });
  const readPort = Object.freeze({
    loadAcceptedRevisionMaterial: history.loadAcceptedRevisionMaterial,
  });
  const loaded = await history.loadAcceptedRevisionMaterial(selector);
  expect(loaded.accepted).toMatchObject({
    revision: 3,
    acceptedRevisionId: selector.acceptedRevisionId,
  });
  expect(loaded.material.source.files.map((file) => file.path)).toEqual(
    starter.files.map((file) => file.path),
  );
  expect(loaded.material.stylePublication).toBeDefined();

  const resolved = await resolveAcceptedHistory(readPort, selector);
  expect(resolved.accepted.acceptedRecordId).toBe(selector.acceptedRecordId);
  expect(resolved.complete.stylePublication).toEqual(loaded.material.stylePublication);
  const activated = await resolveAcceptedHistoryForVersion(
    readPort,
    {
      forVersion: async () => ({
        v: promotion.versionId,
        acceptedHead: selector.head,
        acceptedRevisionId: selector.acceptedRevisionId,
        acceptedRecordId: selector.acceptedRecordId,
      }),
    },
    promotion.versionId,
  );
  expect(activated.artifact.v).toBe(promotion.versionId);
  expect(activated.complete.deliveryIntent?.serverArtifactId).toBe(
    activated.complete.artifacts.find(
      ({ id }) => id === activated.complete.deliveryIntent?.serverArtifactId,
    )?.id,
  );
  await history.close();
  const successorLease = await acquireProjectMutationLease(project);
  await successorLease.close();
  expect(await filesystemSnapshot(historyRoot)).toEqual(before);
}, 60_000);
