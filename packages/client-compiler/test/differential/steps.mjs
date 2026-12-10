// One step list, both arms. After each step the driver captures DOM, effect
// order, the error log, and the live edge set.
//
// Identity steps run BEFORE Show teardown: toggle-done on alpha, insert-first,
// remove the inserted row, remove alpha, re-add alpha. Then flip-shown and
// Show off/on so in-branch ShownFlag state is observed across rebuild.
// A client that remounts every row, or that treats keyed as keyed={false} (or
// the reverse), produces a different #items / #shown-flag / #index-rows snapshot.
// The parity-tail actions follow the identity sequence so they cannot alter
// the carried patch fixture. Async/reveal controls are exceptions: they run
// immediately after mount so pending, ordered withholding, and final reveal
// are each snapshotted before the identity sequence begins. Action settlement,
// async-generator iteration, and the optimistic-store states around a held
// action retain DOM observables.

export const STEPS = [
  { id: "00-mounted" },
  { id: "00-release-reveal-two", click: "#settle-reveal-two" },
  { id: "00-release-reveal-one", click: "#settle-reveal-one" },
  { id: "00-release-async", click: "#settle-async" },
  { id: "01-type-draft", click: "#type-alpha" },
  { id: "02-add-1", click: "#add" },
  { id: "03-type-draft-2", click: "#type-beta" },
  { id: "04-add-2", click: "#add" },
  { id: "05-type-draft-3", click: "#type-gamma" },
  { id: "06-add-3", click: "#add" },
  { id: "07-toggle-alpha-done", click: "#items li:first-child .toggle-done" },
  { id: "08-insert-first", click: "#insert-first" },
  { id: "09-remove-inserted", click: "#remove-one", leftover: "for" },
  { id: "10-remove-alpha", click: "#remove-one" },
  { id: "11-readd-alpha", click: "#type-alpha", thenClick: "#add" },
  { id: "12-flip-shown", click: "#flip-shown" },
  { id: "13-show-off", click: "#toggle-show", leftover: "show" },
  { id: "14-show-on", click: "#toggle-show" },
  { id: "15-click-button", click: "#catalog-button" },
  { id: "16-run-action", click: "#run-action" },
  { id: "17-run-stream", click: "#run-stream" },
  { id: "18-mark-optimistic", click: "#mark-optimistic" },
  { id: "19-settle-optimistic", click: "#settle-optimistic" },
];

// This keeps the cold trace above intact and adds a separate patch trace.
// `carried` is applied only to the live client before each patch. Native
// primitive state is fresh in the changed successor body, so each arm starts
// its post-patch interaction sequence from that fresh state. `transient` is
// deliberately client-only: the stable host owner reuses the patched slot's intrinsic hosts, so
// focus and scroll are declared holds rather than two-arm divergences.
export const CARRIED_STEPS = [
  { id: "carried-type-alpha", part: "carried", click: "#type-alpha" },
  { id: "carried-add-alpha", part: "carried", click: "#add" },
  {
    id: "carried-toggle-alpha-done",
    part: "carried",
    click: "#items li:first-child .toggle-done",
  },
  { id: "carried-type-beta", part: "carried", click: "#type-beta" },
];

export const TRANSIENT_STEP = {
  id: "transient-focus-scroll",
  part: "transient",
  focus: "#title",
  scroll: "#items",
  scrollTop: 31,
};

// The same post-patch actions run after v2 and v3. The first two actions
// establish a row in the fresh native state before the identity interaction.
export const POST_PATCH_STEPS = [
  { id: "post-type-alpha", part: "post-patch", click: "#type-alpha" },
  { id: "post-add-alpha", part: "post-patch", click: "#add" },
  {
    id: "post-toggle-alpha-done",
    part: "post-patch",
    click: "#items li:first-child .toggle-done",
  },
  { id: "post-save-draft", part: "post-patch", click: "#catalog-button" },
];

