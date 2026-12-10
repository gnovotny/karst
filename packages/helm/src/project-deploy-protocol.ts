/**
 * `POST /__karst/project/deploy` (`docs/specs/helm.md#browser-routes`): Helm's Deploy, which turns
 * the accepted project into a public `workers.dev` app on a temporary Cloudflare account. The
 * service process runs the whole deploy and keeps each account's token in the project's host state
 * for Delete; no reply carries it. Both the service and the Helm channel parse with this module.
 *
 * Commands, each answered 200 with a `ProjectDeployStatusV1` unless refused:
 *
 * - `{ kind: "status", deployId? }`: whether Deploy can run, the latest deploy and the list. With
 *   `deployId` of a deploy that neither runs, nor is the latest, nor is listed (the service process
 *   ended mid-deploy), that deploy answers `failed` with KST_CLOUDFLARE_DEPLOY_INTERRUPTED.
 * - `{ kind: "deploy", acceptTerms: true }`: starts a deploy; 202 with it `running`. A deploy
 *   already running is joined. `acceptTerms` is the person's acceptance of Cloudflare's terms
 *   (`CLOUDFLARE_TERMS_URLS`). Deploy unavailable: 409 with the availability's diagnostic.
 * - `{ kind: "update", deployId, resetData? }`: replaces that live deploy's app in place, keeping its
 *   link; 202 with it `running` under an id of its own, `updates` naming the deploy. A changed
 *   database schema fails with KST_CLOUDFLARE_UPDATE_RESETS_DATA unless `resetData` is true, which
 *   lets the update empty the database. A running deploy or update is joined; a deploy that is not
 *   live answers the status unchanged. 409 while its Delete runs, as its Delete is while it updates.
 * - `{ kind: "delete", deployId }`: deletes that listed deploy's Worker and D1 database and drops
 *   its row. A deploy that is not listed, or whose Delete is gone, answers the status unchanged.
 * - `{ kind: "forget", deployId }`: drops an ended (expired or token-refused) deploy's row without
 *   calling Cloudflare; a live one refuses 409 KST_HISTORY_REQUEST_INVALID `unsupported-operation`
 *   (Delete removes it).
 *
 * A refusal is the export route's `ProjectExportRefusalV1`: 400 (shape), 413 (bound), 415 (not POST
 * JSON), 409 (Deploy unavailable, or a Delete Cloudflare refused). The path answers 404 where the
 * service has no Deploy: without an exporter.
 */
import type {
  ProjectExportRefusalV1,
  ProjectExportWireDiagnosticV1,
} from "./project-export-protocol";

export const PROJECT_DEPLOY_PATH = "/__karst/project/deploy";
export const PROJECT_DEPLOY_COMMAND_MAX_BYTES = 1024;
/**
 * Past this many rows, a new deploy evicts the oldest ended row; live rows are never evicted, so
 * the list can be longer while they last.
 */
export const PROJECT_DEPLOY_LIST_MAX = 20;

/**
 * Cloudflare's terms, as wrangler@4.158.0 links them (`TEMPORARY_TERMS_URLS`). Helm's confirmation
 * states wrangler's `TEMPORARY_TERMS_NOTICE` with these as its links; the account request names them.
 */
export const CLOUDFLARE_TERMS_URLS = Object.freeze({
  termsOfService: "https://www.cloudflare.com/terms/",
  privacyPolicy: "https://www.cloudflare.com/privacypolicy/",
});

export type ProjectDeployStageV1 = "exporting" | "building" | "creating-account" | "uploading";
export const PROJECT_DEPLOY_STAGES: readonly ProjectDeployStageV1[] = Object.freeze([
  "exporting",
  "building",
  "creating-account",
  "uploading",
]);

/**
 * What a listed deploy still offers: `available` while the service holds its token and it has not
 * expired; `expired` past `expiresAt`; `token-refused` when Cloudflare refused the token on a
 * Delete (the account was claimed or is gone). Only `available` offers the claim link and Delete.
 */
export type ProjectDeployStandingV1 = "available" | "expired" | "token-refused";

/** One listed deploy. The claim link goes only with `available`. */
export type ProjectDeployRecordV1 = {
  readonly deployId: string;
  /** When the deploy finished, ms since the epoch. */
  readonly deployedAt: number;
  /** When its latest update finished; null without one. */
  readonly updatedAt: number | null;
  /** The accepted revision its running version was built from. */
  readonly acceptedRevisionId: string;
  /** `https://<worker>.<subdomain>.workers.dev`. */
  readonly url: string;
  /** When Cloudflare deletes the account unless claimed, ms since the epoch. */
  readonly expiresAt: number;
} & (
  | { readonly standing: "available"; readonly claimUrl: string }
  | { readonly standing: "expired" | "token-refused" }
);

