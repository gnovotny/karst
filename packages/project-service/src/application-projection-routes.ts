/**
 * Helm's projection routes: the read, graph, element, catalog, check, write and selection rebase
 * behind `/__karst/application/{read,graph,element,catalog,check,write,rebase}`, the accepted
 * source listing and read behind `/__karst/application/source/{list,read}`, the accepted assets'
 * listing and bytes behind `/__karst/application/source/{assets,asset}`, and the app
 * stylesheet read and write behind `/__karst/application/stylesheet{,/write}`
 * (`app-stylesheet-protocol.ts`): each request's body is owned here (the element and catalog
 * reads' by `application-projection-codecs.ts`, the source requests' fields by the observation
 * tools) and answered by the port (`application-projection-port.ts`).
 */
import {
  ownAuthoringConfirmationV3,
  type AuthoringConfirmationV3,
} from "@karst/authoring-surface/authoring-results-v3";
import {
  ownApplicationReadRequestV1,
  ownApplicationWriteRequestV1,
  applicationWriteRequestShapeErrorV1,
  applicationReadRequestShapeErrorV1,
  type ApplicationReadRequestV1,
  type ApplicationWriteRequestV1,
} from "@karst/authoring-surface/application-projection-contract";
import {
  ownSourceTargetBasisV1,
  type SourceTargetBasisV1,
} from "@karst/authoring-surface/source-target-contract";
import {
  APPLICATION_PROJECTION_CHECK_KIND_V1,
  APPLICATION_PROJECTION_PATHS_V1,
  APPLICATION_PROJECTION_REQUEST_MAX_BYTES_V1,
  APPLICATION_PROJECTION_WRITE_KINDS_V1,
  parseApplicationProjectionCatalogRequestV1,
  parseApplicationProjectionCheckRequestV1,
  parseApplicationProjectionElementRequestV1,
  parseApplicationProjectionGraphRequestV1,
  parseApplicationProjectionReadRequestV1,
  parseApplicationProjectionWriteRequestV1,
  parseApplicationSourceAssetRequestV1,
  parseApplicationSourceAssetsRequestV1,
  parseApplicationSourceListRequestV1,
  parseApplicationSourceReadRequestV1,
  type ApplicationProjectionDiagnosticV1,
  type ApplicationProjectionGraphReplyV1,
  type ApplicationProjectionPathV1,
  type ApplicationProjectionReadReplyV1,
  type ApplicationProjectionRebaseReplyV1,
  type ApplicationProjectionRefusalV1,
  type ApplicationProjectionReplyV1,
  type ApplicationProjectionWriteOutcomeV1,
  type ApplicationSourceAssetsReplyV1,
  type ApplicationSourceListReplyV1,
  type ApplicationSourceListRequestV1,
  type ApplicationSourceReadReplyV1,
  type ApplicationSourceReadRequestV1,
} from "@karst/helm/projection-protocol";
import {
  APP_STYLESHEET_PATHS_V1,
  APP_STYLESHEET_REQUEST_MAX_BYTES_V1,
  parseAppStylesheetReadRequestV1,
  parseAppStylesheetWriteRequestV1,
  type AppStylesheetPathV1,
  type AppStylesheetReplyV1,
  type AppStylesheetWriteReplyV1,
  type AppStylesheetWriteRequestV1,
} from "@karst/helm/app-stylesheet-protocol";
import {
  projectAssetContentTypeV2,
  type ProjectAssetMimeV2,
} from "@karst/nf-transform/project-asset-roster";
import type {
  ApplicationProjectionCheckV1,
  ApplicationProjectionFactsPortV1,
} from "./application-projection-facts.js";
import {
  ownApplicationCatalogQueryV1,
  ownApplicationElementAddressV1,
  shapeError as projectionShapeError,
} from "./application-projection-codecs.js";
import {
  ownApplicationSiteRebaseV1,
  type ApplicationSiteRebaseRequestV1,
} from "./application-site-rebase.js";
import { errorDetail } from "@karst/authoring-surface/project-diagnostic";

