import ts from "@typescript/typescript6";
import {
  ASSEMBLY_MARKER_BODY_V1,
  assemblyRecordAtomsV1,
  assemblyRecordFaultV1,
  isAssemblyRecordV1,
  INSTANCE_MARKER_BODY_V1,
  instanceRecordAtomsV1,
  isInstanceRecordV1,
  isInstanceIdV1,
  isInstanceMemberKeyV1,
  isInstanceUseV1,
  mapChildren,
  METADATA_CHILD_MASK,
  type CatalogRecordResolverV1,
} from "@karst/nf-core";
import { sourceCommentScanV1 } from "./comment-ranges";
import { proto, NormalizeError, type ProtoNode } from "./proto";

const markerTag = /^\/\*\*\s*(?:\*\s*)?@template-instance(?:-member)?\b/u;
const assemblyTag = /^\/\*\*\s*(?:\*\s*)?@assembly\b/u;
/** Comment starts lifted into NF: instance markers and the module's assembly record. */
const lifted = new WeakMap<ts.SourceFile, Set<number>>();

export const isInstanceMarkerTextV1 = (text: string): boolean => markerTag.test(text);
export const isLiftedCatalogMarkerV1 = (sf: ts.SourceFile, start: number): boolean =>
  lifted.get(sf)?.has(start) === true;
/**
 * Why a root marker refuses (KST_TEMPLATE_INSTANCE_MARKER_INVALID `reason`). `unknown-record`: no stored record has the
 * marker's digest. `record-mismatch`: the digest names another id's record.
 */
export type InstanceMarkerRefusalReasonV1 = "malformed" | RecordRefusalReasonV1;
type RecordRefusalReasonV1 = "unknown-record" | "record-mismatch";
const fail = (detail: string): never => {
  throw new NormalizeError("KST_TEMPLATE_INSTANCE_MARKER_INVALID", detail, {
    id: "fix-instance-marker",
    params: { reason: "malformed" },
  });
};

/**
 * The record a marker names, or the refusal reason. A value without a string `id` is returned for
 * the caller's shape check, which refuses it as malformed.
 */
function resolveRecord(
  records: CatalogRecordResolverV1,
  id: string,
  digest: string,
): { readonly record: unknown } | { readonly reason: RecordRefusalReasonV1 } {
  const record = records(digest);
  if (record === undefined) return { reason: "unknown-record" };
  const named =
    typeof record === "object" && record !== null ? (record as { id?: unknown }).id : undefined;
  return typeof named === "string" && named !== id ? { reason: "record-mismatch" } : { record };
}

/**
 * Atoms by resolved record object. A store resolver returns its cached object for a digest, so each
 * record is checked and converted once per process, not once per parse.
 */
const recordAtoms = new WeakMap<object, readonly string[] | null>();
function atomsOf(
  record: unknown,
  atoms: (record: never) => readonly string[],
  valid: (value: unknown) => boolean,
): readonly string[] | undefined {
  if (typeof record !== "object" || record === null) return undefined;
  let held = recordAtoms.get(record);
  if (held === undefined) {
    held = valid(record) ? atoms(record as never) : null;
    recordAtoms.set(record, held);
  }
  return held ?? undefined;
}

const recordRefusalDetail = (reason: RecordRefusalReasonV1, id: string, digest: string): string =>
  reason === "unknown-record"
    ? `no stored record has digest ${digest}; remove the markers naming ${id} to keep its code`
    : `record ${digest} belongs to another id than ${id}`;
const consume = (sf: ts.SourceFile, start: number): void => {
  let consumed = lifted.get(sf);
  if (consumed === undefined) {
    consumed = new Set();
    lifted.set(sf, consumed);
  }
  consumed.add(start);
};
/** A marker comment's text without its delimiters and line prefixes. */
const markerText = (sf: ts.SourceFile, range: ts.CommentRange): string =>
  sf.text
    .slice(range.pos + 3, range.end - 2)
    .replace(/(^|[\r\n])[ \t]*\*[ \t]?/gu, "$1")
    .trim();

