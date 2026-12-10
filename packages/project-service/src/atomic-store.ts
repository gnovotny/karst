import { constants } from "node:fs";
import { mkdir, lstat, readFile, rename, unlink, type FileHandle } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { nodeOwnedDirectory } from "@karst/os/node";

import { hashCanonicalId, isCanonicalId } from "@karst/crypto";
import { workCount, workEnd, workStart } from "@karst/crypto/work";

import { storageFolderRefusal } from "./storage-folder-failure.js";

const encoder = new TextEncoder();

type JsonScalar = string | number | boolean | null;
export type JsonValue = JsonScalar | readonly JsonValue[] | { readonly [key: string]: JsonValue };

export interface AtomicEnvelopeCodec<T> {
  readonly format: number;
  readonly kind: string;
  readonly maxBytes: number;
  own(value: unknown): T;
}

export type AtomicWriteStage =
  | "temp-open"
  | "slot-open"
  | "write"
  | "file-fsync"
  | "link"
  | "rename"
  | "directory-fsync";

export class AtomicRecordError extends Error {
  readonly reason = "malformed-record" as const;
  /** The record could not be observed or read: a file-system failure, not its content. */
  readonly io: boolean;

  constructor(
    readonly recordKind: string,
    message: string,
    options?: { readonly cause?: unknown; readonly io?: true },
  ) {
    super(`project-record (${recordKind}): ${message}`, options);
    this.name = "AtomicRecordError";
    this.io = options?.io === true;
  }
}

export class AtomicWriteError extends Error {
  readonly outcome: "not-written" | "durable-but-unconfirmed";

  constructor(
    readonly stage: AtomicWriteStage,
    cause: unknown,
    renamed: boolean,
  ) {
    super(`atomic record ${stage} failed`, { cause });
    this.name = "AtomicWriteError";
    this.outcome = renamed ? "durable-but-unconfirmed" : "not-written";
  }
}

function canonical(value: unknown, seen: Set<object>): string {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError("canonical JSON numbers must be finite");
    return JSON.stringify(value);
  }
  if (typeof value !== "object") throw new TypeError("canonical JSON accepts only JSON values");
  if (seen.has(value)) throw new TypeError("canonical JSON must not be cyclic");
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      let text = "[";
      for (let index = 0; index < value.length; index += 1)
        text += (index > 0 ? "," : "") + canonical(value[index], seen);
      return `${text}]`;
    }
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    let text = "{";
    for (let index = 0; index < keys.length; index += 1) {
      const key = keys[index]!;
      const entry = record[key];
      if (entry === undefined) throw new TypeError(`canonical JSON key ${key} is undefined`);
      text += `${index > 0 ? "," : ""}${JSON.stringify(key)}:${canonical(entry, seen)}`;
    }
    return `${text}}`;
  } finally {
    seen.delete(value);
  }
}

export function canonicalJson(value: unknown): string {
  return canonical(value, new Set());
}

export function canonicalDigest(value: unknown): `b3:${string}` {
  return hashCanonicalId("b3:", encoder.encode(canonicalJson(value))) as `b3:${string}`;
}

/**
 * Own a durable record's exact key population. Inherited keys, extra own keys
 * and missing required keys are all refusals: a durable record never carries a
 * field its codec did not name.
 */
export function exactOwnRecord(
  value: unknown,
  required: readonly string[],
  optional: readonly string[],
  at: string,
): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError(`${at} must be an object`);
  }
  const prototype = Object.getPrototypeOf(value) as unknown;
  if (prototype !== Object.prototype && prototype !== null) {
    throw new TypeError(`${at} must not inherit durable fields`);
  }
  const record = value as Record<string, unknown>;
  const allowed = new Set([...required, ...optional]);
  const keys = Reflect.ownKeys(record);
  for (const key of keys) {
    if (typeof key !== "string" || !allowed.has(key)) {
      throw new TypeError(`${at} has an extra own key`);
    }
  }
  for (const key of required) {
    if (!Object.hasOwn(record, key))
      throw new TypeError(`${at}.${key} is required as an own field`);
  }
  return record;
}

