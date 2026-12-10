/**
 * Unsaved attachments through the real project runtime: the
 * product agent's tools create ephemeral attached programs on a running OrdersTable, two browser
 * clients of the gateway (no Chrome) receive the project-scoped selection and open its exact
 * revisions, program end detaches one for both, save makes another durable, a source edit
 * suspends both, the agent repairs the unsaved one from its offer and detaches it, and a restart
 * keeps only the saved entry. The page's detach to exact
 * native children and dispatch is `client-executor` `attachment-activation`; this file proves the
 * host side every viewer depends on.
 */
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";

import {
  INTERPRETED_HAVE_HEADER_V1,
  PROJECT_BROWSER_CLIENT_HEADER,
  ownProjectBrowserSnapshotV1,
} from "@karst/browser-shell/project-browser-protocol";
import { ownProjectBrowserBootstrapV1 } from "@karst/browser-shell/project-bootstrap-protocol";
import { PROGRAM_PATHS_V1 } from "@karst/browser-shell/program-protocol";

import { openAgent } from "./helpers/ephemeral-runtime.js";
import {
  cleanupLifecycle,
  lifecycleFixture,
  releaseHeaders,
  startRuntime,
  stop,
  waitForServed,
} from "./helpers/program-lifecycle.js";

type Json = Record<string, any>;

const agents: { close(): void }[] = [];
const viewers: { close(): Promise<void> }[] = [];
afterEach(async () => {
  for (const agent of agents.splice(0)) agent.close();
  for (const viewer of viewers.splice(0)) await viewer.close().catch(() => undefined);
  await cleanupLifecycle();
}, 120_000);

const APP =
  'import { OrdersTable } from "./OrdersTable";\nexport default function App() { return <OrdersTable rows={["Lamp", "Desk"]} />; }\n';
const ORDERS = `import { createSignal, For } from "solid-js";
export function OrdersTable(props: { rows: string[] }) {
  const [editing, setEditing] = createSignal(false);
  const edit = () => setEditing(true);
  return <div><h1>Orders</h1><ul><For each={props.rows}>{(row) => <li><button onClick={edit}>Edit</button><i>{row}</i></li>}</For></ul><p>{editing() ? "Editing" : "Viewing"}</p></div>;
}
`;
const ORDERS_NODE = "decl:OrdersTable#OrdersTable";
const EPHEMERAL_CREATE = {
  kind: "program",
  intent: "create",
  head: null,
  persistence: "ephemeral",
} as const;
const source = (label: string) =>
  `export function Row(scope: { row: string }) {\n  return <b>${label} {scope.row}</b>;\n}\n`;

/**
 * One gateway client as a page drives it: bootstrap, snapshot, the project event stream (every
 * attachment selection it carries, in order, and the snapshot's after a bare release) and
 * `open-revision` of an attached revision.
 */
