/**
 * Server material of a project source preview: what the live host admits as a provisional image of
 * a prepared, unsaved candidate (design `application-write-server-previews.md` §3.3, Host admission).
 *
 * A prepared candidate (a prefix of a streamed write, or a whole source call's candidate) has a
 * server artifact and an issued interpreted record, but no publication, proof or history entry. Its
 * material is the `BoundProjectPublication` the lifecycle's `applyPreview` takes, built by the
 * save's server half (`prepareProvisionalServerPublicationV1`) with the saved release's serving
 * assets. Building it writes nothing; the lifecycle stages its content-addressed files when it
 * applies it and releases them when the preview ends.
 */
import type { PreparedRevisionHandoffV1 } from "@karst/authoring/project-session";
import { issuedServerRecordOf } from "@karst/app-host/publication";
import type {
  PreviewHeldReason,
  ProjectServiceHostChildPreviewShape,
} from "@karst/app-host/project-service-child-channels";
import { workCount } from "@karst/crypto/work";
import type {
  ProjectLocalProcessPreviewEndReasonV1,
  ProjectLocalProcessPreviewOutcomeV1,
} from "./local-process-lifecycle.js";
import { producedDeliveryArtifactV2 } from "./produced-delivery-artifact.js";
import { interpretedServerDataOfV1 } from "./project-delivery-materializer.js";
import {
  prepareProvisionalServerPublicationV1,
  type BoundProjectPublication,
} from "./publication-store.js";

/** The last material built against each saved release, reused while the candidate's server is equal. */
const LAST_MATERIAL = new WeakMap<
  BoundProjectPublication,
  Readonly<{ serverArtifactId: string; material: BoundProjectPublication }>
>();

/**
 * The provisional image material of the prepared candidate `handoff` against `saved`, the release
 * the candidate's basis serves: the candidate's server artifact, its pieces and its interpreted
 * record, parts and units as a save publishes them, beside `saved`'s serving assets. A hold when
 * the issuer no longer holds the record (evicted, `material-missing`) or `saved` is not the
 * candidate's basis (its project assets differ, `basis-moved`).
 */
export async function provisionalServerMaterialOfV1(
  handoff: Pick<PreparedRevisionHandoffV1, "facts">,
  saved: BoundProjectPublication,
): Promise<BoundProjectPublication | "material-missing" | "basis-moved"> {
  if (handoff.facts.assets.manifest.manifestId !== saved.checkpoint["projectAssetManifestId"])
    return "basis-moved";
  const owner = handoff.facts.ownerOutputs.server;
  const serverArtifact = producedDeliveryArtifactV2(owner);
  const last = LAST_MATERIAL.get(saved);
  if (last?.serverArtifactId === serverArtifact.id) return last.material;
  const recordId = owner.artifact.serverRecordId;
  // The issuer holds the record its preparation retained. `saved` stores only the saved record,
  // which no server change names, and reading it back would push a record a pending save needs
  // out of the issuer.
  const record = recordId === undefined ? undefined : issuedServerRecordOf(recordId);
  if (recordId !== undefined && record === undefined) return "material-missing";
  const material = await prepareProvisionalServerPublicationV1(saved, {
    serverArtifact,
    ...(record === undefined
      ? {}
      : {
          serverInterpreted: Object.freeze({
            recordId: record.id,
            artifacts: Object.freeze(interpretedServerDataOfV1(record)),
          }),
        }),
  });
  LAST_MATERIAL.set(saved, Object.freeze({ serverArtifactId: serverArtifact.id, material }));
  return material;
}

/**
 * Why a candidate's server preview is held: the live host's hold reason (`held` outcome of the
 * apply), `basis-moved` when delivery found it first, or `material-missing` (no material was built
 * or staged). Delivery counts each as `project-service.preview.held.<reason>`; none reaches the
 * agent or a page.
 */
export type PreviewServerHeldReasonV1 = PreviewHeldReason | "material-missing";

/**
 * The live host's provisional server update (`ProjectLocalProcessLifecycle.previewBasis`,
 * `applyPreview`, `abortPreview`, `onPreviewEnded`).
 */