export type ProjectDeployStateV1 =
  | { readonly kind: "idle" }
  | {
      readonly kind: "running";
      readonly deployId: string;
      readonly stage: ProjectDeployStageV1;
      /** The listed deploy an update replaces; absent for a Deploy. */
      readonly updates?: string;
    }
  /** Its row, while kept, is in the status's `deploys`. */
  | { readonly kind: "deployed"; readonly deployId: string }
  /** The update `deployId` replaced the listed deploy `updates`. */
  | { readonly kind: "updated"; readonly deployId: string; readonly updates: string }
  | {
      readonly kind: "failed";
      readonly deployId: string;
      readonly updates?: string;
      readonly diagnostics: readonly [
        ProjectExportWireDiagnosticV1,
        ...ProjectExportWireDiagnosticV1[],
      ];
    }
  | { readonly kind: "deleted"; readonly deployId: string };

export type ProjectDeployAvailabilityV1 =
  | { readonly available: true }
  | { readonly available: false; readonly diagnostic: ProjectExportWireDiagnosticV1 };

export interface ProjectDeployStatusV1 {
  readonly revision: 3;
  readonly outcome: "deploy-status";
  readonly availability: ProjectDeployAvailabilityV1;
  /** The latest deploy this service process ran or deleted. */
  readonly deploy: ProjectDeployStateV1;
  /** The listed deploys, newest first (`PROJECT_DEPLOY_LIST_MAX`). */
  readonly deploys: readonly ProjectDeployRecordV1[];
  /**
   * Why the list's latest change is not saved yet: each status read saves it again. Until it is
   * saved, a reload shows the list as it was.
   */
  readonly unsaved?: ProjectExportWireDiagnosticV1;
}

export type ProjectDeployCommandV1 =
  | { readonly kind: "status"; readonly deployId?: string }
  | { readonly kind: "deploy"; readonly acceptTerms: true }
  | { readonly kind: "update"; readonly deployId: string; readonly resetData?: true }
  | { readonly kind: "delete"; readonly deployId: string }
  | { readonly kind: "forget"; readonly deployId: string };

export type ProjectDeployRefusalV1 = ProjectExportRefusalV1;

function record(value: unknown, what: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new TypeError(`Invalid project deploy ${what}`);
  return value as Record<string, unknown>;
}
function keys(v: Record<string, unknown>, required: readonly string[], optional: string[] = []) {
  return (
    required.every((key) => Object.hasOwn(v, key)) &&
    Object.keys(v).every((key) => required.includes(key) || optional.includes(key))
  );
}
function text(value: unknown, max: number): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= max;
}
const DEPLOY_ID = /^[A-Za-z0-9-]{1,64}$/u;
function deployId(value: unknown): string {
  if (typeof value !== "string" || !DEPLOY_ID.test(value))
    throw new TypeError("Invalid project deploy id");
  return value;
}
function httpsUrl(value: unknown): string {
  if (!text(value, 2048)) throw new TypeError("Invalid project deploy URL");
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new TypeError("Invalid project deploy URL");
  }
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "")
    throw new TypeError("Invalid project deploy URL");
  return value;
}

function diagnostic(value: unknown): ProjectExportWireDiagnosticV1 {
  const d = record(value, "diagnostic");
  if (
    !keys(d, ["code", "message"], ["fault", "repair"]) ||
    !text(d.code, 48) ||
    !/^KST_[A-Z0-9_]+$/u.test(d.code) ||
    !text(d.message, 8192) ||
    (d.fault !== undefined && d.fault !== "user" && d.fault !== "system") ||
    (d.repair !== undefined &&
      (d.repair === null || typeof d.repair !== "object" || Array.isArray(d.repair)))
  ) {
    throw new TypeError("Invalid project deploy diagnostic");
  }
  return d as unknown as ProjectExportWireDiagnosticV1;
}

/** Owns a request body. */
export function parseProjectDeployCommandV1(value: unknown): ProjectDeployCommandV1 {
  const v = record(value, "command");
  if (v.kind === "status" && keys(v, ["kind"], ["deployId"]))
    return Object.freeze(
      v.deployId === undefined
        ? { kind: "status" }
        : { kind: "status", deployId: deployId(v.deployId) },
    );
  if (v.kind === "deploy" && keys(v, ["kind", "acceptTerms"]) && v.acceptTerms === true)
    return Object.freeze({ kind: "deploy", acceptTerms: true });
  if (
    v.kind === "update" &&
    keys(v, ["kind", "deployId"], ["resetData"]) &&
    (v.resetData === undefined || v.resetData === true)
  )
    return Object.freeze({
      kind: "update",
      deployId: deployId(v.deployId),
      ...(v.resetData === true ? { resetData: true as const } : {}),
    });
  if ((v.kind === "delete" || v.kind === "forget") && keys(v, ["kind", "deployId"]))
    return Object.freeze({ kind: v.kind, deployId: deployId(v.deployId) });
  throw new TypeError("Invalid project deploy command");
}

