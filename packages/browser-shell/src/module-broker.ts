export type ModuleHistoryKind = "library" | "cold-revision" | "delta" | "authored-dynamic";

const INTRINSIC_APPLY = Reflect.apply;
/**
 * Solid replays a hydrated memo under `subFetch`, which swaps the global `Promise` for an inert
 * mock whose `then` never calls back. An import first requested there (an authored `import()` or
 * `lazy` loader inside a replayed memo) is cached per URL, so every later import of that URL would
 * hang. Every promise this broker constructs or caches is a native one.
 */
const NativePromise = Promise;
const INTRINSIC_ARRAY_MAP = Array.prototype.map;
const INTRINSIC_STRING_SLICE = String.prototype.slice;
const NativeError = Error;

export const KST_DYNAMIC_IMPORT_NOT_ADMITTED = "KST_DYNAMIC_IMPORT_NOT_ADMITTED";
export const KST_CLIENT_MODULE_BUDGET_EXCEEDED = "KST_CLIENT_MODULE_BUDGET_EXCEEDED";

export type ModuleImportRef = Readonly<{ url: string; hash: string; kind: ModuleHistoryKind }>;
export type ModuleDeliveryAttribution = Readonly<{ imageId: string; slot?: string }>;
export type ModuleHistoryEntry = Readonly<{ ref: ModuleImportRef; status: "loaded" | "dead" }>;

export type { AuthoredImportTableId } from "@karst/atlas";
import type { AuthoredImportTableId } from "@karst/atlas";
export type AdmittedDynamicImportTarget =
  | Readonly<{ kind: "module"; ref: ModuleImportRef }>
  | Readonly<{ kind: "project-namespace"; namespaceId: string }>;
export type AdmittedDynamicImportTable = Readonly<{
  tableId: AuthoredImportTableId;
  compilerProjectId: string;
  importer: string;
  importerIdentity: string;
  entries: readonly Readonly<{ authoredSpecifier: string; target: AdmittedDynamicImportTarget }>[];
}>;
export type { AuthoredDynamicImportRequest } from "@karst/atlas";
import type { AuthoredDynamicImportRequest } from "@karst/atlas";

export type ModuleBudgetDimension = "module-records" | "emitted-utf8-bytes";
export type ModuleCost = Readonly<{ moduleRecords: number; emittedUtf8Bytes?: number }>;
export type ModuleBudget =
  | Readonly<{ mode: "count-only"; moduleRecords: number }>
  | Readonly<{ mode: "size-sensitive"; moduleRecords: number; emittedUtf8Bytes: number }>;
export type ModuleCostEstimator = (ref: ModuleImportRef) => ModuleCost;

export type ModuleImportRefusalFields =
  | Readonly<{
      code: "KST_DYNAMIC_IMPORT_NOT_ADMITTED";
      fault: "user";
      repair: Readonly<{
        id: "choose-admitted-import-target";
        params: Readonly<{
          importer: string;
          authoredSpecifier: string;
          tableId: AuthoredImportTableId;
        }>;
      }>;
    }>
  | Readonly<{
      code: "KST_CLIENT_MODULE_BUDGET_EXCEEDED";
      fault: "system";
      repair: Readonly<{
        id: "reload-or-raise-client-module-budget";
        params: Readonly<{
          context: "boot" | "exact-successor" | "authored-dynamic";
          limitingDimension: ModuleBudgetDimension;
          retained: number;
          requested: number;
          budget: number;
          reloadCanFit: boolean;
        }>;
      }>;
    }>;

export type ModuleImportRefusal = Error & ModuleImportRefusalFields;
export type ModuleImportBroker = Readonly<{
  importServed(ref: ModuleImportRef, attribution: ModuleDeliveryAttribution): Promise<unknown>;
  importAuthored(request: AuthoredDynamicImportRequest): Promise<unknown>;
  history(): readonly ModuleHistoryEntry[];
}>;

export type PreparedExactImage = Readonly<{
  preparationId: string;
  imageId: string;
  refs: readonly ModuleImportRef[];
  cost: ModuleCost;
  commit(): ExactImageTerminalResult;
  abort(): ExactImageTerminalResult;
}>;
export type ExactImageTerminalResult = Readonly<{
  outcome: "committed" | "aborted" | "unknown";
}>;
export type ModulePreparationRow = Readonly<{
  binding: string;
  state: "open" | "committed" | "aborted";
}>;
export type ModulePreparationLedger = Readonly<{
  open(
    input: Readonly<{ preparationId: string; binding: string }>,
  ): "opened" | "existing" | "conflict";
  read(preparationId: string): ModulePreparationRow | undefined;
  state(preparationId: string): "open" | "committed" | "aborted" | undefined;
  terminate(
    preparationId: string,
    action: "commit" | "abort",
  ): Readonly<{
    outcome: "committed" | "aborted" | "unknown";
    changed: boolean;
  }>;
}>;

/**
 * In-memory preparation ledger. A host may supply a durable implementation with the same
 * atomic open/bind/terminate contract.
 */
export function createMemoryModulePreparationLedger(): ModulePreparationLedger {
  const rows = new Map<
    string,
    { readonly binding: string; state: "open" | "committed" | "aborted" }
  >();
  return Object.freeze({
    open(input) {
      const row = rows.get(input.preparationId);
      if (row !== undefined) return row.binding === input.binding ? "existing" : "conflict";
      rows.set(input.preparationId, { binding: input.binding, state: "open" });
      return "opened";
    },
    read(preparationId) {
      const row = rows.get(preparationId);
      return row === undefined ? undefined : Object.freeze({ ...row });
    },
    state: (preparationId) => rows.get(preparationId)?.state,
    terminate(preparationId, action) {
      const row = rows.get(preparationId);
      if (row === undefined) return Object.freeze({ outcome: "unknown" as const, changed: false });
      if (row.state !== "open") return Object.freeze({ outcome: row.state, changed: false });
      row.state = action === "commit" ? "committed" : "aborted";
      return Object.freeze({ outcome: row.state, changed: true });
    },
  });
}

