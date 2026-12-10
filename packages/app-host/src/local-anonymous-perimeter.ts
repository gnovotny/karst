/**
 * Pure decisions for the named local anonymous perimeter. `bindAddress` is the
 * caller's declaration, not proof of the bound.
 * Loopback confinement is not authorization.
 */

import type { QueryScopeId } from "@karst/server-operation/query";

import type { CtxMe } from "./me-stage.js";
import type { AnonymousSessionIncarnation } from "./server-operation-transport.js";
import { USER_ASSERTION_HEADER } from "./user-assertion-protocol.js";

const LOCAL_APP_ID_GRAMMAR = /^local-app:[a-z0-9][a-z0-9_-]{0,127}$/;

/**
 * Every route class dispatched directly by ServerHost. The matching roster is
 * deliberately separate from request paths: a namespace prefix cannot express
 * that invocation is an end-user vehicle while pin-policy is an operator
 * mount.
 *
 * The two tables below are exhaustive over this union. ServerHost dispatch is
 * still an ordered ladder, however, so the union does not make an unrelated
 * free-string branch in that ladder unrepresentable.
 */
export type PlatformMount =
  | "health"
  | "asset"
  | "storage"
  | "operation-ingress"
  | "query-ingress"
  | "pin-policy"
  | "artifact-route"
  | "http-entry";

export type PlatformMountClassification =
  | { readonly kind: "deferred" }
  | { readonly kind: "mount-perimeter" }
  | {
      readonly kind: "anonymous-admit";
      readonly surface: "asset" | "operation" | "query" | "http-entry";
    }
  | { readonly kind: "operator-perimeter" }
  | { readonly kind: "artifact-resolution" };

/**
 * Paths used by the dispatch ladder are read from this roster. Adding a mount
 * key here without adding its classification below is a compile-time error.
 * Prefix-shaped mounts carry only their namespace root; their predicate is
 * exported below so dispatch does not restate the spelling. This exhaustiveness
 * covers the roster tables, not every possible branch in ServerHost's ladder.
 */
export const PLATFORM_MOUNT_PATHS = {
  health: "health",
  asset: "",
  storage: "storage",
  "operation-ingress": "_server",
  "query-ingress": "_server/query-refresh",
  "pin-policy": "platform/pin-policy",
  "artifact-route": "",
  // An HTTP entry of the selected image's method table: any non-reserved path.
  "http-entry": "",
} as const satisfies Record<PlatformMount, string>;

export const PLATFORM_MOUNT_CLASSIFICATION = {
  health: { kind: "deferred" },
  asset: { kind: "anonymous-admit", surface: "asset" },
  storage: { kind: "mount-perimeter" },
  "operation-ingress": {
    kind: "anonymous-admit",
    surface: "operation",
  },
  "query-ingress": {
    kind: "anonymous-admit",
    surface: "query",
  },
  "pin-policy": { kind: "operator-perimeter" },
  "artifact-route": { kind: "artifact-resolution" },
  "http-entry": { kind: "anonymous-admit", surface: "http-entry" },
} as const satisfies Record<PlatformMount, PlatformMountClassification>;

export function isAssetMountPath(path: string): boolean {
  return path === PLATFORM_MOUNT_PATHS.asset || path.startsWith("assets/");
}

export function isStorageMountPath(path: string): boolean {
  return (
    path === PLATFORM_MOUNT_PATHS.storage || path.startsWith(`${PLATFORM_MOUNT_PATHS.storage}/`)
  );
}

export type AnonymousPerimeterConfigField =
  | "localAppId"
  | "bindAddress"
  | "advertisedBaseUrl"
  | "advertisedBaseUrlHost"
  | "origin"
  | "cors"
  | "zeroVehicle";

export type AnonymousPerimeterCorsInput =
  | { readonly kind: "none" }
  | { readonly kind: "allow"; readonly origins: readonly string[] }
  | { readonly kind: "reflect-request-origin" };

/**
 * Untrusted boot input. `bindAddress` is an assertion supplied to the host,
 * rather than a fact the process discovers about an enclosing publish rule.
 */
export interface AnonymousPerimeterConfigInput {
  readonly localAppId: string;
  readonly bindAddress: string;
  readonly advertisedBaseUrl: string;
  readonly origin: string;
  readonly cors: AnonymousPerimeterCorsInput;
  readonly zeroVehicle: "none" | "declared";
}

const anonymousPerimeterProfileBrand: unique symbol = Symbol("AnonymousPerimeterProfile");

/**
 * A copied, frozen product of {@link validateAnonymousPerimeterConfig}.
 *
 * The private brand discourages callers from assembling this value field by
 * field, while constructor re-validation is the runtime guarantee: a copied
 * symbol cannot bypass the gate. In particular, the CORS policy has only the
 * `none` inhabitant; a wildcard, allowlist, or reflected origin cannot be
 * represented in a validated profile.
 */
export interface AnonymousPerimeterProfile {
  readonly localAppId: string;
  readonly bindAddress: string;
  readonly advertisedBaseUrl: string;
  readonly advertisedOrigin: string;
  readonly cors: "none";
  readonly zeroVehicle: "none";
  readonly [anonymousPerimeterProfileBrand]: true;
}

