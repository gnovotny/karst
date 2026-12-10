import { CANONICAL_DIGEST_HEX_LENGTH, hashCanonicalId } from "@karst/crypto";

import { clientModuleUrl, type FinalProjectHeadRefV2 } from "@karst/atlas";
import type { ProjectViewSelectionV1 } from "@karst/authoring/project-history-metadata";
import { ProjectShellAssets } from "@karst/browser-shell/project-shell-assets";
import { PROJECT_BROWSER_CLIENT_HEADER } from "@karst/browser-shell/project-browser-protocol";
import { describe, expect, it, vi } from "vitest";
import { decodeBoundaryError, encodeBoundaryError } from "../src/boundary-channel.js";

import {
  ProjectDiagnosticError,
  errorDetail,
  isProjectDiagnosticError,
} from "@karst/authoring-surface/project-diagnostic";
import {
  PROJECT_PROMOTION_AUTHORITY_FAILURE_REASONS,
  PROJECT_PROMOTION_HOLD_REASONS,
  projectPromotionAuthorityFailed,
  projectPromotionHeld,
} from "../src/diagnostics.js";
import {
  MemoryProjectPromotionLifecycleAuthority,
  ProjectPromotionWorker,
  createProjectPromotionLifecycleAuthority,
  projectPromotionCandidate,
  type ProjectBrowserReopenPort,
  type ProjectBrowserPromotionAdmission,
  type ProjectBrowserReopenRequest,
  type ProjectBrowserReopenResult,
  type ProjectPromotionCandidate,
  type ProjectPromotionLifecycleAuthority,
  type ProjectPromotionRecord,
} from "../src/project-promotion.js";
import {
  projectBuilderInputDigestFor,
  projectPublicationRefFor,
  projectVersionIdFor,
  type ProjectContentDigest,
  type ProjectPublicationReceipt,
} from "../src/publication-receipt.js";
import {
  projectLifecycleFailure,
  type ProjectLifecycleActiveV1,
} from "../src/project-lifecycle.js";
import type { ProjectBrowserGateway } from "../src/project-browser-service.js";
import { createProjectBrowserGateway } from "../src/project-browser-service.js";
import { createServedRelease, type ServedRefusalV1 } from "../src/served-release.js";
import {
  createAuthoringEvents,
  type AuthoringEventPortV1,
  type AuthoringEventV1,
} from "../src/authoring-events.js";
import { createFinalProjectDeliveryPortV1 } from "../src/project-delivery-adapter.js";
import { createProjectDeliveryStatusObservation } from "../src/status.js";
import { inspectProjectPromotionStatus } from "../src/runtime.js";
import type { ProjectActivityEventV1 } from "../src/activity.js";
import type { ProjectAcceptedHeadDeliveryStatus } from "../src/control-protocol.js";
import type {
  BoundProjectPublication,
  ProjectPublicationActivationBinding,
  ProjectPublicationActivationSelector,
  ProjectPublishedFile,
} from "../src/publication-store.js";
import {
  descriptorBlocksOf,
  ownPostedPublicationV1,
  publicationMaterialDigestOf,
} from "../src/publication-reader.js";
import type { PostedPublicationV1 } from "../src/publication-crossing.js";

/** The publication a delivery retains from accepted history; history is not built here. */
const retainedSeam = vi.hoisted(() => ({ publication: undefined as unknown }));
vi.mock("../src/publication-store.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/publication-store.js")>();
  return {
    ...actual,
    retainedProjectPublicationFromAcceptedRevision: async (
      ...args: Parameters<typeof actual.retainedProjectPublicationFromAcceptedRevision>
    ) => retainedSeam.publication ?? actual.retainedProjectPublicationFromAcceptedRevision(...args),
  };
});

const b3 = (digit: string): ProjectContentDigest =>
  `b3:${digit.repeat(CANONICAL_DIGEST_HEX_LENGTH)}`;
const emptyClientRevision = JSON.stringify({ library: [] });
const projectId = (seed: string): FinalProjectHeadRefV2["projectId"] =>
  hashCanonicalId("npr2_b3:", new TextEncoder().encode(seed));

