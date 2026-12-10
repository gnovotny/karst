/**
 * Offline storage-serve helpers + flag-off host identity. Live PG upload +
 * serve rows are `[live-pg]`. Fixtures:
 * `packages/app-host/test/storage/fixtures/{serve-headers,authz-matrix}.ts`.
 */
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { AUTHZ_MATRIX } from "./storage/fixtures/authz-matrix.js";
import {
  CACHE_PRIVATE_NO_STORE,
  expectedEtag,
  SAMPLE_HASH,
  SAMPLE_HASH_PNG,
  SERVE_HEADER_GOLDENS,
  STORAGE_CSP,
  type ServeHeaderGolden,
} from "./storage/fixtures/serve-headers.js";
import {
  BLOB_VALUE_REF,
  CANONICAL_BLOB_VALUE,
  HOSTILE_BLOB_VALUES,
} from "./storage/fixtures/blob-values.js";

import {
  mintStorageUploadGrant,
  ServerHost,
  storageMetadataFromLookup,
  storageMetadataFromRecordedLookup,
  type HostConfig,
} from "../src/host.js";
import { configFromEnv } from "../src/main.js";
import {
  buildServeHeaders,
  decideServeAuthz,
  defaultMembraneAllows,
  handleStorageServeHash,
  handleStorageUpload,
  ifNoneMatchHits,
  isSafeInlineContentType,
  mimeEssence,
  parseRangeHeader,
  parseStorageHashPath,
  resolveServeDecision,
  STORAGE_HARDENING_HEADERS,
  type StorageLaneDeps,
  type StorageMembraneRef,
  type StorageQuotaConfig,
} from "../src/storage-lane.js";
import { generateKeyRow, type JwkRow } from "../src/storage/signing-key.js";
import {
  LEDGER_SQL,
  mintGrantLatest,
  StorageTransactionCoordinator,
  verifyGrant,
  type ContentHash,
  type GrantClaims,
  type StorageObjectRow,
  type StorageProvider,
  type StorageTxn,
} from "../src/storage/index.js";
import { CANONICAL_CLAIMS, FIXTURE_NOW_UNIX, VALID_EXP } from "./storage/fixtures/grant-tokens.js";
import { storageDatabaseForClient } from "./fixtures/application-database-port.js";

describe("storage host helpers", () => {
  it("metadata normalizes canonical blob values identically for live and recorded lookup (#151)", async () => {
    const hash = BLOB_VALUE_REF as ContentHash;
    const row: StorageObjectRow = {
      hash,
      sizeBytes: 42n,
      contentType: "image/png",
      uploaderPrincipal: "user-1",
      state: "attached",
      createdAt: "2026-07-19T00:00:00.000Z",
      orphanedAt: null,
    };
    const expected = {
      size: 42,
      contentType: "image/png",
      state: "attached",
    };

    await expect(storageMetadataFromLookup(CANONICAL_BLOB_VALUE, async () => row)).resolves.toEqual(
      expected,
    );
    expect(storageMetadataFromRecordedLookup(CANONICAL_BLOB_VALUE, () => row)).toEqual(expected);

    for (const hostile of HOSTILE_BLOB_VALUES) {
      await expect(storageMetadataFromLookup(hostile, async () => row)).rejects.toMatchObject({
        code: "KST_STORAGE_REQUEST_INVALID",
        fault: "user",
      });
      expect(() => storageMetadataFromRecordedLookup(hostile, () => row)).toThrow(
        expect.objectContaining({ code: "KST_STORAGE_REQUEST_INVALID", fault: "user" }),
      );
    }

    await expect(storageMetadataFromLookup(BLOB_VALUE_REF, async () => row)).resolves.toEqual(
      expected,
    );
    expect(storageMetadataFromRecordedLookup(BLOB_VALUE_REF, () => row)).toEqual(expected);
    await expect(
      storageMetadataFromLookup({ ref: `sha256-${"b".repeat(64)}` }, async () => null),
    ).rejects.toMatchObject({ code: "KST_STORAGE_ACCESS_DENIED", fault: "user" });
    expect(() =>
      storageMetadataFromRecordedLookup({ ref: `sha256-${"b".repeat(64)}` }, () => null),
    ).toThrow(expect.objectContaining({ code: "KST_STORAGE_ACCESS_DENIED", fault: "user" }));
    await expect(
      storageMetadataFromLookup(CANONICAL_BLOB_VALUE, async () => ({ ...row, sizeBytes: -1n })),
    ).rejects.toMatchObject({ code: "KST_STORAGE_PROVIDER_INCONSISTENT", fault: "system" });
    expect(() =>
      storageMetadataFromRecordedLookup(CANONICAL_BLOB_VALUE, () => ({ ...row, sizeBytes: -1n })),
    ).toThrow(
      expect.objectContaining({ code: "KST_STORAGE_PROVIDER_INCONSISTENT", fault: "system" }),
    );
  });

  it("metadata returns ledger metadata only and refuses invalid/missing refs honestly", async () => {
    const hash = `sha256-${"a".repeat(64)}` as ContentHash;
    const row: StorageObjectRow = {
      hash,
      sizeBytes: 42n,
      contentType: "image/png",
      uploaderPrincipal: "user-1",
      state: "attached",
      createdAt: "2026-07-19T00:00:00.000Z",
      orphanedAt: null,
    };
    const lookup = async (candidate: ContentHash) => (candidate === hash ? row : null);

    expect(await storageMetadataFromLookup(hash, lookup)).toEqual({
      size: 42,
      contentType: "image/png",
      state: "attached",
    });
    await expect(storageMetadataFromLookup("not-a-ref", lookup)).rejects.toMatchObject({
      code: "KST_STORAGE_REQUEST_INVALID",
      fault: "user",
    });
    await expect(
      storageMetadataFromLookup(`sha256-${"b".repeat(64)}`, lookup),
    ).rejects.toMatchObject({ code: "KST_STORAGE_ACCESS_DENIED", fault: "user" });
  });

  it("mints through the production grant path and records the signed token", async () => {
    const nowMs = FIXTURE_NOW_UNIX * 1000;
    const secret = "unit-test-fake-secret-do-not-use-0000";
    const row = await generateKeyRow("ES256", secret, nowMs, null);
    const grants: string[] = [];
    const token = await mintStorageUploadGrant({
      tenantId: "tenant-a",
      principal: "user:alice",
      policy: { accept: "image/png,image/jpeg", maxBytes: 4096 },
      quota: {
        maxBytes: 1_000_000n,
        maxObjects: 100n,
        maxFileBytes: 10_000,
        grantTtlMs: 60_000,
        pendingTtlMs: 60_000,
        orphanGraceMs: 60_000,
        pendingFraction: 0.5,
      },
      nowMs,
      jti: "ctx-storage-jti-1",
      rows: [row],
      secret,
      recordGrant: (grant) => grants.push(grant),
    });

    expect(grants).toEqual([token]);
    await expect(
      verifyGrant(token, [row], {
        tenant: "tenant-a",
        principal: "user:alice",
        nowMs,
      }),
    ).resolves.toMatchObject({
      allowedTypes: ["image/png", "image/jpeg"],
      maxBytes: 4096,
      jti: "ctx-storage-jti-1",
    });
  });

  // ── Adversarial: the grant must never exceed the host bounds ───────────────
  // Server code names the policy; every value is re-bounded by quota here.
  const QUOTA = {
    maxBytes: 1_000_000n,
    maxObjects: 100n,
    maxFileBytes: 10_000,
    grantTtlMs: 60_000,
    pendingTtlMs: 60_000,
    orphanGraceMs: 60_000,
    pendingFraction: 0.5,
  } as const;

  const attemptMint = async (policy: {
    accept?: string;
    maxBytes: number;
  }): Promise<{ token?: string; code?: string; minted: string[] }> => {
    const nowMs = FIXTURE_NOW_UNIX * 1000;
    const secret = "unit-test-fake-secret-do-not-use-0000";
    const row = await generateKeyRow("ES256", secret, nowMs, null);
    const minted: string[] = [];
    try {
      const token = await mintStorageUploadGrant({
        tenantId: "tenant-a",
        principal: "user:mallory",
        policy: policy as never,
        quota: QUOTA,
        nowMs,
        jti: "attack-jti",
        rows: [row],
        secret,
        recordGrant: (g) => minted.push(g),
      });
      return { token, minted };
    } catch (error) {
      return { code: (error as { code?: string }).code, minted };
    }
  };

  it("ATTACK: maxBytes above the tenant quota is refused, and nothing is recorded", async () => {
    const out = await attemptMint({ accept: "image/png", maxBytes: QUOTA.maxFileBytes + 1 });
    expect(out.token).toBeUndefined();
    expect(out.code).toBe("KST_STORAGE_REQUEST_INVALID");
    expect(out.minted).toEqual([]); // no token may be pinned for a refused mint
  });

  it.each([0, -1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 2])(
    "ATTACK: non-positive/non-integer maxBytes %s is refused",
    async (maxBytes) => {
      const out = await attemptMint({ accept: "image/png", maxBytes: maxBytes as number });
      expect(out.token).toBeUndefined();
      expect(out.code).toBe("KST_STORAGE_REQUEST_INVALID");
    },
  );

  it("ATTACK: an empty accept cannot yield an allow-everything grant", async () => {
    const out = await attemptMint({ accept: "", maxBytes: 1024 });
    expect(out.token).toBeUndefined();
    expect(out.code).toBe("KST_STORAGE_REQUEST_INVALID");
  });

  it("ATTACK: the signed claims bind the caller's own tenant/principal, not a chosen one", async () => {
    const nowMs = FIXTURE_NOW_UNIX * 1000;
    const secret = "unit-test-fake-secret-do-not-use-0000";
    const row = await generateKeyRow("ES256", secret, nowMs, null);
    const token = await mintStorageUploadGrant({
      tenantId: "tenant-a",
      principal: "user:mallory",
      policy: { accept: "image/png", maxBytes: 1024 },
      quota: QUOTA,
      nowMs,
      jti: "bind-jti",
      rows: [row],
      secret,
      recordGrant: () => {},
    });
    // Verifying under a DIFFERENT tenant or principal must fail closed.
    await expect(
      verifyGrant(token, [row], { tenant: "tenant-b", principal: "user:mallory", nowMs }),
    ).rejects.toThrow();
    await expect(
      verifyGrant(token, [row], { tenant: "tenant-a", principal: "user:alice", nowMs }),
    ).rejects.toThrow();
  });
});