// Stage A uses a fresh page so these additions cannot perturb the cold
// lifecycle sequence. Every row is ordinary authored interaction on both arms.
export const STAGE_A_STEPS = [
  { id: "stage-a-h1", type: { selector: "#stage-a-h1", text: "one" } },
  { id: "stage-a-h2", type: { selector: "#stage-a-h2", text: "two" } },
  { id: "stage-a-h3", type: { selector: "#stage-a-h3", text: "three" } },
  { id: "stage-a-h4-held", click: "#stage-a-h4" },
  { id: "stage-a-h5-held", click: "#stage-a-h5" },
  { id: "stage-a-h4-release", click: "#stage-a-release-h4" },
  { id: "stage-a-h5-reject", click: "#stage-a-reject-h5" },
  { id: "stage-a-s1-update", click: "#stage-a-s1-update" },
  { id: "stage-a-c1-unsubscribe", click: "#stage-a-c1-unsubscribe" },
  { id: "stage-a-w1", click: "#stage-a-write-w1" },
  { id: "stage-a-w2", click: "#stage-a-write-w2" },
  { id: "stage-a-w3", click: "#stage-a-write-w3" },
  { id: "stage-a-f1", click: "#stage-a-reorder-f1" },
  { id: "stage-a-f2-ready-1", click: "#stage-a-release-f2" },
  { id: "stage-a-f2-loading-2", click: "#stage-a-update-f2" },
  { id: "stage-a-f2-ready-2", click: "#stage-a-release-f2" },
  { id: "stage-a-g-update", click: "#stage-a-update-g" },
];

// These actions execute a second, deliberately wrong behavior on the same live
// fixture. Each case owns an independent evaluator below, so one red row cannot
// mask another case's assertion.
export const STAGE_A_MUTATION_STEPS = [
  { id: "stage-a-fault-h1", click: "#stage-a-fault-h1" },
  { id: "stage-a-mutate-h1", type: { selector: "#stage-a-h1", text: "mutated" } },
  { id: "stage-a-fault-h2", click: "#stage-a-fault-h2" },
  { id: "stage-a-mutate-h2", type: { selector: "#stage-a-h2", text: "mutated" } },
  { id: "stage-a-fault-h3", click: "#stage-a-fault-h3" },
  { id: "stage-a-mutate-h3", type: { selector: "#stage-a-h3", text: "mutated" } },
  { id: "stage-a-fault-h4", click: "#stage-a-fault-h4" },
  { id: "stage-a-mutate-h4", click: "#stage-a-h4" },
  { id: "stage-a-fault-h4-release", click: "#stage-a-release-h4" },
  { id: "stage-a-fault-h5", click: "#stage-a-fault-h5" },
  { id: "stage-a-mutate-h5", click: "#stage-a-h5" },
  { id: "stage-a-fault-h5-reject", click: "#stage-a-reject-h5" },
  { id: "stage-a-mutate-s1", click: "#stage-a-fault-s1" },
  { id: "stage-a-fault-c1", click: "#stage-a-fault-c1" },
  { id: "stage-a-mutate-c1", click: "#stage-a-c1-unsubscribe" },
  { id: "stage-a-fault-w1", click: "#stage-a-fault-w1" },
  { id: "stage-a-mutate-w1", click: "#stage-a-write-w1" },
  { id: "stage-a-fault-w2", click: "#stage-a-fault-w2" },
  { id: "stage-a-mutate-w2", click: "#stage-a-write-w2" },
  { id: "stage-a-fault-w3", click: "#stage-a-fault-w3" },
  { id: "stage-a-mutate-w3", click: "#stage-a-write-w3" },
  { id: "stage-a-mutate-f1", click: "#stage-a-fault-f1" },
  { id: "stage-a-mutate-f2", click: "#stage-a-fault-f2" },
  { id: "stage-a-mutate-g", click: "#stage-a-fault-g" },
  { id: "stage-a-mutate-c2", click: "#stage-a-clone-c2" },
];

export const STAGE_A_READY_CASES = Object.freeze([
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "S1",
  "S2",
  "W1",
  "W2",
  "W3",
  "G1",
  "G2",
  "F1",
  "F2",
  "C1",
  "C2",
]);

export const STAGE_A_PENDING_CASES = Object.freeze({});

