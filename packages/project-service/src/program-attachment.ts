/**
 * Attachment declarations and recorded contracts of attached programs.
 *
 * An author submits a DECLARATION: operations (id, priority, kind, anchor, event, entry) whose
 * anchors are authored sites of exactly `rosterId`, the roster of the accepted base the save runs
 * against. Authored site ids are positional within one roster snapshot, so a declaration names its
 * roster and assembly refuses one authored against another.
 *
 * A revision RECORDS the contract derived from that declaration at its `admittedAgainst` base: each
 * operation's placement and dependencies, the single host's site ref and every dependency
 * binding's binder position (`AttachmentQualifiedContractV1`). It enters revision identity with the
 * rest of the material (`program-assembly.ts` `PROGRAM_MATERIAL_ABI` versions its shape) and is
 * deterministic from source and base. Every later use requalifies it forward
 * through verified correspondence; nothing re-derives at a later base, so a binding whose kind or
 * binder position changed is always compared against what was admitted.
 *
 * Program requalification (`verdictOf`) carries the recorded contract through re-assembly
 * unchanged, so its drift check never compares anchors against a new base.
 */
import type {
  AttachmentDeclaredOperationV1,
  AttachmentQualifiedBindingV1,
  AttachmentQualifiedContractV1,
} from "@karst/client-compiler";
import { canonicalBytewiseCompare } from "@karst/crypto";
import {
  authoredSiteRefKey,
  decodeAuthoredSiteRef,
  encodeAuthoredSiteRef,
  ownAttachmentOperationV1,
  type AuthoredSiteRef,
} from "@karst/atlas";

import { exactOwnRecord } from "./atomic-store.js";

/** What an author submits with a create or update. */
export interface ProgramAttachmentDeclarationV1 {
  /** The roster every anchor is authored against: the save base's `authoredSites.rosterId`. */
  readonly rosterId: string;
  /** Sorted by operation id; unique; 1..64. */
  readonly operations: readonly AttachmentDeclaredOperationV1[];
}

/** What a revision's material records: the contract qualified at its `admittedAgainst` base. */
export interface ProgramAttachmentV1 {
  readonly contract: AttachmentQualifiedContractV1;
}

const MAX_OPERATIONS = 64;
const MAX_BINDINGS = 1024;
const SLUG = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u;
const EVENT = /^on(?:[A-Z][A-Za-z0-9]*|:[a-z][a-z0-9-]*)$/u;
const IDENTIFIER = /^[\p{ID_Start}$_][\p{ID_Continue}$‌‍]*$/u;
const KINDS: ReadonlySet<string> = new Set(["insert-before", "insert-after", "replace-handler"]);
const ROSTER = /^b3:[0-9a-f]{32,64}$/u;

function text(value: unknown, at: string): string {
  if (typeof value !== "string" || value.length === 0 || value.length > 256)
    throw new TypeError(`${at} must be a string`);
  return value;
}

function anchor(value: unknown, at: string): AuthoredSiteRef {
  try {
    return decodeAuthoredSiteRef(encodeAuthoredSiteRef(value as AuthoredSiteRef));
  } catch (error) {
    throw new TypeError(`${at} must be an authored site reference`, { cause: error });
  }
}

function sortedUniqueById<T extends { readonly operationId: string }>(
  rows: T[],
  at: string,
): readonly T[] {
  rows.sort((left, right) => canonicalBytewiseCompare(left.operationId, right.operationId));
  for (let index = 1; index < rows.length; index += 1) {
    if (rows[index - 1]!.operationId === rows[index]!.operationId)
      throw new TypeError(`${at} has a duplicate operation id`);
  }
  return Object.freeze(rows);
}

function declaredOperation(
  value: unknown,
  at: string,
  modulePaths: ReadonlySet<string>,
): AttachmentDeclaredOperationV1 {
  const kind = (value as { readonly kind?: unknown } | null)?.kind;
  if (typeof kind !== "string" || !KINDS.has(kind))
    throw new TypeError(`${at}.kind is not a V1 attachment operation`);
  const row = exactOwnRecord(
    value,
    [
      "operationId",
      "priority",
      "kind",
      "anchor",
      "entry",
      ...(kind === "replace-handler" ? ["event"] : []),
    ],
    [],
    at,
  );
  const operationId = text(row.operationId, `${at}.operationId`);
  if (operationId.length > 64 || !SLUG.test(operationId))
    throw new TypeError(`${at}.operationId must be a slug`);
  if (!Number.isSafeInteger(row.priority) || (row.priority as number) < 0) {
    throw new TypeError(`${at}.priority must be a non-negative safe integer`);
  }
  const entryRow = exactOwnRecord(row.entry, ["modulePath", "exportName"], [], `${at}.entry`);
  const modulePath = text(entryRow.modulePath, `${at}.entry.modulePath`);
  if (!modulePaths.has(modulePath))
    throw new TypeError(`${at}.entry.modulePath must name a module of this program`);
  const exportName = text(entryRow.exportName, `${at}.entry.exportName`);
  if (!IDENTIFIER.test(exportName))
    throw new TypeError(`${at}.entry.exportName must be an identifier`);
  const common = {
    operationId,
    priority: row.priority as number,
    anchor: anchor(row.anchor, `${at}.anchor`),
    entry: Object.freeze({ modulePath, exportName }),
  };
  if (kind === "replace-handler") {
    const event = text(row.event, `${at}.event`);
    if (!EVENT.test(event)) throw new TypeError(`${at}.event must be a JSX event attribute`);
    return Object.freeze({ ...common, kind, event });
  }
  return Object.freeze({ ...common, kind: kind as "insert-before" | "insert-after" });
}

