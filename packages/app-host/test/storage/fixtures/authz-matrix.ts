/**
 * Authorization matrix for `storage-serve`.
 * pending: the grant holder only; private: membrane scan.
 */

export type ObjectVisibility = "private" | "pending";

export type AuthzMatrixRow = {
  readonly name: string;
  readonly visibility: ObjectVisibility;
  /** Presents the grant that uploaded the object. */
  readonly holdsGrant: boolean;
  /** Can read at least one referencing record. Ignored for pending. */
  readonly membraneAllowsRead: boolean;
  readonly expect: 200 | 403;
};

export const AUTHZ_MATRIX: readonly AuthzMatrixRow[] = [
  {
    name: "pending × grant holder → 200",
    visibility: "pending",
    holdsGrant: true,
    membraneAllowsRead: false,
    expect: 200,
  },
  {
    name: "pending × no grant, membrane allow → 403",
    visibility: "pending",
    holdsGrant: false,
    membraneAllowsRead: true,
    expect: 403,
  },
  {
    name: "private × membrane allow → 200",
    visibility: "private",
    holdsGrant: false,
    membraneAllowsRead: true,
    expect: 200,
  },
  {
    name: "private × grant holder, membrane deny → 403",
    visibility: "private",
    holdsGrant: true,
    membraneAllowsRead: false,
    expect: 403,
  },
];
