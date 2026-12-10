import {
  hashCanonicalId,
  isCanonicalId,
  bytesToHex,
  canonicalBytewiseCompare,
  lengthPrefixedBytes,
  lengthPrefixedUtf8,
  uvarint,
  uvarintByteLength,
  writeUvarint,
} from "@karst/crypto";

import { workCount } from "@karst/crypto/work";

import type { FinalProjectHeadRefV2 } from "./final-project-transition-codecs";
import {
  parsePartTreeRefV1,
  partTreeRefJsonV1,
  partTreeRefV1,
  partTreeV1,
  readPartTreeV1,
  type PartTreeRefV1,
  type PartTreeV1,
} from "./part-tree";
import {
  compareAuthoredDeclarationRefs,
  encodeAuthoredDeclarationRef,
  type AuthoredDeclarationRef,
} from "./project-correspondence";
// Kind and role tags are generated from the NF kind schema.
import {
  AUTHORED_NF_CHILD_ROLES,
  AUTHORED_NF_CHILD_ROLES_BY_KIND,
  AUTHORED_NORM_KINDS,
  type AuthoredNfChildRole,
  type AuthoredNormKind,
} from "./authored-nf-vocabulary.gen";

export {
  AUTHORED_NF_CHILD_ROLES,
  AUTHORED_NF_CHILD_ROLES_BY_KIND,
  AUTHORED_NORM_KINDS,
  type AuthoredNfChildRole,
  type AuthoredNormKind,
};

export const AUTHORED_SITE_ROSTER_DOMAIN = "authored-site-roster-v8";
/** Domain of one module part's id: the rows of one module, without the head. */
export const AUTHORED_SITE_ROSTER_PART_DOMAIN = "authored-site-roster-part-v2";
const PROGRAM_AUTHORED_SITE_ROSTER_DOMAIN = "program-authored-site-roster-v9";
/** Domain of a roster's content id over some of its modules: their parts, without the head. */
const AUTHORED_SITE_ROSTER_CONTENT_DOMAIN = "authored-site-roster-content-v1";
export const AUTHORED_SITE_ROSTER_REVISION = 1 as const;
export const AUTHORED_SITE_CONTAINER_KINDS = Object.freeze(["module", "declaration"] as const);
export const AUTHORED_SITE_ROW_KINDS = Object.freeze([
  "declaration",
  "statement",
  "block",
  "element",
] as const);
export const AUTHORED_ELEMENT_HEAD_KINDS = Object.freeze([
  "intrinsic",
  "component",
  "control-flow",
  "fragment",
  "lexical",
] as const);
export const AUTHORED_CONTROL_FLOW_BINDINGS = Object.freeze([
  "Show",
  "For",
  "Switch",
  "Match",
  "Loading",
  "Errored",
  "Repeat",
  "Reveal",
] as const);
/** Specifiers that export Solid's controls; `@solidjs/web` re-exports `solid-js`'s. */
export const SOLID_CONTROL_SPECIFIERS: ReadonlySet<string> = new Set(["solid-js", "@solidjs/web"]);

/**
 * NF kinds that may own one declaration row. ExprStmt is also a statement kind.
 * `InlineServerFunction` cannot own a row (an expression, never a declaration).
 */
export const AUTHORED_DECLARATION_NORM_KINDS = Object.freeze([
  "VarDecl",
  "ExprStmt",
  "FuncDecl",
  "InlineServerCallableDecl",
  "CoreActionDecl",
  "RouterClientActionDecl",
  "RouterServerActionDecl",
  "RouterClientQueryDecl",
  "RouterServerQueryDecl",
  "TypeAliasDecl",
  "InterfaceDecl",
  "ImportDecl",
  "NamespaceImportDecl",
  "ComponentDecl",
  "ClassDecl",
  "EnumDecl",
] as const satisfies readonly AuthoredNormKind[]);

/** Non-declaration source statements. ExprStmt may instead be an authenticated seed declaration. */
export const AUTHORED_STATEMENT_NORM_KINDS = Object.freeze([
  "ExprStmt",
  "Return",
  "If",
  "While",
  "ForOf",
  "SwitchStmt",
  "Break",
  "Continue",
  "Throw",
  "Try",
  "For",
  "SideEffectImport",
  "GlobalAugmentation",
] as const satisfies readonly AuthoredNormKind[]);

export type AuthoredDeclarationNormKind = (typeof AUTHORED_DECLARATION_NORM_KINDS)[number];
export type AuthoredStatementNormKind = (typeof AUTHORED_STATEMENT_NORM_KINDS)[number];

export type AuthoredSiteRosterId = `b3:${string}`;

export type AuthoredSiteContainer =
  | { readonly kind: "module"; readonly modulePath: string }
  | { readonly kind: "declaration"; readonly declaration: AuthoredDeclarationRef };

export interface AuthoredSiteRef {
  readonly container: AuthoredSiteContainer;
  readonly siteId: string;
}

export interface AuthoredSiteAddress {
  readonly rosterId: AuthoredSiteRosterId;
  readonly ref: AuthoredSiteRef;
}

export interface AuthoredNfPathStep {
  readonly parentKind: AuthoredNormKind;
  readonly role: AuthoredNfChildRole;
  readonly index: number;
}

export interface AuthoredSourceSpan {
  readonly start: number;
  readonly end: number;
}

export type AuthoredElementHead =
  | { readonly kind: "intrinsic"; readonly tag: string }
  | {
      readonly kind: "component";
      readonly binding: AuthoredDeclarationRef;
      readonly members?: readonly string[];
    }
  /**
   * A component value read from a lexical binding that has no declaration ref: a parameter, a
   * loop or catch binding, or a declaration nested below a module or component body. `name` is
   * that binding's name at the element. It names no roster row, so two heads are the same head
   * only by spelling.
   */
  | { readonly kind: "lexical"; readonly name: string; readonly members?: readonly string[] }
  | {
      readonly kind: "control-flow";
      readonly binding: (typeof AUTHORED_CONTROL_FLOW_BINDINGS)[number];
    }
  | { readonly kind: "fragment" };

/** One attribute whose value is a literal: its name and the content id of the value node. */
export interface AuthoredLiteralAttribute {
  readonly name: string;
  readonly valueId: `b3:${string}`;
}

/**
 * An element's authored attributes as identity evidence. `literal` is sorted by name and holds only
 * string, number, boolean and null values. `nonLiteral` says the element also has an expression
 * value, a spread or a `ref`, whose values are not identity.
 */
export interface AuthoredElementAttributes {
  readonly literal: readonly AuthoredLiteralAttribute[];
  readonly nonLiteral: boolean;
}

export interface AuthoredSourceRow {
  readonly ref: AuthoredSiteRef;
  readonly sourceParent: AuthoredSiteRef | null;
  readonly occurrencePath: readonly AuthoredNfPathStep[];
  readonly contentId: `b3:${string}`;
  readonly span: AuthoredSourceSpan;
}

export type AuthoredSiteRosterRow = AuthoredSourceRow &
  (
    | {
        readonly kind: "declaration";
        readonly nfKind: AuthoredDeclarationNormKind;
        readonly declarations: readonly AuthoredDeclarationRef[];
      }
    | { readonly kind: "statement"; readonly nfKind: AuthoredStatementNormKind }
    | { readonly kind: "block" }
    | {
        readonly kind: "element";
        readonly head: AuthoredElementHead;
        readonly syntacticParent: AuthoredSiteRef | null;
        readonly childPath: readonly AuthoredNfPathStep[];
        readonly attributes: AuthoredElementAttributes;
      }
  );

export type AuthoredSiteRowKind = AuthoredSiteRosterRow["kind"];

export interface AuthoredSiteRosterPayloadV1 {
  readonly revision: 1;
  readonly head: FinalProjectHeadRefV2;
  readonly rows: readonly AuthoredSiteRosterRow[];
}

export interface AuthoredSiteRoster extends AuthoredSiteRosterPayloadV1 {
  readonly rosterId: AuthoredSiteRosterId;
}

/** A program roster binds its real saved head, or an explicit unsaved creation basis. */
export interface ProgramAuthoredSiteBasisV1 {
  readonly kind: "program";
  readonly programId: string;
  readonly revisionId: `mpr1_b3:${string}` | null;
  readonly sourceId: `b3:${string}`;
}
export interface ProgramAuthoredSiteRosterV1 {
  readonly revision: 2;
  readonly basis: ProgramAuthoredSiteBasisV1;
  readonly rosterId: AuthoredSiteRosterId;
  readonly rows: readonly AuthoredSiteRosterRow[];
}
export type SourceAuthoredSiteRosterV1 = AuthoredSiteRoster | ProgramAuthoredSiteRosterV1;

/** A content-addressed module part; a roster names its parts through a part tree keyed by path. */
export interface AuthoredSiteRosterPartV1 {
  readonly modulePath: string;
  readonly partId: AuthoredSiteRosterId;
  /** Canonical `LP(uvarint(rowCount) || LP(row)*)` part bytes. */
  readonly bytes: Uint8Array;
}

export type AuthoredSiteRosterIndexV1 =
  | {
      readonly kind: "project";
      readonly rosterId: AuthoredSiteRosterId;
      readonly head: FinalProjectHeadRefV2;
      readonly root: PartTreeRefV1;
    }
  | {
      readonly kind: "program";
      readonly rosterId: AuthoredSiteRosterId;
      readonly basis: ProgramAuthoredSiteBasisV1;
      readonly root: PartTreeRefV1;
    };

export type AuthoredSiteRosterErrorReason =
  | "malformed-roster"
  | "duplicate-site"
  | "duplicate-occurrence"
  | "site-allocation-mismatch"
  | "duplicate-declaration"
  | "unresolved-container"
  | "source-parent-missing"
  | "source-parent-path-mismatch"
  | "syntactic-parent-missing"
  | "syntactic-parent-mismatch"
  | "roster-id-mismatch"
  | "malformed-address"
  | "stale-address"
  | "non-member-address"
  | "wrong-row-kind";

export class AuthoredSiteRosterError extends Error {
  constructor(
    readonly reason: AuthoredSiteRosterErrorReason,
    message: string,
  ) {
    super(`authored site roster: ${message}`);
    this.name = "AuthoredSiteRosterError";
  }
}

const DECODER = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const MAX_CANONICAL_BYTES = 4 * 1024 * 1024;
const TYPED_ARRAY_BYTE_LENGTH = Object.getOwnPropertyDescriptor(
  Object.getPrototypeOf(Uint8Array.prototype) as object,
  "byteLength",
)!.get!;
const SITE_ID = /^s(?:0|[1-9][0-9]*)$/u;
const KIND_TAG = new Map(AUTHORED_NORM_KINDS.map((kind, index) => [kind, index]));
const ROLE_TAG = new Map(AUTHORED_NF_CHILD_ROLES.map((role, index) => [role, index]));
const DECLARATION_KIND_SET: ReadonlySet<AuthoredNormKind> = new Set(
  AUTHORED_DECLARATION_NORM_KINDS,
);
const STATEMENT_KIND_SET: ReadonlySet<AuthoredNormKind> = new Set(AUTHORED_STATEMENT_NORM_KINDS);

function fail(reason: AuthoredSiteRosterErrorReason, message: string): never {
  throw new AuthoredSiteRosterError(reason, message);
}

function checkCanonicalLength(length: number): void {
  if (length > MAX_CANONICAL_BYTES) fail("malformed-roster", "canonical bytes exceed 4 MiB");
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const length = parts.reduce((total, part) => total + part.byteLength, 0);
  checkCanonicalLength(length);
  const output = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.byteLength;
  }
  return output;
}

function wellFormedText(value: unknown, at: string, allowEmpty = false): string {
  if (typeof value !== "string" || (!allowEmpty && value.length === 0)) {
    return fail("malformed-roster", `${at} must be ${allowEmpty ? "text" : "non-empty text"}`);
  }
  for (let index = 0; index < value.length; index += 1) {
    const unit = value.charCodeAt(index);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) {
        return fail("malformed-roster", `${at} contains an unpaired surrogate`);
      }
      index += 1;
    } else if (unit >= 0xdc00 && unit <= 0xdfff) {
      return fail("malformed-roster", `${at} contains an unpaired surrogate`);
    }
  }
  return value;
}

function canonicalModulePath(value: unknown, at: string): string {
  const path = wellFormedText(value, at);
  if (
    path.startsWith("/") ||
    path.includes("\\") ||
    path.includes("\0") ||
    /^[A-Za-z]:/u.test(path) ||
    path.includes("://") ||
    path.split("/").some((part) => part.length === 0 || part === "." || part === "..")
  )
    return fail("malformed-roster", `${at} must be a canonical project-relative path`);
  return path;
}

function uint(value: unknown, at: string): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 0 ||
    Object.is(value, -0)
  ) {
    return fail("malformed-roster", `${at} must be a nonnegative safe integer`);
  }
  return value;
}

type DataRecord = Record<string, unknown>;

function snapshotRecord(value: unknown, at: string, expectedKeys?: readonly string[]): DataRecord {
  try {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      return fail("malformed-roster", `${at} must be a record`);
    }
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      return fail("malformed-roster", `${at} must use the ordinary or null prototype`);
    }
    const output = Object.create(null) as DataRecord;
    const keys = Reflect.ownKeys(value);
    for (const key of keys) {
      if (typeof key !== "string") return fail("malformed-roster", `${at} has a symbol key`);
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (descriptor === undefined || !descriptor.enumerable || !("value" in descriptor)) {
        return fail("malformed-roster", `${at}.${key} must be an own enumerable data property`);
      }
      output[key] = descriptor.value;
    }
    if (
      expectedKeys !== undefined &&
      (keys.length !== expectedKeys.length ||
        keys.some((key) => !expectedKeys.includes(key as string)))
    ) {
      return fail("malformed-roster", `${at} has missing or unexpected fields`);
    }
    return output;
  } catch (error) {
    if (error instanceof AuthoredSiteRosterError) throw error;
    return fail("malformed-roster", `${at} could not be snapshotted`);
  }
}

