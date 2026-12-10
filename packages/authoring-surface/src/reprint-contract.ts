/**
 * Reprint: replace module files with canonical project print as
 * one ordinary accepted source change. One request and result shape for the
 * CLI, the control protocol and the product-agent tool.
 */
import {
  decodeProjectSnapshotV3,
  encodeProjectSnapshotV3,
  type GateDiagnostic,
  type ProjectSnapshotV3,
} from "@karst/authoring/project-authoring-wire";
import { canonicalBytewiseCompare } from "@karst/nf-transform/style-dependency";
import { isCanonicalProjectModulePath } from "@karst/nf-core";
import {
  parseRevisionAnnotationV1,
  type RevisionAnnotationV1,
  type RevisionMetadataInputV1,
} from "@karst/authoring/project-history-metadata";

import { PATCH_LIMITS_V1 } from "./agent-protocol-patch.js";
import { serveRegisteredDiagnosticV1 } from "./final-authoring-surface.js";
import type { ToolAttachmentMetadataV1, ToolInvocationIdV1 } from "./tool-invocation-context-v1.js";

type AcceptedHead = ProjectSnapshotV3["head"];
type HeldPhase = {
  readonly kind: "held";
  readonly acceptedHead: AcceptedHead;
  readonly diagnostics: readonly [GateDiagnostic, ...GateDiagnostic[]];
};
type UnavailablePhase = {
  readonly kind: "unavailable";
  readonly diagnostics: readonly [GateDiagnostic, ...GateDiagnostic[]];
};

/** The public delivery phases of an accepted reprint. */
export interface ReprintDeliveryProjectionV1 {
  /**
   * `superseded`: a retry answered from history after a later revision replaced this one; only
   * the head is delivered, so nothing was delivered for it.
   */
  readonly sourceSynchronization:
    | {
        readonly kind: "pending" | "synchronized" | "superseded";
        readonly acceptedHead: AcceptedHead;
      }
    | { readonly kind: "not-applicable" }
    | HeldPhase;
  readonly application:
    | { readonly kind: "active"; readonly acceptedHead: AcceptedHead }
    | { readonly kind: "inactive" | "none" }
    | HeldPhase
    | UnavailablePhase;
  readonly servedPromotion:
    | { readonly kind: "served" | "pending"; readonly acceptedHead: AcceptedHead }
    | { readonly kind: "none" }
    | HeldPhase
    | UnavailablePhase;
}

/** One reprint writes at most this many files; it is the shared source-change bound. */
export const REPRINT_MAX_CHANGED_FILES_V1 = PATCH_LIMITS_V1.fileOperations;

export interface ReprintRequestV1 {
  readonly invocationId: ToolInvocationIdV1;
  /** Exact request bytes the invocation identity is bound to. */
  readonly requestBytes: Uint8Array;
  /** Absent means every module file of the accepted project. */
  readonly paths?: readonly [string, ...string[]];
  readonly metadata?: RevisionMetadataInputV1;
  /**
   * The caller's private conversation declaration, when it made one. It is
   * never part of `requestBytes`; under source-authoring revision 3 it selects
   * the working draft whose pending edits refuse the reprint.
   */
  readonly attachment?: ToolAttachmentMetadataV1;
}

export type ReprintResultV1 =
  | ({
      readonly kind: "accepted";
      readonly snapshot: ProjectSnapshotV3;
      /**
       * Sorted module paths whose accepted bytes the reprint replaced. Empty only when a retry is
       * answered from history and the committed revision changed none of the requested paths'
       * bytes.
       */
      readonly reprinted: readonly string[];
      readonly diagnostics: readonly GateDiagnostic[];
      readonly revisionAnnotation?: RevisionAnnotationV1;
    } & ReprintDeliveryProjectionV1)
  | {
      /** Every selected file already equals its canonical print; nothing was accepted. */
      readonly kind: "unchanged";
      readonly snapshot: ProjectSnapshotV3;
      readonly reprinted: readonly [];
    }
  | {
      /** The gate asked for human consent; reprint carries none, so nothing was accepted. */
      readonly kind: "confirmation-required";
      readonly snapshot: ProjectSnapshotV3;
      readonly reasons: readonly [string, ...string[]];
      readonly diagnostics: readonly GateDiagnostic[];
    }
  | {
      readonly kind: "refused" | "stale" | "held" | "reconciling";
      readonly diagnostics: readonly [GateDiagnostic, ...GateDiagnostic[]];
    };

