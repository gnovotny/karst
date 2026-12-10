/**
 * A live query refreshes from the tables its runs read at the database chokepoint, kept per query
 * callable for as long as the Worker's module state: a real project runtime per database, real
 * gateway GETs, refresh streams and server-function writes, and an interpreted edit applied in place.
 */
import { decodeNativeSolidDataOperations } from "@karst/atlas";
import { decodeOperationResult, encodeTransportTuple } from "@karst/server-operation";
import { afterAll, describe, expect, it } from "vitest";

import { PROJECT_BROWSER_CLIENT_HEADER } from "@karst/browser-shell/project-browser-protocol";
import { retainedProjectPublicationFromAcceptedRevision } from "../src/publication-store.js";
import { libraryTemplateRecords } from "@karst/catalog/template-tables";
import { fillTemplate } from "@karst/nf-transform";
import { loadLibraryTemplatesV1, type LibraryTemplateRecordV1 } from "../src/library-templates.js";
import { filledModuleText } from "./helpers/filled-module.js";
import { acceptedServerArtifactOfPublishedFile } from "../src/publication-reader.js";
import {
  browserClient,
  cleanupLifecycle,
  lifecycleFixture,
  releaseHeaders,
  startRuntime,
  submitSource,
  waitForServed,
  type Client,
  type Lane,
  type Selector,
} from "./helpers/program-lifecycle.js";

/** The wake after a commit settles well within one poll interval (1,000 ms) more. */
const QUIET_MS = 1_500;

/** Interpreted server code, so an edit of a query updates the running instance in place. */
const configuration = (effectsAnalysis: boolean) => ({
  data: { database: { kind: "sqlite" } },
  execution: { defaultExecutor: "interpreter", interpreterProfile: "relaxed" },
  agent: { protocols: ["source-edit"] },
  ...(effectsAnalysis ? {} : { admission: { effectsAnalysis: false } }),
});

/** `sort` is the comparator of the cached query: an edit of it bumps the query's version. */
const data = (sort: string) => `import { GET } from "@solidjs/web/server-functions";
import { create, find } from "karst/db";
const cache = new Map<string, readonly string[]>();
export const cachedTasks = GET(async (): Promise<{ titles: string[]; cached: boolean }> => {
  "use server";
  const hit = cache.get("tasks");
  if (hit !== undefined) return { titles: [...hit], cached: true };
  const rows = await find({ collection: "task", select: { title: true }, limit: null });
  const titles = rows.map((row) => row.title ?? "").sort(${sort});
  cache.set("tasks", titles);
  return { titles, cached: false };
});
export const branching = GET(async (): Promise<number> => {
  "use server";
  const tasks = await find({ collection: "task", select: { id: true }, limit: null });
  if (tasks.length === 0) return 0;
  const audits = await find({ collection: "audit", select: { id: true }, limit: null });
  return tasks.length + audits.length;
});
export async function addTask(title: string): Promise<boolean> {
  "use server";
  cache.clear();
  await create({ collection: "task", data: { title } });
  return true;
}
export async function addAudit(label: string): Promise<boolean> {
  "use server";
  await create({ collection: "audit", data: { label } });
  return true;
}
`;

const SCHEMA = `import { collection } from "karst/db";
export const Task = collection("task", { title: { type: "text", required: true } });
export const Audit = collection("audit", { label: { type: "text", required: true } });
`;

const SOURCES = {
  "src/schema.ts": SCHEMA,
  "src/data.ts": data(""),
  "src/app.tsx": `import { query } from "@solidjs/router";
import { withLiveRefresh } from "karst/reactive-data";
import { createMemo } from "solid-js";
import { addAudit, addTask, branching, cachedTasks } from "./data";
const cached = withLiveRefresh(query(cachedTasks, "cached"));
const branch = withLiveRefresh(query(branching, "branch"));
export default function App() {
  const rows = createMemo(() => cached());
  const count = createMemo(() => branch());
  return <main><button onClick={() => { void addTask("t"); void addAudit("a"); }}>add</button><p>{JSON.stringify(rows())}{count()}</p></main>;
}
`,
};

/**
 * A Drizzle `sql` fragment with an interpolated column: an ES module server, since the interpreter
 * has no tagged templates (KST_EXECUTION_PROFILE_UNSUPPORTED), on PGlite, since SQLite admits no SQL (KST_SQL_ON_SQLITE_PROJECT).
 */
