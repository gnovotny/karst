import type { PgClient } from "../src/write-stage.js";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { generateKeyRow, MemorySigningKeyStore } from "../src/storage/signing-key.js";
import {
  LEDGER_SQL,
  verifyGrant,
  type ContentHash,
  type StorageProvider,
} from "../src/storage/index.js";

import { FsArtifactStore } from "../src/artifact-store.js";
import type { VersionArtifact } from "../src/artifact.js";
import { ServerHost } from "../src/host.js";
import type { StorageQuotaConfig } from "../src/storage-lane.js";
import { nativeModuleFields, nativeModuleProjection } from "./fixtures/native-module.js";
import {
  applicationDatabasePortForClient,
  storageDatabaseForClient,
} from "./fixtures/application-database-port.js";
import { TEST_EMITTER_ABI } from "./fixtures/test-emitter-abi.js";

const NOW = 1_700_000_000_000;
const TENANT = "tenant-storage-e2e";
const BEARER = "tenant-storage-e2e-bearer";
const SECRET = "storage-e2e-envelope-secret-000000";
const USER = "user:real-alice";
const QUOTA: StorageQuotaConfig = {
  maxBytes: 10_000_000n,
  maxObjects: 1000n,
  maxFileBytes: 1_000_000,
  pendingTtlMs: 86_400_000,
  orphanGraceMs: 604_800_000,
  pendingFraction: 0.25,
  grantTtlMs: 60_000,
};
const SERVER_MODULE = `
  import { Storage } from "./__karst/capabilities/storage.js";

  async function grant(args) {
    return await Storage.grantUpload(args.policy);
  }
  async function pair(args) {
    return await Promise.all([
      Storage.grantUpload(args.first),
      Storage.grantUpload(args.second)
    ]);
  }
  async function writeThenGrant(args) {
    return await Storage.grantUpload(args.policy);
  }
  function detachedGrant(args) {
    Storage.grantUpload(args.policy);
    return "detached-started";
  }
  async function metadata(args) {
    return await Storage.metadata(args.ref);
  }

  export { grant, pair, writeThenGrant, detachedGrant, metadata };
`;
const CAPABILITY_MODULES = {
  "__karst/capabilities/storage.js":
    'import { createCapabilityNamespace } from "../runtime.js";\nexport const Storage = createCapabilityNamespace(["storage"]);\n',
} as const;
const STORAGE_IMPORT = [{ local: "Storage", path: ["storage"] }] as const;

type DurableRecord = {
  readonly route: string;
  readonly pins?: { readonly now?: number; readonly grants?: readonly string[] };
};

function provider(): StorageProvider {
  return {
    put: async (hash) => ({ hash, sizeBytes: 0n, deduplicated: false }),
    get: async () => null,
    head: async () => null,
    delete: async () => undefined,
    list: async () => [],
  };
}

