/**
 * The attached-program running-table journey and its update/rollback
 * matrix in headless Chrome against one real project runtime (accepted history, gate, program
 * store, attachment coordinator, host child, gateway and the shell's attachment controller). Every
 * source change, program save, declaration, attach, repair and detach goes through the product
 * agent's MCP tools on the project's agent socket, so selections, contracts and dependencies are
 * the service's own; nothing is issued, listed or substituted by the test.
 *
 * The cases run in order against one stack and one page; each continues from the state the
 * previous one left. Lower layers own the refusal matrix (`attachment-coordinator`,
 * `attachment-activation`); this file proves the parts only a real served page shows.
 *
 * Browser and host code come from the generated runtime fixture; test global setup rebuilds it
 * when its sources changed.
 */
import { once } from "node:events";
import { createConnection, type Socket } from "node:net";
import { join } from "node:path";
import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { nodeDuplexChannel } from "@karst/os/node";
import { decodeOperationResult } from "@karst/server-operation";

import { attachAgentControl, confirmProjectControl } from "../../cli/src/project/control-client.js";
import { verifyAttachedAgentGrant } from "../../cli/src/project/agent-system-prompt.js";
import {
  decodeProjectAgentHandshakeReply,
  encodeProjectAgentHandshake,
} from "../src/control-protocol.js";
import { encodeProjectMcpSocketFrame, ProjectMcpFrameDecoder } from "../src/mcp-framing.js";
import {
  cleanupLifecycle,
  lifecycleFixture,
  startRuntime,
  type Fixture,
  type Lane,
} from "./helpers/program-lifecycle.js";

type Json = Record<string, any>;

// ---- sources ----

/** The streamed section: its server read holds the document open, so native hydration ends ~4s late. */
const APP = `import { createMemo, Loading } from "solid-js";
import { OrdersTable } from "./OrdersTable";
import "./styles.css";
function Slow() {
  const value = createMemo(async () => {
    if (typeof document === "undefined") await new Promise((done) => setTimeout(done, 4000));
    return "streamed";
  });
  return <p id="slow">{value()}</p>;
}
export default function App() {
  return <main><OrdersTable rows={["Lamp", "Desk", "Chair"]} /><Loading fallback={<i id="slow-wait">wait</i>}><Slow /></Loading></main>;
}
`;
/**
 * Each row: an unsaved draft input, native `editing` state and its Edit button inside a `Show`. The
 * row is its own component: native continuity carries a component's signals across an edit of its
 * body, while signals declared inline in a row callback restart when their declaration changes.
 */
const ORDERS = `import { createSignal, For, Show } from "solid-js";
function OrderRow(props: { row: string; compact: () => boolean }) {
  const [editing, setEditing] = createSignal(false);
  const verb = "Delete";
  return <li data-row={props.row}><input class="draft" /><em class="state">{editing() ? "editing" : "idle"}</em><Show when={!props.compact()}><span class="actions"><button class="edit" onClick={() => setEditing(!editing())}>Edit</button></span></Show></li>;
}
export function OrdersTable(props: { rows: string[] }) {
  const [compact, setCompact] = createSignal(false);
  return <section><h1>Orders</h1><button id="compact" onClick={() => setCompact(!compact())}>Compact</button>
    <ul id="orders"><For each={props.rows}>{(row) => <OrderRow row={row} compact={compact} />}</For></ul></section>;
}
`;
const PROGRAM = "row-delete";
const PROGRAM_PATH = `karst-programs/${PROGRAM}/RowDelete.tsx`;
/**
 * One environment per row: `confirming`, `answer` and `edits` are that row's attachment state. The
 * server entry tags its answer with the revision and counts calls in its own module state.
 */
const PROGRAM_SOURCE = (tag: string) => `import { createSignal } from "solid-js";
const [confirming, setConfirming] = createSignal(false);
const [answer, setAnswer] = createSignal("");
const [edits, setEdits] = createSignal(0);
const removed: string[] = [];
export async function removeRow(row: string) { "use server"; removed.push(row); return "removed " + row + " ${tag} #" + removed.length; }
export function DeleteRow(scope: { props: { row: string }; verb: string; editing: () => boolean }) {
  return <button class="delete opacity-[0.73]" onClick={async () => {
    if (!confirming()) { setConfirming(true); return; }
    setAnswer(await removeRow(scope.props.row));
  }}>{(confirming() ? "Confirm " : "") + scope.verb + " " + scope.props.row + " ${tag} edits:" + edits() + (scope.editing() ? " editing" : "") + (answer() === "" ? "" : " = " + answer())}</button>;
}
export function edit(scope: { setEditing: (value: boolean) => void }, event: MouseEvent) {
  scope.setEditing(true);
  setEdits(edits() + 1);
}
`;
const ROW_NODE = "decl:OrdersTable#OrderRow";
const PROJECT = { kind: "project" } as const;
const PROGRAM_TARGET = { kind: "program", programId: PROGRAM } as const;

