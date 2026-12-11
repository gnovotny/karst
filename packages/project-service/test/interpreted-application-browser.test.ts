/**
 * Real checkout service, Chrome, native Router, and durable PGlite under shared interpretation.
 *
 * "interpreted and mixed live edits" runs the interpreter measurement
 * workload (`tools/work-counters/interpreter-workloads.mjs`, mixed, two page groups, lifetime counter,
 * cross-binding ESM helper) as ordered cases on one stack and one page. Every edit is the attached
 * agent's MCP call. Assertions read work counters, unit sets and DOM state, never elapsed time.
 * Runtime tracking is checked along it too (`observedNodes`): the compiled `App` and the
 * interpreted pages it uses resolve under the running release through one cross-executor use path,
 * a kept node moves to the successor, a preview is provisional until cancelled, and a page that
 * holds a patch keeps the release it shows.
 *
 * Browser and host code come from the generated runtime fixture; test global setup rebuilds it
 * when its sources changed.
 */
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import { nodeDuplexChannel } from "@karst/os/node";
import { PROJECT_BROWSER_DIAGNOSTIC_PATH } from "@karst/browser-shell/project-browser-protocol";
import { decodeNativeSolidDataOperations } from "@karst/atlas";
import { serverRoutePathOf } from "@karst/nf-core";
import { REUSE_ASSERT_GLOBAL } from "@karst/crypto/work";
import { confirmProjectControl } from "../../cli/src/project/control-client.js";
import { resetChunkScanCachesForTests } from "../../client-compiler/src/compile/import-merge.js";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createSourceTargetToolSurfaceV1 } from "@karst/authoring-surface/source-target-tools";
import { createProgramSourceTargetAdapterV1 } from "../src/program-source-target.js";
import {
  createSourceTargetAuthoringCoordinatorV1,
  createFsSourceTargetAuthoringBackingV1,
} from "../src/source-target-authoring.js";
import { createSourceTargetToolHostV1 } from "../src/source-target-tool-host.js";
import { assembleProgram, installedProgramDependencies } from "../src/program-assembly";
import { retainedProjectPublicationFromAcceptedRevision } from "../src/publication-store";
import { acceptedServerArtifactOfPublishedFile } from "../src/publication-reader";
import { APP, PROGRAM, SCHEMA, SERVER } from "./helpers/interpreted-application-source";
import { openAgent } from "./helpers/ephemeral-runtime.js";
import { observedNodes } from "./helpers/page-observation-probe.js";
import {
  cleanupLifecycle,
  eligibleAt,
  lifecycleFixture,
  startRuntime,
  stop,
  submitSource,
  waitForServed,
  type Fixture,
  type Lane,
} from "./helpers/program-lifecycle.js";

let shared: Promise<Browser> | undefined;
/** One Chrome for the file; each case opens its own context. */
const sharedBrowser = () =>
  (shared ??= chromium.launch({ channel: "chrome", headless: true, args: ["--no-sandbox"] }));
afterAll(async () => {
  await (await shared)?.close();
}, 120_000);
/** A context whose pages run the reuse audits, as the Node lanes do (`reuseAssertEnabled`). */
async function auditedContext(chrome: Browser): Promise<BrowserContext> {
  const context = await chrome.newContext();
  await context.addInitScript({ content: `globalThis.${REUSE_ASSERT_GLOBAL} = "assert";` });
  return context;
}
let browser: BrowserContext | undefined;