export interface AnonymousPerimeterConfigRefusal {
  readonly code: "KST_LOCAL_PERIMETER_NOT_LOOPBACK";
  readonly fault: "system";
  readonly message: "anonymous perimeter configuration refused";
  readonly repair: {
    readonly id: "use-loopback-profile";
    readonly params: {
      readonly field: AnonymousPerimeterConfigField;
      readonly actual: string;
    };
  };
}

export type AnonymousPerimeterConfigResult =
  | { readonly ok: AnonymousPerimeterProfile }
  | { readonly refusal: AnonymousPerimeterConfigRefusal };

export interface AnonymousPerimeterIdentityRefusal {
  readonly code: "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN";
  readonly fault: "system";
  readonly message: "anonymous perimeter identity mismatch";
  readonly repair: {
    readonly id: "report-system-fault";
    readonly params: {
      readonly phase: "isolation-predicate";
      readonly reason: "local-app-tenant-mismatch";
    };
  };
}

export type AnonymousPerimeterHostConfigResult =
  | { readonly ok: AnonymousPerimeterProfile }
  | {
      readonly refusal: AnonymousPerimeterConfigRefusal | AnonymousPerimeterIdentityRefusal;
    };

export type AnonymousHeaderValue = string | readonly string[] | undefined;

export type AnonymousHeaderBag = Readonly<Record<string, AnonymousHeaderValue>>;

export interface AnonymousRequestDescriptor {
  readonly method: string;
  /** Normalized path: no leading slash; the initial HTML is the empty string. */
  readonly path: string;
  readonly headers: AnonymousHeaderBag;
  readonly mount: PlatformMount;
}

export interface AnonymousServingDescriptor {
  readonly state: "active" | "inactive" | "not-declared" | "pre-ready";
  readonly assetDeclared?: boolean;
  /** The resolved route; only its presence is read. */
  readonly route?: object;
  readonly authorization?: "allowed" | "denied";
}

export type AnonymousAttachmentCarrier =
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

export type AnonymousPerimeterPhase =
  | "origin-enforcement"
  | "route-separation"
  | "attachment-claim"
  | "isolation-predicate"
  | "context-mint"
  | "secret-exclusion";

export type AnonymousSurfaceField = "asset-body" | "header" | "diagnostic-payload" | "repair-param";

export type AnonymousSurfaceInput =
  | {
      readonly bytes: Uint8Array;
      /**
       * The serializer names the closed output position. JSON responses default
       * to `diagnostic-payload`; asset admission supplies `asset-body`.
       */
      readonly field?: Exclude<AnonymousSurfaceField, "header">;
    }
  /** Already decoded body text, for a scan that carries decoder state across chunks. */
  | { readonly text: string; readonly field?: Exclude<AnonymousSurfaceField, "header"> }
  | { readonly headers: AnonymousHeaderBag };

export interface AnonymousSecretRefusal {
  readonly code: "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN";
  readonly fault: "system";
  readonly message: "anonymous surface secret refused";
  readonly field: AnonymousSurfaceField;
  readonly repair: {
    readonly id: "report-system-fault";
    readonly params: {
      readonly phase: "secret-exclusion";
      readonly reason: "secret-pattern-detected";
    };
  };
}

export type AnonymousSurfaceScan = void | { readonly refusal: AnonymousSecretRefusal };

const ANONYMOUS_SECRET_PATTERNS = Object.freeze([
  /karst-canary-bearer-DO-NOT-USE/i,
  /\bDATABASE_URL\s*=/i,
  /\bpostgres(?:ql)?:\/\/[^/\s:@]+:[^/\s@]+@/i,
  /\bsk-[a-z0-9][a-z0-9_-]{8,}\b/i,
]);

function containsAnonymousSecret(value: string): boolean {
  return ANONYMOUS_SECRET_PATTERNS.some((pattern) => pattern.test(value));
}

function anonymousSecretRefusal(field: AnonymousSurfaceField): {
  readonly refusal: AnonymousSecretRefusal;
} {
  return {
    refusal: Object.freeze({
      code: "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN",
      fault: "system",
      message: "anonymous surface secret refused",
      field,
      repair: Object.freeze({
        id: "report-system-fault",
        params: Object.freeze({
          phase: "secret-exclusion",
          reason: "secret-pattern-detected",
        }),
      }),
    }),
  };
}

/**
 * Secret-canary detector over the exact bytes or headers about to cross the anonymous
 * response boundary. A clean input returns `undefined`; a hit returns one
 * stable-coded refusal and the caller must fail closed.
 */
export function scanAnonymousSurface(input: AnonymousSurfaceInput): AnonymousSurfaceScan {
  if ("headers" in input) {
    for (const [name, raw] of Object.entries(input.headers)) {
      if (containsAnonymousSecret(name)) {
        return anonymousSecretRefusal("header");
      }
      const values = Array.isArray(raw) ? raw : [raw];
      for (const value of values) {
        if (value !== undefined && containsAnonymousSecret(value)) {
          return anonymousSecretRefusal("header");
        }
      }
    }
    return undefined;
  }

  const text = "text" in input ? input.text : new TextDecoder().decode(input.bytes);
  if (!containsAnonymousSecret(text)) return undefined;
  return anonymousSecretRefusal(input.field ?? "diagnostic-payload");
}

export interface AnonymousAttachmentExtractionSite {
  readonly carrier: AnonymousAttachmentCarrier;
  readonly name: string;
  readonly coordinate: AnonymousCoordinate;
  readonly phase: Extract<AnonymousPerimeterPhase, "attachment-claim" | "isolation-predicate">;
}