// Mutation observations occur after a second interaction. Compare them with
// the outcome that same interaction would produce with every fault disabled.
export function evaluateStageACases(observation, { secondInteraction = false } = {}) {
  const initial = observation?.initial;
  const final = observation?.final;
  const held = observation?.held;
  const f2Ready1 = observation?.f2Ready1;
  const f2Loading2 = observation?.f2Loading2;
  const failuresByCase = Object.fromEntries(STAGE_A_READY_CASES.map((caseId) => [caseId, []]));
  const expectValue = (caseId, label, actual, expected) => {
    if (actual !== expected) {
      failuresByCase[caseId].push(`${label}: expected ${expected}, received ${actual}`);
    }
  };
  expectValue(
    "H1",
    "H1",
    final?.handlers?.H1,
    `stage-a-h1:${secondInteraction ? "mutated" : "one"}`,
  );
  expectValue(
    "H2",
    "H2",
    final?.handlers?.H2,
    `stage-a-h2:${secondInteraction ? "mutated" : "two"}`,
  );
  expectValue(
    "H3",
    "H3",
    final?.handlers?.H3,
    `stage-a-h3:${secondInteraction ? "mutated" : "three"}`,
  );
  expectValue("H4", "H4-held", held?.handlers?.H4, "before");
  expectValue("H4", "H4", final?.handlers?.H4, "after");
  expectValue("H5", "H5-held", held?.handlers?.H5, "before:stage-a-h5");
  expectValue("H5", "H5", final?.handlers?.H5, "caught:stage-a-h5|finally");
  expectValue("S1", "S1-identity", final?.getter?.same, "same");
  expectValue("S1", "S1-immediate", initial?.getter?.immediate, "initial");
  expectValue("S1", "S1-immediate-later", final?.getter?.immediate, "later");
  expectValue("S1", "S1-retained-initial", initial?.getter?.retained, "initial");
  expectValue("S1", "S1-retained", final?.getter?.retained, "later");
  expectValue("S1", "S1-subscription-count", final?.getter?.subscribeCount, 1);
  expectValue("S2", "S2-identity", final?.getter?.same, "same");
  expectValue("S2", "S2-repeated-identity", final?.getter?.same, "same");
  expectValue("S2", "S2-immediate", initial?.getter?.immediate, "initial");
  expectValue("S2", "S2-immediate-later", final?.getter?.immediate, "later");
  expectValue("S2", "S2-retained-initial", initial?.getter?.retained, "initial");
  expectValue("S2", "S2-retained", final?.getter?.retained, "later");
  expectValue("S2", "S2-subscription-count", final?.getter?.subscribeCount, 1);
  expectValue("C1", "C1", final?.getter?.unsubscribeCount, secondInteraction ? 2 : 1);
  expectValue("C1", "C1-attempts", final?.getter?.cleanupAttempts, secondInteraction ? 2 : 1);
  expectValue("C1", "C1-owner", final?.getter?.cleanupOwner, "subscription-1");
  expectValue("C1", "C1-single-subscription", final?.getter?.subscribeCount, 1);
  for (const id of ["W1", "W2", "W3"]) {
    const correctWrites = secondInteraction ? 2 : 1;
    const correctOrder = secondInteraction ? "rhs>observerhs>observe" : "rhs>observe";
    expectValue(
      id,
      id,
      final?.writes?.[id],
      `after-${id.toLowerCase()}|same|${correctWrites}|${correctOrder}`,
    );
  }
  expectValue("F1", "F1", final?.forRows?.F1, "betagammaalpha");
  expectValue("F1", "F1-keyed-initial", initial?.forLifecycle?.F1Keyed, "alpha|@1,beta|@2");
  expectValue("F1", "F1-keyed-final", final?.forLifecycle?.F1Keyed, "beta|@2,gamma|@3,alpha|@1");
  expectValue("F1", "F1-indexed-initial", initial?.forLifecycle?.F1Indexed, "alpha|@1,beta|@2");
  expectValue(
    "F1",
    "F1-indexed-final",
    final?.forLifecycle?.F1Indexed,
    "beta|@1,gamma|@2,alpha|@3",
  );
  expectValue("F1", "F1-selected-mode", final?.forModes?.F1, "keyed");
  expectValue(
    "F1",
    "F1-selected-lifecycle",
    final?.forLifecycle?.F1Selected,
    "beta|@2,gamma|@3,alpha|@1",
  );
  expectValue("F2", "F2-ready-1", f2Ready1?.forRows?.F2, "first|");
  expectValue("F2", "F2-loading-2", f2Loading2?.forRows?.F2, "first|");
  expectValue("F2", "F2", final?.forRows?.F2, "second|third|");
  expectValue("F2", "F2-keyed-ready-1", f2Ready1?.forLifecycle?.F2Keyed, "first|@1");
  expectValue("F2", "F2-keyed-loading-2", f2Loading2?.forLifecycle?.F2Keyed, "first|@1");
  expectValue("F2", "F2-keyed-final", final?.forLifecycle?.F2Keyed, "second|@2,third|@3");
  expectValue("F2", "F2-indexed-ready-1", f2Ready1?.forLifecycle?.F2Indexed, "first|@1");
  expectValue("F2", "F2-indexed-loading-2", f2Loading2?.forLifecycle?.F2Indexed, "first|@1");
  expectValue("F2", "F2-indexed-final", final?.forLifecycle?.F2Indexed, "second|@1,third|@2");
  expectValue("F2", "F2-selected-mode", final?.forModes?.F2, "keyed");
  expectValue("F2", "F2-selected-lifecycle", final?.forLifecycle?.F2Selected, "second|@2,third|@3");
  expectValue("G1", "G1-initial", initial?.data?.G1, '[{"title":"alpha"}]');
  expectValue("G1", "G1", final?.data?.G1, '[{"title":"beta"}]');
  expectValue("G2", "G2-initial", initial?.data?.G2, '[{"title":"alpha"}]');
  expectValue("G2", "G2", final?.data?.G2, '[{"title":"beta"}]');
  expectValue("C2", "C2", final?.data?.C2, "same");
  return Object.fromEntries(
    STAGE_A_READY_CASES.map((caseId) => [
      caseId,
      {
        passed: failuresByCase[caseId].length === 0,
        failures: failuresByCase[caseId],
      },
    ]),
  );
}