export function nonNegativeInteger(value: unknown, at: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) {
    throw new TypeError(`${at} must be a non-negative safe integer`);
  }
  return value as number;
}

function exactKeys(value: unknown, expected: readonly string[]): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const actual = Object.keys(value).sort();
  const wanted = [...expected].sort();
  return actual.length === wanted.length && actual.every((key, index) => key === wanted[index]);
}

function envelopeRecord<T>(value: unknown, codec: AtomicEnvelopeCodec<T>): Record<string, unknown> {
  if (!exactKeys(value, ["format", "kind", "payload", "checksum"])) {
    throw new AtomicRecordError(codec.kind, "envelope keys are invalid");
  }
  if (value.format !== codec.format) {
    throw new AtomicRecordError(codec.kind, `format ${String(value.format)} is unsupported`);
  }
  if (value.kind !== codec.kind) {
    throw new AtomicRecordError(codec.kind, `kind ${String(value.kind)} is unsupported`);
  }
  if (typeof value.checksum !== "string" || !isCanonicalId("b3:", value.checksum)) {
    throw new AtomicRecordError(codec.kind, "checksum shape is invalid");
  }
  return value;
}

function ownedPayload<T>(value: unknown, codec: AtomicEnvelopeCodec<T>): T {
  try {
    return codec.own(value);
  } catch (error) {
    throw new AtomicRecordError(codec.kind, "payload is not owned", { cause: error });
  }
}

// Canonical key order is checksum, format, kind, payload. These fields close the envelope and
// also form its checksummed projection, so one payload serialization serves both.
function canonicalEnvelopeFields<T>(payload: T, codec: AtomicEnvelopeCodec<T>): string {
  return (
    `"format":${canonicalJson(codec.format)},"kind":${canonicalJson(codec.kind)},` +
    `"payload":${canonicalJson(payload)}}`
  );
}

export function encodeAtomicEnvelope<T>(payload: T, codec: AtomicEnvelopeCodec<T>): Uint8Array {
  const started = workStart();
  const bytes = encodeAtomicEnvelopeUntimed(payload, codec);
  if (started !== undefined) {
    workEnd(`project-service.atomic-encode.${codec.kind}`, started);
    workCount(`project-service.atomic-encode.${codec.kind}.bytes`, bytes.byteLength);
  }
  return bytes;
}

function encodeAtomicEnvelopeUntimed<T>(payload: T, codec: AtomicEnvelopeCodec<T>): Uint8Array {
  const owned = codec.own(payload);
  const fields = canonicalEnvelopeFields(owned, codec);
  const checksum = hashCanonicalId("b3:", encoder.encode(`{${fields}`));
  const bytes = encoder.encode(`{"checksum":${JSON.stringify(checksum)},${fields}\n`);
  if (bytes.byteLength > codec.maxBytes) {
    throw new AtomicRecordError(
      codec.kind,
      `record bytes ${bytes.byteLength} exceed ${codec.maxBytes}`,
    );
  }
  return bytes;
}

/** Decode and verify a stored record; observed per record kind (`project-service.atomic-decode.<kind>`). */
export function decodeAtomicEnvelope<T>(bytes: Uint8Array, codec: AtomicEnvelopeCodec<T>): T {
  const started = workStart();
  try {
    return decodeAtomicEnvelopeUntimed(bytes, codec);
  } finally {
    if (started !== undefined) {
      workEnd(`project-service.atomic-decode.${codec.kind}`, started);
      workCount(`project-service.atomic-decode.${codec.kind}.bytes`, bytes.byteLength);
    }
  }
}