/**
 * The complete request-coordinate extraction roster. The gate below iterates these sites;
 * adding a carrier to a request adapter without adding it here leaves no
 * unreviewed fallback. The six raw sites are: header fields, query parameters,
 * URL segments, JSON members, cookies, and forwarding headers.
 */
export const ANONYMOUS_ATTACHMENT_EXTRACTION_SITES = Object.freeze([
  {
    carrier: "header",
    name: "x-karst-local-app-id",
    coordinate: "localAppId",
    phase: "isolation-predicate",
  },
  {
    carrier: "header",
    name: USER_ASSERTION_HEADER,
    coordinate: "me",
    phase: "attachment-claim",
  },
  {
    carrier: "query-param",
    name: "versionId",
    coordinate: "versionId",
    phase: "isolation-predicate",
  },
  {
    carrier: "url-segment",
    name: "session",
    coordinate: "sessionIncarnation",
    phase: "isolation-predicate",
  },
  {
    carrier: "json-member",
    name: "queryScope",
    coordinate: "queryScope",
    phase: "attachment-claim",
  },
  {
    carrier: "json-member",
    name: "me",
    coordinate: "me",
    phase: "isolation-predicate",
  },
  {
    carrier: "cookie",
    name: "host-request-id",
    coordinate: "requestId",
    phase: "attachment-claim",
  },
  {
    carrier: "forwarded-header",
    name: "x-forwarded-host",
    coordinate: "tenantId",
    phase: "attachment-claim",
  },
  {
    carrier: "forwarded-header",
    name: "forwarded",
    coordinate: "tenantId",
    phase: "attachment-claim",
  },
] as const satisfies readonly AnonymousAttachmentExtractionSite[]);

export interface AnonymousAttachmentRequest {
  readonly headers?: AnonymousHeaderBag;
  /** Raw request target, including its query string. */
  readonly url?: string;
  /** Parsed JSON body. It is inspected before dispatch, write, or subscription. */
  readonly json?: unknown;
}

export interface AnonymousAttachmentRefusal {
  readonly code: "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN";
  readonly fault: "system";
  readonly message: "anonymous perimeter attachment refused";
  readonly field: AnonymousCoordinate;
  readonly carrier: AnonymousAttachmentCarrier;
  readonly repair: {
    readonly id: "report-system-fault";
    readonly params: {
      readonly phase: Extract<AnonymousPerimeterPhase, "attachment-claim" | "isolation-predicate">;
      readonly reason: "client-coordinate-present" | "attachment-isolation-mismatch";
    };
  };
}

export type AnonymousAttachmentRejection = void | { readonly refusal: AnonymousAttachmentRefusal };

interface PresentedAttachmentClaim {
  readonly carrier: AnonymousAttachmentCarrier;
  readonly name: string;
  readonly coordinate: AnonymousCoordinate;
  readonly value: unknown;
  readonly phase?: Extract<AnonymousPerimeterPhase, "attachment-claim" | "isolation-predicate">;
}

function attachmentRefusal(claim: PresentedAttachmentClaim): {
  readonly refusal: AnonymousAttachmentRefusal;
} {
  const phase =
    claim.phase ??
    (claim.carrier === "query-param" && Array.isArray(claim.value)
      ? "isolation-predicate"
      : "attachment-claim");
  return {
    refusal: Object.freeze({
      code: "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN",
      fault: "system",
      message: "anonymous perimeter attachment refused",
      field: claim.coordinate,
      carrier: claim.carrier,
      repair: Object.freeze({
        id: "report-system-fault",
        params: Object.freeze({
          phase,
          reason:
            phase === "isolation-predicate"
              ? "attachment-isolation-mismatch"
              : "client-coordinate-present",
        }),
      }),
    }),
  };
}

function isAttachmentCarrier(value: unknown): value is AnonymousAttachmentCarrier {
  return (
    value === "header" ||
    value === "query-param" ||
    value === "url-segment" ||
    value === "json-member" ||
    value === "cookie" ||
    value === "forwarded-header"
  );
}

function isAnonymousCoordinate(value: unknown): value is AnonymousCoordinate {
  return (
    value === "localAppId" ||
    value === "tenantId" ||
    value === "requestId" ||
    value === "me" ||
    value === "versionId" ||
    value === "sessionIncarnation" ||
    value === "queryScope"
  );
}

function fixtureClaim(input: unknown): PresentedAttachmentClaim | undefined {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return undefined;
  }
  const claim = input as Readonly<Record<string, unknown>>;
  if (
    !isAttachmentCarrier(claim.carrier) ||
    typeof claim.name !== "string" ||
    !isAnonymousCoordinate(claim.coordinate)
  ) {
    return undefined;
  }
  const carrier = claim.carrier;
  const name = claim.name;
  const coordinate = claim.coordinate;
  const site = ANONYMOUS_ATTACHMENT_EXTRACTION_SITES.find(
    (candidate) => candidate.carrier === carrier && candidate.name === name,
  );
  const caseFoldedSite =
    site ??
    ANONYMOUS_ATTACHMENT_EXTRACTION_SITES.find(
      (candidate) =>
        candidate.carrier === carrier && candidate.name.toLowerCase() === name.toLowerCase(),
    );
  return {
    carrier,
    name,
    coordinate,
    value: claim.value,
    // A non-canonical spelling is a presented claim. Exact extraction sites retain
    // their isolation phase, including duplicated query parameters.
    phase:
      site?.phase ??
      (caseFoldedSite === undefined
        ? undefined
        : name === caseFoldedSite.name
          ? caseFoldedSite.phase
          : "attachment-claim"),
  };
}