export const PROJECT = Object.freeze({ kind: "project" as const });

/** A write's owned body. */
export interface ApplicationProjectionWriteV1 {
  readonly requestId: string;
  readonly basis: SourceTargetBasisV1;
  readonly request: ApplicationWriteRequestV1;
  /** A person's approval of the reasons an earlier `confirmation-required` reply named. */
  readonly confirmation?: AuthoringConfirmationV3;
}

export type ApplicationProjectionPortReplyV1<T> = T | ApplicationProjectionRefusalV1;

/** One asset's bytes, which the route answers as the body, not as JSON. */
interface ApplicationSourceAssetBytesV1 {
  readonly revision: 1;
  readonly outcome: "asset";
  readonly mimeType: ProjectAssetMimeV2;
  readonly bytes: Uint8Array;
}

export interface ApplicationProjectionPortV1 extends ApplicationProjectionFactsPortV1 {
  read(
    request: ApplicationReadRequestV1,
  ): Promise<ApplicationProjectionPortReplyV1<ApplicationProjectionReadReplyV1>>;
  graph(): Promise<ApplicationProjectionPortReplyV1<ApplicationProjectionGraphReplyV1>>;
  write(
    write: ApplicationProjectionWriteV1,
  ): Promise<ApplicationProjectionPortReplyV1<ApplicationProjectionWriteOutcomeV1>>;
  rebase(request: ApplicationSiteRebaseRequestV1): Promise<ApplicationProjectionRebaseReplyV1>;
  /** The app stylesheet at the accepted head (`app-stylesheet-protocol.ts`). */
  stylesheet(): Promise<ApplicationProjectionPortReplyV1<AppStylesheetReplyV1>>;
  writeStylesheet(
    write: AppStylesheetWriteRequestV1,
  ): Promise<ApplicationProjectionPortReplyV1<AppStylesheetWriteReplyV1>>;
  /** One `source_list` or `source_read` call at the accepted head; a refusal keeps the tool's diagnostics. */
  source(
    tool: "source_list" | "source_read",
    args:
      | ApplicationSourceListRequestV1
      | { readonly selections: readonly [ApplicationSourceReadRequestV1] },
  ): Promise<
    ApplicationProjectionPortReplyV1<ApplicationSourceListReplyV1 | ApplicationSourceReadReplyV1>
  >;
  /** Every project asset at the accepted head. */
  assets(): Promise<ApplicationProjectionPortReplyV1<ApplicationSourceAssetsReplyV1>>;
  /** One asset's bytes at the accepted head; a path that is no asset refuses `missing-source`. */
  asset(path: string): Promise<ApplicationProjectionPortReplyV1<ApplicationSourceAssetBytesV1>>;
}

/** A source route's refusals of the request itself by the tool, answered 400 as a malformed body is. */
const SOURCE_REQUEST_CODES: readonly string[] = [
  "KST_PATCH_REQUEST_INVALID",
  "KST_PATCH_REQUEST_TOO_LARGE",
];

/**
 * Own a write body: its envelope, then each entry's kind against the route's allowlist (KST_SOURCE_REQUEST_INVALID
 * `request-shape` naming the kind and entry), then the entries as `application_write` owns them,
 * then the basis as a project basis and the confirmation as `accept_draft` relays one.
 */
