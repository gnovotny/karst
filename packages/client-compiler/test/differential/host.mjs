// In-page host: error log, snapshots, leftover subscriptions, memo-revive.
// Served as ESM. Imports the walker (exact in the quiescent regime).
// Owner seed is harness-side: the fixture cannot write getOwner() to
// globalThis (KST_AMBIENT_AUTHORITY_FORBIDDEN). We capture the current owner on the first DOM
// mutation inside render, when lib.getOwner() still sees the live context.
import { F, walk } from "/walker.mjs";
import {
  exclusiveLeave,
  leftoverReport,
  liveLinkCount,
  liveNodeIds,
  ownerRoot,
  snapshotGraph,
  snapshotSubtree,
  structuralPaths,
} from "/leftover.mjs";

const WALKER = { walk, F };
const OWNER_OF = new WeakMap();

function errors() {
  return [...(globalThis.__KARST_ERRORS ?? [])];
}

function snapshotHtml() {
  const root = document.getElementById("root") ?? document.body;
  if (globalThis.__KARST_TRANSIENT_FOCUS?.id !== "title") return root.innerHTML;
  const copy = root.cloneNode(true);
  copy.querySelector("#title")?.removeAttribute("tabindex");
  return copy.innerHTML;
}

function seedOwnerFromCurrent() {
  if (globalThis.__KARST_OWNER != null) return;
  const getOwner = globalThis.__KARST_SOLID?.getOwner;
  if (typeof getOwner !== "function") return;
  const owner = getOwner();
  if (owner != null && typeof owner === "object") {
    globalThis.__KARST_OWNER = owner;
  }
}

// The <li> itself is a template clone. It is inserted into #items by the
// For list insert effect, after the per-row owner context has closed, so
// OWNER_OF.get(#items > li) at insert time is either the list insert
// effect or a miss. Child inserts (title, RowDone) run inside
// mapArray's per-row createOwner() — those can resolve the row owner.
function listRowAncestor(node) {
  let n = node && node.parentElement;
  while (n && n.nodeType === 1) {
    if (n.tagName === "LI") {
      const p = n.parentElement;
      if (p && (p.id === "items" || p.id === "index-rows")) return n;
      return null;
    }
    n = n.parentElement;
  }
  return null;
}

function tagInserted(node) {
  if (node == null) return;
  if (node.nodeType === 11) {
    for (const child of node.childNodes) tagInserted(child);
    return;
  }
  const getOwner = globalThis.__KARST_SOLID?.getOwner;
  if (typeof getOwner !== "function" || node.nodeType !== 1) return;
  const owner = getOwner();
  if (owner == null || typeof owner !== "object") return;
  OWNER_OF.set(node, owner);
  if (node.id === "shown-branch") globalThis.__KARST_SHOW_OWNER = owner;
  const li = listRowAncestor(node);
  if (li && !OWNER_OF.has(li)) {
    OWNER_OF.set(li, owner);
    if (li.parentElement && li.parentElement.id === "items") {
      globalThis.__KARST_FOR_ROW_OWNER = owner;
    }
  }
}

function ownersTaggedUnder(el) {
  const owners = new Set();
  if (el == null) return owners;
  const direct = OWNER_OF.get(el);
  if (direct) owners.add(direct);
  for (const child of el.querySelectorAll("*")) {
    const o = OWNER_OF.get(child);
    if (o) owners.add(o);
  }
  return owners;
}

function pickSubset(candidate, before) {
  if (!(candidate instanceof Set) || candidate.size === 0) return null;
  if (before && before.size > 0 && candidate.size >= before.size) return null;
  return candidate;
}

function isGraphRoot(owner) {
  if (owner == null) return false;
  if (owner === globalThis.__KARST_MEASUREMENT_OWNER) return true;
  if (owner === globalThis.__KARST_OWNER) return true;
  return ownerRoot(owner) === owner;
}

// Drop owners whose subtree contains another tagged owner. The Show insert
// effect is reused for the fallback and stays; its descendants (ShownFlag,
// For rows) are the set that must leave.
function dropAncestorOwners(owners) {
  if (owners.size <= 1) return owners;
  const subtrees = new Map();
  for (const o of owners) subtrees.set(o, snapshotSubtree(o, WALKER) ?? new Set());
  for (const a of [...owners]) {
    const sa = subtrees.get(a);
    for (const b of owners) {
      if (a !== b && sa.has(b)) {
        owners.delete(a);
        break;
      }
    }
  }
  return owners;
}