function claimFromRawRequest(
  input: AnonymousAttachmentRequest,
  verifiedAssertion: string | undefined,
): PresentedAttachmentClaim | undefined {
  const headers = input.headers ?? {};

  for (const site of ANONYMOUS_ATTACHMENT_EXTRACTION_SITES) {
    if (site.carrier !== "header") continue;
    for (const [name, value] of Object.entries(headers)) {
      if (value === undefined || name.toLowerCase() !== site.name) continue;
      // The request boundary verified exactly this value; the site still refuses any other.
      if (site.name === USER_ASSERTION_HEADER && value === verifiedAssertion) continue;
      return { ...site, name, value };
    }
  }

  const target = input.url ?? "";
  const question = target.indexOf("?");
  const path = question < 0 ? target : target.slice(0, question);
  const query = new URLSearchParams(question < 0 ? "" : target.slice(question + 1));
  for (const site of ANONYMOUS_ATTACHMENT_EXTRACTION_SITES) {
    if (site.carrier !== "query-param") continue;
    const values = query.getAll(site.name);
    if (values.length > 0) {
      return {
        ...site,
        value: values.length === 1 ? values[0] : values,
      };
    }
  }

  const segments = path.split("/").filter((segment) => segment.length > 0);
  for (const site of ANONYMOUS_ATTACHMENT_EXTRACTION_SITES) {
    if (site.carrier !== "url-segment") continue;
    const index = segments.indexOf(site.name);
    if (index >= 0 && segments[index + 1] !== undefined) {
      return { ...site, value: segments[index + 1] };
    }
  }

  if (typeof input.json === "object" && input.json !== null && !Array.isArray(input.json)) {
    const json = input.json as Readonly<Record<string, unknown>>;
    for (const site of ANONYMOUS_ATTACHMENT_EXTRACTION_SITES) {
      if (site.carrier === "json-member" && Object.prototype.hasOwnProperty.call(json, site.name)) {
        return { ...site, value: json[site.name] };
      }
    }
  }

  const cookies = headerValues(headers, "cookie");
  for (const rawCookie of cookies) {
    for (const pair of rawCookie.split(";")) {
      const separator = pair.indexOf("=");
      const name = (separator < 0 ? pair : pair.slice(0, separator)).trim();
      for (const site of ANONYMOUS_ATTACHMENT_EXTRACTION_SITES) {
        if (site.carrier === "cookie" && name === site.name) {
          return {
            ...site,
            value: separator < 0 ? "" : pair.slice(separator + 1).trim(),
          };
        }
      }
    }
  }

  for (const site of ANONYMOUS_ATTACHMENT_EXTRACTION_SITES) {
    if (site.carrier !== "forwarded-header") continue;
    const values = headerValues(headers, site.name);
    if (values.length > 0) {
      return {
        ...site,
        value: values.length === 1 ? values[0] : values,
      };
    }
  }
  return undefined;
}

/**
 * Request-coordinate gate. It sees raw carrier material and returns
 * before dispatch. The direct claim shape is accepted only to let the immutable
 * golden table exercise the same enumerated extraction roster.
 */
export function rejectAnonymousAttachmentClaims(
  request: unknown,
  verifiedAssertion?: string,
): AnonymousAttachmentRejection {
  const direct = fixtureClaim(request);
  if (direct !== undefined) return attachmentRefusal(direct);
  if (typeof request !== "object" || request === null || Array.isArray(request)) {
    return undefined;
  }
  const claim = claimFromRawRequest(request as AnonymousAttachmentRequest, verifiedAssertion);
  return claim === undefined ? undefined : attachmentRefusal(claim);
}

export interface AnonymousContextProfileAuthority {
  readonly localAppId: string;
}

export interface AnonymousContextServingAuthority {
  readonly versionId: string;
  readonly sessionIncarnation: AnonymousSessionIncarnation;
  readonly queryScope: QueryScopeId;
}

export interface AnonymousRequestContext {
  readonly localAppId: string;
  readonly requestId: string;
  readonly me: CtxMe | null;
  readonly versionId: string;
  readonly sessionIncarnation: AnonymousSessionIncarnation;
  readonly queryScope: QueryScopeId;
}

export interface AnonymousContextMintRefusal {
  readonly code: "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN";
  readonly fault: "system";
  readonly message: "anonymous request context could not be minted";
  readonly repair: {
    readonly id: "report-system-fault";
    readonly params: {
      readonly phase: "context-mint";
      readonly reason: "context-authority-unavailable" | "context-record-failed";
    };
  };
}

export type AnonymousContextMint =
  | { readonly context: AnonymousRequestContext }
  | { readonly refusal: AnonymousContextMintRefusal };

/**
 * Assemble the request-coordinate context only after raw carrier rejection. Every argument is a
 * host authority source; there is deliberately no request or client envelope.
 */
