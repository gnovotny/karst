import { DEFAULT_ADMISSION_CONFIGURATION_V1 } from "../../authoring/src/project-revision-codecs.js";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";

import { deriveProject } from "../../authoring/src/project-derive.js";
import { buildAcceptedProjectArtifact } from "../../authoring/src/accepted-artifact.js";
import { assembleNativeSolidDataOperations } from "../../authoring/src/native-solid-data-artifact.js";
import { deriveNativeRouterTreeFromWitness } from "../../authoring/src/native-router-tree.js";
import {
  decodeAcceptedServerArtifact,
  encodeAcceptedServerArtifact,
} from "../src/accepted-artifact-codec.js";
import { releaseImageIdOfArtifact } from "../src/artifact-image.js";
import { admitSelectedArtifactForServing } from "../src/selected-artifact-admission.js";
import { ModuleExecutor } from "../src/module-executor.js";

// Accepted batch7 tracker projects. Their browser prompt/confirm callbacks must
// survive independent server-contributor verification without becoming server
// ambient authority. Keep their source bytes except two ports: each project's
// exported `defineRoutes` table became a `createRouter` table rendered by a default
// `App` (a075d5's `App` became the `Tracker` the table names), and a075d5's pending
// flag takes the KST_ACTION_PENDING_SIGNAL_UNSUPPORTED repair (createOptimistic) to admit.
test.each(["5b4416", "541431", "a075d5"])(
  "activates the exact %s tracker and executes its admitted collection query",
  async (tag) => {
    const sources = await Promise.all(
      ["App.tsx", "schema.tsx", "operations.tsx"].map(async (name) => ({
        path: `src/${name}`,
        source: await readFile(
          new URL(`./fixtures/retained-trackers/${tag}/${name}.txt`, import.meta.url),
          "utf8",
        ),
      })),
    );
    const pins = {
      programId: "program:retained-tracker",
      activationId: "activation:retained-tracker",
    };
    // Analysis on: the read-only query route is found by its envelope below.
    const project = await deriveProject(sources, {
      routing: undefined,
      artifactPins: pins,
      effectsAnalysis: true,
    });
    const nativeSolidDataOperations = assembleNativeSolidDataOperations({
      operationReferences: project.nativeServerReferences!,
      queryReferences: project.nativeRouterQueryReferences!.serverReferences,
      queryCensus: project.nativeRouterQueries!,
      routerTree: deriveNativeRouterTreeFromWitness({
        witness: project.nativeSolidDataCompileWitness!,
      }),
      routerActions: project.nativeRouterActions!,
    });
    const artifact = decodeAcceptedServerArtifact(
      encodeAcceptedServerArtifact(
        await buildAcceptedProjectArtifact({
          admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1,
          project,
          nativeSolidDataOperations,
          tenantId: "retained-tracker",
          coordinate: { kind: "module", carrierPath: "src/App.tsx" },
        }),
      ),
    );
    const selected = await admitSelectedArtifactForServing({
      artifact,
      authority: {
        releaseImageId: await releaseImageIdOfArtifact(artifact),
        artifactPins: pins,
        runtimePackageMaterialIdentity: `b3:${"a".repeat(32)}`,
      },
    });
    expect(selected.operationCatalog.size).toBe(project.serverOperations!.length);
    const root = await mkdtemp(join(tmpdir(), "karst-tracker-activation-"));
    const executor = new ModuleExecutor({
      artifactRoot: root,
      tenantId: artifact.tenantId,
      deadlineMs: 20_000,
    });
    try {
      expect(
        await executor.activateVersion(
          selected.releaseImageId,
          artifact.serverModules,
          artifact.routes,
          artifact.serverPackages,
          artifact.v,
          undefined,
          selected,
        ),
      ).toMatchObject({ kind: "created" });
      const route = artifact.routes.find(
        (row) =>
          row.envelope.effects.length > 0 &&
          row.envelope.effects.every((effect) => effect.kind === "reads"),
      );
      expect(route?.handler.kind).toBe("module");
      if (route?.handler.kind !== "module")
        throw new Error("fixture has no admitted collection query");
      const capabilityCall = vi.fn(async () => ({ rows: [] }));
      // The real Worker evaluates the published graph and issues its exact
      // generated collection packet. Database contents are outside this test.
      expect(
        await executor.invoke(selected.releaseImageId, route.handler.id, [], {
          event: { url: "http://karst.test/_server", method: "GET" },
          capabilityCall,
        }),
      ).toEqual([]);
      expect(capabilityCall).toHaveBeenCalledWith(
        ["db", "query"],
        [
          expect.objectContaining({
            collectionGeneration: artifact.serverCollectionFacts!.generation,
          }),
          { operation: 1, open: true },
        ],
        { system: false },
      );
    } finally {
      await executor.disposeAll();
      await rm(root, { recursive: true, force: true });
    }
  },
  30_000,
);
