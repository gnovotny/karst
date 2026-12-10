import { workCount, workMark } from "@karst/crypto/work";
import { decodeNfUnitV1, type NfExchangeBindingV1, type NfOpaqueRefV1 } from "@karst/nf-core";
import {
  ownPreviewV1,
  PREVIEW_CARRIED_MAX_BYTES,
  PREVIEW_FOCUS_MAX_BYTES,
  PREVIEW_MAX_BYTES,
  type PreviewCarriedV1,
  type PreviewV1,
} from "@karst/browser-shell/preview-protocol";
import {
  type PreviewFocusV1,
  type PreviewReleaseFollowV1,
} from "@karst/browser-shell/preview-focus";
import {
  ownProjectBrowserReleaseV1,
  projectBrowserBootHoldV1,
  type ProjectBrowserBootHoldV1,
  type ProjectBrowserReleaseV1,
} from "@karst/browser-shell/project-browser-protocol";
import type {
  ProjectShellAssets,
  ProjectShellDataV1,
} from "@karst/browser-shell/project-shell-assets";
import type { ProgramClientLibrariesV1 } from "@karst/atlas";
import type { ProjectSnapshotV3 } from "@karst/authoring/project-session";
import type {
  AcceptedProjectRevisionSelectorV2,
  ProjectViewSelectionV1,
} from "@karst/authoring/project-history-metadata";
import type { ProjectActivityDiagnosticV1, ProjectActivityEmit } from "./activity.js";
import {
  type InterpretedBasisV1,
  type InterpretedTransitionV1,
  type IssuedRecordRetentionV1,
  type IssuedRecordV1,
  issueInterpretedSuccessorV1,
  publishedIssuedRecordV1,
} from "./interpreted-successor-issuer.js";
import { projectLibraryPreloads } from "./project-library-preloads.js";
import {
  type ProjectBrowserPromotionAdmission,
  type ProjectBrowserReopenPort,
  projectBrowserReopenRequest,
  type ProjectBrowserReopenRequest,
  type ProjectBrowserReopenResult,
  type ProjectPromotionCursor,
  type ProjectPromotionRecord,
} from "./project-promotion.js";
import type { AuthoringEventSinkV1 } from "./authoring-events.js";
import { projectPublicationHeld } from "./diagnostics.js";
import {
  createPublicationSenderV1,
  postPreviewRecordV1,
  type PostedPreviewRecordV1,
  type PostedPublicationV1,
  type StagedPublicationRefV1,
} from "./publication-crossing.js";
import { sameCanonicalPublicationValue } from "./publication-receipt.js";
import type { BoundProjectPublication, ProjectPublishedFile } from "./publication-store.js";
import {
  exactFile,
  projectPublishedFileByteLength,
  projectPublishedFileText,
} from "./publication-reader.js";

/**
 * The served release: which promoted release the browser port serves, its retained predecessors,
 * the admission phase, the delivery hold and the application preview. One owner holds it, beside
 * promotion; promotion, delivery and preview delivery write it and read it back here. The gateway
 * holds a projection of it, fed by `served` events on the authoring event port: an update is
 * applied in the order it was posted, so a projection that lags serves only a release that was
 * admitted earlier in that order. A subscriber joins before the first promotion, close or
 * preview, and starts from the current delivery hold. Nothing here reads the gateway; serving
 * reports a promotion it refused to merge through {@link ServedReleaseV1.refused}.
 */
export type ServedReleasePhaseV1 = "waiting" | "activating" | "reconciling" | "active";

/** A candidate's final CSS, which a preview carries when it differs from the saved release's. */
export interface ApplicationPreviewStyleV1 {
  readonly cssContentId: `b3:${string}`;
  readonly bytes: Uint8Array;
}

/** A candidate's library link the saved page lacks: its refs and each closure module's bytes by URL. */
export interface ApplicationPreviewLibrariesV1 {
  readonly refs: ProgramClientLibrariesV1;
  readonly modules: ReadonlyMap<string, Uint8Array>;
}

/** The successor form of one preview. */
export interface PreviewInterpretedV1 {
  /** The NF record the saved release runs: the preview's basis, with its host-binding parts. */
  readonly saved: InterpretedBasisV1 & Pick<IssuedRecordV1, "recordParts">;
  /** Carries its client unit deltas against `saved` (`issuedRecordOfPreparedV1`). */
  readonly next: IssuedRecordV1;
  /** Saved to candidate (`step: "candidate"`, `predecessor: saved.id`). */
  readonly transition: InterpretedTransitionV1;
}

/** What a preview serves beside its successor form, as posted and as serving holds it. */
type ApplicationPreviewServedV1 = Readonly<{
  /** Saved to candidate (`step: "candidate"`, `predecessor: saved.id`). */
  transition: InterpretedTransitionV1;
  binding: Extract<NfExchangeBindingV1, { readonly kind: "preview" }>;
  /** The message against the saved record, issued once at publication and bound-checked. */
  savedMessage: Uint8Array;
  /** Served beside the message; absent when the preview carries nothing. */
  carried?: PreviewCarriedV1;
  /** The candidate's stylesheet (`GET /__karst/preview/style`); absent: the release's stays. */
  style?: ApplicationPreviewStyleV1;
  /** The modules of `carried.libraries` by URL, served under `/m/` (`publishedFileRoute`). */
  libraryModules?: ReadonlyMap<string, Uint8Array>;
  /** Served beside the message (member `focus`); absent when the candidate has none. */
  focus?: PreviewFocusV1;
}>;

