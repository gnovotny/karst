/**
 * Writes that replace the recorded starter's placeholder `/` page, on one real project runtime
 * through the agent's `application_write`, so the revision preparer derives each save
 * incrementally from the last: the printed `assembly.update` that moves a CRUD list page from
 * `/admin` onto `/` (the 2026-11-26 cafe-menu trials), and a read-only part an update turns on at
 * `/`. Each removes the placeholder module and creates the page at its path in one batch.
 */
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { recordedStarterPlaceholders } from "../src/project-starter.js";
import type { ProjectRuntimeState } from "../src/runtime.js";
import { openAgent } from "./helpers/ephemeral-runtime.js";
import {
  historySourcedFixture,
  HOME_PAGE_PATH,
  startHistorySourcedRuntime,
  waitForServed,
  type HistorySourcedFixture,
} from "./history-sourced-fixture.js";
import { installTestBuiltCatalog } from "./project-dependencies-fixture.js";

let fixture: HistorySourcedFixture | undefined;
let started: Awaited<ReturnType<typeof startHistorySourcedRuntime>> | undefined;
afterEach(async () => {
  await started?.service.close();
  started = undefined;
  if (fixture !== undefined) await rm(fixture.root, { recursive: true, force: true });
  fixture = undefined;
});

/** The trials' menu CRUD, at `/admin`. */
const MENU = {
  kind: "assembly.create",
  blueprint: "CRUD",
  params: {
    collection: "menuItem",
    fields: [
      { name: "name", type: "text", required: true },
      {
        name: "category",
        type: "enum",
        values: ["coffee", "tea", "pastries", "lunch"],
        required: true,
      },
      { name: "price", type: "number", required: true },
      { name: "description", type: "text", required: true },
    ],
    titleField: "name",
    title: "Menu items",
    description: "Manage the cafe menu.",
    createLabel: "Add item",
    labels: { name: "Name", category: "Category", price: "Price", description: "Description" },
    width: "normal",
  },
  placements: { main: { kind: "route", routePath: "/admin" } },
};

/** A started empty-starter project with its starter recorded, and the agent's tools on it. */
async function open(nativeFilesystem?: true) {
  fixture = await historySourcedFixture({
    opening: nativeFilesystem === undefined,
    ...(nativeFilesystem === undefined ? {} : { nativeFilesystem }),
  });
  await mkdir(join(fixture.root, ".karst"), { recursive: true });
  await writeFile(
    join(fixture.root, ".karst/starter.json"),
    JSON.stringify({
      schema: "karst.starter.v1",
      starter: "empty",
      nativeFilesystem: nativeFilesystem ?? false,
    }),
  );
  await installTestBuiltCatalog(fixture.root);
  started = await startHistorySourcedRuntime(fixture);
  await waitForServed(started.runtime, 0);
  const runtime = started.runtime;
  const placeholder = recordedStarterPlaceholders(fixture.project).get(HOME_PAGE_PATH);
  expect(placeholder).toBeDefined();
  const agent = await openAgent(fixture.project);
  let calls = 0;
  const write = async (operations: readonly object[], status = "saved") => {
    const result = await agent.call("application_write", { operations }, 0x5000 + ++calls);
    expect(result.status, JSON.stringify(result)).toBe(status);
    return result;
  };
  return { runtime, agent, write, placeholder: placeholder!, source: sourceAt(runtime) };
}

/** The accepted head's text at a path, after `seq` is served. */
const sourceAt = (runtime: ProjectRuntimeState) => async (seq: number, path: string) => {
  await waitForServed(runtime, seq);
  if (runtime.session.kind !== "ready") throw new Error("No project session");
  const loaded = await runtime.session.acceptedHistory.loadAcceptedRevision(
    runtime.session.acceptedSnapshot().accepted,
  );
  if (loaded.kind !== "loaded") throw new Error(JSON.stringify(loaded));
  const file = loaded.material.source.files.find((row) => row.path === path);
  return file === undefined ? undefined : new TextDecoder().decode(file.bytes);
};

