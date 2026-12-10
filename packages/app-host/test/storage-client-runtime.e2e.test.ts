/**
 * Offline flag-on storage-client-runtime journey.
 *
 * Real port-0 ServerHost + catalog-owned storage HTTP adapter, in process: one host serves
 * every case, and each case reads durable-state deltas. PG-class doubles + snapshot/rollback stand
 * in for the database — no production SQL analysis or ambient fetch.
 */
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { generateKeyRow, MemorySigningKeyStore } from "../src/storage/signing-key.js";
import { LEDGER_SQL, type ContentHash, type StorageProvider } from "../src/storage/index.js";
import {
  createHttpStorageRuntime,
  StorageComponentError,
  storageUrl,
  type BlobValue,
  type StorageFetch,
  type StorageRuntimePort,
} from "../../catalog/src/solid/storage-runtime.js";

import { POLYGLOT_MAGIC } from "./storage/fixtures/magic-bytes.js";
import { FsArtifactStore } from "../src/artifact-store.js";
import { ServerHost, type HostConfig } from "../src/host.js";
import { createPgDatabasePort } from "../src/database-port.js";
import type { PgClient } from "../src/write-stage.js";
import { testApplicationDatabasePortForClient } from "./fixtures/application-database-port.js";
import { nativeModuleFields, nativeModuleProjection } from "./fixtures/native-module.js";
import { TEST_EMITTER_ABI } from "./fixtures/test-emitter-abi.js";

type HostStats = {
  puts: number;
  commits: number;
  rollbacks: number;
  objects: number;
  bytes: number;
  quota: { totalBytes: string; objectCount: string };
};

type StorageQuotaConfig = NonNullable<HostConfig["storageQuota"]>;

/** Minimal valid PNG magic — sniffer admits image/png. */
const PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);
/** Minimal PDF magic — outside an image/* grant → type refusal. */
const PDF_BYTES = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34]);

const PRIVATE_CACHE = "private,no-store";

/** Perimeter bearer for the grant server function. */
const BEARER = "storage-client-e2e-bearer-secret";
/** Upload policies named by server code; grants are always private. */
const AVATAR_POLICY = { accept: "image/png,image/jpeg", maxBytes: 65_536 } as const;
/** The host's server function that returns `Storage.grantUpload(args.policy)`. */
const GRANT_ROUTE = "grantUpload";

type Harness = {
  origin: string;
  fetch: StorageFetch;
  httpStorage: StorageRuntimePort;
  /** Grant callback for `upload`: calls the host's server function over HTTP. */
  grant: (policy: unknown) => () => Promise<string>;
  stats: () => HostStats;
  /** Simulate app-level attach so a pending object serves as attached. */
  attach: (hash: string) => void;
  close: () => Promise<void>;
};

function contentHash(bytes: Uint8Array): string {
  return `sha256-${createHash("sha256").update(bytes).digest("hex")}`;
}

/**
 * Mutate exactly one base64url character of a JWS signature segment, preserving
 * length and alphabet so the token remains structurally valid but cryptographically invalid.
 */
function forgeJwsSignatureSegment(sig: string): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  if (sig.length === 0) {
    throw new Error("forgeJwsSignatureSegment: empty signature segment");
  }
  // Prefer a mid-segment bit flip so we do not only touch padding-adjacent edges.
  const idx = Math.min(Math.floor(sig.length / 2), sig.length - 1);
  const cur = sig[idx]!;
  const at = alphabet.indexOf(cur);
  if (at < 0) {
    throw new Error(`forgeJwsSignatureSegment: non-base64url char at ${idx}`);
  }
  const next = alphabet[(at + 1) % alphabet.length]!;
  return `${sig.slice(0, idx)}${next}${sig.slice(idx + 1)}`;
}

/**
 * Normalize the fixture's File stream. The HTTP adapter hashes via file.stream()
 * and undici may call stream() again for the body, so each call yields all bytes.
 */