/**
 * Own a submitted declaration: its roster id, closed V1 kinds, exact keys, entries naming the
 * program's own modules, canonical anchors, sorted by operation id without duplicates.
 */
export function ownProgramAttachmentDeclarationV1(
  value: unknown,
  modulePaths: ReadonlySet<string>,
  at = "program attachment",
): ProgramAttachmentDeclarationV1 {
  const row = exactOwnRecord(value, ["rosterId", "operations"], [], at);
  if (typeof row.rosterId !== "string" || !ROSTER.test(row.rosterId))
    throw new TypeError(`${at}.rosterId must be a roster id`);
  if (
    !Array.isArray(row.operations) ||
    row.operations.length === 0 ||
    row.operations.length > MAX_OPERATIONS
  ) {
    throw new TypeError(`${at}.operations must hold 1..${MAX_OPERATIONS} operations`);
  }
  const operations = row.operations.map((item, index) =>
    declaredOperation(item, `${at}.operations[${index}]`, modulePaths),
  );
  return Object.freeze({
    rosterId: row.rosterId,
    operations: sortedUniqueById(operations, `${at}.operations`),
  });
}

function binding(value: unknown, at: string): AttachmentQualifiedBindingV1 {
  const row = exactOwnRecord(value, ["site", "name", "position"], [], at);
  const name = text(row.name, `${at}.name`);
  if (!IDENTIFIER.test(name)) throw new TypeError(`${at}.name must be an identifier`);
  if (
    !Array.isArray(row.position) ||
    row.position.length > 64 ||
    row.position.some((step) => typeof step !== "string" || step.length > 256)
  ) {
    throw new TypeError(`${at}.position must be a binder path`);
  }
  return Object.freeze({
    site: anchor(row.site, `${at}.site`),
    name,
    position: Object.freeze([...(row.position as string[])]),
  });
}

const bindingKey = (row: { readonly site: AuthoredSiteRef; readonly name: string }) =>
  `${authoredSiteRefKey(row.site)}\u0000${row.name}`;

/**
 * Own a qualified contract (revision material, durable last-qualified facts): owned operations
 * sorted by id, entries in `modulePaths` when given, and exactly one binder position per distinct
 * dependency binding.
 */
export function ownAttachmentQualifiedContractV1(
  value: unknown,
  at = "attachment contract",
  modulePaths?: ReadonlySet<string>,
): AttachmentQualifiedContractV1 {
  const row = exactOwnRecord(value, ["host", "operations", "bindings"], [], at);
  if (
    !Array.isArray(row.operations) ||
    row.operations.length === 0 ||
    row.operations.length > MAX_OPERATIONS
  ) {
    throw new TypeError(`${at}.operations must hold 1..${MAX_OPERATIONS} operations`);
  }
  const operations = sortedUniqueById(
    row.operations.map((item, index) => {
      const op = ownAttachmentOperationV1(item, `${at}.operations[${index}]`);
      if (modulePaths !== undefined && !modulePaths.has(op.entry.modulePath)) {
        throw new TypeError(
          `${at}.operations[${index}].entry.modulePath must name a module of this program`,
        );
      }
      return op;
    }),
    `${at}.operations`,
  );
  if (!Array.isArray(row.bindings) || row.bindings.length > MAX_BINDINGS)
    throw new TypeError(`${at}.bindings is invalid`);
  const bindings = row.bindings.map((item, index) => binding(item, `${at}.bindings[${index}]`));
  for (let index = 1; index < bindings.length; index += 1) {
    if (
      canonicalBytewiseCompare(bindingKey(bindings[index - 1]!), bindingKey(bindings[index]!)) >= 0
    ) {
      throw new TypeError(`${at}.bindings must be sorted and unique`);
    }
  }
  const recorded = new Set(bindings.map(bindingKey));
  const used = new Set(
    operations.flatMap((op) => op.dependencies.map((dependency) => bindingKey(dependency.binding))),
  );
  if (recorded.size !== used.size || [...used].some((key) => !recorded.has(key))) {
    throw new TypeError(`${at}.bindings must name exactly the operations' dependency bindings`);
  }
  return Object.freeze({
    host: anchor(row.host, `${at}.host`),
    operations,
    bindings: Object.freeze(bindings),
  });
}

/** Own a revision's recorded attachment. */
export function ownProgramAttachmentV1(
  value: unknown,
  modulePaths: ReadonlySet<string>,
  at = "program attachment",
): ProgramAttachmentV1 {
  const row = exactOwnRecord(value, ["contract"], [], at);
  return Object.freeze({
    contract: ownAttachmentQualifiedContractV1(row.contract, `${at}.contract`, modulePaths),
  });
}
