import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { CANONICAL_DIGEST_HEX_LENGTH, hashCanonicalId } from "@karst/crypto";
import type { StyleInputTrustClass } from "@karst/nf-transform";
import { describe, expect, test } from "vitest";

import { styleArtifactIdOf } from "../src/identity";
import {
  finalProjectAssetContentIdV1,
  finalStyleAssetRouteOf,
  rewriteFrozenAssets,
} from "../src/assets";

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const utf8 = new TextEncoder();

const COMPILE_INPUT_ID = `sci2_b3:${"ab".repeat(CANONICAL_DIGEST_HEX_LENGTH / 2)}` as const;

const PNG = Uint8Array.from(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwADhQGAWjR9awAAAABJRU5ErkJggg==",
    "base64",
  ),
);

const JPEG = Uint8Array.of(
  0xff,
  0xd8,
  0xff,
  0xe0,
  0x00,
  0x10,
  0x4a,
  0x46,
  0x49,
  0x46,
  0x00,
  0x01,
  0x01,
  0x00,
  0x00,
  0x01,
  0x00,
  0x01,
  0x00,
  0x00,
  0xff,
  0xd9,
);

function be32(value: number): number[] {
  return [(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff];
}

function be16(value: number): number[] {
  return [(value >>> 8) & 0xff, value & 0xff];
}

function fontContainer(kind: "wOFF" | "wOF2", extra = 0, reserved = 0): Uint8Array {
  const length = 44 + extra;
  const bytes = new Uint8Array(length);
  bytes.set(utf8.encode(kind), 0);
  bytes.set([0x00, 0x01, 0x00, 0x00], 4);
  bytes.set(be32(length), 8);
  bytes.set(be16(0), 12);
  bytes.set(be16(reserved), 14);
  return bytes;
}

const WOFF2 = fontContainer("wOF2");

function routeOf(bytes: Uint8Array): string {
  return finalStyleAssetRouteOf({
    compileInputId: COMPILE_INPUT_ID,
    contentId: finalProjectAssetContentIdV1(bytes),
  });
}

function asset(
  logicalPath: string,
  bytes: Uint8Array,
  mimeType: string,
  trustClass: StyleInputTrustClass = "open-workspace",
) {
  return {
    logicalPath,
    bytes,
    mimeType,
    trustClass,
    contentId: finalProjectAssetContentIdV1(bytes),
  };
}

function stylesheet(logicalPath: string, css: string) {
  return { logicalPath, css };
}

function rewrite(input: Parameters<typeof rewriteFrozenAssets>[0]) {
  return rewriteFrozenAssets(input);
}

function honest(
  css: string,
  assets: Parameters<typeof asset> extends never ? never : ReturnType<typeof asset>[],
) {
  return rewrite({
    compileInputId: COMPILE_INPUT_ID,
    stylesheets: [stylesheet("style.css", css)],
    assets,
  });
}

describe("style frozen asset rewrite", () => {
  test("rewrites nested importer-relative png url to compile-input plus content hash", () => {
    const result = rewrite({
      compileInputId: COMPILE_INPUT_ID,
      stylesheets: [
        stylesheet("style.css", '@import "./nested/theme.css";'),
        stylesheet("nested/theme.css", `.card { background: url("./bg.png"); }`),
      ],
      assets: [asset("nested/bg.png", PNG, "image/png")],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const route = routeOf(PNG);
    expect(route).toBe(
      `/__karst/style/${COMPILE_INPUT_ID}/${finalProjectAssetContentIdV1(PNG).slice("pa1_b3:".length)}`,
    );
    const nested = result.stylesheets.find((file) => file.logicalPath === "nested/theme.css");
    expect(nested?.css).toContain(route);
    expect(nested?.css).not.toContain("./bg.png");
    expect(nested?.css).not.toContain("StyleArtifactId");
    expect(JSON.stringify(result)).not.toContain("StyleArtifactId");
    expect(result.assets).toEqual([
      expect.objectContaining({
        logicalPath: "nested/bg.png",
        contentId: finalProjectAssetContentIdV1(PNG),
        byteLength: PNG.byteLength,
        mimeType: "image/png",
        route,
        trustClass: "open-workspace",
      }),
    ]);
    // The rewrite names the asset by its project content id and carries no bytes.
    expect(result.assets[0]).not.toHaveProperty("bytes");
  });

  test("keeps fragments local on rewritten and fragment-only urls", () => {
    const result = rewrite({
      compileInputId: COMPILE_INPUT_ID,
      stylesheets: [
        stylesheet(
          "style.css",
          [
            `.a { background: url("./bg.png#icon"); }`,
            `.b { mask: url(#mask); }`,
            `.c { mask: url("#clip"); }`,
          ].join("\n"),
        ),
      ],
      assets: [asset("bg.png", PNG, "image/png")],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const route = routeOf(PNG);
    expect(result.stylesheets[0]?.css).toContain(`${route}#icon`);
    expect(result.stylesheets[0]?.css).toMatch(/url\(\s*#mask\s*\)|url\("#mask"\)|url\('#mask'\)/);
    expect(result.stylesheets[0]?.css).toContain("#clip");
    const artifactId = styleArtifactIdOf({
      css: result.stylesheets[0]!.css,
      assets: [
        {
          logicalPath: "bg.png",
          contentId: hashCanonicalId("b3:", PNG),
          byteLength: PNG.byteLength,
          mimeType: "image/png",
        },
      ],
      urlRewritePolicy: { version: "style-url-rewrite-v1" },
    });
    expect(result.stylesheets[0]?.css).not.toContain(artifactId);
    expect(route).not.toContain(artifactId);
    expect(route).not.toContain(artifactId.slice("b3:".length));
  });

  test("admits distinct png and jpeg bytes and rewrites image-set plus font-face", () => {
    const jpeg = JPEG;
    const pngA = PNG;
    const pngB = Uint8Array.from([...PNG, 0x00]);
    const result = rewrite({
      compileInputId: COMPILE_INPUT_ID,
      stylesheets: [
        stylesheet(
          "style.css",
          [
            `:root { --logo: url("./logo.png"); }`,
            `.hero { background-image: image-set(url("./a.png") 1x, url("./b.jpg") 2x); }`,
            `@font-face { font-family: X; src: url("./type.woff2") format("woff2"); }`,
            `@supports (background: url("./logo.png")) { .ok { color: red; } }`,
          ].join("\n"),
        ),
      ],
      assets: [
        asset("logo.png", pngA, "image/png"),
        asset("a.png", pngB, "image/png"),
        asset("b.jpg", jpeg, "image/jpeg"),
        asset("type.woff2", WOFF2, "font/woff2"),
      ],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const css = result.stylesheets[0]!.css;
    expect(css).toContain(routeOf(pngA));
    expect(css).toContain(routeOf(pngB));
    expect(css).toContain(routeOf(jpeg));
    expect(css).toContain(routeOf(WOFF2));
    expect(css).not.toContain("./logo.png");
    expect(css).not.toContain("./a.png");
    expect(css).not.toContain("./b.jpg");
    expect(css).not.toContain("./type.woff2");
  });

  test("admits woff and woff2 from container headers, not extensions", () => {
    const woff = fontContainer("wOFF", 4);
    const result = honest(
      `@font-face { src: url("./pack.bin"); } .x { src: url("./other.dat"); }`,
      [asset("pack.bin", woff, "font/woff"), asset("other.dat", WOFF2, "font/woff2")],
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.assets.map((row) => row.mimeType).sort()).toEqual(["font/woff", "font/woff2"]);
  });

  test.each([
    ["open-workspace", "open-workspace" as const],
    ["pinned-package", "pinned-package" as const],
    ["catalog-owned", "catalog-owned" as const],
  ])("applies the same MIME roster to %s assets", (_label, trustClass) => {
    const admitted = honest(`.ok { background: url("./bg.png"); }`, [
      asset("bg.png", PNG, "image/png", trustClass),
    ]);
    expect(admitted.ok).toBe(true);
    if (!admitted.ok) return;
    expect(admitted.assets[0]?.trustClass).toBe(trustClass);

    const svg = utf8.encode(`<svg xmlns="http://www.w3.org/2000/svg"></svg>`);
    const refused = honest(`.bad { background: url("./icon.svg"); }`, [
      asset("icon.svg", svg, "image/svg+xml", trustClass),
    ]);
    expect(refused.ok).toBe(false);
    if (refused.ok) return;
    expect(refused.diagnostics[0]).toMatchObject({
      code: "KST_STYLE_ASSET_LIMIT_EXCEEDED",
      repair: {
        id: "reduce-style-input",
        params: expect.objectContaining({ resource: "asset-mime" }),
      },
    });
  });

  test("refuses SVG without sanitization even when declared as png or given a png extension", () => {
    const svg = utf8.encode(
      `<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>`,
    );
    const declaredSvg = honest(`.a { background: url("./x.png"); }`, [
      asset("x.png", svg, "image/svg+xml"),
    ]);
    expect(declaredSvg.ok).toBe(false);
    if (!declaredSvg.ok) {
      expect(declaredSvg.diagnostics[0]?.code).toBe("KST_STYLE_ASSET_LIMIT_EXCEEDED");
    }

    const declaredPng = honest(`.a { background: url("./safe.png"); }`, [
      asset("safe.png", svg, "image/png"),
    ]);
    expect(declaredPng.ok).toBe(false);
    if (!declaredPng.ok) {
      expect(declaredPng.diagnostics[0]?.code).toBe("KST_STYLE_ASSET_LIMIT_EXCEEDED");
      expect(declaredPng.diagnostics[0]?.repair.params).toEqual(
        expect.objectContaining({
          resource: "asset-mime",
          actual: expect.stringMatching(/svg|xml|text/i),
        }),
      );
    }
  });

  test.each([
    ["gif", Uint8Array.from([...utf8.encode("GIF89a"), 0, 0, 0, 0, 0, 0]), "image/gif"],
    [
      "webp",
      Uint8Array.from([...utf8.encode("RIFF"), 0, 0, 0, 0, ...utf8.encode("WEBP")]),
      "image/webp",
    ],
    [
      "avif",
      Uint8Array.from([
        0x00,
        0x00,
        0x00,
        0x1c,
        ...utf8.encode("ftyp"),
        ...utf8.encode("avif"),
        0x00,
        0x00,
        0x00,
        0x00,
        ...utf8.encode("avifmif1miaf"),
      ]),
      "image/avif",
    ],
    ["html", utf8.encode("<!DOCTYPE html><img src=x>"), "text/html"],
    ["xml", utf8.encode(`<?xml version="1.0"?><doc/>`), "application/xml"],
    ["javascript", utf8.encode("console.log(1)"), "text/javascript"],
    ["octet-stream", Uint8Array.of(0x00, 0x01, 0x02, 0x03), "application/octet-stream"],
    ["unknown", Uint8Array.of(0xde, 0xad, 0xbe, 0xef), "application/x-unknown"],
  ])(
    "refuses unlisted %s with KST_STYLE_ASSET_LIMIT_EXCEEDED and does not read the extension",
    (_label, bytes, mimeType) => {
      const result = honest(`.a { background: url("./asset.png"); }`, [
        asset("asset.png", bytes, mimeType),
      ]);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.diagnostics[0]).toMatchObject({
          code: "KST_STYLE_ASSET_LIMIT_EXCEEDED",
          fault: "user",
          repair: {
            id: "reduce-style-input",
            params: expect.objectContaining({ resource: "asset-mime" }),
          },
        });
      }
    },
  );

  test("refuses declared jpeg for png bytes and declared png for jpeg bytes", () => {
    const pngAsJpeg = honest(`.a { background: url("./x.jpeg"); }`, [
      asset("x.jpeg", PNG, "image/jpeg"),
    ]);
    expect(pngAsJpeg.ok).toBe(false);
    if (!pngAsJpeg.ok) {
      expect(pngAsJpeg.diagnostics[0]?.code).toBe("KST_STYLE_ASSET_LIMIT_EXCEEDED");
      expect(pngAsJpeg.diagnostics[0]?.repair.params).toEqual(
        expect.objectContaining({
          resource: "asset-mime",
          limit: "image/jpeg",
          actual: "image/png",
        }),
      );
    }

    const jpegAsPng = honest(`.a { background: url("./x.png"); }`, [
      asset("x.png", JPEG, "image/png"),
    ]);
    expect(jpegAsPng.ok).toBe(false);
    if (!jpegAsPng.ok) {
      expect(jpegAsPng.diagnostics[0]?.repair.params).toEqual(
        expect.objectContaining({
          resource: "asset-mime",
          limit: "image/png",
          actual: "image/jpeg",
        }),
      );
    }
  });

  test("does not infer MIME from a .gif path when bytes and declared type are png", () => {
    const result = honest(`.a { background: url("./icon.gif"); }`, [
      asset("icon.gif", PNG, "image/png"),
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.assets[0]?.mimeType).toBe("image/png");
  });

  test("refuses woff length-mismatch and reserved-field containers", () => {
    const wrongLength = fontContainer("wOFF");
    wrongLength[11] = 99;
    const reserved = fontContainer("wOFF", 0, 1);
    for (const bytes of [wrongLength, reserved]) {
      const result = honest(`@font-face { src: url("./a.woff"); }`, [
        asset("a.woff", bytes, "font/woff"),
      ]);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.diagnostics[0]?.code).toBe("KST_STYLE_ASSET_LIMIT_EXCEEDED");
    }
  });

  test("validates detached copies so later mutation cannot change admission", () => {
    const bytes = new Uint8Array(PNG);
    const result = honest(`.a { background: url("./bg.png"); }`, [
      asset("bg.png", bytes, "image/png"),
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    bytes[0] = 0x00;
    expect(result.assets[0]!.contentId).toBe(finalProjectAssetContentIdV1(PNG));
  });

  test("refuses a missing frozen asset with KST_STYLE_ASSET_MISSING", () => {
    const result = honest(`.a { background: url("./missing.png"); }`, []);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.diagnostics[0]).toMatchObject({
        code: "KST_STYLE_ASSET_MISSING",
        repair: { id: "add-style-asset", params: { logicalPath: "missing.png" } },
      });
    }
  });

  test("normalizes overlong CSS hex escapes and continues the coded rewrite path", () => {
    const result = honest(`.a { background: url("./x\\110000.png"); }`, []);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.diagnostics[0]).toMatchObject({
        code: "KST_STYLE_ASSET_MISSING",
        repair: { id: "add-style-asset", params: { logicalPath: "x\uFFFD.png" } },
      });
    }
  });

  test("refuses traversal and public-root urls with KST_STYLE_ASSET_URL_ESCAPE", () => {
    const traversal = honest(`.a { background: url("../../secret.png"); }`, [
      asset("secret.png", PNG, "image/png"),
    ]);
    expect(traversal.ok).toBe(false);
    if (!traversal.ok) {
      expect(traversal.diagnostics[0]).toMatchObject({
        code: "KST_STYLE_ASSET_URL_ESCAPE",
        repair: { id: "use-relative-asset-url", params: { url: "../../secret.png" } },
      });
    }

    const publicRoot = honest(`.a { background: url("/public/bg.png"); }`, [
      asset("public/bg.png", PNG, "image/png"),
    ]);
    expect(publicRoot.ok).toBe(false);
    if (!publicRoot.ok) {
      expect(publicRoot.diagnostics[0]).toMatchObject({
        code: "KST_STYLE_ASSET_URL_ESCAPE",
        repair: { id: "use-relative-asset-url", params: { url: "/public/bg.png" } },
      });
    }
  });

  test("refuses same bytes at distinct paths with KST_STYLE_ASSET_DUPLICATE_BYTES", () => {
    const result = rewrite({
      compileInputId: COMPILE_INPUT_ID,
      stylesheets: [stylesheet("style.css", `.a { background: url("./a.png"), url("./b.png"); }`)],
      assets: [asset("a.png", PNG, "image/png"), asset("b.png", PNG, "image/png")],
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.diagnostics[0]).toMatchObject({
        code: "KST_STYLE_ASSET_DUPLICATE_BYTES",
        repair: {
          id: "disambiguate-style-asset",
          params: { paths: expect.arrayContaining(["a.png", "b.png"]) },
        },
      });
    }
  });

  test("refuses asset-byte and asset-count envelopes with KST_STYLE_ASSET_LIMIT_EXCEEDED", () => {
    const overBytes = rewrite({
      compileInputId: COMPILE_INPUT_ID,
      stylesheets: [stylesheet("style.css", `.a { background: url("./bg.png"); }`)],
      assets: [asset("bg.png", PNG, "image/png")],
      limits: { assetCount: 4, assetBytes: 4 },
    });
    expect(overBytes.ok).toBe(false);
    if (!overBytes.ok) {
      expect(overBytes.diagnostics[0]).toMatchObject({
        code: "KST_STYLE_ASSET_LIMIT_EXCEEDED",
        repair: {
          id: "reduce-style-input",
          params: { resource: "asset-bytes", limit: 4, actual: PNG.byteLength },
        },
      });
    }

    const overCount = rewrite({
      compileInputId: COMPILE_INPUT_ID,
      stylesheets: [stylesheet("style.css", `.a { background: url("./a.png"), url("./b.png"); }`)],
      assets: [asset("a.png", PNG, "image/png"), asset("b.png", JPEG, "image/jpeg")],
      limits: { assetCount: 1, assetBytes: 32_000_000 },
    });
    expect(overCount.ok).toBe(false);
    if (!overCount.ok) {
      expect(overCount.diagnostics[0]).toMatchObject({
        code: "KST_STYLE_ASSET_LIMIT_EXCEEDED",
        repair: {
          id: "reduce-style-input",
          params: { resource: "asset-count", limit: 1, actual: 2 },
        },
      });
    }
  });

  test("leaves remote and data urls for final-CSS inspection rather than rewriting them", () => {
    const result = honest(
      `.a { background: url(https://example.test/x.png); } .b { background: url(data:image/png;base64,AA); }`,
      [],
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.stylesheets[0]?.css).toContain("https://example.test/x.png");
    expect(result.stylesheets[0]?.css).toContain("data:image/png");
    expect(result.assets).toEqual([]);
  });

  test("the barrel keeps asset rewrite internal", () => {
    const barrel = readFileSync(path.join(PACKAGE_ROOT, "src/index.ts"), "utf8");
    expect(barrel).toContain("assets");
    expect(barrel).toContain("css-inspect");
    expect(barrel).toContain("collectCssResourceRefs");
    expect(barrel).not.toContain("rewriteFrozenAssets");
    expect(barrel).toContain("inspectFinalCss");
  });
});
