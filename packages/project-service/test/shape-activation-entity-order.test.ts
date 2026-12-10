/**
 * Activation serves collections whose names sort differently by code unit and by locale, such as
 * `cards` and `cardStageHistory` ('S' < 's' by code unit; "cards" first by locale). The handoff
 * compares the publication's shape refs with the database's resolved refs by position, so both
 * lists keep one order. Covers the first activation of such names, an addition beside them, and
 * the prior-shape check of the reopening launch after a restart (it resolves the predecessor's
 * refs from the database).
 */
import { rm } from "node:fs/promises";
import { afterAll, expect, it } from "vitest";
import type { ProjectRuntimeState } from "../src/runtime.js";
import {
  HOME_PAGE_PATH,
  historySourcedFixture,
  startHistorySourcedRuntime,
  submitSource,
  waitForServed,
  type HistorySourcedFixture,
} from "./history-sourced-fixture.js";

const page = (collections: readonly string[]) =>
  [
    `import { collection } from "karst/db";`,
    ...collections.map(
      (name) =>
        `export const ${name[0]!.toUpperCase()}${name.slice(1)} = collection("${name}", { label: { type: "text" } });`,
    ),
    `export default function Home() {`,
    `  return <main>${collections.length}</main>;`,
    `}`,
    ``,
  ].join("\n");

let fixture: HistorySourcedFixture | undefined;
let started: Awaited<ReturnType<typeof startHistorySourcedRuntime>> | undefined;
afterAll(async () => {
  await started?.service.close();
  if (fixture !== undefined) await rm(fixture.root, { recursive: true, force: true });
});

const seqOf = (runtime: ProjectRuntimeState) => {
  if (runtime.session.kind !== "ready") throw new Error("No project session");
  return runtime.session.acceptedSnapshot().head.seq;
};

async function served(collections: readonly string[], label: string) {
  const runtime = started!.runtime;
  const before = seqOf(runtime);
  const result = await submitSource(runtime, HOME_PAGE_PATH, page(collections), label);
  expect(seqOf(runtime), JSON.stringify(result)).toBe(before + 1);
  await waitForServed(runtime, before + 1);
}

it("serves collections whose code-unit and locale orders differ, after an addition and a restart", async () => {
  fixture = await historySourcedFixture({ opening: true, databaseKind: "sqlite" });
  started = await startHistorySourcedRuntime(fixture);
  await waitForServed(started.runtime, 0);

  await served(["cards", "cardStageHistory"], "first activation");
  await served(["cards", "cardStageHistory", "changelogEntries"], "addition");

  await started.service.close();
  started = await startHistorySourcedRuntime(fixture);
  await waitForServed(started.runtime, seqOf(started.runtime));
  await served(["cards", "cardStageHistory", "changelogEntries", "tags"], "after restart");
}, 300_000);
