import type { Page, Route } from "playwright";
import { describe, expect, it } from "vitest";

import type { NormProject } from "@karst/nf-transform";
import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";

import { clientInputForRevision, type EmitRevisionInput } from "../src";
import { deriveAuthenticatedAuthoredSiteRoster } from "../../authoring/src/authored-site-occurrences";
import { admitNativeSolidDataCompileWitness } from "../../authoring/src/native-router-query-census";
import { deriveNativeRouterTreeFromWitness } from "../../authoring/src/native-router-tree";
import { deriveProject } from "../../authoring/src/project-derive";
import { runNativeBrowserDifferential } from "./native-browser-differential";

// This browser differential intentionally isolates normalize -> client emit.
// Full-project effects analysis rejects the test-only event payload inspection
// with KST_UNSUPPORTED_SOURCE_FORM (unknown future callback argument used for member authority
// extraction); the daemon Session fixtures separately prove the same handlers
// admission without weakening that gate.
const LOCAL_HANDLER_SOURCE = `import { createSignal } from "solid-js";

const pending = [];

function markConstruction(record, kind) {
  record("construction:" + kind);
  return record;
}

function saveHandler(saving, setSaving, setMessage, run, title, setTitle, record) {
  return async (event) => {
    record("event:" + event.type + ":" + event.currentTarget.tagName + ":" + event.currentTarget.id + ":" + event.isTrusted);
    if (saving()) return;
    setSaving(true);
    setMessage("");
    try {
      await run(title());
      setTitle("");
      setMessage("saved");
    } catch (error) {
      setMessage(String(error));
    } finally {
      setSaving(false);
    }
  };
}

function makeSave(context) {
  return async (event) => {
    context.record("event:" + event.type + ":" + event.currentTarget.tagName + ":" + event.currentTarget.id + ":" + event.isTrusted);
    if (context.saving()) return;
    context.setSaving(true);
    context.setMessage("");
    try {
      await context.run(context.title());
      context.setTitle("");
      context.setMessage("saved");
    } catch (error) {
      context.setMessage(String(error));
    } finally {
      context.setSaving(false);
    }
  };
}

function PositionalEditor(props: { readonly id: string; readonly record: (entry: string) => void }) {
  const [saving, setSaving] = createSignal(false);
  const [message, setMessage] = createSignal("");
  const [title, setTitle] = createSignal("initial");
  const run = (value) => {
    props.record("start:" + props.id + ":" + value);
    return new Promise((resolve, reject) => pending.push({ resolve, reject }));
  };
  return <section id={"editor-" + props.id}>
    <input id={"title-" + props.id} value={title()} onInput={(event) => setTitle(event.currentTarget.value)} />
    <button id={"save-" + props.id} disabled={saving()} onClick={saveHandler(saving, setSaving, setMessage, run, title, setTitle, markConstruction(props.record, "positional"))}>Save</button>
    <span id={"pending-" + props.id}>{String(saving())}</span>
    <span id={"message-" + props.id}>{message()}</span>
  </section>;
}

function NamedObjectEditor(props: { readonly record: (entry: string) => void }) {
  const [saving, setSaving] = createSignal(false);
  const [message, setMessage] = createSignal("");
  const [title, setTitle] = createSignal("initial-object-named");
  const run = (value) => {
    props.record("start:object-named:" + value);
    return new Promise((resolve, reject) => pending.push({ resolve, reject }));
  };
  const save = makeSave({ saving, setSaving, setMessage, run, title, setTitle, record: markConstruction(props.record, "object-named") });
  return <section id="editor-object-named">
    <input id="title-object-named" value={title()} onInput={(event) => setTitle(event.currentTarget.value)} />
    <button id="save-object-named" disabled={saving()} onClick={save}>Save</button>
    <span id="pending-object-named">{String(saving())}</span>
    <span id="message-object-named">{message()}</span>
  </section>;
}

function DirectObjectEditor(props: { readonly record: (entry: string) => void }) {
  const [saving, setSaving] = createSignal(false);
  const [message, setMessage] = createSignal("");
  const [title, setTitle] = createSignal("initial-object-direct");
  const run = (value) => {
    props.record("start:object-direct:" + value);
    return new Promise((resolve, reject) => pending.push({ resolve, reject }));
  };
  return <section id="editor-object-direct">
    <input id="title-object-direct" value={title()} onInput={(event) => setTitle(event.currentTarget.value)} />
    <button id="save-object-direct" disabled={saving()} onClick={makeSave({ saving, setSaving, setMessage, run, title, setTitle, record: markConstruction(props.record, "object-direct") })}>Save</button>
    <span id="pending-object-direct">{String(saving())}</span>
    <span id="message-object-direct">{message()}</span>
  </section>;
}

export function App() {
  const [trace, setTrace] = createSignal("");
  function record(entry) { setTrace((value) => value + entry + "|"); }
  async function finish(id) { record("branch:finish:" + id); }
  async function discard(id) { record("branch:discard:" + id); }
  const mutate = async (id, remove) => {
    if (remove) await discard(id);
    else await finish(id);
  };
  return <main>
    <PositionalEditor id="pos-a" record={record} />
    <PositionalEditor id="pos-b" record={record} />
    <NamedObjectEditor record={record} />
    <DirectObjectEditor record={record} />
    <button id="finish" onClick={() => mutate("row-a", false)}>Finish</button>
    <button id="discard" onClick={() => mutate("row-b", true)}>Discard</button>
    <button id="resolve-handler" onClick={() => pending.shift()?.resolve(true)}>Resolve</button>
    <button id="reject-handler" onClick={() => pending.shift()?.reject(new Error("denied"))}>Reject</button>
    <span id="handler-trace">{trace()}</span>
  </main>;
}
`;

