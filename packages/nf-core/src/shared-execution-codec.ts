/**
 * The closed binary record of a `SharedNfExecutionProfile`. Its bytes are identity
 * material (the shared execution id hashes them) and its decode is the deep-freeze round trip
 * qualification uses. Malformed or non-canonical bytes throw a plain `Error`.
 */
import { isCanonicalId, canonicalBytewiseCompare, uvarint } from "@karst/crypto";

import type {
  BindingRef,
  NfExecutionProfile,
  RelaxedNfExecutionProfile,
  MeteredResourcePosture,
  ResourcePosture,
} from "./nf";
import { admittedHostExecutorsV1 } from "./execution-selection";
import { RELAXED_PROFILE_ID } from "./nf";
import type {
  SharedNfExecutionProfile,
  SharedHostBinding,
  SharedCallGrant,
  SharedModuleProfile,
} from "./shared-execution";

const CALL_ABI = "linked-call/1" as const;
const LIVE_VALUE_ABI = "live-value/1" as const;

const ENCODER = new TextEncoder();
const DECODER = new TextDecoder("utf-8", { fatal: true });

function refuse(message: string): never {
  throw new Error(`shared execution profile: ${message}`);
}

function hasUnpairedSurrogate(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      index += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

class Writer {
  readonly parts: Uint8Array[] = [];

  uint(value: number): void {
    if (!Number.isSafeInteger(value) || value < 0)
      refuse(`expected a nonnegative safe integer, received ${String(value)}`);
    this.parts.push(uvarint(value));
  }

  string(value: string): void {
    if (typeof value !== "string" || hasUnpairedSurrogate(value))
      refuse("expected a valid UTF-8 string");
    const bytes = ENCODER.encode(value);
    this.uint(bytes.length);
    this.parts.push(bytes);
  }

  finish(): Uint8Array {
    const size = this.parts.reduce((total, part) => total + part.length, 0);
    const output = new Uint8Array(size);
    let offset = 0;
    for (const part of this.parts) {
      output.set(part, offset);
      offset += part.length;
    }
    return output;
  }
}

class Reader {
  offset = 0;

  constructor(readonly input: Uint8Array) {}

  uint(): number {
    const start = this.offset;
    let value = 0;
    let multiplier = 1;
    for (let count = 0; count < 8; count++) {
      if (this.offset >= this.input.length) refuse("truncated uvarint");
      const byte = this.input[this.offset++]!;
      value += (byte & 0x7f) * multiplier;
      if (!Number.isSafeInteger(value)) refuse("uvarint overflow");
      if ((byte & 0x80) === 0) {
        if (uvarint(value).length !== this.offset - start) refuse("non-canonical uvarint");
        return value;
      }
      multiplier *= 128;
    }
    return refuse("uvarint overflow");
  }

  string(): string {
    const length = this.uint();
    const end = this.offset + length;
    if (end > this.input.length) refuse("truncated string");
    const bytes = this.input.subarray(this.offset, end);
    this.offset = end;
    let value: string;
    try {
      value = DECODER.decode(bytes);
    } catch {
      return refuse("invalid UTF-8 string");
    }
    const canonical = ENCODER.encode(value);
    if (
      canonical.length !== bytes.length ||
      canonical.some((byte, index) => byte !== bytes[index])
    ) {
      refuse("non-canonical UTF-8 string");
    }
    return value;
  }

  done(): void {
    if (this.offset !== this.input.length) refuse("trailing bytes");
  }
}

type Key = readonly string[];

function compareKeys(left: Key, right: Key): number {
  const length = Math.min(left.length, right.length);
  for (let index = 0; index < length; index++) {
    const compared = canonicalBytewiseCompare(left[index]!, right[index]!);
    if (compared !== 0) return compared;
  }
  return left.length - right.length;
}

/** One kind of set-like profile row: its sort key and its codec. */
interface RowCodec<T> {
  readonly label: string;
  readonly key: (row: T) => Key;
  readonly write: (writer: Writer, row: T) => void;
  readonly read: (reader: Reader) => T;
}

/** `rows` in canonical key order; refuses a non-array and a duplicate key. */
function sortedRows<T>(rows: readonly T[], codec: RowCodec<T>): readonly T[] {
  if (!Array.isArray(rows)) refuse(`${codec.label} must be an array`);
  const sorted = [...rows].sort((left, right) => compareKeys(codec.key(left), codec.key(right)));
  for (let index = 1; index < sorted.length; index++) {
    if (compareKeys(codec.key(sorted[index - 1]!), codec.key(sorted[index]!)) === 0)
      refuse(`duplicate ${codec.label} key`);
  }
  return sorted;
}

function writeRows<T>(writer: Writer, rows: readonly T[], codec: RowCodec<T>): void {
  const sorted = sortedRows(rows, codec);
  writer.uint(sorted.length);
  for (const row of sorted) codec.write(writer, row);
}

function readRows<T>(reader: Reader, codec: RowCodec<T>): T[] {
  const count = reader.uint();
  const rows: T[] = [];
  let previous: Key | undefined;
  for (let index = 0; index < count; index++) {
    const row = codec.read(reader);
    const key = codec.key(row);
    if (previous !== undefined && compareKeys(previous, key) >= 0)
      refuse(`unsorted or duplicate ${codec.label} key`);
    previous = key;
    rows.push(row);
  }
  return rows;
}

function requiredString(value: string, label: string): string {
  if (typeof value !== "string" || value.length === 0 || hasUnpairedSurrogate(value)) {
    refuse(`${label} must be a non-empty valid string`);
  }
  return value;
}

function writeRequired(writer: Writer, value: string, label: string): void {
  writer.string(requiredString(value, label));
}

function readRequired(reader: Reader, label: string): string {
  return requiredString(reader.string(), label);
}

function canonicalPath(value: string, label: string): string {
  requiredString(value, label);
  const segments = value.split("/");
  if (
    value.startsWith("/") ||
    value.endsWith("/") ||
    value.includes("\\") ||
    segments.some((segment) => segment === "" || segment === "." || segment === "..")
  ) {
    refuse(`${label} is not a canonical project path`);
  }
  return value;
}

function writePath(writer: Writer, value: string, label: string): void {
  writer.string(canonicalPath(value, label));
}

function readPath(reader: Reader, label: string): string {
  return canonicalPath(reader.string(), label);
}

function digest(value: string, label: string): string {
  if (typeof value !== "string" || !isCanonicalId("b3:", value))
    refuse(`${label} must be a b3 content id`);
  return value;
}

function writeEnum<const T extends string>(
  writer: Writer,
  value: T,
  values: readonly T[],
  label: string,
): void {
  const tag = values.indexOf(value);
  if (tag < 0) refuse(`unknown ${label}: ${String(value)}`);
  writer.uint(tag);
}

function readEnum<const T extends string>(reader: Reader, values: readonly T[], label: string): T {
  const tag = reader.uint();
  const value = values[tag];
  if (value === undefined) refuse(`unknown ${label} tag ${tag}`);
  return value;
}

function writeBindingRef(writer: Writer, binding: BindingRef): void {
  writePath(writer, binding.modulePath, "binding module path");
  writeRequired(writer, binding.localName, "binding local name");
}

function readBindingRef(reader: Reader): BindingRef {
  return {
    modulePath: readPath(reader, "binding module path"),
    localName: readRequired(reader, "binding local name"),
  };
}

function writePosture(writer: Writer, posture: ResourcePosture): void {
  writer.uint(posture.fuel);
  writer.uint(posture.allocation);
  writer.uint(posture.deadlineMs);
  writeEnum(
    writer,
    posture.nfMetering,
    ["deterministic", "disabled"] as const,
    "NF metering posture",
  );
  writeEnum(
    writer,
    posture.externalMetering,
    ["worker-ops-ceilings-only"] as const,
    "external metering posture",
  );
}

function readPosture(reader: Reader): ResourcePosture {
  return {
    fuel: reader.uint(),
    allocation: reader.uint(),
    deadlineMs: reader.uint(),
    nfMetering: readEnum(reader, ["deterministic", "disabled"] as const, "NF metering posture"),
    externalMetering: readEnum(
      reader,
      ["worker-ops-ceilings-only"] as const,
      "external metering posture",
    ),
  };
}

function writeStrictProfile(writer: Writer, profile: NfExecutionProfile): void {
  writeEnum(writer, profile.id, ["bounded-nf/server-v1"] as const, "execution profile id");
  writeRequired(writer, profile.interpreterAbi, "interpreter ABI");
  writeRequired(writer, profile.workerEnvironmentAbi, "worker environment ABI");
  writeEnum(writer, profile.externalCallAbi, [CALL_ABI], "call ABI");
  writeEnum(writer, profile.projection, ["server"] as const, "profile projection");
  writeEnum(
    writer,
    profile.interpreterAmbientAuthority,
    ["none"] as const,
    "interpreter ambient authority",
  );
  writeEnum(
    writer,
    profile.externalTargetTrust,
    ["permissive-server-module"] as const,
    "external target trust",
  );
  writeRequired(writer, profile.capabilityPolicyId, "capability policy id");
  writePosture(writer, profile.activationResources);
  writePosture(writer, profile.invocationResources);
}

function readStrictProfile(reader: Reader): NfExecutionProfile {
  return {
    id: readEnum(reader, ["bounded-nf/server-v1"] as const, "execution profile id"),
    interpreterAbi: readRequired(reader, "interpreter ABI"),
    workerEnvironmentAbi: readRequired(reader, "worker environment ABI"),
    externalCallAbi: readEnum(reader, [CALL_ABI], "call ABI"),
    projection: readEnum(reader, ["server"] as const, "profile projection"),
    interpreterAmbientAuthority: readEnum(
      reader,
      ["none"] as const,
      "interpreter ambient authority",
    ),
    externalTargetTrust: readEnum(
      reader,
      ["permissive-server-module"] as const,
      "external target trust",
    ),
    capabilityPolicyId: readRequired(reader, "capability policy id"),
    activationResources: readPosture(reader),
    invocationResources: readPosture(reader),
  };
}

function writeRelaxedPosture(writer: Writer, posture: MeteredResourcePosture): void {
  writer.uint(posture.fuel);
  writer.uint(posture.allocation);
  writer.uint(posture.deadlineMs);
  writeEnum(writer, posture.nfMetering, ["deterministic"] as const, "relaxed NF metering posture");
}

function readRelaxedPosture(reader: Reader): MeteredResourcePosture {
  return {
    fuel: reader.uint(),
    allocation: reader.uint(),
    deadlineMs: reader.uint(),
    nfMetering: readEnum(reader, ["deterministic"] as const, "relaxed NF metering posture"),
  };
}

function relaxedProfileId(value: string): typeof RELAXED_PROFILE_ID {
  if (value !== RELAXED_PROFILE_ID)
    refuse(`unknown relaxed execution profile id: ${String(value)}`);
  return value;
}

function writeRelaxedProfile(writer: Writer, profile: RelaxedNfExecutionProfile): void {
  // The literal id is authority. A singleton enum would reuse tag 0 after a
  // profile bump, silently interpreting old bytes under the successor table.
  writer.string(relaxedProfileId(profile.id));
  writeEnum(
    writer,
    profile.projection,
    ["client", "server"] as const,
    "relaxed profile projection",
  );
  writeRequired(writer, profile.interpreterAbi, "interpreter ABI");
  writeEnum(writer, profile.crossing, ["relaxed"] as const, "relaxed crossing mode");
  writeEnum(writer, profile.externalCallAbi, [CALL_ABI], "call ABI");
  writeEnum(writer, profile.liveValueAbi, [LIVE_VALUE_ABI], "live-value ABI");
  writeRelaxedPosture(writer, profile.activationResources);
  writeRelaxedPosture(writer, profile.invocationResources);
}

function readRelaxedProfile(reader: Reader): RelaxedNfExecutionProfile {
  return {
    id: relaxedProfileId(reader.string()),
    projection: readEnum(reader, ["client", "server"] as const, "relaxed profile projection"),
    interpreterAbi: readRequired(reader, "interpreter ABI"),
    crossing: readEnum(reader, ["relaxed"] as const, "relaxed crossing mode"),
    externalCallAbi: readEnum(reader, [CALL_ABI], "call ABI"),
    liveValueAbi: readEnum(reader, [LIVE_VALUE_ABI], "live-value ABI"),
    activationResources: readRelaxedPosture(reader),
    invocationResources: readRelaxedPosture(reader),
  };
}

function deepFreeze<T>(value: T): T {
  if (typeof value !== "object" || value === null || Object.isFrozen(value)) return value;
  for (const nested of Object.values(value)) deepFreeze(nested);
  return Object.freeze(value);
}

const MODULE_ROWS: RowCodec<SharedModuleProfile> = {
  label: "module profile",
  key: (row) => [row.modulePath],
  write: (out, row) => {
    writePath(out, row.modulePath, "profile module");
    writeEnum(out, row.profile, ["relaxed", "strict"], "module profile");
  },
  read: (input) => ({
    modulePath: readPath(input, "profile module"),
    profile: readEnum(input, ["relaxed", "strict"] as const, "module profile"),
  }),
};

const HOST_BINDING_ROWS: RowCodec<SharedHostBinding> = {
  label: "host binding",
  key: (row) => [row.slot, row.profile],
  write: (out, row) => {
    writeRequired(out, row.slot, "host slot");
    writeRequired(out, row.installedLibraryId, "installed library identity");
    writeRequired(out, row.specifier, "host library specifier");
    writeRequired(out, row.exportName, "host export");
    writeEnum(out, row.profile, ["relaxed", "strict"], "host profile");
    writeEnum(out, row.operation, ["call", "data", "live"], "host operation");
    writeEnum(out, row.adapter, ["strict-data/v1", "relaxed-live/v1"], "host adapter");
  },
  read: (input) => ({
    slot: readRequired(input, "host slot"),
    installedLibraryId: readRequired(input, "installed library identity"),
    specifier: readRequired(input, "host library specifier"),
    exportName: readRequired(input, "host export"),
    profile: readEnum(input, ["relaxed", "strict"] as const, "host profile"),
    operation: readEnum(input, ["call", "data", "live"] as const, "host operation"),
    adapter: readEnum(input, ["strict-data/v1", "relaxed-live/v1"] as const, "host adapter"),
  }),
};

const CALL_GRANT_ROWS: RowCodec<SharedCallGrant> = {
  label: "call grant",
  key: (row) => [row.from.modulePath, row.from.localName],
  write: (out, row) => {
    writeBindingRef(out, row.from);
    writeBindingRef(out, row.to);
    out.string(digest(row.targetNodeId, "grant target node"));
    writeEnum(out, row.operation, ["call"], "grant operation");
    writeEnum(out, row.adapter, ["strict-data/v1"], "grant adapter");
  },
  read: (input) => ({
    from: readBindingRef(input),
    to: readBindingRef(input),
    targetNodeId: digest(input.string(), "grant target node"),
    operation: readEnum(input, ["call"] as const, "grant operation"),
    adapter: readEnum(input, ["strict-data/v1"] as const, "grant adapter"),
  }),
};

/** The fields before the module rows. */
type ProfileHead = Pick<
  SharedNfExecutionProfile,
  "id" | "projection" | "sourceOwner" | "defaults" | "programProfile"
>;

function writeHead(writer: Writer, profile: ProfileHead): void {
  writeEnum(writer, profile.id, ["unified-interpreter/v1"], "shared profile id");
  writeEnum(writer, profile.projection, ["client", "server"], "shared projection");
  writeEnum(writer, profile.sourceOwner, ["project", "program"], "source owner");
  const { client, server } = profile.defaults.defaultExecutor;
  if (admittedHostExecutorsV1(client, server) === undefined)
    refuse("unsupported default executor pair");
  writeEnum(writer, client, ["esm", "interpreter"], "default client executor");
  writeEnum(writer, server, ["esm", "interpreter"], "default server executor");
  writeEnum(writer, profile.defaults.interpreterProfile, ["relaxed", "strict"], "default profile");
  writeEnum(
    writer,
    profile.programProfile ?? "none",
    ["none", "relaxed", "strict"],
    "program profile",
  );
}

function readHead(reader: Reader): ProfileHead {
  const id = readEnum(reader, ["unified-interpreter/v1"] as const, "shared profile id");
  const projection = readEnum(reader, ["client", "server"] as const, "shared projection");
  const sourceOwner = readEnum(reader, ["project", "program"] as const, "source owner");
  const defaultExecutor =
    admittedHostExecutorsV1(
      readEnum(reader, ["esm", "interpreter"] as const, "default client executor"),
      readEnum(reader, ["esm", "interpreter"] as const, "default server executor"),
    ) ?? refuse("unsupported default executor pair");
  const defaults = {
    defaultExecutor,
    interpreterProfile: readEnum(reader, ["relaxed", "strict"] as const, "default profile"),
  };
  const programProfile = readEnum(
    reader,
    ["none", "relaxed", "strict"] as const,
    "program profile",
  );
  return {
    id,
    projection,
    sourceOwner,
    defaults,
    programProfile: programProfile === "none" ? null : programProfile,
  };
}

/** Closed shared profile record: every module selection, binding and grant is identity material. */
export function encodeSharedNfExecutionProfile(profile: SharedNfExecutionProfile): Uint8Array {
  const writer = new Writer();
  writeHead(writer, profile);
  writeRows(writer, profile.modules, MODULE_ROWS);
  writeRelaxedProfile(writer, profile.relaxed);
  writeStrictProfile(writer, profile.strict);
  writeRows(writer, profile.hostBindings, HOST_BINDING_ROWS);
  writeRows(writer, profile.callGrants, CALL_GRANT_ROWS);
  return writer.finish();
}

export function decodeSharedNfExecutionProfile(bytes: Uint8Array): SharedNfExecutionProfile {
  if (!(bytes instanceof Uint8Array)) refuse("must be bytes");
  const reader = new Reader(bytes);
  const head = readHead(reader);
  const modules = readRows(reader, MODULE_ROWS);
  const relaxed = readRelaxedProfile(reader);
  const strict = readStrictProfile(reader);
  const hostBindings = readRows(reader, HOST_BINDING_ROWS);
  const callGrants = readRows(reader, CALL_GRANT_ROWS);
  reader.done();
  return deepFreeze({ ...head, modules, relaxed, strict, hostBindings, callGrants });
}

/**
 * A profile's codec bytes and the profile they decode to (`encodeSharedNfExecutionProfileV1`).
 * Opaque beyond these two fields: it also holds where each row's bytes lie in `bytes`.
 */
export interface SharedNfExecutionProfileEncodingV1 {
  /** Shared with later encodings that reuse its rows: never mutated. */
  readonly bytes: Uint8Array;
  readonly profile: SharedNfExecutionProfile;
}

/** Per row section, in byte order: row `i` of the profile's section is `bytes[starts[i], starts[i + 1])`. */
type RowStarts = readonly [
  modules: Uint32Array,
  hostBindings: Uint32Array,
  callGrants: Uint32Array,
];
const rowStarts = new WeakMap<SharedNfExecutionProfileEncodingV1, RowStarts>();

/** Whether `row` has every field of `before`, a decoded (closed) row, with the same value. */
function sameClosedRow(before: object, row: object): boolean {
  for (const [name, value] of Object.entries(before)) {
    const other = (row as Record<string, unknown>)[name];
    if (typeof value === "object" && value !== null) {
      if (typeof other !== "object" || other === null || !sameClosedRow(value, other)) return false;
    } else if (value !== other) {
      return false;
    }
  }
  return true;
}

/**
 * `rows` in key order, decoded, with each row's bytes: an equal row of `before` (in key order) is
 * taken with its bytes; any other row is written and read back.
 */
function encodeRows<T>(
  rows: readonly T[],
  codec: RowCodec<T>,
  before:
    | { readonly rows: readonly T[]; readonly starts: Uint32Array; readonly bytes: Uint8Array }
    | undefined,
): { readonly rows: readonly T[]; readonly bytes: readonly Uint8Array[] } {
  const out: T[] = [];
  const bytes: Uint8Array[] = [];
  let at = 0;
  for (const row of sortedRows(rows, codec)) {
    if (before !== undefined) {
      const key = codec.key(row);
      let order = -1;
      while (at < before.rows.length) {
        order = compareKeys(codec.key(before.rows[at]!), key);
        if (order >= 0) break;
        at += 1;
      }
      if (order === 0 && sameClosedRow(before.rows[at] as object, row as object)) {
        out.push(before.rows[at]!);
        bytes.push(before.bytes.subarray(before.starts[at], before.starts[at + 1]));
        at += 1;
        continue;
      }
    }
    const writer = new Writer();
    codec.write(writer, row);
    const written = writer.finish();
    const reader = new Reader(written);
    out.push(deepFreeze(codec.read(reader)));
    reader.done();
    bytes.push(written);
  }
  return { rows: Object.freeze(out), bytes };
}

/**
 * `encodeSharedNfExecutionProfile(profile)` and `decodeSharedNfExecutionProfile` of its bytes,
 * built row by row: a module, host binding or call grant row equal to one of `previous`'s keeps that
 * row's bytes and decoded value, and only the other rows are written and read back. The result is
 * the same with or without `previous`. It throws whenever a cold encode and decode of `profile`
 * would; a row it reads back may refuse first, with that row's message.
 */
export function encodeSharedNfExecutionProfileV1(
  profile: SharedNfExecutionProfile,
  previous?: SharedNfExecutionProfileEncodingV1,
): SharedNfExecutionProfileEncodingV1 {
  const starts = previous === undefined ? undefined : rowStarts.get(previous);
  const before = <T>(rows: readonly T[] | undefined, index: number) =>
    starts === undefined
      ? undefined
      : { rows: rows!, starts: starts[index]!, bytes: previous!.bytes };
  // The cold encoder's order of sections.
  const head = new Writer();
  writeHead(head, profile);
  const modules = encodeRows(profile.modules, MODULE_ROWS, before(previous?.profile.modules, 0));
  const members = new Writer();
  writeRelaxedProfile(members, profile.relaxed);
  writeStrictProfile(members, profile.strict);
  const sections = [
    modules,
    encodeRows(profile.hostBindings, HOST_BINDING_ROWS, before(previous?.profile.hostBindings, 1)),
    encodeRows(profile.callGrants, CALL_GRANT_ROWS, before(previous?.profile.callGrants, 2)),
  ] as const;

  const headBytes = head.finish();
  const memberBytes = members.finish();
  const out = new Writer();
  let size = 0;
  const add = (part: Uint8Array) => {
    out.parts.push(part);
    size += part.length;
  };
  const section = (index: number) => {
    const { bytes } = sections[index]!;
    add(uvarint(bytes.length));
    const at = new Uint32Array(bytes.length + 1);
    for (const [row, part] of bytes.entries()) {
      at[row] = size;
      add(part);
    }
    at[bytes.length] = size;
    return at;
  };
  add(headBytes);
  const moduleStarts = section(0);
  add(memberBytes);
  const encoded = [moduleStarts, section(1), section(2)] as const;

  const headReader = new Reader(headBytes);
  const decodedHead = readHead(headReader);
  headReader.done();
  const memberReader = new Reader(memberBytes);
  const relaxed = readRelaxedProfile(memberReader);
  const strict = readStrictProfile(memberReader);
  memberReader.done();
  const encoding: SharedNfExecutionProfileEncodingV1 = Object.freeze({
    bytes: out.finish(),
    profile: deepFreeze({
      ...decodedHead,
      modules: sections[0].rows,
      relaxed,
      strict,
      hostBindings: sections[1].rows,
      callGrants: sections[2].rows,
    }),
  });
  rowStarts.set(encoding, encoded);
  return encoding;
}