const FRAGMENT_SOURCES = {
  "src/schema.ts": SCHEMA,
  "src/data.ts": `import { GET } from "@solidjs/web/server-functions";
import { sql } from "drizzle-orm";
import { create, drizzle } from "karst/db";
import { task } from "karst/db/schema";
export const fragment = GET(async (title: string): Promise<number> => {
  "use server";
  const rows = await drizzle.select({ id: task.id }).from(task).where(sql\`trim(\${task.title}) = \${title}\`);
  return rows.length;
});
export async function addAudit(label: string): Promise<boolean> {
  "use server";
  await create({ collection: "audit", data: { label } });
  return true;
}
`,
  "src/app.tsx": `import { query } from "@solidjs/router";
import { withLiveRefresh } from "karst/reactive-data";
import { createMemo } from "solid-js";
import { addAudit, fragment } from "./data";
const matching = withLiveRefresh(query(fragment, "fragment"));
export default function App() {
  const matched = createMemo(() => matching("x"));
  return <main><button onClick={() => { void addAudit("a"); }}>add</button><p>{matched()}</p></main>;
}
`,
};

/** A filled RecordList: its loader checks the filter bar's `where` with `filterBarWhere` before reading. */
const LIST = fillTemplate(
  loadLibraryTemplatesV1(
    libraryTemplateRecords() as readonly LibraryTemplateRecordV1[],
  ).templates.get("RecordList")!.table,
  {
    collection: { kind: "literal", value: "task" },
    titleField: { kind: "field-path", path: ["title"] },
    presentation: { kind: "literal", value: "table" },
  },
  { program: null, instanceKey: "listed" },
);
const helperSources = async () => {
  if (LIST.kind !== "filled") throw new Error(JSON.stringify(LIST));
  return {
    "src/schema.ts": SCHEMA,
    "src/data.ts": `"use server";
import { create } from "karst/db";
export async function addTask(title: string): Promise<boolean> {
  await create({ collection: "task", data: { title } });
  return true;
}
`,
    "src/list.tsx": await filledModuleText(LIST, "src/list.tsx"),
    "src/app.tsx": `import { addTask } from "./data";
import { ${LIST.name} as List } from "./list";
export default function App() {
  return <main><button onClick={() => void addTask("t")}>add</button><List /></main>;
}
`,
  };
};

type Frame = { readonly type: string };

async function waitFor(check: () => boolean, what: string, timeoutMs = 15_000): Promise<void> {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > timeoutMs) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

