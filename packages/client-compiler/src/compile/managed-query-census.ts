/**
 * Turn an injected Router-query census into per-slot emit plans.
 *
 * Plans carry exact printed uses. The emitter never invents a managed read
 * from source shape, spelling, source-order zip, or import resolution.
 * Missing projection or an owner without a client declaration refuses.
 * Ordinary unclassified query uses stay ordinary when no census is injected.
 */
import { isProxy } from "node:util/types";
import type { NativeRouterQueryRecord, SlotId } from "@karst/atlas";

import { ClientCompileError } from "./contracts";
import type {
  EmitRevisionInput,
  ManagedQueryBindingId,
  ManagedQueryReadPlan,
  NativeQueryComputationKind,
  NativeQueryUseSite,
  NativeRouterQueryCensusInput,
  PrintedAuthoredUseRecord,
} from "./contracts";

const COMPUTATION_KINDS = new Set<NativeQueryComputationKind>([
  "createMemo",
  "createProjection",
  "createOptimistic",
  "createOptimisticStore",
  "direct",
]);

function freeze<T extends object>(value: T): T {
  return Object.freeze(value);
}

function freezeList<T extends object>(items: readonly T[]): readonly T[] {
  return Object.freeze(items.map((item) => freeze({ ...item })));
}

class ManagedQueryCensusAdmissionError extends Error {
  readonly code = "KST_QUERY_CAPABILITY_INVALID" as const;
  readonly fault = "system" as const;
  readonly params: Readonly<{ reason: "malformed-admission"; queryId?: string }>;
  readonly repair: Readonly<{
    id: "report-system-fault";
    params: Readonly<{ reason: "malformed-admission"; queryId?: string }>;
  }>;
  readonly slot?: SlotId;
  readonly phase?: ClientCompileError["phase"];

  constructor(
    detail: string,
    queryId?: string,
    cause?: unknown,
    context?: Readonly<{ slot: SlotId; phase: ClientCompileError["phase"] }>,
  ) {
    super(
      `KST_QUERY_CAPABILITY_INVALID: managed Router query runtime/projection capability refused: ${detail}`,
      cause === undefined ? undefined : { cause },
    );
    this.name = "ManagedQueryCensusAdmissionError";
    this.params = freeze({
      reason: "malformed-admission" as const,
      ...(queryId === undefined ? {} : { queryId }),
    });
    this.repair = freeze({ id: "report-system-fault" as const, params: this.params });
    this.slot = context?.slot;
    this.phase = context?.phase;
  }
}

function malformedCensus(
  detail: string,
  queryId?: string,
  cause?: unknown,
  context?: Readonly<{ slot: SlotId; phase: ClientCompileError["phase"] }>,
): never {
  throw new ManagedQueryCensusAdmissionError(detail, queryId, cause, context);
}

function ownClosedRecordValues(
  value: unknown,
  expected: readonly string[],
): Readonly<Record<string, unknown>> | null {
  if (value === null || typeof value !== "object" || isProxy(value)) return null;
  let prototype: object | null;
  let ownKeys: readonly PropertyKey[];
  try {
    if (Array.isArray(value)) return null;
    prototype = Object.getPrototypeOf(value);
    ownKeys = Reflect.ownKeys(value);
  } catch {
    return null;
  }
  if (prototype !== Object.prototype && prototype !== null) return null;
  if (ownKeys.length !== expected.length || ownKeys.some((key) => typeof key !== "string")) {
    return null;
  }
  const wanted = new Set(expected);
  const snapshot: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  for (const key of ownKeys as string[]) {
    if (!wanted.has(key)) return null;
    let descriptor: PropertyDescriptor | undefined;
    try {
      descriptor = Object.getOwnPropertyDescriptor(value, key);
    } catch {
      return null;
    }
    if (descriptor === undefined || !descriptor.enumerable || !("value" in descriptor)) return null;
    snapshot[key] = descriptor.value;
  }
  return snapshot;
}

