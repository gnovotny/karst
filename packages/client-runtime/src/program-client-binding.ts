/**
 * Program client binding. Binds one
 * host-issued program client successor message (`nf-successor/6`, binding kind
 * `program-client`) to the client image this document runs, and produces the resolvers the
 * program client instantiation consumes.
 *
 * The browser has no per-module ESM namespaces. One cold module owns every
 * application declaration; an export is a slot in the store registry, and a
 * patch rewrites slots in place. So a roster row binds a live registry slot of
 * the exact installed image, never a copy:
 *
 * 1. Decode the message once, trusting the issuer's ids (KST_EXECUTION_UNIT_UNDECODABLE when it does
 *    not decode, is not a program client message, or names a unit the message does not carry
 *    and the mount does not retain). The binding holds the NF record and every unit it
 *    names; nothing is linked or re-derived here.
 * 2. Require an exactly installed image whose `ReleaseImageId` is the
 *    message's `clientReleaseImageId` (KST_PROGRAM_CLIENT_IMAGE_NOT_CURRENT `image-unavailable` / `image-mismatch`).
 * 3. Resolve every external row (the record's `externalTargets`, named by the units'
 *    `external-export` bindings) through the image port to its live slot: a
 *    component's entry slot, or the binding in its module's scope record.
 *    `linked-call/1` requires a function; `live-value/1`
 *    admits any binding. A missing module or export refuses, and an
 *    application error thrown while a module scope first initializes refuses
 *    as `initialization-failed` with the error as the result's `cause`
 *    (KST_PROGRAM_CLIENT_BINDING_MISSING). A row the binding's `querySources` names reads the activation's
 *    query source cell instead.
 * 4. Check the record's host bindings against the served library namespace the installed image
 *    reports (`ProgramClientInstalledImage.library`) for `solid-js`, `@solidjs/web` and
 *    `@solidjs/signals`, and the exact per-specifier installed library identity and genuine
 *    ecosystem namespace otherwise. Missing installed authority or exports refuse (KST_PROGRAM_CLIENT_BINDING_MISSING). The install
 *    (`installInterpreterInstance`) imports each library through `libraryFor`.
 * 5. Create one cross-host cell per cross-host row of the units. A cell dispatches exactly
 *    `{activationId, entryId, args}` through the injected port and returns its
 *    Promise; with no port it throws KST_PROGRAM_CROSS_HOST_PORT_UNBOUND synchronously, so interpreted
 *    code cannot catch it as a rejection. There is no name search and no
 *    fallback.
 *
 * What is gated. Every resolve call (`externalBindings.resolve`,
 * `resolveEnvironment`, `resolveCrossHost`) first checks that the bound
 * installation is still exactly installed at the bound reveal generation and
 * not superseded; otherwise it throws KST_PROGRAM_CLIENT_IMAGE_NOT_CURRENT `image-superseded`. A value a
 * resolve already returned is not re-checked: a held component, a held
 * callable (and anything it closes over) and a cross-host cell keep working
 * after supersession. Two things close that gap. The image port fires a
 * synchronous supersession signal before any successor slot body is visible
 * (patch reveal, binding-only commit, cold replacement); `onSuperseded` relays
 * it, and the program owner either disposes on it, so no held value
 * runs against successor slots, or follows the successor (`rebind`).
 * Following is sound because a patch rewrites slots in place: a held
 * entry-slot component is the stable slot component whose body the reveal
 * swaps, and a scope read reads the current record, so a followed binding
 * reads the successor's declarations exactly as native importers do. While
 * the signal's listeners run, resolves still succeed: no successor body is
 * visible yet, and the disposal they trigger runs authored cleanups that read
 * imports. Every resolve after the listeners return refuses unless a listener
 * followed the successor. Cross-host cell calls
 * are not gated here: the program instance hands interpreted code one
 * function per cell that refuses once the instance is disposed, and the
 * activation owner retires the server activation.
 *
 * Every thrown refusal is a `mintInterpreterHostAbort` product: the program
 * evaluator passes it through, and interpreted `try`/`catch` cannot intercept
 * it. Reads are live: a module-scope binding is read from its current record
 * on every resolve.
 */
import { mintInterpreterHostAbort } from "@karst/nf-interpreter/evaluator";
import {
  decodeNfSuccessorV1,
  NfUnitError,
  nfUnitDiagnostic,
  type DecodedNfSuccessorV1,
  type DecodedNfUnitV1,
  type LinkedBinding,
  type NfCorrespondenceV1,
  type NfExchangeBindingV1,
  type NfRecordV1,
  type NfUnitDiagnostic,
  type ProgramAcceptedSelector,
  type RelaxedNfExecutionProfile,
} from "@karst/nf-core";
import {
  ecosystemLibraryNamespacesFromNamespace,
  type NfRecordId,
  type NfUnitId,
  type ReleaseImageId,
  type ProgramClientLibrariesV1,
} from "@karst/atlas";
import type { InterpretedAttachmentBaseV1 } from "./interpreted-attachment-registry";

type ProgramClientExchangeBinding = Extract<
  NfExchangeBindingV1,
  { readonly kind: "program-client" }
>;
type ClientReleaseImageId = ReleaseImageId;

/** One external-export binding of the client NF record. */
export type ProgramClientExternalSlot = Extract<
  LinkedBinding,
  { readonly kind: "external-export" }
>;

