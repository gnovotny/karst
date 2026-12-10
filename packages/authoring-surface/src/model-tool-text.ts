/**
 * The text a model reads of one tool result. `structuredContent` keeps the whole result; the
 * `content` blocks hold, first, the result as JSON without its envelope, then one plain-text block
 * per source row a `source_read` returned and per module a host write reported:
 *
 * - The JSON drops `basis`, `savedBasis`, `draftBasis` and `draft`, and the rows and modules the
 *   blocks show. It keeps the outcome, diagnostics with their repairs, `nextCursor` and the tool's
 *   own facts. A recovery's `result` and a `bash` run's `edit` are reduced the same way.
 * - A read row: `<path>  <n> lines, showing <a>-<b>[, continues]`, then each line as its
 *   number, a tab and the line. The numbers are not source.
 * - A module: `<path>  <n> lines, changed <lines>` above `*** Update File: <path>` and its hunks, or
 *   `*** Add File: <path>` and its text as `+` lines, either cut where its size is stated, each
 *   catalog record replaced by a line naming its range. The line above the patch is not part of it;
 *   the hunks carry no line numbers.
 * - A module the batch removed and created again at its path: `, replaced` after its line count.
 * - A removed module: `<path>  removed` above `*** Delete File: <path>`.
 * - A previewed module: only that line. The save that follows shows the rest.
 * - A module an `application_write` created or replaced (a result with `entries`): only
 *   `<path>  <n> lines[, replaced], <bytes> bytes, generated`. Karst wrote it from the call's values.
 *   So did a write whose every entry carries `places` (a `collection.field.add`): each module it
 *   changed is its head and `, generated`, since `places` names every list it wrote, unless a
 *   place is `merged` with hand edits.
 * - A header names at most 10 changed ranges, then `and <n> more`; a change no line shows reads
 *   `changed line endings only`.
 * - A template slot in the JSON: `required` only when true, `dependsOn` only when not empty and not
 *   what `waitingFor` lists, `of` only when neither names it, `type` only when it is known and is
 *   neither a field path's listed candidates nor what `rowKeys` states, `literal` only for a date,
 *   whose `type` does not say so. It drops `from`, a candidate's `typeChecked` and a where slot's
 *   `whereFields`, which its `type` names. Candidates an earlier slot already lists are
 *   `candidatesOf: <that slot's id>`.
 * - A listing's library templates: one block, a heading naming the `template` form, then
 *   `<name>: <description>` per template, with any other field of its row as JSON. Other rows stay
 *   in the JSON.
 * - A node read's `elements`, `values` and `locals`, and an attachments read's anchors: one block
 *   per list and handle base (`splitAuthoredSiteHandle`), headed `<list> <base>`, then one row per
 *   site, led by its short handle and `@` its tag (`authoredSiteHandleTag`); a parent or host under
 *   the same base is short too, any other whole. An element row: `<short> <head>[ in <parent>][, not direct]`, the head its tag, `<>`, a
 *   control-flow name, or a component's declared name and members (`<F>` of `import { TaskFilters
 *   as F }` prints `TaskFilters`), `(lexical)` when it names no declaration, and
 *   ` from <path>[#<component>]` when its declaration is not a module-scope one of the block's module.
 *   A value: `<short> <form> <names> = <value as JSON>`; a local: `<short> <names>`; an anchor:
 *   `<short> <its other fields as JSON>`. A list with an address that has no handle stays JSON.
 */
import { authoredSiteHandleTag, splitAuthoredSiteHandle } from "@karst/atlas";
import { nfBoundedTextV1, nfPatchLinesV1, nfSourceLinesV1 } from "@karst/nf-transform/source-lines";

import { canonicalJson } from "./authoring-results-v2.js";

export interface ModelTextBlockV1 {
  readonly type: "text";
  readonly text: string;
}