// ---- the product agent's MCP tools on the project's agent socket ----

async function openAgent(selected: Fixture) {
  const project = selected.project;
  const grant = verifyAttachedAgentGrant(
    (await attachAgentControl(project, nodeDuplexChannel)).attachment,
  );
  const socket: Socket = createConnection(join(project.socketsDirectory, "agent.sock"));
  socket.setNoDelay(true);
  await once(socket, "connect");
  socket.write(encodeProjectAgentHandshake(grant.credential));
  const [reply] = (await once(socket, "data")) as [Buffer];
  if (!decodeProjectAgentHandshakeReply(reply).ok) throw new Error("agent attachment refused");
  const decoder = new ProjectMcpFrameDecoder();
  const waiters = new Map<number, (message: JSONRPCMessage) => void>();
  socket.on("data", (chunk: Buffer) => {
    for (const frame of decoder.push(chunk)) {
      const id = "id" in frame.message ? frame.message.id : undefined;
      if (typeof id === "number") {
        waiters.get(id)?.(frame.message);
        waiters.delete(id);
      }
    }
  });
  let next = 0;
  const request = (method: string, params: Json): Promise<JSONRPCMessage> => {
    const id = ++next;
    const answer = new Promise<JSONRPCMessage>((resolve) => {
      waiters.set(id, resolve);
    });
    socket.write(
      encodeProjectMcpSocketFrame({
        revision: 1,
        kind: "jsonrpc",
        message: { jsonrpc: "2.0", id, method, params } as JSONRPCMessage,
      }),
    );
    return answer;
  };
  await request("initialize", {
    protocolVersion: "2024-11-05",
    capabilities: {},
    clientInfo: { name: "gate-d", version: "0" },
  });
  socket.write(
    encodeProjectMcpSocketFrame({
      revision: 1,
      kind: "jsonrpc",
      message: { jsonrpc: "2.0", method: "notifications/initialized" } as JSONRPCMessage,
    }),
  );
  let invocation = 0;
  const call = async (name: string, args: Json, invocationId = ++invocation): Promise<Json> => {
    const message = await request("tools/call", {
      name,
      arguments: args,
      _meta: {
        "io.karst/invocation": {
          revision: 1,
          id: `ati1_b3:${invocationId.toString(16).padStart(32, "0")}`,
        },
        "io.karst/attachment": { revision: 1, client: "other", key: "gate-d" },
      },
    });
    // The whole result, bases included; the model's text omits them.
    const result =
      "result" in message
        ? (message.result as { isError?: boolean; structuredContent?: Json })
        : undefined;
    if (result?.structuredContent === undefined || result.isError === true)
      throw new Error(`${name}: ${JSON.stringify(message)}`);
    return result.structuredContent;
  };
  /** A saving source tool; confirms through the control socket when the gate asks, as the user would. */
  const save = async (name: string, args: Json): Promise<Json> => {
    const id = ++invocation;
    let result = await call(name, args, id);
    if (result.status === "confirmation-required") {
      expect(
        (await confirmProjectControl(project, nodeDuplexChannel, result.confirmation.operationId))
          .outcome,
      ).toBe("accepted");
      result = (await call("recover_write", { target: args.target }, id)).result as Json;
    }
    expect(result.status, `${name}: ${JSON.stringify(result)}`).toBe("saved");
    return result;
  };
  return { call, save, close: () => socket.destroy() };
}

type Agent = Awaited<ReturnType<typeof openAgent>>;

// ---- the shared stack ----