function exactRecord(value: unknown, keys: readonly string[], at: string): DataRecord {
  return snapshotRecord(value, at, keys);
}

function exactOwnedRecord(record: DataRecord, keys: readonly string[], at: string): DataRecord {
  const actual = Object.keys(record);
  if (actual.length !== keys.length || actual.some((key) => !keys.includes(key))) {
    return fail("malformed-roster", `${at} has missing or unexpected fields`);
  }
  return record;
}

function snapshotArray<T>(
  value: unknown,
  at: string,
  snapshot: (value: unknown, at: string) => T,
): readonly T[] {
  try {
    if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype) {
      return fail("malformed-roster", `${at} must be an ordinary array`);
    }
    const length = Object.getOwnPropertyDescriptor(value, "length")?.value;
    if (
      !Number.isSafeInteger(length) ||
      length < 0 ||
      Reflect.ownKeys(value).length !== length + 1
    ) {
      return fail("malformed-roster", `${at} must be a dense array without extra keys`);
    }
    const output: T[] = [];
    for (let index = 0; index < length; index += 1) {
      const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
      if (descriptor === undefined || !descriptor.enumerable || !("value" in descriptor)) {
        return fail("malformed-roster", `${at}[${index}] must be an own enumerable data property`);
      }
      output.push(snapshot(descriptor.value, `${at}[${index}]`));
    }
    return Object.freeze(output);
  } catch (error) {
    if (error instanceof AuthoredSiteRosterError) throw error;
    return fail("malformed-roster", `${at} could not be snapshotted`);
  }
}

function lpText(value: string): Uint8Array {
  const bytes = lengthPrefixedUtf8(wellFormedText(value, "canonical text", true));
  checkCanonicalLength(bytes.byteLength);
  return bytes;
}

function lpBytes(value: Uint8Array): Uint8Array {
  checkCanonicalLength(uvarintByteLength(value.byteLength) + value.byteLength);
  return lengthPrefixedBytes(value);
}

function byteCompare(left: Uint8Array, right: Uint8Array): number {
  const length = Math.min(left.byteLength, right.byteLength);
  for (let index = 0; index < length; index += 1) {
    if (left[index] !== right[index]) return left[index]! - right[index]!;
  }
  return left.byteLength - right.byteLength;
}

function snapshotCanonicalBytes(
  value: unknown,
  reason: "malformed-roster" | "malformed-address",
  at: string,
): Uint8Array {
  try {
    if (!(value instanceof Uint8Array)) fail(reason, `${at} must be a Uint8Array`);
    const byteLength = TYPED_ARRAY_BYTE_LENGTH.call(value) as number;
    if (byteLength > MAX_CANONICAL_BYTES) {
      fail(reason, `${at} must be at most 4 MiB`);
    }
    const owned = new Uint8Array(byteLength);
    Uint8Array.prototype.set.call(owned, value);
    return owned;
  } catch (error) {
    if (error instanceof AuthoredSiteRosterError) throw error;
    return fail(reason, `${at} could not be snapshotted`);
  }
}

function snapshotDeclaration(value: unknown, at: string): AuthoredDeclarationRef {
  const broad = snapshotRecord(value, at);
  const scope = broad.scope;
  const keys =
    scope === "module"
      ? ["scope", "modulePath", "localName"]
      : ["scope", "modulePath", "componentName", "localName"];
  const record = exactOwnedRecord(broad, keys, at);
  const modulePath = canonicalModulePath(record.modulePath, `${at}.modulePath`);
  const localName = wellFormedText(record.localName, `${at}.localName`);
  if (scope === "module") return Object.freeze({ scope, modulePath, localName });
  if (scope !== "component") return fail("malformed-roster", `${at}.scope is invalid`);
  return Object.freeze({
    scope,
    modulePath,
    componentName: wellFormedText(record.componentName, `${at}.componentName`),
    localName,
  });
}

function snapshotContainer(value: unknown, at: string): AuthoredSiteContainer {
  const broad = snapshotRecord(value, at);
  if (broad.kind === "module") {
    const row = exactOwnedRecord(broad, ["kind", "modulePath"], at);
    return Object.freeze({
      kind: "module",
      modulePath: canonicalModulePath(row.modulePath, `${at}.modulePath`),
    });
  }
  if (broad.kind === "declaration") {
    const row = exactOwnedRecord(broad, ["kind", "declaration"], at);
    return Object.freeze({
      kind: "declaration",
      declaration: snapshotDeclaration(row.declaration, `${at}.declaration`),
    });
  }
  return fail("malformed-roster", `${at}.kind is invalid`);
}

/** Deeply frozen refs produced by `snapshotRef`, with their encoding once computed. */
const SNAPSHOT_REF_BYTES = new WeakMap<AuthoredSiteRef, Uint8Array | null>();

function snapshotRef(value: unknown, at: string): AuthoredSiteRef {
  if (
    typeof value === "object" &&
    value !== null &&
    SNAPSHOT_REF_BYTES.has(value as AuthoredSiteRef)
  ) {
    return value as AuthoredSiteRef;
  }
  const row = exactRecord(value, ["container", "siteId"], at);
  const siteId = wellFormedText(row.siteId, `${at}.siteId`);
  if (!SITE_ID.test(siteId))
    return fail("malformed-roster", `${at}.siteId must be a canonical sN token`);
  const ref: AuthoredSiteRef = Object.freeze({
    container: snapshotContainer(row.container, `${at}.container`),
    siteId,
  });
  SNAPSHOT_REF_BYTES.set(ref, null);
  return ref;
}

/** Own and validate one parsed site roster row (for example from a JSON unit); throws `AuthoredSiteRosterError`. */
export function validateAuthoredSiteRosterRow(value: unknown): AuthoredSiteRosterRow {
  return snapshotRow(value, "row");
}

/**
 * Adopt a row its caller built from parts it trusts: a decoded unit's wire rows expanded against
 * the unit's module NF (the encoder proved each row when it encoded it). The row,
 * its refs and its paths are registered as snapshots, so validation, ref keys and row bytes treat
 * them as owned. Nothing is checked: every part must be deeply frozen and built by the caller.
 */
export function adoptTrustedAuthoredSiteRosterRow(
  row: AuthoredSiteRosterRow,
): AuthoredSiteRosterRow {
  if (SNAPSHOT_ROW_BYTES.has(row)) return row;
  for (const ref of [
    row.ref,
    row.sourceParent,
    row.kind === "element" ? row.syntacticParent : null,
  ]) {
    if (ref !== null && !SNAPSHOT_REF_BYTES.has(ref)) SNAPSHOT_REF_BYTES.set(ref, null);
  }
  DECODED_PATHS.add(row.occurrencePath);
  if (row.kind === "element") DECODED_PATHS.add(row.childPath);
  SNAPSHOT_ROW_BYTES.set(row, null);
  return row;
}

/** Whether `value` is a deeply frozen ref produced by this module's snapshot. */
export function isAuthoredSiteRefSnapshot(value: unknown): value is AuthoredSiteRef {
  return (
    typeof value === "object" && value !== null && SNAPSHOT_REF_BYTES.has(value as AuthoredSiteRef)
  );
}

function snapshotHead(value: unknown, at: string): FinalProjectHeadRefV2 {
  const row = exactRecord(value, ["sessionId", "walEpoch", "seq", "projectId"], at);
  const projectId = row.projectId;
  if (!isCanonicalId("npr2_b3:", projectId)) {
    return fail("malformed-roster", `${at}.projectId must be a canonical npr2_b3 id`);
  }
  return Object.freeze({
    sessionId: wellFormedText(row.sessionId, `${at}.sessionId`),
    walEpoch: wellFormedText(row.walEpoch, `${at}.walEpoch`),
    seq: uint(row.seq, `${at}.seq`),
    projectId,
  });
}

function snapshotPathStep(value: unknown, at: string): AuthoredNfPathStep {
  const row = exactRecord(value, ["parentKind", "role", "index"], at);
  return snapshotPathStepFields(row.parentKind, row.role, row.index, at);
}

function snapshotPathStepFields(
  parentKind: unknown,
  role: unknown,
  index: unknown,
  at: string,
): AuthoredNfPathStep {
  if (typeof parentKind !== "string" || !KIND_TAG.has(parentKind as AuthoredNormKind)) {
    return fail("malformed-roster", `${at}.parentKind is not in the neutral NF vocabulary`);
  }
  if (typeof role !== "string" || !ROLE_TAG.has(role as AuthoredNfChildRole)) {
    return fail("malformed-roster", `${at}.role is not in the child-role vocabulary`);
  }
  if (
    !AUTHORED_NF_CHILD_ROLES_BY_KIND[parentKind as AuthoredNormKind].includes(
      role as AuthoredNfChildRole,
    )
  ) {
    return fail("malformed-roster", `${at}.role is invalid for ${parentKind}`);
  }
  return Object.freeze({
    parentKind: parentKind as AuthoredNormKind,
    role: role as AuthoredNfChildRole,
    index: uint(index, `${at}.index`),
  });
}

/** Only paths decoded into validated, deeply frozen private values enter this set. */
const DECODED_PATHS = new WeakSet<readonly AuthoredNfPathStep[]>();

function snapshotPath(value: unknown, at: string): readonly AuthoredNfPathStep[] {
  if (
    typeof value === "object" &&
    value !== null &&
    DECODED_PATHS.has(value as readonly AuthoredNfPathStep[])
  ) {
    return value as readonly AuthoredNfPathStep[];
  }
  return snapshotArray(value, at, snapshotPathStep);
}

function snapshotSpan(value: unknown, at: string): AuthoredSourceSpan {
  const row = exactRecord(value, ["start", "end"], at);
  const start = uint(row.start, `${at}.start`);
  const end = uint(row.end, `${at}.end`);
  if (end < start) return fail("malformed-roster", `${at}.end precedes start`);
  return Object.freeze({ start, end });
}

function snapshotHeadIdentifier(value: unknown, at: string): string {
  const name = wellFormedText(value, at);
  if (!/^[$_\p{ID_Start}][$\u200c\u200d\p{ID_Continue}]*$/u.test(name)) {
    return fail("malformed-roster", `${at} is not an identifier`);
  }
  return name;
}

/** The optional member path of a component or lexical head; present only when nonempty. */
function snapshotHeadMembers(
  row: DataRecord,
  at: string,
): { readonly members?: readonly string[] } {
  if (!Object.hasOwn(row, "members")) return {};
  const members =
    row.members === undefined
      ? undefined
      : snapshotArray(row.members, `${at}.members`, snapshotHeadIdentifier);
  if (members === undefined || members.length === 0) {
    return fail("malformed-roster", `${at}.members must be nonempty`);
  }
  return { members };
}

function snapshotElementHead(value: unknown, at: string): AuthoredElementHead {
  const broad = snapshotRecord(value, at);
  switch (broad.kind) {
    case "intrinsic": {
      const row = exactOwnedRecord(broad, ["kind", "tag"], at);
      return Object.freeze({ kind: "intrinsic", tag: wellFormedText(row.tag, `${at}.tag`) });
    }
    case "component": {
      const row = exactOwnedRecord(
        broad,
        Object.hasOwn(broad, "members") ? ["kind", "binding", "members"] : ["kind", "binding"],
        at,
      );
      return Object.freeze({
        kind: "component",
        binding: snapshotDeclaration(row.binding, `${at}.binding`),
        ...snapshotHeadMembers(row, at),
      });
    }
    case "lexical": {
      const row = exactOwnedRecord(
        broad,
        Object.hasOwn(broad, "members") ? ["kind", "name", "members"] : ["kind", "name"],
        at,
      );
      return Object.freeze({
        kind: "lexical",
        name: snapshotHeadIdentifier(row.name, `${at}.name`),
        ...snapshotHeadMembers(row, at),
      });
    }
    case "control-flow": {
      const row = exactOwnedRecord(broad, ["kind", "binding"], at);
      if (
        !AUTHORED_CONTROL_FLOW_BINDINGS.includes(
          row.binding as (typeof AUTHORED_CONTROL_FLOW_BINDINGS)[number],
        )
      ) {
        return fail("malformed-roster", `${at}.binding is not a supported Solid control`);
      }
      return Object.freeze({
        kind: "control-flow",
        binding: row.binding as (typeof AUTHORED_CONTROL_FLOW_BINDINGS)[number],
      });
    }
    case "fragment":
      exactOwnedRecord(broad, ["kind"], at);
      return Object.freeze({ kind: "fragment" });
    default:
      return fail("malformed-roster", `${at}.kind is invalid`);
  }
}

function snapshotElementAttributes(value: unknown, at: string): AuthoredElementAttributes {
  const row = exactRecord(value, ["literal", "nonLiteral"], at);
  if (typeof row.nonLiteral !== "boolean") {
    return fail("malformed-roster", `${at}.nonLiteral must be a boolean`);
  }
  const literal = snapshotArray(row.literal, `${at}.literal`, (item, itemAt) => {
    const attribute = exactRecord(item, ["name", "valueId"], itemAt);
    if (!isCanonicalId("b3:", attribute.valueId)) {
      return fail("malformed-roster", `${itemAt}.valueId must be a canonical b3 id`);
    }
    return Object.freeze({
      name: wellFormedText(attribute.name, `${itemAt}.name`),
      valueId: attribute.valueId,
    });
  });
  for (let index = 1; index < literal.length; index += 1) {
    if (canonicalBytewiseCompare(literal[index - 1]!.name, literal[index]!.name) >= 0) {
      return fail("malformed-roster", `${at}.literal must be sorted by unique name`);
    }
  }
  return Object.freeze({ literal, nonLiteral: row.nonLiteral });
}