/** Lift only a complete leading marker comment; ordinary comments remain attachments. */
export function liftInstanceMarkerV1(
  sf: ts.SourceFile,
  statement: ts.Statement,
  declaration: ProtoNode,
  moduleStatement: boolean,
  records: CatalogRecordResolverV1,
): ProtoNode {
  const comments = (ts.getLeadingCommentRanges(sf.text, statement.getFullStart()) ?? []).filter(
    (range) => isInstanceMarkerTextV1(sf.text.slice(range.pos, range.end)),
  );
  if (comments.length === 0) return declaration;
  if (comments.length !== 1)
    return fail("a declaration may carry only one catalog instance marker");
  if (!moduleStatement || METADATA_CHILD_MASK[declaration.kind] === 0)
    return fail("catalog instance markers require an owned direct Module declaration");
  if (ts.isVariableStatement(statement) && statement.declarationList.declarations.length !== 1)
    return fail("a catalog instance marker requires one declaration per statement");
  const range = comments[0]!;
  const text = markerText(sf, range);
  let marker: ProtoNode;
  if (text.startsWith("@template-instance-member")) {
    const match = /^@template-instance-member\s+(\S+)\s+(\S+)\s+(\S+)$/u.exec(text);
    if (
      match === null ||
      !isInstanceIdV1(match[1]!) ||
      !isInstanceMemberKeyV1(match[2]!) ||
      !isInstanceUseV1(match[3]!)
    )
      return fail("malformed catalog instance member marker");
    marker = proto("InstanceMember", match.slice(1));
  } else {
    const match = INSTANCE_MARKER_BODY_V1.exec(text);
    if (match === null)
      return fail(
        "malformed catalog instance marker: expected @template-instance i:<key> r:<digest>",
      );
    const [, id, digest] = match as unknown as [string, string, string];
    const resolved = resolveRecord(records, id, digest);
    if ("reason" in resolved)
      throw new NormalizeError(
        "KST_TEMPLATE_INSTANCE_MARKER_INVALID",
        recordRefusalDetail(resolved.reason, id, digest),
        {
          id: "fix-instance-marker",
          params: { reason: resolved.reason, id, digest, start: range.pos, end: range.end },
        },
      );
    const atoms = atomsOf(resolved.record, instanceRecordAtomsV1, isInstanceRecordV1);
    if (atoms === undefined) return fail(`malformed catalog instance record ${digest}`);
    marker = proto("Instance", atoms);
  }
  consume(sf, range.pos);
  marker = { ...marker, span: { start: range.pos, end: range.end } };
  const index = 31 - Math.clz32(METADATA_CHILD_MASK[declaration.kind]);
  const children = mapChildren(declaration, (child, at) => (at === index ? marker : child));
  return { ...declaration, children };
}

/** A JSDoc block with a `@template-instance` tag at the start of a later line: a marker written below other text. */
const strayMarkerTag = /^\/\*\*[\s\S]*?[\r\n][ \t]*(?:\*[ \t]*)?@template-instance(?:-member)?\b/u;

/**
 * A marker before an import or at EOF must not silently remain inert trivia. Nor may a JSDoc block
 * whose `@template-instance` tag starts a later line than its first token: it reads as a marker and
 * would otherwise stay an ordinary comment.
 */
export function assertInstanceMarkersLiftedV1(sf: ts.SourceFile): void {
  if (!sf.text.includes("@template-instance")) return;
  // The shared scan reads every node and token boundary; JSDoc and JSX text are not boundaries here.
  for (const range of sourceCommentScanV1(sf).outsideJsDocAndJsxText) {
    const text = sf.text.slice(range.pos, range.end);
    if (isInstanceMarkerTextV1(text)) {
      if (!isLiftedCatalogMarkerV1(sf, range.pos))
        fail("catalog instance marker has no owning declaration");
    } else if (strayMarkerTag.test(text))
      fail(
        "malformed catalog instance marker: @template-instance must be the comment's first token",
      );
  }
}

/** Whether a comment's text is an `@assembly` record marker. The tag alone decides: its owner is the module. */
export const isAssemblyRecordTextV1 = (text: string): boolean => assemblyTag.test(text);

/** A JSDoc block with an `@assembly` tag at the start of a later line: a record written below other text. */
const strayAssemblyTag = /^\/\*\*[\s\S]*?[\r\n][ \t]*(?:\*[ \t]*)?@assembly\b/u;