// ── Pure authz matrix ───────────────────────────────────────────────────────

describe("storage-serve — authz matrix (pure decideServeAuthz)", () => {
  it.each(AUTHZ_MATRIX.map((r) => [r.name, r] as const))("%s", (_name, row) => {
    const status = decideServeAuthz(row.visibility, row);
    expect(status).toBe(row.expect);
  });
});

// ── Header goldens ──────────────────────────────────────────────────────────

function headersForGolden(g: ServeHeaderGolden, sizeBytes: number): Record<string, string> {
  if (g.status === 304) {
    return buildServeHeaders({
      hash: g.hash,
      contentType: g.contentType,
      sizeBytes,
      status: 304,
    });
  }
  if (g.kind === "range-partial") {
    // Fixture documents bytes 0-3/8 — 8-byte body
    return buildServeHeaders({
      hash: g.hash,
      contentType: g.contentType,
      sizeBytes: 4,
      contentRange: "bytes 0-3/8",
      status: 206,
    });
  }
  return buildServeHeaders({
    hash: g.hash,
    contentType: g.contentType,
    sizeBytes,
    status: g.status === 206 ? 200 : g.status,
  });
}

describe("storage-serve — hardening headers + goldens", () => {
  it("keeps the authorized ledger content type when the wire type is hardened", () => {
    const headers = buildServeHeaders({
      hash: SAMPLE_HASH_PNG,
      contentType: "application/pdf",
      sizeBytes: 42,
      status: 200,
    });
    expect(headers["content-type"]).toBe("application/octet-stream");
    expect(headers["x-karst-storage-content-type"]).toBe("application/pdf");
  });

  it.each([200, 206, 304, 416] as const)(
    "pins the authorized ledger content type on a %i decision",
    (status) => {
      const headers = buildServeHeaders({
        hash: SAMPLE_HASH_PNG,
        contentType: "image/png",
        sizeBytes: 8,
        status,
      });
      expect(headers["x-karst-storage-content-type"]).toBe("image/png");
    },
  );

  for (const g of SERVE_HEADER_GOLDENS) {
    if (g.kind === "conditional-modified" || g.kind === "head-parity") continue;
    it(`golden: ${g.name}`, () => {
      const size = g.kind === "range-partial" ? 8 : 16;
      const headers = headersForGolden(g, size);
      for (const [name, want] of Object.entries(g.headers)) {
        if (want === null) {
          expect(headers[name], name).toBeUndefined();
        } else {
          expect(headers[name], name).toBe(want);
        }
      }
    });
  }
});

describe("storage-serve — sandboxed SVG + safe-inline allowlist", () => {
  it.each(["image/svg+xml", "IMAGE/SVG+XML", "image/svg+xml; charset=utf-8"])(
    "serves %s as SVG with the sandbox policy",
    (contentType) => {
      expect(isSafeInlineContentType(contentType)).toBe(true);
      const h = buildServeHeaders({
        hash: SAMPLE_HASH,
        contentType,
        sizeBytes: 4,
        status: 200,
      });
      expect(h["content-type"]).toBe("image/svg+xml");
      expect(h["content-disposition"]).toBeUndefined();
      expect(h["content-security-policy"]).toBe(
        "sandbox; default-src 'none'; style-src 'unsafe-inline'",
      );
      expect(h["x-content-type-options"]).toBe("nosniff");
      expect(h["x-robots-tag"]).toBe("none");
    },
  );

  it.each(["application/xhtml+xml", "application/pdf"])(
    "%s is forced attachment + application/octet-stream",
    (contentType) => {
      expect(isSafeInlineContentType(contentType)).toBe(false);
      expect(mimeEssence(contentType)).not.toBe("");
      const h = buildServeHeaders({
        hash: SAMPLE_HASH,
        contentType,
        sizeBytes: 4,
        status: 200,
      });
      expect(h["content-type"]).toBe("application/octet-stream");
      expect(h["content-disposition"]).toBe("attachment");
    },
  );
});

describe("storage-serve — Range + conditional", () => {
  const bytes = new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7]);
  const hash = SAMPLE_HASH_PNG;

  it("Range request returns 206 Partial Content with Content-Range", () => {
    const d = resolveServeDecision({
      hash,
      contentType: "image/png",
      bytes,
      method: "GET",
      rangeHeader: "bytes=0-3",
    });
    expect(d.status).toBe(206);
    expect(d.headers["content-range"]).toBe("bytes 0-3/8");
    expect(d.headers["accept-ranges"]).toBe("bytes");
    expect([...d.body]).toEqual([0, 1, 2, 3]);
  });

  it("Accept-Ranges: bytes is advertised on full GET", () => {
    const d = resolveServeDecision({
      hash,
      contentType: "image/png",
      bytes,
      method: "GET",
    });
    expect(d.status).toBe(200);
    expect(d.headers["accept-ranges"]).toBe("bytes");
  });

  it("If-None-Match matching ETag → 304 Not Modified", () => {
    expect(ifNoneMatchHits(expectedEtag(hash), hash)).toBe(true);
    const d = resolveServeDecision({
      hash,
      contentType: "image/png",
      bytes,
      method: "GET",
      ifNoneMatch: expectedEtag(hash),
    });
    expect(d.status).toBe(304);
    expect(d.body.byteLength).toBe(0);
    expect(d.headers.etag).toBe(expectedEtag(hash));
    expect(d.headers["x-content-type-options"]).toBe("nosniff");
    expect(d.headers["content-security-policy"]).toBe(STORAGE_CSP);
    expect(d.headers["x-robots-tag"]).toBe("none");
    expect(d.headers["cache-control"]).toBe(CACHE_PRIVATE_NO_STORE);
    expect(d.headers["accept-ranges"]).toBe("bytes");
  });

  it("If-None-Match mismatch → 200 with full body", () => {
    const d = resolveServeDecision({
      hash,
      contentType: "image/png",
      bytes,
      method: "GET",
      ifNoneMatch: `"sha256-${"0".repeat(64)}"`,
    });
    expect(d.status).toBe(200);
    expect(d.body.byteLength).toBe(8);
  });

  it("unsatisfiable Range → 416 Range Not Satisfiable with Content-Range: bytes */<size>", () => {
    expect(parseRangeHeader("bytes=100-200", 8).kind).toBe("unsatisfiable");
    const d = resolveServeDecision({
      hash,
      contentType: "image/png",
      bytes,
      method: "GET",
      rangeHeader: "bytes=100-200",
    });
    expect(d.status).toBe(416);
    expect(d.headers["content-range"]).toBe("bytes */8");
    expect(d.body.byteLength).toBe(0);
  });

  // Full-representation ranges must be 206 + Content-Range, not bare 200
  it.each([
    ["bytes=0-7", "bytes 0-7/8", [0, 1, 2, 3, 4, 5, 6, 7]],
    ["bytes=0-999", "bytes 0-7/8", [0, 1, 2, 3, 4, 5, 6, 7]],
    ["bytes=-8", "bytes 0-7/8", [0, 1, 2, 3, 4, 5, 6, 7]],
  ] as const)(
    "I8: honored range %s → 206 with Content-Range %s (incl. full representation)",
    (rangeHeader, contentRange, wantBody) => {
      const d = resolveServeDecision({
        hash,
        contentType: "image/png",
        bytes,
        method: "GET",
        rangeHeader,
      });
      expect(d.status).toBe(206);
      expect(d.headers["content-range"]).toBe(contentRange);
      expect(d.headers["accept-ranges"]).toBe("bytes");
      expect([...d.body]).toEqual([...wantBody]);
    },
  );

  it("malformed bytes=0-3junk is invalid (ignored → full 200, not accepted as partial)", () => {
    expect(parseRangeHeader("bytes=0-3junk", 8).kind).toBe("invalid");
    const d = resolveServeDecision({
      hash,
      contentType: "image/png",
      bytes,
      method: "GET",
      rangeHeader: "bytes=0-3junk",
    });
    // RFC 7233 MAY ignore malformed Range → full representation 200
    expect(d.status).toBe(200);
    expect(d.headers["content-range"]).toBeUndefined();
    expect(d.body.byteLength).toBe(8);
  });

  it("HEAD parity on 206 range — same headers as GET, empty body", () => {
    const get = resolveServeDecision({
      hash,
      contentType: "image/png",
      bytes,
      method: "GET",
      rangeHeader: "bytes=0-7",
    });
    const head = resolveServeDecision({
      hash,
      contentType: "image/png",
      bytes,
      method: "HEAD",
      rangeHeader: "bytes=0-7",
    });
    expect(get.status).toBe(206);
    expect(head.status).toBe(206);
    expect(head.body.byteLength).toBe(0);
    expect(head.headers["content-range"]).toBe(get.headers["content-range"]);
    expect(head.headers["content-length"]).toBe(get.headers["content-length"]);
    expect(head.headers["accept-ranges"]).toBe("bytes");
  });

  it("HEAD parity — same headers as GET, empty body", () => {
    const get = resolveServeDecision({
      hash,
      contentType: "image/png",
      bytes,
      method: "GET",
    });
    const head = resolveServeDecision({
      hash,
      contentType: "image/png",
      bytes,
      method: "HEAD",
    });
    expect(head.status).toBe(get.status);
    expect(head.body.byteLength).toBe(0);
    expect(head.headers["content-type"]).toBe(get.headers["content-type"]);
    expect(head.headers["cache-control"]).toBe(CACHE_PRIVATE_NO_STORE);
    expect(head.headers.etag).toBe(get.headers.etag);
  });
});

