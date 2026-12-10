// Known-good baseline for the stock arm. Each row is one scripted step.
// `check` receives a Document parsed from that step's body HTML.
export const EXPECTATIONS = [
  {
    label: "01-mounted",
    check(dom) {
      const root = dom.getElementById("root");
      return !!(root && root.innerHTML.length > 0 && dom.getElementById("home"));
    },
  },
  {
    label: "02-nav-link-to-item",
    check(dom) {
      const id = dom.getElementById("item-id");
      return !!(id && id.textContent === "42");
    },
  },
  {
    label: "03-nav-programmatic-to-search",
    check(dom) {
      const q = dom.getElementById("q");
      const page = dom.getElementById("page");
      return !!(q && q.textContent === "widget" && page && page.textContent === "2");
    },
  },
  {
    label: "04-search-params-updated",
    check(dom) {
      const page = dom.getElementById("page");
      return !!(page && page.textContent === "3");
    },
  },
  {
    label: "05-history-back",
    check(dom) {
      // setSearchParams pushed; back restores the previous query, still on /search.
      const page = dom.getElementById("page");
      const q = dom.getElementById("q");
      return !!(q && q.textContent === "widget" && page && page.textContent === "2");
    },
  },
  {
    label: "05b-popover-open-early",
    check(dom) {
      return !!dom.getElementById("pop-content");
    },
  },
  {
    label: "05c-popover-closed-early",
    check(dom) {
      return !dom.getElementById("pop-content");
    },
  },
  {
    label: "06-dialog-open",
    check(dom) {
      return !!dom.getElementById("dlg-content");
    },
  },
  {
    label: "06b-dialog-escape",
    check(dom) {
      return !dom.getElementById("dlg-content");
    },
  },
  {
    label: "07-dialog-close",
    check(dom) {
      return !dom.getElementById("dlg-content");
    },
  },
  {
    label: "08-checkbox-toggled",
    check(dom) {
      const root = dom.getElementById("cb-root");
      return (
        root?.getAttribute("aria-checked") === "true" || root?.getAttribute("data-checked") === ""
      );
    },
  },
  {
    label: "09-accordion-second",
    check(dom) {
      const item = dom.getElementById("acc-item-two");
      const panel =
        dom.getElementById("acc-content-two") || dom.getElementById("acc-item-two-content");
      if (!item && !panel) return false;
      const expanded =
        item?.hasAttribute("data-expanded") ||
        panel?.hasAttribute("data-expanded") ||
        panel?.hasAttribute("data-open");
      return !!(expanded && (panel?.textContent || "").includes("second body"));
    },
  },
  {
    label: "09b-solid-primitive-event",
    check(dom) {
      return dom.getElementById("primitive-event-count")?.textContent === "1";
    },
  },
  {
    label: "09b1-conditional-switch",
    check(dom) {
      return dom.getElementById("conditional-value")?.textContent === "right:0";
    },
  },
  {
    label: "09b2-conditional-old-write",
    check(dom) {
      return dom.getElementById("conditional-value")?.textContent === "right:0";
    },
  },
  {
    label: "09b3-conditional-new-write",
    check(dom) {
      return dom.getElementById("conditional-value")?.textContent === "right:1";
    },
  },
  {
    label: "09c-floating-ui-position",
    check(dom, profile) {
      const value = dom.getElementById("floating-position-result")?.textContent;
      if (profile !== "browser") return value === "bottom:0:4";
      const match = /^bottom:(-?\d+(?:\.\d+)?):(-?\d+(?:\.\d+)?)$/.exec(value ?? "");
      return !!match && Number.isFinite(Number(match[1])) && Number.isFinite(Number(match[2]));
    },
  },
  {
    label: "10-popover-open",
    check(dom) {
      return !!dom.getElementById("pop-content");
    },
  },
  {
    label: "11-popover-closed",
    check(dom) {
      return !dom.getElementById("pop-content");
    },
  },
  {
    label: "12-disposed",
    check(dom) {
      const root = dom.getElementById("root");
      return !root || root.innerHTML === "";
    },
  },
];

export function evaluateBaseline(trace, parseHtml, profile = "jsdom") {
  let stepsPassed = 0;
  const failures = [];
  for (const exp of EXPECTATIONS) {
    const step = (trace.steps || []).find((s) => s.label === exp.label);
    if (!step) {
      failures.push(exp.label);
      continue;
    }
    const dom = parseHtml(step.html);
    let ok = false;
    try {
      ok = !!exp.check(dom, profile);
    } catch {
      ok = false;
    }
    if (ok) stepsPassed++;
    else failures.push(exp.label);
  }
  return {
    stepsPassed,
    stepsTotal: EXPECTATIONS.length,
    errors: trace.errors || [],
    failures,
  };
}
