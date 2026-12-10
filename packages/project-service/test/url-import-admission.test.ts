/**
 * URL imports through the project gate's real derivation: an authored `http(s)` import of a
 * known npm CDN refuses with a typed repair that installs the package; locally a URL the
 * vendor lock lacks refuses with KST_URL_IMPORT_NOT_VENDORED, which the gate answers by vendoring it, and a vendored
 * URL is admitted; in karstbox every other URL refuses.
 */
import { describe, expect, it } from "vitest";
import { deriveColdProjectFacts } from "../../authoring/src/project-revision-preparer.js";
import {
  derivationAuthorityV1,
  resolvedDerivationContextV1,
} from "../../authoring/src/project-revision-codecs.js";
import { EMPTY_VENDOR_LOCK, type VendorLock } from "@karst/dependencies/vendor";
import {
  admissionConfigurationForConfiguration,
  validateKarstConfiguration,
} from "../src/definition.js";
import { urlImportRuleOf, type UrlVendoring } from "../src/project-dependencies.js";

const encoder = new TextEncoder();
const RELEASE = new Set(["solid-js", "@solidjs/web", "@solidjs/router", "karst"]);
const VENDORED: VendorLock = {
  modules: new Map([
    [
      "https://mods.test/a.js",
      {
        path: "mods.test/a.js",
        integrity: `sha384-${"A".repeat(64)}`,
        file: `sha384-${"a".repeat(64)}`,
      },
    ],
  ]),
};

const staticImport = (url: string) =>
  `import { greet } from ${JSON.stringify(url)};\nexport const hello = () => greet();\n`;
const dynamicImport = (url: string) =>
  `export const hello = async () => (await import(${JSON.stringify(url)})).greet();\n`;

async function derive(
  source: string | Readonly<Record<string, string>>,
  vendoring: UrlVendoring,
  vendor: VendorLock = EMPTY_VENDOR_LOCK,
) {
  const files = typeof source === "string" ? { "src/hello.ts": source } : source;
  const authority = <K extends Parameters<typeof derivationAuthorityV1>[0]["kind"]>(kind: K) =>
    derivationAuthorityV1({
      revision: 1,
      kind,
      components: [
        { revision: 1, name: kind, version: "url-import-policy", bytes: encoder.encode(kind) },
      ],
    });
  const configuration = validateKarstConfiguration({
    data: { database: { kind: "pglite" } },
    agent: { protocols: ["files"] },
  });
  const derivationContext = resolvedDerivationContextV1({
    revision: 1,
    admissionConfiguration: admissionConfigurationForConfiguration(
      configuration,
      vendoring === "local" ? "native" : "browser-runtime",
    ),
    parserCompiler: authority("parser-compiler"),
    catalogContracts: authority("catalog-contracts"),
    importResolution: authority("import-resolution"),
    correspondenceImpact: authority("correspondence-impact"),
    claimExtraction: authority("claim-extraction"),
    authorityInputDerivation: authority("authority-input-derivation"),
    preparationAlgorithm: authority("preparation-algorithm"),
  });
  return deriveColdProjectFacts(
    {
      recordStore: { readCatalogRecords: () => new Map() },
      source: {
        revision: 1,
        files: Object.entries(files).map(([path, text]) => ({
          path,
          kind: "module" as const,
          bytes: encoder.encode(text),
        })),
      },
      assets: { revision: 1, assets: [] },
      derivationContext,
      urlImports: urlImportRuleOf({ vendor, releasePackageNames: RELEASE }, vendoring),
    },
    new AbortController().signal,
  );
}

const refusal = (code: string, id: string, params: Record<string, unknown>) =>
  expect.objectContaining({
    code,
    fault: "user",
    repair: expect.objectContaining({ id, params: expect.objectContaining(params) }),
  });

