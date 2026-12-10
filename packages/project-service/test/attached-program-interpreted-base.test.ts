/**
 * Attachments on an interpreted base through the real project runtime: on a project with the
 * default executor (its components interpreted), the product agent's discovery read answers the
 * component's anchors from NF on demand, a program declaring an insert and a handler replacement
 * there saves, attach admits it, and a page receives the selection entry (its host by site ref,
 * no table) and opens its exact revision. Live placement on the page is
 * `client-compiler` `attachment-interpreted-activation`.
 */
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
  waitForServed,
} from "./helpers/program-lifecycle.js";

type Json = Record<string, any>;

const agents: { close(): void }[] = [];
afterEach(async () => {
  for (const agent of agents.splice(0)) agent.close();
  await cleanupLifecycle();
}, 120_000);

const APP =
  'import { OrdersTable } from "./OrdersTable";\nexport default function App() { return <OrdersTable rows={["Lamp", "Desk"]} />; }\n';
const ORDERS = `import { createSignal } from "solid-js";
export function OrdersTable(props: { rows: string[] }) {
  const [editing, setEditing] = createSignal(false);
  const edit = () => setEditing(true);
  return <div><h1>Orders</h1><p><button onClick={edit}>Edit</button></p><p>{editing() ? "Editing" : "Viewing"}</p></div>;
}
`;
const PROGRAM = `export function Badge(scope: { editing: () => boolean }) {
  return <b class="badge">{scope.editing() ? "editing" : "idle"}</b>;
}
export function confirmEdit(scope: { setEditing: (value: boolean) => void }, event: MouseEvent) {
  scope.setEditing(true);
}
`;

/** One gateway client as a page drives it: bootstrap, snapshot and `open-revision`. */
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
  return {
    snapshot,
    async openRevision(programId: string, revisionId: string) {
      const release = (await snapshot()).release;
      const answer = await fetch(new URL(PROGRAM_PATHS_V1.openRevision, base), {
        method: "POST",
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
  };
}

it("discovers, declares and attaches an insert and a handler replacement on an interpreted component", async () => {
  const fixture = await lifecycleFixture(
    { "src/app.tsx": APP, "src/OrdersTable.tsx": ORDERS },
    {
      agent: { protocols: ["source-edit"] },
      // The default executor: OrdersTable runs interpreted, so its anchors have no table.
      execution: { attachmentHooks: true },
    },
  );
  const lane = await startRuntime(fixture);
  await waitForServed(lane, 0);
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

  // Discovery answers the interpreted declaration's anchors; the Edit button supports both.
  const read = await call("application_read", {
    node: "decl:OrdersTable#OrdersTable",
    attachments: true,
  });
  expect(read.declarations.map((row: Json) => row.declaration)).toEqual([
    "src/OrdersTable.tsx#OrdersTable",
  ]);
  const anchor = (read.declarations[0].anchors as Json[]).find((row) =>
    row.operations.some(
      (op: Json) => op.kind === "replace-handler" && op.event === "onClick" && op.supported,
    ),
  );
  expect(anchor, JSON.stringify(read)).toBeDefined();
  expect(anchor!.operations).toEqual(
    expect.arrayContaining([expect.objectContaining({ kind: "insert-after", supported: true })]),
  );
  expect(anchor!.bindings.map((row: Json) => row.name)).toEqual(
    expect.arrayContaining(["editing", "setEditing"]),
  );

  const created = await call("source_edit", {
    target: { kind: "program" },
    basis: { kind: "program", intent: "create", head: null, persistence: "ephemeral" },
    files: [{ kind: "write", path: "karst-programs/badge/Badge.tsx", source: PROGRAM }],
  });
  const programId = created.target.programId as string;
  const modulePath = `karst-programs/${programId}/Badge.tsx`;
  const declared = await call("set_program_attachment", {
    target: { kind: "program", programId },
    attachment: {
      operations: [
        {
          operationId: "badge",
          kind: "insert-after",
          anchor: anchor!.address,
          entry: { modulePath, exportName: "Badge" },
        },
        {
          operationId: "confirm-edit",
          kind: "replace-handler",
          event: "onClick",
          anchor: anchor!.address,
          entry: { modulePath, exportName: "confirmEdit" },
        },
      ],
    },
  });
  expect(declared, JSON.stringify(declared)).toMatchObject({ status: "saved" });
  const head = declared.savedBasis.head as string;

  const list = await call("read_programs", { query: { kind: "list" } });
  const attached = await call("attach_program", {
    action: "attach",
    programId,
    expectedSelectionId: list.value.attachments.selectionId,
  });
  expect(attached.value, JSON.stringify(attached)).toMatchObject({
    outcome: "admitted",
    diagnostics: [],
  });
  const program = await call("read_programs", { query: { kind: "program", programId } });
  expect(program.value.attachment.attached, JSON.stringify(program)).toMatchObject({
    revisionId: head,
    state: "running",
  });

  // A page receives the entry, its host named by site ref, and opens the exact revision.
  const page = await viewer(lane.runtime.browserUrl);
  await expect
    .poll(
      async () =>
        ((await page.snapshot()).attachments?.selection.composition.entries ?? []).map((entry) => [
          entry.programId,
          entry.revisionId,
        ]),
      { timeout: 30_000 },
    )
    .toEqual([[programId, head]]);
  const [entry] = (await page.snapshot()).attachments!.selection.composition.entries;
  // Discovery spells the host address `<rosterId>:<modulePath>:<siteId>`; the entry carries the ref.
  expect(entry!.host).toEqual({
    container: { kind: "module", modulePath: "src/OrdersTable.tsx" },
    siteId: (anchor!.host as string).split(":").at(-1),
  });
  const opened = await page.openRevision(programId, head);
  expect(opened, JSON.stringify(opened)).toMatchObject({
    status: 200,
    body: { kind: "opened", revisionId: head },
  });
}, 240_000);
