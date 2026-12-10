/**
 * A program saved against a served interpreted application binds its `@solidjs/router`
 * import to the library the retained application publication's ecosystem module carries. One real
 * runtime; no browser.
 */
import { afterEach, expect, it } from "vitest";
import { ecosystemLibraryIdsFromBytes } from "@karst/atlas";
import { retainedProgramDependencies } from "../src/program-assembly";
import { retainedProjectPublicationFromAcceptedRevision } from "../src/publication-store";
import { projectPublishedFileBytes } from "../src/publication-reader";
import { APP, PROGRAM, SCHEMA, SERVER } from "./helpers/interpreted-application-source";
import {
  cleanupLifecycle,
  lifecycleFixture,
  startRuntime,
  waitForServed,
} from "./helpers/program-lifecycle.js";

afterEach(async () => {
  await cleanupLifecycle();
}, 120_000);

it("projects program dependency exports from the exact application publication", async () => {
  const fixture = await lifecycleFixture(
    { "src/app.tsx": APP, "src/notes.ts": SERVER, "src/schema.ts": SCHEMA },
    {
      execution: { defaultExecutor: "interpreter", interpreterProfile: "relaxed" },
      delivery: { ssr: false },
    },
    [],
    { programs: true },
  );
  const lane = await startRuntime(fixture);
  const selected = await waitForServed(lane, 0);
  const loaded = await lane.history.loadAcceptedRevision(selected);
  if (loaded.kind !== "loaded" || loaded.material.deliveryIntent === undefined)
    throw new Error(JSON.stringify(loaded));
  const publication = await retainedProjectPublicationFromAcceptedRevision({
    loaded,
    intent: loaded.material.deliveryIntent,
  });
  expect(publication.receipt.compilerInputs.sortedRequestedSpecifiers).toContain("@solidjs/router");
  expect(publication.receipt.compilerInputs.ecosystemModuleHash).not.toBeNull();
  const ecosystemModule = publication.material.files.find(
    (file) =>
      file.role === "client-module" &&
      file.digest === publication.receipt.compilerInputs.ecosystemModuleHash,
  );
  if (ecosystemModule === undefined)
    throw new Error("retained publication lacks its ecosystem module");
  const routerLibraryId = ecosystemLibraryIdsFromBytes(projectPublishedFileBytes(ecosystemModule))[
    "@solidjs/router"
  ];
  expect(routerLibraryId).toBeDefined();
  const dependencies = await retainedProgramDependencies(loaded, undefined, fixture.installed);
  expect(dependencies.dependsOn("@solidjs/router", "client", "relaxed")).toBe(true);
  const saved = await lane.programs.create({
    programId: "notes-tool",
    files: [{ path: "karst-programs/notes-tool/main.tsx", source: PROGRAM }],
  });
  expect(saved.kind, JSON.stringify(saved)).toBe("saved");
  if (saved.kind !== "saved") throw new Error(JSON.stringify(saved));
  expect(saved.selector).toEqual(selected);
  const routerBindings = saved.revision.material.sharedProfiles.client.hostBindings.filter(
    (row) => row.specifier === "@solidjs/router",
  );
  expect(routerBindings.length).toBeGreaterThan(0);
  expect(routerBindings.every((row) => row.installedLibraryId === routerLibraryId)).toBe(true);
}, 120_000);