const ENVELOPE = new Set(["basis", "savedBasis", "draftBasis", "draft"]);
const LIBRARY_TEMPLATES_HEADING = 'Library templates; pass one as template {"library":"<name>"}:';

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

const count = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

interface ReadRow {
  readonly path: string;
  readonly startLine: number;
  readonly lineCount: number;
  readonly totalLines: number;
  readonly continues: boolean;
  readonly text: string;
}

function isReadRow(value: unknown): value is ReadRow {
  return (
    isRecord(value) &&
    typeof value.path === "string" &&
    count(value.startLine) &&
    count(value.lineCount) &&
    count(value.totalLines) &&
    typeof value.continues === "boolean" &&
    typeof value.text === "string"
  );
}

type ModuleRow =
  | (Readonly<{
      path: string;
      change: "spliced" | "reprinted" | "created" | "replaced";
      reason?: string;
      lineCount: number;
    }> &
      (
        | Readonly<{ diff: string; changedLines: readonly (readonly [number, number])[] }>
        | Readonly<{ text: string; utf8Bytes: number; shownLines: number; continues: boolean }>
      ))
  | Readonly<{ path: string; change: "removed" }>;

function isModuleRow(value: unknown): value is ModuleRow {
  if (isRecord(value) && typeof value.path === "string" && value.change === "removed") return true;
  if (
    !isRecord(value) ||
    typeof value.path !== "string" ||
    !["spliced", "reprinted", "created", "replaced"].includes(value.change as string) ||
    !count(value.lineCount)
  )
    return false;
  return typeof value.diff === "string"
    ? Array.isArray(value.changedLines)
    : typeof value.text === "string" &&
        count(value.utf8Bytes) &&
        count(value.shownLines) &&
        typeof value.continues === "boolean";
}

/** One read line: its number, then a tab. */
export function numberedLineV1(line: number, text: string): string {
  return `${line}\t${text}`;
}

const lineTotal = (count: number): string => `${count} line${count === 1 ? "" : "s"}`;

function shown(first: number, count: number): string {
  return count === 0 ? "showing none" : `showing ${first}-${first + count - 1}`;
}

function readRowText(row: ReadRow): string {
  const rows = nfSourceLinesV1(row.text);
  return [
    `${row.path}  ${lineTotal(row.totalLines)}, ${shown(row.startLine, row.lineCount)}${row.continues ? ", continues" : ""}`,
    ...rows.map((line, index) => numberedLineV1(row.startLine + index, line)),
  ].join("\n");
}

/** How many changed ranges a module header names before it counts the rest. */
const HEADER_RANGES = 10;

/**
 * A header's changed lines: the first `HEADER_RANGES` ranges and how many more, or `line endings
 * only` for a change no line shows (a line ending or a final line break).
 */
function changedLinesText(
  ranges: readonly (readonly [number, number])[],
  lineCount: number,
): string {
  if (ranges.length === 0) return "line endings only";
  const more = ranges.length - HEADER_RANGES;
  const text = ranges
    .slice(0, HEADER_RANGES)
    .map(([first, last]) =>
      last >= first
        ? first === last
          ? `${first}`
          : `${first}-${last}`
        : first > lineCount
          ? "removed at end"
          : `removed before ${first}`,
    )
    .join(", ");
  return more > 0 ? `${text} and ${more} more` : text;
}

type WrittenRow = Exclude<ModuleRow, { readonly change: "removed" }>;

function moduleHead(row: WrittenRow): string {
  const change =
    row.change === "reprinted"
      ? `, reprinted (${row.reason})`
      : row.change === "replaced"
        ? ", replaced"
        : "";
  return `${row.path}  ${lineTotal(row.lineCount)}${change}`;
}

function changedHead(row: WrittenRow & { readonly changedLines: unknown }): string {
  const ranges = row.changedLines as readonly (readonly [number, number])[];
  return `${moduleHead(row)}, changed ${changedLinesText(ranges, row.lineCount)}`;
}