async function receipt(
  seq: number,
  normalizedProjectId: FinalProjectHeadRefV2["projectId"] = projectId("project-a"),
  identity = String(seq),
  lineage: Pick<FinalProjectHeadRefV2, "sessionId" | "walEpoch"> = {
    sessionId: "project-promotion-test",
    walEpoch: "wal-epoch",
  },
): Promise<ProjectPublicationReceipt> {
  const acceptedHead: FinalProjectHeadRefV2 = Object.freeze({
    ...lineage,
    seq,
    projectId: normalizedProjectId,
  });
  const moduleBytes = new TextEncoder().encode(`export default ${JSON.stringify(identity)};`);
  const styleBytes = new TextEncoder().encode(`body{--release:${JSON.stringify(identity)}}`);
  const revisionBytes = new TextEncoder().encode(emptyClientRevision);
  const coldHash = hashCanonicalId("b3:", moduleBytes);
  const styleHash = hashCanonicalId("b3:", styleBytes);
  const revisionHash = hashCanonicalId("b3:", revisionBytes);
  const acceptedRevisionId = hashCanonicalId(
    "apr2_b3:",
    new TextEncoder().encode(`revision:${identity}`),
  );
  const styleArtifactId = b3(((seq + 4) % 9).toString());
  const base = Object.freeze({
    acceptedHead,
    acceptedRevisionId,
    checkpointDigest: b3(((seq + 1) % 9).toString()),
    projectId: normalizedProjectId,
    carrier: Object.freeze({ path: "src/App.tsx", moduleId: `module-${seq}` }),
    clientImageId: coldHash,
    coldModule: Object.freeze({ url: clientModuleUrl(coldHash), hash: coldHash }),
    styleAuthorityDigest: b3(((seq + 2) % 9).toString()),
    stylesheetGraph: Object.freeze({
      selectedEntries: Object.freeze(["src/App.css"]),
      graphId: `graph-${seq}`,
      compileInputId:
        `sci2_b3:${((seq + 3) % 9).toString().repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const,
      artifactId: styleArtifactId,
      cssDigest: styleHash,
    }),
    compilerInputs: Object.freeze({
      installedGraphIdentity: `b3:${"0".repeat(32)}` as const,
      sortedRequestedSpecifiers: Object.freeze([]),
      baseClientLibraryHash: b3(((seq + 6) % 9).toString()),
      ecosystemCandidateDigest: null,
      ecosystemModuleHash: null,
      ecosystemModuleUrl: null,
      browserShellDigest: b3(((seq + 7) % 9).toString()),
    }),
    artifactDigests: Object.freeze(
      [
        Object.freeze({ storageKey: "assets/client-revision.json", digest: revisionHash }),
        Object.freeze({
          storageKey: `assets/style.${styleArtifactId.slice("b3:".length)}.css`,
          digest: styleHash,
        }),
        Object.freeze({ storageKey: `m/${coldHash.replace(":", "-")}.js`, digest: coldHash }),
      ].sort((left, right) => left.storageKey.localeCompare(right.storageKey)),
    ),
  });
  const versionId = await projectVersionIdFor(base);
  const builderInputDigest = await projectBuilderInputDigestFor({
    ...base,
    publicationDigest: b3(((seq + 8) % 9).toString()),
  });
  const publicationRef = await projectPublicationRefFor({
    acceptedHead,
    acceptedRevisionId,
    checkpointDigest: base.checkpointDigest,
    builderInputDigest,
    versionId,
  });
  return Object.freeze({
    publicationRef,
    ...base,
    builderInputDigest,
    versionId,
    sourceOnly: Object.freeze({
      server: false,
      database: false,
      schema: false,
      zero: false,
      docker: false,
    }),
  });
}

function publishedFile(
  storageKey: string,
  servedPath: string,
  role: ProjectPublishedFile["role"],
  bytes: Uint8Array,
): ProjectPublishedFile {
  return Object.freeze({
    storageKey,
    servedPath,
    role,
    encoding: "utf8",
    content: new TextDecoder().decode(bytes),
    digest: hashCanonicalId("b3:", bytes),
  });
}

function boundPublication(
  value: ProjectPublicationReceipt,
  identity: string,
): BoundProjectPublication {
  const revision = publishedFile(
    "assets/client-revision.json",
    "/assets/client-revision.json",
    "client-manifest",
    new TextEncoder().encode(emptyClientRevision),
  );
  const style = publishedFile(
    `assets/style.${value.stylesheetGraph.artifactId.slice("b3:".length)}.css`,
    `/__karst/stylesheet/${value.stylesheetGraph.cssDigest.slice("b3:".length)}`,
    "browser-asset",
    new TextEncoder().encode(`body{--release:${JSON.stringify(identity)}}`),
  );
  const module = publishedFile(
    `m/${value.coldModule!.hash.replace(":", "-")}.js`,
    value.coldModule!.url,
    "client-module",
    new TextEncoder().encode(`export default ${JSON.stringify(identity)};`),
  );
  const files = Object.freeze([revision, style, module]);
  const { artifactDigests: _artifactDigests, ...receipt } = value;
  // Owned, as serving re-owns a posted publication; its derived `artifactDigests` are `value`'s.
  return ownPostedPublicationV1({
    receipt,
    checkpoint: Object.freeze({
      projectAssets: Object.freeze([]),
      frozenSources: Object.freeze([]),
    }),
    material: Object.freeze({
      versionId: value.versionId,
      checkpointId: value.acceptedHead.projectId,
      files,
      publicationDigest: publicationMaterialDigestOf(
        { versionId: value.versionId, checkpointId: value.acceptedHead.projectId },
        descriptorBlocksOf([], files, []),
      ),
    }),
    environmentNames: [],
  });
}

async function candidate(
  seq: number,
  normalizedProjectId?: FinalProjectHeadRefV2["projectId"],
  identity = String(seq),
  lineage?: Pick<FinalProjectHeadRefV2, "sessionId" | "walEpoch">,
): Promise<ProjectPromotionCandidate> {
  const publicationReceipt = await receipt(seq, normalizedProjectId, identity, lineage);
  const acceptedRecordId = hashCanonicalId(
    "aprr3_b3:",
    new TextEncoder().encode(`record:${identity}`),
  );
  const lease = Object.freeze({
    root: "/project",
    socketPath: "/project/.karst/sockets/mutation.sock",
    dev: 1,
    ino: 2,
    ownershipToken: "12345678",
  });
  const manifest = Object.freeze({
    adapter: "memory-local-process",
    projectRoot: "/project",
    lease,
    generation: seq + 1,
    publicationRef: publicationReceipt.publicationRef,
    acceptedVersionId: publicationReceipt.versionId,
    acceptedHead: publicationReceipt.acceptedHead,
    acceptedRevisionId: publicationReceipt.acceptedRevisionId!,
    acceptedRecordId,
    manifestDigest: b3(((seq + 8) % 9).toString()),
    ownedResourceIds: Object.freeze([`process-${seq}`]),
  });
  const readiness = Object.freeze({
    adapter: manifest.adapter,
    projectRoot: manifest.projectRoot,
    lease,
    generation: manifest.generation,
    publicationRef: manifest.publicationRef,
    acceptedVersionId: manifest.acceptedVersionId,
    acceptedHead: manifest.acceptedHead,
    acceptedRevisionId: manifest.acceptedRevisionId,
    acceptedRecordId: manifest.acceptedRecordId,
    manifestDigest: manifest.manifestDigest,
    evidence: Object.freeze({ endpoint: `http://127.0.0.1:${4_000 + seq}`, ready: true }),
  });
  return projectPromotionCandidate({
    publication: boundPublication(publicationReceipt, identity),
    lifecycle: Object.freeze({
      publication: Object.freeze({
        publicationRef: publicationReceipt.publicationRef,
        acceptedVersionId: publicationReceipt.versionId,
        acceptedHead: publicationReceipt.acceptedHead,
        acceptedRevisionId: publicationReceipt.acceptedRevisionId!,
        acceptedRecordId,
      }),
      manifest,
      readiness,
    }),
  });
}

async function browserBootstrap(
  gateway: ProjectBrowserGateway,
): Promise<{ readonly browserClientId: string }> {
  const response = await gateway.handle(
    new Request("http://127.0.0.1:3000/", {
      headers: { host: "127.0.0.1:3000" },
    }),
  );
  const payload = /data-project-bootstrap>([^<]+)<\/script>/u.exec(await response.text())?.[1];
  if (payload === undefined) throw new Error("project browser bootstrap is absent");
  return JSON.parse(payload) as { readonly browserClientId: string };
}

async function reactivatedCandidate(
  value: ProjectPromotionCandidate,
  generation: number,
): Promise<ProjectPromotionCandidate> {
  const manifestDigest = b3(((generation + 3) % 9).toString());
  const manifest = Object.freeze({
    ...value.lifecycle.manifest,
    generation,
    manifestDigest,
    ownedResourceIds: Object.freeze([`process-reactivated-${generation}`]),
  });
  const readiness = Object.freeze({
    ...value.lifecycle.readiness,
    generation,
    manifestDigest,
    evidence: Object.freeze({ endpoint: `http://127.0.0.1:${5_000 + generation}`, ready: true }),
  });
  return projectPromotionCandidate({
    publication: value.publication,
    lifecycle: Object.freeze({
      publication: Object.freeze({
        publicationRef: value.publicationReceipt.publicationRef,
        acceptedVersionId: value.publicationReceipt.versionId,
        acceptedHead: value.acceptedHead,
        acceptedRevisionId: value.acceptedRevisionId,
        acceptedRecordId: value.acceptedRecordId,
      }),
      manifest,
      readiness,
    }),
  });
}

/** The restart binding a service start hands recovery for `value`'s accepted record. */
function restartOf(value: ProjectPromotionCandidate): ProjectPublicationActivationBinding {
  return Object.freeze({
    publication: value.publication,
    selector: Object.freeze({
      head: value.acceptedHead,
      acceptedRevisionId: value.acceptedRevisionId,
      acceptedRecordId: value.acceptedRecordId,
    }),
  });
}

class Browser implements ProjectBrowserReopenPort {
  readonly requests: ProjectBrowserReopenRequest[] = [];
  activeRecord: ProjectPromotionRecord | null = null;
  mode: "exact" | "refuse" | "mismatch" | "throw" = "exact";
  afterReopen: (() => void) | undefined;

  async reopen(
    request: ProjectBrowserReopenRequest,
    admission?: ProjectBrowserPromotionAdmission,
  ): Promise<ProjectBrowserReopenResult> {
    this.requests.push(request);
    if (this.mode === "throw") throw new Error(`adapter secret ${"x".repeat(1_024)}`);
    if (this.mode === "refuse") return Object.freeze({ kind: "refused" });
    if (this.mode === "mismatch") {
      return Object.freeze({
        kind: "reopened",
        request: Object.freeze({
          ...request,
          lifecycle: Object.freeze({
            ...request.lifecycle,
            generation: request.lifecycle.generation + 1,
          }),
        }),
      });
    }
    admission?.beforeBroadcast?.();
    this.activeRecord = admission?.record ?? null;
    admission?.onBroadcast?.();
    this.afterReopen?.();
    return Object.freeze({ kind: "reopened", request });
  }
}

class RestartLifecycleAuthority implements ProjectPromotionLifecycleAuthority {
  readonly reconciled: ProjectPublicationActivationBinding[] = [];
  #active: ProjectLifecycleActiveV1 | undefined;

  constructor(
    active: ProjectLifecycleActiveV1 | undefined,
    readonly successor: ProjectLifecycleActiveV1,
  ) {
    this.#active = active;
  }

  async readActive(): Promise<ProjectLifecycleActiveV1 | undefined> {
    return this.#active;
  }

  async reconcileAccepted(
    publication: BoundProjectPublication,
    selector: ProjectPublicationActivationSelector,
  ): Promise<ProjectLifecycleActiveV1> {
    this.reconciled.push({ publication, selector });
    this.#active = this.successor;
    return this.successor;
  }
}

function peers(options: { readonly epoch?: string } = {}) {
  const lifecycle = new MemoryProjectPromotionLifecycleAuthority();
  const browser = new Browser();
  const worker = new ProjectPromotionWorker({ lifecycle, browser, ...options });
  return {
    lifecycle,
    browser,
    worker,
    async promote(value: ProjectPromotionCandidate) {
      lifecycle.setActive(activeOf(value));
      return worker.promote(value);
    },
  };
}

function activeOf(value: ProjectPromotionCandidate): ProjectLifecycleActiveV1 {
  return Object.freeze({
    publication: Object.freeze({
      publicationRef: value.publicationReceipt.publicationRef,
      acceptedVersionId: value.publicationReceipt.versionId,
      acceptedHead: value.acceptedHead,
      acceptedRevisionId: value.acceptedRevisionId,
      acceptedRecordId: value.acceptedRecordId,
    }),
    manifest: value.lifecycle.manifest,
    readiness: value.lifecycle.readiness,
  });
}

/** The host replied active for `value`. */
function activeResult(value: ProjectPromotionCandidate) {
  return {
    ok: true as const,
    kind: "active" as const,
    generation: value.lifecycle.generation,
    active: activeOf(value),
    retirementPending: false,
  };
}

/**
 * The real delivery chain: the delivery adapter, the promotion worker, the served release and a
 * gateway that hears each event as a message (cloned, then `hear`). The lifecycle's reconcile is
 * `reconcile`, by default a host that replies active and runs no `whileActivating`.
 */
function deliveryChain(
  initial: ProjectPromotionCandidate,
  options: {
    readonly hear?: (event: AuthoringEventV1) => AuthoringEventV1;
    readonly reconcile?: (
      value: ProjectPromotionCandidate,
      whileActivating?: () => void,
    ) => Promise<unknown>;
    /** A staged refusal reaches authoring only when this returns false; held ones wait. */
    readonly answerStagedRefusal?: () => boolean;
    /** The gateway's `startsEmpty`. */
    readonly startsEmpty?: true;
  } = {},
) {
  /** Staged refusals still crossing back to authoring. */
  const crossingBack: ServedRefusalV1[] = [];
  const port = createAuthoringEvents(() => undefined);
  /** Every event the gateway heard, as it heard it. */
  const heard: AuthoringEventV1[] = [];
  const crossing: AuthoringEventPortV1 = Object.freeze({
    post: port.post,
    get delivering() {
      return port.delivering;
    },
    initially: port.initially,
    subscribe: (listener: (event: AuthoringEventV1) => void) =>
      port.subscribe((event) => {
        const crossed = options.hear?.(structuredClone(event)) ?? structuredClone(event);
        heard.push(crossed);
        listener(crossed);
      }),
  });
  const selection: ProjectViewSelectionV1 = { mode: "latest", generation: 0 };
  const served = createServedRelease({ currentSelection: () => selection, events: port });
  const broadcasts: number[] = [];
  const gateway = createProjectBrowserGateway({
    events: crossing,
    browserOrigin: "http://127.0.0.1:3000",
    ...(options.startsEmpty === undefined ? {} : { startsEmpty: options.startsEmpty }),
    shell: new ProjectShellAssets({
      javascript: new TextEncoder().encode("globalThis.__projectShell=true;"),
      stylesheet: new TextEncoder().encode("[inert]{cursor:progress}"),
      uiStylesheet: new TextEncoder().encode("[data-helm]{display:block}"),
      graphJavascript: new TextEncoder().encode("export class Graph {}"),
      highlighterJavascript: new TextEncoder().encode(
        "export async function highlightCode(){return '<pre>test</pre>'}",
      ),
      sansFontLatin: new Uint8Array([1]),
      sansFontLatinExt: new Uint8Array([2]),
      programRuntimeJavascript: new TextEncoder().encode(
        "export async function mountProgramClient(){return{ok:false,diagnostics:[]}}",
      ),
    }),
    emit: (event) => {
      if (event.kind === "browser-release-broadcast") broadcasts.push(event.browsers);
    },
    // As the runtime answers serving's post; a refusal inside the post answers the reopen.
    refused: (refusal) => {
      if (refusal.staged === true && options.answerStagedRefusal?.() === false)
        crossingBack.push(refusal);
      else if (refusal.cursor !== null || refusal.staged === true) served.refused(refusal);
    },
  });
  const worker = new ProjectPromotionWorker({
    lifecycle: new MemoryProjectPromotionLifecycleAuthority(activeOf(initial)),
    browser: served,
    currentSelection: async () => selection,
    epoch: "epoch-a",
  });
  const activity: ProjectActivityEventV1[] = [];
  const status = createProjectDeliveryStatusObservation();
  /** One accepted revision's delivery, through the real adapter and promotion worker. */
  const deliver = async (value: ProjectPromotionCandidate) => {
    const accepted = Object.freeze({
      revision: 2 as const,
      acceptedRevisionId: value.acceptedRevisionId,
      acceptedRecordId: value.acceptedRecordId,
      head: value.acceptedHead,
      deliveryIntentId: `pdi4_b3:${String(value.acceptedHead.seq).repeat(32)}` as const,
    });
    retainedSeam.publication = value.publication;
    const completed: string[] = [];
    const delivery = createFinalProjectDeliveryPortV1({
      history: {
        nativeFilesystem: false,
        revisionShortLength: () => 7,
        deliveryStatus: () => Object.freeze({ kind: "pending", accepted }),
        loadAcceptedRevision: async () => ({
          kind: "loaded",
          value: accepted,
          material: { deliveryIntent: { intentId: accepted.deliveryIntentId } },
          work: {},
        }),
        completeDelivery: async () => {
          completed.push(value.acceptedRecordId);
          return true;
        },
        runIfCurrent: async (_selector: unknown, operation: () => Promise<unknown>) => ({
          kind: "current",
          value: await operation(),
        }),
      },
      nativeDelivery: {
        deliver: async () => ({
          sourceSynchronization: { kind: "not-applicable", acceptedHead: value.acceptedHead },
          application: { kind: "none" },
          servedPromotion: { kind: "none" },
        }),
      },
      lifecycle: {
        reconcileAccepted: async (
          _publication: unknown,
          _selector: unknown,
          _observer: unknown,
          _defer: unknown,
          whileActivating?: () => void,
        ) =>
          options.reconcile === undefined
            ? activeResult(value)
            : options.reconcile(value, whileActivating),
      },
      promotions: worker,
      emit: (event: ProjectActivityEventV1) => {
        activity.push(event);
        status.observe(event);
      },
    } as never);
    const result = await delivery.deliver(
      accepted as never,
      new AbortController().signal,
      () => undefined,
    );
    const pending: ProjectAcceptedHeadDeliveryStatus = {
      kind: "pending",
      acceptedRevisionId: value.acceptedRevisionId,
      acceptedRecordId: value.acceptedRecordId,
      acceptedHead: value.acceptedHead,
      stage: "promotion-pending",
    };
    return { result, completed, status: status.project(pending), pending };
  };
  /** Staged refusals held back reach authoring now, in order. */
  const answerHeld = () => {
    for (const refusal of crossingBack.splice(0)) served.refused(refusal);
  };
  return { served, gateway, worker, deliver, heard, broadcasts, activity, answerHeld };
}

describe("project promotion worker", () => {
  it("refuses a candidate projectPromotionCandidate did not build before browser reopening", async () => {
    const value = await candidate(0);
    const fixture = peers();
    const result = await fixture.promote({
      ...value,
      browserRelease: structuredClone(value.browserRelease),
    });
    expect(result).toMatchObject({
      kind: "held",
      diagnostic: {
        code: "KST_PROMOTION_HELD",
        repair: { params: { reason: "lifecycle-mismatch" } },
      },
    });
    expect(fixture.browser.requests).toHaveLength(0);
    expect(fixture.worker.currentRecord).toBeNull();
  });

  it("orders explicit viewing switches by generation while accepted history moves backward and forward", async () => {
    const old = await candidate(2);
    const latest = await candidate(5);
    const lifecycle = new MemoryProjectPromotionLifecycleAuthority();
    const browser = new Browser();
    let selection: ProjectViewSelectionV1 = { mode: "latest", generation: 0 };
    const worker = new ProjectPromotionWorker({
      lifecycle,
      browser,
      currentSelection: async () => selection,
    });
    const selected = async (value: ProjectPromotionCandidate, next: typeof selection) => {
      selection = next;
      lifecycle.setActive(activeOf(value));
      const candidateWithSelection = await projectPromotionCandidate({
        publication: value.publication,
        lifecycle: activeOf(value),
        selection,
      });
      return worker.promoteSelection(candidateWithSelection);
    };
    const first = await selected(latest, { mode: "latest", generation: 1 });
    const second = await selected(old, {
      mode: "historical",
      generation: 2,
      target: {
        acceptedRevisionId: old.acceptedRevisionId,
        acceptedRecordId: old.acceptedRecordId,
      },
      origin: { kind: "revision" },
    });
    const third = await selected(latest, { mode: "latest", generation: 3 });
    expect([first.kind, second.kind, third.kind]).toEqual(["active", "active", "active"]);
    if (first.kind !== "active" || second.kind !== "active" || third.kind !== "active") return;
    expect([
      first.record.acceptedHead.seq,
      second.record.acceptedHead.seq,
      third.record.acceptedHead.seq,
    ]).toEqual([5, 2, 5]);
    expect([
      first.record.promotionCursor.seq,
      second.record.promotionCursor.seq,
      third.record.promotionCursor.seq,
    ]).toEqual([0, 1, 2]);
    expect(worker.currentRecord?.selection).toEqual(selection);
    selection = {
      mode: "historical",
      generation: 4,
      target: {
        acceptedRevisionId: old.acceptedRevisionId,
        acceptedRecordId: old.acceptedRecordId,
      },
      origin: { kind: "revision" },
    };
    const stale = await worker.promoteSelection(
      await projectPromotionCandidate({
        publication: latest.publication,
        lifecycle: activeOf(latest),
        selection: { mode: "latest", generation: 3 },
      }),
    );
    expect(stale.kind).toBe("held");
    expect(worker.currentRecord?.promotionCursor.seq).toBe(2);
  });

  it("records the launch's public environment on the promoted record: `{}` without a source, omitted when unknown", async () => {
    const [first, second] = await Promise.all([candidate(0), candidate(1)]);
    const plain = peers();
    const promoted = await plain.promote(first);
    if (promoted.kind !== "active") throw new Error("active fixture required");
    expect(promoted.record.publicEnvironment).toEqual({});

    const lifecycle = new MemoryProjectPromotionLifecycleAuthority();
    const asked: unknown[] = [];
    let launched: Readonly<Record<string, string>> | undefined = { PUBLIC_DOCS_URL: "https://d" };
    const worker = new ProjectPromotionWorker({
      lifecycle,
      browser: new Browser(),
      publicEnvironment: (manifest) => {
        asked.push(manifest);
        return launched;
      },
    });
    lifecycle.setActive(activeOf(first));
    const known = await worker.promote(first);
    if (known.kind !== "active") throw new Error("active fixture required");
    expect(known.record.publicEnvironment).toEqual({ PUBLIC_DOCS_URL: "https://d" });
    launched = undefined;
    lifecycle.setActive(activeOf(second));
    const unknown = await worker.promote(second);
    if (unknown.kind !== "active") throw new Error("active fixture required");
    expect(unknown.record).not.toHaveProperty("publicEnvironment");
    expect(asked).toEqual([first.lifecycle.manifest, second.lifecycle.manifest]);
  });

  it("promotes the served record again under the next cursor with the host child's applied public environment", async () => {
    const value = await candidate(0);
    const lifecycle = new MemoryProjectPromotionLifecycleAuthority();
    const browser = new Browser();
    let held: Readonly<Record<string, string>> | undefined = { PUBLIC_SITE: "one" };
    const worker = new ProjectPromotionWorker({
      lifecycle,
      browser,
      publicEnvironment: () => held,
    });
    lifecycle.setActive(activeOf(value));
    const served = await worker.promote(value);
    if (served.kind !== "active") throw new Error("active fixture required");
    // An environment apply changed the child's values: the same release is promoted again.
    held = { PUBLIC_SITE: "two" };
    const again = await worker.reactivate(served.record);
    if (again.kind !== "active") throw again.diagnostic;
    expect(again.record.publicEnvironment).toEqual({ PUBLIC_SITE: "two" });
    expect(again.record.promotionCursor).toEqual({
      epoch: served.record.promotionCursor.epoch,
      seq: served.record.promotionCursor.seq + 1,
    });
    expect(again.record.browserRelease).toEqual(served.record.browserRelease);
    expect(again.record.lifecycle).toEqual(served.record.lifecycle);
    expect(worker.currentRecord).toBe(again.record);
    // A child gone meanwhile: the record promoted again carries no values, not the old ones.
    held = undefined;
    const unknown = await worker.reactivate(again.record);
    if (unknown.kind !== "active") throw unknown.diagnostic;
    expect(unknown.record).not.toHaveProperty("publicEnvironment");
  });

  it("marks a never-opened empty starter's documents until the first promotion, then the record decides", async () => {
    const value = await candidate(0);
    const { gateway, deliver } = deliveryChain(value, { startsEmpty: true });
    const dockHost = async () =>
      /<div data-helm-dock[^>]*>/u.exec(
        await (
          await gateway.handle(
            new Request("http://127.0.0.1:3000/", { headers: { host: "127.0.0.1:3000" } }),
          )
        ).text(),
      )?.[0];
    expect(await dockHost()).toBe("<div data-helm-dock data-helm-dock-empty-page>");
    // The worker has no `emptyPage`: the promoted record carries no mark, and the start's no longer answers.
    expect((await deliver(value)).result.servedPromotion).toMatchObject({ kind: "served" });
    expect(await dockHost()).toBe("<div data-helm-dock>");
  });

  it("marks a record promoted while the project is an untouched empty starter, and drops the mark once it is not", async () => {
    const value = await candidate(0);
    const lifecycle = new MemoryProjectPromotionLifecycleAuthority();
    let empty = true;
    const worker = new ProjectPromotionWorker({
      lifecycle,
      browser: new Browser(),
      emptyPage: () => empty,
    });
    lifecycle.setActive(activeOf(value));
    const served = await worker.promote(value);
    if (served.kind !== "active") throw new Error("active fixture required");
    expect(served.record.emptyPage).toBe(true);
    // Promoted again after the project changed: the old mark is not carried over.
    empty = false;
    const again = await worker.reactivate(served.record);
    if (again.kind !== "active") throw again.diagnostic;
    expect(again.record).not.toHaveProperty("emptyPage");
  });

  it("answers held through the real chain when serving refuses a promotion, and keeps its release (G2)", async () => {
    const [kept, refused, next] = await Promise.all([candidate(5), candidate(6), candidate(7)]);
    let tamper = false;
    // A tampered delta drops a row. This delivery's lifecycle runs no `whileActivating`, so each
    // promotion posts its publication.
    const chain = deliveryChain(kept, {
      hear: (crossed) => {
        if (!tamper || crossed.kind !== "served" || crossed.update.kind !== "promoted")
          return crossed;
        const publication = crossed.update.publication as PostedPublicationV1;
        return {
          ...crossed,
          update: {
            ...crossed.update,
            publication: {
              ...publication,
              material: { ...publication.material, put: publication.material.put.slice(1) },
            },
          },
        };
      },
    });
    const { served, gateway, activity } = chain;

    const first = await chain.deliver(kept);
    expect(first.result.servedPromotion).toMatchObject({ kind: "served" });
    const keptRecord = served.activeRecord;

    tamper = true;
    activity.length = 0;
    const held = await chain.deliver(refused);
    tamper = false;
    // The reply and status say held, with serving's own reason, on one hold line.
    expect(held.result.servedPromotion).toMatchObject({
      kind: "held",
      diagnostics: [
        expect.objectContaining({
          code: "KST_PUBLICATION_HELD",
          message: expect.stringMatching(/merged/u),
        }),
      ],
    });
    expect(held.completed).toEqual([]);
    expect(held.status).toMatchObject({
      kind: "held",
      diagnostic: { code: "KST_PUBLICATION_HELD" },
    });
    expect(activity.filter((event) => event.kind === "delivery-held")).toHaveLength(1);
    expect(activity.some((event) => event.kind === "serving")).toBe(false);
    // The served release, the promotion status and the gateway name the release pages run.
    expect(served.activeRecord).toBe(keptRecord);
    expect(gateway.activeRecord?.acceptedRecordId).toBe(kept.acceptedRecordId);
    expect((await inspectProjectPromotionStatus(served)).status).toMatchObject({
      kind: "served",
      acceptedRecordId: kept.acceptedRecordId,
    });

    // The next promotion crosses whole and is served; reply and status say so.
    const after = await chain.deliver(next);
    expect(after.result.servedPromotion).toMatchObject({ kind: "served" });
    expect(after.completed).toEqual([next.acceptedRecordId]);
    expect(after.status).toBe(after.pending);
    expect(gateway.activeRecord?.acceptedRecordId).toBe(next.acceptedRecordId);
    expect((await inspectProjectPromotionStatus(served)).status).toMatchObject({
      acceptedRecordId: next.acceptedRecordId,
    });
    retainedSeam.publication = undefined;
  });

  it("stages a delivery's publication while its host activates; only the host's reply serves it", async () => {
    const [kept, staged, failed, next] = await Promise.all([
      candidate(5),
      candidate(6),
      candidate(7),
      candidate(8),
    ]);
    /** What serving held when the host had the line, and whether its activation fails. */
    let during: { readonly active?: string; readonly broadcasts: number } | undefined;
    let fail = false;
    const chain = deliveryChain(kept, {
      reconcile: async (value, whileActivating) => {
        whileActivating?.();
        during = {
          active: chain.gateway.activeRecord?.acceptedRecordId,
          broadcasts: chain.broadcasts.length,
        };
        return fail
          ? projectLifecycleFailure("runtime-unproved", "the host refused the successor", false)
          : activeResult(value);
      },
    });
    const { gateway, heard, broadcasts } = chain;
    await chain.deliver(kept);
    expect(broadcasts).toHaveLength(1);

    // Staged while the host activates: serving holds it and serves nothing of it.
    heard.length = 0;
    const served = await chain.deliver(staged);
    expect(during).toEqual({ active: kept.acceptedRecordId, broadcasts: 1 });
    expect(served.result.servedPromotion).toMatchObject({ kind: "served" });
    // The promotion names the staged publication; serving serves exactly the built one.
    const updates = heard.flatMap((event) => (event.kind === "served" ? [event.update] : []));
    expect(updates.map((update) => update.kind)).toEqual(["staged", "promoted"]);
    expect(updates[1]).toMatchObject({
      publication: {
        staged: {
          publicationRef: staged.publication.receipt.publicationRef,
          publicationDigest: staged.publication.material.publicationDigest,
        },
      },
    });
    expect(gateway.activeRecord?.acceptedRecordId).toBe(staged.acceptedRecordId);
    // Warm = cold: the staged publication equals the built one, as a whole post would give.
    expect(gateway.activeRecord?.publication.material).toEqual(staged.publication.material);
    expect(gateway.activeRecord?.publication.receipt).toEqual(staged.publication.receipt);
    expect(broadcasts).toHaveLength(2);

    // A failed activation after its stage: no broadcast, pages keep the release they run.
    fail = true;
    const held = await chain.deliver(failed);
    fail = false;
    expect(held.result.servedPromotion).not.toMatchObject({ kind: "served" });
    expect(held.completed).toEqual([]);
    expect(gateway.activeRecord?.acceptedRecordId).toBe(staged.acceptedRecordId);
    expect(broadcasts).toHaveLength(2);

    // The next delivery's stage is a delta against the unserved one, and serves.
    const after = await chain.deliver(next);
    expect(after.result.servedPromotion).toMatchObject({ kind: "served" });
    expect(gateway.activeRecord?.publication.material).toEqual(next.publication.material);
    expect(broadcasts).toHaveLength(3);
    retainedSeam.publication = undefined;
  });

  it("posts the publication whole after serving refuses its stage, and serves it", async () => {
    const [kept, refused] = await Promise.all([candidate(5), candidate(6)]);
    let tamper = false;
    const chain = deliveryChain(kept, {
      hear: (crossed) => {
        if (!tamper || crossed.kind !== "served" || crossed.update.kind !== "staged")
          return crossed;
        const { publication } = crossed.update;
        return {
          ...crossed,
          update: {
            ...crossed.update,
            publication: {
              ...publication,
              material: { ...publication.material, put: publication.material.put.slice(1) },
            },
          },
        };
      },
      reconcile: async (value, whileActivating) => {
        whileActivating?.();
        return activeResult(value);
      },
    });
    await chain.deliver(kept);
    tamper = true;
    chain.heard.length = 0;
    const result = await chain.deliver(refused);
    // Serving refused the stage and told authoring before the reply: the promotion crossed whole.
    expect(result.result.servedPromotion).toMatchObject({ kind: "served" });
    const promoted = chain.heard.find(
      (event) => event.kind === "served" && event.update.kind === "promoted",
    );
    expect(promoted).toMatchObject({
      update: { publication: { material: { removed: [], total: 3 } } },
    });
    expect(chain.gateway.activeRecord?.publication.material).toEqual(refused.publication.material);
    retainedSeam.publication = undefined;
  });

  it("holds a promotion naming a stage serving refused before authoring heard, then serves the next", async () => {
    const [kept, refused, next] = await Promise.all([candidate(5), candidate(6), candidate(7)]);
    let tamper = false;
    let late = false;
    const chain = deliveryChain(kept, {
      hear: (crossed) => {
        if (!tamper || crossed.kind !== "served" || crossed.update.kind !== "staged")
          return crossed;
        const { publication } = crossed.update;
        return {
          ...crossed,
          update: {
            ...crossed.update,
            publication: {
              ...publication,
              material: { ...publication.material, put: publication.material.put.slice(1) },
            },
          },
        };
      },
      reconcile: async (value, whileActivating) => {
        whileActivating?.();
        return activeResult(value);
      },
      // The refusal crosses back only after the host replied and the promotion crossed.
      answerStagedRefusal: () => !late,
    });
    await chain.deliver(kept);
    tamper = true;
    late = true;
    const held = await chain.deliver(refused);
    tamper = false;
    late = false;
    expect(held.result.servedPromotion).toMatchObject({
      kind: "held",
      diagnostics: [
        expect.objectContaining({
          code: "KST_PUBLICATION_HELD",
          message: expect.stringMatching(/staged publication .* is not held/u),
        }),
      ],
    });
    expect(held.completed).toEqual([]);
    expect(chain.gateway.activeRecord?.acceptedRecordId).toBe(kept.acceptedRecordId);
    expect(chain.broadcasts).toHaveLength(1);
    // The stage's refusal arrives late; the next delivery stages and serves.
    chain.answerHeld();
    const after = await chain.deliver(next);
    expect(after.result.servedPromotion).toMatchObject({ kind: "served" });
    expect(after.completed).toEqual([next.acceptedRecordId]);
    expect(chain.gateway.activeRecord?.publication.material).toEqual(next.publication.material);
    expect(chain.broadcasts).toHaveLength(2);
    retainedSeam.publication = undefined;
  });

  it("reloads a lagging document when replay crosses a viewing switch", async () => {
    const [old, latest, next] = await Promise.all([candidate(2), candidate(5), candidate(6)]);
    let selection: ProjectViewSelectionV1 = { mode: "latest", generation: 0 };
    const events = createAuthoringEvents(() => undefined);
    const served = createServedRelease({ currentSelection: () => selection, events });
    const gateway = createProjectBrowserGateway({
      events,
      browserOrigin: "http://127.0.0.1:3000",
      shell: new ProjectShellAssets({
        javascript: new TextEncoder().encode("globalThis.__projectShell=true;"),
        stylesheet: new TextEncoder().encode("[inert]{cursor:progress}"),
        uiStylesheet: new TextEncoder().encode("[data-helm]{display:block}"),
        graphJavascript: new TextEncoder().encode("export class Graph {}"),
        highlighterJavascript: new TextEncoder().encode(
          "export async function highlightCode(){return '<pre>test</pre>'}",
        ),
        sansFontLatin: new Uint8Array([1]),
        sansFontLatinExt: new Uint8Array([2]),
        programRuntimeJavascript: new TextEncoder().encode(
          "export async function mountProgramClient(){return{ok:false,diagnostics:[]}}",
        ),
      }),
    });
    const lifecycle = new MemoryProjectPromotionLifecycleAuthority(activeOf(latest));
    const worker = new ProjectPromotionWorker({
      lifecycle,
      browser: served,
      currentSelection: async () => selection,
      epoch: "epoch-a",
    });
    expect((await worker.promote(latest)).kind).toBe("active");
    const { browserClientId } = await browserBootstrap(gateway);
    const clientHeaders = {
      host: "127.0.0.1:3000",
      [PROJECT_BROWSER_CLIENT_HEADER]: browserClientId,
    };
    const firstSnapshot = await gateway.handle(
      new Request("http://127.0.0.1:3000/__karst/project/snapshot", {
        headers: clientHeaders,
      }),
    );
    const initial = (await firstSnapshot.json()) as {
      cursor: { epoch: string; seq: number };
      release: { projectId: string; versionId: string };
    };
    const installedHeaders = new Headers(firstSnapshot.headers);
    installedHeaders.set("host", "127.0.0.1:3000");
    installedHeaders.set("origin", "http://127.0.0.1:3000");
    installedHeaders.set(PROJECT_BROWSER_CLIENT_HEADER, browserClientId);
    installedHeaders.set("content-type", "application/json");
    expect(
      (
        await gateway.handle(
          new Request("http://127.0.0.1:3000/__karst/project/client-state", {
            method: "POST",
            headers: installedHeaders,
            body: JSON.stringify({
              revision: 1,
              kind: "installed",
              cursor: initial.cursor,
              projectId: initial.release.projectId,
              versionId: initial.release.versionId,
            }),
          }),
        )
      ).status,
    ).toBe(200);

    const promoteSelected = async (value: ProjectPromotionCandidate) => {
      lifecycle.setActive(activeOf(value));
      return worker.promoteSelection(
        await projectPromotionCandidate({
          publication: value.publication,
          lifecycle: activeOf(value),
          selection,
        }),
      );
    };
    selection = {
      mode: "historical",
      generation: 1,
      target: {
        acceptedRevisionId: old.acceptedRevisionId,
        acceptedRecordId: old.acceptedRecordId,
      },
      origin: { kind: "revision" },
    };
    expect((await promoteSelected(old)).kind).toBe("active");
    selection = { mode: "latest", generation: 2 };
    expect((await promoteSelected(latest)).kind).toBe("active");
    lifecycle.setActive(activeOf(next));
    expect((await worker.promote(next)).kind).toBe("active");

    const snapshot = await gateway.handle(
      new Request("http://127.0.0.1:3000/__karst/project/snapshot", {
        headers: clientHeaders,
      }),
    );
    expect(await snapshot.json()).toMatchObject({ cursor: { seq: 3 }, reload: "document" });
    const feed = await gateway.handle(
      new Request("http://127.0.0.1:3000/__karst/project/events", {
        headers: {
          ...clientHeaders,
          accept: "text/event-stream",
          "last-event-id": "pbe1.epoch-a.0",
        },
      }),
    );
    const reader = feed.body!.getReader();
    const first = await reader.read();
    await reader.cancel();
    const encoded = new TextDecoder().decode(first.value);
    const data = encoded.split("\n").find((line) => line.startsWith("data: "));
    expect(data === undefined ? undefined : JSON.parse(data.slice(6))).toMatchObject({
      cursor: { seq: 3 },
      reload: "document",
    });
  });

  it("supersedes an unfinished viewing switch without losing the prior active release", async () => {
    const old = await candidate(2);
    const latest = await candidate(5);
    const lifecycle = new MemoryProjectPromotionLifecycleAuthority();
    const browser = new Browser();
    let selection: ProjectViewSelectionV1 = { mode: "latest", generation: 1 };
    const worker = new ProjectPromotionWorker({
      lifecycle,
      browser,
      currentSelection: async () => selection,
    });
    const selected = async (value: ProjectPromotionCandidate) => {
      lifecycle.setActive(activeOf(value));
      return worker.promoteSelection(
        await projectPromotionCandidate({
          publication: value.publication,
          lifecycle: activeOf(value),
          selection,
        }),
      );
    };
    expect((await selected(latest)).kind).toBe("active");
    selection = {
      mode: "historical",
      generation: 2,
      target: {
        acceptedRevisionId: old.acceptedRevisionId,
        acceptedRecordId: old.acceptedRecordId,
      },
      origin: { kind: "revision" },
    };
    browser.mode = "refuse";
    expect((await selected(old)).kind).toBe("held");
    expect(worker.currentRecord?.acceptedHead.seq).toBe(5);
    selection = { mode: "latest", generation: 3 };
    browser.mode = "exact";
    const resumed = await selected(latest);
    expect(resumed.kind).toBe("active");
    if (resumed.kind !== "active") return;
    expect(resumed.record.promotionCursor.seq).toBe(2);
    expect(worker.currentRecord?.selection).toEqual(selection);
  });

  it("admits an accepted successor whose normalized project identity moved", async () => {
    const first = await candidate(0);
    const second = await candidate(1, projectId("project-b"));
    expect(second.acceptedHead.projectId).not.toBe(first.acceptedHead.projectId);
    const live = peers();
    expect(await live.promote(first)).toMatchObject({ kind: "active" });
    expect(await live.promote(second)).toMatchObject({
      kind: "active",
      record: { acceptedHead: { seq: 1, projectId: second.acceptedHead.projectId } },
    });
  });

  it("refuses promotion from another Session lineage without changing served truth", async () => {
    const first = await candidate(0);
    const foreign = await candidate(1, undefined, "foreign-lineage", {
      sessionId: "another-session",
      walEpoch: "another-wal-epoch",
    });
    const live = peers();
    const prior = await live.promote(first);
    if (prior.kind !== "active") throw new Error("active fixture required");
    const reopenCount = live.browser.requests.length;

    await expect(live.promote(foreign)).resolves.toMatchObject({
      kind: "held",
      diagnostic: {
        code: "KST_PROMOTION_HELD",
        repair: { params: { reason: "accepted-head-conflict" } },
      },
    });
    expect(live.worker.currentRecord).toBe(prior.record);
    expect(live.browser.requests).toHaveLength(reopenCount);
  });

  it("serves the restart publication on a reconciled lifecycle under a fresh cursor epoch", async () => {
    const value = await candidate(0);
    const restartedValue = await reactivatedCandidate(value, value.lifecycle.generation + 10);
    const live = peers();
    const prior = await live.promote(value);
    if (prior.kind !== "active") throw new Error("active fixture required");

    const browser = new Browser();
    const lifecycle = new RestartLifecycleAuthority(undefined, activeOf(restartedValue));
    const restarted = new ProjectPromotionWorker({ lifecycle, browser });
    const hooks: string[] = [];
    const results = await restarted.recover(restartOf(value), {
      beforeBroadcast: (record) => {
        expect(record.lifecycle).toEqual(restartedValue.lifecycle);
        hooks.push("guard");
      },
      onBroadcast: (record) => {
        expect(restarted.currentRecord).toBe(record);
        hooks.push("served");
      },
    });
    expect(hooks).toEqual(["guard", "served"]);
    expect(results).toEqual([
      expect.objectContaining({
        kind: "active",
        record: expect.objectContaining({
          acceptedHead: value.acceptedHead,
          publication: value.publication,
          lifecycle: restartedValue.lifecycle,
          promotionCursor: { epoch: expect.any(String), seq: 0 },
        }),
      }),
    ]);
    // Each worker draws its own epoch, so a browser cursor from the earlier start resynchronizes.
    expect(results[0]!.record?.promotionCursor.epoch).not.toBe(prior.record.promotionCursor.epoch);
    expect(lifecycle.reconciled).toEqual([restartOf(value)]);
    expect(browser.requests).toHaveLength(1);
  });

  it("recovers nothing after a delivery in the same process already served", async () => {
    // A first `karst start` delivers revision 0 during the opening, then runs startup recovery:
    // reopening the restart record again broadcast the release twice and logged `serving` twice.
    const value = await candidate(0);
    const live = peers();
    const delivered = await live.promote(value);
    if (delivered.kind !== "active") throw new Error("active fixture required");
    const reconcile = vi.spyOn(live.lifecycle, "reconcileAccepted");

    await expect(live.worker.recover(restartOf(value))).resolves.toEqual([]);
    expect(reconcile).not.toHaveBeenCalled();
    expect(live.browser.requests).toHaveLength(1);
    expect(live.worker.currentRecord).toBe(delivered.record);
  });

  it("reopens the restart publication when a rollback reset the served release after the delivery", async () => {
    // An async rollback resets the served release before startup recovery, and recovery must serve again
    // rather than report success.
    const value = await candidate(0);
    const live = peers({ epoch: "epoch-a" });
    const delivered = await live.promote(value);
    if (delivered.kind !== "active") throw new Error("active fixture required");
    live.browser.activeRecord = null;

    await expect(live.worker.recover(restartOf(value))).resolves.toMatchObject([
      {
        kind: "active",
        record: {
          acceptedRecordId: value.acceptedRecordId,
          promotionCursor: { epoch: "epoch-a", seq: 1 },
        },
      },
    ]);
    expect(live.browser.requests).toHaveLength(2);
    expect(live.worker.currentRecord?.promotionCursor).toEqual({ epoch: "epoch-a", seq: 1 });
  });

  it("projects a returned lifecycle failure's code, reason and detail into restart evidence", async () => {
    const value = await candidate(0);
    const failure = projectLifecycleFailure(
      "candidate-failed",
      "server module unavailable: src/ops.server.js",
    );
    const restarted = new ProjectPromotionWorker({
      lifecycle: createProjectPromotionLifecycleAuthority({
        async inspect() {
          return failure;
        },
        async reconcileAccepted() {
          return failure;
        },
      }),
      browser: new Browser(),
    });

    const [held] = await restarted.recover(restartOf(value));

    expect(held).toMatchObject({
      kind: "held",
      diagnostic: {
        code: "KST_PROMOTION_STATE_FAILED",
        repair: {
          params: {
            reason: "lifecycle-authority-failed",
            evidence:
              "accepted publication lifecycle reconciliation failed: KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN: durable local " +
              "lifecycle isolation invariant failed (candidate-failed): server module unavailable: " +
              "src/ops.server.js",
          },
        },
      },
    });
  });

  it("projects coded non-Error values instead of [object Object]", () => {
    const failure = projectLifecycleFailure("runtime-unproved", "worker exited 1");
    expect(errorDetail(failure)).toBe(
      "KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN: durable local lifecycle isolation invariant failed (runtime-unproved): worker exited 1",
    );
    expect(
      errorDetail({ code: "KST_SERVER_MODULE_UNAVAILABLE", message: "server module unavailable" }),
    ).toBe("KST_SERVER_MODULE_UNAVAILABLE: server module unavailable");
    expect(errorDetail({ message: "uncoded" })).toBe("uncoded");
    expect(errorDetail(new Error("plain"))).toBe("plain");
    expect(errorDetail({ ok: false, reason: 7 })).toBe('{"ok":false,"reason":7}');
    expect(errorDetail({ data: "x".repeat(600) })).toHaveLength(500);
    expect(
      errorDetail({
        kind: "held",
        diagnostics: [
          { code: "KST_PROMOTION_STATE_FAILED", message: "recovery was cold-required" },
          { kind: "cancelled" },
        ],
      }),
    ).toBe("held (KST_PROMOTION_STATE_FAILED: recovery was cold-required; cancelled)");
    expect(errorDetail({})).toBe("{}");
  });

  it("names every failure an aggregate carries, nested ones included", () => {
    const rollback = new AggregateError(
      [
        new Error("worker exited"),
        { code: "KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN", message: "lifecycle unproved" },
      ],
      "rollback failed",
    );
    expect(
      errorDetail(new AggregateError([new Error("open refused"), rollback], "both failed")),
    ).toBe(
      "both failed: open refused; rollback failed: worker exited; KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN: lifecycle unproved",
    );
  });

  it("holds a restart whose reopen is refused and serves nothing", async () => {
    const value = await candidate(0);
    const restartedValue = await reactivatedCandidate(value, value.lifecycle.generation + 10);
    const browser = new Browser();
    browser.mode = "refuse";
    const restarted = new ProjectPromotionWorker({
      lifecycle: new RestartLifecycleAuthority(undefined, activeOf(restartedValue)),
      browser,
    });

    await expect(restarted.recover(restartOf(value))).resolves.toEqual([
      expect.objectContaining({
        kind: "held",
        record: expect.objectContaining({ lifecycle: restartedValue.lifecycle }),
        diagnostic: expect.objectContaining({ code: "KST_PROMOTION_HELD" }),
      }),
    ]);
    expect(restarted.currentRecord).toBeNull();
  });

  it("quiesces behind an admitted reopen before shutdown may stop lifecycle authority", async () => {
    const value = await candidate(0);
    const lifecycle = new MemoryProjectPromotionLifecycleAuthority(activeOf(value));
    let releaseReopen!: () => void;
    let observeReopen!: () => void;
    const reopenStarted = new Promise<void>((resolveStarted) => {
      observeReopen = resolveStarted;
    });
    const reopenReleased = new Promise<void>((resolveReleased) => {
      releaseReopen = resolveReleased;
    });
    const browser: ProjectBrowserReopenPort = Object.freeze({
      async reopen(request: ProjectBrowserReopenRequest) {
        observeReopen();
        await reopenReleased;
        return Object.freeze({ kind: "reopened" as const, request });
      },
    });
    const worker = new ProjectPromotionWorker({ lifecycle, browser });
    const promotion = worker.promote(value);
    await reopenStarted;
    let drained = false;
    const quiesced = worker.quiesce().then(() => {
      drained = true;
    });
    await Promise.resolve();
    expect(drained).toBe(false);

    releaseReopen();
    await expect(promotion).resolves.toMatchObject({ kind: "active" });
    await quiesced;
    expect(drained).toBe(true);
    await expect(worker.promote(value)).resolves.toMatchObject({
      kind: "held",
      diagnostic: {
        code: "KST_PROMOTION_HELD",
        repair: { params: { reason: "worker-quiescing" } },
      },
    });
    await expect(worker.recover(restartOf(value))).resolves.toEqual([
      expect.objectContaining({
        kind: "held",
        diagnostic: expect.objectContaining({
          code: "KST_PROMOTION_HELD",
          repair: expect.objectContaining({
            params: expect.objectContaining({ reason: "worker-quiescing" }),
          }),
        }),
      }),
    ]);
  });

  it("keeps the prior served release when successor reopen fails", async () => {
    const first = await candidate(0);
    const successor = await candidate(1);
    const live = peers();
    const active = await live.promote(first);
    if (active.kind !== "active") throw new Error("active fixture required");
    live.browser.mode = "refuse";
    const failed = await live.promote(successor);
    expect(failed).toMatchObject({
      kind: "held",
      record: expect.objectContaining({ acceptedHead: successor.acceptedHead }),
      diagnostic: {
        code: "KST_PROMOTION_HELD",
        repair: { params: { reason: "browser-reopen-refused" } },
      },
    });
    expect(live.worker.currentRecord).toBe(active.record);
  });

  it("refuses mismatched reopen acknowledgement and never marks it active", async () => {
    const value = await candidate(0);
    const live = peers();
    live.browser.mode = "mismatch";
    await expect(live.promote(value)).resolves.toMatchObject({
      kind: "held",
      diagnostic: {
        code: "KST_PROMOTION_HELD",
        repair: { params: { reason: "browser-reopen-mismatch" } },
      },
    });
    expect(live.worker.currentRecord).toBeNull();
  });

  it("does not repeat lifecycle observation or record reads around browser reopen", async () => {
    const value = await candidate(0);
    const reads: string[] = [];
    const lifecycle = new (class extends MemoryProjectPromotionLifecycleAuthority {
      override async readActive() {
        reads.push("observed");
        return super.readActive();
      }
    })(activeOf(value));
    const browser = new Browser();
    browser.afterReopen = () => reads.push("reopened");
    const worker = new ProjectPromotionWorker({ lifecycle, browser });
    await expect(worker.promote(value)).resolves.toMatchObject({ kind: "active" });
    expect(reads).toEqual(["reopened"]);
  });

  it("reactivates the served release into a new lifecycle generation under a greater cursor", async () => {
    const value = await candidate(0);
    const live = peers();
    const served = await live.promote(value);
    if (served.kind !== "active") throw new Error("active fixture required");
    const retried = await reactivatedCandidate(value, value.lifecycle.generation + 1);
    const hooks: string[] = [];
    const result = await live.worker.reactivate(retried, {
      beforeBroadcast: (record) => {
        expect(record.lifecycle).toEqual(retried.lifecycle);
        hooks.push("guard");
      },
      onBroadcast: (record) => {
        expect(live.worker.currentRecord).toBe(record);
        hooks.push("served");
      },
    });
    if (result.kind !== "active") throw result.diagnostic;
    expect(result.record.promotionCursor.seq).toBeGreaterThan(served.record.promotionCursor.seq);
    expect(result.record.browserRelease).toEqual(served.record.browserRelease);
    expect(result.record.lifecycle).toEqual(retried.lifecycle);
    expect(live.browser.requests).toHaveLength(2);
    expect(hooks).toEqual(["guard", "served"]);
  });

  it("holds a promotion whose per-call broadcast guard throws without changing served truth", async () => {
    const value = await candidate(0);
    const worker = new ProjectPromotionWorker({
      browser: new Browser(),
      lifecycle: new MemoryProjectPromotionLifecycleAuthority(),
    });
    expect((await worker.promote(value)).kind).toBe("active");
    const served = worker.currentRecord;
    expect(
      (
        await worker.promote(value, {
          beforeBroadcast: () => {
            throw new Error("host lost");
          },
        })
      ).kind,
    ).toBe("held");
    expect(worker.currentRecord).toBe(served);
  });

  it("accepts every closed promotion reason and refuses unknown repair reasons", () => {
    for (const reason of PROJECT_PROMOTION_HOLD_REASONS) {
      expect(isProjectDiagnosticError(projectPromotionHeld(reason, "bounded evidence"))).toBe(true);
    }
    for (const reason of PROJECT_PROMOTION_AUTHORITY_FAILURE_REASONS) {
      expect(
        isProjectDiagnosticError(projectPromotionAuthorityFailed(reason, "bounded evidence")),
      ).toBe(true);
    }

    const unknownHold: unknown = Reflect.construct(ProjectDiagnosticError, [
      "KST_PROMOTION_HELD",
      "system",
      "unknown hold",
      {
        id: "retain-prior-project-application",
        params: { reason: "unknown", evidence: "bounded" },
      },
    ]);
    const unknownFailure: unknown = Reflect.construct(ProjectDiagnosticError, [
      "KST_PROMOTION_STATE_FAILED",
      "system",
      "unknown failure",
      {
        id: "report-system-fault",
        params: {
          component: "project-promotion",
          reason: "unknown",
          evidence: "bounded",
        },
      },
    ]);
    // Their repairs offer no such reason, so neither is rebuilt from Worker data.
    for (const unknown of [unknownHold, unknownFailure])
      expect(isProjectDiagnosticError(decodeBoundaryError(encodeBoundaryError(unknown)))).toBe(
        false,
      );
  });
});
