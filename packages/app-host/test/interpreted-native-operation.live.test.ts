import { DrizzleQueryError } from "drizzle-orm";
import { afterEach, expect, it } from "vitest";
import { entryBoundaryFailure } from "../src/nf-worker-runtime.js";
import { PROJECT_BROWSER_CLIENT_HEADER } from "../../browser-shell/src/project-browser-protocol.js";
import { decodeNativeSolidDataOperations } from "@karst/atlas";
import { encodeTransportTuple } from "@karst/server-operation";
import { retainedProjectPublicationFromAcceptedRevision } from "../../project-service/src/publication-store.js";
import { acceptedServerArtifactOfPublishedFile } from "../../project-service/src/publication-reader.js";
import {
  APP,
  SCHEMA,
  SERVER,
} from "../../project-service/test/helpers/interpreted-application-source.js";
import {
  browserClient,
  cleanupLifecycle,
  lifecycleFixture,
  releaseHeaders,
  startRuntime,
  submitSource,
  waitForServed,
} from "../../project-service/test/helpers/program-lifecycle.js";

afterEach(cleanupLifecycle, 120_000);

it("keeps a failed query's text out of the interpreted entry's authored throw", () => {
  const failed = new DrizzleQueryError("select * from t where secret = 'value'", ["value"]);
  expect(entryBoundaryFailure(failed)).toBe(failed);
  const cause = Object.assign(new Error("refused"), {
    code: "KST_FIELD_TYPE_MISMATCH",
    fault: "user",
  });
  const refused = new DrizzleQueryError("update t", undefined, cause);
  expect(entryBoundaryFailure(refused)).toBe(refused);
});

