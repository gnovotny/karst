/**
 * Router declarations over `"use server"` sources the interpreted default serves, written by
 * `source_edit` on a real runtime and called through the browser gateway as a page calls them:
 * an `action` and a `query` over one `const` server arrow (BUGS #1456, refused KST_AUTHORING_COORDINATION_FAILED "0
 * operation rows" before), and an `action` and a `query` over inline `"use server"` arrows (BUGS
 * #1457, refused KST_CLIENT_COMPILE_FAILED "cross-host binding is not admitted" before).
 */
import { rm } from "node:fs/promises";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { decodeNativeSolidDataOperations } from "@karst/atlas";
import { PROJECT_BROWSER_CLIENT_HEADER } from "@karst/browser-shell/project-browser-protocol";
import { encodeTransportTuple } from "@karst/server-operation";
import { retainedProjectPublicationFromAcceptedRevision } from "../src/publication-store.js";
import { acceptedServerArtifactOfPublishedFile } from "../src/publication-reader.js";
import { openAgent } from "./helpers/ephemeral-runtime.js";
import { browserClient, releaseHeaders } from "./helpers/program-lifecycle.js";
import { historySourcedFixture, startHistorySourcedRuntime } from "./history-sourced-fixture.js";

type Json = Record<string, any>;
const ROUTER = 'import { action, query } from "@solidjs/router";\n';
const ARROW = (body: string) =>
  `async (id: string): Promise<string> => {\n  "use server";\n  return ${body};\n}`;

