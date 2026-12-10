/**
 * Client-only primitive/TODO and source-edit protocol journeys on the checkout project service.
 * An empty created project runs in-process over the project-service runtime fixture; authoring
 * goes through the agent socket's MCP and Chrome observes the served document. The invalid
 * candidates are controls, not original request replays. Restart proves accepted source and
 * artifacts, not transient native signal continuity. Lost-response reconciliation pauses the raw
 * MCP socket before send, proves the receive rejects on close, then replays the exact invocation
 * without a production fault hook. The installed-release proof, including the installed
 * `karst agent` -> Pi path, is installed-product.gate.test.ts.
 */
import { readFile, writeFile } from "node:fs/promises";
import type { Socket } from "node:net";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isProjectDiagnosticError } from "@karst/authoring-surface/project-diagnostic";
import { type ProjectControlStatus, type ValidatedProjectRoot } from "@karst/project-service";
import { nodeDuplexChannel } from "@karst/os/node";
import { reserveLoopbackPort } from "@karst/project-service/local-process-lifecycle";
import type { RunningNodeProjectService } from "@karst/project-service/node-project-service";
import type { BoundProjectPublication } from "@karst/project-service/publication";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { confirmProjectControl } from "../src/project/control-client.js";
import {
  attachmentMetadata,
  attachProduct as attachProductSession,
  cleanupProductVertical,
  closeService,
  inspect,
  listMcpTools,
  receiveMcp,
  HOME_PAGE_PATH,
  scaffoldStarter,
  sendMcp,
  STARTER_PAGE_SOURCE,
  startProjectService,
  type ConversationDeclaration,
  type ProductSession,
} from "./helpers/product-vertical.js";
import {
  ownSourceTargetBasisV1,
  type SourceTargetBasisV1,
} from "@karst/authoring-surface/source-target-contract";

const REPO = fileURLToPath(new URL("../../..", import.meta.url));

/** Reconstructed control source. Not original request bytes. */
const TODO_APP = `import {
  For,
  action,
  createEffect,
  createMemo,
  createOptimistic,
  createSignal,
  createStore,
  flush,
  onSettled,
} from "solid-js";

type Todo = { id: number; title: string; done: boolean };

const pendingOptions = { equals: false, name: "pending" } as const;

function asAction(fn: () => Generator<unknown, void>) {
  return action(fn);
}

function createTodoList() {
  return createSignal<Todo[]>([]);
}

function LifecycleProbe(props: { report: (value: string) => void }) {
  let cleanupCount = 0;
  onSettled(() => {
    props.report("ready");
    return () => {
      cleanupCount += 1;
      props.report(cleanupCount === 1 ? "cleaned" : "duplicated");
    };
  });
  return <span id="lifecycle-child">mounted</span>;
}

export default function Home() {
  const [todos, setTodos] = createTodoList();
  const [title, setTitle] = createSignal("");
  const [pending, setPending] = createOptimistic("", pendingOptions);
  const [plainPending, setPlainPending] = createSignal("");
  const [stats, setStats] = createStore({ effectCount: 0 });
  const [lifecycle, setLifecycle] = createSignal("pending");
  const [mounted, setMounted] = createSignal(true);
  const count = createMemo(() => (todos() as Todo[]).length);
  const effectCount = createMemo(() => stats.effectCount);
  let input: HTMLInputElement | undefined;
  let nextId = 1;
  const pendingControl: {
    resolve: (() => void) | undefined;
    reject: ((reason?: unknown) => void) | undefined;
  } = { resolve: undefined, reject: undefined };

  async function takePending() {
    await {
      then: (resolve: () => void, reject: (reason?: unknown) => void) => {
        pendingControl.resolve = resolve;
        pendingControl.reject = reject;
      },
    };
  }

  function settleOptimistic() {
    const resolve = pendingControl.resolve;
    pendingControl.resolve = undefined;
    pendingControl.reject = undefined;
    if (resolve) resolve();
  }

  function rejectOptimistic() {
    const reject = pendingControl.reject;
    pendingControl.resolve = undefined;
    pendingControl.reject = undefined;
    if (reject) reject(new Error("denied"));
  }

  function reportLifecycle(value: string) {
    setLifecycle(value);
  }

  function bindInput(element: HTMLInputElement | undefined) {
    input = element;
  }

  createEffect<number>(
    () => count(),
    (value) => {
      setStats((draft) => {
        draft.effectCount = value;
      });
    },
  );

  function appendTodo(text: string) {
    setTodos((rows) => {
      const next: Todo[] = [];
      for (const row of rows) next.push(row);
      next.push({ id: nextId, title: text, done: false });
      nextId += 1;
      return next;
    });
    setTitle("");
  }

  function addTodo() {
    const typed = title().trim();
    const fromRef = input instanceof HTMLInputElement ? input.value.trim() : "";
    const text = typed || fromRef;
    if (!text) return;
    appendTodo(text);
  }

  function toggleTodo(id: number) {
    setTodos((rows) => rows.map((row) =>
      row.id === id ? { ...row, done: !row.done } : row
    ));
  }

  function removeTodo(id: number) {
    setTodos((rows) => rows.filter((row) => row.id !== id));
  }

  const directCommitPending = action(function* () {
    const typed = title().trim();
    const fromRef = input instanceof HTMLInputElement ? input.value.trim() : "";
    const text = typed || fromRef;
    if (!text) return;
    setPending(text);
    yield takePending();
    appendTodo(text);
  });
  const commitPending = asAction(function* () {
    yield directCommitPending();
  });

  function startOptimistic() {
    const typed = title().trim();
    const fromRef = input instanceof HTMLInputElement ? input.value.trim() : "";
    const text = typed || fromRef;
    if (!text) return;
    flush(() => setPlainPending(text));
    const result = commitPending();
    result.catch(() => {});
  }

  return (
    <main>
      <input
        id="title"
        ref={bindInput}
        value={title()}
        onInput={(event) => setTitle((event.currentTarget as HTMLInputElement).value)}
      />
      <button id="add" onClick={addTodo}>Add</button>
      <button id="optimistic-add" onClick={startOptimistic}>Optimistic add</button>
      <button id="settle-optimistic" onClick={() => settleOptimistic()}>Settle</button>
      <button id="reject-optimistic" onClick={() => rejectOptimistic()}>Reject</button>
      <button id="dispose-lifecycle" onClick={() => setMounted(false)}>Dispose</button>
      <ul id="list">
        <For each={todos() as Todo[]} fallback={<li id="empty">No todos</li>}>
          {(todo) =>
            <li data-id={String(todo.id)} data-done={todo.done ? "true" : "false"}>
              <input class="toggle" type="checkbox" checked={todo.done} onChange={() => toggleTodo(todo.id)} />
              <span class="title">{todo.title}</span>
              <button class="remove" onClick={() => removeTodo(todo.id)}>Remove</button>
            </li>
          }
        </For>
      </ul>
      <span id="count">{count()}</span>
      <span id="effect-count">{effectCount()}</span>
      <span id="pending">{pending()}</span>
      <span id="plain-pending">{plainPending()}</span>
      <span id="lifecycle">{lifecycle()}</span>
      {mounted() ? <LifecycleProbe report={reportLifecycle} /> : <span id="lifecycle-absent">gone</span>}
    </main>
  );
}
`;

/**
 * Primitive forms the main journey does not reach: a named context whose provider children are a lazy getter, `refresh` of a sync memo,
 * `isPending`/`latest` on a never-resolved async memo, an error boundary over a synchronous throw
 * and its reset, a `snapshot` readback, and a plain store write made in `flush` before an action
 * surviving that action's settlement.
 */
const PRIMITIVE_GAPS_APP = `import {
  action,
  createComponent,
  createContext,
  createErrorBoundary,
  createMemo,
  createOptimisticStore,
  createSignal,
  createStore,
  flush,
  isPending,
  latest,
  refresh,
  snapshot,
  until,
  useContext,
} from "solid-js";

const PaletteContext = createContext("light", { name: "theme" });

function ProbeProvider(props: { value: string; children?: Children }) {
  const providerProps = Object.defineProperty(
    { value: props.value, children: null },
    "children",
    { get: () => props.children },
  );
  return createComponent(PaletteContext, providerProps);
}

function ThemeReader() {
  const provided = useContext(PaletteContext);
  return <span id="provided">{provided}</span>;
}

function boomError(): never {
  throw new Error("boom");
}

function asAction(fn: () => Generator<unknown, void>) {
  return action(fn);
}

export default function Home() {
  const defaultTheme = useContext(PaletteContext);
  const [n, setN] = createSignal(0);
  const doubled = createMemo(() => n() * 2);
  const [refreshed, setRefreshed] = createSignal("pending");
  const [pendingLabel, setPendingLabel] = createSignal("unknown");
  const [latestLabel, setLatestLabel] = createSignal("unset");
  const [flightState] = createSignal<"pending" | "ready">("pending");
  const flight = until(() => flightState() !== "pending").then(() => "ready");
  const asyncMemo = createMemo(() => flight);
  const [boom, setBoom] = createSignal(false);
  let resetBoundary: (() => void) | undefined;
  const safe = createErrorBoundary(
    () => {
      if (boom()) boomError();
      return "ok";
    },
    (_error, reset) => {
      resetBoundary = reset;
      return "error";
    },
  );
  const safeText = createMemo(() => String(safe()));
  const [store, setStore] = createStore({ name: "Ada" });
  const [committed, setCommitted] = createStore({ name: "Ada" });
  const [optimistic, setOptimistic] = createOptimisticStore(
    (draft) => {
      draft.name = committed.name;
    },
    { name: "Ada" },
  );
  const [plainName, setPlainName] = createStore({ name: "Ada" });
  const [copy, setCopy] = createSignal("");
  const renameControl: {
    resolve: (() => void) | undefined;
    reject: ((reason?: unknown) => void) | undefined;
  } = { resolve: undefined, reject: undefined };
  const name = createMemo(() => store.name);
  const authoritativeName = createMemo(() => committed.name);
  const optimisticName = createMemo(() => optimistic.name);
  const plainNameText = createMemo(() => plainName.name);

  async function observeRefresh() {
    const value = await refresh(doubled);
    setRefreshed(String(value));
  }

  function recover() {
    setBoom(false);
    resetBoundary?.();
  }

  async function takeRename() {
    await {
      then: (resolve: () => void, reject: (reason?: unknown) => void) => {
        renameControl.resolve = resolve;
        renameControl.reject = reject;
      },
    };
  }

  function settleRename() {
    const resolveRename = renameControl.resolve;
    renameControl.resolve = undefined;
    renameControl.reject = undefined;
    if (resolveRename) resolveRename();
  }

  function rejectRename() {
    const reject = renameControl.reject;
    renameControl.resolve = undefined;
    renameControl.reject = undefined;
    if (reject) reject(new Error("denied"));
  }

  const rename = asAction(function* () {
    setOptimistic((draft) => {
      draft.name = "Grace";
    });
    yield takeRename();
    setCommitted((draft) => {
      draft.name = "Jean";
    });
  });

  function startRename() {
    flush(() => {
      setPlainName((draft) => {
        draft.name = "Grace";
      });
    });
    const result = rename();
    result.catch(() => {});
  }

  return (
    <main>
      <span id="default">{defaultTheme}</span>
      <ProbeProvider value="dark">
        <ThemeReader />
      </ProbeProvider>
      <span id="n">{n()}</span>
      <span id="doubled">{doubled()}</span>
      <span id="refreshed">{refreshed()}</span>
      <span id="pending">{pendingLabel()}</span>
      <span id="latest">{latestLabel()}</span>
      <span id="safe">{safeText()}</span>
      <span id="name">{name()}</span>
      <span id="authoritative">{authoritativeName()}</span>
      <span id="optimistic">{optimisticName()}</span>
      <span id="plain-name">{plainNameText()}</span>
      <span id="copy">{copy()}</span>
      <button id="inc" onClick={() => setN((value) => value + 1)}>Inc</button>
      <button id="refresh" onClick={() => {
        void observeRefresh();
      }}>Refresh</button>
      <button id="check-pending" onClick={() => {
        setPendingLabel(isPending(() => asyncMemo()) ? "yes" : "no");
        try {
          setLatestLabel(String(latest(() => asyncMemo())));
        } catch {
          setLatestLabel("blocked");
        }
      }}>Check pending</button>
      <button id="boom" onClick={() => setBoom(true)}>Boom</button>
      <button id="recover" onClick={recover}>Recover</button>
      <button id="path" onClick={() => setStore((s) => { s.name = "Grace"; })}>Path</button>
      <button id="snapshot" onClick={() => setCopy(snapshot(store).name)}>Snapshot</button>
      <button id="optimistic-write" onClick={startRename}>Optimistic</button>
      <button id="settle" onClick={() => settleRename()}>Settle</button>
      <button id="reject" onClick={() => rejectRename()}>Reject</button>
    </main>
  );
}
`;

