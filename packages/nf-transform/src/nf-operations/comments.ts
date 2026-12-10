/**
 * Comments through NF edits. The observed table keys each comment by its
 * owner's occurrence path. Rows follow their owners through the batch, and the
 * canonical print writes each one at its owner or anchor, refusing any it
 * cannot place. The issued table is not kept from these rows: it is attached
 * from the printed text by the rule normalization uses
 * (`issuePrintedSourceCommentsV1`). Nothing is dropped silently: only a removal that asks for it
 * (`comments: "remove"`, `dropRemovedComments`) drops the comments of the code it removes.
 */
import { type NormNode, nodeAtPath } from "@karst/nf-core";
import { Assembly, Attr, Block, Module } from "@karst/nf-core/nodes";

import {
  LITERAL_KINDS,
  sourceCommentRowV1,
  type SourceCommentRowV1,
  type SourceCommentTableV1,
} from "../source-comments";
import { areaJsdocLinesV1, holdsAreaLinesV1 } from "./area-comments";
import { NfOperationRefusal, refuseNf } from "./refusal";
import {
  authenticatedAuthoredSourceOccurrencesOf,
  authenticatedAuthoredSourceTextOf,
  authenticatedSourceMapOccurrencesOf,
  sourceCommentFingerprintV1,
} from "../project";
import {
  applyTransform,
  formatPath,
  isPrefix,
  parsePath,
  pathsOfId,
  samePath,
  statementsOf,
  type Path,
  type Tracker,
} from "./tree";
import { track, type CommentBasis, type TrackedRow, type WorkingModule } from "./working";

export function refuseInstanceCommentV1(id: string, path: string, reason: string): never {
  throw new NfOperationRefusal("KST_TEMPLATE_INSTANCE_COMMENT_UNPLACEABLE", reason, {
    id: "fix-instance-comment",
    params: { id, path, reason },
  });
}

export interface InstanceCommentMemberV1 {
  readonly module: WorkingModule;
  readonly path: Path;
}
interface CapturedInstanceComment {
  readonly module: WorkingModule;
  readonly basis: Extract<CommentBasis, { kind: "table" }>;
  readonly entry: TrackedRow;
  readonly owner: Path;
  readonly anchor: Path | undefined;
}

/** Detach rows before structural edits invalidate their old physical paths. */
export function captureInstanceCommentsV1(
  id: string,
  members: readonly InstanceCommentMemberV1[],
): CapturedInstanceComment[] {
  const captured: CapturedInstanceComment[] = [];
  for (const module of new Set(members.map((member) => member.module))) {
    if (module.comments.kind === "unavailable")
      refuseInstanceCommentV1(
        id,
        module.path,
        "comments lack their authenticated source basis; reread the source before updating",
      );
    if (module.comments.kind !== "table") continue;
    const basis = module.comments;
    const paths = members.filter((member) => member.module === module).map((member) => member.path);
    basis.rows = basis.rows.filter((entry) => {
      const owner = entry.owner.path;
      const anchor = entry.anchor?.path;
      if (owner === null || anchor === null)
        refuseInstanceCommentV1(
          id,
          module.path,
          "a comment owner was removed earlier in the batch",
        );
      if (
        !paths.some(
          (path) => isPrefix(path, owner) || (anchor !== undefined && isPrefix(path, anchor)),
        )
      )
        return true;
      captured.push({
        module,
        basis,
        entry,
        owner: [...owner],
        anchor: anchor === undefined ? undefined : [...anchor],
      });
      return false;
    });
  }
  return captured;
}

/**
 * Remap exact owner and anchor endpoints; transferred ranges retain an authenticated source slice.
 * `discardEdits` drops every captured comment but area comments: membership is not a code
 * edit, so the `@area` lines of the root's attached JSDoc go to a fresh block on `root.next`, and
 * a module note holding `@area` or `@area-record` lines keeps its text, anchored at the successor
 * of its anchor, or at `root.next` when its anchor has none.
 */