export function mintAnonymousContext(
  profile: AnonymousContextProfileAuthority | undefined,
  serving: AnonymousContextServingAuthority | undefined,
  requestId: string | undefined,
  me: CtxMe | null = null,
): AnonymousContextMint {
  if (
    profile === undefined ||
    typeof profile.localAppId !== "string" ||
    // This duplicate grammar is an intentional host boundary.
    !LOCAL_APP_ID_GRAMMAR.test(profile.localAppId) ||
    serving === undefined ||
    typeof serving.versionId !== "string" ||
    serving.versionId.length === 0 ||
    serving.sessionIncarnation === undefined ||
    typeof serving.sessionIncarnation !== "object" ||
    serving.sessionIncarnation === null ||
    typeof serving.sessionIncarnation.sessionId !== "string" ||
    serving.sessionIncarnation.sessionId.length === 0 ||
    !Number.isInteger(serving.sessionIncarnation.incarnation) ||
    serving.sessionIncarnation.incarnation < 0 ||
    typeof serving.queryScope !== "object" ||
    serving.queryScope === null ||
    typeof requestId !== "string" ||
    requestId.length === 0
  ) {
    return Object.freeze({
      refusal: Object.freeze({
        code: "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN" as const,
        fault: "system" as const,
        message: "anonymous request context could not be minted" as const,
        repair: Object.freeze({
          id: "report-system-fault" as const,
          params: Object.freeze({
            phase: "context-mint" as const,
            reason: "context-authority-unavailable" as const,
          }),
        }),
      }),
    });
  }
  return Object.freeze({
    context: Object.freeze({
      localAppId: profile.localAppId,
      requestId,
      me,
      versionId: serving.versionId,
      sessionIncarnation: serving.sessionIncarnation,
      queryScope: serving.queryScope,
    }),
  });
}

export interface AnonymousSessionIncarnationProducer {
  current(): AnonymousSessionIncarnation | undefined;
  /** The incarnation the next `advanceActivation` makes current; undefined once retired. */
  next(): AnonymousSessionIncarnation | undefined;
  advanceActivation(): AnonymousSessionIncarnation;
  retireProcess(): void;
}

/**
 * Host-process producer for the existing `AnonymousSessionIncarnation` type.
 *
 * This is not s readiness grant, which defers to the first
 * auth-on serving. It carries no authorization: it is only isolation identity.
 * The host supplies one process id, then each successful activation advances
 * the monotonic incarnation, in the turn its image becomes current. Existing
 * holders keep their prior host-minted scope until their ordinary disposal path
 * runs; new requests receive the new incarnation and therefore cannot attach to
 * that prior scope. One exception: a live query binding that the activation's
 * carry rule proves its successor answers the same moves to the new incarnation
 * in that turn (`queryBindingCarryDecision`, `ServerHost`), and still attaches
 * only for the user and roles it read as.
 */
export function createAnonymousSessionIncarnationProducer(
  sessionId: string,
): AnonymousSessionIncarnationProducer {
  let incarnation = 0;
  let current: AnonymousSessionIncarnation | undefined = Object.freeze({
    sessionId,
    incarnation,
  });
  return Object.freeze({
    current: () => current,
    next: () =>
      current === undefined
        ? undefined
        : Object.freeze({ sessionId, incarnation: incarnation + 1 }),
    advanceActivation: () => {
      incarnation += 1;
      current = Object.freeze({ sessionId, incarnation });
      return current;
    },
    retireProcess: () => {
      current = undefined;
    },
  });
}

export type AnonymousRefusalReason =
  | "origin-mismatch"
  | "host-mismatch"
  | "forwarding-present"
  | "pre-ready"
  | "unknown-route"
  | "inactive-version"
  | "non-exposed-route"
  | "platform-route"
  | "operator-route"
  | "authorization-denied";

export interface AnonymousRefusalCause {
  readonly code: "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN";
  readonly fault: "system";
  /** Existing narrower diagnostic retained only in the server-side record. */
  readonly originatingCode?:
    | "KST_VERSION_NOT_FOUND"
    | "KST_SERVER_OPERATION_ROUTE_NOT_FOUND"
    | "KST_LOCAL_READINESS_FAILED";
  readonly carrier?:
    | "Origin"
    | "Host"
    | "Forwarded"
    | "X-Forwarded-Host"
    | "X-Forwarded-For"
    | "X-Forwarded-Proto";
  readonly repair: {
    readonly id: "report-system-fault";
    readonly params: {
      readonly phase: "origin-enforcement" | "route-separation";
      readonly reason: AnonymousRefusalReason;
    };
  };
}

export type AnonymousRequestClassification =
  | {
      readonly admit: true;
      readonly surface: "asset" | "operation" | "query" | "http-entry";
    }
  | { readonly defer: true }
  | { readonly refuse: true; readonly cause: AnonymousRefusalCause };

/**
 * One perimeter-side record: either the narrower cause of a uniform refusal or
 * the context minted at the anonymous operation chokepoint. A refusal before a
 * served-request frame may have no serving version; absence is represented by
 * an absent `v` property, never a default or a guess.
 */
interface AnonymousPerimeterRecordBase {
  readonly requestId: string;
  readonly tenantId: string;
  readonly route: string;
  readonly v?: string;
}

export interface AnonymousPerimeterRefusalRecord extends AnonymousPerimeterRecordBase {
  readonly cause: AnonymousRefusalCause;
}

export interface AnonymousPerimeterContextRecord extends AnonymousPerimeterRecordBase {
  readonly v: string;
  readonly context: AnonymousRequestContext;
}

export type AnonymousPerimeterRecord =
  | AnonymousPerimeterRefusalRecord
  | AnonymousPerimeterContextRecord;