const RETAINED_CLOSURE_CLIENT_APP = `import { createSignal, onCleanup } from "solid-js";

const moduleResource = { label: "module" };

function subscribe(report: (entry: string) => void): () => void {
  report("subscribed");
  return () => report("cleaned");
}

function makeHandler(context: {
  readonly report: (entry: string) => void;
  readonly readInput: () => string;
}): () => void {
  return () => context.report("factory:" + moduleResource.label + ":" + context.readInput());
}

function ClosureProbe(props: { readonly report: (entry: string) => void }) {
  let input: HTMLInputElement | undefined;
  const localResource = { label: "local" };
  const unsubscribe = subscribe(props.report);
  onCleanup(unsubscribe);
  function named() {
    props.report("named:" + localResource.label + ":" + (input?.value ?? "missing"));
  }
  const factory = makeHandler({
    report: props.report,
    readInput: () => input?.value ?? "missing",
  });
  if (true) {
    const nested = "nested";
    return <section id="probe">
      <input id="closure-input" ref={(element) => { input = element; }} />
      <button id="inline-closure" onClick={() => props.report("inline:" + nested)}>Inline</button>
      <button id="named-closure" onClick={named}>Named</button>
      <button id="factory-closure" onClick={factory}>Factory</button>
    </section>;
  }
  return <span />;
}

export default function Home() {
  const [trace, setTrace] = createSignal("");
  const [mounted, setMounted] = createSignal(true);
  function record(entry: string) {
    setTrace((current) => current + entry + "|");
  }
  return <main>
    {mounted() ? <ClosureProbe report={record} /> : <span id="probe-absent">gone</span>}
    <button id="toggle-probe" onClick={() => setMounted((value) => !value)}>Toggle</button>
    <span id="closure-trace">{trace()}</span>
  </main>;
}
`;

const RETAINED_CLOSURE_OPERATIONS = `"use server";
"use esm";

export async function saveValue(value: string): Promise<string> {
  return "saved-" + value;
}
`;

const RETAINED_CLOSURE_MANAGED_APP = `import {
  action,
  useAction,
  useSubmissions,
} from "@solidjs/router";
import { createSignal } from "solid-js";
import { saveValue } from "../operations";

export const save = action(saveValue, "retained-closure-save");

function makeSubmit(context: {
  readonly run: (value: string) => Promise<string>;
  readonly report: (value: string) => void;
}): () => Promise<void> {
  return async () => context.report(await context.run("factory"));
}

export default function Home() {
  const submissions = useSubmissions(save);
  const run = useAction(save);
  const [message, setMessage] = createSignal("idle");
  const factory = makeSubmit({ run, report: setMessage });
  async function submitRetry() {
    setMessage(await run("retry-me"));
  }
  function clearLatest() {
    submissions.at(-1)?.clear();
  }
  if (true) {
    const retryLabel = "retry";
    return <main>
      <button id="factory-submit" onClick={factory}>Factory submit</button>
      <button id="retry-candidate" onClick={submitRetry}>Submit retry candidate</button>
      <button id="retry-submit" onClick={async () => {
        await submissions.at(-1)?.retry();
        setMessage(retryLabel + ":done");
      }}>Retry</button>
      <button id="clear-submit" onClick={clearLatest}>Clear</button>
      <span id="submission-count">{submissions.length}</span>
      <span id="submission-latest">{
        submissions.at(-1)?.result ?? (submissions.length === 0 ? "none" : "error")
      }</span>
      <span id="submission-message">{message()}</span>
    </main>;
  }
  return <span />;
}
`;

const MARKER_SOURCE = `export function Marker() {
  return <span id="marker" />;
}
`;

const SOURCE_EDIT_TODO_APP = TODO_APP.replace(
  '} from "solid-js";\n',
  '} from "solid-js";\nimport { Marker } from "../Marker";\n',
).replace("    <main>\n", "    <main>\n      <Marker />\n");

/**
 * Source-edit-only target tools include observations, drafts, recovery and history
 * controls in canonical public-name order. The service runs no dependency transactions, so it
 * advertises no `dependency_*` tools.
 */
const SOURCE_EDIT_TOOLS = Object.freeze([
  "accept_draft",
  "application_read",
  "application_write",
  "assembly_list",
  "assembly_read",
  "cleanup_database",
  "data_aggregate",
  "data_count",
  "data_create",
  "data_distinct",
  "data_find",
  "data_remove",
  "data_schema",
  "data_update",
  "discard_draft",
  "explain_diagnostic",
  "get_guidance",
  "read_history",
  "read_programs",
  "recover_write",
  "reprint",
  "restore_program",
  "restore_revision",
  "save_program",
  "set_program_profile",
  "source_edit",
  "source_list",
  "source_read",
  "source_search",
  "template_instance_list",
  "template_instance_read",
  "template_read",
  "template_search",
  "update_history",
  "view_revision",
] as const);

const PRIVATE_INVOCATION = /ati1_|io\.karst\/invocation/u;

const REQUIRED_FORMS = Object.freeze([
  "type Todo",
  "createSignal<Todo[]>([])",
  "todos() as Todo[]",
  "event.currentTarget as HTMLInputElement",
  "rows.filter((row) => row.id !== id)",
  "rows.map((row) =>",
  "setTodos((rows) =>",
  "next.push(",
  "let input: HTMLInputElement | undefined",
  "function bindInput",
  "input instanceof HTMLInputElement",
  'id="empty"',
  "No todos",
  "fallback=",
  "createTodoList",
  "pendingOptions",
  'createOptimistic("", pendingOptions)',
  "equals: false",
  "as const",
  "createOptimistic",
  "createStore",
  "createMemo",
  "createEffect<number>",
  "onSettled",
  "asAction",
  "takePending",
  "LifecycleProbe",
  "action(function*",
  "draft.effectCount",
] as const);

const openSessions: ProductSession[] = [];

interface PublishedProject {
  readonly versionId: string;
  readonly publicationRef: string;
  readonly revisionDigest: string;
  readonly stylesheetDigest: string;
  readonly revisionBytes: Buffer;
  readonly moduleBytes: Buffer;
  readonly stylesheetBytes: Buffer;
}

interface ClientRevisionArchive {
  readonly revision: 9;
  readonly versionId: string;
  readonly cold: {
    readonly url: string;
    readonly hash: string;
  };
}

/** A served publication and the accepted head whose history entry stores it. */
interface ServedPublication {
  readonly head: AcceptedHead;
  readonly published: PublishedProject;
}

/** The served- and stored-publication readers the standalone-distribution harness owns. */
interface PublicationReader {
  fetchPublishedProject(browserUrl: string): Promise<PublishedProject>;
  /** Takes the project lease: only while the service is stopped. */
  readInstalledPublications(
    projectPath: string,
    accepted: readonly { readonly head: AcceptedHead; readonly publicationRef: string }[],
  ): Promise<readonly BoundProjectPublication[]>;
}

let publicationReader: Promise<PublicationReader> | undefined;

function publications(): Promise<PublicationReader> {
  publicationReader ??= import(
    pathToFileURL(join(REPO, "tools/standalone-distribution/harness.mjs")).href
  ) as Promise<PublicationReader>;
  return publicationReader;
}

interface TodoRow {
  readonly id: string | null;
  readonly title: string;
  readonly done: boolean;
}

interface TodoState {
  readonly empty: string | null;
  readonly count: string;
  readonly title: string;
  readonly rows: readonly TodoRow[];
  readonly effectCount: string;
  readonly pending: string;
  readonly plainPending: string;
  readonly lifecycle: string;
}

interface SourceEditRequest {
  readonly mode?: "ordered" | "original";
  readonly files: readonly Record<string, unknown>[];
}

interface AcceptedHead {
  readonly seq: number;
  readonly sessionId: string;
  readonly walEpoch: string;
  readonly projectId: string;
}

/** One attached agent socket and the conversation it declares on every call. */
interface Agent {
  readonly session: ProductSession;
  readonly conversation: ConversationDeclaration;
  basis: SourceTargetBasisV1;
}

interface ProductProof {
  projectPath: string;
  found: ValidatedProjectRoot;
  service: RunningNodeProjectService;
  agent: Agent;
  seq: number;
  source: string;
  invocationId: number;
  repairedSource: string;
  published: PublishedProject;
  /** Every publication served so far; checked against accepted history while the service is stopped. */
  served: ServedPublication[];
  acceptedHead: AcceptedHead;
}

let proof: ProductProof | undefined;

afterAll(async () => {
  const browser = sharedBrowser;
  sharedBrowser = undefined;
  await browser?.then(
    (opened) => opened.close(),
    () => undefined,
  );
  await Promise.all(openSessions.splice(0).map((session) => session.close()));
  await cleanupProductVertical();
  proof = undefined;
}, 120_000);

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function startService(projectPath: string): Promise<RunningNodeProjectService> {
  return startProjectService(projectPath, await reserveLoopbackPort());
}

/**
 * Source Edit on the created default. The native primitive fixture selects ESM independently of the
 * authoring protocol.
 */
async function selectSourceEditProtocol(projectPath: string): Promise<void> {
  const path = join(projectPath, "karst.config.json");
  const parsed = JSON.parse(await readFile(path, "utf8")) as {
    agent: { protocols: string[] };
    execution?: { defaultExecutor: "esm" };
  };
  expect(parsed.agent.protocols).toEqual(["bash", "patch", "source-edit"]);
  parsed.agent.protocols = ["source-edit"];
  parsed.execution = { defaultExecutor: "esm" };
  await writeFile(path, `${JSON.stringify(parsed, null, 2)}\n`);
  expect(JSON.parse(await readFile(path, "utf8"))).toMatchObject({
    agent: { protocols: ["source-edit"] },
  });
}

/** Select Patch/Source Edit. */
async function selectPatchSourceEditProtocols(projectPath: string): Promise<void> {
  const path = join(projectPath, "karst.config.json");
  const parsed = JSON.parse(await readFile(path, "utf8")) as {
    agent: Record<string, unknown>;
    execution?: { defaultExecutor: "esm" };
  };
  parsed.agent = { ...parsed.agent, protocols: ["patch", "source-edit"] };
  // This journey proves native Solid generators and retained compiled closures.
  parsed.execution = { defaultExecutor: "esm" };
  await writeFile(path, `${JSON.stringify(parsed, null, 2)}\n`);
  expect(JSON.parse(await readFile(path, "utf8"))).toMatchObject({
    agent: { protocols: ["patch", "source-edit"] },
  });
}