async function viewer(base: string) {
  const deadline = Date.now() + 60_000;
  let clientId: string;
  for (;;) {
    try {
      const html = await (await fetch(base)).text();
      const payload = /data-project-bootstrap>([^<]+)<\/script>/u.exec(html)?.[1];
      if (payload === undefined) throw new Error("project bootstrap is absent");
      clientId = ownProjectBrowserBootstrapV1(JSON.parse(payload)).browserClientId;
      break;
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  const snapshot = async () => {
    const response = await fetch(new URL("/__karst/project/snapshot", base), {
      headers: { [PROJECT_BROWSER_CLIENT_HEADER]: clientId },
    });
    if (!response.ok) throw new Error(`snapshot failed ${response.status}`);
    return ownProjectBrowserSnapshotV1(await response.json());
  };
  await snapshot();
  const response = await fetch(new URL("/__karst/project/events", base), {
    headers: { accept: "text/event-stream", [PROJECT_BROWSER_CLIENT_HEADER]: clientId },
  });
  if (!response.ok || response.body === null) throw new Error(`events refused ${response.status}`);
  const reader = response.body.getReader();
  const selections: Json[] = [];
  const decoder = new TextDecoder();
  let buffer = "";
  void (async () => {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      buffer += decoder.decode(value, { stream: true });
      for (let end = buffer.indexOf("\n\n"); end >= 0; end = buffer.indexOf("\n\n")) {
        const data = buffer
          .slice(0, end)
          .split("\n")
          .filter((line) => line.startsWith("data: "))
          .map((line) => line.slice(6))
          .join("\n");
        buffer = buffer.slice(end + 2);
        if (data.length === 0) continue;
        const event = JSON.parse(data) as Json;
        if (event.attachments !== undefined) selections.push(event.attachments.selection);
        // A release that arrives without its selection while the page runs one: ask for it, as
        // the shell does; the host checks attached programs then (FIRST RENDER).
        else if (event.kind === "release" && selections.length > 0) {
          void snapshot().then((read) => {
            if (read.attachments !== undefined) selections.push(read.attachments.selection);
          });
        }
      }
    }
  })().catch(() => undefined);
  const client = {
    clientId,
    /** The latest selection this page received. */
    latest: () => selections.at(-1),
    async openRevision(programId: string, revisionId: string) {
      const release = (await snapshot()).release;
      const answer = await fetch(new URL(PROGRAM_PATHS_V1.openRevision, base), {
        method: "POST",
        // The viewer runs no client record of the program.
        headers: {
          origin: new URL(base).origin,
          "content-type": "application/json",
          [PROJECT_BROWSER_CLIENT_HEADER]: clientId,
          [INTERPRETED_HAVE_HEADER_V1]: "none",
          ...releaseHeaders(release),
        },
        body: JSON.stringify({ revision: 1, programId, revisionId }),
      });
      return { status: answer.status, body: (await answer.json()) as Json };
    },
    close: () => reader.cancel(),
  };
  viewers.push(client);
  return client;
}
type Viewer = Awaited<ReturnType<typeof viewer>>;

const entriesOf = (selection: Json | undefined) =>
  (selection?.composition.entries as Json[] | undefined)
    ?.map((entry) => [entry.programId, entry.revisionId])
    .sort() ?? null;

/** Both pages received `selectionId` (by its release event or an `attachment-selection` broadcast). */
async function seenByBoth(pages: readonly Viewer[], selectionId: string) {
  for (const page of pages)
    await expect.poll(() => page.latest()?.selectionId, { timeout: 30_000 }).toBe(selectionId);
}

/** The durable selection facts on disk (Program ID, revision, status), or [] before any write. */
async function durableFacts(karstDirectory: string): Promise<[string, string, string][]> {
  const directory = join(karstDirectory, "state", "programs", "selection");
  const names = await readdir(directory).catch(() => [] as string[]);
  const rows: [string, string, string][] = [];
  for (const name of names.filter((entry) => entry.endsWith(".json"))) {
    const record = JSON.parse(await readFile(join(directory, name), "utf8")) as {
      payload: { entries: Json[] };
    };
    for (const entry of record.payload.entries)
      rows.push([entry.programId, entry.revisionId, entry.status]);
  }
  return rows.sort();
}

it("runs unsaved attachments for every viewer; end detaches for both, save keeps one across restart, a source edit suspends one in memory", async () => {
  const fixture = await lifecycleFixture(
    { "src/app.tsx": APP, "src/OrdersTable.tsx": ORDERS },
    {
      agent: { protocols: ["source-edit"] },
      // These attachments target the base's compiled support tables.
      execution: { defaultExecutor: "esm", attachmentHooks: true },
    },
  );
  const karstDirectory = fixture.project.karstDirectory;
  let lane = await startRuntime(fixture);
  await waitForServed(lane, 0);
  const pages = [await viewer(lane.runtime.browserUrl), await viewer(lane.runtime.browserUrl)];
  const agent = await openAgent(fixture.project);
  agents.push(agent);
  let invocation = 0;
  const call = async (name: string, args: Json) => {
    const result = await agent.call(name, args, ++invocation);
    expect(
      result.outcome === "failed" || result.status === "refused",
      `${name}: ${JSON.stringify(result)}`,
    ).toBe(false);
    return result;
  };

  // The Edit button: the anchor whose onClick is replaceable.
  const read = await call("application_read", { node: ORDERS_NODE, attachments: true });
  const anchor = (
    read.declarations.flatMap((declaration: Json) => declaration.anchors) as Json[]
  ).find((row) =>
    row.operations.some(
      (op: Json) => op.kind === "replace-handler" && op.event === "onClick" && op.supported,
    ),
  );
  expect(anchor, JSON.stringify(read)).toBeDefined();
  expect(anchor!.bindings.map((row: Json) => row.name)).toEqual(
    expect.arrayContaining(["row", "editing", "setEditing"]),
  );

  // Three ephemeral attached programs, each created unnamed (host-minted ID) through the same create field.
  const programs: { readonly programId: string; readonly head: string }[] = [];
  for (const [index, slug] of ["ended", "kept", "edited"].entries()) {
    const created = await call("source_edit", {
      target: { kind: "program" },
      basis: EPHEMERAL_CREATE,
      files: [{ kind: "write", path: `karst-programs/${slug}/Row.tsx`, source: source(slug) }],
    });
    expect(created, JSON.stringify(created)).toMatchObject({
      status: "saved",
      persistence: "ephemeral",
      savedHead: null,
    });
    const programId = created.target.programId as string;
    const declared = await call("set_program_attachment", {
      target: { kind: "program", programId },
      attachment: {
        operations: [
          {
            operationId: slug,
            kind: "insert-after",
            priority: index,
            anchor: anchor!.address,
            entry: { modulePath: `karst-programs/${programId}/Row.tsx`, exportName: "Row" },
          },
        ],
      },
    });
    expect(declared, JSON.stringify(declared)).toMatchObject({
      status: "saved",
      persistence: "ephemeral",
      savedHead: null,
    });
    programs.push({ programId, head: declared.savedBasis.head });
  }
  const [ended, kept, edited] = programs as [
    (typeof programs)[0],
    (typeof programs)[0],
    (typeof programs)[0],
  ];
  for (const program of programs) {
    const list = await call("read_programs", { query: { kind: "list" } });
    const attached = await call("attach_program", {
      action: "attach",
      programId: program.programId,
      expectedSelectionId: list.value.attachments.selectionId,
    });
    expect(attached.value, JSON.stringify(attached)).toMatchObject({
      outcome: "admitted",
      diagnostics: [],
    });
  }
  const running = (await call("read_programs", { query: { kind: "list" } })).value.attachments
    .selectionId as string;

  // Both pages receive the one project-scoped selection with every unsaved entry and open its exact revisions.
  await seenByBoth(pages, running);
  for (const page of pages) {
    expect(entriesOf(page.latest())).toEqual(
      programs.map((program) => [program.programId, program.head]).sort(),
    );
    expect(page.latest()!.scope).toMatchObject({ scope: "project" });
    const opened = await page.openRevision(ended.programId, ended.head);
    expect(opened, JSON.stringify(opened)).toMatchObject({
      status: 200,
      body: { kind: "opened", revisionId: ended.head },
    });
  }
  expect(await durableFacts(karstDirectory)).toEqual([]);

  // Program end detaches its entry for both pages; its revision no longer opens.
  const end = await lane.runtime.programLifetimes!.end(ended.programId as never, "discarded");
  if (!end.ok || end.persistence !== "ephemeral") throw new Error(JSON.stringify(end));
  expect(await end.teardown).toEqual([]);
  const afterEnd = (await call("read_programs", { query: { kind: "list" } })).value.attachments
    .selectionId as string;
  expect(afterEnd).not.toBe(running);
  await seenByBoth(pages, afterEnd);
  for (const page of pages) {
    expect(entriesOf(page.latest())).toEqual(
      [kept, edited].map((program) => [program.programId, program.head]).sort(),
    );
    const refused = await page.openRevision(ended.programId, ended.head);
    expect(refused.status, JSON.stringify(refused)).toBe(409);
  }

  // Save makes the kept entry durable with its revision ID; the running selection does not change.
  const saved = await call("save_program", {
    programId: kept.programId,
    expectedHead: kept.head,
  });
  expect(saved.value, JSON.stringify(saved)).toMatchObject({ kind: "saved", head: kept.head });
  expect(await durableFacts(karstDirectory)).toEqual([[kept.programId, kept.head, "active"]]);
  expect(
    (await call("read_programs", { query: { kind: "list" } })).value.attachments.selectionId,
  ).toBe(afterEnd);

  // A source edit wraps the Edit button in a Show, removing the anchor: both entries suspend; only the saved one's suspension is durable.
  const edit = await call("source_edit", {
    target: { kind: "project" },
    files: [
      {
        kind: "replace",
        path: "src/OrdersTable.tsx",
        replacements: [
          {
            oldText: "import { createSignal, For } from",
            newText: "import { createSignal, For, Show } from",
          },
          {
            oldText: "<button onClick={edit}>Edit</button>",
            newText:
              '<Show when={true}><span><button class="edit" onClick={edit}>Edit</button></span></Show>',
          },
        ],
      },
    ],
  });
  expect(edit.status, JSON.stringify(edit)).toBe("saved");
  const atEdit = await waitForServed(lane, 1);
  for (const page of pages) {
    await expect
      .poll(() => page.latest()?.composition.base.acceptedRecordId, { timeout: 30_000 })
      .toBe(atEdit.acceptedRecordId);
    expect(page.latest()!.composition.entries).toEqual([]);
  }
  const suspended = await call("read_programs", {
    query: { kind: "program", programId: edited.programId },
  });
  expect(suspended.value.attachment.attached, JSON.stringify(suspended)).toMatchObject({
    revisionId: edited.head,
    state: "suspended",
    diagnostics: [expect.objectContaining({ code: "KST_ATTACHMENT_SUSPENDED_ANCHOR_LOST" })],
  });
  expect(await durableFacts(karstDirectory)).toEqual([[kept.programId, kept.head, "suspended"]]);

  // The agent repairs the unsaved one from its offer: read the new anchor, re-declare, repair, detach.
  const offer = suspended.value.attachment.attached.offer;
  expect(offer, JSON.stringify(suspended)).toMatchObject({
    remedy: "revise",
    expectedRevisionId: edited.head,
    headRevisionId: null,
  });
  expect(offer.changes.map((row: Json) => row.reason)).toContain("removed");
  const reread = await call("application_read", { node: ORDERS_NODE, attachments: true });
  const anchorAfterEdit = (
    reread.declarations.flatMap((declaration: Json) => declaration.anchors) as Json[]
  ).find((row) =>
    row.operations.some(
      (op: Json) => op.kind === "replace-handler" && op.event === "onClick" && op.supported,
    ),
  );
  expect(reread.base.rosterId).toBe(offer.base.rosterId);
  expect(anchorAfterEdit?.address, JSON.stringify(reread)).not.toBe(anchor!.address);
  const redeclared = await call("set_program_attachment", {
    target: { kind: "program", programId: edited.programId },
    attachment: {
      operations: [
        {
          operationId: "edited",
          kind: "insert-after",
          priority: 2,
          anchor: anchorAfterEdit!.address,
          entry: { modulePath: `karst-programs/${edited.programId}/Row.tsx`, exportName: "Row" },
        },
      ],
    },
  });
  expect(redeclared.attachment.base.acceptedRevisionId).toBe(offer.base.acceptedRevisionId);
  const redeclaredHead = redeclared.savedBasis.head as string;
  const offered = await call("read_programs", {
    query: { kind: "program", programId: edited.programId },
  });
  expect(offered.value.attachment, JSON.stringify(offered)).toMatchObject({
    declared: { revisionId: redeclaredHead },
    attached: { state: "suspended", isHead: false, offer: { headRevisionId: redeclaredHead } },
  });
  const repairOffer = offered.value.attachment.attached.offer;
  const repaired = await call("attach_program", {
    action: "repair",
    programId: edited.programId,
    expectedSelectionId: repairOffer.expectedSelectionId,
    expectedRevisionId: repairOffer.expectedRevisionId,
    revisionId: redeclaredHead,
  });
  expect(repaired.value, JSON.stringify(repaired)).toMatchObject({
    outcome: "admitted",
    diagnostics: [],
  });
  const repairedView = await call("read_programs", {
    query: { kind: "program", programId: edited.programId },
  });
  expect(repairedView.value.attachment.attached, JSON.stringify(repairedView)).toMatchObject({
    revisionId: redeclaredHead,
    isHead: true,
    state: "running",
    offer: null,
  });
  const detached = await call("attach_program", {
    action: "detach",
    programId: edited.programId,
    expectedSelectionId: repairedView.value.attachment.selectionId,
  });
  expect(detached.value, JSON.stringify(detached)).toMatchObject({ outcome: "admitted" });
  expect(
    (
      await call("read_programs", {
        query: { kind: "program", programId: edited.programId },
      })
    ).value.attachment,
  ).toMatchObject({ attached: null, declared: { revisionId: redeclaredHead } });

  // Restart: the saved entry is rebuilt from the facts with its revision; the unsaved one is gone.
  agent.close();
  await stop();
  lane = await startRuntime(fixture);
  await waitForServed(lane, 1);
  const after = await openAgent(fixture.project);
  agents.push(after);
  const keptView = JSON.parse(
    JSON.stringify(
      await after.call(
        "read_programs",
        { query: { kind: "program", programId: kept.programId } },
        100,
      ),
    ),
  );
  expect(keptView.value.attachment.attached, JSON.stringify(keptView)).toMatchObject({
    revisionId: kept.head,
    state: "suspended",
  });
  const editedView = await after.call(
    "read_programs",
    { query: { kind: "program", programId: edited.programId } },
    101,
  );
  expect(JSON.stringify(editedView)).toContain("KST_PROGRAM_ENDED");
  expect(await durableFacts(karstDirectory)).toEqual([[kept.programId, kept.head, "suspended"]]);
}, 300_000);