/**
 * The preview's successor form as serving holds it: `next` over the saved record serving held when
 * the preview arrived (`receivePreviewRecordV1`); both live exactly as long as the preview. Pages on
 * any other record are issued from `next` (the feed's fallback).
 */
export type ApplicationPreviewInterpreted = ApplicationPreviewServedV1 &
  Readonly<{ saved: InterpretedBasisV1; next: IssuedRecordV1 }>;

/** As the `preview` update posts it: the candidate record without what its saved record holds. */
export type PostedApplicationPreviewV1 = ApplicationPreviewServedV1 &
  Readonly<{ next: PostedPreviewRecordV1 }>;

/** A promotion record as it crosses: its publication travels apart, through the crossing codec. */
export type PostedPromotionRecordV1 = Omit<
  ProjectPromotionRecord,
  "publication" | "publicationReceipt"
>;

/**
 * Serving refused a posted update: the promotion at `cursor`, or (null) an issued record, or, with
 * `staged`, a staged publication.
 */
export interface ServedRefusalV1 {
  readonly cursor: ProjectPromotionCursor | null;
  readonly staged?: true;
  readonly diagnostic: ProjectActivityDiagnosticV1;
}

/** One change to the served release, in the order the owner made it. Every member is data. */
export type ServedReleaseUpdateV1 =
  /**
   * `record` is served from now on, over `publication` (a delta against the last one posted, or
   * the staged publication it names); `release` is its browser release, checked against its
   * publication. `follow`: the call whose save the record is and where its change shows
   * ({@link ServedReleaseV1.follow}), carried by the live release event only.
   */
  | {
      readonly kind: "promoted";
      readonly record: PostedPromotionRecordV1;
      readonly publication: PostedPublicationV1 | StagedPublicationRefV1;
      readonly release: ProjectBrowserReleaseV1;
      readonly follow?: PreviewReleaseFollowV1;
    }
  /**
   * A delivery's publication, posted while its host activates (a delta against the last one
   * posted): serving merges and checks it and serves nothing of it until a promotion names it.
   */
  | { readonly kind: "staged"; readonly publication: PostedPublicationV1 }
  /** No release is admitted until the next promotion; the served one stays readable. */
  | { readonly kind: "closed"; readonly phase: "activating" | "reconciling" }
  /** Nothing is served, and nothing retained. */
  | { readonly kind: "reset" }
  /** The current delivery or startup serving hold; `body` undefined once delivery progress clears it. */
  | { readonly kind: "held"; readonly body: ProjectBrowserBootHoldV1 | undefined }
  | {
      readonly kind: "preview";
      readonly preview: PreviewV1;
      readonly interpreted: PostedApplicationPreviewV1;
    }
  /** The preview ended on every page: pages are told, and a preview awaiting its release reports it. */
  | { readonly kind: "preview-reverted" }
  /**
   * Serve `shell`, posted only when its identity is new; `notify: false` when a release broadcast
   * right after it reloads the documents.
   */
  | { readonly kind: "shell"; readonly shell: ProjectShellDataV1; readonly notify: boolean };

