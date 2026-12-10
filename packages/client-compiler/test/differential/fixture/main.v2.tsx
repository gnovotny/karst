// @ts-nocheck — authored vehicle source; NF refuses type-alias declarations.
// v2 of `main.tsx`. Two edits, both inside `TaskList`'s JSX body: the
// `<Show>` branch gains an intrinsic revision marker and each `<For>` item gains
// a row revision marker. No component element is added,
// removed or reparented, so every site ordinal (`mintSiteId(ordinal)`, which
// counts component tags only) and therefore every site path is unchanged.
import {
  action,
  createErrorBoundary as errorBoundary,
  createLoadingBoundary as loadingBoundary,
  createMemo,
  createOptimisticStore as optimisticStore,
  createProjection as projectedStore,
  createRevealOrder as revealOrder,
  createSignal,
  For,
  Show,
} from "solid-js";
import { Button } from "karst/catalog";

async function* parityValues() {
  yield "one";
  yield "two";
}

async function collectParityValues(setValue) {
  let joined = "";
  for await (const value of parityValues()) {
    joined = joined + (joined === "" ? "" : "|") + value;
    setValue(joined);
  }
}

async function waitForRelease(register) {
  await { then: (resolve, _reject) => register(resolve) };
}

async function waitForOutcome(register) {
  await { then: (resolve, reject) => register(resolve, reject) };
}

function stringifyRows(rows: readonly { title: string }[]): string {
  return JSON.stringify(rows);
}

async function* stageAStreamRows() {
  yield { title: "stream" };
}

// Grouped optional chain: a deliberate throw its own errorBoundary catches. Module scope runs
// once per load and the successors leave it unchanged, so no update re-runs the throw (an app-caught
// fault inside an update fails it).
const groupedRecord = null;
const groupedValue = errorBoundary(
  () => (groupedRecord?.branch).value,
  (_error, _reset) => "grouped-error",
);