function decodeAtomicEnvelopeUntimed<T>(bytes: Uint8Array, codec: AtomicEnvelopeCodec<T>): T {
  if (bytes.byteLength > codec.maxBytes) {
    throw new AtomicRecordError(
      codec.kind,
      `record bytes ${bytes.byteLength} exceed ${codec.maxBytes}`,
    );
  }
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch (error) {
    throw new AtomicRecordError(codec.kind, "record is not UTF-8", { cause: error });
  }
  if (!text.endsWith("\n") || text.slice(0, -1).includes("\n")) {
    throw new AtomicRecordError(codec.kind, "record must be one newline-terminated JSON value");
  }
  let decoded: unknown;
  try {
    decoded = JSON.parse(text);
  } catch (error) {
    throw new AtomicRecordError(codec.kind, "record JSON is invalid", { cause: error });
  }
  const envelope = envelopeRecord(decoded, codec);
  const payload = ownedPayload(envelope.payload, codec);
  const fields = canonicalEnvelopeFields(payload, codec);
  if (hashCanonicalId("b3:", encoder.encode(`{${fields}`)) !== envelope.checksum) {
    throw new AtomicRecordError(codec.kind, "checksum does not match canonical payload");
  }
  // Equality also proves that ownership did not normalize the raw payload; a checksum of the
  // owned value alone cannot admit different raw bytes or duplicate keys.
  const canonicalBytes = `{"checksum":${JSON.stringify(envelope.checksum)},${fields}\n`;
  if (canonicalBytes !== text) {
    throw new AtomicRecordError(
      codec.kind,
      "record JSON is not canonical or contains duplicate keys",
    );
  }
  return payload;
}

interface AtomicFileHandle {
  writeFile(bytes: Uint8Array): Promise<void>;
  sync(): Promise<void>;
  close(): Promise<void>;
}

export interface AtomicFileSystem {
  mkdir(path: string): Promise<void>;
  lstat(path: string): Promise<{
    isFile(): boolean;
    isSymbolicLink(): boolean;
  }>;
  readFile(path: string): Promise<Uint8Array>;
  /** `r` a directory (to fsync it), `wx` a new file, `w` a file created or emptied in place. */
  open(path: string, flags: "r" | "wx" | "w"): Promise<AtomicFileHandle>;
  publishNoReplace(from: string, to: string): Promise<"linked" | "moved">;
  rename(from: string, to: string): Promise<void>;
  unlink(path: string): Promise<void>;
}

function handle(file: FileHandle): AtomicFileHandle {
  return {
    async writeFile(bytes) {
      await file.writeFile(bytes);
    },
    async sync() {
      await file.sync();
    },
    async close() {
      await file.close();
    },
  };
}

export const nodeAtomicFileSystem: AtomicFileSystem = {
  async mkdir(path) {
    await mkdir(path, { recursive: true, mode: 0o700 });
  },
  async lstat(path) {
    return lstat(path);
  },
  async readFile(path) {
    return new Uint8Array(await readFile(path));
  },
  async open(path, flags) {
    return handle(
      await nodeOwnedDirectory.openPath(
        path,
        flags === "r"
          ? constants.O_RDONLY | constants.O_DIRECTORY
          : constants.O_WRONLY |
              constants.O_CREAT |
              (flags === "wx" ? constants.O_EXCL : constants.O_TRUNC),
        0o600,
      ),
    );
  },
  async publishNoReplace(from, to) {
    if (dirname(from) !== dirname(to))
      throw new TypeError("atomic publication requires sibling paths");
    const directory = await nodeOwnedDirectory.openPath(
      dirname(to),
      constants.O_RDONLY | constants.O_DIRECTORY,
    );
    try {
      return await nodeOwnedDirectory.publishNoReplace(directory, basename(from), basename(to));
    } finally {
      await directory.close();
    }
  },
  async rename(from, to) {
    await rename(from, to);
  },
  async unlink(path) {
    await unlink(path);
  },
};

function errorCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error
    ? String((error as { readonly code?: unknown }).code)
    : undefined;
}

export interface AtomicEnvelopeStoreOptions {
  readonly fileSystem?: AtomicFileSystem;
  readonly mintTemporaryToken?: () => string;
  /**
   * Browser runtime only: the storage-backed folder (its guest mount path) that holds this
   * store. Its storage failures are then refused as KST_BROWSER_STORAGE_QUOTA_EXCEEDED (quota) or KST_STORAGE_FOLDER_UNAVAILABLE.
   */
  readonly storageFolder?: string;
}