export interface ServedReleaseV1 extends ProjectBrowserReopenPort {
  readonly phase: ServedReleasePhaseV1;
  /**
   * Post `publication` to serving ahead of its promotion, while its host activates: serving merges
   * and checks it now, and a `reopen` of a record over this same publication object names it
   * instead of posting it. Nothing served changes. A publication whose release cannot be derived
   * is not staged; its `reopen` refuses it as before.
   */
  stage(publication: BoundProjectPublication): void;
  /**
   * The next promotion of accepted revision `acceptedRevisionId` posts `follow` with it: the call
   * that saved it and where its change shows. One is held at a time, the latest; a focus over
   * `PREVIEW_FOCUS_MAX_BYTES` (as JSON) is left out, and the call is still named.
   */
  follow(acceptedRevisionId: string, follow: PreviewReleaseFollowV1): void;
  /** The promoted record served now, including a delivery whose durable tail is pending. */
  readonly activeRecord: ProjectPromotionRecord | null;
  /** The retained record (active or recent) of an exact accepted record, else null. */
  retainedRecordAt(selector: AcceptedProjectRevisionSelectorV2): ProjectPromotionRecord | null;
  /** The retained record (active or recent) of exactly `release`, else null. */
  retainedRecord(release: ProjectBrowserReleaseV1): ProjectPromotionRecord | null;
  /** No release is admitted until the next promotion; the preview reverts on every page. */
  closeAdmissions(reason?: "activating" | "reconciling"): void;
  /** Serve nothing and retain nothing. */
  reset(): void;
  /**
   * Startup serving held outside any delivery stage (for example promotion recovery, a held start):
   * `rows` are the hold's diagnostic, then the rows beneath it. Recorded only when no delivery hold
   * is current: that one names the exact stage and revision. `replaceable`: readiness's held
   * `serving-ready`, whose later rows (`replaceHold`) replace it, so a held start's page follows
   * them; no hold replaces any other startup hold.
   */
  observeServingHeld(
    rows: readonly Readonly<{
      code: string;
      fault: "user" | "system";
      message: string;
      repair?: unknown;
    }>[],
    options?: { readonly replaceable?: true },
  ): void;
  /**
   * Serve `assets` from now on; a shell of the identity serving has posts nothing. `notify: false`
   * skips the push to open pages, for a replacement that a release broadcast right after it
   * reloads the documents for.
   */
  replaceShellAssets(assets: ProjectShellAssets, options?: { readonly notify?: boolean }): void;
  /** The shell serving listens with, as data: a later replacement of its identity posts nothing. */
  shellData(assets: ProjectShellAssets): ProjectShellDataV1;
  /**
   * Serving refused a posted promotion (`cursor`) and kept what it served: the next promotion is
   * posted whole. A refusal of the active record's promotion restores the release it replaced
   * (serving kept it) and holds delivery with serving's diagnostic until the next promotion, with
   * no preview meanwhile. A refusal during that promotion's post rejects its `reopen` with the
   * diagnostic and answers undefined; a later one answers the refused record, whose delivery may
   * already have answered served. A record refusal (`cursor: null`) changes nothing here.
   */
  refused(refusal: ServedRefusalV1): ProjectPromotionRecord | undefined;
  /**
   * `interpreted` is the preview's interpreted code: the saved and candidate NF records and
   * the authoring transition between them, served as one successor message against the record the
   * page names. The candidate's units stay in memory for the preview's lifetime. `carried` is
   * served beside the message (`GET /__karst/preview` member `carried`); a page installs it with
   * the candidate and restores the saved values when the preview ends. `style`, the candidate's
   * stylesheet when it differs from the release's, is held with the preview alone: the answer
   * names its CSS content id (member `style`) and `GET /__karst/preview/style` serves its bytes.
   * `libraries`, the candidate's library link when it binds a library the saved link lacks, is
   * carried as its refs (`carried.libraries`), and `/m/` serves its modules while the preview is
   * published or awaits its release. `focus`, the file the candidate's newest bytes went to, is
   * served beside the message (member `focus`), left out over `PREVIEW_FOCUS_MAX_BYTES`.
   * False when the active release does not serve `basis`, or
   * when `interpreted.saved` is neither that release's record nor one the issued-record retention
   * (`options.interpreted`) leases: serving could not resolve the units the preview does not post.
   */
  publishApplicationPreview(
    basis: ProjectSnapshotV3,
    preview: Omit<PreviewV1, "release">,
    interpreted: PreviewInterpretedV1,
    carried?: PreviewCarriedV1,
    style?: ApplicationPreviewStyleV1,
    libraries?: ApplicationPreviewLibrariesV1,
    focus?: PreviewFocusV1,
  ): boolean;
  /**
   * Ends the preview of `epoch`. `untilRelease`: its save landed, so pages keep it until the
   * release broadcast replaces it; a delivery hold of a record newer than the one it runs over (the
   * save's own, already recorded or arriving later), admissions closing or resetting revert it on
   * every page instead. True when pages keep it awaiting its release.
   */
  revertApplicationPreview(epoch: string, options?: { readonly untilRelease?: boolean }): boolean;
  /**
   * `listener` runs with a preview's epoch when a preview awaiting its release is reverted instead
   * (its save's delivery hold, admissions closing or resetting).
   */
  onAwaitingPreviewReverted(listener: (epoch: string) => void): void;
  /**
   * The active release's publication when it serves `basis` as a preview requires (the first
   * condition of `publishApplicationPreview`), else undefined. Reads nothing else.
   */
  previewServable(basis: ProjectSnapshotV3): BoundProjectPublication | undefined;
  /**
   * The unit the active release issued for module `path`, when that release serves
   * `basis` as a preview requires; undefined otherwise or when it issued no unit there.
   */
  servedUnit(
    basis: ProjectSnapshotV3,
    path: string,
  ): { readonly unitId: string; readonly moduleId: string } | undefined;
}

export interface CreateServedReleaseOptionsV1 {
  /** The viewing selection a promotion must match; absent, every promotion is a latest one. */
  readonly currentSelection?: () => ProjectViewSelectionV1;
  /** Delivery activity: a hold of a preview's save reverts the preview awaiting its release. */
  readonly subscribeActivity?: (listener: ProjectActivityEmit) => () => void;
  /** NF records leased by publication builds; `servedUnit` reads the active release's here first. */
  readonly interpreted?: IssuedRecordRetentionV1;
  /** Where every update is posted, as `served` events. */
  readonly events: AuthoringEventSinkV1;
  /**
   * Across a channel: serving's ack of everything posted so far (`ServingPortsV1.fence`), which a
   * promotion awaits after its post (G13). Undefined in `direct` mode, where serving applies a post
   * before it returns.
   */
  readonly acknowledge?: () => Promise<void> | undefined;
}

/** Releases a host-authorized reload target may name: the most recent promotions. */
export const RECENT_RELEASES = 4;