export function evaluateStageA(observation) {
  const byCase = evaluateStageACases(observation);
  const failures = STAGE_A_READY_CASES.flatMap((caseId) => byCase[caseId].failures);
  return {
    cases: STAGE_A_READY_CASES,
    passed: failures.length === 0,
    failures,
    byCase,
  };
}

export function evaluateStageAMutations(observation) {
  const byCase = evaluateStageACases(observation, { secondInteraction: true });
  return STAGE_A_READY_CASES.map((caseId) => ({
    id: `executable-${caseId.toLowerCase()}`,
    cases: [caseId],
    rejected: byCase[caseId].passed === false,
    failures: byCase[caseId].failures,
  }));
}

export function evaluateStageAWrongModes(observation) {
  const withoutTokens = (value) => String(value ?? "").replace(/@\d+/g, "");
  return [
    {
      id: "executable-wrong-mode-f1",
      cases: ["F1"],
      expected: observation?.final?.forLifecycle?.F1Keyed,
      actual: observation?.final?.forLifecycle?.F1Indexed,
    },
    {
      id: "executable-wrong-mode-f2",
      cases: ["F2"],
      expected: observation?.final?.forLifecycle?.F2Keyed,
      actual: observation?.final?.forLifecycle?.F2Indexed,
    },
  ].map((row) => ({
    ...row,
    textMatches: withoutTokens(row.actual) === withoutTokens(row.expected),
    rejected:
      withoutTokens(row.actual) === withoutTokens(row.expected) && row.actual !== row.expected,
  }));
}

function rowByTitle(dom, key) {
  for (const li of dom.querySelectorAll("#items > li")) {
    const title = li.querySelector(".title");
    if (title && title.textContent === key) return li;
  }
  return null;
}