describe("Router declarations over server arrows", () => {
  let fixture: Awaited<ReturnType<typeof historySourcedFixture>>;
  let started: Awaited<ReturnType<typeof startHistorySourcedRuntime>>;
  let agent: Awaited<ReturnType<typeof openAgent>>;
  let calls = 0;
  const write = (path: string, source: string): Promise<Json> =>
    agent.call(
      "source_edit",
      { target: { kind: "project" }, files: [{ kind: "write", path, source }] },
      0x4000 + ++calls,
    );
  /** The served release's server references declared in `path`. */
  const referencesOf = async (path: string) => {
    const session = started.runtime.session;
    if (session.kind !== "ready") throw new Error("No project session");
    const loaded = await session.acceptedHistory.loadAcceptedRevision(
      session.acceptedSnapshot().accepted,
    );
    if (loaded.kind !== "loaded" || loaded.material.deliveryIntent === undefined)
      throw new Error(JSON.stringify(loaded));
    const publication = await retainedProjectPublicationFromAcceptedRevision({
      loaded,
      intent: loaded.material.deliveryIntent,
    });
    const file = publication.material.files.find((row) => row.role === "server-artifact")!;
    const artifact = acceptedServerArtifactOfPublishedFile(file, publication.material.files);
    return decodeNativeSolidDataOperations(
      artifact.nativeSolidDataOperations!,
    ).serverReferences.filter((row) => row.modulePath === path);
  };
  /** The answer of one reference to `args`: POST for an operation, GET for a query. */
  const invoke = async (
    reference: { readonly serverReferenceId: string; readonly transport: string },
    args: readonly unknown[],
  ): Promise<unknown> => {
    const base = started.runtime.browserUrl;
    const client = await browserClient(base);
    const headers = {
      origin: new URL(base).origin,
      [PROJECT_BROWSER_CLIENT_HEADER]: client.clientId,
      ...releaseHeaders(client.current),
    };
    const at = `/_server/data/${encodeURIComponent(reference.serverReferenceId)}`;
    let response: Response;
    if (reference.transport === "query") {
      const query = `?args=${encodeURIComponent(JSON.stringify(args))}`;
      response = await fetch(new URL(at + query, base), { headers });
    } else {
      const encoded = encodeTransportTuple(args);
      if (!encoded.ok) throw new Error(encoded.failure.reason);
      response = await fetch(new URL(at, base), {
        method: "POST",
        headers: {
          ...headers,
          "content-type": "application/json",
          "x-server-function-format": "8",
          "x-server-function-instance": `server-function:${++calls}`,
        },
        body: encoded.encoded.slice(encoded.encoded.indexOf("\n") + 1),
      });
    }
    const text = await response.text();
    expect(response.status, text).toBe(200);
    const body = JSON.parse(text) as unknown;
    return reference.transport === "query" ? (body as { value: unknown }).value : body;
  };

  beforeAll(async () => {
    fixture = await historySourcedFixture({ opening: true, protocols: ["source-edit"] });
    started = await startHistorySourcedRuntime(fixture);
    agent = await openAgent(fixture.project);
  }, 300_000);
  afterAll(async () => {
    agent?.close();
    await started?.service.close();
    if (fixture !== undefined) await rm(fixture.root, { recursive: true, force: true });
  }, 120_000);

  // An inline source of a query is an operation too when an action names it: both declarations
  // call the one callable, through its operation and its query reference.
  test("an action and a query over one server arrow declared beside them save and serve it", async () => {
    const path = `src/shared-${calls}.ts`;
    const saved = await write(
      path,
      `${ROUTER}const fetchX = ${ARROW('"x:" + id')};\n` +
        `export const saveX = action(fetchX, "saveX${calls}");\n` +
        `export const getX = query(fetchX, "getX${calls}");\n`,
    );
    expect(saved.status, JSON.stringify(saved)).toBe("saved");
    const references = await referencesOf(path);
    expect(references.map((row) => row.transport).sort()).toEqual(["operation", "query"]);
    expect(new Set(references.map((row) => row.callableId)).size).toBe(1);
    for (const reference of references) expect(await invoke(reference, ["a"])).toBe("x:a");
  }, 120_000);

  // An imported query source is a GET function; only a plain server function is an action source.
  test("an action over an imported GET function refuses KST_UNSUPPORTED_SOURCE_FORM; its query serves", async () => {
    const fetchX = "src/fetch-x.ts";
    expect(
      (
        await write(
          fetchX,
          `import { GET } from "@solidjs/web/server-functions";\nexport const fetchX = GET(${ARROW('"x:" + id')});\n`,
        )
      ).status,
    ).toBe("saved");
    const refused = await write(
      `src/shared-act-${calls}.ts`,
      `${ROUTER}import { fetchX } from "./fetch-x";\nexport const saveX = action(fetchX, "saveX${calls}");\n`,
    );
    expect(refused.diagnostics).toMatchObject([
      { code: "KST_UNSUPPORTED_SOURCE_FORM", fault: "user" },
    ]);
    await agent.call("discard_draft", { target: { kind: "project" } }, 0x4000 + ++calls);
    const saved = await write(
      `src/shared-get-${calls}.ts`,
      `${ROUTER}import { fetchX } from "./fetch-x";\nexport const getX = query(fetchX, "getX${calls}");\n`,
    );
    expect(saved.status, JSON.stringify(saved)).toBe("saved");
    const references = await referencesOf(fetchX);
    expect(references.map((row) => row.transport)).toEqual(["query"]);
    expect(await invoke(references[0]!, ["a"])).toBe("x:a");
  }, 120_000);

  // Equal declarations share a content id; each module's source keeps its own operation row.
  test("equal server functions in two modules each serve their own query and direct call", async () => {
    const load = `export async function load(id: string): Promise<string> {\n  "use server";\n  return "load:" + id;\n}\n`;
    for (const [path, source] of [
      ["src/equal-a.ts", `${ROUTER}${load}export const readA = query(load, "readA");\n`],
      ["src/equal-b.ts", `${ROUTER}${load}export const readB = query(load, "readB");\n`],
      [
        "src/equal-c.tsx",
        `${load}export function Call() {\n  return <button onClick={() => load("x")}>x</button>;\n}\n`,
      ],
    ] as const) {
      const saved = await write(path, source);
      expect(saved.status, JSON.stringify(saved)).toBe("saved");
      const references = await referencesOf(path);
      expect(references.map((row) => row.callableId)).toEqual([`${path}#load`]);
      expect(await invoke(references[0]!, ["a"])).toBe("load:a");
    }
  }, 120_000);

  test("an action and a query over inline server arrows save and serve them", async () => {
    const path = "src/inline.ts";
    const saved = await write(
      path,
      `${ROUTER}\nexport const saveY = action(${ARROW('"save:" + id')}, "saveY");\n` +
        `export const getY = query(${ARROW('"get:" + id')}, "getY");\n`,
    );
    expect(saved.status, JSON.stringify(saved)).toBe("saved");
    const references = await referencesOf(path);
    const answers = await Promise.all(
      references.map(async (row) => [row.transport, await invoke(row, ["a"])]),
    );
    expect(answers.sort()).toEqual([
      ["operation", "save:a"],
      ["query", "get:a"],
    ]);
  }, 120_000);

  // A component's action declaration is an unsupported server form on the interpreted client.
  test("an inline-source action in a component body refuses with the user's KST_EXECUTION_PROFILE_UNSUPPORTED", async () => {
    const refused = await write(
      "src/routes/component-action.tsx",
      'import { action, useAction } from "@solidjs/router";\n\n' +
        "export default function Page() {\n" +
        `  const add = action(${ARROW('"add:" + id')}, "addInPage");\n` +
        '  const run = useAction(add);\n  return <button onClick={() => run("x")}>Go</button>;\n}\n',
    );
    expect(refused.diagnostics).toMatchObject([
      {
        code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
        fault: "user",
        repair: {
          params: {
            reason: "unsupported-server-form",
            replacement: "declare-action-at-module-scope",
          },
        },
      },
    ]);
    await agent.call("discard_draft", { target: { kind: "project" } }, 0x4000 + ++calls);
  }, 120_000);

  // An inline Router action in a component is unmanaged, as an inline `query(...)` is: Router's own
  // action over its source's plain operation reference, which a direct call would also mint. Its
  // source may be imported (named, keyed, through a namespace) or an inline server arrow.
  test("an inline Router action in a component saves and its source serves as a plain operation", async () => {
    const server = "src/due-ops.ts";
    const page = "src/routes/inline-action.tsx";
    expect(
      (
        await write(
          server,
          `export async function setDue(id: string): Promise<string> {\n  "use server";\n  return "due:" + id;\n}\n`,
        )
      ).status,
    ).toBe("saved");
    const named = 'import { action, useAction, useSubmissions } from "@solidjs/router";\n';
    const namespace = 'import * as Router from "@solidjs/router";\n';
    for (const [imports, body, path, answer] of [
      [named, "  const run = useAction(action(setDue));\n", server, "due:a"],
      [named, '  const run = useAction(action(setDue, "setDueInPage"));\n', server, "due:a"],
      [namespace, "  const run = Router.useAction(Router.action(setDue));\n", server, "due:a"],
      [
        named,
        "  const pending = useSubmissions(action(setDue));\n  const run = (id: string) => pending.length + id;\n",
        server,
        "due:a",
      ],
      [named, `  const run = useAction(action(${ARROW('"inline:" + id')}));\n`, page, "inline:a"],
    ]) {
      const saved = await write(
        page,
        `${imports}import { setDue } from "../due-ops";\n\n` +
          `export default function Page() {\n${body}` +
          '  return <button onClick={() => run("x")}>Go</button>;\n}\n',
      );
      expect(saved.status, `${body}${JSON.stringify(saved.diagnostics)}`).toBe("saved");
      const references = await referencesOf(path);
      expect(
        references.map((row) => row.transport),
        body,
      ).toEqual(["operation"]);
      expect(await invoke(references[0]!, ["a"])).toBe(answer);
      await agent.call("discard_draft", { target: { kind: "project" } }, 0x4000 + ++calls);
    }
    // At module level too, beside a managed declaration over the same source (its record is an
    // action, not a server reference): the inline action adds the plain operation.
    const both = await write(
      page,
      `${named}import { setDue } from "../due-ops";\n\n` +
        "export const managed = action(setDue);\nconst ops = { run: action(setDue) };\n\n" +
        "export default function Page() {\n  const run = useAction(ops.run);\n" +
        '  return <button onClick={() => run("x")}>Go</button>;\n}\n',
    );
    expect(both.status, JSON.stringify(both.diagnostics)).toBe("saved");
    const [operation, ...others] = await referencesOf(server);
    expect([operation?.transport, others]).toEqual(["operation", []]);
    expect(await invoke(operation!, ["b"])).toBe("due:b");
    await agent.call("discard_draft", { target: { kind: "project" } }, 0x4000 + ++calls);
  }, 300_000);

  // Solid's own `action(function* ...)` (a `CoreActionDecl`) is client code with no Karst binding:
  // it saves at module level and in a component, with the `yield` positions Solid's idiom uses,
  // and the server function it yields stays a plain operation.
  test("a solid-js core action at module level and in a component saves; its server call serves", async () => {
    const server = "src/task-ops.ts";
    const added = await write(
      server,
      `export async function addTask(title: string): Promise<string> {\n  "use server";\n  return "task:" + title;\n}\n`,
    );
    expect(["saved", "unchanged"]).toContain(added.status);
    const saved = await write(
      "src/routes/core-action.tsx",
      'import { action, createOptimistic } from "solid-js";\nimport { addTask } from "../task-ops";\n\n' +
        "const add = action(function* (title: string) {\n  const first = yield addTask(title);\n  return yield addTask(first);\n});\n\n" +
        "export default function Page() {\n  const [saving, setSaving] = createOptimistic(false);\n" +
        "  const addTodo = action(function* (todo: string) {\n    setSaving(true);\n    yield addTask(todo);\n  });\n" +
        '  return (\n    <div>\n      <button onClick={() => add("a")}>Add</button>\n' +
        '      <button onClick={() => addTodo("b")}>{saving() ? "Saving" : "Save"}</button>\n    </div>\n  );\n}\n',
    );
    expect(saved.status, JSON.stringify(saved.diagnostics)).toBe("saved");
    const references = await referencesOf(server);
    expect(references.map((row) => row.transport)).toEqual(["operation"]);
    expect(await invoke(references[0]!, ["a"])).toBe("task:a");
    await agent.call("discard_draft", { target: { kind: "project" } }, 0x4000 + ++calls);
    // An inline `"use server"` function the generator calls is an ordinary inline site: it saves and
    // serves as a plain operation of the page.
    const page = "src/routes/core-inline.tsx";
    const inline = await write(
      page,
      'import { action } from "solid-js";\n\n' +
        `const add = action(function* (title: string) {\n  return yield (${ARROW('"in:" + id')})(title);\n});\n\n` +
        'export default function Page() {\n  return <button onClick={() => add("a")}>Add</button>;\n}\n',
    );
    expect(inline.status, JSON.stringify(inline.diagnostics)).toBe("saved");
    const inlineReferences = await referencesOf(page);
    expect(inlineReferences.map((row) => row.transport)).toEqual(["operation"]);
    expect(await invoke(inlineReferences[0]!, ["a"])).toBe("in:a");
    await agent.call("discard_draft", { target: { kind: "project" } }, 0x4000 + ++calls);
  }, 120_000);

  // A Router action declared in a component body would be a managed action per component, which an
  // application client does not bind: a user refusal, never the system fault
  // KST_CLIENT_COMPILE_FAILED. So is an optimistic wrapper over an inline action, whose
  // predictions no managed dispatch would apply.
  test("a component-body action declaration and an inline optimistic action refuse as user faults", async () => {
    const server = await write(
      "src/due-ops.ts",
      `export async function setDue(id: string): Promise<string> {\n  "use server";\n  return "due:" + id;\n}\n`,
    );
    expect(["saved", "unchanged"]).toContain(server.status);
    const imports =
      'import { action, useAction } from "@solidjs/router";\nimport { withOptimism } from "karst/reactive-data";\nimport { setDue } from "../due-ops";\n\n';
    for (const [body, expected] of [
      [
        "  const due = action(setDue);\n  const run = useAction(due);\n",
        {
          code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
          fault: "user",
          repair: {
            params: {
              reason: "unsupported-server-form",
              replacement: "declare-action-at-module-scope",
            },
          },
        },
      ],
      [
        "  const run = useAction(withOptimism(action(setDue), { updates: [] }));\n",
        { code: "KST_OPTIMISTIC_MAPPING_UNSUPPORTED", fault: "user" },
      ],
    ] as const) {
      const refused = await write(
        "src/routes/component-action-refused.tsx",
        `${imports}export default function Page() {\n${body}` +
          '  return <button onClick={() => run("x")}>Go</button>;\n}\n',
      );
      expect(refused.diagnostics, body).toMatchObject([expected]);
      await agent.call("discard_draft", { target: { kind: "project" } }, 0x4000 + ++calls);
    }
  }, 240_000);
});