// ── Shared offline deps helper ──────────────────────────────────────────────

const TEST_QUOTA: StorageQuotaConfig = {
  maxBytes: 10_000_000n,
  maxObjects: 1000n,
  maxFileBytes: 1_000_000,
  pendingTtlMs: 86_400_000,
  orphanGraceMs: 604_800_000,
  pendingFraction: 0.25,
  grantTtlMs: 900_000,
};

function stubProvider(): StorageProvider {
  return {
    put: async (hash) => ({ hash, sizeBytes: 0n, deduplicated: false }),
    get: async () => null,
    head: async () => null,
    delete: async () => {},
    list: async () => [],
  };
}

type TestTxnRunner = <T>(fn: (txn: StorageTxn) => Promise<T>) => Promise<T>;

function coordinatorForTxn(txn: StorageTxn): StorageTransactionCoordinator {
  return new StorageTransactionCoordinator(storageDatabaseForClient(txn));
}

function coordinatorFromWithTxn(withTxn: TestTxnRunner): StorageTransactionCoordinator {
  return {
    run: withTxn,
    withHashMutationSavepoint: <T>(
      hash: ContentHash,
      work: Parameters<StorageTransactionCoordinator["withHashMutationSavepoint"]>[1],
    ): Promise<T> =>
      withTxn((txn) => coordinatorForTxn(txn).withHashMutationSavepoint(hash, work) as Promise<T>),
  } as unknown as StorageTransactionCoordinator;
}

function baseDeps(over: Partial<StorageLaneDeps> = {}): StorageLaneDeps {
  return {
    tenantId: "tenant-a",
    quota: TEST_QUOTA,
    nowMs: () => 1_700_000_000_000,
    allJwks: async () => [],
    coordinator: coordinatorFromWithTxn(async (fn) =>
      fn({
        query: async (sql: string) => ({
          rows:
            sql === LEDGER_SQL.advisoryHashLockProof || sql.includes("txid_current()")
              ? [{ backendPid: "1", transactionId: "1", lockHeld: true }]
              : [],
        }),
      }),
    ),
    provider: stubProvider(),
    lookupObject: async () => null,
    getBytes: async () => null,
    membraneAllowsRead: async () => false,
    ...over,
  };
}

/** The ledger's pending bucket and uploader for a principal-free grant. */
const PRINCIPAL_FREE_BUCKET = "";

const execFileAsync = promisify(execFile);

/** This file's own directory (`packages/app-host/test`), independent of the launching cwd. */
const TEST_DIR = dirname(fileURLToPath(import.meta.url));

describe("storage real host path — adversarial e2e", () => {
  it("uses the real host for authored-policy grants, metadata, and write ordering", async () => {
    // Resolved from THIS module, never from `process.cwd()`. The cwd of a vitest worker is the
    // cwd of the run that launched it: `pnpm --filter @karst/app-host test` gives the package
    // directory, but the root lane gives the REPO ROOT — under which `cwd/test/...`
    // pointed at a nonexistent `/karst/test/storage-serve-host-child.ts` and this spawn failed.
    // `import.meta.url` is invariant under both, so the path is correct in either lane.
    const child = join(TEST_DIR, "storage-serve-host-child.ts");
    const { stdout } = await execFileAsync(
      process.execPath,
      ["--import", "tsx", child],
      // The package directory — what the per-package lane always supplied. The child itself only
      // ever writes under `tmpdir()`, so this is fidelity with the old behaviour, not a dependency.
      { cwd: join(TEST_DIR, ".."), maxBuffer: 2_000_000 },
    );
    const result = JSON.parse(stdout.trim()) as {
      status: Record<string, number>;
      maliciousOverrideBlocked: boolean;
      distinctTokens: boolean;
      avatarClaims: Record<string, unknown>;
      attachmentClaims: Record<string, unknown>;
      grantPins: readonly (readonly string[] | undefined)[];
      grantTokens: readonly string[];
      pairPinsMatch: boolean;
      latePinMatch: boolean;
      detachedValue: unknown;
      detachedPinCount: number;
      metadata: unknown;
      refusedCode: unknown;
      refusedRepair: unknown;
      refusedGrantPins: unknown;
    };

    expect(result.status).toEqual({
      avatar: 200,
      attachment: 200,
      pair: 200,
      late: 200,
      detached: 200,
      metadata: 200,
      refused: 400,
    });
    expect(result.maliciousOverrideBlocked).toBe(true);
    expect(result.distinctTokens).toBe(true);
    expect(result.avatarClaims).toMatchObject({
      tenant: "tenant-storage-e2e",
      principal: null,
      allowedTypes: ["image/png"],
      maxBytes: 4096,
      exp: 1_700_000_060,
      jti: "jti-real-00000000",
    });
    expect(result.attachmentClaims).toMatchObject({
      allowedTypes: ["application/pdf"],
      maxBytes: 8192,
      jti: "jti-real-00000001",
    });
    // Three `grant` requests are made: avatar, attachment, and one whose policy
    // exceeds the host file cap. The first two each pin exactly one token; the
    // third is refused and must pin NOTHING.
    expect(result.grantPins).toEqual([...result.grantTokens.map((token) => [token]), null]);
    expect(result.pairPinsMatch).toBe(true);
    expect(result.latePinMatch).toBe(true);
    expect(result.detachedValue).toBe("detached-started");
    expect(result.detachedPinCount).toBe(1);
    // The projection is deliberately minimal and does NOT echo the ref back — the
    // caller supplied it. Pinned identically by the unit test above.
    expect(result.metadata).toEqual({
      size: 77,
      contentType: "image/png",
      state: "attached",
    });
    expect(result.refusedCode).toBe("KST_STORAGE_REQUEST_INVALID");
    expect(result.refusedRepair).toEqual({
      id: "correct-storage-request",
      params: { reason: "max-bytes" },
    });
    expect(result.refusedGrantPins).toBeNull();
  }, 30_000);
});
describe("storage-serve — miss / method (pure)", () => {
  it("parseStorageHashPath accepts only sha256-<64 hex> under storage/", () => {
    expect(parseStorageHashPath(`storage/${SAMPLE_HASH_PNG}`)).toBe(SAMPLE_HASH_PNG);
    expect(parseStorageHashPath("storage/not-a-hash")).toBeNull();
    expect(parseStorageHashPath("storage")).toBeNull();
  });

  it("non-GET/HEAD method on /storage/<hash> → 405 (resolve path via decide+method check is host; pure refuse)", async () => {
    const r = await handleStorageServeHash(
      {
        method: "DELETE",
        hash: SAMPLE_HASH_PNG as ContentHash,
      },
      baseDeps(),
    );
    expect(r.kind).toBe("json");
    if (r.kind === "json") {
      expect(r.status).toBe(405);
      expect(r.body).toMatchObject({
        ok: false,
        reason: "method-not-allowed",
        // Driver-1: invalid-request family → KST_STORAGE_REQUEST_INVALID fault:"user".
        code: "KST_STORAGE_REQUEST_INVALID",
        fault: "user",
        repair: { id: "correct-storage-request" },
      });
      // Refusals carry hardening headers
      expect(r.headers?.["x-content-type-options"]).toBe("nosniff");
      expect(r.headers?.["content-security-policy"]).toBe(STORAGE_CSP);
      expect(r.headers?.["x-robots-tag"]).toBe("none");
      expect(r.headers?.["cache-control"]).toBe("private,no-store");
    }
  });

  it("unknown hash → 404 with typed reason + code/fault/repair", async () => {
    const r = await handleStorageServeHash(
      {
        method: "GET",
        hash: SAMPLE_HASH_PNG as ContentHash,
      },
      baseDeps(),
    );
    expect(r.kind).toBe("json");
    if (r.kind === "json") {
      expect(r.status).toBe(404);
      expect(r.body).toMatchObject({
        ok: false,
        reason: "not-found",
        code: "KST_STORAGE_ACCESS_DENIED",
        fault: "user",
        repair: { id: "check-storage-authorization" },
      });
      expect(r.headers).toMatchObject(STORAGE_HARDENING_HEADERS);
      expect(r.headers?.["x-karst-storage-content-type"]).toBeUndefined();
    }
  });
});

