/**
 * The installed CSS a starter project imports, admitted as the installed authority admits it:
 * `karst/catalog/theme.css` and its `tw-animate-css` import resolve as package CSS exports.
 */
import { hashCanonicalId } from "@karst/crypto";

import { CATALOG_CANDIDATE_STYLE_CONTRACT } from "../src/catalog-style-contract-value";
import { mintPinnedColdStyleAdmittedManifest } from "../src/cold-style-runtime-internal";

const E = new TextEncoder();
const sheet = CATALOG_CANDIDATE_STYLE_CONTRACT.stylesheet;

export const STARTER_APP_CSS = '@import "tailwindcss";\n@import "karst/catalog/theme.css";\n';
/** The starter stylesheet with the theme inlined, for stock Tailwind builds. */
export const STARTER_THEME_INLINE_CSS = `@import "tailwindcss";\n${sheet.theme.css}`;
/** Stock-build stylesheets the theme imports, keyed by specifier. */
export const STOCK_PACKAGE_CSS: Readonly<Record<string, string>> = Object.freeze({
  "karst/catalog/theme.css": sheet.theme.css,
  "tw-animate-css": sheet.twAnimate.css,
});

function stylesheet(logicalPath: string, css: string) {
  const bytes = E.encode(css);
  return {
    logicalPath,
    bytes,
    byteLength: bytes.byteLength,
    contentId: hashCanonicalId("b3:", bytes) as `b3:${string}`,
    resolutionKind: "package" as const,
    trustClass: "pinned-package" as const,
  };
}

const minted = mintPinnedColdStyleAdmittedManifest({
  stylesheets: [
    stylesheet("karst/dist/catalog/theme.css", sheet.theme.css),
    stylesheet("tw-animate-css/dist/tw-animate.css", sheet.twAnimate.css),
  ],
  edges: [],
  assets: [],
  scannerDocuments: [],
  packageCssExports: [
    { specifier: "karst/catalog/theme.css", logicalPath: "karst/dist/catalog/theme.css" },
    { specifier: "tw-animate-css", logicalPath: "tw-animate-css/dist/tw-animate.css" },
  ],
});
if (minted.kind !== "admitted") throw new Error(JSON.stringify(minted.diagnostics));
export const CATALOG_THEME_ADMITTED_MANIFEST = minted.manifest;