describe("authored URL import admission", () => {
  it("refuses a known npm CDN URL with the package and range to install and the name to import", async () => {
    const url = "https://esm.sh/octokit@4";
    await expect(derive(staticImport(url), "local")).rejects.toMatchObject({
      cause: refusal("KST_CDN_URL_IMPORT", "install-cdn-package", {
        url,
        package: "octokit",
        range: "^4",
        specifier: "octokit",
      }),
    });
  });

  it("refuses a CDN URL of a release package with only the import to change", async () => {
    const url = "https://cdn.jsdelivr.net/npm/solid-js@1.9.0/web/dist/web.js";
    await expect(derive(staticImport(url), "local")).rejects.toMatchObject({
      cause: expect.objectContaining({
        code: "KST_CDN_URL_IMPORT",
        message: expect.stringContaining(
          'names the release package solid-js on cdn.jsdelivr.net; import "solid-js/web/dist/web.js" instead',
        ),
      }),
    });
  });

  it.each([
    ["static", staticImport],
    ["dynamic", dynamicImport],
  ] as const)(
    "refuses a %s import of a URL the vendor lock lacks with KST_URL_IMPORT_NOT_VENDORED",
    async (_label, source) => {
      const url = "https://mods.test/b.js";
      await expect(derive(source(url), "local")).rejects.toMatchObject({
        cause: refusal("KST_URL_IMPORT_NOT_VENDORED", "vendor-url-import", { url }),
      });
    },
  );

  it("names every URL of the change the lock lacks, so one vendoring change fetches them all", async () => {
    const files = {
      "src/hello.ts": staticImport("https://mods.test/b.js"),
      "src/later.ts": dynamicImport("https://mods.test/c.js").replace("hello", "later"),
      "src/known.ts": staticImport("https://mods.test/a.js").replace("hello", "known"),
      "src/z-cdn.ts": staticImport("https://esm.sh/octokit@4").replace("hello", "cdn"),
    };
    await expect(derive(files, "local", VENDORED)).rejects.toMatchObject({
      cause: refusal("KST_URL_IMPORT_NOT_VENDORED", "vendor-url-import", {
        urls: ["https://mods.test/b.js", "https://mods.test/c.js"],
      }),
    });
  });

  it.each([
    [
      "a local const",
      "export const hello = async () => {\n  const url = 'https://esm.sh/js-chess-engine@2.4.6';\n  const module = await import(/* @vite-ignore */ url);\n  return module;\n};\n",
      "https://esm.sh/js-chess-engine@2.4.6",
    ],
    [
      'a module const in a "use esm" module',
      '"use esm";\nconst url = "https://esm.sh/js-chess-engine@2.4.6?bundle";\nexport function hello() {\n  return import(url);\n}\n',
      "https://esm.sh/js-chess-engine@2.4.6?bundle",
    ],
    [
      "a template without substitutions joined by +",
      'export const hello = () => import(`https://esm.sh/` + "js-chess-engine@2.4.6");\n',
      "https://esm.sh/js-chess-engine@2.4.6",
    ],
  ] as const)(
    "refuses a constant import() specifier from %s as its literal: KST_CDN_URL_IMPORT",
    async (_label, source, url) => {
      await expect(derive(source, "local")).rejects.toMatchObject({
        cause: refusal("KST_CDN_URL_IMPORT", "install-cdn-package", {
          url,
          package: "js-chess-engine",
          range: "2.4.6",
          specifier: "js-chess-engine",
        }),
      });
    },
  );

  it("refuses a constant non-CDN URL the lock lacks with KST_URL_IMPORT_NOT_VENDORED", async () => {
    const source =
      'const base = "https://mods.test/";\nconst url = base + "b.js";\nexport const hello = () => import(url);\n';
    // `url` is not a constant (it reads another binding); `base + "b.js"` folds only literals.
    await expect(derive(source, "local")).resolves.toBeDefined();
    const constant =
      'const url = "https://mods.test/" + "b.js";\nexport const hello = () => import(url);\n';
    await expect(derive(constant, "local")).rejects.toMatchObject({
      cause: refusal("KST_URL_IMPORT_NOT_VENDORED", "vendor-url-import", {
        url: "https://mods.test/b.js",
      }),
    });
  });

  it.each([
    [
      "a runtime value",
      "export const hello = (name: string) => import(`https://esm.sh/${name}`);\n",
    ],
    [
      "a name bound twice",
      'const url = "https://esm.sh/octokit@4";\nexport const hello = (url: string) => import(url);\n',
    ],
    ["a let", 'let url = "https://esm.sh/octokit@4";\nexport const hello = () => import(url);\n'],
    [
      "a const whose scope the import() is outside, which reads the global",
      'export const hello = () => {\n  {\n    const origin = "https://esm.sh/octokit@4";\n    void origin;\n  }\n  return import(origin);\n};\n',
    ],
    [
      "a switch discriminant beside a clause const, which reads the global",
      'export const hello = (n: number) => {\n  switch (import(origin)) {\n    case undefined: {\n      break;\n    }\n    default:\n      const origin = "https://esm.sh/octokit@4";\n      void origin;\n  }\n};\n',
    ],
  ] as const)("admits an import() of %s at the gate", async (_label, source) => {
    await expect(derive(source, "local")).resolves.toBeDefined();
  });

  it("never reads a declare const, which binds nothing at runtime: normal form refuses it", async () => {
    const source =
      'declare const url = "https://esm.sh/octokit@4";\nexport const hello = () => import(url);\n';
    await expect(derive(source, "local")).rejects.toMatchObject({
      cause: {
        code: "KST_UNSUPPORTED_SOURCE_FORM",
        detail: expect.stringContaining("DeclareKeyword"),
      },
    });
  });

  it("admits a vendored URL", async () => {
    const { facts } = await derive(staticImport("https://mods.test/a.js"), "local", VENDORED);
    expect(
      facts.derived.files
        .find((file) => file.path === "src/hello.ts")
        ?.imports.map((row) => row.specifier),
    ).toEqual(["https://mods.test/a.js"]);
  });

  it("refuses every other URL in karstbox, vendored or not", async () => {
    const url = "https://mods.test/a.js";
    await expect(derive(staticImport(url), "browser-runtime", VENDORED)).rejects.toMatchObject({
      cause: refusal("KST_URL_IMPORT_UNSUPPORTED", "replace-url-import", { url }),
    });
  });
});
