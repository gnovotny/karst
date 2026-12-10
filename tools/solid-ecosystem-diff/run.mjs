// Run one arm of the probe in jsdom and emit a trace as JSON on stdout.
//   node run.mjs stock|fork|flagged
// The trace is the observable: DOM after each step, effect order, focus, errors.
// Everything printed to stdout is the trace; diagnostics go to stderr.
import path from "node:path";
import { pathToFileURL } from "node:url";
import { JSDOM } from "jsdom";

const HERE = import.meta.dirname;
const ARMS = new Set(["stock", "fork", "flagged"]);

function installHostStubs(window) {
  // Host APIs jsdom does not implement. These are real classes on a real Document,
  // not a proxy.
  if (!window.ResizeObserver) {
    window.ResizeObserver = class ResizeObserver {
      constructor(cb) {
        this.cb = cb;
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
  if (!window.IntersectionObserver) {
    window.IntersectionObserver = class IntersectionObserver {
      constructor(cb) {
        this.cb = cb;
      }
      observe() {}
      unobserve() {}
      disconnect() {}
      takeRecords() {
        return [];
      }
    };
  }
  if (!window.matchMedia) {
    window.matchMedia = (q) => ({
      matches: false,
      media: q,
      onchange: null,
      addListener() {},
      removeListener() {},
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent() {
        return false;
      },
    });
  }
  if (!window.Element.prototype.animate) {
    window.Element.prototype.animate = function () {
      return {
        finished: Promise.resolve(),
        cancel() {},
        finish() {},
        addEventListener() {},
        removeEventListener() {},
      };
    };
  }
  if (!window.Element.prototype.scrollIntoView) {
    window.Element.prototype.scrollIntoView = function () {};
  }
  // Router scroll restoration calls this; jsdom's implementation throws
  // "Not implemented" and would pollute both arms' error logs.
  window.scrollTo = () => {};
}

const GLOBALS = [
  "window",
  "document",
  "navigator",
  "location",
  "history",
  "HTMLElement",
  "HTMLInputElement",
  "HTMLButtonElement",
  "SVGElement",
  "Element",
  "Node",
  "NodeFilter",
  "DocumentFragment",
  "Text",
  "Comment",
  "Event",
  "CustomEvent",
  "MouseEvent",
  "PointerEvent",
  "KeyboardEvent",
  "FocusEvent",
  "InputEvent",
  "getComputedStyle",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "ResizeObserver",
  "IntersectionObserver",
  "matchMedia",
  "DOMRect",
  "CSS",
  "Range",
  "AbortController",
  "MutationObserver",
];

export async function runArm(variant) {
  if (!ARMS.has(variant)) throw new Error("usage: run.mjs stock|fork|flagged");

  const dom = new JSDOM(`<!doctype html><html><body><div id="root"></div></body></html>`, {
    url: "http://localhost/",
    pretendToBeVisual: true,
  });
  const { window } = dom;
  installHostStubs(window);

  // defineProperty, not assignment: node 24 exposes `navigator` as a getter-only global.
  for (const k of GLOBALS) {
    if (window[k] === undefined) continue;
    Object.defineProperty(globalThis, k, { value: window[k], writable: true, configurable: true });
  }
  Object.defineProperty(globalThis, "self", { value: window, writable: true, configurable: true });

  const errors = [];
  // Solid flushes on a microtask, so a throw inside a flush escapes any try/catch
  // around the step that triggered it and would otherwise kill the process with
  // no trace written. Record and keep going — a crash is a result, not an abort.
  process.on("uncaughtException", (e) =>
    errors.push(
      `uncaughtException: ${e && e.message} @ ${String(e && e.stack).split("\n")[1] || ""}`,
    ),
  );
  window.addEventListener("error", (e) => errors.push(`window.error: ${e.message}`));
  process.on("unhandledRejection", (r) =>
    errors.push(`unhandledRejection: ${r && r.message ? r.message : String(r)}`),
  );
  const realConsoleError = console.error;
  const isHostNoise = (a) => {
    const msg = a.map(String).join(" ");
    // Node 24 emits this on stderr via console.error whenever both NO_COLOR
    // and FORCE_COLOR are set. It is not a probe or app error.
    return /The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env/.test(msg);
  };
  console.error = (...a) => {
    if (!isHostNoise(a)) errors.push(`console.error: ${a.map(String).join(" ")}`);
    realConsoleError.apply(console, a);
  };

  const bundle = pathToFileURL(path.join(HERE, "dist", `bundle-${variant}.js`)).href;
  const mod = await import(bundle);

  // Solid 2.0 has no synchronous read-after-write: writes stage into _pendingValue
  // and commit on a microtask flush. Two macrotask turns is a settled graph.
  const settle = async () => {
    for (let i = 0; i < 4; i++) await new Promise((r) => setTimeout(r, 0));
  };

  // Poll a condition until it holds. A counted settle() is a wall-clock race:
  // under load, jsdom focus-return does not land in a fixed number of macrotasks,
  // the popover press is swallowed, and the trace goes one step behind (HTML
  // divergence). Timeout is a loud failure that names the condition — never a
  // silent continue that leaves the driver one step behind.
  const WAIT_MS = 5000;
  const waitUntil = async (label, predicate, timeoutMs = WAIT_MS) => {
    const start = Date.now();
    for (;;) {
      if (predicate()) return;
      if (Date.now() - start >= timeoutMs) {
        const active = window.document.activeElement;
        const focus = active ? `${active.tagName}#${active.id || ""}` : "null";
        throw new Error(
          `waitUntil(${label}) timed out after ${timeoutMs}ms (activeElement=${focus})`,
        );
      }
      await new Promise((r) => setTimeout(r, 0));
    }
  };
  const has = (id) => !!window.document.getElementById(id);
  const activeId = () => window.document.activeElement?.id || "";

  const steps = [];
  const snap = (label) => {
    const active = window.document.activeElement;
    steps.push({
      label,
      // body, not #root: kobalte portals mount outside the app root.
      html: window.document.body.innerHTML,
      activeElement: active ? `${active.tagName}#${active.id || ""}` : null,
      trace: mod.TRACE.slice(),
      errors: errors.slice(),
    });
  };

  const click = (id) => {
    const el = window.document.getElementById(id);
    if (!el) throw new Error(`no element #${id}`);
    el.dispatchEvent(
      new window.MouseEvent("click", { bubbles: true, cancelable: true, view: window }),
    );
  };
  // Native .click() rather than a synthetic MouseEvent chain: kobalte's press
  // primitives ignore the dispatched sequence, so a popover driven that way stays
  // closed and the step silently tests nothing.
  const press = (id) => {
    const el = window.document.getElementById(id);
    if (!el) throw new Error(`no element #${id}`);
    el.click();
  };
  const key = (id, k) => {
    const el = id
      ? window.document.getElementById(id)
      : window.document.activeElement || window.document.body;
    el.dispatchEvent(
      new window.KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }),
    );
    el.dispatchEvent(
      new window.KeyboardEvent("keyup", { key: k, bubbles: true, cancelable: true }),
    );
  };

  let fatal = null;
  let mounted = null;
  try {
    mounted = mod.mount(window.document.getElementById("root"));
    await settle();
    snap("01-mounted");

    click("link-item"); // router intercepts a plain <a href>
    await settle();
    snap("02-nav-link-to-item");

    click("to-search"); // useNavigate with a query string
    await settle();
    snap("03-nav-programmatic-to-search");

    click("bump"); // setSearchParams
    await settle();
    snap("04-search-params-updated");

    mounted.history.back();
    await settle();
    snap("05-history-back");

    press("pop-trigger"); // kobalte popover before the dialog: floating-ui + portal
    await waitUntil("#pop-content present after early open", () => has("pop-content"));
    snap("05b-popover-open-early");

    press("pop-close");
    await waitUntil("#pop-content gone after early close", () => !has("pop-content"));
    snap("05c-popover-closed-early");

    click("dlg-trigger"); // kobalte dialog: portal, focus trap, aria wiring
    await waitUntil("#dlg-content present after dialog open", () => has("dlg-content"));
    await waitUntil("dialog initial focus lands on #dlg-close", () => activeId() === "dlg-close");
    snap("06-dialog-open");

    // Kobalte's dismissable layer registers on the content ref (2.1.0), so Escape
    // closes the dialog on both arms.
    key(null, "Escape");
    await settle();
    snap("06b-dialog-escape");

    if (has("dlg-content")) press("dlg-close");
    await waitUntil("#dlg-content gone after dialog close", () => !has("dlg-content"));
    // Consume the async focus-return here, before later steps sample
    // activeElement. If it lands during checkbox settle, step 08 flips
    // INPUT#cb-input vs BUTTON#dlg-trigger; if it is still pending at the
    // popover press, the press is swallowed and HTML goes one step behind.
    await waitUntil(
      "dialog focus-return lands on #dlg-trigger",
      () => activeId() === "dlg-trigger",
    );
    snap("07-dialog-close");

    click("cb-control"); // kobalte checkbox
    await settle();
    snap("08-checkbox-toggled");

    click("acc-trigger-two"); // kobalte accordion collection + collapsible
    await settle();
    snap("09-accordion-second");

    click("primitive-event-dispatch"); // direct @solid-primitives/event-listener interaction
    await waitUntil(
      "solid primitive event commits",
      () => window.document.getElementById("primitive-event-count")?.textContent === "1",
    );
    snap("09b-solid-primitive-event");

    click("conditional-switch");
    await settle();
    snap("09b1-conditional-switch");

    click("conditional-old-write");
    await settle();
    snap("09b2-conditional-old-write");

    click("conditional-new-write");
    await settle();
    snap("09b3-conditional-new-write");

    click("floating-reference"); // direct @floating-ui/dom computePosition interaction
    await waitUntil(
      "floating-ui position resolves",
      () => window.document.getElementById("floating-position-result")?.textContent !== "pending",
    );
    snap("09c-floating-ui-position");

    press("pop-trigger"); // kobalte popover: floating-ui positioning, portal
    await waitUntil("#pop-content present after popover open", () => has("pop-content"));
    snap("10-popover-open");

    press("pop-trigger");
    await waitUntil("#pop-content gone after popover close", () => !has("pop-content"));
    snap("11-popover-closed");

    mounted.dispose();
    await settle();
    snap("12-disposed");
  } catch (e) {
    fatal = { message: e.message, stack: String(e.stack).split("\n").slice(0, 12).join("\n") };
  }

  const inst = mod.INST;
  const liveness = {
    nodeIds: inst?.nodeIdCount() ?? 0,
    journalRecords: inst?.journalRecordCount?.() ?? 0,
  };

  const trace = { variant, fatal, steps, liveness, errors };
  console.error = realConsoleError;
  dom.window.close();
  return trace;
}

function isMain() {
  const argv1 = process.argv[1];
  if (!argv1) return false;
  return import.meta.url === pathToFileURL(path.resolve(argv1)).href;
}

if (isMain()) {
  const variant = process.argv[2];
  const trace = await runArm(variant);
  process.stdout.write(JSON.stringify(trace, null, 1));
  // jsdom's pretendToBeVisual keeps a rAF timer alive, so the process would never
  // exit on its own. Close the window and leave deliberately.
  process.exit(0);
}