function ownArrayValues(value: unknown): readonly unknown[] | null {
  if (value === null || typeof value !== "object" || isProxy(value)) return null;
  const descriptors = new Map<PropertyKey, PropertyDescriptor>();
  let ownKeys: readonly PropertyKey[];
  try {
    if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype) return null;
    ownKeys = Reflect.ownKeys(value);
  } catch {
    return null;
  }
  for (const key of ownKeys) {
    let descriptor: PropertyDescriptor | undefined;
    try {
      descriptor = Object.getOwnPropertyDescriptor(value, key);
    } catch {
      return null;
    }
    if (descriptor === undefined) return null;
    descriptors.set(key, descriptor);
  }
  const length = descriptors.get("length");
  if (
    length === undefined ||
    length.enumerable ||
    !("value" in length) ||
    !Number.isSafeInteger(length.value) ||
    length.value < 0
  )
    return null;
  const out: unknown[] = [];
  for (let index = 0; index < length.value; index += 1) {
    const descriptor = descriptors.get(String(index));
    if (descriptor === undefined || !descriptor.enumerable || !("value" in descriptor)) return null;
    out.push(descriptor.value);
  }
  const allowed = new Set(["length", ...out.map((_, index) => String(index))]);
  if ([...descriptors.keys()].some((key) => typeof key !== "string" || !allowed.has(key)))
    return null;
  return out;
}

function ownFrozenData(value: unknown, seen = new Set<object>()): unknown {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value !== "object" || isProxy(value) || seen.has(value)) {
    return malformedCensus("transport contract is not detached ordinary data");
  }
  seen.add(value);
  const array = ownArrayValues(value);
  if (array !== null) {
    const snapshot = Object.freeze(array.map((item) => ownFrozenData(item, seen)));
    seen.delete(value);
    return snapshot;
  }
  let keys: readonly PropertyKey[];
  let prototype: object | null;
  try {
    keys = Reflect.ownKeys(value);
    prototype = Object.getPrototypeOf(value);
  } catch (cause) {
    return malformedCensus("transport contract could not be snapshotted", undefined, cause);
  }
  if (
    (prototype !== Object.prototype && prototype !== null) ||
    keys.some((key) => typeof key !== "string")
  ) {
    return malformedCensus("transport contract is not an ordinary record");
  }
  const snapshot: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  for (const key of keys as string[]) {
    let descriptor: PropertyDescriptor | undefined;
    try {
      descriptor = Object.getOwnPropertyDescriptor(value, key);
    } catch (cause) {
      return malformedCensus("transport contract descriptor could not be read", undefined, cause);
    }
    if (descriptor === undefined || !descriptor.enumerable || !("value" in descriptor)) {
      return malformedCensus("transport contract contains an accessor or hidden field");
    }
    snapshot[key] = ownFrozenData(descriptor.value, seen);
  }
  seen.delete(value);
  return Object.freeze(snapshot);
}

function requiredRecord(
  value: unknown,
  keys: readonly string[],
  detail: string,
): Readonly<Record<string, unknown>> {
  return ownClosedRecordValues(value, keys) ?? malformedCensus(detail);
}

function requiredArray(value: unknown, detail: string): readonly unknown[] {
  return ownArrayValues(value) ?? malformedCensus(detail);
}

