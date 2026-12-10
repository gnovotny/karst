import { hashCanonicalId } from "@karst/crypto";
import { workCount } from "@karst/crypto/work";

import {
  analyzeClosure,
  canonicalClosureOccurrenceKey,
  type AnalyzeClosureInput,
  type ClosureAnalysisResult,
  type ClosureLexicalEnvironment,
} from "./closure-analysis";
import {
  decodeClosurePartTable,
  encodeClosurePartTable,
  isClosurePartValue,
} from "./closure-analysis-part";
import { isImmutableNfNode, isIssuedContentAddressedNode } from "./content-address";
import {
  canonicalDeclKey,
  moduleDeclRecords,
  type DeclIndex,
  type DeclKey,
  type DeclNode,
  type DeclRecord,
  type SolidPrimitiveImportFacts,
} from "./decl-index";

type IndexField = "locals" | "imports" | "moduleExports";
type NameField = "isCapabilityNamespace" | "isProjectedAmbientName" | "isResolvedImportLocal";
type ArgumentField =
  | "retainedSourceReferenceDisposition"
  | "isNativeRouterQueryTarget"
  | "isNativeRouterActionTarget"
  | "isNativeRouterActionInvokerTarget";

/** One input an analysis read, with the answer it got. */
type Read =
  | { readonly kind: "decl"; readonly key: DeclKey; readonly record: DeclRecord | undefined }
  | {
      readonly kind: "module";
      readonly field: IndexField;
      readonly path: string;
      readonly present: boolean;
    }
  | {
      readonly kind: "entry";
      readonly field: IndexField;
      readonly path: string;
      readonly name: string;
      readonly target: string | undefined;
    }
  | {
      readonly kind: "entries";
      readonly field: IndexField;
      readonly path: string;
      readonly content: string;
    }
  | {
      readonly kind: "name";
      readonly field: NameField;
      readonly name: string;
      readonly answer: boolean;
    }
  | {
      readonly kind: "argument";
      readonly field: ArgumentField;
      readonly argument: unknown;
      readonly answer: unknown;
    }
  | { readonly kind: "import-module"; readonly path: string; readonly present: boolean }
  | {
      readonly kind: "import-name";
      readonly path: string;
      readonly name: string;
      readonly answer: boolean;
    }
  | { readonly kind: "solid"; readonly path: string | undefined; readonly content: string }
  | { readonly kind: "field"; readonly field: string; readonly present: boolean }
  | { readonly kind: "fields"; readonly present: string };

interface Entry {
  readonly reads: readonly Read[];
  readonly result: ClosureAnalysisResult;
}

const NAME_FIELDS: readonly NameField[] = [
  "isCapabilityNamespace",
  "isProjectedAmbientName",
  "isResolvedImportLocal",
];
const ARGUMENT_FIELDS: readonly ArgumentField[] = [
  "retainedSourceReferenceDisposition",
  "isNativeRouterQueryTarget",
  "isNativeRouterActionTarget",
  "isNativeRouterActionInvokerTarget",
];
/** Every environment field the analysis reads; an environment with another field is not memoized. */
const KNOWN_FIELDS: ReadonlySet<string> = new Set([
  "declIndex",
  "handlerSite",
  "templateBindings",
  "isResolvedImportLocalByModule",
  "solidPrimitiveImportFacts",
  "solidPrimitiveImportFactsByModule",
  ...NAME_FIELDS,
  ...ARGUMENT_FIELDS,
]);

/** The environment's fields that hold a value, as a whole-environment read sees them. */
const presentFields = (environment: object): string =>
  Object.keys(environment)
    .filter((field) => (environment as Record<string, unknown>)[field] !== undefined)
    .sort()
    .join(" ");

/** Entries kept per occurrence and site: one per caller whose facts give different answers. */
const ENTRIES_PER_KEY = 4;

/**
 * Analyses by the owner declaration's immutable NF node, then by occurrence, placement and site.
 * An entry holds while every read it recorded reads the same.
 */
let ANALYSES = new WeakMap<DeclNode, Map<string, Entry[]>>();