// ── Ports ────────────────────────────────────────────────────────────────────

/** The client image this document has exactly installed. */
export interface ProgramClientInstalledImage {
  readonly releaseImageId: ClientReleaseImageId;
  /** Opaque installation identity; a cold replacement installs another. */
  readonly installation: object;
  /** Successor reveals started on this installation; never decreases. */
  readonly revealGeneration: number;
  /** The served library namespace the cold module links to; absent when boot was not given it. */
  readonly library: Readonly<Record<string, unknown>> | undefined;
  readonly libraryId?: string;
  /** `execution.runtimeTracking` of the installed image; absent is on. */
  readonly runtimeTracking?: boolean;
  /** The page's runtime observation; present only while tracking. Each program mount adds its basis. */
  readonly observation?: import("./page-observation").PageObservationRuntime;
  readonly ecosystem?: Readonly<{
    readonly libraryIds: Readonly<Record<string, string>>;
    readonly namespace: Readonly<Record<string, unknown>>;
  }>;
  /** An island document: the image holds only the modules its islands read. */
  readonly island?: boolean;
}

export type ProgramClientExportResolution =
  | { readonly status: "module-missing" }
  | { readonly status: "export-missing" }
  /** A component's entry slot: the stable slot component, whose body the registry swaps in place. */
  | { readonly status: "entry"; readonly value: unknown; readonly slot: string }
  /**
   * A module-scope binding: read from the module's current scope record on every call. `slot` is
   * the module's scope slot, which every binding of the module shares.
   */
  | { readonly status: "scope"; readonly read: () => unknown; readonly slot: string };

/**
 * The successor a prepared or binding-only patch reveal starts: the same installation
 * at the next reveal generation. `changedSlots` are the slots the reveal writes, adds or removes,
 * spelled as `ProgramClientExportResolution.slot`.
 */
export interface ProgramClientImageSuccessor {
  readonly imageId: ClientReleaseImageId;
  readonly generation: number;
  readonly changedSlots: ReadonlySet<string>;
}

/** Implemented by `@karst/client-runtime/image` (`installedClientImagePort`). */
export type ProgramClientLoadedLibraries = ReadonlyMap<
  string,
  Readonly<{
    installedLibraryId: string;
    namespace: Readonly<Record<string, unknown>>;
  }>
>;

/**
 * One program instance's answer to a replaced public environment: its refresh at the running
 * revision, already run and provisional. `ok: false` refuses (the attempt reverted, or the instance
 * takes no refresh); the page then aborts every refresh and reloads.
 */
export interface ProgramClientEnvironmentRefresh {
  readonly ok: boolean;
  commit(): void;
  abort(): void;
}

export interface ProgramClientImagePort {
  /** Verify, claim and load this admitted closure before its host bindings are installed. */
  prepareLibraries?(libraries: ProgramClientLibrariesV1): Promise<ProgramClientLoadedLibraries>;
  /** Undefined when no image is exactly installed (none booted, a live patch in flight, or a successor partly landed). */
  current(): ProgramClientInstalledImage | undefined;
  resolveExport(
    installation: object,
    modulePath: string,
    exportName: string,
  ): ProgramClientExportResolution;
  /**
   * Run `listener` once, synchronously, when `installation` stops being the exactly installed
   * image, before any successor slot body is visible, with the successor when a patch reveal
   * starts one. Runs it now, with no successor, if that already happened. Returns the
   * unsubscribe.
   */
  onSuperseded(
    installation: object,
    listener: (successor?: ProgramClientImageSuccessor) => void,
  ): () => void;
  /** The coded diagnostic of a fault this client runtime threw, if `error` is one. */
  hostDiagnostic(error: unknown): ProgramClientHostDiagnostic | undefined;
  /**
   * The interpreted application instance of `installation`, as attachment activation reads it:
   * from the page's own runtime, never a copy the program runtime bundles. Undefined: none.
   */
  interpretedAttachmentBase?(installation: object): InterpretedAttachmentBaseV1 | undefined;
  /**
   * Run `listener` each time the page replaces its public environment object under the release it
   * runs (`refreshClientEnvironment`), synchronously, once the new object is installed: every owner
   * of a program instance subscribes, since an instance holds the object it activated with. The
   * listener ends its own open preview and returns its instance's refresh, or undefined when it
   * runs no instance. Returns the unsubscribe.
   */
  onEnvironmentReplaced?(listener: () => ProgramClientEnvironmentRefresh | undefined): () => void;
}

/** A coded fault of the installed client runtime (for example KST_SITE_IDENTITY_CORRESPONDENCE_INVALID), as the program adapter reports it. */
export interface ProgramClientHostDiagnostic {
  readonly code: string;
  readonly fault: "user" | "system";
  readonly repair: { readonly id: string; readonly params: Readonly<Record<string, unknown>> };
}

export type ProgramClientCrossHostCall = Readonly<{
  readonly activationId: string;
  readonly args: readonly unknown[];
}> &
  (
    | Readonly<{ readonly entryId: string; readonly querySourceId?: never }>
    | Readonly<{ readonly querySourceId: string; readonly entryId?: never }>
  );

/** Backed by the invocation transport. */
export interface ProgramClientCrossHostDispatchPort {
  dispatch(call: ProgramClientCrossHostCall): Promise<unknown>;
}