/** Polls `probe` until it returns a value (`expect.poll` is unavailable in hooks). */
async function until<T>(
  what: string,
  probe: () => Promise<T | undefined> | T | undefined,
  timeoutMs = 60_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let last: unknown;
  for (;;) {
    try {
      const value = await probe();
      if (value !== undefined) return value;
    } catch (error) {
      last = error;
    }
    if (Date.now() > deadline) throw new Error(`${what} did not settle`, { cause: last });
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

let fixture: Fixture;
let lane: Lane;
let agent: Agent;
let browser: Browser;
let context: BrowserContext;
/** The accepted sequence the project head is at. */
let seq = 0;

/** Resolves once delivery serves accepted sequence `at`. */
const served = (at: number) =>
  until(
    `delivery of sequence ${at}`,
    async () => {
      const delivery = (await lane.runtime.status()).delivery as Json;
      return delivery.kind === "served" && delivery.acceptedHead.seq === at ? delivery : undefined;
    },
    120_000,
  );

beforeAll(async () => {
  fixture = await lifecycleFixture(
    {
      "src/app.tsx": APP,
      "src/OrdersTable.tsx": ORDERS,
      "src/styles.css": '@import "tailwindcss";',
    },
    {
      agent: { protocols: ["source-edit"] },
      delivery: { ssr: true },
      // The native host hydrates first; its attached programs remain interpreted.
      execution: { defaultExecutor: "esm", attachmentHooks: true },
    },
  );
  lane = await startRuntime(fixture);
  await served(0);
  agent = await openAgent(fixture);
  browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--no-sandbox"] });
  context = await browser.newContext();
}, 300_000);

afterAll(async () => {
  agent?.close();
  await browser?.close();
  await cleanupLifecycle();
}, 120_000);

// ---- the product agent's view ----

/** The project's current attachment selection id, as `read_programs` reports it. */
async function hostSelection(): Promise<string> {
  const list = await agent.call("read_programs", { query: { kind: "list" } });
  return list.value.attachments.selectionId as string;
}

async function programRead(): Promise<Json> {
  return (await agent.call("read_programs", { query: { kind: "program", programId: PROGRAM } }))
    .value.attachment as Json;
}

/** The Edit button's anchor at the current base: OrderRow's one element whose onClick is replaceable. */
async function editAnchor(): Promise<string> {
  const facts = await agent.call("application_read", { node: ROW_NODE, attachments: true });
  const anchors = facts.declarations
    .flatMap((declaration: Json) => declaration.anchors)
    .filter((row: Json) =>
      row.operations.some(
        (op: Json) => op.kind === "replace-handler" && op.event === "onClick" && op.supported,
      ),
    );
  expect(anchors, JSON.stringify(facts)).toHaveLength(1);
  return anchors[0].address as string;
}

const declaration = (anchor: string, modulePath = PROGRAM_PATH) => ({
  operations: [
    {
      operationId: "delete-row",
      kind: "insert-after",
      anchor,
      entry: { modulePath, exportName: "DeleteRow" },
    },
    {
      operationId: "edit-row",
      kind: "replace-handler",
      event: "onClick",
      anchor,
      entry: { modulePath, exportName: "edit" },
    },
  ],
});

/** Exact-literal edits of `src/OrdersTable.tsx` through `source_edit`; resolves once the new head serves. */
async function editOrders(
  ...replacements: { readonly oldText: string; readonly newText: string }[]
): Promise<void> {
  await agent.save("source_edit", {
    target: PROJECT,
    files: [{ kind: "replace", path: "src/OrdersTable.tsx", replacements }],
  });
  await served(++seq);
}

// ---- the page ----

interface Watched {
  readonly page: Page;
  /** Issued client identity observed on the page's gateway requests. */
  browserClientId?: string;
  /** Every attachment status the page posted to the host, in order. */
  readonly statuses: Json[];
  /** `open-revision` answers: activation id to revision id. */
  readonly activations: Map<string, string>;
  /** Server calls in send order: their activation and answer text. */
  readonly calls: { activationId: string; answer?: string }[];
  /** While set, program calls wait at the browser; `held` releases them. */
  holdCalls: boolean;
  readonly held: (() => void)[];
  readonly errors: string[];
  /** Client diagnostics the page posted to the host. */
  readonly diagnostics: Json[];
}

let watched: Watched;

async function openPage(): Promise<Watched> {
  const page = await context.newPage();
  const state: Watched = {
    page,
    statuses: [],
    activations: new Map(),
    calls: [],
    holdCalls: false,
    held: [],
    errors: [],
    diagnostics: [],
  };
  page.on("pageerror", (error) => state.errors.push(error.message));
  page.on("request", (request) => {
    if (request.method() !== "POST") return;
    state.browserClientId = request.headers()["x-karst-project-client"] ?? state.browserClientId;
    const path = new URL(request.url()).pathname;
    if (path === "/__karst/project/attachment-status")
      state.statuses.push(request.postDataJSON() as Json);
    if (path === "/__karst/project/diagnostics")
      state.diagnostics.push(request.postDataJSON() as Json);
  });
  page.on("response", async (response) => {
    const path = new URL(response.url()).pathname;
    if (path === "/__karst/program/open-revision" && response.ok()) {
      const body = (await response.json()) as Json;
      if (body.kind === "opened") state.activations.set(body.activationId, body.revisionId);
    }
  });
  await page.route("**/__karst/program/call", async (route) => {
    const call: { activationId: string; answer?: string } = {
      activationId: (route.request().postDataJSON() as Json).activationId,
    };
    state.calls.push(call);
    if (state.holdCalls)
      await new Promise<void>((resolve) => {
        state.held.push(resolve);
      });
    const response = await route.fetch();
    const body = (await response.json()) as Json;
    if (body.kind === "returned") {
      const decoded = decodeOperationResult(body.encodedResult);
      if (decoded.ok) call.answer = decoded.value as string;
    }
    await route.fulfill({ response });
  });
  // The order in which the streamed section and the first attachment placement reach the DOM.
  await page.addInitScript(() => {
    const order: string[] = [];
    (globalThis as unknown as { __order: string[] }).__order = order;
    new MutationObserver(() => {
      if (!order.includes("slow") && document.getElementById("slow") !== null) order.push("slow");
      if (!order.includes("delete") && document.querySelector(".delete") !== null)
        order.push("delete");
    }).observe(document, { childList: true, subtree: true });
  });
  return state;
}

const row = (name: string) => watched.page.locator(`li[data-row=${name}]`);
const deleteText = (name: string) => row(name).locator(".delete").textContent();
const stateText = (name: string) => row(name).locator(".state").textContent();
/** Each row's native `editing` text, in row order. */
const states = () => watched.page.locator(".state").allTextContents();
const deletes = () => watched.page.locator(".delete").allTextContents();
const ordersHtml = () => watched.page.locator("#orders").innerHTML();
/** The page's latest posted status. */
const pageStatus = () => watched.statuses.at(-1);
/** Waits until the page reports running `selectionId` with the program running in `environments` owners. */
async function pageRuns(selectionId: string, environments: number): Promise<Json> {
  await expect
    .poll(() => pageStatus(), { timeout: 30_000 })
    .toMatchObject({
      runningSelectionId: selectionId,
      installedSelectionId: selectionId,
      programs:
        environments === 0
          ? []
          : [expect.objectContaining({ programId: PROGRAM, phase: "running", environments })],
    });
  return pageStatus()!;
}

/**
 * Waits until the page runs the host's current selection, read again each poll: after an edit the
 * host checks attached programs when the page asks.
 */
async function pageRunsCurrent(environments: number): Promise<string> {
  let id = "";
  await expect
    .poll(async () => pageStatus()?.runningSelectionId === (id = await hostSelection()), {
      timeout: 30_000,
    })
    .toBe(true);
  await pageRuns(id, environments);
  return id;
}

/** The attachment's own placement inside a row's actions span: its two empty markers and button. */
const PLACEMENT = /<!----><button class="delete opacity-\[0\.73\]">[^<]*<\/button><!---->/gu;
/** SSR observation attributes are temporary evidence removed when the browser adopts a node. */
const withoutSsrEvidence = (html: string) => html.replace(/ data-tro="[^"]*"/gu, "");

// ---- the journey ----

const ids: {
  r1?: string;
  r2?: string;
  r3?: string;
  s0?: string;
  s1?: string;
  s2?: string;
  s3?: string;
  nativeHtml?: string;
} = {};

describe("the running OrdersTable with an attached row-delete program", () => {
  it("saves, declares and attaches the program through the product agent's tools", async () => {
    const created = await agent.save("source_edit", {
      target: PROGRAM_TARGET,
      basis: { kind: "program", intent: "create", head: null },
      files: [{ kind: "write", path: PROGRAM_PATH, source: PROGRAM_SOURCE("v1") }],
    });
    expect(created.savedBasis.head).toMatch(/^mpr1_b3:/u);
    const declared = await agent.save("set_program_attachment", {
      target: PROGRAM_TARGET,
      attachment: declaration(await editAnchor()),
    });
    // The service derived the dependency contract from the entries' scope parameters.
    expect(
      Object.fromEntries(
        declared.attachment.operations.map((op: Json) => [
          op.operationId,
          op.dependencies.map((dep: Json) => dep.name).sort(),
        ]),
      ),
    ).toEqual({ "delete-row": ["editing", "props", "verb"], "edit-row": ["setEditing"] });
    ids.r1 = declared.savedBasis.head;
    ids.s0 = await hostSelection();
    const attached = await agent.call("attach_program", {
      action: "attach",
      programId: PROGRAM,
      expectedSelectionId: ids.s0,
    });
    expect(attached.value, JSON.stringify(attached)).toMatchObject({
      outcome: "admitted",
      diagnostics: [],
    });
    ids.s1 = attached.value.selectionId;
    expect(await hostSelection()).toBe(ids.s1);
    expect(await programRead()).toMatchObject({
      attached: { revisionId: ids.r1, state: "running" },
    });
  }, 120_000);

  it("activates only after the streamed document's native hydration ends; events before it reach the native handler", async () => {
    watched = await openPage();
    await watched.page.goto(lane.runtime.browserUrl, { waitUntil: "commit" });
    await row("Lamp").locator(".edit").waitFor();
    // The streamed section is still pending: native hydration has not ended.
    expect(await watched.page.locator("#slow-wait").count()).toBe(1);
    ids.nativeHtml = await ordersHtml();
    await row("Lamp").locator(".edit").click();
    // The base handler toggles `editing`; the attachment's replacement is not installed yet.
    await expect.poll(() => stateText("Lamp")).toBe("editing");
    expect(
      await watched.page.locator("#slow-wait").count(),
      "the click must land before hydration ends",
    ).toBe(1);
    expect(await deletes()).toEqual([]);
    expect(pageStatus()?.runningSelectionId ?? null).toBeNull();

    await watched.page.locator("#slow").waitFor({ timeout: 30_000 });
    await expect.poll(deletes, { timeout: 30_000 }).toHaveLength(3);
    expect(
      await watched.page.evaluate(() => (globalThis as unknown as { __order: string[] }).__order),
    ).toEqual(["slow", "delete"]);
    expect(await deletes()).toEqual([
      "Delete Lamp v1 edits:0 editing",
      "Delete Desk v1 edits:0",
      "Delete Chair v1 edits:0",
    ]);
    // A class harvested only from the attached program reaches the shared project sheet.
    expect(
      await watched.page
        .locator(".delete")
        .first()
        .evaluate((node) => getComputedStyle(node).opacity),
    ).toBe("0.73");
    // Insert-after Edit: each row's native children are exactly as hydrated, plus the placement.
    const html = await ordersHtml();
    expect(html.match(PLACEMENT)).toHaveLength(3);
    expect(withoutSsrEvidence(html.replace(PLACEMENT, ""))).toBe(
      withoutSsrEvidence(ids.nativeHtml.replace(">idle<", ">editing<")),
    );
    await pageRuns(ids.s1!, 3);
    expect(watched.errors).toEqual([]);
  }, 120_000);

  it("dispatches Edit to the attachment's replacement and keeps its state per row", async () => {
    await row("Desk").locator(".edit").click();
    await row("Desk").locator(".edit").click();
    // The replacement sets `editing` (the native handler toggled it) and counts in Desk's environment only.
    await expect.poll(() => deleteText("Desk")).toBe("Delete Desk v1 edits:2 editing");
    expect(await stateText("Desk")).toBe("editing");
    expect(await deleteText("Lamp")).toBe("Delete Lamp v1 edits:0 editing");
    expect(await deleteText("Chair")).toBe("Delete Chair v1 edits:0");
  }, 60_000);

  it("confirms per row and calls the exact selected revision's server entry", async () => {
    await row("Lamp").locator(".delete").click();
    expect(await deleteText("Lamp")).toBe("Confirm Delete Lamp v1 edits:0 editing");
    expect(await deleteText("Desk")).toBe("Delete Desk v1 edits:2 editing");
    await row("Lamp").locator(".delete").click();
    await expect
      .poll(() => deleteText("Lamp"))
      .toBe("Confirm Delete Lamp v1 edits:0 editing = removed Lamp v1 #1");
    // The call went through the activation the page opened for the selected revision.
    expect(watched.calls).toHaveLength(1);
    expect(watched.activations.get(watched.calls[0]!.activationId)).toBe(ids.r1);
    expect(watched.calls[0]!.answer).toBe("removed Lamp v1 #1");
    // Desk confirms and stays unsent: transient per-row state the next cases carry.
    await row("Desk").locator(".delete").click();
    expect(await deleteText("Desk")).toBe("Confirm Delete Desk v1 edits:2 editing");
    await row("Lamp").locator(".draft").fill("lamp draft");
  }, 60_000);

  it("places into Edit's element again when its Show branch is re-shown, with each row's state", async () => {
    await watched.page.locator("#compact").click();
    await expect.poll(deletes).toEqual([]);
    expect(await watched.page.locator(".edit").count()).toBe(0);
    await watched.page.locator("#compact").click();
    await expect
      .poll(deletes)
      .toEqual([
        "Confirm Delete Lamp v1 edits:0 editing = removed Lamp v1 #1",
        "Confirm Delete Desk v1 edits:2 editing",
        "Delete Chair v1 edits:0",
      ]);
    expect((await ordersHtml()).match(PLACEMENT)).toHaveLength(3);
    await pageRuns(ids.s1!, 3);
  }, 60_000);

  // The patch's release carries no selection: the page keeps running its own until its read of the
  // requalified selection answers, and each re-run row's successor continues its environment.
  it("lands a native edit that keeps the anchor: native drafts and attachment state stay, scope reads the new value", async () => {
    await watched.page.evaluate(() => {
      (globalThis as unknown as { __sameDocument: boolean }).__sameDocument = true;
    });
    await editOrders(
      { oldText: 'const verb = "Delete";', newText: 'const verb = "Remove";' },
      { oldText: ">Edit</button>", newText: ">Change</button>" },
    );
    // Every row's environment reads the new `verb` and keeps its confirmation, answer and
    // replacement count.
    await expect
      .poll(deletes, { timeout: 30_000 })
      .toEqual([
        "Confirm Remove Lamp v1 edits:0 editing = removed Lamp v1 #1",
        "Confirm Remove Desk v1 edits:2 editing",
        "Remove Chair v1 edits:0",
      ]);
    ids.s2 = await pageRunsCurrent(3);
    expect(ids.s2).not.toBe(ids.s1);
    expect(await watched.page.locator(".edit").allTextContents()).toEqual([
      "Change",
      "Change",
      "Change",
    ]);
    expect(await row("Lamp").locator(".draft").inputValue()).toBe("lamp draft");
    expect(await states()).toEqual(["editing", "editing", "idle"]);
    expect(
      await watched.page.evaluate(
        () => (globalThis as unknown as { __sameDocument?: boolean }).__sameDocument,
      ),
    ).toBe(true);
    expect((await ordersHtml()).match(PLACEMENT)).toHaveLength(3);
    expect(await programRead()).toMatchObject({
      attached: { revisionId: ids.r1, state: "running" },
    });
  }, 180_000);

  it("updates the program in place, carrying each row's state, while a call in flight completes on the old revision", async () => {
    watched.holdCalls = true;
    await row("Chair").locator(".delete").click();
    await row("Chair").locator(".delete").click();
    await expect.poll(() => watched.held.length).toBe(1);
    expect(watched.activations.get(watched.calls[1]!.activationId)).toBe(ids.r1);

    const updated = await agent.save("source_edit", {
      target: PROGRAM_TARGET,
      files: [
        {
          kind: "replace",
          path: PROGRAM_PATH,
          replacements: [
            { oldText: '" v1 #"', newText: '" v2 #"' },
            { oldText: '" v1 edits:"', newText: '" v2 edits:"' },
          ],
        },
      ],
    });
    ids.r2 = updated.savedBasis.head;
    const moved = await agent.call("attach_program", {
      action: "update",
      programId: PROGRAM,
      expectedSelectionId: await hostSelection(),
    });
    expect(moved.value, JSON.stringify(moved)).toMatchObject({
      outcome: "admitted",
      diagnostics: [],
    });
    ids.s3 = moved.value.selectionId;
    // A selection-only succession: same base, same rows, same environments, new revision.
    await expect
      .poll(deletes, { timeout: 30_000 })
      .toEqual([
        "Confirm Remove Lamp v2 edits:0 editing = removed Lamp v1 #1",
        "Confirm Remove Desk v2 edits:2 editing",
        "Confirm Remove Chair v2 edits:0",
      ]);
    const status = await pageRuns(ids.s3!, 3);
    expect(status.programs[0].revisionId).toBe(ids.r2);
    expect(status.draining).toEqual([{ programId: PROGRAM, calls: 1 }]);

    watched.holdCalls = false;
    for (const release of watched.held.splice(0)) release();
    // The server ran it on the revision it was issued under. Its `await` continuation belonged to
    // the replaced run, so it refuses (KST_INTERPRETER_EVALUATION_INVALID): the page reports that event, coded and naming the
    // revision it runs now, and no owner fails.
    await expect.poll(() => watched.calls[1]!.answer).toMatch(/^removed Chair v1 #\d+$/u);
    await expect
      .poll(() =>
        watched.diagnostics
          .filter((row) => row.code === "KST_ATTACHED_PROGRAM_RETIRED_CALLBACK")
          .map((row) => row.params),
      )
      .toEqual([
        { programId: PROGRAM, revisionId: ids.r2, cause: "KST_INTERPRETER_EVALUATION_INVALID" },
      ]);
    expect(await deleteText("Chair")).toBe("Confirm Remove Chair v2 edits:0");
    // New calls reach the updated revision: Desk confirmed under v1 and calls now.
    await row("Desk").locator(".delete").click();
    await expect
      .poll(() => deleteText("Desk"))
      .toMatch(/^Confirm Remove Desk v2 edits:2 editing = removed Desk v2 #\d+$/u);
    expect(watched.calls.map((call) => watched.activations.get(call.activationId))).toEqual([
      ids.r1,
      ids.r1,
      ids.r2,
    ]);
    await expect.poll(() => pageStatus()?.draining).toEqual([]);
    expect(pageStatus()!.programs[0].failures).toEqual([]);
    expect(await programRead()).toMatchObject({
      attached: { revisionId: ids.r2, state: "running", isHead: true },
    });
    expect(watched.errors).toEqual([]);
  }, 180_000);

  it("restores predecessor source, selection and attachment state together when the native reveal fails", async () => {
    const before = { deletes: await deletes(), html: await ordersHtml(), states: await states() };
    const BROKEN =
      '\n  if (typeof document !== "undefined" && props.row === "Desk") throw new Error("broken row");';
    await editOrders({
      oldText: 'const verb = "Remove";',
      newText: `const verb = "Remove";${BROKEN}`,
    });
    // Desk's successor body throws in the page: the patch transaction restores last-good.
    await expect
      .poll(
        () =>
          watched.diagnostics.some(
            (row) =>
              row.code === "KST_ACTIVATION_TRANSACTION_FAILED" && row.params.phase === "apply",
          ),
        { timeout: 30_000 },
      )
      .toBe(true);
    expect(await ordersHtml()).toBe(before.html);
    expect(await deletes()).toEqual(before.deletes);
    expect(pageStatus()).toMatchObject({
      runningSelectionId: ids.s3,
      installedSelectionId: ids.s3,
    });
    expect(await row("Lamp").locator(".draft").inputValue()).toBe("lamp draft");
    // The restored environments still dispatch: Chair's replacement counts in Chair's state.
    await row("Chair").locator(".edit").click();
    await expect.poll(() => deleteText("Chair")).toBe("Confirm Remove Chair v2 edits:1 editing");
    const kept = await deletes();

    await editOrders({ oldText: BROKEN, newText: "" });
    // The repaired source lands in place on the restored page; attachment state stays.
    await pageRunsCurrent(3);
    expect(
      await watched.page.evaluate(
        () => (globalThis as unknown as { __sameDocument?: boolean }).__sameDocument,
      ),
    ).toBe(true);
    // A row's ` editing` reads the native cell, which the check below owns.
    const withoutEditing = (texts: readonly string[]) =>
      texts.map((text) => text.replace(" editing", ""));
    expect(withoutEditing(await deletes())).toEqual(withoutEditing(kept));
    expect(await row("Lamp").locator(".draft").inputValue()).toBe("lamp draft");
    // Native continuity owns the rows' `editing` cells (Chair's replacement set it): any it did not
    // carry into the repaired source is reset with a code, never silently.
    if ((await states()).join() !== [before.states[0], before.states[1], "editing"].join()) {
      expect(
        watched.diagnostics
          .filter((row) => row.code === "KST_SIGNAL_STATE_REINITIALIZED")
          .flatMap((row) => row.params.resets as string[]),
      ).toContain("src/OrdersTable.tsx#OrderRow/s1|retained-chain-reset");
    }
  }, 180_000);

  it("suspends on a native edit that removes the anchor, restores native dispatch, and resumes after an explicit repair", async () => {
    // Wrapping the button in a `Show` pairs it with no element of the old source: the anchor is removed.
    await editOrders({
      oldText: '<button class="edit" onClick={() => setEditing(!editing())}>Change</button>',
      newText:
        '<Show when={true}><span><button class="edit" type="button" onClick={() => setEditing(!editing())}>Change</button></span></Show>',
    });
    const suspended = await programRead();
    expect(suspended.attached, JSON.stringify(suspended)).toMatchObject({
      revisionId: ids.r2,
      state: "suspended",
      diagnostics: [expect.objectContaining({ code: "KST_ATTACHMENT_SUSPENDED_ANCHOR_LOST" })],
      offer: { remedy: "revise", expectedRevisionId: ids.r2 },
    });
    expect(suspended.attached.offer.changes.map((change: Json) => change.reason)).toContain(
      "removed",
    );
    // The source landed; the page runs the suspending selection with no attachment.
    await expect.poll(deletes, { timeout: 30_000 }).toEqual([]);
    await pageRunsCurrent(0);
    const native = await states();
    await row("Lamp").locator(".edit").click();
    await expect.poll(() => stateText("Lamp")).toBe(native[0] === "editing" ? "idle" : "editing");
    await row("Lamp").locator(".edit").click();
    await expect.poll(() => stateText("Lamp")).toBe(native[0]);
    ids.nativeHtml = await ordersHtml();

    const declared = await agent.save("set_program_attachment", {
      target: PROGRAM_TARGET,
      attachment: declaration(await editAnchor()),
    });
    ids.r3 = declared.savedBasis.head;
    const offer = (await programRead()).attached.offer;
    expect(offer).toMatchObject({ headRevisionId: ids.r3 });
    const repaired = await agent.call("attach_program", {
      action: "repair",
      programId: PROGRAM,
      expectedSelectionId: offer.expectedSelectionId,
      expectedRevisionId: offer.expectedRevisionId,
      revisionId: ids.r3,
    });
    expect(repaired.value, JSON.stringify(repaired)).toMatchObject({
      outcome: "admitted",
      diagnostics: [],
    });
    // A repaired activation starts its transient state fresh; native output is untouched beside it.
    const editing = (index: number) => (native[index] === "editing" ? " editing" : "");
    await expect
      .poll(deletes, { timeout: 30_000 })
      .toEqual([
        `Remove Lamp v2 edits:0${editing(0)}`,
        `Remove Desk v2 edits:0${editing(1)}`,
        `Remove Chair v2 edits:0${editing(2)}`,
      ]);
    await pageRuns(repaired.value.selectionId, 3);
    const html = await ordersHtml();
    expect(html.match(PLACEMENT)).toHaveLength(3);
    expect(html.replace(PLACEMENT, "")).toBe(ids.nativeHtml);
    expect(await programRead()).toMatchObject({
      attached: { revisionId: ids.r3, state: "running", isHead: true },
    });
  }, 180_000);

  it("detaches to the exact native output and native dispatch", async () => {
    const detached = await agent.call("attach_program", {
      action: "detach",
      programId: PROGRAM,
      expectedSelectionId: await hostSelection(),
    });
    expect(detached.value, JSON.stringify(detached)).toMatchObject({ outcome: "admitted" });
    await expect.poll(deletes, { timeout: 30_000 }).toEqual([]);
    await pageRuns(detached.value.selectionId, 0);
    expect(await ordersHtml()).toBe(ids.nativeHtml);
    const native = await states();
    await row("Desk").locator(".edit").click();
    await expect.poll(() => stateText("Desk")).toBe(native[1] === "editing" ? "idle" : "editing");
    expect(await deletes()).toEqual([]);
    expect(await programRead()).toMatchObject({ attached: null, declared: { revisionId: ids.r3 } });
    expect(watched.errors).toEqual([]);
  }, 120_000);

  it("runs an unsaved attachment on two pages, and its program's end restores native dispatch on both", async () => {
    // The product agent creates the program ephemeral (host-minted ID), declares and attaches it.
    const created = await agent.save("source_edit", {
      target: { kind: "program" },
      basis: { kind: "program", intent: "create", head: null, persistence: "ephemeral" },
      files: [
        {
          kind: "write",
          path: "karst-programs/row-note/RowDelete.tsx",
          source: PROGRAM_SOURCE("u1"),
        },
      ],
    });
    expect(created).toMatchObject({ persistence: "ephemeral", savedHead: null });
    const programId = created.target.programId as string;
    const declared = await agent.save("set_program_attachment", {
      target: { kind: "program", programId },
      attachment: declaration(await editAnchor(), `karst-programs/${programId}/RowDelete.tsx`),
    });
    expect(declared).toMatchObject({ persistence: "ephemeral", savedHead: null });
    const attached = await agent.call("attach_program", {
      action: "attach",
      programId,
      expectedSelectionId: await hostSelection(),
    });
    expect(attached.value, JSON.stringify(attached)).toMatchObject({
      outcome: "admitted",
      diagnostics: [],
    });

    // The project-scoped selection reaches the open page and a second one.
    const second = await openPage();
    await second.page.goto(lane.runtime.browserUrl);
    const pages = [watched, second];
    const on = (page: Page) => ({
      deletes: () => page.locator(".delete").allTextContents(),
      state: (name: string) => page.locator(`li[data-row=${name}] .state`).textContent(),
      edit: (name: string) => page.locator(`li[data-row=${name}] .edit`).click(),
      html: () => page.locator("#orders").innerHTML(),
    });
    for (const { page } of pages) {
      await expect
        .poll(
          async () => (await on(page).deletes()).map((text) => text.replace(/ editing$/u, "")),
          { timeout: 60_000 },
        )
        .toEqual(["Remove Lamp u1 edits:0", "Remove Desk u1 edits:0", "Remove Chair u1 edits:0"]);
      // Edit dispatches to the attachment's replacement: it sets `editing` and counts per row.
      await on(page).edit("Chair");
      await expect
        .poll(() =>
          on(page)
            .deletes()
            .then((texts) => texts[2]),
        )
        .toBe("Remove Chair u1 edits:1 editing");
      expect(await on(page).state("Chair")).toBe("editing");
    }

    // The page releases the program through its gateway: both pages detach to native output.
    expect(watched.browserClientId).toBeTruthy();
    const released = await watched.page.evaluate(
      async ({ programId, browserClientId }) => {
        const response = await fetch("/__karst/program/release-program", {
          method: "POST",
          credentials: "same-origin",
          headers: {
            "content-type": "application/json",
            "x-karst-project-client": browserClientId,
          },
          body: JSON.stringify({ revision: 1, programId }),
        });
        return { status: response.status, body: await response.json() };
      },
      { programId, browserClientId: watched.browserClientId! },
    );
    expect(released).toEqual({
      status: 200,
      body: { revision: 1, kind: "released", programId, persistence: "ephemeral" },
    });
    for (const { page, errors } of pages) {
      await expect.poll(() => on(page).deletes(), { timeout: 30_000 }).toEqual([]);
      expect((await on(page).html()).match(PLACEMENT)).toBeNull();
      // Native dispatch: the base handler toggles `editing` (the replacement only ever set it).
      await on(page).edit("Chair");
      await expect.poll(() => on(page).state("Chair")).toBe("idle");
      await on(page).edit("Chair");
      await expect.poll(() => on(page).state("Chair")).toBe("editing");
      expect(await on(page).deletes()).toEqual([]);
      expect(errors).toEqual([]);
    }
    await second.page.close();
  }, 180_000);
});
