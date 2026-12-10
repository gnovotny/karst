declare const queryVersionIdBrand: unique symbol;
declare const queryScopeIdBrand: unique symbol;

/** Graph/service-derived semantic version. It is not a producer generation. */
export type QueryVersionId = string & {
  readonly [queryVersionIdBrand]: "QueryVersionId";
};

/**
 * Trusted-host authorization incarnation. Production code can carry and
 * compare it, but cannot construct or inspect it.
 */
export type QueryScopeId = object & {
  readonly [queryScopeIdBrand]: "QueryScopeId";
};

export interface QueryEntryKey {
  readonly versionId: QueryVersionId;
  readonly encodedArguments: string;
  readonly scope: QueryScopeId;
}

export interface QuerySubscriberIdentity {
  readonly owner: string;
  readonly occurrence: string;
}

/** Validate a graph-derived version identifier at its package boundary. */
export function queryVersionId(value: string): QueryVersionId {
  if (typeof value !== "string" || value.length === 0) {
    throw new TypeError("query version id must be a non-empty string");
  }
  return value as QueryVersionId;
}

export function subscriberIdentityKey(identity: QuerySubscriberIdentity): string {
  if (identity.owner.length === 0 || identity.occurrence.length === 0) {
    throw new TypeError("query subscriber owner and occurrence are required");
  }
  return JSON.stringify([identity.owner, identity.occurrence]);
}

export function sameQueryEntryKey(left: QueryEntryKey, right: QueryEntryKey): boolean {
  return (
    left.scope === right.scope &&
    left.versionId === right.versionId &&
    left.encodedArguments === right.encodedArguments
  );
}