export interface ProgramClientBindingInput {
  readonly loadedLibraries?: ProgramClientLoadedLibraries;
  readonly image: ProgramClientImagePort;
  /** Absent until the host binds the transport; cells then throw KST_PROGRAM_CROSS_HOST_PORT_UNBOUND. */
  readonly dispatch?: ProgramClientCrossHostDispatchPort;
  /**
   * Units the mount holds from the record it runs, by the issuer's ids: the message carries only
   * the units that record lacks.
   */
  readonly retained?: ReadonlyMap<NfUnitId, DecodedNfUnitV1>;
}

// ── Diagnostics ──────────────────────────────────────────────────────────────

export type ProgramClientTargetReason =
  | "module-missing"
  | "export-missing"
  | "export-not-callable"
  | "initialization-failed"
  | "environment-unsupported"
  | "library-unavailable"
  | "binding-missing";

/**
 * `rebind-unqualified`: a patch reveal started a successor the mount's program is not qualified
 * for; `rebind-failed`: a successor the mount followed did not install whole, or the program
 * declarations reading its changed rows failed to re-evaluate.
 */
export type ProgramClientImageReason =
  | "image-unavailable"
  | "image-mismatch"
  | "image-superseded"
  | "rebind-unqualified"
  | "rebind-failed";

export type ProgramClientBindingDiagnostic =
  | NfUnitDiagnostic
  | {
      readonly code: "KST_PROGRAM_CLIENT_BINDING_MISSING";
      readonly fault: "system";
      readonly reason: ProgramClientTargetReason;
      readonly repair: {
        readonly id: "report-system-fault";
        readonly params: {
          readonly reason: ProgramClientTargetReason;
          readonly module: string;
          readonly export: string;
        };
      };
    }
  | {
      readonly code: "KST_PROGRAM_CLIENT_IMAGE_NOT_CURRENT";
      readonly fault: "system";
      readonly reason: ProgramClientImageReason;
      readonly repair: {
        readonly id: "readmit-program";
        readonly params: {
          readonly reason: ProgramClientImageReason;
          readonly boundReleaseImageId: string;
          readonly installedReleaseImageId: string | null;
        };
      };
    }
  | {
      readonly code: "KST_PROGRAM_CROSS_HOST_PORT_UNBOUND";
      readonly fault: "system";
      readonly reason: "dispatch-unbound";
      readonly repair: {
        readonly id: "report-system-fault";
        readonly params: { readonly reason: "dispatch-unbound"; readonly entryId: string };
      };
    }
  | {
      readonly code: "KST_PROGRAM_ROW_OUTSIDE_ISLAND";
      readonly fault: "user";
      readonly reason: "outside-island-closure";
      readonly repair: {
        readonly id: "remove-program-import";
        readonly params: {
          readonly reason: "outside-island-closure";
          readonly module: string;
          readonly export: string;
        };
      };
    };

/** KST_PROGRAM_ROW_OUTSIDE_ISLAND: an island document does not ship the module of a roster row. */
function outsideIslandDiagnostic(
  module: string,
  exportName: string,
): ProgramClientBindingDiagnostic {
  return Object.freeze({
    code: "KST_PROGRAM_ROW_OUTSIDE_ISLAND" as const,
    fault: "user" as const,
    reason: "outside-island-closure" as const,
    repair: Object.freeze({
      id: "remove-program-import" as const,
      params: Object.freeze({
        reason: "outside-island-closure" as const,
        module,
        export: exportName,
      }),
    }),
  });
}

function targetDiagnostic(
  reason: ProgramClientTargetReason,
  module: string,
  exportName: string,
): ProgramClientBindingDiagnostic {
  return Object.freeze({
    code: "KST_PROGRAM_CLIENT_BINDING_MISSING" as const,
    fault: "system" as const,
    reason,
    repair: Object.freeze({
      id: "report-system-fault" as const,
      params: Object.freeze({ reason, module, export: exportName }),
    }),
  });
}

/** KST_PROGRAM_CLIENT_IMAGE_NOT_CURRENT for `bound`, naming what is installed now (null when nothing is exactly installed). */
export function imageDiagnostic(
  reason: ProgramClientImageReason,
  bound: ClientReleaseImageId,
  installed: ClientReleaseImageId | undefined,
): ProgramClientBindingDiagnostic {
  return Object.freeze({
    code: "KST_PROGRAM_CLIENT_IMAGE_NOT_CURRENT" as const,
    fault: "system" as const,
    reason,
    repair: Object.freeze({
      id: "readmit-program" as const,
      params: Object.freeze({
        reason,
        boundReleaseImageId: bound,
        installedReleaseImageId: installed ?? null,
      }),
    }),
  });
}

function dispatchDiagnostic(entryId: string): ProgramClientBindingDiagnostic {
  return Object.freeze({
    code: "KST_PROGRAM_CROSS_HOST_PORT_UNBOUND" as const,
    fault: "system" as const,
    reason: "dispatch-unbound" as const,
    repair: Object.freeze({
      id: "report-system-fault" as const,
      params: Object.freeze({ reason: "dispatch-unbound" as const, entryId }),
    }),
  });
}

/** The uncatchable host abort a refused resolve or cell call throws. */
function hostAbort(diagnostic: ProgramClientBindingDiagnostic): Error {
  return mintInterpreterHostAbort({
    code: diagnostic.code,
    fault: diagnostic.fault,
    repair: diagnostic.repair,
    detail: `Program client binding refused (${diagnostic.reason})`,
  });
}

