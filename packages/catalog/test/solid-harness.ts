// Solid-on-jsdom test harness for the `karst/catalog` implementation.
import { rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { render } from "@solidjs/web";
import type { JSX } from "@solidjs/web";

export type CatalogExampleModule = Readonly<Record<string, () => JSX.Element>>;

// Lazy catalog facades import these on first render. Loading them once here keeps the first
// render's wait to microtasks, which the tests' settle covers, instead of a Vite transform.
await Promise.all([
  import("../src/solid/ui/charts-impl"),
  import("../src/solid/ui/date-picker-impl"),
  import("../src/solid/form-date-picker-impl"),
]);

/** Supply browser layout APIs that jsdom omits; the installed-project proof uses real Chrome. */
export function installCatalogDomShims(): () => void {
  const priorResizeObserver = globalThis.ResizeObserver;
  const priorIntersectionObserver = globalThis.IntersectionObserver;
  const priorMatchMedia = window.matchMedia;
  const priorScrollTo = window.scrollTo;
  const priorScrollIntoView = Element.prototype.scrollIntoView;
  const priorRect = Element.prototype.getBoundingClientRect;
  const priorSetProperty = CSSStyleDeclaration.prototype.setProperty;

  globalThis.ResizeObserver = class ResizeObserver {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  };
  globalThis.IntersectionObserver = class IntersectionObserver {
    readonly root = null;
    readonly rootMargin = "0px";
    readonly scrollMargin = "0px";
    readonly thresholds = Object.freeze([0]);
    disconnect(): void {}
    observe(): void {}
    takeRecords(): IntersectionObserverEntry[] {
      return [];
    }
    unobserve(): void {}
  };
  window.matchMedia = (query: string): MediaQueryList => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => undefined,
    removeListener: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => true,
  });
  window.scrollTo = () => undefined;
  Element.prototype.scrollIntoView = () => undefined;
  Element.prototype.getBoundingClientRect = () => ({
    x: 0,
    y: 0,
    width: 100,
    height: 20,
    top: 0,
    right: 100,
    bottom: 20,
    left: 0,
    toJSON: () => ({}),
  });
  CSSStyleDeclaration.prototype.setProperty = function setProperty(
    property: string,
    value: string | null,
    priority?: string,
  ): void {
    // Kobalte registers SliderThumb after its first style read. Browsers ignore the
    // transient calc(NaN%); jsdom's css-tree parser throws before registration settles.
    if (typeof value === "string" && value.includes("calc(NaN%")) return;
    priorSetProperty.call(this, property, value, priority);
  };

  return () => {
    globalThis.ResizeObserver = priorResizeObserver;
    globalThis.IntersectionObserver = priorIntersectionObserver;
    window.matchMedia = priorMatchMedia;
    window.scrollTo = priorScrollTo;
    Element.prototype.scrollIntoView = priorScrollIntoView;
    Element.prototype.getBoundingClientRect = priorRect;
    CSSStyleDeclaration.prototype.setProperty = priorSetProperty;
  };
}

function exampleExportName(familyId: string): string {
  return `CatalogExample_${familyId.replace(/^family\//u, "").replace(/-/gu, "_")}`;
}

function authoredExampleExportName(familyId: string, source: string): string {
  const matches = [...source.matchAll(/^export function ([A-Za-z_$][\w$]*)\s*\(/gmu)];
  if (matches.length !== 1) {
    throw new TypeError(`${familyId}: expected one named function export`);
  }
  return matches[0]![1]!;
}

/**
 * Load authored example strings through this package's selected Solid JSX transform.
 * The public import is rewritten only because this package's unit-test resolver exposes
 * the same production barrel by its source path; installed public-name resolution is
 * independently exercised by the project-path test.
 */
export async function loadCatalogExamples(
  examples: Readonly<Record<string, string>>,
): Promise<{ readonly module: CatalogExampleModule; readonly dispose: () => void }> {
  const nonce = `${process.pid}-${Date.now()}`;
  const directory = path.dirname(fileURLToPath(import.meta.url));
  const authored = Object.entries(examples).map(([familyId, source]) => {
    const exportName = authoredExampleExportName(familyId, source);
    if (source.split('from "karst/catalog"').length !== 2) {
      throw new TypeError(`${familyId}: expected one karst/catalog import`);
    }
    return { familyId, exportName, source };
  });
  if (new Set(authored.map(({ exportName }) => exportName)).size !== authored.length) {
    throw new TypeError("catalog examples must have unique named function exports");
  }
  const files = authored.map(({ familyId, exportName, source }, index) => {
    const file = path.join(
      directory,
      `.catalog-example-${nonce}-${String(index).padStart(2, "0")}.tsx`,
    );
    writeFileSync(file, source.replace('from "karst/catalog"', 'from "../src/solid/index"'));
    return { familyId, exportName, file };
  });
  try {
    const loaded = await Promise.all(
      files.map(async ({ familyId, exportName, file }) => {
        const module = (await import(
          `${pathToFileURL(file).href}?catalog-examples=${nonce}`
        )) as CatalogExampleModule;
        const example = module[exportName];
        if (typeof example !== "function") {
          throw new TypeError(`${familyId}: compiled example export is missing`);
        }
        return [exampleExportName(familyId), example] as const;
      }),
    );
    return Object.freeze({
      module: Object.freeze(Object.fromEntries(loaded)) as CatalogExampleModule,
      dispose: () => files.forEach(({ file }) => rmSync(file, { force: true })),
    });
  } catch (error) {
    files.forEach(({ file }) => rmSync(file, { force: true }));
    throw error;
  }
}

export function loadedCatalogExample(
  loaded: CatalogExampleModule,
  familyId: string,
): () => JSX.Element {
  const candidate = loaded[exampleExportName(familyId)];
  if (typeof candidate !== "function") {
    throw new TypeError(`${familyId}: compiled example export is missing`);
  }
  return candidate;
}

export function mount(fn: () => JSX.Element): { host: HTMLElement; dispose: () => void } {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const unmount = render(fn, host);
  return {
    host,
    dispose: () => {
      unmount();
      host.remove();
    },
  };
}

export const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

export async function waitUntil(pred: () => boolean, ms = 2000): Promise<void> {
  const deadline = Date.now() + ms;
  for (;;) {
    if (pred()) return;
    if (Date.now() >= deadline) throw new Error(`waitUntil: timed out after ${ms}ms`);
    await tick();
  }
}