function fileWithStream(bytes: Uint8Array, name: string, type: string): File {
  const file = new File([Uint8Array.from(bytes)], name, { type });
  Object.defineProperty(file, "stream", {
    configurable: true,
    value: () => {
      let index = 0;
      const chunks = [bytes];
      return {
        getReader: () => ({
          read: async () => {
            const value = chunks[index++];
            return value === undefined
              ? { done: true as const, value: undefined }
              : { done: false as const, value };
          },
          cancel: async () => undefined,
          releaseLock: () => undefined,
        }),
      };
    },
  });
  // Some fetch implementations use arrayBuffer() for the body.
  Object.defineProperty(file, "arrayBuffer", {
    configurable: true,
    value: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  });
  return file;
}

function pngFile(name = "avatar.png", bytes: Uint8Array = PNG_BYTES): File {
  return fileWithStream(bytes, name, "image/png");
}

function pdfFile(name = "report.pdf"): File {
  return fileWithStream(PDF_BYTES, name, "application/pdf");
}

function polyglotFile(): File {
  const case_ =
    POLYGLOT_MAGIC.find((c) => c.name === "polyglot-html-prefix-png") ?? POLYGLOT_MAGIC[0]!;
  return fileWithStream(case_.bytes, "avatar.png", "image/png");
}