export function restoreInstanceCommentsV1(
  id: string,
  captured: readonly CapturedInstanceComment[],
  members: readonly InstanceCommentMemberV1[],
  destination: (module: WorkingModule, path: Path) => InstanceCommentMemberV1 | undefined,
  discardEdits: boolean,
  root?: { readonly previous: InstanceCommentMemberV1; readonly next: InstanceCommentMemberV1 },
): void {
  const bases = new Map<WorkingModule, Map<CommentBasis, number>>();
  const inside = (module: WorkingModule, path: Path): boolean =>
    members.some((member) => member.module === module && isPrefix(member.path, path));
  if (discardEdits && root !== undefined) {
    const tags = captured.flatMap((saved) =>
      saved.module === root.previous.module &&
      samePath(saved.owner, root.previous.path) &&
      saved.entry.row.placement === "leading" &&
      saved.entry.row.style === "block"
        ? areaJsdocLinesV1(saved.entry.row.text).tags.map((tag) => tag.text)
        : [],
    );
    // The module is printed, and the print's line ending is "\n" whatever the source's.
    if (tags.length > 0)
      placeTextRow(
        id,
        root.next.module,
        root.next.path,
        tags.length === 1
          ? `/** ${tags[0]} */`
          : `/**\n${tags.map((tag) => ` * ${tag}`).join("\n")}\n */`,
      );
  }
  for (const saved of captured) {
    const areaNote =
      saved.owner.length === 0 &&
      saved.entry.row.placement === "scoped" &&
      holdsAreaLinesV1(saved.entry.row.text);
    if (discardEdits && !areaNote) continue;
    const ownerMapped = inside(saved.module, saved.owner);
    const anchorMapped = saved.anchor !== undefined && inside(saved.module, saved.anchor);
    let owner = ownerMapped
      ? destination(saved.module, saved.owner)
      : saved.entry.owner.path === null
        ? undefined
        : { module: saved.module, path: saved.entry.owner.path };
    let anchor =
      saved.anchor === undefined
        ? undefined
        : anchorMapped
          ? destination(saved.module, saved.anchor)
          : saved.entry.anchor?.path == null
            ? undefined
            : { module: saved.module, path: saved.entry.anchor.path };
    if (discardEdits && anchor === undefined && root !== undefined) anchor = root.next;
    // A scoped module note follows its exact mapped anchor to the destination module scope.
    if (!ownerMapped && saved.owner.length === 0 && anchor !== undefined)
      owner = { module: anchor.module, path: [] };
    if (
      owner === undefined ||
      (saved.anchor !== undefined && anchor === undefined) ||
      (anchor !== undefined && anchor.module !== owner.module)
    ) {
      refuseInstanceCommentV1(
        id,
        saved.module.path,
        `the comment ${JSON.stringify(saved.entry.row.text)} has no exact surviving owner and anchor; move or delete it, or replace with discardEdits:true`,
      );
    }
    const module = owner.module;
    if (module.comments.kind === "unavailable")
      refuseInstanceCommentV1(id, module.path, "the destination comment basis is unavailable");
    let offsets = bases.get(module);
    if (offsets === undefined) {
      offsets = new Map();
      bases.set(module, offsets);
    }
    placeRow(module, saved.module, saved.basis, offsets, saved.entry.row, owner.path, anchor?.path);
  }
}

/**
 * Adds `row` of `from`'s comment basis to `module`'s table, owned and anchored at `owner` and
 * `anchor` there. The row keeps an authenticated source slice: another module's source joins the
 * basis once, and `offsets` remembers where, per basis.
 */
function placeRow(
  module: WorkingModule,
  from: WorkingModule,
  basis: Extract<CommentBasis, { kind: "table" }>,
  offsets: Map<CommentBasis, number>,
  row: SourceCommentRowV1,
  owner: Path,
  anchor: Path | undefined,
): void {
  if (module.comments.kind === "none")
    module.comments = {
      kind: "table",
      source: "",
      table: { path: module.path, sourceFingerprint: sourceCommentFingerprintV1(""), rows: [] },
      rows: [],
    };
  const into = module.comments as Extract<CommentBasis, { kind: "table" }>;
  let offset = offsets.get(basis);
  if (offset === undefined) {
    offset = module === from && into.source === basis.source ? 0 : into.source.length + 1;
    if (offset !== 0) {
      const source = `${into.source}\n${basis.source}`;
      module.comments = {
        ...into,
        source,
        table: { ...into.table, sourceFingerprint: sourceCommentFingerprintV1(source) },
      };
    }
    offsets.set(basis, offset);
  }
  (module.comments as Extract<CommentBasis, { kind: "table" }>).rows.push({
    row: sourceCommentRowV1({
      ...row,
      start: row.start + offset,
      end: row.end + offset,
      ...(row.noteStart === undefined ? {} : { noteStart: row.noteStart + offset }),
    }),
    owner: track(module, owner, "row"),
    anchor: anchor === undefined ? undefined : track(module, anchor, "row"),
  });
}

