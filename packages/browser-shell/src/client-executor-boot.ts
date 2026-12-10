import type { InvocationTransportPort } from "@karst/client-runtime/invocation-transport";
import type { createHttpQueryRefreshTransport } from "@karst/client-runtime/query-transport";
import type {
  BootClientRevision,
  ClientColdActivationHandle,
  ClientRevisionBootPorts,
  PatchManifest,
  PrepareClientRevision,
  PrepareClientPatchInstallation,
  RevisionManifest,
} from "@karst/atlas";
import {
  createDocumentLibraryTrackerV1,
  evaluatedLibraryOf,
  libraryReloadRequired,
  type DocumentLibraryTrackerV1,
  copyClientDiagnosticParams,
  tryAdmitPatchManifest,
} from "@karst/atlas";
import { workEnd, workStart } from "@karst/crypto/work";
import {
  AuthoredImportTargetRefusal,
  ModuleBudgetRefusal,
  ModuleDeliveryRefusal,
  type ModuleBrokerCore,
} from "./module-broker";

/**
 * Ports the glue hands to `bootClientRevision`. Narrows the shared contract's
 * `mount` to `HTMLElement` and `invocation` to `InvocationTransportPort`. This
 * file must not import `@karst/client-compiler`.
 */
export interface ClientRevisionGluePorts extends Omit<ClientRevisionBootPorts, "moduleBroker"> {
  readonly mount: HTMLElement;
  /** Browser-safe core created before the first served import. */
  readonly moduleBroker: ModuleBrokerCore;
  /**
   * Required. The existing host-attached ingress; forwarded by identity on cold
   * and patch. This glue does not construct a second HTTP adapter.
   */
  readonly invocation: InvocationTransportPort;
  readonly query?: ReturnType<typeof createHttpQueryRefreshTransport>;
  /**
   * Required. Runs after admission, immediately before `bootClientRevision`.
   * The exclusive-owner guarantee rests on this hook: the shell stops NF here
   * so dispose cannot clear solid's mount. An omitted hook is a caller defect.
   */
  readonly onBeforeBoot: () => void | Promise<void>;
  /**
   * The imported served library namespace, before `onBeforeBoot` and before any application code
   * runs. The project shell installs its program host and the `karst/programs`
   * provider there. It may return an undo, which runs when this boot does
   * not become the page's runtime (it throws, or its prepared cold activation rolls back), so the
   * page goes back to the library it ran before.
   */
  readonly onLibrary?: (namespace: Readonly<Record<string, unknown>>) => void | (() => void);
}

/** Client revision refused at its browser admission boundary or this glue. See diagnostics.md KST_CLIENT_REVISION_ADMISSION_REFUSED. */
export class ClientRevisionGlueError extends Error {
  readonly code = "KST_CLIENT_REVISION_ADMISSION_REFUSED" as const;
  readonly fault = "system" as const;
  readonly repair = Object.freeze({ id: "report-system-fault" as const });
  constructor(
    message: string,
    readonly params: Record<string, string>,
  ) {
    super(`KST_CLIENT_REVISION_ADMISSION_REFUSED: ${message}`);
    this.name = "ClientRevisionGlueError";
  }
}

function refuse(
  ports: ClientRevisionGluePorts,
  message: string,
  params: Record<string, string>,
): never {
  const error = new ClientRevisionGlueError(message, params);
  // The class has owned `system`/`report-system-fault` all along; dropping them here made the
  // shell invent the same pair from a fallback, which reads as the runtime's verdict but is a
  // guess. Report what the error actually says.
  ports.report({
    code: error.code,
    fault: error.fault,
    message: error.message,
    params: error.params,
    repairId: error.repair.id,
  });
  throw error;
}

function bootPorts(ports: ClientRevisionGluePorts): ClientRevisionBootPorts {
  return {
    moduleBroker: ports.moduleBroker.broker,
    libraryTracker: trackerOf(ports),
    mount: ports.mount,
    report: ports.report,
    ...(ports.failuresHealed === undefined ? {} : { failuresHealed: ports.failuresHealed }),
    ...(ports.stopped === undefined ? {} : { stopped: ports.stopped }),
    // Exact object, both doors. Wrapping or copying here would be a second ingress.
    invocation: ports.invocation,
    ...(ports.initialSlotHashes === undefined
      ? {}
      : { initialSlotHashes: ports.initialSlotHashes }),
    ...(ports.initialClassScopes === undefined
      ? {}
      : { initialClassScopes: ports.initialClassScopes }),
    ...(ports.query === undefined ? {} : { query: ports.query }),
    ...(ports.patchPolicy === undefined ? {} : { patchPolicy: ports.patchPolicy }),
    ...(ports.exactReload === undefined ? {} : { exactReload: ports.exactReload }),
    // The reload identity capsule, forwarded whole or not at all. The member is spread rather than assigned
    // `undefined` because `ClientRevisionBootPorts.reloadState` is optional and an own `undefined`
    // is not the same claim as an absent field to code that tests presence. A host with no
    // reload-state service omits the field, so this boot imports no identity capsule.
    ...(ports.reloadState === undefined ? {} : { reloadState: ports.reloadState }),
    // Native hydration input for the document's first root, forwarded whole.
    ...(ports.hydration === undefined ? {} : { hydration: ports.hydration }),
    ...(ports.interpreted === undefined ? {} : { interpreted: ports.interpreted }),
    ...(ports.release === undefined ? {} : { release: ports.release }),
    ...(ports.serverSide === undefined ? {} : { serverSide: ports.serverSide }),
  } satisfies ClientRevisionBootPorts;
}