class Refusal extends Error {
  constructor(
    readonly diagnostic: ProgramClientBindingDiagnostic,
    readonly refusalCause?: unknown,
  ) {
    super(diagnostic.code);
  }
}

function refuse(diagnostic: ProgramClientBindingDiagnostic, cause?: unknown): never {
  throw new Refusal(diagnostic, cause);
}

// ── Binding ──────────────────────────────────────────────────────────────────

/** Library specifiers the served library module re-exports (`library-bundle.ts`). */
const LIBRARY_SPECIFIERS: ReadonlySet<string> = new Set([
  "solid-js",
  "@solidjs/web",
  "@solidjs/signals",
]);

/** A roster row whose slot a successor reveal changes, by its importing binding. */
export interface ProgramClientTouchedRow {
  /** The program module that imports the row. */
  readonly modulePath: string;
  /** The row's local binding in that module. */
  readonly localName: string;
  /**
   * `entry`: a component's entry slot; the registry swaps its body in place and native reload
   * rules reach its live instances. `scope`: a module-scope binding; the scope re-runs and
   * recreates every binding of its module.
   */
  readonly kind: "entry" | "scope";
}

export interface ProgramClientBinding {
  readonly partialProjectionId?: string;
  /** The message is a streamed candidate (it carries a stream position), not a saved revision. */
  readonly streamed: boolean;
  readonly activationId: string;
  readonly programRevisionId: ProgramClientExchangeBinding["programRevisionId"];
  readonly acceptedSelector: ProgramAcceptedSelector;
  /** The image the message was issued for. */
  readonly clientReleaseImageId: ClientReleaseImageId;
  /** The image the binding resolves against: the message's, or the last successor it followed (`rebind`). */
  readonly releaseImageId: ClientReleaseImageId;
  /** The issuer's id of `record` (never recomputed here). */
  readonly recordId: NfRecordId;
  readonly record: NfRecordV1;
  /** Every unit the record names, delivered or retained, by the issuer's ids. */
  readonly units: ReadonlyMap<NfUnitId, DecodedNfUnitV1>;
  /** The record's relaxed profile, which bounds every entry. */
  readonly profile: RelaxedNfExecutionProfile;
  /**
   * The execution profile an in-place update must keep: the record's profile header, host
   * bindings, call grants and module profiles. Another key needs a fresh mount (KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE).
   */
  readonly executionKey: string;
  /** Record-keyed state evidence from the record the mount reported; null when the issuer sent none. */
  readonly correspondence: NfCorrespondenceV1 | null;
  readonly predecessorProgramRevisionId: ProgramClientExchangeBinding["predecessorProgramRevisionId"];
  /** The client partition's cross-host rows, by `localSlot`. */
  readonly crossHostLinks: readonly { readonly localSlot: string; readonly entryId: string }[];
  /** The served client library namespace the installed image reports; absent when boot was not given it. */
  readonly library: Readonly<Record<string, unknown>> | undefined;
  /** The installed namespace of one host binding's `installedLibraryId`, as checked at bind. */
  libraryFor(installedLibraryId: string): Readonly<Record<string, unknown>> | undefined;
  /** `ExternalBindingRegistry`-shaped: exact by full slot identity, read live, gated per call. */
  readonly externalBindings: {
    readonly roster: readonly ProgramClientExternalSlot[];
    resolve(slot: ProgramClientExternalSlot, frame?: unknown): unknown;
  };
  /** `InstanceEnvironment.resolveEnvironment`: by environment `localSlot`, gated per call. */
  resolveEnvironment(slot: string, frame?: unknown): unknown;
  /** The cell of one cross-host row, by its `localSlot`. Identity-stable; the lookup is gated. */
  resolveCrossHost(localSlot: string): (...args: unknown[]) => Promise<unknown>;
  /**
   * Run `listener` synchronously at the bound image's supersession signal, before any successor
   * slot body is visible, with the successor when a patch reveal starts one; runs it now, with no
   * successor, if the binding is already superseded. Unless a listener follows the successor
   * (`rebind`) during the signal, the binding is superseded when the listeners return: every
   * later resolve refuses and the listeners are dropped; the program owner disposes here. A
   * followed signal keeps the listeners for the next one. Returns the unsubscribe.
   */
  onSuperseded(listener: (successor?: ProgramClientImageSuccessor) => void): () => void;
  /**
   * Follow `successor`: keep the installation, advance the reveal generation the gate
   * compares to `successor.generation`, and report `successor.imageId` as `releaseImageId`. Called
   * by a supersession listener during the signal, or on a binding its owner detached (`release`)
   * and rebinds itself. The image id is not compared, because until the reveal commits the port
   * still reports the predecessor image at the new generation, while an installed component the
   * program renders re-runs and reads program props. Throws a `TypeError` on a superseded binding
   * or a successor that is not newer.
   */
  rebind(successor: ProgramClientImageSuccessor): void;
  /** The roster rows whose resolved slot is in `changedSlots`, in roster order. */
  touchedRows(changedSlots: ReadonlySet<string>): readonly ProgramClientTouchedRow[];
  /**
   * The roster rows that read a module-scope binding of the installed image, in roster order: the
   * application values the program holds, which change when the application re-evaluates them
   * without a reveal.
   */
  scopeRows(): readonly ProgramClientTouchedRow[];
  /**
   * Stop observing the image's supersession: a binding nothing resolves through any more (a
   * refused update target, or one a later target shadowed), or one whose owner follows
   * successors for it (`rebind`). Its listeners never run. Resolves stay gated. Idempotent.
   */
  release(): void;
}