/**
 * Deeply frozen rows produced by `snapshotRow`, with their encoding once computed. Only
 * `snapshotRow` adds entries, and every field it stores is itself a frozen snapshot, so a
 * member's content cannot change and snapshotting it again would return an equal row.
 */
const SNAPSHOT_ROW_BYTES = new WeakMap<AuthoredSiteRosterRow, Uint8Array | null>();

function snapshotRow(value: unknown, at: string): AuthoredSiteRosterRow {
  if (
    typeof value === "object" &&
    value !== null &&
    SNAPSHOT_ROW_BYTES.has(value as AuthoredSiteRosterRow)
  ) {
    return value as AuthoredSiteRosterRow;
  }
  const row = snapshotRowFields(value, at);
  SNAPSHOT_ROW_BYTES.set(row, null);
  return row;
}

const COMMON_ROW_FIELDS = [
  "kind",
  "ref",
  "sourceParent",
  "occurrencePath",
  "contentId",
  "span",
] as const;
const DECLARATION_ROW_FIELDS = [...COMMON_ROW_FIELDS, "nfKind", "declarations"] as const;
const STATEMENT_ROW_FIELDS = [...COMMON_ROW_FIELDS, "nfKind"] as const;
const ELEMENT_ROW_FIELDS = [
  ...COMMON_ROW_FIELDS,
  "head",
  "syntacticParent",
  "childPath",
  "attributes",
] as const;

function snapshotRowFields(value: unknown, at: string): AuthoredSiteRosterRow {
  const broad = snapshotRecord(value, at);
  const fields =
    broad.kind === "declaration"
      ? DECLARATION_ROW_FIELDS
      : broad.kind === "statement"
        ? STATEMENT_ROW_FIELDS
        : broad.kind === "block"
          ? COMMON_ROW_FIELDS
          : broad.kind === "element"
            ? ELEMENT_ROW_FIELDS
            : null;
  if (fields === null) return fail("malformed-roster", `${at}.kind is invalid`);
  const row = exactOwnedRecord(broad, fields, at);
  const contentId = row.contentId;
  if (!isCanonicalId("b3:", contentId)) {
    return fail("malformed-roster", `${at}.contentId must be a canonical b3 id`);
  }
  const source = {
    ref: snapshotRef(row.ref, `${at}.ref`),
    sourceParent:
      row.sourceParent === null ? null : snapshotRef(row.sourceParent, `${at}.sourceParent`),
    occurrencePath: snapshotPath(row.occurrencePath, `${at}.occurrencePath`),
    contentId,
    span: snapshotSpan(row.span, `${at}.span`),
  };
  if (source.occurrencePath.length === 0) {
    return fail("malformed-roster", `${at}.occurrencePath must reach a source occurrence`);
  }
  if (source.occurrencePath[0]!.parentKind !== "Module") {
    return fail("malformed-roster", `${at}.occurrencePath must begin at Module`);
  }
  if (broad.kind === "block") return Object.freeze({ kind: "block", ...source });
  if (broad.kind === "statement") {
    if (typeof row.nfKind !== "string" || !KIND_TAG.has(row.nfKind as AuthoredNormKind)) {
      return fail("malformed-roster", `${at}.nfKind is invalid`);
    }
    if (!STATEMENT_KIND_SET.has(row.nfKind as AuthoredNormKind)) {
      return fail("malformed-roster", `${at}.nfKind cannot own a statement row`);
    }
    return Object.freeze({
      kind: "statement",
      ...source,
      nfKind: row.nfKind as AuthoredStatementNormKind,
    });
  }
  if (broad.kind === "declaration") {
    if (typeof row.nfKind !== "string" || !KIND_TAG.has(row.nfKind as AuthoredNormKind)) {
      return fail("malformed-roster", `${at}.nfKind is invalid`);
    }
    if (!DECLARATION_KIND_SET.has(row.nfKind as AuthoredNormKind)) {
      return fail("malformed-roster", `${at}.nfKind cannot own a declaration row`);
    }
    const declarations = [
      ...snapshotArray(row.declarations, `${at}.declarations`, snapshotDeclaration),
    ].sort(compareAuthoredDeclarationRefs);
    for (let index = 1; index < declarations.length; index += 1) {
      if (compareAuthoredDeclarationRefs(declarations[index - 1]!, declarations[index]!) === 0) {
        return fail("duplicate-declaration", `${at}.declarations repeats a binding`);
      }
    }
    return Object.freeze({
      kind: "declaration",
      ...source,
      nfKind: row.nfKind as AuthoredDeclarationNormKind,
      declarations: Object.freeze(declarations),
    });
  }
  const childPath = snapshotPath(row.childPath, `${at}.childPath`);
  if (childPath.length === 0) {
    return fail("malformed-roster", `${at}.childPath must reach the element occurrence`);
  }
  return Object.freeze({
    kind: "element",
    ...source,
    head: snapshotElementHead(row.head, `${at}.head`),
    syntacticParent:
      row.syntacticParent === null
        ? null
        : snapshotRef(row.syntacticParent, `${at}.syntacticParent`),
    childPath,
    attributes: snapshotElementAttributes(row.attributes, `${at}.attributes`),
  });
}

function encodeHead(head: FinalProjectHeadRefV2): Uint8Array {
  return concat([
    lpText(head.sessionId),
    lpText(head.walEpoch),
    uvarint(head.seq),
    lpText(head.projectId),
  ]);
}

function encodeContainer(container: AuthoredSiteContainer): Uint8Array {
  return container.kind === "module"
    ? concat([uvarint(0), lpText(container.modulePath)])
    : concat([uvarint(1), lpBytes(encodeAuthoredDeclarationRef(container.declaration))]);
}

function encodeCanonicalRef(ref: AuthoredSiteRef): Uint8Array {
  return concat([lpBytes(encodeContainer(ref.container)), lpText(ref.siteId)]);
}

/** Canonical ref bytes, cached for snapshot refs; shared, so callers must not mutate them. */
function canonicalRefBytes(ref: AuthoredSiteRef): Uint8Array {
  const known = SNAPSHOT_REF_BYTES.get(ref);
  if (known === undefined) return encodeCanonicalRef(ref);
  if (known !== null) return known;
  const bytes = encodeCanonicalRef(ref);
  SNAPSHOT_REF_BYTES.set(ref, bytes);
  return bytes;
}

function pathStepByteLength(step: AuthoredNfPathStep): number {
  return (
    uvarintByteLength(KIND_TAG.get(step.parentKind)!) +
    uvarintByteLength(ROLE_TAG.get(step.role)!) +
    uvarintByteLength(step.index)
  );
}

function encodePath(path: readonly AuthoredNfPathStep[]): Uint8Array {
  let length = uvarintByteLength(path.length);
  for (const step of path) {
    const stepLength = pathStepByteLength(step);
    length += uvarintByteLength(stepLength) + stepLength;
  }
  checkCanonicalLength(length);
  const output = new Uint8Array(length);
  let offset = writeUvarint(output, 0, path.length);
  for (const step of path) {
    offset = writeUvarint(output, offset, pathStepByteLength(step));
    offset = writeUvarint(output, offset, KIND_TAG.get(step.parentKind)!);
    offset = writeUvarint(output, offset, ROLE_TAG.get(step.role)!);
    offset = writeUvarint(output, offset, step.index);
  }
  return output;
}

function encodeOptionalRef(ref: AuthoredSiteRef | null): Uint8Array {
  return ref === null ? uvarint(0) : concat([uvarint(1), lpBytes(canonicalRefBytes(ref))]);
}

function encodeElementHead(head: AuthoredElementHead): Uint8Array {
  switch (head.kind) {
    case "intrinsic":
      return concat([uvarint(0), lpText(head.tag)]);
    case "component":
      return head.members === undefined
        ? concat([uvarint(1), lpBytes(encodeAuthoredDeclarationRef(head.binding))])
        : concat([
            uvarint(4),
            lpBytes(encodeAuthoredDeclarationRef(head.binding)),
            uvarint(head.members.length),
            ...head.members.map(lpText),
          ]);
    case "control-flow":
      return concat([uvarint(2), uvarint(AUTHORED_CONTROL_FLOW_BINDINGS.indexOf(head.binding))]);
    case "fragment":
      return uvarint(3);
    case "lexical":
      return concat([
        uvarint(5),
        lpText(head.name),
        uvarint(head.members?.length ?? 0),
        ...(head.members ?? []).map(lpText),
      ]);
  }
}

function encodeElementAttributes(attributes: AuthoredElementAttributes): Uint8Array {
  return concat([
    uvarint(attributes.nonLiteral ? 1 : 0),
    uvarint(attributes.literal.length),
    ...attributes.literal.flatMap((attribute) => [
      lpText(attribute.name),
      lpText(attribute.valueId),
    ]),
  ]);
}

/** Canonical row bytes, cached for snapshot rows; shared, so callers must not mutate them. */
function canonicalRowBytes(row: AuthoredSiteRosterRow): Uint8Array {
  const known = SNAPSHOT_ROW_BYTES.get(row);
  if (known === undefined) return encodeCanonicalRow(row);
  if (known !== null) return known;
  const bytes = encodeCanonicalRow(row);
  SNAPSHOT_ROW_BYTES.set(row, bytes);
  return bytes;
}

function encodeCanonicalRow(row: AuthoredSiteRosterRow): Uint8Array {
  const source = [
    lpBytes(canonicalRefBytes(row.ref)),
    encodeOptionalRef(row.sourceParent),
    lpBytes(encodePath(row.occurrencePath)),
    lpText(row.contentId),
    uvarint(row.span.start),
    uvarint(row.span.end),
  ];
  switch (row.kind) {
    case "declaration":
      return concat([
        uvarint(0),
        ...source,
        uvarint(KIND_TAG.get(row.nfKind)!),
        uvarint(row.declarations.length),
        ...row.declarations.map((declaration) =>
          lpBytes(encodeAuthoredDeclarationRef(declaration)),
        ),
      ]);
    case "statement":
      return concat([uvarint(1), ...source, uvarint(KIND_TAG.get(row.nfKind)!)]);
    case "block":
      return concat([uvarint(2), ...source]);
    case "element":
      return concat([
        uvarint(3),
        ...source,
        lpBytes(encodeElementHead(row.head)),
        encodeOptionalRef(row.syntacticParent),
        lpBytes(encodePath(row.childPath)),
        lpBytes(encodeElementAttributes(row.attributes)),
      ]);
  }
}

/** Hex keys of snapshot refs; like their bytes, they cannot change. */
const SNAPSHOT_REF_KEYS = new WeakMap<AuthoredSiteRef, string>();

function refKey(ref: AuthoredSiteRef): string {
  let key = SNAPSHOT_REF_KEYS.get(ref);
  if (key !== undefined) return key;
  key = bytesToHex(canonicalRefBytes(ref));
  if (SNAPSHOT_REF_BYTES.has(ref)) SNAPSHOT_REF_KEYS.set(ref, key);
  return key;
}

function containerKey(container: AuthoredSiteContainer): string {
  return bytesToHex(encodeContainer(container));
}

function modulePathOf(ref: AuthoredSiteRef): string {
  return ref.container.kind === "module"
    ? ref.container.modulePath
    : ref.container.declaration.modulePath;
}

function occurrenceLocationKey(row: AuthoredSiteRosterRow): string {
  return occurrenceKeyOf(
    modulePathOf(row.ref),
    row.occurrencePath.map((step) => step.index),
  );
}

function occurrenceKeyOf(modulePath: string, indexes: readonly number[]): string {
  return bytesToHex(
    concat([
      lpText(modulePath),
      uvarint(indexes.length),
      ...indexes.map((index) => uvarint(index)),
    ]),
  );
}

function sameStep(left: AuthoredNfPathStep, right: AuthoredNfPathStep): boolean {
  return (
    left.parentKind === right.parentKind && left.role === right.role && left.index === right.index
  );
}

function isStrictPathPrefix(
  prefix: readonly AuthoredNfPathStep[],
  path: readonly AuthoredNfPathStep[],
): boolean {
  return prefix.length < path.length && prefix.every((step, index) => sameStep(step, path[index]!));
}

function pathEquals(
  left: readonly AuthoredNfPathStep[],
  right: readonly AuthoredNfPathStep[],
): boolean {
  return left.length === right.length && left.every((step, index) => sameStep(step, right[index]!));
}

interface OccurrencePathIndexNode<T extends AuthoredSiteRosterRow> {
  value?: T;
  readonly children: Map<string, OccurrencePathIndexNode<T>>;
}

function occurrencePathIndexNode<T extends AuthoredSiteRosterRow>(): OccurrencePathIndexNode<T> {
  return { children: new Map() };
}

function pathStepKey(step: AuthoredNfPathStep): string {
  return `${KIND_TAG.get(step.parentKind)!}:${ROLE_TAG.get(step.role)!}:${step.index}`;
}