export type AnonymousPerimeterRecordSink = (
  record: AnonymousPerimeterRecord,
) => void | Promise<void>;

export interface AnonymousPerimeterInternalDiagnostic {
  readonly code: "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN";
  readonly fault: "system";
  readonly message: "anonymous perimeter refusal record sink failed";
  readonly repair: {
    readonly id: "report-system-fault";
    readonly params: {
      readonly phase: "route-separation";
      readonly reason: "record-sink-failed";
    };
  };
}

export type AnonymousPerimeterDiagnosticSink = (
  diagnostic: AnonymousPerimeterInternalDiagnostic,
) => void;

export const ANONYMOUS_REFUSAL_ENVELOPE = Object.freeze({
  ok: false as const,
  code: "KST_ANONYMOUS_REQUEST_REFUSED" as const,
  fault: "user" as const,
  message: "not authorized" as const,
});

function refusal(
  field: AnonymousPerimeterConfigField,
  actual: string,
): { readonly refusal: AnonymousPerimeterConfigRefusal } {
  return {
    refusal: {
      code: "KST_LOCAL_PERIMETER_NOT_LOOPBACK",
      fault: "system",
      message: "anonymous perimeter configuration refused",
      repair: {
        id: "use-loopback-profile",
        params: { field, actual },
      },
    },
  };
}

function displayed(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === null) return "null";
  if (value === undefined) return "undefined";
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return "[invalid]";
}

function loopbackAddress(value: string): boolean {
  return normalizedLoopbackAddress(value) !== undefined;
}

function normalizedLoopbackAddress(value: string): string | undefined {
  // Literal addresses only: accepting a name would delegate this decision to
  // resolution outside the host's authority.
  if (value === "::1" || value === "0:0:0:0:0:0:0:1") return "ipv6:::1";

  const octets = value.split(".");
  if (octets.length !== 4) return undefined;
  if (!octets.every((octet) => /^\d{1,3}$/.test(octet))) return undefined;
  const numbers = octets.map(Number);
  if (
    numbers[0] !== 127 ||
    !numbers.every((octet) => Number.isInteger(octet) && octet >= 0 && octet <= 255)
  ) {
    return undefined;
  }
  return `ipv4:${numbers.join(".")}`;
}

function urlHostname(url: URL): string {
  return url.hostname.startsWith("[") && url.hostname.endsWith("]")
    ? url.hostname.slice(1, -1)
    : url.hostname;
}

/**
 * Produce an `actual` URL value that is safe to put in a target-changing
 * diagnostic. A URL offence needs only scheme, host, and port; userinfo, path,
 * query, and fragment never cross the diagnostic boundary.
 */
function safeUrlActual(value: unknown): string {
  if (typeof value !== "string") return displayed(value);
  try {
    const url = new URL(value);
    return `${url.protocol}//${url.host}`;
  } catch {
    return "[invalid-url]";
  }
}

function readField(
  value: Readonly<Record<string, unknown>>,
  field: string,
): { readonly ok: unknown } | { readonly threw: true } {
  try {
    return { ok: value[field] };
  } catch {
    return { threw: true };
  }
}

function parseAdvertisedUrl(value: unknown): { readonly ok: URL } | { readonly refusal: string } {
  if (typeof value !== "string") return { refusal: displayed(value) };

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return { refusal: "[invalid-url]" };
  }

  if (
    (url.protocol !== "http:" && url.protocol !== "https:") ||
    url.username !== "" ||
    url.password !== "" ||
    url.pathname !== "/" ||
    url.search !== "" ||
    url.hash !== "" ||
    !loopbackAddress(urlHostname(url))
  ) {
    return { refusal: safeUrlActual(value) };
  }
  return { ok: url };
}

/**
 * The boot gate. It is total over runtime input: malformed or widening
 * configuration returns a coded refusal and never throws or falls through.
 */