/** One in-process ServerHost with injected PG-class doubles; durable state lives in this process. */
async function openHost(): Promise<Harness> {
  const NOW_MS = 1_700_000_000_000;
  const TENANT = "tenant-storage-client-e2e";
  const AUTH_SECRET = "storage-client-e2e-envelope-secret-00";
  const QUOTA: StorageQuotaConfig = {
    maxBytes: 10_000_000n,
    maxObjects: 1000n,
    maxFileBytes: 1_000_000,
    pendingTtlMs: 86_400_000,
    orphanGraceMs: 604_800_000,
    pendingFraction: 0.25,
    grantTtlMs: 900_000,
  };

  type ObjectState = {
    hash: ContentHash;
    sizeBytes: bigint;
    contentType: string;
    uploaderPrincipal: string;
    state: "pending" | "orphaned" | "attached";
    createdAt: string;
    orphanedAt: string | null;
  };

  type DurableState = {
    objects: Map<string, ObjectState>;
    bytes: Map<string, Uint8Array>;
    jtis: Set<string>;
    pending: Map<string, bigint>;
    quota: { totalBytes: bigint; objectCount: bigint };
  };

  function cloneState(state: DurableState): DurableState {
    return {
      objects: new Map([...state.objects.entries()].map(([k, v]) => [k, { ...v }])),
      bytes: new Map([...state.bytes.entries()].map(([k, v]) => [k, new Uint8Array(v)])),
      jtis: new Set(state.jtis),
      pending: new Map(state.pending),
      quota: { ...state.quota },
    };
  }

  const durable: DurableState = {
    objects: new Map(),
    bytes: new Map(),
    jtis: new Set(),
    pending: new Map(),
    quota: { totalBytes: 0n, objectCount: 0n },
  };

  let puts = 0;
  let commits = 0;
  let rollbacks = 0;
  let backendSeq = 700;
  let txnSeq = 800;
  let liveBackendPid = "";
  let liveTxnId = "";

  function applySql(
    state: DurableState,
    sql: string,
    values?: readonly unknown[],
  ): { rows: Array<Record<string, unknown>> } {
    const s = sql.toLowerCase();

    if (sql === LEDGER_SQL.advisoryHashLockProof || s.includes("txid_current()")) {
      if (s.includes("pg_backend_pid") && !s.includes("lockheld") && !s.includes('"lockheld"')) {
        return {
          rows: [{ backendPid: liveBackendPid, transactionId: liveTxnId }],
        };
      }
      return {
        rows: [
          {
            lockHeld: true,
            backendPid: liveBackendPid,
            transactionId: liveTxnId,
          },
        ],
      };
    }

    if (s.includes("storage_grant_jti") && s.includes("insert")) {
      const jti = String(values?.[0]);
      if (state.jtis.has(jti)) return { rows: [] };
      state.jtis.add(jti);
      return { rows: [{ jti }] };
    }

    if (s.includes("insert into karst.storage_object")) {
      const hash = String(values?.[0]);
      if (state.objects.has(hash)) return { rows: [] };
      const row: ObjectState = {
        hash: hash as ContentHash,
        sizeBytes: BigInt(String(values?.[1])),
        contentType: String(values?.[2]),
        uploaderPrincipal: String(values?.[3]),
        state: "pending",
        createdAt: String((values?.[4] as string | undefined) ?? new Date(NOW_MS).toISOString()),
        orphanedAt: null,
      };
      state.objects.set(hash, row);
      return { rows: [{ hash }] };
    }

    if (s.startsWith("with eligible as")) {
      const hash = String(values?.[0]);
      const size = BigInt(String(values?.[1]));
      const existing = state.objects.get(hash);
      if (existing === undefined || existing.state === "attached") return { rows: [] };
      if (existing.sizeBytes !== size) return { rows: [] };
      const previousState = existing.state;
      const previousUploaderPrincipal = existing.uploaderPrincipal;
      existing.contentType = String(values?.[2]);
      existing.uploaderPrincipal = String(values?.[3]);
      existing.state = "pending";
      existing.createdAt = String((values?.[4] as string | undefined) ?? existing.createdAt);
      existing.orphanedAt = null;
      return {
        rows: [{ hash, previousState, previousUploaderPrincipal }],
      };
    }

    if (s.includes("from karst.storage_object") && s.includes("where hash")) {
      const hash = String(values?.[0]);
      const row = state.objects.get(hash);
      if (row === undefined) return { rows: [] };
      return {
        rows: [
          {
            hash: row.hash,
            sizeBytes: row.sizeBytes,
            contentType: row.contentType,
            uploaderPrincipal: row.uploaderPrincipal,
            state: row.state,
            createdAt: row.createdAt,
            orphanedAt: row.orphanedAt,
          },
        ],
      };
    }

    if (s.includes("storage_quota") && s.includes("for update")) {
      return { rows: [{ ...state.quota }] };
    }

    if (s.includes("update karst.storage_quota")) {
      state.quota.totalBytes += BigInt(String(values?.[1]));
      state.quota.objectCount += BigInt(String(values?.[2]));
      return { rows: [{ ...state.quota }] };
    }

    if (s.includes("insert into karst.storage_pending")) {
      const principal = String(values?.[0]);
      if (!state.pending.has(principal)) state.pending.set(principal, 0n);
      return { rows: [] };
    }

    if (s.includes("update karst.storage_pending")) {
      const principal = String(values?.[0]);
      const delta = BigInt(String(values?.[1]));
      const current = state.pending.get(principal) ?? 0n;
      if (s.includes('"pendingbytes" = "pendingbytes" -')) {
        if (current < delta) return { rows: [] };
        state.pending.set(principal, current - delta);
      } else {
        const cap = BigInt(String(values?.[2]));
        if (current + delta > cap) return { rows: [] };
        state.pending.set(principal, current + delta);
      }
      return {
        rows: [{ principal, pendingBytes: state.pending.get(principal)! }],
      };
    }

    if (s.includes("insert into karst.storage_bytes")) {
      const hash = String(values?.[0]);
      if (state.bytes.has(hash)) return { rows: [] };
      const raw = values?.[1];
      const bytes = raw instanceof Uint8Array ? new Uint8Array(raw) : new Uint8Array();
      state.bytes.set(hash, bytes);
      return { rows: [{ hash }] };
    }
    if (s.includes("from karst.storage_bytes") && s.includes("where hash")) {
      const hash = String(values?.[0]);
      const bytes = state.bytes.get(hash);
      if (bytes === undefined) return { rows: [] };
      return {
        rows: [{ hash, bytes, sizeBytes: BigInt(bytes.byteLength) }],
      };
    }

    return { rows: [] };
  }

  // The port sends lowercase control statements; a byte parameter reaches the driver as a binary view.
  const storageDatabase = createPgDatabasePort(
    {
      connect: async () => {
        let working = cloneState(durable);
        const snapshots: DurableState[] = [];
        liveBackendPid = String(++backendSeq);
        liveTxnId = String(++txnSeq);

        return {
          query: async (statement, params) => {
            const sql = typeof statement === "string" ? statement : statement.text;
            const values = typeof statement === "string" ? params : statement.values;
            const result = (() => {
              const upper = sql.trim().toUpperCase();
              if (upper === "BEGIN") {
                snapshots.push(cloneState(working));
                return { rows: [] };
              }
              if (upper === "COMMIT") {
                durable.objects = working.objects;
                durable.bytes = working.bytes;
                durable.jtis = working.jtis;
                durable.pending = working.pending;
                durable.quota = { ...working.quota };
                snapshots.length = 0;
                commits += 1;
                return { rows: [] };
              }
              if (upper === "ROLLBACK") {
                if (snapshots[0] !== undefined) working = cloneState(snapshots[0]);
                snapshots.length = 0;
                rollbacks += 1;
                return { rows: [] };
              }
              if (upper.startsWith("SAVEPOINT ")) {
                snapshots.push(cloneState(working));
                return { rows: [] };
              }
              if (upper.startsWith("RELEASE SAVEPOINT ")) {
                if (snapshots.length > 1) snapshots.pop();
                return { rows: [] };
              }
              if (upper.startsWith("ROLLBACK TO SAVEPOINT ") || upper.startsWith("ROLLBACK TO ")) {
                if (snapshots.length > 1) {
                  working = cloneState(snapshots[snapshots.length - 1]!);
                }
                return { rows: [] };
              }
              return applySql(working, sql, values);
            })();
            return { rows: result.rows, rowCount: result.rows.length };
          },
          release: () => {
            snapshots.length = 0;
          },
        };
      },
    },
    { hostWritten: true },
  );

  const provider: StorageProvider = {
    put: async (hash, bytes, _capability, txn) => {
      puts += 1;
      if (txn !== undefined) {
        const existing = await txn.query(`select hash from karst.storage_bytes where hash = $1`, [
          hash,
        ]);
        if (existing.rows.length > 0) {
          return {
            hash,
            sizeBytes: BigInt(bytes.byteLength),
            deduplicated: true,
          };
        }
        await txn.query(
          `insert into karst.storage_bytes (hash, bytes) values ($1, $2) on conflict (hash) do nothing returning hash`,
          [hash, bytes],
        );
      } else {
        if (durable.bytes.has(hash)) {
          return {
            hash,
            sizeBytes: BigInt(bytes.byteLength),
            deduplicated: true,
          };
        }
        durable.bytes.set(hash, new Uint8Array(bytes));
      }
      return {
        hash,
        sizeBytes: BigInt(bytes.byteLength),
        deduplicated: false,
      };
    },
    get: async (hash) => {
      const bytes = durable.bytes.get(hash);
      if (bytes === undefined) return null;
      return { hash, bytes, sizeBytes: BigInt(bytes.byteLength) };
    },
    head: async (hash) => {
      const bytes = durable.bytes.get(hash);
      if (bytes === undefined) return null;
      return { hash, sizeBytes: BigInt(bytes.byteLength) };
    },
    delete: async (hash) => {
      durable.bytes.delete(hash);
    },
    list: async () => [...durable.bytes.keys()] as ContentHash[],
  };

  // The serve lane reads the ledger row through the project read client.
  const storageReadClient = {
    async query(text: string, values?: readonly unknown[]) {
      if (text !== LEDGER_SQL.selectObjectByHash) return { rows: [] };
      const row = durable.objects.get(String(values?.[0]));
      return { rows: row === undefined ? [] : [{ ...row, uploadGrantDigest: null }] };
    },
  };

  const root = await mkdtemp(join(tmpdir(), "karst-storage-client-e2e-"));
  const authStore = new MemorySigningKeyStore();
  const key = await generateKeyRow("EdDSA", AUTH_SECRET, NOW_MS, null);
  await authStore.insertJwk(key);

  let jtiSeq = 0;
  // Request records for the grant server function; its grant pin update must
  // find the row it inserted.
  const requestRecords = new Set<string>();
  const pgClient: PgClient = {
    async query(text, values) {
      if (/^insert into (?:karst\.request_records|"karst"\."request_records")/i.test(text)) {
        requestRecords.add(String(values?.[0]));
      }
      if (text.startsWith('update karst.request_records set "pins"')) {
        const requestId = String(values?.[1]);
        return { rows: requestRecords.has(requestId) ? [{ requestId }] : [] };
      }
      return { rows: [] };
    },
  };

  const host = new ServerHost({
    tenantId: TENANT,
    artifactRoot: root,
    port: 0,
    pg: { host: "127.0.0.1", port: 5432, user: "u", password: "p", database: "d" },
    authToken: BEARER,
    budgets: {
      allocPerRequest: 4_000_000,
      residueDeadlineMs: 5_000,
    },
    applicationDatabasePort: testApplicationDatabasePortForClient(pgClient),
    storageEnabled: true,
    storageQuota: QUOTA,
    nowSource: () => NOW_MS,
    storageNewJti: () => `jti-client-${String(jtiSeq++).padStart(8, "0")}`,
    storageProvider: provider,
    storageDatabase,
    storageReadClient,
    storageGetBytes: async (hash) => durable.bytes.get(hash) ?? null,
    storageMembraneAllows: async () => true,
    storageSigning: { store: authStore, secret: AUTH_SECRET },
  });

  // A client obtains a grant from a server function that calls
  // `Storage.grantUpload(policy)`.
  const artifact = {
    v: "storage-client-e2e-v1",
    tenantId: TENANT,
    emitterAbi: TEST_EMITTER_ABI,
    routes: [
      {
        path: GRANT_ROUTE,
        handler: {
          kind: "module" as const,
          module: "module.js",
          export: GRANT_ROUTE,
          id: GRANT_ROUTE,
        },
        envelope: {
          name: GRANT_ROUTE,
          effects: [
            { kind: "calls" as const, subject: "storage.grantUpload", tier: "exact" as const },
          ],
        },
        capabilityImports: [{ local: "Storage", path: ["storage"] }],
        ...nativeModuleProjection(["args"]),
      },
    ],
    ...nativeModuleFields(
      `import { Storage } from "./__karst/capabilities/storage.js";
      async function ${GRANT_ROUTE}(args) { return await Storage.grantUpload(args.policy); }
      export { ${GRANT_ROUTE} };`,
      [GRANT_ROUTE],
      "module.js",
      [],
      {
        "__karst/capabilities/storage.js":
          'import { createCapabilityNamespace } from "../runtime.js";\nexport const Storage = createCapabilityNamespace(["storage"]);\n',
      },
    ),
    nfProto: new Uint8Array(),
  };
  await new FsArtifactStore(root).publish(artifact);
  await host.listen();
  await host.activate(artifact.v);
  const origin = `http://127.0.0.1:${host.port()}`;

  const fetchImpl: StorageFetch = async (url, init) => {
    const absolute = url.startsWith("http") ? url : `${origin}${url}`;
    const headers = new Headers(init.headers);
    // File/Blob bodies do not always serialize through undici; materialize
    // bytes for upload while leaving every other init field unchanged.
    let body = init.body;
    if (typeof Blob !== "undefined" && body instanceof Blob) {
      body = Buffer.from(await body.arrayBuffer());
    }
    return globalThis.fetch(absolute, { ...init, headers, body });
  };

  return {
    origin,
    fetch: fetchImpl,
    httpStorage: createHttpStorageRuntime({ fetch: fetchImpl }),
    grant: (policy) => async () => {
      const response = await fetchImpl(`/${GRANT_ROUTE}`, {
        method: "POST",
        headers: { authorization: `Bearer ${BEARER}`, "content-type": "application/json" },
        body: JSON.stringify({ policy }),
      });
      const body = (await response.json()) as { ok: boolean; value?: unknown };
      if (!body.ok || typeof body.value !== "string") {
        throw Object.assign(new Error("grant server function refused"), { body });
      }
      return body.value;
    },
    stats: () => ({
      puts,
      commits,
      rollbacks,
      objects: durable.objects.size,
      bytes: durable.bytes.size,
      quota: {
        totalBytes: durable.quota.totalBytes.toString(),
        objectCount: durable.quota.objectCount.toString(),
      },
    }),
    attach: (hash) => {
      const row = durable.objects.get(hash);
      if (row !== undefined) {
        row.state = "attached";
        row.orphanedAt = null;
      }
    },
    close: async () => {
      await host.close();
      await rm(root, { recursive: true, force: true });
    },
  };
}

