/**
 * Restart compile-job restore. A `compileDeclaration`
 * job is a pure function of its structured-clone input, so the analysis
 * snapshot stores each output under a digest of the declaration's own input
 * and a restart reuses it instead of running Babel. Any difference in that
 * input is a miss and compiles.
 *
 * The key leaves out the project-wide context, the entry slot set and the
 * dependency URLs: a warm edit compiles one partition with a narrower context
 * than a restart's complete compile, and both produce the same code. The key
 * holds the job's `target`, so browser and native SSR jobs of one declaration
 * have distinct keys. What the context decides in code is checked by the
 * caller, which requires the client and server artifacts linked from restored
 * code to be the accepted ones.
 */
import { CANONICAL_DIGEST_HEX_LENGTH, hashCanonicalId } from "@karst/crypto";

import {
  isClientTransformOutputV1,
  isCompiledDeclarationJobOutputV1,
  type ClientTransformOutput,
} from "./client-transform-port";
import type { CompileDeclarationJobV1, CompiledDeclarationJobOutputV1 } from "./declaration-job";
import { clientCompileSlotReadAnswersV1 } from "./identity-transform";
import type {
  ChunkScanJobV1,
  ChunkParts,
  MergedModuleCheckJobV1,
  MergedModuleCheckV1,
  SourceSlice,
} from "./merge-job";

const ENC = new TextEncoder();
const DEC = new TextDecoder("utf-8", { fatal: true });
const JOB_KEY = new RegExp(`^b3:[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}$`, "u");
const SPECIAL_NUMBERS = new Map<unknown, number>([
  ["NaN", Number.NaN],
  ["Infinity", Infinity],
  ["-Infinity", -Infinity],
  ["-0", -0],
]);

/** Facts of a declaration's source text that UI island composition reads. */
export interface ClientDeclarationSourceFactsV1 {
  readonly parsed: boolean;
  readonly scopeSideEffect: boolean;
  readonly importsRouter: boolean;
  readonly foreignSpecifiers: readonly string[];
}

/**
 * What UI island composition parsed from one declaration: the slots its DOM chunk reads through
 * `_$ref` (a function of the chunk's code) and its source facts (a function of its source text).
 * Both are functions of the compile job's input, so they are stored with its output.
 */
export interface ClientClosureFactsV1 {
  readonly slotRefs?: readonly string[];
  readonly source?: ClientDeclarationSourceFactsV1;
}

/** One compile job and the output the compiler returned for it. */
export interface ClientCompileJobRecordV1 {
  readonly job: CompileDeclarationJobV1;
  readonly output: CompiledDeclarationJobOutputV1;
}

/** Restored outputs by job key; only `restoreClientCompileJobsV1` builds one. */
export interface ClientCompileJobRestoreV1 {
  readonly outputs: ReadonlyMap<string, CompiledDeclarationJobOutputV1>;
  readonly scans: ReadonlyMap<string, unknown>;
}

/**
 * Closure facts stored with restored outputs; only `restoreClientCompileJobsV1` adds to it, and
 * they last only for the restore attempt that checks them
 * (`releaseRestoredClientClosureFactsV1`).
 */
const RESTORED_CLOSURE_FACTS = new WeakMap<CompiledDeclarationJobOutputV1, ClientClosureFactsV1>();
/** Restored outputs whose stored closure facts a composition read. */
const READ_CLOSURE_FACTS = new WeakSet<CompiledDeclarationJobOutputV1>();

/**
 * The closure facts the snapshot stored with a restored output, or undefined for an output that
 * was compiled, stored without them, or whose restore attempt has ended.
 */
export function restoredClientClosureFactsV1(
  output: CompiledDeclarationJobOutputV1,
): ClientClosureFactsV1 | undefined {
  const facts = RESTORED_CLOSURE_FACTS.get(output);
  if (facts !== undefined) READ_CLOSURE_FACTS.add(output);
  return facts;
}

/**
 * End a restore attempt's stored closure facts, accepted or not, and say whether it read one.
 * The facts the attempt read were checked by its artifact comparison and stay with their owner;
 * an unread one is derived again if a later composition needs it.
 */