/** A dry run's module: what the save would touch, without the source it shows anyway. */
function previewedModuleText(row: ModuleRow): string {
  if (row.change === "removed") return `${row.path}  removed`;
  return "diff" in row ? changedHead(row) : `${moduleHead(row)}, ${row.utf8Bytes} bytes`;
}

function moduleText(row: ModuleRow): string {
  if (row.change === "removed") return `${previewedModuleText(row)}\n*** Delete File: ${row.path}`;
  if ("diff" in row) {
    const diff = nfBoundedTextV1(row.diff);
    return [
      diff.continues
        ? `${changedHead(row)}, diff shows ${diff.shownBytes} of ${diff.utf8Bytes} bytes, continues`
        : changedHead(row),
      `*** Update File: ${row.path}`,
      diff.text,
    ].join("\n");
  }
  return [
    row.continues
      ? `${moduleHead(row)}, ${row.utf8Bytes} bytes, ${shown(1, row.shownLines)}, continues`
      : moduleHead(row),
    `*** Add File: ${row.path}`,
    ...nfPatchLinesV1(row.text).map((line) => `+${line}`),
  ].join("\n");
}

function candidateText(candidate: unknown): unknown {
  if (!isRecord(candidate)) return candidate;
  const { typeChecked: _typeChecked, ...rest } = candidate;
  return rest;
}

function slotText(slot: unknown): unknown {
  if (!isRecord(slot) || typeof slot.required !== "boolean" || !Array.isArray(slot.dependsOn))
    return slot;
  const { required, dependsOn, of, from, type, literal, candidates, whereFields, ...rest } = slot;
  const waitingFor = slot.waitingFor;
  const repeated =
    Array.isArray(waitingFor) &&
    waitingFor.length === dependsOn.length &&
    waitingFor.every((id, index) => id === dependsOn[index]);
  const named = dependsOn.includes(of) || (Array.isArray(waitingFor) && waitingFor.includes(of));
  const listed = slot.kind === "field-path" && Array.isArray(candidates) && candidates.length > 0;
  return {
    ...rest,
    ...(required ? { required } : {}),
    ...(dependsOn.length === 0 || repeated ? {} : { dependsOn }),
    ...(of === undefined || named ? {} : { of }),
    ...(type === null || type === undefined || listed || rest.rowKeys !== undefined
      ? {}
      : { type }),
    ...(whereFields === undefined || (from === "where" && typeof type === "string")
      ? {}
      : { whereFields }),
    ...(isRecord(literal) && literal.kind === "date" ? { literal } : {}),
    ...(Array.isArray(candidates) ? { candidates: candidates.map(candidateText) } : {}),
  };
}

/** Replaces a slot's candidates with the id of the earlier slot that lists the same ones. */
function withSharedCandidates(slots: readonly unknown[]): readonly unknown[] {
  const lists = new Map<string, unknown>();
  return slots.map((slot) => {
    if (!isRecord(slot) || !Array.isArray(slot.candidates) || slot.candidates.length < 2)
      return slot;
    const key = slot.candidates
      .map((candidate) => canonicalJson(candidate))
      .sort()
      .join();
    const earlier = lists.get(key);
    if (earlier === undefined) {
      lists.set(key, slot.id);
      return slot;
    }
    const { candidates: _candidates, ...rest } = slot;
    return { ...rest, candidatesOf: earlier };
  });
}

function libraryTemplateLine(row: unknown): string | undefined {
  if (!isRecord(row) || row.kind !== "template" || !isRecord(row.template)) return undefined;
  const { kind: _kind, template, description, ...rest } = row;
  if (typeof template.library !== "string") return undefined;
  const head =
    typeof description === "string" ? `${template.library}: ${description}` : template.library;
  return Object.keys(rest).length === 0 ? head : `${head} ${canonicalJson(rest)}`;
}

/** A handle's tag (`authoredSiteHandleTag`), each handle hashed once per printed list. */
type Tags = (handle: string) => string;