function rowDone(dom, key) {
  const li = rowByTitle(dom, key);
  if (li == null) return null;
  const el = li.querySelector(".done");
  return el == null ? null : el.textContent;
}

function itemTitles(dom) {
  return [...dom.querySelectorAll("#items .title")].map((el) => el.textContent);
}

function indexTexts(dom) {
  return [...dom.querySelectorAll("#index-rows .index-row")].map((el) => el.textContent);
}

export const EXPECTATIONS = [
  {
    label: "00-mounted",
    check(dom) {
      return (
        !!dom.getElementById("task-list") &&
        !!dom.getElementById("title") &&
        dom.getElementById("switch-value")?.textContent === "default-default" &&
        dom.getElementById("async-value")?.textContent === "pending" &&
        dom.getElementById("loading-value")?.textContent === "loading" &&
        dom.getElementById("projection-value")?.textContent === "0" &&
        dom.getElementById("error-value")?.textContent === "safe" &&
        dom.getElementById("reveal-values")?.textContent === "first-loading|second-loading" &&
        dom.getElementById("optional-values")?.textContent ===
          "member-null|index-null|call-null|grouped-error" &&
        dom.getElementById("optimistic-value")?.textContent === "idle" &&
        dom.getElementById("component-results") != null &&
        dom.getElementById("result-fragment-one")?.textContent === "fragment-one" &&
        dom.getElementById("result-fragment-two")?.textContent === "fragment-two" &&
        dom.getElementById("result-empty-fragment")?.textContent === "" &&
        dom.getElementById("result-string")?.textContent === "scalar" &&
        dom.getElementById("result-number")?.textContent === "7" &&
        dom.getElementById("result-boolean")?.textContent === "" &&
        dom.getElementById("result-null")?.textContent === "" &&
        dom.getElementById("result-undefined")?.textContent === "" &&
        dom.getElementById("result-object")?.textContent === "" &&
        dom.getElementById("result-promise")?.textContent === "" &&
        dom.getElementById("result-early")?.textContent === "early" &&
        dom.getElementById("result-middle")?.textContent === "middle" &&
        dom.getElementById("result-late")?.textContent === "late" &&
        dom.getElementById("result-post-return")?.textContent === "post-return" &&
        dom.getElementById("result-post-return-order")?.textContent === "before"
      );
    },
  },
  {
    label: "00-release-reveal-two",
    check(dom) {
      return dom.getElementById("reveal-values")?.textContent === "first-loading|second-loading";
    },
  },
  {
    label: "00-release-reveal-one",
    check(dom) {
      return dom.getElementById("reveal-values")?.textContent === "first-ready|second-ready";
    },
  },
  {
    label: "00-release-async",
    check(dom) {
      return (
        dom.getElementById("async-value")?.textContent === "memo-ready" &&
        dom.getElementById("loading-value")?.textContent === "memo-ready"
      );
    },
  },
  {
    label: "01-type-draft",
    check(dom) {
      const el = dom.getElementById("draft");
      const mode = dom.getElementById("switch-value");
      return !!el && el.textContent === "alpha" && !!mode && mode.textContent === "match";
    },
  },
  {
    label: "03-type-draft-2",
    check(dom) {
      const el = dom.getElementById("draft");
      const mode = dom.getElementById("switch-value");
      return (
        !!el && el.textContent === "beta" && !!mode && mode.textContent === "fallthrough-default"
      );
    },
  },
  {
    label: "06-add-3",
    check(dom) {
      const n = dom.getElementById("item-count");
      const projection = dom.getElementById("projection-value");
      return !!n && n.textContent === "3" && !!projection && projection.textContent === "3";
    },
  },
  {
    label: "05-type-draft-3",
    check(dom) {
      const el = dom.getElementById("draft");
      const mode = dom.getElementById("switch-value");
      return !!el && el.textContent === "gamma" && !!mode && mode.textContent === "default-default";
    },
  },
  {
    label: "07-toggle-alpha-done",
    check(dom) {
      return rowDone(dom, "alpha") === "x";
    },
  },
  {
    label: "08-insert-first",
    check(dom) {
      const titles = itemTitles(dom);
      const index = indexTexts(dom);
      return (
        titles[0] === "inserted" &&
        rowDone(dom, "inserted") === "" &&
        rowDone(dom, "alpha") === "x" &&
        index.join(",") === "inserted,alpha,beta,gamma"
      );
    },
  },
  {
    label: "09-remove-inserted",
    check(dom) {
      const n = dom.getElementById("item-count");
      const titles = itemTitles(dom);
      const index = indexTexts(dom);
      return (
        !!n &&
        Number(n.textContent) === 3 &&
        titles.join(",") === "alpha,beta,gamma" &&
        rowDone(dom, "alpha") === "x" &&
        index.join(",") === "alpha,beta,gamma"
      );
    },
  },
  {
    label: "10-remove-alpha",
    check(dom) {
      const n = dom.getElementById("item-count");
      return !!n && Number(n.textContent) === 2 && rowDone(dom, "alpha") === null;
    },
  },
  {
    label: "11-readd-alpha",
    check(dom) {
      const n = dom.getElementById("item-count");
      const titles = itemTitles(dom);
      const index = indexTexts(dom);
      return (
        !!n &&
        Number(n.textContent) === 3 &&
        titles[titles.length - 1] === "alpha" &&
        rowDone(dom, "alpha") === "" &&
        index[index.length - 1] === "alpha"
      );
    },
  },
  {
    label: "12-flip-shown",
    check(dom) {
      const el = dom.getElementById("shown-flag");
      return !!el && el.textContent === "n";
    },
  },
  {
    label: "13-show-off",
    check(dom) {
      return !!dom.getElementById("hidden") && !dom.getElementById("shown-branch");
    },
  },
  {
    label: "14-show-on",
    check(dom) {
      const flag = dom.getElementById("shown-flag");
      return !!dom.getElementById("shown-branch") && !!flag && flag.textContent === "y";
    },
  },
  {
    label: "15-click-button",
    check(dom) {
      const el = dom.getElementById("draft");
      return !!el && el.textContent === "saved";
    },
  },
  {
    label: "16-run-action",
    check(dom) {
      const el = dom.getElementById("draft");
      return !!el && el.textContent === "action-ready";
    },
  },
  {
    label: "17-run-stream",
    check(dom) {
      const el = dom.getElementById("draft");
      return !!el && el.textContent === "one|two";
    },
  },
  // Steps 18-19: the fixture writes the optimistic store from inside a projection, outside the
  // held action. Solid 2.0.5 follows OL-R5 (@solidjs/signals rules-mining/optimistic-lanes.md):
  // a write outside any action reverts at its flush, so the store reads "idle" during the hold and
  // after settle. Through 2.0.4 the deep store engine hid the guess during the hold, showed it after
  // the action settled and never reverted it; the thin engine (#4906) removed that residual.
  {
    label: "18-mark-optimistic",
    check(dom) {
      const el = dom.getElementById("optimistic-value");
      return !!el && el.textContent === "idle";
    },
  },
  {
    label: "19-settle-optimistic",
    check(dom) {
      const el = dom.getElementById("optimistic-value");
      return !!el && el.textContent === "idle";
    },
  },
];

export function evaluateBaseline(trace, parseHtml) {
  const errors = [...(trace.steps[0]?.errors ?? [])];
  const failures = [];
  let stepsPassed = 0;
  for (const row of EXPECTATIONS) {
    const step = trace.steps.find((s) => s.label === row.label);
    if (step === undefined) {
      failures.push(`missing step ${row.label}`);
      continue;
    }
    const ok = row.check(parseHtml(step.html), step);
    if (ok) stepsPassed += 1;
    else failures.push(`baseline ${row.label} failed`);
    for (const err of step.errors ?? []) {
      if (!errors.includes(err)) errors.push(err);
    }
  }
  return {
    stepsPassed,
    stepsTotal: EXPECTATIONS.length,
    errors: trace.steps.flatMap((s) => s.errors ?? []).filter((e) => e.length > 0),
    failures,
  };
}