export function TaskList(props: {}) {
  const [draft, setDraft] = createSignal("");
  const [items, setItems] = createSignal([]);
  const [visible, setVisible] = createSignal(true);
  const [nextId, setNextId] = createSignal(1);
  const hasItems = createMemo(() => items().length > 0);
  const [asyncRelease, setAsyncRelease] = createSignal();
  const [revealOneRelease, setRevealOneRelease] = createSignal();
  const [revealTwoRelease, setRevealTwoRelease] = createSignal();
  const [optimisticRelease, setOptimisticRelease] = createSignal();
  const [optimisticRequested, setOptimisticRequested] = createSignal(false);
  const asyncValue = createMemo(async () => {
    await { then: (resolve, _reject) => setAsyncRelease(() => resolve) };
    return "memo-ready";
  });
  const revealOne = createMemo(async () => {
    await { then: (resolve, _reject) => setRevealOneRelease(() => resolve) };
    return "first-ready";
  });
  const revealTwo = createMemo(async () => {
    await { then: (resolve, _reject) => setRevealTwoRelease(() => resolve) };
    return "second-ready";
  });
  const [optimistic, setOptimistic] = optimisticStore(["idle"]);
  const [optimisticItems, setOptimisticItems] = createSignal([]);
  const safeValue = errorBoundary(() => "safe", (_error, _reset) => "error");
  const observedAsyncValue = loadingBoundary(() => asyncValue(), () => "pending");
  const loadingValue = loadingBoundary(() => asyncValue(), () => "loading");
  const revealValues = revealOrder(() => [
    loadingBoundary(() => revealOne(), () => "first-loading"),
    loadingBoundary(() => revealTwo(), () => "second-loading"),
  ]);
  const optionalRecord = null;
  const optionalKey = "values";
  const optionalList = null;
  const optionalFunction = undefined;
  const optionalMember = optionalRecord?.missing ?? "member-null";
  const optionalIndex = optionalList?.[optionalKey]?.[0] ?? "index-null";
  const optionalCall = optionalFunction?.() ?? "call-null";
  const switchValue = createMemo(() => {
    let label = "default";
    switch (draft()) {
      case "alpha":
        label = "match";
        break;
      case "beta":
        label = "fallthrough";
      default:
        label = label + "-default";
        break;
    }
    return label;
  });
  const [asyncText, setAsyncText] = createSignal("pending");
  const [loadingText, setLoadingText] = createSignal("loading");
  const [safeText, setSafeText] = createSignal("safe");
  const [revealText, setRevealText] = createSignal("first-loading|second-loading");
  const [switchText, setSwitchText] = createSignal("default-default");
  const [projectionValue, setProjectionValue] = createSignal(0);
  const projected = projectedStore(
    (draftValue) => {
      draftValue.value = items().length;
      setProjectionValue(draftValue.value);
      setAsyncText(observedAsyncValue());
      setLoadingText(loadingValue());
      setSafeText(safeValue());
      setRevealText(revealValues[0]() + "|" + revealValues[1]());
      setSwitchText(switchValue());
      if (optimisticItems().length === 0) {
        setOptimisticItems(optimistic);
      }
      if (optimisticRequested() && optimistic[0] === "idle") {
        setOptimistic((state) => {
          state[0] = "optimistic";
        });
      }
    },
    { value: 0 },
  );
  function typeAlpha() {
    setDraft("alpha");
  }
  function typeBeta() {
    setDraft("beta");
  }
  function typeGamma() {
    setDraft("gamma");
  }
  function typeDelta() {
    setDraft("delta");
  }
  function addItem() {
    const titleText = draft();
    setNextId((n) => n + 1);
    setItems((xs) => [...xs, titleText]);
    setDraft("");
  }
  function insertFirst() {
    setNextId((n) => n + 1);
    setItems((xs) => ["inserted", ...xs]);
  }
  function removeOne() {
    setItems((xs) => xs.slice(1));
  }
  function toggleShow() {
    setVisible((v) => !v);
  }
  function clickSave() {
    setDraft("saved");
  }
  function markActionReady() {
    setDraft("action-ready");
  }
  function runStream() {
    collectParityValues(setDraft);
  }
  function runAction() {
    action(function* () {
      yield;
      markActionReady();
    })();
  }
  function markOptimistic() {
    setOptimisticRequested(true);
    action(function* () {
      yield waitForRelease((resolve) => setOptimisticRelease(() => resolve));
    })();
  }
  function settleRevealTwo() {
    revealTwoRelease()?.();
  }
  function settleRevealOne() {
    revealOneRelease()?.();
  }
  function settleAsync() {
    asyncRelease()?.();
  }
  function settleOptimistic() {
    setOptimisticRequested(false);
    optimisticRelease()?.();
  }
  return (
    <section id="task-list">
      <h2 id="title">Tasks</h2>
      <span id="draft">{draft()}</span>
      <span id="type-alpha" onClick={typeAlpha}>
        alpha
      </span>
      <span id="type-beta" onClick={typeBeta}>
        beta
      </span>
      <span id="type-gamma" onClick={typeGamma}>
        gamma
      </span>
      <span id="type-delta" onClick={typeDelta}>
        delta
      </span>
      <Button id="add" onClick={addItem}>
        Add
      </Button>
      <Button id="insert-first" onClick={insertFirst}>
        Insert
      </Button>
      <Button id="remove-one" onClick={removeOne}>
        Remove
      </Button>
      <Button id="toggle-show" onClick={toggleShow}>
        Toggle
      </Button>
      <span id="has-items">{items().length > 0 ? "yes" : "no"}</span>
      <span id="item-count">{items().length}</span>
      <span id="visible">{visible() ? "on" : "off"}</span>
      <span id="switch-value">{switchText()}</span>
      <span id="async-value">{asyncText()}</span>
      <span id="loading-value">{loadingText()}</span>
      <span id="projection-value">{projectionValue()}</span>
      <span id="error-value">{safeText()}</span>
      <span id="reveal-values">{revealText()}</span>
      <span id="optional-values">
        {optionalMember}|{optionalIndex}|{optionalCall}|{groupedValue}
      </span>
      <Show when={visible()} fallback={<p id="hidden">hidden</p>}>
        <div id="shown-branch">
          <ShownFlag />
          <span id="branch-rev">2</span>
          <ul id="items">
            <For each={items()} keyed={(row) => row}>
              {(row) => (
                <li>
                  <span class="title">{row}</span>
                  <span class="rev">2</span>
                  <RowDone />
                </li>
              )}
            </For>
          </ul>
        </div>
      </Show>
      <ol id="index-rows">
        <For each={items()} keyed={false}>
          {(item) => <li class="index-row">{item}</li>}
        </For>
      </ol>
      <Button id="catalog-button" onClick={clickSave}>
        Save
      </Button>
      <Button id="run-action" onClick={runAction}>
        Action
      </Button>
      <Button id="run-stream" onClick={runStream}>
        Stream
      </Button>
      <Button id="settle-reveal-two" onClick={settleRevealTwo}>
        Reveal second
      </Button>
      <Button id="settle-reveal-one" onClick={settleRevealOne}>
        Reveal first
      </Button>
      <Button id="settle-async" onClick={settleAsync}>
        Resolve async
      </Button>
      <For each={optimisticItems()} keyed={(value) => value}>
        {(value) => <span id="optimistic-value">{value}</span>}
      </For>
      <Button id="mark-optimistic" onClick={markOptimistic}>
        Optimistic
      </Button>
      <Button id="settle-optimistic" onClick={settleOptimistic}>
        Settle optimistic
      </Button>
      <ResultProbe />
      <StageAProbe />
    </section>
  );
}

