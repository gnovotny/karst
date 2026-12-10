/**
 * The runtime's readings behind an in-place replay load's authoring checks (`replay-reset.ts`
 * `check`), over a real history-sourced project: latest's delivery complete, a held source
 * confirmation, a `karst.config.json` that is no longer the one the service started with, and an
 * admission configuration of latest that is not the opening's (`docs/specs/project.md`, In-place replay load). The reset's steps are
 * `replay-in-place-reset.test.ts`'s; the check's order over fakes is `replay-load.test.ts`'s.
 */
import { readFile, rm, writeFile } from "node:fs/promises";
import { afterAll, expect, it, vi } from "vitest";
import { canonicalJson } from "../src/atomic-store.js";
import { acquireProjectMutationLease } from "../src/mutation-lease.js";
import { nodeProjectRootFileSystem } from "../src/node-adapters.js";
import { validateProjectRoot } from "../src/project-root.js";
import { readmitProjectUnderInstalledRelease } from "../src/project-upgrade.js";
import * as replayReset from "../src/replay-reset.js";
import type { ProjectRuntimeState } from "../src/runtime.js";
import {
  HOME_PAGE,
  HOME_PAGE_PATH,
  historySourcedFixture,
  startHistorySourcedRuntime,
  submitSource,
  waitForServed,
  type HistorySourcedFixture,
} from "./history-sourced-fixture.js";
import { testRuntimeAuthority } from "./project-dependencies-fixture.js";

const composed: replayReset.ReplayResetDependenciesV1[] = [];
const createReset = replayReset.createReplayReset;
const resetSpy = vi.spyOn(replayReset, "createReplayReset").mockImplementation((dependencies) => {
  composed.push(dependencies);
  return createReset(dependencies);
});

let fixture: HistorySourcedFixture | undefined;
let started: Awaited<ReturnType<typeof startHistorySourcedRuntime>> | undefined;
afterAll(async () => {
  resetSpy.mockRestore();
  await started?.service.close();
  if (fixture !== undefined) await rm(fixture.root, { recursive: true, force: true });
});

/** The readings of the runtime that started last. */
const readings = () => composed.at(-1)!;
const running = (): ProjectRuntimeState => started!.runtime;

it("reads a held confirmation, a drifted karst.config.json and latest admitted under another configuration", async () => {
  fixture = await historySourcedFixture({
    opening: true,
    confirmations: { enabled: true, removals: true },
  });
  started = await startHistorySourcedRuntime(fixture);
  await waitForServed(running(), 0);

  // The opening as served: its delivery complete, nothing held, the started configuration, latest
  // is the opening.
  expect(readings().deliveryComplete()).toBe(true);
  expect(await readings().confirmationHeld()).toBe(false);
  expect(await readings().configurationCurrent()).toBe(true);
  const fresh = await readings().admissionConfigurations();
  expect(fresh).toBeDefined();
  expect(canonicalJson(fresh!.latest)).toBe(canonicalJson(fresh!.opening));

  // A removal the person must confirm is held until the draft is discarded.
  const seeded = await submitSource(
    running(),
    HOME_PAGE_PATH,
    HOME_PAGE("Held"),
    "replay-checks-seed",
    [
      {
        path: "src/saveRecord.ts",
        text: 'export function saveRecord() { "use server"; return 1; }\n',
      },
    ],
  );
  expect(seeded.kind, JSON.stringify(seeded)).toBe("accepted");
  await waitForServed(running(), 1);
  const session = running().session;
  if (session.kind !== "ready") throw new Error("runtime has no accepted session");
  const target = { kind: "project" as const };
  const basis = { kind: "project" as const, snapshot: session.acceptedSnapshot() };
  const call = async (name: string, args: Record<string, unknown>, digit: string) => {
    const reply = await running().agentComposition.surface.call(name, args, {
      revision: 1,
      invocationId: `ati1_b3:${digit.repeat(32)}`,
      transport: "mcp",
      attachment: { revision: 1, client: "other", key: "replay-checks" },
    });
    return (reply as { structuredContent: Record<string, unknown> }).structuredContent;
  };
  const held = await call(
    "apply_patch",
    {
      target,
      basis,
      patch: "*** Begin Patch\n*** Delete File: src/saveRecord.ts\n*** End Patch\n",
    },
    "4",
  );
  expect(held).toMatchObject({ status: "confirmation-required" });
  expect(await readings().confirmationHeld()).toBe(true);
  expect(await call("discard_draft", { target, basis }, "5")).toMatchObject({
    status: "discarded",
  });
  expect(await readings().confirmationHeld()).toBe(false);
  // A save keeps latest's admission configuration the opening's.
  const saved = await readings().admissionConfigurations();
  expect(canonicalJson(saved!.latest)).toBe(canonicalJson(saved!.opening));

  // karst.config.json edited on disk: no longer the configuration the service started with.
  const configurationPath = fixture.project.configurationPath;
  const configuration = JSON.parse(await readFile(configurationPath, "utf8")) as Record<
    string,
    unknown
  >;
  await writeFile(
    configurationPath,
    JSON.stringify({
      ...configuration,
      execution: { defaultExecutor: "esm", interpreterProfile: "strict" },
    }),
  );
  expect(await readings().configurationCurrent()).toBe(false);

  // Readmitted under it and started again: the configuration is current, but latest was admitted
  // under another configuration than the opening's.
  await started.service.close();
  started = undefined;
  const project = await validateProjectRoot(fixture.root, nodeProjectRootFileSystem);
  const lease = await acquireProjectMutationLease(project);
  try {
    await readmitProjectUnderInstalledRelease(project, lease, {
      dependencies: fixture.installed,
      runtime: testRuntimeAuthority(fixture.installed),
    });
  } finally {
    await lease.close();
  }
  started = await startHistorySourcedRuntime({ ...fixture, project });
  await waitForServed(running(), 2);
  expect(await readings().configurationCurrent()).toBe(true);
  const readmitted = await readings().admissionConfigurations();
  expect(readmitted).toBeDefined();
  expect(canonicalJson(readmitted!.latest)).not.toBe(canonicalJson(readmitted!.opening));
  expect(await createReset(readings()).check()).toBe("configuration");
}, 300_000);
