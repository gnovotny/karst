/**
 * The seam between the host's bootstrap selection (`ui-bootstrap.ts`) and the admitted
 * UI render worker. The host has already selected and pinned the exact image, captured the
 * anonymous session and derived the query scope before it calls {@link UiRenderPortV1.render}; the
 * port renders exactly that selection and nothing else. Bytes leave through `emit` as the render
 * writes them (progressive release); the result is the render's terminal outcome.
 */
import type {
  BoundUiPlanV1,
  ReleaseImageId,
  SsrEvidenceCarriedV1,
  UiJsonValueV1,
  UiOccurrenceV1,
} from "@karst/atlas";
import type { QueryScopeId } from "@karst/server-operation/query";
import type { ChangeCursor } from "@karst/server-operation/query";

import type { CtxMe } from "./me-stage.js";
import type { PinnedVersion } from "./serving-state.js";
import type { AnonymousSessionIncarnation } from "./server-operation-transport.js";
import type {
  UiBootstrapAttemptIdV1,
  UiBootstrapBoundaryV1,
  UiBootstrapDiagnosticV1,
  UiBootstrapFailedFragmentV1,
  UiBootstrapHandledErrorV1,
  UiBootstrapHydrationV1,
  UiBootstrapPendingFragmentV1,
} from "./ui-bootstrap-protocol.js";

export interface UiRenderShellFactsV1 {
  /**
   * Matched leaf route id, one of the plan's `routeIds`; null for an entry without a Router or, in
   * a server-owned entry's root Frame, an unmatched path.
   */
  readonly routeId: string | null;
  readonly hydrationScript: string;
  /** Solid's head markup (asset links, `@solidjs/meta` tags); the gateway writes it into `<head>`. */
  readonly headHtml: string;
}

/** The render's bytes: `shell` once (Solid's native synchronous shell), then each later write. */
interface UiRenderEmitV1 {
  /**
   * `observation`: the server observation evidence table whose rows this write's HTML first names
   * (attempt = the bootstrap `attemptId`). Owned as bounded plain JSON only;
   * the browser checks the table.
   */
  shell(html: string, facts: UiRenderShellFactsV1, observation?: SsrEvidenceCarriedV1): void;
  chunk(html: string, observation?: SsrEvidenceCarriedV1): void;
}

export interface UiRenderRequestV1 {
  readonly attemptId: UiBootstrapAttemptIdV1;
  readonly releaseImageId: ReleaseImageId;
  /** The bootstrap lease's own pin. The port must not release it. */
  readonly pinned: PinnedVersion;
  readonly uiPlan: BoundUiPlanV1;
  /** Absolute document URL; the port matches it against the entry Router. */
  readonly url: string;
  /** Captured once when the lease was created; every later exchange of the attempt uses it. */
  readonly session: AnonymousSessionIncarnation | undefined;
  /** The user the lease captured at open; the render's reads act as it. */
  readonly me: CtxMe | null;
  /**
   * Host-minted scope for managed reads. Null only when the image declares no server operation or
   * query and therefore has no program/activation scope source (a UI project without operations).
   */
  readonly scope: QueryScopeId | null;
  readonly hydration: UiBootstrapHydrationV1;
  /** Aborted when the gateway cancels (browser close), the lease is retired or the render deadline expires before the shell. */
  readonly signal: AbortSignal;
  /** Render deadline after the shell: the render is abandoned and ends `deadline`. */
  readonly deadline: AbortSignal;
  readonly emit: UiRenderEmitV1;
  /** Keep a minted pending query binding alive until the browser attaches or the lease ends. */
  retainQueryBinding(handle: string): void;
}

/**
 * Before the shell was emitted: `unmatched`, `refused` or `failed`. After it: `complete`,
 * `refused-after-shell`, `deadline` or `incomplete`. `cancelled` either way.
 */