function updateFilePatch(path: string, before: string, after: string): string {
  const beforeLines = before.endsWith("\n") ? before.slice(0, -1).split("\n") : before.split("\n");
  const afterLines = after.endsWith("\n") ? after.slice(0, -1).split("\n") : after.split("\n");
  return [
    "*** Begin Patch",
    `*** Update File: ${path}`,
    "@@",
    ...beforeLines.map((line) => `-${line}`),
    ...afterLines.map((line) => `+${line}`),
    "*** End Patch",
  ].join("\n");
}

function updateAndAddFilePatch(input: {
  readonly path: string;
  readonly before: string;
  readonly after: string;
  readonly addedPath: string;
  readonly addedSource: string;
}): string {
  const beforeLines = input.before.endsWith("\n")
    ? input.before.slice(0, -1).split("\n")
    : input.before.split("\n");
  const afterLines = input.after.endsWith("\n")
    ? input.after.slice(0, -1).split("\n")
    : input.after.split("\n");
  const addedLines = input.addedSource.endsWith("\n")
    ? input.addedSource.slice(0, -1).split("\n")
    : input.addedSource.split("\n");
  return [
    "*** Begin Patch",
    `*** Update File: ${input.path}`,
    "@@",
    ...beforeLines.map((line) => `-${line}`),
    ...afterLines.map((line) => `+${line}`),
    `*** Add File: ${input.addedPath}`,
    ...addedLines.map((line) => `+${line}`),
    "*** End Patch",
  ].join("\n");
}

function withInvalidPrimitiveOption(source: string): string {
  if (!source.includes("equals: false")) {
    throw new Error("accepted App.tsx has no primitive options object to invalidate");
  }
  if (!source.includes("as const")) {
    throw new Error("accepted App.tsx does not preserve the equals: false literal");
  }
  return source.replace("equals: false", "equals: 1");
}

function withRepairedPrimitiveOption(source: string): string {
  if (!source.includes("equals: 1")) {
    throw new Error("invalid App.tsx has no equals candidate to repair");
  }
  const restored = source.replace("equals: 1", "equals: false");
  if (!restored.includes("No todos"))
    throw new Error("accepted App.tsx has no fallback text to repair");
  return restored.replace("No todos", "Nothing left");
}

function withInvalidControl(source: string): string {
  const match = /^(?:import[\s\S]*?;\n)+/u.exec(source);
  if (match === null) throw new Error("accepted App.tsx has no import block");
  return `${match[0]}\nconst invalid: string = 1;\n${source.slice(match[0].length)}`;
}

function withRepairedFallback(source: string): string {
  if (!source.includes("No todos"))
    throw new Error("accepted App.tsx has no fallback text to repair");
  return source.replace("No todos", "Nothing left");
}

function assertRequiredForms(source: string): void {
  for (const form of REQUIRED_FORMS) {
    expect(source, `missing ${form}`).toContain(form);
  }
}

function assertCallForms(): void {
  assertRequiredForms(TODO_APP);
  expect(TODO_APP).toContain('} from "solid-js";');
  expect(TODO_APP).toContain("return createSignal<Todo[]>([])");
}

function assertNoCellApi(source: string): void {
  expect(source).not.toContain("_$signalFor");
  expect(source).not.toContain("createCell");
}

function assertPublicEvidence(value: unknown): void {
  expect(JSON.stringify(value)).not.toMatch(PRIVATE_INVOCATION);
}

/** Standard source tools isolate drafts by their trusted durable conversation key. */
const SOURCE_EDIT_CONVERSATION: ConversationDeclaration = {
  client: "other",
  key: "checkout-replace-authoring",
};
const LOST_RESPONSE_CONVERSATION: ConversationDeclaration = {
  client: "other",
  key: "checkout-replace-conversation",
};

function sendToolCall(
  socket: Socket,
  id: number,
  name: string,
  args: Record<string, unknown> | SourceEditRequest,
  invocationId: number,
  conversation: ConversationDeclaration | undefined,
): void {
  sendMcp(socket, {
    jsonrpc: "2.0",
    id,
    method: "tools/call",
    params: {
      name,
      arguments: args as Record<string, unknown>,
      _meta: {
        "io.karst/invocation": {
          revision: 1,
          id: `ati1_b3:${invocationId.toString(16).padStart(32, "0")}`,
        },
        ...attachmentMetadata(conversation),
      },
    },
  });
}

async function attachAgent(
  found: ValidatedProjectRoot,
  conversation: ConversationDeclaration = { client: "other", key: "checkout-todo-authoring" },
): Promise<Agent> {
  const session = await attachProductSession(found, conversation);
  openSessions.push(session);
  return { session, conversation, basis: { kind: "project", snapshot: session.snapshot } };
}

async function closeAgent(agent: Agent): Promise<void> {
  await agent.session.close();
  const index = openSessions.indexOf(agent.session);
  if (index >= 0) openSessions.splice(index, 1);
}

const PROJECT_TARGET = { kind: "project" as const };
const mutationBases = new Map<string, SourceTargetBasisV1>();
const SOURCE_MUTATIONS = new Set(["apply_patch", "source_edit", "accept_draft", "discard_draft"]);

/** Retain the observed basis with an invocation so retries send its exact original input. */
function sourceArguments(
  agent: Agent,
  name: string,
  args: Record<string, unknown> | SourceEditRequest,
  invocationId: number,
): Record<string, unknown> {
  if (!SOURCE_MUTATIONS.has(name)) return { target: PROJECT_TARGET, ...args };
  const key = `${agent.session.snapshot.head.sessionId}:${agent.conversation.key}:${invocationId}`;
  const basis = mutationBases.get(key) ?? agent.basis;
  mutationBases.set(key, basis);
  return { target: PROJECT_TARGET, basis, ...args };
}

async function call(
  agent: Agent,
  id: number,
  name: string,
  args: Record<string, unknown> | SourceEditRequest,
  invocationId = id,
): Promise<Record<string, unknown>> {
  const result = await agent.session.callAs(
    agent.conversation,
    id,
    name,
    sourceArguments(agent, name, args, invocationId),
    invocationId,
  );
  if (result.basis !== undefined)
    agent.basis = ownSourceTargetBasisV1(result.basis, PROJECT_TARGET);
  return result;
}

function isControlTimeout(error: unknown): boolean {
  return (
    isProjectDiagnosticError(error) &&
    error.code === "KST_CONTROL_CONNECTION_FAILED" &&
    error.message.includes("timed out waiting for reply")
  );
}

async function waitForAgentNone(found: ValidatedProjectRoot): Promise<void> {
  await waitUntil("agent attachment released", async () => {
    try {
      const status = await inspect(found);
      return status.agent.kind === "none" ? true : undefined;
    } catch (error) {
      if (!isControlTimeout(error)) throw error;
    }
    return undefined;
  });
}

async function applyTool(
  found: ValidatedProjectRoot,
  agent: Agent,
  id: number,
  name: string,
  args: Record<string, unknown> | SourceEditRequest,
  invocationId = id,
): Promise<Record<string, unknown>> {
  const result = await call(agent, id, name, args, invocationId);
  if (result.status !== "confirmation-required") return result;
  const confirmation = result.confirmation as { operationId: string };
  const confirmed = await confirmProjectControl(found, nodeDuplexChannel, confirmation.operationId);
  expect(confirmed.outcome, JSON.stringify(confirmed)).toMatchObject({ kind: "accepted" });
  const recovered = await call(agent, id + 1_000_000, "recover_write", {}, invocationId);
  expect(recovered.outcome).toBe("recovered");
  const saved = recovered.result as Record<string, unknown>;
  agent.basis = ownSourceTargetBasisV1(saved.basis, PROJECT_TARGET);
  return saved;
}

async function applyPatch(
  found: ValidatedProjectRoot,
  agent: Agent,
  id: number,
  patch: string,
  invocationId = id,
): Promise<Record<string, unknown>> {
  return applyTool(found, agent, id, "apply_patch", { patch }, invocationId);
}

async function applyReplace(
  found: ValidatedProjectRoot,
  agent: Agent,
  id: number,
  request: SourceEditRequest,
  invocationId = id,
): Promise<Record<string, unknown>> {
  return applyTool(found, agent, id, "source_edit", request, invocationId);
}

async function waitForAcceptedSeq(
  found: ValidatedProjectRoot,
  expectedSeq: number,
  timeoutMs = 180_000,
): Promise<ProjectControlStatus> {
  return waitUntil(
    `accepted seq ${expectedSeq}`,
    async () => {
      try {
        const status = await inspect(found);
        return status.session.kind === "accepted" && status.session.head.seq === expectedSeq
          ? status
          : undefined;
      } catch (error) {
        if (!isControlTimeout(error)) throw error;
      }
      return undefined;
    },
    timeoutMs,
  );
}

/** Source save is separate from actual browser delivery, checked by waitServed. */
function acceptedPatch(result: Record<string, unknown>, expectedSeq: number): void {
  expect(result, JSON.stringify(result)).toMatchObject({
    revision: 1,
    target: PROJECT_TARGET,
    status: "saved",
    basis: { kind: "project", snapshot: { head: { seq: expectedSeq } } },
    draft: { dirty: false },
  });
  expect(result.savedBasis).toEqual(result.basis);
}

async function waitUntil<T>(
  label: string,
  probe: () => Promise<T | undefined>,
  timeoutMs = 90_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let last: unknown;
  while (Date.now() < deadline) {
    try {
      const value = await probe();
      if (value !== undefined) return value;
    } catch (error) {
      last = error;
    }
    await delay(50);
  }
  throw new Error(`${label} timed out${last instanceof Error ? `: ${last.message}` : ""}`);
}

function sameAcceptedHead(left: AcceptedHead, right: AcceptedHead): boolean {
  return (
    left.sessionId === right.sessionId &&
    left.walEpoch === right.walEpoch &&
    left.seq === right.seq &&
    left.projectId === right.projectId
  );
}

function hasCompletedServedAuthority(status: ProjectControlStatus, seq: number): boolean {
  if (
    status.session.kind !== "accepted" ||
    status.session.head.seq !== seq ||
    status.sourceSynchronization.kind !== "synchronized" ||
    status.delivery.kind !== "served" ||
    status.application.kind !== "active" ||
    status.promotion.kind !== "served" ||
    status.promotion.availability !== "active"
  )
    return false;
  const head = status.session.head;
  return (
    sameAcceptedHead(status.sourceSynchronization.acceptedHead, head) &&
    sameAcceptedHead(status.delivery.acceptedHead, head) &&
    sameAcceptedHead(status.application.acceptedHead, head) &&
    sameAcceptedHead(status.promotion.acceptedHead, head) &&
    status.application.versionId === status.promotion.versionId &&
    status.application.publicationRef === status.promotion.publicationRef
  );
}

async function waitServed(
  found: ValidatedProjectRoot,
  seq: number,
  label: string,
  timeoutMs = 90_000,
): Promise<ProjectControlStatus> {
  let lastStatus: ProjectControlStatus | undefined;
  try {
    return await waitUntil(
      label,
      async () => {
        const status = await inspect(found);
        lastStatus = status;
        return hasCompletedServedAuthority(status, seq) ? status : undefined;
      },
      timeoutMs,
    );
  } catch (error) {
    throw new Error(
      `${error instanceof Error ? error.message : String(error)}; last status=${JSON.stringify(lastStatus)}`,
    );
  }
}