function StageAProbe(props: {}) {
  return (
    <section id="stage-a-probe">
      <HandlerProbe />
      <GetterParent />
      <WriteProbe raw1={{ text: "before" }} raw2={{ text: "before" }} raw3={{ text: "before" }} />
      <ForProbe />
      <DataProbe />
    </section>
  );
}

function HandlerProbe(props: {}) {
  const [h1, setH1] = createSignal("");
  const [h2, setH2] = createSignal("");
  const [h3, setH3] = createSignal("");
  const [h4, setH4] = createSignal("idle");
  const [h5, setH5] = createSignal("idle");
  const [h4Release, setH4Release] = createSignal();
  const [h5Reject, setH5Reject] = createSignal();
  const [faultH1, setFaultH1] = createSignal(false);
  const [faultH2, setFaultH2] = createSignal(false);
  const [faultH3, setFaultH3] = createSignal(false);
  const [loseH4Continuation, setLoseH4Continuation] = createSignal(false);
  const [loseH5Continuation, setLoseH5Continuation] = createSignal(false);
  function editH2(event: { currentTarget: { id: string; value: string } }) {
    setH2(faultH2() ? event.currentTarget.value : event.currentTarget.id + ":" + event.currentTarget.value);
  }
  async function editH5(event: { currentTarget: { id: string } }) {
    const instance = event.currentTarget.id;
    setH5("before:" + instance);
    try {
      await waitForOutcome((_resolve, reject) => setH5Reject(() => reject));
      setH5("after");
    } catch (_error) {
      if (!loseH5Continuation()) setH5("caught:" + instance);
    } finally {
      if (!loseH5Continuation()) setH5((value) => value + "|finally");
    }
  }
  function releaseH4() {
    h4Release()?.();
  }
  function rejectH5() {
    h5Reject()?.("expected-stage-a-rejection");
  }
  return (
    <div id="stage-a-handlers">
      <input
        id="stage-a-h1"
        onInput={(event) => setH1(faultH1() ? "ignored-event" : event.currentTarget.id + ":" + event.currentTarget.value)}
      />
      <span id="stage-a-h1-value">{h1()}</span>
      <input id="stage-a-h2" onInput={editH2} />
      <span id="stage-a-h2-value">{h2()}</span>
      <input
        id="stage-a-h3"
        onInput={({ currentTarget }) => setH3(faultH3() ? "ignored-event" : currentTarget.id + ":" + currentTarget.value)}
      />
      <span id="stage-a-h3-value">{h3()}</span>
      <button
        id="stage-a-h4"
        onClick={async () => {
          setH4("before");
          await waitForRelease((resolve) => setH4Release(() => resolve));
          if (!loseH4Continuation()) setH4("after");
        }}
      >
        hold H4
      </button>
      <button id="stage-a-release-h4" onClick={releaseH4}>release H4</button>
      <span id="stage-a-h4-value">{h4()}</span>
      <button id="stage-a-h5" onClick={editH5}>hold H5</button>
      <button id="stage-a-reject-h5" onClick={rejectH5}>reject H5</button>
      <span id="stage-a-h5-value">{h5()}</span>
      <button id="stage-a-fault-h1" onClick={() => setFaultH1(true)}>fault H1</button>
      <button id="stage-a-fault-h2" onClick={() => setFaultH2(true)}>fault H2</button>
      <button id="stage-a-fault-h3" onClick={() => setFaultH3(true)}>fault H3</button>
      <button id="stage-a-fault-h4" onClick={() => setLoseH4Continuation(true)}>fault H4</button>
      <button id="stage-a-fault-h5" onClick={() => setLoseH5Continuation(true)}>fault H5</button>
    </div>
  );
}