export type InstalledExactImage = Readonly<{
  imageId: string;
  refs: readonly ModuleImportRef[];
  cost: ModuleCost;
}>;
export type ModulePatchCostHandoff = Readonly<{ exactSuccessor: ModuleCost; deltas: ModuleCost }>;
export type PreparedModulePatch = Readonly<{
  disposition: "delta" | "exact-reload";
  costs: ModulePatchCostHandoff;
  commit(): void;
  abort(): void;
}>;
export type ModuleBrokerControl = Readonly<{
  admitTable(table: AdmittedDynamicImportTable, attribution?: ModuleDeliveryAttribution): void;
  prepareExactImage(
    input: Readonly<{
      preparationId: string;
      imageId: string;
      refs: readonly ModuleImportRef[];
      context: "boot" | "exact-successor";
    }>,
  ): PreparedExactImage;
  commitExactImage(preparationId: string): ExactImageTerminalResult;
  abortExactImage(preparationId: string): ExactImageTerminalResult;
  installedExactImage(): InstalledExactImage | undefined;
  patchCostHandoff(
    input: Readonly<{
      exactSuccessor: readonly ModuleImportRef[];
      deltas: readonly ModuleImportRef[];
    }>,
  ): ModulePatchCostHandoff;
  preparePatch(
    input: Readonly<{
      imageId: string;
      exactSuccessor: readonly ModuleImportRef[];
      deltas: readonly ModuleImportRef[];
      /** The patch recreates or removes a module scope that declares a class: always `exact-reload`. */
      recreatesClassScope?: true;
    }>,
  ): PreparedModulePatch;
}>;
export type ModuleBrokerCore = Readonly<{
  broker: ModuleImportBroker;
  control: ModuleBrokerControl;
}>;

export class ModuleBrokerConfigurationRefusal extends Error {
  readonly code = "KST_CLIENT_REVISION_ADMISSION_REFUSED" as const;
  readonly fault = "system" as const;
  readonly repair = Object.freeze({ id: "report-system-fault" as const });
  readonly params: Readonly<Record<string, string>>;
  constructor(reason: string, params: Readonly<Record<string, string>> = {}) {
    super(`KST_CLIENT_REVISION_ADMISSION_REFUSED: module broker configuration refused: ${reason}`);
    this.name = "ModuleBrokerConfigurationRefusal";
    this.params = Object.freeze({ reason, ...params });
    Object.freeze(this);
  }
}

/** The browser's own message for a failed import (a link error names the missing export). */
function importFailureCause(error: unknown): string | undefined {
  try {
    const message = error instanceof NativeError ? error.message : undefined;
    return typeof message === "string"
      ? INTRINSIC_APPLY(INTRINSIC_STRING_SLICE, message, [0, 300])
      : undefined;
  } catch {
    return undefined;
  }
}

export class ModuleDeliveryRefusal extends Error {
  readonly code = "KST_CLIENT_REVISION_DELIVERY_REFUSED" as const;
  readonly fault = "system" as const;
  readonly repairId = "report-system-fault" as const;
  readonly params: Readonly<{
    kind: "shape" | "fetch" | "dead-url";
    imageId: string;
    fault: "client";
    slot?: string;
    cause?: string;
  }>;
  constructor(
    kind: "shape" | "fetch" | "dead-url",
    attribution: ModuleDeliveryAttribution,
    cause?: string,
  ) {
    super(
      `KST_CLIENT_REVISION_DELIVERY_REFUSED: module broker ${kind}${cause === undefined ? "" : `: ${cause}`}`,
    );
    this.name = "ModuleDeliveryRefusal";
    this.params = Object.freeze({
      kind,
      imageId: attribution.imageId,
      fault: "client" as const,
      ...(attribution.slot === undefined ? {} : { slot: attribution.slot }),
      ...(cause === undefined ? {} : { cause }),
    });
    Object.freeze(this);
  }
}

export class ModuleBudgetRefusal extends Error {
  readonly code = "KST_CLIENT_MODULE_BUDGET_EXCEEDED" as const;
  readonly fault = "system" as const;
  readonly repair: Extract<
    ModuleImportRefusalFields,
    { code: "KST_CLIENT_MODULE_BUDGET_EXCEEDED" }
  >["repair"];
  constructor(
    params: Extract<
      ModuleImportRefusalFields,
      { code: "KST_CLIENT_MODULE_BUDGET_EXCEEDED" }
    >["repair"]["params"],
  ) {
    super("KST_CLIENT_MODULE_BUDGET_EXCEEDED: client module budget exceeded");
    this.name = "ModuleBudgetRefusal";
    this.repair = Object.freeze({
      id: "reload-or-raise-client-module-budget",
      params: Object.freeze({ ...params }),
    });
    Object.freeze(this);
  }
}

export class AuthoredImportTargetRefusal extends Error {
  readonly code = "KST_DYNAMIC_IMPORT_NOT_ADMITTED" as const;
  readonly fault = "user" as const;
  readonly repair: Extract<
    ModuleImportRefusalFields,
    { code: "KST_DYNAMIC_IMPORT_NOT_ADMITTED" }
  >["repair"];
  constructor(
    params: Extract<
      ModuleImportRefusalFields,
      { code: "KST_DYNAMIC_IMPORT_NOT_ADMITTED" }
    >["repair"]["params"],
  ) {
    super(
      `KST_DYNAMIC_IMPORT_NOT_ADMITTED: authored dynamic import target was not admitted: import(${JSON.stringify(params.authoredSpecifier)}) in ${params.importer}`,
    );
    this.name = "AuthoredImportTargetRefusal";
    this.repair = Object.freeze({
      id: "choose-admitted-import-target",
      params: Object.freeze({ ...params }),
    });
    Object.freeze(this);
  }
}

type CompleteCost = Readonly<{ moduleRecords: number; emittedUtf8Bytes: number }>;
const ZERO_COST: CompleteCost = Object.freeze({ moduleRecords: 0, emittedUtf8Bytes: 0 });

