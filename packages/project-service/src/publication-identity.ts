export type ProjectVersionId = `b3:${string}`;
export type ProjectPublicationRef = `pp1_b3:${string}`;
export type ProjectContentDigest = `b3:${string}`;

import { isCanonicalId } from "@karst/crypto";

export function isProjectContentDigest(value: unknown): value is ProjectContentDigest {
  return isCanonicalId("b3:", value);
}

export function ownProjectContentDigest(
  value: unknown,
  at = "project content digest",
): ProjectContentDigest {
  if (!isProjectContentDigest(value)) throw new TypeError(`${at} must be a b3 digest`);
  return value;
}

export function ownProjectVersionId(value: unknown): ProjectVersionId {
  return ownProjectContentDigest(value, "versionId");
}

export function ownProjectPublicationRef(value: unknown): ProjectPublicationRef {
  if (!isCanonicalId("pp1_b3:", value)) {
    throw new TypeError("publicationRef is invalid");
  }
  return value;
}