// ── Flag-off byte-identity (real ServerHost) ────────────────────────────────

const METHOD_REFUSAL = {
  ok: false,
  code: "KST_HTTP_METHOD_NOT_ALLOWED",
  fault: "user",
  repair: {
    id: "use-admitted-method",
    params: { method: "GET", admitted: "POST" },
  },
};

describe("storage-serve — flag-off byte-identity", () => {
  let root: string;
  let host: ServerHost;
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "karst-storage-serve-"));
    host = new ServerHost({
      tenantId: "tenant-storage",
      artifactRoot: root,
      port: 0,
      pg: { host: "127.0.0.1", port: 5432, user: "u", password: "p", database: "db" },
      authToken: "unit-test-fake-bearer-storage",
      budgets: {
        allocPerRequest: 4_000_000,
        residueDeadlineMs: 5_000,
      },
      storageEnabled: false,
    });
    await host.listen();
  });
  afterAll(async () => {
    await host?.close();
    await rm(root, { recursive: true, force: true });
  });

  async function http(
    port: number,
    method: string,
    path: string,
  ): Promise<{ status: number; bodyJson: unknown }> {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, { method });
    const text = await res.text();
    let bodyJson: unknown = text;
    try {
      bodyJson = JSON.parse(text);
    } catch {
      /* raw */
    }
    return { status: res.status, bodyJson };
  }

  it.each([`/storage/${SAMPLE_HASH_PNG}`, "/storage/grant", "/storage"])(
    "flag-off GET %s → 405 KST_HTTP_METHOD_NOT_ALLOWED (non-POST branch)",
    async (path) => {
      const r = await http(host.port(), "GET", path);
      expect(r.status).toBe(405);
      expect(r.bodyJson).toEqual(METHOD_REFUSAL);
    },
  );

  it("flag-off POST /storage → perimeter 401 (no mount oracle; same as unknown route)", async () => {
    const r = await http(host.port(), "POST", "/storage");
    // No active version + no bearer → uniform 401 (same as any unknown path)
    expect(r.status).toBe(401);
    expect(r.bodyJson).toMatchObject({ ok: false, code: "UNAUTHORIZED", fault: "user" });
  });

  it("I10: flag-off /storage/* byte+header parity with genuinely-unknown path (no mount oracle)", async () => {
    const port = host.port();
    const storageRes = await fetch(`http://127.0.0.1:${port}/storage/${SAMPLE_HASH_PNG}`, {
      method: "GET",
    });
    const unknownRes = await fetch(`http://127.0.0.1:${port}/totally-unknown-route-xyz`, {
      method: "GET",
    });
    expect(storageRes.status).toBe(unknownRes.status);
    expect(storageRes.status).toBe(405);
    expect(await storageRes.text()).toBe(await unknownRes.text());
    // Same content-type for the transport refusal
    expect(storageRes.headers.get("content-type")).toBe(unknownRes.headers.get("content-type"));
  });
});

// ── configFromEnv boot refusals ─────────────────────────────────────────────

describe("storage-serve — configFromEnv STORAGE_ENABLED", () => {
  const saved = { ...process.env };
  afterEach(() => {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  });

  function baseEnv(): void {
    process.env.DATABASE_URL = "postgres://u:p@localhost:5432/db";
    process.env.TENANT_ID = "acme";
    process.env.SERVER_HOST_AUTH_TOKEN = "unit-test-fake-bearer-0000";
    delete process.env.STORAGE_ENABLED;
    for (const k of [
      "STORAGE_MAX_BYTES",
      "STORAGE_MAX_OBJECTS",
      "STORAGE_MAX_FILE_BYTES",
      "STORAGE_PENDING_TTL_MS",
      "STORAGE_ORPHAN_GRACE_MS",
      "STORAGE_PENDING_FRACTION",
    ]) {
      delete process.env[k];
    }
  }

  it("STORAGE_ENABLED unset ⇒ storageEnabled false / no quota", () => {
    baseEnv();
    const cfg = configFromEnv();
    expect(cfg.storageEnabled).toBe(false);
    expect(cfg.storageQuota).toBeUndefined();
  });

  it("STORAGE_ENABLED=1 still requires explicit quota", () => {
    baseEnv();
    process.env.STORAGE_ENABLED = "1";
    expect(() => configFromEnv()).toThrow(/STORAGE_ENABLED/);
    expect(() => configFromEnv()).toThrow(/STORAGE_MAX_BYTES/);
  });

  it("STORAGE_ENABLED=1 + AUTH_SECRET + all quota keys yields storageEnabled + quota", () => {
    baseEnv();
    process.env.STORAGE_ENABLED = "1";
    process.env.AUTH_SECRET = "unit-test-fake-secret-do-not-use-0000";
    process.env.STORAGE_MAX_BYTES = "1000000";
    process.env.STORAGE_MAX_OBJECTS = "100";
    process.env.STORAGE_MAX_FILE_BYTES = "500000";
    process.env.STORAGE_PENDING_TTL_MS = "86400000";
    process.env.STORAGE_ORPHAN_GRACE_MS = "604800000";
    process.env.STORAGE_PENDING_FRACTION = "0.25";
    const cfg = configFromEnv();
    try {
      expect(cfg.storageEnabled).toBe(true);
      expect(cfg.storageQuota).toEqual({
        maxBytes: 1_000_000n,
        maxObjects: 100n,
        maxFileBytes: 500_000,
        pendingTtlMs: 86_400_000,
        orphanGraceMs: 604_800_000,
        pendingFraction: 0.25,
        grantTtlMs: 900_000,
      });
      expect(cfg.nowSource).toBeTypeOf("function");
      expect(cfg.storageNewJti).toBeTypeOf("function");
    } finally {
      // auth pool opened by configFromEnv — end it
      const pool = (cfg as { authPool?: { end(): Promise<void> } }).authPool;
      void pool?.end();
    }
  });
});

// ── default membrane + exceptional hardening ─────────────

/**
 * Mirror host.ts #storageDeps default membrane: call the SAME
 * {@link defaultMembraneAllows} helper host uses (not a re-implementation).
 * Staged refs replace selectRefsByHash so the pure decision path is exercised.
 */
function hostDefaultMembrane(
  refs: readonly StorageMembraneRef[],
  canRead: ((entity: string, rowId: string) => Promise<boolean>) | undefined,
): StorageLaneDeps["membraneAllowsRead"] {
  return async () => defaultMembraneAllows(refs, canRead);
}

describe("storage-serve — default membrane fail-closed (CRITICAL)", () => {
  const privateRow: StorageObjectRow = {
    hash: SAMPLE_HASH_PNG,
    sizeBytes: 8n,
    contentType: "image/png",
    uploaderPrincipal: null,
    state: "attached",
    createdAt: "2020-01-01T00:00:00.000Z",
    orphanedAt: null,
  } as StorageObjectRow;

  const refs: readonly StorageMembraneRef[] = [{ entity: "Doc", rowId: "doc-1" }];

  const serve = (deps: StorageLaneDeps) =>
    handleStorageServeHash({ method: "GET", hash: SAMPLE_HASH_PNG as ContentHash }, deps);

  it("NO seam injected → deny; getBytes never called", async () => {
    let getBytesCalls = 0;
    const denied = await serve(
      baseDeps({
        lookupObject: async () => privateRow,
        getBytes: async () => {
          getBytesCalls += 1;
          return new Uint8Array(8);
        },
        membraneAllowsRead: hostDefaultMembrane(refs, undefined),
      }),
    );
    expect(denied.kind).toBe("json");
    if (denied.kind === "json") {
      expect(denied.status).toBe(403);
      expect(denied.body).toMatchObject({
        ok: false,
        reason: "forbidden",
        code: "KST_STORAGE_ACCESS_DENIED",
        fault: "user",
        repair: { id: "check-storage-authorization" },
      });
      expect(denied.headers?.["x-karst-storage-content-type"]).toBeUndefined();
    }
    expect(getBytesCalls).toBe(0);
    expect(await defaultMembraneAllows([], undefined)).toBe(false);
  });

  it("storageCanReadReferencingRow decides; a refused row is denied before getBytes", async () => {
    let getBytesCalls = 0;
    const deps = (readable: string): StorageLaneDeps =>
      baseDeps({
        lookupObject: async () => privateRow,
        getBytes: async () => {
          getBytesCalls += 1;
          return new Uint8Array(8);
        },
        membraneAllowsRead: hostDefaultMembrane(
          refs,
          async (entity, rowId) => entity === "Doc" && rowId === readable,
        ),
      });

    const denied = await serve(deps("doc-2"));
    expect(denied.kind === "json" && denied.status).toBe(403);
    expect(getBytesCalls).toBe(0);

    const allowed = await serve(deps("doc-1"));
    expect(allowed.kind).toBe("binary");
    if (allowed.kind === "binary") {
      expect(allowed.status).toBe(200);
      expect(allowed.body.byteLength).toBe(8);
    }
    expect(getBytesCalls).toBe(1);
  });

  it("canRead throw counts as deny; empty refs deny; first-pass-wins on true", async () => {
    const throwing = async (): Promise<boolean> => {
      throw new Error("authz-substrate-down");
    };
    expect(await defaultMembraneAllows([{ entity: "X", rowId: "1" }], throwing)).toBe(false);

    expect(await defaultMembraneAllows([], async () => true)).toBe(false);

    const order: string[] = [];
    const firstWins = async (entity: string, rowId: string): Promise<boolean> => {
      order.push(`${entity}/${rowId}`);
      return rowId === "ok";
    };
    expect(
      await defaultMembraneAllows(
        [
          { entity: "E", rowId: "no" },
          { entity: "E", rowId: "ok" },
          { entity: "E", rowId: "later" },
        ],
        firstWins,
      ),
    ).toBe(true);
    expect(order).toEqual(["E/no", "E/ok"]); // stops at first allow
  });
});