function ForProbe(props: {}) {
  const [f1Rows, setF1Rows] = createSignal([
    { title: "alpha" },
    { title: "beta" },
  ]);
  const [f2Version, setF2Version] = createSignal(1);
  const [f2Release, setF2Release] = createSignal();
  const [wrongF1Mode, setWrongF1Mode] = createSignal(false);
  const [wrongF2Mode, setWrongF2Mode] = createSignal(false);
  const f2Rows = createMemo(async () => {
    const version = f2Version();
    await waitForRelease((resolve) => setF2Release(() => resolve));
    if (version === 1) return [{ title: "first" }];
    if (version === 2) return [{ title: "second" }, { title: "third" }];
    return [{ title: "mutated" }];
  });
  const visible = loadingBoundary(() => f2Rows(), () => []);
  function reorderF1() {
    const rows = f1Rows();
    setF1Rows(rows.length === 2 ? [rows[1], { title: "gamma" }, rows[0]] : [{ title: "mutated" }]);
  }
  function updateF2() {
    setF2Version((version) => version + 1);
  }
  function releaseF2() {
    f2Release()?.();
  }
  return (
    <div id="stage-a-for">
      <div id="stage-a-f1"><For each={f1Rows()}>{row => row.title}</For></div>
      <div id="stage-a-f1-keyed">
        <For each={f1Rows()} keyed={true}>
          {row => <span class="stage-a-f1-keyed-row">{row.title}|</span>}
        </For>
      </div>
      <div id="stage-a-f1-indexed">
        <For each={f1Rows()} keyed={false}>
          {row => <span class="stage-a-f1-indexed-row">{row().title}|</span>}
        </For>
      </div>
      <button id="stage-a-reorder-f1" onClick={reorderF1}>reorder F1</button>
      <div id="stage-a-f2">
        <For each={visible()}>{row => <span class="stage-a-f2-row">{row.title}|</span>}</For>
      </div>
      <div id="stage-a-f2-indexed">
        <For each={visible()} keyed={false}>
          {row => <span class="stage-a-f2-indexed-row">{row().title}|</span>}
        </For>
      </div>
      <button id="stage-a-update-f2" onClick={updateF2}>update F2</button>
      <button id="stage-a-release-f2" onClick={releaseF2}>release F2</button>
      <span id="stage-a-f1-mode">{wrongF1Mode() ? "indexed" : "keyed"}</span>
      <span id="stage-a-f2-mode">{wrongF2Mode() ? "indexed" : "keyed"}</span>
      <button id="stage-a-fault-f1" onClick={() => setWrongF1Mode(true)}>fault F1</button>
      <button id="stage-a-fault-f2" onClick={() => setWrongF2Mode(true)}>fault F2</button>
    </div>
  );
}

function DataProbe(props: {}) {
  const [rows, setRows] = createSignal([{ title: "alpha" }]);
  const [cloneStream, setCloneStream] = createSignal(false);
  const [frozenJson, setFrozenJson] = createSignal(false);
  const stream = createMemo(() => stageAStreamRows());
  const otherStream = createMemo(() => stageAStreamRows());
  const serialized = createMemo(() => stringifyRows(rows()));
  function update() {
    setRows((current) => [{ title: current[0]?.title === "alpha" ? "beta" : "mutated" }]);
  }
  return (
    <div id="stage-a-data">
      <span id="stage-a-g1">{frozenJson() ? '[{"title":"alpha"}]' : JSON.stringify(rows())}</span>
      <span id="stage-a-g2">{frozenJson() ? '[{"title":"alpha"}]' : serialized()}</span>
      <GenericRows rows={stream()} expected={cloneStream() ? otherStream() : stream()} />
      <button id="stage-a-update-g" onClick={update}>update G</button>
      <button id="stage-a-clone-c2" onClick={() => setCloneStream(true)}>clone C2</button>
      <button id="stage-a-fault-g" onClick={() => setFrozenJson(true)}>fault G</button>
    </div>
  );
}

function GenericRows(props: {
  rows: AsyncIterable<{ title: string }>;
  expected: AsyncIterable<{ title: string }>;
}) {
  return <span id="stage-a-c2">{props.rows === props.expected ? "same" : "different"}</span>;
}