/** A site's handle relative to `base`: its short handle and tag under it, else whole. */
function relative(handle: string, base: string, tags: Tags): string {
  const split = splitAuthoredSiteHandle(handle);
  return split?.base === base ? `${split.short}@${tags(handle)}` : handle;
}

const names = (value: unknown): string | undefined =>
  Array.isArray(value) && value.length > 0 && value.every((name) => typeof name === "string")
    ? value.join(", ")
    : undefined;

/** An element head as its row prints it, relative to the block's module `path`. */
function headText(head: unknown, path: string): string | undefined {
  if (!isRecord(head)) return undefined;
  const members = Array.isArray(head.members)
    ? head.members.map((name) => `.${name}`).join("")
    : "";
  if (head.kind === "intrinsic" && typeof head.tag === "string") return head.tag;
  if (head.kind === "fragment") return "<>";
  if (head.kind === "control-flow" && typeof head.binding === "string") return head.binding;
  if (head.kind === "lexical" && typeof head.name === "string")
    return `${head.name}${members} (lexical)`;
  const binding = head.binding;
  if (head.kind !== "component" || !isRecord(binding) || typeof binding.localName !== "string")
    return undefined;
  const from =
    binding.scope === "component"
      ? ` from ${String(binding.modulePath)}#${String(binding.componentName)}`
      : binding.modulePath === path
        ? ""
        : ` from ${String(binding.modulePath)}`;
  return `${binding.localName}${members}${from}`;
}

/** One list row after its short handle, relative to `base`; undefined when it cannot print. */
type RowText = (row: Record<string, unknown>, base: string, tags: Tags) => string | undefined;

const SITE_ROWS: Readonly<Record<string, RowText>> = {
  elements: (row, base, tags) => {
    const head = headText(row.head, base.slice(base.indexOf(":", 3) + 1));
    if (head === undefined) return undefined;
    if (row.parent === undefined) return head;
    if (typeof row.parent !== "string") return undefined;
    return `${head} in ${relative(row.parent, base, tags)}${row.direct === true ? "" : ", not direct"}`;
  },
  values: (row) => {
    const declared = names(row.names);
    return declared === undefined || typeof row.form !== "string"
      ? undefined
      : `${row.form} ${declared} = ${JSON.stringify(row.value)}`;
  },
  locals: (row) => names(row.names),
  anchors: (row, base, tags) => {
    const { address: _address, host, ...rest } = row;
    if (host !== null && typeof host !== "string") return undefined;
    return canonicalJson({ ...rest, host: host === null ? null : relative(host, base, tags) });
  },
};

/**
 * `rows` as one block per handle base (`<list> <base>`, then `<short> <row>` per site), or
 * undefined when a row's address has no handle or a row cannot print.
 */
function siteBlocks(list: string, rows: readonly unknown[]): string[] | undefined {
  const byBase = new Map<string, string[]>();
  const known = new Map<string, string>();
  const tags: Tags = (handle) => {
    let tag = known.get(handle);
    if (tag === undefined) known.set(handle, (tag = authoredSiteHandleTag(handle)));
    return tag;
  };
  for (const row of rows) {
    if (!isRecord(row) || typeof row.address !== "string") return undefined;
    const split = splitAuthoredSiteHandle(row.address);
    const text = split === undefined ? undefined : SITE_ROWS[list]!(row, split.base, tags);
    if (split === undefined || text === undefined) return undefined;
    const lines = byBase.get(split.base) ?? [`${list} ${split.base}`];
    lines.push(`${split.short}@${tags(row.address)} ${text}`);
    byBase.set(split.base, lines);
  }
  return [...byBase.values()].map((lines) => lines.join("\n"));
}