export type ProgramClientBindingResult =
  | { readonly ok: true; readonly binding: ProgramClientBinding }
  | {
      readonly ok: false;
      readonly diagnostics: readonly ProgramClientBindingDiagnostic[];
      /** For `initialization-failed`: the application error the module scope threw. */
      readonly cause?: unknown;
    };

type BoundRead = () => unknown;

const bindingKey = (modulePath: string, localName: string): string => `${modulePath}#${localName}`;

/** A slot is its importing binding, target module, export, ABI and target image. */
function sameSlot(left: ProgramClientExternalSlot, right: ProgramClientExternalSlot): boolean {
  const a = left.target;
  const b = right.target;
  return (
    left.from.modulePath === right.from.modulePath &&
    left.from.localName === right.from.localName &&
    left.targetModulePath === right.targetModulePath &&
    left.exportName === right.exportName &&
    left.callAbi === right.callAbi &&
    a.kind === b.kind &&
    a.partitionId === b.partitionId &&
    (a.kind !== "external-image" ||
      (b.kind === "external-image" && a.releaseImageId === b.releaseImageId))
  );
}

/** What `rosterRead` reads: the declaring application module and export of one external row. */
interface RosterTarget {
  readonly targetModulePath: string;
  readonly exportName: string;
  readonly abi: ProgramClientExternalSlot["callAbi"];
}

interface RosterRead {
  readonly read: BoundRead;
  readonly imageSlot: string | null;
  readonly kind: "entry" | "scope";
}

function rosterRead(
  row: RosterTarget,
  image: ProgramClientImagePort,
  installation: object,
  island: boolean,
): RosterRead {
  let resolution: ProgramClientExportResolution;
  let first: unknown;
  try {
    resolution = image.resolveExport(installation, row.targetModulePath, row.exportName);
    // The first scope read initializes the module scope as an ESM import would.
    if (resolution.status === "scope") first = resolution.read();
  } catch (error) {
    refuse(targetDiagnostic("initialization-failed", row.targetModulePath, row.exportName), error);
  }
  switch (resolution.status) {
    case "module-missing":
    case "export-missing":
      // Qualification proved the export exists in source; an island ships only what its islands read.
      if (island) refuse(outsideIslandDiagnostic(row.targetModulePath, row.exportName));
      refuse(targetDiagnostic(resolution.status, row.targetModulePath, row.exportName));
    case "entry": {
      const value = resolution.value;
      if (typeof value !== "function")
        refuse(targetDiagnostic("export-not-callable", row.targetModulePath, row.exportName));
      return { read: () => value, imageSlot: resolution.slot, kind: "entry" };
    }
    case "scope":
      if (row.abi === "linked-call/1" && typeof first !== "function") {
        refuse(targetDiagnostic("export-not-callable", row.targetModulePath, row.exportName));
      }
      return { read: resolution.read, imageSlot: resolution.slot, kind: "scope" };
  }
}

/** The declaration-grain linking ABI of program records; records without declaration ownership name `nf-application/2`. */
const DECLARATION_GRAIN_ABI = "nf-declaration-grain/2";

function malformed(field: string): never {
  refuse(nfUnitDiagnostic("malformed", field));
}

