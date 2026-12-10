import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import { describe, expect, test } from "vitest";

import { inspectFinalCss } from "../src/css-inspect";
import { finalStyleAssetRouteOf } from "../src/assets";
import { optimizeCss, OPTIMIZER_PRESET_ID } from "../src/optimizer";
import { LIGHTNINGCSS_PACKAGE, styleCompileNativeAuthority } from "./native-fixture";

const TRUST = [{ logicalPath: "style.css", trustClass: "open-workspace" as const }];

function inspect(css: string, overrides: Partial<Parameters<typeof inspectFinalCss>[0]> = {}) {
  return inspectFinalCss({
    css,
    trust: TRUST,
    ...overrides,
  });
}

function optimizerCompile() {
  const native = styleCompileNativeAuthority();
  return {
    toolchain: { lightningcssVersion: LIGHTNINGCSS_PACKAGE.version },
    optimizerPreset: OPTIMIZER_PRESET_ID,
    selectedNative: {
      lightningcss: native.lightningcss,
      policyVersion: native.policyVersion,
    },
  };
}

function expectRefusal(
  result: ReturnType<typeof inspectFinalCss>,
  code: string,
  repairId: string,
  fault: "user" | "system" = code === "KST_STYLE_CERTIFICATE_TRUST_CLASS_INVALID"
    ? "system"
    : "user",
) {
  expect(result).toMatchObject({
    ok: false,
    diagnostics: [{ code, fault, repair: { id: repairId } }],
  });
}