/** Adds a new leading block comment `text` owned by the node at `owner`; its source joins the module's comment basis. */
function placeTextRow(id: string, module: WorkingModule, owner: Path, text: string): void {
  if (module.comments.kind === "unavailable")
    refuseInstanceCommentV1(id, module.path, "the destination comment basis is unavailable");
  const into: Extract<CommentBasis, { kind: "table" }> =
    module.comments.kind === "table"
      ? module.comments
      : {
          kind: "table",
          source: "",
          table: { path: module.path, sourceFingerprint: sourceCommentFingerprintV1(""), rows: [] },
          rows: [],
        };
  const start = into.source.length + 1;
  const source = `${into.source}\n${text}`;
  module.comments = {
    ...into,
    source,
    table: { ...into.table, sourceFingerprint: sourceCommentFingerprintV1(source) },
  };
  module.comments.rows.push({
    row: sourceCommentRowV1({
      start,
      end: start + text.length,
      text,
      noteStart: start,
      style: "block",
      placement: "leading",
      association: "direct",
      ownerOccurrencePath: "root",
      ownerKind: "Module",
      ownerContentId: "",
      printSupport: "supported",
    }),
    owner: track(module, owner, "row"),
    anchor: undefined,
  });
}

/** Comments `takeMovedComments` took out of a module, at paths relative to the node they move with. */
export interface MovedCommentsV1 {
  readonly module: WorkingModule;
  readonly basis: Extract<CommentBasis, { kind: "table" }> | undefined;
  /** `owner` null: a note of the enclosing scope, anchored at the node or inside it. */
  readonly rows: readonly {
    readonly row: SourceCommentRowV1;
    readonly owner: Path | null;
    readonly anchor: Path | undefined;
  }[];
}

/**
 * Takes the comments owned inside the node at `at` out of `module`'s table, for `placeMovedComments`
 * to add to the module the node moves to, and the notes of its scope anchored at it or inside it.
 * Refuses as `refuseRemovedComments` does for a move.
 */
export function takeMovedComments(module: WorkingModule, at: Path): MovedCommentsV1 {
  if (module.comments.kind === "unavailable") {
    refuseNf(
      "comment-placement",
      module.path,
      "comments lack their authenticated source basis; reread the source before moving",
    );
  }
  const basis = module.comments.kind === "table" ? module.comments : undefined;
  if (basis === undefined) return { module, basis, rows: [] };
  const relative = (path: Path) => path.slice(at.length);
  const rows: MovedCommentsV1["rows"][number][] = [];
  const scope = at.slice(0, -1);
  basis.rows = basis.rows.filter(({ row, owner, anchor }) => {
    if (
      row.placement !== "scoped" ||
      owner.path === null ||
      !samePath(owner.path, scope) ||
      anchor?.path == null ||
      !isPrefix(at, anchor.path)
    )
      return true;
    rows.push({ row, owner: null, anchor: relative(anchor.path) });
    return false;
  });
  refuseRemovedComments(module, at, true);
  basis.rows = basis.rows.filter(({ row, owner, anchor }) => {
    if (owner.path === null || !isPrefix(at, owner.path)) return true;
    rows.push({
      row,
      owner: relative(owner.path),
      anchor: anchor?.path == null ? undefined : relative(anchor.path),
    });
    return false;
  });
  return { module, basis, rows };
}

/**
 * Adds the comments `moved` holds to `module`, where their node now is at `to`. `offsets` is shared
 * by the nodes of one move, so their source joins the destination's comment basis once.
 */