/** A source file's `@assembly` record comments wherever they stand, in source order, and its first stray-tag JSDoc. */
function assemblyComments(sf: ts.SourceFile): {
  readonly records: readonly ts.CommentRange[];
  readonly stray?: ts.CommentRange;
} {
  const records = new Map<number, ts.CommentRange>();
  let stray: ts.CommentRange | undefined;
  const visit = (node: ts.Node): void => {
    if (ts.isJSDoc(node) || ts.isJsxText(node)) return;
    for (const range of [
      ...(ts.getLeadingCommentRanges(sf.text, node.pos) ?? []),
      ...(ts.getTrailingCommentRanges(sf.text, node.end) ?? []),
    ]) {
      const text = sf.text.slice(range.pos, range.end);
      if (isAssemblyRecordTextV1(text)) records.set(range.pos, range);
      else if (strayAssemblyTag.test(text) && (stray === undefined || range.pos < stray.pos))
        stray = range;
    }
    for (const child of node.getChildren(sf)) visit(child);
  };
  visit(sf);
  return {
    records: [...records.values()].sort((left, right) => left.pos - right.pos),
    ...(stray === undefined ? {} : { stray }),
  };
}

/** The `@assembly` record comments of a source file, wherever they stand, in source order. */
export function assemblyRecordCommentsV1(sf: ts.SourceFile): readonly ts.CommentRange[] {
  return sf.text.includes("@assembly") ? assemblyComments(sf).records : [];
}

export type AssemblyRecordRefusalReasonV1 =
  | "malformed"
  | "duplicate"
  | "operand"
  | RecordRefusalReasonV1;
const failAssembly = (
  reason: AssemblyRecordRefusalReasonV1,
  detail: string,
  range: ts.CommentRange,
  named?: { readonly id: string; readonly digest: string },
): never => {
  throw new NormalizeError("KST_ASSEMBLY_RECORD_INVALID", detail, {
    id: "fix-assembly-record",
    params: { reason, ...named, start: range.pos, end: range.end },
  });
};

/**
 * Lift the module's `@assembly` record. The tag owns it to the module wherever the comment stands,
 * between top-level statements or inside one: the code around it keeps its own markers and
 * comments. Two records refuse; `moduleScope` is false for an operand, which is not a module and
 * holds none. A JSDoc block whose `@assembly` tag starts a later line than its first token refuses
 * too: it reads as a record and would otherwise stay an ordinary comment.
 */
export function liftAssemblyRecordV1(
  sf: ts.SourceFile,
  moduleScope: boolean,
  catalogRecords: CatalogRecordResolverV1,
): ProtoNode | undefined {
  if (!sf.text.includes("@assembly")) return undefined;
  const { records, stray } = assemblyComments(sf);
  if (!moduleScope && records[0] !== undefined) {
    failAssembly(
      "operand",
      "operation source cannot carry an assembly record: the record belongs to the module, not to the code written into it",
      records[0],
    );
  }
  if (stray !== undefined)
    failAssembly(
      "malformed",
      "malformed assembly record: @assembly must be the comment's first token",
      stray,
    );
  const [range, second] = records;
  if (range === undefined) return undefined;
  if (second !== undefined)
    failAssembly("duplicate", "a module holds at most one assembly record", second);
  const match = ASSEMBLY_MARKER_BODY_V1.exec(markerText(sf, range));
  if (match === null)
    return failAssembly(
      "malformed",
      "malformed assembly record marker: expected @assembly a:<key> r:<digest>",
      range,
    );
  const [, id, digest] = match as unknown as [string, string, string];
  const resolved = resolveRecord(catalogRecords, id, digest);
  if ("reason" in resolved)
    return failAssembly(resolved.reason, recordRefusalDetail(resolved.reason, id, digest), range, {
      id,
      digest,
    });
  const atoms = atomsOf(resolved.record, assemblyRecordAtomsV1, isAssemblyRecordV1);
  if (atoms === undefined)
    return failAssembly(
      "malformed",
      `malformed assembly record ${digest}: ${assemblyRecordFaultV1(resolved.record) ?? "shape"}`,
      range,
    );
  consume(sf, range.pos);
  return { ...proto("Assembly", atoms), span: { start: range.pos, end: range.end } };
}