function survivingRoots(root = globalThis.__KARST_OWNER) {
  if (root == null || typeof root !== "object") return [];
  return [root === globalThis.__KARST_MEASUREMENT_OWNER ? root : ownerRoot(root)];
}

function authoredRootBelowRouter(owner) {
  if (owner == null || typeof owner !== "object") return undefined;
  const root = ownerRoot(owner);
  let current = owner;
  const seen = new Set();
  while (current?._parent != null && current._parent !== root && !seen.has(current)) {
    seen.add(current);
    current = current._parent;
  }
  return current?._parent === root ? current : undefined;
}

function fallbackNodeWithin(node) {
  if (node?.id === "hidden") return node;
  if (typeof node?.querySelector === "function") return node.querySelector("#hidden");
  return null;
}

/** The owner that created the inserted fallback, recorded while a Show-off step is pending. */
function captureFallbackOwner(fallbackNode) {
  if (globalThis.__KARST_LEFTOVER_SNAP?.kind !== "show") return;
  globalThis.__KARST_FALLBACK_OWNER = OWNER_OF.get(fallbackNode);
}

function mustLeaveOf(kind, branch, before, root) {
  const showEl = document.getElementById("shown-branch");
  const itemsEl = document.querySelector("#items > li");
  const indexEl = document.querySelector("#index-rows > li");
  const roots = survivingRoots(root);

  if (kind === "show") {
    // #shown-branch is tagged with the render root on this fixture: the
    // div is inserted while getOwner() is still the seed. That owner stays
    // after Show-off. Descendant owners (ShownFlag, For rows) leave.
    // dropAncestorOwners still runs: the Show insert effect is reused for
    // the fallback and must not be a leaving seed. Its exclusive owner-
    // children leave DISPOSED (`disposed` is the backstop). exclusiveLeave
    // then adds the live deps/subs those owner-subtrees never named.
    const tagged = ownersTaggedUnder(showEl);
    for (const o of [...tagged]) {
      if (isGraphRoot(o)) tagged.delete(o);
    }
    if (branch && !isGraphRoot(branch)) tagged.add(branch);
    const beforeDrop = new Set(tagged);
    dropAncestorOwners(tagged);
    const reused = [...beforeDrop].filter((o) => !tagged.has(o));
    const union = exclusiveLeave(
      before,
      { leavingOwners: [...tagged], survivingRoots: roots, reusedOwners: reused },
      WALKER,
    );
    return pickSubset(union, before) ?? union;
  }

  // removeOne drops the first keyed row and the first unkeyed #index-rows
  // row (same items signal). Both owner-subtrees belong in mustLeave.
  const leaving = new Set();
  const itemsOwner = ownerFromDom(itemsEl) ?? (branch && !isGraphRoot(branch) ? branch : undefined);
  if (itemsOwner && !isGraphRoot(itemsOwner)) leaving.add(itemsOwner);
  const indexOwner = ownerFromDom(indexEl);
  if (indexOwner && !isGraphRoot(indexOwner)) leaving.add(indexOwner);
  const union = exclusiveLeave(
    before,
    { leavingOwners: [...leaving], survivingRoots: roots, reusedOwners: [] },
    WALKER,
  );
  return pickSubset(union, before) ?? union;
}

function ownerFromDom(el) {
  if (el == null) return undefined;
  const direct = OWNER_OF.get(el);
  if (direct) return direct;
  for (const child of el.querySelectorAll("*")) {
    const o = OWNER_OF.get(child);
    if (o) return o;
  }
  return undefined;
}

function branchOwner(kind) {
  if (kind === "show") {
    const el = document.getElementById("shown-branch");
    return ownerFromDom(el) ?? globalThis.__KARST_SHOW_OWNER;
  }
  const first = document.querySelector("#items > li");
  return ownerFromDom(first) ?? globalThis.__KARST_FOR_ROW_OWNER;
}