function GetterParent(props: {}) {
  const [retainedGetter, setRetainedGetter] = createSignal();
  const [wrongDraft, _setWrongDraft] = createSignal("wrong-cell");
  const [subscribeCount, setSubscribeCount] = createSignal(0);
  const [unsubscribeCount, setUnsubscribeCount] = createSignal(0);
  const [cleanupOwner, setCleanupOwner] = createSignal("missing");
  function subscribe(read: () => string): () => void {
    setRetainedGetter(() => read);
    setSubscribeCount((value) => value + 1);
    return () => {
      setUnsubscribeCount((value) => value + 1);
      setCleanupOwner("subscription-1");
    };
  }
  function same(read: () => string): boolean {
    return read === retainedGetter();
  }
  function useWrongGetter() {
    setRetainedGetter(() => () => wrongDraft());
  }
  return (
    <div id="stage-a-s1">
      <GetterProbe subscribe={subscribe} same={same} />
      <span id="stage-a-s1-immediate">{retainedGetter()}</span>
      <span id="stage-a-s1-retained">{retainedGetter()}</span>
      <span id="stage-a-s1-subscribed">{subscribeCount()}</span>
      <span id="stage-a-c1-unsubscribed">{unsubscribeCount()}</span>
      <span id="stage-a-c1-owner">{cleanupOwner()}</span>
      <button id="stage-a-fault-s1" onClick={useWrongGetter}>fault S1</button>
    </div>
  );
}

function GetterProbe(props: {
  subscribe: (read: () => string) => () => void;
  same: (read: () => string) => boolean;
}) {
  const [draft, setDraft] = createSignal("initial");
  const [version, setVersion] = createSignal(0);
  const [retainedCleanup, setRetainedCleanup] = createSignal();
  const [_cleanupResult, setCleanupResult] = createSignal();
  const [dropCleanup, setDropCleanup] = createSignal(false);
  const [cleanupAttempts, setCleanupAttempts] = createSignal(0);
  function expose() { return draft; }
  if (retainedCleanup() === undefined) setRetainedCleanup(() => props.subscribe(expose()));
  function update() {
    setDraft(version() === 0 ? "later" : "mutated");
    setVersion((value) => value + 1);
  }
  function stop() {
    setCleanupAttempts((value) => value + 1);
    if (!dropCleanup()) setCleanupResult(retainedCleanup());
  }
  return (
    <div>
      <span id="stage-a-s1-same">{props.same(draft) && props.same(expose()) ? "same" : "different"}</span>
      <button id="stage-a-s1-update" onClick={update}>update S1</button>
      <button id="stage-a-c1-unsubscribe" onClick={stop}>unsubscribe C1</button>
      <span id="stage-a-c1-attempts">{cleanupAttempts()}</span>
      <button id="stage-a-fault-c1" onClick={() => setDropCleanup(true)}>fault C1</button>
    </div>
  );
}

function WriteProbe(props: {
  raw1: { text: string };
  raw2: { text: string };
  raw3: { text: string };
}) {
  const [version, setVersion] = createSignal(0);
  const [w1Identity, setW1Identity] = createSignal("different");
  const [w2Identity, setW2Identity] = createSignal("different");
  const [w3Identity, setW3Identity] = createSignal("different");
  const [w1RhsCount, setW1RhsCount] = createSignal(0);
  const [w2RhsCount, setW2RhsCount] = createSignal(0);
  const [w3RhsCount, setW3RhsCount] = createSignal(0);
  const [w1Order, setW1Order] = createSignal("");
  const [w2Order, setW2Order] = createSignal("");
  const [w3Order, setW3Order] = createSignal("");
  const [faultW1, setFaultW1] = createSignal(false);
  const [faultW2, setFaultW2] = createSignal(false);
  const [faultW3, setFaultW3] = createSignal(false);
  function w1Rhs(): string {
    setW1RhsCount((value) => value + 1);
    setW1Order((value) => value + "rhs");
    return "after-w1";
  }
  function w2Rhs(): string {
    setW2RhsCount((value) => value + 1);
    setW2Order((value) => value + "rhs");
    return "after-w2";
  }
  function w3Rhs(): string {
    setW3RhsCount((value) => value + 1);
    setW3Order((value) => value + "rhs");
    return "after-w3";
  }
  function observeW1(value: { text: string }) {
    setW1Identity(value === props.raw1 ? "same" : "different");
    setW1Order((current) => current + ">observe");
  }
  function observeW2(value: { text: string }) {
    setW2Identity(value === props.raw2 ? "same" : "different");
    setW2Order((current) => current + ">observe");
  }
  function observeW3(value: { text: string }) {
    setW3Identity(value === props.raw3 ? "same" : "different");
    setW3Order((current) => current + ">observe");
  }
  function writeW1() {
    if (faultW1()) {
      observeW1(props.raw1);
      setVersion((value) => value + 1);
      return;
    }
    props.raw1.text = w1Rhs();
    observeW1(props.raw1);
    setVersion((value) => value + 1);
  }
  function writeW2() {
    if (faultW2()) observeW2(props.raw2);
    props.raw2["text"] = w2Rhs();
    if (!faultW2()) observeW2(props.raw2);
    setVersion((value) => value + 1);
  }
  function writeW3() {
    const alias = props.raw3;
    if (faultW3()) {
      const clone = { text: w3Rhs() };
      observeW3(clone);
    } else {
      alias.text = w3Rhs();
      observeW3(alias);
    }
    setVersion((value) => value + 1);
  }
  return (
    <div id="stage-a-writes">
      <span id="stage-a-w1">{version() >= 0 ? props.raw1.text + "|" + w1Identity() + "|" + w1RhsCount() + "|" + w1Order() : "missing"}</span>
      <span id="stage-a-w2">{version() >= 0 ? props.raw2.text + "|" + w2Identity() + "|" + w2RhsCount() + "|" + w2Order() : "missing"}</span>
      <span id="stage-a-w3">{version() >= 0 ? props.raw3.text + "|" + w3Identity() + "|" + w3RhsCount() + "|" + w3Order() : "missing"}</span>
      <button id="stage-a-write-w1" onClick={writeW1}>write W1</button>
      <button id="stage-a-write-w2" onClick={writeW2}>write W2</button>
      <button id="stage-a-write-w3" onClick={writeW3}>write W3</button>
      <button id="stage-a-fault-w1" onClick={() => setFaultW1(true)}>fault W1</button>
      <button id="stage-a-fault-w2" onClick={() => setFaultW2(true)}>fault W2</button>
      <button id="stage-a-fault-w3" onClick={() => setFaultW3(true)}>fault W3</button>
    </div>
  );
}