const encoder = new TextEncoder();

function sameHead(
  left: ProjectPromotionRecord["acceptedHead"],
  right: ProjectPromotionRecord["acceptedHead"],
): boolean {
  return (
    left.sessionId === right.sessionId &&
    left.walEpoch === right.walEpoch &&
    left.seq === right.seq &&
    left.projectId === right.projectId
  );
}

/** `record` serves `basis` with the latest selection: a preview may run on it. */
function servesPreviewBasis(record: ProjectPromotionRecord, basis: ProjectSnapshotV3): boolean {
  return (
    sameHead(basis.head, record.acceptedHead) &&
    basis.accepted.acceptedRevisionId === record.acceptedRevisionId &&
    basis.accepted.acceptedRecordId === record.acceptedRecordId &&
    (record.selection === undefined || record.selection.mode === "latest")
  );
}

/** A publication's browser release and the files it names, derived once per publication. */
interface PublicationReleaseV1 {
  readonly release: ProjectBrowserReleaseV1;
  readonly files: readonly ProjectPublishedFile[];
}

const publicationReleases = new WeakMap<BoundProjectPublication, PublicationReleaseV1>();

/** The browser release `publication` serves: its revision manifest, stylesheet and style index. */
function publicationRelease(publication: BoundProjectPublication): PublicationReleaseV1 {
  const held = publicationReleases.get(publication);
  if (held !== undefined) return held;
  const revision = exactFile(
    publication,
    (file) =>
      file.storageKey === "assets/client-revision.json" &&
      file.servedPath === "/assets/client-revision.json" &&
      file.role === "client-manifest",
    "project client revision",
  );
  const stylesheet = exactFile(
    publication,
    (file) =>
      file.storageKey ===
        `assets/style.${publication.receipt.stylesheetGraph.artifactId.slice("b3:".length)}.css` &&
      file.digest === publication.receipt.stylesheetGraph.cssDigest &&
      file.role === "browser-asset" &&
      file.encoding === "utf8",
    "project stylesheet",
  );
  const indexes = publication.material.files.filter(
    (file) =>
      file.servedPath.startsWith("/assets/style-index.") &&
      file.role === "browser-asset" &&
      file.encoding === "utf8",
  );
  if (indexes.length > 1) throw new TypeError("project style index is not unique");
  const styleIndex = indexes[0];
  const derived: PublicationReleaseV1 = Object.freeze({
    release: ownProjectBrowserReleaseV1({
      projectId: publication.receipt.projectId,
      versionId: publication.receipt.versionId,
      publicationRef: publication.receipt.publicationRef,
      revision: {
        path: revision.servedPath,
        digest: revision.digest,
        bytes: projectPublishedFileByteLength(revision),
        mediaType: "application/json",
      },
      ...(styleIndex === undefined
        ? {}
        : {
            styleIndex: {
              path: styleIndex.servedPath,
              digest: styleIndex.digest,
              bytes: projectPublishedFileByteLength(styleIndex),
            },
          }),
      stylesheet: {
        path: stylesheet.servedPath,
        digest: stylesheet.digest,
        bytes: projectPublishedFileByteLength(stylesheet),
        mediaType: "text/css",
      },
    }),
    files: Object.freeze([revision, stylesheet, ...(styleIndex === undefined ? [] : [styleIndex])]),
  });
  publicationReleases.set(publication, derived);
  return derived;
}

/** The browser release of `record` over the publication it carries; throws when they differ. */
function releaseFor(record: ProjectPromotionRecord): ProjectBrowserReleaseV1 {
  const publication = record.publication;
  if (
    publication.receipt.publicationRef !== record.browserRelease.publicationRef ||
    publication.receipt.versionId !== record.browserRelease.versionId ||
    publication.receipt.acceptedRevisionId !== record.acceptedRevisionId ||
    publication.receipt.acceptedRevisionId !== record.browserRelease.acceptedRevisionId ||
    record.acceptedRecordId !== record.browserRelease.acceptedRecordId ||
    !sameHead(publication.receipt.acceptedHead, record.acceptedHead) ||
    !sameHead(record.acceptedHead, record.browserRelease.acceptedHead) ||
    !sameCanonicalPublicationValue(publication.receipt, record.publicationReceipt)
  ) {
    throw new TypeError("browser publication differs from the exact promotion binding");
  }
  const derived = publicationRelease(publication);
  const bound = new Map(
    record.browserRelease.artifactDigests.map((artifact) => [artifact.storageKey, artifact.digest]),
  );
  if (derived.files.some((file) => bound.get(file.storageKey) !== file.digest)) {
    throw new TypeError("browser release assets are absent from the exact promotion binding");
  }
  return derived.release;
}

const publicationManifests = new WeakMap<
  BoundProjectPublication,
  Readonly<{ digest: string; text: string }>
>();

/**
 * A publication's client revision manifest (`/assets/client-revision.json`): its digest and the
 * text the gateway serves at that path, read once per publication.
 */