export function validateAnonymousPerimeterConfig(
  input: AnonymousPerimeterConfigInput,
): AnonymousPerimeterConfigResult;
export function validateAnonymousPerimeterConfig(input: unknown): AnonymousPerimeterConfigResult;
export function validateAnonymousPerimeterConfig(
  input: unknown,
  hostAuthority: { readonly tenantId: string },
): AnonymousPerimeterHostConfigResult;
export function validateAnonymousPerimeterConfig(
  input: unknown,
  hostAuthority?: { readonly tenantId: string },
): AnonymousPerimeterHostConfigResult {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return refusal("bindAddress", displayed(input));
  }

  const candidate = input as Readonly<Record<string, unknown>>;
  const bindRead = readField(candidate, "bindAddress");
  if ("threw" in bindRead) {
    return refusal("bindAddress", "[unreadable]");
  }
  const bindAddress = bindRead.ok;
  if (typeof bindAddress !== "string" || !loopbackAddress(bindAddress)) {
    return refusal("bindAddress", displayed(bindAddress));
  }

  const advertisedRead = readField(candidate, "advertisedBaseUrl");
  if ("threw" in advertisedRead) {
    return refusal("advertisedBaseUrl", "[unreadable]");
  }
  const advertisedBaseUrl = advertisedRead.ok;
  const advertised = parseAdvertisedUrl(advertisedBaseUrl);
  if ("refusal" in advertised) {
    return refusal("advertisedBaseUrl", advertised.refusal);
  }

  const originRead = readField(candidate, "origin");
  if ("threw" in originRead) {
    return refusal("origin", "[unreadable]");
  }
  const advertisedOriginRead =
    originRead.ok === undefined ? readField(candidate, "advertisedOrigin") : undefined;
  if (advertisedOriginRead !== undefined && "threw" in advertisedOriginRead) {
    return refusal("origin", "[unreadable]");
  }
  const origin = originRead.ok === undefined ? advertisedOriginRead?.ok : originRead.ok;
  if (typeof origin !== "string" || origin !== advertised.ok.origin) {
    return refusal("origin", safeUrlActual(origin));
  }

  const bindCoordinate = normalizedLoopbackAddress(bindAddress);
  const advertisedCoordinate = normalizedLoopbackAddress(urlHostname(advertised.ok));
  if (
    bindCoordinate === undefined ||
    advertisedCoordinate === undefined ||
    bindCoordinate !== advertisedCoordinate
  ) {
    return refusal("advertisedBaseUrlHost", safeUrlActual(advertisedBaseUrl));
  }

  const corsRead = readField(candidate, "cors");
  if ("threw" in corsRead) {
    return refusal("cors", "[unreadable]");
  }
  const cors = corsRead.ok;
  // Raw input may ask for a widening, but the validated product below has only
  // the literal `"none"` inhabitant. No allowlist comparison enters the profile.
  if (cors !== "none") {
    if (typeof cors !== "object" || cors === null || Array.isArray(cors)) {
      return refusal("cors", displayed(cors));
    }
    const kindRead = readField(cors as Readonly<Record<string, unknown>>, "kind");
    if ("threw" in kindRead) {
      return refusal("cors", "[unreadable]");
    }
    if (kindRead.ok !== "none") {
      return refusal("cors", displayed(kindRead.ok));
    }
  }

  // This host admits only its declared local transport.
  // Refuse the arm until such a chokepoint exists; this module invents no
  // transport and cannot silently bless a vehicle it cannot gate.
  const zeroVehicleRead = readField(candidate, "zeroVehicle");
  if ("threw" in zeroVehicleRead) {
    return refusal("zeroVehicle", "[unreadable]");
  }
  if (zeroVehicleRead.ok !== "none") {
    return refusal("zeroVehicle", displayed(zeroVehicleRead.ok));
  }

  const localAppIdRead = readField(candidate, "localAppId");
  if ("threw" in localAppIdRead) {
    return refusal("localAppId", "[unreadable]");
  }
  // This duplicate grammar is an intentional host boundary.
  if (typeof localAppIdRead.ok !== "string" || !LOCAL_APP_ID_GRAMMAR.test(localAppIdRead.ok)) {
    return refusal("localAppId", displayed(localAppIdRead.ok));
  }
  if (
    hostAuthority !== undefined &&
    // Compare supplied fields here; do not import its owner.
    localAppIdRead.ok !== `local-app:${hostAuthority.tenantId}`
  ) {
    return {
      refusal: {
        code: "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN",
        fault: "system",
        message: "anonymous perimeter identity mismatch",
        repair: {
          id: "report-system-fault",
          params: {
            phase: "isolation-predicate",
            reason: "local-app-tenant-mismatch",
          },
        },
      },
    };
  }

  return {
    ok: Object.freeze({
      localAppId: localAppIdRead.ok,
      bindAddress,
      advertisedBaseUrl: advertisedBaseUrl as string,
      advertisedOrigin: origin,
      cors: "none" as const,
      zeroVehicle: "none" as const,
      [anonymousPerimeterProfileBrand]: true as const,
    }),
  };
}

function cause(
  phase: AnonymousRefusalCause["repair"]["params"]["phase"],
  reason: AnonymousRefusalReason,
  carrier?: AnonymousRefusalCause["carrier"],
  originatingCode?: NonNullable<AnonymousRefusalCause["originatingCode"]>,
): AnonymousRequestClassification {
  return {
    refuse: true,
    cause: {
      code: "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN",
      fault: "system",
      ...(carrier === undefined ? {} : { carrier }),
      ...(originatingCode === undefined ? {} : { originatingCode }),
      repair: {
        id: "report-system-fault",
        params: { phase, reason },
      },
    },
  };
}

function originCause(
  reason: Extract<
    AnonymousRefusalReason,
    "origin-mismatch" | "host-mismatch" | "forwarding-present"
  >,
  carrier: NonNullable<AnonymousRefusalCause["carrier"]>,
): AnonymousRequestClassification {
  return cause("origin-enforcement", reason, carrier);
}

function routeCause(
  reason: Exclude<
    AnonymousRefusalReason,
    "origin-mismatch" | "host-mismatch" | "forwarding-present" | "authorization-denied"
  >,
): AnonymousRequestClassification {
  switch (reason) {
    case "pre-ready":
      return cause("route-separation", reason, undefined, "KST_VERSION_NOT_FOUND");
    case "unknown-route":
      return cause("route-separation", reason, undefined, "KST_SERVER_OPERATION_ROUTE_NOT_FOUND");
    case "inactive-version":
      return cause("route-separation", reason, undefined, "KST_LOCAL_READINESS_FAILED");
    case "non-exposed-route":
    case "platform-route":
    case "operator-route":
      return cause("route-separation", reason);
  }
}