describe("storage-serve — exceptional exit hardening", () => {
  it("thrown lookupObject yields hardened 500 without error leak", async () => {
    const secret = "secret-db-detail-xyz-should-not-leak";
    const r = await handleStorageServeHash(
      {
        method: "GET",
        hash: SAMPLE_HASH_PNG as ContentHash,
      },
      baseDeps({
        lookupObject: async () => {
          throw new Error(secret);
        },
      }),
    );
    expect(r.kind).toBe("json");
    if (r.kind === "json") {
      expect(r.status).toBe(500);
      expect(r.body).toMatchObject({
        ok: false,
        reason: "system",
        code: "KST_STORAGE_REQUEST_FAILED",
        fault: "system",
        message: "storage request failed",
        repair: { id: "report-system-fault" },
      });
      expect(r.headers).toMatchObject(STORAGE_HARDENING_HEADERS);
      expect(r.headers?.["x-content-type-options"]).toBe("nosniff");
      expect(r.headers?.["content-security-policy"]).toBe(STORAGE_CSP);
      expect(r.headers?.["x-robots-tag"]).toBe("none");
      expect(r.headers?.["cache-control"]).toBe("private,no-store");
      expect(JSON.stringify(r.body)).not.toContain(secret);
      expect(JSON.stringify(r.headers ?? {})).not.toContain(secret);
    }
  });

  it("thrown getBytes after authz allow yields hardened 500 without error leak", async () => {
    const secret = "byte-store-internal-path-/var/secret";
    const r = await handleStorageServeHash(
      {
        method: "GET",
        hash: SAMPLE_HASH_PNG as ContentHash,
      },
      baseDeps({
        lookupObject: async () =>
          ({
            hash: SAMPLE_HASH_PNG,
            sizeBytes: 8n,
            contentType: "image/png",
            uploaderPrincipal: null,
            state: "attached",
            createdAt: "2020-01-01T00:00:00.000Z",
            orphanedAt: null,
          }) as StorageObjectRow,
        membraneAllowsRead: async () => true,
        getBytes: async () => {
          throw new Error(secret);
        },
      }),
    );
    expect(r.kind).toBe("json");
    if (r.kind === "json") {
      expect(r.status).toBe(500);
      expect(r.body).toMatchObject({
        ok: false,
        reason: "system",
        code: "KST_STORAGE_REQUEST_FAILED",
        fault: "system",
        repair: { id: "report-system-fault" },
      });
      expect(r.headers).toMatchObject(STORAGE_HARDENING_HEADERS);
      expect(JSON.stringify(r.body)).not.toContain(secret);
    }
  });

  it("thrown membraneAllowsRead yields hardened 500 without error leak", async () => {
    const secret = "membrane-scan-stack-trace-leak";
    const r = await handleStorageServeHash(
      {
        method: "GET",
        hash: SAMPLE_HASH_PNG as ContentHash,
      },
      baseDeps({
        lookupObject: async () =>
          ({
            hash: SAMPLE_HASH_PNG,
            sizeBytes: 8n,
            contentType: "image/png",
            uploaderPrincipal: "other",
            state: "attached",
            createdAt: "2020-01-01T00:00:00.000Z",
            orphanedAt: null,
          }) as StorageObjectRow,
        membraneAllowsRead: async () => {
          throw new Error(secret);
        },
      }),
    );
    expect(r.kind).toBe("json");
    if (r.kind === "json") {
      expect(r.status).toBe(500);
      expect(r.headers).toMatchObject(STORAGE_HARDENING_HEADERS);
      expect(JSON.stringify(r.body)).not.toContain(secret);
    }
  });
});

// ── Grant mint helpers (identity generateKeyRow + storage mintGrantLatest) ──

const GRANT_NOW_SEC = FIXTURE_NOW_UNIX;
const GRANT_NOW_MS = GRANT_NOW_SEC * 1000;
const GRANT_SECRET = "unit-test-fake-secret-do-not-use-0000";

async function mintTestGrant(claims: GrantClaims): Promise<{ token: string; row: JwkRow }> {
  const row = await generateKeyRow("ES256", GRANT_SECRET, GRANT_NOW_MS, null);
  const token = await mintGrantLatest(claims, [row], GRANT_SECRET, GRANT_NOW_MS);
  return { token, row };
}

/** Minimal valid PNG (8-byte magic header is enough for the sniffer). */
const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function fakeReq(body: Uint8Array): IncomingMessageLike {
  // A request whose body streams the given bytes, for readSizeCappedBody.
  return {
    headers: { "content-length": String(body.byteLength) },
    body: new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(body);
        controller.close();
      },
    }),
  };
}

type IncomingMessageLike = Parameters<typeof handleStorageUpload>[0]["req"];