describe("served-status selection", () => {
  it("does not accept a ready runtime marker before durable delivery completes", () => {
    const head = Object.freeze({
      sessionId: "session",
      walEpoch: "epoch",
      seq: 5,
      projectId: "project",
    });
    const transition = Object.freeze({
      session: Object.freeze({ kind: "accepted" as const, head }),
      sourceSynchronization: Object.freeze({ kind: "synchronized" as const, acceptedHead: head }),
      delivery: Object.freeze({
        kind: "pending" as const,
        acceptedHead: head,
        stage: "lifecycle-pending" as const,
      }),
      application: Object.freeze({
        kind: "active" as const,
        acceptedHead: head,
        versionId: "version",
        publicationRef: "publication",
      }),
      promotion: Object.freeze({
        kind: "served" as const,
        availability: "active" as const,
        acceptedHead: head,
        versionId: "version",
        publicationRef: "publication",
      }),
    }) as unknown as ProjectControlStatus;

    expect(hasCompletedServedAuthority(transition, 5)).toBe(false);
    expect(
      hasCompletedServedAuthority(
        Object.freeze({
          ...transition,
          delivery: Object.freeze({ kind: "served" as const, acceptedHead: head }),
        }) as unknown as ProjectControlStatus,
        5,
      ),
    ).toBe(true);
  });
});

function acceptedHead(status: ProjectControlStatus): AcceptedHead {
  if (status.session.kind !== "accepted") {
    throw new Error(`expected accepted session: ${JSON.stringify(status.session)}`);
  }
  return {
    seq: status.session.head.seq,
    sessionId: status.session.head.sessionId,
    walEpoch: status.session.head.walEpoch,
    projectId: status.session.head.projectId,
  };
}

function syncAccepted(product: ProductProof, live: ProjectControlStatus): void {
  product.acceptedHead = acceptedHead(live);
  product.seq = product.acceptedHead.seq;
}

async function rememberPublished(product: ProductProof): Promise<void> {
  const live = await inspect(product.found);
  if (live.application.kind !== "active" || live.promotion.kind !== "served") {
    throw new Error(`revision has no browser authority: ${JSON.stringify(live)}`);
  }
  const reader = await publications();
  const published = await reader.fetchPublishedProject(product.service.browserUrl);
  expect(published.versionId).toBe(live.application.versionId);
  expect(published.publicationRef).toBe(live.application.publicationRef);
  expect(published.versionId).toBe(live.promotion.versionId);
  expect(published.publicationRef).toBe(live.promotion.publicationRef);
  product.published = published;
  product.served.push({ head: acceptedHead(live), published });
}

/** Reads the stored publications of `served` from accepted history; the service must be stopped. */
async function storedPublications(
  projectPath: string,
  served: readonly ServedPublication[],
): Promise<readonly BoundProjectPublication[]> {
  const reader = await publications();
  const stored = await reader.readInstalledPublications(
    projectPath,
    served.map(({ head, published }) => ({ head, publicationRef: published.publicationRef })),
  );
  for (const [index, { published }] of served.entries())
    assertExactPublication(published, stored[index]!);
  return stored;
}

function publishedFileBytes(file: BoundProjectPublication["material"]["files"][number]): Buffer {
  return file.encoding === "base64"
    ? Buffer.from(file.content, "base64")
    : Buffer.from(file.content, "utf8");
}

function assertExactPublication(
  published: PublishedProject,
  stored: BoundProjectPublication,
): void {
  expect(stored.receipt).toMatchObject({
    publicationRef: published.publicationRef,
    versionId: published.versionId,
  });
  expect(stored.material.versionId).toBe(published.versionId);
  expect(stored.receipt.artifactDigests).toEqual(
    stored.material.files
      .filter((file) => file.role !== "checkpoint-part")
      .map(({ storageKey, digest }) => ({ storageKey, digest })),
  );

  const manifest = stored.material.files.find(
    (file) => file.role === "client-manifest" && file.digest === published.revisionDigest,
  );
  expect(manifest, "stored publication has no exact client manifest").toBeDefined();
  expect(publishedFileBytes(manifest!).equals(published.revisionBytes)).toBe(true);
  const revision = JSON.parse(published.revisionBytes.toString("utf8")) as ClientRevisionArchive;
  expect(revision).toMatchObject({
    revision: 9,
    versionId: published.versionId,
    cold: stored.receipt.coldModule,
  });

  const module = stored.material.files.find(
    (file) =>
      file.role === "client-module" &&
      file.digest === revision.cold.hash &&
      file.servedPath === revision.cold.url,
  );
  expect(module, "stored publication has no exact client module").toBeDefined();
  expect(publishedFileBytes(module!).equals(published.moduleBytes)).toBe(true);

  expect(stored.receipt.stylesheetGraph.cssDigest).toBe(published.stylesheetDigest);
  const stylesheet = stored.material.files.find(
    (file) => file.role === "browser-asset" && file.digest === published.stylesheetDigest,
  );
  expect(stylesheet, "stored publication has no exact stylesheet").toBeDefined();
  expect(publishedFileBytes(stylesheet!).equals(published.stylesheetBytes)).toBe(true);
}

let productPromise: Promise<ProductProof> | undefined;

async function ensureProduct(): Promise<ProductProof> {
  if (proof !== undefined) return proof;
  productPromise ??= provisionProduct().then(
    (product) => {
      proof = product;
      return product;
    },
    (error: unknown) => {
      productPromise = undefined;
      throw error;
    },
  );
  return productPromise;
}

function nextInvocation(product: ProductProof): number {
  product.invocationId += 1;
  return product.invocationId;
}

async function admitApp(product: ProductProof, source: string): Promise<void> {
  const current = await readFile(join(product.projectPath, HOME_PAGE_PATH), "utf8");
  const before = acceptedHead(await inspect(product.found));
  if (current === source) {
    const live = await waitServed(product.found, before.seq, "current revision served");
    product.source = source;
    syncAccepted(product, live);
    await rememberPublished(product);
    return;
  }
  const seq = before.seq + 1;
  const id = nextInvocation(product);
  acceptedPatch(
    await applyPatch(
      product.found,
      product.agent,
      id,
      updateFilePatch(HOME_PAGE_PATH, current, source),
    ),
    seq,
  );
  const live = await waitServed(product.found, seq, "admitted revision served");
  expect(await readFile(join(product.projectPath, HOME_PAGE_PATH), "utf8")).toBe(source);
  product.source = source;
  syncAccepted(product, live);
  await rememberPublished(product);
}

async function proveSubcase(
  source: string,
  observe: (browserUrl: string) => Promise<void>,
): Promise<void> {
  const product = await ensureProduct();
  const home = product.repairedSource;
  const homePublished = product.published;
  let original: unknown;
  try {
    await admitApp(product, source);
    expect(product.published.publicationRef).not.toBe(homePublished.publicationRef);
    await observe(product.service.browserUrl);
  } catch (error) {
    original = error;
  }
  let restoration: unknown;
  try {
    await admitApp(product, home);
    // A -> B -> A through one live host: the returning client image is the same version,
    // served under a new publication.
    expect(product.published.versionId).toBe(homePublished.versionId);
    expect(product.published.publicationRef).not.toBe(homePublished.publicationRef);
  } catch (error) {
    restoration = error;
  }
  if (original !== undefined && restoration !== undefined) {
    throw new AggregateError([original, restoration], "subcase and its restoration both failed");
  }
  if (original !== undefined) throw original;
  if (restoration !== undefined) throw restoration;
}

let sharedBrowser: Promise<Browser> | undefined;

/** One Chrome per file; `afterAll` closes it. Each `withPage` call gets its own context. */
function fileBrowser(): Promise<Browser> {
  sharedBrowser ??= chromium.launch({ channel: "chrome", headless: true, args: ["--no-sandbox"] });
  return sharedBrowser;
}

async function withPage<T>(
  browserUrl: string,
  run: (page: Page) => Promise<T>,
  assertNoPageErrors = true,
): Promise<T> {
  let context: BrowserContext | undefined;
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  const failedRequests: string[] = [];
  try {
    context = await (await fileBrowser()).newContext();
    const page = await context.newPage();
    page.on("pageerror", (error) => pageErrors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error") consoleErrors.push(message.text());
    });
    page.on("requestfailed", (request) => {
      failedRequests.push(`${request.url()}: ${request.failure()?.errorText ?? "unknown failure"}`);
    });
    page.on("response", (response) => {
      if (response.status() >= 400)
        failedRequests.push(`${response.url()}: HTTP ${response.status()}`);
    });
    await page.goto(browserUrl, { waitUntil: "domcontentloaded" });
    try {
      const result = await run(page);
      if (assertNoPageErrors) expect(pageErrors).toEqual([]);
      return result;
    } catch (error) {
      const html = await page.content().catch(() => "<unavailable>");
      throw new Error(
        `browser proof failed: ${JSON.stringify({
          url: page.url(),
          pageErrors,
          consoleErrors,
          failedRequests,
          html: html.slice(0, 8_000),
        })}`,
        { cause: error },
      );
    }
  } finally {
    await context?.close();
  }
}

async function readTodoState(page: Page): Promise<TodoState> {
  return page.evaluate(() => ({
    empty: document.querySelector("#empty")?.textContent ?? null,
    count: document.querySelector("#count")?.textContent ?? "",
    title: (document.querySelector("#title") as HTMLInputElement | null)?.value ?? "",
    rows: [...document.querySelectorAll("#list li")].flatMap((node) => {
      if (node.id === "empty") return [];
      return [
        {
          id: node.getAttribute("data-id"),
          title: node.querySelector(".title")?.textContent ?? "",
          done: (node.querySelector(".toggle") as HTMLInputElement | null)?.checked ?? false,
        },
      ];
    }),
    effectCount: document.querySelector("#effect-count")?.textContent ?? "",
    pending: document.querySelector("#pending")?.textContent ?? "",
    plainPending: document.querySelector("#plain-pending")?.textContent ?? "",
    lifecycle: document.querySelector("#lifecycle")?.textContent ?? "",
  }));
}

async function driveTodoTrace(browserUrl: string): Promise<{
  readonly initial: TodoState;
  readonly afterAdd: TodoState;
  readonly afterSecond: TodoState;
  readonly afterToggle: TodoState;
  readonly afterRemoveFirst: TodoState;
  readonly afterRemoveLast: TodoState;
}> {
  return withPage(browserUrl, async (page) => {
    await page.locator("#add").waitFor({ state: "attached", timeout: 30_000 });
    await page.waitForFunction(
      () =>
        document.querySelector("#empty")?.textContent === "No todos" &&
        document.querySelector("#lifecycle")?.textContent === "ready" &&
        document.querySelector("#effect-count")?.textContent === "0",
    );
    const initial = await readTodoState(page);
    // DOM write, not fill: title() stays empty, so the added row must come from the live ref.
    await page.evaluate(() => {
      const element = document.querySelector("#title");
      if (!(element instanceof HTMLInputElement)) throw new Error("title is not an input");
      element.value = "alpha";
    });
    await page.locator("#add").click();
    await page.waitForFunction(
      () =>
        [...document.querySelectorAll("#list .title")].map((node) => node.textContent)[0] ===
          "alpha" && document.querySelector("#effect-count")?.textContent === "1",
    );
    const afterAdd = await readTodoState(page);
    await page.locator("#title").fill("beta");
    await page.locator("#add").click();
    await page.waitForFunction(
      () =>
        document.querySelectorAll("#list .title").length === 2 &&
        document.querySelector("#effect-count")?.textContent === "2",
    );
    const afterSecond = await readTodoState(page);
    await page.locator("#list li").nth(0).locator(".toggle").click();
    await page.waitForFunction(
      () =>
        (document.querySelector("#list li .toggle") as HTMLInputElement | null)?.checked === true,
    );
    const afterToggle = await readTodoState(page);
    await page.locator("#list li").nth(0).locator(".remove").click();
    await page.waitForFunction(
      () =>
        document.querySelectorAll("#list .title").length === 1 &&
        document.querySelector("#effect-count")?.textContent === "1",
    );
    const afterRemoveFirst = await readTodoState(page);
    await page.locator("#list li").nth(0).locator(".remove").click();
    await page.waitForFunction(
      () =>
        document.querySelector("#empty")?.textContent === "No todos" &&
        document.querySelector("#effect-count")?.textContent === "0",
    );
    const afterRemoveLast = await readTodoState(page);
    return { initial, afterAdd, afterSecond, afterToggle, afterRemoveFirst, afterRemoveLast };
  });
}