export function placeMovedComments(
  moved: MovedCommentsV1,
  module: WorkingModule,
  to: Path,
  offsets = new Map<CommentBasis, number>(),
): void {
  if (moved.basis === undefined || moved.rows.length === 0) return;
  if (module.comments.kind === "unavailable") {
    refuseNf(
      "comment-placement",
      module.path,
      "the destination comments lack their authenticated source basis",
    );
  }
  for (const { row, owner, anchor } of moved.rows) {
    placeRow(
      module,
      moved.module,
      moved.basis,
      offsets,
      row,
      owner === null ? to.slice(0, -1) : [...to, ...owner],
      anchor === undefined ? undefined : [...to, ...anchor],
    );
  }
}

export function trackedRows(module: WorkingModule, table: SourceCommentTableV1): TrackedRow[] {
  return table.rows.map((row) => {
    const owner = parsePath(row.ownerOccurrencePath);
    const anchor =
      row.printAnchorOccurrencePath === undefined
        ? undefined
        : parsePath(row.printAnchorOccurrencePath);
    if (owner === null || anchor === null) {
      return refuseNf(
        "comment-placement",
        module.path,
        `comment at ${row.start} has a malformed owner path`,
      );
    }
    return {
      row,
      owner: track(module, owner, "row"),
      anchor: anchor === undefined ? undefined : track(module, anchor, "row"),
    };
  });
}

/** A direct comment written before or after its owner, outside the owner's own code. */
const outsideOwner = (row: SourceCommentRowV1): boolean =>
  row.association === "direct" &&
  row.jsxAttribute === undefined &&
  (row.placement === "leading" || row.placement === "trailing" || row.placement === "directive");

/**
 * Comments that a replacement of the node at `at` would erase: rows owned or
 * anchored inside it, and rows its own code holds. A comment before or after
 * the replaced node stays attached to the replacement.
 */
function rowsInside(module: WorkingModule, at: Path): TrackedRow[] {
  if (module.comments.kind !== "table") return [];
  return module.comments.rows.filter(({ row, owner, anchor }) => {
    const ownerPath = owner.path;
    const anchorPath = anchor?.path;
    if (
      ownerPath !== null &&
      isPrefix(at, ownerPath) &&
      (ownerPath.length > at.length || !outsideOwner(row))
    )
      return true;
    return anchorPath != null && isPrefix(at, anchorPath) && anchorPath.length > at.length;
  });
}

/**
 * Whether the print writes a comment between the tags of the element at `at`, which has no content
 * left: a row the element owns in its own code, not in an attribute, or one owned or anchored in
 * its content.
 */
export function holdsContentComment(module: WorkingModule, at: Path): boolean {
  if (module.comments.kind !== "table") return false;
  const inContent = (path: Path | null | undefined): boolean =>
    path != null && path.length > at.length && isPrefix(at, path) && path[at.length]! >= 3;
  return module.comments.rows.some(
    ({ row, owner, anchor }) =>
      inContent(owner.path) ||
      inContent(anchor?.path) ||
      (owner.path !== null &&
        samePath(owner.path, at) &&
        !outsideOwner(row) &&
        row.jsxAttribute === undefined),
  );
}

/** Refuse a replacement at `at` that would erase a comment. */
export function refuseCommentLoss(module: WorkingModule, at: Path): void {
  const inside = rowsInside(module, at);
  if (inside.length > 0) {
    refuseNf(
      "comment-placement",
      module.path,
      `the replaced code holds the comment ${JSON.stringify(inside[0]!.row.text)}; edit or move it explicitly`,
    );
  }
}

/**
 * Refuse removing the node at `at` while a comment is owned or anchored at or inside it, or trails it:
 * a removal gives such a comment no successor. An expression or JSX comment that follows code on its
 * source line belongs to an enclosing owner and prints before the next sibling, or at the end of the
 * list; when the removed node is that sibling's predecessor, or only text follows it, the comment
 * may trail it and would move to other code. Comments on surviving code follow it. A node `moved` in its module
 * takes the comments it owns along, so only a comment owned on one side of it and anchored on the
 * other, or one that trails it, refuses.
 */