export function publicationRevisionManifest(
  publication: BoundProjectPublication,
): Readonly<{ digest: string; text: string }> {
  let manifest = publicationManifests.get(publication);
  if (manifest === undefined) {
    const file = exactFile(
      publication,
      (candidate) =>
        candidate.storageKey === "assets/client-revision.json" &&
        candidate.role === "client-manifest",
      "project client revision",
    );
    manifest = Object.freeze({ digest: file.digest, text: projectPublishedFileText(file) });
    publicationManifests.set(publication, manifest);
  }
  return manifest;
}

const publicationInterpretedRecords = new WeakMap<BoundProjectPublication, string | null>();

/** The interpreted NF record a publication's client revision manifest names, or null. */
export function publicationInterpretedRecordId(
  publication: BoundProjectPublication,
): string | null {
  let id = publicationInterpretedRecords.get(publication);
  if (id === undefined) {
    const manifest = JSON.parse(publicationRevisionManifest(publication).text) as {
      readonly interpreted?: { readonly record?: { readonly hash?: unknown } };
    };
    const hash = manifest.interpreted?.record?.hash;
    id = typeof hash === "string" ? hash : null;
    publicationInterpretedRecords.set(publication, id);
  }
  return id;
}

const REFUSED: ProjectBrowserReopenResult = Object.freeze({ kind: "refused" });

/** Serving's refusal as the error its reopen rejects with: the same code, message and repair. */
function refusalError(refusal: ServedRefusalV1): Error {
  const prefix = "KST_PUBLICATION_HELD: project publication held (crossing-mismatch): ";
  const { message } = refusal.diagnostic;
  return projectPublicationHeld(
    message.startsWith(prefix) ? message.slice(prefix.length) : message,
    undefined,
    "crossing-mismatch",
  );
}

/** One release's identity as its five exact release headers state it. */
export function releaseIdentityKey(release: ProjectBrowserReleaseV1): string {
  return [
    release.projectId,
    release.versionId,
    release.publicationRef,
    release.revision.digest,
    release.stylesheet.digest,
  ].join("\n");
}