export class FsAtomicEnvelopeStore<T> {
  readonly #fileSystem: AtomicFileSystem;
  readonly #mintTemporaryToken: () => string;
  readonly #storageFolder: string | undefined;

  constructor(
    readonly path: string,
    readonly codec: AtomicEnvelopeCodec<T>,
    options: AtomicEnvelopeStoreOptions = {},
  ) {
    this.#fileSystem = options.fileSystem ?? nodeAtomicFileSystem;
    this.#mintTemporaryToken = options.mintTemporaryToken ?? (() => globalThis.crypto.randomUUID());
    this.#storageFolder = options.storageFolder;
  }

  #coded(error: unknown, reason: "unavailable" | "commit-failed"): unknown {
    return this.#storageFolder === undefined
      ? error
      : (storageFolderRefusal(error, this.#storageFolder, reason) ?? error);
  }

  async read(): Promise<T | null> {
    try {
      const bytes = await this.#readEncoded();
      return bytes === null ? null : decodeAtomicEnvelope(bytes, this.codec);
    } catch (error) {
      throw this.#coded(error, "unavailable");
    }
  }

  /** Fresh record bytes, with the same node checks as read(). */
  async readEncoded(): Promise<Uint8Array | null> {
    try {
      return await this.#readEncoded();
    } catch (error) {
      throw this.#coded(error, "unavailable");
    }
  }

  async #readEncoded(): Promise<Uint8Array | null> {
    try {
      const observed = await this.#fileSystem.lstat(this.path);
      if (observed.isSymbolicLink() || !observed.isFile()) {
        throw new AtomicRecordError(this.codec.kind, "record node must be a regular file");
      }
    } catch (error) {
      if (errorCode(error) === "ENOENT") return null;
      if (error instanceof AtomicRecordError) throw error;
      throw new AtomicRecordError(this.codec.kind, "record node observation failed", {
        cause: error,
        io: true,
      });
    }
    let bytes: Uint8Array;
    try {
      bytes = await this.#fileSystem.readFile(this.path);
    } catch (error) {
      if (errorCode(error) === "ENOENT") return null;
      throw new AtomicRecordError(this.codec.kind, "record read failed", {
        cause: error,
        io: true,
      });
    }
    return bytes;
  }

  async createNew(
    payload: T,
  ): Promise<{ readonly kind: "created"; readonly bytes: number } | { readonly kind: "exists" }> {
    try {
      return await this.#createNew(payload);
    } catch (error) {
      throw this.#coded(error, "commit-failed");
    }
  }