function indexOccurrence<T extends AuthoredSiteRosterRow>(
  root: OccurrencePathIndexNode<T>,
  row: T,
): void {
  let node = root;
  for (const step of row.occurrencePath) {
    const key = pathStepKey(step);
    let child = node.children.get(key);
    if (child === undefined) {
      child = occurrencePathIndexNode<T>();
      node.children.set(key, child);
    }
    node = child;
  }
  node.value = row;
}

function nearestIndexedAncestor<T extends AuthoredSiteRosterRow>(
  root: OccurrencePathIndexNode<T> | undefined,
  path: readonly AuthoredNfPathStep[],
): T | null {
  if (root === undefined) return null;
  let node = root;
  let nearest: T | null = null;
  for (const step of path) {
    if (node.value !== undefined) nearest = node.value;
    const child = node.children.get(pathStepKey(step));
    if (child === undefined) return nearest;
    node = child;
  }
  return nearest;
}

function compareOccurrencePath(
  left: readonly AuthoredNfPathStep[],
  right: readonly AuthoredNfPathStep[],
): number {
  const length = Math.min(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    const byIndex = left[index]!.index - right[index]!.index;
    if (byIndex !== 0) return byIndex;
    const byKind = KIND_TAG.get(left[index]!.parentKind)! - KIND_TAG.get(right[index]!.parentKind)!;
    if (byKind !== 0) return byKind;
    const byRole = ROLE_TAG.get(left[index]!.role)! - ROLE_TAG.get(right[index]!.role)!;
    if (byRole !== 0) return byRole;
  }
  return left.length - right.length;
}

interface ModuleRelationSummary {
  /** The module's rows by occurrence location (`occurrenceLocationKey`), unique by validation. */
  readonly byOccurrence: ReadonlyMap<string, AuthoredSiteRosterRow>;
  /** Hex keys of the declaration bindings this module's rows own. */
  readonly bindings: ReadonlySet<string>;
  /** Component heads bound to another module's declarations; the roster checks them across parts. */
  readonly foreignHeads: readonly { readonly modulePath: string; readonly binding: string }[];
}

/**
 * Relations of one module's rows. Every relation is module-local except a component head bound to
 * another module's declaration: refs, containers, occurrence paths, parents and declaration
 * bindings all name the row's own module.
 */
function validateModuleRelations(
  modulePath: string,
  rows: readonly AuthoredSiteRosterRow[],
): ModuleRelationSummary {
  const byRef = new Map<string, AuthoredSiteRosterRow>();
  const declarationRowsByBinding = new Map<
    string,
    Extract<AuthoredSiteRosterRow, { kind: "declaration" }>
  >();
  const occurrences = new Map<string, AuthoredSiteRosterRow>();
  const byContainer = new Map<string, AuthoredSiteRosterRow[]>();
  const sourceIndex = occurrencePathIndexNode<AuthoredSiteRosterRow>();
  const jsxIndexByContainer = new Map<
    string,
    OccurrencePathIndexNode<Extract<AuthoredSiteRosterRow, { kind: "element" }>>
  >();
  const foreignHeads: { modulePath: string; binding: string }[] = [];

  for (const row of rows) {
    const key = refKey(row.ref);
    if (byRef.has(key)) fail("duplicate-site", `site ${row.ref.siteId} occurs more than once`);
    byRef.set(key, row);
    const occurrenceKey = occurrenceLocationKey(row);
    if (occurrences.has(occurrenceKey)) {
      fail("duplicate-occurrence", `site ${row.ref.siteId} repeats an occurrence path`);
    }
    occurrences.set(occurrenceKey, row);
    indexOccurrence(sourceIndex, row);
    const ownerKey = containerKey(row.ref.container);
    const ownedRows = byContainer.get(ownerKey) ?? [];
    ownedRows.push(row);
    byContainer.set(ownerKey, ownedRows);
    if (row.kind === "element") {
      let jsxIndex = jsxIndexByContainer.get(ownerKey);
      if (jsxIndex === undefined) {
        jsxIndex = occurrencePathIndexNode<Extract<AuthoredSiteRosterRow, { kind: "element" }>>();
        jsxIndexByContainer.set(ownerKey, jsxIndex);
      }
      indexOccurrence(jsxIndex, row);
    }
    if (row.kind === "declaration") {
      for (const declaration of row.declarations) {
        if (declaration.modulePath !== modulePath) {
          fail("malformed-roster", "a declaration binding must name its source row's module");
        }
        const bindingKey = bytesToHex(encodeAuthoredDeclarationRef(declaration));
        if (declarationRowsByBinding.has(bindingKey)) {
          fail(
            "duplicate-declaration",
            "one declaration binding belongs to more than one source row",
          );
        }
        declarationRowsByBinding.set(bindingKey, row);
      }
    }
  }

  for (const ownedRows of byContainer.values()) {
    const container = ownedRows[0]!.ref.container;
    if (container.kind === "declaration") {
      const owner = declarationRowsByBinding.get(
        bytesToHex(encodeAuthoredDeclarationRef(container.declaration)),
      );
      if (owner === undefined) {
        fail("unresolved-container", "a declaration container has no declaration source row");
      }
      for (const row of ownedRows) {
        if (!isStrictPathPrefix(owner.occurrencePath, row.occurrencePath)) {
          fail(
            "unresolved-container",
            "a declaration container owner must be a strict ancestor of every owned row",
          );
        }
      }
    }
  }
  for (const row of rows) {
    if (row.kind !== "element" || row.head.kind !== "component") continue;
    const binding = bytesToHex(encodeAuthoredDeclarationRef(row.head.binding));
    if (row.head.binding.modulePath !== modulePath) {
      foreignHeads.push(Object.freeze({ modulePath: row.head.binding.modulePath, binding }));
    } else if (!declarationRowsByBinding.has(binding)) {
      fail("unresolved-container", "a component element head has no declaration source row");
    }
  }

  for (const ownedRows of byContainer.values()) {
    ownedRows.sort((left, right) =>
      compareOccurrencePath(left.occurrencePath, right.occurrencePath),
    );
    ownedRows.forEach((row, index) => {
      if (row.ref.siteId !== `s${index}`) {
        fail(
          "site-allocation-mismatch",
          "site ids must be contiguous canonical-preorder owner-local tokens",
        );
      }
    });
  }

  for (const row of rows) {
    const nearestSource = nearestIndexedAncestor(sourceIndex, row.occurrencePath);
    if (row.sourceParent === null) {
      if (nearestSource !== null) {
        fail("source-parent-path-mismatch", "source parent omits the nearest selected ancestor");
      }
    } else {
      const parent = byRef.get(refKey(row.sourceParent));
      if (parent === undefined)
        fail("source-parent-missing", "source parent is not a roster member");
      if (nearestSource === null || refKey(parent.ref) !== refKey(nearestSource.ref)) {
        fail("source-parent-path-mismatch", "source parent is not the nearest selected ancestor");
      }
    }
    if (row.kind === "element") {
      const ownerKey = containerKey(row.ref.container);
      const nearestJsx = nearestIndexedAncestor(
        jsxIndexByContainer.get(ownerKey),
        row.occurrencePath,
      );
      if (row.syntacticParent === null) {
        if (nearestJsx !== null) {
          fail("syntactic-parent-mismatch", "syntactic parent omits the nearest JSX ancestor");
        }
      } else {
        const parent = byRef.get(refKey(row.syntacticParent));
        if (parent === undefined) {
          fail("syntactic-parent-missing", "syntactic parent is not a roster member");
        }
        if (nearestJsx === null || refKey(parent.ref) !== refKey(nearestJsx.ref)) {
          fail("syntactic-parent-mismatch", "syntactic parent is not the nearest JSX ancestor");
        }
      }
      const rootPath =
        nearestJsx?.occurrencePath ??
        (row.ref.container.kind === "module"
          ? []
          : declarationRowsByBinding.get(
              bytesToHex(encodeAuthoredDeclarationRef(row.ref.container.declaration)),
            )!.occurrencePath);
      const expectedChildPath = row.occurrencePath.slice(rootPath.length);
      if (!pathEquals(expectedChildPath, row.childPath)) {
        fail(
          "syntactic-parent-mismatch",
          "child path is not the exact path suffix from its JSX or owner root",
        );
      }
    }
  }
  return {
    byOccurrence: occurrences,
    bindings: new Set(declarationRowsByBinding.keys()),
    foreignHeads: Object.freeze(foreignHeads),
  };
}

/**
 * One module's canonical rows, validated once. Its id hashes the part domain and `body`; a roster
 * names its parts by `(modulePath, partId)`, so an unchanged module keeps its part, its relation
 * checks and its encoding across rosters.
 */
interface RosterPart extends ModuleRelationSummary {
  readonly modulePath: string;
  /** Canonical ref order, frozen. */
  readonly rows: readonly AuthoredSiteRosterRow[];
  readonly partId: `b3:${string}`;
  /** `LP(uvarint(rowCount) || LP(row)*)`, the part's framed encoding; private, never handed out. */
  readonly framed: Uint8Array;
}

/** Parts by their first row: the same snapshot rows in the same order are the same part. */
const PART_BY_FIRST_ROW = new WeakMap<AuthoredSiteRosterRow, RosterPart>();

function compareRowRefs(left: AuthoredSiteRosterRow, right: AuthoredSiteRosterRow): number {
  return byteCompare(canonicalRefBytes(left.ref), canonicalRefBytes(right.ref));
}

/** The part id of a part body `uvarint(rowCount) || LP(row)*`. */
function rosterPartId(body: Uint8Array): `b3:${string}` {
  return hashCanonicalId(
    "b3:",
    concat([lpText(AUTHORED_SITE_ROSTER_PART_DOMAIN), body]),
  ) as `b3:${string}`;
}

/**
 * `rows` are snapshot rows of `modulePath`, owned by the caller; they are sorted in place.
 * `hashed`: a body and its part id the caller computed; used only when the rows encode to that body.
 */
function rosterPart(
  modulePath: string,
  rows: AuthoredSiteRosterRow[],
  hashed?: { readonly body: Uint8Array; readonly partId: `b3:${string}` },
): RosterPart {
  rows.sort(compareRowRefs);
  const known = PART_BY_FIRST_ROW.get(rows[0]!);
  if (
    known !== undefined &&
    known.rows.length === rows.length &&
    known.rows.every((row, index) => row === rows[index])
  )
    return known;
  workCount("atlas.authored-site-roster.parts-validated");
  const owned = Object.freeze(rows);
  const summary = validateModuleRelations(modulePath, owned);
  const body = concat([
    uvarint(owned.length),
    ...owned.map((row) => lpBytes(canonicalRowBytes(row))),
  ]);
  const part: RosterPart = Object.freeze({
    modulePath,
    rows: owned,
    ...summary,
    partId:
      hashed !== undefined && byteCompare(body, hashed.body) === 0
        ? hashed.partId
        : rosterPartId(body),
    framed: lpBytes(body),
  });
  PART_BY_FIRST_ROW.set(owned[0]!, part);
  return part;
}

/** Snapshot rows into module parts, check component heads across parts, and order all rows by ref. */
function canonicalRosterParts(value: unknown): {
  readonly rows: readonly AuthoredSiteRosterRow[];
  readonly parts: readonly RosterPart[];
} {
  const snapshot = snapshotArray(value, "roster.rows", snapshotRow);
  const byPath = new Map<string, AuthoredSiteRosterRow[]>();
  for (const row of snapshot) {
    const path = modulePathOf(row.ref);
    const rows = byPath.get(path);
    if (rows === undefined) byPath.set(path, [row]);
    else rows.push(row);
  }
  const parts = [...byPath]
    .map(([path, rows]) => rosterPart(path, rows))
    .sort((left, right) => canonicalBytewiseCompare(left.modulePath, right.modulePath));
  checkRosterParts(parts);
  const rows =
    parts.length === 1
      ? parts[0]!.rows
      : Object.freeze(parts.flatMap((part) => part.rows).sort(compareRowRefs));
  return { rows, parts: Object.freeze(parts) };
}

/** Each component head names a declaration row of its part; the parts together fit a carrier. */
function checkRosterParts(parts: readonly RosterPart[]): void {
  const partsByPath = new Map(parts.map((part) => [part.modulePath, part]));
  for (const part of parts) {
    for (const head of part.foreignHeads) {
      if (partsByPath.get(head.modulePath)?.bindings.has(head.binding) !== true) {
        fail("unresolved-container", "a component element head has no declaration source row");
      }
    }
  }
  // Parts are bounded one by one; the roster's rows are bounded together, as its carrier is.
  checkCanonicalLength(parts.reduce((total, part) => total + part.framed.byteLength, 0));
}

/**
 * `authoredSiteRoster({revision: 1, head, rows})`, where `rows` are `previous`'s rows with each
 * module named in `modules` holding the rows given there instead (none: the module has no rows).
 * Every other module keeps `previous`'s part, validated once, and `previous`'s row order: only
 * the given rows are snapshotted, validated and placed. `previous` must be a canonical roster.
 */