let h: Harness;

beforeAll(async () => {
  h = await openHost();
}, 60_000);

afterAll(async () => {
  await h?.close();
});

describe("storage-client-runtime e2e — flag-on offline HTTP journey", () => {
  /**
   * UPLOAD LEG NARROWED (then the old client). The surviving
   * successor is the public HTTP storage port: a grant from a server function
   * that calls `Storage.grantUpload`, upload, quota, pending/attached
   * cache-control, and the raw HEAD headers on real bytes.
   *
   * WHAT IS NO LONGER PROVED: renderer `onCommit` → `BlobValue`, and
   * Image/Attachment DOM composition.
   */
  it(
    "storage upload through a server-function grant → pending/attached cache-control",
    { timeout: 30_000 },
    async () => {
      const signal = new AbortController().signal;
      const before = h.stats();

      const blob: BlobValue = await h.httpStorage.upload({
        grant: h.grant(AVATAR_POLICY),
        file: pngFile("avatar.png"),
        signal,
      });
      expect(blob.name).toBe("avatar.png");
      expect(blob.ref).toMatch(/^sha256-[0-9a-f]{64}$/);
      expect(storageUrl(blob)).toBe(`/storage/${blob.ref}`);

      const afterUpload = h.stats();
      expect(afterUpload.objects).toBe(before.objects + 1);
      expect(afterUpload.bytes).toBe(before.bytes + 1);
      expect(BigInt(afterUpload.quota.objectCount)).toBe(BigInt(before.quota.objectCount) + 1n);
      expect(afterUpload.commits).toBeGreaterThan(before.commits);

      // Only the upload token's holder reads a pending object.
      await expect(h.httpStorage.metadata({ blob, signal })).rejects.toThrow(/not authorized/);

      // Simulate app attach → the private attached object stays no-store.
      h.attach(blob.ref);
      const attachedMeta = await h.httpStorage.metadata({ blob, signal });
      expect(attachedMeta.cache).toBe("private-no-store");

      const head = await h.fetch(storageUrl(blob), {
        method: "HEAD",
        credentials: "same-origin",
        signal,
      });
      expect(head.ok).toBe(true);
      expect(head.headers.get("cache-control")).toBe(PRIVATE_CACHE);
      expect(head.headers.get("x-karst-storage-content-type")).toBe("image/png");
    },
  );

  it(
    "forged grant and HTML/SVG-prefix polyglot refuse with registered envelopes and no durable mutation",
    { timeout: 30_000 },
    async () => {
      const signal = new AbortController().signal;

      const before = h.stats();

      // Forged grant — mint a real grant, then flip the signature segment so
      // verification fails with the registered KST_UPLOAD_GRANT_INVALID envelope (not a remint).
      const parts = (await h.grant(AVATAR_POLICY)()).split(".");
      expect(parts).toHaveLength(3);
      const originalSig = parts[2]!;
      const forgedSig = forgeJwsSignatureSegment(originalSig);
      // Cryptographically invalid, structurally valid: same length + base64url alphabet.
      expect(forgedSig).not.toBe(originalSig);
      expect(forgedSig.length).toBe(originalSig.length);
      const forgedToken = `${parts[0]}.${parts[1]}.${forgedSig}`;
      const forged = await h.fetch("/storage", {
        method: "POST",
        credentials: "same-origin",
        signal,
        headers: {
          "content-type": "image/png",
          "x-karst-grant": forgedToken,
          "x-karst-content-sha256": `sha256-${"a".repeat(64)}`,
          "x-karst-filename": "avatar.png",
        },
        body: pngFile(),
      });
      expect(forged.status).toBe(401);
      const forgedBody = (await forged.json()) as Record<string, unknown>;
      expect(forgedBody).toMatchObject({
        ok: false,
        reason: "signature",
        code: "KST_UPLOAD_GRANT_INVALID",
        fault: "user",
        message: "grant verification failed",
        repair: {
          id: "request-new-upload-grant",
          params: { reason: "signature" },
        },
      });
      const afterForged = h.stats();
      expect(afterForged.objects).toBe(before.objects);
      expect(afterForged.bytes).toBe(before.bytes);
      expect(afterForged.quota).toEqual(before.quota);

      // HTML-prefix polyglot through the real grant → upload lane.
      const polyglotBytes =
        POLYGLOT_MAGIC.find((c) => c.name === "polyglot-html-prefix-png")?.bytes ??
        POLYGLOT_MAGIC[0]!.bytes;
      const polyglotHash = contentHash(polyglotBytes);

      await expect(
        h.httpStorage.upload({
          grant: h.grant(AVATAR_POLICY),
          file: polyglotFile(),
          signal,
        }),
      ).rejects.toMatchObject({
        name: "StorageComponentError",
        status: 415,
        reason: "html-polyglot",
        code: "KST_UPLOAD_DANGEROUS_CONTENT",
        fault: "user",
        message: "upload safety check failed",
        repair: { id: "remove-dangerous-upload" },
      });

      const afterPoly = h.stats();
      expect(afterPoly.objects).toBe(before.objects);
      expect(afterPoly.bytes).toBe(before.bytes);
      expect(afterPoly.quota).toEqual(before.quota);

      // Hash must not be serveable (no durable byte/ledger commit).
      const head = await h.fetch(`/storage/${polyglotHash}`, {
        method: "HEAD",
        credentials: "same-origin",
        signal,
      });
      expect(head.status).toBe(404);
    },
  );

  it(
    "real upload type refusal preserves its coded envelope and writes no durable bytes",
    { timeout: 30_000 },
    async () => {
      const signal = new AbortController().signal;
      const before = h.stats();

      // Real HTTP adapter receives a grant-type mismatch (PDF under an image-only policy).
      let realRefusal: unknown;
      try {
        await h.httpStorage.upload({
          grant: h.grant(AVATAR_POLICY),
          file: pdfFile("evil.pdf"),
          signal,
        });
        throw new Error("expected type refusal");
      } catch (error) {
        realRefusal = error;
      }

      expect(realRefusal).toBeInstanceOf(StorageComponentError);
      const refusal = realRefusal as StorageComponentError;
      expect(refusal).toMatchObject({
        status: 415,
        reason: "grant-type-mismatch",
        code: "KST_UPLOAD_CONTENT_TYPE_NOT_ALLOWED",
        fault: "user",
        message: "upload safety check failed",
        repair: { id: "use-allowed-content-type" },
      });

      const after = h.stats();
      expect(after.objects).toBe(before.objects);
      expect(after.bytes).toBe(before.bytes);
      expect(after.quota).toEqual(before.quota);
    },
  );

  it(
    "unknown-object HEAD refusal surfaces KST_STORAGE_ACCESS_DENIED through the public storage port",
    { timeout: 30_000 },
    async () => {
      const unknownRef = `sha256-${"cd".repeat(32)}`;
      const signal = new AbortController().signal;

      await expect(
        h.httpStorage.metadata({
          blob: { ref: unknownRef, name: "missing.png" },
          signal,
        }),
      ).rejects.toMatchObject({
        name: "StorageComponentError",
        code: "KST_STORAGE_ACCESS_DENIED",
        fault: "user",
        reason: "not-found",
        status: 404,
        repair: {
          id: "check-storage-authorization",
          params: { reason: "not-found" },
        },
      });
    },
  );
});