async function post(
  port: number,
  path: string,
  args: unknown,
): Promise<{ readonly status: number; readonly body: any }> {
  const response = await fetch(`http://127.0.0.1:${port}/${path}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${BEARER}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(args),
  });
  return { status: response.status, body: await response.json() };
}

async function main(): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "karst-storage-ctx-child-"));
  const authStore = new MemorySigningKeyStore();
  const durable = new Map<string, DurableRecord>();
  const metadataRef = `sha256-${"c".repeat(64)}` as ContentHash;
  const metadataRow = {
    hash: metadataRef,
    sizeBytes: 77n,
    contentType: "image/png",
    uploaderPrincipal: USER,
    uploadGrantDigest: null,
    state: "attached" as const,
    createdAt: new Date(NOW).toISOString(),
    orphanedAt: null,
  };
  const pgClient: PgClient = {
    async query(text, values) {
      // Storage.metadata reads the ledger through `storageReadClient` (below).
      if (text === LEDGER_SQL.selectObjectByHash) {
        return { rows: values?.[0] === metadataRef ? [metadataRow] : [] };
      }
      if (/^insert into (?:karst\.request_records|"karst"\."request_records")/i.test(text)) {
        const pins = typeof values?.[4] === "string" ? JSON.parse(values[4]) : undefined;
        durable.set(String(values?.[0]), {
          route: String(values?.[2]),
          ...(pins === undefined ? {} : { pins }),
        });
      }
      if (text.startsWith('update karst.request_records set "pins"')) {
        const requestId = String(values?.[1]);
        const prior = durable.get(requestId);
        if (prior === undefined) return { rows: [] };
        durable.set(requestId, { ...prior, pins: JSON.parse(String(values?.[0])) });
        return { rows: [{ requestId }] };
      }
      return { rows: [] };
    },
  };
  let nextJti = 0;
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
    applicationDatabasePort: applicationDatabasePortForClient(pgClient),
    // A module that imports no database runs outside an application transaction; its
    // Storage.metadata reads the ledger through the host's storage read client.
    storageReadClient: pgClient,
    storageEnabled: true,
    storageDatabase: storageDatabaseForClient(pgClient),
    storageQuota: QUOTA,
    nowSource: () => NOW,
    storageNewJti: () => `jti-real-${String(nextJti++).padStart(8, "0")}`,
    storageProvider: provider(),
    storageSigning: { store: authStore, secret: SECRET },
    ctxCaps: { storage: { grantUpload: () => "attacker-controlled-grant" } },
  });

  try {
    // SES now owns the realm; graph/auth setup after host construction mirrors
    // the long-lived process, where compilation and key rotation happen later.
    const key = await generateKeyRow("EdDSA", SECRET, NOW, null);
    await authStore.insertJwk(key);
    const avatarPolicy = { accept: "image/png", maxBytes: 4096 };
    const attachmentPolicy = { accept: "application/pdf", maxBytes: 8192 };
    const grantEffects = [
      { kind: "calls" as const, subject: "storage.grantUpload", tier: "exact" as const },
    ];
    const artifact: VersionArtifact = {
      v: "storage-ctx-e2e-v1",
      tenantId: TENANT,
      emitterAbi: TEST_EMITTER_ABI,
      routes: [
        {
          path: "grant",
          handler: { kind: "module", module: "module.js", export: "grant", id: "grant" },
          envelope: { name: "grant", effects: grantEffects },
          capabilityImports: STORAGE_IMPORT,
          ...nativeModuleProjection(["args"]),
        },
        {
          path: "pair",
          handler: { kind: "module", module: "module.js", export: "pair", id: "pair" },
          envelope: { name: "pair", effects: grantEffects },
          capabilityImports: STORAGE_IMPORT,
          ...nativeModuleProjection(["args"]),
        },
        {
          path: "writeThenGrant",
          handler: {
            kind: "module",
            module: "module.js",
            export: "writeThenGrant",
            id: "writeThenGrant",
          },
          envelope: { name: "writeThenGrant", effects: grantEffects },
          capabilityImports: STORAGE_IMPORT,
          ...nativeModuleProjection(["args"]),
        },
        {
          path: "detachedGrant",
          handler: {
            kind: "module",
            module: "module.js",
            export: "detachedGrant",
            id: "detachedGrant",
          },
          envelope: { name: "detachedGrant", effects: grantEffects },
          capabilityImports: STORAGE_IMPORT,
          ...nativeModuleProjection(["args"]),
        },
        {
          path: "metadata",
          handler: { kind: "module", module: "module.js", export: "metadata", id: "metadata" },
          envelope: {
            name: "metadata",
            effects: [{ kind: "reads", subject: "storage", tier: "entity" }],
          },
          capabilityImports: STORAGE_IMPORT,
          ...nativeModuleProjection(["args"]),
        },
      ],
      ...nativeModuleFields(
        SERVER_MODULE,
        ["grant", "pair", "writeThenGrant", "detachedGrant", "metadata"],
        "module.js",
        [],
        CAPABILITY_MODULES,
      ),
      nfProto: new Uint8Array(),
    };
    await new FsArtifactStore(root).publish(artifact);
    await host.listen();
    await host.activate(artifact.v);

    const avatar = await post(host.port(), "grant", { policy: avatarPolicy });
    const attachment = await post(host.port(), "grant", { policy: attachmentPolicy });
    const avatarToken = avatar.body.value as string;
    const attachmentToken = attachment.body.value as string;
    const avatarClaims = await verifyGrant(avatarToken, [key], {
      tenant: TENANT,
      principal: null,
      nowMs: NOW,
    });
    const attachmentClaims = await verifyGrant(attachmentToken, [key], {
      tenant: TENANT,
      principal: null,
      nowMs: NOW,
    });
    const recordsFor = (route: string): DurableRecord[] =>
      [...durable.values()].filter((record) => record.route === route);

    const pair = await post(host.port(), "pair", {
      first: avatarPolicy,
      second: attachmentPolicy,
    });
    const late = await post(host.port(), "writeThenGrant", {
      title: "written-first",
      policy: avatarPolicy,
    });
    const detached = await post(host.port(), "detachedGrant", { policy: avatarPolicy });
    const metadata = await post(host.port(), "metadata", { ref: metadataRef });
    // Above the host file cap: refused before signing, so nothing is pinned.
    const refused = await post(host.port(), "grant", {
      policy: { accept: "image/png", maxBytes: QUOTA.maxFileBytes + 1 },
    });

    process.stdout.write(
      `${JSON.stringify({
        status: {
          avatar: avatar.status,
          attachment: attachment.status,
          pair: pair.status,
          late: late.status,
          detached: detached.status,
          metadata: metadata.status,
          refused: refused.status,
        },
        maliciousOverrideBlocked: avatarToken !== "attacker-controlled-grant",
        distinctTokens: avatarToken !== attachmentToken,
        avatarClaims,
        attachmentClaims,
        grantPins: recordsFor("grant").map((record) => record.pins?.grants),
        grantTokens: [avatarToken, attachmentToken],
        pairPinsMatch:
          JSON.stringify(recordsFor("pair")[0]?.pins?.grants) === JSON.stringify(pair.body.value),
        latePinMatch: recordsFor("writeThenGrant")[0]?.pins?.grants?.[0] === late.body.value,
        detachedValue: detached.body.value,
        detachedPinCount: recordsFor("detachedGrant")[0]?.pins?.grants?.length ?? 0,
        metadata: metadata.body.value,
        refusedCode: refused.body.code,
        refusedRepair: refused.body.repair ?? null,
        refusedGrantPins: recordsFor("grant").at(-1)?.pins?.grants ?? null,
      })}\n`,
    );
  } finally {
    await host.close();
    await rm(root, { recursive: true, force: true });
  }
}

await main();