export interface ProjectSourcePreviewServerPortV1 {
  /**
   * The record (null: none) and release image the live host activated for `saved`; undefined with
   * no live host or when it last activated another publication.
   */
  basis(
    saved: BoundProjectPublication,
  ): Readonly<{ recordId: string | null; releaseImageId: string }> | undefined;
  apply(
    epoch: string,
    callId: string,
    /** `recordId` null: the saved image runs no record, and the host boots the candidate's image. */
    basis: Readonly<{ recordId: string | null; releaseImageId: string }>,
    material: BoundProjectPublication,
    /** The candidate's renames and row rules, which the host's preview views lower. */
    shape: ProjectServiceHostChildPreviewShape,
  ): Promise<ProjectLocalProcessPreviewOutcomeV1>;
  abort(epoch: string): Promise<void>;
  /** An applied preview's end the host or lifecycle started (`activation`, `worker-lost`, `environment`, `host-lost`). */
  onEnded(listener: (epoch: string, reason: ProjectLocalProcessPreviewEndReasonV1) => void): void;
}

/** What became of a delivered candidate: published, held (nothing changed), or its preview must end. */
export type ProjectSourcePreviewOutcomeV1 = "delivered" | "held" | "ended";

/** A candidate's server, when it is not the saved one: what its preview applies first. */
export interface ProjectSourcePreviewServerCandidateV1 {
  /** The saved server record the candidate was prepared against (undefined: none). */
  readonly savedRecordId: string | undefined;
  readonly recordId: string | undefined;
  /** Its data shape transition inputs: the renames and row rules its save would apply. */
  readonly shape: ProjectServiceHostChildPreviewShape;
  /** The saved release pages run, when it serves the candidate's basis. */
  saved(): BoundProjectPublication | undefined;
  /** Its provisional image material against `saved`, or why none is built. */
  material(
    saved: BoundProjectPublication,
  ): Promise<BoundProjectPublication | PreviewServerHeldReasonV1>;
}

const countHeld = (reason: PreviewServerHeldReasonV1): void =>
  workCount(`project-service.preview.held.${reason}`);

/**
 * The server side of a project's source previews, one session per preview epoch: the candidate's
 * server is applied before its client publishes, and every end leaves the server as saved or to
 * the save. A session's `applied` is the record it applied, until an abort or a host-started end.
 * A later candidate of the same call replaces it on the host (`applied`), leaves it (`unchanged`,
 * or a hold, after which the host applied it again), or ends the call's preview (`reverted`).
 * `revertClient` reverts the page's preview (a broadcast), answering whether the page keeps it
 * awaiting its release; `endPreview` ends the call's preview as the coordinator's own end does,
 * after its queue settles, so it is never awaited inside one.
 */