describe("style final-CSS inspection", () => {
  const compileRoute = finalStyleAssetRouteOf({
    compileInputId: `sci2_b3:${"cd".repeat(CANONICAL_DIGEST_HEX_LENGTH / 2)}`,
    contentId: `pa1_b3:${"ef".repeat(CANONICAL_DIGEST_HEX_LENGTH / 2)}`,
  });

  test("admits Lightning-accepted selectors, standards at-rules, rewritten assets, and fragments", () => {
    const result = inspect(`
      :host { color: red; }
      :host-context(.theme) { color: blue; }
      @layer base {
        @scope (.card) {
          .title { color: green; }
        }
      }
      @media (min-width: 40rem) { .x { padding: 1rem; } }
      @supports (display: grid) { .y { display: grid; } }
      @container (min-width: 20rem) { .z { gap: 1rem; } }
      @keyframes spin { to { transform: rotate(1turn); } }
      @font-face { font-family: X; src: url("${compileRoute}"); }
      @property --angle { syntax: "<angle>"; inherits: false; initial-value: 0deg; }
      @page { margin: 1in; }
      @namespace svg "http://www.w3.org/2000/svg";
      @counter-style bullets { system: cyclic; symbols: "*"; }
      @view-transition { navigation: auto; }
      .ok { mask: url(#mask); background: url("${compileRoute}#icon"); }
    `);
    expect(result).toEqual({ ok: true });
  });

  test.each([
    [
      "https",
      "url(https://example.test/x.png)",
      "KST_FINAL_CSS_EXTERNAL_URL",
      "remove-external-ref",
    ],
    [
      "protocol-relative",
      "url(//cdn.example.test/x.png)",
      "KST_FINAL_CSS_EXTERNAL_URL",
      "remove-external-ref",
    ],
    ["file", "url(file:///tmp/x.png)", "KST_FINAL_CSS_EXTERNAL_URL", "remove-external-ref"],
    [
      "blob",
      "url(blob:https://example.test/1)",
      "KST_FINAL_CSS_EXTERNAL_URL",
      "remove-external-ref",
    ],
    ["root-absolute", "url(/abs.png)", "KST_STYLE_ASSET_URL_ESCAPE", "use-relative-asset-url"],
    [
      "data",
      "url(data:image/png;base64,AA)",
      "KST_STYLE_DATA_URL",
      "replace-data-url-with-dependency",
    ],
  ])("refuses %s url() with the allocated inspection/asset code", (_label, value, code, repair) => {
    const result = inspect(`.unsafe { background: ${value}; }`);
    expectRefusal(result, code, repair);
  });

  test("refuses data urls inside custom properties and image-set", () => {
    const custom = inspect(`:root { --bg: url(data:image/svg+xml;base64,PHN2Zy8+); }`);
    expectRefusal(custom, "KST_STYLE_DATA_URL", "replace-data-url-with-dependency");

    const imageSet = inspect(
      `.hero { background-image: image-set(url(https://example.test/a.png) 1x, url("${compileRoute}") 2x); }`,
    );
    expectRefusal(imageSet, "KST_FINAL_CSS_EXTERNAL_URL", "remove-external-ref");
  });

  test("refuses local() font sources", () => {
    const result = inspect(`@font-face { font-family: X; src: local("Arial"); }`);
    expectRefusal(result, "KST_STYLE_LOCAL_FONT", "replace-local-font-with-dependency");
  });

  test("refuses Lightning-serialized unquoted local() from quoted input", () => {
    const source = `@font-face { font-family: X; src: local("Arial"); }`;
    const optimized = optimizeCss({
      css: source,
      compile: optimizerCompile(),
      expectedNative: styleCompileNativeAuthority(),
    });
    expect(optimized.ok).toBe(true);
    if (!optimized.ok) return;
    expect(optimized.css).toBe("@font-face{font-family:X;src:local(Arial)}");
    expectRefusal(
      inspect(optimized.css),
      "KST_STYLE_LOCAL_FONT",
      "replace-local-font-with-dependency",
    );
  });

  test("normalizes overlong CSS hex escapes and continues final-CSS inspection", () => {
    const result = inspect(`.a { background: url("./x\\110000.png"); }`);
    expectRefusal(result, "KST_FINAL_CSS_EXTERNAL_URL", "remove-external-ref");
  });

  test.each([
    ["expression", ".unsafe { width: expression(alert(1)); }"],
    ["behavior", ".unsafe { behavior: url(#default#VML); }"],
    ["-moz-binding", ".unsafe { -moz-binding: url(https://example.test/x.xml#id); }"],
  ])("refuses executable %s with KST_STYLE_EXECUTABLE_CSS", (_label, css) => {
    const result = inspect(css);
    expectRefusal(result, "KST_STYLE_EXECUTABLE_CSS", "remove-unsafe-style");
  });

  test("refuses leftover @import, @config, and @plugin", () => {
    expectRefusal(
      inspect('@import "./extra.css"; .ok { color: red; }'),
      "KST_FINAL_CSS_UNRESOLVED_IMPORT",
      "remove-unresolved-import",
    );
    const imported = inspect('@import "./extra.css"; .ok { color: red; }');
    if (!imported.ok) {
      expect(imported.diagnostics[0]?.repair.params).toEqual(
        expect.objectContaining({ specifier: "./extra.css" }),
      );
    }
    expectRefusal(
      inspect('@config "./tailwind.config.js";'),
      "KST_TAILWIND_CONFIG_DIRECTIVE_UNSUPPORTED",
      "replace-config-with-native-css",
    );
    expectRefusal(
      inspect('@plugin "./plugin.js";'),
      "KST_TAILWIND_PLUGIN_DIRECTIVE_UNSUPPORTED",
      "replace-plugin-with-native-css",
    );
  });

  test("admits Lightning-preserved unknown at-rules", () => {
    expect(inspect("@foo { color: red; } .ok { color: blue; }")).toEqual({ ok: true });
  });

  test("refuses missing or inconsistent trust classification", () => {
    expectRefusal(
      inspect(".ok { color: red; }", { trust: [] }),
      "KST_STYLE_CERTIFICATE_TRUST_CLASS_INVALID",
      "classify-style-trust",
    );
    expectRefusal(
      inspect(".ok { color: red; }", {
        trust: [{ logicalPath: "style.css", trustClass: "virtual" as never }],
      }),
      "KST_STYLE_CERTIFICATE_TRUST_CLASS_INVALID",
      "classify-style-trust",
    );
  });

  test.each([
    ["open-workspace", "open-workspace" as const],
    ["pinned-package", "pinned-package" as const],
    ["catalog-owned", "catalog-owned" as const],
  ])("applies the same final-CSS policy to %s CSS", (_label, trustClass) => {
    const trust = [{ logicalPath: "style.css", trustClass }];
    const admitted = inspect(`.ok { background: url("${compileRoute}"); }`, { trust });
    expect(admitted.ok).toBe(true);
    const refused = inspect(".bad { background: url(https://example.test/x.png); }", { trust });
    expectRefusal(refused, "KST_FINAL_CSS_EXTERNAL_URL", "remove-external-ref");
  });

  describe("Google Fonts font files in @font-face src", () => {
    const FONT = "https://fonts.gstatic.com/s/inter/v20/x.woff2";
    const fontFace = (url: string) =>
      `@font-face{font-family:Inter;src:url("${url}") format("woff2")}`;

    test.each(["open-workspace", "pinned-package", "catalog-owned"] as const)(
      "admits a fonts.gstatic.com URL in @font-face src of %s CSS",
      (trustClass) => {
        const trust = [{ logicalPath: "style.css", trustClass }];
        expect(inspect(fontFace(FONT), { trust })).toEqual({ ok: true });
      },
    );

    test("refuses a fonts.gstatic.com URL outside @font-face src", () => {
      for (const css of [
        `.a{background:url(${FONT})}`,
        `@font-face{font-family:Inter;unicode-range:url(${FONT})}`,
        `:root{--font:url(${FONT})}`,
      ])
        expectRefusal(inspect(css), "KST_FINAL_CSS_EXTERNAL_URL", "remove-external-ref");
    });

    test("refuses another host in @font-face src", () => {
      for (const url of [
        "https://fonts.example.test/x.woff2",
        "https://fonts.gstatic.com.example.test/x.woff2",
        "http://fonts.gstatic.com/x.woff2",
        "//fonts.gstatic.com/x.woff2",
      ])
        expectRefusal(inspect(fontFace(url)), "KST_FINAL_CSS_EXTERNAL_URL", "remove-external-ref");
    });

    // JS `trim` strips these, the URL parser keeps them: the URL is then relative to the page
    // (`\a0 https://fonts.gstatic.com/../../api/x` reaches the project's own routes).
    test.each(["\\a0 ", "\\feff ", "\\2028 ", " ", "﻿"])(
      "refuses a gstatic URL after Unicode whitespace %j in @font-face src",
      (lead) => {
        const url = `${lead}${FONT.replace("x.woff2", "../../../../api/x")}`;
        expectRefusal(inspect(fontFace(url)), "KST_FINAL_CSS_EXTERNAL_URL", "remove-external-ref");
      },
    );
  });
});
