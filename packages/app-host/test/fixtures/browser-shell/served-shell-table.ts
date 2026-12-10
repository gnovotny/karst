/**
 * Anonymous asset-lane outcome table. Serving outcomes only. Mount is
 * prefix-open (`assets/`); publication grammar is a closed set — refusal
 * lives at publication. Anchors: KST_PREVIEW_ASSET_NOT_FOUND/KST_PREVIEW_ARTIFACT_INVALID, KST_ANONYMOUS_REQUEST_REFUSED.
 */

import {
  BROWSER_SHELL_PUBLICATION_FILES_V4 as IR_BROWSER_SHELL_PUBLICATION_FILES_V4,
} from "@karst/nf-core/browser-publication-v4";

/**
 * Where the artifact carrying (or not carrying) the asset came from. The ONLY
 * variable this leg moves.
 */
export type AssetProvenance =
  /** Hand-built in a test — `anonymousPerimeterArtifact()`. Landed today. */
  | "test-artifact"
  /** Derived and published by the ordinary production path. */
  | "production-artifact"
  /** No artifact is active at all. */
  | "none";

/** `landed` — the historical control. `s20b` — the cutover production subject. */
export type ShellFixtureAvailability = "landed" | "s20b";

export type ShellOutcome =
  | {
      /** `#writeAnonymousAsset`: 200 + decoded bytes. */
      readonly kind: "served";
      readonly status: 200;
      readonly cacheControl: "no-store";
      readonly contentTypeOptions: "nosniff";
      /** The strict CSP is attached to text/html ONLY. */
      readonly csp: boolean;
    }
  | {
      /** The uniform anonymous refusal — byte-identical across the whole set. */
      readonly kind: "refused";
      readonly status: 403;
      readonly envelope: "ANONYMOUS_REFUSAL_ENVELOPE";
      readonly cause: "asset-not-declared" | "pre-ready";
    }
  | {
      /** Refused at ADMISSION, so the bytes never reach the lane. */
      readonly kind: "admission-refused";
      readonly code: "KST_PREVIEW_ARTIFACT_INVALID";
      readonly reason: "content-type" | "asset-budget";
    }
  | {
      /** A method the served surface does not admit is a coded 405. */
      readonly kind: "method-refused";
      readonly status: 405;
      readonly code: "KST_HTTP_METHOD_NOT_ALLOWED";
      readonly repair: {
        readonly id: "use-admitted-method";
        readonly params: {
          readonly method: string;
          readonly admitted: "POST";
        };
      };
    };

export interface ServedShellFixture {
  readonly id: string;
  /** Request path as the host sees it — no leading slash; `""` is `GET /`. */
  readonly requestPath: string;
  readonly method: "GET" | "HEAD" | "POST" | "OPTIONS";
  readonly provenance: AssetProvenance;
  /** Whether the active artifact's `assets` declares this path. */
  readonly assetDeclared: boolean;
  readonly contentType?:
    | "text/html"
    | "text/css"
    | "text/javascript"
    | "application/json"
    | "image/svg+xml"
    | "font/woff2";
  readonly expected: ShellOutcome;
  readonly availability: ShellFixtureAvailability;
  /** For `landed` rows: the test that already proves it. Empty for `s20b` rows. */
  readonly provenSince: string;
  readonly note: string;
}

function contentTypeForProductionAsset(
  storageKey: string,
): NonNullable<ServedShellFixture["contentType"]> {
  if (storageKey === "index.html") return "text/html";
  if (storageKey.endsWith(".js")) return "text/javascript";
  if (storageKey.endsWith(".css")) return "text/css";
  if (storageKey.endsWith(".json")) return "application/json";
  throw new Error(`publisher table carries an unsupported shell asset: ${storageKey}`);
}

/**
 * Server-host derives its executable fixture rows from IR's selected v4
 * publication vocabulary. Local-app and launcher consume the same authority;
 * no package reaches through another package's adapter implementation.
 */
export const SERVER_HOST_PUBLICATION_FILES_V4 =
  IR_BROWSER_SHELL_PUBLICATION_FILES_V4;

const PRODUCTION_SHELL_ROWS: readonly ServedShellFixture[] = Object.freeze(
  SERVER_HOST_PUBLICATION_FILES_V4.map((file) => Object.freeze({
    id: `production-artifact-serves-${file.storageKey.replaceAll(/[^a-z0-9]+/g, "-")}`,
    requestPath: file.servedPath === "/" ? "" : file.servedPath.slice(1),
    method: "GET" as const,
    provenance: "production-artifact" as const,
    assetDeclared: true,
    contentType: contentTypeForProductionAsset(file.storageKey),
    expected: {
      kind: "served" as const,
      status: 200 as const,
      cacheControl: "no-store" as const,
      contentTypeOptions: "nosniff" as const,
      csp: file.role === "initial-html",
    },
    availability: "s20b" as const,
    provenSince: "",
    note:
      "Mirrors the selected v4 publisher table; the variable content-addressed stylesheet is discovered through assets/catalog.json by the executing corpus.",
  })),
);