function headerValues(headers: AnonymousHeaderBag, wanted: string): readonly string[] {
  const values: string[] = [];
  for (const [name, raw] of Object.entries(headers)) {
    if (name.toLowerCase() !== wanted.toLowerCase() || raw === undefined) {
      continue;
    }
    if (typeof raw === "string") values.push(raw);
    else values.push(...raw);
  }
  return values;
}

function requestOriginRefusal(
  profile: Pick<AnonymousPerimeterProfile, "advertisedOrigin">,
  headers: AnonymousHeaderBag,
): AnonymousRequestClassification | undefined {
  const forwarding = [
    ["Forwarded", "forwarded"],
    ["X-Forwarded-Host", "x-forwarded-host"],
    ["X-Forwarded-For", "x-forwarded-for"],
    ["X-Forwarded-Proto", "x-forwarded-proto"],
  ] as const;
  for (const [carrier, name] of forwarding) {
    if (headerValues(headers, name).length > 0) {
      return originCause("forwarding-present", carrier);
    }
  }

  let advertised: URL;
  try {
    advertised = new URL(profile.advertisedOrigin);
  } catch {
    return originCause("host-mismatch", "Host");
  }

  const hosts = headerValues(headers, "host");
  if (hosts.length !== 1 || hosts[0] !== advertised.host || hosts[0]!.includes(",")) {
    return originCause("host-mismatch", "Host");
  }

  const origins = headerValues(headers, "origin");
  if (
    origins.length > 1 ||
    (origins.length === 1 && (origins[0] !== profile.advertisedOrigin || origins[0]!.includes(",")))
  ) {
    return originCause("origin-mismatch", "Origin");
  }
  return undefined;
}

/**
 * Validate and normalize the production descriptor at the untyped overload.
 * Golden tables adapt into this shape in tests; fixture-only route inference
 * does not live at the production chokepoint.
 */
function normalizeRequest(
  request: unknown,
  serving: unknown,
):
  | {
      readonly request: AnonymousRequestDescriptor;
      readonly serving: AnonymousServingDescriptor;
      readonly enforceHeaders: boolean;
    }
  | undefined {
  if (typeof request !== "object" || request === null || Array.isArray(request)) {
    return undefined;
  }
  const raw = request as Readonly<Record<string, unknown>>;
  const route = typeof raw.path === "string" ? raw.path : "";
  const path = route.startsWith("/") ? route.slice(1) : route;
  const headers =
    typeof raw.headers === "object" && raw.headers !== null && !Array.isArray(raw.headers)
      ? (raw.headers as AnonymousHeaderBag)
      : {};
  const enforceHeaders = raw.headers !== undefined;

  if (typeof raw.mount !== "string" || !(raw.mount in PLATFORM_MOUNT_CLASSIFICATION)) {
    return undefined;
  }
  const productionServing =
    typeof serving === "object" && serving !== null && !Array.isArray(serving) && "state" in serving
      ? (serving as AnonymousServingDescriptor)
      : undefined;
  if (productionServing === undefined) return undefined;
  return {
    request: {
      method: typeof raw.method === "string" ? raw.method : "",
      path,
      headers,
      mount: raw.mount as PlatformMount,
    },
    serving: productionServing,
    enforceHeaders,
  };
}

/**
 * Request-time gate. The public refusal has one shape and no category;
 * only its record-only cause distinguishes why the request was closed.
 */
export function classifyAnonymousRequest(
  profile: AnonymousPerimeterProfile,
  request: AnonymousRequestDescriptor,
  serving: AnonymousServingDescriptor,
): AnonymousRequestClassification;
export function classifyAnonymousRequest(
  profile: unknown,
  request: unknown,
  serving: unknown,
): AnonymousRequestClassification;
export function classifyAnonymousRequest(
  profile: unknown,
  request: unknown,
  serving: unknown,
): AnonymousRequestClassification {
  const normalized = normalizeRequest(request, serving);
  if (normalized === undefined) {
    return routeCause("unknown-route");
  }

  if (normalized.enforceHeaders) {
    if (
      typeof profile !== "object" ||
      profile === null ||
      Array.isArray(profile) ||
      typeof (profile as { advertisedOrigin?: unknown }).advertisedOrigin !== "string"
    ) {
      return routeCause("unknown-route");
    }
    const originRefusal = requestOriginRefusal(
      profile as Pick<AnonymousPerimeterProfile, "advertisedOrigin">,
      normalized.request.headers,
    );
    if (originRefusal !== undefined) return originRefusal;
  }

  const state = normalized.serving.state;
  if (state === "pre-ready") return routeCause("pre-ready");
  if (state === "inactive") return routeCause("inactive-version");
  if (state === "not-declared") return routeCause("unknown-route");

  const mount = normalized.request.mount;
  const classification = PLATFORM_MOUNT_CLASSIFICATION[mount];
  if (classification.kind === "anonymous-admit") {
    if (mount === "asset" && normalized.serving.assetDeclared !== true) {
      return routeCause("unknown-route");
    }
    return { admit: true, surface: classification.surface };
  }
  if (classification.kind === "deferred") {
    return { defer: true };
  }
  if (classification.kind === "mount-perimeter" || classification.kind === "operator-perimeter") {
    return normalized.serving.authorization === "denied"
      ? routeCause(
          classification.kind === "operator-perimeter" ? "operator-route" : "platform-route",
        )
      : { defer: true };
  }

  const route = normalized.serving.route;
  if (route === undefined) return routeCause("unknown-route");
  return routeCause("non-exposed-route");
}
