import { expect, test } from "vitest";
import {
  LIBRARY_LAZY_RESOLVER,
  type LibraryPartition,
} from "@karst/client-compiler/library-partition";

import { shellPanelLibraryV1 } from "../src/shell-panel-library.js";

const enc = new TextEncoder();
const dec = new TextDecoder();
const url = (digit: string) => `/m/b3-${digit.repeat(32)}.js`;
const key = (digit: string) => `b3:${digit.repeat(32)}` as const;
const module = (digit: string, imports: string[] = [], lazyImports: `b3:${string}`[] = []) =>
  [
    url(digit),
    {
      url: url(digit),
      hash: `b3:${digit}` as const,
      bytes: enc.encode(digit),
      imports,
      lazyImports,
    },
  ] as const;
const base = {
  url: url("0"),
  hash: "b3:0" as const,
  bytes: enc.encode("base"),
  map: new Uint8Array(),
};
const router = {
  url: url("9"),
  hash: "b3:9" as const,
  bytes: enc.encode("router"),
  map: new Uint8Array(),
};
// Helm root 1 imports chunk 2, which lazily loads 5 (key a); 5 imports 6, which lazily loads 7
// (key b). The catalog root 3 imports chunk 4, which lazily loads 8 (key c): none is Helm's.
const partition = {
  library: { url: base.url, hash: base.hash },
  router,
  resolver: LIBRARY_LAZY_RESOLVER,
  modules: new Map([
    module("1", [url("2")]),
    module("2", [], [key("a")]),
    module("3", [url("4")]),
    module("4", [], [key("c")]),
    module("5", [url("6")]),
    module("6", [], [key("b")]),
    module("7"),
    module("8"),
  ]),
  lazy: [
    [key("a"), url("5")],
    [key("b"), url("7")],
    [key("c"), url("8")],
  ],
  roots: [
    { specifier: "karst/catalog", url: url("3") },
    { specifier: "karst/helm/panel", url: url("1") },
  ],
} as unknown as LibraryPartition;

const text = (panel: ReturnType<typeof shellPanelLibraryV1>, path: string) =>
  dec.decode(panel.modules.get(path));

test("the shell's Helm entry registers the root's lazy table, then re-exports the root", () => {
  const panel = shellPanelLibraryV1(partition, base);
  // Imports evaluate in order, so the table is registered before the root runs or renders: Helm
  // loads with or without an application link, and a lazy module it renders (Markdown) resolves.
  const entry = text(panel, panel.entry);
  const registration = /^import "([^"]+)";\n/u.exec(entry)![1]!;
  expect(entry).toBe(`import "${registration}";\nexport * from "${url("1")}";\n`);
  expect(text(panel, registration)).toBe(
    `import { register } from "${LIBRARY_LAZY_RESOLVER.url}";\n` +
      `register(${JSON.stringify([
        [key("a"), url("5")],
        [key("b"), url("7")],
      ])});\n`,
  );
  // Project-built modules, as link and registration modules are: the browser runtime forwards
  // `/m/`, not `/m/r/`, to its service.
  for (const path of [panel.entry, registration])
    expect(path).toMatch(/^\/m\/b3-[0-9a-f]{32}\.js$/u);
  expect(panel.base).toBe(base.url);
  expect([...panel.preloads].sort()).toEqual(
    [base.url, LIBRARY_LAZY_RESOLVER.url, registration, panel.entry, url("1"), url("2")].sort(),
  );
  // Served, not preloaded: Router, which partition modules import by URL, and the lazy modules
  // with their static closures.
  expect(panel.modules.get(router.url)).toEqual(enc.encode("router"));
  for (const digit of ["5", "6", "7"]) {
    expect(panel.preloads).not.toContain(url(digit));
    expect(panel.modules.get(url(digit))).toEqual(enc.encode(digit));
  }
  for (const digit of ["3", "4", "8"]) expect(panel.modules.get(url(digit))).toBeUndefined();
});

test("a partition linking another base runtime or lacking karst/helm/panel is refused", () => {
  expect(() => shellPanelLibraryV1(partition, { ...base, url: url("8") })).toThrow(
    /different base runtime/,
  );
  expect(() => shellPanelLibraryV1({ ...partition, roots: [] }, base)).toThrow(
    /no karst\/helm\/panel root/,
  );
});