function reportBrokerRefusal(ports: ClientRevisionGluePorts, error: unknown): boolean {
  if (error instanceof ModuleDeliveryRefusal) {
    ports.report({
      code: error.code,
      fault: error.fault,
      message: error.message,
      params: error.params,
      repairId: error.repairId,
    });
    return true;
  }
  if (!(error instanceof ModuleBudgetRefusal) && !(error instanceof AuthoredImportTargetRefusal)) {
    return false;
  }
  const params = copyClientDiagnosticParams(error.repair.params);
  if (params === undefined) return false;
  if (error instanceof ModuleBudgetRefusal) {
    ports.report({
      code: "KST_CLIENT_MODULE_BUDGET_EXCEEDED",
      fault: "system",
      message: error.message,
      params,
      repairId: "reload-or-raise-client-module-budget",
    });
  } else {
    ports.report({
      code: "KST_DYNAMIC_IMPORT_NOT_ADMITTED",
      fault: "user",
      message: error.message,
      params,
      repairId: "choose-admitted-import-target",
    });
  }
  return true;
}

type PatchableBoot = BootClientRevision & {
  readonly prepareCold?: PrepareClientRevision;
  readonly preparePatch?: PrepareClientPatchInstallation;
};

const documentLibraries = new WeakMap<object, DocumentLibraryTrackerV1>();

/** The record outlives mounts, failed preparation and replacements of the base runtime module. */
export function documentLibraryTrackerFor(document: object): DocumentLibraryTrackerV1 {
  let tracker = documentLibraries.get(document);
  if (tracker === undefined) {
    tracker = createDocumentLibraryTrackerV1();
    documentLibraries.set(document, tracker);
  }
  return tracker;
}

function trackerOf(ports: ClientRevisionGluePorts): DocumentLibraryTrackerV1 {
  return (
    ports.libraryTracker ?? documentLibraryTrackerFor(ports.mount.ownerDocument ?? ports.mount)
  );
}

/** Configure the imported runtime before its library link or authored roots execute. */
export function configureServedClientLibraries(
  namespace: Readonly<Record<string, unknown>>,
  moduleBroker: ClientRevisionBootPorts["moduleBroker"],
  libraryTracker: DocumentLibraryTrackerV1,
  base: string,
): void {
  const configure = namespace.configureClientLibraries;
  if (typeof configure === "function") configure({ moduleBroker, libraryTracker, base });
}

const activeBoots = new WeakMap<HTMLElement, PatchableBoot>();

/**
 * There is no executor allow-list here any more, because there is
 * no executor. The gate used to read `manifest.executor` and branch three ways:
 * `"solid"` booted, anything unrecognised was a coded refusal, and
 * `"interpreter"` **returned silently**. That silent return is a forbidden
 * fallback — a pre-cutover frame reaching this build would have been accepted as
 * a successful no-op, and the page would sit with no revision applied and no
 * diagnostic saying why. Carrying the field at all is now the refusal.
 *
 * `Object.hasOwn`, not `manifest.executor !== undefined`: the manifest arrives
 * over the wire, and a value inherited from a hostile prototype must not be
 * mistaken for the field being absent (nor an own `undefined` for it being
 * present).
 */
function carriesRetiredExecutor(manifest: RevisionManifest): boolean {
  return Object.hasOwn(manifest, "executor");
}

/**
 * Preload a full cold image without selecting a client store or running authored
 * code. The manifest is a decoded project revision, admitted here by
 * `admitPatchManifest`: it keeps its correspondence fields so a detached cold
 * successor can import the identity capsule without probing the live slot owners.
 */