const keyText = (key: DeclKey | undefined): string | undefined =>
  key === undefined ? undefined : canonicalDeclKey(key);

function namesContent(map: ReadonlyMap<string, DeclKey> | undefined): string {
  if (map === undefined) return "";
  let text = "\u0001";
  for (const [name, key] of map) text += `${name}\0${canonicalDeclKey(key)}\n`;
  return text;
}

const SOLID_CONTENT = new WeakMap<SolidPrimitiveImportFacts, string>();

function solidContent(facts: SolidPrimitiveImportFacts | undefined): string {
  if (facts === undefined) return "";
  let text = SOLID_CONTENT.get(facts);
  if (text === undefined) {
    text = JSON.stringify([
      [...facts.namespaceLocals].sort(),
      [...facts.exportOfLocal].sort(([left], [right]) => (left < right ? -1 : 1)),
    ]);
    SOLID_CONTENT.set(facts, text);
  }
  return text;
}

/** Records are immutable; two are the same read when every field is, the key by spelling. */
function sameRecord(left: DeclRecord | undefined, right: DeclRecord | undefined): boolean {
  if (left === right) return true;
  if (left === undefined || right === undefined) return false;
  const fields = Object.keys(left) as (keyof DeclRecord)[];
  if (fields.length !== Object.keys(right).length) return false;
  for (const field of fields) {
    if (field === "key") {
      if (canonicalDeclKey(left.key) !== canonicalDeclKey(right.key)) return false;
    } else if (left[field] !== right[field]) {
      return false;
    }
  }
  return true;
}

function replays(read: Read, environment: ClosureLexicalEnvironment): boolean {
  const index = environment.declIndex;
  switch (read.kind) {
    case "decl":
      return sameRecord(index.decls.get(read.key), read.record);
    case "module":
      return (index[read.field].get(read.path) !== undefined) === read.present;
    case "entry":
      return keyText(index[read.field].get(read.path)?.get(read.name)) === read.target;
    case "entries":
      return namesContent(index[read.field].get(read.path)) === read.content;
    case "name":
      return environment[read.field]?.(read.name) === read.answer;
    case "argument":
      return (
        (environment[read.field] as ((argument: unknown) => unknown) | undefined)?.(
          read.argument,
        ) === read.answer
      );
    case "import-module":
      return (
        (environment.isResolvedImportLocalByModule?.get(read.path) !== undefined) === read.present
      );
    case "import-name":
      return environment.isResolvedImportLocalByModule?.get(read.path)?.(read.name) === read.answer;
    case "field":
      return (
        ((environment as unknown as Record<string, unknown>)[read.field] !== undefined) ===
        read.present
      );
    case "fields":
      return presentFields(environment) === read.present;
    case "solid":
      return (
        solidContent(
          read.path === undefined
            ? environment.solidPrimitiveImportFacts
            : environment.solidPrimitiveImportFactsByModule?.get(read.path),
        ) === read.content
      );
  }
}

/**
 * A `decl` read as a stored part holds it: the declaration's content id and the record fields
 * neither the key nor the declaration gives. Both are absent when the read found no record.
 */
interface StoredDeclRead {
  readonly kind: "decl";
  readonly key: DeclKey;
  readonly id?: string;
  readonly fields?: Readonly<Record<string, unknown>>;
}
type StoredRead = Exclude<Read, { readonly kind: "decl" }> | StoredDeclRead;
interface StoredEntry {
  readonly reads: readonly StoredRead[];
  readonly result: ClosureAnalysisResult;
}

/** Record fields the index derives from the read's key, and the declaration, matched by its id. */
const DERIVED_RECORD_FIELDS: ReadonlySet<string> = new Set([
  "key",
  "ownerPath",
  "localName",
  "runtimeIdentity",
  "declaration",
]);

/**
 * A stored read replays when it reads the same. A stored `decl` read holds when the current record
 * declares an issued node with the stored content id and every other field is equal; only an
 * issued node's id names its content (a frozen copy may keep the id of the node it copies).
 */