function ownAttribution(value: ModuleDeliveryAttribution): ModuleDeliveryAttribution {
  let imageId: unknown;
  let slot: unknown;
  try {
    if (value === null || typeof value !== "object") throw new Error("not-object");
    imageId = value.imageId;
    slot = value.slot;
  } catch {
    throw new ModuleBrokerConfigurationRefusal("delivery-attribution-missing");
  }
  if (
    typeof imageId !== "string" ||
    imageId.length === 0 ||
    (slot !== undefined && (typeof slot !== "string" || slot.length === 0))
  )
    throw new ModuleBrokerConfigurationRefusal("delivery-attribution-missing");
  return Object.freeze({
    imageId,
    ...(slot === undefined ? {} : { slot }),
  });
}

function ownModuleRef(value: unknown, attribution: ModuleDeliveryAttribution): ModuleImportRef {
  try {
    if (value === null || typeof value !== "object") throw new Error("not-object");
    const ref = value as Partial<ModuleImportRef>;
    const url = ref.url;
    const hash = ref.hash;
    const kind = ref.kind;
    if (
      typeof url !== "string" ||
      url.length === 0 ||
      typeof hash !== "string" ||
      hash.length === 0 ||
      (kind !== "library" &&
        kind !== "cold-revision" &&
        kind !== "delta" &&
        kind !== "authored-dynamic")
    )
      throw new Error("invalid-ref");
    return Object.freeze({ url, hash, kind });
  } catch {
    throw new ModuleDeliveryRefusal("shape", attribution);
  }
}

function ownModuleRefs(
  values: readonly unknown[],
  attribution: ModuleDeliveryAttribution,
): readonly ModuleImportRef[] {
  try {
    return Object.freeze(
      INTRINSIC_APPLY(INTRINSIC_ARRAY_MAP, values, [
        (value: unknown) => ownModuleRef(value, attribution),
      ]) as ModuleImportRef[],
    );
  } catch (error) {
    if (error instanceof ModuleDeliveryRefusal) throw error;
    throw new ModuleDeliveryRefusal("shape", attribution);
  }
}

function addCost(left: CompleteCost, right: CompleteCost): CompleteCost {
  const moduleRecords = left.moduleRecords + right.moduleRecords;
  const emittedUtf8Bytes = left.emittedUtf8Bytes + right.emittedUtf8Bytes;
  if (!Number.isSafeInteger(moduleRecords) || !Number.isSafeInteger(emittedUtf8Bytes)) {
    throw new ModuleBrokerConfigurationRefusal("estimated-cost-overflow");
  }
  return Object.freeze({ moduleRecords, emittedUtf8Bytes });
}

function subtractCost(left: CompleteCost, right: CompleteCost): CompleteCost {
  const moduleRecords = left.moduleRecords - right.moduleRecords;
  const emittedUtf8Bytes = left.emittedUtf8Bytes - right.emittedUtf8Bytes;
  if (moduleRecords < 0 || emittedUtf8Bytes < 0) {
    throw new ModuleBrokerConfigurationRefusal("retained-cost-underflow");
  }
  return Object.freeze({ moduleRecords, emittedUtf8Bytes });
}

function publicCost(cost: CompleteCost, budget: ModuleBudget): ModuleCost {
  return budget.mode === "count-only"
    ? Object.freeze({ moduleRecords: cost.moduleRecords })
    : Object.freeze({ ...cost });
}

function ownBudget(value: unknown): ModuleBudget {
  let mode: unknown;
  let moduleRecords: unknown;
  let emittedUtf8Bytes: unknown;
  try {
    if (value === null || typeof value !== "object") throw new Error("not-object");
    const candidate = value as {
      readonly mode?: unknown;
      readonly moduleRecords?: unknown;
      readonly emittedUtf8Bytes?: unknown;
    };
    mode = candidate.mode;
    moduleRecords = candidate.moduleRecords;
    emittedUtf8Bytes = candidate.emittedUtf8Bytes;
  } catch {
    throw new ModuleBrokerConfigurationRefusal("budget-missing-or-invalid");
  }
  if (
    (mode !== "count-only" && mode !== "size-sensitive") ||
    !Number.isSafeInteger(moduleRecords) ||
    (moduleRecords as number) < 0 ||
    (mode === "size-sensitive" &&
      (!Number.isSafeInteger(emittedUtf8Bytes) || (emittedUtf8Bytes as number) < 0))
  )
    throw new ModuleBrokerConfigurationRefusal("budget-missing-or-invalid");
  return mode === "count-only"
    ? Object.freeze({ mode, moduleRecords: moduleRecords as number })
    : Object.freeze({
        mode,
        moduleRecords: moduleRecords as number,
        emittedUtf8Bytes: emittedUtf8Bytes as number,
      });
}

function ownPreparationLedger(value: unknown): ModulePreparationLedger {
  let open: unknown;
  let read: unknown;
  let state: unknown;
  let terminate: unknown;
  try {
    if (value === null || typeof value !== "object") throw new Error("not-object");
    const candidate = value as Partial<ModulePreparationLedger>;
    open = candidate.open;
    read = candidate.read;
    state = candidate.state;
    terminate = candidate.terminate;
  } catch {
    throw new ModuleBrokerConfigurationRefusal("preparation-ledger-missing-or-invalid");
  }
  if (
    typeof open !== "function" ||
    typeof read !== "function" ||
    typeof state !== "function" ||
    typeof terminate !== "function"
  )
    throw new ModuleBrokerConfigurationRefusal("preparation-ledger-missing-or-invalid");
  const receiver = value;
  const ownedOpen = open as ModulePreparationLedger["open"];
  const ownedRead = read as ModulePreparationLedger["read"];
  const ownedState = state as ModulePreparationLedger["state"];
  const ownedTerminate = terminate as ModulePreparationLedger["terminate"];
  return Object.freeze({
    open: (input) => INTRINSIC_APPLY(ownedOpen, receiver, [input]),
    read: (preparationId) => INTRINSIC_APPLY(ownedRead, receiver, [preparationId]),
    state: (preparationId) => INTRINSIC_APPLY(ownedState, receiver, [preparationId]),
    terminate: (preparationId, action) =>
      INTRINSIC_APPLY(ownedTerminate, receiver, [preparationId, action]),
  });
}

