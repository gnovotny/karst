import { readFileSync, readdirSync, rmSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { chromium } from "playwright";

import {
  REPORT_ONLY_PATCH_CODES,
  blockingPatchDiagnostics,
  evaluateProductionDelivery,
  validateChannelProductionEvidence,
  validateImageProductionEvidence,
} from "./integration.mjs";
import { HERE, REPO, WALKER } from "./paths.mjs";
import { serveMemory } from "./serve.mjs";
import {
  CARRIED_STEPS,
  POST_PATCH_STEPS,
  STAGE_A_MUTATION_STEPS,
  STAGE_A_STEPS,
  STEPS,
  TRANSIENT_STEP,
} from "./steps.mjs";

const LEAVE_PIN = JSON.parse(readFileSync(path.join(HERE, "leave-set.json"), "utf8"));
const RELOAD_APPLICATION_FAILURE_KEY = "karst-reload-application-failure";
const RELOAD_COLLISION_MESSAGE =
  "applyPatch invariant failed after: Execution context was destroyed, most likely because of a navigation.";
const RELOAD_PRE_NAVIGATION_FAILURE_MESSAGE = "probe authored failure before navigation";
const RELOAD_NAVIGATION_TIMEOUT_MS = 5_000;
const PATCH_SETTLEMENT_TIMEOUT_MS = 30_000;
let patchSettlementSequence = 0;

function stockHtml(appUrl) {
  return `<!doctype html>
<html><head><meta charset="utf-8"></head><body>
<div id="root"></div>
<script type="module">
import * as app from ${JSON.stringify(appUrl)};
import { installHost } from "/host.mjs";
installHost();
globalThis.__KARST_LEAVE_PIN = ${JSON.stringify(LEAVE_PIN.stock)};
globalThis.__KARST_SOLID = app;
app.mount(document.getElementById("root"));
globalThis.__KARST_READY = true;
</script>
</body></html>
`;
}

function clientHtml(
  manifest,
  { navigateOnReload = false, failAfterReload = null, failBeforeReload = null } = {},
) {
  return `<!doctype html>
<html><head><meta charset="utf-8"></head><body>
<div id="root"></div>
<script type="module">
import { installHost } from "/host.mjs";
installHost();
// The accepted project owns a native Router rooted at the application root. These named harness
// documents are transport fixtures, not application routes, so mount at the
// application URL and restore the document URL before any reload probe runs.
const harnessUrl = location.href;
history.replaceState(history.state, "", "/");
globalThis.__KARST_LEAVE_PIN = ${JSON.stringify(LEAVE_PIN.client)};
const manifest = ${JSON.stringify(manifest)};
globalThis.__KARST_REVISION = {
  imageId: manifest.imageId,
  projectId: manifest.projectId,
};
const lib = await import(manifest.library[0].url);
globalThis.__KARST_SENTINEL_BEFORE_BOOT =
  globalThis[Symbol.for("karst.solid")] !== undefined;
globalThis.__KARST_FX = [];
globalThis.__KARST_ERRORS = [];
globalThis.__KARST_DIAGNOSTICS = [];
globalThis.__KARST_RELOADS = 0;
globalThis.__KARST_FLUSH = lib.flush;
globalThis.__KARST_SOLID = lib;
const importModule = (url) => import(url);
const admittedImportTables = new Map();
const admitImportTables = (revision) => {
  for (const table of revision.authoredImportTables ?? []) {
    admittedImportTables.set(table.tableId, table);
  }
};
admitImportTables(manifest);
const moduleBroker = {
  importServed: (ref) => importModule(ref.url),
  importAuthored: async (request) => {
    const table = admittedImportTables.get(request.tableId);
    const entry = table?.entries.find(
      (candidate) => candidate.authoredSpecifier === request.authoredSpecifier,
    );
    if (entry === undefined) throw new Error("unadmitted authored import");
    if (entry.target.kind !== "module") throw new Error("unexpected project namespace import");
    return moduleBroker.importServed(entry.target.ref);
  },
};
// Instrumentation seam: the main trace records a reload request because
// navigating would destroy that trace. /reload.html enables the same port's
// real location.reload() branch, which Playwright observes separately.
globalThis.__KARST_INSTRUMENT_RELOAD_REQUEST = () => {
  globalThis.__KARST_RELOADS += 1;
  if (${JSON.stringify(navigateOnReload)}) {
    const key = "karst-reload-requests";
    sessionStorage.setItem(key, String(Number(sessionStorage.getItem(key) ?? "0") + 1));
    const failure = ${JSON.stringify(failAfterReload)};
    if (failure !== null) {
      sessionStorage.setItem(${JSON.stringify(RELOAD_APPLICATION_FAILURE_KEY)}, failure);
    }
    location.reload();
  }
};
const ports = {
  importModule,
  // Production boot reads moduleBroker.importServed. importModule is not a
  // substitute; this adapter is the same wrap client-boot.test.ts uses.
  moduleBroker,
  mount: document.getElementById("root"),
  invocation: {
    accept() {
      return Promise.resolve({
        ok: false,
        code: "KST_SERVER_TRANSPORT_UNAVAILABLE",
        fault: "system",
        message: "pre-accept transport/session infrastructure refusal",
        repair: { id: "retry-after", params: { phase: "pre-accept" } },
      });
    },
    acceptServerReference() {
      return Promise.resolve({
        ok: false,
        code: "KST_SERVER_TRANSPORT_UNAVAILABLE",
        fault: "system",
        message: "pre-accept transport/session infrastructure refusal",
        repair: { id: "retry-after", params: { phase: "pre-accept" } },
      });
    },
  },
  // Exact library replacement uses ClientExactReloadPort. This probe is the
  // library-hash crossing itself, so the harness supplies a write-accepting
  // slot; the next document boots cold.
  reloadState: {
    port: {
      projectId: "todo",
      write: () => ({ outcome: "written" }),
      read: () => undefined,
      inspect: () => ({ outcome: "empty" }),
      clear: () => ({ outcome: "empty" }),
      displaceStale: () => ({ outcome: "empty" }),
    },
    admit: () => ({ ok: true }),
    integrityNote: (reason, params) => ({
      code: "KST_RELOAD_STATE_REFUSED",
      message: reason,
      params: params ?? {},
      fault: "system",
      repairId: "report-system-fault",
    }),
  },
  exactReload: {
    reloadScopeId: "reload:todo",
    resolveExactReload: async () => ({ ok: true }),
    prepareExactReload: async ({ intent }) => ({
      ok: true,
      preparation: {
        preparationId: "erp:differential",
        intent,
        recordDigest: "b3:" + "0".repeat(64),
      },
    }),
    replaceDocument: () => globalThis.__KARST_INSTRUMENT_RELOAD_REQUEST(),
  },
  report: (d) => {
    // Carry the attribution pair, not just code/message/params. The page port
    // is what the real shell does with a client diagnostic, and the whole point
    // of the fault axis travelling from the emit site is that this hop keeps
    // it - a harness that drops it here cannot notice it being dropped there.
    const diagnostic = {
      code: d.code,
      fault: d.fault,
      repairId: d.repairId,
      message: d.message ?? "",
      params: d.params ?? {},
      ...(d.contained === undefined ? {} : { contained: d.contained }),
    };
    globalThis.__KARST_DIAGNOSTICS.push(diagnostic);
    globalThis.__KARST_ERRORS.push(
      diagnostic.code + ":" + diagnostic.message + ":" + JSON.stringify(diagnostic.params),
    );
  },
};
globalThis.__KARST_IMPORT_MODULE = ports.importModule;
globalThis.__KARST_APPLY_PATCH = (next) => {
  const failure = ${JSON.stringify(failBeforeReload)};
  if (failure !== null) throw new Error(failure);
  admitImportTables(next);
  return lib.bootClientRevision.applyPatch(next, ports).then((handle) => {
    try {
      handle.commit();
    } catch (error) {
      // Failed/partial prepare commit is KST_ACTIVATION_TRANSACTION_FAILED and must not reveal. A throw
      // after a clean prepare (empty handle.failed) is still a real failure.
      if (!handle.failed.some((row) => !${JSON.stringify(REPORT_ONLY_PATCH_CODES)}.includes(row.code))) throw error;
    }
    return { landed: handle.landed, failed: handle.failed };
  });
};
await lib.bootClientRevision(manifest, ports);
history.replaceState(history.state, "", harnessUrl);
globalThis.__KARST_READY = true;
</script>
</body></html>
`;
}

async function launchChrome() {
  const browser = await chromium.launch({
    channel: "chrome",
    headless: process.env.HEADFUL ? false : true,
    args: ["--no-sandbox", "--disable-gpu"],
  });
  const context = await browser.newContext();
  return {
    browser,
    context,
    async close() {
      await context.close();
      await browser.close();
    },
  };
}

function trackedPage(context) {
  return context.newPage().then((page) => {
    const errors = [];
    page.on("pageerror", (error) => {
      errors.push(`pageerror: ${error?.name ?? "Error"}: ${String(error?.message ?? error)}`);
    });
    page.on("console", (message) => {
      if (message.type() === "error") {
        const location = message.location();
        const source = location.url
          ? `${location.url}:${location.lineNumber ?? 0}:${location.columnNumber ?? 0}`
          : "unknown-source";
        errors.push(`console: ${source}: ${message.text()}`);
      }
    });
    return { page, errors };
  });
}

async function settle(page) {
  await page.evaluate(async () => {
    const flush = globalThis.__KARST_FLUSH;
    if (typeof flush === "function") flush();
    for (let i = 0; i < 6; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function applyPatchReceipt(page, manifest) {
  patchSettlementSequence += 1;
  const key = `__karst_patch_settlement_${patchSettlementSequence}`;
  await page.evaluate(
    ({ key: settlementKey, next }) => {
      const settlement = { status: "pending" };
      globalThis[settlementKey] = settlement;
      try {
        const pending = globalThis.__KARST_APPLY_PATCH(next);
        // CDP does not retain a promise strongly while Runtime.callFunctionOn
        // awaits it. Keep the product promise and its result inside the page,
        // then transport only the already-settled receipt below.
        settlement.pending = pending;
        Promise.resolve(pending).then(
          (receipt) => {
            settlement.status = "resolved";
            settlement.receipt = {
              landed: [...receipt.landed],
              failed: [...receipt.failed],
            };
            delete settlement.pending;
          },
          (error) => {
            settlement.status = "rejected";
            settlement.error = {
              name: error instanceof Error ? error.name : "Error",
              message: error instanceof Error ? error.message : String(error),
            };
            delete settlement.pending;
          },
        );
      } catch (error) {
        settlement.status = "rejected";
        settlement.error = {
          name: error instanceof Error ? error.name : "Error",
          message: error instanceof Error ? error.message : String(error),
        };
      }
    },
    { key, next: manifest },
  );

  try {
    await page.waitForFunction(
      (settlementKey) => globalThis[settlementKey]?.status !== "pending",
      key,
      { timeout: PATCH_SETTLEMENT_TIMEOUT_MS },
    );
    const settled = await page.evaluate((settlementKey) => {
      const value = globalThis[settlementKey];
      delete globalThis[settlementKey];
      return value;
    }, key);
    if (settled?.status === "resolved") return settled.receipt;
    if (settled?.status === "rejected") {
      const error = new Error(settled.error?.message ?? "patch application rejected");
      error.name = settled.error?.name ?? "Error";
      throw error;
    }
    throw new Error("patch settlement disappeared before receipt transport");
  } catch (error) {
    if (!page.isClosed()) {
      await page
        .evaluate((settlementKey) => {
          delete globalThis[settlementKey];
        }, key)
        .catch(() => undefined);
    }
    throw error;
  }
}

async function openReady(tracked, origin, pathName) {
  const { page, errors } = tracked;
  await page.goto(`${origin}${pathName}`, { waitUntil: "networkidle" });
  try {
    await page.waitForFunction(() => globalThis.__KARST_READY === true, null, {
      timeout: 30_000,
    });
  } catch (error) {
    const extra = errors.join(" | ");
    throw new Error(
      `boot timeout on ${pathName}: ${error instanceof Error ? error.message : String(error)}` +
        `${extra ? ` :: ${extra}` : ""}`,
    );
  }
}

async function act(page, step) {
  try {
    if (step.type) {
      const locator = page.locator(step.type.selector);
      await locator.waitFor({ state: "visible", timeout: 10_000 });
      await locator.fill(step.type.text);
    }
    if (step.click) await page.locator(step.click).click();
    if (step.thenClick) await page.locator(step.thenClick).click();
    await settle(page);
  } catch (error) {
    const state = await page.evaluate(() => ({
      ready: globalThis.__KARST_READY,
      errors: globalThis.__KARST_ERRORS,
      diagnostics: globalThis.__KARST_DIAGNOSTICS,
      faults:
        typeof globalThis.__KARST_SOLID?.clientFaults === "function"
          ? globalThis.__KARST_SOLID.clientFaults().map((fault) => ({
              slot: fault.slot,
              error: String(fault.error),
            }))
          : undefined,
    }));
    throw new Error(
      `differential step ${JSON.stringify(step.id)} failed: ${JSON.stringify(state)}\n${await page.content()}`,
      { cause: error },
    );
  }
}

async function driveColdPage(tracked, origin, pathName) {
  const { page } = tracked;
  await openReady(tracked, origin, pathName);
  const steps = [];
  for (const step of STEPS) {
    if (step.leftover) {
      await page.evaluate((kind) => globalThis.__KARST_BEFORE_LEFTOVER(kind), step.leftover);
    }
    await act(page, step);
    const snapshot = await page.evaluate((label) => globalThis.__KARST_CAPTURE(label), step.id);
    if (step.leftover) snapshot.leftoverKind = step.leftover;
    steps.push(snapshot);
  }
  const extra = await page.evaluate(() => globalThis.__KARST_EDGE_TESTS());
  const results = await componentResultEvidence(page);
  const sentinel = await page.evaluate(() => globalThis.__KARST_SENTINEL_BEFORE_BOOT === true);
  const revision = await page.evaluate(() => globalThis.__KARST_REVISION ?? null);
  return { steps, extra, results, sentinel, revision };
}

async function effectStep(page, label) {
  await page.evaluate((value) => globalThis.__KARST_STEP_EFFECT(value), label);
  await settle(page);
}

async function capture(page, label) {
  return page.evaluate((value) => globalThis.__KARST_CAPTURE(value), label);
}

async function componentResultEvidence(page) {
  return page.evaluate(() => {
    const text = (id) => document.getElementById(id)?.textContent ?? null;
    const count = (id) => document.querySelectorAll(`#${id}`).length;
    return {
      fragment: [text("result-fragment-one"), text("result-fragment-two")],
      emptyFragment: text("result-empty-fragment"),
      scalar: { string: text("result-string"), number: text("result-number") },
      emptyValues: {
        boolean: text("result-boolean"),
        null: text("result-null"),
        undefined: text("result-undefined"),
        object: text("result-object"),
        promise: text("result-promise"),
      },
      branches: {
        early: text("result-early"),
        middle: text("result-middle"),
        late: text("result-late"),
      },
      postReturn: {
        value: text("result-post-return"),
        order: text("result-post-return-order"),
      },
      componentCount: count("component-results"),
      duplicateResultIds: [
        "result-fragment-one",
        "result-fragment-two",
        "result-string",
        "result-number",
        "result-boolean",
        "result-null",
        "result-undefined",
        "result-object",
        "result-promise",
        "result-early",
        "result-middle",
        "result-late",
        "result-post-return",
        "result-post-return-order",
      ].filter((id) => count(id) !== 1),
    };
  });
}

async function stageAEvidence(page) {
  return page.evaluate(() => {
    const text = (id) => document.getElementById(id)?.textContent ?? null;
    const state = (globalThis.__KARST_STAGE_A_NODE_TOKENS ??= {});
    const lifecycle = (name, selector) => {
      const list = (state[name] ??= { next: 1, tokens: new WeakMap() });
      return [...document.querySelectorAll(selector)]
        .map((element) => {
          let token = list.tokens.get(element);
          if (token === undefined) {
            token = list.next;
            list.next += 1;
            list.tokens.set(element, token);
          }
          return `${element.textContent ?? ""}@${token}`;
        })
        .join(",");
    };
    return {
      handlers: {
        H1: text("stage-a-h1-value"),
        H2: text("stage-a-h2-value"),
        H3: text("stage-a-h3-value"),
        H4: text("stage-a-h4-value"),
        H5: text("stage-a-h5-value"),
      },
      getter: {
        same: text("stage-a-s1-same"),
        immediate: text("stage-a-s1-immediate"),
        retained: text("stage-a-s1-retained"),
        subscribeCount: Number(text("stage-a-s1-subscribed")),
        unsubscribeCount: Number(text("stage-a-c1-unsubscribed")),
        cleanupAttempts: Number(text("stage-a-c1-attempts")),
        cleanupOwner: text("stage-a-c1-owner"),
      },
      writes: {
        W1: text("stage-a-w1"),
        W2: text("stage-a-w2"),
        W3: text("stage-a-w3"),
      },
      forRows: {
        F1: text("stage-a-f1"),
        F2: text("stage-a-f2"),
      },
      forLifecycle: {
        F1Keyed: lifecycle("F1Keyed", "#stage-a-f1-keyed .stage-a-f1-keyed-row"),
        F1Indexed: lifecycle("F1Indexed", "#stage-a-f1-indexed .stage-a-f1-indexed-row"),
        F2Keyed: lifecycle("F2Keyed", "#stage-a-f2 .stage-a-f2-row"),
        F2Indexed: lifecycle("F2Indexed", "#stage-a-f2-indexed .stage-a-f2-indexed-row"),
        F1Selected:
          text("stage-a-f1-mode") === "indexed"
            ? lifecycle("F1Selected", "#stage-a-f1-indexed .stage-a-f1-indexed-row")
            : lifecycle("F1Selected", "#stage-a-f1-keyed .stage-a-f1-keyed-row"),
        F2Selected:
          text("stage-a-f2-mode") === "indexed"
            ? lifecycle("F2Selected", "#stage-a-f2-indexed .stage-a-f2-indexed-row")
            : lifecycle("F2Selected", "#stage-a-f2 .stage-a-f2-row"),
      },
      forModes: {
        F1: text("stage-a-f1-mode"),
        F2: text("stage-a-f2-mode"),
      },
      data: {
        G1: text("stage-a-g1"),
        G2: text("stage-a-g2"),
        C2: text("stage-a-c2"),
      },
    };
  });
}

async function driveStageAPage(tracked) {
  const { page, errors } = tracked;
  const observations = { initial: await stageAEvidence(page) };
  for (const step of STAGE_A_STEPS) {
    await act(page, step);
    const observed = await stageAEvidence(page);
    if (step.id === "stage-a-h5-held") observations.held = observed;
    if (step.id === "stage-a-f2-ready-1") observations.f2Ready1 = observed;
    if (step.id === "stage-a-f2-loading-2") observations.f2Loading2 = observed;
    observations.final = observed;
  }
  const canonical = { ...observations, errors: [...errors] };
  for (const step of STAGE_A_MUTATION_STEPS) await act(page, step);
  return {
    ...canonical,
    mutation: {
      initial: canonical.initial,
      held: canonical.held,
      f2Ready1: canonical.f2Ready1,
      f2Loading2: canonical.f2Loading2,
      final: await stageAEvidence(page),
      errors: [...errors],
    },
  };
}

async function runStageA({ context, origin }) {
  const stock = await trackedPage(context);
  const client = await trackedPage(context);
  await openReady(stock, origin, "/stock-v1.html");
  await openReady(client, origin, "/client.html");
  const stockEvidence = await driveStageAPage(stock);
  const clientEvidence = await driveStageAPage(client);
  await stock.page.close();
  await client.page.close();
  return { stock: stockEvidence, client: clientEvidence };
}

async function patchState(page, version) {
  return page.evaluate((nextVersion) => {
    const rows = [...document.querySelectorAll("#items > li")].map((row) => ({
      title: row.querySelector(".title")?.textContent ?? "",
      done: row.querySelector(".done")?.textContent ?? "",
      rev: row.querySelector(".rev")?.textContent ?? "",
    }));
    return {
      version: nextVersion,
      draft: document.getElementById("draft")?.textContent ?? "",
      rows,
      branchRev: document.getElementById("branch-rev")?.textContent ?? "",
    };
  }, version);
}

async function setTransient(page) {
  return page.evaluate((step) => globalThis.__KARST_SET_TRANSIENT(step), TRANSIENT_STEP);
}

async function transientLost(page) {
  return page.evaluate((step) => globalThis.__KARST_TRANSIENT_LOST(step), TRANSIENT_STEP);
}

async function drivePatchPath({ context, origin, manifests }) {
  const client = await trackedPage(context);
  const stock = await trackedPage(context);
  await openReady(client, origin, "/client.html");
  for (const step of CARRIED_STEPS) {
    await act(client.page, step);
  }

  const clientSteps = [];
  const stockSteps = [];
  const patches = [];
  for (const version of ["v2", "v3"]) {
    if (version === "v3") {
      await client.page.evaluate(() => {
        globalThis.__KARST_FX.length = 0;
      });
    }
    const transientBefore = await setTransient(client.page);
    const successorHostBefore = await client.page.evaluate(() => {
      const host = document.getElementById("task-list");
      globalThis.__KARST_SUCCESSOR_HOST = host;
      return { present: host != null, count: document.querySelectorAll("#task-list").length };
    });
    const applied = await applyPatchReceipt(client.page, manifests[version]);
    await settle(client.page);
    const successorHostAfter = await client.page.evaluate(() => ({
      sameHost: document.getElementById("task-list") === globalThis.__KARST_SUCCESSOR_HOST,
      count: document.querySelectorAll("#task-list").length,
    }));

    await openReady(stock, origin, `/stock-${version}.html`);
    await client.page.evaluate(() => globalThis.__KARST_ENABLE_EFFECT_TRACE());
    await stock.page.evaluate(() => globalThis.__KARST_ENABLE_EFFECT_TRACE());

    const patchLabel = `patch-${version}`;
    await effectStep(client.page, patchLabel);
    await effectStep(stock.page, patchLabel);
    clientSteps.push(await capture(client.page, patchLabel));
    stockSteps.push(await capture(stock.page, patchLabel));
    const clientState = await patchState(client.page, version);
    const stockState = await patchState(stock.page, version);
    const loss = await transientLost(client.page);
    patches.push({
      version,
      applied,
      transientBefore,
      transientLost: loss,
      successorHostBefore,
      successorHostAfter,
      clientState,
      stockState,
    });
    for (const base of POST_PATCH_STEPS) {
      const step = { ...base, id: `${version}-${base.id}` };
      await effectStep(client.page, step.id);
      await effectStep(stock.page, step.id);
      await act(client.page, step);
      await act(stock.page, step);
      clientSteps.push(await capture(client.page, step.id));
      stockSteps.push(await capture(stock.page, step.id));
    }
  }

  await client.page.close();
  await stock.page.close();
  return {
    stock: { variant: "stock-patch", steps: stockSteps },
    client: { variant: "client-patch", steps: clientSteps },
    patches,
  };
}

async function runRevealAndBoundary({ context, origin }) {
  const stock = await trackedPage(context);
  const client = await trackedPage(context);
  await openReady(stock, origin, "/stock-v1.html");
  await openReady(client, origin, "/client.html");
  const reveal = {
    stock: await stock.page.evaluate(() => globalThis.__KARST_REVEAL_CASES()),
    client: await client.page.evaluate(() => globalThis.__KARST_REVEAL_CASES()),
  };
  const boundaryStock = await stock.page.evaluate(() =>
    globalThis.__KARST_AUTHORED_BOUNDARY("stock"),
  );
  const boundaryClient = await client.page.evaluate(() =>
    globalThis.__KARST_AUTHORED_BOUNDARY("client"),
  );
  await stock.page.close();
  await client.page.close();
  return {
    reveal,
    boundary: {
      id: "selective-authored-boundary",
      stock: boundaryStock,
      client: boundaryClient,
    },
  };
}

async function runUnclaimed({ context, origin, unclaimed }) {
  const stock = await trackedPage(context);
  const client = await trackedPage(context);
  await openReady(stock, origin, "/stock-v1.html");
  await openReady(client, origin, "/client.html");
  const stockResult = await stock.page.evaluate(() => globalThis.__KARST_UNCLAIMED_STOCK());

  const applied = await applyPatchReceipt(client.page, unclaimed.manifest);
  await settle(client.page);
  await client.page.evaluate(() => globalThis.__KARST_INSTALL_UNCLAIMED_CLIENT());
  const before = await client.page.evaluate(() => globalThis.__KARST_UNCLAIMED_CLIENT_RESULT());
  await client.page.evaluate(() => globalThis.__KARST_TRIGGER_UNCLAIMED_CLIENT());
  await settle(client.page);
  const after = await client.page.evaluate(() => globalThis.__KARST_UNCLAIMED_CLIENT_RESULT());
  await client.page.evaluate(() => globalThis.__KARST_WRITE_UNCLAIMED_SIBLING());
  await settle(client.page);
  const clientResult = await client.page.evaluate(() => {
    const diagnostics = [...globalThis.__KARST_DIAGNOSTICS];
    const state = globalThis.__KARST_UNCLAIMED_CLIENT_RESULT();
    return {
      halted: state.sibling !== "sibling-after-recover",
      lastGood: state.value === "good",
      state,
      diagnostics,
    };
  });
  // KST_SIGNAL_STATE_REINITIALIZED is the informational continuity report of the patch that preceded the fault.
  const blocking = blockingPatchDiagnostics(clientResult.diagnostics);
  clientResult.diagnostic = blocking.length === 1 ? blocking[0] : null;
  clientResult.lastGood =
    clientResult.lastGood && before.value === "good" && after.value === "good";
  clientResult.applied = applied;

  await stock.page.close();
  await client.page.close();
  return {
    id: "ruling-34c-unclaimed-authored-error",
    stock: stockResult,
    client: clientResult,
  };
}

async function runDeliveryFailure({ context, origin, manifest, coveringManifest }) {
  const client = await trackedPage(context);
  await openReady(client, origin, "/client.html");
  for (const step of CARRIED_STEPS) await act(client.page, step);
  const documentToken = await client.page.evaluate(() => {
    globalThis.__KARST_DOCUMENT_TOKEN = {};
    const root = document.getElementById("root");
    globalThis.__KARST_DELIVERY_TASK_LIST = document.getElementById("task-list");
    const sibling = document.createElement("div");
    sibling.id = "delivery-stable-sibling";
    sibling.textContent = "stable-outside-task-list";
    root.appendChild(sibling);
    globalThis.__KARST_DELIVERY_SIBLING = sibling;
    return true;
  });
  const failedHash = `b3:${"f".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`;
  const failedUrl = `/m/${failedHash.replace(":", "-")}.js`;
  const failedManifest = {
    ...manifest,
    deltas: manifest.deltas.map((delta) => ({
      ...delta,
      url: failedUrl,
      hash: failedHash,
    })),
  };
  const failed = await applyPatchReceipt(client.page, failedManifest);
  await settle(client.page);
  const fallbackState = await client.page.evaluate(() => {
    const root = document.getElementById("root");
    const sibling = document.getElementById("delivery-stable-sibling");
    return {
      failedSlotAbsent: document.getElementById("task-list") == null,
      rootChildIds: [...(root?.children ?? [])].map((node) => node.id),
      sameTaskList: document.getElementById("task-list") === globalThis.__KARST_DELIVERY_TASK_LIST,
      taskListCount: document.querySelectorAll("#task-list").length,
      stableSibling: {
        sameNode: sibling === globalThis.__KARST_DELIVERY_SIBLING,
        parentId: sibling?.parentElement?.id ?? null,
        text: sibling?.textContent ?? null,
      },
    };
  });
  const afterFail = await client.page.evaluate(() => ({
    reloads: globalThis.__KARST_RELOADS,
    diagnostics: [...globalThis.__KARST_DIAGNOSTICS],
  }));
  const covering = await applyPatchReceipt(client.page, coveringManifest);
  const coveringState = await client.page.evaluate(() => {
    const sibling = document.getElementById("delivery-stable-sibling");
    return {
      reloads: globalThis.__KARST_RELOADS,
      coveringSlotPresent: document.getElementById("task-list") != null,
      sameTaskList: document.getElementById("task-list") === globalThis.__KARST_DELIVERY_TASK_LIST,
      taskListCount: document.querySelectorAll("#task-list").length,
      stableSibling: {
        sameNode: sibling === globalThis.__KARST_DELIVERY_SIBLING,
        parentId: sibling?.parentElement?.id ?? null,
        text: sibling?.textContent ?? null,
      },
    };
  });
  // In-place heal is a successor of the still-mounted predecessor, not a
  // covering retry of the never-revealed failed image.
  const healed = await applyPatchReceipt(client.page, manifest);
  await settle(client.page);
  const state = await patchState(client.page, "v2");
  const healedState = await client.page.evaluate(() => {
    const sibling = document.getElementById("delivery-stable-sibling");
    return {
      healedSlotPresent: document.getElementById("task-list") != null,
      taskListCount: document.querySelectorAll("#task-list").length,
      stableSibling: {
        sameNode: sibling === globalThis.__KARST_DELIVERY_SIBLING,
        parentId: sibling?.parentElement?.id ?? null,
        text: sibling?.textContent ?? null,
      },
    };
  });
  const pageState = await client.page.evaluate(
    (failed) => ({
      sameDocument: globalThis.__KARST_DOCUMENT_TOKEN != null,
      reloads: failed.reloads,
      diagnostics: failed.diagnostics,
    }),
    afterFail,
  );
  await client.page.close();
  return {
    id: "ruling-34d-delivery-failure",
    documentToken,
    failedIdentity: {
      imageId: manifest.imageId,
      slot: manifest.deltas[0]?.slot ?? null,
      url: failedUrl,
      hash: failedHash,
    },
    failed,
    covering,
    coveringState,
    healed,
    fallbackState,
    healedState,
    state,
    pageState,
  };
}

const NAVIGATION_TEARDOWN_MESSAGE =
  "page.evaluate: Execution context was destroyed, most likely because of a navigation.";

export async function settleReloadApplication(application, provenance) {
  try {
    await application;
  } catch (error) {
    if (error == null || typeof error !== "object" || typeof error.message !== "string") {
      throw error;
    }
    if (error.message !== NAVIGATION_TEARDOWN_MESSAGE) throw error;
    let evidence;
    try {
      evidence = typeof provenance === "function" ? await provenance() : undefined;
    } catch {
      throw error;
    }
    if (typeof evidence?.inPageFailure === "string") {
      throw new Error(evidence.inPageFailure);
    }
    if (evidence?.navigations === 1 && evidence.inPageFailure === null) return;
    throw error;
  }
}

async function runReloadNavigation({ context, origin, manifest, pathName = "/reload.html" }) {
  const tracked = await trackedPage(context);
  await openReady(tracked, origin, pathName);
  // `framenavigated` also observes the Router fixture's history.replaceState
  // URL transitions during boot. DOMContentLoaded is document-scoped, so one
  // event after openReady is the exact location.reload crossing under test.
  let documentNavigations = 0;
  tracked.page.on("domcontentloaded", () => {
    documentNavigations += 1;
  });
  const reloadManifest = {
    ...manifest,
    library: manifest.library.map((ref, index) =>
      index === 0
        ? {
            ...ref,
            url: `/m/b3-${"d".repeat(CANONICAL_DIGEST_HEX_LENGTH)}.js`,
            hash: `b3:${"d".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
          }
        : ref,
    ),
  };
  const navigation = tracked.page
    .waitForNavigation({
      waitUntil: "networkidle",
      timeout: RELOAD_NAVIGATION_TIMEOUT_MS,
    })
    .then(
      () => ({ error: null }),
      (error) => ({ error }),
    );
  const application = settleReloadApplication(
    tracked.page.evaluate(
      async ({ next, failureKey }) => {
        sessionStorage.removeItem(failureKey);
        try {
          return await globalThis.__KARST_APPLY_PATCH(next);
        } catch (error) {
          sessionStorage.setItem(
            failureKey,
            error instanceof Error ? error.message : String(error),
          );
          throw error;
        }
      },
      { next: reloadManifest, failureKey: RELOAD_APPLICATION_FAILURE_KEY },
    ),
    async () => {
      const navigationResult = await navigation;
      if (navigationResult.error != null) throw navigationResult.error;
      return {
        navigations: documentNavigations,
        inPageFailure: await tracked.page.evaluate(
          (key) => sessionStorage.getItem(key),
          RELOAD_APPLICATION_FAILURE_KEY,
        ),
      };
    },
  ).then(
    () => ({ error: null }),
    (error) => ({ error }),
  );
  const applicationResult = await application;
  await tracked.page.waitForFunction(() => globalThis.__KARST_READY === true, null, {
    timeout: 30_000,
  });
  const requested = await tracked.page.evaluate(() =>
    Number(sessionStorage.getItem("karst-reload-requests") ?? "0"),
  );
  const inPageFailure = await tracked.page.evaluate(
    (key) => sessionStorage.getItem(key),
    RELOAD_APPLICATION_FAILURE_KEY,
  );
  const applicationFailure =
    inPageFailure ??
    (applicationResult.error == null
      ? null
      : applicationResult.error instanceof Error
        ? applicationResult.error.message
        : String(applicationResult.error));
  const result = {
    requested,
    navigationObserved: documentNavigations === 1,
    readyAfterNavigation: await tracked.page.evaluate(() => globalThis.__KARST_READY === true),
    applicationFailure,
    inPageFailure,
  };
  await tracked.page.close();
  return result;
}

async function integrationBoot({ context, origin, pathName = "/client.html" }) {
  const tracked = await trackedPage(context);
  await openReady(tracked, origin, pathName);
  await settle(tracked.page);
  const html = await tracked.page.evaluate(
    () => (document.getElementById("root") ?? document.body).innerHTML,
  );
  const revision = await tracked.page.evaluate(() => globalThis.__KARST_REVISION ?? null);
  await tracked.page.close();
  return { html, revision };
}

async function bootProductionPage(tracked, origin, manifest) {
  const { page } = tracked;
  await page.route(`${origin}/favicon.ico`, (route) => route.fulfill({ status: 204, body: "" }));
  await page.goto(`${origin}/health`, { waitUntil: "networkidle" });
  await page.evaluate(() => {
    document.body.innerHTML = '<div id="root"></div>';
  });
  await page.addScriptTag({
    type: "module",
    content: "globalThis.__KARST_DYNAMIC_IMPORT = (url) => import(url);",
  });
  await page.waitForFunction(() => typeof globalThis.__KARST_DYNAMIC_IMPORT === "function");
  await page.evaluate(async (revision) => {
    const harnessUrl = location.href;
    history.replaceState(history.state, "", "/");
    const dynamicImport = globalThis.__KARST_DYNAMIC_IMPORT;
    const library = await dynamicImport(revision.library[0].url);
    globalThis.__KARST_PRODUCTION_LIBRARY = library;
    const mount = document.getElementById("root");
    if (!(mount instanceof HTMLElement)) throw new Error("production mount missing");
    const diagnostics = [];
    globalThis.__KARST_PRODUCTION_DIAGNOSTICS = diagnostics;
    const moduleBroker = {
      importServed: (ref) => dynamicImport(ref.url),
      importAuthored: async (request) => {
        throw new Error(`unadmitted ${request.authoredSpecifier}`);
      },
    };
    const ports = {
      importModule: dynamicImport,
      moduleBroker,
      mount,
      invocation: {
        accept() {
          return Promise.resolve({
            ok: false,
            code: "KST_SERVER_TRANSPORT_UNAVAILABLE",
            fault: "system",
            message: "pre-accept transport/session infrastructure refusal",
            repair: { id: "retry-after", params: { phase: "pre-accept" } },
          });
        },
        acceptServerReference() {
          return Promise.resolve({
            ok: false,
            code: "KST_SERVER_TRANSPORT_UNAVAILABLE",
            fault: "system",
            message: "pre-accept transport/session infrastructure refusal",
            repair: { id: "retry-after", params: { phase: "pre-accept" } },
          });
        },
      },
      report: (diagnostic) => diagnostics.push(diagnostic),
    };
    const sentinelBeforeBoot = globalThis[Symbol.for("karst.solid")] !== undefined;
    globalThis.__KARST_SENTINEL_BEFORE_BOOT = sentinelBeforeBoot;
    globalThis.__KARST_PRODUCTION_REVISION = {
      imageId: revision.imageId,
      projectId: revision.projectId,
    };
    globalThis.__KARST_APPLY_PATCH = async (next) => {
      const handle = await library.bootClientRevision.applyPatch(next, ports);
      handle.commit();
      globalThis.__KARST_PATCH_RESULT = { landed: handle.landed, failed: handle.failed };
      globalThis.__KARST_PRODUCTION_REVISION = {
        imageId: next.imageId,
        projectId: next.projectId,
      };
      return { landed: handle.landed, failed: handle.failed };
    };
    await library.bootClientRevision(revision, ports);
    history.replaceState(history.state, "", harnessUrl);
    library.assertSingleReactiveInstance();
  }, manifest);
  await settle(page);
}

/**
 * The successor DOM a live update produces, derived from a fresh stock v2 load.
 *
 * One accepted divergence (GAPS.md, "Function-valued state across live code revision"):
 * `GetterProbe` stores its subscription cleanup in a signal. A function value does not transfer
 * (KST_SIGNAL_STATE_REINITIALIZED `function-value`), so the successor subscribes again, while the plain counter
 * `subscribeCount` transfers the predecessor's mount-time `1`. The live page therefore reads `2`
 * where a fresh load reads `1`. Anything else must equal stock, and the rewrite refuses unless it
 * matches exactly once.
 */
export function successorDomAfterLiveUpdate(freshDom) {
  const fresh = '<span id="stage-a-s1-subscribed">1</span>';
  const parts = freshDom.split(fresh);
  if (parts.length !== 2) {
    throw new Error(`expected exactly one ${fresh} in the stock successor DOM`);
  }
  return parts.join('<span id="stage-a-s1-subscribed">2</span>');
}

async function driveProductionDelivery({
  context,
  host,
  origin,
  production,
  expectedInitialDom,
  expectedSuccessorDom,
}) {
  const [initialArtifact, successorArtifact] = production.artifacts;
  const [initialManifest, successorManifest] = production.manifests;
  if (!initialArtifact || !successorArtifact || !initialManifest || !successorManifest) {
    throw new Error("production delivery did not retain the initial and successor objects");
  }
  const missingTracked = await trackedPage(context);
  let missingActivationRefused = false;
  try {
    await validateImageProductionEvidence(production.compilerEvidence, {
      host,
      page: missingTracked.page,
      origin,
      expectedDom: expectedInitialDom,
    });
  } catch {
    missingActivationRefused = true;
  }
  await missingTracked.page.close();
  const missingActivationEvaluation = evaluateProductionDelivery({});

  await host.activate(initialArtifact.v);
  const imageTracked = await trackedPage(context);
  await bootProductionPage(imageTracked, origin, initialManifest);
  await validateImageProductionEvidence(production.compilerEvidence, {
    host,
    page: imageTracked.page,
    origin,
    expectedDom: expectedInitialDom,
  });
  const initialState = await imageTracked.page.evaluate(() => ({
    html: document.getElementById("root")?.innerHTML ?? "",
    revision: globalThis.__KARST_PRODUCTION_REVISION ?? null,
    sentinelBeforeBoot: globalThis.__KARST_SENTINEL_BEFORE_BOOT === true,
  }));
  const initialResults = await componentResultEvidence(imageTracked.page);
  const imageStageA = await driveStageAPage(imageTracked);

  // Reboot the same production page from the initial image. The image evidence
  // is page-bound, while the navigation gives the channel arm a fresh instance
  // on which every Stage A interaction runs independently.
  const channelTracked = imageTracked;
  await bootProductionPage(channelTracked, origin, initialManifest);
  const channelImageEvidence = await validateImageProductionEvidence(production.compilerEvidence, {
    host,
    page: channelTracked.page,
    origin,
    expectedDom: expectedInitialDom,
  });

  await host.activate(successorArtifact.v);
  const liveSuccessorDom = successorDomAfterLiveUpdate(expectedSuccessorDom);
  let missingChannelRefused = false;
  try {
    await validateChannelProductionEvidence(channelImageEvidence, {
      host,
      page: channelTracked.page,
      origin,
      expectedDom: liveSuccessorDom,
      waitForDelivery: false,
    });
  } catch {
    missingChannelRefused = true;
  }
  const missingChannelEvaluation = evaluateProductionDelivery({
    imageEvidence: channelImageEvidence,
  });
  await channelTracked.page.evaluate(
    ({ type, manifest }) => {
      globalThis.dispatchEvent(new CustomEvent(type, { detail: manifest }));
    },
    { type: "karst:client-revision", manifest: successorManifest },
  );
  let channelEvidence;
  try {
    channelEvidence = await validateChannelProductionEvidence(channelImageEvidence, {
      host,
      page: channelTracked.page,
      origin,
      expectedDom: liveSuccessorDom,
      waitForDelivery: true,
    });
  } catch (error) {
    const { actualDom, patchResult, diagnostics } = await channelTracked.page.evaluate(() => ({
      actualDom: document.getElementById("root")?.innerHTML ?? "",
      patchResult: globalThis.__KARST_PATCH_RESULT ?? null,
      diagnostics: globalThis.__KARST_PRODUCTION_DIAGNOSTICS ?? [],
    }));
    throw new Error(
      `${error instanceof Error ? error.message : String(error)}\n` +
        `patchResult=${JSON.stringify(patchResult)} diagnostics=${JSON.stringify(diagnostics)}\n` +
        `expectedSuccessorDom=${liveSuccessorDom}\nactualSuccessorDom=${actualDom}`,
      { cause: error },
    );
  }
  const evaluated = evaluateProductionDelivery({
    imageEvidence: channelImageEvidence,
    channelEvidence,
  });
  const observed = evaluated.observed.production;
  if (observed === null) throw new Error("validated production delivery summary missing");
  const installedRevision = await channelTracked.page.evaluate(
    () => globalThis.__KARST_PRODUCTION_REVISION ?? null,
  );
  const successorResults = await componentResultEvidence(channelTracked.page);
  const channelStageA = await driveStageAPage(channelTracked);
  await channelTracked.page.close();
  return {
    imageEvidence: channelImageEvidence,
    channelEvidence,
    initialHtml: initialState.html,
    finalHtml: observed.finalDom,
    initialResults,
    successorResults,
    imageStageA,
    channelStageA,
    revision: installedRevision,
    sentinelBeforeBoot: initialState.sentinelBeforeBoot,
    fetchedSuccessors: observed.gets.successor.map((row) => row.path),
    mutations: Object.freeze({
      compilerCorrespondence: production.compilerCorrespondenceMutation,
      missingActivation: Object.freeze({
        refused: missingActivationRefused,
        viaImage: missingActivationEvaluation.viaImage,
        viaChannel: missingActivationEvaluation.viaChannel,
        falsePath: missingActivationEvaluation.falsePaths["missing-image-activation"],
      }),
      missingChannel: Object.freeze({
        refused: missingChannelRefused,
        viaImage: missingChannelEvaluation.viaImage,
        viaChannel: missingChannelEvaluation.viaChannel,
        falsePath: missingChannelEvaluation.falsePaths["missing-successor-channel-installation"],
      }),
    }),
  };
}

async function openProductionHost(production) {
  const serverHostModule = await import(
    pathToFileURL(path.join(REPO, "packages/app-host/src/index.ts")).href
  );
  const host = new serverHostModule.ServerHost({
    tenantId: production.tenantId,
    artifactRoot: production.artifactRoot,
    // The fixture uses one fixed checkout runtime for both accepted versions.
    runtimePackageMaterialIdentity: `b3:${"a".repeat(32)}`,
    port: 0,
    pg: { host: "127.0.0.1", port: 5432, user: "u", password: "p", database: "d" },
    authToken: "solid-differential",
    budgets: {
      allocPerRequest: 0,
      residueDeadlineMs: 2_000,
    },
    pgClient: { query: async () => ({ rows: [] }) },
    previewEnabled: true,
  });
  await host.listen();
  return host;
}

/** Every module under `outDir/m` (`/m/` and the release modules at `/m/r/`), by its URL path. */
function clientModuleFiles(outDir) {
  const files = {};
  const root = path.join(outDir, "m");
  for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = path.join(entry.parentPath, entry.name);
    files[`/m/${path.relative(root, file).split(path.sep).join("/")}`] = readFileSync(file);
  }
  return files;
}

/**
 * The direct compiler/artifact/host/channel route without the differential's
 * unrelated lifecycle and delivery-failure probes.
 */
export async function driveCompilerProductionDelivery({ stockBuilds, clientBuild }) {
  const files = {
    "/stock-v2.html": stockHtml("/stock/v2/app.js"),
    "/client.html": clientHtml(clientBuild.manifests.v1),
    "/stock/v2/app.js": readFileSync(stockBuilds.v2.outfile),
    "/host.mjs": readFileSync(path.join(HERE, "host.mjs")),
    "/leftover.mjs": readFileSync(path.join(HERE, "leftover.mjs")),
    "/walker.mjs": readFileSync(WALKER),
  };
  Object.assign(files, clientModuleFiles(clientBuild.outDir));

  const server = await serveMemory({ files });
  const production = clientBuild.delivery.production;
  const productionHost = await openProductionHost(production);
  const chrome = await launchChrome();
  try {
    const coldClientPage = await trackedPage(chrome.context);
    const clientCold = await driveColdPage(coldClientPage, server.origin, "/client.html");
    await coldClientPage.page.close();
    const expectedSuccessor = await integrationBoot({
      context: chrome.context,
      origin: server.origin,
      pathName: "/stock-v2.html",
    });
    return await driveProductionDelivery({
      context: chrome.context,
      host: productionHost,
      origin: `http://127.0.0.1:${productionHost.port()}`,
      production,
      expectedInitialDom: clientCold.steps[0]?.html ?? "",
      expectedSuccessorDom: expectedSuccessor.html,
    });
  } finally {
    await chrome.close();
    await productionHost.close();
    await server.close();
    rmSync(production.artifactRoot, { recursive: true, force: true });
  }
}

export async function driveArms({ stockBuilds, clientBuild }) {
  const files = {
    "/stock-v1.html": stockHtml("/stock/v1/app.js"),
    "/stock-v2.html": stockHtml("/stock/v2/app.js"),
    "/stock-v3.html": stockHtml("/stock/v3/app.js"),
    "/client.html": clientHtml(clientBuild.manifests.v1),
    "/reload.html": clientHtml(clientBuild.manifests.v1, { navigateOnReload: true }),
    "/reload-collision.html": clientHtml(clientBuild.manifests.v1, {
      navigateOnReload: true,
      failAfterReload: RELOAD_COLLISION_MESSAGE,
    }),
    "/reload-pre-navigation-failure.html": clientHtml(clientBuild.manifests.v1, {
      navigateOnReload: true,
      failBeforeReload: RELOAD_PRE_NAVIGATION_FAILURE_MESSAGE,
    }),
    "/stock/v1/app.js": readFileSync(stockBuilds.v1.outfile),
    "/stock/v2/app.js": readFileSync(stockBuilds.v2.outfile),
    "/stock/v3/app.js": readFileSync(stockBuilds.v3.outfile),
    "/host.mjs": readFileSync(path.join(HERE, "host.mjs")),
    "/leftover.mjs": readFileSync(path.join(HERE, "leftover.mjs")),
    "/walker.mjs": readFileSync(WALKER),
  };
  Object.assign(files, clientModuleFiles(clientBuild.outDir));

  const server = await serveMemory({ files });
  const production = clientBuild.delivery.production;
  const productionHost = await openProductionHost(production);
  const productionOrigin = `http://127.0.0.1:${productionHost.port()}`;
  const chrome = await launchChrome();
  try {
    const coldStockPage = await trackedPage(chrome.context);
    const stockCold = await driveColdPage(coldStockPage, server.origin, "/stock-v1.html");
    await coldStockPage.page.close();
    const coldClientPage = await trackedPage(chrome.context);
    const clientCold = await driveColdPage(coldClientPage, server.origin, "/client.html");
    await coldClientPage.page.close();

    const patch = await drivePatchPath({
      context: chrome.context,
      origin: server.origin,
      manifests: clientBuild.manifests,
    });
    const stageA = await runStageA({ context: chrome.context, origin: server.origin });
    const probes = await runRevealAndBoundary({ context: chrome.context, origin: server.origin });
    const unclaimed = await runUnclaimed({
      context: chrome.context,
      origin: server.origin,
      unclaimed: clientBuild.unclaimed,
    });
    const delivery = await runDeliveryFailure({
      context: chrome.context,
      origin: server.origin,
      manifest: clientBuild.manifests.v2,
      coveringManifest: clientBuild.manifests.v3,
    });
    const reloadInstrumentation = await runReloadNavigation({
      context: chrome.context,
      origin: server.origin,
      manifest: clientBuild.manifests.v2,
    });
    const reloadCollision = await runReloadNavigation({
      context: chrome.context,
      origin: server.origin,
      manifest: clientBuild.manifests.v2,
      pathName: "/reload-collision.html",
    });
    const reloadPreNavigationFailure = await runReloadNavigation({
      context: chrome.context,
      origin: server.origin,
      manifest: clientBuild.manifests.v2,
      pathName: "/reload-pre-navigation-failure.html",
    });
    const expectedSuccessor = await integrationBoot({
      context: chrome.context,
      origin: server.origin,
      pathName: "/stock-v2.html",
    });
    const productionDelivery = await driveProductionDelivery({
      context: chrome.context,
      host: productionHost,
      origin: productionOrigin,
      production,
      expectedInitialDom: clientCold.steps[0]?.html ?? "",
      expectedSuccessorDom: expectedSuccessor.html,
    });
    return {
      origin: server.origin,
      stock: {
        variant: "stock",
        steps: stockCold.steps,
        extra: stockCold.extra,
        results: stockCold.results,
      },
      client: {
        variant: "client",
        steps: clientCold.steps,
        extra: clientCold.extra,
        results: clientCold.results,
        sentinelBeforeBoot: clientCold.sentinel,
        revision: clientCold.revision,
      },
      patch,
      stageA: {
        ...stageA,
        productionImage: productionDelivery.imageStageA,
        productionChannel: productionDelivery.channelStageA,
      },
      cases: {
        twoArm: [unclaimed, probes.boundary],
        clientOnly: [delivery],
        reveal: probes.reveal,
      },
      fetchedSuccessors: productionDelivery.fetchedSuccessors,
      integrationBootHtml: productionDelivery.initialHtml,
      delivery: {
        clientRevision: clientCold.revision,
        integrationRevision: productionDelivery.revision,
        imageEvidence: productionDelivery.imageEvidence,
        channelEvidence: productionDelivery.channelEvidence,
        sentinelBeforeBoot: productionDelivery.sentinelBeforeBoot,
        initialResults: productionDelivery.initialResults,
        successorResults: productionDelivery.successorResults,
        successorSource: "clientRevisionPublisher-browser-event",
        mutations: productionDelivery.mutations,
      },
      reloadInstrumentation: {
        ...reloadInstrumentation,
        collision: reloadCollision,
        preNavigationFailure: reloadPreNavigationFailure,
      },
    };
  } finally {
    await chrome.close();
    await productionHost.close();
    await server.close();
    rmSync(production.artifactRoot, { recursive: true, force: true });
  }
}
import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
