/**
 * KST_RECORD_ROUTE_REMOVED on one real project runtime, whose saves compare the record and list
 * routes the basis and candidate images carry (sweep17 luna maker: a hand rewrite of the record
 * page dropped its route export, so the list's titles stopped linking, and the save said only
 * KST_ASSEMBLY_PART_REMOVED).
 */
import { rm } from "node:fs/promises";
import { afterEach, expect, it } from "vitest";
import { openAgent } from "./helpers/ephemeral-runtime.js";
import {
  historySourcedFixture,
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

const CRUD = {
  kind: "assembly.create",
  blueprint: "CRUD",
  params: {
    collection: "workshop",
    fields: [{ name: "title", type: "text", required: true }],
    titleField: "title",
  },
};
const PAGE = "src/routes/workshop/[id].tsx";

/** A started project with a CRUD of workshops, and the agent's tools on it. */
async function open() {
  fixture = await historySourcedFixture({ opening: true, protocols: ["source-edit"] });
  await installTestBuiltCatalog(fixture.root);
  started = await startHistorySourcedRuntime(fixture);
  await waitForServed(started.runtime, 0);
  const agent = await openAgent(fixture.project);
  let calls = 0;
  const send = async (name: string, args: object): Promise<Record<string, any>> =>
    agent.call(name, args, 0x7000 + ++calls);
  const made = await send("application_write", { operations: [CRUD] });
  expect(made.status, JSON.stringify(made)).toBe("saved");
  return { agent, send, id: made.entries[0].assembly.id as string };
}

const notices = (result: Record<string, any>) =>
  ((result.diagnostics ?? []) as Record<string, any>[]).filter(
    (row) => row.code === "KST_RECORD_ROUTE_REMOVED",
  );
const removed = (repair: string) => ({
  code: "KST_RECORD_ROUTE_REMOVED",
  fault: "user",
  message:
    'Saved. This write removed the record route of collection workshop: src/routes/workshop/[id].tsx served /workshop/:id with route.info.record "workshop", and no page declares it now. ' +
    'recordHref("workshop", …) now returns undefined, so the list page /workshop stops linking each title to its record. ' +
    `${repair} Check: app_observe on /workshop shows each title as a link.`,
  repair: {
    id: "keep-record-route",
    params: { collection: "workshop", route: "/workshop/:id", file: PAGE, lists: ["/workshop"] },
  },
});

it("a source edit that drops the record route of a listed collection notes the route export to put back, or the file to recreate; a rewrite that keeps it notes none", async () => {
  const { agent, send } = await open();
  try {
    const edit = (file: object) =>
      send("source_edit", { target: { kind: "project" }, files: [file] });
    const page = (text: string) =>
      `export default function WorkshopPage() {\n  return <main>${text}</main>;\n}\n`;
    const routed = `export const route = { info: { record: "workshop" } };\n${page("Workshop")}`;
    const kept = await edit({ kind: "write", path: PAGE, source: routed });
    expect(kept.status, JSON.stringify(kept)).toBe("saved");
    expect(notices(kept)).toEqual([]);
    const dropped = await edit({ kind: "write", path: PAGE, source: page("One workshop") });
    expect(dropped.status, JSON.stringify(dropped)).toBe("saved");
    expect(notices(dropped)).toEqual([
      removed(
        'If src/routes/workshop/[id].tsx still shows one workshop record, put back `export const route = { info: { record: "workshop" } };` in src/routes/workshop/[id].tsx to keep those links.',
      ),
    ]);
    // A page deleted by hand is recreated.
    expect((await edit({ kind: "write", path: PAGE, source: routed })).status).toBe("saved");
    const deleted = await edit({ kind: "delete", path: PAGE });
    expect(deleted.status, JSON.stringify(deleted)).toBe("saved");
    expect(notices(deleted)).toEqual([
      removed(
        'If /workshop/:id should still show one workshop record, recreate src/routes/workshop/[id].tsx showing it, with `export const route = { info: { record: "workshop" } };`, to keep those links.',
      ),
    ]);
  } finally {
    agent.close();
  }
}, 300_000);

for (const batch of [false, true])
  it(`an application_write ${batch ? "batch" : "entry run alone (the catalog path)"} that removes a record page no assembly part holds notes it`, async () => {
    const { agent, send, id } = await open();
    try {
      // Detached, the record page is a template instance of its own.
      const detached = await send("application_write", {
        operations: [{ kind: "assembly.detach", id, part: "record" }],
      });
      expect(detached.status, JSON.stringify(detached)).toBe("saved");
      const read = await send("application_read", {
        node: "decl:routes/workshop/[id]#WorkshopRecordPage",
        fills: true,
      });
      const remove = { kind: "instance.remove", id: read.generatedBy.instance as string };
      const saved = await send("application_write", {
        operations: batch
          ? [{ kind: "area.create", slug: "shop", name: "Shop" }, remove]
          : [remove],
      });
      expect(saved.status, JSON.stringify(saved)).toBe("saved");
      expect(notices(saved)).toEqual([
        removed(
          'If /workshop/:id should still show one workshop record, recreate src/routes/workshop/[id].tsx showing it, with `export const route = { info: { record: "workshop" } };`, to keep those links.',
        ),
      ]);
    } finally {
      agent.close();
    }
  }, 300_000);

it("an update that turns the record page off notes nothing, alone or in a batch: it removes the page and the list's links on purpose", async () => {
  const { agent, send, id } = await open();
  try {
    const off = await send("application_write", {
      operations: [{ kind: "assembly.update", id, changes: { params: { withRecordPage: false } } }],
    });
    expect(off.status, JSON.stringify(off)).toBe("saved");
    expect(
      (off.modules as { path: string; change: string }[]).find((row) => row.path === PAGE),
    ).toMatchObject({ change: "removed" });
    expect(notices(off)).toEqual([]);
    const on = await send("application_write", {
      operations: [{ kind: "assembly.update", id, changes: { params: { withRecordPage: true } } }],
    });
    expect(on.status, JSON.stringify(on)).toBe("saved");
    // In a batch beside another entry.
    const batch = await send("application_write", {
      operations: [
        { kind: "area.create", slug: "shop", name: "Shop" },
        { kind: "assembly.update", id, changes: { params: { withRecordPage: false } } },
      ],
    });
    expect(batch.status, JSON.stringify(batch)).toBe("saved");
    expect(notices(batch)).toEqual([]);
  } finally {
    agent.close();
  }
}, 300_000);