export function releaseRestoredClientClosureFactsV1(restore: ClientCompileJobRestoreV1): boolean {
  let read = false;
  for (const output of restore.outputs.values()) {
    read ||= READ_CLOSURE_FACTS.delete(output);
    RESTORED_CLOSURE_FACTS.delete(output);
  }
  return read;
}

function isPlainObject(value: object): boolean {
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/**
 * Injective JSON text of structured-clone data. Every container is a tagged
 * array, so no two values share a text. With `frozen`, a container's tag
 * records whether it is frozen.
 */
function taggedText(value: unknown, frozen: boolean): string {
  if (value === undefined) return '["u"]';
  if (value === null || typeof value === "boolean" || typeof value === "string") {
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    return Number.isFinite(value) && !Object.is(value, -0)
      ? JSON.stringify(value)
      : JSON.stringify(["n", Object.is(value, -0) ? "-0" : String(value)]);
  }
  if (typeof value !== "object")
    throw new TypeError(`compile job value is not data: ${typeof value}`);
  const mark = frozen && Object.isFrozen(value) ? "!" : "";
  let parts: string[];
  let tag: string;
  if (Array.isArray(value)) {
    tag = "a";
    parts = value.map((item) => taggedText(item, frozen));
  } else if (value instanceof Map) {
    tag = "m";
    parts = [];
    for (const [key, item] of value) parts.push(taggedText(key, frozen), taggedText(item, frozen));
  } else if (value instanceof Set) {
    tag = "s";
    parts = [...value].map((item) => taggedText(item, frozen));
  } else if (isPlainObject(value)) {
    tag = "o";
    parts = [];
    for (const key of Object.keys(value)) {
      parts.push(JSON.stringify(key), taggedText((value as Record<string, unknown>)[key], frozen));
    }
  } else {
    throw new TypeError("compile job value is not plain data");
  }
  return `[${JSON.stringify(tag + mark)}${parts.length === 0 ? "" : `,${parts.join(",")}`}]`;
}

function malformed(): never {
  throw new TypeError("restored compile output is malformed");
}

function untagged(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value;
  if (!Array.isArray(value) || typeof value[0] !== "string") malformed();
  const tag = value[0] as string;
  const frozen = tag.endsWith("!");
  const kind = frozen ? tag.slice(0, -1) : tag;
  let result: object;
  switch (kind) {
    case "u":
      if (value.length !== 1 || frozen) malformed();
      return undefined;
    case "n": {
      if (value.length !== 2 || frozen) malformed();
      const special = SPECIAL_NUMBERS.get(value[1]);
      return special === undefined ? malformed() : special;
    }
    case "a":
      result = value.slice(1).map(untagged);
      break;
    case "o": {
      if (value.length % 2 !== 1) malformed();
      const object: Record<string, unknown> = {};
      for (let index = 1; index < value.length; index += 2) {
        const key = value[index];
        if (typeof key !== "string" || Object.hasOwn(object, key)) malformed();
        Object.defineProperty(object, key, {
          value: untagged(value[index + 1]),
          enumerable: true,
          writable: true,
          configurable: true,
        });
      }
      result = object;
      break;
    }
    case "m": {
      if (value.length % 2 !== 1) malformed();
      const map = new Map<unknown, unknown>();
      for (let index = 1; index < value.length; index += 2) {
        map.set(untagged(value[index]), untagged(value[index + 1]));
      }
      result = map;
      break;
    }
    case "s":
      result = new Set(value.slice(1).map(untagged));
      break;
    default:
      malformed();
  }
  if (frozen) Object.freeze(result);
  return result;
}

/**
 * Digest of a job's own input without its project-wide context, or undefined
 * for input that is not data (a test fixture's hand-written `nfIdOf`
 * function). Such a job is compiled. `attachmentBindings` is left out: the NF pass derives it from
 * keyed input only (the printed source with the file's whole import list, the id table, whose
 * root record is the printed declaration's content id, and the roster rows), and an emission
 * computes it only for a job that compiles.
 */
export function clientCompileJobKeyV1(job: CompileDeclarationJobV1): string | undefined {
  const {
    slotIds: _slotIds,
    urls: _urls,
    limits: _limits,
    attachmentBindings: _attachmentBindings,
    ...own
  } = job;
  try {
    return hashCanonicalId(
      "b3:",
      ENC.encode(`["client-compile-job-v3-slot-reads",${taggedText(own, false)}]`),
    );
  } catch {
    return undefined;
  }
}

/**
 * Digest of each question in `reads` (an output's `slotReads`) with the answer `slotIds` gives it:
 * what of the entry slot set `clientCompileJobKeyV1` leaves out an output with these reads read.
 * A complete emission and a partition's emission pass different sets; a job of either serves the
 * other when the sets answer its questions alike.
 */
export function clientCompileJobSlotReadsKeyV1(
  reads: readonly string[],
  slotIds: CompileDeclarationJobV1["slotIds"],
): string {
  const answers = clientCompileSlotReadAnswersV1(reads, slotIds);
  return hashCanonicalId(
    "b3:",
    ENC.encode(
      JSON.stringify([
        "client-compile-slot-reads-v1",
        reads.map((read, at) => [read, answers[at]]),
      ]),
    ),
  );
}

/**
 * Digest of the URL and limit of each specifier in `specifiers`: the entries of the project-wide
 * maps `clientCompileJobKeyV1` leaves out that an output with these `specifiers` read. With the
 * slot reads key it names the whole job, which is what reuse without the restart's accepted-module
 * comparison needs; a URL change misses only the jobs whose imports look it up.
 */
export function clientCompileJobLinkKeyV1(
  specifiers: readonly string[],
  job: Pick<CompileDeclarationJobV1, "urls" | "limits">,
): string {
  return hashCanonicalId(
    "b3:",
    ENC.encode(
      `["client-compile-link-v1",${taggedText(
        specifiers.map((specifier) => [
          specifier,
          job.urls.get(specifier),
          job.limits?.get(specifier),
        ]),
        false,
      )}]`,
    ),
  );
}

/** Injective text of one compile output: `KARST_REUSE_ASSERT` compares a kept output with a fresh one. */
export function clientCompileOutputTextV1(output: CompiledDeclarationJobOutputV1): string {
  return taggedText(output, false);
}

/**
 * One snapshot unit: the job keys and outputs of one compiled owner, each with the closure facts
 * `closureOf` returns for its record; or undefined when a job has no key.
 */
export function encodeClientCompileUnitV1(
  records: readonly ClientCompileJobRecordV1[],
  closureOf?: (record: ClientCompileJobRecordV1) => ClientClosureFactsV1 | undefined,
): Uint8Array | undefined {
  const rows: string[] = [];
  for (const record of records) {
    const key = clientCompileJobKeyV1(record.job);
    if (key === undefined) return undefined;
    const closure = closureOf?.(record);
    rows.push(
      `[${JSON.stringify(key)},${taggedText(record.output, true)}${
        closure === undefined ? "" : `,${taggedText(closure, false)}`
      }]`,
    );
  }
  return ENC.encode(`[${rows.join(",")}]`);
}

function isStringArray(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

/** The stored closure facts with exactly their fields, frozen, or a malformed-restore throw. */
function closureFactsOf(value: unknown): ClientClosureFactsV1 {
  if (value === null || typeof value !== "object" || Array.isArray(value)) malformed();
  const { slotRefs, source, ...rest } = value as Record<string, unknown>;
  if (Object.keys(rest).length !== 0) malformed();
  if (slotRefs !== undefined && !isStringArray(slotRefs)) malformed();
  let facts: ClientDeclarationSourceFactsV1 | undefined;
  if (source !== undefined) {
    if (source === null || typeof source !== "object" || Array.isArray(source)) malformed();
    const { parsed, scopeSideEffect, importsRouter, foreignSpecifiers, ...extra } =
      source as Record<string, unknown>;
    if (
      Object.keys(extra).length !== 0 ||
      typeof parsed !== "boolean" ||
      typeof scopeSideEffect !== "boolean" ||
      typeof importsRouter !== "boolean" ||
      !isStringArray(foreignSpecifiers)
    ) {
      malformed();
    }
    facts = Object.freeze({
      parsed,
      scopeSideEffect,
      importsRouter,
      foreignSpecifiers: Object.freeze([...foreignSpecifiers]),
    });
  }
  return Object.freeze({
    ...(slotRefs === undefined ? {} : { slotRefs: Object.freeze([...slotRefs]) }),
    ...(facts === undefined ? {} : { source: facts }),
  });
}

/**
 * Decode declaration outputs with their closure facts and compact scan records. Declaration
 * outputs pass the worker boundary's shape check here, and closure facts their field checks;
 * scans reconstruct source spans and pass their
 * operation's check when their current job consumes them. Any failure throws; the caller retries
 * without snapshot reuse.
 */
export function restoreClientCompileJobsV1(
  units: readonly Uint8Array[],
): ClientCompileJobRestoreV1 {
  const outputs = new Map<string, CompiledDeclarationJobOutputV1>();
  const texts = new Map<string, string>();
  const scans = new Map<string, unknown>();
  for (const bytes of units) {
    const rows: unknown = JSON.parse(DEC.decode(bytes));
    if (!Array.isArray(rows)) malformed();
    for (const row of rows) {
      if (Array.isArray(row) && row[0] === "scan-v1") {
        if (row.length !== 3 || typeof row[1] !== "string" || !JOB_KEY.test(row[1])) malformed();
        scans.set(row[1], untagged(row[2]));
        continue;
      }
      if (
        !Array.isArray(row) ||
        (row.length !== 2 && row.length !== 3) ||
        typeof row[0] !== "string" ||
        !JOB_KEY.test(row[0])
      ) {
        malformed();
      }
      const key = row[0] as string;
      // Closure facts are a function of the same input, so only the output must agree.
      const text = JSON.stringify(row[1]);
      const prior = texts.get(key);
      if (prior !== undefined) {
        if (prior !== text) throw new TypeError("restored compile job key names two outputs");
        continue;
      }
      const output = untagged(row[1]);
      if (!isCompiledDeclarationJobOutputV1(output)) malformed();
      if (row.length === 3) {
        RESTORED_CLOSURE_FACTS.set(
          output as CompiledDeclarationJobOutputV1,
          closureFactsOf(untagged(row[2])),
        );
      }
      texts.set(key, text);
      outputs.set(key, output as CompiledDeclarationJobOutputV1);
    }
  }
  return Object.freeze({ outputs, scans });
}

/** These successful scans are pure functions of their complete job input. */
export type ClientChunkScanOpV1 = "chunkOccupancy" | "chunkParts" | "chunkIdentifiers";
/** One chunk's rewrite without source maps: the names it was allocated and the text they print. */
export type ClientChunkRenameV1 = Readonly<{ renames: string; code: string }>;
export type ClientChunkScanRecordV1 =
  | Readonly<{
      readonly op: ClientChunkScanOpV1;
      readonly job: ChunkScanJobV1;
      readonly output: ClientTransformOutput<ClientChunkScanOpV1>;
    }>
  | Readonly<{
      readonly op: "renameChunk";
      readonly key: string;
      /** The input text, which keys the process cache on promotion; the row stores only its key. */
      readonly chunk: string;
      readonly output: ClientChunkRenameV1;
    }>
  | Readonly<{
      readonly op: "checkMergedModule";
      /** Keep the digest, not another retained copy of the full module text. */
      readonly key: string;
      readonly output: MergedModuleCheckV1;
    }>;

/**
 * Each chunk text's digest with its scan keys by op and filename. Every merge records a key for
 * each scan of each chunk, and unchanged chunks keep their text and index across links. The text,
 * the largest input, is hashed once for all its scans. Least recently used text first out.
 */
const SCAN_KEYS_BY_CHUNK = new Map<
  string,
  { readonly digest: string; readonly keys: Map<string, string> }
>();
const SCAN_KEY_CACHE_LIMIT = 4096;

function scanKeysOfChunk(code: string): {
  readonly digest: string;
  readonly keys: Map<string, string>;
} {
  let chunk = SCAN_KEYS_BY_CHUNK.get(code);
  if (chunk === undefined) {
    chunk = { digest: hashCanonicalId("b3:", ENC.encode(code)), keys: new Map() };
    if (SCAN_KEYS_BY_CHUNK.size >= SCAN_KEY_CACHE_LIMIT)
      SCAN_KEYS_BY_CHUNK.delete(SCAN_KEYS_BY_CHUNK.keys().next().value!);
  } else {
    SCAN_KEYS_BY_CHUNK.delete(code);
  }
  SCAN_KEYS_BY_CHUNK.set(code, chunk);
  return chunk;
}

export function clientChunkScanKeyV1(op: ClientChunkScanOpV1, job: ChunkScanJobV1): string {
  const { code, filename } = job;
  // Only the two-field job the key names by digest is memoized; any other shape is keyed in full.
  const plain =
    typeof code === "string" && typeof filename === "string" && Object.keys(job).length === 2;
  if (!plain) {
    return hashCanonicalId(
      "b3:",
      ENC.encode(`["client-chunk-scan-v1",${JSON.stringify(op)},${taggedText(job, false)}]`),
    );
  }
  const chunk = scanKeysOfChunk(code);
  const slot = `${op}\0${filename}`;
  let key = chunk.keys.get(slot);
  if (key === undefined) {
    key = hashCanonicalId(
      "b3:",
      ENC.encode(JSON.stringify(["client-chunk-scan-v2", op, filename, chunk.digest])),
    );
    chunk.keys.set(slot, key);
  }
  return key;
}

/**
 * The row of a chunk's rewrite under `renames`. One chunk text takes other names when a chunk
 * before it changes or another link holds it, so the chunk digest alone would name another
 * rewrite's text. The filename only labels Babel's errors, so the key leaves it out.
 */
export function clientChunkRenameKeyV1(code: string, renames: string): string {
  const chunk = scanKeysOfChunk(code);
  const slot = `renameChunk\0${renames}`;
  let key = chunk.keys.get(slot);
  if (key === undefined) {
    key = hashCanonicalId(
      "b3:",
      ENC.encode(JSON.stringify(["client-chunk-rename-v1", renames, chunk.digest])),
    );
    chunk.keys.set(slot, key);
  }
  return key;
}

/** The stored rewrite under `key`, or a rejected restore when it is not one of exactly `renames`. */
export function restoredClientChunkRenameV1(
  scans: ReadonlyMap<string, unknown>,
  key: string,
  renames: string,
): ClientChunkRenameV1 | undefined {
  const output = scans.get(key);
  if (output === undefined) return undefined;
  const row = output as Partial<ClientChunkRenameV1> | null;
  if (row === null || row.renames !== renames || typeof row.code !== "string") {
    throw new ClientAnalysisRestoreRejectedError("restored chunk rename is malformed");
  }
  return row as ClientChunkRenameV1;
}

/** Every input of the pure check, under its result epoch. */
export function clientMergedModuleCheckKeyV1(job: MergedModuleCheckJobV1): string {
  return hashCanonicalId(
    "b3:",
    ENC.encode(
      JSON.stringify([
        "client-merged-module-check-v1",
        job.code,
        job.trailer,
        job.census,
        job.slot,
        job.droppedNames.map(({ name, from }) => [name, from]),
        job.foreignNames,
      ]),
    ),
  );
}

export function restoredClientMergedModuleCheckV1(
  scans: ReadonlyMap<string, unknown>,
  key: string,
): MergedModuleCheckV1 | undefined {
  const output = scans.get(key);
  if (output === undefined) return undefined;
  if (!isClientTransformOutputV1("checkMergedModule", output)) {
    throw new ClientAnalysisRestoreRejectedError("restored merged-module check is malformed");
  }
  return output;
}

/**
 * No chunk text is copied: parts reference spans in the current job's code. A rename row holds the
 * rewritten text, which only Babel can derive from the chunk.
 */
export function encodeClientChunkScanUnitV1(
  records: Iterable<ClientChunkScanRecordV1>,
): Uint8Array {
  const rows: string[] = [];
  for (const record of records) {
    if (record.op === "checkMergedModule" || record.op === "renameChunk") {
      rows.push(`["scan-v1",${JSON.stringify(record.key)},${taggedText(record.output, true)}]`);
      continue;
    }
    const { op, job, output } = record;
    let stored: unknown = output;
    if (op === "chunkParts") {
      const parts = output as ChunkParts;
      const span = ({ start, end }: SourceSlice) => Object.freeze({ start, end });
      stored = Object.freeze({
        ...parts,
        scopeSlices: Object.freeze(parts.scopeSlices.map(span)),
        body: parts.body === undefined ? undefined : span(parts.body),
      });
    }
    rows.push(
      `["scan-v1",${JSON.stringify(clientChunkScanKeyV1(op, job))},${taggedText(stored, true)}]`,
    );
  }
  return ENC.encode(`[${rows.join(",")}]`);
}

/** A local restore failure; the accepted module is linked again without this snapshot. */
export class ClientAnalysisRestoreRejectedError extends Error {}

/**
 * One restart restore attempt's guard. Recovery compares the attempt's rebuilt client and server
 * artifact authority ids with the accepted record's; on a mismatch, or any failure of an attempt
 * that used the guard, it reruns cold once. While a guard is supplied, a check whose inputs those
 * ids (or the accepted normalized project) prove equal to the accepted preparation's is skipped,
 * and a value one of the ids covers may be restored; each such use calls `use`.
 */
export interface ClientRestoreGuardV1 {
  /** Whether the attempt skipped a check or used a restored value under this guard. */
  readonly used: boolean;
  /**
   * Record one skipped check or restored value. `accepted` runs only when recovery settles the
   * attempt as accepted, so what it records survives only a reproduced accepted artifact.
   */
  use(accepted?: () => void): void;
  /** End the attempt, once, before any cold retry or edit runs; later `use` calls throw. */
  settle(accepted: boolean): void;
}

export function createClientRestoreGuardV1(): ClientRestoreGuardV1 {
  let used = false;
  let settled = false;
  const pending: (() => void)[] = [];
  return {
    get used() {
      return used;
    },
    use(accepted) {
      if (settled) throw new TypeError("restore guard was used after its attempt settled");
      used = true;
      if (accepted !== undefined) pending.push(accepted);
    },
    settle(accepted) {
      if (settled) return;
      settled = true;
      if (accepted) for (const run of pending) run();
      pending.length = 0;
    },
  };
}

export function restoredClientChunkScanV1<K extends ClientChunkScanOpV1>(
  scans: ReadonlyMap<string, unknown>,
  op: K,
  job: ChunkScanJobV1,
): ClientTransformOutput<K> | undefined {
  let output = scans.get(clientChunkScanKeyV1(op, job));
  if (output === undefined) return undefined;
  try {
    if (op === "chunkParts") {
      const parts = output as ChunkParts;
      const slice = ({ start, end }: SourceSlice): SourceSlice => {
        if (
          !Number.isInteger(start) ||
          !Number.isInteger(end) ||
          start < 0 ||
          end < start ||
          end > job.code.length
        ) {
          malformed();
        }
        return Object.freeze({ start, end, text: job.code.slice(start, end) });
      };
      output = Object.freeze({
        ...parts,
        scopeSlices: Object.freeze(parts.scopeSlices.map(slice)),
        body: parts.body === undefined ? undefined : slice(parts.body),
      });
    }
    if (!isClientTransformOutputV1(op, output)) malformed();
    return output;
  } catch (cause) {
    throw new ClientAnalysisRestoreRejectedError("restored chunk scan is malformed", { cause });
  }
}