function bind(
  message: Uint8Array | string | object,
  input: ProgramClientBindingInput,
  prepared?: DecodedNfSuccessorV1,
): ProgramClientBinding {
  let decoded;
  try {
    // Issuer bytes: keyed by the issuer's ids, not re-hashed.
    decoded = prepared ?? decodeNfSuccessorV1(message, { verify: "issuer" });
  } catch (error) {
    if (error instanceof NfUnitError) refuse(error.diagnostic);
    throw error;
  }
  const exchange = decoded.binding;
  if (exchange.kind !== "program-client") malformed("binding.kind");
  if (decoded.projection !== "client") malformed("projection");
  const record = decoded.record.value;
  if (record.linkingAbi !== DECLARATION_GRAIN_ABI || record.profile.sourceOwner !== "program") {
    malformed("record.bytes.linkingAbi");
  }
  // Every unit the record names: delivered with the message, else retained from the running record.
  const delivered = new Map(
    decoded.units.map((row) => [row.id, Object.freeze({ unit: row.unit, node: row.node })]),
  );
  const units = new Map<NfUnitId, DecodedNfUnitV1>();
  const byPath = new Map<string, DecodedNfUnitV1>();
  record.units.forEach((row, index) => {
    const unit = delivered.get(row.unitId) ?? input.retained?.get(row.unitId);
    if (unit === undefined || unit.unit.path !== row.path)
      malformed(`record.bytes.units[${index}].unitId`);
    units.set(row.unitId, unit);
    byPath.set(row.path, unit);
  });

  const boundImageId = exchange.clientReleaseImageId;
  const installed = input.image.current();
  if (installed === undefined)
    refuse(imageDiagnostic("image-unavailable", boundImageId, undefined));
  if (installed.releaseImageId !== boundImageId) {
    refuse(imageDiagnostic("image-mismatch", boundImageId, installed.releaseImageId));
  }
  /** The installation and reveal generation the gate compares; `rebind` advances the generation. */
  const bound = {
    installation: installed.installation,
    revealGeneration: installed.revealGeneration,
    library: installed.library,
  };
  let releaseImageId: ClientReleaseImageId = boundImageId;

  const targets = new Map(record.externalTargets.map((row) => [row.slot, row]));
  const querySources = new Map(
    exchange.querySources.map((source) => [
      bindingKey(source.importingModulePath, source.localName),
      source,
    ]),
  );
  const externalReads = new Map<
    string,
    { readonly slot: ProgramClientExternalSlot } & RosterRead
  >();
  const roster: ProgramClientExternalSlot[] = [];
  for (const { path } of record.units) {
    const unit = byPath.get(path)!.unit;
    for (const row of unit.bindings) {
      if (row.kind !== "external-export") continue;
      const target = targets.get(row.slot);
      if (target === undefined) malformed(`${path}#${row.local}`);
      const slot: ProgramClientExternalSlot = Object.freeze({
        kind: "external-export",
        from: Object.freeze({ modulePath: path, localName: row.local }),
        target: Object.freeze(
          target.target.kind === "external-image"
            ? {
                kind: "external-image",
                partitionId: target.target.partitionId,
                releaseImageId: target.target.releaseImageId,
              }
            : { kind: "same-image", partitionId: target.target.partitionId },
        ),
        targetModulePath: target.targetModulePath,
        exportName: target.exportName,
        callAbi: target.callAbi,
      });
      const key = bindingKey(path, row.local);
      const source = querySources.get(key);
      if (source !== undefined) {
        // The issuer proved this exact constructor/source pair against the application declaration.
        // It calls the activation's readonly supplier, not the application's mutation reference.
        const cell = (...args: unknown[]): Promise<unknown> => {
          if (input.dispatch === undefined)
            throw hostAbort(dispatchDiagnostic(source.querySourceId));
          return input.dispatch.dispatch(
            Object.freeze({
              activationId: exchange.activationId,
              querySourceId: source.querySourceId,
              args: Object.freeze([...args]),
            }),
          );
        };
        externalReads.set(key, { slot, kind: "scope", imageSlot: null, read: () => cell });
      } else {
        externalReads.set(key, {
          slot,
          ...rosterRead(
            {
              targetModulePath: target.targetModulePath,
              exportName: target.exportName,
              abi: target.callAbi,
            },
            input.image,
            bound.installation,
            installed.island === true,
          ),
        });
      }
      roster.push(slot);
    }
  }

  // Host values: the base library from the served library module, every other library from the
  // exactly installed ecosystem. The install imports each through `libraryFor`.
  const environmentRows = new Map<
    string,
    { readonly specifier: string; readonly importedName: string }
  >();
  for (const { path } of record.units)
    for (const row of byPath.get(path)!.unit.environment) environmentRows.set(row.localSlot, row);
  const ecosystem = installed.ecosystem;
  let exactNamespaces: ReadonlyMap<string, Readonly<Record<string, unknown>>> | undefined;
  const libraries = new Map<string, Readonly<Record<string, unknown>>>();
  const environmentReads = new Map<string, BoundRead>();
  for (const binding of record.hostBindings) {
    const required = environmentRows.get(binding.slot);
    if (
      required === undefined ||
      binding.specifier !== required.specifier ||
      binding.exportName !== required.importedName
    ) {
      refuse(targetDiagnostic("environment-unsupported", binding.specifier, binding.exportName));
    }
    const base = LIBRARY_SPECIFIERS.has(binding.specifier);
    const loaded = input.loadedLibraries?.get(binding.specifier);
    const installedLibraryId = base
      ? installed.libraryId
      : (loaded?.installedLibraryId ?? ecosystem?.libraryIds[binding.specifier]);
    if (!base && loaded === undefined && ecosystem !== undefined && exactNamespaces === undefined) {
      try {
        exactNamespaces = ecosystemLibraryNamespacesFromNamespace(ecosystem.namespace);
      } catch (error) {
        refuse(
          targetDiagnostic("library-unavailable", binding.specifier, binding.exportName),
          error,
        );
      }
    }
    const library = base
      ? installed.library
      : (loaded?.namespace ??
        (installedLibraryId === undefined ? undefined : exactNamespaces?.get(installedLibraryId)));
    if (
      library === undefined ||
      installedLibraryId === undefined ||
      binding.installedLibraryId !== installedLibraryId
    ) {
      refuse(targetDiagnostic("library-unavailable", binding.specifier, binding.exportName));
    }
    const name = binding.exportName;
    if (name !== "*" && !Object.hasOwn(library, name))
      refuse(targetDiagnostic("export-missing", binding.specifier, name));
    // One installed id names one namespace: the install imports each id once.
    if (libraries.has(installedLibraryId) && libraries.get(installedLibraryId) !== library) {
      refuse(targetDiagnostic("library-unavailable", binding.specifier, binding.exportName));
    }
    libraries.set(installedLibraryId, library);
    environmentReads.set(binding.slot, () => (name === "*" ? library : library[name]));
  }

  // One cell per server entry: rows of two importing modules share it, as
  // they share the compiled `"use server"` reference natively.
  const cells = new Map<string, (...args: unknown[]) => Promise<unknown>>();
  const cellsByEntry = new Map<string, (...args: unknown[]) => Promise<unknown>>();
  const crossHostLinks: { readonly localSlot: string; readonly entryId: string }[] = [];
  const activationId = exchange.activationId;
  for (const { path } of record.units) {
    for (const link of byPath.get(path)!.unit.crossHost) {
      if (link.call.kind !== "program") malformed(`${path}#${link.localName}.call`);
      const entryId = link.entryId;
      let cell = cellsByEntry.get(entryId);
      if (cell === undefined) {
        cell = (...args: unknown[]): Promise<unknown> => {
          const port = input.dispatch;
          if (port === undefined) throw hostAbort(dispatchDiagnostic(entryId));
          return port.dispatch(
            Object.freeze({ activationId, entryId, args: Object.freeze([...args]) }),
          );
        };
        cellsByEntry.set(entryId, cell);
      }
      cells.set(link.localSlot, cell);
      crossHostLinks.push(Object.freeze({ localSlot: link.localSlot, entryId }));
    }
  }
  crossHostLinks.sort((left, right) =>
    left.localSlot < right.localSlot ? -1 : left.localSlot > right.localSlot ? 1 : 0,
  );
  const executionKey = JSON.stringify([
    record.profile,
    record.hostBindings,
    record.callGrants,
    record.units.map(({ path }) => [path, byPath.get(path)!.unit.profile]),
  ]);

  // Supersession: fired once per registration by the image port, relayed to every binding
  // listener. While the listeners run (`superseding`), no successor slot body is visible yet, so
  // resolves still read the bound installation: a program owner disposing here runs authored
  // cleanups that read imports. When the listeners return, the binding is superseded and every
  // later resolve refuses, unless a listener followed the successor (`rebind`): then it stays
  // live, keeps its listeners and registers for the next signal.
  let phase: "live" | "superseding" | "superseded" = "live";
  let followed: ProgramClientImageSuccessor | undefined;
  let detached = false;
  const listeners = new Set<(successor?: ProgramClientImageSuccessor) => void>();
  const relay = (successor?: ProgramClientImageSuccessor): void => {
    if (phase !== "live" || detached) return;
    phase = "superseding";
    followed = undefined;
    const pending = [...listeners];
    let failure: { readonly error: unknown } | undefined;
    try {
      for (const listener of pending) {
        try {
          listener(successor);
        } catch (error) {
          failure ??= { error };
        }
      }
    } finally {
      if (successor !== undefined && followed === successor && !detached) {
        phase = "live";
        unsubscribe = input.image.onSuperseded(bound.installation, relay);
      } else {
        phase = "superseded";
        listeners.clear();
      }
      followed = undefined;
    }
    if (failure !== undefined) throw failure.error;
  };
  let unsubscribe: () => void = () => undefined;
  unsubscribe = input.image.onSuperseded(bound.installation, relay);

  // The gate compares the installation and the reveal generation only. A reveal moves the
  // generation before any successor body is visible and the image id only after it commits, so
  // (installation, generation) names exactly one image; comparing the id as well would refuse a
  // followed successor's own reveal (an installed component re-running reads program props).
  const gate = (): void => {
    if (phase === "superseding") return;
    const now = input.image.current();
    if (
      phase === "superseded" ||
      now === undefined ||
      now.installation !== bound.installation ||
      now.revealGeneration !== bound.revealGeneration
    ) {
      throw hostAbort(imageDiagnostic("image-superseded", releaseImageId, now?.releaseImageId));
    }
  };
  const missing = (module: string, name: string): never => {
    throw hostAbort(targetDiagnostic("binding-missing", module, name));
  };

  return Object.freeze({
    activationId,
    ...(exchange.stream?.partialProjectionId === undefined
      ? {}
      : { partialProjectionId: exchange.stream.partialProjectionId }),
    streamed: exchange.stream !== undefined,
    programRevisionId: exchange.programRevisionId,
    acceptedSelector: exchange.acceptedSelector,
    clientReleaseImageId: boundImageId,
    get releaseImageId() {
      return releaseImageId;
    },
    recordId: decoded.record.id,
    record,
    units,
    profile: record.profile.relaxed,
    executionKey,
    correspondence: decoded.correspondence,
    predecessorProgramRevisionId: exchange.predecessorProgramRevisionId,
    crossHostLinks: Object.freeze(crossHostLinks),
    library: installed.library,
    libraryFor: (installedLibraryId: string) => libraries.get(installedLibraryId),
    externalBindings: Object.freeze({
      roster: Object.freeze(roster),
      resolve(slot: ProgramClientExternalSlot): unknown {
        gate();
        const entry = externalReads.get(bindingKey(slot.from.modulePath, slot.from.localName));
        if (entry === undefined || !sameSlot(entry.slot, slot))
          return missing(slot.from.modulePath, slot.from.localName);
        return entry.read();
      },
    }),
    resolveEnvironment(slot: string): unknown {
      gate();
      const read = environmentReads.get(slot);
      if (read === undefined) return missing(slot, "");
      return read();
    },
    resolveCrossHost(localSlot: string): (...args: unknown[]) => Promise<unknown> {
      gate();
      const cell = cells.get(localSlot);
      if (cell === undefined) return missing(localSlot, "");
      return cell;
    },
    onSuperseded(listener: (successor?: ProgramClientImageSuccessor) => void): () => void {
      if (phase !== "live") {
        listener();
        return () => undefined;
      }
      const entry = (successor?: ProgramClientImageSuccessor): void => listener(successor);
      listeners.add(entry);
      return () => {
        listeners.delete(entry);
      };
    },
    rebind(successor: ProgramClientImageSuccessor): void {
      if (phase === "superseded")
        throw new TypeError("a superseded program client binding cannot follow a successor");
      if (!(successor.generation > bound.revealGeneration)) {
        throw new TypeError("a program client binding follows only a newer reveal generation");
      }
      bound.revealGeneration = successor.generation;
      releaseImageId = successor.imageId;
      if (phase === "superseding") followed = successor;
    },
    touchedRows(changedSlots: ReadonlySet<string>): readonly ProgramClientTouchedRow[] {
      const touched: ProgramClientTouchedRow[] = [];
      for (const binding of roster) {
        const read = externalReads.get(
          bindingKey(binding.from.modulePath, binding.from.localName),
        )!;
        if (read.imageSlot === null || !changedSlots.has(read.imageSlot)) continue;
        touched.push(
          Object.freeze({
            modulePath: binding.from.modulePath,
            localName: binding.from.localName,
            kind: read.kind,
          }),
        );
      }
      return Object.freeze(touched);
    },
    scopeRows(): readonly ProgramClientTouchedRow[] {
      const rows: ProgramClientTouchedRow[] = [];
      for (const binding of roster) {
        const read = externalReads.get(
          bindingKey(binding.from.modulePath, binding.from.localName),
        )!;
        if (read.kind !== "scope" || read.imageSlot === null) continue;
        rows.push(
          Object.freeze({
            modulePath: binding.from.modulePath,
            localName: binding.from.localName,
            kind: read.kind,
          }),
        );
      }
      return Object.freeze(rows);
    },
    release(): void {
      detached = true;
      listeners.clear();
      unsubscribe();
    },
  });
}