/** The served project's server references by export name, and gateway calls of them. */
async function served(lane: Lane, selector: Selector, client: Client) {
  const loaded = await lane.history.loadAcceptedRevision(selector);
  if (loaded.kind !== "loaded" || loaded.material.deliveryIntent === undefined) {
    throw new Error(JSON.stringify(loaded));
  }
  const publication = await retainedProjectPublicationFromAcceptedRevision({
    loaded,
    intent: loaded.material.deliveryIntent,
  });
  const serverFile = publication.material.files.find((file) => file.role === "server-artifact")!;
  const artifact = acceptedServerArtifactOfPublishedFile(serverFile, publication.material.files);
  const { serverReferences: references, queries } = decodeNativeSolidDataOperations(
    artifact.nativeSolidDataOperations!,
  );
  const base = lane.runtime.browserUrl;
  const headers = () => ({
    origin: new URL(base).origin,
    [PROJECT_BROWSER_CLIENT_HEADER]: client.clientId,
    ...releaseHeaders(client.current),
  });
  const referenceOf = (name: string, transport: "query" | "operation") => {
    // An inline server function has no export name; `inline` names the module's one such query.
    const reference = references.find(
      (row) =>
        row.transport === transport &&
        (row.exportName === name || (name === "inline" && row.exportName.startsWith("_$server_"))),
    );
    if (reference === undefined) throw new Error(`no ${transport} reference ${name}`);
    return reference.serverReferenceId;
  };
  let instance = 0;
  /** A server-function write, as a page's call sends it. */
  const write = async (name: string, args: readonly unknown[]) => {
    const encoded = encodeTransportTuple(args);
    if (!encoded.ok) throw new Error(encoded.failure.reason);
    instance += 1;
    const response = await fetch(
      new URL(`/_server/data/${encodeURIComponent(referenceOf(name, "operation"))}`, base),
      {
        method: "POST",
        headers: {
          ...headers(),
          "content-type": "application/json",
          "x-server-function-format": "8",
          "x-server-function-instance": `server-function:${instance}`,
        },
        body: encoded.encoded.slice(encoded.encoded.indexOf("\n") + 1),
      },
    );
    const text = await response.text();
    expect(response.status, text).toBe(200);
  };
  /** A query GET: its status and body. */
  const get = async (name: string, args: readonly unknown[]) => {
    const response = await fetch(
      new URL(
        `/_server/data/${encodeURIComponent(referenceOf(name, "query"))}?args=${encodeURIComponent(JSON.stringify(args))}`,
        base,
      ),
      { headers: headers() },
    );
    return { response, text: await response.text() };
  };
  /** A live query read: its value and refresh binding. */
  const read = async (name: string, args: readonly unknown[] = []) => {
    const { response, text } = await get(name, args);
    expect(response.status, text).toBe(200);
    const binding = response.headers.get("x-karst-query-binding");
    if (binding === null) throw new Error(`${name} answered without a refresh binding`);
    // A value JSON cannot carry (an `undefined` member, a Date) answers in the operation codec.
    const decoded = text.startsWith("{")
      ? { ok: true, value: JSON.parse(text) }
      : decodeOperationResult(text);
    if (!decoded.ok) throw new Error(`${name} answered undecodable ${text}`);
    return { value: (decoded.value as { readonly value: unknown }).value, binding };
  };
  const streams: AbortController[] = [];
  /** One refresh stream for `binding`, open once it is `ready`. */
  const attach = async (binding: string) => {
    const controller = new AbortController();
    streams.push(controller);
    const frames: Frame[] = [];
    let failure: unknown;
    void (async () => {
      const response = await fetch(new URL("/_server/query-refresh", base), {
        method: "POST",
        headers: { ...headers(), "content-type": "application/json" },
        body: JSON.stringify({ bindings: [binding] }),
        signal: controller.signal,
      });
      if (response.status !== 200 || response.body === null) {
        throw new Error(`refresh attach failed (${response.status}): ${await response.text()}`);
      }
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let pending = "";
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        pending += decoder.decode(chunk.value, { stream: true });
        const lines = pending.split("\n");
        pending = lines.pop()!;
        for (const line of lines) {
          if (line.trim().length > 0) frames.push((JSON.parse(line) as { event: Frame }).event);
        }
      }
    })().catch((error: unknown) => {
      if (!controller.signal.aborted) failure = error;
    });
    await waitFor(() => failure !== undefined || frames.length > 0, "the attach frame");
    if (failure !== undefined) throw failure;
    expect(frames).toEqual([expect.objectContaining({ type: "ready" })]);
    return {
      refreshed: () => frames.some((frame) => frame.type === "refresh"),
      refresh: () => waitFor(() => frames.some((frame) => frame.type === "refresh"), "a refresh"),
    };
  };
  /** The version of the one live query `name` sources: a refresh binding's query identity. */
  const queryVersionOf = (name: string) => {
    const source = referenceOf(name, "query");
    const rows = queries.filter((row) => row.sourceServerReferenceId === source);
    expect(rows).toHaveLength(1);
    return rows[0]!.queryVersion;
  };
  return {
    effectsAnalysis: artifact.effectsAnalysis,
    queryVersionOf,
    write,
    get,
    read,
    attach,
    close: () => {
      for (const stream of streams.splice(0)) stream.abort();
    },
  };
}

// Off mode publishes the same project with other operation versions (reference reach) and the open
// authority on every route; the refresh dependency comes from the same run-time reads.
describe.each([true, false])("live query reads, effects analysis %s", (effectsAnalysis) => {
  let lane: Lane;
  let client: Client;
  let project: Awaited<ReturnType<typeof served>>;
  const dispositions: string[] = [];

  afterAll(async () => {
    project?.close();
    await cleanupLifecycle();
  }, 120_000);

  it("publishes the project", async () => {
    lane = await startRuntime(await lifecycleFixture(SOURCES, configuration(effectsAnalysis)), {
      onRuntimeSuccessorActivated: (disposition, reset) =>
        dispositions.push(reset === undefined ? disposition : `${disposition} ${reset.reason}`),
    });
    const selector = await waitForServed(lane, 0);
    client = await browserClient(lane.runtime.browserUrl);
    project = await served(lane, selector, client);
    expect(project.effectsAnalysis).toBe(effectsAnalysis ? undefined : false);
  }, 180_000);

  it("refreshes each query only on writes to tables its runs read", async () => {
    const branch = await project.read("branching");
    expect(branch.value).toBe(0);
    expect((await project.read("cachedTasks")).value).toEqual({ titles: [], cached: false });
    // Served from the author's cache: this run reads nothing.
    const cached = await project.read("cachedTasks");
    expect(cached.value).toEqual({ titles: [], cached: true });
    const streams = {
      branch: await project.attach(branch.binding),
      cached: await project.attach(cached.binding),
    };

    // A write to a table neither query's runs read re-runs nothing.
    await project.write("addAudit", ["first"]);
    await new Promise((resolve) => setTimeout(resolve, QUIET_MS));
    expect(streams.branch.refreshed()).toBe(false);
    expect(streams.cached.refreshed()).toBe(false);

    // The cached run keeps the first run's `task`; another function clears the cache and writes.
    await project.write("addTask", ["one"]);
    await streams.branch.refresh();
    await streams.cached.refresh();

    // With a task the query takes its other branch, which reads `audit` too.
    const taken = await project.read("branching");
    expect(taken.value).toBe(2);
    const audited = await project.attach(taken.binding);
    await project.write("addAudit", ["second"]);
    await audited.refresh();
  }, 60_000);

  it("keeps a query's reads across an edit that keeps the Worker's module state", async () => {
    // The previous case cleared the cache; this run reads `task` and fills it again.
    expect((await project.read("cachedTasks")).value).toEqual({ titles: ["one"], cached: false });
    const before = project.queryVersionOf("cachedTasks");

    const selector = await submitSource(lane, "edit cachedTasks", {
      "src/data.ts": data("(left, right) => left.localeCompare(right)"),
    });
    await waitForServed(lane, 1);
    // The interpreter instance kept its unchanged module cells, the cache among them.
    expect(dispositions).toEqual(["updated"]);
    await client.refresh();
    project.close();
    project = await served(lane, selector, client);
    expect(project.queryVersionOf("cachedTasks")).not.toBe(before);

    // The new version is served from the cache the old one filled, so this run reads nothing.
    const cached = await project.read("cachedTasks");
    expect(cached.value).toEqual({ titles: ["one"], cached: true });
    const stream = await project.attach(cached.binding);
    await project.write("addAudit", ["third"]);
    await new Promise((resolve) => setTimeout(resolve, QUIET_MS));
    expect(stream.refreshed()).toBe(false);
    await project.write("addTask", ["two"]);
    await stream.refresh();
  }, 180_000);
});