export function createServedRelease(options: CreateServedReleaseOptionsV1): ServedReleaseV1 {
  let phase: ServedReleasePhaseV1 = "waiting";
  let active: Readonly<{
    record: ProjectPromotionRecord;
    release: ProjectBrowserReleaseV1;
  }> | null = null;
  /** Recent promotions by cursor, oldest first, at most {@link RECENT_RELEASES}. */
  const recent = new Map<
    string,
    Readonly<{ record: ProjectPromotionRecord; release: ProjectBrowserReleaseV1 }>
  >();
  const retained = () => [...(active === null ? [] : [active]), ...recent.values()];
  /**
   * The current delivery hold (or startup serving hold), until delivery progress or a promotion;
   * `refused` (the promotion serving refused, whose release it kept) only a promotion clears.
   */
  let held:
    | Readonly<{
        acceptedRecordId?: string;
        body: ProjectBrowserBootHoldV1;
        refused?: ProjectPromotionCursor;
        /** Readiness's held `serving-ready` (`observeServingHeld` `replaceable`): its next rows replace it. */
        replaceable?: true;
      }>
    | undefined;
  /** The follow the next promotion of its accepted revision posts (`follow`). */
  let following:
    | Readonly<{ acceptedRevisionId: string; follow: PreviewReleaseFollowV1 }>
    | undefined;
  /** What the last promotion replaced, which a refusal of it restores: serving kept it. */
  let replaced:
    | Readonly<{
        active: Readonly<{
          record: ProjectPromotionRecord;
          release: ProjectBrowserReleaseV1;
        }> | null;
        phase: ServedReleasePhaseV1;
        recent: typeof recent;
      }>
    | undefined;
  /** True while `reopen` posts its promotion; a refusal then answers through that reopen. */
  let posting = false;
  /** The refusal `refused` took during the current post. */
  let refusedInPost: ServedRefusalV1 | undefined;
  /** Each publication crosses as a delta against the last one posted. */
  const publications = createPublicationSenderV1();
  /** The publication posted last as `staged`, which serving holds until a promotion or a later post. */
  let staged:
    | Readonly<{ publication: BoundProjectPublication; ref: StagedPublicationRefV1 }>
    | undefined;
  /** The identity of the shell serving last received. */
  let shellIdentity: string | undefined;
  /**
   * The published preview; `awaitingRelease` once its save landed. `savedRecordId`: the active
   * record it runs over. A hold naming it was decided before the save's record became current, so
   * it says nothing of the save's release.
   */
  let preview:
    | { readonly epoch: string; readonly savedRecordId: string; awaitingRelease: boolean }
    | undefined;
  const awaitingReverted: ((epoch: string) => void)[] = [];
  const issuedRecords = options.interpreted;

  const post = (update: ServedReleaseUpdateV1): void => {
    options.events.post(Object.freeze({ kind: "served", update }));
  };
  const setHeld = (next: typeof held): void => {
    if (next === undefined && held === undefined) return;
    held = next;
    post(Object.freeze({ kind: "held", body: next?.body }));
  };
  /** Pages are told and a preview awaiting its release reports it; a promotion clears it silently. */
  const revertPreview = (): void => {
    if (preview === undefined) return;
    const ended = preview.awaitingRelease ? preview.epoch : undefined;
    preview = undefined;
    post(Object.freeze({ kind: "preview-reverted" }));
    if (ended !== undefined) for (const listener of awaitingReverted) listener(ended);
  };
  options.subscribeActivity?.((event) => {
    if (held?.refused !== undefined) return;
    if (event.kind === "delivery-held") {
      // A record a newer one superseded (its late folder install met the newer save's files):
      // no hold. Pages keep the newer record's release, and a preview awaiting it stays.
      if (event.supersededBy !== undefined) return;
      setHeld(
        Object.freeze({
          acceptedRecordId: event.acceptedRecordId,
          body: projectBrowserBootHoldV1(event.stage, event.diagnostic),
        }),
      );
      // A held delivery broadcasts no release: revert the preview its save left showing. Only a
      // newer record's hold (the save's own, or one that replaced it) says so; a hold of the
      // record the preview runs over was decided before the save's record became current.
      if (preview?.awaitingRelease === true && event.acceptedRecordId !== preview.savedRecordId)
        revertPreview();
    } else if (
      event.kind === "delivery-started" ||
      ((event.kind === "delivery-step" || event.kind === "serving") &&
        (held?.acceptedRecordId === undefined || held.acceptedRecordId === event.acceptedRecordId))
    ) {
      setHeld(undefined);
    }
  });
  // A subscriber joins before the first promotion, close or preview, and starts from the hold;
  // the shell is its own (the gateway is built with the current one).
  options.events.initially(() => {
    if (active !== null || phase !== "waiting" || preview !== undefined)
      throw new TypeError("a served release subscriber joined after its state changed");
    return held === undefined
      ? []
      : [
          Object.freeze({
            kind: "served",
            update: Object.freeze({ kind: "held", body: held.body }),
          }),
        ];
  });
  const servingBasis = (basis: ProjectSnapshotV3) =>
    active !== null &&
    phase === "active" &&
    held?.refused === undefined &&
    servesPreviewBasis(active.record, basis)
      ? active
      : undefined;

  const served: ServedReleaseV1 = {
    get phase() {
      return phase;
    },
    get activeRecord() {
      return active?.record ?? null;
    },
    retainedRecordAt(selector) {
      for (const { record } of retained()) {
        if (
          record.acceptedRevisionId === selector.acceptedRevisionId &&
          record.acceptedRecordId === selector.acceptedRecordId
        )
          return record;
      }
      return null;
    },
    retainedRecord(release) {
      const key = releaseIdentityKey(release);
      for (const selected of retained())
        if (releaseIdentityKey(selected.release) === key) return selected.record;
      return null;
    },
    // Promotion serializes its calls. Nothing awaits before the post, so the guard the delivery
    // owner runs in `beforeBroadcast` is the last read before the served release changes; only
    // serving's ack follows it.
    async reopen(
      request: ProjectBrowserReopenRequest,
      admission?: ProjectBrowserPromotionAdmission,
    ): Promise<ProjectBrowserReopenResult> {
      const record = admission?.record;
      if (
        record === undefined ||
        !sameCanonicalPublicationValue(request, projectBrowserReopenRequest(record))
      )
        return REFUSED;
      const release = releaseFor(record);
      projectLibraryPreloads(record.publication);
      const current = options.currentSelection?.();
      if (
        (current !== undefined &&
          (record.selection === undefined
            ? current.mode !== "latest"
            : !sameCanonicalPublicationValue(current, record.selection))) ||
        (current === undefined && record.selection !== undefined)
      )
        return REFUSED;
      if (active !== null) {
        const prior = active.record.promotionCursor;
        const next = record.promotionCursor;
        if (prior.epoch === next.epoch && next.seq <= prior.seq) return REFUSED;
      }
      // `onBroadcast` below must follow the gateway applying `promoted`; during a delivery the post
      // would only queue it.
      if (options.events.delivering)
        throw new TypeError("a served release reopened during an authoring event delivery");
      admission!.beforeBroadcast?.();
      // After the guard: the sender's list advances only for a publication that is posted. A staged
      // one crossed while the host activated: the promotion names it.
      const { publication, publicationReceipt: _receipt, ...posted } = record;
      const named = staged?.publication === publication;
      const follow =
        following?.acceptedRevisionId === record.acceptedRevisionId ? following.follow : undefined;
      if (follow !== undefined) following = undefined;
      if (named) workCount("project-service.promotion.staged-publication");
      const postedPublication = named ? staged!.ref : publications.post(publication);
      staged = undefined;
      // The release that follows replaces each page's preview in the task that installs it; a
      // revert notice now would paint the old saved page until that install.
      preview = undefined;
      replaced = Object.freeze({ active, phase, recent: new Map(recent) });
      active = Object.freeze({ record, release });
      const key = `${record.promotionCursor.epoch}\n${String(record.promotionCursor.seq)}`;
      recent.delete(key);
      recent.set(key, active);
      while (recent.size > RECENT_RELEASES) recent.delete(recent.keys().next().value!);
      phase = "active";
      held = undefined;
      // A post never fails: serving reports a promotion it refused through `refused`, which in
      // `direct` mode runs inside this post and across a channel before serving's ack (G13). A
      // refused promotion was not broadcast: it is held, with serving's own diagnostic.
      posting = true;
      try {
        post(
          Object.freeze({
            kind: "promoted",
            record: Object.freeze(posted),
            publication: postedPublication,
            release,
            ...(follow === undefined ? {} : { follow }),
          }),
        );
        const acknowledged = options.acknowledge?.();
        if (acknowledged !== undefined) await acknowledged;
      } finally {
        posting = false;
      }
      const refusal = refusedInPost;
      refusedInPost = undefined;
      if (refusal !== undefined) throw refusalError(refusal);
      admission!.onBroadcast?.();
      return Object.freeze({ kind: "reopened" as const, request });
    },
    follow(acceptedRevisionId, follow) {
      // A focus over the bound is left out; the call is still named.
      const fits =
        follow.focus === undefined ||
        encoder.encode(JSON.stringify(follow.focus)).byteLength <= PREVIEW_FOCUS_MAX_BYTES;
      following = Object.freeze({
        acceptedRevisionId,
        follow: fits ? follow : Object.freeze({ callId: follow.callId }),
      });
    },
    stage(publication) {
      if (staged?.publication === publication) return;
      try {
        // What `reopen` derives from the publication alone, now: each is kept per publication.
        publicationRelease(publication);
        projectLibraryPreloads(publication);
      } catch {
        // Not staged: `reopen` derives the same and refuses the promotion where it always did.
        return;
      }
      staged = Object.freeze({
        publication,
        ref: Object.freeze({
          staged: Object.freeze({
            publicationRef: publication.receipt.publicationRef,
            publicationDigest: publication.material.publicationDigest,
          }),
        }),
      });
      post(Object.freeze({ kind: "staged", publication: publications.post(publication) }));
    },
    closeAdmissions(reason = "activating") {
      revertPreview();
      phase = reason;
      post(Object.freeze({ kind: "closed", phase: reason }));
    },
    reset() {
      revertPreview();
      phase = "waiting";
      active = null;
      recent.clear();
      post(Object.freeze({ kind: "reset" }));
    },
    observeServingHeld(rows, options) {
      const [diagnostic, ...causes] = rows;
      const replaceable = options?.replaceable === true;
      if (diagnostic === undefined) return;
      if (held !== undefined && !(replaceable && held.replaceable === true)) return;
      setHeld(
        Object.freeze({
          body: projectBrowserBootHoldV1("serving-ready", diagnostic, causes),
          ...(replaceable ? { replaceable: true as const } : {}),
        }),
      );
    },
    replaceShellAssets(assets, replacement) {
      if (assets.identity === shellIdentity) return;
      shellIdentity = assets.identity;
      post(
        Object.freeze({
          kind: "shell",
          shell: assets.data(),
          notify: replacement?.notify !== false,
        }),
      );
    },
    shellData(assets) {
      shellIdentity = assets.identity;
      return assets.data();
    },
    refused(refusal) {
      // A refused staged publication resets the codec: the promotion that would name it posts its
      // publication whole. A refused issued record leaves the publication codec as it was.
      if (refusal.cursor === null) {
        if (refusal.staged === true) {
          publications.reset();
          staged = undefined;
        }
        return undefined;
      }
      publications.reset();
      staged = undefined;
      const refused = active;
      const cursor = refused?.record.promotionCursor;
      if (
        refused === null ||
        cursor === undefined ||
        cursor.epoch !== refusal.cursor.epoch ||
        cursor.seq !== refusal.cursor.seq
      )
        return undefined;
      // Serving kept the release before this one: so does this owner, so the promotion status,
      // retained records and program requests name what pages run.
      if (replaced !== undefined) {
        active = replaced.active;
        phase = replaced.phase;
        recent.clear();
        for (const [key, value] of replaced.recent) recent.set(key, value);
        replaced = undefined;
      }
      held = Object.freeze({
        acceptedRecordId: refused.record.acceptedRecordId,
        body: projectBrowserBootHoldV1("promotion-pending", refusal.diagnostic),
        refused: refusal.cursor,
      });
      post(Object.freeze({ kind: "held", body: held.body }));
      if (posting) {
        refusedInPost = refusal;
        return undefined;
      }
      return refused.record;
    },
    publishApplicationPreview(
      basis,
      request,
      interpreted,
      savedCarried = {},
      style,
      libraries,
      focus,
    ) {
      const selected = servingBasis(basis);
      if (selected === undefined) return false;
      // Serving takes the candidate's unposted units from the saved record: the active release's
      // own, or one this retention leases (serving's copy follows its leases). Any other is not
      // published, so the caller ends the call's preview and aborts its applied server.
      if (
        interpreted.saved.id !== publicationInterpretedRecordId(selected.record.publication) &&
        issuedRecords?.record(interpreted.saved.id) === undefined
      ) {
        workCount("project-service.preview.saved-record-unheld");
        return false;
      }
      if (
        libraries !== undefined &&
        (libraries.modules.size !== libraries.refs.modules.length ||
          libraries.refs.modules.some((ref) => !libraries.modules.has(ref.url)))
      )
        throw new TypeError("preview library modules differ from their refs");
      const carried: PreviewCarriedV1 =
        libraries === undefined ? savedCarried : { ...savedCarried, libraries: libraries.refs };
      ownPreviewV1(request);
      const owned: PreviewV1 = Object.freeze({
        revision: 1,
        kind: "preview",
        epoch: request.epoch,
        callId: request.callId,
        release: selected.release,
        ...(request.partialProjectionId === undefined
          ? {}
          : { partialProjectionId: request.partialProjectionId }),
      });
      if (
        interpreted.transition.predecessor !== interpreted.saved.id ||
        interpreted.transition.step !== "candidate"
      ) {
        throw new TypeError("preview successor is not a candidate of its saved record");
      }
      const binding = Object.freeze({
        kind: "preview" as const,
        epoch: owned.epoch,
        callId: owned.callId,
        release: selected.release as unknown as NfOpaqueRefV1,
        ...(owned.partialProjectionId === undefined
          ? {}
          : { partialProjectionId: owned.partialProjectionId }),
      });
      // The bound applies to the message, which counts only the units the saved record lacks.
      const issued = issueInterpretedSuccessorV1({
        target: interpreted.next,
        basis: interpreted.saved,
        transition: interpreted.transition,
        binding,
      });
      if (issued.bytes.byteLength > PREVIEW_MAX_BYTES) {
        throw new TypeError("preview successor exceeds its delivery bound");
      }
      const carries = Object.keys(carried).length > 0;
      if (
        carries &&
        encoder.encode(JSON.stringify(carried)).byteLength > PREVIEW_CARRIED_MAX_BYTES
      ) {
        throw new TypeError("preview carried values exceed their delivery bound");
      }
      // The focus only steers which page follows: one over its bound is left out, not refused.
      const focused =
        focus !== undefined &&
        encoder.encode(JSON.stringify(focus)).byteLength <= PREVIEW_FOCUS_MAX_BYTES;
      workCount("project-service.preview.successor-bytes", issued.bytes.byteLength);
      if (carried.recordRoutes !== undefined) workCount("project-service.preview.route-rows");
      if (style !== undefined) workCount("project-service.preview.style-carried");
      if (libraries !== undefined) workCount("project-service.preview.libraries-carried");
      workMark("project-service.preview-published", {
        epoch: owned.epoch,
        bytes: issued.bytes.byteLength,
      });
      preview = {
        epoch: owned.epoch,
        savedRecordId: selected.record.acceptedRecordId,
        awaitingRelease: false,
      };
      post(
        Object.freeze({
          kind: "preview",
          preview: owned,
          interpreted: Object.freeze({
            // Serving holds the saved record: the candidate crosses with only the units the
            // message carries (those the saved roster lacks) and the parts the saved record lacks.
            next: postPreviewRecordV1(interpreted.next, interpreted.saved, issued.units),
            transition: interpreted.transition,
            binding,
            savedMessage: issued.bytes,
            ...(carries ? { carried: Object.freeze({ ...carried }) } : {}),
            ...(style === undefined ? {} : { style }),
            ...(libraries === undefined ? {} : { libraryModules: libraries.modules }),
            ...(focused ? { focus } : {}),
          }),
        }),
      );
      return true;
    },
    revertApplicationPreview(epoch, revert) {
      if (preview?.epoch !== epoch) return false;
      if (revert?.untilRelease !== true) {
        revertPreview();
        return false;
      }
      // A newer record's delivery hold recorded before this call (the save's delivery failed at
      // once) brings no release, nor does a refused promotion (no delivery hold replaces it until a
      // promotion). A hold of the record the preview runs over, or a startup serving hold, says
      // nothing of the save's release, whose own delivery clears it.
      preview.awaitingRelease = true;
      if (
        held?.refused !== undefined ||
        (held?.acceptedRecordId !== undefined && held.acceptedRecordId !== preview.savedRecordId)
      ) {
        revertPreview();
        return false;
      }
      // Still served: a page whose fetch lands after the save must not read `saved` and revert.
      return true;
    },
    onAwaitingPreviewReverted(listener) {
      awaitingReverted.push(listener);
    },
    previewServable(basis) {
      return servingBasis(basis)?.record.publication;
    },
    servedUnit(basis, path) {
      const selected = servingBasis(basis);
      if (selected === undefined) return undefined;
      const publication = selected.record.publication;
      const want = publicationInterpretedRecordId(publication);
      if (want === null) return undefined;
      // The retained record is this issuer's own; a published one's unit is read and verified.
      const issued = issuedRecords?.record(want) ?? publishedIssuedRecordV1(publication, want);
      const unitId = issued?.roster.units.find((row) => row.path === path)?.unitId;
      if (issued === undefined || unitId === undefined) return undefined;
      const moduleId = issued.moduleIds?.get(unitId);
      if (moduleId !== undefined) return Object.freeze({ unitId, moduleId });
      const bytes = issued.units.get(unitId);
      return bytes === undefined
        ? undefined
        : Object.freeze({
            unitId,
            moduleId: decodeNfUnitV1(bytes, { verify: "stored" }).unit.moduleId,
          });
    },
  };
  return Object.freeze(served);
}