function ownApplicationProjectionWriteV1(value: unknown): ApplicationProjectionWriteV1 {
  let envelope: ReturnType<typeof parseApplicationProjectionWriteRequestV1>;
  try {
    envelope = parseApplicationProjectionWriteRequestV1(value);
  } catch {
    throw applicationWriteRequestShapeErrorV1(
      "A Helm projection write takes {requestId, basis, operations, confirmation?}, operations a non-empty list",
    );
  }
  envelope.operations.forEach((operation, index) => {
    const kind = (operation as { readonly kind?: unknown }).kind;
    if (!(APPLICATION_PROJECTION_WRITE_KINDS_V1 as readonly unknown[]).includes(kind)) {
      throw applicationWriteRequestShapeErrorV1(
        `Helm saves only ${APPLICATION_PROJECTION_WRITE_KINDS_V1.join(", ")}, not ${typeof kind === "string" ? kind : JSON.stringify(kind)}`,
        `operations[${String(index)}].kind`,
        APPLICATION_PROJECTION_WRITE_KINDS_V1.join(" | "),
        index,
      );
    }
  });
  const request = ownApplicationWriteRequestV1({ operations: envelope.operations });
  const basis = ownProjectionBasisV1(envelope.basis);
  if (envelope.confirmation === undefined)
    return Object.freeze({ requestId: envelope.requestId, basis, request });
  let confirmation: AuthoringConfirmationV3;
  try {
    confirmation = ownAuthoringConfirmationV3(envelope.confirmation, "confirmation");
  } catch (error) {
    throw applicationWriteRequestShapeErrorV1(
      `confirmation must be {assessmentId, reasons} as a confirmation-required reply gave them: ${errorDetail(error)}`,
      "confirmation",
      "{assessmentId, reasons}",
    );
  }
  return Object.freeze({ requestId: envelope.requestId, basis, request, confirmation });
}

/** Own a basis as a write's: the project basis a projection read returned (KST_SOURCE_REQUEST_INVALID otherwise). */
function ownProjectionBasisV1(value: unknown): SourceTargetBasisV1 {
  try {
    return ownSourceTargetBasisV1(value, PROJECT);
  } catch (error) {
    throw applicationWriteRequestShapeErrorV1(
      `basis must be the basis a projection read returned: ${errorDetail(error)}`,
      "basis",
      "a project basis",
    );
  }
}

/**
 * Own a check body: its envelope, then the operation's kind ({@link APPLICATION_PROJECTION_CHECK_KIND_V1}
 * only; KST_SOURCE_REQUEST_INVALID `request-shape` at `operation.kind` naming another), then the entry as
 * `application_write` owns it (a field refusal names it as `operations[0]`), then the basis as a
 * write's.
 */
function ownApplicationProjectionCheckV1(value: unknown): ApplicationProjectionCheckV1 {
  let envelope: ReturnType<typeof parseApplicationProjectionCheckRequestV1>;
  try {
    envelope = parseApplicationProjectionCheckRequestV1(value);
  } catch {
    throw applicationWriteRequestShapeErrorV1(
      "A Helm projection check takes {basis, operation}, operation one jsx.move entry as a write sends it",
    );
  }
  const kind = (envelope.operation as { readonly kind?: unknown }).kind;
  if (kind !== APPLICATION_PROJECTION_CHECK_KIND_V1) {
    throw applicationWriteRequestShapeErrorV1(
      `Helm checks only ${APPLICATION_PROJECTION_CHECK_KIND_V1}, not ${typeof kind === "string" ? kind : JSON.stringify(kind)}`,
      "operation.kind",
      APPLICATION_PROJECTION_CHECK_KIND_V1,
    );
  }
  const [operation] = ownApplicationWriteRequestV1({ operations: [envelope.operation] }).operations;
  return Object.freeze({
    basis: ownProjectionBasisV1(envelope.basis),
    operation: operation as ApplicationProjectionCheckV1["operation"],
  });
}

export const systemFault = (message: string, reason: string) =>
  Object.assign(new Error(message), {
    code: "KST_INTERNAL_FAULT",
    fault: "system" as const,
    repair: { id: "report-system-fault", params: { reason } },
  });

export const refusal = (
  diagnostics: readonly ApplicationProjectionDiagnosticV1[],
  outcome: "refused" | "uncertain" = "refused",
  extra: Pick<ApplicationProjectionRefusalV1, "basis" | "application"> = {},
): ApplicationProjectionRefusalV1 => Object.freeze({ revision: 1, outcome, diagnostics, ...extra });