function replaysStored(read: StoredRead, environment: ClosureLexicalEnvironment): boolean {
  if (read.kind !== "decl") return replays(read, environment);
  const record = environment.declIndex.decls.get(read.key);
  if (read.id === undefined) return record === undefined;
  if (
    record === undefined ||
    !isIssuedContentAddressedNode(record.declaration) ||
    record.declaration.id !== read.id
  )
    return false;
  const fields = read.fields!;
  let count = 0;
  for (const [field, value] of Object.entries(record)) {
    if (DERIVED_RECORD_FIELDS.has(field)) continue;
    count += 1;
    if (fields[field] !== value) return false;
  }
  return count === Object.keys(fields).length;
}

/** `entry` as a part stores it, or null when a read or the result cannot be stored. */
function storedEntryOf(entry: Entry): StoredEntry | null {
  const reads: StoredRead[] = [];
  for (const read of entry.reads) {
    if (read.kind !== "decl") {
      if (read.kind === "argument" && typeof read.answer === "object" && read.answer !== null)
        return null;
      reads.push(read);
      continue;
    }
    const { key, record } = read;
    if (record === undefined) {
      reads.push({ kind: "decl", key });
      continue;
    }
    const id = record.declaration.id;
    if (!isIssuedContentAddressedNode(record.declaration) || id === undefined) return null;
    const fields: Record<string, unknown> = {};
    for (const [field, value] of Object.entries(record))
      if (!DERIVED_RECORD_FIELDS.has(field)) fields[field] = value;
    reads.push({ kind: "decl", key, id, fields });
  }
  const stored: StoredEntry = { reads, result: entry.result };
  return isClosurePartValue(stored) ? stored : null;
}

/** Collects the reads of one analysis; a read it cannot name (a whole-map walk) taints it. */
class ReadLog {
  readonly reads = new Map<string, Read>();
  tainted = false;

  add(id: string, read: () => Read): void {
    if (!this.reads.has(id)) this.reads.set(id, read());
  }
}

/** A read-only map whose lookups the log records; any other use taints the analysis. */
abstract class LoggedMap<K, V> implements ReadonlyMap<K, V> {
  constructor(protected readonly log: ReadLog) {}
  abstract get(key: K): V | undefined;
  has(key: K): boolean {
    return this.get(key) !== undefined;
  }
  protected whole(): ReadonlyMap<K, V> {
    this.log.tainted = true;
    return this.target();
  }
  protected abstract target(): ReadonlyMap<K, V>;
  get size(): number {
    return this.whole().size;
  }
  forEach(callback: (value: V, key: K, map: ReadonlyMap<K, V>) => void, thisArg?: unknown): void {
    this.whole().forEach((value, key) => callback.call(thisArg, value, key, this));
  }
  entries(): MapIterator<[K, V]> {
    return this.whole().entries();
  }
  keys(): MapIterator<K> {
    return this.whole().keys();
  }
  values(): MapIterator<V> {
    return this.whole().values();
  }
  [Symbol.iterator](): MapIterator<[K, V]> {
    return this.whole().entries();
  }
}

class LoggedDecls extends LoggedMap<DeclKey, DeclRecord> {
  constructor(
    log: ReadLog,
    private readonly real: ReadonlyMap<DeclKey, DeclRecord>,
  ) {
    super(log);
  }
  protected target(): ReadonlyMap<DeclKey, DeclRecord> {
    return this.real;
  }
  get(key: DeclKey): DeclRecord | undefined {
    const record = this.real.get(key);
    // A declaration is compared by node: only a deeply immutable one keeps what was read of it.
    if (record !== undefined && !isImmutableNfNode(record.declaration)) this.log.tainted = true;
    this.log.add(`d${canonicalDeclKey(key)}`, () => ({
      kind: "decl",
      key: Object.freeze({ modulePath: key.modulePath, localName: key.localName }),
      record,
    }));
    return record;
  }
}