function record(value: unknown, keys: readonly string[], at: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError(`${at} must be a record`);
  }
  const actual = Reflect.ownKeys(value);
  if (
    actual.length !== keys.length ||
    actual.some((key) => typeof key !== "string" || !keys.includes(key))
  ) {
    throw new TypeError(`${at} has invalid fields`);
  }
  return value as Record<string, unknown>;
}

function diagnostics(value: unknown, nonempty: boolean): readonly GateDiagnostic[] {
  if (!Array.isArray(value) || (nonempty && value.length === 0)) {
    throw new TypeError("reprint diagnostics are invalid");
  }
  return Object.freeze(Array.from(value, serveRegisteredDiagnosticV1));
}

function snapshot(value: unknown): ProjectSnapshotV3 {
  return decodeProjectSnapshotV3(encodeProjectSnapshotV3(value as ProjectSnapshotV3));
}

function phaseKind(value: unknown): unknown {
  return value !== null && typeof value === "object" && "kind" in value ? value.kind : undefined;
}
function phaseHead(value: unknown, owned: ProjectSnapshotV3): AcceptedHead {
  const row = record(value, ["sessionId", "walEpoch", "seq", "projectId"], "reprint delivery head");
  if (
    row.sessionId !== owned.head.sessionId ||
    row.walEpoch !== owned.head.walEpoch ||
    row.seq !== owned.head.seq ||
    row.projectId !== owned.head.projectId
  )
    throw new TypeError("reprint delivery names another accepted head");
  return owned.head;
}
function heldPhase(value: unknown, owned: ProjectSnapshotV3): HeldPhase {
  const row = record(value, ["kind", "acceptedHead", "diagnostics"], "reprint held phase");
  return Object.freeze({
    kind: "held" as const,
    acceptedHead: phaseHead(row.acceptedHead, owned),
    diagnostics: diagnostics(row.diagnostics, true) as readonly [
      GateDiagnostic,
      ...GateDiagnostic[],
    ],
  });
}
function unavailablePhase(value: unknown): UnavailablePhase {
  const row = record(value, ["kind", "diagnostics"], "reprint unavailable phase");
  return Object.freeze({
    kind: "unavailable" as const,
    diagnostics: diagnostics(row.diagnostics, true) as readonly [
      GateDiagnostic,
      ...GateDiagnostic[],
    ],
  });
}
function headedPhase<const K extends string>(
  value: unknown,
  kinds: readonly K[],
  owned: ProjectSnapshotV3,
  at: string,
) {
  const row = record(value, ["kind", "acceptedHead"], at);
  if (!kinds.includes(row.kind as K)) throw new TypeError(`invalid ${at} phase`);
  return Object.freeze({ kind: row.kind as K, acceptedHead: phaseHead(row.acceptedHead, owned) });
}
function bareKind<const K extends string>(
  value: unknown,
  phase: K,
  at: string,
): { readonly kind: K } {
  record(value, ["kind"], at);
  return Object.freeze({ kind: phase });
}