export function createProjectSourcePreviewServerSessionsV1(ports: {
  readonly server: ProjectSourcePreviewServerPortV1;
  readonly revertClient: (epoch: string, untilRelease: boolean) => boolean;
  readonly endPreview: (epoch: string) => Promise<void>;
  readonly diagnostic: (error: unknown) => void;
}) {
  const sessions = new Map<string, { applied: string | undefined; ended: boolean }>();
  const aborts = new Set<Promise<void>>();
  /** Sends the abort and returns at once; its failure is logged. */
  const abortLater = (epoch: string): void => {
    const sent = ports.server.abort(epoch).catch(ports.diagnostic);
    aborts.add(sent);
    void sent.finally(() => aborts.delete(sent));
  };
  /** Aborts and awaits it; false when the abort failed (logged), so the server state is unknown. */
  const abortNow = async (epoch: string): Promise<boolean> => {
    try {
      await ports.server.abort(epoch);
      return true;
    } catch (error) {
      ports.diagnostic(error);
      return false;
    }
  };
  const held = (reason: PreviewServerHeldReasonV1): "held" => {
    countHeld(reason);
    return "held";
  };
  ports.server.onEnded((epoch, reason) => {
    const session = sessions.get(epoch);
    if (session === undefined) return;
    session.applied = undefined;
    if (session.ended) {
      sessions.delete(epoch);
      return;
    }
    // A release activation is a save of the target, which closes the call `untilRelease`: its
    // release replaces the page's preview, so the page is not reverted. A later prefix applies afresh.
    if (reason === "activation") return;
    void ports.endPreview(epoch).catch(ports.diagnostic);
  });
  return Object.freeze({
    /**
     * Establishes the candidate's server state, then publishes its client: with `server`, the
     * candidate's server applied provisionally (a hold publishes nothing and changes no server
     * state); without it, the saved server, aborting an applied preview first.
     */
    async deliver(input: {
      readonly epoch: string;
      readonly callId: string;
      readonly server?: ProjectSourcePreviewServerCandidateV1;
      readonly publish: () => boolean;
    }): Promise<ProjectSourcePreviewOutcomeV1> {
      let session = sessions.get(input.epoch);
      if (session === undefined) {
        session = { applied: undefined, ended: false };
        sessions.set(input.epoch, session);
      }
      if (session.ended) return "ended";
      if (input.server === undefined) {
        if (session.applied !== undefined) {
          session.applied = undefined;
          if (!(await abortNow(input.epoch))) return "ended";
        }
        return input.publish() ? "delivered" : "held";
      }
      // The basis is the saved release's record and image, which the host refuses once it moved.
      const saved = input.server.saved();
      const basis = saved === undefined ? undefined : ports.server.basis(saved);
      if (basis === undefined || basis.recordId !== (input.server.savedRecordId ?? null))
        return held("basis-moved");
      const material = await input.server.material(saved!);
      if (typeof material === "string") return held(material);
      let outcome: ProjectLocalProcessPreviewOutcomeV1;
      try {
        outcome = await ports.server.apply(
          input.epoch,
          input.callId,
          Object.freeze({ recordId: basis.recordId, releaseImageId: basis.releaseImageId }),
          material,
          input.server.shape,
        );
      } catch (error) {
        // Staging failed or the host was lost: nothing new is applied, and an applied preview stays
        // as it was (or the host re-applied it after a replace; a lost host ends it).
        ports.diagnostic(error);
        return held("material-missing");
      }
      if (session.ended) {
        if (outcome.kind === "applied" || outcome.kind === "held" || outcome.kind === "refused")
          abortLater(input.epoch);
        return "ended";
      }
      if (outcome.kind === "reverted") {
        // A replace of the applied preview that applied neither it nor the candidate: the saved
        // server runs under the page's preview, so the page reverts and the call's preview ends.
        session.applied = undefined;
        ports.revertClient(input.epoch, false);
        return "ended";
      }
      // A hold or refusal after a replace's abort applied the previous candidate again: it stays applied.
      if (outcome.kind === "held") return held(outcome.reason);
      if (outcome.kind === "refused") {
        ports.diagnostic(
          Object.assign(new Error(outcome.diagnostic.message), { code: outcome.diagnostic.code }),
        );
        return "held";
      }
      // The host already runs the candidate's server: the saved one with nothing applied, or the
      // preview it applied for an earlier candidate of this call, which stays.
      if (outcome.kind === "unchanged" && session.applied === undefined)
        return input.publish() ? "delivered" : "held";
      if (outcome.kind === "applied") session.applied = input.server.recordId;
      let published: boolean;
      try {
        published = input.publish();
      } catch (error) {
        // A successor or carried table past its bound, or an invalid transition.
        ports.diagnostic(error);
        published = false;
      }
      if (published) return "delivered";
      // The gateway no longer serves the basis, or refused the client: pages never saw this
      // candidate, and the call's preview ends.
      session.applied = undefined;
      await abortNow(input.epoch);
      return "ended";
    },
    /**
     * The call's preview ended: the client reverts first (a broadcast; each page re-fetches), then
     * an applied server is aborted without awaiting the abort, so the agent's next frame does not
     * wait on its drain. `untilRelease` (the save landed) aborts nothing: the save resolves the
     * provisional update, and {@link awaitingReverted} aborts it if the release never comes.
     */
    revert(epoch: string, untilRelease: boolean): void {
      // A preview the gateway no longer shows (admissions closed or reset mid-call) awaits no
      // release, so nothing would call `awaitingReverted` for it.
      const awaiting = ports.revertClient(epoch, untilRelease);
      const session = sessions.get(epoch);
      if (session === undefined) return;
      session.ended = true;
      if (untilRelease && awaiting && session.applied !== undefined) return;
      sessions.delete(epoch);
      if (session.applied === undefined) return;
      session.applied = undefined;
      abortLater(epoch);
    },
    /** The gateway reverted `epoch`'s saved preview, whose release will not follow: abort its server. */
    awaitingReverted(epoch: string): void {
      const session = sessions.get(epoch);
      if (session === undefined) return;
      sessions.delete(epoch);
      if (session.applied === undefined) return;
      session.applied = undefined;
      abortLater(epoch);
    },
    /** Resolves once every abort sent without awaiting has answered. */
    async settled(): Promise<void> {
      while (aborts.size > 0) await Promise.all([...aborts]);
    },
  });
}