/** One module's names in an index field; walking every name records the module's whole content. */
class LoggedNames extends LoggedMap<string, DeclKey> {
  constructor(
    log: ReadLog,
    private readonly real: ReadonlyMap<string, DeclKey>,
    private readonly field: IndexField,
    private readonly path: string,
  ) {
    super(log);
  }
  protected target(): ReadonlyMap<string, DeclKey> {
    return this.real;
  }
  protected override whole(): ReadonlyMap<string, DeclKey> {
    const { field, path, real } = this;
    this.log.add(`a${field}\0${path}`, () => ({
      kind: "entries",
      field,
      path,
      content: namesContent(real),
    }));
    return real;
  }
  get(name: string): DeclKey | undefined {
    const key = this.real.get(name);
    const { field, path } = this;
    this.log.add(`e${field}\0${path}\0${name}`, () => ({
      kind: "entry",
      field,
      path,
      name,
      target: keyText(key),
    }));
    return key;
  }
}

class LoggedModules extends LoggedMap<string, ReadonlyMap<string, DeclKey>> {
  readonly #views = new Map<string, LoggedNames>();
  constructor(
    log: ReadLog,
    private readonly real: ReadonlyMap<string, ReadonlyMap<string, DeclKey>>,
    private readonly field: IndexField,
  ) {
    super(log);
  }
  protected target(): ReadonlyMap<string, ReadonlyMap<string, DeclKey>> {
    return this.real;
  }
  get(path: string): ReadonlyMap<string, DeclKey> | undefined {
    const names = this.real.get(path);
    const { field } = this;
    this.log.add(`m${field}\0${path}`, () => ({
      kind: "module",
      field,
      path,
      present: names !== undefined,
    }));
    if (names === undefined) return undefined;
    let view = this.#views.get(path);
    if (view === undefined) {
      view = new LoggedNames(this.log, names, field, path);
      this.#views.set(path, view);
    }
    return view;
  }
}

class LoggedImportPredicates extends LoggedMap<string, (name: string) => boolean> {
  readonly #views = new Map<string, (name: string) => boolean>();
  constructor(
    log: ReadLog,
    private readonly real: ReadonlyMap<string, (name: string) => boolean>,
  ) {
    super(log);
  }
  protected target(): ReadonlyMap<string, (name: string) => boolean> {
    return this.real;
  }
  get(path: string): ((name: string) => boolean) | undefined {
    const predicate = this.real.get(path);
    this.log.add(`p${path}`, () => ({
      kind: "import-module",
      path,
      present: predicate !== undefined,
    }));
    if (predicate === undefined) return undefined;
    let view = this.#views.get(path);
    if (view === undefined) {
      const log = this.log;
      view = (name) => {
        const answer = predicate(name);
        log.add(`n${path}\0${name}`, () => ({ kind: "import-name", path, name, answer }));
        return answer;
      };
      this.#views.set(path, view);
    }
    return view;
  }
}

class LoggedSolidFacts extends LoggedMap<string, SolidPrimitiveImportFacts> {
  constructor(
    log: ReadLog,
    private readonly real: ReadonlyMap<string, SolidPrimitiveImportFacts>,
  ) {
    super(log);
  }
  protected target(): ReadonlyMap<string, SolidPrimitiveImportFacts> {
    return this.real;
  }
  get(path: string): SolidPrimitiveImportFacts | undefined {
    const facts = this.real.get(path);
    this.log.add(`s${path}`, () => ({ kind: "solid", path, content: solidContent(facts) }));
    return facts;
  }
}

