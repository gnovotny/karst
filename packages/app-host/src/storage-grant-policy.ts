import {
  STORAGE_GRANT_REFUSAL_REASONS,
  type StorageGrantRefusalReason,
} from "@karst/server-operation";
import type { JwkRow } from "./storage/signing-key.js";
import { mintGrantLatest, type GrantClaims } from "./storage/index.js";

export { STORAGE_GRANT_REFUSAL_REASONS, type StorageGrantRefusalReason };

/** Upload policy named by server code. */
export type UploadGrantPolicy = {
  readonly accept: string | readonly string[];
  readonly maxBytes: number;
};

/** Quota + TTL knobs required whenever storage is enabled. */
export type StorageQuotaConfig = {
  readonly maxBytes: bigint;
  readonly maxObjects: bigint;
  readonly maxFileBytes: number;
  readonly pendingTtlMs: number;
  readonly orphanGraceMs: number;
  readonly pendingFraction: number;
  readonly grantTtlMs: number;
};

const GRANT_REFUSAL_MESSAGES: Readonly<Record<StorageGrantRefusalReason, string>> = {
  "bad-policy": "grantUpload takes { accept, maxBytes? }",
  accept: "upload policy accept is empty",
  "max-bytes": "upload policy maxBytes is outside 1..maxFileBytes",
  "no-project-database":
    "this project has no project database; declare a collection or a server function to store files",
  query: "grantUpload cannot run in a Router query; call it from an action or a server function",
};

/** KST_STORAGE_REQUEST_INVALID refusal of an upload grant, with its closed reason and typed repair. */
export class StorageGrantPolicyError extends Error {
  readonly code = "KST_STORAGE_REQUEST_INVALID" as const;
  readonly fault = "user" as const;
  readonly repair: {
    readonly id: "correct-storage-request";
    readonly params: { readonly reason: StorageGrantRefusalReason };
  };

  constructor(readonly reason: StorageGrantRefusalReason) {
    super(GRANT_REFUSAL_MESSAGES[reason]);
    this.name = "StorageGrantPolicyError";
    this.repair = { id: "correct-storage-request", params: { reason } };
  }
}

/**
 * Validate the authored `grantUpload` argument. An omitted `maxBytes` is the
 * host file cap; any other shape refuses `bad-policy` before signing.
 */
export function uploadGrantPolicy(value: unknown, quota: StorageQuotaConfig): UploadGrantPolicy {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new StorageGrantPolicyError("bad-policy");
  }
  const { accept, maxBytes, ...rest } = value as { accept?: unknown; maxBytes?: unknown };
  if (Object.keys(rest).length > 0) throw new StorageGrantPolicyError("bad-policy");
  const acceptOk =
    typeof accept === "string" ||
    (Array.isArray(accept) && accept.every((entry) => typeof entry === "string"));
  if (!acceptOk) throw new StorageGrantPolicyError("bad-policy");
  if (maxBytes !== undefined && typeof maxBytes !== "number")
    throw new StorageGrantPolicyError("bad-policy");
  return { accept: accept as string | readonly string[], maxBytes: maxBytes ?? quota.maxFileBytes };
}

function normalizeStorageAccept(accept: string | readonly string[]): string[] {
  const raw = typeof accept === "string" ? accept.split(",") : accept;
  return [...raw].map((value) => value.trim()).filter((value) => value.length > 0);
}

/**
 * The one production upload-grant policy boundary. `Storage.grantUpload`
 * enters here for quota validation, accept normalization, claims/TTL
 * construction, and signing.
 */
export async function mintStorageGrant(input: {
  readonly tenantId: string;
  readonly principal: string | null;
  readonly policy: UploadGrantPolicy;
  readonly quota: StorageQuotaConfig;
  readonly nowMs: number;
  readonly jti: string;
  readonly rows: readonly JwkRow[];
  readonly secret: string;
}): Promise<{ readonly token: string; readonly claims: GrantClaims }> {
  if (
    !Number.isInteger(input.policy.maxBytes) ||
    input.policy.maxBytes <= 0 ||
    input.policy.maxBytes > input.quota.maxFileBytes
  ) {
    throw new StorageGrantPolicyError("max-bytes");
  }
  const allowedTypes = normalizeStorageAccept(input.policy.accept);
  if (allowedTypes.length === 0) throw new StorageGrantPolicyError("accept");

  const claims: GrantClaims = {
    tenant: input.tenantId,
    principal: input.principal,
    allowedTypes,
    maxBytes: input.policy.maxBytes,
    exp: Math.floor((input.nowMs + input.quota.grantTtlMs) / 1000),
    jti: input.jti,
  };
  const token = await mintGrantLatest(claims, input.rows, input.secret, input.nowMs);
  return { token, claims };
}
