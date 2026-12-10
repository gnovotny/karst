import { testApplicationDatabasePortForClient } from "./fixtures/application-database-port.js";
import type { PgClient } from "../src/write-stage.js";
import { CANONICAL_DIGEST_HEX_LENGTH, hashCanonicalId } from "@karst/crypto";
/**
 * Preview URL unit shells.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Signature } from "@karst/nf-effects";
import { normalizeSource } from "@karst/nf-transform/normalize-source";
import { PROJECT_ASSET_LIMITS_V2 } from "@karst/nf-transform/project-asset-roster";
import { encodeToString, NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";
import { clientModuleUrl } from "@karst/atlas";
import { FsArtifactStore } from "@karst/app-host";
import {
  admitPreviewArtifact,
  type ArtifactAdmissionFailure,
  type AssetEntry,
  type VersionArtifact,
} from "../src/artifact.js";
import { ServerHost, type HostConfig } from "../src/host.js";
import { nativeModuleFields, nativeModuleProjection } from "./fixtures/native-module.js";
import { TEST_EMITTER_ABI } from "./fixtures/test-emitter-abi.js";

const sig = (name: string): Signature => ({ name, effects: [] });

const PATH_OK = "index.html";
const PATH_NESTED = "assets/app.mjs";

// Activation prebuilds every executor cache before the exact ReleaseImageId is
// selected. Keep the shared preview artifact executable instead of relying on
// asset-only tests never to decode its NF bytes.
const BASE_MODULE = await normalizeSource("function list() { return null; }", {
  catalogRecords: NO_CATALOG_RECORDS_V1,
});
const BASE_LIST_NODE_ID = (() => {
  const node = BASE_MODULE.children.find(
    (candidate) => candidate.kind === "FuncDecl" && candidate.atoms[0] === "list",
  );
  if (node === undefined) {
    throw new Error("preview fixture list FuncDecl missing");
  }
  return node.id;
})();
const BASE_NF_PROTO = new TextEncoder().encode(encodeToString(BASE_MODULE));

/** Closed contentType union values that admit. */
const ALLOWED_TYPES: readonly AssetEntry["contentType"][] = [
  "text/html",
  "text/css",
  "text/javascript",
  "application/json",
  "image/svg+xml",
  "image/png",
  "image/jpeg",
  "font/woff",
  "font/woff2",
];

function contentIdOf(bytes: Uint8Array): `b3:${string}` {
  return hashCanonicalId("b3:", bytes);
}

function asset(
  path: string,
  body: string | Uint8Array,
  contentType: AssetEntry["contentType"] = "text/html",
  contentIdOverride?: `b3:${string}`,
): AssetEntry {
  const bytes = typeof body === "string" ? Buffer.from(body, "utf8") : Buffer.from(body);
  return {
    path,
    contentType,
    bytesBase64: bytes.toString("base64"),
    contentId: contentIdOverride ?? contentIdOf(bytes),
  };
}

function baseArtifact(overrides: Partial<VersionArtifact> = {}): VersionArtifact {
  return {
    v: "blake3-preview-test",
    tenantId: "tenant-preview",
    emitterAbi: TEST_EMITTER_ABI,
    routes: [
      {
        path: "tasks:list",
        handler: { kind: "module", module: "app/main.js", export: "list", id: BASE_LIST_NODE_ID },
        envelope: sig("tasks:list"),
        params: [],
        projectionVersion: 1,
      },
    ],
    ...nativeModuleFields("export function list() { return null; }", ["list"], "app/main.js"),
    residue: [],
    nfProto: BASE_NF_PROTO,
    ...overrides,
  };
}

function failuresFor(
  v: VersionArtifact,
  pred: (f: ArtifactAdmissionFailure) => boolean,
): readonly ArtifactAdmissionFailure[] {
  return admitPreviewArtifact(v).filter(pred);
}