function makeUploadLedger(opts: {
  /** Whether an object row exists before upload. */
  existingRow: boolean;
  existingState?: "pending" | "orphaned" | "attached";
  existingCreatedAt?: string;
  existingUploader?: string;
  existingRefCount?: number;
  existingSizeBytes?: bigint;
  existingContentType?: string;
  providerStoredSizeBytes?: bigint;
  pendingSeed?: Readonly<Record<string, bigint>>;
  releaseRefuses?: boolean;
}): {
  objectState: () => "pending" | "orphaned" | "attached";
  createdAt: () => string;
  uploader: () => string;
  quota: () => { totalBytes: bigint; objectCount: bigint };
  pendingBytes: (principal: string) => bigint;
  refCount: () => number;
  withTxn: TestTxnRunner;
  provider: StorageProvider;
  putCount: () => number;
  commits: () => number;
  rollbacks: () => number;
  lastError: () => unknown;
} {
  let hasRow = opts.existingRow;
  let state = opts.existingState ?? "pending";
  let createdAt = opts.existingCreatedAt ?? new Date(GRANT_NOW_MS).toISOString();
  let uploader = opts.existingUploader ?? PRINCIPAL_FREE_BUCKET;
  let sizeBytes = opts.existingSizeBytes ?? BigInt(PNG_BYTES.byteLength);
  let contentType = opts.existingContentType ?? "image/png";
  const refCount = opts.existingRefCount ?? (state === "attached" ? 1 : 0);
  const quota = {
    totalBytes: hasRow ? sizeBytes : 0n,
    objectCount: hasRow ? 1n : 0n,
  };
  const pending = new Map<string, bigint>(
    Object.entries(
      opts.pendingSeed ?? (hasRow && state === "pending" ? { [uploader]: sizeBytes } : {}),
    ),
  );
  let puts = 0;
  let commits = 0;
  let rollbacks = 0;
  let lastError: unknown;

  const provider: StorageProvider = {
    put: async (h, bytes) => {
      puts += 1;
      return {
        hash: h,
        sizeBytes: opts.providerStoredSizeBytes ?? BigInt(bytes.byteLength),
        deduplicated: hasRow,
      };
    },
    get: async () => null,
    head: async () => null,
    delete: async () => {},
    list: async () => [],
  };

  const withTxn: TestTxnRunner = async (fn) => {
    const snapshot = {
      hasRow,
      state,
      createdAt,
      uploader,
      sizeBytes,
      contentType,
      quota: { ...quota },
      pending: new Map(pending),
    };
    const txn = {
      query: async (sql: string, values?: readonly unknown[]) => {
        const s = sql.toLowerCase();
        if (sql === LEDGER_SQL.advisoryHashLockProof || sql.includes("txid_current()")) {
          return {
            rows: [{ backendPid: "501", transactionId: "601", lockHeld: true }],
          };
        }
        if (s.includes("storage_grant_jti") && s.includes("insert")) {
          return { rows: [{ jti: values?.[0] }] };
        }
        if (s.includes("insert into karst.storage_object")) {
          if (!hasRow) {
            hasRow = true;
            state = "pending";
            createdAt = String(values?.[4]);
            uploader = (values?.[3] as string | null) ?? PRINCIPAL_FREE_BUCKET;
            sizeBytes = BigInt(String(values?.[1]));
            contentType = String(values?.[2]);
            return { rows: [{ hash: values?.[0] }] };
          }
          return { rows: [] }; // on conflict do nothing
        }
        if (s.startsWith("with eligible as")) {
          if (!hasRow || state === "attached") return { rows: [] };
          if (BigInt(String(values?.[1])) !== sizeBytes) {
            return { rows: [] };
          }
          const previousState = state;
          const previousUploaderPrincipal = uploader;
          state = "pending";
          uploader = (values?.[3] as string | null) ?? PRINCIPAL_FREE_BUCKET;
          contentType = String(values?.[2]);
          createdAt = String(values?.[4]);
          return {
            rows: [
              {
                hash: values?.[0],
                previousState,
                previousUploaderPrincipal,
              },
            ],
          };
        }
        if (s.includes("from karst.storage_object") && s.includes("where hash")) {
          if (!hasRow) return { rows: [] };
          return {
            rows: [
              {
                hash: values?.[0],
                sizeBytes,
                contentType,
                uploaderPrincipal: uploader,
                state,
                createdAt,
                orphanedAt: state === "orphaned" ? "2000-01-01T00:00:00.000Z" : null,
              },
            ],
          };
        }
        if (s.includes("storage_quota") && s.includes("for update")) {
          return { rows: [{ ...quota }] };
        }
        if (s.includes("update karst.storage_quota")) {
          quota.totalBytes += BigInt(String(values?.[1]));
          quota.objectCount += BigInt(String(values?.[2]));
          return { rows: [{ ...quota }] };
        }
        if (s.includes("insert into karst.storage_pending")) {
          const principal = String(values?.[0]);
          if (!pending.has(principal)) pending.set(principal, 0n);
          return { rows: [] };
        }
        if (s.includes("update karst.storage_pending")) {
          const principal = String(values?.[0]);
          const delta = BigInt(String(values?.[1]));
          const current = pending.get(principal) ?? 0n;
          if (s.includes('"pendingbytes" = "pendingbytes" -')) {
            if (opts.releaseRefuses || current < delta) return { rows: [] };
            pending.set(principal, current - delta);
          } else {
            const cap = BigInt(String(values?.[2]));
            if (current + delta > cap) return { rows: [] };
            pending.set(principal, current + delta);
          }
          return {
            rows: [{ principal, pendingBytes: pending.get(principal)! }],
          };
        }
        return { rows: [] };
      },
    } as StorageTxn;
    try {
      const result = await fn(txn);
      commits += 1;
      return result;
    } catch (error) {
      lastError = error;
      hasRow = snapshot.hasRow;
      state = snapshot.state;
      createdAt = snapshot.createdAt;
      uploader = snapshot.uploader;
      sizeBytes = snapshot.sizeBytes;
      contentType = snapshot.contentType;
      quota.totalBytes = snapshot.quota.totalBytes;
      quota.objectCount = snapshot.quota.objectCount;
      pending.clear();
      for (const [principal, value] of snapshot.pending) pending.set(principal, value);
      rollbacks += 1;
      throw error;
    }
  };

  return {
    objectState: () => state,
    createdAt: () => createdAt,
    uploader: () => uploader,
    quota: () => ({ ...quota }),
    pendingBytes: (principal) => pending.get(principal) ?? 0n,
    refCount: () => refCount,
    withTxn,
    provider,
    putCount: () => puts,
    commits: () => commits,
    rollbacks: () => rollbacks,
    lastError: () => lastError,
  };
}

describe("storage-serve — dedup lease renewal (offline composition)", () => {
  it("dedup renews pending/orphaned leases without rebilling quota or clobbering attached refs", async () => {
    const oldLease = "2000-01-01T00:00:00.000Z";
    const freshLease = new Date(GRANT_NOW_MS).toISOString();

    const upload = async (ledger: ReturnType<typeof makeUploadLedger>, jti: string) => {
      const claims: GrantClaims = {
        ...CANONICAL_CLAIMS,
        principal: null,
        allowedTypes: ["image/png"],
        exp: VALID_EXP,
        jti,
      };
      const { token, row } = await mintTestGrant(claims);
      const r = await handleStorageUpload(
        {
          req: fakeReq(PNG_BYTES),
          grantToken: token,
          declaredType: "image/png",
          clientSha256: null,
          filename: "x.png",
        },
        baseDeps({
          tenantId: CANONICAL_CLAIMS.tenant,
          nowMs: () => GRANT_NOW_MS,
          allJwks: async () => [row],
          coordinator: coordinatorFromWithTxn(ledger.withTxn),
          provider: ledger.provider,
        }),
      );
      expect(r.status).toBe(200);
      expect(r.body).toMatchObject({
        ok: true,
        value: { deduplicated: true },
      });
    };

    const expiredPending = makeUploadLedger({
      existingRow: true,
      existingState: "pending",
      existingCreatedAt: oldLease,
    });
    await upload(expiredPending, "jti-renew-pending-0001");
    expect(expiredPending.objectState()).toBe("pending");
    expect(expiredPending.createdAt()).toBe(freshLease);
    expect(expiredPending.quota()).toEqual({
      totalBytes: BigInt(PNG_BYTES.byteLength),
      objectCount: 1n,
    });
    expect(expiredPending.pendingBytes(PRINCIPAL_FREE_BUCKET)).toBe(BigInt(PNG_BYTES.byteLength));

    const expiredOrphan = makeUploadLedger({
      existingRow: true,
      existingState: "orphaned",
      existingCreatedAt: oldLease,
    });
    await upload(expiredOrphan, "jti-revive-orphan-0001");
    expect(expiredOrphan.objectState()).toBe("pending");
    expect(expiredOrphan.createdAt()).toBe(freshLease);
    // Revive renews pending attribution only: quota was already counting bytes.
    expect(expiredOrphan.quota()).toEqual({
      totalBytes: BigInt(PNG_BYTES.byteLength),
      objectCount: 1n,
    });
    expect(expiredOrphan.pendingBytes(PRINCIPAL_FREE_BUCKET)).toBe(BigInt(PNG_BYTES.byteLength));

    const attached = makeUploadLedger({
      existingRow: true,
      existingState: "attached",
      existingCreatedAt: oldLease,
      existingRefCount: 2,
    });
    await upload(attached, "jti-attached-dedup-0001");
    expect(attached.objectState()).toBe("attached");
    expect(attached.createdAt()).toBe(oldLease);
    expect(attached.refCount()).toBe(2);
    expect(attached.quota()).toEqual({
      totalBytes: BigInt(PNG_BYTES.byteLength),
      objectCount: 1n,
    });
    expect(attached.pendingBytes(PRINCIPAL_FREE_BUCKET)).toBe(0n);
  });
});

