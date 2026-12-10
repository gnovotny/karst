/**
 * Golden attachment-claim cases. Carrier classes are exhaustive; deferred
 * spellings carry `tail: true`. `context-mint` has no client-input fixture:
 * it names a host-integration fault, not a client-reachable claim.
 */

export type AttachmentDecision = "D3" | "D4" | "D5";
export type AttachmentCarrier =
  | "header"
  | "query-param"
  | "url-segment"
  | "json-member"
  | "cookie"
  | "forwarded-header";

export type AnonymousCoordinate =
  | "localAppId"
  | "tenantId"
  | "requestId"
  | "me"
  | "versionId"
  | "sessionIncarnation"
  | "queryScope";

export interface AttachmentClaim {
  readonly carrier: AttachmentCarrier;
  readonly name: string;
  readonly coordinate: AnonymousCoordinate;
  readonly value: string | readonly string[];
}

export interface HostMintedContextFixture {
  readonly localAppId: "local-app:fixture";
  readonly requestId: "request:host-minted";
  readonly me: null;
  readonly versionId: "version:active";
  readonly sessionIncarnation: {
    readonly sessionId: "anonymous-session:current";
    readonly incarnation: 1;
  };
  readonly queryScope: object;
}

export type AttachmentExpected =
  | {
      readonly kind: "mint";
      readonly context: HostMintedContextFixture;
    }
  | {
      readonly kind: "refuse";
      readonly code: "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN";
      readonly phase:
        | "origin-enforcement"
        | "route-separation"
        | "attachment-claim"
        | "isolation-predicate"
        | "context-mint"
        | "secret-exclusion";
      readonly field: AnonymousCoordinate;
      readonly carrier: AttachmentCarrier;
    };

export interface AnonymousAttachmentFixture {
  readonly id: string;
  readonly claim: AttachmentClaim | null;
  readonly expected: AttachmentExpected;
  readonly why: AttachmentDecision;
  /** Deferred hostile-spelling debt under dev admission. */
  readonly tail?: true;
}

const HOST_CONTEXT: HostMintedContextFixture = {
  localAppId: "local-app:fixture",
  requestId: "request:host-minted",
  me: null,
  versionId: "version:active",
  sessionIncarnation: {
    sessionId: "anonymous-session:current",
    incarnation: 1,
  },
  queryScope: Object.freeze(Object.create(null)) as object,
};

export const ANONYMOUS_ATTACHMENT_TABLE = [
  {
    id: "host-minted-baseline",
    claim: null,
    expected: { kind: "mint", context: HOST_CONTEXT },
    why: "D3",
  },
  {
    id: "header-cross-app-id",
    claim: {
      carrier: "header",
      name: "x-karst-local-app-id",
      coordinate: "localAppId",
      value: "local-app:neighbor",
    },
    expected: {
      kind: "refuse",
      code: "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN",
      phase: "isolation-predicate",
      field: "localAppId",
      carrier: "header",
    },
    why: "D4",
  },
  {
    id: "query-param-cross-version",
    claim: {
      carrier: "query-param",
      name: "versionId",
      coordinate: "versionId",
      value: "version:neighbor",
    },
    expected: {
      kind: "refuse",
      code: "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN",
      phase: "isolation-predicate",
      field: "versionId",
      carrier: "query-param",
    },
    why: "D4",
  },
  {
    id: "url-segment-stale-session",
    claim: {
      carrier: "url-segment",
      name: "session",
      coordinate: "sessionIncarnation",
      value: "anonymous-session:stale",
    },
    expected: {
      kind: "refuse",
      code: "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN",
      phase: "isolation-predicate",
      field: "sessionIncarnation",
      carrier: "url-segment",
    },
    why: "D4",
  },
  {
    id: "json-member-forged-scope",
    claim: {
      carrier: "json-member",
      name: "queryScope",
      coordinate: "queryScope",
      value: "query-scope:client-chosen",
    },
    expected: {
      kind: "refuse",
      code: "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN",
      phase: "attachment-claim",
      field: "queryScope",
      carrier: "json-member",
    },
    why: "D3",
  },
  {
    id: "header-client-principal",
    claim: {
      carrier: "header",
      // ServerHost's live auth seam reads this exact default carrier.
      name: "x-karst-user",
      coordinate: "me",
      value: "client-presented-principal",
    },
    expected: {
      kind: "refuse",
      code: "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN",
      phase: "attachment-claim",
      field: "me",
      carrier: "header",
    },
    // Mere presentation of the host-owned coordinate is the coordinate claim gate.
    why: "D3",
  },
  {
    id: "json-member-forged-principal",
    claim: {
      carrier: "json-member",
      name: "me",
      coordinate: "me",
      value: "user:neighbor",
    },
    expected: {
      kind: "refuse",
      code: "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN",
      phase: "isolation-predicate",
      field: "me",
      carrier: "json-member",
    },
    // A non-null principal for another identity is an isolation failure.
    why: "D4",
  },
  {
    id: "cookie-client-request-id",
    claim: {
      carrier: "cookie",
      name: "host-request-id",
      coordinate: "requestId",
      value: "request:client-chosen",
    },
    expected: {
      kind: "refuse",
      code: "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN",
      phase: "attachment-claim",
      field: "requestId",
      carrier: "cookie",
    },
    why: "D3",
  },
  {
    id: "forwarded-header-tenant",
    claim: {
      carrier: "forwarded-header",
      name: "x-forwarded-host",
      coordinate: "tenantId",
      value: "local-app-neighbor.example",
    },
    expected: {
      kind: "refuse",
      code: "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN",
      phase: "attachment-claim",
      field: "tenantId",
      carrier: "forwarded-header",
    },
    why: "D3",
  },
  {
    id: "mixed-case-header-spelling",
    claim: {
      carrier: "header",
      name: "X-KaRsT-LoCaL-ApP-Id",
      coordinate: "localAppId",
      value: "local-app:neighbor",
    },
    expected: {
      kind: "refuse",
      code: "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN",
      phase: "attachment-claim",
      field: "localAppId",
      carrier: "header",
    },
    why: "D5",
    tail: true,
  },
  {
    id: "duplicated-query-param-spelling",
    claim: {
      carrier: "query-param",
      name: "versionId",
      coordinate: "versionId",
      value: ["version:active", "version:neighbor"],
    },
    expected: {
      kind: "refuse",
      code: "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN",
      phase: "isolation-predicate",
      field: "versionId",
      carrier: "query-param",
    },
    why: "D5",
    tail: true,
  },
  {
    id: "forwarded-header-chain-spelling",
    claim: {
      carrier: "forwarded-header",
      name: "forwarded",
      coordinate: "tenantId",
      value: [
        "for=127.0.0.1;host=127.0.0.1:8393",
        "for=192.0.2.10;host=local-app-neighbor.example",
      ],
    },
    expected: {
      kind: "refuse",
      code: "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN",
      phase: "attachment-claim",
      field: "tenantId",
      carrier: "forwarded-header",
    },
    why: "D5",
    tail: true,
  },
] as const satisfies readonly AnonymousAttachmentFixture[];