/** The environment with every read routed through `log`. */
function loggedEnvironment(
  environment: ClosureLexicalEnvironment,
  log: ReadLog,
): ClosureLexicalEnvironment {
  const index = environment.declIndex;
  const declIndex: DeclIndex = Object.freeze({
    decls: new LoggedDecls(log, index.decls),
    locals: new LoggedModules(log, index.locals, "locals"),
    imports: new LoggedModules(log, index.imports, "imports"),
    moduleExports: new LoggedModules(log, index.moduleExports, "moduleExports"),
  });
  const logged: Record<string, unknown> = { ...environment, declIndex };
  for (const field of NAME_FIELDS) {
    const predicate = environment[field];
    if (predicate === undefined) continue;
    logged[field] = (name: string): boolean => {
      const answer = predicate(name);
      log.add(`${field}\0${name}`, () => ({ kind: "name", field, name, answer }));
      return answer;
    };
  }
  for (const field of ARGUMENT_FIELDS) {
    const predicate = environment[field] as ((argument: unknown) => unknown) | undefined;
    if (predicate === undefined) continue;
    logged[field] = (argument: unknown): unknown => {
      const answer = predicate(argument);
      log.add(`${field}\0${JSON.stringify(argument)}`, () => ({
        kind: "argument",
        field,
        argument,
        answer,
      }));
      return answer;
    };
  }
  if (environment.isResolvedImportLocalByModule !== undefined) {
    logged.isResolvedImportLocalByModule = new LoggedImportPredicates(
      log,
      environment.isResolvedImportLocalByModule,
    );
  }
  if (environment.solidPrimitiveImportFacts !== undefined) {
    // Read as a whole by the analysis' binding resolution: recorded up front.
    const content = solidContent(environment.solidPrimitiveImportFacts);
    log.add("s", () => ({ kind: "solid", path: undefined, content }));
  }
  if (environment.solidPrimitiveImportFactsByModule !== undefined) {
    logged.solidPrimitiveImportFactsByModule = new LoggedSolidFacts(
      log,
      environment.solidPrimitiveImportFactsByModule,
    );
  }
  // Whether a field is set is itself a read: two callers may differ only in a fact one never sets.
  const field = (name: string | symbol): void => {
    if (typeof name !== "string") return;
    const present = logged[name] !== undefined;
    log.add(`f${name}`, () => ({ kind: "field", field: name, present }));
  };
  return new Proxy(Object.freeze(logged), {
    get(target, name) {
      field(name);
      return Reflect.get(target, name) as unknown;
    },
    has(target, name) {
      field(name);
      return Reflect.has(target, name);
    },
    ownKeys(target) {
      log.add("f*", () => ({ kind: "fields", present: presentFields(environment) }));
      return Reflect.ownKeys(target);
    },
  }) as unknown as ClosureLexicalEnvironment;
}

/**
 * One module's stored closure analyses: a part this process built from the memo, or one restored
 * from the analysis snapshot and read on the first lookup of one of the module's owners.
 */
export interface ClosureAnalysisPartV1 {
  readonly path: string;
  /** The content id of the module the part was built for. */
  readonly nfId: string;
  /** The content id of {@link bytes}. */
  readonly objectId: string;
  /** The snapshot's index row `[path, nfId, objectId, byteLength]`, kept with the part. */
  readonly row: readonly [string, string, string, number];
  /** A restored part reads and verifies its bytes here and throws when they are missing or damaged. */
  readonly bytes: Uint8Array;
}

const PART_CODEC = "closure-analysis-part/1";
const ENC = new TextEncoder();
const DEC = new TextDecoder("utf-8", { fatal: true });

/** Restored entries of one memo key that no lookup has used. */
interface RestoredKey {
  readonly ownerId: string;
  entries: readonly StoredEntry[];
}

/** Restored parts no lookup has read, by module path. */
let PENDING = new Map<string, ClosureAnalysisPartV1>();
/** The entries of the restored parts read, by module path, then memo key. */
let RESTORED = new Map<string, Map<string, RestoredKey>>();
/** Each in-process entry as a part stores it, or null when it cannot be stored. */
const STORED_FORMS = new WeakMap<Entry, StoredEntry | null>();
/** The last part of each module path, restored or built, and the module it was built for. */
let LAST = new Map<string, { readonly nfId: string; readonly part?: ClosureAnalysisPartV1 }>();
/** Module paths whose entries changed since their last part. */
let DIRTY = new Set<string>();

function storedFormOf(entry: Entry): StoredEntry | null {
  let stored = STORED_FORMS.get(entry);
  if (stored === undefined) STORED_FORMS.set(entry, (stored = storedEntryOf(entry)));
  return stored;
}

