/**
 * Program client mount. The one
 * production composition of a program client instance:
 *
 * 1. Bind the host-issued successor message (`nf-successor/6`) to the
 *    exactly installed client image (`bindProgramClientSuccessor`).
 * 2. Bind the adapter to that image's served library namespace; refuse under
 *    an active Solid hydration context (KST_PROGRAM_CLIENT_RENDER_REFUSED).
 * 3. Install the NF record and its units in this page (`installInterpreterInstance`, kind
 *    `program`): no link or relink, the issuer's record id is never recomputed. A qualified
 *    execution is a process-local brand, so it is always minted here. The installed units are
 *    retained: the next message carries only the units the running record lacks.
 * 4. Instantiate through `instantiateSharedInterpreter`, with each
 *    cross-host row bound to the binding's cell for its exact slot, and render
 *    the requested entry, or the program's default entry when none is named,
 *    into `container`, under `owner` when given so the program consumes the
 *    providers around its actual mount position.
 * 5. At the binding's supersession signal, which fires before any successor
 *    slot body is visible, follow or stop.
 *    A running mount follows a patch reveal's successor when `qualifiedFor`
 *    says its program is qualified for the successor image: the binding
 *    advances (`rebind`) and nothing is disposed, so an installed component
 *    the program renders, a native root of its own, takes the application
 *    patch's in-place swap and signal continuity. Every other signal (a cold
 *    replacement, a live apply, no `qualifiedFor`, an unqualified verdict,
 *    one during startup) disposes the mount synchronously, so a program
 *    computation never re-runs against successor slots or throws into an app
 *    patch. The binding still resolves while its listeners run, so authored
 *    cleanups that read imports complete.
 * 6. After a followed reveal, at a microtask: if the successor installed
 *    whole, re-evaluate the program declarations that read a module-scope row
 *    the reveal re-ran (`ClientInterpreterInstance.refresh`), so no program
 *    computation stays subscribed to a superseded application value, then
 *    call `onRebound`. A successor that failed, or a refresh that failed,
 *    stops the mount (KST_PROGRAM_CLIENT_IMAGE_NOT_CURRENT `rebind-failed`); the application side cannot
 *    be reverted. A later reveal before the microtask owns the settlement.
 *
 * Host toaster. Beside a running program the mount
 * renders the installed ecosystem's catalog `<Toaster />` in a root of its
 * own, so a program shows `showToast` toasts without mounting one. Every
 * Toaster shows the one shared toast store; the catalog `Toaster` renders its
 * region only while it is the first one mounted in the document, so mounts
 * and application Toasters together show each toast once. Disposal removes it.
 *
 * Disposal is exception-safe: the instance records throws from entries while
 * its root disposes, the container is emptied in a `finally`, and every
 * report is issued from a `finally`. Disposing `owner` disposes the render
 * root, whose cleanup retires the instance and releases the signal.
 *
 * Startup failures (binding, qualification, hydration, a missing entry,
 * module initialization, the first render) resolve `{ok: false}` with nothing
 * left mounted. After startup, `onFailure` hears each stop once, at a
 * microtask: an abort or uncaught error (KST_PROGRAM_CLIENT_INSTANCE_STOPPED, or the cause's own system
 * diagnostic; the instance already stopped), supersession (KST_PROGRAM_CLIENT_IMAGE_NOT_CURRENT
 * `image-superseded`, `rebind-unqualified` or `rebind-failed`), and a throw
 * recorded during disposal (`cleanup-failed`).
 * No head selection, retry or transport runs here.
 *
 * In-place update. `update(message)` takes a
 * successor message of another revision of the same program issued for this mount's
 * activation and image against `recordId`, the record the mount runs. It binds and installs it as
 * a mount does, then updates the running instance in place (`ClientInterpreterInstance.update`).
 * State carries only by the issuer's record-keyed evidence for exactly that transition
 * (`deriveInterpreterStateCorrespondenceFromRecordsV1`); without it every state primitive
 * resets with a coded KST_CLIENT_STATE_RESET. A preview applies against the running (saved) record, never
 * against a previous candidate, so `recordId` stays the saved record while a candidate runs.
 * Updates run one at a time, in call order. `programRevisionId` is the
 * revision the instance actually runs; `lastUpdate` holds the last update's
 * changed declarations and reset state, or its failure.
 */
import { blockPartialPreviewInteraction } from "./partial-preview-interaction";
import { workTimedAsync } from "@karst/crypto/work";
import {
  NfUnitError,
  programClientDefaultEntryIdOf,
  type DecodedNfUnitV1,
  type NfCorrespondenceV1,
  type NfDiagnostic,
  type NfUnitDiagnostic,
  type NfRecordView,
} from "@karst/nf-core";
import {
  deriveInterpreterStateCorrespondenceFromRecordsV1,
  type InterpreterSourceOriginsV1,
  type InterpreterStateCorrespondenceV1,
  type NfRecordId,
  type NfUnitId,
  type ObservationBasisV1,
} from "@karst/atlas";

import {
  createClientInterpreterInstance,
  installInterpreterInstance,
  receivedInterpretedUnitsOf,
  clientInterpreterRenderDiagnostic,
  clientInterpreterStopDiagnostic,
  clientInterpreterUpdateRefusal,
  clientInterpreterUpdateUnsupported,
  clientSolidWebOf,
  type ClientInterpreterFailure,
  type ClientInterpreterInstance,
  type ClientInterpreterStateReset,
  type ClientInterpreterStopCauseDiagnostic,
  type ClientInterpreterUpdateDiagnostic,
  type ClientSolidWeb,
  type PreparedInterpreterInstance,
} from "./shared-client-adapter";
import {
  prepareProgramClientSuccessor,
  imageDiagnostic,
  type ProgramClientBinding,
  type ProgramClientBindingDiagnostic,
  type ProgramClientCrossHostDispatchPort,
  type ProgramClientImagePort,
  type ProgramClientImageReason,
  type ProgramClientInstalledImage,
  type ProgramClientImageSuccessor,
  type ProgramClientTouchedRow,
} from "./program-client-binding";