export const SERVED_SHELL_TABLE: readonly ServedShellFixture[] = Object.freeze([
  // ---- LANDED: the lane already does all of this ----------------------------
  {
    id: "test-artifact-serves-index-html",
    requestPath: "",
    method: "GET",
    provenance: "test-artifact",
    assetDeclared: true,
    contentType: "text/html",
    expected: { kind: "served", status: 200, cacheControl: "no-store", contentTypeOptions: "nosniff", csp: true },
    availability: "landed",
    provenSince: "anonymous-perimeter-host.test.ts — 'serves declared assets with preview disabled and the strict HTML CSP'",
    note: "Proves the serving half is NOT this leg's work. `\"\"` maps to index.html and the strict CSP is attached because the content type is text/html.",
  },
  {
    id: "test-artifact-serves-module",
    requestPath: "assets/app.js",
    method: "GET",
    provenance: "test-artifact",
    assetDeclared: true,
    contentType: "text/javascript",
    expected: { kind: "served", status: 200, cacheControl: "no-store", contentTypeOptions: "nosniff", csp: false },
    availability: "landed",
    provenSince: "anonymous-perimeter-host.test.ts — same test, second fetch",
    note: "An EXTERNAL same-origin ES module, which `script-src 'self'` permits. This is why finding 9 is a constraint on the shell's SHAPE, not a blocker.",
  },
  {
    id: "no-shell-declared-refuses",
    requestPath: "",
    method: "GET",
    provenance: "production-artifact",
    assetDeclared: false,
    expected: { kind: "refused", status: 403, envelope: "ANONYMOUS_REFUSAL_ENVELOPE", cause: "asset-not-declared" },
    availability: "landed",
    provenSince: "T0 2026-07-28 — ci-local v01-live, anonymous-perimeter.live.test.ts 4/4",
    note: "THE BEFORE PICTURE. Today's production artifact is assets-free, `#findAsset` misses, and the classifier refuses on assetDeclared:false.",
  },
  {
    id: "undeclared-asset-refuses",
    requestPath: "assets/not-published.js",
    method: "GET",
    provenance: "production-artifact",
    assetDeclared: false,
    expected: { kind: "refused", status: 403, envelope: "ANONYMOUS_REFUSAL_ENVELOPE", cause: "asset-not-declared" },
    availability: "landed",
    provenSince: "T0 2026-07-28 — the mount is prefix-open, so this reaches the lane",
    note: "Refused by DECLARATION, not by routing. Must stay true after the shell lands, or the widened grammar has become a filter.",
  },
  {
    id: "pre-ready-refuses",
    requestPath: "",
    method: "GET",
    provenance: "none",
    assetDeclared: false,
    expected: { kind: "refused", status: 403, envelope: "ANONYMOUS_REFUSAL_ENVELOPE", cause: "pre-ready" },
    availability: "landed",
    provenSince: "anonymous-perimeter-host.test.ts — the six D2 refusal categories are byte- and header-set-identical",
    note: "`#serving.pin()` throws with no active version and the pre-ready classifier answers the SAME envelope. A served shell must not make this distinguishable.",
  },

  // ---- fixed selected-v4 rows derive from the shared authority --------
  ...PRODUCTION_SHELL_ROWS,
  {
    id: "font-content-type-refused-at-admission",
    requestPath: "assets/shell.woff2",
    method: "GET",
    provenance: "production-artifact",
    assetDeclared: true,
    contentType: "font/woff2",
    expected: { kind: "admission-refused", code: "KST_PREVIEW_ARTIFACT_INVALID", reason: "content-type" },
    availability: "s20b",
    provenSince: "",
    note: "ALLOWED_CONTENT_TYPES is exactly five (artifact.ts:337-343). A shell that needs a font is a scope change to argue for, not a widening to slip in.",
  },
  {
    id: "over-budget-shell-refused-at-admission",
    requestPath: "assets/shell.js",
    method: "GET",
    provenance: "production-artifact",
    assetDeclared: true,
    contentType: "text/javascript",
    expected: { kind: "admission-refused", code: "KST_PREVIEW_ARTIFACT_INVALID", reason: "asset-budget" },
    availability: "s20b",
    provenSince: "",
    note: "The 16 MiB total decoded-asset budget admits interpreted units and shared libraries while retaining a coded KST_PREVIEW_ARTIFACT_INVALID refusal above the boundary.",
  },
  {
    id: "non-get-on-asset-mount",
    requestPath: "",
    method: "OPTIONS",
    provenance: "production-artifact",
    assetDeclared: true,
    expected: {
      kind: "method-refused",
      status: 405,
      code: "KST_HTTP_METHOD_NOT_ALLOWED",
      repair: {
        id: "use-admitted-method",
        params: { method: "OPTIONS", admitted: "POST" },
      },
    },
    availability: "s20b",
    provenSince: "",
    note: "The gate stays in place and OPTIONS receives the coded, path-independent KST_HTTP_METHOD_NOT_ALLOWED refusal.",
  },
]);

/** The rows whose expectation is already true — each must cite its proof. */
export const LANDED_SHELL_ROWS: readonly ServedShellFixture[] = Object.freeze(
  SERVED_SHELL_TABLE.filter((row) => row.availability === "landed"),
);

/** The rows this leg owes. */
export const OWED_SHELL_ROWS: readonly ServedShellFixture[] = Object.freeze(
  SERVED_SHELL_TABLE.filter((row) => row.availability === "s20b"),
);
