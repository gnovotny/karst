/**
 * URL imports: the known npm CDN table refused with a typed repair,
 * the vendor lock that records vendored URLs, and their file paths.
 */
import { describe, expect, test } from "vitest";

import { DependencyRefusal } from "../src/diagnostics.js";
import {
  cdnPackageImport,
  encodeVendorLock,
  parseVendorLock,
  vendorPathOf,
  type VendorLock,
} from "../src/vendor.js";

const encode = (text: string) => new TextEncoder().encode(text);
const hash = (fill: string) => `sha384-${fill.repeat(64)}`;

describe("known npm CDN URLs", () => {
  test.each([
    ["https://esm.sh/octokit@4", { cdn: "esm.sh", name: "octokit", range: "^4", subpath: "" }],
    [
      "https://esm.sh/v135/@octokit/core@6.1.2/es2022/core.mjs",
      { cdn: "esm.sh", name: "@octokit/core", range: "6.1.2", subpath: "" },
    ],
    [
      "https://esm.sh/solid-js@1.9/es2022/web.mjs",
      { cdn: "esm.sh", name: "solid-js", range: "^1.9", subpath: "/web" },
    ],
    [
      "https://unpkg.com/nanoid@5.0.7/index.browser.js",
      { cdn: "unpkg.com", name: "nanoid", range: "5.0.7", subpath: "/index.browser.js" },
    ],
    [
      "https://cdn.jsdelivr.net/npm/lodash-es@^4.17.0/debounce.js",
      { cdn: "cdn.jsdelivr.net", name: "lodash-es", range: "^4.17.0", subpath: "/debounce.js" },
    ],
    [
      "https://ga.jspm.io/npm:ms@2.1.3/index.js",
      { cdn: "ga.jspm.io", name: "ms", range: "2.1.3", subpath: "/index.js" },
    ],
    ["https://jspm.dev/dayjs", { cdn: "jspm.dev", name: "dayjs", range: null, subpath: "" }],
  ])("%s names its package and range", (url, expected) => {
    expect(cdnPackageImport(url)).toEqual(expected);
  });

  test.each([
    "https://example.com/esm.sh/octokit@4",
    "https://cdn.jsdelivr.net/gh/user/repo@1/file.js",
    "https://deno.land/x/oak/mod.ts",
    "./relative.js",
  ])("%s is no CDN package", (url) => {
    expect(cdnPackageImport(url)).toBeNull();
  });
});

describe("vendor lock", () => {
  const lock: VendorLock = {
    modules: new Map([
      ["https://mods.test/b.js", { path: "mods.test/b.js", integrity: hash("B"), file: hash("b") }],
      [
        "https://mods.test/a.js",
        {
          path: "mods.test/a.js",
          integrity: hash("A"),
          file: hash("a"),
          types: "mods.test/a.d.ts",
        },
      ],
    ]),
  };

  test("encodes sorted by URL and parses back", () => {
    const bytes = encodeVendorLock(lock);
    const text = new TextDecoder().decode(bytes);
    expect(text.indexOf("https://mods.test/a.js")).toBeLessThan(
      text.indexOf("https://mods.test/b.js"),
    );
    expect(parseVendorLock(bytes)).toEqual({
      modules: new Map([...lock.modules].sort(([left], [right]) => (left < right ? -1 : 1))),
    });
    expect(parseVendorLock(null).modules.size).toBe(0);
  });

  test.each([
    ["not JSON", "{"],
    ["another version", JSON.stringify({ lockfileVersion: 2, modules: {} })],
    [
      "a relative key",
      JSON.stringify({
        lockfileVersion: 1,
        modules: { "./a.js": { path: "a.js", integrity: hash("A"), file: hash("a") } },
      }),
    ],
    [
      "a path outside the folder",
      JSON.stringify({
        lockfileVersion: 1,
        modules: {
          "https://mods.test/a.js": { path: "../a.js", integrity: hash("A"), file: hash("a") },
        },
      }),
    ],
    [
      "a missing file hash",
      JSON.stringify({
        lockfileVersion: 1,
        modules: { "https://mods.test/a.js": { path: "a.js", integrity: hash("A") } },
      }),
    ],
  ])("refuses %s with KST_DEPENDENCY_FILE_MALFORMED", (_label, text) => {
    let refusal: unknown;
    try {
      parseVendorLock(encode(text));
    } catch (error) {
      refusal = error;
    }
    expect(refusal).toBeInstanceOf(DependencyRefusal);
    expect((refusal as DependencyRefusal).diagnostic).toMatchObject({
      code: "KST_DEPENDENCY_FILE_MALFORMED",
      params: { file: ".karst/vendor/lock.json", reason: "lockfile-malformed" },
    });
  });
});

describe("vendored paths", () => {
  const digest = (text: string) => `digest-of-${text}`.replace(/[^\w-]/gu, "x");
  test.each([
    ["https://mods.test/lib/a.js", ".js", "mods.test/lib/a.js"],
    ["http://127.0.0.1:8123/lib/a", ".js", "127.0.0.1_8123/lib/a.js"],
    ["https://mods.test/", ".js", "mods.test/index.js"],
    ["https://mods.test/lib/a.js?target=es2022", ".js", "mods.test/lib/a~digest-of-xt.js"],
    ["https://mods.test/types/a", ".d.ts", "mods.test/types/a.d.ts"],
    ["https://mods.test/../../etc/passwd", ".js", "mods.test/etc/passwd.js"],
  ] as const)("%s is stored at %s", (url, extension, path) => {
    expect(vendorPathOf(url, extension, digest)).toBe(path);
  });
});