describe("preview-url — artifact admission and schema", () => {
  describe("asset-entry path grammar", () => {
    const badPaths: readonly { path: string; note: string }[] = [
      { path: "..", note: "dot-dot segment" },
      { path: "../evil", note: "leading .." },
      { path: "a/../b", note: "embedded .." },
      { path: "/index.html", note: "leading slash" },
      { path: "", note: "empty" },
      { path: "foo//bar", note: "empty segment" },
      { path: "Index.html", note: "uppercase" },
      { path: "my file.html", note: "space" },
      { path: "assets/App.mjs", note: "uppercase in nested segment" },
      { path: ".hidden", note: "leading dot (must start [a-z0-9])" },
      { path: "_x", note: "leading underscore" },
    ];

    it.each(badPaths)("path-grammar refuses $note ($path)", ({ path }) => {
      const v = baseArtifact({ assets: [asset(path, "x")] });
      const fails = failuresFor(
        v,
        (f) =>
          "repair" in f &&
          f.repair.id === "fix-preview-asset" &&
          f.repair.params.reason === "path-grammar",
      );
      expect(fails.length).toBeGreaterThanOrEqual(1);
      expect(fails[0]).toMatchObject({
        code: "KST_PREVIEW_ARTIFACT_INVALID",
        fault: "system",
        repair: { id: "fix-preview-asset", params: { path, reason: "path-grammar" } },
      });
    });

    const goodPaths = [
      PATH_OK,
      PATH_NESTED,
      "a",
      "z9._-x",
      "assets/app-1.mjs",
      "x/y/z.css",
      `__karst/style/sci2_b3:${"a".repeat(32)}/${"b".repeat(32)}`,
    ];

    it.each(goodPaths)("accepts exact-match key %s", (path) => {
      const v = baseArtifact({ assets: [asset(path, "ok", "text/css")] });
      expect(admitPreviewArtifact(v)).toEqual([]);
    });

    it("refuses a colon in the asset path through admitPreviewArtifact (lane URLs use a dash)", () => {
      // ASSET_PATH_RE has no colon. clientModuleUrl rewrites b3:<hex> → /m/b3-<hex>.js
      // so admitPreviewArtifact can accept the served path. Checking only
      // assertPathSegment / normalizedAssetReference would miss this refusal.
      const path = `m/b3:${"a".repeat(CANONICAL_DIGEST_HEX_LENGTH)}.js`;
      const v = baseArtifact({ assets: [asset(path, "export {}\n", "text/javascript")] });
      const fails = failuresFor(
        v,
        (f) =>
          "repair" in f &&
          f.repair.id === "fix-preview-asset" &&
          f.repair.params.reason === "path-grammar",
      );
      expect(fails).toEqual([
        {
          code: "KST_PREVIEW_ARTIFACT_INVALID",
          fault: "system",
          message: expect.any(String),
          repair: { id: "fix-preview-asset", params: { path, reason: "path-grammar" } },
        },
      ]);
    });

    it("admits the dashed lane-module path that clientModuleUrl produces", () => {
      const path = `m/b3-${"a".repeat(CANONICAL_DIGEST_HEX_LENGTH)}.js`;
      const v = baseArtifact({ assets: [asset(path, "export {}\n", "text/javascript")] });
      expect(admitPreviewArtifact(v)).toEqual([]);
    });
  });

  describe("asset-entry duplicate path", () => {
    it("refuses with fix-preview-asset {reason: duplicate}", () => {
      const a = asset(PATH_OK, "one");
      const b = asset(PATH_OK, "two");
      const v = baseArtifact({ assets: [a, b] });
      const fails = failuresFor(
        v,
        (f) =>
          "repair" in f &&
          f.repair.id === "fix-preview-asset" &&
          f.repair.params.reason === "duplicate",
      );
      expect(fails).toEqual([
        {
          code: "KST_PREVIEW_ARTIFACT_INVALID",
          fault: "system",
          message: expect.any(String),
          repair: { id: "fix-preview-asset", params: { path: PATH_OK, reason: "duplicate" } },
        },
      ]);
    });
  });

  describe("asset-entry content-id-mismatch", () => {
    it("refuses when contentId ≠ decoded bytesBase64", () => {
      const a = asset(PATH_OK, "hello", "text/html", `b3:${"0".repeat(32)}`);
      const v = baseArtifact({ assets: [a] });
      const fails = failuresFor(
        v,
        (f) =>
          "repair" in f &&
          f.repair.id === "fix-preview-asset" &&
          f.repair.params.reason === "content-id-mismatch",
      );
      expect(fails).toHaveLength(1);
      expect(fails[0]).toMatchObject({
        code: "KST_PREVIEW_ARTIFACT_INVALID",
        fault: "system",
        repair: {
          id: "fix-preview-asset",
          params: { path: PATH_OK, reason: "content-id-mismatch" },
        },
      });
    });
  });

  describe("asset-entry content-type", () => {
    it.each(ALLOWED_TYPES)("admits closed-union type %s", (contentType) => {
      const v = baseArtifact({ assets: [asset(PATH_OK, "body", contentType)] });
      expect(admitPreviewArtifact(v)).toEqual([]);
    });

    it("refuses values outside the closed union", () => {
      const bad = {
        path: PATH_OK,
        contentType: "application/octet-stream",
        bytesBase64: Buffer.from("x").toString("base64"),
        contentId: contentIdOf(Buffer.from("x")),
      } as unknown as AssetEntry;
      const v = baseArtifact({ assets: [bad] });
      const fails = failuresFor(
        v,
        (f) =>
          "repair" in f &&
          f.repair.id === "fix-preview-asset" &&
          f.repair.params.reason === "content-type",
      );
      expect(fails).toHaveLength(1);
      expect(fails[0]).toMatchObject({
        code: "KST_PREVIEW_ARTIFACT_INVALID",
        fault: "system",
        repair: { id: "fix-preview-asset", params: { path: PATH_OK, reason: "content-type" } },
      });
    });
  });

  describe("asset-entry size-budget", () => {
    it("admits the interpreted dogfood payload that exceeded the former 4 MiB limit", () => {
      const v = baseArtifact({
        assets: [asset("app.json", Buffer.alloc(4_323_312, 0x61), "application/json")],
      });
      expect(admitPreviewArtifact(v)).toEqual([]);
    });

    // Project assets take the project asset limit, so the image loads every `public/` the gate
    // admits; every other file shares 16 MiB. Each budget is two halves of one type.
    const project = (limit: number, extra: number) => [
      asset("project-assets/a.ogg", Buffer.alloc(limit / 2, 0x61), "audio/ogg"),
      asset("project-assets/b.glb", Buffer.alloc(limit / 2 + extra, 0x62), "model/gltf-binary"),
    ];
    const other = (limit: number, extra: number) => [
      asset("a.json", Buffer.alloc(limit / 2, 0x63), "application/json"),
      asset("b.json", Buffer.alloc(limit / 2 + extra, 0x64), "application/json"),
    ];
    const SIZE_BUDGETS = [
      ["project asset", PROJECT_ASSET_LIMITS_V2.bytes, project],
      ["non-project asset", 16 * 1024 * 1024, other],
    ] as const;

    it.each(SIZE_BUDGETS)("refuses %s bytes one byte over their budget", (label, limit, assets) => {
      const fails = failuresFor(
        baseArtifact({ assets: assets(limit, 1) }),
        (f) =>
          "repair" in f &&
          f.repair.id === "fix-preview-asset" &&
          f.repair.params.reason === "size-budget",
      );
      expect(fails).toEqual([
        expect.objectContaining({
          code: "KST_PREVIEW_ARTIFACT_INVALID",
          fault: "system",
          message: `total decoded ${label} bytes ${limit + 1} exceed the ${limit}-byte budget`,
        }),
      ]);
    });

    it("admits both budgets filled exactly at once", () => {
      const v = baseArtifact({
        assets: [...project(PROJECT_ASSET_LIMITS_V2.bytes, 0), ...other(16 * 1024 * 1024, 0)],
      });
      expect(admitPreviewArtifact(v)).toEqual([]);
    });
  });

  describe("assets-free artifact", () => {
    it("admits with empty failure list", () => {
      expect(admitPreviewArtifact(baseArtifact())).toEqual([]);
    });
  });

  describe("artifact JSON round-trip through FsArtifactStore", () => {
    let root: string;
    beforeEach(async () => {
      root = await mkdtemp(join(tmpdir(), "karst-preview-rt-"));
    });
    afterEach(async () => {
      await rm(root, { recursive: true, force: true });
    });

    it("preserves assets", async () => {
      const store = new FsArtifactStore(root);
      const body = Buffer.from("<html>hi</html>", "utf8");
      const a: VersionArtifact = baseArtifact({
        routes: [
          {
            path: "tasks:add",
            handler: { kind: "module", module: "t.js", export: "add", id: "add" },
            envelope: sig("tasks:add"),
            ...nativeModuleProjection(),
          },
        ],
        ...nativeModuleFields("export const add = () => {};", ["add"], "t.js"),
        assets: [
          {
            path: PATH_OK,
            contentType: "text/html",
            bytesBase64: body.toString("base64"),
            contentId: contentIdOf(body),
          },
          asset(PATH_NESTED, "export {}", "text/javascript"),
        ],
      });
      expect(admitPreviewArtifact(a)).toEqual([]);
      await store.publish(a);
      const got = await store.get(a.tenantId, a.v);
      expect(got.assets).toEqual(a.assets);
      // nfProto remains byte-preserved
      expect(Array.from(got.nfProto)).toEqual(Array.from(a.nfProto));
      expect(got).toEqual(a);
    });
  });

  describe("decoded-bytes fidelity", () => {
    it("decoded bytes of stored asset equal the published decode of bytesBase64", async () => {
      const root = await mkdtemp(join(tmpdir(), "karst-preview-bytes-"));
      try {
        const store = new FsArtifactStore(root);
        const raw = new Uint8Array([0, 1, 2, 250, 255, 10, 13]);
        const entry = asset(PATH_OK, raw, "application/json");
        const a = baseArtifact({
          assets: [entry],
          residue: [],
        });
        await store.publish(a);
        const got = await store.get(a.tenantId, a.v);
        expect(got.assets).toBeDefined();
        const round = got.assets![0]!;
        const decoded = Buffer.from(round.bytesBase64, "base64");
        expect(Array.from(decoded)).toEqual(Array.from(raw));
        expect(contentIdOf(decoded)).toBe(entry.contentId);
        expect(admitPreviewArtifact(got)).toEqual([]);
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    });
  });
});

/** Coded non-POST response (flag-off / non-asset-lane). */
const METHOD_REFUSAL = {
  ok: false as const,
  code: "KST_HTTP_METHOD_NOT_ALLOWED",
  fault: "user",
  repair: {
    id: "use-admitted-method",
    params: { method: "GET", admitted: "POST" },
  },
};

const CSP_HTML =
  "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src * data: blob:; frame-ancestors 'none'; base-uri 'none'";

const TENANT = "tenant-preview";
const TOKEN = "preview-test-bearer-0000";
const BUDGETS: HostConfig["budgets"] = {
  allocPerRequest: 0,
  residueDeadlineMs: 2000,
};

const STUB_PG: HostConfig["pg"] = {
  host: "127.0.0.1",
  port: 5432,
  user: "u",
  password: "p",
  database: "d",
};

const STUB_PG_CLIENT: PgClient = {
  async query() {
    return { rows: [] };
  },
};

describe("preview-url — GET asset lane", () => {
  let root: string;
  let store: FsArtifactStore;
  const openHosts: ServerHost[] = [];

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "karst-preview-lane-"));
    store = new FsArtifactStore(root);
  });

  afterEach(async () => {
    for (const h of openHosts.splice(0)) await h.close();
    await rm(root, { recursive: true, force: true });
  });

  function laneHost(artifactRoot: string, overrides: Partial<HostConfig>): ServerHost {
    return new ServerHost({
      tenantId: TENANT,
      artifactRoot,
      port: 0,
      pg: STUB_PG,
      authToken: TOKEN,
      budgets: BUDGETS,
      applicationDatabasePort: testApplicationDatabasePortForClient(STUB_PG_CLIENT),
      ...overrides,
    });
  }

  async function makeHost(overrides: Partial<HostConfig> = {}): Promise<ServerHost> {
    const host = laneHost(root, overrides);
    openHosts.push(host);
    await host.listen();
    return host;
  }

  // Read-only requests against the good artifact share one activated flag-on host.
  let goodRoot: string | undefined;
  let goodHostPromise: Promise<ServerHost> | undefined;
  function goodHost(): Promise<ServerHost> {
    goodHostPromise ??= (async () => {
      goodRoot = await mkdtemp(join(tmpdir(), "karst-preview-good-"));
      const artifact = baseArtifact({ v: "v-good", tenantId: TENANT, assets: goodAssets() });
      expect(admitPreviewArtifact(artifact)).toEqual([]);
      await new FsArtifactStore(goodRoot).publish(artifact);
      const host = laneHost(goodRoot, { previewEnabled: true });
      await host.listen();
      await host.activate(artifact.v);
      return host;
    })();
    return goodHostPromise;
  }

  afterAll(async () => {
    if (goodHostPromise !== undefined) await (await goodHostPromise).close();
    if (goodRoot !== undefined) await rm(goodRoot, { recursive: true, force: true });
  });

  async function http(
    port: number,
    method: string,
    path: string,
  ): Promise<{ status: number; headers: Headers; bodyText: string; bodyJson: unknown }> {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, { method });
    const bodyText = await res.text();
    let bodyJson: unknown = undefined;
    if (bodyText !== "") {
      try {
        bodyJson = JSON.parse(bodyText);
      } catch {
        bodyJson = undefined;
      }
    }
    return { status: res.status, headers: res.headers, bodyText, bodyJson };
  }

  function goodAssets(): AssetEntry[] {
    return [
      asset(PATH_OK, "<html>shell</html>", "text/html"),
      asset(PATH_NESTED, "export const x = 1;\n", "text/javascript"),
    ];
  }

  async function publishGood(v = "v-good"): Promise<VersionArtifact> {
    const a = baseArtifact({
      v,
      tenantId: TENANT,
      assets: goodAssets(),
    });
    expect(admitPreviewArtifact(a)).toEqual([]);
    await store.publish(a);
    return a;
  }

  async function publishBadAsset(v = "v-bad"): Promise<VersionArtifact> {
    const a = baseArtifact({
      v,
      tenantId: TENANT,
      assets: [
        ...goodAssets(),
        {
          ...asset("extra.html", "<html>x</html>", "text/html"),
          contentId: `b3:${"0".repeat(32)}`,
        },
      ],
    });
    expect(admitPreviewArtifact(a).some((f) => f.code === "KST_PREVIEW_ARTIFACT_INVALID")).toBe(
      true,
    );
    await store.publish(a);
    return a;
  }

  describe("flag-off byte-identity — GET /, /assets/x, arbitrary path, and /m/ answer exactly as today (status + body)", () => {
    // The four paths share one unactivated flag-off host.
    let flagOffRoot: string | undefined;
    let flagOffHostPromise: Promise<ServerHost> | undefined;
    function flagOffHost(): Promise<ServerHost> {
      flagOffHostPromise ??= (async () => {
        flagOffRoot = await mkdtemp(join(tmpdir(), "karst-preview-flag-off-"));
        const host = laneHost(flagOffRoot, { previewEnabled: false });
        await host.listen();
        return host;
      })();
      return flagOffHostPromise;
    }
    afterAll(async () => {
      if (flagOffHostPromise !== undefined) await (await flagOffHostPromise).close();
      if (flagOffRoot !== undefined) await rm(flagOffRoot, { recursive: true, force: true });
    });

    it.each([
      "/",
      "/assets/x",
      "/arbitrary",
      `/m/b3-${"a".repeat(CANONICAL_DIGEST_HEX_LENGTH)}.js`,
    ])("GET %s → 405 KST_HTTP_METHOD_NOT_ALLOWED (non-POST branch)", async (path) => {
      const host = await flagOffHost();
      const r = await http(host.port(), "GET", path);
      expect(r.status).toBe(405);
      expect(r.bodyJson).toEqual(METHOD_REFUSAL);
    });
  });

  describe("GET / serves pinned index.html with contentType, nosniff, no-store, and strict CSP on text/html", () => {
    it("serves index.html bytes and the full header set", async () => {
      const host = await goodHost();
      const r = await http(host.port(), "GET", "/");
      expect(r.status).toBe(200);
      expect(r.bodyText).toBe("<html>shell</html>");
      expect(r.headers.get("content-type")).toBe("text/html");
      expect(r.headers.get("x-content-type-options")).toBe("nosniff");
      expect(r.headers.get("cache-control")).toBe("no-store");
      expect(r.headers.get("content-security-policy")).toBe(CSP_HTML);
    });
  });

  describe("GET /assets/<path> exact map hit serves the asset with contentType, nosniff, no-store", () => {
    it("serves assets/app.mjs without CSP (non-html)", async () => {
      const host = await goodHost();
      const r = await http(host.port(), "GET", "/assets/app.mjs");
      expect(r.status).toBe(200);
      expect(r.bodyText).toBe("export const x = 1;\n");
      expect(r.headers.get("content-type")).toBe("text/javascript");
      expect(r.headers.get("x-content-type-options")).toBe("nosniff");
      expect(r.headers.get("cache-control")).toBe("no-store");
      expect(r.headers.get("content-security-policy")).toBeNull();
    });

    it.each([
      [
        "assets/logo.png",
        "image/png",
        Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a),
      ],
      ["assets/brand.woff", "font/woff", Uint8Array.of(0x77, 0x4f, 0x46, 0x46, 0, 1, 2, 3)],
    ] as const)(
      "serves %s with its admitted binary MIME and exact bytes",
      async (path, contentType, bytes) => {
        const artifact = baseArtifact({
          v: `v-${path.replaceAll("/", "-")}`,
          tenantId: TENANT,
          assets: [asset(path, bytes, contentType)],
        });
        await store.publish(artifact);
        const host = await makeHost({ previewEnabled: true });
        await host.activate(artifact.v);

        const response = await fetch(`http://127.0.0.1:${host.port()}/${path}`);
        expect(response.status).toBe(200);
        expect(response.headers.get("content-type")).toBe(contentType);
        expect(response.headers.get("x-content-type-options")).toBe("nosniff");
        expect(response.headers.get("cache-control")).toBe("no-store");
        expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
      },
    );
  });

  describe("HEAD / and HEAD /assets/<path> parity — same headers as GET, empty body", () => {
    it("HEAD / matches GET / headers with empty body", async () => {
      const host = await goodHost();
      const get = await http(host.port(), "GET", "/");
      const head = await http(host.port(), "HEAD", "/");
      expect(head.status).toBe(200);
      expect(head.bodyText).toBe("");
      expect(head.headers.get("content-type")).toBe(get.headers.get("content-type"));
      expect(head.headers.get("x-content-type-options")).toBe(
        get.headers.get("x-content-type-options"),
      );
      expect(head.headers.get("cache-control")).toBe(get.headers.get("cache-control"));
      expect(head.headers.get("content-security-policy")).toBe(
        get.headers.get("content-security-policy"),
      );
    });

    it("HEAD /assets/app.mjs matches GET headers with empty body", async () => {
      const host = await goodHost();
      const get = await http(host.port(), "GET", "/assets/app.mjs");
      const head = await http(host.port(), "HEAD", "/assets/app.mjs");
      expect(head.status).toBe(200);
      expect(head.bodyText).toBe("");
      expect(head.headers.get("content-type")).toBe(get.headers.get("content-type"));
      expect(head.headers.get("x-content-type-options")).toBe(
        get.headers.get("x-content-type-options"),
      );
      expect(head.headers.get("cache-control")).toBe(get.headers.get("cache-control"));
    });
  });

  describe("KST_PREVIEW_ASSET_NOT_FOUND 404 — miss (no artifact, no such asset, wrong method) carries fix-asset-path {path}", () => {
    it("no active version → 404 KST_PREVIEW_ASSET_NOT_FOUND for GET /", async () => {
      const host = await makeHost({ previewEnabled: true });
      const r = await http(host.port(), "GET", "/");
      expect(r.status).toBe(404);
      expect(r.bodyJson).toMatchObject({
        ok: false,
        code: "KST_PREVIEW_ASSET_NOT_FOUND",
        fault: "system",
        repair: { id: "fix-asset-path", params: { path: "index.html" } },
      });
    });

    it("unknown asset path → 404 KST_PREVIEW_ASSET_NOT_FOUND", async () => {
      const host = await goodHost();
      const r = await http(host.port(), "GET", "/assets/missing.css");
      expect(r.status).toBe(404);
      expect(r.bodyJson).toMatchObject({
        ok: false,
        code: "KST_PREVIEW_ASSET_NOT_FOUND",
        fault: "system",
        repair: { id: "fix-asset-path", params: { path: "assets/missing.css" } },
      });
    });

    it("wrong method on asset path → 404 KST_PREVIEW_ASSET_NOT_FOUND", async () => {
      const host = await goodHost();
      const r = await http(host.port(), "PUT", "/assets/app.mjs");
      expect(r.status).toBe(404);
      expect(r.bodyJson).toMatchObject({
        ok: false,
        code: "KST_PREVIEW_ASSET_NOT_FOUND",
        fault: "system",
        repair: { id: "fix-asset-path", params: { path: "assets/app.mjs" } },
      });
    });
  });

  describe("activation refuses KST_PREVIEW_ARTIFACT_INVALID artifact in both flag-on and flag-off states; active version survives refused swap", () => {
    it.each([true, false] as const)(
      "previewEnabled=%s — refuse bad swap; prior version stays active",
      async (previewEnabled) => {
        const good = await publishGood("v-good");
        const bad = await publishBadAsset("v-bad");
        const host = await makeHost({ previewEnabled });
        await host.activate(good.v);

        await expect(host.activate(bad.v)).rejects.toMatchObject({
          code: "KST_PREVIEW_ARTIFACT_INVALID",
          fault: "system",
          failures: expect.arrayContaining([
            expect.objectContaining({
              code: "KST_PREVIEW_ARTIFACT_INVALID",
              repair: expect.objectContaining({
                id: "fix-preview-asset",
                params: expect.objectContaining({ reason: "content-id-mismatch" }),
              }),
            }),
          ]),
        });

        // Active version survives: /health still reports the good pin.
        const health = await http(host.port(), "GET", "/health");
        expect(health.status).toBe(200);
        expect(health.bodyJson).toMatchObject({ ok: true, serving: good.v });

        if (previewEnabled) {
          // Serving still pins the good artifact's shell.
          const shell = await http(host.port(), "GET", "/");
          expect(shell.status).toBe(200);
          expect(shell.bodyText).toBe("<html>shell</html>");
        }
      },
    );
  });

  describe("GET /health is untouched and keeps priority over asset routes", () => {
    it("GET /health answers liveness even when preview is on and index.html is published", async () => {
      const host = await goodHost();
      const r = await http(host.port(), "GET", "/health");
      expect(r.status).toBe(200);
      expect(r.bodyJson).toEqual({ ok: true, tenantId: TENANT, serving: "v-good" });
      // And / still serves the shell (health did not steal the asset map).
      const shell = await http(host.port(), "GET", "/");
      expect(shell.status).toBe(200);
      expect(shell.bodyText).toBe("<html>shell</html>");
    });
  });

  describe("client modules", () => {
    async function clientModule(source: string): Promise<{
      bytes: Uint8Array;
      hash: string;
      url: string;
      map: Uint8Array;
      entry: AssetEntry;
    }> {
      const bytes = new TextEncoder().encode(source);
      const hash = hashCanonicalId("b3:", bytes);
      const url = clientModuleUrl(hash);
      expect(url).toMatch(new RegExp(`^/m/b3-[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}\\.js$`));
      return {
        bytes,
        hash,
        url,
        map: new Uint8Array(),
        entry: asset(clientModuleUrl(hash).slice(1), bytes, "text/javascript"),
      };
    }

    it("publish → get → GET is byte-identical and pins both cache headers together", async () => {
      const mod = await clientModule("export const cold = 1;\n");
      const html = asset(PATH_OK, "<html>shell</html>", "text/html");
      const a = baseArtifact({
        v: "v-lane",
        tenantId: TENANT,
        assets: [html, mod.entry],
      });
      expect(admitPreviewArtifact(a)).toEqual([]);
      await store.publish(a);
      const got = await store.get(a.tenantId, a.v);
      expect(got.assets).toEqual(a.assets);
      const decoded = Buffer.from(
        got.assets!.find((e) => e.path === mod.entry.path)!.bytesBase64,
        "base64",
      );
      expect(Array.from(decoded)).toEqual(Array.from(mod.bytes));

      const host = await makeHost({ previewEnabled: true });
      await host.activate(a.v);
      const lane = await http(host.port(), "GET", mod.url);
      expect(lane.status).toBe(200);
      expect(lane.bodyText).toBe("export const cold = 1;\n");
      expect(Array.from(new TextEncoder().encode(lane.bodyText))).toEqual(Array.from(mod.bytes));
      expect(lane.headers.get("content-type")).toBe("text/javascript");
      expect(lane.headers.get("x-content-type-options")).toBe("nosniff");
      expect(lane.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
      expect(lane.headers.get("content-security-policy")).toBeNull();

      const shell = await http(host.port(), "GET", "/");
      expect(shell.status).toBe(200);
      expect(shell.bodyText).toBe("<html>shell</html>");
      expect(shell.headers.get("cache-control")).toBe("no-store");
    });

    it("a /m/ path that is not b3-<64 hex>.js is the existing 404, not a directory read", async () => {
      const mod = await clientModule("export const cold = 1;\n");
      const a = baseArtifact({
        v: "v-lane-miss",
        tenantId: TENANT,
        assets: [mod.entry],
      });
      await store.publish(a);
      const host = await makeHost({ previewEnabled: true });
      await host.activate(a.v);

      for (const path of [
        "/m/",
        "/m",
        "/m/index.html",
        "/m/not-a-hash.js",
        `/m/b3-${"a".repeat(8)}.js`,
        `/m/b3-${"a".repeat(CANONICAL_DIGEST_HEX_LENGTH)}.js`,
      ]) {
        const r = await http(host.port(), "GET", path);
        expect(r.status).toBe(404);
        expect(r.bodyJson).toMatchObject({
          ok: false,
          code: "KST_PREVIEW_ASSET_NOT_FOUND",
          fault: "system",
          repair: { id: "fix-asset-path", params: { path: path.slice(1) } },
        });
        expect(r.headers.get("content-type") ?? "").toMatch(/json/);
        expect(r.bodyText).not.toMatch(/<html/i);
      }
    });

    it("a well-formed lane path whose bytes hash to something else is not served and is not immutable", async () => {
      const claimed = `m/b3-${"a".repeat(CANONICAL_DIGEST_HEX_LENGTH)}.js`;
      const forged = asset(claimed, "export const forged = 1;\n", "text/javascript");
      const a = baseArtifact({
        v: "v-lane-mismatch",
        tenantId: TENANT,
        assets: [forged],
      });
      expect(admitPreviewArtifact(a)).toEqual([]);
      await store.publish(a);
      const host = await makeHost({ previewEnabled: true });
      await host.activate(a.v);
      const r = await http(host.port(), "GET", `/${claimed}`);
      expect(r.status).toBe(404);
      expect(r.bodyJson).toMatchObject({
        ok: false,
        code: "KST_PREVIEW_ASSET_NOT_FOUND",
        fault: "system",
        repair: { id: "fix-asset-path", params: { path: claimed } },
      });
      expect(r.headers.get("cache-control")).not.toBe("public, max-age=31536000, immutable");
      expect(r.headers.get("content-type") ?? "").toMatch(/json/);
      expect(r.bodyText).not.toMatch(/forged/);
      expect(r.bodyText).not.toMatch(/<html/i);
    });

    it("a published m/ path that is not b3-<64 hex>.js is 200 with no-store", async () => {
      const near = asset("m/not-a-hash.js", "export const near = 1;\n", "text/javascript");
      const a = baseArtifact({
        v: "v-lane-near",
        tenantId: TENANT,
        assets: [near],
      });
      expect(admitPreviewArtifact(a)).toEqual([]);
      await store.publish(a);
      const host = await makeHost({ previewEnabled: true });
      await host.activate(a.v);
      const r = await http(host.port(), "GET", "/m/not-a-hash.js");
      expect(r.status).toBe(200);
      expect(r.bodyText).toBe("export const near = 1;\n");
      expect(r.headers.get("content-type")).toBe("text/javascript");
      expect(r.headers.get("cache-control")).toBe("no-store");
    });

    it("a blake3-correct lane path with HTML bytes is not served and is not immutable", async () => {
      const bytes = new TextEncoder().encode("<html>nope</html>");
      const hash = hashCanonicalId("b3:", bytes);
      const path = clientModuleUrl(hash).slice(1);
      const htmlLane = asset(path, bytes, "text/html");
      const a = baseArtifact({
        v: "v-lane-html",
        tenantId: TENANT,
        assets: [htmlLane],
      });
      expect(admitPreviewArtifact(a)).toEqual([]);
      await store.publish(a);
      const host = await makeHost({ previewEnabled: true });
      await host.activate(a.v);
      const r = await http(host.port(), "GET", `/${path}`);
      expect(r.status).toBe(404);
      expect(r.bodyJson).toMatchObject({
        ok: false,
        code: "KST_PREVIEW_ASSET_NOT_FOUND",
        fault: "system",
        repair: { id: "fix-asset-path", params: { path } },
      });
      expect(r.headers.get("cache-control")).not.toBe("public, max-age=31536000, immutable");
      expect(r.headers.get("content-type") ?? "").toMatch(/json/);
      expect(r.headers.get("content-security-policy")).toBeNull();
      expect(r.bodyText).not.toMatch(/<html/i);
    });

    it("POST to a lane URL is the same 404", async () => {
      const mod = await clientModule("export const cold = 1;\n");
      const a = baseArtifact({
        v: "v-lane-post",
        tenantId: TENANT,
        assets: [mod.entry],
      });
      await store.publish(a);
      const host = await makeHost({ previewEnabled: true });
      await host.activate(a.v);
      const r = await http(host.port(), "POST", mod.url);
      expect(r.status).toBe(404);
      expect(r.bodyJson).toMatchObject({
        ok: false,
        code: "KST_PREVIEW_ASSET_NOT_FOUND",
        fault: "system",
        repair: { id: "fix-asset-path", params: { path: mod.entry.path } },
      });
    });
  });
});