/**
 * KST_PROGRAM_CLIENT_ENTRY_INVALID `no-default-entry`: the mount names no entry and the program has no
 * default-exported client component. Program assembly raises the same code for
 * an ambiguous or non-component default export.
 */
export interface ProgramClientEntryDiagnostic {
  readonly code: "KST_PROGRAM_CLIENT_ENTRY_INVALID";
  readonly fault: "user";
  readonly reason: "no-default-entry";
  readonly repair: {
    readonly id: "resubmit-program";
    readonly params: {
      readonly reason: "no-default-entry";
      readonly candidates: readonly string[];
    };
  };
}

export type ProgramClientMountDiagnostic =
  | ClientInterpreterStopCauseDiagnostic
  | ProgramClientEntryDiagnostic
  | ClientInterpreterUpdateDiagnostic
  | NfDiagnostic
  | NfUnitDiagnostic;

function noDefaultEntryDiagnostic(view: NfRecordView): ProgramClientEntryDiagnostic {
  const candidates = Object.freeze(view.entries.map((entry) => entry.entryId));
  return Object.freeze({
    code: "KST_PROGRAM_CLIENT_ENTRY_INVALID" as const,
    fault: "user" as const,
    reason: "no-default-entry" as const,
    repair: Object.freeze({
      id: "resubmit-program" as const,
      params: Object.freeze({ reason: "no-default-entry" as const, candidates }),
    }),
  });
}

export interface ProgramClientMountInput {
  readonly image: ProgramClientImagePort;
  /** Absent until the host binds the transport; cross-host calls then refuse (KST_PROGRAM_CROSS_HOST_PORT_UNBOUND). */
  readonly dispatch?: ProgramClientCrossHostDispatchPort;
  /** The element the program renders into; the mount owns its content until disposed. */
  readonly container: Element;
  /** The Solid owner whose context providers the program consumes. */
  readonly owner?: unknown;
  /**
   * The client entry to render (`client:<modulePath>#<component>`). Omitted: the
   * program's default entry (its default-exported component); none refuses KST_PROGRAM_CLIENT_ENTRY_INVALID.
   */
  readonly entryId?: string;
  readonly props?: object;
  /** The program this mount runs, when the caller knows it: the page shows it beside its elements' sources. */
  readonly programId?: string;
  /**
   * Units the page still holds by the issuer's ids: a fresh mount from a message issued against
   * the record a previous mount of the same activation ran (a KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE remount) takes them from here.
   */
  readonly retained?: ReadonlyMap<NfUnitId, DecodedNfUnitV1>;
  readonly onFailure: (failure: ClientInterpreterFailure) => void;
  /**
   * Whether the program revision this mount runs (`programRevisionId`, the mount's current
   * running revision, which an in-place update moves) is qualified for the successor client image
   * a patch reveal starts (the prepared verdict of that revision at the successor's occurrence, fetched before the reveal).
   * Called synchronously at the supersession signal and
   * must answer from what it already holds; a verdict judged for another revision answers false.
   * Absent, or answering false, the mount stops.
   */
  readonly qualifiedFor?: (successorReleaseImageId: string, programRevisionId: string) => boolean;
  /**
   * Called synchronously in the supersession signal once the mount follows the successor, before
   * any refresh re-runs program code: from here on, cross-host calls belong to the successor's
   * route. A throw stops the mount (KST_PROGRAM_CLIENT_IMAGE_NOT_CURRENT `rebind-failed`).
   */
  readonly onRebinding?: (successorReleaseImageId: string) => void;
  /** Called once per followed successor, after it installed whole and the touched rows refreshed. */
  readonly onRebound?: (successorReleaseImageId: string) => void;
}

/** The last successor a running mount followed. */
export interface ProgramClientMountRebind {
  readonly releaseImageId: string;
  /** Roster rows whose slot a followed reveal changed, since the previous settlement. */
  readonly touched: readonly ProgramClientTouchedRow[];
  /** Program declarations a touched module-scope row made re-evaluate or re-run. */
  readonly affected: readonly { readonly modulePath: string; readonly localName: string }[];
  /** State primitives those re-runs created fresh instead of carrying. */
  readonly resets: readonly ClientInterpreterStateReset[];
}

export type ProgramClientMountUpdateResult =
  | {
      readonly ok: true;
      /** The revision the instance now runs. */
      readonly revisionId: string;
      /** Target declarations whose content changed or that the target adds. */
      readonly changed: readonly { readonly modulePath: string; readonly localName: string }[];
      readonly removed: readonly { readonly modulePath: string; readonly localName: string }[];
      /** State primitives re-runs created fresh instead of carrying (renamed, added, reordered, derived). */
      readonly resets: readonly ClientInterpreterStateReset[];
    }
  | {
      readonly ok: false;
      /** The revision the instance still runs. */
      readonly revisionId: string;
      readonly diagnostics: readonly ProgramClientMountDiagnostic[];
      readonly cause?: unknown;
      /** After a reverted attempt: state the revert's re-runs did not carry (installed components restarted included). */
      readonly resets?: readonly ClientInterpreterStateReset[];
    };

/** A program successor message: its canonical bytes, its JSON text, or the parsed message. */
export type ProgramClientSuccessorMessage = Uint8Array | string | object;