export function createModuleBroker(options: {
  readonly nativeImport: (url: string) => Promise<unknown>;
  readonly budget: ModuleBudget;
  readonly estimate: ModuleCostEstimator;
  readonly resolveProjectNamespace: (namespaceId: string) => () => unknown;
  /** Shared by takeover brokers when exact preparation ownership must survive process loss. */
  readonly preparationLedger?: ModulePreparationLedger;
  /**
   * Told of each authored `import()` the broker refuses (KST_DYNAMIC_IMPORT_NOT_ADMITTED), before
   * the import rejects, so the refusal reaches the author when app code catches it. A throw is
   * ignored.
   */
  readonly refused?: (refusal: AuthoredImportTargetRefusal) => void;
}): ModuleBrokerCore {
  if (options === null || typeof options !== "object") {
    throw new ModuleBrokerConfigurationRefusal("options-missing");
  }
  let nativeImportValue: unknown;
  let rawBudgetValue: unknown;
  let estimateValue: unknown;
  let resolveProjectNamespaceValue: unknown;
  let preparationLedgerValue: unknown;
  try {
    nativeImportValue = options.nativeImport;
  } catch {
    throw new ModuleBrokerConfigurationRefusal("native-import-missing");
  }
  try {
    rawBudgetValue = options.budget;
  } catch {
    throw new ModuleBrokerConfigurationRefusal("budget-missing-or-invalid");
  }
  try {
    estimateValue = options.estimate;
  } catch {
    throw new ModuleBrokerConfigurationRefusal("estimator-missing");
  }
  try {
    resolveProjectNamespaceValue = options.resolveProjectNamespace;
  } catch {
    throw new ModuleBrokerConfigurationRefusal("namespace-resolver-missing");
  }
  try {
    preparationLedgerValue = options.preparationLedger;
  } catch {
    throw new ModuleBrokerConfigurationRefusal("preparation-ledger-missing-or-invalid");
  }
  if (typeof nativeImportValue !== "function") {
    throw new ModuleBrokerConfigurationRefusal("native-import-missing");
  }
  if (typeof estimateValue !== "function") {
    throw new ModuleBrokerConfigurationRefusal("estimator-missing");
  }
  if (typeof resolveProjectNamespaceValue !== "function") {
    throw new ModuleBrokerConfigurationRefusal("namespace-resolver-missing");
  }
  const nativeImport = nativeImportValue as (url: string) => Promise<unknown>;
  const estimateCost = estimateValue as ModuleCostEstimator;
  const resolveProjectNamespace = resolveProjectNamespaceValue as (
    namespaceId: string,
  ) => () => unknown;
  const refused = options.refused;
  const budget = ownBudget(rawBudgetValue);
  const preparationLedger = ownPreparationLedger(
    preparationLedgerValue ?? createMemoryModulePreparationLedger(),
  );

  const loaded = new Map<
    string,
    {
      readonly ref: ModuleImportRef;
      readonly cost: CompleteCost;
      readonly attribution: ModuleDeliveryAttribution;
      promise: Promise<unknown>;
      status: "pending" | "loaded" | "dead";
    }
  >();
  const tables = new Map<
    AuthoredImportTableId,
    {
      readonly compilerProjectId: string;
      readonly importer: string;
      readonly importerIdentity: string;
      readonly attribution: ModuleDeliveryAttribution;
      readonly entries: ReadonlyMap<string, AdmittedDynamicImportTarget>;
    }
  >();
  const patchReservations = new Map<
    string,
    {
      readonly owner: symbol;
      readonly imageId: string;
      readonly ref: ModuleImportRef;
      readonly cost: CompleteCost;
      consumed: boolean;
    }
  >();
  let retained = ZERO_COST;
  let installedExactImage: InstalledExactImage | undefined;
  let patchPreparationSequence = 0;
  type ExactOwner = {
    readonly binding: string;
    readonly imageId: string;
    readonly refs: readonly ModuleImportRef[];
    readonly cost: CompleteCost;
    readonly base: InstalledExactImage | undefined;
    state: "open" | "committed" | "aborted";
    handle?: PreparedExactImage;
  };
  type ExactImagePreflight = Readonly<{
    preparationId: string;
    binding: string;
    imageId: string;
    refs: readonly ModuleImportRef[];
    cost: CompleteCost;
    publicCost: ModuleCost;
    base: InstalledExactImage | undefined;
    existing?: PreparedExactImage;
  }>;
  const exactOwners = new Map<string, ExactOwner>();

  function exactBindingFor(
    context: "boot" | "exact-successor",
    imageId: string,
    refs: readonly ModuleImportRef[],
  ): string {
    return JSON.stringify(
      Object.freeze({
        context,
        imageId,
        refs: refs.map((ref) => Object.freeze({ hash: ref.hash, kind: ref.kind, url: ref.url })),
      }),
    );
  }

  function currentAttribution(explicit?: ModuleDeliveryAttribution): ModuleDeliveryAttribution {
    if (explicit !== undefined) return ownAttribution(explicit);
    if (installedExactImage !== undefined)
      return Object.freeze({ imageId: installedExactImage.imageId });
    throw new ModuleBrokerConfigurationRefusal("installed-image-attribution-missing");
  }

  function estimate(ref: ModuleImportRef): CompleteCost {
    let estimated: ModuleCost;
    try {
      estimated = estimateCost(ref);
    } catch {
      throw new ModuleBrokerConfigurationRefusal("estimator-threw", { url: ref.url });
    }
    if (
      estimated === null ||
      typeof estimated !== "object" ||
      !Number.isSafeInteger(estimated.moduleRecords) ||
      estimated.moduleRecords < 0 ||
      (budget.mode === "size-sensitive" &&
        (!Number.isSafeInteger(estimated.emittedUtf8Bytes) || estimated.emittedUtf8Bytes! < 0))
    )
      throw new ModuleBrokerConfigurationRefusal("estimated-cost-missing-or-invalid", {
        url: ref.url,
      });
    return Object.freeze({
      moduleRecords: estimated.moduleRecords,
      emittedUtf8Bytes: budget.mode === "size-sensitive" ? estimated.emittedUtf8Bytes! : 0,
    });
  }

  function uniqueCost(
    refs: readonly ModuleImportRef[],
    attribution: ModuleDeliveryAttribution,
  ): CompleteCost {
    const seen = new Map<string, string>();
    let total = ZERO_COST;
    for (const value of refs) {
      const ref = ownModuleRef(value, attribution);
      const hash = seen.get(ref.url);
      if (hash !== undefined) {
        if (hash !== ref.hash) throw new ModuleDeliveryRefusal("shape", attribution);
        continue;
      }
      seen.set(ref.url, ref.hash);
      total = addCost(total, estimate(ref));
    }
    return total;
  }

  function incrementalCost(
    refs: readonly ModuleImportRef[],
    attribution: ModuleDeliveryAttribution,
  ): Readonly<{
    cost: CompleteCost;
    refs: readonly Readonly<{ ref: ModuleImportRef; cost: CompleteCost }>[];
  }> {
    const seen = new Map<string, string>();
    const additions: Array<Readonly<{ ref: ModuleImportRef; cost: CompleteCost }>> = [];
    let total = ZERO_COST;
    for (const value of refs) {
      const ref = ownModuleRef(value, attribution);
      const seenHash = seen.get(ref.url);
      if (seenHash !== undefined) {
        if (seenHash !== ref.hash) throw new ModuleDeliveryRefusal("shape", attribution);
        continue;
      }
      seen.set(ref.url, ref.hash);
      const existing = loaded.get(ref.url);
      if (existing !== undefined) {
        if (existing.ref.hash !== ref.hash) throw new ModuleDeliveryRefusal("shape", attribution);
        continue;
      }
      const reserved = patchReservations.get(ref.url);
      if (reserved !== undefined) {
        if (reserved.ref.hash !== ref.hash) throw new ModuleDeliveryRefusal("shape", attribution);
        continue;
      }
      const cost = estimate(ref);
      additions.push(Object.freeze({ ref, cost }));
      total = addCost(total, cost);
    }
    return Object.freeze({ cost: total, refs: Object.freeze(additions) });
  }

  function limitingDimension(total: CompleteCost): ModuleBudgetDimension | undefined {
    if (total.moduleRecords > budget.moduleRecords) return "module-records";
    if (budget.mode === "size-sensitive" && total.emittedUtf8Bytes > budget.emittedUtf8Bytes) {
      return "emitted-utf8-bytes";
    }
    return undefined;
  }
  function budgetValue(dimension: ModuleBudgetDimension): number {
    return dimension === "module-records"
      ? budget.moduleRecords
      : budget.mode === "size-sensitive"
        ? budget.emittedUtf8Bytes
        : 0;
  }
  function costValue(cost: CompleteCost, dimension: ModuleBudgetDimension): number {
    return dimension === "module-records" ? cost.moduleRecords : cost.emittedUtf8Bytes;
  }
  function budgetRefusal(
    context: "boot" | "exact-successor" | "authored-dynamic",
    requested: CompleteCost,
    dimension: ModuleBudgetDimension,
    reloadCanFit: boolean,
  ): ModuleBudgetRefusal {
    return new ModuleBudgetRefusal({
      context,
      limitingDimension: dimension,
      retained: costValue(retained, dimension),
      requested: costValue(requested, dimension),
      budget: budgetValue(dimension),
      reloadCanFit,
    });
  }

  const broker: ModuleImportBroker = Object.freeze({
    importServed(value, attributionValue) {
      let attribution: ModuleDeliveryAttribution;
      let ref: ModuleImportRef;
      try {
        attribution = currentAttribution(attributionValue);
        ref = ownModuleRef(value, attribution);
      } catch (error) {
        return NativePromise.reject(error);
      }
      const existing = loaded.get(ref.url);
      if (existing !== undefined) {
        if (existing.ref.hash !== ref.hash) {
          return NativePromise.reject(new ModuleDeliveryRefusal("shape", attribution));
        }
        return existing.status === "dead"
          ? NativePromise.reject(new ModuleDeliveryRefusal("dead-url", attribution))
          : existing.promise;
      }
      let cost: CompleteCost;
      const reservation = patchReservations.get(ref.url);
      try {
        cost = estimate(ref);
      } catch (error) {
        return NativePromise.reject(error);
      }
      const usesPatchReservation =
        reservation !== undefined &&
        reservation.imageId === attribution.imageId &&
        reservation.ref.hash === ref.hash &&
        ref.kind === "delta";
      const nextRetained = usesPatchReservation ? retained : addCost(retained, cost);
      const dimension = usesPatchReservation ? undefined : limitingDimension(nextRetained);
      if (dimension !== undefined) {
        if (ref.kind === "delta") {
          return NativePromise.reject(
            new ModuleBrokerConfigurationRefusal("delta-cost-requires-task5-policy", {
              imageId: attribution.imageId,
              ...(attribution.slot === undefined ? {} : { slot: attribution.slot }),
            }),
          );
        }
        const context = ref.kind === "authored-dynamic" ? "authored-dynamic" : "boot";
        let reloadCanFit = false;
        if (context === "authored-dynamic" && installedExactImage !== undefined) {
          const fresh = uniqueCost([...installedExactImage.refs, ref], attribution);
          reloadCanFit = limitingDimension(fresh) === undefined;
        }
        return NativePromise.reject(budgetRefusal(context, cost, dimension, reloadCanFit));
      }
      if (usesPatchReservation) {
        reservation.consumed = true;
        patchReservations.delete(ref.url);
      } else retained = nextRetained;
      const record = {
        ref,
        cost,
        attribution,
        status: "pending" as "pending" | "loaded" | "dead",
        promise: NativePromise.resolve().then(() => nativeImport(ref.url)),
      };
      const tracked = record.promise.then(
        (namespace) => {
          record.status = "loaded";
          return namespace;
        },
        (error: unknown) => {
          record.status = "dead";
          throw new ModuleDeliveryRefusal("fetch", record.attribution, importFailureCause(error));
        },
      );
      record.promise = tracked;
      loaded.set(ref.url, record);
      return tracked;
    },
    importAuthored(request) {
      if (
        request === null ||
        typeof request !== "object" ||
        typeof request.tableId !== "string" ||
        request.tableId.length === 0 ||
        typeof request.authoredSpecifier !== "string"
      ) {
        try {
          return NativePromise.reject(new ModuleDeliveryRefusal("shape", currentAttribution()));
        } catch (error) {
          return NativePromise.reject(error);
        }
      }
      const table = tables.get(request.tableId);
      if (table === undefined) {
        try {
          return NativePromise.reject(new ModuleDeliveryRefusal("shape", currentAttribution()));
        } catch (error) {
          return NativePromise.reject(error);
        }
      }
      const target = table.entries.get(request.authoredSpecifier);
      if (target === undefined) {
        const refusal = new AuthoredImportTargetRefusal({
          importer: table.importer,
          authoredSpecifier: request.authoredSpecifier,
          tableId: request.tableId,
        });
        try {
          refused?.(refusal);
        } catch {
          // An observer's failure leaves the import's own refusal as it is.
        }
        return NativePromise.reject(refusal);
      }
      if (target.kind === "module") return broker.importServed(target.ref, table.attribution);
      let thunk: () => unknown;
      try {
        thunk = resolveProjectNamespace(target.namespaceId);
      } catch {
        return NativePromise.reject(new ModuleDeliveryRefusal("shape", table.attribution));
      }
      if (typeof thunk !== "function") {
        return NativePromise.reject(new ModuleDeliveryRefusal("shape", table.attribution));
      }
      return NativePromise.resolve().then(thunk);
    },
    history() {
      return Object.freeze(
        [...loaded.values()]
          .filter((entry) => entry.status !== "pending")
          .map((entry) =>
            Object.freeze({ ref: entry.ref, status: entry.status as "loaded" | "dead" }),
          ),
      );
    },
  });

  function preflightExactImage(
    input: Parameters<ModuleBrokerControl["prepareExactImage"]>[0],
  ): ExactImagePreflight {
    let preparationId: unknown;
    let imageId: unknown;
    let rawRefs: unknown;
    let context: unknown;
    try {
      if (input === null || typeof input !== "object") throw new Error("not-object");
      preparationId = input.preparationId;
      imageId = input.imageId;
      rawRefs = input.refs;
      context = input.context;
    } catch {
      throw new ModuleBrokerConfigurationRefusal("exact-image-preparation-missing-or-invalid");
    }
    if (
      typeof preparationId !== "string" ||
      preparationId.length === 0 ||
      typeof imageId !== "string" ||
      imageId.length === 0 ||
      !Array.isArray(rawRefs) ||
      (context !== "boot" && context !== "exact-successor")
    )
      throw new ModuleBrokerConfigurationRefusal("exact-image-preparation-missing-or-invalid");
    const attribution = Object.freeze({ imageId });
    const refs = ownModuleRefs(rawRefs, attribution);
    const binding = exactBindingFor(context, imageId, refs);
    const existing = exactOwners.get(preparationId);
    if (existing !== undefined) {
      if (existing.binding !== binding) {
        throw new ModuleBrokerConfigurationRefusal("exact-image-preparation-conflict", {
          preparationId,
        });
      }
      return Object.freeze({
        preparationId,
        binding,
        imageId,
        refs,
        cost: existing.cost,
        publicCost: publicCost(existing.cost, budget),
        base: existing.base,
        existing: existing.handle!,
      });
    }
    const cost = uniqueCost(refs, attribution);
    const dimension = limitingDimension(cost);
    if (dimension !== undefined) throw budgetRefusal(context, cost, dimension, false);
    return Object.freeze({
      preparationId,
      binding,
      imageId,
      refs,
      cost,
      publicCost: publicCost(cost, budget),
      base: installedExactImage,
    });
  }

  function openExactImage(preflight: ExactImagePreflight): PreparedExactImage {
    if (preflight.existing !== undefined) return preflight.existing;
    const opened = preparationLedger.open({
      preparationId: preflight.preparationId,
      binding: preflight.binding,
    });
    if (opened === "conflict") {
      throw new ModuleBrokerConfigurationRefusal("exact-image-preparation-conflict", {
        preparationId: preflight.preparationId,
      });
    }
    // `opened` is authoritative: this call just wrote the bound open row, so
    // reading it back would introduce a fallible step after acquisition. Only
    // an owner that pre-existed this call needs its durable terminal state read.
    const durable =
      opened === "opened"
        ? Object.freeze({ binding: preflight.binding, state: "open" as const })
        : preparationLedger.read(preflight.preparationId);
    if (durable === undefined || durable.binding !== preflight.binding) {
      throw new ModuleBrokerConfigurationRefusal("exact-image-preparation-ledger-inconsistent", {
        preparationId: preflight.preparationId,
      });
    }
    const owner: ExactOwner = {
      binding: preflight.binding,
      imageId: preflight.imageId,
      refs: preflight.refs,
      cost: preflight.cost,
      base: preflight.base,
      state: durable.state,
    };
    const handle: PreparedExactImage = Object.freeze({
      preparationId: preflight.preparationId,
      imageId: preflight.imageId,
      refs: preflight.refs,
      cost: preflight.publicCost,
      commit() {
        return commitExactImage(preflight.preparationId);
      },
      abort() {
        return abortExactImage(preflight.preparationId);
      },
    });
    owner.handle = handle;
    exactOwners.set(preflight.preparationId, owner);
    if (owner.state === "committed") installExactOwner(owner);
    return handle;
  }

  function prepareExactImage(
    input: Parameters<ModuleBrokerControl["prepareExactImage"]>[0],
  ): PreparedExactImage {
    return openExactImage(preflightExactImage(input));
  }

  function installExactOwner(owner: ExactOwner): void {
    installedExactImage = Object.freeze({
      imageId: owner.imageId,
      refs: owner.refs,
      cost: publicCost(owner.cost, budget),
    });
  }

  function reopenExactOwner(preparationId: string): ExactOwner | undefined {
    const durable = preparationLedger.read(preparationId);
    if (durable === undefined) return undefined;
    let value: unknown;
    try {
      value = JSON.parse(durable.binding);
    } catch {
      throw new ModuleBrokerConfigurationRefusal("exact-image-preparation-ledger-malformed", {
        preparationId,
      });
    }
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      throw new ModuleBrokerConfigurationRefusal("exact-image-preparation-ledger-malformed", {
        preparationId,
      });
    }
    const candidate = value as {
      readonly context?: unknown;
      readonly imageId?: unknown;
      readonly refs?: unknown;
    };
    if (
      (candidate.context !== "boot" && candidate.context !== "exact-successor") ||
      typeof candidate.imageId !== "string" ||
      candidate.imageId.length === 0 ||
      !Array.isArray(candidate.refs)
    ) {
      throw new ModuleBrokerConfigurationRefusal("exact-image-preparation-ledger-malformed", {
        preparationId,
      });
    }
    const attribution = Object.freeze({ imageId: candidate.imageId });
    let refs: readonly ModuleImportRef[];
    try {
      refs = Object.freeze(candidate.refs.map((ref) => ownModuleRef(ref, attribution)));
    } catch {
      throw new ModuleBrokerConfigurationRefusal("exact-image-preparation-ledger-malformed", {
        preparationId,
      });
    }
    if (exactBindingFor(candidate.context, candidate.imageId, refs) !== durable.binding) {
      throw new ModuleBrokerConfigurationRefusal("exact-image-preparation-ledger-malformed", {
        preparationId,
      });
    }
    const cost = uniqueCost(refs, attribution);
    const dimension = limitingDimension(cost);
    if (dimension !== undefined) throw budgetRefusal(candidate.context, cost, dimension, false);
    const owner: ExactOwner = {
      binding: durable.binding,
      imageId: candidate.imageId,
      refs,
      cost,
      base: installedExactImage,
      state: durable.state,
    };
    exactOwners.set(preparationId, owner);
    if (owner.state === "committed") installExactOwner(owner);
    return owner;
  }

  function observedTerminal(owner: ExactOwner): ExactImageTerminalResult {
    if (owner.state === "committed") installExactOwner(owner);
    return Object.freeze({ outcome: owner.state === "open" ? "unknown" : owner.state });
  }

  function commitExactImage(preparationId: string): ExactImageTerminalResult {
    const owner = exactOwners.get(preparationId) ?? reopenExactOwner(preparationId);
    if (owner !== undefined && owner.state !== "open") {
      return observedTerminal(owner);
    }
    if (owner !== undefined && installedExactImage !== owner.base) {
      throw new ModuleBrokerConfigurationRefusal("stale-exact-image-preparation", {
        imageId: owner.imageId,
        preparationId,
      });
    }
    const result = preparationLedger.terminate(preparationId, "commit");
    if (owner !== undefined) {
      owner.state = result.outcome === "unknown" ? "open" : result.outcome;
      // A peer broker may have made the durable transition. Every local
      // observation path installs this broker's already-bound basis before
      // it returns the shared committed terminal.
      return observedTerminal(owner);
    }
    return Object.freeze({ outcome: result.outcome });
  }

  function abortExactImage(preparationId: string): ExactImageTerminalResult {
    const owner = exactOwners.get(preparationId) ?? reopenExactOwner(preparationId);
    if (owner !== undefined && owner.state !== "open") return observedTerminal(owner);
    const result = preparationLedger.terminate(preparationId, "abort");
    if (owner !== undefined) {
      owner.state = result.outcome === "unknown" ? "open" : result.outcome;
      return observedTerminal(owner);
    }
    return Object.freeze({ outcome: result.outcome });
  }

  const control: ModuleBrokerControl = Object.freeze({
    admitTable(table, attributionValue) {
      const attribution = currentAttribution(attributionValue);
      if (
        table === null ||
        typeof table !== "object" ||
        typeof table.tableId !== "string" ||
        table.tableId.length === 0 ||
        typeof table.compilerProjectId !== "string" ||
        table.compilerProjectId.length === 0 ||
        typeof table.importer !== "string" ||
        table.importer.length === 0 ||
        typeof table.importerIdentity !== "string" ||
        table.importerIdentity.length === 0 ||
        !Array.isArray(table.entries)
      )
        throw new ModuleDeliveryRefusal("shape", attribution);
      const entries = new Map<string, AdmittedDynamicImportTarget>();
      for (const entry of table.entries) {
        try {
          if (
            entry === null ||
            typeof entry !== "object" ||
            typeof entry.authoredSpecifier !== "string" ||
            entry.authoredSpecifier.length === 0 ||
            entries.has(entry.authoredSpecifier) ||
            entry.target === null ||
            typeof entry.target !== "object" ||
            (entry.target.kind !== "module" && entry.target.kind !== "project-namespace")
          )
            throw new Error("invalid-entry");
          let target: AdmittedDynamicImportTarget;
          if (entry.target.kind === "module") {
            const ref = ownModuleRef(entry.target.ref, attribution);
            if (ref.kind !== "authored-dynamic") throw new Error("invalid-module-kind");
            target = Object.freeze({ kind: "module", ref });
          } else {
            if (
              typeof entry.target.namespaceId !== "string" ||
              entry.target.namespaceId.length === 0
            ) {
              throw new Error("invalid-namespace");
            }
            target = Object.freeze({
              kind: "project-namespace",
              namespaceId: entry.target.namespaceId,
            });
          }
          entries.set(entry.authoredSpecifier, target);
        } catch {
          throw new ModuleDeliveryRefusal("shape", attribution);
        }
      }
      const existing = tables.get(table.tableId);
      if (existing !== undefined) {
        const same =
          existing.compilerProjectId === table.compilerProjectId &&
          existing.importer === table.importer &&
          existing.importerIdentity === table.importerIdentity &&
          existing.entries.size === entries.size &&
          [...entries].every(([specifier, target]) => {
            const prior = existing.entries.get(specifier);
            return target.kind === "project-namespace"
              ? prior?.kind === "project-namespace" && prior.namespaceId === target.namespaceId
              : prior?.kind === "module" &&
                  prior.ref.url === target.ref.url &&
                  prior.ref.hash === target.ref.hash &&
                  prior.ref.kind === target.ref.kind;
          });
        if (!same) throw new ModuleDeliveryRefusal("shape", attribution);
        // Retained authored code still refers to this table and its original delivery image.
        return;
      }
      tables.set(
        table.tableId,
        Object.freeze({
          compilerProjectId: table.compilerProjectId,
          importer: table.importer,
          importerIdentity: table.importerIdentity,
          attribution,
          entries,
        }),
      );
    },
    prepareExactImage,
    commitExactImage,
    abortExactImage,
    installedExactImage() {
      return installedExactImage;
    },
    patchCostHandoff(input) {
      const attribution = currentAttribution();
      return Object.freeze({
        exactSuccessor: publicCost(uniqueCost(input.exactSuccessor, attribution), budget),
        deltas: publicCost(uniqueCost(input.deltas, attribution), budget),
      });
    },
    preparePatch(input) {
      let imageId: unknown;
      let rawExactSuccessor: unknown;
      let rawDeltas: unknown;
      let recreatesClassScope: unknown;
      try {
        if (input === null || typeof input !== "object") throw new Error("not-object");
        imageId = input.imageId;
        rawExactSuccessor = input.exactSuccessor;
        rawDeltas = input.deltas;
        recreatesClassScope = input.recreatesClassScope;
      } catch {
        throw new ModuleBrokerConfigurationRefusal("patch-preparation-missing-or-invalid");
      }
      if (
        typeof imageId !== "string" ||
        imageId.length === 0 ||
        !Array.isArray(rawExactSuccessor) ||
        !Array.isArray(rawDeltas) ||
        (recreatesClassScope !== undefined && recreatesClassScope !== true)
      )
        throw new ModuleBrokerConfigurationRefusal("patch-preparation-missing-or-invalid");
      const attribution = Object.freeze({ imageId });
      // Detach the complete caller-owned descriptor graph before any cost or
      // durable work. Everything after this point reads only frozen scalars,
      // arrays and refs owned by the broker.
      const exactSuccessor = ownModuleRefs(rawExactSuccessor, attribution);
      const deltas = ownModuleRefs(rawDeltas, attribution);
      const exactPreflight = preflightExactImage({
        preparationId: `patch:${(patchPreparationSequence += 1)}:${imageId}`,
        imageId,
        refs: exactSuccessor,
        context: "exact-successor",
      });
      const exactCost = exactPreflight.cost;
      const deltaCost = uniqueCost(deltas, attribution);
      const additions = incrementalCost(deltas, attribution);
      const nextRetained = addCost(retained, additions.cost);
      const deltaFits = limitingDimension(nextRetained) === undefined;
      // Per-patch economics compare retained memory, and only emitted
      // bytes price it. A record count cannot: the cold image is library refs plus ONE merged
      // module, so a 4-slot delta "outnumbers" a runtime-sized image and every such edit would
      // reload and drop page state. Record growth is bounded by the retained budget above.
      const deltaNoGreater =
        budget.mode === "count-only" || deltaCost.emittedUtf8Bytes <= exactCost.emittedUtf8Bytes;
      // A recreated class scope mints a new class while signals may hold instances of the old
      // one; no value crosses a reload, so the cost comparison cannot choose a delta.
      const disposition =
        recreatesClassScope !== true && deltaFits && deltaNoGreater ? "delta" : "exact-reload";
      const costs = Object.freeze({
        exactSuccessor: exactPreflight.publicCost,
        deltas: publicCost(deltaCost, budget),
      });
      // This is the first durable side effect. All estimator, shape, budget,
      // retained-cost and policy comparisons above have already succeeded.
      const exactImage = openExactImage(exactPreflight);
      const owner = Symbol(imageId);
      if (disposition === "delta") {
        for (const addition of additions.refs) {
          patchReservations.set(addition.ref.url, {
            owner,
            imageId,
            ref: addition.ref,
            cost: addition.cost,
            consumed: false,
          });
        }
        retained = nextRetained;
      }
      let state: "open" | "committed" | "aborted" = "open";
      const releaseUnused = (): void => {
        for (const [url, reservation] of patchReservations) {
          if (reservation.owner !== owner || reservation.consumed) continue;
          patchReservations.delete(url);
          retained = subtractCost(retained, reservation.cost);
        }
      };
      return Object.freeze({
        disposition,
        costs,
        commit() {
          if (state !== "open") return;
          releaseUnused();
          const terminal = exactImage.commit();
          if (terminal.outcome !== "committed") {
            throw new ModuleBrokerConfigurationRefusal("exact-image-preparation-nonterminal", {
              imageId,
              preparationId: exactImage.preparationId,
              outcome: terminal.outcome,
            });
          }
          state = "committed";
          return terminal;
        },
        abort() {
          if (state !== "open") return;
          releaseUnused();
          const terminal = exactImage.abort();
          if (terminal.outcome !== "aborted") {
            throw new ModuleBrokerConfigurationRefusal("exact-image-preparation-nonterminal", {
              imageId,
              preparationId: exactImage.preparationId,
              outcome: terminal.outcome,
            });
          }
          state = "aborted";
          return terminal;
        },
      });
    },
  });
  return Object.freeze({ broker, control });
}

/** Production composition keeps native import private to this module. */
export function createProductionModuleBroker(options: {
  readonly budget: ModuleBudget;
  readonly estimate: ModuleCostEstimator;
  readonly resolveProjectNamespace: (namespaceId: string) => () => unknown;
  readonly preparationLedger: ModulePreparationLedger;
  readonly refused?: (refusal: AuthoredImportTargetRefusal) => void;
}): ModuleBrokerCore {
  return createModuleBroker({
    ...options,
    nativeImport: (url) => import(url),
  });
}