function snapshotCensus(input: unknown): NativeRouterQueryCensusInput {
  const root = requiredRecord(
    input,
    ["queries", "sources", "bindings", "uses"],
    "census shape is not closed",
  );
  const queries = requiredArray(root["queries"], "query roster is not an ordinary dense array").map(
    (value) => {
      const nested =
        value !== null &&
        typeof value === "object" &&
        Object.hasOwn(value, "declarationOccurrencePath");
      const row = requiredRecord(
        value,
        [
          "queryId",
          "queryVersion",
          "declarationId",
          "sourceServerReferenceId",
          "routerKey",
          "modulePath",
          "exportName",
          ...(nested ? ["declarationOccurrencePath"] : []),
        ],
        "query row shape is not closed",
      );
      return freeze({ ...row }) as unknown as NativeRouterQueryRecord;
    },
  );
  const sources = requiredArray(
    root["sources"],
    "source roster is not an ordinary dense array",
  ).map((value) => {
    const row = requiredRecord(
      value,
      ["serverReferenceId", "modulePath", "exportName"],
      "source row shape is not closed",
    );
    return freeze({ ...row }) as NativeRouterQueryCensusInput["sources"][number];
  });
  const bindings = requiredArray(
    root["bindings"],
    "binding roster is not an ordinary dense array",
  ).map((value) => {
    const row = requiredRecord(
      value,
      ["bindingId", "queryId", "references"],
      "binding row shape is not closed",
    );
    return freeze({
      bindingId: row["bindingId"],
      queryId: row["queryId"],
      references: Object.freeze(
        requiredArray(row["references"], "binding references are not an ordinary dense array"),
      ),
    }) as NativeRouterQueryCensusInput["bindings"][number];
  });
  const uses = requiredArray(root["uses"], "use roster is not an ordinary dense array").map(
    (value) => {
      const row = requiredRecord(
        value,
        [
          "queryUseSiteId",
          "ownerSlot",
          "bindingId",
          "invocation",
          "queryId",
          "queryVersion",
          "sourceServerReferenceId",
          "contract",
          "sourceUse",
          "printed",
        ],
        "use row shape is not closed",
      );
      const contract = requiredRecord(
        row["contract"],
        ["arguments", "result"],
        "use contract shape is not closed",
      );
      const sourceUse = requiredRecord(
        row["sourceUse"],
        ["path", "start", "end", "role", "occurrencePath"],
        "source-use shape is not closed",
      );
      const printed = requiredRecord(
        row["printed"],
        ["useSiteId", "role", "startLine", "startColumn", "endLine", "endColumn"],
        "printed-use shape is not closed",
      );
      return freeze({
        ...row,
        contract: freeze({
          arguments: ownFrozenData(contract["arguments"]),
          result: ownFrozenData(contract["result"]),
        }),
        sourceUse: freeze({ ...sourceUse }),
        printed: freeze({ ...printed }),
      }) as unknown as NativeQueryUseSite;
    },
  );
  return freeze({
    queries: Object.freeze(queries),
    sources: Object.freeze(sources),
    bindings: Object.freeze(bindings),
    uses: Object.freeze(uses),
  });
}

function isDenseArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value) && value.every((_item, index) => Object.hasOwn(value, index));
}