async function driveOptimisticTrace(browserUrl: string): Promise<void> {
  await withPage(browserUrl, async (page) => {
    await page.locator("#optimistic-add").waitFor({ state: "attached", timeout: 30_000 });
    await page.waitForFunction(
      () =>
        document.querySelector("#empty")?.textContent === "No todos" &&
        document.querySelector("#lifecycle")?.textContent === "ready",
    );
    await page.locator("#title").fill("delta");
    await page.locator("#optimistic-add").click();
    await expect
      .poll(() => readTodoState(page), { timeout: 30_000 })
      .toMatchObject({
        pending: "delta",
        plainPending: "delta",
      });
    const pending = await readTodoState(page);
    expect(pending.rows).toEqual([]);
    expect(pending.empty).toBe("No todos");
    expect(pending.pending).toBe("delta");
    expect(pending.plainPending).toBe("delta");
    expect(pending.count).toBe("0");
    await page.locator("#reject-optimistic").click();
    await page.waitForFunction(
      () =>
        document.querySelector("#pending")?.textContent === "" &&
        document.querySelector("#plain-pending")?.textContent === "delta" &&
        document.querySelector("#empty")?.textContent === "No todos",
    );
    const rejected = await readTodoState(page);
    expect(rejected.rows).toEqual([]);
    expect(rejected.pending).toBe("");
    expect(rejected.plainPending).toBe("delta");
    expect(rejected.count).toBe("0");
    await page.locator("#title").fill("echo");
    await page.locator("#optimistic-add").click();
    await page.waitForFunction(
      () =>
        document.querySelector("#pending")?.textContent === "echo" &&
        document.querySelector("#plain-pending")?.textContent === "echo",
    );
    const retryPending = await readTodoState(page);
    expect(retryPending.rows).toEqual([]);
    expect(retryPending.pending).toBe("echo");
    expect(retryPending.plainPending).toBe("echo");
    await page.locator("#settle-optimistic").click();
    await page.waitForFunction(
      () =>
        [...document.querySelectorAll("#list .title")].map((node) => node.textContent)[0] ===
          "echo" &&
        document.querySelector("#pending")?.textContent === "" &&
        document.querySelector("#plain-pending")?.textContent === "echo" &&
        document.querySelector("#effect-count")?.textContent === "1",
    );
    const settled = await readTodoState(page);
    expect(settled.rows).toEqual([{ id: "1", title: "echo", done: false }]);
    expect(settled.empty).toBeNull();
    expect(settled.pending).toBe("");
    expect(settled.plainPending).toBe("echo");
    expect(settled.lifecycle).toBe("ready");
  });
}

async function driveLifecycleCleanup(browserUrl: string): Promise<void> {
  await withPage(browserUrl, async (page) => {
    await page.locator("#dispose-lifecycle").waitFor({ state: "attached", timeout: 30_000 });
    await page.waitForFunction(
      () =>
        document.querySelector("#lifecycle")?.textContent === "ready" &&
        document.querySelector("#lifecycle-child")?.textContent === "mounted",
    );
    await page.locator("#dispose-lifecycle").click();
    await page.waitForFunction(
      () =>
        document.querySelector("#lifecycle")?.textContent === "cleaned" &&
        document.querySelector("#lifecycle-absent")?.textContent === "gone",
    );
    expect(await page.locator("#lifecycle").textContent()).toBe("cleaned");
    await page.locator("#dispose-lifecycle").click();
    expect(await page.locator("#lifecycle").textContent()).toBe("cleaned");
    expect(await page.locator("#lifecycle-absent").textContent()).toBe("gone");
  });
}

async function driveRetainedClosureClientTrace(browserUrl: string): Promise<void> {
  await withPage(browserUrl, async (page) => {
    await page.locator("#closure-input").waitFor({ state: "attached", timeout: 30_000 });
    await page.waitForFunction(
      () => document.querySelector("#closure-trace")?.textContent === "subscribed|",
    );
    await page.locator("#closure-input").fill("live");
    await page.locator("#inline-closure").click();
    await page.locator("#named-closure").click();
    await page.locator("#factory-closure").click();
    await page.waitForFunction(
      () =>
        document.querySelector("#closure-trace")?.textContent ===
        "subscribed|inline:nested|named:local:live|factory:module:live|",
    );
    await page.locator("#toggle-probe").click();
    await page.waitForFunction(
      () =>
        document.querySelector("#probe-absent")?.textContent === "gone" &&
        document.querySelector("#closure-trace")?.textContent?.endsWith("cleaned|") === true,
    );
    await page.locator("#toggle-probe").click();
    await page.waitForFunction(
      () =>
        document.querySelector("#probe") !== null &&
        document.querySelector("#closure-trace")?.textContent ===
          "subscribed|inline:nested|named:local:live|factory:module:live|cleaned|subscribed|",
    );
  });
}

async function driveRetainedClosureManagedTrace(
  browserUrl: string,
  expectedRetryMessage = "retry:done",
): Promise<void> {
  await withPage(browserUrl, async (page) => {
    await page.locator("#factory-submit").waitFor({ state: "attached", timeout: 30_000 });
    await page.waitForFunction(
      () =>
        document.querySelector("#submission-count")?.textContent === "0" &&
        document.querySelector("#submission-latest")?.textContent === "none" &&
        document.querySelector("#submission-message")?.textContent === "idle",
    );
    await page.locator("#factory-submit").click();
    await page.waitForFunction(
      () =>
        document.querySelector("#submission-count")?.textContent === "1" &&
        document.querySelector("#submission-latest")?.textContent === "saved-factory" &&
        document.querySelector("#submission-message")?.textContent === "saved-factory",
    );
    await page.locator("#retry-candidate").click();
    await page.waitForFunction(
      () =>
        document.querySelector("#submission-count")?.textContent === "2" &&
        document.querySelector("#submission-latest")?.textContent === "saved-retry-me" &&
        document.querySelector("#submission-message")?.textContent === "saved-retry-me",
    );
    await page.locator("#retry-submit").click();
    await page.waitForFunction(
      (expected) =>
        document.querySelector("#submission-count")?.textContent === "2" &&
        document.querySelector("#submission-latest")?.textContent === "saved-retry-me" &&
        document.querySelector("#submission-message")?.textContent === expected,
      expectedRetryMessage,
    );
    await page.locator("#clear-submit").click();
    await page.waitForFunction(
      () =>
        document.querySelector("#submission-count")?.textContent === "1" &&
        document.querySelector("#submission-latest")?.textContent === "saved-factory",
    );
  });
}

async function observeFallback(browserUrl: string, expected: string): Promise<TodoState> {
  return withPage(browserUrl, async (page) => {
    await page.waitForFunction(
      (text) =>
        document.querySelector("#empty")?.textContent === text &&
        document.querySelector("#lifecycle")?.textContent === "ready",
      expected,
      { timeout: 30_000 },
    );
    const initial = await readTodoState(page);
    expect(initial.empty).toBe(expected);
    expect(initial.lifecycle).toBe("ready");
    await page.locator("#title").fill("gamma");
    await page.locator("#add").click();
    await page.waitForFunction(
      () =>
        [...document.querySelectorAll("#list .title")].map((node) => node.textContent)[0] ===
        "gamma",
    );
    const state = await readTodoState(page);
    expect(state.rows).toEqual([{ id: "1", title: "gamma", done: false }]);
    expect(state.empty).toBeNull();
    expect(state.lifecycle).toBe("ready");
    return initial;
  });
}

function emptyTodo(empty: string): TodoState {
  return {
    empty,
    count: "0",
    title: "",
    rows: [],
    effectCount: "0",
    pending: "",
    plainPending: "",
    lifecycle: "ready",
  };
}

async function readTodoPage(browserUrl: string): Promise<TodoState> {
  return withPage(
    browserUrl,
    async (page) => {
      await page.locator("#add").waitFor({ state: "attached", timeout: 30_000 });
      await page.locator("#empty").waitFor({ state: "attached", timeout: 30_000 });
      return await readTodoState(page);
    },
    false,
  );
}

function publicControlFacts(status: ProjectControlStatus): {
  readonly session: { readonly kind: "accepted"; readonly seq: number };
  readonly sourceSynchronization: {
    readonly kind: ProjectControlStatus["sourceSynchronization"]["kind"];
    readonly seq?: number;
    readonly sourceCount?: number;
  };
  readonly application:
    | {
        readonly kind: "active";
        readonly seq: number;
        readonly versionId: string;
        readonly publicationRef: string;
      }
    | { readonly kind: Exclude<ProjectControlStatus["application"]["kind"], "active"> };
  readonly promotion:
    | {
        readonly kind: "served";
        readonly availability: "active" | "durable-prior";
        readonly seq: number;
        readonly versionId: string;
        readonly publicationRef: string;
      }
    | { readonly kind: Exclude<ProjectControlStatus["promotion"]["kind"], "served"> };
} {
  if (status.session.kind !== "accepted") {
    throw new Error(`expected accepted session, got ${JSON.stringify(status.session)}`);
  }
  return Object.freeze({
    session: Object.freeze({ kind: "accepted" as const, seq: status.session.head.seq }),
    sourceSynchronization: Object.freeze(
      status.sourceSynchronization.kind === "synchronized"
        ? {
            kind: "synchronized" as const,
            seq: status.sourceSynchronization.acceptedHead.seq,
            sourceCount: status.sourceSynchronization.sourceCount,
          }
        : { kind: status.sourceSynchronization.kind },
    ),
    application: Object.freeze(
      status.application.kind === "active"
        ? {
            kind: "active" as const,
            seq: status.application.acceptedHead.seq,
            versionId: status.application.versionId,
            publicationRef: status.application.publicationRef,
          }
        : { kind: status.application.kind },
    ),
    promotion: Object.freeze(
      status.promotion.kind === "served"
        ? {
            kind: "served" as const,
            availability: status.promotion.availability,
            seq: status.promotion.acceptedHead.seq,
            versionId: status.promotion.versionId,
            publicationRef: status.promotion.publicationRef,
          }
        : { kind: status.promotion.kind },
    ),
  });
}

interface SourceEditProductSnapshot {
  readonly identities: ReturnType<typeof publicControlFacts>;
  readonly files: {
    readonly "src/routes/index.tsx": string;
    readonly "src/Marker.tsx": string;
    readonly "src/app.css": string | null;
  };
  readonly published: {
    readonly versionId: string;
    readonly publicationRef: string;
    readonly moduleBytes: Buffer;
  };
  readonly browser: TodoState;
}

async function snapshotSourceEditProduct(input: {
  readonly found: ValidatedProjectRoot;
  readonly projectPath: string;
  readonly browserUrl: string;
}): Promise<SourceEditProductSnapshot> {
  const status = await inspect(input.found);
  const identities = publicControlFacts(status);
  let css: string | null = null;
  try {
    css = await readFile(join(input.projectPath, "src/app.css"), "utf8");
  } catch (error) {
    if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error;
  }
  const published = await (await publications()).fetchPublishedProject(input.browserUrl);
  if (identities.application.kind === "active") {
    expect(published.versionId).toBe(identities.application.versionId);
    expect(published.publicationRef).toBe(identities.application.publicationRef);
  }
  return Object.freeze({
    identities,
    files: Object.freeze({
      [HOME_PAGE_PATH]: await readFile(join(input.projectPath, HOME_PAGE_PATH), "utf8"),
      "src/Marker.tsx": await readFile(join(input.projectPath, "src/Marker.tsx"), "utf8"),
      "src/app.css": css,
    }),
    published: Object.freeze({
      versionId: published.versionId,
      publicationRef: published.publicationRef,
      moduleBytes: published.moduleBytes,
    }),
    browser: await readTodoPage(input.browserUrl),
  });
}