export function authoredSiteRosterSuccessorV1(
  previous: AuthoredSiteRoster,
  head: FinalProjectHeadRefV2,
  modules: ReadonlyMap<string, readonly AuthoredSiteRosterRow[]>,
): AuthoredSiteRoster {
  const prior = isCanonicalAuthoredSiteRosterV1(previous) ? ROSTER_PARTS.get(previous) : undefined;
  if (prior === undefined) fail("malformed-roster", "a roster successor needs a canonical roster");
  const replaced: RosterPart[] = [];
  for (const [path, rows] of modules) {
    const snapshot = snapshotArray(rows, "roster.rows", snapshotRow);
    if (snapshot.some((row) => modulePathOf(row.ref) !== path))
      fail("malformed-roster", `a successor row is not a row of ${path}`);
    if (snapshot.length > 0) replaced.push(rosterPart(path, [...snapshot]));
  }
  const parts = Object.freeze(
    [...prior.filter((part) => !modules.has(part.modulePath)), ...replaced].sort((left, right) =>
      canonicalBytewiseCompare(left.modulePath, right.modulePath),
    ),
  );
  checkRosterParts(parts);
  let rows: readonly AuthoredSiteRosterRow[];
  if (parts.length === 1) rows = parts[0]!.rows;
  else {
    // Both inputs are in ref order and share no ref: merge them.
    const kept = previous.rows.filter((row) => !modules.has(modulePathOf(row.ref)));
    const added = replaced.flatMap((part) => part.rows).sort(compareRowRefs);
    const merged: AuthoredSiteRosterRow[] = [];
    let at = 0;
    for (const row of added) {
      while (at < kept.length && compareRowRefs(kept[at]!, row) < 0) merged.push(kept[at++]!);
      merged.push(row);
    }
    while (at < kept.length) merged.push(kept[at++]!);
    rows = Object.freeze(merged);
  }
  const payload = Object.freeze({
    revision: 1 as const,
    head: snapshotHead(head, "roster.head"),
    rows,
  });
  CANONICAL_PAYLOADS.add(payload);
  ROSTER_PARTS.set(payload, parts);
  return authoredSiteRoster(payload);
}

/** Each parts array's tree, keyed by module path; its leaves are the issued part carriers. */
const ROSTER_TREES = new WeakMap<readonly RosterPart[], PartTreeV1<AuthoredSiteRosterPartV1>>();

function rosterTree(parts: readonly RosterPart[]): PartTreeV1<AuthoredSiteRosterPartV1> {
  if (ROSTER_TREES.has(parts)) return ROSTER_TREES.get(parts)!;
  const tree = partTreeV1(parts.map(partCarrier), (part) => ({
    key: part.modulePath,
    partId: part.partId,
  }));
  ROSTER_TREES.set(parts, tree);
  return tree;
}

/** `LP(root)`, the JSON part tree reference a roster id hashes in place of its parts. */
function encodeRootRef(root: PartTreeRefV1): Uint8Array {
  return lpText(JSON.stringify(partTreeRefJsonV1(root)));
}

function encodePartIndex(parts: readonly RosterPart[]): Uint8Array[] {
  return [encodeRootRef(partTreeRefV1(rosterTree(parts)))];
}

/**
 * Deeply frozen payloads, and project and program rosters, this module canonicalized; they cannot
 * change afterwards. `revision` tells a project roster (1) from a program roster (2).
 */
const CANONICAL_PAYLOADS = new WeakSet<object>();
const CANONICAL_ROSTERS = new WeakSet<object>();
/** The module parts of each canonical payload and roster. */
const ROSTER_PARTS = new WeakMap<object, readonly RosterPart[]>();
/** The carrier of each canonical roster object once encoded; callers get copies. */
const ENCODED_ROSTERS = new WeakMap<object, Uint8Array>();

/** A project roster this module canonicalized: deeply frozen, its id matching its rows. */
export function isCanonicalAuthoredSiteRosterV1(value: unknown): value is AuthoredSiteRoster {
  return (
    typeof value === "object" &&
    value !== null &&
    CANONICAL_ROSTERS.has(value) &&
    (value as SourceAuthoredSiteRosterV1).revision === 1
  );
}

/** The row codec and relation checks are shared with project rosters; no project head is minted. */
export function programAuthoredSiteRosterV1(value: {
  readonly basis: ProgramAuthoredSiteBasisV1;
  readonly rows: readonly AuthoredSiteRosterRow[];
}): ProgramAuthoredSiteRosterV1 {
  workCount("atlas.authored-site-roster.program-builds");
  const payload = exactRecord(value, ["basis", "rows"], "program roster payload");
  const row = exactRecord(
    payload.basis,
    ["kind", "programId", "revisionId", "sourceId"],
    "program roster basis",
  );
  if (
    row.kind !== "program" ||
    typeof row.programId !== "string" ||
    row.programId.length > 64 ||
    !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u.test(row.programId) ||
    (row.revisionId !== null && !isCanonicalId("mpr1_b3:", row.revisionId)) ||
    !isCanonicalId("b3:", row.sourceId)
  )
    fail("malformed-roster", "program roster basis is invalid");
  const basis: ProgramAuthoredSiteBasisV1 = Object.freeze({
    kind: "program",
    programId: row.programId,
    revisionId: row.revisionId as `mpr1_b3:${string}` | null,
    sourceId: row.sourceId,
  });
  const { rows, parts } = canonicalRosterParts(payload.rows);
  const rosterId = hashCanonicalId("b3:", programRosterIndex(basis, parts)) as AuthoredSiteRosterId;
  const roster = Object.freeze({ revision: 2 as const, basis, rosterId, rows });
  CANONICAL_ROSTERS.add(roster);
  ROSTER_PARTS.set(roster, parts);
  return roster;
}

export function validateSourceAuthoredSiteRosterV1(value: unknown): SourceAuthoredSiteRosterV1 {
  if (
    value !== null &&
    typeof value === "object" &&
    (value as { revision?: unknown }).revision === 2
  ) {
    if (CANONICAL_ROSTERS.has(value)) {
      // A fresh object, as `validateAuthoredSiteRoster` returns; it shares the frozen rows.
      const copy = Object.freeze({ ...(value as ProgramAuthoredSiteRosterV1) });
      CANONICAL_ROSTERS.add(copy);
      ROSTER_PARTS.set(copy, ROSTER_PARTS.get(value)!);
      return copy;
    }
    const row = exactRecord(value, ["revision", "basis", "rosterId", "rows"], "program roster");
    const roster = programAuthoredSiteRosterV1({
      basis: row.basis as ProgramAuthoredSiteBasisV1,
      rows: row.rows as readonly AuthoredSiteRosterRow[],
    });
    if (roster.rosterId !== row.rosterId)
      fail("roster-id-mismatch", "program roster digest mismatch");
    return roster;
  }
  return validateAuthoredSiteRoster(value);
}

function canonicalPayload(value: unknown): AuthoredSiteRosterPayloadV1 {
  if (typeof value === "object" && value !== null && CANONICAL_PAYLOADS.has(value)) {
    return value as AuthoredSiteRosterPayloadV1;
  }
  const row = exactRecord(value, ["revision", "head", "rows"], "roster payload");
  if (row.revision !== 1) fail("malformed-roster", "revision must be 1");
  const head = snapshotHead(row.head, "roster.head");
  const { rows, parts } = canonicalRosterParts(row.rows);
  const payload = Object.freeze({ revision: 1 as const, head, rows });
  CANONICAL_PAYLOADS.add(payload);
  ROSTER_PARTS.set(payload, parts);
  return payload;
}

/** The roster id preimage: domain, revision, head and the part index. */
function projectRosterIndex(head: FinalProjectHeadRefV2, parts: readonly RosterPart[]): Uint8Array {
  return concat([
    lpText(AUTHORED_SITE_ROSTER_DOMAIN),
    uvarint(1),
    lpBytes(encodeHead(head)),
    ...encodePartIndex(parts),
  ]);
}

function programRosterIndex(
  basis: ProgramAuthoredSiteBasisV1,
  parts: readonly RosterPart[],
): Uint8Array {
  return concat([
    lpText(PROGRAM_AUTHORED_SITE_ROSTER_DOMAIN),
    lpText(basis.programId),
    lpText(basis.revisionId ?? ""),
    lpText(basis.sourceId),
    ...encodePartIndex(parts),
  ]);
}

function encodeRosterIndex(payload: AuthoredSiteRosterPayloadV1): Uint8Array {
  return projectRosterIndex(payload.head, ROSTER_PARTS.get(payload)!);
}

function encodeProgramRosterIndex(roster: ProgramAuthoredSiteRosterV1): Uint8Array {
  return programRosterIndex(roster.basis, ROSTER_PARTS.get(roster)!);
}

/** The byte length of the carrier `LP(rosterId) || LP(index) || framed part*`. */
function rosterCarrierLength(
  rosterId: string,
  index: Uint8Array,
  parts: readonly RosterPart[],
): number {
  return (
    lpText(rosterId).byteLength +
    uvarintByteLength(index.byteLength) +
    index.byteLength +
    parts.reduce((total, part) => total + part.framed.byteLength, 0)
  );
}

function sourceRosterIndexBytes(roster: SourceAuthoredSiteRosterV1): Uint8Array {
  const index = "head" in roster ? encodeRosterIndex(roster) : encodeProgramRosterIndex(roster);
  if (hashCanonicalId("b3:", index) !== roster.rosterId) {
    fail("roster-id-mismatch", "roster digest mismatch");
  }
  return index;
}

export function encodeAuthoredSiteRef(value: AuthoredSiteRef): Uint8Array {
  const known =
    typeof value === "object" && value !== null ? SNAPSHOT_REF_BYTES.get(value) : undefined;
  if (known !== undefined) {
    // A snapshot is deeply frozen, so its encoding cannot change; callers get a private copy.
    return canonicalRefBytes(value).slice();
  }
  return encodeCanonicalRef(snapshotRef(value, "authored site ref"));
}

export function compareAuthoredSiteRefs(left: AuthoredSiteRef, right: AuthoredSiteRef): number {
  // A snapshot's cached bytes are compared in place; only `encodeAuthoredSiteRef` hands out copies.
  const bytesOf = (value: AuthoredSiteRef): Uint8Array =>
    typeof value === "object" && value !== null && SNAPSHOT_REF_BYTES.has(value)
      ? canonicalRefBytes(value)
      : encodeAuthoredSiteRef(value);
  return byteCompare(bytesOf(left), bytesOf(right));
}

/** Map key for one ref: equal keys exactly when `compareAuthoredSiteRefs` returns 0. */
export function authoredSiteRefKey(value: AuthoredSiteRef): string {
  // A snapshot ref's key is cached with its bytes; roster validation already computed it.
  if (typeof value === "object" && value !== null) {
    const key = SNAPSHOT_REF_KEYS.get(value);
    if (key !== undefined) return key;
    if (SNAPSHOT_REF_BYTES.has(value)) return refKey(value);
  }
  return bytesToHex(encodeAuthoredSiteRef(value));
}

/** The bytes a roster id hashes: domain, revision, head and the `(modulePath, partId)` index. */
export function encodeAuthoredSiteRosterPayload(value: AuthoredSiteRosterPayloadV1): Uint8Array {
  return encodeRosterIndex(canonicalPayload(value));
}

export function authoredSiteRoster(value: AuthoredSiteRosterPayloadV1): AuthoredSiteRoster {
  workCount("atlas.authored-site-roster.builds");
  const payload = canonicalPayload(value);
  const index = encodeRosterIndex(payload);
  const rosterId = hashCanonicalId("b3:", index) as AuthoredSiteRosterId;
  // The exact carrier length, so a roster that cannot be encoded is never built.
  checkCanonicalLength(rosterCarrierLength(rosterId, index, ROSTER_PARTS.get(payload)!));
  const roster = Object.freeze({ ...payload, rosterId });
  CANONICAL_ROSTERS.add(roster);
  ROSTER_PARTS.set(roster, ROSTER_PARTS.get(payload)!);
  return roster;
}

export function validateAuthoredSiteRoster(value: unknown): AuthoredSiteRoster {
  if (isCanonicalAuthoredSiteRosterV1(value)) {
    // Validation keeps returning a fresh object, as it did before this cache.
    const copy = Object.freeze({ ...(value as AuthoredSiteRoster) });
    CANONICAL_ROSTERS.add(copy);
    ROSTER_PARTS.set(copy, ROSTER_PARTS.get(value)!);
    return copy;
  }
  const row = exactRecord(value, ["revision", "rosterId", "head", "rows"], "roster");
  if (!isCanonicalId("b3:", row.rosterId)) {
    fail("malformed-roster", "rosterId must be a canonical b3 id");
  }
  const canonical = authoredSiteRoster({
    revision: row.revision as 1,
    head: row.head as FinalProjectHeadRefV2,
    rows: row.rows as readonly AuthoredSiteRosterRow[],
  });
  if (canonical.rosterId !== row.rosterId) fail("roster-id-mismatch", "roster digest mismatch");
  return canonical;
}

/**
 * `LP(rosterId) || LP(index) || framed part*`, parts in module-path order; the index is the
 * project or program one. `concat` bounds the whole carrier, which a program roster's build does not.
 */
function encodeCanonicalRoster(roster: SourceAuthoredSiteRosterV1): Uint8Array {
  let bytes = ENCODED_ROSTERS.get(roster);
  if (bytes === undefined) {
    bytes = concat([
      lpText(roster.rosterId),
      lpBytes("head" in roster ? encodeRosterIndex(roster) : encodeProgramRosterIndex(roster)),
      ...ROSTER_PARTS.get(roster)!.map((part) => part.framed),
    ]);
    ENCODED_ROSTERS.set(roster, bytes);
  }
  return bytes;
}

/** A project or program roster's carrier, which `decodeAuthoredSiteRoster` reads. */
export function encodeAuthoredSiteRoster(value: SourceAuthoredSiteRosterV1): Uint8Array {
  const roster = CANONICAL_ROSTERS.has(value) ? value : validateSourceAuthoredSiteRosterV1(value);
  return encodeCanonicalRoster(roster).slice();
}