function compareBytewise(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function isPositiveSafeInteger(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 1;
}

function isNonWhitespaceIdentity(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && !/\s/u.test(value);
}

export type ManagedQueryBindingAuthority =
  | {
      readonly kind: "declaration";
      readonly span: string;
    }
  | {
      readonly kind: "import";
      readonly source: string;
      readonly imported: string;
      readonly local: string;
    }
  | {
      readonly kind: "module";
      readonly slot: SlotId;
    }
  | {
      /** A query declared by a direct statement of the owner component's body. */
      readonly kind: "local";
      readonly modulePath: string;
      readonly occurrencePath: string;
      readonly name: string;
    };

/**
 * Closed binding authority carried by the census. `decl:` names the exact
 * printed declaration-Identifier span in this isolated chunk. `import:`
 * names an exact source/imported/local import tuple. `module:` names the exact
 * same-file slot whose declaration is intentionally absent from the isolated
 * chunk. `local:` names a query declared by a direct statement of the owner
 * component's body, by module, NF occurrence and name.
 */
export function parseManagedQueryBindingId(
  bindingId: string,
): ManagedQueryBindingAuthority | undefined {
  const declaration = /^decl:([1-9]\d*):([1-9]\d*):([1-9]\d*):([1-9]\d*)$/u.exec(bindingId);
  if (declaration !== null) {
    const coordinates = declaration.slice(1).map(Number);
    if (!coordinates.every(isPositiveSafeInteger)) return undefined;
    const [startLine, startColumn, endLine, endColumn] = coordinates as [
      number,
      number,
      number,
      number,
    ];
    if (!posAtMost(startLine, startColumn, endLine, endColumn)) return undefined;
    if (startLine === endLine && startColumn === endColumn) return undefined;
    return { kind: "declaration", span: coordinates.join(":") };
  }
  const imported = /^import:([^:]+):([^:]+):([^:]+)$/u.exec(bindingId);
  if (imported !== null) {
    try {
      const source = decodeURIComponent(imported[1]!);
      const importedName = decodeURIComponent(imported[2]!);
      const local = decodeURIComponent(imported[3]!);
      if (
        source.length === 0 ||
        importedName.length === 0 ||
        local.length === 0 ||
        managedQueryImportBindingId({ source, imported: importedName, local }) !== bindingId
      ) {
        return undefined;
      }
      return { kind: "import", source, imported: importedName, local };
    } catch {
      return undefined;
    }
  }
  const module = /^module:([^#\s]+#[^#\s]+)$/u.exec(bindingId);
  if (module !== null) return { kind: "module", slot: module[1] as SlotId };
  const local = /^local:([^:\s]+):(root(?:\.(?:0|[1-9]\d*)){3}):([^:\s]+)$/u.exec(bindingId);
  if (local !== null) {
    try {
      const modulePath = decodeURIComponent(local[1]!);
      const name = decodeURIComponent(local[3]!);
      if (modulePath.length === 0 || name.length === 0) return undefined;
      const occurrencePath = local[2]!;
      if (
        managedQueryRecordBindingId({
          modulePath,
          exportName: name,
          declarationOccurrencePath: occurrencePath,
        }) !== bindingId
      ) {
        return undefined;
      }
      return { kind: "local", modulePath, occurrencePath, name };
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/** A component-body statement's NF path: `root.<statement>.<body slot>.<index>`. */
const COMPONENT_STATEMENT_PATH = /^root(?:\.(?:0|[1-9]\d*)){3}$/u;

/**
 * The binding a query record's uses name: its module binding, or for a declaration inside a
 * component the component local at its occurrence.
 */
function managedQueryRecordBindingId(
  query: Pick<NativeRouterQueryRecord, "modulePath" | "exportName" | "declarationOccurrencePath">,
): ManagedQueryBindingId {
  return query.declarationOccurrencePath === undefined
    ? managedQueryModuleBindingId(`${query.modulePath}#${query.exportName}` as SlotId)
    : `local:${encodeURIComponent(query.modulePath)}:${query.declarationOccurrencePath}:${encodeURIComponent(query.exportName)}`;
}

export function managedQueryDeclarationBindingId(
  span: Pick<PrintedAuthoredUseRecord, "startLine" | "startColumn" | "endLine" | "endColumn">,
): ManagedQueryBindingId {
  return `decl:${span.startLine}:${span.startColumn}:${span.endLine}:${span.endColumn}`;
}

export function managedQueryImportBindingId(binding: {
  readonly source: string;
  readonly imported: string;
  readonly local: string;
}): ManagedQueryBindingId {
  return `import:${encodeURIComponent(binding.source)}:${encodeURIComponent(binding.imported)}:${encodeURIComponent(binding.local)}`;
}

export function managedQueryModuleBindingId(slot: SlotId): ManagedQueryBindingId {
  return `module:${slot}`;
}

function printedSpanKey(printed: PrintedAuthoredUseRecord): string {
  return `${printed.startLine}:${printed.startColumn}:${printed.endLine}:${printed.endColumn}`;
}

function posAtMost(lineA: number, columnA: number, lineB: number, columnB: number): boolean {
  return lineA < lineB || (lineA === lineB && columnA <= columnB);
}

function admitPrinted(use: NativeQueryUseSite): PrintedAuthoredUseRecord {
  const printed = use.printed;
  if (printed === undefined || typeof printed !== "object") {
    throw new ClientCompileError(
      use.ownerSlot,
      "transform",
      `injected native Router query use ${JSON.stringify(use.queryUseSiteId)} has no printed use`,
    );
  }
  if (!isNonWhitespaceIdentity(printed.useSiteId)) {
    throw new ClientCompileError(
      use.ownerSlot,
      "transform",
      `injected native Router query use ${JSON.stringify(use.queryUseSiteId)} has an invalid printed useSiteId`,
    );
  }
  if (printed.useSiteId !== use.queryUseSiteId) {
    throw new ClientCompileError(
      use.ownerSlot,
      "transform",
      `injected native Router query use ${JSON.stringify(use.queryUseSiteId)} disagrees with printed useSiteId ${JSON.stringify(printed.useSiteId)}`,
    );
  }
  if (printed.role !== "call" && printed.role !== "value") {
    throw new ClientCompileError(
      use.ownerSlot,
      "transform",
      `injected native Router query use ${JSON.stringify(use.queryUseSiteId)} has unknown printed role`,
    );
  }
  if (
    !isPositiveSafeInteger(printed.startLine) ||
    !isPositiveSafeInteger(printed.startColumn) ||
    !isPositiveSafeInteger(printed.endLine) ||
    !isPositiveSafeInteger(printed.endColumn)
  ) {
    throw new ClientCompileError(
      use.ownerSlot,
      "transform",
      `injected native Router query use ${JSON.stringify(use.queryUseSiteId)} has invalid printed coordinates`,
    );
  }
  if (printed.startLine === printed.endLine && printed.startColumn === printed.endColumn) {
    throw new ClientCompileError(
      use.ownerSlot,
      "transform",
      `injected native Router query use ${JSON.stringify(use.queryUseSiteId)} has an empty printed span`,
    );
  }
  if (!posAtMost(printed.startLine, printed.startColumn, printed.endLine, printed.endColumn)) {
    throw new ClientCompileError(
      use.ownerSlot,
      "transform",
      `injected native Router query use ${JSON.stringify(use.queryUseSiteId)} has inverted printed coordinates`,
    );
  }
  return freeze({
    useSiteId: printed.useSiteId,
    role: printed.role,
    startLine: printed.startLine,
    startColumn: printed.startColumn,
    endLine: printed.endLine,
    endColumn: printed.endColumn,
  });
}

function admitSourceUse(use: NativeQueryUseSite): NativeQueryUseSite["sourceUse"] {
  const source = use.sourceUse;
  if (
    source === undefined ||
    typeof source !== "object" ||
    !isNonWhitespaceIdentity(source.path) ||
    !Number.isSafeInteger(source.start) ||
    source.start < 0 ||
    !Number.isSafeInteger(source.end) ||
    source.end <= source.start ||
    (source.role !== "call" && source.role !== "value") ||
    !/^root(?:\.(?:0|[1-9]\d*))+$/u.test(source.occurrencePath)
  ) {
    throw new ClientCompileError(
      use.ownerSlot,
      "transform",
      `injected native Router query use ${JSON.stringify(use.queryUseSiteId)} has malformed source-use authority`,
    );
  }
  return freeze({
    path: source.path,
    start: source.start,
    end: source.end,
    role: source.role,
    occurrencePath: source.occurrencePath,
  });
}

function validateCensus(input: NativeRouterQueryCensusInput): NativeRouterQueryCensusInput {
  if (
    !isDenseArray(input.queries) ||
    !isDenseArray(input.sources) ||
    !isDenseArray(input.bindings) ||
    !isDenseArray(input.uses)
  ) {
    throw new ClientCompileError(
      "<project>",
      "transform",
      "injected native Router query census is not dense",
    );
  }
  const queriesById = new Map<string, NativeRouterQueryRecord>();
  const sourceIds = new Set<string>();
  for (const source of input.sources) {
    if (
      source === undefined ||
      typeof source !== "object" ||
      !isNonWhitespaceIdentity(source.serverReferenceId) ||
      !isNonWhitespaceIdentity(source.modulePath) ||
      !isNonWhitespaceIdentity(source.exportName) ||
      sourceIds.has(source.serverReferenceId)
    )
      throw new ClientCompileError(
        "<project>",
        "transform",
        "injected native Router query source roster is malformed or duplicated",
      );
    sourceIds.add(source.serverReferenceId);
  }
  for (const query of input.queries) {
    if (
      query === undefined ||
      typeof query !== "object" ||
      !isNonWhitespaceIdentity(query.queryId) ||
      !isNonWhitespaceIdentity(query.queryVersion) ||
      !isNonWhitespaceIdentity(query.declarationId) ||
      !isNonWhitespaceIdentity(query.sourceServerReferenceId) ||
      typeof query.routerKey !== "string" ||
      query.routerKey.length === 0 ||
      !isNonWhitespaceIdentity(query.modulePath) ||
      !isNonWhitespaceIdentity(query.exportName) ||
      (query.declarationOccurrencePath !== undefined &&
        !COMPONENT_STATEMENT_PATH.test(query.declarationOccurrencePath))
    ) {
      throw new ClientCompileError(
        "<project>",
        "transform",
        "injected native Router query projection is missing identity",
      );
    }
    if (!sourceIds.has(query.sourceServerReferenceId)) {
      throw new ClientCompileError(
        "<project>",
        "transform",
        `injected native Router query projection ${JSON.stringify(query.queryId)} has no exact source roster row`,
      );
    }
    if (queriesById.has(query.queryId)) {
      throw new ClientCompileError(
        "<project>",
        "transform",
        `injected native Router query projection ${JSON.stringify(query.queryId)} is duplicated`,
      );
    }
    queriesById.set(query.queryId, query);
  }
  const referencedSourceIds = new Set(input.queries.map((query) => query.sourceServerReferenceId));
  for (const source of input.sources) {
    if (!referencedSourceIds.has(source.serverReferenceId)) {
      throw new ClientCompileError(
        "<project>",
        "transform",
        `injected native Router query source ${JSON.stringify(source.serverReferenceId)} is absent from the complete query roster`,
      );
    }
  }
  const useIds = new Set<string>();
  const spans = new Set<string>();
  for (const use of input.uses) {
    if (
      use === undefined ||
      typeof use !== "object" ||
      !isNonWhitespaceIdentity(use.queryUseSiteId)
    ) {
      throw new ClientCompileError(
        "<project>",
        "transform",
        "injected native Router query use is missing identity",
      );
    }
    if (useIds.has(use.queryUseSiteId)) {
      throw new ClientCompileError(
        "<project>",
        "transform",
        `injected native Router query use ${JSON.stringify(use.queryUseSiteId)} is duplicated`,
      );
    }
    useIds.add(use.queryUseSiteId);
    if (!isNonWhitespaceIdentity(use.ownerSlot) || !use.ownerSlot.includes("#")) {
      throw new ClientCompileError(
        "<project>",
        "transform",
        `injected native Router query use ${JSON.stringify(use.queryUseSiteId)} has no component owner slot`,
      );
    }
    if (parseManagedQueryBindingId(use.bindingId) === undefined) {
      throw new ClientCompileError(
        use.ownerSlot,
        "transform",
        `injected native Router query use ${JSON.stringify(use.queryUseSiteId)} has malformed binding authority ${JSON.stringify(use.bindingId)}`,
      );
    }
    if (!COMPUTATION_KINDS.has(use.invocation)) {
      throw new ClientCompileError(
        use.ownerSlot,
        "transform",
        `injected native Router query use ${JSON.stringify(use.queryUseSiteId)} has unknown invocation`,
      );
    }
    if (!isNonWhitespaceIdentity(use.queryId) || !isNonWhitespaceIdentity(use.queryVersion)) {
      throw new ClientCompileError(
        use.ownerSlot,
        "transform",
        `injected native Router query use ${JSON.stringify(use.queryUseSiteId)} has invalid query identity`,
      );
    }
    const printed = admitPrinted(use);
    const sourceUse = admitSourceUse(use);
    if (sourceUse.role !== printed.role) {
      throw new ClientCompileError(
        use.ownerSlot,
        "transform",
        `injected native Router query use ${JSON.stringify(use.queryUseSiteId)} disagrees with source-use role`,
      );
    }
    const spanKey = `${use.ownerSlot}\0${printedSpanKey(printed)}`;
    if (spans.has(spanKey)) {
      throw new ClientCompileError(
        use.ownerSlot,
        "transform",
        `injected native Router query use ${JSON.stringify(use.queryUseSiteId)} duplicates a printed span`,
      );
    }
    spans.add(spanKey);
    const query = queriesById.get(use.queryId);
    if (query === undefined) {
      throw new ClientCompileError(
        use.ownerSlot,
        "transform",
        `injected native Router query use ${JSON.stringify(use.queryUseSiteId)} names missing projection ${JSON.stringify(use.queryId)}`,
      );
    }
    if (use.queryVersion !== query.queryVersion) {
      throw new ClientCompileError(
        use.ownerSlot,
        "transform",
        `injected native Router query use ${JSON.stringify(use.queryUseSiteId)} disagrees with projection version`,
      );
    }
    if (
      !isNonWhitespaceIdentity(use.sourceServerReferenceId) ||
      use.sourceServerReferenceId !== query.sourceServerReferenceId
    ) {
      throw new ClientCompileError(
        use.ownerSlot,
        "transform",
        `injected native Router query use ${JSON.stringify(use.queryUseSiteId)} disagrees with its source server reference`,
      );
    }
    if (
      use.contract === undefined ||
      typeof use.contract !== "object" ||
      use.contract.arguments === undefined ||
      use.contract.result === undefined
    ) {
      throw new ClientCompileError(
        use.ownerSlot,
        "transform",
        `injected native Router query use ${JSON.stringify(use.queryUseSiteId)} has no exact transport contract`,
      );
    }
  }
  const rosterRefs = new Set<string>();
  const rosterBindings = new Set<string>();
  const projectionBindings = new Set<string>();
  for (const binding of input.bindings) {
    const query = queriesById.get(binding.queryId);
    const expectedProjectionBinding =
      query === undefined ? undefined : managedQueryRecordBindingId(query);
    if (
      binding === undefined ||
      typeof binding !== "object" ||
      parseManagedQueryBindingId(binding.bindingId) === undefined ||
      !isNonWhitespaceIdentity(binding.queryId) ||
      !isDenseArray(binding.references) ||
      query === undefined ||
      (binding.references.length === 0 && binding.bindingId !== expectedProjectionBinding) ||
      rosterBindings.has(binding.bindingId)
    ) {
      throw new ClientCompileError(
        "<project>",
        "transform",
        "injected native Router query binding roster is malformed or duplicated",
      );
    }
    rosterBindings.add(binding.bindingId);
    if (binding.bindingId === expectedProjectionBinding) {
      projectionBindings.add(binding.queryId);
    }
    for (const reference of binding.references) {
      if (!isNonWhitespaceIdentity(reference) || rosterRefs.has(reference)) {
        throw new ClientCompileError(
          "<project>",
          "transform",
          "injected native Router query binding roster duplicates a reference",
        );
      }
      rosterRefs.add(reference);
      const use = input.uses.find((row) => row.queryUseSiteId === reference);
      if (
        use === undefined ||
        use.bindingId !== binding.bindingId ||
        use.queryId !== binding.queryId
      ) {
        throw new ClientCompileError(
          "<project>",
          "transform",
          "injected native Router query binding roster disagrees with a reference",
        );
      }
    }
  }
  for (const query of input.queries) {
    if (!projectionBindings.has(query.queryId)) {
      throw new ClientCompileError(
        "<project>",
        "transform",
        `injected native Router query projection ${JSON.stringify(query.queryId)} has no complete binding-reference roster`,
      );
    }
  }
  for (const use of input.uses) {
    if (!rosterRefs.has(use.queryUseSiteId)) {
      throw new ClientCompileError(
        use.ownerSlot,
        "transform",
        `injected native Router query use ${JSON.stringify(use.queryUseSiteId)} is absent from the complete binding roster`,
      );
    }
  }
  return freeze({
    queries: freezeList(input.queries),
    sources: freezeList(input.sources),
    bindings: Object.freeze(
      input.bindings.map((binding) =>
        freeze({
          bindingId: binding.bindingId,
          queryId: binding.queryId,
          references: Object.freeze([...binding.references]),
        }),
      ),
    ),
    uses: Object.freeze(
      input.uses.map((use) =>
        freeze({
          queryUseSiteId: use.queryUseSiteId,
          ownerSlot: use.ownerSlot,
          bindingId: use.bindingId,
          invocation: use.invocation,
          queryId: use.queryId,
          queryVersion: use.queryVersion,
          sourceServerReferenceId: use.sourceServerReferenceId,
          contract: freeze({
            arguments: use.contract.arguments,
            result: use.contract.result,
          }),
          sourceUse: admitSourceUse(use),
          printed: admitPrinted(use),
        }),
      ),
    ),
  });
}

function admitCensus(input: NativeRouterQueryCensusInput): NativeRouterQueryCensusInput {
  const snapshot = snapshotCensus(input);
  try {
    return validateCensus(snapshot);
  } catch (cause) {
    if (cause instanceof ManagedQueryCensusAdmissionError) throw cause;
    if (cause instanceof ClientCompileError) {
      return malformedCensus(
        cause.message.replace(/^KST_CLIENT_COMPILE_FAILED: /u, ""),
        undefined,
        cause,
        {
          slot: cause.slot,
          phase: cause.phase,
        },
      );
    }
    return malformedCensus("census admission failed unexpectedly", undefined, cause);
  }
}

export function planManagedQueryReads(census: NativeRouterQueryCensusInput): {
  readonly census: NativeRouterQueryCensusInput;
  readonly plans: readonly ManagedQueryReadPlan[];
} {
  const admitted = admitCensus(census);
  const queriesById = new Map(admitted.queries.map((query) => [query.queryId, query]));
  const plans: ManagedQueryReadPlan[] = [];
  for (const use of admitted.uses) {
    const query = queriesById.get(use.queryId);
    if (query === undefined) {
      throw new ClientCompileError(
        use.ownerSlot,
        "transform",
        `injected native Router query use ${JSON.stringify(use.queryUseSiteId)} names missing projection ${JSON.stringify(use.queryId)}`,
      );
    }
    plans.push(
      freeze({
        ownerSlot: use.ownerSlot,
        bindingId: use.bindingId,
        queryUseSiteId: use.queryUseSiteId,
        invocation: use.invocation,
        queryId: query.queryId,
        contract: use.contract,
        sourceUse: use.sourceUse,
        printed: use.printed,
      }),
    );
  }
  plans.sort(
    (left, right) =>
      compareBytewise(left.ownerSlot, right.ownerSlot) ||
      left.printed.startLine - right.printed.startLine ||
      left.printed.startColumn - right.printed.startColumn ||
      compareBytewise(left.queryUseSiteId, right.queryUseSiteId),
  );
  return {
    census: admitted,
    plans: Object.freeze(plans),
  };
}

export function offsetManagedQueryReadPlan(
  plan: ManagedQueryReadPlan,
  lineOffset: number,
): ManagedQueryReadPlan {
  if (lineOffset === 0) return plan;
  const authority = parseManagedQueryBindingId(plan.bindingId);
  const bindingId =
    authority?.kind === "declaration"
      ? managedQueryDeclarationBindingId({
          startLine: Number(authority.span.split(":")[0]!) + lineOffset,
          startColumn: Number(authority.span.split(":")[1]!),
          endLine: Number(authority.span.split(":")[2]!) + lineOffset,
          endColumn: Number(authority.span.split(":")[3]!),
        })
      : plan.bindingId;
  return freeze({
    ...plan,
    bindingId,
    printed: freeze({
      ...plan.printed,
      startLine: plan.printed.startLine + lineOffset,
      endLine: plan.printed.endLine + lineOffset,
    }),
  });
}

/** Cold/delta: every planned owner must be an entry declaration. */
export function assertManagedQueryReadsForRevision(
  input: Pick<EmitRevisionInput, "declarations" | "managedQueryReads">,
): void {
  if (input.managedQueryReads === undefined) return;
  const entrySlots = new Set(
    input.declarations
      .filter((decl) => decl.placement !== "scope" && decl.placement !== "initializer")
      .map((decl) => decl.def),
  );
  for (const plan of input.managedQueryReads) {
    if (!entrySlots.has(plan.ownerSlot)) {
      throw new ClientCompileError(
        plan.ownerSlot,
        "transform",
        `injected native Router query use ${JSON.stringify(plan.queryUseSiteId)} has no client declaration`,
      );
    }
  }
}