export function refuseRemovedComments(module: WorkingModule, at: Path, moved = false): void {
  const basis = module.comments;
  if (basis.kind !== "table") return;
  const trails = trailsNode(module, basis, at, true);
  const inside = (path: Path | null | undefined): boolean => path != null && isPrefix(at, path);
  const lost = basis.rows.find((entry) => {
    const { owner, anchor } = entry;
    return (
      (moved
        ? anchor !== undefined && inside(owner.path) !== inside(anchor.path)
        : inside(owner.path) || inside(anchor?.path)) || trails(entry)
    );
  });
  if (lost !== undefined) {
    refuseNf(
      "comment-placement",
      module.path,
      `the ${moved ? "moved" : "removed"} code holds or is followed by the comment ` +
        `${JSON.stringify(lost.row.text)}; move or delete it explicitly`,
    );
  }
}

/**
 * Whether a row is an expression or JSX comment of an enclosing owner that trails the node at `at`:
 * it starts after the node's source end on the same line, with only white space, commas, braces and
 * block comments between. The node's end is its observed source row, found by content id and
 * followed through the batch's edits. A node with no observed row (one the batch inserted) answers
 * `unknown` for every comment of an enclosing owner after it in its list.
 */
function trailsNode(
  module: WorkingModule,
  basis: Extract<CommentBasis, { kind: "table" }>,
  at: Path,
  unknown: boolean,
): (entry: TrackedRow) => boolean {
  const end = observedEnd(module, basis, at);
  const node = nodeAtPath(module.root, at);
  // An attribute has no observed row. On its line only its element's attribute list can follow it
  // (a JSX child, or code after the element, comes after `>`), and a comment there is owned by the
  // element and names the attribute it stands at (`jsxAttribute`): only a comment at this
  // attribute can trail it.
  const attribute = node !== undefined && Attr.is(node) ? Attr.name(node) : undefined;
  const element = at.slice(0, -2);
  return ({ row, owner }) => {
    if (
      (row.placement !== "inline" && row.placement !== "jsx") ||
      owner.path === null ||
      owner.path.length >= at.length ||
      !isPrefix(owner.path, at)
    )
      return false;
    if (end === undefined && attribute !== undefined)
      return unknown && row.jsxAttribute === attribute && samePath(owner.path, element);
    if (end === undefined) return unknown;
    return (
      row.start >= end &&
      /^[\s,{}]*$/u.test(basis.source.slice(end, row.start).replace(/\/\*[^]*?\*\//gu, "")) &&
      !basis.source.slice(end, row.start).includes("\n")
    );
  };
}

/** The observed source end of the node at `at`, in `basis.source`; undefined for a node the observed text does not hold. */
function observedEnd(
  module: WorkingModule,
  basis: Extract<CommentBasis, { kind: "table" }>,
  at: Path,
): number | undefined {
  const observed = module.observed;
  const id = (nodeAtPath(module.root, at) as { readonly id?: unknown } | undefined)?.id;
  if (observed === undefined || typeof id !== "string") return undefined;
  const text = authenticatedAuthoredSourceTextOf(observed);
  const authored = authenticatedAuthoredSourceOccurrencesOf(observed);
  const sourceMap = authenticatedSourceMapOccurrencesOf(observed);
  // The basis starts with the observed text; another module's source may follow it.
  if (text === null || authored === null || sourceMap === null || !basis.source.startsWith(text))
    return undefined;
  for (const path of pathsOfId(observed.nf, id)) {
    const tracker: Tracker = { path: [...path], role: "ref" };
    for (const change of module.log) applyTransform(tracker, change);
    if (tracker.path === null || !samePath(tracker.path, at)) continue;
    const row = [...authored, ...sourceMap].find((entry) => samePath(entry.occurrencePath, path));
    return row?.end;
  }
  return undefined;
}

/**
 * `comments: "remove"` (`NfRemovedCommentsV1`) before the node at `at` leaves `module`: the rows
 * owned at or inside it, anchored inside it, or trailing it go. A scoped note of the statement list
 * holding the node, anchored at it, is anchored after the statement before it, else before the one
 * after it. With no statement left beside it, a module's note loses its anchor and stays a note of
 * the module, which `module.remove` takes with `comments: "remove"`; a block's keeps its anchor,
 * and the print refuses it. A file header row the node owns refuses. The removal's own check then
 * refuses what is left at the node.
 */
export function dropRemovedComments(module: WorkingModule, at: Path): void {
  const basis = module.comments;
  if (basis.kind !== "table") return;
  const trails = trailsNode(module, basis, at, false);
  const inside = (path: Path | null | undefined, strict = false): boolean =>
    path != null && isPrefix(at, path) && (!strict || path.length > at.length);
  const holder = nodeAtPath(module.root, at.slice(0, -1))!;
  const list = Module.is(holder) || Block.is(holder) ? statementsOf(holder) : undefined;
  const index = at.at(-1)!;
  const beside =
    list === undefined
      ? undefined
      : index > 0
        ? { at: index - 1, side: "after" as const }
        : index + 1 < list.length && !Assembly.is(list[index + 1]!)
          ? { at: index + 1, side: "before" as const }
          : undefined;
  basis.rows = basis.rows.flatMap((entry): TrackedRow[] => {
    const { row, owner, anchor } = entry;
    if (inside(owner.path) || inside(anchor?.path, true) || trails(entry)) {
      if (row.printHeader === true) {
        refuseNf(
          "comment-placement",
          module.path,
          `the removed code owns the file header comment ${JSON.stringify(row.text)}; move it explicitly`,
        );
      }
      // An area record is area data, not the removed code's; an `@area` tag only tagged it.
      if (areaJsdocLinesV1(row.text).records.length > 0) {
        refuseNf(
          "comment-placement",
          module.path,
          `the removed code owns the area record ${JSON.stringify(row.text)}; move it to another module first`,
        );
      }
      return [];
    }
    if (row.placement !== "scoped" || anchor?.path == null || !samePath(anchor.path, at))
      return [entry];
    if (beside === undefined) {
      if (!Module.is(holder)) return [entry];
      const {
        printAnchorOccurrencePath: _path,
        printAnchorSide: _side,
        ...note
      } = scopedNote(row, "after");
      return [{ row: sourceCommentRowV1(note), owner, anchor: undefined }];
    }
    return [
      {
        row: scopedNote(row, beside.side),
        owner,
        anchor: track(module, [...at.slice(0, -1), beside.at], "row"),
      },
    ];
  });
}

/**
 * `declaration.replace` keeps the comments that sat inside the replaced
 * declaration as scoped notes after it, as the text edit does. A directive has
 * no safe successor and refuses.
 */
export function scopeRowsInside(module: WorkingModule, at: Path): number {
  if (module.comments.kind !== "table") return 0;
  const inside = rowsInside(module, at);
  if (inside.length === 0) return 0;
  const directive = inside.find(({ row }) => row.placement === "directive");
  if (directive !== undefined) {
    refuseNf(
      "comment-placement",
      module.path,
      `the replaced declaration holds the directive ${JSON.stringify(directive.row.text)}, which has no safe successor`,
    );
  }
  const scope = at.slice(0, -1);
  const rows = module.comments.rows;
  const converted = inside.map(({ row }): TrackedRow => ({
    row: scopedNote(row, "after"),
    owner: track(module, scope, "row"),
    anchor: track(module, at, "row"),
  }));
  const remaining = rows.filter((entry) => !inside.includes(entry));
  // Notes print after the declaration and after any comment trailing it.
  const lastOwned = remaining.reduce(
    (last, entry, index) =>
      entry.owner.path !== null && samePath(entry.owner.path, at) ? index : last,
    -1,
  );
  const firstInside = rows.indexOf(inside[0]!);
  const before = rows.slice(0, firstInside).filter((entry) => !inside.includes(entry)).length;
  const position = lastOwned >= 0 ? lastOwned + 1 : before;
  remaining.splice(position, 0, ...converted);
  module.comments.rows = remaining;
  return converted.length;
}

/**
 * The import statements at top-level `removed` (ascending indices, before removal) leave the
 * module: rows they own, and rows anchored to them, become scoped notes at their place, after
 * the nearest preceding statement that stays, else before the next one. A directive has no safe
 * successor and refuses, as does a note with no statement left to anchor it.
 */
export function noteRemovedImportComments(module: WorkingModule, removed: readonly number[]): void {
  if (module.comments.kind !== "table") return;
  const gone = new Set(removed);
  const at = (path: Path | null | undefined): number | undefined =>
    path?.length === 1 && gone.has(path[0]!) ? path[0] : undefined;
  const count = statementsOf(module.root).length;
  module.comments.rows = module.comments.rows.map((entry): TrackedRow => {
    const statement = at(entry.owner.path) ?? at(entry.anchor?.path);
    if (statement === undefined) return entry;
    const { row } = entry;
    if (row.placement === "directive") {
      refuseNf(
        "comment-placement",
        module.path,
        `the removed import holds the directive ${JSON.stringify(row.text)}, which has no safe successor`,
      );
    }
    let anchor = statement - 1;
    while (anchor >= 0 && gone.has(anchor)) anchor -= 1;
    let side: "after" | "before" = "after";
    if (anchor < 0) {
      side = "before";
      anchor = statement + 1;
      while (anchor < count && gone.has(anchor)) anchor += 1;
      if (anchor >= count) {
        refuseNf(
          "comment-placement",
          module.path,
          `the comment ${JSON.stringify(row.text)} of a removed import has no statement left to stay beside`,
        );
      }
    }
    return {
      row: scopedNote(row, side),
      owner: track(module, [], "row"),
      anchor: track(module, [anchor], "row"),
    };
  });
}

/** A comment row as a scoped note printed on `side` of its anchor, without its placement-specific fields. */
function scopedNote(row: SourceCommentRowV1, side: "before" | "after"): SourceCommentRowV1 {
  const {
    jsxAttribute: _attribute,
    jsxAttributeSide: _side,
    directiveSide: _directive,
    printHeader: _header,
    printInlineAnchor: _inline,
    printJsxSide: _jsx,
    printInsideMultiline: _multiline,
    printRefusalReason: _refusal,
    printImportBinding: _binding,
    printImportSlot: _slot,
    printImportCollapseGap: _gap,
    ...rest
  } = row;
  return sourceCommentRowV1({
    ...rest,
    placement: "scoped",
    association: "scoped",
    printAnchorSide: side,
    printSupport: "supported",
  });
}

/**
 * The rows the final print places, each at its owner's and anchor's final path. A row whose owner
 * or anchor the batch removed refuses; nothing is dropped. These rows only place comments: the
 * issued table is attached from the printed text (`issuePrintedSourceCommentsV1`). A literal owns
 * no comment, so a comment the batch left beside one (a replaced expression's) prints as an
 * inline comment before or after it.
 */
export function printRows(module: WorkingModule, root: NormNode): SourceCommentTableV1 | undefined {
  if (module.comments.kind !== "table") return undefined;
  const rows = module.comments.rows.map(({ row, owner, anchor }): SourceCommentRowV1 => {
    const ownerPath = owner.path;
    const node =
      ownerPath === null ? undefined : (nodeAtPath(root, ownerPath) as NormNode | undefined);
    if (
      node === undefined ||
      (anchor !== undefined &&
        (anchor.path === null || nodeAtPath(root, anchor.path) === undefined))
    ) {
      return refuseNf(
        "comment-placement",
        module.path,
        `the owner of the comment ${JSON.stringify(row.text)} did not survive the batch`,
      );
    }
    const side =
      row.association === "direct" && row.jsxAttribute === undefined
        ? row.placement === "leading" ||
          (row.placement === "directive" && row.directiveSide === "before")
          ? "before"
          : row.placement === "trailing" ||
              (row.placement === "directive" && row.directiveSide === "after")
            ? "after"
            : undefined
        : undefined;
    if (side !== undefined && LITERAL_KINDS.has(node.kind) && ownerPath!.length > 0) {
      const { directiveSide: _side, ...rest } = row;
      const parent = nodeAtPath(root, ownerPath!.slice(0, -1)) as NormNode;
      return sourceCommentRowV1({
        ...rest,
        placement: "inline",
        ownerOccurrencePath: formatPath(ownerPath!.slice(0, -1)),
        ownerKind: parent.kind,
        ownerContentId: parent.id,
        printAnchorOccurrencePath: formatPath(ownerPath!),
        printInlineAnchor: side,
      });
    }
    return sourceCommentRowV1({
      ...row,
      ownerOccurrencePath: formatPath(ownerPath!),
      ownerKind: node.kind,
      ownerContentId: node.id,
      ...(anchor === undefined ? {} : { printAnchorOccurrencePath: formatPath(anchor.path!) }),
    });
  });
  return Object.freeze({ ...module.comments.table, rows: Object.freeze(rows) });
}