/** The restored entries of the module at `path`, reading its part on first use. */
function restoredAt(path: string): ReadonlyMap<string, RestoredKey> | undefined {
  const part = PENDING.get(path);
  if (part !== undefined) {
    PENDING.delete(path);
    RESTORED.set(path, decodedPart(part));
  }
  return RESTORED.get(path);
}

/**
 * A part's entries by memo key. Its bytes are hash-checked producer output; a part that cannot be
 * read or names another module is a miss, not an error.
 */
function decodedPart(part: ClosureAnalysisPartV1): Map<string, RestoredKey> {
  const keys = new Map<string, RestoredKey>();
  try {
    const [codec, path, owners] = decodeClosurePartTable(DEC.decode(part.bytes)) as readonly [
      unknown,
      unknown,
      readonly (readonly [
        string,
        string,
        readonly (readonly [string, readonly StoredEntry[]])[],
      ])[],
    ];
    if (codec !== PART_CODEC || path !== part.path)
      throw new TypeError("closure analysis part names another module");
    for (const [localName, ownerId, ownerKeys] of owners) {
      const prefix = canonicalDeclKey({ modulePath: part.path, localName });
      for (const [tail, entries] of ownerKeys) keys.set(prefix + tail, { ownerId, entries });
    }
    workCount("nf-core.closure-analysis.parts-read");
  } catch {
    workCount("nf-core.closure-analysis.parts-rejected");
    keys.clear();
  }
  return keys;
}

function remember(
  owner: DeclRecord,
  key: string,
  entry: Entry,
  prior: readonly Entry[] | undefined,
): void {
  let byKey = ANALYSES.get(owner.declaration);
  if (byKey === undefined) ANALYSES.set(owner.declaration, (byKey = new Map()));
  byKey.set(key, [entry, ...(prior ?? [])].slice(0, ENTRIES_PER_KEY));
  // Only an issued owner's entries are stored; its lookup has read the module's restored part.
  if (isIssuedContentAddressedNode(owner.declaration)) DIRTY.add(owner.ownerPath);
}

/**
 * {@link analyzeClosure}, reused while its inputs hold. The analysis is a pure function of the
 * owner declaration's immutable NF node, the occurrence, placement and site, and what it reads of
 * the declaration index and the environment's facts. Each read is recorded with its answer; a
 * later call with the same node, occurrence, placement and site whose every recorded read reads
 * the same returns the recorded result. A different caller's facts that answer one read
 * differently, an edit to any declaration the analysis read, or a whole-map read (not recorded)
 * analyzes again. After a restart the owner is a new node: a restored entry of the same owner
 * content id and key whose every read replays ({@link replaysStored}) is reused and becomes an
 * in-process entry.
 */
export function analyzeClosureMemoizedV1(input: AnalyzeClosureInput): ClosureAnalysisResult {
  const environment = input.environment;
  const owner = environment.declIndex.decls.get(input.occurrence.owner);
  if (
    owner === undefined ||
    !isImmutableNfNode(owner.declaration) ||
    Object.keys(environment).some((field) => !KNOWN_FIELDS.has(field))
  ) {
    workCount("nf-core.closure-analysis.analyzed");
    return analyzeClosure(input);
  }
  const key = [
    canonicalClosureOccurrenceKey(input.occurrence),
    input.placement,
    environment.handlerSite ?? "",
    environment.templateBindings === undefined ? "" : JSON.stringify(environment.templateBindings),
  ].join("\0");
  const entries = ANALYSES.get(owner.declaration)?.get(key);
  for (const entry of entries ?? []) {
    if (entry.reads.every((read) => replays(read, environment))) {
      workCount("nf-core.closure-analysis.reused");
      return entry.result;
    }
  }
  const restored = isIssuedContentAddressedNode(owner.declaration)
    ? restoredAt(owner.ownerPath)?.get(key)
    : undefined;
  if (restored !== undefined && restored.ownerId === owner.declaration.id) {
    const hit = restored.entries.find((stored) =>
      stored.reads.every((read) => replaysStored(read, environment)),
    );
    if (hit !== undefined) {
      restored.entries = restored.entries.filter((stored) => stored !== hit);
      workCount("nf-core.closure-analysis.restored");
      // In-process replay compares records by identity: the entry holds the current records.
      const reads = hit.reads.map((read): Read =>
        read.kind === "decl"
          ? Object.freeze({
              kind: "decl",
              key: read.key,
              record: environment.declIndex.decls.get(read.key),
            })
          : read,
      );
      const entry: Entry = Object.freeze({ reads: Object.freeze(reads), result: hit.result });
      STORED_FORMS.set(entry, hit);
      remember(owner, key, entry, entries);
      return hit.result;
    }
  }
  workCount("nf-core.closure-analysis.analyzed");
  const log = new ReadLog();
  const result = analyzeClosure({
    occurrence: input.occurrence,
    placement: input.placement,
    environment: loggedEnvironment(environment, log),
  });
  if (log.tainted) return result;
  remember(
    owner,
    key,
    Object.freeze({ reads: Object.freeze([...log.reads.values()]), result }),
    entries,
  );
  return result;
}