/** Own the three delivery phases of one accepted reprint bound to `owned`. */
function deliveryProjection(
  row: Readonly<Record<string, unknown>>,
  owned: ProjectSnapshotV3,
): ReprintDeliveryProjectionV1 {
  const sourceKind = phaseKind(row.sourceSynchronization);
  const sourceSynchronization: ReprintDeliveryProjectionV1["sourceSynchronization"] =
    sourceKind === "held"
      ? heldPhase(row.sourceSynchronization, owned)
      : sourceKind === "not-applicable"
        ? bareKind(row.sourceSynchronization, "not-applicable", "reprint source synchronization")
        : headedPhase(
            row.sourceSynchronization,
            ["pending", "synchronized", "superseded"],
            owned,
            "reprint source synchronization",
          );
  const applicationKind = phaseKind(row.application);
  const application: ReprintDeliveryProjectionV1["application"] =
    applicationKind === "held"
      ? heldPhase(row.application, owned)
      : applicationKind === "unavailable"
        ? unavailablePhase(row.application)
        : applicationKind === "active"
          ? headedPhase(row.application, ["active"], owned, "reprint application")
          : applicationKind === "inactive" || applicationKind === "none"
            ? bareKind(row.application, applicationKind, "reprint application")
            : (() => {
                throw new TypeError("invalid reprint application phase");
              })();
  const servedKind = phaseKind(row.servedPromotion);
  const servedPromotion: ReprintDeliveryProjectionV1["servedPromotion"] =
    servedKind === "held"
      ? heldPhase(row.servedPromotion, owned)
      : servedKind === "unavailable"
        ? unavailablePhase(row.servedPromotion)
        : servedKind === "none"
          ? bareKind(row.servedPromotion, "none", "reprint serving")
          : headedPhase(row.servedPromotion, ["served", "pending"], owned, "reprint serving");
  if (
    application.kind !== "active" &&
    servedPromotion.kind !== "none" &&
    servedPromotion.kind !== "pending"
  ) {
    throw new TypeError("inactive application cannot claim completed serving");
  }
  return Object.freeze({ sourceSynchronization, application, servedPromotion });
}

/** A path fragment for a refusal message; long or non-string input is not echoed. */
function shown(path: unknown): string {
  return typeof path === "string" && path.length <= 256 ? ` ${JSON.stringify(path)}` : "";
}

/**
 * Own an explicit path selection: unique canonical module paths, sorted, at
 * most `maxPaths` of them (the product-agent tool's 32 by default; the control
 * plane submits larger selections in chunks). Stylesheets and assets are never
 * reprinted.
 */
export function ownReprintPathsV1(
  value: unknown,
  maxPaths: number = REPRINT_MAX_CHANGED_FILES_V1,
): readonly [string, ...string[]] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new TypeError("reprint paths must name at least one module file");
  }
  if (value.length > maxPaths) {
    throw new TypeError(`reprint paths name ${value.length} files; at most ${maxPaths} per call`);
  }
  const paths = value
    .map((path, index) => {
      if (
        !isCanonicalProjectModulePath(path) ||
        new TextEncoder().encode(path).byteLength > PATCH_LIMITS_V1.pathUtf8Bytes
      ) {
        throw new TypeError(
          `reprint paths[${index}]${shown(path)} is not a project module path ` +
            "(a project-relative .ts or .tsx file with / separators, no .., not .d.ts)",
        );
      }
      return path;
    })
    .sort(canonicalBytewiseCompare);
  for (let index = 1; index < paths.length; index += 1) {
    if (paths[index - 1] === paths[index]) {
      throw new TypeError(`reprint paths must be unique;${shown(paths[index])} is repeated`);
    }
  }
  return Object.freeze(paths) as readonly [string, ...string[]];
}

function reprinted(value: unknown): readonly string[] {
  if (Array.isArray(value) && value.length === 0) return Object.freeze([]);
  // A retry of a reprint that named no paths, answered from history, also names the modules
  // auto-repair rewrote, so its count may pass the 64 the change itself carried.
  const owned = ownReprintPathsV1(value, Number.MAX_SAFE_INTEGER);
  if (owned.some((path, index) => (value as readonly unknown[])[index] !== path)) {
    throw new TypeError("reprinted paths must be sorted");
  }
  return owned;
}