const ROUTER_SUBMISSION_SOURCE = `import { action, createRouter, useAction, useSubmissions } from "@solidjs/router";
import { For } from "solid-js";

const save = action(async (value) => {
  await fetch("/submission-control/" + value);
  return "saved-" + value;
}, "local-submission-history");

function retryLatest(submissions) {
  return async () => {
    try { await submissions.at(-1)?.retry(); } finally { await fetch("/submission-settled/retry"); }
  };
}

function clearLatest(submissions) {
  return () => submissions.at(-1)?.clear();
}

export function App() {
  const submissions = useSubmissions(save);
  const run = useAction(save);
  async function submitOk() {
    try { await run("ok"); } catch {} finally { await fetch("/submission-settled/ok"); }
  }
  async function submitBad() {
    try { await run("bad"); } catch {}
  }
  return <main>
    <button id="submit-ok" onClick={submitOk}>Submit ok</button>
    <button id="submit-bad" onClick={submitBad}>Submit bad</button>
    <button id="retry" onClick={retryLatest(submissions)}>Retry</button>
    <button id="clear" onClick={clearLatest(submissions)}>Clear</button>
    <span id="length">{submissions.length}</span>
    <span id="latest">{submissions.at(-1)?.result ?? (submissions.length === 0 ? "none" : "error")}</span>
    <ul id="rows"><For each={submissions}>{(submission) => <li>{submission.result ?? String(submission.error)}</li>}</For></ul>
  </main>;
}

const Router = createRouter({ routes: [{ path: "/", component: App }] });
export default function Root() { return <Router>{(props) => props.children}</Router>; }
`;