/**
 * The part to store for the module `module` at `path`: every memo entry whose owner is one of its
 * issued declarations and whose reads and result are plain data, up to four per key, the newest
 * first, then the restored entries of those owners no lookup used. The last part is kept while the
 * module is unchanged and no lookup changed its entries, so an unread restored part keeps its id.
 * Undefined when the module has nothing to store. Called at idle.
 */
export function closureAnalysisPartV1(
  path: string,
  module: DeclNode,
): ClosureAnalysisPartV1 | undefined {
  const nfId = module.id;
  if (nfId === undefined) return undefined;
  const last = LAST.get(path);
  if (last?.nfId === nfId && !DIRTY.has(path)) return last.part;
  let records: readonly DeclRecord[];
  try {
    records = moduleDeclRecords(path, module).records;
  } catch {
    return undefined;
  }
  const restored = RESTORED.get(path);
  const stored: unknown[] = [];
  for (const record of records) {
    const declaration = record.declaration;
    if (!isIssuedContentAddressedNode(declaration)) continue;
    const prefix = canonicalDeclKey(record.key);
    const keys = new Map<string, StoredEntry[]>();
    for (const [key, entries] of ANALYSES.get(declaration) ?? []) {
      const forms = entries.map(storedFormOf).filter((form) => form !== null);
      if (key.startsWith(prefix) && forms.length > 0) keys.set(key, forms);
    }
    for (const [key, slot] of restored ?? [])
      if (key.startsWith(prefix) && slot.ownerId === declaration.id && slot.entries.length > 0)
        keys.set(key, [...(keys.get(key) ?? []), ...slot.entries]);
    if (keys.size === 0) continue;
    const rows = [...keys]
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([key, forms]) => [key.slice(prefix.length), forms.slice(0, ENTRIES_PER_KEY)]);
    stored.push([record.localName, declaration.id, rows]);
  }
  let part: ClosureAnalysisPartV1 | undefined;
  if (stored.length > 0) {
    const bytes = ENC.encode(encodeClosurePartTable([PART_CODEC, path, stored]));
    const objectId = hashCanonicalId("b3:", bytes);
    const row = Object.freeze([path, nfId, objectId, bytes.byteLength] as const);
    part = Object.freeze({ path, nfId, objectId, row, bytes });
  }
  LAST.set(path, { nfId, ...(part === undefined ? {} : { part }) });
  DIRTY.delete(path);
  return part;
}

/**
 * Restart: `parts` replace every restored part. A part is read on the first lookup of one of its
 * module's owners, so the start reads none.
 */
export function seedClosureAnalysisPartsV1(parts: readonly ClosureAnalysisPartV1[]): void {
  PENDING = new Map(parts.map((part) => [part.path, part]));
  RESTORED = new Map();
  LAST = new Map(parts.map((part) => [part.path, { nfId: part.nfId, part }]));
  DIRTY = new Set();
}

/** Forget every analysis, in-process and restored, so the next lookup analyzes (tests). */
export function resetClosureAnalysisMemoV1(): void {
  ANALYSES = new WeakMap();
  seedClosureAnalysisPartsV1([]);
}