export type UiRenderResultV1 =
  /** No route of the entry Router matches the URL: serve CSR (HTTP 200); the authored Router renders. */
  | { readonly kind: "unmatched" }
  | {
      readonly kind: "complete";
      /**
       * Failed fragments, each with its original server diagnostic and Solid hydration id;
       * each must be a recoverable region of the plan under a distinct hydration id.
       */
      readonly failedFragments: readonly UiBootstrapFailedFragmentV1[];
      /**
       * Authored handled errors: an authored error owner rendered its fallback. The
       * document keeps that fallback; the failure is reported independently and never recovered.
       * `boundary` is the plan's `Errored` region when the owner is one, else null.
       */
      readonly handledErrors: readonly UiBootstrapHandledErrorV1[];
    }
  /** Authority refusal (KST_ACTION_DURING_RENDER, read-only-context refusals): never a recoverable fragment. */
  | {
      readonly kind: "refused";
      readonly diagnostic: UiBootstrapDiagnosticV1;
      readonly boundary: UiBootstrapBoundaryV1 | null;
    }
  | {
      readonly kind: "failed";
      readonly eligible: boolean;
      readonly diagnostic: UiBootstrapDiagnosticV1;
    }
  /**
   * An authority refusal or image, module or execution authority failure after the
   * shell (any other fault fails its section instead); nothing after the stop point was emitted.
   */
  | {
      readonly kind: "refused-after-shell";
      readonly failedFragments: readonly UiBootstrapFailedFragmentV1[];
      readonly handledErrors: readonly UiBootstrapHandledErrorV1[];
      readonly diagnostic: UiBootstrapDiagnosticV1;
      readonly boundary: UiBootstrapBoundaryV1 | null;
    }
  /** Render deadline after the shell: the render was abandoned with these sections still pending. */
  | {
      readonly kind: "deadline";
      readonly failedFragments: readonly UiBootstrapFailedFragmentV1[];
      readonly handledErrors: readonly UiBootstrapHandledErrorV1[];
      readonly pendingFragments: readonly UiBootstrapPendingFragmentV1[];
    }
  /** The render could not finish its document after the shell (its byte bound). */
  | { readonly kind: "incomplete"; readonly diagnostic: UiBootstrapDiagnosticV1 }
  | { readonly kind: "cancelled" };

export interface UiRenderPortV1 {
  render(request: UiRenderRequestV1): Promise<UiRenderResultV1>;
}

/** Host-selected site of a mounted native Frame. The browser cannot choose this target. */
export type UiFrameTargetV1 =
  | { readonly kind: "entry" }
  | { readonly kind: "region"; readonly occurrence: UiOccurrenceV1 }
  /**
   * One server route level of an accepted navigation: the host-derived level args. The
   * Frame id is then exactly `uiRouteLevelFrameAddressV1` of the level target.
   */
  | {
      readonly kind: "route-level";
      readonly routeId: string;
      readonly params: Readonly<Record<string, string>>;
      readonly search?: UiJsonValueV1;
    };

/** The host has already selected and pinned the exact image and minted the read scope. */
export interface UiFrameRefreshRequestV1 {
  /** Host-minted correlation identity for render reads; never supplied by the browser. */
  readonly deliveryId: string;
  readonly releaseImageId: ReleaseImageId;
  readonly pinned: PinnedVersion;
  readonly uiPlan: BoundUiPlanV1;
  readonly url: string;
  readonly session: AnonymousSessionIncarnation | undefined;
  /** The user the mount captured at attach; the frame's reads act as it. */
  readonly me: CtxMe | null;
  readonly scope: QueryScopeId | null;
  /** Host-accepted journal head fixed before rendering; null only for a page with no managed reads. */
  readonly acceptedHead: ChangeCursor | null;
  readonly target: UiFrameTargetV1;
  /** Native identity of the corresponding mounted Frame; never derived from an image digest. */
  readonly frameId: string;
  readonly version: number;
  readonly signal: AbortSignal;
  readonly deadline: AbortSignal;
  /** `observation`: the evidence table this record first names (attempt = `deliveryId`). */
  readonly emit: {
    record(nativeRecord: unknown, observation?: SsrEvidenceCarriedV1): Promise<void>;
  };
  retainQueryBinding(handle: string): void;
  /**
   * The host refused one of this render's reads because the journal head moved past
   * `acceptedHead` (KST_QUERY_HOST_AUTHORITY_FAILED `frame-snapshot-head-mismatch`).
   */
  readPastHead?(): void;
}

/** Internal, closed producer outcome. The delivery admission layer owns browser-facing codes. */
export type UiFrameRefreshResultV1 =
  | { readonly kind: "complete" }
  | { readonly kind: "cancelled" }
  | { readonly kind: "deadline" }
  | {
      readonly kind: "refused";
      readonly reason:
        | "image-binding"
        | "invalid-target"
        | "invalid-frame"
        | "record-limit"
        | "sink-failed"
        | "worker-failed";
    };

/** Validate route levels' declared search against the exact admitted image's own schemas. */
export interface UiLevelSearchRequestV1 {
  readonly releaseImageId: ReleaseImageId;
  readonly pinned: PinnedVersion;
  readonly uiPlan: BoundUiPlanV1;
  /** Absolute destination URL; each schema validates its query as Router does. */
  readonly url: string;
  readonly routeIds: readonly string[];
}

export interface UiFrameRenderPortV1 extends UiRenderPortV1 {
  refreshFrame(request: UiFrameRefreshRequestV1): Promise<UiFrameRefreshResultV1>;
  /**
   * Each named level's validated search output (Router `serverRouteArgs`: the raw query when the
   * schema reports issues). Undefined when unavailable; the navigation then refuses `unsupported`.
   */
  levelSearch?(
    request: UiLevelSearchRequestV1,
  ): Promise<Readonly<Record<string, unknown>> | undefined>;
}