async function provisionProduct(): Promise<ProductProof> {
  assertCallForms();
  const projectPath = await scaffoldStarter();
  await selectPatchSourceEditProtocols(projectPath);
  const reader = await publications();
  const service = await startService(projectPath);
  const found = service.project;
  const opening = await inspect(found);
  if (opening.session.kind !== "accepted") throw new Error("expected accepted bootstrap");
  expect(opening.sourceSynchronization.kind).toBe("synchronized");
  expect(opening.application.kind).toBe("active");
  expect(opening.promotion).toMatchObject({ kind: "served", availability: "active" });

  const agent = await attachAgent(found);
  const listed = await call(agent, 101, "source_list", {});
  expect(listed).toMatchObject({
    outcome: "listed",
    rows: expect.arrayContaining([expect.objectContaining({ path: HOME_PAGE_PATH })]),
  });
  const read = await call(agent, 102, "source_read", {
    selections: [{ path: HOME_PAGE_PATH, lineCount: 1000 }],
  });
  expect(read).toMatchObject({
    outcome: "read",
    rows: [{ path: HOME_PAGE_PATH, text: STARTER_PAGE_SOURCE }],
  });

  const todoSeq = opening.session.head.seq + 1;
  const accepted = await applyPatch(
    found,
    agent,
    103,
    updateFilePatch(HOME_PAGE_PATH, STARTER_PAGE_SOURCE, TODO_APP),
  );
  acceptedPatch(accepted, todoSeq);
  const live = await waitServed(found, todoSeq, "todo revision served");
  const acceptedSource = await readFile(join(projectPath, HOME_PAGE_PATH), "utf8");
  expect(acceptedSource).toBe(TODO_APP);
  assertRequiredForms(acceptedSource);
  assertNoCellApi(acceptedSource);
  expect(acceptedSource).not.toContain('"use server"');
  expect(acceptedSource).not.toContain("karst/db");
  expect(live.session).toMatchObject({ kind: "accepted", head: { seq: todoSeq } });
  const published = await reader.fetchPublishedProject(service.browserUrl);
  if (live.application.kind !== "active" || live.promotion.kind !== "served") {
    throw new Error(`todo revision has no browser authority: ${JSON.stringify(live)}`);
  }
  expect(published.versionId).toBe(live.application.versionId);
  expect(published.publicationRef).toBe(live.application.publicationRef);
  expect(published.versionId).toBe(live.promotion.versionId);
  expect(published.publicationRef).toBe(live.promotion.publicationRef);
  expect(published.moduleBytes.toString("utf8")).toContain("Add");
  expect(published.moduleBytes.length).toBeGreaterThan(0);
  assertNoCellApi(published.moduleBytes.toString("utf8"));

  const beforeRefusal = await readFile(join(projectPath, HOME_PAGE_PATH), "utf8");
  const statusBeforeRefusal = await inspect(found);
  const publishedBeforeRefusal = await reader.fetchPublishedProject(service.browserUrl);
  const invalidSource = withInvalidPrimitiveOption(beforeRefusal);
  expect(invalidSource).toContain("equals: 1");
  expect(invalidSource).toContain("as const");
  const invalidPatch = updateFilePatch(HOME_PAGE_PATH, beforeRefusal, invalidSource);
  const refused = await applyPatch(found, agent, 201, invalidPatch);
  expect(refused, JSON.stringify(refused)).toMatchObject({
    status: "drafted",
    draft: { dirty: true },
    basis: { kind: "project", snapshot: { head: { seq: todoSeq } } },
    diagnostics: expect.arrayContaining([
      expect.objectContaining({
        code: "KST_TYPE_ERROR",
        fault: "user",
        repair: expect.objectContaining({
          id: "resolve-type-error",
          params: expect.objectContaining({ tsCode: 2769 }),
        }),
      }),
    ]),
  });
  expect(await readFile(join(projectPath, HOME_PAGE_PATH), "utf8")).toBe(beforeRefusal);
  const statusAfterRefusal = await inspect(found);
  expect(statusAfterRefusal.session).toEqual(statusBeforeRefusal.session);
  expect(statusAfterRefusal.delivery).toEqual(statusBeforeRefusal.delivery);
  expect(statusAfterRefusal.application).toEqual(statusBeforeRefusal.application);
  expect(statusAfterRefusal.promotion).toEqual(statusBeforeRefusal.promotion);
  expect(await reader.fetchPublishedProject(service.browserUrl)).toEqual(publishedBeforeRefusal);

  const replay = await applyPatch(found, agent, 202, invalidPatch, 201);
  expect(replay).toEqual(refused);
  expect(await readFile(join(projectPath, HOME_PAGE_PATH), "utf8")).toBe(beforeRefusal);
  const statusAfterReplay = await inspect(found);
  expect(statusAfterReplay.session).toEqual(statusBeforeRefusal.session);
  expect(statusAfterReplay.delivery).toEqual(statusBeforeRefusal.delivery);
  expect(statusAfterReplay.application).toEqual(statusBeforeRefusal.application);
  expect(statusAfterReplay.promotion).toEqual(statusBeforeRefusal.promotion);
  expect(await reader.fetchPublishedProject(service.browserUrl)).toEqual(publishedBeforeRefusal);

  const repairedSource = withRepairedPrimitiveOption(invalidSource);
  expect(repairedSource).toContain("equals: false");
  expect(repairedSource).toContain("as const");
  expect(repairedSource).not.toContain("equals: 1");
  expect(repairedSource).toContain("Nothing left");
  const repairedSeq = todoSeq + 1;
  acceptedPatch(
    await applyPatch(
      found,
      agent,
      203,
      updateFilePatch(HOME_PAGE_PATH, invalidSource, repairedSource),
    ),
    repairedSeq,
  );
  const repairedLive = await waitServed(found, repairedSeq, "repaired revision served");
  expect(await readFile(join(projectPath, HOME_PAGE_PATH), "utf8")).toContain("Nothing left");
  const repairedPublished = await reader.fetchPublishedProject(service.browserUrl);
  if (repairedLive.application.kind !== "active" || repairedLive.promotion.kind !== "served") {
    throw new Error(`repaired revision has no browser authority: ${JSON.stringify(repairedLive)}`);
  }
  expect(repairedPublished.versionId).toBe(repairedLive.application.versionId);
  expect(repairedPublished.publicationRef).toBe(repairedLive.application.publicationRef);
  expect(repairedPublished.revisionDigest).not.toBe(publishedBeforeRefusal.revisionDigest);
  assertNoCellApi(repairedPublished.moduleBytes.toString("utf8"));

  return {
    projectPath,
    found,
    service,
    agent,
    seq: repairedSeq,
    source: repairedSource,
    invocationId: 400,
    repairedSource,
    published: repairedPublished,
    served: [
      { head: acceptedHead(statusBeforeRefusal), published: publishedBeforeRefusal },
      { head: acceptedHead(repairedLive), published: repairedPublished },
    ],
    acceptedHead: acceptedHead(repairedLive),
  };
}