const updates = (v: Record<string, unknown>): { readonly updates?: string } =>
  v.updates === undefined ? {} : { updates: deployId(v.updates) };

function state(value: unknown): ProjectDeployStateV1 {
  const v = record(value, "state");
  if (v.kind === "idle" && keys(v, ["kind"])) return Object.freeze({ kind: "idle" });
  if (v.kind === "running" && keys(v, ["kind", "deployId", "stage"], ["updates"])) {
    if (!PROJECT_DEPLOY_STAGES.includes(v.stage as ProjectDeployStageV1))
      throw new TypeError("Invalid project deploy stage");
    return Object.freeze({
      kind: "running",
      deployId: deployId(v.deployId),
      stage: v.stage as ProjectDeployStageV1,
      ...updates(v),
    });
  }
  if (v.kind === "deployed" && keys(v, ["kind", "deployId"]))
    return Object.freeze({ kind: "deployed", deployId: deployId(v.deployId) });
  if (v.kind === "updated" && keys(v, ["kind", "deployId", "updates"]))
    return Object.freeze({
      kind: "updated",
      deployId: deployId(v.deployId),
      updates: deployId(v.updates),
    });
  if (v.kind === "failed" && keys(v, ["kind", "deployId", "diagnostics"], ["updates"])) {
    if (!Array.isArray(v.diagnostics) || v.diagnostics.length === 0)
      throw new TypeError("Invalid project deploy failure");
    return Object.freeze({
      kind: "failed",
      deployId: deployId(v.deployId),
      diagnostics: v.diagnostics.map(diagnostic) as [
        ProjectExportWireDiagnosticV1,
        ...ProjectExportWireDiagnosticV1[],
      ],
      ...updates(v),
    });
  }
  if (v.kind === "deleted" && keys(v, ["kind", "deployId"]))
    return Object.freeze({ kind: "deleted", deployId: deployId(v.deployId) });
  throw new TypeError("Invalid project deploy state");
}

const time = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

function listed(value: unknown): ProjectDeployRecordV1 {
  const v = record(value, "record");
  const base = [
    "deployId",
    "deployedAt",
    "updatedAt",
    "acceptedRevisionId",
    "url",
    "expiresAt",
    "standing",
  ];
  const available = v.standing === "available";
  if (
    !keys(v, available ? [...base, "claimUrl"] : base) ||
    !time(v.deployedAt) ||
    !(v.updatedAt === null || time(v.updatedAt)) ||
    !time(v.expiresAt) ||
    !text(v.acceptedRevisionId, 128) ||
    (!available && v.standing !== "expired" && v.standing !== "token-refused")
  )
    throw new TypeError("Invalid project deploy record");
  const row = {
    deployId: deployId(v.deployId),
    deployedAt: v.deployedAt,
    updatedAt: v.updatedAt,
    acceptedRevisionId: v.acceptedRevisionId,
    url: httpsUrl(v.url),
    expiresAt: v.expiresAt,
  };
  return Object.freeze(
    available
      ? { ...row, standing: "available", claimUrl: httpsUrl(v.claimUrl) }
      : { ...row, standing: v.standing as "expired" | "token-refused" },
  );
}

/** Owns a status reply. */
export function parseProjectDeployStatusV1(value: unknown): ProjectDeployStatusV1 {
  const v = record(value, "status");
  if (
    !keys(v, ["revision", "outcome", "availability", "deploy", "deploys"], ["unsaved"]) ||
    v.revision !== 3 ||
    v.outcome !== "deploy-status" ||
    !Array.isArray(v.deploys)
  )
    throw new TypeError("Invalid project deploy status");
  const a = record(v.availability, "availability");
  let availability: ProjectDeployAvailabilityV1;
  if (a.available === true && keys(a, ["available"])) availability = { available: true };
  else if (a.available === false && keys(a, ["available", "diagnostic"]))
    availability = { available: false, diagnostic: diagnostic(a.diagnostic) };
  else throw new TypeError("Invalid project deploy availability");
  return Object.freeze({
    revision: 3,
    outcome: "deploy-status",
    availability: Object.freeze(availability),
    deploy: state(v.deploy),
    deploys: Object.freeze(v.deploys.map(listed)),
    ...(v.unsaved === undefined ? {} : { unsaved: diagnostic(v.unsaved) }),
  });
}