function installOwnerSeed() {
  if (globalThis.__KARST_OWNER_HOOKED === true) return;
  globalThis.__KARST_OWNER_HOOKED = true;
  const cloneNode = Node.prototype.cloneNode;
  Node.prototype.cloneNode = function (...args) {
    const clone = cloneNode.apply(this, args);
    const fallbackNode = fallbackNodeWithin(clone);
    const getOwner = globalThis.__KARST_SOLID?.getOwner;
    const owner = fallbackNode != null && typeof getOwner === "function" ? getOwner() : null;
    if (fallbackNode != null && owner != null && typeof owner === "object") {
      OWNER_OF.set(fallbackNode, owner);
    }
    return clone;
  };
  for (const name of ["insertBefore", "appendChild", "replaceChild"]) {
    const orig = Node.prototype[name];
    Node.prototype[name] = function (...args) {
      seedOwnerFromCurrent();
      tagInserted(args[0]);
      const inserted = args[0];
      const fallbackNode = fallbackNodeWithin(inserted);
      const result = orig.apply(this, args);
      if (fallbackNode != null) captureFallbackOwner(fallbackNode);
      return result;
    };
  }
}

export function installHost() {
  globalThis.__KARST_ERRORS = globalThis.__KARST_ERRORS ?? [];
  globalThis.__KARST_DIAGNOSTICS = globalThis.__KARST_DIAGNOSTICS ?? [];
  globalThis.__KARST_FX = globalThis.__KARST_FX ?? [];
  globalThis.__KARST_CAPTURE_OWNER = (owner) => {
    globalThis.__KARST_OWNER = owner;
  };
  installOwnerSeed();
  window.addEventListener("error", (e) => {
    globalThis.__KARST_ERRORS.push(`window.error: ${e.message}`);
  });
  window.addEventListener("unhandledrejection", (e) => {
    const r = e.reason;
    globalThis.__KARST_ERRORS.push(`unhandledRejection: ${r && r.message ? r.message : String(r)}`);
  });

  globalThis.__KARST_ENABLE_EFFECT_TRACE = () => {
    if (globalThis.__KARST_EFFECT_TRACE_READY === true) return;
    const api = globalThis.__KARST_SOLID;
    if (api == null || typeof api.createEffect !== "function") {
      throw new Error("effect trace requires createEffect");
    }
    globalThis.__KARST_EFFECT_TRACE_READY = true;
    api.createRoot(() => {
      const [step, setStep] = api.createSignal("");
      api.createEffect(
        () => step(),
        (value) => {
          if (value !== "") globalThis.__KARST_FX.push(`effect:first:${value}`);
        },
      );
      api.createEffect(
        () => step(),
        (value) => {
          if (value !== "") globalThis.__KARST_FX.push(`effect:second:${value}`);
        },
      );
      globalThis.__KARST_STEP_EFFECT = setStep;
    });
    api.flush();
  };

  globalThis.__KARST_SET_TRANSIENT = ({ focus, scroll, scrollTop }) => {
    const focusEl = document.querySelector(focus);
    const scrollEl = document.querySelector(scroll);
    if (!(focusEl instanceof HTMLElement) || !(scrollEl instanceof HTMLElement)) {
      throw new Error(`transient target missing: ${focus} / ${scroll}`);
    }
    const scrollContent = scrollEl.firstElementChild;
    if (!(scrollContent instanceof HTMLElement)) {
      throw new Error(`transient scroll target has no content: ${scroll}`);
    }
    // Keep geometry outside #root.innerHTML so the client-only transient probe
    // does not create a false patch-path DOM divergence.
    let sheet = document.getElementById("karst-transient-scroll");
    if (!(sheet instanceof HTMLStyleElement)) {
      sheet = document.createElement("style");
      sheet.id = "karst-transient-scroll";
      document.head.appendChild(sheet);
    }
    sheet.textContent =
      `${scroll}{height:40px;overflow-y:scroll}` +
      `${scroll}::after{content:"";display:block;height:${scrollTop + 80}px}`;
    scrollEl.scrollTop = scrollTop;
    focusEl.tabIndex = -1;
    focusEl.focus();
    globalThis.__KARST_TRANSIENT_FOCUS = focusEl;
    globalThis.__KARST_TRANSIENT_SCROLL = scrollEl;
    globalThis.__KARST_UNMATCHED_BUTTON = document.getElementById("catalog-button");
    return {
      focused: document.activeElement === focusEl,
      scrollTop: scrollEl.scrollTop,
    };
  };

  globalThis.__KARST_TRANSIENT_LOST = ({ focus, scroll, scrollTop }) => {
    const focusEl = document.querySelector(focus);
    const scrollEl = document.querySelector(scroll);
    return {
      sameFocusNode: focusEl === globalThis.__KARST_TRANSIENT_FOCUS,
      sameScrollNode: scrollEl === globalThis.__KARST_TRANSIENT_SCROLL,
      unmatchedRemounted:
        document.getElementById("catalog-button") !== globalThis.__KARST_UNMATCHED_BUTTON,
      focusLost: document.activeElement !== focusEl,
      scrollLost: !(scrollEl instanceof HTMLElement) || scrollEl.scrollTop !== scrollTop,
      activeId: document.activeElement?.id ?? "",
      scrollTop: scrollEl instanceof HTMLElement ? scrollEl.scrollTop : null,
    };
  };

  globalThis.__KARST_REVEAL_CASES = () => {
    const api = globalThis.__KARST_SOLID;
    const bare = [];
    const streamed = [];
    let disposeRoot;
    let readA;
    let readB;
    let nodeA;
    let nodeB;
    api.createRoot((dispose) => {
      disposeRoot = dispose;
      nodeA = api.createSlotNode(() => "old-a");
      nodeB = api.createSlotNode(() => "old-b");
      readA = api.slotAccessor(nodeA);
      readB = api.slotAccessor(nodeB);
      api.createEffect(
        () => [readA(), readB()],
        (values) => {
          bare.push(values.join("|"));
        },
      );
      api.createEffect(
        () => [api.latest(readA), api.latest(readB)],
        (values) => {
          streamed.push(values.join("|"));
        },
      );
    });
    api.flush();
    const neverA = new Promise(() => undefined);
    const neverB = new Promise(() => undefined);
    api.flush(() => {
      api.swapSlotBody(nodeA, () => neverA);
      api.swapSlotBody(nodeB, () => neverB);
    });
    const pending = { bare: bare.at(-1), latest: streamed.at(-1) };
    api.swapSlotBody(nodeA, () => "new-a");
    api.flush();
    const first = { bare: bare.at(-1), latest: streamed.at(-1) };
    api.swapSlotBody(nodeB, () => "new-b");
    api.flush();
    const complete = { bare: bare.at(-1), latest: streamed.at(-1) };
    disposeRoot();
    return {
      pending,
      first,
      complete,
      bareHolds:
        pending.bare === "old-a|old-b" &&
        first.bare === "old-a|old-b" &&
        complete.bare === "new-a|new-b",
      latestStreams:
        pending.latest === "old-a|old-b" &&
        first.latest === "new-a|old-b" &&
        complete.latest === "new-a|new-b",
    };
  };

  globalThis.__KARST_AUTHORED_BOUNDARY = (variant) => {
    const api = globalThis.__KARST_SOLID;
    const host = document.createElement("div");
    document.body.appendChild(host);
    const authored = new Error("authored boundary fixture");
    const diagnosticsBefore = (globalThis.__KARST_DIAGNOSTICS ?? []).length;
    let caught;
    let store;
    let component;
    // Keep the authored boundary inside the component so client containment
    // cannot intercept the throw intended for this parity probe.
    const body = () =>
      api.createComponent(api.Errored, {
        fallback(error) {
          caught = error();
          const span = document.createElement("span");
          span.id = "authored-fallback";
          span.textContent = "authored fallback";
          return span;
        },
        get children() {
          throw authored;
        },
      });
    if (variant === "client") {
      store = api.installClientExecution();
      store._$define("app/main.tsx#BoundaryFixture", body);
      component = store._$ref("app/main.tsx#BoundaryFixture");
    } else {
      component = body;
    }
    const dispose = api.render(() => api.createComponent(component, {}), host);
    api.flush();
    const result = {
      html: host.innerHTML,
      caught: caught instanceof Error ? { name: caught.name, message: caught.message } : null,
      errors: errors(),
      diagnostics: (globalThis.__KARST_DIAGNOSTICS ?? []).slice(diagnosticsBefore),
    };
    dispose();
    store?.dispose();
    host.remove();
    return result;
  };

  globalThis.__KARST_UNCLAIMED_STOCK = () => {
    const api = globalThis.__KARST_SOLID;
    let setValue;
    let setSibling;
    let shown = "good";
    let shownSibling = "sibling-0";
    let disposeRoot;
    api.createRoot((dispose) => {
      disposeRoot = dispose;
      const value = api.createSignal("good");
      const sibling = api.createSignal("sibling-0");
      setValue = value[1];
      setSibling = sibling[1];
      api.createEffect(value[0], (next) => {
        if (next === "bad") throw new Error("unclaimed authored error");
        shown = next;
      });
      api.createEffect(sibling[0], (next) => {
        shownSibling = next;
      });
    });
    api.flush();
    let thrown = "";
    setValue("bad");
    setSibling("sibling-1");
    try {
      api.flush();
    } catch (error) {
      thrown = error instanceof Error ? error.message : String(error);
    }
    setSibling("sibling-after-halt");
    try {
      api.flush();
    } catch {
      /* the first unclaimed throw is the result */
    }
    const result = {
      halted: shownSibling === "sibling-0",
      lastGood: shown === "good",
      thrown,
      diagnostics: [...globalThis.__KARST_DIAGNOSTICS],
    };
    disposeRoot();
    api.resetErrorHalt();
    api.flush();
    return result;
  };

  globalThis.__KARST_INSTALL_UNCLAIMED_CLIENT = () => {
    const api = globalThis.__KARST_SOLID;
    const store = api.currentClient();
    const slot = "app/main.tsx#UnclaimedFixture";
    const host = document.createElement("div");
    host.id = "unclaimed-fixture";
    document.body.appendChild(host);
    let setValue;
    let setSibling;
    let installEffects;
    store._$define(slot, () => {
      const owner = api.getOwner();
      const value = api.createSignal("good");
      const sibling = api.createSignal("sibling-0");
      setValue = value[1];
      setSibling = sibling[1];
      const root = document.createElement("div");
      const shown = document.createElement("span");
      const shownSibling = document.createElement("span");
      shown.dataset.value = "";
      shownSibling.dataset.sibling = "";
      root.append(shown, shownSibling);
      // Detached owner-bound work starts after render, outside the component
      // boundary. Its slot ancestry still lets the global error hook recover it.
      installEffects = () =>
        api.runWithOwner(owner, () => {
          api.createEffect(value[0], (next) => {
            if (next === "bad") {
              throw new Error("unclaimed authored error");
            }
            shown.textContent = next;
          });
          api.createEffect(sibling[0], (next) => {
            shownSibling.textContent = next;
          });
        });
      return root;
    });
    const dispose = api.render(() => api.createComponent(store._$ref(slot), {}), host);
    api.flush();
    installEffects();
    api.flush();
    globalThis.__KARST_TRIGGER_UNCLAIMED_CLIENT = () => {
      setValue("bad");
      setSibling("sibling-1");
    };
    globalThis.__KARST_WRITE_UNCLAIMED_SIBLING = () => setSibling("sibling-after-recover");
    globalThis.__KARST_UNCLAIMED_CLIENT_RESULT = () => ({
      value: host.querySelector("[data-value]")?.textContent ?? "",
      sibling: host.querySelector("[data-sibling]")?.textContent ?? "",
    });
    globalThis.__KARST_DISPOSE_UNCLAIMED_CLIENT = () => {
      dispose();
      host.remove();
    };
  };

  globalThis.__KARST_BEFORE_LEFTOVER = (kind) => {
    const taskList = document.getElementById("task-list");
    const authoredOwner = ownerFromDom(taskList);
    const boundaryRoot =
      globalThis.__KARST_REVISION == null ? undefined : authoredRootBelowRouter(authoredOwner);
    const root = boundaryRoot ?? globalThis.__KARST_OWNER;
    const boundary = boundaryRoot != null;
    globalThis.__KARST_MEASUREMENT_OWNER = boundaryRoot;
    const branch = branchOwner(kind);
    const graphOptions = boundary ? { boundary: true, followSubs: true } : undefined;
    const before = root == null ? null : snapshotGraph(root, WALKER, graphOptions);
    const mustLeave = mustLeaveOf(kind, branch, before, root);
    const collisionNodes = boundary
      ? snapshotGraph(authoredOwner, WALKER, { boundary: true, followSubs: true })
      : undefined;
    const pathOptions = boundary
      ? {
          anchor: root,
          boundary: authoredOwner,
          boundaryPath: "root/computed@2",
          collisionNodes,
        }
      : undefined;
    globalThis.__KARST_FALLBACK_OWNER = null;
    globalThis.__KARST_LEFTOVER_SNAP = {
      kind,
      // Structural keys are taken now. After the click, dispose has rewritten
      // `_deps` / `_firstChild` and a post-teardown walk cannot name leavers.
      before:
        before == null ? null : { nodes: before, paths: structuralPaths(before, pathOptions) },
      root,
      graphOptions,
      pathOptions,
      mustLeave,
      hasOwner: root != null,
      hasBranch: branch != null,
    };
  };

  globalThis.__KARST_CAPTURE = (label) => {
    const pending = globalThis.__KARST_LEFTOVER_SNAP;
    const root = pending?.root ?? globalThis.__KARST_OWNER;
    globalThis.__KARST_LEFTOVER_SNAP = null;

    let leftover = null;
    let leftoverAbsence = null;
    let leftoverHeuristics = null;
    let leftoverBeforeSize = null;
    let leftoverAfterSize = null;
    if (root == null) {
      leftoverAbsence = "no-owner-seed";
    } else if (pending) {
      if (pending.before == null) {
        leftoverAbsence = "no-owner-seed";
      } else {
        // What the owner that created the inserted fallback holds is the one new work a
        // Show-off step admits. Both arms are measured the same way.
        const fallbackOwner = globalThis.__KARST_FALLBACK_OWNER;
        const legitimateNew =
          pending.kind === "show" && fallbackOwner != null
            ? snapshotSubtree(fallbackOwner, WALKER)
            : new Set();
        const pin = globalThis.__KARST_LEAVE_PIN;
        const expectedLeave =
          pin && pending.kind != null && Object.prototype.hasOwnProperty.call(pin, pending.kind)
            ? pin[pending.kind]
            : undefined;
        const reportOpts = {
          before: pending.before,
          mustLeave: pending.mustLeave ?? new Set(),
          legitimateNew,
          minDrop: pending.kind === "show" ? 20 : pending.kind === "for" ? 5 : 0,
          ...pending.graphOptions,
        };
        if (expectedLeave !== undefined) reportOpts.expectedLeave = expectedLeave;
        const report = leftoverReport(root, WALKER, reportOpts);
        leftover = report.leftover;
        leftoverAbsence = report.reason;
        leftoverHeuristics = report.heuristics;
        leftoverBeforeSize = report.beforeSize;
        leftoverAfterSize = report.afterSize;
      }
    } else {
      const report = leftoverReport(root, WALKER);
      leftover = report.leftover;
      leftoverAbsence = report.reason;
      leftoverHeuristics = report.heuristics;
    }

    return {
      label,
      html: snapshotHtml(),
      trace: [...(globalThis.__KARST_FX ?? [])],
      errors: errors(),
      diagnostics: [...(globalThis.__KARST_DIAGNOSTICS ?? [])],
      leftover,
      leftoverAbsence,
      leftoverHeuristics,
      leftoverBeforeSize,
      leftoverAfterSize,
      nodeIds: liveNodeIds(root, WALKER, pending?.graphOptions),
      links: liveLinkCount(root, WALKER, pending?.graphOptions),
    };
  };

  globalThis.__KARST_EDGE_TESTS = () => {
    const api = globalThis.__KARST_SOLID;
    if (api == null) {
      return { memoRevive: false, plantedFault: false, reason: "no-solid-api" };
    }
    const { createRoot, createSignal, createMemo, flush } = api;
    let memoRevive = false;
    let plantedFault = false;
    createRoot((dispose) => {
      const [src, setSrc] = createSignal(0);
      const [armed, setArmed] = createSignal(true);
      const memo = createMemo(() => {
        if (armed()) throw new Error("before-read");
        return src();
      });
      let firstThrew = false;
      try {
        memo();
      } catch {
        firstThrew = true;
      }
      setArmed(false);
      setSrc(1);
      if (typeof flush === "function") flush();
      let revived = null;
      try {
        revived = memo();
      } catch {
        revived = "threw";
      }
      memoRevive = firstThrew && revived === 1;

      const [src2, setSrc2] = createSignal(0);
      const planted = createMemo(() => {
        if (src2() === 0) throw new Error("planted");
        return src2();
      });
      try {
        planted();
      } catch {
        /* first compute throws */
      }
      setSrc2(2);
      if (typeof flush === "function") flush();
      try {
        plantedFault = planted() === 2;
      } catch {
        plantedFault = false;
      }
      dispose();
    });
    return { memoRevive, plantedFault };
  };
}