/** The durable index carrier: `LP(rosterId) || LP(domain-specific index)`, with no part bodies. */
export function encodeAuthoredSiteRosterIndexV1(value: SourceAuthoredSiteRosterV1): Uint8Array {
  const roster = validateSourceAuthoredSiteRosterV1(value);
  const index = sourceRosterIndexBytes(roster);
  const bytes = concat([lpText(roster.rosterId), lpBytes(index)]);
  checkCanonicalLength(bytes.byteLength);
  return bytes;
}

const ISSUED_ROSTER_PARTS = new WeakSet<AuthoredSiteRosterPartV1>();
const ROSTER_PART_CARRIERS = new WeakMap<RosterPart, AuthoredSiteRosterPartV1>();

/** Whether this exact immutable carrier was issued from an admitted roster module part. */
export function isIssuedAuthoredSiteRosterPartV1(value: AuthoredSiteRosterPartV1): boolean {
  return ISSUED_ROSTER_PARTS.has(value);
}

const PARTS_BY_PATH = new WeakMap<readonly RosterPart[], ReadonlyMap<string, RosterPart>>();

function partsByPath(parts: readonly RosterPart[]): ReadonlyMap<string, RosterPart> {
  let byPath = PARTS_BY_PATH.get(parts);
  if (byPath === undefined) {
    byPath = new Map(parts.map((part) => [part.modulePath, part]));
    PARTS_BY_PATH.set(parts, byPath);
  }
  return byPath;
}

/**
 * The row of a canonical roster at `occurrence` (raw NF child indexes from the module root) in
 * `modulePath`, read from the occurrence index its module part built when validated; `undefined`
 * for a roster this module did not canonicalize, an absent module or an absent row.
 */
export function authoredSiteRowAtOccurrenceV1(
  roster: object,
  modulePath: string,
  occurrence: readonly number[],
): AuthoredSiteRosterRow | undefined {
  const parts = ROSTER_PARTS.get(roster);
  if (parts === undefined) return undefined;
  return partsByPath(parts)
    .get(modulePath)
    ?.byOccurrence.get(occurrenceKeyOf(modulePath, occurrence));
}

/**
 * Each module's rows of a canonical roster, in canonical ref order, by module path; `undefined` for
 * a roster this module did not canonicalize. A module's rows array is its part's: the same snapshot
 * rows in the same order are the same frozen array in every roster that holds them.
 */
export function authoredSiteRosterModuleRowsV1(
  roster: object,
): ReadonlyMap<string, readonly AuthoredSiteRosterRow[]> | undefined {
  const parts = ROSTER_PARTS.get(roster);
  if (parts === undefined) return undefined;
  let byPath = MODULE_ROWS_BY_PATH.get(parts);
  if (byPath === undefined) {
    byPath = new Map(parts.map((part) => [part.modulePath, part.rows]));
    MODULE_ROWS_BY_PATH.set(parts, byPath);
  }
  return byPath;
}

/**
 * The part id of a module rows array `authoredSiteRosterModuleRowsV1` gave, or `undefined`. Equal
 * ids name equal canonical row bytes, so two arrays with one id hold equal rows in one order.
 */
export function authoredSiteRosterModulePartIdV1(
  rows: readonly AuthoredSiteRosterRow[],
): `b3:${string}` | undefined {
  const part = rows.length === 0 ? undefined : PART_BY_FIRST_ROW.get(rows[0]!);
  return part?.rows === rows ? part.partId : undefined;
}

const MODULE_ROWS_BY_PATH = new WeakMap<
  readonly RosterPart[],
  ReadonlyMap<string, readonly AuthoredSiteRosterRow[]>
>();

/**
 * The content id of a canonical roster's rows in `modulePaths`: each module's path and part id in
 * canonical path order, under `authored-site-roster-content-v1`. It names no head, so equal rows
 * give equal ids at any head. A module without rows adds nothing.
 */
export function authoredSiteRosterContentIdV1(
  roster: SourceAuthoredSiteRosterV1,
  modulePaths: Iterable<string>,
): AuthoredSiteRosterId {
  const parts =
    ROSTER_PARTS.get(roster) ?? ROSTER_PARTS.get(validateSourceAuthoredSiteRosterV1(roster))!;
  const byPath = partsByPath(parts);
  const index: Uint8Array[] = [lpText(AUTHORED_SITE_ROSTER_CONTENT_DOMAIN)];
  for (const path of [...modulePaths].sort(canonicalBytewiseCompare)) {
    const part = byPath.get(path);
    if (part !== undefined) index.push(lpText(path), lpText(part.partId));
  }
  return hashCanonicalId("b3:", concat(index)) as AuthoredSiteRosterId;
}

/** A module part's carrier, one per part; each byte read returns a detached array. */
function partCarrier(part: RosterPart): AuthoredSiteRosterPartV1 {
  const retained = ROSTER_PART_CARRIERS.get(part);
  if (retained !== undefined) return retained;
  const carrier = Object.freeze({
    modulePath: part.modulePath,
    partId: part.partId as AuthoredSiteRosterId,
    get bytes() {
      return part.framed.slice();
    },
  });
  ISSUED_ROSTER_PARTS.add(carrier);
  ROSTER_PART_CARRIERS.set(part, carrier);
  return carrier;
}

/**
 * The roster's part tree, keyed by module path, whose leaves are its module part carriers: a
 * roster that keeps a module's rows keeps its carrier, and one that keeps a subtree's modules
 * keeps that subtree's node objects.
 */
export function authoredSiteRosterTreeV1(
  value: SourceAuthoredSiteRosterV1,
): PartTreeV1<AuthoredSiteRosterPartV1> {
  const roster = validateSourceAuthoredSiteRosterV1(value);
  const parts = ROSTER_PARTS.get(roster);
  if (parts === undefined) fail("malformed-roster", "roster parts are unavailable");
  return rosterTree(parts);
}