describe("storage upload — dedup metadata + transactional pending accounting", () => {
  async function upload(
    ledger: ReturnType<typeof makeUploadLedger>,
    jti: string,
    quota: StorageQuotaConfig = TEST_QUOTA,
  ) {
    const claims: GrantClaims = {
      ...CANONICAL_CLAIMS,
      principal: null,
      allowedTypes: ["image/png"],
      exp: VALID_EXP,
      jti,
    };
    const { token, row } = await mintTestGrant(claims);
    return handleStorageUpload(
      {
        req: fakeReq(PNG_BYTES),
        grantToken: token,
        declaredType: "image/png",
        clientSha256: null,
        filename: "x.png",
      },
      baseDeps({
        tenantId: CANONICAL_CLAIMS.tenant,
        quota,
        nowMs: () => GRANT_NOW_MS,
        allJwks: async () => [row],
        coordinator: coordinatorFromWithTxn(ledger.withTxn),
        provider: ledger.provider,
      }),
    );
  }

  it("dedup refuses when the provider reports a different stored size", async () => {
    const ledger = makeUploadLedger({
      existingRow: true,
      providerStoredSizeBytes: BigInt(PNG_BYTES.byteLength + 1),
    });
    const r = await upload(ledger, "jti-pg-size-mismatch-0001");
    expect(r.status).toBe(500);
    expect(r.body).toEqual({
      ok: false,
      reason: "provider-inconsistency",
      code: "KST_STORAGE_PROVIDER_INCONSISTENT",
      fault: "system",
      message: "stored size does not match uploaded content",
      repair: {
        id: "report-system-fault",
        params: { reason: "provider-inconsistency" },
      },
    });
    expect(ledger.commits()).toBe(0);
    expect(ledger.rollbacks()).toBe(1);
  });

  it("attached dedup refuses a ledger row with a different committed size", async () => {
    const ledger = makeUploadLedger({
      existingRow: true,
      existingState: "attached",
      existingSizeBytes: BigInt(PNG_BYTES.byteLength + 1),
      providerStoredSizeBytes: BigInt(PNG_BYTES.byteLength),
    });
    const r = await upload(ledger, "jti-attached-size-mismatch-0001");
    expect(r.status).toBe(500);
    expect(r.body).toEqual({
      ok: false,
      reason: "provider-inconsistency",
      code: "KST_STORAGE_PROVIDER_INCONSISTENT",
      fault: "system",
      message: "stored size does not match uploaded content",
      repair: {
        id: "report-system-fault",
        params: { reason: "provider-inconsistency" },
      },
    });
    expect(ledger.objectState()).toBe("attached");
    expect(ledger.rollbacks()).toBe(1);
  });

  it("dedup response returns committed contentType and sizeBytes", async () => {
    const ledger = makeUploadLedger({
      existingRow: true,
      existingState: "attached",
      existingContentType: "image/gif",
    });
    const r = await upload(ledger, "jti-committed-metadata-0001");
    expect(r.status, String(ledger.lastError())).toBe(200);
    expect(r.body).toMatchObject({
      ok: true,
      value: {
        contentType: "image/gif",
        sizeBytes: PNG_BYTES.byteLength,
        deduplicated: true,
      },
    });
  });

  it("cross-principal pending transfer moves attribution without rebilling quota", async () => {
    const oldPrincipal = "user:old-uploader";
    const newPrincipal = PRINCIPAL_FREE_BUCKET;
    const size = BigInt(PNG_BYTES.byteLength);
    const ledger = makeUploadLedger({
      existingRow: true,
      existingState: "pending",
      existingUploader: oldPrincipal,
    });
    const beforeQuota = ledger.quota();
    const r = await upload(ledger, "jti-cross-principal-0001");
    expect(r.status).toBe(200);
    expect(ledger.pendingBytes(oldPrincipal)).toBe(0n);
    expect(ledger.pendingBytes(newPrincipal)).toBe(size);
    expect(ledger.quota()).toEqual(beforeQuota);
    expect(ledger.uploader()).toBe(newPrincipal);
    expect(ledger.commits()).toBe(1);
  });

  it("old-counter release refusal returns full 500 envelope and rolls back", async () => {
    const oldPrincipal = "user:old-release-refused";
    const newPrincipal = "user:new-release-refused";
    const size = BigInt(PNG_BYTES.byteLength);
    const oldLease = "2000-01-01T00:00:00.000Z";
    const ledger = makeUploadLedger({
      existingRow: true,
      existingState: "pending",
      existingCreatedAt: oldLease,
      existingUploader: oldPrincipal,
      releaseRefuses: true,
    });
    const r = await upload(ledger, "jti-release-refused-0001");
    expect(r.status).toBe(500);
    expect(r.body).toEqual({
      ok: false,
      reason: "system",
      code: "KST_STORAGE_REQUEST_FAILED",
      fault: "system",
      message: "storage request failed",
      repair: { id: "report-system-fault", params: { reason: "system" } },
    });
    expect(ledger.uploader()).toBe(oldPrincipal);
    expect(ledger.createdAt()).toBe(oldLease);
    expect(ledger.pendingBytes(oldPrincipal)).toBe(size);
    expect(ledger.pendingBytes(newPrincipal)).toBe(0n);
    expect(ledger.quota()).toEqual({ totalBytes: size, objectCount: 1n });
    expect(ledger.commits()).toBe(0);
    expect(ledger.rollbacks()).toBe(1);
  });

  it("new-principal pending cap refusal returns full 413 envelope and rolls back", async () => {
    const oldPrincipal = "user:old-cap";
    const newPrincipal = PRINCIPAL_FREE_BUCKET;
    const size = BigInt(PNG_BYTES.byteLength);
    const pendingCap = (TEST_QUOTA.maxBytes * 250_000n) / 1_000_000n;
    const ledger = makeUploadLedger({
      existingRow: true,
      existingState: "pending",
      existingUploader: oldPrincipal,
      pendingSeed: { [oldPrincipal]: size, [newPrincipal]: pendingCap },
    });
    const r = await upload(ledger, "jti-new-cap-refused-0001");
    expect(r.status, String(ledger.lastError())).toBe(413);
    expect(r.body).toEqual({
      ok: false,
      reason: "pending-cap",
      code: "KST_UPLOAD_PENDING_LIMIT_EXCEEDED",
      fault: "user",
      message: "storage quota exceeded",
      repair: { id: "await-pending-release" },
    });
    expect(ledger.uploader()).toBe(oldPrincipal);
    expect(ledger.pendingBytes(oldPrincipal)).toBe(size);
    expect(ledger.pendingBytes(newPrincipal)).toBe(pendingCap);
    expect(ledger.quota()).toEqual({ totalBytes: size, objectCount: 1n });
    expect(ledger.commits()).toBe(0);
    expect(ledger.rollbacks()).toBe(1);
  });
});

describe("storage-serve — grant-only upload", () => {
  it("a principal-free grant is accepted", async () => {
    const ledger = makeUploadLedger({ existingRow: false });
    const claims: GrantClaims = {
      ...CANONICAL_CLAIMS,
      principal: null,
      allowedTypes: ["image/png"],
      exp: VALID_EXP,
      jti: "jti-no-session-0001",
    };
    const { token, row } = await mintTestGrant(claims);
    const r = await handleStorageUpload(
      {
        req: fakeReq(PNG_BYTES),
        grantToken: token,
        declaredType: "image/png",
        clientSha256: null,
        filename: "x.png",
      },
      baseDeps({
        tenantId: CANONICAL_CLAIMS.tenant,
        nowMs: () => GRANT_NOW_MS,
        allJwks: async () => [row],
        coordinator: coordinatorFromWithTxn(ledger.withTxn),
        provider: ledger.provider,
      }),
    );
    expect(r.kind).toBe("json");
    if (r.kind === "json") {
      expect(r.status).toBe(200);
      expect(r.body).toMatchObject({ ok: true });
    }
  });

  it("a grant bound to a principal → 403 wrong-principal", async () => {
    const ledger = makeUploadLedger({ existingRow: false });
    const claims: GrantClaims = {
      ...CANONICAL_CLAIMS,
      principal: "user:alice",
      allowedTypes: ["image/png"],
      exp: VALID_EXP,
      jti: "jti-mismatch-0001",
    };
    const { token, row } = await mintTestGrant(claims);
    const r = await handleStorageUpload(
      {
        req: fakeReq(PNG_BYTES),
        grantToken: token,
        declaredType: "image/png",
        clientSha256: null,
        filename: "x.png",
      },
      baseDeps({
        tenantId: CANONICAL_CLAIMS.tenant,
        nowMs: () => GRANT_NOW_MS,
        allJwks: async () => [row],
        coordinator: coordinatorFromWithTxn(ledger.withTxn),
        provider: ledger.provider,
      }),
    );
    expect(r.kind).toBe("json");
    if (r.kind === "json") {
      expect(r.status).toBe(403);
      expect(r.body).toMatchObject({
        ok: false,
        reason: "wrong-principal",
        code: "KST_UPLOAD_GRANT_INVALID",
        fault: "user",
        repair: { id: "request-new-upload-grant" },
      });
    }
    expect(ledger.putCount()).toBe(0);
  });
});

describe("storage-serve — env number strict parsing", () => {
  const saved = { ...process.env };
  afterEach(() => {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  });

  function enableStorageEnv(): void {
    process.env.DATABASE_URL = "postgres://u:p@localhost:5432/db";
    process.env.TENANT_ID = "acme";
    process.env.SERVER_HOST_AUTH_TOKEN = "unit-test-fake-bearer-0000";
    process.env.STORAGE_ENABLED = "1";
    process.env.AUTH_SECRET = "unit-test-fake-secret-do-not-use-0000";
    process.env.AUTH_ISS = "https://iss.test";
    process.env.AUTH_AUD = "aud";
    process.env.STORAGE_MAX_BYTES = "1000000";
    process.env.STORAGE_MAX_OBJECTS = "100";
    process.env.STORAGE_MAX_FILE_BYTES = "500000";
    process.env.STORAGE_PENDING_TTL_MS = "86400000";
    process.env.STORAGE_ORPHAN_GRACE_MS = "604800000";
    process.env.STORAGE_PENDING_FRACTION = "0.25";
  }

  it.each([
    ["STORAGE_MAX_FILE_BYTES", "500junk"],
    ["STORAGE_MAX_FILE_BYTES", "1.5"],
    ["STORAGE_MAX_FILE_BYTES", "9007199254740992"], // > MAX_SAFE_INTEGER
    ["STORAGE_GRANT_TTL_MS", "15min"],
    ["STORAGE_GRANT_TTL_MS", "-1"],
    ["STORAGE_MAX_BYTES", "1e6"],
    ["STORAGE_MAX_BYTES", "-10"],
  ] as const)("I9: refuses malformed %s=%s", (key, value) => {
    enableStorageEnv();
    process.env[key] = value;
    expect(() => configFromEnv()).toThrow(/integer|positive|non-negative/i);
  });

  it("16-digit safe integer accepted; >MAX_SAFE_INTEGER refused", () => {
    enableStorageEnv();
    // 1000000000000000 is 16 digits and < Number.MAX_SAFE_INTEGER
    process.env.STORAGE_MAX_FILE_BYTES = "1000000000000000";
    const cfg = configFromEnv();
    try {
      expect(cfg.storageQuota?.maxFileBytes).toBe(1_000_000_000_000_000);
    } finally {
      const pool = (cfg as { authPool?: { end(): Promise<void> } }).authPool;
      void pool?.end();
    }

    enableStorageEnv();
    // MAX_SAFE_INTEGER itself (16 digits) must also parse
    process.env.STORAGE_MAX_FILE_BYTES = String(Number.MAX_SAFE_INTEGER);
    const cfgMax = configFromEnv();
    try {
      expect(cfgMax.storageQuota?.maxFileBytes).toBe(Number.MAX_SAFE_INTEGER);
    } finally {
      const pool = (cfgMax as { authPool?: { end(): Promise<void> } }).authPool;
      void pool?.end();
    }

    enableStorageEnv();
    // MAX_SAFE_INTEGER + 1 is still 16 digits but not a safe integer
    process.env.STORAGE_MAX_FILE_BYTES = "9007199254740992";
    expect(() => configFromEnv()).toThrow(/integer|non-negative/i);
  });
});