export interface ProgramClientMount {
  readonly activationId: string;
  /**
   * The NF record the instance runs at its saved revision: the basis a successor request
   * names (`x-karst-interpreted-have`). A provisional preview does not move it.
   */
  readonly recordId: string;
  /** The units of `recordId`, by the issuer's ids. */
  readonly units: ReadonlyMap<NfUnitId, DecodedNfUnitV1>;
  /** The revision the instance actually runs; an in-place update changes it. */
  readonly programRevisionId: string;
  /** The last update's result; undefined before the first. */
  readonly lastUpdate: ProgramClientMountUpdateResult | undefined;
  /** The client image the instance resolves against: the message's, or the last successor it followed. */
  readonly releaseImageId: string;
  /** The last followed successor that settled; undefined before the first. */
  readonly lastRebind: ProgramClientMountRebind | undefined;
  /**
   * Update the running instance in place to the revision `message` carries: a successor message
   * issued for this mount's activation id and its current client image (`releaseImageId`)
   * against `recordId`.
   */
  update(message: ProgramClientSuccessorMessage): Promise<ProgramClientMountUpdateResult>;
  /** Apply a candidate provisionally against the captured saved revision. */
  preview(message: ProgramClientSuccessorMessage): Promise<ProgramClientMountUpdateResult>;
  /** Abort the provisional candidate and restore the captured saved execution. */
  revertPreview(): Promise<ProgramClientMountUpdateResult>;
  /** Dispose the program's root, effects, handlers and DOM; borrowed application state is untouched. */
  dispose(): void;
}

export type ProgramClientMountResult =
  | { readonly ok: true; readonly mount: ProgramClientMount }
  | {
      readonly ok: false;
      readonly diagnostics: readonly ProgramClientMountDiagnostic[];
      /** The thrown value behind a startup failure, when there is one. */
      readonly cause?: unknown;
    };

/**
 * Render the installed ecosystem's catalog `Toaster` in a root of its own; undefined when the
 * image serves none. The namespace is read by export name, as the binding reads `karst/catalog`
 * imports; `showToast` beside `Toaster` identifies the catalog toast.
 */
function renderHostToaster(
  web: ClientSolidWeb,
  ecosystem: ProgramClientInstalledImage["ecosystem"],
  document: Document,
): (() => void) | undefined {
  const toaster = ecosystem?.namespace.Toaster;
  if (typeof toaster !== "function" || typeof ecosystem?.namespace.showToast !== "function")
    return undefined;
  // The Toaster portals its region into the document body; the detached element holds only its marker.
  return web.render(() => web.createComponent(toaster, {}), document.createElement("div"));
}

function refused(
  diagnostic: ProgramClientMountDiagnostic,
  cause?: unknown,
): ProgramClientMountResult {
  return {
    ok: false,
    diagnostics: Object.freeze([diagnostic]),
    ...(cause === undefined ? {} : { cause }),
  };
}

/** One program NF record installed in this page, and the units to retain for the next install. */
export interface ProgramClientInstalledRecord {
  readonly prepared: PreparedInterpreterInstance;
  /** The record's units as decoded, by id. */
  readonly units: ReadonlyMap<NfUnitId, DecodedNfUnitV1>;
}

/**
 * The coded refusal `installInterpreterInstance` throws: KST_EXECUTION_UNIT_UNDECODABLE for units that contradict their
 * record, or KST_EXECUTION_PROFILE_UNSUPPORTED carrying the qualification codes.
 */
function installRefusalOf(
  error: unknown,
): readonly (NfDiagnostic | NfUnitDiagnostic)[] | undefined {
  if (error instanceof NfUnitError) return [error.diagnostic];
  if (typeof error !== "object" || error === null) return undefined;
  const refusal = error as { readonly code?: unknown; readonly diagnostics?: unknown };
  return refusal.code === "KST_EXECUTION_PROFILE_UNSUPPORTED" && Array.isArray(refusal.diagnostics)
    ? (refusal.diagnostics as NfDiagnostic[])
    : undefined;
}

/**
 * Install a bound NF record and its units in this page (`installInterpreterInstance`, kind
 * `program`): the view is assembled by reference and each unit qualified against the bound host
 * values; nothing is linked. One qualified execution serves every instance created from it
 * (attachment environments).
 */
export async function qualifyProgramClientBinding(
  binding: ProgramClientBinding,
  previous?: PreparedInterpreterInstance,
): Promise<
  | ({ readonly ok: true } & ProgramClientInstalledRecord)
  | {
      readonly ok: false;
      readonly diagnostics: readonly (NfDiagnostic | NfUnitDiagnostic)[];
    }
> {
  const library = binding.library;
  // Callers refuse a missing served library before installing (KST_PROGRAM_CLIENT_RENDER_REFUSED `library-incomplete`).
  if (library === undefined)
    throw new TypeError("the installed image reports no library namespace");
  try {
    const installed = await installInterpreterInstance({
      kind: "program",
      recordId: binding.recordId,
      record: binding.record,
      units: binding.units,
      // The prepared instance the mount runs lends its unchanged units' preparation.
      ...(previous === undefined ? {} : { previous }),
      library,
      importLibrary: (hostBinding) => {
        // The binding checked every host binding against the installed image (KST_PROGRAM_CLIENT_BINDING_MISSING).
        const namespace = binding.libraryFor(hostBinding.installedLibraryId);
        if (namespace === undefined)
          throw new TypeError(
            `Program host library ${hostBinding.installedLibraryId} is not bound`,
          );
        return Promise.resolve(namespace);
      },
    });
    return { ok: true, prepared: installed.prepared, units: installed.units };
  } catch (error) {
    const diagnostics = installRefusalOf(error);
    if (diagnostics === undefined) throw error;
    return { ok: false, diagnostics: Object.freeze([...diagnostics]) };
  }
}

/**
 * The state correspondence of one in-place move from the running record to `next`. Only
 * the issuer's evidence for exactly this transition authorizes carry: evidence that names another
 * basis (the mount moved after it reported), or none, carries no proof, and every state primitive
 * resets with a coded KST_CLIENT_STATE_RESET. A followed image does not reset by itself: the message for the
 * successor image names the record the mount reported, and the same record re-issued for that
 * image is a re-delivery (`update` answers it without a transition).
 */