  async #createNew(
    payload: T,
  ): Promise<{ readonly kind: "created"; readonly bytes: number } | { readonly kind: "exists" }> {
    const bytes = encodeAtomicEnvelope(payload, this.codec);
    const directory = dirname(this.path);
    await this.#fileSystem.mkdir(directory);
    const token = encodeURIComponent(this.#mintTemporaryToken());
    if (token.length === 0) throw new TypeError("atomic temporary token must not be empty");
    const temporary = `${this.path}.${token}.create.tmp`;
    let file: AtomicFileHandle | undefined;
    let linked = false;
    let stage: AtomicWriteStage = "temp-open";
    try {
      file = await this.#fileSystem.open(temporary, "wx");
      stage = "write";
      await file.writeFile(bytes);
      stage = "file-fsync";
      await file.sync();
      await file.close();
      file = undefined;
      stage = "link";
      let publication: "linked" | "moved";
      try {
        publication = await this.#fileSystem.publishNoReplace(temporary, this.path);
      } catch (error) {
        if (errorCode(error) === "EEXIST") {
          await this.#fileSystem.unlink(temporary);
          return Object.freeze({ kind: "exists" });
        }
        throw error;
      }
      linked = true;
      stage = "directory-fsync";
      let directoryHandle = await this.#fileSystem.open(directory, "r");
      try {
        await directoryHandle.sync();
      } finally {
        await directoryHandle.close();
      }
      if (publication !== "moved") {
        await this.#fileSystem.unlink(temporary);
        directoryHandle = await this.#fileSystem.open(directory, "r");
        try {
          await directoryHandle.sync();
        } finally {
          await directoryHandle.close();
        }
      }
      return Object.freeze({ kind: "created", bytes: bytes.byteLength });
    } catch (error) {
      let failure: unknown = error;
      if (file !== undefined) {
        try {
          await file.close();
        } catch (cleanup) {
          failure = new AggregateError(
            [failure, cleanup],
            "atomic create and file-handle cleanup failed",
          );
        }
      }
      try {
        await this.#fileSystem.unlink(temporary);
      } catch (cleanup) {
        if (errorCode(cleanup) !== "ENOENT") {
          failure = new AggregateError(
            [failure, cleanup],
            "atomic create and temporary cleanup failed",
          );
        }
      }
      throw new AtomicWriteError(stage, failure, linked);
    }
  }

  replace(payload: T): Promise<{ readonly kind: "replaced"; readonly bytes: number }> {
    return this.replaceEncoded(encodeAtomicEnvelope(payload, this.codec));
  }

  /** Replace with `bytes` that `encodeAtomicEnvelope` returned for this store's codec. */
  async replaceEncoded(
    bytes: Uint8Array,
  ): Promise<{ readonly kind: "replaced"; readonly bytes: number }> {
    try {
      return await this.#replaceEncoded(bytes);
    } catch (error) {
      throw this.#coded(error, "commit-failed");
    }
  }

  async #replaceEncoded(
    bytes: Uint8Array,
  ): Promise<{ readonly kind: "replaced"; readonly bytes: number }> {
    const directory = dirname(this.path);
    await this.#fileSystem.mkdir(directory);
    const token = encodeURIComponent(this.#mintTemporaryToken());
    if (token.length === 0) throw new TypeError("atomic temporary token must not be empty");
    const temporary = `${this.path}.${token}.tmp`;
    let file: AtomicFileHandle | undefined;
    let renamed = false;
    let stage: AtomicWriteStage = "temp-open";
    try {
      file = await this.#fileSystem.open(temporary, "wx");
      stage = "write";
      await file.writeFile(bytes);
      stage = "file-fsync";
      await file.sync();
      await file.close();
      file = undefined;
      stage = "rename";
      await this.#fileSystem.rename(temporary, this.path);
      renamed = true;
      stage = "directory-fsync";
      const directoryHandle = await this.#fileSystem.open(directory, "r");
      try {
        await directoryHandle.sync();
      } finally {
        await directoryHandle.close();
      }
      return Object.freeze({ kind: "replaced", bytes: bytes.byteLength });
    } catch (error) {
      let failure: unknown = error;
      if (file !== undefined) {
        try {
          await file.close();
        } catch (cleanup) {
          failure = new AggregateError(
            [failure, cleanup],
            "atomic write and file-handle cleanup failed",
          );
        }
      }
      if (!renamed) {
        try {
          await this.#fileSystem.unlink(temporary);
        } catch (cleanup) {
          if (errorCode(cleanup) !== "ENOENT") {
            failure = new AggregateError(
              [failure, cleanup],
              "atomic write and temporary cleanup failed",
            );
          }
        }
      }
      throw new AtomicWriteError(stage, failure, renamed);
    }
  }
}

export interface SlotRecord<T> {
  readonly sequence: number;
  readonly value: T;
}

/** A slot file's codec: `codec`'s record with its sequence (`FsSlottedEnvelopeStore`). */
export function slotCodec<T>(codec: AtomicEnvelopeCodec<T>): AtomicEnvelopeCodec<SlotRecord<T>> {
  return {
    format: codec.format,
    kind: codec.kind,
    maxBytes: codec.maxBytes,
    own(value) {
      const row = exactOwnRecord(value, ["sequence", "value"], [], `${codec.kind} slot`);
      const sequence = nonNegativeInteger(row.sequence, `${codec.kind} slot sequence`);
      if (sequence === 0) throw new TypeError(`${codec.kind} slot sequence must be positive`);
      return { sequence, value: codec.own(row.value) };
    },
  };
}