// Folder-sourced, as the trials' projects were.
it("the printed update moves a CRUD list page created at /admin onto the starter's / and saves", async () => {
  const { agent, write, placeholder, source } = await open(true);
  try {
    const made = await write([MENU]);
    const notice = (made.diagnostics as { code: string; message: string }[]).find(
      (row) => row.code === "KST_HOME_PAGE_STILL_PLACEHOLDER",
    );
    expect(notice, JSON.stringify(made)).toBeDefined();
    const lines = notice!.message.split("\n");
    const printed = JSON.parse(lines[lines.indexOf("For /admin:") + 1]!) as {
      operations: object[];
    };
    expect(printed.operations).toEqual([
      {
        kind: "assembly.update",
        id: made.entries[0].assembly.id,
        changes: { placements: { main: { kind: "route", routePath: "/" } } },
      },
    ]);
    expect(await source(1, HOME_PAGE_PATH)).toBe(placeholder);
    await write(printed.operations);
    const home = await source(2, HOME_PAGE_PATH);
    expect(home).toContain('list: "menuItem"');
    expect(home).toContain("CreateRecordForm");
    expect(await source(2, "src/routes/admin/index.tsx")).toBeUndefined();
  } finally {
    agent.close();
  }
}, 300_000);

// History-sourced, in the cafe-menu shape: the staff page first, then the read-only part at the
// placeholder /.
it("an update that turns on a read-only part at the starter's / replaces the placeholder and saves", async () => {
  const { agent, write, placeholder, source } = await open();
  try {
    const made = await write([MENU]);
    expect(await source(1, HOME_PAGE_PATH)).toBe(placeholder);
    await write([
      {
        kind: "assembly.update",
        id: made.entries[0].assembly.id,
        changes: {
          params: { withReadOnlyPage: true, groupField: "category" },
          placements: { readOnly: { kind: "route", routePath: "/" } },
        },
      },
    ]);
    const home = await source(2, HOME_PAGE_PATH);
    expect(home).toContain('collection: "menuItem"');
    expect(home).not.toContain("CreateRecordForm");
  } finally {
    agent.close();
  }
}, 300_000);

// The 2026-11-27 tool-library trial (templates-first, frames 352 and 938): a CRUD whose read-only
// page sits at /, then an update that turns that page off and leaves / with no page.
it("an update that removes the page at / carries the write that moves the list page there, and that write saves", async () => {
  const { agent, write, source } = await open();
  try {
    const made = await write([
      {
        kind: "assembly.create",
        blueprint: "CRUD",
        params: {
          collection: "tools",
          fields: [
            { name: "name", type: "text", required: true },
            { name: "description", type: "text" },
          ],
          titleField: "name",
          title: "Neighbourhood Tool Library",
          description: "Tools neighbours can borrow and share.",
          withReadOnlyPage: true,
          readOnlyTitle: "Tools for the street",
          readOnlyDescription: "Browse the tools available to borrow.",
          readOnlyPresentation: "cards",
        },
        placements: { readOnly: { kind: "route", routePath: "/" } },
      },
    ]);
    const id = made.entries[0].assembly.id as string;
    expect(await source(1, HOME_PAGE_PATH)).toContain('collection: "tools"');
    const off = await write([
      { kind: "assembly.update", id, changes: { params: { withReadOnlyPage: false } } },
    ]);
    expect(await source(2, HOME_PAGE_PATH)).toBeUndefined();
    const notice = (off.diagnostics as { code: string; message: string }[]).find(
      (row) => row.code === "KST_HOME_PAGE_REMOVED",
    );
    expect(notice, JSON.stringify(off)).toBeDefined();
    const lines = notice!.message.split("\n");
    expect(lines[0]).toBe(
      "Saved. This save removed the page at /, so / now shows no page: the app answers it with its not-found page.",
    );
    // The move of the page that shows the home page's records leads and ends /tools; writing /
    // by hand, which keeps every URL, is the exception.
    expect(lines[1]).toContain("If /tools shows what the request's home page (/) shows");
    expect(lines[1]).toContain("It moves /tools to /, so /tools stops serving");
    expect(lines[2]).toContain(`"path":"${HOME_PAGE_PATH}"`);
    expect(lines[2]).toContain("/tools then keeps its URL");
    const printed = JSON.parse(lines[lines.indexOf("For /tools:") + 1]!) as {
      operations: object[];
    };
    expect(printed.operations).toEqual([
      {
        kind: "assembly.update",
        id,
        changes: { placements: { main: { kind: "route", routePath: "/" } } },
      },
    ]);
    const moved = await write(printed.operations);
    expect(
      (moved.diagnostics as { code: string }[]).some((row) => row.code === "KST_HOME_PAGE_REMOVED"),
    ).toBe(false);
    const home = await source(3, HOME_PAGE_PATH);
    expect(home).toContain('list: "tools"');
    expect(await source(3, "src/routes/tools/index.tsx")).toBeUndefined();
  } finally {
    agent.close();
  }
}, 300_000);