describe("Program projection and Router journeys", () => {
  afterEach(async () => {
    await browser?.close();
    browser = undefined;
    await cleanupLifecycle();
  }, 120_000);

  it("runs a top-level and an inline server function compiled under a client-interpreter, server-ESM default", async () => {
    const page = (saved: string, inline: string) => `import { createSignal } from "solid-js";
async function save(v: string) { "use server"; return "${saved} " + v; }
export default function App() {
  const [count, setCount] = createSignal(0);
  const [reply, setReply] = createSignal("idle");
  const [other, setOther] = createSignal("idle");
  return <main>
    <button id="count" onClick={() => setCount(count() + 1)}>count</button><output id="count-out">{count()}</output>
    <button id="save" onClick={async () => setReply(await save("v"))}>save</button><output id="reply">{reply()}</output>
    <button id="inline" onClick={async () => setOther(await (async (n: number) => { "use server"; return "${inline} " + n; })(1))}>inline</button>
    <output id="other">{other()}</output>
  </main>;
}`;
    const fixture = await lifecycleFixture(
      { "src/app.tsx": page("saved", "inline") },
      {
        execution: {
          defaultExecutor: { client: "interpreter", server: "esm" },
          interpreterProfile: "relaxed",
        },
        delivery: { ssr: false },
      },
      [],
    );
    const lane = await startRuntime(fixture);
    const selected = await waitForServed(lane, 0);
    // The accepted server artifact holds no server NF record; each reference has a compiled `module` route.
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
    expect(artifact.serverRecordId).toBeUndefined();
    const references = decodeNativeSolidDataOperations(
      artifact.nativeSolidDataOperations!,
    ).serverReferences.filter((row) => row.transport === "operation");
    expect(references).toHaveLength(2);
    for (const reference of references) {
      expect(
        artifact.routes.find((route) => route.path === serverRoutePathOf(reference.callableId))
          ?.handler.kind,
      ).toBe("module");
    }

    browser = await auditedContext(await sharedBrowser());
    const watched = await browser.newPage();
    const errors: string[] = [];
    watched.on("pageerror", (error) => errors.push(error.message));
    await watched.goto(lane.runtime.browserUrl);
    const text = (selector: string) => watched.locator(selector).textContent();
    /** Clicks `button` until `output` reads `expected` (a click before the successor applies can answer KST_PROGRAM_DISPATCH_REFUSED). */
    const callUntil = async (button: string, output: string, expected: string) => {
      const deadline = Date.now() + 60_000;
      for (;;) {
        await watched.locator(button).click();
        try {
          await watched.locator(output).filter({ hasText: expected }).waitFor({ timeout: 500 });
          break;
        } catch (error) {
          if (Date.now() > deadline)
            throw new Error(JSON.stringify({ errors, got: await text(output) }), { cause: error });
        }
      }
    };
    await watched.locator("#count").click();
    await expect.poll(() => text("#count-out"), { timeout: 60_000 }).toBe("1");
    await watched.locator("#save").click();
    await expect.poll(() => text("#reply"), { timeout: 20_000 }).toBe("saved v");
    await watched.locator("#inline").click();
    await expect.poll(() => text("#other"), { timeout: 20_000 }).toBe("inline 1");

    await submitSource(lane, "server-function-successor", {
      "src/app.tsx": page("saved2", "inline2"),
    });
    await waitForServed(lane, 1);
    await callUntil("#save", "#reply", "saved2 v");
    await callUntil("#inline", "#other", "inline2 1");
    expect(await text("#count-out")).toBe("1");
    expect(errors).toEqual([]);
  }, 180_000);

  // The interpreted module's compiled stubs are not emitted: the ESM view reads the query and
  // action through the module's interpreted slot and binds the server function in its own chunk.
  it('a "use esm" view reads an interpreted module\'s query, runs its action and calls its server function', async () => {
    const data = `import { query, action } from "@solidjs/router";
import { listTitles, addTitle } from "./notes";
export const notes = query(listTitles, "esm-notes");
export const add = action(addTitle, "esm-add");`;
    const view = `"use esm";
import { useAction } from "@solidjs/router";
import { createMemo, createSignal, Loading } from "solid-js";
import { notes, add } from "./data";
import { echoTitle } from "./notes";
export function EsmView() {
  const titles = createMemo(async () => (await notes()).map((row) => row.title).join(",") || "none");
  const run = useAction(add);
  const [status, setStatus] = createSignal("idle");
  return <article><Loading fallback={<p>loading</p>}><p id="esm-titles">{titles()}</p></Loading>
    <button id="esm-write" onClick={async () => { await run("esm"); setStatus("saved"); }}>write</button>
    <button id="esm-call" onClick={async () => setStatus(await echoTitle("esm-call"))}>call</button>
    <output id="esm-status">{status()}</output></article>;
}`;
    const app = `import { createRouter } from "@solidjs/router";
import { EsmView } from "./esm-view";
const Router = createRouter({ routes: [{ path: "/", component: EsmView }] });
export default function App() { return <div id="application"><Router>{(props) => props.children}</Router></div>; }`;
    const fixture = await lifecycleFixture(
      {
        "src/app.tsx": app,
        "src/esm-view.tsx": view,
        "src/data.ts": data,
        "src/notes.ts": SERVER,
        "src/schema.ts": SCHEMA,
      },
      {
        execution: { defaultExecutor: "interpreter", interpreterProfile: "relaxed" },
        delivery: { ssr: false },
      },
      ["@solidjs/router"],
    );
    const lane = await startRuntime(fixture);
    await waitForServed(lane, 0);
    browser = await auditedContext(await sharedBrowser());
    const page = await browser.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(lane.runtime.browserUrl);
    const text = (selector: string) => page.locator(selector).textContent();
    try {
      await expect.poll(() => text("#esm-titles"), { timeout: 60_000 }).toBe("none");
    } catch (error) {
      throw new Error(JSON.stringify({ errors }), { cause: error });
    }
    await page.locator("#esm-write").click();
    await expect.poll(() => text("#esm-status")).toBe("saved");
    await expect.poll(() => text("#esm-titles")).toBe("esm");
    await page.locator("#esm-call").click();
    await expect.poll(() => text("#esm-status")).toBe("esm-call");
    expect(errors).toEqual([]);
  }, 180_000);

  // An inline action source has no compiled stub; the interpreted action still dispatches as the
  // managed action (correlated). A query whose `const` source an action also names reads by GET.
  it("dispatches an inline-source action as the managed action and reads a query over a shared const source", async () => {
    const data = `import { action, query } from "@solidjs/router";
const fetchX = async (id: string): Promise<string> => { "use server"; return "x:" + id; };
export const getX = query(fetchX, "getX");
export const saveX = action(fetchX, "saveX");
export const add = action(async (title: string): Promise<string> => { "use server"; return "added:" + title; }, "add");`;
    const view = `import { useAction } from "@solidjs/router";
import { createMemo, createSignal, Loading } from "solid-js";
import { add, getX } from "./data";
export function View() {
  const value = createMemo(async () => await getX("a"));
  const run = useAction(add);
  const [status, setStatus] = createSignal("idle");
  return <article><Loading fallback={<p>loading</p>}><p id="x">{value()}</p></Loading>
    <button id="add" onClick={async () => setStatus(await run("t"))}>add</button>
    <output id="status">{status()}</output></article>;
}`;
    const app = `import { createRouter } from "@solidjs/router";
import { View } from "./view";
const Router = createRouter({ routes: [{ path: "/", component: View }] });
export default function App() { return <div id="application"><Router>{(props) => props.children}</Router></div>; }`;
    const fixture = await lifecycleFixture(
      { "src/app.tsx": app, "src/view.tsx": view, "src/data.ts": data },
      {
        execution: { defaultExecutor: "interpreter", interpreterProfile: "relaxed" },
        delivery: { ssr: false },
      },
      ["@solidjs/router"],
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
    const serverFile = publication.material.files.find((file) => file.role === "server-artifact")!;
    const artifact = acceptedServerArtifactOfPublishedFile(serverFile, publication.material.files);
    const references = decodeNativeSolidDataOperations(
      artifact.nativeSolidDataOperations!,
    ).serverReferences.filter((row) => row.modulePath === "src/data.ts");
    const queryReference = references.find((row) => row.transport === "query")!;
    // Three references: `fetchX`'s operation and query, and the inline source's operation.
    expect(references).toHaveLength(3);
    const addReference = references.find(
      (row) => row.transport === "operation" && row.callableId !== queryReference.callableId,
    )!;

    browser = await auditedContext(await sharedBrowser());
    const page = await browser.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const calls: { method: string; id: string; correlated: boolean }[] = [];
    page.on("request", (request) => {
      const { pathname } = new URL(request.url());
      if (!pathname.startsWith("/_server/data/")) return;
      calls.push({
        method: request.method(),
        id: decodeURIComponent(pathname.slice("/_server/data/".length)),
        correlated: request.headers()["x-karst-submission-correlation"] !== undefined,
      });
    });
    await page.goto(lane.runtime.browserUrl);
    const text = (selector: string) => page.locator(selector).textContent();
    try {
      await expect.poll(() => text("#x"), { timeout: 60_000 }).toBe("x:a");
    } catch (error) {
      throw new Error(JSON.stringify({ errors }), { cause: error });
    }
    await page.locator("#add").click();
    await expect.poll(() => text("#status")).toBe("added:t");
    expect(calls).toContainEqual({
      method: "GET",
      id: queryReference.serverReferenceId,
      correlated: false,
    });
    expect(calls).toContainEqual({
      method: "POST",
      id: addReference.serverReferenceId,
      correlated: true,
    });
    expect(errors).toEqual([]);
  }, 180_000);

  // An inline Router action over an imported server function (`useAction(action(addTitle))` in a
  // component) is unmanaged: Router's own action over a plain POST to the function's operation
  // reference, no submission correlation. The page's managed query read refreshes after it, and
  // Router tells two such actions apart by their server function (`useSubmissions` sees only its
  // own), on both client executors.
  for (const client of ["interpreter", "esm"] as const) {
    it(`refreshes a page read after an inline Router action in a component (${client} client)`, async () => {
      const app = `import { action, createRouter, query, useAction, useSubmissions } from "@solidjs/router";
import { createMemo, createSignal, Loading } from "solid-js";
import { addTitle, echoTitle, listTitles } from "./notes";
const notes = query(listTitles, "inline-notes");
export function Tasks() {
  const titles = createMemo(async () => (await notes()).map((row) => row.title).join(",") || "none");
  const run = useAction(action(addTitle));
  const echo = useAction(action(echoTitle));
  const added = useSubmissions(action(addTitle));
  const shout = useAction(action(async (title: string): Promise<string> => { "use server"; return "shout:" + title; }));
  const [status, setStatus] = createSignal("idle");
  return <article><Loading fallback={<p>loading</p>}><p id="titles">{titles()}</p></Loading>
    <button id="write" onClick={async () => setStatus(await run("a"))}>write</button>
    <button id="echo" onClick={async () => setStatus(await echo("e"))}>echo</button>
    <button id="shout" onClick={async () => setStatus(await shout("s"))}>shout</button>
    <output id="status">{status()}</output><output id="added">{added.length}</output></article>;
}
const Router = createRouter({ routes: [{ path: "/", component: Tasks }] });
export default function App() { return <div id="application"><Router>{(props) => props.children}</Router></div>; }`;
      const fixture = await lifecycleFixture(
        { "src/app.tsx": app, "src/notes.ts": SERVER, "src/schema.ts": SCHEMA },
        {
          execution: {
            defaultExecutor: { client, server: "esm" },
            interpreterProfile: "relaxed",
          },
          delivery: { ssr: false },
        },
        ["@solidjs/router"],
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
      const serverFile = publication.material.files.find(
        (file) => file.role === "server-artifact",
      )!;
      const artifact = acceptedServerArtifactOfPublishedFile(
        serverFile,
        publication.material.files,
      );
      const references = decodeNativeSolidDataOperations(
        artifact.nativeSolidDataOperations!,
      ).serverReferences;
      const add = references.find(
        (row) => row.callableId === "src/notes.ts#addTitle" && row.transport === "operation",
      )!;
      const read = references.find(
        (row) => row.callableId === "src/notes.ts#listTitles" && row.transport === "query",
      )!;

      browser = await auditedContext(await sharedBrowser());
      const page = await browser.newPage();
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      const calls: { method: string; id: string; correlated: boolean }[] = [];
      page.on("request", (request) => {
        const { pathname } = new URL(request.url());
        if (!pathname.startsWith("/_server/data/")) return;
        calls.push({
          method: request.method(),
          id: decodeURIComponent(pathname.slice("/_server/data/".length)),
          correlated: request.headers()["x-karst-submission-correlation"] !== undefined,
        });
      });
      await page.goto(lane.runtime.browserUrl);
      const text = (selector: string) => page.locator(selector).textContent();
      try {
        await expect.poll(() => text("#titles"), { timeout: 60_000 }).toBe("none");
      } catch (error) {
        throw new Error(JSON.stringify({ errors }), { cause: error });
      }
      const readsBefore = calls.filter((row) => row.id === read.serverReferenceId).length;
      await page.locator("#write").click();
      await expect.poll(() => text("#status")).toBe("a");
      await expect.poll(() => text("#titles")).toBe("a");
      expect(calls).toContainEqual({
        method: "POST",
        id: add.serverReferenceId,
        correlated: false,
      });
      // The refreshed value came from a new read of the query reference.
      expect(calls.filter((row) => row.id === read.serverReferenceId).length).toBeGreaterThan(
        readsBefore,
      );
      await page.locator("#echo").click();
      await expect.poll(() => text("#status")).toBe("e");
      expect(await text("#added")).toBe("1");
      // An inline server arrow is the action's source as it is a direct call's (#6458).
      await page.locator("#shout").click();
      await expect.poll(() => text("#status")).toBe("shout:s");
      expect(errors).toEqual([]);
    }, 180_000);
  }

  it("runs application and standard-source Managed Router navigation, database queries/actions and server calls across restart", async () => {
    const fixture = await lifecycleFixture(
      { "src/app.tsx": APP, "src/notes.ts": SERVER, "src/schema.ts": SCHEMA },
      {
        execution: { defaultExecutor: "interpreter", interpreterProfile: "relaxed" },
        delivery: { ssr: false },
        agent: { protocols: ["source-edit", "patch"] },
      },
      ["@solidjs/router"],
      { programs: true },
    );
    let lane = await startRuntime(fixture);
    const selected = await waitForServed(lane, 0);
    const target = { kind: "program" as const, programId: "notes-tool" };
    const adapter = createProgramSourceTargetAdapterV1({
      programId: target.programId,
      service: lane.programs,
      history: lane.history,
    });
    const coordinator = createSourceTargetAuthoringCoordinatorV1({
      target,
      adapter,
      backing: createFsSourceTargetAuthoringBackingV1(
        fixture.project.karstDirectory,
        target,
        {},
        adapter,
      ),
    });
    const surface = createSourceTargetToolSurfaceV1({
      host: createSourceTargetToolHostV1({ owner: () => ({ adapter, coordinator }) }),
      protocols: ["source-edit"],
    });
    const saved = await surface.call(
      "source_edit",
      {
        target,
        basis: { kind: "program", intent: "create", head: null },
        files: [{ kind: "write", path: "karst-programs/notes-tool/main.tsx", source: PROGRAM }],
      },
      {
        revision: 1,
        transport: "mcp",
        invocationId: `ati1_b3:${"a".repeat(32)}`,
        attachment: { revision: 1, client: "other", key: "interpreted-application" },
      },
    );
    const result = (saved as { structuredContent: Record<string, any> }).structuredContent;
    expect(result.status, JSON.stringify(result)).toBe("saved");
    expect(lane.session.acceptedSnapshot().head.seq).toBe(0);
    const head = (await lane.programs.open(target.programId))!.head;
    expect(
      head.material.sharedProfiles.client.modules.every((row) => row.profile === "relaxed"),
    ).toBe(true);
    await eligibleAt(lane, target.programId, selected, head.revisionId);
    expect(head.material.nativeQuerySources).toEqual([
      expect.objectContaining({
        targetModulePath: "src/notes.ts",
        exportName: "listProgramTitles",
      }),
    ]);
    const candidate = async (programId: string, source: string) => {
      const assembled = await assembleProgram(
        {
          programId,
          files: [{ path: `karst-programs/${programId}/main.tsx`, source }],
          selector: selected,
        },
        {
          records: {
            program: { readCatalogRecords: async () => new Map() },
            project: { readCatalogRecords: () => new Map() },
          },
          history: lane.history,
          dependencies: installedProgramDependencies(fixture.installed),
        },
      );
      if (!assembled.ok) throw new Error(JSON.stringify(assembled));
      return assembled.material;
    };
    const begun = await lane.owner.streams.begin({
      programId: target.programId,
      expectedHead: head.revisionId,
    });
    if (!begun.ok) throw new Error(JSON.stringify(begun));
    try {
      const unchangedAuthority = await candidate(
        target.programId,
        PROGRAM.replace(">read</button>", ">read preview</button>"),
      );
      expect(unchangedAuthority.nativeQuerySources).toEqual(head.material.nativeQuerySources);
      expect(
        await lane.owner.streams.candidate({
          streamId: begun.streamId,
          material: unchangedAuthority,
        }),
      ).toMatchObject({ ok: true, kind: "applied" });
      const rebound = await candidate(
        target.programId,
        PROGRAM.replaceAll("listProgramTitles", "listTitles"),
      );
      expect(
        await lane.owner.streams.candidate({ streamId: begun.streamId, material: rebound }),
      ).toMatchObject({
        ok: true,
        kind: "held",
        diagnostics: [
          {
            code: "KST_PROGRAM_PREVIEW_BUSY",
            repair: { params: { reason: "server-entry-unsaved" } },
          },
        ],
      });
      const added = await candidate(
        target.programId,
        PROGRAM.replace(
          "listProgramTitles, addTitle",
          "listProgramTitles, listTitles, addTitle",
        ).replace(
          "const add = action",
          'const extra = query(listTitles, "extra-program"); const add = action',
        ),
      );
      expect(added.nativeQuerySources).toHaveLength(2);
      expect(
        await lane.owner.streams.candidate({ streamId: begun.streamId, material: added }),
      ).toMatchObject({ ok: true, kind: "held" });
    } finally {
      await lane.owner.streams.end({ streamId: begun.streamId, outcome: "abandoned" });
    }
    const first = await lane.owner.streams.begin({
      programId: "unsaved-query",
      expectedHead: null,
    });
    if (!first.ok) throw new Error(JSON.stringify(first));
    try {
      expect(
        await lane.owner.streams.candidate({
          streamId: first.streamId,
          material: await candidate("unsaved-query", PROGRAM),
        }),
      ).toMatchObject({ ok: true, kind: "held" });
    } finally {
      await lane.owner.streams.end({ streamId: first.streamId, outcome: "abandoned" });
    }

    browser = await auditedContext(await sharedBrowser());
    const page = await browser.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(lane.runtime.browserUrl);
    await expect
      .poll(() => page.locator("#application-titles").textContent(), { timeout: 60_000 })
      .toBe("none");
    try {
      await expect
        .poll(() => page.locator("#program").textContent(), { timeout: 10_000 })
        .toContain("idle");
    } catch (error) {
      throw new Error(
        JSON.stringify({ errors, program: await page.locator("#program").textContent() }),
        { cause: error },
      );
    }
    await page.locator("#application-call").click();
    try {
      await expect
        .poll(() => page.locator("#application-status").textContent())
        .toBe("application-call");
    } catch (error) {
      throw new Error(JSON.stringify({ errors }), { cause: error });
    }
    await page.locator("#application-write").click();
    await expect.poll(() => page.locator("#application-status").textContent()).toBe("saved");
    await expect.poll(() => page.locator("#application-titles").textContent()).toBe("application");
    await page.locator("#program-call").click();
    await expect.poll(() => page.locator("#program-reply").textContent()).toBe("program-call");
    await page.locator("#program-read").click();
    await expect.poll(() => page.locator("#program-reply").textContent()).toBe("application");
    await page.locator("#program-write").click();
    await expect.poll(() => page.locator("#program-reply").textContent()).toBe("saved program");
    await page.locator("#program-read").click();
    await expect
      .poll(() => page.locator("#program-reply").textContent())
      .toBe("application,program");
    await page.locator("#application-nav").click();
    await expect.poll(() => page.locator("#info").textContent()).toBe("native Router destination");
    expect(new URL(page.url()).pathname).toBe("/info");
    await page.locator("#to-tasks").click();
    await expect
      .poll(() => page.locator("#application-titles").textContent())
      .toBe("application,program");
    await page.locator("#program-nav").click();
    await expect.poll(() => page.locator("#info").textContent()).toBe("native Router destination");
    expect(new URL(page.url()).pathname).toBe("/info");
    const replyBeforeSuccessor = await page.locator("#program-reply").textContent();
    expect(replyBeforeSuccessor).toBe("application,program");
    const successor = await submitSource(lane, "application-client-label-successor", {
      "src/app.tsx": APP.replace("native Router destination", "updated Router destination"),
    });
    expect(await waitForServed(lane, 1)).toEqual(successor);
    await eligibleAt(lane, target.programId, successor, head.revisionId);
    try {
      await expect
        .poll(() => page.locator("#info").textContent(), { timeout: 60_000 })
        .toBe("updated Router destination");
    } catch (error) {
      throw new Error(
        JSON.stringify({
          errors,
          browser: await page.evaluate(() => ({
            version: document.documentElement.getAttribute("data-project-version"),
            diagnostic: document.querySelector("output[data-project-diagnostic]")?.textContent,
            program: document.querySelector("#program")?.textContent,
          })),
        }),
        { cause: error },
      );
    }
    await expect
      .poll(() => page.locator("#program-reply").textContent())
      .toBe(replyBeforeSuccessor);
    await page.locator("#program-call").click();
    await expect.poll(() => page.locator("#program-reply").textContent()).toBe("program-call");
    await page.locator("#program-read").click();
    await expect
      .poll(() => page.locator("#program-reply").textContent())
      .toBe("application,program");
    expect(errors).toEqual([]);
    await page.close();
    await stop();
    lane = await startRuntime(fixture);
    await waitForServed(lane, 1);
    expect((await lane.programs.open(target.programId))!.head.revisionId).toBe(head.revisionId);
    const reopened = await browser.newPage();
    reopened.on("pageerror", (error) => errors.push(error.message));
    await reopened.goto(lane.runtime.browserUrl);
    await expect
      .poll(() => reopened.locator("#application-titles").textContent(), { timeout: 60_000 })
      .toBe("application,program");
    await reopened.locator("#program-read").click();
    await expect
      .poll(() => reopened.locator("#program-reply").textContent())
      .toBe("application,program");
    expect(errors).toEqual([]);
  }, 180_000);
});

// ---- Interpreted and mixed live edits ----

type Json = Record<string, any>;
interface WorkSnapshot {
  readonly version: number;
  readonly counts: Readonly<Record<string, number>>;
  readonly spans: Readonly<Record<string, { calls: number; ms: number }>>;
  readonly marks: readonly {
    readonly name: string;
    readonly atMs: number;
    readonly fields?: Json;
  }[];
}
interface WorkDelta {
  readonly counts: Readonly<Record<string, number>>;
  readonly marks: WorkSnapshot["marks"];
}

const WORK_COUNTERS = join(import.meta.dirname, "../../../tools/work-counters");
const loadTool = async <T>(name: string): Promise<T> =>
  (await import(pathToFileURL(join(WORK_COUNTERS, name)).href)) as T;
/** The interpreter measurement workload's generator: the project text both proofs exercise. */
const workloads = await loadTool<{
  projectFiles(
    units: number,
    revision: Readonly<Record<string, number>>,
    settings: Readonly<Record<string, unknown>>,
  ): Record<string, string>;
  PROJECT: Readonly<
    Record<
      "plain" | "helper" | "server" | "esm-helper",
      { readonly path: string; text(revision: number): string }
    >
  >;
  SCHEMA: string;
}>("interpreter-workloads.mjs");
const sinkTool = await loadTool<{
  installWorkSink(): { snapshot(): WorkSnapshot };
  workDelta(
    before: WorkSnapshot | undefined,
    after: WorkSnapshot,
  ): { counts: Record<string, number> };
}>("sink.mjs");
const { BROWSER_INIT } = await loadTool<{ readonly BROWSER_INIT: string }>("live-common.mjs");

const UNITS = 2;
const SETTINGS = Object.freeze({ workload: "mixed", lifetime: true, crossBinding: true });
const PROJECT_TARGET = Object.freeze({ kind: "project" });
const PAGE0 = Object.freeze({ kind: "component", path: "src/page0.tsx", name: "Page0" });
const AGENT_KEY = "p08-file-a";
const MARKER = "collection alpha 0";
/** The harness `collection-screen` step's sources, with the write/read answer naming the stored row count. */
const COLLECTION_FILES = Object.freeze({
  "src/schema.ts": `${workloads.SCHEMA}export const Fresh = collection("fresh", { title: { type: "text", required: true } });\n`,
  "src/ops0.ts": `"use server";
import { create, find } from "karst/db";
export async function echo0(value: string): Promise<string> {
  await create({ collection: "fresh", data: { title: value }, select: { id: true } });
  const rows = await find({ collection: "fresh", where: { title: { equals: value } }, select: { title: true }, limit: null });
  if (!rows.some(row => row.title === value)) return "missing collection record";
  return value + " ${MARKER} rows " + rows.length;
}
`,
  "src/collection-screen-template.tsx": `import { createSignal } from "solid-js";
import { echo0 } from "./ops0";
import { hole } from "karst/templates";
/** A new collection screen with a server write/read and its own reply state. */
export function CollectionScreen() {
  const [reply, setReply] = createSignal("idle");
  return <section id="collection-screen">
    <h2 id="collection-label">{hole<string>("label", { doc: "The new collection screen label." })}</h2>
    <button id="collection-call" onClick={async () => setReply(await echo0("c"))}>write and read</button>
    <output id="collection-reply">{reply()}</output>
  </section>;
}
`,
});

/** One Chrome page and what it fetched, posted and failed. */
interface Watched {
  readonly page: Page;
  readonly errors: string[];
  /** HTTP failures (status >= 400) with their body. */
  readonly failed: { readonly status: number; readonly path: string; readonly body: string }[];
  /** Interpreted content reads: `GET /m/<id>.json`. */
  readonly data: { readonly path: string; readonly contentType: string }[];
  /** Served scripts, and whether a body carries interpreted-only module text. */
  readonly scripts: { readonly path: string; readonly interpretedText: boolean }[];
  readonly diagnostics: Json[];
  readonly pending: Promise<void>[];
}

describe("interpreted and mixed live edits", () => {
  let fixture: Fixture;
  let lane: Lane;
  let agent: Awaited<ReturnType<typeof openAgent>>;
  let liveBrowser: Browser;
  let context: BrowserContext;
  let main: Watched;
  let sink: { snapshot(): WorkSnapshot };
  let invocation = 0;
  /** Rows the `fresh` collection holds under title "c": every echo0 call writes one. */
  let freshRows = 0;
  const revision: Record<string, number> = { plain: 0, helper: 0, server: 0, "esm-helper": 0 };
  /** Runs after each publication activation; a case replaces it to delay or fail one activation. */
  let fault: () => Promise<void> = async () => undefined;
  const overrides = { deliveryFaults: { afterPublicationActivation: () => fault() } };

  const source = (path: string) => workloads.projectFiles(UNITS, revision, SETTINGS)[path]!;
  const write = (files: Readonly<Record<string, string>>) => ({
    target: PROJECT_TARGET,
    files: Object.entries(files).map(([path, text]) => ({ kind: "write", path, source: text })),
  });
  /** The workload's edit of `kind`: the next revision of its one file. */
  const projectEdit = (kind: keyof typeof workloads.PROJECT) => {
    revision[kind]!++;
    const path = workloads.PROJECT[kind].path;
    return write({ [path]: source(path) });
  };
  const shown = (kind: keyof typeof workloads.PROJECT) =>
    workloads.PROJECT[kind].text(revision[kind]!);
  const headSeq = () => lane.session.acceptedSnapshot().head.seq;
  const text = (watched: Watched, selector: string) => watched.page.locator(selector).textContent();
  const counter = (watched: Watched) => text(watched, "#counter0");
  const runningVersion = (watched: Watched) =>
    watched.page.locator("[data-project-application]").getAttribute("data-project-version");
  const observed = (watched: Watched, selectors: readonly string[]) =>
    watched.page.evaluate(observedNodes, { selectors });

  /** A saving tool call; confirms through the control socket when the gate asks, as the user would. */
  async function save(name: string, args: Json): Promise<Json> {
    const id = ++invocation;
    let result = await agent.call(name, args, id, AGENT_KEY);
    if (result.status === "confirmation-required") {
      expect(
        (
          await confirmProjectControl(
            fixture.project,
            nodeDuplexChannel,
            result.confirmation.operationId,
          )
        ).outcome,
      ).toBe("accepted");
      result = (await agent.call("recover_write", { target: args.target }, id, AGENT_KEY))
        .result as Json;
    }
    expect(result.status, `${name}: ${JSON.stringify(result)}`).toBe("saved");
    return result;
  }
  async function saveServed(name: string, args: Json): Promise<Json> {
    const result = await save(name, args);
    await waitForServed(lane, headSeq());
    return result;
  }

  async function openPage(within: BrowserContext): Promise<Watched> {
    const page = await within.newPage();
    const watched: Watched = {
      page,
      errors: [],
      failed: [],
      data: [],
      scripts: [],
      diagnostics: [],
      pending: [],
    };
    page.on("pageerror", (error) => watched.errors.push(error.message));
    page.on("request", (request) => {
      if (new URL(request.url()).pathname === PROJECT_BROWSER_DIAGNOSTIC_PATH)
        watched.diagnostics.push(request.postDataJSON() as Json);
    });
    page.on("response", (response) => {
      const path = new URL(response.url()).pathname;
      const contentType = response.headers()["content-type"]?.split(";", 1)[0]?.trim() ?? "";
      const request = response.request();
      if (response.status() >= 400) {
        // Chrome never finishes a body the page leaves unread, so its text is not awaited forever.
        const unread = new Promise<string>((resolve) => setTimeout(() => resolve(""), 5_000));
        watched.pending.push(
          Promise.race([response.text(), unread])
            .catch(() => "")
            .then((body) => {
              watched.failed.push({ status: response.status(), path, body });
            }),
        );
        return;
      }
      if (request.method() === "GET" && /^\/m\/[^/]+\.json$/u.test(path))
        watched.data.push({ path, contentType });
      if (contentType.includes("javascript")) {
        watched.pending.push(
          response.text().then(
            (body) => {
              watched.scripts.push({ path, interpretedText: /["']title ["']/u.test(body) });
            },
            () => undefined,
          ),
        );
      }
    });
    return watched;
  }

  const browserWork = (watched: Watched) =>
    watched.page.evaluate(() =>
      (
        globalThis as unknown as { __karstWorkSinkV1: { snapshot(): unknown } }
      ).__karstWorkSinkV1.snapshot(),
    ) as Promise<WorkSnapshot>;
  /** Waits until neither the service's nor the page's sink records anything for 500 ms. */
  async function settled(watched: Watched | undefined): Promise<void> {
    let last = "";
    let quiet = 0;
    for (let polls = 0; quiet < 5 && polls < 150; polls++) {
      const now = `${sink.snapshot().version}:${watched === undefined ? "" : (await browserWork(watched)).version}`;
      quiet = now === last ? quiet + 1 : 0;
      last = now;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  /** The service's (in-test sink) and the page's work while `run` performs one edit and it settles. */
  async function measured<T>(watched: Watched, run: () => Promise<T>) {
    const service = sink.snapshot();
    const page = await browserWork(watched);
    const result = await run();
    await settled(watched);
    const after = await browserWork(watched);
    const deltas = {
      result,
      service: {
        counts: sinkTool.workDelta(service, sink.snapshot()).counts,
        marks: [],
      } as WorkDelta,
      browser: {
        counts: sinkTool.workDelta(page, after).counts,
        marks: after.marks.slice(page.marks.length),
      } as WorkDelta,
    };
    return deltas;
  }
  const countsOf = (delta: WorkDelta, prefix: string) =>
    Object.fromEntries(Object.entries(delta.counts).filter(([name]) => name.startsWith(prefix)));

  /** No page error and no failed response, except those naming an `allowed` code. */
  async function clean(watched: Watched, allowed: readonly string[] = []): Promise<void> {
    await Promise.all(watched.pending.splice(0));
    const named = (text: string) => allowed.some((code) => text.includes(code));
    const failed = watched.failed.splice(0).filter((row) => !named(row.body));
    const errors = watched.errors.splice(0).filter((error) => !named(error));
    expect({ errors, failed }).toEqual({ errors: [], failed: [] });
  }
  /**
   * Clicks `button` until `output` reads `expected`. A click before the gateway serves the update
   * answers the predecessor; one after it, before the page installs the update, refuses KST_IMAGE_TRANSITION_PENDING.
   */
  async function callUntil(
    watched: Watched,
    button: string,
    output: string,
    expected: string,
  ): Promise<void> {
    const deadline = Date.now() + 60_000;
    for (;;) {
      await watched.page.locator(button).click();
      try {
        await watched.page.locator(output).filter({ hasText: expected }).waitFor({ timeout: 500 });
        break;
      } catch (error) {
        if (Date.now() > deadline) throw error;
      }
    }
    expect(await text(watched, output)).toBe(expected);
  }
  /** One server write/read through `button`: the answer names every stored row. */
  async function writeRead(watched: Watched, button: string, output: string): Promise<void> {
    freshRows += 1;
    await watched.page.locator(button).click();
    try {
      await expect
        .poll(() => text(watched, output), { timeout: 20_000 })
        .toBe(`c ${MARKER} rows ${String(freshRows)}`);
    } catch (error) {
      await Promise.all(watched.pending.splice(0));
      throw new Error(
        JSON.stringify({
          errors: watched.errors,
          failed: watched.failed,
          diagnostics: watched.diagnostics,
          delivery: (await lane.runtime.status()).delivery,
        }).slice(0, 8000),
        { cause: error },
      );
    }
  }
  beforeAll(async () => {
    sink = sinkTool.installWorkSink();
    fixture = await lifecycleFixture(
      {
        ...workloads.projectFiles(UNITS, revision, SETTINGS),
        "src/App.css": '@import "tailwindcss";\n',
        "tsconfig.json": `${JSON.stringify(
          {
            compilerOptions: {
              strict: true,
              target: "ES2022",
              module: "ESNext",
              moduleResolution: "Bundler",
              jsx: "preserve",
            },
            include: ["src"],
          },
          null,
          2,
        )}\n`,
      },
      {
        agent: {
          protocols: ["patch", "source-edit"],
        },
        delivery: { ssr: false, authoredSourceMaps: false },
        execution: {
          previews: true,
          defaultExecutor: "interpreter",
          interpreterProfile: "relaxed",
        },
      },
    );
    lane = await startRuntime(fixture, overrides);
    // `expect.poll` (waitForServed) is unavailable in hooks.
    for (const deadline = Date.now() + 120_000; ;) {
      const delivery = (await lane.runtime.status()).delivery as Json;
      if (delivery.kind === "served" && delivery.acceptedHead.seq === 0) break;
      if (Date.now() > deadline)
        throw new Error(`the opening was not served: ${JSON.stringify(delivery)}`);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    agent = await openAgent(fixture.project);
    liveBrowser = await sharedBrowser();
    context = await auditedContext(liveBrowser);
    await context.addInitScript({ content: BROWSER_INIT });
  }, 300_000);

  afterAll(async () => {
    agent?.close();
    await context?.close();
    await cleanupLifecycle();
    delete (globalThis as { __karstWorkSinkV1?: unknown }).__karstWorkSinkV1;
  }, 120_000);

  it("opens from recorded units and runs the ESM helper shared by interpreted client and server code", async () => {
    main = await openPage(context);
    const opened = await measured(main, async () => {
      await main.page.goto(lane.runtime.browserUrl);
      await expect.poll(() => text(main, "#text0"), { timeout: 60_000 }).toBe("page 0");
    });
    const units = opened.browser.counts["client-executor.interpreted-open.units"]!;
    const parts = opened.browser.counts["client-executor.interpreted-open.parts"]!;
    expect(units).toBeGreaterThan(0);
    expect(parts).toBeGreaterThan(0);
    await Promise.all(main.pending.splice(0));
    // The record root, its host-binding parts and every unit (client-delivery.md, interpreted data
    // files), and the whole root's server identity table (`serverIdentities`), once each, as
    // content-addressed JSON; no interpreted module as script.
    const files = units + parts + 2;
    expect(main.data.map((row) => row.contentType)).toEqual(
      Array.from({ length: files }, () => "application/json"),
    );
    expect(new Set(main.data.map((row) => row.path)).size).toBe(files);
    expect(main.scripts.length).toBeGreaterThan(0);
    expect(main.scripts.filter((row) => row.interpretedText)).toEqual([]);
    await main.page.locator("#increment0").click();
    await expect.poll(() => counter(main)).toBe("1");
    expect(await text(main, "#esm-shared")).toBe("esm shared page");
    // Runtime tracking: the compiled App's own element, and each interpreted page's elements
    // placed by App's use of that page, all under the running release.
    const version = await runningVersion(main);
    const seen = await observed(main, ["#esm-label", "#text0", "#text1", "#esm-shared"]);
    expect({ tracking: seen.tracking, bases: seen.bases }).toEqual({
      tracking: true,
      bases: [version],
    });
    expect(seen.nodes["#esm-label"]).toMatchObject({
      kind: "exact",
      at: expect.stringMatching(/^intrinsic App\//u),
      basis: version,
      uses: [],
      end: null,
    });
    expect(seen.nodes["#text0"]).toMatchObject({
      kind: "exact",
      at: expect.stringMatching(/^intrinsic Page0\//u),
      basis: version,
      uses: [expect.stringMatching(/^App\//u)],
      end: null,
      instance: true,
    });
    expect(seen.nodes["#text1"]).toMatchObject({
      kind: "exact",
      at: expect.stringMatching(/^intrinsic Page1\//u),
      basis: version,
      uses: [expect.stringMatching(/^App\//u)],
      end: null,
    });
    expect(seen.nodes["#text1"]!.uses).not.toEqual(seen.nodes["#text0"]!.uses);
    expect(seen.nodes["#esm-shared"]).toMatchObject({
      kind: "exact",
      at: expect.stringMatching(/^intrinsic Page1\//u),
      basis: version,
    });
    await callUntil(main, "#call1", "#reply1", "title c esm shared server server 1");
    await clean(main);
  }, 120_000);

  it("applies a plain edit as one prepared and delivered client unit and keeps state", async () => {
    const plain = await measured(main, async () => {
      await saveServed("source_edit", projectEdit("plain"));
      await expect.poll(() => text(main, "#text0"), { timeout: 60_000 }).toBe(shown("plain"));
    });
    expect(await counter(main)).toBe("1");
    // The kept page resolves under the successor release, at the same sites.
    const successor = await runningVersion(main);
    const moved = await observed(main, ["#text0", "#counter0", "#esm-label"]);
    expect(moved.bases).toEqual([successor]);
    for (const row of Object.values(moved.nodes))
      expect(row).toMatchObject({ kind: "exact", basis: successor });
    // A server unit exists only where the server runs something (interpretedServerUnitPathsV1):
    // Page0 is client-only, so its edit prepares no server unit.
    expect(countsOf(plain.service, "service.interpreted.units-prepared")).toEqual({
      "service.interpreted.units-prepared.client": 1,
    });
    expect(countsOf(plain.service, "gate.complete-owners")).toEqual({});
    expect(plain.service.counts["project-service.interpreted-successor.units"]).toBe(1);
    expect(plain.browser.counts["browser.interpreted-successor.pushed.bytes"]).toBeGreaterThan(0);
    expect(plain.browser.counts["browser.interpreted-successor.bytes"]).toBeUndefined();
    expect(plain.browser.counts["browser.client-data.bytes"]).toBeUndefined();
    await clean(main);
  }, 120_000);

  it("re-prepares a shared helper and its caller on both hosts", async () => {
    const read = main.data.length;
    const helper = await measured(main, async () => {
      await saveServed("source_edit", projectEdit("helper"));
      await expect.poll(() => text(main, "#title0"), { timeout: 60_000 }).toBe(shown("helper"));
      await callUntil(
        main,
        "#call0",
        "#reply0",
        `${shown("helper").replace("title 0", "title c")} server 0`,
      );
    });
    expect(await counter(main)).toBe("1");
    // The helper, Page0 and ops0 on the client; Page0 has no server unit.
    expect(countsOf(helper.service, "service.interpreted.units-prepared")).toEqual({
      "service.interpreted.units-prepared.client": 3,
      "service.interpreted.units-prepared.server": 2,
    });
    expect(helper.service.counts["service.interpreted.identity-callers"]).toBe(2);
    expect(helper.service.counts["project-service.interpreted-successor.units"]).toBe(3);
    expect(countsOf(helper.service, "gate.complete-owners")).toEqual({});
    // Every unit is pushed. The helper's callers change server identities, so the page reads the
    // successor's server identity table, and only that, as data (client-delivery.md).
    expect(main.data.slice(read)).toHaveLength(1);
    expect(helper.browser.counts["browser.client-data.bytes"]).toBeGreaterThan(0);
    await clean(main, ["KST_PROGRAM_DISPATCH_REFUSED"]);
  }, 120_000);

  it("returns the first changed server reply after an interpreted-only server edit", async () => {
    const server = await measured(main, async () => {
      await save("source_edit", projectEdit("server"));
      await callUntil(main, "#call0", "#reply0", `title c beta ${shown("server")}`);
    });
    expect(await counter(main)).toBe("1");
    // ops0 and its caller Page0 on the client; only ops0 on the server.
    expect(countsOf(server.service, "service.interpreted.units-prepared")).toEqual({
      "service.interpreted.units-prepared.client": 2,
      "service.interpreted.units-prepared.server": 1,
    });
    expect(server.service.counts["service.interpreted.identity-callers"]).toBe(2);
    expect(countsOf(server.service, "gate.complete-owners")).toEqual({});
    await waitForServed(lane, headSeq());
    await clean(main, ["KST_PROGRAM_DISPATCH_REFUSED", "KST_IMAGE_TRANSITION_PENDING"]);
  }, 120_000);

  it("fills a project template into Page0 as a covered warm edit", async () => {
    const filled = await measured(main, () =>
      saveServed("application_write", {
        target: PROJECT_TARGET,
        operations: [
          {
            kind: "instance.create",
            template: { project: { path: "src/banner-template.tsx", export: "Banner" } },
            fills: { text: { kind: "literal", value: "fill alpha 0" } },
            placement: { kind: "jsx", parent: PAGE0, placement: { kind: "last" } },
          },
        ],
      }).then(async (result) => {
        await expect
          .poll(() => main.page.locator("#page0 .banner").textContent(), { timeout: 60_000 })
          .toBe("fill alpha 0");
        return result;
      }),
    );
    expect(filled.result.entries[0].covered, JSON.stringify(filled.result)).toBe(true);
    expect(await counter(main)).toBe("1");
    // Page0 and the template's own module, each prepared once: the added module goes first. Both
    // are client-only, so neither has a server unit.
    expect(countsOf(filled.service, "service.interpreted.units-prepared")).toEqual({
      "service.interpreted.units-prepared.client": 2,
    });
    expect(filled.service.counts["project-service.interpreted-successor.units"]).toBe(2);
    expect(countsOf(filled.service, "gate.complete-owners")).toEqual({});
    // Restore Page0 outside the measured edit.
    await saveServed("source_edit", write({ "src/page0.tsx": source("src/page0.tsx") }));
    await expect
      .poll(() => main.page.locator("#page0 .banner").count(), { timeout: 60_000 })
      .toBe(0);
    expect(await counter(main)).toBe("1");
    await clean(main);
  }, 120_000);

  it("shows an unsaved preview through the same successor exchange and reverts it on cancel", async () => {
    const seq = headSeq();
    const id = ++invocation;
    const next = workloads.projectFiles(
      UNITS,
      { ...revision, plain: revision.plain! + 1 },
      SETTINGS,
    )["src/page0.tsx"]!;
    const previewed = await measured(main, async () => {
      agent.notify({ phase: "start", toolName: "source_edit" }, id, AGENT_KEY);
      agent.notify(
        { phase: "delta", delta: JSON.stringify(write({ "src/page0.tsx": next })) },
        id,
        AGENT_KEY,
      );
      agent.notify({ phase: "arguments-end" }, id, AGENT_KEY);
      await expect
        .poll(() => text(main, "#text0"), { timeout: 60_000 })
        .toBe(workloads.PROJECT.plain.text(revision.plain! + 1));
    });
    expect(await counter(main)).toBe("1");
    expect(previewed.service.counts["project-service.preview.successor-bytes"]).toBeGreaterThan(0);
    // An unsaved preview is no edit target: its output is provisional.
    expect((await observed(main, ["#text0"])).nodes["#text0"]).toEqual({
      kind: "unavailable",
      reason: "provisional",
    });
    agent.notify({ phase: "cancel" }, id, AGENT_KEY);
    await expect.poll(() => text(main, "#text0"), { timeout: 60_000 }).toBe(shown("plain"));
    // Cancelled: the committed release's source again.
    const committed = await runningVersion(main);
    expect((await observed(main, ["#text0"])).nodes["#text0"]).toMatchObject({
      kind: "exact",
      basis: committed,
      at: expect.stringMatching(/^intrinsic Page0\//u),
    });
    expect(headSeq()).toBe(seq);
    expect(await counter(main)).toBe("1");
    await clean(main);
  }, 120_000);

  it("applies an ESM helper edit beside interpreted Page0 without resetting its state", async () => {
    const esm = await measured(main, async () => {
      await saveServed("source_edit", projectEdit("esm-helper"));
      await expect
        .poll(() => text(main, "#esm-label"), { timeout: 60_000 })
        .toBe(shown("esm-helper"));
    });
    expect(await counter(main)).toBe("1");
    expect(esm.service.counts["project-service.interpreted-successor.units"] ?? 0).toBe(0);
    expect(countsOf(esm.service, "service.interpreted.units-prepared")).toEqual({});
    await clean(main);
  }, 120_000);

  it("creates a collection, fills a new screen into Page0 and installs the added module in place", async () => {
    const screen = await measured(main, async () => {
      await saveServed("source_edit", write(COLLECTION_FILES));
      const filled = await saveServed("application_write", {
        target: PROJECT_TARGET,
        operations: [
          {
            kind: "instance.create",
            template: {
              project: { path: "src/collection-screen-template.tsx", export: "CollectionScreen" },
            },
            fills: { label: { kind: "literal", value: MARKER } },
            placement: { kind: "jsx", parent: PAGE0, placement: { kind: "last" } },
          },
        ],
      });
      await expect.poll(() => text(main, "#collection-label"), { timeout: 60_000 }).toBe(MARKER);
      return filled;
    });
    expect(screen.result.entries[0].covered, JSON.stringify(screen.result)).toBe(true);
    expect(screen.browser.counts["client-runtime.application-update.refused"]).toBeUndefined();
    await writeRead(main, "#collection-call", "#collection-reply");
    expect(await counter(main)).toBe("1");
    await clean(main);
  }, 120_000);

  it("keeps serving the predecessor while activation is delayed, then applies the successor", async () => {
    let entered!: () => void;
    const activation = new Promise<void>((resolve) => {
      entered = resolve;
    });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    fault = async () => {
      entered();
      await gate;
    };
    const before = await text(main, "#text0");
    const saved = save("source_edit", projectEdit("plain"));
    try {
      await activation;
      expect(await text(main, "#text0")).toBe(before);
      await writeRead(main, "#call0", "#reply0");
    } finally {
      fault = async () => undefined;
      release();
    }
    await saved;
    await waitForServed(lane, headSeq());
    await expect.poll(() => text(main, "#text0"), { timeout: 60_000 }).toBe(shown("plain"));
    expect(await counter(main)).toBe("1");
    await clean(main);
  }, 120_000);

  it("keeps the running state truthful after a failed activation, and a page that missed it reloads on the next patch", async () => {
    let failures = 0;
    fault = async () => {
      failures += 1;
      fault = async () => undefined;
      throw new Error("P08 injected activation failure");
    };
    const running = await text(main, "#text0");
    await save("source_edit", projectEdit("plain"));
    const failedSeq = headSeq();
    await expect
      .poll(async () => (await lane.runtime.status()).delivery, { timeout: 90_000 })
      .toMatchObject({
        kind: "held",
        stage: "publication-pending",
        acceptedHead: { seq: failedSeq },
        diagnostic: { code: "KST_PROMOTION_STATE_FAILED" },
      });
    expect(failures).toBe(1);
    expect(await text(main, "#text0")).toBe(running);
    await writeRead(main, "#call0", "#reply0");
    // The next edit is served. Its client patch names the failed revision's image as predecessor,
    // which this page never ran: the page reports KST_CLIENT_REVISION_DELIVERY_REFUSED `inapplicable` and reloads without state.
    // The served head carries the failed revision's source, and no row was lost.
    await saveServed("source_edit", projectEdit("helper"));
    expect(headSeq()).toBe(failedSeq + 1);
    await expect.poll(() => text(main, "#title0"), { timeout: 60_000 }).toBe(shown("helper"));
    expect(main.diagnostics).toContainEqual(
      expect.objectContaining({
        code: "KST_CLIENT_REVISION_DELIVERY_REFUSED",
        params: expect.objectContaining({ kind: "inapplicable" }),
      }),
    );
    expect(await text(main, "#text0")).toBe(shown("plain"));
    await writeRead(main, "#call0", "#reply0");
    await main.page.locator("#increment0").click();
    await expect.poll(() => counter(main)).toBe("1");
    main.diagnostics.length = 0;
    await clean(main);
  }, 180_000);

  // A skipped revision filled from the page's actual record is covered in the default lane: in
  // Chrome a page that missed a revision reloads on the next patch (the failed-activation case
  // above). The issuer's answer to a host on another record, the units it
  // lacks and no correspondence, is `interpreted-successor-issuer.test.ts` "states correspondence
  // only when the basis is the authoring predecessor".

  it("reopens from the recorded units after a restart and the first edit after it is warm", async () => {
    // The record and units a new document reads at the served head, before the restart.
    const before = await openPage(context);
    await before.page.goto(lane.runtime.browserUrl);
    await expect.poll(() => text(before, "#text0"), { timeout: 60_000 }).toBe(shown("plain"));
    const served = new Set(before.data.map((row) => row.path));
    expect(served.size).toBeGreaterThan(1);
    await clean(before);
    await before.page.close();
    const seq = headSeq();
    agent.close();
    await main.page.close();
    await stop();
    const reopening = sink.snapshot();
    // The runtime restarts inside this process: drop what the first run compiled, as a new process does.
    resetChunkScanCachesForTests();
    lane = await startRuntime(fixture, overrides);
    await waitForServed(lane, seq);
    await settled(undefined);
    const reopened = sinkTool.workDelta(reopening, sink.snapshot()).counts;
    // Reopen prepares the accepted head once for gate state (cold, reason recovery); it compiles,
    // emits and replaces nothing.
    expect(reopened["service.interpreted.stage.cold.recovery"]).toBe(1);
    expect(reopened["client-executor.compile-jobs.issued"] ?? 0).toBe(0);
    agent = await openAgent(fixture.project);

    main = await openPage(context);
    await main.page.goto(lane.runtime.browserUrl);
    await expect.poll(() => text(main, "#text0"), { timeout: 60_000 }).toBe(shown("plain"));
    expect(await text(main, "#title0")).toBe(shown("helper"));
    await Promise.all(main.pending.splice(0));
    expect(new Set(main.data.map((row) => row.path))).toEqual(served);
    await writeRead(main, "#call0", "#reply0");
    await main.page.locator("#increment0").click();
    await expect.poll(() => counter(main)).toBe("1");

    const first = await measured(main, async () => {
      await saveServed("source_edit", projectEdit("plain"));
      await expect.poll(() => text(main, "#text0"), { timeout: 60_000 }).toBe(shown("plain"));
    });
    // The recovery preparation retained the basis, so the first edit after the restart is warm.
    expect(countsOf(first.service, "service.interpreted.stage")).toEqual({
      "service.interpreted.stage.warm": 1,
    });
    expect(countsOf(first.service, "service.interpreted.units-prepared")).toEqual({
      "service.interpreted.units-prepared.client": 1,
    });
    expect(await counter(main)).toBe("1");
    await clean(main);
  }, 240_000);
  it("delivers an accepted revision in the same document when counter state is ambiguous", async () => {
    const watched = await openPage(context);
    const { page } = watched;
    const path = "src/page0.tsx";
    const before = `import { createSignal } from "solid-js";
export function Page0() {
  const [draft, setDraft] = createSignal("");
  const [[count, setCount]] = [createSignal(0)];
  const [other] = createSignal(0);
  return <section><input id="draft" value={draft()} onInput={event => setDraft(event.currentTarget.value)} />
    <button id="ambiguous" onClick={() => setCount(count() + 1)}>{count() + other()}</button>
    <output id="release">before</output></section>;
}`;
    try {
      await saveServed("source_edit", write({ [path]: before }));
      await page.goto(lane.runtime.browserUrl);
      await page.locator("#draft").fill("keep this text");
      await page.locator("#ambiguous").click();
      await expect.poll(() => text(watched, "#ambiguous")).toBe("1");
      const document = await page.evaluateHandle(() => window.document);
      await saveServed("source_edit", write({ [path]: before.replace(">before<", ">after<") }));
      await expect.poll(() => text(watched, "#release"), { timeout: 60_000 }).toBe("after");
      expect(await page.evaluate((previous) => previous === window.document, document)).toBe(true);
      expect(await page.locator("#draft").inputValue()).toBe("keep this text");
      expect(await text(watched, "#ambiguous")).toBe("0");
    } finally {
      await page.close();
    }
  }, 120_000);
});
