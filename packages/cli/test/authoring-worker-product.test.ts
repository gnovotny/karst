/**
 * The checkout project service in `worker` boundary mode: the
 * product agent's tool calls reach the authoring Worker over `agent.sock` (§1), its patch is gated
 * and delivered there, and a browser renders the release that serving, on this thread, answers.
 * The same journey in `direct` mode is `project-agent-product-vertical-patch-surface.test.ts`.
 */
import {
  ownSourceTargetBasisV1,
  type SourceTargetBasisV1,
} from "@karst/authoring-surface/source-target-contract";
import { nodeDuplexChannel } from "@karst/os/node";
import { reserveLoopbackPort } from "@karst/project-service/local-process-lifecycle";
import { afterAll, expect, it } from "vitest";
import { exportControl } from "../src/project/control-client.js";
import {
  assertServedAuthority,
  attachProduct,
  browserObservation,
  cleanupProductVertical,
  closeService,
  hasServedAuthority,
  HOME_PAGE_PATH,
  PATCHED_PAGE_SOURCE,
  readHomePage,
  scaffoldPatch,
  startProjectService,
  STARTER_PAGE_SOURCE,
  updateFilePatch,
  waitForStatus,
} from "./helpers/product-vertical";

afterAll(cleanupProductVertical, 60_000);

const target = Object.freeze({ kind: "project" as const });
const conversation = Object.freeze({ client: "other" as const, key: "authoring-worker-product" });
const basisOf = (result: Record<string, unknown>): SourceTargetBasisV1 =>
  ownSourceTargetBasisV1(result.basis, target);

it(
  "patches, gates and delivers through the authoring Worker; serving answers the release",
  { timeout: 240_000 },
  async () => {
    const root = await scaffoldPatch();
    const service = await startProjectService(root, await reserveLoopbackPort(), {
      boundaryMode: "worker",
      // The Worker loads the CLI's export port by URL, as `karst dev` passes it.
      exporterModule: new URL("../src/project/release-export.ts", import.meta.url).href,
    });
    const session = await attachProduct(service.project, conversation);
    try {
      const read = await session.call(1, "source_read", {
        target,
        selections: [{ path: HOME_PAGE_PATH }],
      });
      expect(read).toMatchObject({ outcome: "read", rows: [{ text: STARTER_PAGE_SOURCE }] });
      const before = basisOf(read);
      if (before.kind !== "project") throw new Error("project read returned another owner");
      const seq = before.snapshot.head.seq + 1;
      const saved = await session.call(2, "apply_patch", {
        target,
        basis: before,
        patch: updateFilePatch(HOME_PAGE_PATH, STARTER_PAGE_SOURCE, PATCHED_PAGE_SOURCE),
      });
      expect(saved, JSON.stringify(saved)).toMatchObject({
        status: "saved",
        basis: { kind: "project", snapshot: { head: { seq } } },
        diagnostics: [],
      });
      assertServedAuthority(
        await waitForStatus(service.project, "worker delivery", (status) =>
          hasServedAuthority(status, seq),
        ),
        seq,
      );
      expect(await readHomePage(root)).toBe(PATCHED_PAGE_SOURCE);
      // A browser renders the promoted release that serving answers.
      expect(await browserObservation(service.browserUrl, "Patch vertical")).toMatchObject({
        text: "Patch vertical",
      });
      // The control socket's export reaches the release export port the Worker loaded by URL; a
      // checkout has no packed release, so that port refuses with its coded policy diagnostic.
      expect(
        await exportControl(service.project, nodeDuplexChannel, { name: "app" }),
      ).toMatchObject({
        outcome: "refused",
        diagnostics: [
          {
            code: "KST_INSTALLED_PACKAGE_MISSING",
            repair: { params: { subject: "karst/release-metadata.json" } },
          },
        ],
      });
    } finally {
      await session.close();
    }
    await closeService(service);
  },
);
