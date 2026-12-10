import { isCanonicalId } from "@karst/crypto";
import { clientModuleUrl } from "@karst/atlas";

import type { EcosystemCandidateIdentityV1 } from "./emit-revision-core";

const GRAPH_ID = /^b3:[0-9a-f]{32}$/u;
const IDENTITY_KEYS = Object.freeze([
  "revision",
  "ecosystemCandidateDigest",
  "installedGraphIdentity",
  "sortedRequestedSpecifiers",
  "baseClientLibraryHash",
  "ecosystemModuleHash",
  "ecosystemModuleUrl",
]);

function exactRecord(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError("ecosystem candidate identity must be an object");
  }
  const record = value as Record<string, unknown>;
  const actual = Object.keys(record).sort();
  const expected = [...IDENTITY_KEYS].sort();
  if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) {
    throw new TypeError("ecosystem candidate identity has an invalid exact shape");
  }
  return record;
}

function canonicalRoster(value: unknown): readonly string[] {
  if (
    !Array.isArray(value) ||
    value.some((specifier) => typeof specifier !== "string" || specifier.length === 0)
  ) {
    throw new TypeError("ecosystem candidate requested roster must contain non-empty specifiers");
  }
  const roster = [...(value as string[])];
  if (roster.some((specifier, index) => index > 0 && roster[index - 1]! >= specifier)) {
    throw new TypeError("ecosystem candidate requested roster must be unique and sorted");
  }
  return Object.freeze(roster);
}

/** One canonical owner for the identity persisted in candidate material and the WAL. */
export function canonicalEcosystemCandidateIdentity(value: unknown): EcosystemCandidateIdentityV1 {
  const record = exactRecord(value);
  if (
    record.revision !== 1 ||
    typeof record.ecosystemCandidateDigest !== "string" ||
    !isCanonicalId("b3:", record.ecosystemCandidateDigest) ||
    typeof record.installedGraphIdentity !== "string" ||
    !GRAPH_ID.test(record.installedGraphIdentity) ||
    typeof record.baseClientLibraryHash !== "string" ||
    !isCanonicalId("b3:", record.baseClientLibraryHash) ||
    typeof record.ecosystemModuleHash !== "string" ||
    !isCanonicalId("b3:", record.ecosystemModuleHash) ||
    typeof record.ecosystemModuleUrl !== "string" ||
    record.ecosystemModuleUrl !== clientModuleUrl(record.ecosystemModuleHash)
  ) {
    throw new TypeError("ecosystem candidate identity is invalid");
  }
  return Object.freeze({
    revision: 1,
    ecosystemCandidateDigest: record.ecosystemCandidateDigest as `b3:${string}`,
    installedGraphIdentity: record.installedGraphIdentity as `b3:${string}`,
    sortedRequestedSpecifiers: canonicalRoster(record.sortedRequestedSpecifiers),
    baseClientLibraryHash: record.baseClientLibraryHash as `b3:${string}`,
    ecosystemModuleHash: record.ecosystemModuleHash as `b3:${string}`,
    ecosystemModuleUrl: record.ecosystemModuleUrl,
  });
}

/** Project the shared seven-field identity without repeating that projection at each caller. */
export function ecosystemCandidateIdentityOf(
  value: EcosystemCandidateIdentityV1,
): EcosystemCandidateIdentityV1 {
  return canonicalEcosystemCandidateIdentity({
    revision: value.revision,
    ecosystemCandidateDigest: value.ecosystemCandidateDigest,
    installedGraphIdentity: value.installedGraphIdentity,
    sortedRequestedSpecifiers: value.sortedRequestedSpecifiers,
    baseClientLibraryHash: value.baseClientLibraryHash,
    ecosystemModuleHash: value.ecosystemModuleHash,
    ecosystemModuleUrl: value.ecosystemModuleUrl,
  });
}