export function programClientStateCorrespondenceV1(
  previous: {
    readonly recordId: NfRecordId;
    readonly origins: InterpreterSourceOriginsV1 | undefined;
  },
  next: {
    readonly recordId: NfRecordId;
    readonly origins: InterpreterSourceOriginsV1 | undefined;
    readonly evidence: NfCorrespondenceV1 | null;
  },
): InterpreterStateCorrespondenceV1 | undefined {
  const { evidence } = next;
  if (evidence === null || previous.origins === undefined || next.origins === undefined)
    return undefined;
  if (evidence.previous !== previous.recordId || evidence.next !== next.recordId) return undefined;
  return deriveInterpreterStateCorrespondenceFromRecordsV1({
    previous: { recordId: previous.recordId, origins: previous.origins },
    next: { recordId: next.recordId, origins: next.origins },
    evidence,
  });
}

/** Bind, install, instantiate and render one program client successor message. */
export async function mountProgramClient(
  message: ProgramClientSuccessorMessage,
  input: ProgramClientMountInput,
): Promise<ProgramClientMountResult> {
  const release: MountRelease = {};
  let result: ProgramClientMountResult | undefined;
  try {
    result = await start(message, input, release);
    return result;
  } finally {
    // A refused or throwing start leaves no supersession listener or observed basis behind.
    if (result?.ok !== true) {
      release.unsubscribe?.();
      release.interaction?.();
      release.observation?.();
    }
  }
}

interface MountRelease {
  unsubscribe?: () => void;
  interaction?: () => void;
  /** Leave the page's observed bases. */
  observation?: () => void;
}

/** A mount's observation basis: its activation, the revision it runs and that record's roster. */
function programObservationBasis(binding: ProgramClientBinding): ObservationBasisV1 | undefined {
  const siteRosterId = binding.record.siteRosterId;
  return siteRosterId === null
    ? undefined
    : Object.freeze({
        kind: "program-mount" as const,
        activationId: binding.activationId,
        programRevisionId: binding.programRevisionId,
        siteRosterId,
      });
}