class Reader {
  #offset = 0;
  constructor(readonly bytes: Uint8Array) {
    if (!(bytes instanceof Uint8Array) || bytes.byteLength > MAX_CANONICAL_BYTES) {
      fail("malformed-roster", "canonical carrier must be at most 4 MiB of bytes");
    }
  }
  uint(at: string): number {
    let value = 0;
    let scale = 1;
    for (let count = 0; count < 8; count += 1) {
      const byte = this.bytes[this.#offset++];
      if (byte === undefined) return fail("malformed-roster", `${at} is truncated`);
      value += (byte & 0x7f) * scale;
      if (!Number.isSafeInteger(value))
        return fail("malformed-roster", `${at} exceeds safe integer range`);
      if ((byte & 0x80) === 0) {
        // A multi-byte unsigned varint is minimal exactly when its final
        // seven-bit group is nonzero. No re-encoding or byte view is needed.
        if (count > 0 && byte === 0) {
          return fail("malformed-roster", `${at} is a non-minimal integer`);
        }
        return value;
      }
      scale *= 128;
    }
    return fail("malformed-roster", `${at} is overlong`);
  }
  bytesValue(at: string): Uint8Array {
    const length = this.uint(`${at}.length`);
    const end = this.#offset + length;
    if (end > this.bytes.byteLength) return fail("malformed-roster", `${at} is truncated`);
    // Public decoders own the complete carrier. Nested readers can borrow its
    // fields; no byte view escapes into a returned roster or reference.
    const value = this.bytes.subarray(this.#offset, end);
    this.#offset = end;
    return value;
  }
  text(at: string): string {
    try {
      return wellFormedText(DECODER.decode(this.bytesValue(at)), at, true);
    } catch (error) {
      if (error instanceof AuthoredSiteRosterError) throw error;
      return fail("malformed-roster", `${at} is invalid UTF-8`);
    }
  }
  done(at: string): void {
    if (this.#offset !== this.bytes.byteLength)
      fail("malformed-roster", `${at} has trailing bytes`);
  }
  remaining(): number {
    return this.bytes.byteLength - this.#offset;
  }
  get offset(): number {
    return this.#offset;
  }
}

// Nested decoders read private bytes into ordinary records. The enclosing
// snapshotRef/snapshotRow validates and freezes them once at the output boundary.
function decodeDeclaration(bytes: Uint8Array): unknown {
  const reader = new Reader(bytes);
  const scope = reader.uint("declaration.scope");
  const modulePath = reader.text("declaration.modulePath");
  const raw =
    scope === 0
      ? { scope: "module", modulePath, localName: reader.text("declaration.localName") }
      : scope === 1
        ? {
            scope: "component",
            modulePath,
            componentName: reader.text("declaration.componentName"),
            localName: reader.text("declaration.localName"),
          }
        : fail("malformed-roster", "declaration scope tag is invalid");
  reader.done("declaration");
  return raw;
}

function decodeContainer(bytes: Uint8Array): unknown {
  const reader = new Reader(bytes);
  const tag = reader.uint("container.kind");
  const raw =
    tag === 0
      ? { kind: "module", modulePath: reader.text("container.modulePath") }
      : tag === 1
        ? {
            kind: "declaration",
            declaration: decodeDeclaration(reader.bytesValue("container.declaration")),
          }
        : fail("malformed-roster", "container tag is invalid");
  reader.done("container");
  return raw;
}

export function decodeAuthoredSiteRef(bytes: Uint8Array): AuthoredSiteRef {
  const owned = snapshotCanonicalBytes(bytes, "malformed-roster", "ref carrier");
  return decodeOwnedRef(owned);
}

function decodeOwnedRef(owned: Uint8Array): AuthoredSiteRef {
  const reader = new Reader(owned);
  const ref = snapshotRef(
    {
      container: decodeContainer(reader.bytesValue("ref.container")),
      siteId: reader.text("ref.siteId"),
    },
    "ref",
  );
  reader.done("ref");
  if (byteCompare(canonicalRefBytes(ref), owned) !== 0)
    fail("malformed-roster", "ref is noncanonical");
  return ref;
}

function decodeHead(bytes: Uint8Array): FinalProjectHeadRefV2 {
  const reader = new Reader(bytes);
  const head = snapshotHead(
    {
      sessionId: reader.text("head.sessionId"),
      walEpoch: reader.text("head.walEpoch"),
      seq: reader.uint("head.seq"),
      projectId: reader.text("head.projectId"),
    },
    "head",
  );
  reader.done("head");
  return head;
}

function decodePath(bytes: Uint8Array): readonly AuthoredNfPathStep[] {
  const reader = new Reader(bytes);
  const count = reader.uint("path.count");
  if (count > reader.remaining()) fail("malformed-roster", "path count exceeds its carrier");
  const path: AuthoredNfPathStep[] = [];
  for (let index = 0; index < count; index += 1) {
    const stepReader = new Reader(reader.bytesValue(`path[${index}]`));
    const parentKind = AUTHORED_NORM_KINDS[stepReader.uint(`path[${index}].parentKind`)];
    const role = AUTHORED_NF_CHILD_ROLES[stepReader.uint(`path[${index}].role`)];
    if (parentKind === undefined || role === undefined)
      fail("malformed-roster", "path tag is invalid");
    const step = snapshotPathStepFields(
      parentKind,
      role,
      stepReader.uint(`path[${index}].index`),
      `path[${index}]`,
    );
    stepReader.done(`path[${index}]`);
    path.push(step);
  }
  reader.done("path");
  Object.freeze(path);
  DECODED_PATHS.add(path);
  return path;
}

function decodeOptionalRef(reader: Reader, at: string): AuthoredSiteRef | null {
  const tag = reader.uint(`${at}.presence`);
  if (tag === 0) return null;
  if (tag !== 1) return fail("malformed-roster", `${at} presence tag is invalid`);
  return decodeOwnedRef(reader.bytesValue(at));
}

function decodeElementHead(bytes: Uint8Array): unknown {
  const reader = new Reader(bytes);
  const tag = reader.uint("element head.kind");
  const controlBinding = (): (typeof AUTHORED_CONTROL_FLOW_BINDINGS)[number] => {
    const bindingTag = reader.uint("element head.binding");
    return (
      AUTHORED_CONTROL_FLOW_BINDINGS[bindingTag] ??
      fail("malformed-roster", "control-flow binding tag is invalid")
    );
  };
  const members = (): string[] => {
    const count = reader.uint("element head.members.length");
    if (count > reader.remaining())
      return fail("malformed-roster", "element member count exceeds carrier");
    return Array.from({ length: count }, () => reader.text("element head.member"));
  };
  // An absent member path encodes as count 0; the snapshot refuses a present empty one.
  const lexical = (): unknown => {
    const name = reader.text("element head.name");
    const path = members();
    return path.length === 0 ? { kind: "lexical", name } : { kind: "lexical", name, members: path };
  };
  const raw =
    tag === 0
      ? { kind: "intrinsic", tag: reader.text("element head.tag") }
      : tag === 1
        ? {
            kind: "component",
            binding: decodeDeclaration(reader.bytesValue("element head.binding")),
          }
        : tag === 2
          ? { kind: "control-flow", binding: controlBinding() }
          : tag === 3
            ? { kind: "fragment" }
            : tag === 4
              ? {
                  kind: "component",
                  binding: decodeDeclaration(reader.bytesValue("element head.binding")),
                  members: members(),
                }
              : tag === 5
                ? lexical()
                : fail("malformed-roster", "element head tag is invalid");
  reader.done("element head");
  return raw;
}

function decodeElementAttributes(bytes: Uint8Array): unknown {
  const reader = new Reader(bytes);
  const flag = reader.uint("element attributes.nonLiteral");
  if (flag > 1) fail("malformed-roster", "element attributes nonLiteral flag is invalid");
  const count = reader.uint("element attributes.count");
  if (count > reader.remaining())
    fail("malformed-roster", "element attribute count exceeds its carrier");
  const literal = Array.from({ length: count }, () => ({
    name: reader.text("element attribute.name"),
    valueId: reader.text("element attribute.valueId"),
  }));
  reader.done("element attributes");
  return { literal, nonLiteral: flag === 1 };
}

function decodeRow(bytes: Uint8Array): AuthoredSiteRosterRow {
  const reader = new Reader(bytes);
  const tag = reader.uint("row.kind");
  const source = {
    ref: decodeOwnedRef(reader.bytesValue("row.ref")),
    sourceParent: decodeOptionalRef(reader, "row.sourceParent"),
    occurrencePath: decodePath(reader.bytesValue("row.occurrencePath")),
    contentId: reader.text("row.contentId"),
    span: { start: reader.uint("row.span.start"), end: reader.uint("row.span.end") },
  };
  let raw: unknown;
  if (tag === 0) {
    const nfKind = AUTHORED_NORM_KINDS[reader.uint("row.nfKind")];
    if (nfKind === undefined) fail("malformed-roster", "row nfKind tag is invalid");
    const count = reader.uint("row.declarations.count");
    if (count > reader.remaining())
      fail("malformed-roster", "declaration count exceeds row carrier");
    const declarations = Array.from({ length: count }, (_, index) =>
      decodeDeclaration(reader.bytesValue(`row.declarations[${index}]`)),
    );
    raw = { kind: "declaration", ...source, nfKind, declarations };
  } else if (tag === 1) {
    const nfKind = AUTHORED_NORM_KINDS[reader.uint("row.nfKind")];
    if (nfKind === undefined) fail("malformed-roster", "row nfKind tag is invalid");
    raw = { kind: "statement", ...source, nfKind };
  } else if (tag === 2) {
    raw = { kind: "block", ...source };
  } else if (tag === 3) {
    raw = {
      kind: "element",
      ...source,
      head: decodeElementHead(reader.bytesValue("row.head")),
      syntacticParent: decodeOptionalRef(reader, "row.syntacticParent"),
      childPath: decodePath(reader.bytesValue("row.childPath")),
      attributes: decodeElementAttributes(reader.bytesValue("row.attributes")),
    };
  } else {
    fail("malformed-roster", "row kind tag is invalid");
  }
  reader.done("row");
  return snapshotRow(raw, "row");
}

type ParsedRosterIndexV1 =
  | { readonly kind: "project"; readonly head: Uint8Array; readonly root: PartTreeRefV1 }
  | {
      readonly kind: "program";
      readonly basis: ProgramAuthoredSiteBasisV1;
      readonly root: PartTreeRefV1;
    };

function readRosterRoot(reader: Reader): PartTreeRefV1 {
  const text = reader.text("roster.root");
  try {
    const root = parsePartTreeRefV1(JSON.parse(text));
    if (root !== null && typeof root !== "string") {
      canonicalModulePath(root.key, "roster.root.modulePath");
      if (!isCanonicalId("b3:", root.partId)) throw new TypeError("roster part id");
    }
    return root;
  } catch (error) {
    if (error instanceof AuthoredSiteRosterError) throw error;
    return fail("malformed-roster", "roster part tree root is invalid");
  }
}

/** The parsed identity preimage of a project or program roster. */
function readRosterIndex(bytes: Uint8Array): ParsedRosterIndexV1 {
  const reader = new Reader(bytes);
  const domain = reader.text("roster.domain");
  if (domain === AUTHORED_SITE_ROSTER_DOMAIN) {
    if (reader.uint("roster.revision") !== 1)
      fail("malformed-roster", "roster revision is invalid");
    const head = reader.bytesValue("roster.head");
    const root = readRosterRoot(reader);
    reader.done("roster index");
    return { kind: "project", head, root };
  }
  if (domain === PROGRAM_AUTHORED_SITE_ROSTER_DOMAIN) {
    const programId = reader.text("roster.basis.programId");
    const revisionText = reader.text("roster.basis.revisionId");
    const sourceId = reader.text("roster.basis.sourceId");
    if (
      !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u.test(programId) ||
      programId.length > 64 ||
      (revisionText !== "" && !isCanonicalId("mpr1_b3:", revisionText)) ||
      !isCanonicalId("b3:", sourceId)
    ) {
      fail("malformed-roster", "program roster basis is invalid");
    }
    const root = readRosterRoot(reader);
    reader.done("roster index");
    return {
      kind: "program",
      basis: Object.freeze({
        kind: "program",
        programId,
        revisionId: (revisionText === "" ? null : revisionText) as `mpr1_b3:${string}` | null,
        sourceId: sourceId as `b3:${string}`,
      }),
      root,
    };
  }
  fail("malformed-roster", "roster domain is invalid");
}

function encodeParsedRosterIndex(index: ParsedRosterIndexV1): Uint8Array {
  return index.kind === "project"
    ? concat([
        lpText(AUTHORED_SITE_ROSTER_DOMAIN),
        uvarint(1),
        lpBytes(index.head),
        encodeRootRef(index.root),
      ])
    : concat([
        lpText(PROGRAM_AUTHORED_SITE_ROSTER_DOMAIN),
        lpText(index.basis.programId),
        lpText(index.basis.revisionId ?? ""),
        lpText(index.basis.sourceId),
        encodeRootRef(index.root),
      ]);
}

/** Admit a durable index carrier without reading or copying any module-part body. */
export function decodeAuthoredSiteRosterIndexV1(bytes: Uint8Array): AuthoredSiteRosterIndexV1 {
  const owned = snapshotCanonicalBytes(bytes, "malformed-roster", "roster index carrier");
  const reader = new Reader(owned);
  const rosterId = reader.text("rosterId");
  if (!isCanonicalId("b3:", rosterId)) fail("malformed-roster", "roster id is not canonical");
  const encodedIndex = reader.bytesValue("roster.index");
  reader.done("roster index");
  const index = readRosterIndex(encodedIndex);
  if (
    hashCanonicalId("b3:", encodedIndex) !== rosterId ||
    byteCompare(encodeParsedRosterIndex(index), encodedIndex) !== 0 ||
    byteCompare(concat([lpText(rosterId), lpBytes(encodedIndex)]), owned) !== 0
  ) {
    fail("roster-id-mismatch", "roster index digest or encoding mismatch");
  }
  return index.kind === "project"
    ? Object.freeze({
        kind: "project",
        rosterId: rosterId as AuthoredSiteRosterId,
        head: decodeHead(index.head),
        root: index.root,
      })
    : Object.freeze({
        kind: "program",
        rosterId: rosterId as AuthoredSiteRosterId,
        basis: index.basis,
        root: index.root,
      });
}

function decodeRosterPart(bytes: Uint8Array, expectedPartId?: string): RosterPart {
  const owned = snapshotCanonicalBytes(bytes, "malformed-roster", "roster part carrier");
  const frame = new Reader(owned);
  const body = frame.bytesValue("roster part");
  frame.done("roster part carrier");
  return checkedRosterPart(decodeRosterPartBody(body), owned, expectedPartId);
}

/** The part `body` (private bytes) holds; `partId`, when given, is `rosterPartId(body)`. */
function decodeRosterPartBody(body: Uint8Array, partId?: `b3:${string}`): RosterPart {
  const reader = new Reader(body);
  const count = reader.uint("roster part.count");
  if (count === 0 || count > reader.remaining())
    fail("malformed-roster", "roster part row count is invalid");
  const rows = Array.from({ length: count }, (_, index) =>
    decodeRow(reader.bytesValue(`roster part.rows[${index}]`)),
  );
  reader.done("roster part body");
  const modulePath = modulePathOf(rows[0]!.ref);
  if (rows.some((row) => modulePathOf(row.ref) !== modulePath)) {
    fail("malformed-roster", "roster part contains rows from multiple modules");
  }
  return rosterPart(modulePath, rows, partId === undefined ? undefined : { body, partId });
}

/** `part`, decoded from `framed`, if `framed` is its canonical encoding and it has the expected id. */
function checkedRosterPart(
  part: RosterPart,
  framed: Uint8Array,
  expectedPartId?: string,
): RosterPart {
  if (
    (expectedPartId !== undefined && part.partId !== expectedPartId) ||
    byteCompare(part.framed, framed) !== 0
  ) {
    fail("roster-id-mismatch", "roster part id or encoding mismatch");
  }
  return part;
}

/** Decode and validate one module part independently; index loading checks its module path. */
export function decodeAuthoredSiteRosterPartV1(
  bytes: Uint8Array,
  expectedPartId?: string,
): AuthoredSiteRosterPartV1 {
  if (expectedPartId !== undefined && !isCanonicalId("b3:", expectedPartId)) {
    fail("malformed-roster", "roster part id is not canonical");
  }
  const part = decodeRosterPart(bytes, expectedPartId);
  return Object.freeze({
    modulePath: part.modulePath,
    partId: part.partId,
    bytes: part.framed.slice(),
  });
}

/**
 * The `(modulePath, partId)` entries of a roster index's part tree and the ids of its nodes, each
 * node read through `load` and parsed. Assembling the roster binds them: its id hashes the root
 * of the tree rebuilt from the parts' rows.
 */
export function authoredSiteRosterIndexEntriesV1(
  index: AuthoredSiteRosterIndexV1,
  load: (id: string) => Uint8Array | undefined,
): ReturnType<typeof readPartTreeV1> {
  try {
    return readPartTreeV1(index.root, load);
  } catch (error) {
    return fail("malformed-roster", (error as Error).message);
  }
}

/**
 * Assemble a project or program roster from its index and the exact bytes of its part tree's
 * nodes and module parts, each read by id through `load`.
 */
export function decodeSourceAuthoredSiteRosterV1(
  indexBytes: Uint8Array,
  load: (id: string) => Uint8Array | undefined,
): SourceAuthoredSiteRosterV1 {
  const index = decodeAuthoredSiteRosterIndexV1(indexBytes);
  const rows: AuthoredSiteRosterRow[] = [];
  for (const reference of authoredSiteRosterIndexEntriesV1(index, load).entries) {
    const bytes = load(reference.partId);
    if (bytes === undefined) fail("malformed-roster", `roster part is absent: ${reference.partId}`);
    const part = decodeRosterPart(bytes, reference.partId);
    if (part.modulePath !== reference.key) {
      fail("malformed-roster", "roster part module path does not match its index");
    }
    rows.push(...part.rows);
  }
  const roster =
    index.kind === "project"
      ? authoredSiteRoster({ revision: 1, head: index.head, rows })
      : programAuthoredSiteRosterV1({ basis: index.basis, rows });
  if (
    roster.rosterId !== index.rosterId ||
    byteCompare(encodeAuthoredSiteRosterIndexV1(roster), indexBytes) !== 0
  ) {
    fail("roster-id-mismatch", "assembled roster does not match its index");
  }
  return roster;
}

/**
 * Decode a project or program roster carrier (`encodeAuthoredSiteRoster`), yielding after each
 * module part it decodes and returning the roster. `known`, a roster atlas built, decoded or
 * validated (any other value is ignored), lends a part only when the carrier's framed part bytes
 * equal that part's: its part id finds the candidate, byte equality decides. Every other part is
 * decoded as `decodeAuthoredSiteRosterPartV1` decodes it. The parts are then checked as one
 * roster: module paths strictly ascending, component heads across parts, the index recomputed
 * from the head or basis and the part tree, and the roster id. So the roster, or the refusal, is
 * the one a decode without `known` gives; this relies on every canonical part's rows decoding from
 * its framed bytes to equal rows, which rows adopted through `adoptTrustedAuthoredSiteRosterRow`
 * hold only by their caller's contract.
 *
 * The carrier is copied and `known` read when this is called. The result is a fresh frozen roster,
 * known to atlas by identity; reused parts share their frozen rows with `known`.
 */
export function authoredSiteRosterDecodeStepsV1(
  bytes: Uint8Array,
  known?: SourceAuthoredSiteRosterV1,
): Generator<void, SourceAuthoredSiteRosterV1, void> {
  const owned = snapshotCanonicalBytes(bytes, "malformed-roster", "roster carrier");
  const knownParts =
    typeof known === "object" && known !== null && CANONICAL_ROSTERS.has(known)
      ? ROSTER_PARTS.get(known)
      : undefined;
  return decodeRosterSteps(
    owned,
    knownParts === undefined || knownParts.length === 0
      ? undefined
      : new Map(knownParts.map((part) => [part.partId, part])),
  );
}

function* decodeRosterSteps(
  owned: Uint8Array,
  knownById: ReadonlyMap<string, RosterPart> | undefined,
): Generator<void, SourceAuthoredSiteRosterV1, void> {
  const reader = new Reader(owned);
  const rosterId = reader.text("rosterId");
  const indexBytes = reader.bytesValue("roster.index");
  const index = readRosterIndex(indexBytes);
  const head = index.kind === "project" ? decodeHead(index.head) : null;
  const decoded: RosterPart[] = [];
  while (reader.remaining() > 0) {
    const start = reader.offset;
    const body = reader.bytesValue(`roster.parts[${decoded.length}]`);
    const framed = owned.subarray(start, reader.offset);
    const partId = knownById === undefined ? undefined : rosterPartId(body);
    const candidate = partId === undefined ? undefined : knownById!.get(partId);
    if (candidate !== undefined && byteCompare(candidate.framed, framed) === 0) {
      decoded.push(candidate);
      continue;
    }
    decoded.push(checkedRosterPart(decodeRosterPartBody(body, partId), framed));
    yield;
  }
  const parts = Object.freeze(decoded);
  for (let at = 1; at < parts.length; at += 1) {
    if (canonicalBytewiseCompare(parts[at - 1]!.modulePath, parts[at]!.modulePath) >= 0)
      fail("malformed-roster", "roster parts are not in strictly ascending module path order");
  }
  checkRosterParts(parts);
  const expectedIndex =
    index.kind === "project"
      ? projectRosterIndex(head!, parts)
      : programRosterIndex(index.basis, parts);
  if (byteCompare(expectedIndex, indexBytes) !== 0)
    fail("roster-id-mismatch", "encoded roster index does not match its parts");
  if (hashCanonicalId("b3:", indexBytes) !== rosterId)
    fail("roster-id-mismatch", "encoded roster digest mismatch");
  const rows =
    parts.length === 1
      ? parts[0]!.rows
      : Object.freeze(parts.flatMap((part) => part.rows).sort(compareRowRefs));
  let roster: SourceAuthoredSiteRosterV1;
  if (index.kind === "project") {
    workCount("atlas.authored-site-roster.builds");
    roster = Object.freeze({
      revision: 1 as const,
      head: head!,
      rows,
      rosterId: rosterId as AuthoredSiteRosterId,
    });
  } else {
    workCount("atlas.authored-site-roster.program-builds");
    roster = Object.freeze({
      revision: 2 as const,
      basis: index.basis,
      rosterId: rosterId as AuthoredSiteRosterId,
      rows,
    });
  }
  CANONICAL_ROSTERS.add(roster);
  ROSTER_PARTS.set(roster, parts);
  return roster;
}

/** `authoredSiteRosterDecodeStepsV1` run to its end. */
export function decodeAuthoredSiteRoster(
  bytes: Uint8Array,
  known?: SourceAuthoredSiteRosterV1,
): SourceAuthoredSiteRosterV1 {
  const steps = authoredSiteRosterDecodeStepsV1(bytes, known);
  for (;;) {
    const step = steps.next();
    if (step.done === true) return step.value;
  }
}

function snapshotAddress(value: unknown): AuthoredSiteAddress {
  try {
    const row = exactRecord(value, ["rosterId", "ref"], "authored site address");
    if (!isCanonicalId("b3:", row.rosterId)) fail("malformed-address", "rosterId is not canonical");
    return Object.freeze({
      rosterId: row.rosterId,
      ref: snapshotRef(row.ref, "authored site address.ref"),
    });
  } catch (error) {
    if (error instanceof AuthoredSiteRosterError) {
      if (error.reason === "malformed-address") throw error;
      fail("malformed-address", error.message);
    }
    throw error;
  }
}

export function validateAuthoredSiteAddress(value: unknown): AuthoredSiteAddress {
  return snapshotAddress(value);
}

/** A roster-independent site ref; a snapshot ref is returned as is. Refuses `malformed-address`. */
export function validateAuthoredSiteRef(value: unknown): AuthoredSiteRef {
  try {
    return snapshotRef(value, "authored site ref");
  } catch (error) {
    if (error instanceof AuthoredSiteRosterError && error.reason !== "malformed-address") {
      fail("malformed-address", error.message);
    }
    throw error;
  }
}

export function encodeAuthoredSiteAddress(value: AuthoredSiteAddress): Uint8Array {
  const address = snapshotAddress(value);
  return concat([lpText(address.rosterId), lpBytes(encodeCanonicalRef(address.ref))]);
}

export function decodeAuthoredSiteAddress(bytes: Uint8Array): AuthoredSiteAddress {
  const owned = snapshotCanonicalBytes(bytes, "malformed-address", "address carrier");
  const reader = new Reader(owned);
  const address = snapshotAddress({
    rosterId: reader.text("address.rosterId"),
    ref: decodeOwnedRef(reader.bytesValue("address.ref")),
  });
  reader.done("address");
  if (byteCompare(encodeAuthoredSiteAddress(address), owned) !== 0)
    fail("malformed-address", "address is noncanonical");
  return address;
}

/**
 * The one-string spelling of an address that the semantic tools serve:
 * `rosterId:modulePath[#declaration]:siteId`, where
 * `declaration` is `localName` or `componentName.localName`. It is lossless:
 * `parseAuthoredSiteHandle` yields exactly the address it spells.
 */
export function formatAuthoredSiteHandle(value: AuthoredSiteAddress): string {
  const address = snapshotAddress(value);
  const { path, names } = siteSpellingParts(address.ref);
  // Canonical project module paths hold no `#` or `:`; a separator elsewhere has no handle.
  if (/[#:]/u.test(path) || names.some((name) => /[.#:]/u.test(name))) {
    fail("malformed-address", "address has no handle spelling");
  }
  return `${address.rosterId}:${formatAuthoredSiteRef(address.ref)}`;
}

function siteSpellingParts(ref: AuthoredSiteRef) {
  const container = ref.container;
  return container.kind === "module"
    ? { path: container.modulePath, names: [] }
    : declarationSpellingParts(container.declaration);
}

function declarationSpellingParts(declaration: AuthoredDeclarationRef) {
  return {
    path: declaration.modulePath,
    names:
      declaration.scope === "module"
        ? [declaration.localName]
        : [declaration.componentName, declaration.localName],
  };
}

/**
 * A declaration as a site's handle spells it, `modulePath#declaration` (`src/app.tsx#App`,
 * `src/card.tsx#Card.Row`): how a page context component row names its component.
 */
export function formatAuthoredDeclarationRef(declaration: AuthoredDeclarationRef): string {
  const { path, names } = declarationSpellingParts(declaration);
  return `${path}#${names.join(".")}`;
}

/**
 * A site's handle spelling after the roster id, `modulePath[#declaration]:siteId`: how a page
 * context row names the site (`src/routes/index.tsx#PlantsPage:s10`, `src/app.tsx:s3` at module
 * scope).
 */
export function formatAuthoredSiteRef(ref: AuthoredSiteRef): string {
  const container = ref.container;
  const spelled =
    container.kind === "module"
      ? container.modulePath
      : formatAuthoredDeclarationRef(container.declaration);
  return `${spelled}:${ref.siteId}`;
}

const AUTHORED_SITE_HANDLE =
  /^(b3:[0-9a-f]{32}):([^#:]+)(?:#([^.#:]+)(?:\.([^.#:]+))?)?:([^#:]+)$/u;

/** The address a handle spells; anything else refuses `malformed-address`. */
export function parseAuthoredSiteHandle(value: unknown): AuthoredSiteAddress {
  const match = typeof value === "string" ? AUTHORED_SITE_HANDLE.exec(value) : null;
  if (match === null)
    return fail(
      "malformed-address",
      "address handle is not rosterId:modulePath[#declaration]:siteId",
    );
  const [, rosterId, modulePath, first, second, siteId] = match as unknown as [
    string,
    string,
    string,
    string | undefined,
    string | undefined,
    string,
  ];
  const container =
    first === undefined
      ? { kind: "module", modulePath }
      : {
          kind: "declaration",
          declaration:
            second === undefined
              ? { scope: "module", modulePath, localName: first }
              : { scope: "component", modulePath, componentName: first, localName: second },
        };
  const address = snapshotAddress({ rosterId, ref: { container, siteId } });
  if (formatAuthoredSiteHandle(address) !== value)
    fail("malformed-address", "address handle is noncanonical");
  return address;
}

/** A handle's base: `rosterId:modulePath`. */
export const isAuthoredSiteHandleBase = (value: unknown): value is string =>
  typeof value === "string" && /^b3:[0-9a-f]{32}:[^#:]+$/u.test(value);

/** `b3:`, 32 hex digits and the `:` that ends a roster id in a handle. */
const ROSTER_ID_LENGTH = 36;
const UTF8 = new TextEncoder();
/**
 * The tag a read prints after a site's short handle: the first 8 hex digits of the BLAKE3 digest
 * of its whole `handle`. A short handle joins only the base whose handle has its tag, so one read
 * before a save, or copied from another block, names no site beside another base.
 */
export const authoredSiteHandleTag = (handle: string): string =>
  hashCanonicalId("b3:", UTF8.encode(handle)).slice(3, 11);
/** A value's `@` tag suffix and what precedes it. */
const TAGGED = /^(.*)@([0-9a-f]{8})$/su;
/**
 * A handle as its base, `rosterId:modulePath`, and its short handle, the rest: `#declaration:siteId`,
 * or `:siteId` for a module's site. A read prints the short handle with its tag
 * (`authoredSiteHandleTag` of the whole handle). A handle's module path holds no `#` or `:`, so the
 * base ends at the first of them after the roster id. Undefined for a string that is not a handle.
 */
export function splitAuthoredSiteHandle(
  value: string,
): Readonly<{ base: string; short: string }> | undefined {
  if (!AUTHORED_SITE_HANDLE.test(value)) return undefined;
  const end = value.slice(ROSTER_ID_LENGTH).search(/[#:]/u) + ROSTER_ID_LENGTH;
  return { base: value.slice(0, end), short: value.slice(end) };
}

/**
 * What `joinAuthoredSiteHandle` makes of a value: the handle it names, or why it names none.
 * `no-base`: a short handle without a base; `not-printed`: a short handle without the tag a read
 * printed for it under that base; `tag-mismatch`: a whole handle whose tag is not its own.
 */
export type AuthoredSiteHandleJoin =
  | { readonly ok: true; readonly handle: string }
  | { readonly ok: false; readonly reason: "no-base" | "not-printed" | "tag-mismatch" };

/**
 * The address string `value` names under `base` (`isAuthoredSiteHandleBase`). A short handle,
 * which starts with `#` or `:` as no other id form does, names `base` followed by it only when its
 * `@` tag is that handle's. A whole handle that ends in a tag (a base and a short handle joined as
 * one string) is checked the same way and names the handle without its tag; any other value, a
 * whole handle without a tag included, is given back as it is.
 */
export function joinAuthoredSiteHandle(
  base: string | undefined,
  value: string,
): AuthoredSiteHandleJoin {
  const short = value.startsWith("#") || value.startsWith(":");
  const tagged = TAGGED.exec(value);
  if (!short) {
    if (tagged === null || !/^b3:[0-9a-f]{32}:/u.test(value)) return { ok: true, handle: value };
    return tagged[2] === authoredSiteHandleTag(tagged[1]!)
      ? { ok: true, handle: tagged[1]! }
      : { ok: false, reason: "tag-mismatch" };
  }
  if (base === undefined) return { ok: false, reason: "no-base" };
  const handle = tagged === null ? undefined : base + tagged[1]!;
  return handle !== undefined && tagged![2] === authoredSiteHandleTag(handle)
    ? { ok: true, handle }
    : { ok: false, reason: "not-printed" };
}

/** Rows by ref key, per validated roster's frozen rows array; refs are unique within a roster. */
const ROWS_BY_REF = new WeakMap<
  readonly AuthoredSiteRosterRow[],
  ReadonlyMap<string, AuthoredSiteRosterRow>
>();

function rowsByRef(roster: SourceAuthoredSiteRosterV1): ReadonlyMap<string, AuthoredSiteRosterRow> {
  let index = ROWS_BY_REF.get(roster.rows);
  if (index === undefined) {
    index = new Map(roster.rows.map((row) => [refKey(row.ref), row]));
    ROWS_BY_REF.set(roster.rows, index);
  }
  return index;
}

/**
 * A validated roster's rows by `authoredSiteRefKey`, built once per frozen rows array that its
 * copies share: a roster read as the current roster of one edit is the predecessor of the next.
 */
export function authoredSiteRosterRowsByRefV1(
  roster: AuthoredSiteRoster,
): ReadonlyMap<string, AuthoredSiteRosterRow> {
  if (!CANONICAL_ROSTERS.has(roster)) {
    return new Map(roster.rows.map((row) => [authoredSiteRefKey(row.ref), row]));
  }
  return rowsByRef(roster);
}

export function resolveAuthoredSiteAddress(
  rosterValue: SourceAuthoredSiteRosterV1,
  addressValue: AuthoredSiteAddress,
): AuthoredSiteRosterRow;
export function resolveAuthoredSiteAddress<K extends AuthoredSiteRowKind>(
  rosterValue: SourceAuthoredSiteRosterV1,
  addressValue: AuthoredSiteAddress,
  requiredKind: K,
): Extract<AuthoredSiteRosterRow, { readonly kind: K }>;
export function resolveAuthoredSiteAddress(
  rosterValue: SourceAuthoredSiteRosterV1,
  addressValue: AuthoredSiteAddress,
  requiredKind?: AuthoredSiteRowKind,
): AuthoredSiteRosterRow {
  // A roster this module canonicalized is used as it is: only its id and rows are read.
  const roster = CANONICAL_ROSTERS.has(rosterValue)
    ? rosterValue
    : validateSourceAuthoredSiteRosterV1(rosterValue);
  const address = snapshotAddress(addressValue);
  if (address.rosterId !== roster.rosterId)
    fail("stale-address", "address names a different roster");
  const row = rowsByRef(roster).get(refKey(address.ref));
  if (row === undefined) fail("non-member-address", "address is not a roster member");
  if (requiredKind !== undefined && row.kind !== requiredKind) {
    fail("wrong-row-kind", `address resolves to ${row.kind}, not ${requiredKind}`);
  }
  return row;
}

/** Stable bytewise ordering for callers that need canonical address rosters. */
export function compareAuthoredSiteAddresses(
  left: AuthoredSiteAddress,
  right: AuthoredSiteAddress,
): number {
  const roster = canonicalBytewiseCompare(left.rosterId, right.rosterId);
  return roster === 0 ? compareAuthoredSiteRefs(left.ref, right.ref) : roster;
}