type Coded = {
  readonly code: string;
  readonly fault: "user" | "system";
  readonly message: string;
  readonly repair?: ApplicationProjectionDiagnosticV1["repair"];
};
const isCoded = (error: unknown): error is Coded => {
  const carrier = error as Partial<Coded> | null;
  return (
    typeof carrier?.code === "string" &&
    /^KST_[A-Z0-9_]+$/u.test(carrier.code) &&
    (carrier.fault === "user" || carrier.fault === "system") &&
    typeof carrier.message === "string"
  );
};
const diagnosticOf = ({
  code,
  fault,
  message,
  repair,
}: Coded): ApplicationProjectionDiagnosticV1 => ({
  code,
  fault,
  message,
  ...(repair === undefined ? {} : { repair }),
});
function respond(value: unknown, status: number): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

/**
 * One request to a projection or app stylesheet route. Shape faults answer 400 before the port; a
 * port refusal 409 (400 when a source tool refused the request itself); a coded user error the
 * port throws (the writer could not be held) 409, any other failure 500.
 */
export async function handleApplicationProjectionRoute(
  bytes: Uint8Array | null,
  path: ApplicationProjectionPathV1 | AppStylesheetPathV1,
  port: ApplicationProjectionPortV1,
): Promise<Response> {
  const write =
    path === APPLICATION_PROJECTION_PATHS_V1.write || path === APP_STYLESHEET_PATHS_V1.write;
  const source =
    path === APPLICATION_PROJECTION_PATHS_V1.sourceList ||
    path === APPLICATION_PROJECTION_PATHS_V1.sourceRead ||
    path === APPLICATION_PROJECTION_PATHS_V1.sourceAssets ||
    path === APPLICATION_PROJECTION_PATHS_V1.sourceAsset;
  const shapeError =
    write || path === APPLICATION_PROJECTION_PATHS_V1.check
      ? applicationWriteRequestShapeErrorV1
      : source
        ? projectionShapeError
        : applicationReadRequestShapeErrorV1;
  const shape = (error: unknown, status = 400) =>
    respond(
      refusal([
        diagnosticOf(
          isCoded(error)
            ? error
            : (shapeError("The projection request has an invalid shape") as unknown as Coded),
        ),
      ]),
      status,
    );
  if (bytes === null) {
    return shape(shapeError("Projection routes take POST JSON"), 415);
  }
  let call: () => Promise<
    | ApplicationProjectionReplyV1
    | AppStylesheetReplyV1
    | AppStylesheetWriteReplyV1
    | ApplicationSourceAssetBytesV1
  >;
  try {
    const bound =
      path === APP_STYLESHEET_PATHS_V1.write
        ? APP_STYLESHEET_REQUEST_MAX_BYTES_V1
        : APPLICATION_PROJECTION_REQUEST_MAX_BYTES_V1;
    if (bytes.byteLength > bound)
      return shape(shapeError("The projection request is too large"), 413);
    const body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as unknown;
    if (path === APPLICATION_PROJECTION_PATHS_V1.read) {
      let raw: Readonly<Record<string, unknown>>;
      try {
        raw = parseApplicationProjectionReadRequestV1(body).request;
      } catch {
        throw shapeError(
          "A projection read takes {request}, request application_read's arguments without target",
        );
      }
      const owned = ownApplicationReadRequestV1(raw);
      call = () => port.read(owned);
    } else if (path === APPLICATION_PROJECTION_PATHS_V1.graph) {
      try {
        parseApplicationProjectionGraphRequestV1(body);
      } catch {
        throw shapeError("A projection graph read takes {}");
      }
      call = () => port.graph();
    } else if (path === APPLICATION_PROJECTION_PATHS_V1.rebase) {
      const owned = ownApplicationSiteRebaseV1(body);
      call = () => port.rebase(owned);
    } else if (path === APPLICATION_PROJECTION_PATHS_V1.element) {
      let raw: unknown;
      try {
        raw = parseApplicationProjectionElementRequestV1(body).address;
      } catch {
        throw shapeError(
          "An element read takes {address}, address an element address a projection read listed",
        );
      }
      const address = ownApplicationElementAddressV1(raw);
      call = () => port.element(address);
    } else if (path === APPLICATION_PROJECTION_PATHS_V1.catalog) {
      let raw: Readonly<Record<string, unknown>>;
      try {
        raw = parseApplicationProjectionCatalogRequestV1(body).query;
      } catch {
        throw shapeError("A catalog read takes {query}, query an object with its kind");
      }
      const query = ownApplicationCatalogQueryV1(raw);
      call = () => port.catalog(query);
    } else if (path === APP_STYLESHEET_PATHS_V1.read) {
      try {
        parseAppStylesheetReadRequestV1(body);
      } catch {
        throw shapeError("An app stylesheet read takes {}");
      }
      call = () => port.stylesheet();
    } else if (path === APP_STYLESHEET_PATHS_V1.write) {
      let envelope: ReturnType<typeof parseAppStylesheetWriteRequestV1>;
      try {
        envelope = parseAppStylesheetWriteRequestV1(body);
      } catch {
        throw shapeError(
          "An app stylesheet write takes {requestId, basis, path, text, title}, title 1 to 200 characters",
        );
      }
      const owned = { ...envelope, basis: ownProjectionBasisV1(envelope.basis) };
      call = () => port.writeStylesheet(owned);
    } else if (path === APPLICATION_PROJECTION_PATHS_V1.sourceList) {
      let args: ApplicationSourceListRequestV1;
      try {
        args = parseApplicationSourceListRequestV1(body);
      } catch {
        throw shapeError("A source listing takes {pathPrefix?, cursor?, limit?}");
      }
      call = () => port.source("source_list", args);
    } else if (path === APPLICATION_PROJECTION_PATHS_V1.sourceRead) {
      let selection: ApplicationSourceReadRequestV1;
      try {
        selection = parseApplicationSourceReadRequestV1(body);
      } catch {
        throw shapeError("A source read takes {path, startLine?, lineCount?}");
      }
      call = () => port.source("source_read", { selections: [selection] });
    } else if (path === APPLICATION_PROJECTION_PATHS_V1.sourceAssets) {
      try {
        parseApplicationSourceAssetsRequestV1(body);
      } catch {
        throw shapeError("An asset listing takes {}");
      }
      call = () => port.assets();
    } else if (path === APPLICATION_PROJECTION_PATHS_V1.sourceAsset) {
      let asset: string;
      try {
        asset = parseApplicationSourceAssetRequestV1(body).path;
      } catch {
        throw shapeError("An asset read takes {path}");
      }
      call = () => port.asset(asset);
    } else if (path === APPLICATION_PROJECTION_PATHS_V1.check) {
      const owned = ownApplicationProjectionCheckV1(body);
      call = () => port.check(owned);
    } else {
      const owned = ownApplicationProjectionWriteV1(body);
      call = () => port.write(owned);
    }
  } catch (error) {
    return shape(error);
  }
  try {
    const reply = await call();
    if (reply.outcome === "asset")
      // History's bytes are never on a shared buffer.
      return new Response(reply.bytes as Uint8Array<ArrayBuffer>, {
        status: 200,
        headers: {
          "content-type": projectAssetContentTypeV2(reply.mimeType),
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
        },
      });
    if (reply.outcome !== "refused" && reply.outcome !== "uncertain") return respond(reply, 200);
    // A write's refusal is definite: nothing saved, and a resend answers the same. Helm reads a 5xx
    // write as unknown and resends it, so whatever its fault it is never one. Elsewhere a refusal
    // made only of system faults is not the person's to repair.
    const definite = reply.outcome === "refused" && write;
    return respond(
      reply,
      !definite && reply.diagnostics.every((entry) => entry.fault === "system")
        ? 500
        : source &&
            reply.diagnostics.length > 0 &&
            reply.diagnostics.every((entry) => SOURCE_REQUEST_CODES.includes(entry.code))
          ? 400
          : 409,
    );
  } catch (error) {
    if (isCoded(error))
      return respond(refusal([diagnosticOf(error)]), error.fault === "user" ? 409 : 500);
    return respond(
      refusal([
        diagnosticOf(
          systemFault(
            `The projection route failed: ${errorDetail(error)}`,
            "helm-projection",
          ) as unknown as Coded,
        ),
      ]),
      500,
    );
  }
}
