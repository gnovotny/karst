// Differential gate.
//   node packages/client-compiler/test/differential/gate.mjs --json
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { JSDOM } from "jsdom";

import { backendReport } from "./backend.mjs";
import { buildClient } from "./build-client.mjs";
import { buildStock } from "./build-stock.mjs";
import { driveArms } from "./drive.mjs";
import { FALSE_PATHS, blockingPatchDiagnostics, runIntegration } from "./integration.mjs";
import { KNOWN_REFUSALS } from "./known-refusals.mjs";
import { DIST, HERE } from "./paths.mjs";
import {
  STAGE_A_PENDING_CASES,
  evaluateBaseline,
  evaluateStageA,
  evaluateStageAMutations,
  evaluateStageAWrongModes,
} from "./steps.mjs";

const DIVERGENCE_LEDGER = JSON.parse(
  readFileSync(path.join(HERE, "divergence-ledger.json"), "utf8"),
);

function sameValue(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

const DELIVERY_SLOT = "app/main.tsx#TaskList";
const DELIVERY_FAILED_HASH = `b3:${"f".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`;
const DELIVERY_FAILED_IMAGE = `b3:${"e".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`;
const DELIVERY_FAILED_URL = `/m/${DELIVERY_FAILED_HASH.replace(":", "-")}.js`;

const EXPECTED_COMPONENT_RESULTS = Object.freeze({
  fragment: ["fragment-one", "fragment-two"],
  emptyFragment: "",
  scalar: { string: "scalar", number: "7" },
  emptyValues: {
    boolean: "",
    null: "",
    undefined: "",
    object: "",
    promise: "",
  },
  branches: { early: "early", middle: "middle", late: "late" },
  postReturn: { value: "post-return", order: "before" },
  componentCount: 1,
  duplicateResultIds: [],
});

function componentResultsHold(value) {
  return sameValue(value, EXPECTED_COMPONENT_RESULTS);
}

function nativeStateIsFresh(state) {
  return state?.draft === "" && Array.isArray(state?.rows) && state.rows.length === 0;
}

/**
 * The client's native state after a live patch under signal continuity.
 * The draft typed before the patch transfers: `CARRIED_STEPS` end at "beta" before v2, and v2's
 * `post-save-draft` leaves "saved" before v3. `items` is `createSignal([])`, whose empty literal
 * has no state fingerprint, so the rows reset.
 */
function nativeStateContinued(state, version) {
  return (
    state?.draft === (version === "v2" ? "beta" : "saved") &&
    Array.isArray(state?.rows) &&
    state.rows.length === 0
  );
}

/**
 * A Stage A observation from the page after one live patch, with the accepted subscription
 * difference removed. `GetterProbe`'s stored cleanup is a function and does not transfer
 * (KST_SIGNAL_STATE_REINITIALIZED `function-value`), so the successor subscribes again while the plain counter transfers,
 * and every snapshot reads 2 where a fresh load reads 1 (GAPS.md, "Function-valued state
 * across live code revision"). Any other count is left in place and fails the comparison.
 */
function withoutLivePatchSubscription(observation) {
  if (Array.isArray(observation)) return observation.map(withoutLivePatchSubscription);
  if (observation === null || typeof observation !== "object") return observation;
  const copy = {};
  for (const [key, value] of Object.entries(observation)) {
    copy[key] =
      key === "getter" && value?.subscribeCount === 2
        ? { ...value, subscribeCount: 1 }
        : withoutLivePatchSubscription(value);
  }
  return copy;
}

export function evaluatePatchExit(patches) {
  return patches.every(
    (row) =>
      blockingPatchDiagnostics(row.applied?.failed)?.length === 0 &&
      row.applied?.landed?.length === 1 &&
      row.transientBefore?.focused === true &&
      row.transientBefore?.scrollTop === 31 &&
      row.transientLost?.sameFocusNode === true &&
      row.transientLost?.focusLost === false &&
      row.transientLost?.sameScrollNode === true &&
      row.transientLost?.scrollLost === false &&
      row.transientLost?.scrollTop === 31 &&
      row.transientLost?.unmatchedRemounted === true &&
      nativeStateContinued(row.clientState, row.version) &&
      nativeStateIsFresh(row.stockState) &&
      row.clientState?.branchRev === (row.version === "v2" ? "2" : "3") &&
      row.stockState?.branchRev === (row.version === "v2" ? "2" : "3") &&
      row.successorHostBefore?.present === true &&
      row.successorHostBefore?.count === 1 &&
      row.successorHostAfter?.sameHost === true &&
      row.successorHostAfter?.count === 1,
  );
}

function deliveryEvidenceHolds(delivery) {
  const failedIdentity = delivery?.failedIdentity ?? {
    imageId: DELIVERY_FAILED_IMAGE,
    slot: DELIVERY_SLOT,
    url: DELIVERY_FAILED_URL,
    hash: DELIVERY_FAILED_HASH,
  };
  const params = {
    kind: "fetch",
    imageId: failedIdentity.imageId,
    fault: "client",
    slot: failedIdentity.slot,
    url: failedIdentity.url,
    hash: failedIdentity.hash,
  };
  // The attribution pair is part of the delivery contract, not decoration: the
  // shell used to stamp fault/repair itself, so a registry row could not mean
  // anything. Pin it here rather than widen past it - a gate that ignores the
  // fields is a gate that cannot notice them being wrong again.
  const attribution = { fault: "system", repairId: "report-system-fault" };
  return (
    delivery?.documentToken === true &&
    sameValue(delivery?.failed, {
      landed: [],
      failed: [{ code: "KST_CLIENT_REVISION_DELIVERY_REFUSED", ...attribution, params }],
    }) &&
    sameValue(delivery?.pageState?.diagnostics, [
      {
        code: "KST_CLIENT_REVISION_DELIVERY_REFUSED",
        ...attribution,
        message: "KST_CLIENT_REVISION_DELIVERY_REFUSED: patch delivery refused",
        params,
      },
    ]) &&
    delivery?.fallbackState?.failedSlotAbsent === false &&
    delivery?.fallbackState?.stableSibling?.sameNode === true &&
    delivery?.fallbackState?.stableSibling?.parentId === "root" &&
    delivery?.fallbackState?.stableSibling?.text === "stable-outside-task-list" &&
    sameValue(delivery?.fallbackState?.rootChildIds, ["task-list", "delivery-stable-sibling"]) &&
    // A successor of the failed image that does not cover its failed slot is cold: the page
    // requests one exact replacement and lands nothing in place (client-delivery Lineage).
    delivery?.covering?.landed?.length === 0 &&
    delivery?.covering?.failed?.length === 0 &&
    delivery?.coveringState?.reloads === 1 &&
    delivery?.coveringState?.coveringSlotPresent === true &&
    delivery?.coveringState?.stableSibling?.sameNode === true &&
    delivery?.coveringState?.stableSibling?.parentId === "root" &&
    delivery?.coveringState?.stableSibling?.text === "stable-outside-task-list" &&
    // The healing install carries state, so its only failed row is the
    // informational KST_SIGNAL_STATE_REINITIALIZED continuity report.
    sameValue(delivery?.healed?.landed, [DELIVERY_SLOT]) &&
    delivery?.healed?.failed?.length === 1 &&
    delivery.healed.failed[0]?.code === "KST_SIGNAL_STATE_REINITIALIZED" &&
    delivery?.healedState?.healedSlotPresent === true &&
    delivery?.healedState?.stableSibling?.sameNode === true &&
    delivery?.healedState?.stableSibling?.parentId === "root" &&
    delivery?.healedState?.stableSibling?.text === "stable-outside-task-list" &&
    // `CARRIED_STEPS` end by typing "beta", and the draft transfers to the healed successor.
    delivery?.state?.draft === "beta" &&
    Array.isArray(delivery?.state?.rows) &&
    delivery.state.rows.length === 0 &&
    delivery?.state?.branchRev === "2" &&
    delivery?.pageState?.sameDocument === true &&
    delivery?.pageState?.reloads === 0
  );
}

/**
 * The declared app-caught report: both arms show the authored fallback with the same caught error;
 * stock logs and reports nothing, and the client logs one entry: a contained user-fault
 * KST_UNCAUGHT_REACTIVE_ERROR for the slot that renders the Errored, whose cause is the caught error.
 */
export function selectiveBoundaryHolds(item) {
  const stock = item?.stock;
  const client = item?.client;
  if (typeof stock?.html !== "string" || stock.html !== client?.html) return false;
  if (stock?.caught == null || !sameValue(stock.caught, client?.caught)) return false;
  if (!Array.isArray(stock?.errors) || stock.errors.length !== 0) return false;
  if (!Array.isArray(stock?.diagnostics) || stock.diagnostics.length !== 0) return false;
  if (!Array.isArray(client?.errors) || client.errors.length !== 1) return false;
  if (!Array.isArray(client?.diagnostics) || client.diagnostics.length !== 1) return false;
  const report = client.diagnostics[0];
  return (
    typeof client.errors[0] === "string" &&
    client.errors[0].startsWith("KST_UNCAUGHT_REACTIVE_ERROR:") &&
    report?.code === "KST_UNCAUGHT_REACTIVE_ERROR" &&
    report.fault === "user" &&
    report.contained === true &&
    report.params?.slot === "app/main.tsx#BoundaryFixture" &&
    report.params?.causeMessage === stock.caught.message
  );
}

export function evaluateLedger(cases = { twoArm: [], clientOnly: [], reveal: {} }, patchDiff) {
  const failures = [];
  const expectedRows = [
    ["ruling-34c-unclaimed-authored-error", "two-arm", "diverge"],
    ["ruling-34d-delivery-failure", "client-only", "hold"],
    ["selective-authored-boundary", "two-arm", "diverge"],
  ];
  if (!Array.isArray(DIVERGENCE_LEDGER) || DIVERGENCE_LEDGER.length !== expectedRows.length) {
    failures.push(
      `divergence ledger has ${DIVERGENCE_LEDGER?.length ?? "no"} rows, expected ${expectedRows.length}`,
    );
  }
  for (let i = 0; i < expectedRows.length; i += 1) {
    const row = DIVERGENCE_LEDGER[i];
    const [id, mode, expectation] = expectedRows[i];
    if (row?.id !== id || row?.mode !== mode || row?.expectation !== expectation) {
      failures.push(`divergence ledger row ${i + 1} is not ${id}/${mode}/${expectation}`);
    }
  }

  for (const row of DIVERGENCE_LEDGER ?? []) {
    const pool = row.mode === "client-only" ? cases.clientOnly : cases.twoArm;
    const found = pool.find((item) => item.id === row.id);
    if (found === undefined) failures.push(`ledger case not exercised: ${row.id}`);
  }

  const allTwoArm = [
    ...cases.twoArm,
    { id: "patch-path", stock: 0, client: patchDiff.clientVsStock },
    { id: "p1-d1-reveal", stock: cases.reveal?.stock, client: cases.reveal?.client },
  ];
  if (!cases.twoArm.some((item) => item.id === "selective-authored-boundary")) {
    failures.push("two-arm case not exercised: selective-authored-boundary");
  }
  const caseIds = new Set();
  let declared = 0;
  let undeclared = 0;
  for (const item of allTwoArm) {
    if (caseIds.has(item.id)) {
      failures.push(`duplicate two-arm case id: ${item.id}`);
      continue;
    }
    caseIds.add(item.id);
    if (sameValue(item.stock, item.client)) continue;
    const declaration = (DIVERGENCE_LEDGER ?? []).find(
      (row) => row.mode === "two-arm" && row.expectation === "diverge" && row.id === item.id,
    );
    if (declaration === undefined) {
      undeclared += 1;
      failures.push(`undeclared two-arm divergence: ${item.id}`);
    } else {
      declared += 1;
    }
  }

  const unclaimed = cases.twoArm.find((item) => item.id === "ruling-34c-unclaimed-authored-error");
  const unclaimedDiverged =
    unclaimed !== undefined && !sameValue(unclaimed.stock, unclaimed.client);
  const unclaimedHolds =
    unclaimed?.stock?.halted === true &&
    unclaimed?.stock?.lastGood === true &&
    unclaimed?.client?.halted === false &&
    unclaimed?.client?.lastGood === true &&
    unclaimed?.client?.state?.sibling === "sibling-after-recover" &&
    unclaimed?.client?.diagnostic?.code === "KST_UNCAUGHT_REACTIVE_ERROR";
  if (!unclaimedDiverged)
    failures.push("declared divergence stopped diverging: unhandled-error hook");
  if (!unclaimedHolds) failures.push("unhandled-error hook did not show halt vs recovery");

  const selective = cases.twoArm.find((item) => item.id === "selective-authored-boundary");
  if (!selectiveBoundaryHolds(selective))
    failures.push(
      "selective authored boundary did not hold: same fallback plus one contained report",
    );

  const delivery = cases.clientOnly.find((item) => item.id === "ruling-34d-delivery-failure");
  const deliveryHeld = deliveryEvidenceHolds(delivery);
  if (!deliveryHeld) failures.push("client-only delivery failure row did not hold");
  if (cases.reveal?.stock?.latestStreams !== true || cases.reveal?.client?.latestStreams !== true) {
    failures.push("P1/D1 latest() subtree did not stream");
  }
  if (cases.reveal?.stock?.bareHolds !== true || cases.reveal?.client?.bareHolds !== true) {
    failures.push("P1/D1 bare subtree did not hold and flip");
  }

  const clientOnlyHeld = deliveryHeld ? 1 : 0;
  const summary =
    `two-arm divergences: ${declared + undeclared} ` +
    `(declared: ${declared}, undeclared: ${undeclared}); ` +
    `client-only rows: 1 (held: ${clientOnlyHeld})`;
  return {
    rows: DIVERGENCE_LEDGER,
    twoArm: { total: declared + undeclared, declared, undeclared },
    clientOnly: { total: 1, held: clientOnlyHeld },
    summary,
    failures,
  };
}

function parseArgs(argv) {
  let json = false;
  for (let i = 2; i < argv.length; i += 1) {
    if (argv[i] === "--json") json = true;
    else throw new Error(`unexpected argument: ${argv[i]}`);
  }
  return { json };
}

function parseHtml(html) {
  return new JSDOM(`<!doctype html><html><body>${html}</body></html>`).window.document;
}

function normError(s) {
  return s.replace(/\n\s+at [^\n]*/g, "").trim();
}

function tracesEmpty(arm) {
  return (arm.steps ?? []).every((s) => !Array.isArray(s.trace) || s.trace.length === 0);
}

function htmlEmpty(html) {
  return typeof html !== "string" || html.trim().length === 0;
}

/**
 * Signal continuity carries state across a live patch, while the stock
 * patch arm is a fresh load of the successor. These are the only accepted differences. Each is an
 * exact value, and anything else still counts as a patch-path divergence.
 */
const PATCH_CONTINUITY_SPANS = [
  // The draft typed before each patch transfers; the fresh stock load shows "".
  { step: "patch-v2", id: "draft", value: "beta" },
  { step: "patch-v3", id: "draft", value: "saved" },
  // `switchValue` is a memo of the draft, so the carried "beta" selects the fallthrough case.
  { step: "patch-v2", id: "switch-value", value: "fallthrough-default" },
];

/** Live patches applied before a patch-arm step: v2 steps follow one, v3 steps follow two. */
function patchesApplied(label) {
  if (label === "patch-v2" || label.startsWith("v2-")) return 1;
  if (label === "patch-v3" || label.startsWith("v3-")) return 2;
  throw new Error(`unknown patch-arm step ${label}`);
}

function withSpan(html, id, value) {
  const pattern = new RegExp(`<span id="${id}">[^<]*</span>`, "g");
  const matches = html.match(pattern) ?? [];
  if (matches.length !== 1)
    throw new Error(`expected exactly one span#${id}, found ${matches.length}`);
  return html.replace(pattern, `<span id="${id}">${value}</span>`);
}

/**
 * The stock patch trace with continuity's accepted differences applied, and the client trace with
 * its KST_SIGNAL_STATE_REINITIALIZED continuity reports removed when there is exactly one per applied patch.
 *
 * `stage-a-s1-subscribed` counts `GetterProbe` subscriptions. Its stored cleanup is a function and
 * does not transfer (KST_SIGNAL_STATE_REINITIALIZED `function-value`), so each patch subscribes again while the plain
 * counter transfers: the live page reads 1 + patches applied (GAPS.md, "Function-valued state
 * across live code revision"). KST_SIGNAL_STATE_REINITIALIZED is informational success metadata, not an error; a count
 * other than one per patch is left in place and diverges.
 */
export function expectPatchContinuity(stock, client) {
  const stockSteps = stock.steps.map((step) => {
    const applied = patchesApplied(step.label);
    let html = withSpan(step.html, "stage-a-s1-subscribed", String(1 + applied));
    for (const row of PATCH_CONTINUITY_SPANS) {
      if (row.step === step.label) html = withSpan(html, row.id, row.value);
    }
    return { ...step, html };
  });
  const clientSteps = client.steps.map((step) => {
    const errors = step.errors ?? [];
    const continuity = errors.filter((error) =>
      String(error).startsWith("KST_SIGNAL_STATE_REINITIALIZED:"),
    );
    if (continuity.length !== patchesApplied(step.label)) return step;
    return {
      ...step,
      errors: errors.filter(
        (error) => !String(error).startsWith("KST_SIGNAL_STATE_REINITIALIZED:"),
      ),
    };
  });
  return { stock: { ...stock, steps: stockSteps }, client: { ...client, steps: clientSteps } };
}

function diffArms(stock, client) {
  let clientVsStock = 0;
  let dom = 0;
  let effectOrder = 0;
  let errorLog = 0;
  let emptySnapshots = 0;
  const report = [];
  const notMeasured = {};
  const n = Math.min(stock.steps.length, client.steps.length);
  if (stock.steps.length !== client.steps.length) {
    clientVsStock += 1;
    report.push(`step count ${stock.steps.length} vs ${client.steps.length}`);
  }
  const effectsVacuous = tracesEmpty(stock) && tracesEmpty(client);
  if (effectsVacuous) {
    effectOrder = null;
    notMeasured.effectOrder = {
      reason: "fixture-has-no-createEffect",
      detail:
        "one-arg createEffect crashed stock Chrome (Cannot read properties of undefined (reading 'effect'))",
    };
  }
  let errorLogEmpty = true;
  for (let i = 0; i < n; i += 1) {
    const a = stock.steps[i];
    const b = client.steps[i];
    if (htmlEmpty(a.html) || htmlEmpty(b.html)) {
      emptySnapshots += 1;
      clientVsStock += 1;
      report.push(`step ${a.label}: empty snapshot`);
    }
    if (a.html !== b.html) {
      dom += 1;
      clientVsStock += 1;
      let k = 0;
      while (k < a.html.length && k < b.html.length && a.html[k] === b.html[k]) k += 1;
      report.push(`step ${a.label}: HTML differs at ${k}`);
    }
    if (!effectsVacuous && JSON.stringify(a.trace) !== JSON.stringify(b.trace)) {
      effectOrder += 1;
      clientVsStock += 1;
      report.push(`step ${a.label}: effect order differs`);
    }
    const ea = (a.errors ?? []).map(normError);
    const eb = (b.errors ?? []).map(normError);
    if (ea.length > 0 || eb.length > 0) errorLogEmpty = false;
    if (JSON.stringify(ea) !== JSON.stringify(eb)) {
      errorLog += 1;
      clientVsStock += 1;
      report.push(`step ${a.label}: error log differs`);
    }
  }
  return {
    clientVsStock,
    dom,
    effectOrder,
    errorLog,
    errorLogEmpty,
    emptySnapshots,
    report,
    notMeasured,
  };
}

function leaveSetLines(label, heuristics) {
  const ls = heuristics?.leaveSet;
  if (!ls) return [];
  const lines = [];
  if (ls.armed !== true) {
    if (ls.reason) lines.push(`${label} leaveSet unarmed (${ls.reason})`);
    return lines;
  }
  if (ls.count === 0) return lines;
  lines.push(
    `${label} leaveSet mismatch: drop ${ls.drop} (expected ${ls.expected?.drop ?? "?"}); kind=set`,
  );
  const removed = Array.isArray(ls.removed) ? ls.removed : [];
  const added = Array.isArray(ls.added) ? ls.added : [];
  if (removed.length) {
    const shown = removed.slice(0, 8).join("; ");
    lines.push(
      `${label} leaveSet removed (${removed.length}): ${shown}${removed.length > 8 ? " …" : ""}`,
    );
  }
  if (added.length) {
    const shown = added.slice(0, 8).join("; ");
    lines.push(
      `${label} leaveSet added (${added.length}): ${shown}${added.length > 8 ? " …" : ""}`,
    );
  }
  lines.push(`${label} leaveSet: if this is a legitimate fixture change, run write-leave-set.mjs`);
  return lines;
}

function leftoverRecord(trace, kind) {
  const step = trace.steps.find((s) => s.leftoverKind === kind);
  if (step === undefined) {
    return {
      value: null,
      reason: "step-not-taken",
      heuristics: null,
      beforeSize: null,
      afterSize: null,
    };
  }
  if (step.leftoverAbsence) {
    return {
      value: null,
      reason: step.leftoverAbsence,
      heuristics: step.leftoverHeuristics ?? null,
      beforeSize: step.leftoverBeforeSize ?? null,
      afterSize: step.leftoverAfterSize ?? null,
    };
  }
  if (step.leftover == null) {
    return {
      value: null,
      reason: "no-owner-seed",
      heuristics: step.leftoverHeuristics ?? null,
      beforeSize: step.leftoverBeforeSize ?? null,
      afterSize: step.leftoverAfterSize ?? null,
    };
  }
  return {
    value: step.leftover,
    reason: null,
    heuristics: step.leftoverHeuristics ?? null,
    beforeSize: step.leftoverBeforeSize ?? null,
    afterSize: step.leftoverAfterSize ?? null,
  };
}

function edgeDivergences(stock, client) {
  const report = [];
  const notMeasured = {};
  const showStockRec = leftoverRecord(stock, "show");
  const showClientRec = leftoverRecord(client, "show");
  const forStockRec = leftoverRecord(stock, "for");
  const forClientRec = leftoverRecord(client, "for");
  const leftovers = {
    showStock: showStockRec.value,
    showClient: showClientRec.value,
    forStock: forStockRec.value,
    forClient: forClientRec.value,
  };
  const leftoverHeuristics = {
    showStock: showStockRec.heuristics,
    showClient: showClientRec.heuristics,
    forStock: forStockRec.heuristics,
    forClient: forClientRec.heuristics,
  };
  const leftoverSizes = {
    showStock: { beforeSize: showStockRec.beforeSize, afterSize: showStockRec.afterSize },
    showClient: { beforeSize: showClientRec.beforeSize, afterSize: showClientRec.afterSize },
    forStock: { beforeSize: forStockRec.beforeSize, afterSize: forStockRec.afterSize },
    forClient: { beforeSize: forClientRec.beforeSize, afterSize: forClientRec.afterSize },
  };
  const absences = [showStockRec, showClientRec, forStockRec, forClientRec].filter(
    (r) => r.value == null,
  );
  if (absences.length > 0) {
    const reasons = [...new Set(absences.map((r) => r.reason))];
    notMeasured.edges = {
      reason: reasons.length === 1 ? reasons[0] : "leftover-not-measured",
      detail: reasons.join(","),
    };
    report.push(`leftover walk not measured: ${reasons.join(",")}`);
    return { edges: null, report, leftovers, leftoverHeuristics, leftoverSizes, notMeasured };
  }
  let edges = 0;
  if (showStockRec.value !== 0) {
    edges += 1;
    report.push(`stock leftover after disposed Show: ${showStockRec.value}`);
    report.push(...leaveSetLines("showStock", showStockRec.heuristics));
  }
  if (showClientRec.value !== 0) {
    edges += 1;
    report.push(`client leftover after disposed Show: ${showClientRec.value}`);
    report.push(...leaveSetLines("showClient", showClientRec.heuristics));
  }
  if (forStockRec.value !== 0) {
    edges += 1;
    report.push(`stock leftover after removed For row: ${forStockRec.value}`);
    report.push(...leaveSetLines("forStock", forStockRec.heuristics));
  }
  if (forClientRec.value !== 0) {
    edges += 1;
    report.push(`client leftover after removed For row: ${forClientRec.value}`);
    report.push(...leaveSetLines("forClient", forClientRec.heuristics));
  }
  if (stock.extra?.memoRevive !== true || client.extra?.memoRevive !== true) {
    edges += 1;
    report.push("memo-revive failed");
  }
  if (stock.extra?.plantedFault !== true || client.extra?.plantedFault !== true) {
    edges += 1;
    report.push("planted-fault node stayed dead");
  }
  return { edges, report, leftovers, leftoverHeuristics, leftoverSizes, notMeasured };
}

export async function runGate() {
  mkdirSync(DIST, { recursive: true });
  const stockBuilds = {
    v1: await buildStock({ version: "v1" }),
    v2: await buildStock({ version: "v2" }),
    v3: await buildStock({ version: "v3" }),
  };
  const stockBuild = stockBuilds.v1;
  const clientBuild = await buildClient();
  const driven = await driveArms({
    stockBuilds,
    clientBuild,
  });
  const diffs = diffArms(driven.stock, driven.client);
  const expectedPatch = expectPatchContinuity(driven.patch.stock, driven.patch.client);
  const patchDiffs = diffArms(expectedPatch.stock, expectedPatch.client);
  const edge = edgeDivergences(driven.stock, driven.client);
  const baseline = evaluateBaseline(driven.stock, parseHtml);
  const ledger = evaluateLedger(driven.cases, patchDiffs);
  const lastClient = driven.client.steps.at(-1);
  const firstClient = driven.client.steps[0];
  const integration = await runIntegration({
    clientDom: firstClient?.html,
    integrationDom: driven.integrationBootHtml,
    sentinelBeforeBoot: driven.delivery.sentinelBeforeBoot,
    booted: typeof firstClient?.html === "string" && firstClient.html.includes('id="task-list"'),
    successorDeltaUrls: clientBuild.delivery.production.manifests[1].deltas.map(
      (delta) => delta.url,
    ),
    fetchedSuccessorUrls: driven.fetchedSuccessors,
    delivery: {
      compilerRoute: clientBuild.delivery.compilerRoute,
      clientRevision: driven.delivery.clientRevision ?? clientBuild.delivery.clientRevision,
      integrationRevision: driven.delivery.integrationRevision,
      imageEvidence: driven.delivery.imageEvidence,
      channelEvidence: driven.delivery.channelEvidence,
    },
  });

  const componentResults = {
    stock: driven.stock.results ?? null,
    client: driven.client.results ?? null,
    productionInitial: driven.delivery.initialResults ?? null,
    productionSuccessor: driven.delivery.successorResults ?? null,
  };
  componentResults.agreement =
    componentResultsHold(componentResults.stock) &&
    sameValue(componentResults.client, componentResults.stock) &&
    sameValue(componentResults.productionInitial, componentResults.stock) &&
    sameValue(componentResults.productionSuccessor, componentResults.stock);

  const stageA = {
    stock: driven.stageA.stock,
    client: driven.stageA.client,
    productionImage: driven.stageA.productionImage,
    productionChannel: withoutLivePatchSubscription(driven.stageA.productionChannel),
    pending: STAGE_A_PENDING_CASES,
  };
  stageA.evaluations = {
    stock: evaluateStageA(stageA.stock),
    client: evaluateStageA(stageA.client),
    productionImage: evaluateStageA(stageA.productionImage),
    productionChannel: evaluateStageA(stageA.productionChannel),
  };
  stageA.agreement =
    sameValue(stageA.client, stageA.stock) &&
    sameValue(stageA.productionImage, stageA.stock) &&
    sameValue(stageA.productionChannel, stageA.stock);
  stageA.errorsEmpty = [
    stageA.stock,
    stageA.client,
    stageA.productionImage,
    stageA.productionChannel,
  ].every(
    (observation) => observation.errors.length === 0 && observation.mutation.errors.length === 0,
  );
  stageA.mutations = evaluateStageAMutations(stageA.stock.mutation);
  stageA.mutationSensitive = stageA.mutations.every((row) => row.rejected === true);
  stageA.wrongModeMutations = evaluateStageAWrongModes(stageA.stock);
  stageA.wrongModeSensitive = stageA.wrongModeMutations.every((row) => row.rejected === true);

  const lifecycle = {
    exactSuccessor: {
      patches: driven.patch.patches.map((patch) => ({
        version: patch.version,
        plannedDisposals:
          clientBuild.manifests[patch.version]?.applicationPlan?.disposals?.length ?? 0,
        stateContinued: nativeStateContinued(patch.clientState, patch.version),
        disposedAndRemounted: patch.transientLost?.unmatchedRemounted === true,
        sameHost: patch.successorHostAfter?.sameHost === true,
        taskListCount: patch.successorHostAfter?.count ?? null,
      })),
      stateContinued: driven.patch.patches.every((patch) =>
        nativeStateContinued(patch.clientState, patch.version),
      ),
      disposedAndRemounted: driven.patch.patches.every(
        (patch) =>
          (clientBuild.manifests[patch.version]?.applicationPlan?.disposals?.length ?? 0) > 0 &&
          patch.transientLost?.unmatchedRemounted === true,
      ),
      singleMount: driven.patch.patches.every(
        (patch) =>
          patch.successorHostAfter?.sameHost === true && patch.successorHostAfter?.count === 1,
      ),
    },
  };

  const patchExit = evaluatePatchExit(driven.patch.patches);

  const notMeasured = { ...diffs.notMeasured, ...edge.notMeasured };
  const clientVsStock = diffs.clientVsStock + (typeof edge.edges === "number" ? edge.edges : 0);
  const result = {
    stockVerified: stockBuild.stockVerified === true,
    usedBarePlugin: stockBuild.usedBarePlugin === true,
    usedPreset: stockBuild.usedPreset === true,
    fixtureBabelHash: stockBuild.fixtureBabelHash ?? null,
    steps: { stock: driven.stock.steps.length, client: driven.client.steps.length },
    backend: backendReport(stockBuild.options, clientBuild.options),
    divergences: {
      clientVsStock,
      dom: diffs.dom,
      effectOrder: diffs.effectOrder,
      errorLog: diffs.errorLog,
      errorLogEmpty: diffs.errorLogEmpty === true,
      emptySnapshots: diffs.emptySnapshots,
      edges: edge.edges,
      notMeasured,
    },
    prePatchFunctional: {
      clientVsStock: diffs.dom + (diffs.effectOrder ?? 0) + diffs.errorLog,
      dom: diffs.dom,
      effectOrder: diffs.effectOrder,
      errorLog: diffs.errorLog,
    },
    patchDivergences: {
      clientVsStock: patchDiffs.clientVsStock,
      dom: patchDiffs.dom,
      effectOrder: patchDiffs.effectOrder,
      errorLog: patchDiffs.errorLog,
      errorLogEmpty: patchDiffs.errorLogEmpty,
      emptySnapshots: patchDiffs.emptySnapshots,
      report: patchDiffs.report,
    },
    patchExit: {
      passed: patchExit,
      patches: driven.patch.patches,
    },
    liveness: {
      client: {
        // Walked owner-graph size (Math.max(_nodeId count, nodes.size)). Not the
        // Empty-emit floor — that is the emitted site roster below.
        nodeIds: lastClient?.nodeIds ?? null,
        sites: clientBuild.sites,
      },
    },
    leftovers: edge.leftovers,
    leftoverHeuristics: edge.leftoverHeuristics,
    leftoverSizes: edge.leftoverSizes,
    integration: {
      booted: integration.booted,
      viaChannel: integration.viaChannel,
      viaImage: integration.viaImage,
      domMatchesClient: integration.domMatchesClient,
      singleInstanceEnforced: integration.singleInstanceEnforced,
      successorDeltaReached: integration.successorDeltaReached,
      successorDeltaUrls: integration.successorDeltaUrls,
      falsePaths: integration.falsePaths,
      observed: integration.observed,
      productionObjects: integration.productionObjects,
      mutations: driven.delivery.mutations,
      unreachable: integration.unreachable,
    },
    componentResults,
    stageA,
    lifecycle,
    knownRefusals: KNOWN_REFUSALS,
    baseline: {
      stepsPassed: baseline.stepsPassed,
      stepsTotal: baseline.stepsTotal,
      errors: baseline.errors,
    },
    ledger,
    differentialSummary: ledger.summary,
    reveal: driven.cases.reveal,
    selectiveBoundary: driven.cases.twoArm.find(
      (item) => item.id === "selective-authored-boundary",
    ),
    unclaimedError: driven.cases.twoArm.find(
      (item) => item.id === "ruling-34c-unclaimed-authored-error",
    ),
    deliveryFailure: {
      ...driven.cases.clientOnly.find((item) => item.id === "ruling-34d-delivery-failure"),
      held: ledger.clientOnly.held === 1,
    },
    reloadInstrumentation: driven.reloadInstrumentation,
    sourcePolicy: {
      importsStable: clientBuild.importsStable,
      revealRewriteFree: clientBuild.revealRewriteFree,
      successorStockBackendsVerified:
        stockBuilds.v2.backendVerified === true && stockBuilds.v3.backendVerified === true,
    },
  };

  const leftoversMeasured =
    result.leftovers.showStock === 0 &&
    result.leftovers.showClient === 0 &&
    result.leftovers.forStock === 0 &&
    result.leftovers.forClient === 0;
  const leaveSetMeasured = ["showStock", "showClient", "forStock", "forClient"].every((key) => {
    const h = result.leftoverHeuristics[key];
    return h?.leaveSet?.armed === true && h.leaveSet.count === 0;
  });
  const ok =
    result.stockVerified &&
    result.steps.stock === result.steps.client &&
    result.steps.client > 0 &&
    result.backend.optionsEqual &&
    result.divergences.clientVsStock === 0 &&
    result.divergences.edges === 0 &&
    result.divergences.emptySnapshots === 0 &&
    leftoversMeasured &&
    leaveSetMeasured &&
    typeof result.liveness.client.nodeIds === "number" &&
    result.liveness.client.nodeIds > 0 &&
    result.liveness.client.sites > 0 &&
    result.integration.booted &&
    result.integration.viaChannel === true &&
    result.integration.viaImage === true &&
    result.integration.falsePaths?.[FALSE_PATHS.sameManifestReboot] === false &&
    result.integration.falsePaths?.[FALSE_PATHS.missingImageActivation] === false &&
    result.integration.falsePaths?.[FALSE_PATHS.missingSuccessorChannel] === false &&
    result.integration.mutations?.compilerCorrespondence?.refused === true &&
    result.integration.mutations?.compilerCorrespondence?.reason ===
      "production evidence refused: successor predecessor is not the initial image" &&
    result.integration.mutations?.missingActivation?.refused === true &&
    result.integration.mutations?.missingActivation?.viaImage === false &&
    result.integration.mutations?.missingActivation?.viaChannel === false &&
    result.integration.mutations?.missingActivation?.falsePath === true &&
    result.integration.mutations?.missingChannel?.refused === true &&
    result.integration.mutations?.missingChannel?.viaImage === true &&
    result.integration.mutations?.missingChannel?.viaChannel === false &&
    result.integration.mutations?.missingChannel?.falsePath === true &&
    result.integration.domMatchesClient &&
    result.integration.singleInstanceEnforced &&
    result.integration.successorDeltaReached &&
    result.componentResults.agreement === true &&
    result.stageA.evaluations.stock.passed === true &&
    result.stageA.evaluations.client.passed === true &&
    result.stageA.evaluations.productionImage.passed === true &&
    result.stageA.evaluations.productionChannel.passed === true &&
    result.stageA.agreement === true &&
    result.stageA.errorsEmpty === true &&
    result.stageA.mutationSensitive === true &&
    result.stageA.wrongModeSensitive === true &&
    result.lifecycle.exactSuccessor.stateContinued === true &&
    result.lifecycle.exactSuccessor.disposedAndRemounted === true &&
    result.lifecycle.exactSuccessor.singleMount === true &&
    result.knownRefusals.length > 0 &&
    result.baseline.stepsPassed === result.baseline.stepsTotal &&
    result.baseline.errors.length === 0 &&
    result.prePatchFunctional.clientVsStock === 0 &&
    result.patchDivergences.clientVsStock === 0 &&
    result.patchDivergences.effectOrder === 0 &&
    result.patchDivergences.errorLogEmpty === true &&
    result.patchExit.passed === true &&
    result.reloadInstrumentation.requested === 1 &&
    result.reloadInstrumentation.navigationObserved === true &&
    result.reloadInstrumentation.readyAfterNavigation === true &&
    result.sourcePolicy.importsStable === true &&
    result.sourcePolicy.revealRewriteFree === true &&
    result.sourcePolicy.successorStockBackendsVerified === true &&
    result.ledger.failures.length === 0;

  // Dist traces and the gate JSON only. Never write leave-set.json — that pin
  // is regenerated by write-leave-set.mjs, a human command.
  writeFileSync(path.join(DIST, "trace-stock.json"), `${JSON.stringify(driven.stock, null, 2)}\n`);
  writeFileSync(
    path.join(DIST, "trace-client.json"),
    `${JSON.stringify(driven.client, null, 2)}\n`,
  );
  writeFileSync(
    path.join(DIST, "trace-patch-stock.json"),
    `${JSON.stringify(driven.patch.stock, null, 2)}\n`,
  );
  writeFileSync(
    path.join(DIST, "trace-patch-client.json"),
    `${JSON.stringify(driven.patch.client, null, 2)}\n`,
  );
  writeFileSync(
    path.join(DIST, "gate.json"),
    `${JSON.stringify({ result, diffs, patchDiffs, edge, baseline, integration }, null, 2)}\n`,
  );
  return { ok, result, diffs, patchDiffs, edge, baseline, integration };
}

function isMain() {
  const argv1 = process.argv[1];
  if (!argv1) return false;
  return import.meta.url === pathToFileURL(path.resolve(argv1)).href;
}

if (isMain()) {
  const { json } = parseArgs(process.argv);
  const { ok, result, diffs, patchDiffs, edge, baseline } = await runGate();
  // The structured report is larger than the pipe buffer under Vitest's
  // spawnSync parent. Await backpressure so this short-lived CLI cannot exit
  // after only the first pipeful.
  await new Promise((resolve, reject) => {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`, (error) => {
      if (error) reject(error);
      else resolve();
    });
  });
  process.stderr.write(`${result.differentialSummary}\n`);
  if (!json) {
    if (diffs.report.length) {
      process.stderr.write(`\n=== client vs stock ===\n${diffs.report.join("\n")}\n`);
    }
    if (edge.report.length) {
      process.stderr.write(`\n=== edges ===\n${edge.report.join("\n")}\n`);
    }
    if (patchDiffs.report.length) {
      process.stderr.write(`\n=== patch client vs stock ===\n${patchDiffs.report.join("\n")}\n`);
    }
    if (result.ledger.failures.length) {
      process.stderr.write(`\n=== ledger ===\n${result.ledger.failures.join("\n")}\n`);
    }
    if (baseline.failures.length) {
      process.stderr.write(`\n=== baseline ===\n${baseline.failures.join("\n")}\n`);
    }
    process.stderr.write(`\n=== ok=${ok} ===\n`);
  }
  process.exit(ok ? 0 : 1);
}
import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