export async function prepareClientRevision(
  manifest: RevisionManifest,
  ports: ClientRevisionGluePorts,
): Promise<ClientColdActivationHandle> {
  if (carriesRetiredExecutor(manifest)) {
    refuse(ports, "prepared client revision carries the retired executor field", {
      reason: "retired-executor-field",
    });
  }
  if (typeof ports.onBeforeBoot !== "function") {
    throw new TypeError("prepareClientRevision requires onBeforeBoot");
  }
  if (typeof ports.invocation?.accept !== "function") {
    throw new TypeError("prepareClientRevision requires invocation");
  }
  // The cold preparation's glue admission, timed per call.
  const admissionStart = workStart();
  // One admission. It requires the three plans and a non-empty library, and validates the
  // single-flight publication.
  const admitted = tryAdmitPatchManifest(manifest);
  if (admitted === undefined) {
    refuse(ports, "prepared client patch manifest is invalid", {
      reason: "invalid-patch-manifest",
      detail: "patch admission failed",
    });
  }
  const library = admitted.library[0]!;
  workEnd("browser.prepare-client-revision-admission", admissionStart);
  const tracker = trackerOf(ports);
  const nextLibrary = evaluatedLibraryOf(admitted);
  if (libraryReloadRequired(tracker.current(), nextLibrary)) {
    // The document controller recognizes the executor's reload disposition, including when an
    // earlier cold preparation evaluated modules but never installed an active runtime.
    const diagnostic = {
      code: "KST_CLIENT_REVISION_DELIVERY_REFUSED",
      fault: "system" as const,
      message:
        "KST_CLIENT_REVISION_DELIVERY_REFUSED: client revision requires a fresh document before importing its base runtime",
      params: { kind: "reload-required", fault: "client", imageId: admitted.imageId },
      repairId: "report-system-fault",
    };
    ports.report(diagnostic);
    throw Object.assign(new Error(diagnostic.message), diagnostic);
  }
  tracker.claim(nextLibrary);
  let namespace: unknown;
  try {
    namespace = await ports.moduleBroker.broker.importServed(
      {
        url: library.url,
        hash: library.hash,
        kind: "library",
      },
      { imageId: admitted.imageId },
    );
  } catch (error) {
    if (reportBrokerRefusal(ports, error)) throw error;
    refuse(ports, "client revision library import failed", {
      reason: "import-failed",
      url: library.url,
      detail: error instanceof Error ? error.message : "import rejected",
    });
  }
  const record =
    namespace !== null && typeof namespace === "object"
      ? (namespace as Record<string, unknown>)
      : undefined;
  const boot =
    record !== undefined && Object.hasOwn(record, "bootClientRevision")
      ? record.bootClientRevision
      : undefined;
  if (typeof boot !== "function" || typeof (boot as PatchableBoot).prepareCold !== "function") {
    refuse(ports, "library module has no prepareCold export", {
      reason: "missing-export",
      url: library.url,
    });
  }
  configureServedClientLibraries(record!, ports.moduleBroker.broker, tracker, library.hash);
  const undoLibrary = ports.onLibrary?.(record!) ?? undefined;
  let prepared: Awaited<ReturnType<NonNullable<PatchableBoot["prepareCold"]>>>;
  try {
    await ports.onBeforeBoot();
    prepared = await (boot as PatchableBoot).prepareCold!(admitted, bootPorts(ports));
  } catch (error) {
    undoLibrary?.();
    throw error;
  }
  const patchableBoot = boot as PatchableBoot;
  return Object.freeze({
    imageId: prepared.imageId,
    reveal: prepared.reveal,
    rollback(...args: Parameters<typeof prepared.rollback>) {
      try {
        return prepared.rollback(...args);
      } finally {
        undoLibrary?.();
      }
    },
    finalize() {
      const result = prepared.finalize();
      activeBoots.set(ports.mount, patchableBoot);
      return result;
    },
    commit() {
      prepared.reveal();
      const result = prepared.finalize();
      activeBoots.set(ports.mount, patchableBoot);
      return result;
    },
    settleHydration: () => prepared.settleHydration?.() ?? Promise.resolve(undefined),
    settleRootHydration: () => prepared.settleRootHydration?.() ?? Promise.resolve(undefined),
  });
}

/** Production reload. An ES module cannot be unevaluated; a new library hash needs a reload. */
export function documentReload(document: Document): () => void {
  return () => {
    document.defaultView?.location.reload();
  };
}

/**
 * Prepare through the already evaluated runtime; no successor body runs here. `manifest` is the
 * value the project revision decode admitted; this same-process glue does not admit it again.
 */
export async function prepareClientPatchRevision(
  manifest: PatchManifest,
  ports: ClientRevisionGluePorts,
): ReturnType<PrepareClientPatchInstallation> {
  const boot = activeBoots.get(ports.mount);
  if (typeof boot?.preparePatch !== "function") {
    refuse(ports, "active runtime has no prepared patch export", {
      reason: "missing-patch-runtime",
    });
  }
  return boot.preparePatch(manifest, bootPorts(ports));
}