/** What a slot file held when last read or written: its sequence, or null when it is not valid. */
interface SlotState {
  readonly present: boolean;
  readonly sequence: number | null;
}

/**
 * Whether `bytes` are an envelope some writer wrote whole: UTF-8, one newline-terminated JSON line,
 * and a checksum matching the fields after it, whatever their format, kind or payload.
 */
function envelopeIntact(bytes: Uint8Array): boolean {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return false;
  }
  if (!text.endsWith("\n") || text.slice(0, -1).includes("\n")) return false;
  let decoded: unknown;
  try {
    decoded = JSON.parse(text);
  } catch {
    return false;
  }
  const checksum = (decoded as { readonly checksum?: unknown } | null)?.checksum;
  if (typeof checksum !== "string") return false;
  const prefix = `{"checksum":${JSON.stringify(checksum)},`;
  return (
    text.startsWith(prefix) &&
    hashCanonicalId("b3:", encoder.encode(`{${text.slice(prefix.length, -1)}`)) === checksum
  );
}

/**
 * One record kept in two slot files, `<name>.0.json` and `<name>.1.json`, each an envelope whose
 * checksummed payload carries a sequence number. A write rewrites the slot that does not hold the
 * newest valid record, in place (open emptied, write, fsync), with the next sequence; a read takes
 * the valid slot with the higher sequence. A write cut short leaves its slot torn (not UTF-8, not
 * one JSON line, or a checksum that fails) and the other slot whole. A slot's first write creates
 * it by temporary file, rename and directory fsync, so a slot exists only whole: a first write cut
 * short leaves no slot, and the store reads empty. Against a temporary file and rename on every
 * write this saves the rename and directory fsync on Node, and on the browser folder volume the
 * file create, two journal flushes and the replaced file's removal.
 *
 * The store is its slots' only writer and remembers which slot is newest; a failed write forgets
 * it, so the next write reads both slots again. A write that failed after its bytes may have
 * reached its slot (a failed fsync) leaves that slot suspect: the next write targets it again,
 * since its bytes may read back whole without being durable, and the other slot may hold the only
 * durable record. Two slots that hold no valid record, or the same sequence, refuse as malformed,
 * and so does an intact slot of another format, kind or payload shape (a newer build's): it is not
 * torn, and the older slot is not served in its place.
 */
export class FsSlottedEnvelopeStore<T> {
  readonly #fileSystem: AtomicFileSystem;
  readonly #storageFolder: string | undefined;
  readonly #codec: AtomicEnvelopeCodec<SlotRecord<T>>;
  readonly #paths: readonly [string, string];
  #slots: [SlotState, SlotState] | undefined;
  /** The slot a failed write may have reached, and whether that write created it. */
  #suspect: { readonly slot: 0 | 1; readonly create: boolean } | undefined;

  constructor(
    readonly directory: string,
    name: string,
    readonly codec: AtomicEnvelopeCodec<T>,
    options: AtomicEnvelopeStoreOptions = {},
  ) {
    this.#fileSystem = options.fileSystem ?? nodeAtomicFileSystem;
    this.#storageFolder = options.storageFolder;
    this.#codec = slotCodec(codec);
    this.#paths = [join(directory, `${name}.0.json`), join(directory, `${name}.1.json`)];
  }