describe("storage-serve — host boot refusals", () => {
  const roots: string[] = [];
  afterEach(async () => {
    for (const r of roots.splice(0)) {
      await rm(r, { recursive: true, force: true });
    }
  });

  function baseCfg(over: Partial<HostConfig> = {}): HostConfig {
    return {
      tenantId: "tenant-storage",
      artifactRoot: "/tmp/unused",
      port: 0,
      pg: { host: "127.0.0.1", port: 5432, user: "u", password: "p", database: "db" },
      authToken: "unit-test-fake-bearer-storage",
      budgets: {
        allocPerRequest: 4_000_000,
        residueDeadlineMs: 5_000,
      },
      storageEnabled: true,
      storageDatabase: storageDatabaseForClient({ query: async () => ({ rows: [] }) }),
      storageQuota: TEST_QUOTA,
      storageSigning: {
        store: { allJwks: async () => [] } as unknown as NonNullable<
          HostConfig["storageSigning"]
        >["store"],
        secret: "unit-test-fake-secret-do-not-use-0000",
      },
      nowSource: () => 1_700_000_000_000,
      storageNewJti: () => globalThis.crypto.randomUUID(),
      ...over,
    };
  }

  it("storageEnabled without storageQuota refuses at construction", () => {
    expect(() => new ServerHost(baseCfg({ storageQuota: undefined }))).toThrow(/storageQuota/);
  });

  it("storageEnabled without nowSource refuses at construction", () => {
    expect(
      () =>
        new ServerHost(
          baseCfg({
            nowSource: undefined,
          }),
        ),
    ).toThrow(/nowSource/);
  });

  it("storageEnabled without storageNewJti refuses at construction", () => {
    expect(
      () =>
        new ServerHost(
          baseCfg({
            storageNewJti: undefined,
          }),
        ),
    ).toThrow(/storageNewJti/);
  });

  it("host dispatch: SVG GET, HEAD, range and conditional responses retain sandbox CSP", async () => {
    const root = await mkdtemp(join(tmpdir(), "karst-storage-svg-"));
    roots.push(root);
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>';
    const bytes = new TextEncoder().encode(svg);
    const hash = `sha256-${createHash("sha256").update(bytes).digest("hex")}` as ContentHash;
    // The anonymous requester reaches the membrane for the attached object.
    const host = new ServerHost(
      baseCfg({
        artifactRoot: root,
        storageProvider: stubProvider(),
        // The serve lane reads the ledger row through the project read client.
        storageReadClient: {
          query: async (text, values) => ({
            rows:
              text === LEDGER_SQL.selectObjectByHash && values?.[0] === hash
                ? [
                    {
                      hash,
                      sizeBytes: String(bytes.length),
                      contentType: "image/svg+xml",
                      uploaderPrincipal: null,
                      uploadGrantDigest: null,
                      state: "attached",
                      createdAt: "2026-10-04T00:00:00.000Z",
                      orphanedAt: null,
                    },
                  ]
                : [],
          }),
        },
        storageMembraneAllows: async () => true,
        storageGetBytes: async () => bytes,
      }),
    );
    await host.listen();
    try {
      const requests: readonly [RequestInit, number][] = [
        [{ method: "GET" }, 200],
        [{ method: "HEAD" }, 200],
        [{ headers: { range: "bytes=0-3" } }, 206],
        [{ headers: { "if-none-match": `"${hash}"` } }, 304],
      ];
      for (const [init, status] of requests) {
        const res = await fetch(`http://127.0.0.1:${host.port()}/storage/${hash}`, init);
        expect(res.status).toBe(status);
        expect(res.headers.get("content-security-policy")).toBe(
          "sandbox; default-src 'none'; style-src 'unsafe-inline'",
        );
        expect(res.headers.get("x-content-type-options")).toBe("nosniff");
        expect(res.headers.get("content-disposition")).toBeNull();
        if (status !== 304) expect(res.headers.get("content-type")).toBe("image/svg+xml");
        const body = await res.text();
        expect(body).toBe(
          status === 304 || init.method === "HEAD" ? "" : status === 206 ? svg.slice(0, 4) : svg,
        );
      }
    } finally {
      await host.close();
    }
  });
});

describe("storage-serve — I10 upload rollback fail-closed via real handleStorageUpload", () => {
  it("I10: mid-txn failure after put rolls back — byte + ledger side effects do not persist", async () => {
    const bytes = PNG_BYTES;
    const hash = `sha256-${createHash("sha256").update(bytes).digest("hex")}` as ContentHash;

    // Staged fake state: put + ledger inserts land in mutable buffers; withTxn
    // restores the snapshot on throw (simulates PG rollback of joined put).
    const persisted = {
      puts: [] as ContentHash[],
      objects: [] as ContentHash[],
      jtis: [] as string[],
    };
    let committed = false;
    let rolledBack = false;
    let beginCount = 0;

    const provider: StorageProvider = {
      put: async (h, _b, _txn) => {
        persisted.puts.push(h);
        return { hash: h, sizeBytes: BigInt(bytes.byteLength), deduplicated: false };
      },
      get: async () => null,
      head: async () => null,
      delete: async () => {},
      list: async () => [],
    };

    const withTxn: TestTxnRunner = async (fn) => {
      beginCount += 1;
      const snap = {
        puts: [...persisted.puts],
        objects: [...persisted.objects],
        jtis: [...persisted.jtis],
      };
      try {
        const out = await fn({
          query: async (sql: string, values?: readonly unknown[]) => {
            const s = sql.toLowerCase();
            if (sql === LEDGER_SQL.advisoryHashLockProof || sql.includes("txid_current()")) {
              return {
                rows: [{ backendPid: "502", transactionId: "602", lockHeld: true }],
              };
            }
            if (s.includes("storage_grant_jti") && s.includes("insert")) {
              persisted.jtis.push(String((values?.[0] as string | undefined) ?? "j"));
              return { rows: [{ jti: values?.[0] }] };
            }
            if (s.includes("insert into karst.storage_object")) {
              persisted.objects.push(values?.[0] as ContentHash);
              return { rows: [{ hash: values?.[0] }] };
            }
            // A full quota makes the handler itself refuse AFTER put + pending insert — mid-txn,
            // before commit. A driver error would reach the handler wrapped by the port.
            if (s.includes("storage_quota") && s.includes("for update")) {
              return { rows: [{ totalBytes: TEST_QUOTA.maxBytes, objectCount: 0n }] };
            }
            if (s.includes("from karst.storage_object") && s.includes("where hash")) {
              return { rows: [] };
            }
            if (s.includes("storage_pending")) {
              return { rows: [{ principal: null, pendingBytes: 0n }] };
            }
            return { rows: [] };
          },
        } as StorageTxn);
        committed = true;
        return out;
      } catch (e) {
        // Rollback: neither byte nor ledger side effect persists
        persisted.puts = snap.puts;
        persisted.objects = snap.objects;
        persisted.jtis = snap.jtis;
        rolledBack = true;
        throw e;
      }
    };

    const claims: GrantClaims = {
      ...CANONICAL_CLAIMS,
      principal: null,
      allowedTypes: ["image/png"],
      exp: VALID_EXP,
      jti: "jti-rollback-i10-0001",
    };
    const { token, row } = await mintTestGrant(claims);

    const r = await handleStorageUpload(
      {
        req: fakeReq(bytes),
        grantToken: token,
        declaredType: "image/png",
        clientSha256: null,
        filename: "x.png",
      },
      baseDeps({
        tenantId: CANONICAL_CLAIMS.tenant,
        nowMs: () => GRANT_NOW_MS,
        allJwks: async () => [row],
        coordinator: coordinatorFromWithTxn(withTxn),
        provider,
      }),
    );

    // Handler maps over-quota → 413; does not rethrow past withTxn
    expect(r.kind).toBe("json");
    if (r.kind === "json") {
      expect(r.status).toBe(413);
      expect(r.body).toMatchObject({
        ok: false,
        reason: "over-quota",
        code: "KST_STORAGE_QUOTA_EXCEEDED",
        fault: "user",
        repair: { id: "reduce-storage-usage" },
      });
    }
    expect(beginCount).toBe(1);
    expect(committed).toBe(false);
    expect(rolledBack).toBe(true);
    // After rollback neither byte nor ledger side effect persists
    expect(persisted.puts).toEqual([]);
    expect(persisted.objects).toEqual([]);
    expect(persisted.jtis).toEqual([]);
    // Sanity: hash under test is the content hash of the PNG body
    expect(hash.startsWith("sha256-")).toBe(true);
  });
});