/** An attachments read's declarations without their anchors, which `blocks` receives. */
function attachmentDeclarations(declarations: readonly unknown[], blocks: string[]): unknown {
  const anchors = declarations.flatMap((declaration) =>
    isRecord(declaration) && Array.isArray(declaration.anchors) ? declaration.anchors : [undefined],
  );
  const printed = siteBlocks("anchors", anchors);
  if (printed === undefined) return declarations;
  blocks.push(...printed);
  return declarations.map((declaration) => {
    const { anchors: _anchors, ...rest } = declaration as Record<string, unknown>;
    return rest;
  });
}

function reduce(value: Record<string, unknown>, blocks: string[]): Record<string, unknown> {
  const json: Record<string, unknown> = {};
  const nodeRead = value.outcome === "read" && isRecord(value.node) && Array.isArray(value.edges);
  for (const [field, item] of Object.entries(value)) {
    if (ENVELOPE.has(field)) continue;
    if (
      nodeRead &&
      Object.hasOwn(SITE_ROWS, field) &&
      field !== "anchors" &&
      Array.isArray(item) &&
      item.length > 0
    ) {
      const printed = siteBlocks(field, item);
      if (printed !== undefined) {
        blocks.push(...printed);
        continue;
      }
    }
    if (field === "declarations" && value.outcome === "attachments" && Array.isArray(item)) {
      json.declarations = attachmentDeclarations(item, blocks);
      continue;
    }
    if (field === "templates" && value.outcome === "listed" && Array.isArray(item)) {
      const lines = item.flatMap((row: unknown) => libraryTemplateLine(row) ?? []);
      if (lines.length > 0) blocks.push([LIBRARY_TEMPLATES_HEADING, ...lines].join("\n"));
      const others = item.filter((row: unknown) => libraryTemplateLine(row) === undefined);
      if (others.length > 0 || lines.length === 0) json.templates = others;
      continue;
    }
    if (field === "slots" && value.outcome === "read" && Array.isArray(item)) {
      json.slots = withSharedCandidates(item.map(slotText));
      continue;
    }
    if (field === "modules" && Array.isArray(item) && item.every(isModuleRow)) {
      const entries = value.entries;
      const generated = Array.isArray(entries);
      // A batch of field adds only: each entry's `places` names every list it wrote. A place
      // merged with hand edits rewrote code the model wrote, so its hunks print; a place names no
      // module, so every module's do.
      const placed =
        generated &&
        entries.length > 0 &&
        entries.every(
          (entry) =>
            isRecord(entry) &&
            Array.isArray(entry.places) &&
            !entry.places.some((place) => isRecord(place) && place.merged === true),
        );
      blocks.push(
        ...item.map((row) =>
          value.outcome === "previewed"
            ? previewedModuleText(row)
            : generated &&
                (row.change === "created" ||
                  row.change === "replaced" ||
                  (placed && row.change !== "removed"))
              ? `${previewedModuleText(row)}, generated`
              : moduleText(row),
        ),
      );
      continue;
    }
    if (
      field === "rows" &&
      value.outcome === "read" &&
      Array.isArray(item) &&
      item.every(isReadRow)
    ) {
      blocks.push(...item.map(readRowText));
      continue;
    }
    if (field === "result" && isRecord(item)) {
      json.result = reduce(item, blocks);
      continue;
    }
    if (field === "rows" && value.outcome === "ran" && Array.isArray(item)) {
      json.rows = item.map((row: unknown) =>
        isRecord(row) && isRecord(row.edit) ? { ...row, edit: reduce(row.edit, blocks) } : row,
      );
      continue;
    }
    json[field] = item;
  }
  return json;
}

/** The `content` blocks of one tool result, derived from its structured value. */
export function modelToolContentV1(value: unknown): readonly ModelTextBlockV1[] {
  if (!isRecord(value))
    return Object.freeze([Object.freeze({ type: "text" as const, text: canonicalJson(value) })]);
  const blocks: string[] = [];
  const json = reduce(value, blocks);
  return Object.freeze(
    [canonicalJson(json), ...blocks].map((text) => Object.freeze({ type: "text" as const, text })),
  );
}