  #coded(error: unknown, reason: "unavailable" | "commit-failed"): unknown {
    return this.#storageFolder === undefined
      ? error
      : (storageFolderRefusal(error, this.#storageFolder, reason) ?? error);
  }

  async #readSlot(path: string): Promise<{ state: SlotState; value?: T }> {
    let bytes: Uint8Array;
    try {
      const observed = await this.#fileSystem.lstat(path);
      if (observed.isSymbolicLink() || !observed.isFile())
        throw new AtomicRecordError(this.codec.kind, "slot node must be a regular file");
      bytes = await this.#fileSystem.readFile(path);
    } catch (error) {
      if (errorCode(error) === "ENOENT") return { state: { present: false, sequence: null } };
      throw error;
    }
    try {
      const record = decodeAtomicEnvelope(bytes, this.#codec);
      return { state: { present: true, sequence: record.sequence }, value: record.value };
    } catch (error) {
      // A torn slot: the other one decides. An intact one this codec does not own refuses.
      if (error instanceof AtomicRecordError && !envelopeIntact(bytes))
        return { state: { present: true, sequence: null } };
      throw error;
    }
  }

  async read(): Promise<T | null> {
    try {
      const slots = [await this.#readSlot(this.#paths[0]), await this.#readSlot(this.#paths[1])];
      this.#slots = [slots[0]!.state, slots[1]!.state];
      const newest = this.#newest();
      if (newest !== undefined) return slots[newest]!.value!;
      if (slots.some((slot) => slot.state.present))
        throw new AtomicRecordError(this.codec.kind, "no slot holds a valid record");
      return null;
    } catch (error) {
      this.#slots = undefined;
      throw this.#coded(error, "unavailable");
    }
  }

  /** The slot holding the newest valid record, from what the store last read or wrote. */
  #newest(): 0 | 1 | undefined {
    const [first, second] = this.#slots!;
    if (first.sequence === null) return second.sequence === null ? undefined : 1;
    if (second.sequence === null) return 0;
    if (first.sequence === second.sequence)
      throw new AtomicRecordError(this.codec.kind, "both slots hold one sequence");
    return first.sequence > second.sequence ? 0 : 1;
  }

  async replace(payload: T): Promise<{ readonly kind: "replaced"; readonly bytes: number }> {
    let target: { readonly slot: 0 | 1; readonly create: boolean } | undefined;
    try {
      if (this.#slots === undefined) await this.read();
      const newest = this.#newest();
      const slot = this.#suspect?.slot ?? (newest === 0 ? 1 : 0);
      const sequence = (newest === undefined ? 0 : this.#slots![newest].sequence!) + 1;
      const bytes = encodeAtomicEnvelope({ sequence, value: payload }, this.#codec);
      target = {
        slot,
        create: !this.#slots![slot].present || this.#suspect?.create === true,
      };
      await this.#write(slot, bytes, target.create);
      this.#slots![slot] = { present: true, sequence };
      this.#suspect = undefined;
      return Object.freeze({ kind: "replaced", bytes: bytes.byteLength });
    } catch (error) {
      this.#slots = undefined;
      if (
        target !== undefined &&
        error instanceof AtomicWriteError &&
        error.outcome === "durable-but-unconfirmed"
      )
        this.#suspect = target;
      throw this.#coded(error, "commit-failed");
    }
  }

  /**
   * Writes slot `slot`: in place, or with `create` by temporary file and rename, then a directory
   * fsync. Its AtomicWriteError is `durable-but-unconfirmed` once bytes may have reached the slot.
   */
  async #write(slot: 0 | 1, bytes: Uint8Array, create: boolean): Promise<void> {
    const path = this.#paths[slot];
    // One fixed name: the store is the only writer, and a file a crash left is emptied and reused.
    const temporary = `${path}.tmp`;
    let file: AtomicFileHandle | undefined;
    let stage: AtomicWriteStage = create ? "temp-open" : "slot-open";
    let reached = false;
    try {
      if (create) await this.#fileSystem.mkdir(this.directory);
      file = await this.#fileSystem.open(create ? temporary : path, "w");
      reached = !create;
      stage = "write";
      await file.writeFile(bytes);
      stage = "file-fsync";
      await file.sync();
      await file.close();
      file = undefined;
      if (create) {
        stage = "rename";
        await this.#fileSystem.rename(temporary, path);
        reached = true;
        stage = "directory-fsync";
        const directory = await this.#fileSystem.open(this.directory, "r");
        try {
          await directory.sync();
        } finally {
          await directory.close();
        }
      }
    } catch (error) {
      let failure: unknown = error;
      if (file !== undefined) {
        try {
          await file.close();
        } catch (cleanup) {
          failure = new AggregateError([failure, cleanup], "slot write and close failed");
        }
      }
      throw new AtomicWriteError(stage, failure, reached);
    }
  }
}