async function start(
  message: ProgramClientSuccessorMessage,
  input: ProgramClientMountInput,
  release: MountRelease,
): Promise<ProgramClientMountResult> {
  const bound = await prepareProgramClientSuccessor(message, {
    image: input.image,
    ...(input.dispatch === undefined ? {} : { dispatch: input.dispatch }),
    ...(input.retained === undefined ? {} : { retained: input.retained }),
  });
  if (!bound.ok)
    return {
      ok: false,
      diagnostics: bound.diagnostics,
      ...(bound.cause === undefined ? {} : { cause: bound.cause }),
    };
  const binding = bound.binding;
  const identity = {
    activationId: binding.activationId,
    revisionId: binding.programRevisionId,
  };

  // Bind succeeded against `current()` synchronously, so this is the same installation.
  const library = input.image.current()?.library;
  if (library === undefined) {
    return refused(
      clientInterpreterRenderDiagnostic(
        "library-incomplete",
        "the installed image reports no library namespace",
      ),
    );
  }
  const webResult = clientSolidWebOf(library);
  if (!webResult.ok) return refused(webResult.diagnostic);
  const web = webResult.web;
  const hydrating = (): boolean => web.sharedConfig.hydrating === true;
  if (hydrating())
    return refused(
      clientInterpreterRenderDiagnostic("hydration-active", "a Solid hydration context is active"),
    );

  let superseded = false;
  let previewGeneration = 0;
  let abortPreview = (): void => {};
  let disposed = false;
  const setPartial = (partial: boolean): void => {
    if (partial && release.interaction === undefined)
      release.interaction = blockPartialPreviewInteraction(
        input.container.ownerDocument,
        input.container,
      );
    if (!partial) {
      release.interaction?.();
      release.interaction = undefined;
    }
  };
  /** Set once the program renders: `dispose` releases it, `refresh` re-evaluates touched rows. */
  let mounted: { dispose(): void; refresh: ClientInterpreterInstance["refresh"] } | undefined;
  const { installation, ecosystem } = input.image.current()!;
  /** Update-target bindings the mount holds; the mount follows successors for them (`rebind`). */
  const followers = new Set<ProgramClientBinding>();
  /** The followed successor awaiting settlement, and the rows every reveal since the last one touched. */
  let pending:
    | {
        successor: ProgramClientImageSuccessor;
        readonly touched: Map<string, ProgramClientTouchedRow>;
      }
    | undefined;
  let lastRebind: ProgramClientMountRebind | undefined;
  const imageFailure = (
    reason: ProgramClientImageReason,
    cause?: unknown,
  ): { readonly diagnostic: ProgramClientBindingDiagnostic; readonly cause: unknown } => ({
    diagnostic: imageDiagnostic(
      reason,
      binding.releaseImageId,
      input.image.current()?.releaseImageId,
    ),
    cause,
  });
  const supersededDiagnostic = (): ProgramClientBindingDiagnostic =>
    imageFailure("image-superseded").diagnostic;
  /**
   * A running mount stops once: the first stop reported (the mount's own KST_PROGRAM_CLIENT_IMAGE_NOT_CURRENT, or the
   * instance's) is the one `onFailure` hears. A refresh that throws past its own failure paths
   * both stops the instance and fails the rebind; only the rebind's stop is reported.
   */
  let stopReported = false;
  const reportStop = (failure: ClientInterpreterFailure): void => {
    if (stopReported) return;
    stopReported = true;
    input.onFailure(failure);
  };
  /** Stop a running mount after a followed successor did not settle; the application side stays. */
  const stopRebound = (cause: unknown): void => {
    if (disposed) return;
    const failure = imageFailure("rebind-failed", cause);
    superseded = true;
    try {
      mounted?.dispose();
    } finally {
      reportStop(failure);
    }
  };
  /**
   * After a followed reveal committed (or failed): the successor installed whole at the followed
   * generation, or the mount stops. A later reveal before this runs owns the settlement.
   */
  const settle = (successor: ProgramClientImageSuccessor): void => {
    if (disposed || pending?.successor !== successor) return;
    const touched = [...pending.touched.values()];
    pending = undefined;
    const now = input.image.current();
    if (
      now === undefined ||
      now.installation !== installation ||
      now.revealGeneration !== successor.generation ||
      now.releaseImageId !== successor.imageId
    ) {
      stopRebound(undefined);
      return;
    }
    // Entry rows need nothing: the stable slot component already runs the successor body.
    const scopeRows = touched
      .filter((row) => row.kind === "scope")
      .map((row) => Object.freeze({ modulePath: row.modulePath, localName: row.localName }));
    let affected: ProgramClientMountRebind["affected"] = Object.freeze([]);
    let resets: ProgramClientMountRebind["resets"] = Object.freeze([]);
    if (scopeRows.length > 0 && mounted !== undefined) {
      let refreshed: ReturnType<ClientInterpreterInstance["refresh"]>;
      try {
        refreshed = mounted.refresh(scopeRows);
      } catch (error) {
        stopRebound(error);
        return;
      }
      if (!refreshed.ok) {
        stopRebound(refreshed.cause ?? refreshed.diagnostics[0]);
        return;
      }
      affected = refreshed.affected;
      resets = refreshed.resets;
    }
    lastRebind = Object.freeze({
      releaseImageId: successor.imageId,
      touched: Object.freeze(touched),
      affected,
      resets,
    });
    input.onRebound?.(successor.imageId);
  };
  const unsubscribe = binding.onSuperseded((successor) => {
    if (disposed) return;
    previewGeneration += 1;
    abortPreview();
    let stopCause: unknown;
    let follows = false;
    if (successor !== undefined && mounted !== undefined && input.qualifiedFor !== undefined) {
      try {
        follows = input.qualifiedFor(successor.imageId, instance.revisionId) === true;
      } catch (error) {
        stopCause = error;
      }
    }
    let followFailed = false;
    if (follows && successor !== undefined) {
      try {
        // No new activation, message or instance: the binding advances and nothing is disposed.
        binding.rebind(successor);
        for (const follower of followers) follower.rebind(successor);
        const touched = pending?.touched ?? new Map<string, ProgramClientTouchedRow>();
        for (const row of binding.touchedRows(successor.changedSlots))
          touched.set(`${row.modulePath}#${row.localName}`, row);
        pending = { successor, touched };
        input.onRebinding?.(successor.imageId);
        queueMicrotask(() => settle(successor));
        return;
      } catch (error) {
        // A follow that cannot complete stops with a code, as a failed settlement does.
        followFailed = true;
        stopCause = error;
      }
    }
    superseded = true;
    pending = undefined;
    if (mounted === undefined) return;
    const reason: ProgramClientImageReason = followFailed
      ? "rebind-failed"
      : successor !== undefined && input.qualifiedFor !== undefined
        ? "rebind-unqualified"
        : "image-superseded";
    try {
      // Synchronous: no successor slot body may become visible to this owner. The binding
      // still resolves inside the signal, so authored cleanups that read imports complete.
      mounted.dispose();
    } finally {
      // Reported after the successor commit, so the diagnostic names what is installed then.
      queueMicrotask(() => reportStop(imageFailure(reason, stopCause)));
    }
  });
  release.unsubscribe = unsubscribe;

  // Install in this page under the issuer's record id.
  const qualified = await qualifyProgramClientBinding(binding);
  if (!qualified.ok) return { ok: false, diagnostics: qualified.diagnostics };
  const view = qualified.prepared.view;
  if (superseded) return refused(supersededDiagnostic());
  if (hydrating())
    return refused(
      clientInterpreterRenderDiagnostic("hydration-active", "a Solid hydration context is active"),
    );
  const entryId = input.entryId ?? programClientDefaultEntryIdOf(view);
  if (entryId === null) return refused(noDefaultEntryDiagnostic(view));
  if (!view.entries.some((entry) => entry.entryId === entryId)) {
    return refused(clientInterpreterRenderDiagnostic("entry-missing", entryId));
  }

  let starting = true;
  let startupFailure: ClientInterpreterFailure | undefined;
  const hostDiagnostic = (error: unknown) => input.image.hostDiagnostic(error);
  // Runtime observation: the mount's basis is listed from now on, in mount order. A streamed
  // candidate's output resolves `provisional` until a saved revision replaces it. A first preview
  // the host mounts fresh carries no stream and is not told apart here (the host resolves no
  // source basis for it).
  const image = input.image.current();
  const page =
    image?.runtimeTracking === false || image?.observation?.tracking !== true
      ? undefined
      : image.observation;
  let observed = { binding, candidate: binding.streamed };
  const observedMount = page?.mountProgram(
    () => ({ basis: programObservationBasis(observed.binding), provisional: observed.candidate }),
    {
      container: input.container,
      ...(input.programId === undefined ? {} : { programId: input.programId }),
    },
  );
  release.observation = observedMount?.release;
  const created = createClientInterpreterInstance({
    web,
    execution: qualified.prepared.execution,
    hostRegistry: qualified.prepared.registry,
    ...(input.image.current()?.runtimeTracking === false ? { runtimeTracking: false } : {}),
    ...(observedMount === undefined
      ? {}
      : {
          observation: {
            page: page!,
            source: observedMount.source,
            units: qualified.prepared.units,
          },
        }),
    ...(qualified.prepared.sourceOrigins === undefined
      ? {}
      : { sourceOrigins: qualified.prepared.sourceOrigins }),
    view,
    profile: qualified.prepared.profile,
    identity,
    resolveEnvironment: (slot) => binding.resolveEnvironment(slot),
    resolveExternal: (slot) => binding.externalBindings.resolve(slot),
    resolveCrossHost: (localSlot) => binding.resolveCrossHost(localSlot),
    hostDiagnostic,
    // An `await` continuation whose body a committed in-place update replaced (an event handler
    // awaiting a server call while the head moved) refuses KST_INTERPRETER_EVALUATION_INVALID `superseded-run` to its own
    // async call only. The mount keeps running and following heads; it does not stop KST_PROGRAM_CLIENT_RENDER_REFUSED.
    onRefused: () => undefined,
    onFailure: (failure) => {
      if (starting) {
        startupFailure ??= {
          diagnostic: clientInterpreterStopDiagnostic(
            "startup-failed",
            identity,
            failure.cause,
            hostDiagnostic,
          ),
          cause: failure.cause,
        };
        return;
      }
      queueMicrotask(() => {
        // The instance already stopped; release the mount's root and signal too.
        try {
          dispose();
        } finally {
          // A throw recorded while disposing is reported beside a stop; a second stop is not.
          if (failure.diagnostic.reason === "cleanup-failed") input.onFailure(failure);
          else reportStop(failure);
        }
      });
    },
  });
  if (!created.ok) return refused(created.failure.diagnostic, created.failure.cause);
  const instance: ClientInterpreterInstance = created.instance;
  /** The running instance: its reuse caches serve the next update's preparation; released on dispose. */
  let runningPrepared: PreparedInterpreterInstance | undefined = qualified.prepared;

  let disposeRender: (() => void) | undefined;
  let disposeToaster: (() => void) | undefined;
  const ensureToaster = (of: ProgramClientBinding): void => {
    if (disposed || disposeToaster !== undefined) return;
    const catalogId = of.record.hostBindings.find(
      (row) => row.specifier === "karst/catalog",
    )?.installedLibraryId;
    const catalog = catalogId === undefined ? undefined : of.libraryFor(catalogId);
    disposeToaster = renderHostToaster(
      web,
      catalog === undefined
        ? ecosystem
        : { libraryIds: { "karst/catalog": catalogId! }, namespace: catalog },
      input.container.ownerDocument,
    );
  };
  /** Update targets' bindings the instance still resolves environment slots through. */
  const successors = new Set<ProgramClientBinding>();
  /** Per environment slot, the update target binding that serves it; absent, the mounted binding. */
  const serving = new Map<string, ProgramClientBinding>();
  /**
   * Per server entry the running revision's cross-host rows name, the binding and row slot whose
   * cell dispatches it. An update keeps the cell of an entry its target still names (one cell per
   * entry, as the instance requires) and serves a changed or added entry from the target's
   * binding, which dispatches that entry id for the same activation.
   */
  type CrossHostServer = { readonly binding: ProgramClientBinding; readonly slot: string };
  const crossHostLinks = (of: ProgramClientBinding) => of.crossHostLinks;
  let crossHostServing: ReadonlyMap<string, CrossHostServer> = new Map(
    crossHostLinks(binding).map((link) => [link.entryId, { binding, slot: link.localSlot }]),
  );
  const crossHostFor = (successor: ProgramClientBinding): Map<string, CrossHostServer> => {
    const next = new Map<string, CrossHostServer>();
    for (const link of crossHostLinks(successor)) {
      if (next.has(link.entryId)) continue;
      next.set(
        link.entryId,
        crossHostServing.get(link.entryId) ?? { binding: successor, slot: link.localSlot },
      );
    }
    return next;
  };
  /** Stops hearing a replaced public environment; set once the mount is live. */
  let unsubscribeEnvironment: () => void = () => undefined;
  const dispose = (): void => {
    if (disposed) return;
    previewGeneration += 1;
    abortPreview();
    disposed = true;
    setPartial(false);
    unsubscribe();
    unsubscribeEnvironment();
    release.observation?.();
    // Nothing resolves through the binding once the instance is retired below.
    binding.release();
    try {
      try {
        disposeToaster?.();
      } finally {
        disposeRender?.();
      }
    } finally {
      try {
        instance.dispose();
        for (const follower of followers) follower.release();
        followers.clear();
        successors.clear();
        pending = undefined;
        // Retention ends with the mount: its reuse caches live on the running instance.
        runningPrepared = undefined;
      } finally {
        // The mount owns the container's content; nothing of the program stays visible.
        input.container.textContent = "";
      }
    }
  };
  setPartial(binding.partialProjectionId !== undefined);
  try {
    // The render root sits outside every native owner and reads the host owner's context (its
    // providers) as a root created under it would. Under the owner itself, `render`'s synchronous
    // flush would run the first effects inside the owner's scope, where a signal write refuses.
    const context = (input.owner as { _context?: unknown } | null | undefined)?._context;
    disposeRender = web.runWithOwner(null, () =>
      web.render(() => {
        const self = web.getOwner() as { _context?: unknown } | null;
        if (self !== null && context !== undefined) self._context = context;
        return instance.view(entryId, input.props);
      }, input.container),
    );
    // Disposing the application owner retires the instance, its render root and the signal too.
    if (input.owner !== undefined && input.owner !== null)
      web.runWithOwner(input.owner, () => web.onCleanup(() => dispose()));
    ensureToaster(binding);
  } catch (error) {
    dispose();
    const failure = startupFailure ?? {
      diagnostic: clientInterpreterStopDiagnostic(
        "startup-failed",
        identity,
        error,
        hostDiagnostic,
      ),
      cause: error,
    };
    return refused(failure.diagnostic, failure.cause);
  }
  starting = false;
  if (startupFailure !== undefined) {
    dispose();
    return refused(startupFailure.diagnostic, startupFailure.cause);
  }
  mounted = { dispose: () => dispose(), refresh: (externals) => instance.refresh(externals) };
  if (superseded) {
    dispose();
    return refused(supersededDiagnostic());
  }

  let runningOrigins: InterpreterSourceOriginsV1 | undefined = qualified.prepared.sourceOrigins;
  let runningBinding = binding;
  /**
   * The running record's instance, also after disposal: its unit store holds the record's units,
   * and the next message carries only the units it lacks.
   */
  let runningInstance = qualified.prepared;
  let provisional:
    | {
        readonly transaction: ReturnType<ClientInterpreterInstance["beginUpdate"]>;
        readonly binding: ProgramClientBinding;
      }
    | undefined;
  abortPreview = (): void => {
    const previous = provisional;
    if (previous === undefined) return;
    provisional = undefined;
    try {
      previous.transaction.abort();
    } finally {
      previous.binding.release();
      followers.delete(previous.binding);
      setPartial(false);
    }
  };
  // The page replaced its public environment: the mount ends its preview, as for a release, and
  // its instance re-runs what reads `import.meta.env` under the new object. The application
  // refreshed first, so every application scope value the program holds may be another value, or
  // a function that now returns another: each is re-read as a recreated import, whether or not the
  // application re-evaluated its declaration.
  unsubscribeEnvironment =
    input.image.onEnvironmentReplaced?.(() => {
      if (disposed || superseded || instance.disposed) return undefined;
      previewGeneration += 1;
      abortPreview();
      const refresh = instance.beginRefresh({
        rerun: [],
        externals: runningBinding
          .scopeRows()
          .map((row) => ({ modulePath: row.modulePath, localName: row.localName })),
        environment: true,
      });
      return { ok: refresh.result.ok, commit: refresh.commit, abort: refresh.abort };
    }) ?? (() => undefined);
  let lastUpdate: ProgramClientMountUpdateResult | undefined;
  const updateRefused = (
    diagnostics: readonly ProgramClientMountDiagnostic[],
    cause?: unknown,
  ): ProgramClientMountUpdateResult =>
    Object.freeze({
      ok: false as const,
      revisionId: instance.revisionId,
      diagnostics: Object.freeze([...diagnostics]),
      ...(cause === undefined ? {} : { cause }),
    });
  const inactive = (): boolean => disposed || superseded || instance.disposed;
  const applyUpdate = async (
    next: ProgramClientSuccessorMessage,
    generation?: number,
  ): Promise<ProgramClientMountUpdateResult> => {
    if (generation !== undefined && generation !== previewGeneration)
      return updateRefused([
        clientInterpreterUpdateRefusal("update-in-progress", "preview superseded"),
      ]);
    if (inactive())
      return updateRefused([
        clientInterpreterUpdateRefusal("instance-inactive", identity.activationId),
      ]);
    const target = await prepareProgramClientSuccessor(next, {
      image: input.image,
      ...(input.dispatch === undefined ? {} : { dispatch: input.dispatch }),
      retained: receivedInterpretedUnitsOf(runningInstance),
    });
    if (!target.ok) return updateRefused(target.diagnostics, target.cause);
    const successor = target.binding;
    // The mount follows image successors for the target binding with its own (`rebind`).
    successor.release();
    followers.add(successor);
    const discard = (discarded: ProgramClientBinding): void => {
      discarded.release();
      followers.delete(discarded);
    };
    let result: ProgramClientMountUpdateResult;
    try {
      result = await updateTo(successor, generation);
    } catch (error) {
      discard(successor);
      throw error;
    }
    if (!result.ok || disposed) {
      discard(successor);
      return result;
    }
    ensureToaster(successor);
    if (generation !== undefined) return result;
    if (runningBinding !== successor) {
      discard(successor);
      return result;
    }
    // The target serves its own slots now; a binding that serves none any more is released.
    for (const hostBinding of successor.record.hostBindings)
      serving.set(hostBinding.slot, successor);
    crossHostServing = crossHostFor(successor);
    const live = new Set([
      ...serving.values(),
      ...[...crossHostServing.values()].map((server) => server.binding),
    ]);
    for (const previous of successors) {
      if (!live.has(previous)) {
        discard(previous);
        successors.delete(previous);
      }
    }
    if (live.has(successor)) successors.add(successor);
    else discard(successor);
    return result;
  };
  const updateTo = async (
    successor: ProgramClientBinding,
    generation?: number,
  ): Promise<ProgramClientMountUpdateResult> => {
    if (successor.activationId !== binding.activationId) {
      return updateRefused([
        clientInterpreterUpdateRefusal("activation-mismatch", successor.activationId),
      ]);
    }
    if (successor.clientReleaseImageId !== binding.releaseImageId) {
      return updateRefused([
        clientInterpreterUpdateRefusal("image-mismatch", successor.clientReleaseImageId),
      ]);
    }
    // Each successor already binds every native import against this exact installed image.
    // Adding a qualified import/declaration is not an execution-profile change.
    const previousProfiles = new Map(
      [...runningBinding.units.values()].map(({ unit }) => [unit.path, unit.profile]),
    );
    if (
      JSON.stringify(successor.record.profile) !== JSON.stringify(runningBinding.record.profile) ||
      [...successor.units.values()].some(
        ({ unit }) =>
          previousProfiles.has(unit.path) && previousProfiles.get(unit.path) !== unit.profile,
      )
    ) {
      return updateRefused([
        clientInterpreterUpdateUnsupported("profile-changed", successor.profile.id),
      ]);
    }
    if (
      generation !== undefined &&
      successor.predecessorProgramRevisionId !== runningBinding.programRevisionId
    ) {
      return updateRefused([
        clientInterpreterUpdateRefusal(
          "preview-basis-mismatch",
          successor.predecessorProgramRevisionId ?? "null",
        ),
      ]);
    }
    // Re-delivery of the exact running record and revision (also the same record issued for an
    // image the mount followed) authenticates the message without a successor update. Its
    // evidence cannot authorize a second state transition.
    if (
      generation === undefined &&
      successor.programRevisionId === instance.revisionId &&
      successor.recordId === runningBinding.recordId &&
      successor.record.hostBindings.every((row) =>
        Object.is(
          successor.resolveEnvironment(row.slot),
          runningBinding.resolveEnvironment(row.slot),
        ),
      )
    ) {
      abortPreview();
      setPartial(false);
      return Object.freeze({
        ok: true,
        revisionId: instance.revisionId,
        changed: Object.freeze([]),
        removed: Object.freeze([]),
        resets: Object.freeze([]),
      });
    }
    const qualifiedTarget = await workTimedAsync("client-runtime.program-qualify-binding", () =>
      qualifyProgramClientBinding(successor, runningPrepared),
    );
    if (!qualifiedTarget.ok) return updateRefused(qualifiedTarget.diagnostics);
    if (inactive())
      return updateRefused([
        clientInterpreterUpdateRefusal("instance-inactive", identity.activationId),
      ]);
    if (generation !== undefined && generation !== previewGeneration)
      return updateRefused([
        clientInterpreterUpdateRefusal("update-in-progress", "preview superseded"),
      ]);
    // A followed reveal while qualifying: the target was issued for the image the mount left.
    if (successor.clientReleaseImageId !== binding.releaseImageId) {
      return updateRefused([
        clientInterpreterUpdateRefusal("image-mismatch", successor.clientReleaseImageId),
      ]);
    }
    // Qualification awaits without removing the useful current candidate. Only a ready successor
    // exchanges the one provisional transaction, against the settled basis.
    abortPreview();
    const targetCrossHost = crossHostFor(successor);
    const targetEntries = new Map(
      crossHostLinks(successor).map((link) => [link.localSlot, link.entryId]),
    );
    const targetOrigins = qualifiedTarget.prepared.sourceOrigins;
    const stateCorrespondence = programClientStateCorrespondenceV1(
      { recordId: runningBinding.recordId, origins: runningOrigins },
      { recordId: successor.recordId, origins: targetOrigins, evidence: successor.correspondence },
    );
    const target: Parameters<ClientInterpreterInstance["update"]>[0] = {
      execution: qualifiedTarget.prepared.execution,
      view: qualifiedTarget.prepared.view,
      revisionId: successor.programRevisionId,
      ...(targetOrigins === undefined ? {} : { sourceOrigins: targetOrigins }),
      ...(stateCorrespondence === undefined ? {} : { stateCorrespondence }),
      observation: { units: qualifiedTarget.prepared.units },
      resolveEnvironment: (slot) => successor.resolveEnvironment(slot),
      resolveCrossHost: (slot) => {
        const entryId = targetEntries.get(slot);
        const server = entryId === undefined ? undefined : targetCrossHost.get(entryId);
        // A slot the target lacks resolves as the target binding refuses it.
        return server === undefined
          ? successor.resolveCrossHost(slot)
          : server.binding.resolveCrossHost(server.slot);
      },
    };
    if (generation !== undefined) {
      setPartial(successor.partialProjectionId !== undefined);
      let transaction: ReturnType<ClientInterpreterInstance["beginUpdate"]>;
      try {
        transaction = instance.beginUpdate({ ...target, preview: true });
      } catch (error) {
        setPartial(false);
        throw error;
      }
      if (transaction.result.ok) provisional = { transaction, binding: successor };
      else {
        try {
          transaction.abort();
        } finally {
          setPartial(false);
        }
      }
      return transaction.result;
    }
    const result = instance.update(target);
    if (result.ok) setPartial(false);
    if (result.ok) {
      observed = { binding: successor, candidate: successor.streamed };
      observedMount?.changed();
      runningOrigins = targetOrigins;
      runningBinding = successor;
      runningInstance = qualifiedTarget.prepared;
      if (!disposed) runningPrepared = qualifiedTarget.prepared;
    }
    return result;
  };
  let queue: Promise<unknown> = Promise.resolve();
  const update = (next: ProgramClientSuccessorMessage): Promise<ProgramClientMountUpdateResult> => {
    previewGeneration += 1;
    const result = queue
      .then(() => applyUpdate(next))
      .then((outcome) => {
        lastUpdate = outcome;
        return outcome;
      });
    queue = result.catch(() => undefined);
    return result;
  };
  const preview = (
    next: ProgramClientSuccessorMessage,
  ): Promise<ProgramClientMountUpdateResult> => {
    const generation = ++previewGeneration;
    const result = queue
      .then(() => applyUpdate(next, generation))
      .then((outcome) => {
        lastUpdate = outcome;
        return outcome;
      });
    queue = result.catch(() => undefined);
    return result;
  };
  const revertPreview = (): Promise<ProgramClientMountUpdateResult> => {
    previewGeneration += 1;
    const result = queue
      .then(() => {
        abortPreview();
        if (inactive())
          return updateRefused([
            clientInterpreterUpdateRefusal("instance-inactive", identity.activationId),
          ]);
        return Object.freeze({
          ok: true as const,
          revisionId: instance.revisionId,
          changed: Object.freeze([]),
          removed: Object.freeze([]),
          resets: Object.freeze([]),
        });
      })
      .then((outcome) => {
        lastUpdate = outcome;
        return outcome;
      });
    queue = result.catch(() => undefined);
    return result;
  };
  return {
    ok: true,
    mount: Object.freeze({
      activationId: identity.activationId,
      get recordId() {
        return runningBinding.recordId;
      },
      get units() {
        return receivedInterpretedUnitsOf(runningInstance);
      },
      get programRevisionId() {
        return provisional?.binding.programRevisionId ?? instance.revisionId;
      },
      get lastUpdate() {
        return lastUpdate;
      },
      get releaseImageId() {
        return binding.releaseImageId;
      },
      get lastRebind() {
        return lastRebind;
      },
      update,
      preview,
      revertPreview,
      dispose: () => dispose(),
    }),
  };
}