describe("a live query with an interpolated sql fragment on pglite", () => {
  afterAll(cleanupLifecycle, 120_000);

  it("re-runs on a write to any table", async () => {
    const lane = await startRuntime(
      await lifecycleFixture(FRAGMENT_SOURCES, {
        data: { database: { kind: "pglite" } },
        execution: { defaultExecutor: { client: "interpreter", server: "esm" } },
      }),
    );
    const selector = await waitForServed(lane, 0);
    const project = await served(lane, selector, await browserClient(lane.runtime.browserUrl));
    try {
      const fragment = await project.read("fragment", ["x"]);
      expect(fragment.value).toBe(0);
      const stream = await project.attach(fragment.binding);
      // It reads `task` and `db.*`; `audit` is a table it never names.
      await project.write("addAudit", ["first"]);
      await stream.refresh();
    } finally {
      project.close();
    }
  }, 180_000);
});

// K2 and K3 of the catalog helpers plan, on the filled RecordList (helpers S2): a call into foreign
// code with plain data keeps the loader a live query, and the helper's coded refusal reaches the
// caller, on either server executor.
describe.each(["interpreter", "esm"] as const)(
  "a live query that calls a catalog helper, %s server",
  (server) => {
    afterAll(cleanupLifecycle, 120_000);

    it("is served as a query, refreshes on a write to its table, and passes the helper's refusal on", async () => {
      const lane = await startRuntime(
        await lifecycleFixture(
          await helperSources(),
          {
            data: { database: { kind: "sqlite" } },
            execution: {
              defaultExecutor: { client: "interpreter", server },
              interpreterProfile: "relaxed",
            },
          },
          [],
          // The list imports RecordListView and recordHref: the checker reads the built catalog.
          { builtCatalog: true },
        ),
      );
      const selector = await waitForServed(lane, 0);
      const project = await served(lane, selector, await browserClient(lane.runtime.browserUrl));
      try {
        // The list's loader takes the search text and the bar's filters; it answers its rows and,
        // while the bar filters, the count without them.
        const empty = await project.read("inline", ["", {}]);
        expect(empty.value).toEqual({ rows: [] });
        const stream = await project.attach(empty.binding);
        await project.write("addTask", ["one"]);
        await stream.refresh();
        const filtered = await project.read("inline", [
          "",
          { and: [{ title: { in: ["one", "two"] } }] },
        ]);
        expect(filtered.value).toMatchObject({ rows: [{ title: "one" }], total: 1 });

        // Not the bar's shape: the helper throws before find, and its coded error is the answer.
        const refused = await project.get("inline", ["", { title: { equals: "one" } }]);
        expect(refused.response.status, refused.text).toBe(400);
        expect(JSON.parse(refused.text)).toMatchObject({
          code: "KST_COLLECTION_OPERATION_INVALID",
          fault: "user",
          repair: { params: { reason: "invalid-filter", path: "filters" } },
        });
      } finally {
        project.close();
      }
    }, 180_000);
  },
);