/**
 * Bind one program client successor message (bytes, its JSON text, or the parsed message) to the
 * exactly installed client image. Nothing is installed or instantiated; the result feeds
 * `installInterpreterInstance` and the program client instantiation.
 */
export function bindProgramClientSuccessor(
  message: Uint8Array | string | object,
  input: ProgramClientBindingInput,
): ProgramClientBindingResult {
  try {
    return { ok: true, binding: bind(message, input) };
  } catch (error) {
    if (error instanceof Refusal) {
      return {
        ok: false,
        diagnostics: Object.freeze([error.diagnostic]),
        ...(error.refusalCause === undefined ? {} : { cause: error.refusalCause }),
      };
    }
    throw error;
  }
}

/** Load the issuer's retained closure once, then bind against the same installed image. */
export async function prepareProgramClientSuccessor(
  message: Uint8Array | string | object,
  input: ProgramClientBindingInput,
): Promise<ProgramClientBindingResult> {
  try {
    const decoded = decodeNfSuccessorV1(message, { verify: "issuer" });
    const exchange = decoded.binding;
    if (exchange.kind !== "program-client") malformed("binding.kind");
    if (
      decoded.projection !== "client" ||
      decoded.record.value.linkingAbi !== DECLARATION_GRAIN_ABI ||
      decoded.record.value.profile.sourceOwner !== "program"
    )
      malformed("record.bytes.linkingAbi");
    const installed = input.image.current();
    if (installed === undefined)
      refuse(imageDiagnostic("image-unavailable", exchange.clientReleaseImageId, undefined));
    if (installed.releaseImageId !== exchange.clientReleaseImageId) {
      refuse(
        imageDiagnostic("image-mismatch", exchange.clientReleaseImageId, installed.releaseImageId),
      );
    }
    let loadedLibraries: ProgramClientLoadedLibraries | undefined;
    const closure = exchange.clientLibraries;
    if (closure !== undefined) {
      // Metadata must grant exactly the libraries the record imports, before any code evaluates.
      const expected = new Map(
        decoded.record.value.hostBindings
          .filter((row) => !LIBRARY_SPECIFIERS.has(row.specifier))
          .map((row) => [row.specifier, row.installedLibraryId]),
      );
      if (
        closure.roots.length !== expected.size ||
        closure.roots.some((root) => expected.get(root.specifier) !== root.installedLibraryId)
      ) {
        malformed("binding.clientLibraries.roots");
      }
      try {
        if (input.image.prepareLibraries === undefined)
          throw new TypeError("Program library loader is unavailable");
        loadedLibraries = await input.image.prepareLibraries(closure);
      } catch (error) {
        refuse(targetDiagnostic("library-unavailable", closure.roots[0]!.specifier, "*"), error);
      }
      const current = input.image.current();
      if (
        current?.installation !== installed.installation ||
        current.revealGeneration !== installed.revealGeneration
      ) {
        refuse(
          imageDiagnostic(
            "image-superseded",
            exchange.clientReleaseImageId,
            current?.releaseImageId,
          ),
        );
      }
    }
    return {
      ok: true,
      binding: bind(
        message,
        { ...input, ...(loadedLibraries === undefined ? {} : { loadedLibraries }) },
        decoded,
      ),
    };
  } catch (error) {
    if (error instanceof NfUnitError) return { ok: false, diagnostics: [error.diagnostic] };
    if (error instanceof Refusal)
      return {
        ok: false,
        diagnostics: [error.diagnostic],
        ...(error.refusalCause === undefined ? {} : { cause: error.refusalCause }),
      };
    throw error;
  }
}