function ShownFlag(props: {}) {
  const [shown, setShown] = createSignal(true);
  function flipShown() {
    setShown((v) => !v);
  }
  return (
    <span>
      <span id="shown-flag">{shown() ? "y" : "n"}</span>
      <Button id="flip-shown" onClick={flipShown}>
        flip
      </Button>
    </span>
  );
}

function RowDone(props: {}) {
  const [done, setDone] = createSignal(false);
  function toggleDone() {
    setDone((v) => !v);
  }
  return (
    <span>
      <span class="done">{done() ? "x" : ""}</span>
      <Button class="toggle-done" onClick={toggleDone}>
        done
      </Button>
    </span>
  );
}

function FragmentResult(props: {}) {
  return (
    <>
      <span id="result-fragment-one">fragment-one</span>
      <>
        <span id="result-fragment-two">fragment-two</span>
      </>
    </>
  );
}

function EmptyFragmentResult(props: {}) {
  return <></>;
}

function StringResult(props: {}) {
  return "scalar";
}

function NumberResult(props: {}) {
  return 7;
}

function BooleanResult(props: {}) {
  return false;
}

function NullResult(props: {}) {
  return null;
}

function ExplicitUndefinedResult(props: {}) {
  return undefined;
}

function PlainObjectResult(props: {}) {
  return { componentResult: "object" };
}

function PromiseResult(props: {}) {
  return Promise.resolve(null);
}

function BranchResult(props: { mode: string }) {
  if (props.mode === "early") return <span id="result-early">early</span>;
  if (props.mode === "middle") return <span id="result-middle">middle</span>;
  return <span id="result-late">late</span>;
}

function PostReturnResult(props: {}) {
  function effect(): never {
    throw new Error("post-return effect became reachable");
  }
  let postReturnOrder = "";
  postReturnOrder = "before";
  return (
    <>
      <span id="result-post-return">post-return</span>
      <span id="result-post-return-order">{postReturnOrder}</span>
    </>
  );
  effect();
}

function ResultProbe(props: {}) {
  return (
    <div id="component-results">
      <FragmentResult />
      <span id="result-empty-fragment"><EmptyFragmentResult /></span>
      <span id="result-string"><StringResult /></span>
      <span id="result-number"><NumberResult /></span>
      <span id="result-boolean"><BooleanResult /></span>
      <span id="result-null"><NullResult /></span>
      <span id="result-undefined"><ExplicitUndefinedResult /></span>
      <span id="result-object"><PlainObjectResult /></span>
      <span id="result-promise"><PromiseResult /></span>
      <BranchResult mode="early" />
      <BranchResult mode="middle" />
      <BranchResult mode="late" />
      <PostReturnResult />
    </div>
  );
}