it("rolls back an interpreted action's database write when its handler throws", async () => {
  const failingServer = `${SERVER}
export async function addThenFail(title: string): Promise<string> {
  "use server";
  await create({ collection: "note", data: { title }, select: { id: true } });
  throw new Error("injected rollback");
}`;
  const failingApp = APP.replace(
    "listTitles, addTitle, echoTitle }",
    "listTitles, addTitle, echoTitle, addThenFail }",
  )
    .replace(
      'const add = action(addTitle, "application-add");',
      'const add = action(addTitle, "application-add"); const fail = action(addThenFail, "application-fail");',
    )
    .replace(
      "const run = useAction(add);",
      "const run = useAction(add); const failRun = useAction(fail);",
    )
    .replace(
      "</article>;",
      '<button id="application-rollback" onClick={() => failRun("rolled-back-title")}>rollback</button></article>;',
    );
  const fixture = await lifecycleFixture(
    { "src/app.tsx": failingApp, "src/notes.ts": failingServer, "src/schema.ts": SCHEMA },
    {
      execution: { defaultExecutor: "interpreter", interpreterProfile: "relaxed" },
      delivery: { ssr: false },
      agent: { protocols: ["source-edit"] },
    },
    ["@solidjs/router"],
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
  const serverFile = publication.material.files.find((file) => file.role === "server-artifact");
  if (serverFile === undefined) throw new Error("the selected server artifact is absent");
  const artifact = acceptedServerArtifactOfPublishedFile(serverFile, publication.material.files);
  if (artifact.nativeSolidDataOperations === undefined)
    throw new Error("native server references are absent");
  const references = decodeNativeSolidDataOperations(
    artifact.nativeSolidDataOperations,
  ).serverReferences;
  const reference = (name: string, transport: "operation" | "query") => {
    const selected = references.find(
      (row) => row.transport === transport && row.exportName === name,
    );
    if (selected === undefined) throw new Error(`the admitted ${name} reference is absent`);
    return selected.serverReferenceId;
  };
  const client = await browserClient(lane.runtime.browserUrl);
  const headers = {
    origin: new URL(lane.runtime.browserUrl).origin,
    [PROJECT_BROWSER_CLIENT_HEADER]: client.clientId,
    ...releaseHeaders(client.current),
  };
  const args = encodeTransportTuple(["rolled-back-title"]);
  if (!args.ok) throw new Error(args.failure.reason);
  const failed = await fetch(
    new URL(
      `/_server/data/${encodeURIComponent(reference("addThenFail", "operation"))}`,
      lane.runtime.browserUrl,
    ),
    {
      method: "POST",
      headers: {
        ...headers,
        "content-type": "application/json",
        "x-server-function-format": "8",
        "x-server-function-instance": "server-function:1",
      },
      body: args.encoded.slice(args.encoded.indexOf("\n") + 1),
    },
  );
  const failedBody = await failed.text();
  // An authored value escaping the interpreted entry uncaught is the user fault KST_UNCAUGHT_THROW.
  expect(failed.status, failedBody).toBe(400);
  expect(JSON.parse(failedBody)).toMatchObject({
    code: "KST_UNCAUGHT_THROW",
    fault: "user",
    thrown: "Error: injected rollback",
    repair: { id: "inspect-thrown-value" },
  });
  const queryArgs = encodeTransportTuple([]);
  if (!queryArgs.ok) throw new Error(queryArgs.failure.reason);
  const url = new URL(
    `/_server/data/${encodeURIComponent(reference("listTitles", "query"))}`,
    lane.runtime.browserUrl,
  );
  url.searchParams.set("args", queryArgs.encoded.slice(queryArgs.encoded.indexOf("\n") + 1));
  const read = await fetch(url, {
    headers: { ...headers, "x-server-function-instance": "server-function:2" },
  });
  const readBody = await read.text();
  expect(read.status, readBody).toBe(200);
  expect(JSON.parse(readBody)).toMatchObject({ value: [] });
}, 120_000);

it("keeps a refused write's diagnostic at the interpreted entry, as a compiled one does", async () => {
  const server = `${SERVER}
const absent = "00000000-0000-8000-8000-000000000000";
export async function wrongType(): Promise<boolean> {
  "use server";
  const data: any = { title: 5 };
  await update({ collection: "note", id: absent, data });
  return true;
}
export async function rewrapped(): Promise<boolean> {
  "use server";
  try {
    const data: any = { title: 5 };
    await update({ collection: "note", id: absent, data });
    return true;
  } catch (error) {
    throw new Error("could not save", { cause: error });
  }
}
export async function caught(): Promise<string> {
  "use server";
  try {
    const data: any = { title: 5 };
    await update({ collection: "note", id: absent, data });
    return "not refused";
  } catch (error) {
    return String((error as { cause?: { code?: string } }).cause?.code);
  }
}`.replace(/import \{([^}]*)\} from "karst\/db";/, (line, names) =>
    names.includes("update") ? line : `import {${names}, update } from "karst/db";`,
  );
  const app = APP.replace(
    "listTitles, addTitle, echoTitle }",
    "listTitles, addTitle, echoTitle, wrongType, rewrapped, caught }",
  )
    .replace(
      'const add = action(addTitle, "application-add");',
      'const add = action(addTitle, "application-add"); const a1 = action(wrongType, "application-wrong"); const a2 = action(rewrapped, "application-rewrapped"); const a3 = action(caught, "application-caught");',
    )
    .replace(
      "const run = useAction(add);",
      "const run = useAction(add); const r1 = useAction(a1); const r2 = useAction(a2); const r3 = useAction(a3);",
    )
    .replace(
      "</article>;",
      '<button id="w" onClick={() => { void r1(); void r2(); void r3(); }}>w</button></article>;',
    );
  const fixture = await lifecycleFixture(
    { "src/app.tsx": app, "src/notes.ts": server, "src/schema.ts": SCHEMA },
    {
      execution: { defaultExecutor: "interpreter", interpreterProfile: "relaxed" },
      delivery: { ssr: false },
      agent: { protocols: ["source-edit"] },
    },
    ["@solidjs/router"],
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
  const serverFile = publication.material.files.find((file) => file.role === "server-artifact");
  if (serverFile === undefined) throw new Error("the selected server artifact is absent");
  const artifact = acceptedServerArtifactOfPublishedFile(serverFile, publication.material.files);
  if (artifact.nativeSolidDataOperations === undefined)
    throw new Error("native server references are absent");
  const references = decodeNativeSolidDataOperations(
    artifact.nativeSolidDataOperations,
  ).serverReferences;
  const client = await browserClient(lane.runtime.browserUrl);
  const args = encodeTransportTuple([]);
  if (!args.ok) throw new Error(args.failure.reason);
  let instance = 0;
  const call = async (name: string) => {
    const reference = references.find(
      (row) => row.transport === "operation" && row.exportName === name,
    );
    if (reference === undefined) throw new Error(`the admitted ${name} reference is absent`);
    instance += 1;
    const answer = await fetch(
      new URL(
        `/_server/data/${encodeURIComponent(reference.serverReferenceId)}`,
        lane.runtime.browserUrl,
      ),
      {
        method: "POST",
        headers: {
          origin: new URL(lane.runtime.browserUrl).origin,
          [PROJECT_BROWSER_CLIENT_HEADER]: client.clientId,
          ...releaseHeaders(client.current),
          "content-type": "application/json",
          "x-server-function-format": "8",
          "x-server-function-instance": `server-function:${instance}`,
        },
        body: args.encoded.slice(args.encoded.indexOf("\n") + 1),
      },
    );
    return JSON.parse(await answer.text());
  };
  expect(await call("wrongType")).toEqual({
    ok: false,
    code: "KST_FIELD_TYPE_MISMATCH",
    fault: "user",
    message: 'KST_FIELD_TYPE_MISMATCH: field "title" expects a string',
    repair: {
      id: "correct-write-value",
      params: { entity: "note", field: "title", detail: 'field "title" expects a string' },
    },
  });
  // The author's own error around a refusal is the author's throw, whatever its cause holds.
  expect(await call("rewrapped")).toMatchObject({
    code: "KST_UNCAUGHT_THROW",
    fault: "user",
    thrown: "Error: could not save",
  });
  expect(await call("caught")).toBe("KST_FIELD_TYPE_MISMATCH");
}, 120_000);

it("executes interpreted calls and an action write, then updates in place on the same Worker a body-only query edit and saves that add and drop a query's source module", async () => {
  const fixture = await lifecycleFixture(
    { "src/app.tsx": APP, "src/notes.ts": SERVER, "src/schema.ts": SCHEMA },
    {
      execution: { defaultExecutor: "interpreter", interpreterProfile: "relaxed" },
      delivery: { ssr: false },
      agent: { protocols: ["source-edit"] },
    },
    ["@solidjs/router"],
    { programs: true },
  );
  const hostProcesses: number[] = [];
  const executions: { readonly disposition: string; readonly stateReset: unknown }[] = [];
  const lane = await startRuntime(fixture, {
    onHostProcessCreated: (processId) => hostProcesses.push(processId),
    onRuntimeSuccessorActivated: (disposition, stateReset) =>
      executions.push({ disposition, stateReset }),
  });
  await waitForServed(lane, 0);
  const referenceOf = async (seq: number, name: string, transport: "operation" | "query") => {
    const selected = await waitForServed(lane, seq);
    const loaded = await lane.history.loadAcceptedRevision(selected);
    if (loaded.kind !== "loaded" || loaded.material.deliveryIntent === undefined)
      throw new Error(JSON.stringify(loaded));
    const publication = await retainedProjectPublicationFromAcceptedRevision({
      loaded,
      intent: loaded.material.deliveryIntent,
    });
    const serverFile = publication.material.files.find((file) => file.role === "server-artifact");
    if (serverFile === undefined) throw new Error("the selected server artifact is absent");
    const artifact = acceptedServerArtifactOfPublishedFile(serverFile, publication.material.files);
    const row = decodeNativeSolidDataOperations(
      artifact.nativeSolidDataOperations!,
    ).serverReferences.find(
      (candidate) => candidate.transport === transport && candidate.exportName === name,
    );
    if (row === undefined) throw new Error(`the admitted ${name} reference is absent`);
    return row.serverReferenceId;
  };
  const session = async () => {
    const client = await browserClient(lane.runtime.browserUrl);
    return {
      origin: new URL(lane.runtime.browserUrl).origin,
      [PROJECT_BROWSER_CLIENT_HEADER]: client.clientId,
      ...releaseHeaders(client.current),
    };
  };
  const call = async (
    headers: Record<string, string>,
    reference: string,
    title: string,
    instance: number,
  ) => {
    const encoded = encodeTransportTuple([title]);
    if (!encoded.ok) throw new Error(encoded.failure.reason);
    const response = await fetch(
      new URL(`/_server/data/${encodeURIComponent(reference)}`, lane.runtime.browserUrl),
      {
        method: "POST",
        headers: {
          ...headers,
          "content-type": "application/json",
          "x-server-function-format": "8",
          "x-server-function-instance": `server-function:${instance}`,
        },
        body: encoded.encoded.slice(encoded.encoded.indexOf("\n") + 1),
      },
    );
    const body = await response.text();
    expect(response.status, body).toBe(200);
    return JSON.parse(body) as unknown;
  };
  const read = async (headers: Record<string, string>, reference: string, instance: number) => {
    const queryArgs = encodeTransportTuple([]);
    if (!queryArgs.ok) throw new Error(queryArgs.failure.reason);
    const url = new URL(`/_server/data/${encodeURIComponent(reference)}`, lane.runtime.browserUrl);
    url.searchParams.set("args", queryArgs.encoded.slice(queryArgs.encoded.indexOf("\n") + 1));
    const response = await fetch(url, {
      headers: { ...headers, "x-server-function-instance": `server-function:${instance}` },
    });
    const body = await response.text();
    expect(response.status, body).toBe(200);
    return JSON.parse(body) as unknown;
  };
  /** A query read's status and body, whatever it answers. */
  const rawRead = async (headers: Record<string, string>, reference: string, instance: number) => {
    const queryArgs = encodeTransportTuple([]);
    if (!queryArgs.ok) throw new Error(queryArgs.failure.reason);
    const url = new URL(`/_server/data/${encodeURIComponent(reference)}`, lane.runtime.browserUrl);
    url.searchParams.set("args", queryArgs.encoded.slice(queryArgs.encoded.indexOf("\n") + 1));
    const response = await fetch(url, {
      headers: { ...headers, "x-server-function-instance": `server-function:${instance}` },
    });
    return { status: response.status, body: await response.text() };
  };
  const before = await session();
  // An ordinary interpreted call, then an action write stored through durable attempts.
  expect(
    await call(before, await referenceOf(0, "echoTitle", "operation"), "application-call", 1),
  ).toBe("application-call");
  expect(await call(before, await referenceOf(0, "addTitle", "operation"), "kept-row", 2)).toBe(
    "kept-row",
  );
  expect(await read(before, await referenceOf(0, "listTitles", "query"), 3)).toMatchObject({
    value: [{ title: "kept-row" }],
  });

  const edited = SERVER.replace(
    'return find({ collection: "note", select: { title: true }, sort: [{ title: "asc" }], limit: null });\n});\nexport const listProgramTitles',
    'const rows = await find({ collection: "note", select: { title: true }, sort: [{ title: "asc" }], limit: null });\n' +
      '  return rows.map((row) => ({ title: row.title + "!" }));\n});\nexport const listProgramTitles',
  );
  expect(edited).not.toBe(SERVER);
  await submitSource(lane, "body-only-query-edit", { "src/notes.ts": edited });
  const listAfter = await referenceOf(1, "listTitles", "query");
  const after = await session();
  expect(await read(after, listAfter, 4)).toMatchObject({ value: [{ title: "kept-row!" }] });
  // One host process; the edit's publication updated the interpreter instance in place.
  expect(hostProcesses).toHaveLength(1);
  expect(executions.at(-1)).toEqual({ disposition: "updated", stateReset: undefined });

  // The application query moves to a module of its own, and then to another one, dropping the
  // first: each save updates the instance in place, and the query whose source module was dropped
  // stops while the one whose source module was added serves.
  const source = (
    name: string,
    tag: string,
  ) => `import { GET } from "@solidjs/web/server-functions";
import { find } from "karst/db";
export const ${name} = GET(async (): Promise<readonly { title: string | null }[]> => {
  "use server";
  const rows = await find({ collection: "note", select: { title: true }, sort: [{ title: "asc" }], limit: null });
  return rows.map((row) => ({ title: "${tag}:" + row.title }));
});
`;
  const appOf = (name: string, module: string) =>
    APP.replace(
      'import { listTitles, addTitle, echoTitle } from "./notes";',
      `import { addTitle, echoTitle } from "./notes";\nimport { ${name} } from "./${module}";`,
    )
      .replace(
        'const notes = query(listTitles, "application-notes");',
        `const ${name}Query = query(${name}, "application-${name}");`,
      )
      .replace("await notes()", `await ${name}Query()`);
  await submitSource(
    lane,
    "query-module-added",
    { "src/app.tsx": appOf("listMore", "more") },
    {
      "src/more.ts": source("listMore", "more"),
    },
  );
  const listMore = await referenceOf(2, "listMore", "query");
  const pinnedToMore = await session();
  expect(await read(pinnedToMore, listMore, 5)).toMatchObject({
    value: [{ title: "more:kept-row" }],
  });
  await submitSource(
    lane,
    "query-module-replaced",
    { "src/app.tsx": appOf("listMost", "most") },
    { "src/most.ts": source("listMost", "most") },
    ["src/more.ts"],
  );
  const listMost = await referenceOf(3, "listMost", "query");
  const latest = await session();
  expect(await read(latest, listMost, 6)).toMatchObject({ value: [{ title: "most:kept-row" }] });
  expect(hostProcesses).toHaveLength(1);
  expect(executions.slice(-2)).toEqual([
    { disposition: "updated", stateReset: undefined },
    { disposition: "updated", stateReset: undefined },
  ]);
  // The dropped query's reference runs nothing: the current image does not admit it, and the
  // gateway refuses a request pinned to the release before the save.
  const dropped = await rawRead(latest, listMore, 7);
  expect(dropped.status, dropped.body).toBe(403);
  expect(JSON.parse(dropped.body)).toMatchObject({ code: "KST_ANONYMOUS_REQUEST_REFUSED" });
  const pinned = await rawRead(pinnedToMore, listMore, 8);
  expect(pinned.status).toBe(409);
  expect(JSON.parse(pinned.body)).toMatchObject({
    code: "KST_IMAGE_TRANSITION_PENDING",
    repair: { id: "retry-after", params: { reason: "transition-pending" } },
  });
}, 240_000);