describe("client-only TODO product", { timeout: 900_000, concurrent: false }, () => {
  beforeAll(async () => {
    await ensureProduct();
  }, 900_000);

  it("creates, authors, serves, and refuses through the checkout project service", async () => {
    const product = await ensureProduct();
    expect(product.source).toBe(product.repairedSource);
    expect(product.repairedSource).toContain("Nothing left");
    expect(product.repairedSource).toContain("equals: false");
    expect(product.repairedSource).toContain("as const");
    expect(product.repairedSource).not.toContain("equals: 1");
    expect(await readFile(join(product.projectPath, HOME_PAGE_PATH), "utf8")).toBe(
      product.repairedSource,
    );
    await observeFallback(product.service.browserUrl, "Nothing left");
    await proveSubcase(TODO_APP, async (browserUrl) => {
      const observed = await driveTodoTrace(browserUrl);
      expect(observed.initial).toEqual(emptyTodo("No todos"));
      expect(observed.afterAdd).toEqual({
        empty: null,
        count: "1",
        title: "alpha",
        rows: [{ id: "1", title: "alpha", done: false }],
        effectCount: "1",
        pending: "",
        plainPending: "",
        lifecycle: "ready",
      });
      expect(observed.afterSecond).toEqual({
        empty: null,
        count: "2",
        title: "",
        rows: [
          { id: "1", title: "alpha", done: false },
          { id: "2", title: "beta", done: false },
        ],
        effectCount: "2",
        pending: "",
        plainPending: "",
        lifecycle: "ready",
      });
      expect(observed.afterToggle).toEqual({
        empty: null,
        count: "2",
        title: "",
        rows: [
          { id: "1", title: "alpha", done: true },
          { id: "2", title: "beta", done: false },
        ],
        effectCount: "2",
        pending: "",
        plainPending: "",
        lifecycle: "ready",
      });
      expect(observed.afterRemoveFirst).toEqual({
        empty: null,
        count: "1",
        title: "",
        rows: [{ id: "2", title: "beta", done: false }],
        effectCount: "1",
        pending: "",
        plainPending: "",
        lifecycle: "ready",
      });
      expect(observed.afterRemoveLast).toEqual(emptyTodo("No todos"));
      await driveOptimisticTrace(browserUrl);
      await driveLifecycleCleanup(browserUrl);
    });
  });

  it("covers primitive forms the native parity tests do not", async () => {
    await proveSubcase(PRIMITIVE_GAPS_APP, async (browserUrl) => {
      await withPage(browserUrl, async (page) => {
        await page.locator("#check-pending").waitFor({ state: "attached", timeout: 30_000 });
        await page.waitForFunction(
          () =>
            document.querySelector("#default")?.textContent === "light" &&
            document.querySelector("#provided")?.textContent === "dark" &&
            document.querySelector("#n")?.textContent === "0" &&
            document.querySelector("#doubled")?.textContent === "0" &&
            document.querySelector("#safe")?.textContent === "ok" &&
            document.querySelector("#name")?.textContent === "Ada" &&
            document.querySelector("#optimistic")?.textContent === "Ada" &&
            document.querySelector("#authoritative")?.textContent === "Ada" &&
            document.querySelector("#plain-name")?.textContent === "Ada",
        );
        await page.locator("#check-pending").click();
        await page.waitForFunction(
          () =>
            document.querySelector("#pending")?.textContent === "no" &&
            // Solid rc.9: an untracked latest() read of a never-settled async memo throws NotReadyError.
            document.querySelector("#latest")?.textContent === "blocked",
        );
        await page.locator("#inc").click();
        await page.locator("#inc").click();
        await page.waitForFunction(
          () =>
            document.querySelector("#n")?.textContent === "2" &&
            document.querySelector("#doubled")?.textContent === "4",
        );
        await page.locator("#refresh").click();
        await page.waitForFunction(() => document.querySelector("#refreshed")?.textContent === "4");
        await page.locator("#boom").click();
        await page.waitForFunction(() => document.querySelector("#safe")?.textContent === "error");
        await page.locator("#recover").click();
        await page.waitForFunction(() => document.querySelector("#safe")?.textContent === "ok");
        await page.locator("#path").click();
        await page.waitForFunction(() => document.querySelector("#name")?.textContent === "Grace");
        await page.locator("#snapshot").click();
        await page.waitForFunction(() => document.querySelector("#copy")?.textContent === "Grace");
        await page.locator("#optimistic-write").click();
        await page.waitForFunction(
          () =>
            document.querySelector("#optimistic")?.textContent === "Grace" &&
            document.querySelector("#authoritative")?.textContent === "Ada" &&
            document.querySelector("#plain-name")?.textContent === "Grace",
        );
        await page.locator("#settle").dispatchEvent("click");
        await page.waitForFunction(
          () =>
            document.querySelector("#optimistic")?.textContent === "Jean" &&
            document.querySelector("#authoritative")?.textContent === "Jean" &&
            document.querySelector("#plain-name")?.textContent === "Grace",
        );
        expect(await page.locator("#optimistic").textContent()).toBe("Jean");
        expect(await page.locator("#authoritative").textContent()).toBe("Jean");
        expect(await page.locator("#plain-name").textContent()).toBe("Grace");
      });
    });
  });

  it("delivers retained closures through client and managed action paths", async () => {
    await proveSubcase(RETAINED_CLOSURE_CLIENT_APP, driveRetainedClosureClientTrace);

    const product = await ensureProduct();
    const reader = await publications();
    const currentSource = await readFile(join(product.projectPath, HOME_PAGE_PATH), "utf8");
    expect(currentSource).toBe(product.repairedSource);
    const managedSeq = acceptedHead(await inspect(product.found)).seq + 1;
    acceptedPatch(
      await applyPatch(
        product.found,
        product.agent,
        nextInvocation(product),
        updateAndAddFilePatch({
          path: HOME_PAGE_PATH,
          before: currentSource,
          after: RETAINED_CLOSURE_MANAGED_APP,
          addedPath: "src/operations.tsx",
          addedSource: RETAINED_CLOSURE_OPERATIONS,
        }),
      ),
      managedSeq,
    );
    const managedLive = await waitServed(
      product.found,
      managedSeq,
      "managed retained closure served",
      30_000,
    );
    syncAccepted(product, managedLive);
    product.source = RETAINED_CLOSURE_MANAGED_APP;
    expect(await readFile(join(product.projectPath, HOME_PAGE_PATH), "utf8")).toBe(
      RETAINED_CLOSURE_MANAGED_APP,
    );
    expect(await readFile(join(product.projectPath, "src/operations.tsx"), "utf8")).toBe(
      RETAINED_CLOSURE_OPERATIONS,
    );
    await rememberPublished(product);
    const managedPublished = product.served.length - 1;
    await driveRetainedClosureManagedTrace(product.service.browserUrl);

    const publishedBeforeRefusal = product.published;
    const invalidManagedSource = RETAINED_CLOSURE_MANAGED_APP.replace(
      '    const retryLabel = "retry";',
      "    const retryLabel: string = 1;",
    );
    const refused = await applyPatch(
      product.found,
      product.agent,
      nextInvocation(product),
      updateFilePatch(HOME_PAGE_PATH, RETAINED_CLOSURE_MANAGED_APP, invalidManagedSource),
    );
    expect(refused, JSON.stringify(refused)).toMatchObject({
      status: "drafted",
      draft: { dirty: true },
      basis: { kind: "project", snapshot: { head: { seq: managedSeq } } },
      diagnostics: expect.arrayContaining([
        expect.objectContaining({
          code: "KST_TYPE_ERROR",
          fault: "user",
          repair: expect.objectContaining({
            id: "resolve-type-error",
            params: expect.objectContaining({ tsCode: 2322 }),
          }),
        }),
      ]),
    });
    expect(await readFile(join(product.projectPath, HOME_PAGE_PATH), "utf8")).toBe(
      RETAINED_CLOSURE_MANAGED_APP,
    );
    expect(await reader.fetchPublishedProject(product.service.browserUrl)).toEqual(
      publishedBeforeRefusal,
    );

    const repairedManagedSource = RETAINED_CLOSURE_MANAGED_APP.replace(
      '    const retryLabel = "retry";',
      '    const retryLabel = "repaired";',
    );
    const repairedSeq = managedSeq + 1;
    acceptedPatch(
      await applyPatch(
        product.found,
        product.agent,
        nextInvocation(product),
        updateFilePatch(HOME_PAGE_PATH, invalidManagedSource, repairedManagedSource),
      ),
      repairedSeq,
    );
    const repairedLive = await waitServed(
      product.found,
      repairedSeq,
      "repaired managed closure served",
    );
    syncAccepted(product, repairedLive);
    product.source = repairedManagedSource;
    await rememberPublished(product);
    const beforeRestart = product.published;
    const headBeforeRestart = product.acceptedHead;

    await closeAgent(product.agent);
    await closeService(product.service);
    const stored = await storedPublications(product.projectPath, product.served);
    expect(
      stored[managedPublished]!.material.files.some((file) => file.role === "server-artifact"),
    ).toBe(true);
    product.service = await startService(product.projectPath);
    product.found = product.service.project;
    const restartStatus = await waitServed(
      product.found,
      repairedSeq,
      "restarted managed closure served",
    );
    expect(restartStatus.session).toMatchObject({ kind: "accepted", head: headBeforeRestart });
    expect(restartStatus.sourceSynchronization.kind).toBe("synchronized");
    expect(restartStatus.application.kind).toBe("active");
    expect(restartStatus.promotion).toMatchObject({
      kind: "served",
      availability: "active",
      versionId: beforeRestart.versionId,
      publicationRef: beforeRestart.publicationRef,
    });
    expect(await readFile(join(product.projectPath, HOME_PAGE_PATH), "utf8")).toBe(
      repairedManagedSource,
    );
    expect(await readFile(join(product.projectPath, "src/operations.tsx"), "utf8")).toBe(
      RETAINED_CLOSURE_OPERATIONS,
    );
    expect(await reader.fetchPublishedProject(product.service.browserUrl)).toEqual(beforeRestart);

    product.agent = await attachAgent(product.found);
    const listed = await call(product.agent, nextInvocation(product), "source_list", {});
    expect(listed).toMatchObject({
      outcome: "listed",
      rows: expect.arrayContaining([
        expect.objectContaining({ path: HOME_PAGE_PATH }),
        expect.objectContaining({ path: "src/operations.tsx" }),
      ]),
    });
    const read = await call(product.agent, nextInvocation(product), "source_read", {
      selections: [
        { path: HOME_PAGE_PATH, lineCount: 1000 },
        { path: "src/operations.tsx", lineCount: 1000 },
      ],
    });
    expect(read).toMatchObject({
      outcome: "read",
      rows: [
        { path: HOME_PAGE_PATH, text: repairedManagedSource },
        { path: "src/operations.tsx", text: RETAINED_CLOSURE_OPERATIONS },
      ],
    });
    await driveRetainedClosureManagedTrace(product.service.browserUrl, "repaired:done");
  });

  it("authors a source-edit-only TODO through the checkout project service", async () => {
    const projectPath = await scaffoldStarter();
    await selectSourceEditProtocol(projectPath);
    const reader = await publications();
    const service = await startService(projectPath);
    const found = service.project;
    const browserUrl = service.browserUrl;
    const opening = await inspect(found);
    if (opening.session.kind !== "accepted") throw new Error("expected accepted bootstrap");
    expect(opening.sourceSynchronization.kind).toBe("synchronized");
    expect(opening.application.kind).toBe("active");
    expect(opening.promotion).toMatchObject({ kind: "served", availability: "active" });

    const todoSeq = opening.session.head.seq + 1;
    const repairedSeq = todoSeq + 1;
    const repairedSource = withRepairedFallback(SOURCE_EDIT_TODO_APP);
    const batch = {
      files: [
        { kind: "write", path: "src/Marker.tsx", source: MARKER_SOURCE },
        {
          kind: "replace",
          path: HOME_PAGE_PATH,
          replacements: [{ oldText: STARTER_PAGE_SOURCE, newText: SOURCE_EDIT_TODO_APP }],
        },
        // `src/app.tsx` imports the stylesheet the batch deletes.
        {
          kind: "replace",
          path: "src/app.tsx",
          replacements: [{ oldText: 'import "./app.css";\n', newText: "" }],
        },
        { kind: "delete", path: "src/app.css" },
      ],
    };
    const invalidRequest = {
      files: [
        {
          kind: "replace",
          path: HOME_PAGE_PATH,
          replacements: [
            { oldText: SOURCE_EDIT_TODO_APP, newText: withInvalidControl(SOURCE_EDIT_TODO_APP) },
          ],
        },
      ],
    };
    // The draft keeps the refused change, so the repair removes the faulty
    // line the model wrote and makes its fallback edit in the same request.
    const repairRequest = {
      files: [
        {
          kind: "replace",
          path: HOME_PAGE_PATH,
          replacements: [
            { oldText: "\nconst invalid: string = 1;\n", newText: "" },
            { oldText: "No todos", newText: "Nothing left" },
          ],
        },
      ],
    };
    const matchFailureRequest = {
      files: [
        {
          kind: "replace",
          path: HOME_PAGE_PATH,
          replacements: [
            { oldText: "Nothing left", newText: "Gone from draft" },
            { oldText: "Nothing left", newText: "Still present" },
          ],
        },
      ],
    };
    const noopRequest = {
      files: [
        {
          kind: "replace",
          path: HOME_PAGE_PATH,
          replacements: [
            { oldText: "Nothing left", newText: "Temporarily gone" },
            { oldText: "Temporarily gone", newText: "Nothing left" },
          ],
        },
      ],
    };
    assertPublicEvidence(batch);
    assertPublicEvidence(invalidRequest);
    assertPublicEvidence(repairRequest);
    assertPublicEvidence(matchFailureRequest);
    assertPublicEvidence(noopRequest);

    let agent = await attachAgent(found, SOURCE_EDIT_CONVERSATION);
    expect(agent.session.liveTools).toEqual(SOURCE_EDIT_TOOLS);
    expect(agent.session.liveTools).toEqual(agent.session.manifestTools);

    const listed = await call(agent, 301, "source_list", {});
    assertPublicEvidence(listed);
    expect(listed).toMatchObject({
      revision: 1,
      outcome: "listed",
      draft: { dirty: false },
      rows: expect.arrayContaining([
        expect.objectContaining({ path: "src/app.css" }),
        expect.objectContaining({ path: HOME_PAGE_PATH }),
      ]),
    });
    const read = await call(agent, 302, "source_read", {
      selections: [{ path: HOME_PAGE_PATH, lineCount: 1000 }],
    });
    assertPublicEvidence(read);
    expect(read).toMatchObject({
      revision: 1,
      outcome: "read",
      draft: { dirty: false },
      rows: [{ path: HOME_PAGE_PATH, text: STARTER_PAGE_SOURCE }],
    });

    const accepted = await applyReplace(found, agent, 303, batch);
    assertPublicEvidence(accepted);
    acceptedPatch(accepted, todoSeq);
    expect(accepted).toMatchObject({ revision: 1, status: "saved", draft: { dirty: false } });
    const live = await waitServed(found, todoSeq, "replace todo revision served");
    expect(live.session).toMatchObject({ kind: "accepted", head: { seq: todoSeq } });
    expect(await readFile(join(projectPath, HOME_PAGE_PATH), "utf8")).toBe(SOURCE_EDIT_TODO_APP);
    expect(await readFile(join(projectPath, "src/Marker.tsx"), "utf8")).toBe(MARKER_SOURCE);
    await expect(readFile(join(projectPath, "src/app.css"), "utf8")).rejects.toMatchObject({
      code: "ENOENT",
    });
    assertRequiredForms(SOURCE_EDIT_TODO_APP);
    expect(SOURCE_EDIT_TODO_APP).toContain('import { Marker } from "../Marker"');
    expect(SOURCE_EDIT_TODO_APP).not.toContain("./app.css");
    expect(SOURCE_EDIT_TODO_APP).not.toContain('"use server"');
    expect(SOURCE_EDIT_TODO_APP).not.toContain("karst/db");
    const published = await reader.fetchPublishedProject(browserUrl);
    if (live.application.kind !== "active" || live.promotion.kind !== "served") {
      throw new Error(`todo revision has no browser authority: ${JSON.stringify(live)}`);
    }
    expect(published.versionId).toBe(live.application.versionId);
    expect(published.publicationRef).toBe(live.application.publicationRef);
    expect(published.versionId).toBe(live.promotion.versionId);
    expect(published.publicationRef).toBe(live.promotion.publicationRef);
    expect(published.moduleBytes.toString("utf8")).toContain("Add");
    expect(published.moduleBytes.length).toBeGreaterThan(0);
    const todoBrowser = await driveTodoTrace(browserUrl);
    expect(todoBrowser.initial).toEqual(emptyTodo("No todos"));
    expect(todoBrowser.afterAdd).toMatchObject({
      empty: null,
      count: "1",
      title: "alpha",
      rows: [{ id: "1", title: "alpha", done: false }],
    });
    expect(todoBrowser.afterSecond).toMatchObject({
      empty: null,
      count: "2",
      title: "",
      rows: [
        { id: "1", title: "alpha", done: false },
        { id: "2", title: "beta", done: false },
      ],
    });
    expect(todoBrowser.afterToggle).toMatchObject({
      empty: null,
      count: "2",
      title: "",
      rows: [
        { id: "1", title: "alpha", done: true },
        { id: "2", title: "beta", done: false },
      ],
    });
    expect(todoBrowser.afterRemoveFirst).toMatchObject({
      empty: null,
      count: "1",
      title: "",
      rows: [{ id: "2", title: "beta", done: false }],
    });
    expect(todoBrowser.afterRemoveLast).toEqual(emptyTodo("No todos"));
    const todoFacts = publicControlFacts(live);
    const preRefusalSnapshot = await snapshotSourceEditProduct({ found, projectPath, browserUrl });
    expect(preRefusalSnapshot.identities).toEqual(todoFacts);
    expect(preRefusalSnapshot.files[HOME_PAGE_PATH]).toBe(SOURCE_EDIT_TODO_APP);
    expect(preRefusalSnapshot.files["src/Marker.tsx"]).toBe(MARKER_SOURCE);
    expect(preRefusalSnapshot.files["src/app.css"]).toBeNull();
    expect(preRefusalSnapshot.browser).toEqual(emptyTodo("No todos"));

    // BUG-006: the refusal keeps the whole change in the working draft, and
    // none of it reaches source, publication or the served browser.
    const refused = await applyReplace(found, agent, 304, invalidRequest);
    assertPublicEvidence(refused);
    expect(refused, JSON.stringify(refused)).toMatchObject({
      revision: 1,
      status: "drafted",
      draft: { dirty: true },
      basis: { kind: "project", snapshot: { head: { seq: todoSeq } } },
      diagnostics: [
        {
          code: "KST_TYPE_ERROR",
          fault: "user",
          repair: { id: "resolve-type-error", params: { tsCode: 2322 } },
        },
      ],
    });
    const postRefusalSnapshot = await snapshotSourceEditProduct({ found, projectPath, browserUrl });
    expect(postRefusalSnapshot.identities).toEqual(preRefusalSnapshot.identities);
    expect(postRefusalSnapshot.files).toEqual(preRefusalSnapshot.files);
    expect(postRefusalSnapshot.published.versionId).toBe(preRefusalSnapshot.published.versionId);
    expect(postRefusalSnapshot.published.publicationRef).toBe(
      preRefusalSnapshot.published.publicationRef,
    );
    expect(
      postRefusalSnapshot.published.moduleBytes.equals(preRefusalSnapshot.published.moduleBytes),
    ).toBe(true);
    expect(postRefusalSnapshot.browser).toEqual(preRefusalSnapshot.browser);
    expect(postRefusalSnapshot.browser.empty).toBe("No todos");

    // The dirty draft is the default view, so the refused bytes read back.
    const draftRead = await call(agent, 305, "source_read", {
      selections: [{ path: HOME_PAGE_PATH, lineCount: 1000 }],
    });
    assertPublicEvidence(draftRead);
    expect(draftRead, JSON.stringify(draftRead)).toMatchObject({
      revision: 1,
      outcome: "read",
      draft: { dirty: true },
      rows: [{ path: HOME_PAGE_PATH, text: withInvalidControl(SOURCE_EDIT_TODO_APP) }],
    });
    // The accepted view is still reachable beside it, and still the
    // pre-refusal bytes.
    const acceptedRead = await call(agent, 306, "source_read", {
      selections: [{ path: HOME_PAGE_PATH, lineCount: 1000 }],
      view: "accepted",
    });
    assertPublicEvidence(acceptedRead);
    expect(acceptedRead, JSON.stringify(acceptedRead)).toMatchObject({
      revision: 1,
      outcome: "read",
      basis: { kind: "project", snapshot: { head: { seq: todoSeq } } },
      rows: [{ path: HOME_PAGE_PATH, text: SOURCE_EDIT_TODO_APP }],
    });

    // One request repairs the draft's faulty line and makes the fallback
    // edit; the whole pending change is accepted together.
    const repaired = await applyReplace(found, agent, 307, repairRequest);
    assertPublicEvidence(repaired);
    acceptedPatch(repaired, repairedSeq);
    expect(repaired).toMatchObject({ revision: 1, status: "saved", draft: { dirty: false } });
    await waitServed(found, repairedSeq, "replaced repaired revision served");
    expect(await readFile(join(projectPath, HOME_PAGE_PATH), "utf8")).toBe(repairedSource);
    await observeFallback(browserUrl, "Nothing left");

    // A request that cannot match leaves the previous draft revision whole:
    // the zero-match input is the per-call patch scratch, not the draft.
    const matchFailed = await applyReplace(found, agent, 308, matchFailureRequest);
    assertPublicEvidence(matchFailed);
    expect(matchFailed, JSON.stringify(matchFailed)).toMatchObject({
      revision: 1,
      status: "refused",
      draft: { dirty: false },
      diagnostics: [
        {
          code: "KST_REPLACEMENT_MATCH_COUNT_MISMATCH",
          fault: "user",
          repair: {
            id: "add-exact-replacement-context",
            params: {
              path: HOME_PAGE_PATH,
              replacement: 1,
              mode: "ordered",
              input: "patch-scratch",
              matches: 0,
            },
          },
        },
      ],
    });
    const unchanged = await applyReplace(found, agent, 309, noopRequest);
    assertPublicEvidence(unchanged);
    expect(unchanged, JSON.stringify(unchanged)).toMatchObject({
      revision: 1,
      status: "unchanged",
      draft: { dirty: false },
      basis: { kind: "project", snapshot: { head: { seq: repairedSeq } } },
    });
    expect(unchanged).not.toHaveProperty("sourceSynchronization");
    expect(unchanged).not.toHaveProperty("application");
    expect(unchanged).not.toHaveProperty("servedPromotion");

    expect(await readFile(join(projectPath, HOME_PAGE_PATH), "utf8")).toBe(repairedSource);
    expect(await readFile(join(projectPath, "src/Marker.tsx"), "utf8")).toBe(MARKER_SOURCE);
    await expect(readFile(join(projectPath, "src/app.css"), "utf8")).rejects.toMatchObject({
      code: "ENOENT",
    });
    expect((await inspect(found)).session).toMatchObject({
      kind: "accepted",
      head: { seq: repairedSeq },
    });

    await closeAgent(agent);
    await waitForAgentNone(found);
    agent = await attachAgent(found, LOST_RESPONSE_CONVERSATION);
    expect(await listMcpTools(agent.session.socket)).toEqual(SOURCE_EDIT_TOOLS);

    const lostRequest = {
      files: [
        {
          kind: "replace",
          path: HOME_PAGE_PATH,
          replacements: [{ oldText: "Nothing left", newText: "All done" }],
        },
      ],
    };
    assertPublicEvidence(lostRequest);
    const lostSeq = repairedSeq + 1;
    const lostInvocation = 401;
    const socket = agent.session.socket;
    const lostReceive = receiveMcp(socket, 401);
    socket.pause();
    expect(socket.isPaused()).toBe(true);
    sendToolCall(
      socket,
      401,
      "source_edit",
      sourceArguments(agent, "source_edit", lostRequest, lostInvocation),
      lostInvocation,
      agent.conversation,
    );
    expect(socket.isPaused()).toBe(true);
    const lostAccepted = await waitForAcceptedSeq(found, lostSeq);
    expect(socket.isPaused()).toBe(true);
    const hold = await Promise.race([
      lostReceive.then(
        () => "delivered" as const,
        () => "closed" as const,
      ),
      Promise.resolve("held" as const),
    ]);
    expect(hold).toBe("held");
    // Source save and browser delivery are separate. Check the exact on-disk
    // successor after source synchronization reaches its actual accepted head.
    await waitUntil("lost-response source synchronized", async () => {
      const status = await inspect(found);
      return status.sourceSynchronization.kind === "synchronized" &&
        status.sourceSynchronization.acceptedHead.seq === lostSeq
        ? status
        : undefined;
    });
    expect(socket.isPaused()).toBe(true);
    const lostSource = repairedSource.replace("Nothing left", "All done");
    expect(await readFile(join(projectPath, HOME_PAGE_PATH), "utf8")).toBe(lostSource);
    const lostFactsAtAccept = publicControlFacts(lostAccepted);
    await closeAgent(agent);
    await expect(lostReceive).rejects.toThrow(/socket closed before a frame arrived/u);
    await waitForAgentNone(found);
    agent = await attachAgent(found, LOST_RESPONSE_CONVERSATION);
    const replayed = await applyReplace(found, agent, 402, lostRequest, lostInvocation);
    assertPublicEvidence(replayed);
    acceptedPatch(replayed, lostSeq);
    expect(replayed).toMatchObject({ revision: 1, status: "saved", draft: { dirty: false } });
    expect(await readFile(join(projectPath, HOME_PAGE_PATH), "utf8")).toBe(lostSource);
    // The served head is part of the condition, not just "something is
    // served": the accepted head reaches `lostSeq` before delivery does, and
    // an unpinned predicate matches while the browser still holds the prior
    // publication, which then fails the module-bytes assertion below.
    const afterReplay = await waitUntil("lost-response successor served once", async () => {
      const status = await inspect(found);
      return status.session.kind === "accepted" &&
        status.session.head.seq === lostSeq &&
        status.sourceSynchronization.kind === "synchronized" &&
        status.application.kind === "active" &&
        status.application.acceptedHead.seq === lostSeq &&
        status.promotion.kind === "served" &&
        status.promotion.availability === "active" &&
        status.promotion.acceptedHead.seq === lostSeq
        ? status
        : undefined;
    });
    expect(afterReplay.session).toMatchObject({ kind: "accepted", head: { seq: lostSeq } });
    if (afterReplay.application.kind !== "active" || afterReplay.promotion.kind !== "served") {
      throw new Error(
        `lost-response successor has no browser authority: ${JSON.stringify(afterReplay)}`,
      );
    }
    const lostFacts = publicControlFacts(afterReplay);
    expect(lostFacts.session).toEqual({ kind: "accepted", seq: lostSeq });
    expect(lostFacts.session.seq).toBe(lostFactsAtAccept.session.seq);
    const lostPublished = await reader.fetchPublishedProject(browserUrl);
    expect(lostPublished.versionId).toBe(afterReplay.application.versionId);
    expect(lostPublished.publicationRef).toBe(afterReplay.application.publicationRef);
    expect(lostPublished.moduleBytes.toString("utf8")).toContain("All done");
    const lostBrowser = await observeFallback(browserUrl, "All done");
    expect(lostBrowser).toEqual(emptyTodo("All done"));

    await closeAgent(agent);
    await closeService(service);
  });
});