export function ownReprintResultV1(value: unknown): ReprintResultV1 {
  const kind =
    value !== null && typeof value === "object" && "kind" in value ? value.kind : undefined;
  if (kind === "accepted") {
    const annotated =
      value !== null && typeof value === "object" && Object.hasOwn(value, "revisionAnnotation");
    const row = record(
      value,
      [
        "kind",
        "snapshot",
        "reprinted",
        "diagnostics",
        "sourceSynchronization",
        "application",
        "servedPromotion",
        ...(annotated ? ["revisionAnnotation"] : []),
      ],
      "reprint accepted result",
    );
    const owned = snapshot(row.snapshot);
    return Object.freeze({
      kind,
      snapshot: owned,
      reprinted: reprinted(row.reprinted),
      diagnostics: diagnostics(row.diagnostics, false),
      ...(annotated
        ? { revisionAnnotation: parseRevisionAnnotationV1(row.revisionAnnotation) }
        : {}),
      ...deliveryProjection(row, owned),
    });
  }
  if (kind === "unchanged") {
    const row = record(value, ["kind", "snapshot", "reprinted"], "reprint unchanged result");
    if (!Array.isArray(row.reprinted) || row.reprinted.length !== 0) {
      throw new TypeError("unchanged reprint names no reprinted path");
    }
    return Object.freeze({
      kind,
      snapshot: snapshot(row.snapshot),
      reprinted: Object.freeze([]) as readonly [],
    });
  }
  if (kind === "confirmation-required") {
    const row = record(
      value,
      ["kind", "snapshot", "reasons", "diagnostics"],
      "reprint confirmation result",
    );
    if (
      !Array.isArray(row.reasons) ||
      row.reasons.length === 0 ||
      row.reasons.some((reason) => typeof reason !== "string" || reason.length === 0)
    ) {
      throw new TypeError("reprint confirmation reasons are invalid");
    }
    return Object.freeze({
      kind,
      snapshot: snapshot(row.snapshot),
      reasons: Object.freeze([...row.reasons]) as readonly [string, ...string[]],
      diagnostics: diagnostics(row.diagnostics, false),
    });
  }
  if (kind === "refused" || kind === "stale" || kind === "held" || kind === "reconciling") {
    const row = record(value, ["kind", "diagnostics"], "reprint terminal result");
    return Object.freeze({
      kind,
      diagnostics: diagnostics(row.diagnostics, true) as readonly [
        GateDiagnostic,
        ...GateDiagnostic[],
      ],
    });
  }
  throw new TypeError("reprint result kind is invalid");
}

/**
 * The control plane's reprint: the changed paths, sorted, submitted in chunks
 * of at most 64, each its own accepted change with its own invocation id.
 * Submission stops at the first chunk that is neither accepted nor unchanged.
 * Reprint is idempotent, so running it again resumes with what still differs.
 */
export interface ReprintBatchResultV1 {
  /** One result per submitted chunk, in submission order. A plan that failed is one chunk. */
  readonly chunks: readonly [ReprintResultV1, ...ReprintResultV1[]];
  /** Sorted changed paths no chunk submitted because an earlier chunk stopped the batch. */
  readonly remaining: readonly string[];
}

export function ownReprintBatchResultV1(value: unknown): ReprintBatchResultV1 {
  const row = record(value, ["chunks", "remaining"], "reprint batch result");
  if (!Array.isArray(row.chunks) || row.chunks.length === 0) {
    throw new TypeError("reprint batch names no chunk");
  }
  const chunks = Object.freeze(row.chunks.map(ownReprintResultV1)) as readonly [
    ReprintResultV1,
    ...ReprintResultV1[],
  ];
  const raw = row.remaining;
  if (!Array.isArray(raw)) throw new TypeError("reprint batch remaining paths are invalid");
  const remaining =
    raw.length === 0
      ? (Object.freeze([]) as readonly string[])
      : ownReprintPathsV1(raw, Number.POSITIVE_INFINITY);
  if (remaining.some((path, index) => raw[index] !== path)) {
    throw new TypeError("reprint batch remaining paths must be sorted");
  }
  const last = chunks[chunks.length - 1]!;
  if (remaining.length > 0 && (last.kind === "accepted" || last.kind === "unchanged")) {
    throw new TypeError("reprint batch stopped without a stopping chunk");
  }
  return Object.freeze({ chunks, remaining });
}