// This routes the exact program browser source through full project derivation before re-admitting
// its native witness for client emission. The runtime trace below remains the single behavior proof.
async function fullAdmittedNativeInputFor(
  source: string,
  projectId: string,
): Promise<EmitRevisionInput> {
  const sources = [{ path: "app/main.tsx", source }];
  const pins = Object.freeze({
    programId: `program:${projectId}`,
    activationId: `activation:${projectId}`,
  });
  const derived = await deriveProject(sources, { routing: undefined, artifactPins: pins });
  const project: NormProject = {
    autofixCount: derived.autofixCount,
    rewrites: Object.freeze([]),
    classDegrades: [],
    files: derived.files.map((file) => ({
      path: file.path,
      nf: file.module.nf,
      imports: file.imports,
    })),
  };
  const witness = derived.nativeSolidDataCompileWitness;
  if (witness === undefined) throw new Error("deriveProject returned no native Solid data witness");
  const admittedNative = await admitNativeSolidDataCompileWitness(witness, project);
  const nativeRouterTree = deriveNativeRouterTreeFromWitness({ witness });
  const input = clientInputForRevision({
    routing: undefined,
    project,
    projectId,
    authoredSiteRoster: deriveAuthenticatedAuthoredSiteRoster(
      derived,
      Object.freeze({
        sessionId: "handler-authoring-conformance",
        walEpoch: "handler-authoring-conformance-v1",
        seq: 0,
        projectId: `npr2_b3:${"2".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
      }),
    ),
    nativeRouterQueries: admittedNative.queryCensus,
    nativeRouterTree,
    nativeRouterActionEmission: admittedNative.actionEmission,
  });
  if (input === undefined) throw new Error("clientInputForRevision returned undefined");
  return input;
}

async function waitForPending(page: Page, id: string): Promise<void> {
  await page.waitForFunction(
    (target) => document.querySelector(`#pending-${target}`)?.textContent === "true",
    id,
  );
}

function deferred<T>(): {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
} {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((accept) => {
    resolve = accept;
  });
  return { promise, resolve };
}

async function localHandlerObservation(page: Page) {
  const read = () =>
    page.evaluate(() => ({
      states: Object.fromEntries(
        ["pos-a", "pos-b", "object-named", "object-direct"].map((id) => [
          id,
          {
            title: (document.querySelector(`#title-${id}`) as HTMLInputElement | null)?.value,
            pending: document.querySelector(`#pending-${id}`)?.textContent,
            message: document.querySelector(`#message-${id}`)?.textContent,
          },
        ]),
      ),
      trace: (document.querySelector("#handler-trace")?.textContent ?? "")
        .split("|")
        .filter(Boolean),
    }));

  await page.locator("#save-pos-a").waitFor({ state: "attached" });
  const constructed = await read();
  await page.locator("#title-pos-a").fill("latest-a");
  await page.locator("#save-pos-a").click();
  await waitForPending(page, "pos-a");
  const firstPending = await read();
  await page.locator("#resolve-handler").click();
  await page.waitForFunction(
    () => document.querySelector("#message-pos-a")?.textContent === "saved",
  );
  const firstSettled = await read();

  await page.locator("#title-pos-b").fill("latest-b");
  await page.locator("#save-pos-b").click();
  await waitForPending(page, "pos-b");
  const independent = await read();
  await page.locator("#reject-handler").click();
  await page.waitForFunction(
    () => document.querySelector("#message-pos-b")?.textContent === "Error: denied",
  );
  const rejected = await read();

  await page.locator("#title-object-named").fill("latest-object-named");
  await page.locator("#save-object-named").click();
  await waitForPending(page, "object-named");
  await page.locator("#resolve-handler").click();
  await page.waitForFunction(
    () => document.querySelector("#message-object-named")?.textContent === "saved",
  );

  await page.locator("#title-object-direct").fill("latest-object-direct");
  await page.locator("#save-object-direct").click();
  await waitForPending(page, "object-direct");
  await page.locator("#resolve-handler").click();
  await page.waitForFunction(
    () => document.querySelector("#message-object-direct")?.textContent === "saved",
  );
  await page.locator("#finish").click();
  await page.locator("#discard").click();
  const final = await read();
  return { constructed, firstPending, firstSettled, independent, rejected, final };
}

async function submissionObservation(
  page: Page,
  takeSubmissionRoute: () => Promise<Route>,
  waitForSettlement: () => Promise<void>,
) {
  const read = () =>
    page.evaluate(() => ({
      length: document.querySelector("#length")?.textContent,
      latest: document.querySelector("#latest")?.textContent,
      rows: [...document.querySelectorAll("#rows li")].map((row) => row.textContent),
    }));
  try {
    await page.locator("#submit-ok").waitFor({ state: "attached", timeout: 2_000 });
  } catch {
    const state = await page.evaluate(() => ({
      html: document.querySelector("#root")?.innerHTML,
      diagnostics: (globalThis as unknown as { __NATIVE_DIAGNOSTICS?: unknown })
        .__NATIVE_DIAGNOSTICS,
    }));
    throw new Error(`Router did not mount: ${JSON.stringify(state)}`);
  }
  const initial = await read();
  await page.locator("#submit-ok").click();
  const pendingSuccess = await read();
  const successSettled = waitForSettlement();
  await (await takeSubmissionRoute()).fulfill({ status: 200, body: "saved" });
  await successSettled;
  await page.waitForFunction(() => document.querySelector("#latest")?.textContent === "saved-ok");
  const succeeded = await read();

  await page.locator("#submit-bad").click();
  await (await takeSubmissionRoute()).abort("failed");
  await page.waitForFunction(() => document.querySelector("#latest")?.textContent === "error");
  const rejected = await read();

  await page.locator("#retry").click();
  const retrying = await read();
  const retrySettled = waitForSettlement();
  await (await takeSubmissionRoute()).fulfill({ status: 200, body: "saved" });
  await retrySettled;
  await page.waitForFunction(() => document.querySelector("#length")?.textContent === "2");
  const retried = await read();
  await page.locator("#clear").click();
  await page.waitForFunction(() => document.querySelector("#length")?.textContent === "1");
  const cleared = await read();
  return { initial, pendingSuccess, succeeded, rejected, retrying, retried, cleared };
}

describe("native handler authoring", () => {
  it("matches stock Solid construction, event, current-read, settlement, and instance behavior", async () => {
    const observed = await runNativeBrowserDifferential({
      source: LOCAL_HANDLER_SOURCE,
      projectId: "handler-authoring-local",
      observe: localHandlerObservation,
    });

    expect(observed.errors).toEqual([]);
    expect(observed.emitted).toEqual(observed.stock);
    expect(observed.emitted.constructed.trace).toEqual([
      "construction:positional",
      "construction:positional",
      "construction:object-named",
      "construction:object-direct",
    ]);
    expect(observed.emitted.firstPending.states).toMatchObject({
      "pos-a": { title: "latest-a", pending: "true", message: "" },
      "pos-b": { title: "initial", pending: "false", message: "" },
    });
    expect(observed.emitted.firstSettled.states["pos-a"]).toEqual({
      title: "",
      pending: "false",
      message: "saved",
    });
    expect(observed.emitted.independent.states["pos-b"]).toMatchObject({
      title: "latest-b",
      pending: "true",
    });
    expect(observed.emitted.rejected.states["pos-b"]).toEqual({
      title: "latest-b",
      pending: "false",
      message: "Error: denied",
    });
    expect(observed.emitted.final.trace).toEqual([
      "construction:positional",
      "construction:positional",
      "construction:object-named",
      "construction:object-direct",
      "event:click:BUTTON:save-pos-a:true",
      "start:pos-a:latest-a",
      "event:click:BUTTON:save-pos-b:true",
      "start:pos-b:latest-b",
      "event:click:BUTTON:save-object-named:true",
      "start:object-named:latest-object-named",
      "event:click:BUTTON:save-object-direct:true",
      "start:object-direct:latest-object-direct",
      "branch:finish:row-a",
      "branch:discard:row-b",
    ]);
  }, 60_000);
});

describe("local native Router submission history", () => {
  it("matches stock Router for settled length, latest, For rows, retry, and clear", async () => {
    let nextSubmission = deferred<Route>();
    let nextSettlement = deferred<void>();
    const takeSubmissionRoute = async () => {
      const pending = nextSubmission;
      const route = await pending.promise;
      nextSubmission = deferred<Route>();
      return route;
    };
    const waitForSettlement = async () => {
      const pending = nextSettlement;
      await pending.promise;
      nextSettlement = deferred<void>();
    };
    const admittedInput = await fullAdmittedNativeInputFor(
      ROUTER_SUBMISSION_SOURCE,
      "handler-authoring-submissions",
    );
    const observed = await runNativeBrowserDifferential({
      source: ROUTER_SUBMISSION_SOURCE,
      projectId: "handler-authoring-submissions",
      admittedInput,
      ecosystemSpecifiers: ["@solidjs/router"],
      stockRouterComponent: "App",
      browserPathname: "/",
      configurePage: (page) => {
        void page.route("**/submission-control/**", (route) => {
          nextSubmission.resolve(route);
        });
        void page.route("**/submission-settled/**", async (route) => {
          await route.fulfill({ status: 200, body: "settled" });
          nextSettlement.resolve(undefined);
        });
      },
      observe: (page) => submissionObservation(page, takeSubmissionRoute, waitForSettlement),
      afterDispose: async (page, dispose) => {
        const before = await page.evaluate(() => {
          const node = document.querySelector("#length");
          (globalThis as unknown as { __DETACHED_LENGTH?: Element | null }).__DETACHED_LENGTH =
            node;
          return node?.textContent ?? null;
        });
        await page.locator("#submit-ok").click();
        const route = await takeSubmissionRoute();
        await dispose();
        const settled = waitForSettlement();
        await route.fulfill({ status: 200, body: "late" });
        await settled;
        return page.evaluate(
          (prior) => ({
            before: prior,
            after:
              (globalThis as unknown as { __DETACHED_LENGTH?: Element | null }).__DETACHED_LENGTH
                ?.textContent ?? null,
            rootChildren: document.querySelector("#root")?.childElementCount ?? -1,
            mounted: document.querySelector("#length") !== null,
          }),
          before,
        );
      },
    });

    expect(observed.errors).toEqual([]);
    expect(observed.emitted).toEqual(observed.stock);
    expect(observed.emitted).toEqual({
      initial: { length: "0", latest: "none", rows: [] },
      pendingSuccess: { length: "0", latest: "none", rows: [] },
      succeeded: { length: "1", latest: "saved-ok", rows: ["saved-ok"] },
      rejected: {
        length: "2",
        latest: "error",
        rows: ["saved-ok", "TypeError: Failed to fetch"],
      },
      retrying: {
        length: "2",
        latest: "error",
        rows: ["saved-ok", "TypeError: Failed to fetch"],
      },
      retried: { length: "2", latest: "saved-bad", rows: ["saved-ok", "saved-bad"] },
      cleared: { length: "1", latest: "saved-ok", rows: ["saved-ok"] },
    });
    expect(observed.disposed?.emitted).toEqual({
      before: "1",
      after: "1",
      rootChildren: 0,
      mounted: false,
    });
    expect(observed.disposed?.stock).toEqual(observed.disposed?.emitted);
  }, 60_000);
});

const LOCAL_REF_CELL_SOURCE = `import { createSignal } from "solid-js";

function Field(props: { readonly id: string }) {
  let input: HTMLInputElement | undefined;
  const early = input === undefined ? "empty" : "set";
  const [seen, setSeen] = createSignal("none");
  const [label, setLabel] = createSignal("");
  function read() {
    setSeen(input?.value ?? "missing");
  }
  return <section id={"field-" + props.id}>
    <span id={"early-" + props.id}>{early}</span>
    <input id={"input-" + props.id} ref={(element) => { input = element; }} onInput={(event) => setLabel(event.currentTarget.value)} />
    <button id={"read-" + props.id} onClick={read}>Read</button>
    <span id={"seen-" + props.id}>{seen()}</span>
    <span id={"label-" + props.id}>{label()}</span>
  </section>;
}

export function App() {
  return <main>
    <Field id="a" />
    <Field id="b" />
  </main>;
}
`;

async function observeLocalRefs(page: Page) {
  const read = () =>
    page.evaluate(() => ({
      earlyA: document.querySelector("#early-a")?.textContent,
      earlyB: document.querySelector("#early-b")?.textContent,
      seenA: document.querySelector("#seen-a")?.textContent,
      seenB: document.querySelector("#seen-b")?.textContent,
      labelA: document.querySelector("#label-a")?.textContent,
      labelB: document.querySelector("#label-b")?.textContent,
    }));
  try {
    await page.locator("#input-a").waitFor({ state: "attached", timeout: 2_000 });
  } catch {
    const state = await page.evaluate(() => ({
      html: document.querySelector("#root")?.innerHTML,
      diagnostics: (globalThis as unknown as { __NATIVE_DIAGNOSTICS?: unknown })
        .__NATIVE_DIAGNOSTICS,
    }));
    throw new Error(`ref-cell app did not mount: ${JSON.stringify(state)}`);
  }
  const mounted = await read();
  await page.locator("#input-a").fill("alpha");
  await page.locator("#read-a").click();
  await page.waitForFunction(() => document.querySelector("#seen-a")?.textContent === "alpha");
  const afterA = await read();
  await page.locator("#input-b").fill("beta");
  await page.locator("#read-b").click();
  await page.waitForFunction(() => document.querySelector("#seen-b")?.textContent === "beta");
  const afterB = await read();
  return { mounted, afterA, afterB };
}

describe("local DOM-ref cells", () => {
  it("matches stock Solid for ref-then-handler, premature read, and two instances", async () => {
    const observed = await runNativeBrowserDifferential({
      source: LOCAL_REF_CELL_SOURCE,
      projectId: "local-ref-cell",
      observe: observeLocalRefs,
    });

    expect(observed.errors).toEqual([]);
    expect(observed.emitted).toEqual(observed.stock);
    expect(observed.emitted.mounted).toEqual({
      earlyA: "empty",
      earlyB: "empty",
      seenA: "none",
      seenB: "none",
      labelA: "",
      labelB: "",
    });
    expect(observed.emitted.afterA).toEqual({
      earlyA: "empty",
      earlyB: "empty",
      seenA: "alpha",
      seenB: "none",
      labelA: "alpha",
      labelB: "",
    });
    expect(observed.emitted.afterB).toEqual({
      earlyA: "empty",
      earlyB: "empty",
      seenA: "alpha",
      seenB: "beta",
      labelA: "alpha",
      labelB: "beta",
    });
  }, 60_000);
});
