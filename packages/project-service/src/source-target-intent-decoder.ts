/** Exact argument prefixes for the standard tools. This module never writes or qualifies source. */
import { shapeRenamesKey, type ShapeRename } from "@karst/app-host/shape-activation";
import {
  SOURCE_EDIT_LIMITS_V1,
  type SourceEditReplacementV1,
} from "@karst/authoring-surface/source-edit-v1";
import { declaredRenames } from "@karst/authoring-surface/source-target-tools";
import {
  PATCH_SOURCE_ADAPTER_V3,
  SOURCE_EDIT_ADAPTER_V2,
} from "@karst/authoring-surface/source-format-adapters";
import type { SourceMutationAdapterV1 } from "@karst/authoring-surface/source-authoring-contract";
import { PATCH_ENVELOPE_TOKENS_V1 as PATCH } from "@karst/authoring-surface/agent-protocol-patch";
import {
  isHunkHeader,
  isSectionHeader,
  PATCH_HEREDOC_OPENERS,
} from "@karst/authoring-surface/patch-envelope-v1";
import {
  ownApplicationWriteRequestV1,
  type ApplicationWriteRequestV1,
} from "@karst/authoring-surface/application-projection-contract";
import {
  ownSourceTargetV1,
  ownCallerSourceTargetBasisV1,
  type SourceTargetV1,
  type SourceTargetBasisV1,
} from "@karst/authoring-surface/source-target-contract";
import {
  applicationCallInputKeyV1,
  sameCallInputKeyV1,
  sourceCallInputKeyV1,
  type SourceTargetCallInputKeyV1,
} from "./source-target-call-session.js";

export interface SourceTargetIntentV1 {
  readonly target: SourceTargetV1;
  readonly basis?: SourceTargetBasisV1;
  readonly adapter: SourceMutationAdapterV1;
  readonly request: Readonly<Record<string, unknown>>;
  /**
   * `apply_patch`'s declared renames as one canonical list (`declaredRenames`), not owned: the save
   * refuses an invalid one. Absent when it declares none.
   */
  readonly renames?: readonly ShapeRename[];
  /** The candidate's preparation input (`sourceCallInputKeyV1`); a projection has none. */
  readonly key?: SourceTargetCallInputKeyV1;
}
type SourceTargetBindingV1 = Readonly<{ target: SourceTargetV1; basis?: SourceTargetBasisV1 }>;
export interface SourceTargetIntentDecoderV1 {
  push(delta: string): SourceTargetIntentV1 | null;
  finish(): SourceTargetIntentV1 | null;
  readonly error: string | null;
  readonly binding: SourceTargetBindingV1 | null;
  /** An open `apply_patch` call whose `fieldRenames` or `entityRenames` may still arrive. */
  readonly renamesOpen: boolean;
  /**
   * Exact decoded source in an open whole-file write, or the open `newText` of a replacement whose
   * `oldText` closed; for `apply_patch`, an open `Add File` body or an open hunk's first run of
   * `+` lines. Never a mutation request.
   */
  readonly partialWrite: SourceTargetPartialWriteV1 | SourceTargetPartialReplaceV1 | null;
}
/** `write:<file index>:<path>`, or an open `apply_patch` `Add File` body: `patch-add:<section index>:<path>`. */
export interface SourceTargetPartialWriteV1 {
  readonly kind: "write";
  readonly target: SourceTargetV1;
  readonly basis?: SourceTargetBasisV1;
  readonly path: string;
  readonly prefix: string;
  readonly destination: string;
  readonly request: Readonly<Record<string, unknown>>;
}
/**
 * The open `newText` of a `replace` entry's replacement, whose `oldText` closed and which received
 * no `replaceAll` or `expectedMatches`. `request` holds the call's fields, its closed entries and an
 * empty write of `path`, owned and checked once.
 *
 * For `apply_patch`, an open hunk's first run of `+` lines: `oldText` is its old side (context and
 * `-` lines) received before the run, `prefix` that old side and the run so far, `closed` the
 * section's closed hunks as old and new sides, and `request` the patch's closed sections as
 * `source_edit` entries. Every partial's request is a `source_edit` one.
 */
export interface SourceTargetPartialReplaceV1 {
  readonly kind: "replace";
  readonly target: SourceTargetV1;
  readonly basis?: SourceTargetBasisV1;
  readonly path: string;
  /** The request's, "ordered" until it arrives (assumed, as for a write). */
  readonly mode: "ordered" | "original";
  /** This file entry's closed replacements, in order. */
  readonly closed: readonly SourceEditReplacementV1[];
  readonly oldText: string;
  /** Its `newText` so far, decoded exactly as a write's source is. */
  readonly prefix: string;
  /** `replace:<file index>:<path>:<replacement index>`, or `patch:<hunk index>:<path>:0`. */
  readonly destination: string;
  readonly request: Readonly<Record<string, unknown>>;
}
/** A prefix of an `application_write` call: its closed `operations[]` entries, owned as the tool owns them. */
export interface ApplicationWriteIntentV1 {
  readonly target: SourceTargetV1;
  readonly basis?: SourceTargetBasisV1;
  readonly applicationWrite: ApplicationWriteRequestV1;
  /** The prefix's preparation input (`applicationCallInputKeyV1`). */
  readonly key: SourceTargetCallInputKeyV1;
}
export interface ApplicationWriteIntentDecoderV1 {
  push(delta: string): ApplicationWriteIntentV1 | null;
  /** Never a candidate: the call's save follows. Truncated arguments set `error`. */
  finish(): null;
  readonly error: string | null;
  readonly binding: SourceTargetBindingV1 | null;
}
type Frame = {
  readonly start: number;
  readonly kind: "object" | "array";
  state: "first" | "key" | "colon" | "value" | "next" | "comma";
  key?: string;
  readonly keys: Set<string>;
  readonly values: unknown[];
  readonly members: Record<string, unknown>;
};
type Token = {
  readonly start: number;
  readonly kind: "key" | "string" | "primitive";
  escaped: boolean;
};
interface ArgumentScanner {
  /** Scans `delta`; a definite JSON error, duplicate member or unsupported field throws. */
  push(delta: string): void;
  readonly text: string;
  readonly at: number;
  readonly token: Token | undefined;
  readonly stack: readonly Frame[];
  readonly complete: boolean;
}
const ADAPTERS = Object.freeze({
  apply_patch: PATCH_SOURCE_ADAPTER_V3,
  source_edit: SOURCE_EDIT_ADAPTER_V2,
});
const APPLICATION_WRITE_FIELDS: ReadonlySet<string> = new Set([
  "base",
  "operations",
  "metadata",
  "confirmation",
  "target",
  "basis",
  "dryRun",
]);
const WHITESPACE = /^[\t\n\r ]$/u;
const UTF8 = new TextEncoder();
/**
 * A closed replacement a splice applies as an exact single match: only a non-empty `oldText` and a
 * `newText`. Anything else the adapter may read otherwise, so its file streams no `newText`.
 */
const plainReplacement = (value: unknown): value is SourceEditReplacementV1 => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const { oldText, newText } = value as Record<string, unknown>;
  return (
    Object.keys(value).length === 2 &&
    typeof oldText === "string" &&
    oldText !== "" &&
    typeof newText === "string"
  );
};
const fail = (message: string): never => {
  throw new SyntaxError(message);
};

interface PatchHunk {
  readonly index: number;
  /** No `@@ <context>` line or `*** End of File`: its sides are one exact replacement. */
  plain: boolean;
  endOfFile: boolean;
  /** Its context and `-` lines, and its context and `+` lines, each ending "\n": both empty until a line. */
  old: string;
  new: string;
  /** Its first run of `+` lines: not begun, open, or ended; and that run's lines so far. */
  run: "before" | "open" | "after";
  added: string;
}
interface PatchSection {
  readonly kind: "add" | "update" | "delete";
  readonly path: string;
  readonly index: number;
  /** An Add File body so far. */
  source: string;
  moved: boolean;
  readonly hunks: PatchHunk[];
}
/** An open `patch` string, scanned a received line at a time as `parsePatchEnvelopeV1` reads it. */
interface PatchScan {
  /** The decoded patch's first unscanned line. */
  at: number;
  /** "done" after the end marker or a line the envelope refuses: nothing more streams. */
  state: "begin" | "mode" | "body" | "done";
  mode: "ordered" | "original";
  /** In a heredoc wrapper, which a closed prefix closes with its `EOF` line. */
  heredoc: boolean;
  sections: number;
  hunks: number;
  /** Closed hunks and Add/Delete sections, and where the last one ended (step 1). */
  closed: number;
  cut: number;
  /** The closed sections as exact `source_edit` entries; null once one has none. */
  entries: unknown[] | null;
  section?: PatchSection;
  /** The open section's checked write (null: refused). */
  write?: {
    readonly section: number;
    readonly value: Pick<SourceTargetPartialWriteV1, "target" | "basis" | "request"> | null;
  };
}
const PATCH_SECTIONS = [
  ["add", PATCH.addFile],
  ["update", PATCH.updateFile],
  ["delete", PATCH.deleteFile],
] as const;
const newHunk = (scan: PatchScan, plain: boolean): PatchHunk => {
  const hunk: PatchHunk = {
    index: scan.hunks++,
    plain,
    endOfFile: false,
    old: "",
    new: "",
    run: "before",
    added: "",
  };
  scan.section!.hunks.push(hunk);
  return hunk;
};
/** Closes the open section at `at`; false when the envelope would refuse it (a hunk without lines). */
function closePatchSection(scan: PatchScan, at: number): boolean {
  const { section } = scan;
  if (section === undefined || section.kind === "delete") return true;
  const last = section.hunks.at(-1);
  if (section.kind === "update" && (last === undefined || last.old + last.new === "")) return false;
  scan.closed += 1;
  scan.cut = at;
  const { kind, path, source, hunks } = section;
  if (kind === "add") scan.entries?.push({ kind: "write", path, source });
  else if (!section.moved && hunks.every((hunk) => hunk.plain))
    scan.entries?.push({
      kind: "replace",
      path,
      replacements: hunks.map((hunk) => ({ oldText: hunk.old, newText: hunk.new })),
    });
  else scan.entries = null;
  return true;
}
/** Scans one received line, `start` its offset and `next` the next line's. */
function scanPatchLine(scan: PatchScan, line: string, start: number, next: number): void {
  const trimmed = line.trim();
  const marker = line.trimEnd();
  const done = (): void => void (scan.state = "done");
  // The envelope is trimmed and may sit in a heredoc wrapper (`envelopeLines`).
  if (scan.state === "begin") {
    if (trimmed === "") return;
    if (!scan.heredoc && PATCH_HEREDOC_OPENERS.includes(line.trimStart()))
      return void (scan.heredoc = true);
    return void (scan.state = trimmed === PATCH.begin ? "mode" : "done");
  }
  if (scan.state === "mode") {
    scan.state = "body";
    if (line.startsWith(PATCH.mode)) {
      const mode = line.slice(PATCH.mode.length);
      if (mode === "ordered" || mode === "original") scan.mode = mode;
      else done();
      return;
    }
  }
  const { section } = scan;
  // An Update File's hunks trim a header's end only: ` *** End Patch` there is a context line.
  const head = section?.kind === "update" ? marker : trimmed;
  if (head === PATCH.end || isSectionHeader(head)) {
    if (!closePatchSection(scan, start) || head === PATCH.end) return done();
    const [kind, prefix] = PATCH_SECTIONS.find(([, prefix]) => trimmed.startsWith(prefix))!;
    const path = trimmed.slice(prefix.length);
    scan.section = { kind, path, index: scan.sections++, source: "", moved: false, hunks: [] };
    if (kind === "delete") {
      scan.entries?.push({ kind, path });
      scan.closed += 1;
      scan.cut = next;
    }
    return;
  }
  if (section === undefined || section.kind === "delete") return done();
  if (section.kind === "add") {
    if (!line.startsWith(PATCH.addPrefix)) return done();
    section.source += `${line.slice(1)}\n`;
    return;
  }
  let hunk = section.hunks.at(-1);
  if (hunk === undefined && !section.moved && line.startsWith(PATCH.moveTo)) {
    section.moved = true;
    return;
  }
  if (isHunkHeader(line)) {
    if (hunk !== undefined) {
      if (hunk.old + hunk.new === "") return done();
      scan.closed += 1;
      scan.cut = start;
    }
    newHunk(scan, marker === PATCH.hunk);
    return;
  }
  // After `*** End of File` only blank lines until the next hunk or section.
  if (hunk?.endOfFile === true) return trimmed === "" ? undefined : done();
  if (marker === PATCH.endOfFile) {
    if (hunk === undefined || hunk.old + hunk.new === "") return done();
    hunk.endOfFile = true;
    hunk.plain = false;
    return;
  }
  hunk ??= newHunk(scan, true);
  const kind = line === "" ? PATCH.contextPrefix : line[0];
  if (kind !== PATCH.contextPrefix && kind !== PATCH.deletePrefix && kind !== PATCH.addPrefix)
    return done();
  const text = `${line.slice(1)}\n`;
  if (kind !== PATCH.addPrefix) hunk.old += text;
  if (kind !== PATCH.deletePrefix) hunk.new += text;
  if (kind !== PATCH.addPrefix) {
    if (hunk.run === "open") hunk.run = "after";
  } else if (hunk.run !== "after") {
    hunk.run = "open";
    hunk.added += text;
  }
}

/**
 * Scans a call's streamed JSON arguments, each received character once. A value closes at its
 * actual closing token and is parsed from its exact text; a closed top-level member reaches
 * `member`, and a top-level name reaches `key` before its value.
 */
function createArgumentScanner(hooks: {
  readonly allowed: ReadonlySet<string>;
  readonly key: (name: string) => void;
  readonly member: (name: string, value: unknown) => void;
}): ArgumentScanner {
  let text = "";
  let bytes = 0;
  let at = 0;
  let started = false;
  let complete = false;
  let token: Token | undefined;
  const stack: Frame[] = [];
  const finishValue = (value: unknown): void => {
    const parent = stack.at(-1);
    if (parent === undefined) {
      complete = true;
      return;
    }
    if (parent.kind === "array") parent.values.push(value);
    else {
      parent.members[parent.key!] = value;
      if (stack.length === 1) hooks.member(parent.key!, value);
    }
    parent.state = "comma";
  };
  const closeToken = (end: number): void => {
    const current = token!;
    const value: unknown = JSON.parse(text.slice(current.start, end));
    token = undefined;
    if (current.kind === "key") {
      const frame = stack.at(-1)!;
      if (typeof value !== "string") throw new SyntaxError("invalid JSON member");
      if (frame.keys.has(value)) fail("duplicate JSON member");
      if (stack.length === 1) {
        if (!hooks.allowed.has(value)) fail("source argument has an unsupported field");
        hooks.key(value);
      }
      frame.keys.add(value);
      frame.key = value;
      frame.state = "colon";
    } else finishValue(value);
  };
  const scan = (): void => {
    while (at < text.length) {
      const char = text[at]!;
      if (token !== undefined) {
        if (token.kind === "primitive") {
          if (WHITESPACE.test(char) || char === "," || char === "]" || char === "}") {
            closeToken(at);
            continue;
          }
        } else if (token.escaped) token.escaped = false;
        else if (char === "\\") token.escaped = true;
        else if (char === '"') closeToken(at + 1);
        else if (char.charCodeAt(0) < 32) fail("unescaped control character in JSON string");
        at += 1;
        continue;
      }
      if (WHITESPACE.test(char)) {
        at += 1;
        continue;
      }
      if (complete) fail("text after complete source arguments");
      if (!started) {
        if (char !== "{") fail("source arguments require a JSON object");
        started = true;
        stack.push({
          start: at,
          kind: "object",
          state: "first",
          keys: new Set(),
          values: [],
          members: Object.create(null),
        });
        at += 1;
        continue;
      }
      const frame = stack.at(-1)!;
      const closing = frame.kind === "object" ? "}" : "]";
      if (char === closing && (frame.state === "first" || frame.state === "comma")) {
        const value: unknown = JSON.parse(text.slice(frame.start, at + 1));
        stack.pop();
        finishValue(value);
        at += 1;
        continue;
      }
      if (frame.state === "comma") {
        if (char !== ",") fail("JSON member delimiter is missing");
        frame.state = frame.kind === "object" ? "key" : "next";
        at += 1;
        continue;
      }
      if (frame.state === "colon") {
        if (char !== ":") fail("JSON member colon is missing");
        frame.state = "value";
        at += 1;
        continue;
      }
      if (frame.kind === "object" && (frame.state === "first" || frame.state === "key")) {
        if (char !== '"') fail("JSON member name is missing");
        token = { start: at, kind: "key", escaped: false };
        at += 1;
        continue;
      }
      if (char === "{" || char === "[") {
        stack.push({
          start: at,
          kind: char === "{" ? "object" : "array",
          state: "first",
          keys: new Set(),
          values: [],
          members: Object.create(null),
        });
      } else if (char === '"') token = { start: at, kind: "string", escaped: false };
      else if (/[-0-9tfn]/u.test(char)) token = { start: at, kind: "primitive", escaped: false };
      else fail("invalid JSON value");
      at += 1;
    }
  };
  return {
    push(delta) {
      bytes += UTF8.encode(delta).byteLength;
      if (bytes > SOURCE_EDIT_LIMITS_V1.encodedRequestUtf8Bytes)
        fail("source argument byte bound exceeded");
      text += delta;
      scan();
    },
    get text() {
      return text;
    },
    get at() {
      return at;
    },
    get token() {
      return token;
    },
    stack,
    get complete() {
      return complete;
    },
  };
}

/**
 * A selector a candidate already assumed absent ends the preview when it arrives: its name, or for
 * a target its value once closed, unless that value names the assumed default. A late basis cannot
 * be compared with the retained one, so it always ends the preview.
 */
function lateSelectorName(assumed: ReadonlySet<string>, name: string): void {
  if (assumed.has(name) && name !== "target")
    fail(`source ${name} arrived after its default was previewed`);
}
function lateSelectorValue(
  assumed: ReadonlySet<string>,
  omitted: SourceTargetV1,
  name: string,
  value: unknown,
): void {
  if (
    name === "target" &&
    assumed.has("target") &&
    JSON.stringify(ownSourceTargetV1(value)) !== JSON.stringify(ownSourceTargetV1(omitted))
  )
    fail("source target arrived after its default was previewed");
  if (name === "basis" && assumed.has("basis"))
    fail("source basis arrived after its default was previewed");
}
/** The call's target and basis once known: received, or assumed by a candidate (`ready`). */
function bindingOf(
  fields: Readonly<Record<string, unknown>>,
  omitted: SourceTargetV1,
  ready: boolean,
): SourceTargetBindingV1 | null {
  // A call binds its default target once a candidate assumed it; until then a header may name another.
  if (!ready && !Object.hasOwn(fields, "target")) return null;
  try {
    const target = ownSourceTargetV1(Object.hasOwn(fields, "target") ? fields.target : omitted);
    return Object.freeze({
      target,
      ...(Object.hasOwn(fields, "basis")
        ? { basis: ownCallerSourceTargetBasisV1(fields.basis, target) }
        : {}),
    });
  } catch {
    return null;
  }
}

/**
 * Array members become candidates only after their actual closing token. A source string must
 * close in the received bytes; the ordinary adapter and source preparer decide whether it parses.
 * A later reference can therefore make preparation wait without changing any received source.
 * Hosts must abandon an active preview when `error` becomes non-null or the call loses its basis.
 *
 * A call previews declaration by declaration before its selectors arrive: an absent `target` is
 * the conversation's default (`defaultTarget`, else the project) and an absent `basis` the
 * conversation's retained one. A selector that arrives after such a candidate ends the preview
 * (`error`), except a target equal to the assumed default; the call itself still runs with its
 * actual arguments. Assuming the project is safe
 * because project and program write membership are disjoint: a file that previewed on the project
 * is outside every program, so a late program target makes the call refuse.
 */
export function createSourceTargetIntentDecoderV1(input: {
  readonly toolName: keyof typeof ADAPTERS;
  /** The target an omitted `target` names (a program conversation's own program); default the project. */
  readonly defaultTarget?: SourceTargetV1;
  readonly partialComponentPreviews?: boolean;
}): SourceTargetIntentDecoderV1 {
  const omitted = input.defaultTarget ?? { kind: "project" as const };
  const adapter = ADAPTERS[input.toolName];
  if (adapter === undefined)
    throw new TypeError("source preview requires a standard mutation tool");
  /** Selectors a candidate already assumed absent; a later arrival ends the preview. */
  const assumed = new Set<string>();
  const arrayField = input.toolName === "source_edit" ? "files" : undefined;
  const grammarFields =
    input.toolName === "source_edit" ? ["files", "mode", "metadata"] : ["patch", "metadata"];
  // The save's declared renames, outside the grammar; a candidate before they close declares none.
  const renameFields = input.toolName === "apply_patch" ? ["fieldRenames", "entityRenames"] : [];
  let ended = false;
  let error: string | null = null;
  const fields: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  /** The last candidate's selectors, declared renames and preparation input. */
  let last:
    | {
        readonly selectors: string;
        readonly renames: string;
        readonly key: SourceTargetCallInputKeyV1;
      }
    | undefined;
  /** Received fields and closed entries at the last evaluation: none changes once closed. */
  let seen = "";
  /** The open string's decoded text so far. */
  let decoded: { readonly start: number; at: number; value: string } | undefined;
  /**
   * The open write source's or replacement `newText`'s selectors and request (null: refused), and
   * for a replacement its entry's closed replacements.
   */
  let opened:
    | {
        readonly start: number;
        readonly write: Pick<SourceTargetPartialWriteV1, "target" | "basis" | "request"> | null;
        /** A replacement's checked closed replacements. */
        readonly closed?: readonly SourceEditReplacementV1[];
      }
    | undefined;
  /** The open `patch` string's scan. */
  let scan: PatchScan | undefined;
  const scanner = createArgumentScanner({
    allowed: new Set([...grammarFields, ...renameFields, "target", "basis", "dryRun"]),
    // A late target is checked against the assumed default once its value closes.
    key: (name) => lateSelectorName(assumed, name),
    member(name, value) {
      lateSelectorValue(assumed, omitted, name, value);
      // Revision metadata is no preparation input (the save commits its own), so a candidate
      // leaves it out. `dryRun: false` is an ordinary write, so the field stays out of the grammar
      // and the preview goes on. Anything else writes nothing: a dry run, or a shape the tool
      // refuses.
      if (name === "metadata") return;
      if (name !== "dryRun") fields[name] = value;
      else if (value !== false) fail("a source call with dryRun writes nothing to preview");
    },
  });
  /**
   * The open `files[]` entry's path and closed replacements when it is a `replace` whose kind and
   * path precede its replacements (step 1): the ordinary adapter prepares them as the entry.
   */
  const openReplace = (): { readonly path: string; readonly closed: unknown[] } | undefined => {
    const { stack } = scanner;
    const entry = stack[2];
    if (input.partialComponentPreviews !== true || entry?.kind !== "object") return undefined;
    const { members } = entry;
    const [first, second, third] = entry.keys;
    if (
      members.kind !== "replace" ||
      typeof members.path !== "string" ||
      third !== "replacements" ||
      !((first === "kind" && second === "path") || (first === "path" && second === "kind"))
    )
      return undefined;
    const closed =
      entry.key === "replacements" && stack[3]?.kind === "array"
        ? stack[3].values
        : members.replacements;
    return Array.isArray(closed) && closed.length > 0 ? { path: members.path, closed } : undefined;
  };
  /**
   * The open string's text so far, decoded exactly: only an unfinished JSON escape waits. Escaped
   * quotes and chunk-split Unicode escapes decode as the closed string would; null and `error` on
   * an invalid escape.
   */
  const decode = (): string | null => {
    const { token, text, at } = scanner;
    if (decoded?.start !== token!.start)
      decoded = { start: token!.start, at: token!.start + 1, value: "" };
    let end = at;
    for (let index = decoded.at; index < at; index += 1) {
      if (text[index] !== "\\") continue;
      const width = text[index + 1] === "u" ? 6 : 2;
      if (index + width > at) {
        end = index;
        break;
      }
      index += width - 1;
    }
    try {
      decoded.value += JSON.parse('"' + text.slice(decoded.at, end) + '"') as string;
    } catch {
      error = "invalid JSON source escape";
      return null;
    }
    decoded.at = end;
    return decoded.value;
  };
  /**
   * The selectors and a request of `grammar` and `files` then an empty write of `path`, owned and
   * checked once by the `source_edit` adapter (null: refused). Path membership, duplicate operations
   * and resource limits remain the ordinary adapter's.
   */
  const checkedWrite = (
    grammar: Readonly<Record<string, unknown>>,
    files: readonly unknown[],
    path: string,
  ): Pick<SourceTargetPartialWriteV1, "target" | "basis" | "request"> | null => {
    try {
      const target = ownSourceTargetV1(Object.hasOwn(fields, "target") ? fields.target : omitted);
      const basis = Object.hasOwn(fields, "basis")
        ? ownCallerSourceTargetBasisV1(fields.basis, target)
        : undefined;
      const request = Object.freeze({
        ...grammar,
        files: Object.freeze([...files, Object.freeze({ kind: "write", path, source: "" })]),
      });
      if (!SOURCE_EDIT_ADAPTER_V2.parseRequest(SOURCE_EDIT_ADAPTER_V2.ownRequest(request)).ok)
        return null;
      return { target, ...(basis === undefined ? {} : { basis }), request };
    } catch {
      return null;
    }
  };
  /** The open `patch` string, scanned through its last received line break. */
  const patchScan = (): PatchScan | undefined => {
    const { stack, token } = scanner;
    if (
      input.partialComponentPreviews !== true ||
      token?.kind !== "string" ||
      stack.length !== 1 ||
      stack[0]!.key !== "patch"
    )
      return undefined;
    const value = decode();
    if (value === null) return undefined;
    // The call's one `patch` string (a second is a duplicate member).
    scan ??= {
      at: 0,
      state: "begin",
      mode: "ordered",
      heredoc: false,
      sections: 0,
      hunks: 0,
      closed: 0,
      cut: 0,
      entries: [],
    };
    for (let end = value.indexOf("\n", scan.at); end !== -1 && scan.state !== "done";) {
      const start = scan.at;
      scan.at = end + 1;
      scanPatchLine(scan, value.slice(start, end).replace(/\r$/u, ""), start, scan.at);
      end = value.indexOf("\n", scan.at);
    }
    return scan;
  };
  const candidate = (): SourceTargetIntentV1 | null => {
    const { stack, complete } = scanner;
    const partial =
      stack.length >= 2 && stack[1]!.kind === "array" && stack[0]!.key === arrayField
        ? stack[1]!.values
        : undefined;
    const open = partial === undefined ? undefined : openReplace();
    const patch = arrayField === undefined ? patchScan() : undefined;
    const state = `${Object.keys(fields).length}\0${partial?.length ?? 0}\0${open?.closed.length ?? patch?.closed ?? 0}`;
    if (state === seen) return null;
    seen = state;
    const entries =
      open === undefined
        ? partial
        : [
            ...partial!,
            {
              kind: "replace",
              path: open.path,
              replacements: [...open.closed],
            },
          ];
    const raw: Record<string, unknown> = {
      ...fields,
      ...(entries === undefined || entries.length === 0 ? {} : { [arrayField!]: entries }),
      // Step 1: the patch received through its last closed hunk or section, then its end marker.
      ...(patch === undefined || patch.closed === 0
        ? {}
        : {
            patch: `${decoded!.value.slice(0, patch.cut)}${PATCH.end}\n${patch.heredoc ? "EOF\n" : ""}`,
          }),
    };
    try {
      const target = ownSourceTargetV1(Object.hasOwn(raw, "target") ? raw.target : omitted);
      const basis = Object.hasOwn(raw, "basis")
        ? ownCallerSourceTargetBasisV1(raw.basis, target)
        : undefined;
      const { target: _target, basis: _basis, fieldRenames, entityRenames, ...grammar } = raw;
      const request = adapter.ownRequest(grammar);
      if (!adapter.parseRequest(request).ok) return null;
      const renames = declaredRenames(fieldRenames, entityRenames);
      // One candidate per preparation input and renames: the arguments closing yield none of
      // their own; renames that close yield one of an equal key.
      const selectors = JSON.stringify([target, basis ?? null]);
      const renamesKey = shapeRenamesKey(renames);
      const key = sourceCallInputKeyV1({ adapter, request });
      if (
        last?.selectors === selectors &&
        last.renames === renamesKey &&
        sameCallInputKeyV1(last.key, key)
      )
        return null;
      last = { selectors, renames: renamesKey, key };
      if (!complete)
        for (const selector of ["target", "basis"])
          if (!Object.hasOwn(raw, selector)) assumed.add(selector);
      return Object.freeze({
        target,
        ...(basis === undefined ? {} : { basis }),
        adapter,
        request,
        ...(renames === undefined ? {} : { renames }),
        key,
      });
    } catch {
      return null;
    }
  };
  /**
   * An open `Add File` body, or an open `Update File` hunk's first run of `+` lines after a
   * non-empty old side, when every earlier hunk of the section is plain and every closed section
   * has an exact `source_edit` entry. The received part of the next line adds to it only as a `+`
   * line; a context or `-` line ends the run.
   */
  const patchPartial = (
    patch: PatchScan,
  ): SourceTargetPartialWriteV1 | SourceTargetPartialReplaceV1 | null => {
    const { section, entries } = patch;
    if (
      patch.state !== "body" ||
      entries === null ||
      section === undefined ||
      section.kind === "delete" ||
      section.moved
    )
      return null;
    const tail = decoded!.value.slice(patch.at).replace(/\r$|[\uD800-\uDBFF]$/u, "");
    const added = tail.startsWith(PATCH.addPrefix) ? tail.slice(1) : "";
    const hunk = section.hunks.at(-1);
    const closed = section.hunks.slice(0, -1);
    if (
      section.kind === "update" &&
      (hunk === undefined ||
        hunk.old === "" ||
        !(hunk.run === "open" || (hunk.run === "before" && tail.startsWith(PATCH.addPrefix))) ||
        tail.startsWith(PATCH.contextPrefix) ||
        tail.startsWith(PATCH.deletePrefix) ||
        // A splice applies the closed hunks as exact single matches (`plainReplacement`).
        !closed.every((earlier) => earlier.plain && earlier.old !== ""))
    )
      return null;
    if (patch.write?.section !== section.index)
      patch.write = {
        section: section.index,
        value: checkedWrite(
          patch.mode === "original" ? { mode: "original" } : {},
          entries,
          section.path,
        ),
      };
    const write = patch.write.value;
    if (write === null) return null;
    for (const selector of ["target", "basis"])
      if (!Object.hasOwn(fields, selector)) assumed.add(selector);
    const shared = { ...write, path: section.path };
    if (section.kind === "add")
      return Object.freeze({
        kind: "write",
        ...shared,
        prefix: section.source + added,
        destination: `patch-add:${section.index}:${section.path}`,
      });
    return Object.freeze({
      kind: "replace",
      ...shared,
      mode: patch.mode,
      closed: Object.freeze(
        closed.map((earlier) => ({ oldText: earlier.old, newText: earlier.new })),
      ),
      oldText: hunk!.old,
      prefix: hunk!.old + hunk!.added + added,
      destination: `patch:${hunk!.index}:${section.path}:0`,
    });
  };
  const partialWrite = (): SourceTargetPartialWriteV1 | SourceTargetPartialReplaceV1 | null => {
    const { stack, token } = scanner;
    if (input.partialComponentPreviews !== true || error !== null || token?.kind !== "string")
      return null;
    if (input.toolName === "apply_patch") {
      const patch = patchScan();
      return patch === undefined || error !== null ? null : patchPartial(patch);
    }
    if (
      (stack.length !== 3 && stack.length !== 5) ||
      stack[0]!.key !== "files" ||
      stack[1]!.kind !== "array" ||
      stack[2]!.kind !== "object"
    )
      return null;
    const member = stack[2]!.members;
    const replacement = stack[4];
    // The exact file destination and operation must precede its source or replacements. A
    // replacement streams only after its closed oldText and with nothing that makes the adapter
    // read it otherwise (`replaceAll`, `expectedMatches`).
    if (
      member.kind !== (replacement === undefined ? "write" : "replace") ||
      typeof member.path !== "string" ||
      stack[2]!.keys.size !== 3 ||
      stack[2]!.key !== (replacement === undefined ? "source" : "replacements") ||
      (replacement !== undefined &&
        (stack[3]!.kind !== "array" ||
          replacement.kind !== "object" ||
          replacement.key !== "newText" ||
          replacement.keys.size !== 2 ||
          typeof replacement.members.oldText !== "string"))
    )
      return null;
    // Fields, closed entries and this entry's path are fixed while its text is open, so its
    // request is owned and checked once.
    if (opened?.start !== token.start) {
      const { target: _target, basis: _basis, files: _files, ...grammar } = fields;
      const closed: unknown[] = replacement === undefined ? [] : stack[3]!.values;
      const plain = closed.every(plainReplacement);
      opened = {
        start: token.start,
        write: plain ? checkedWrite(grammar, stack[1]!.values, member.path) : null,
        ...(replacement === undefined || !plain ? {} : { closed: Object.freeze([...closed]) }),
      };
    }
    const value = decode();
    if (value === null || opened.write === null) return null;
    const prefix = value.replace(/[\uD800-\uDBFF]$/u, "");
    for (const selector of ["target", "basis"])
      if (!Object.hasOwn(fields, selector)) assumed.add(selector);
    if (!Object.hasOwn(fields, "mode")) assumed.add("mode");
    const destination = `${stack[1]!.values.length}:${member.path}`;
    if (replacement === undefined)
      return Object.freeze({
        kind: "write",
        ...opened.write,
        path: member.path,
        prefix,
        destination: `write:${destination}`,
      });
    return Object.freeze({
      kind: "replace",
      ...opened.write,
      path: member.path,
      mode: fields.mode === "original" ? "original" : "ordered",
      closed: opened.closed!,
      oldText: replacement.members.oldText as string,
      prefix,
      destination: `replace:${destination}:${stack[3]!.values.length}`,
    });
  };
  return Object.freeze({
    get error() {
      return error;
    },
    get partialWrite() {
      return partialWrite();
    },
    get renamesOpen() {
      return !scanner.complete && renameFields.some((name) => !Object.hasOwn(fields, name));
    },
    get binding() {
      if (error !== null) return null;
      return bindingOf(fields, omitted, scanner.complete || assumed.has("target"));
    },
    push(delta: string): SourceTargetIntentV1 | null {
      if (error !== null || ended) return null;
      try {
        scanner.push(delta);
        return candidate();
      } catch (cause) {
        error = cause instanceof Error ? cause.message : "invalid source argument JSON";
        return null;
      }
    },
    finish(): SourceTargetIntentV1 | null {
      if (error !== null || ended) return null;
      ended = true;
      if (!scanner.complete) {
        error = "truncated source arguments";
        return null;
      }
      return candidate();
    },
  });
}

/**
 * An `application_write` call's prefixes: a candidate each time another `operations[]` entry
 * closes (its actual closing token), holding every closed entry; an open entry is not part of it.
 * The entries are owned as the tool owns a request (`ownApplicationWriteRequestV1`, routable); a
 * prefix it refuses yields nothing, and the previous candidate stands.
 *
 * Selectors as for the source tools: an absent `target` or `basis` is assumed to be the default
 * once a candidate is yielded, and its later arrival ends the preview (`error`), except a target
 * naming the assumed default. A selector whose name has arrived is waited for, not assumed; one
 * arriving before any candidate assumed it is used, and may make a refused prefix a candidate.
 *
 * `dryRun: true`, wherever it arrives, writes nothing to preview: it ends the preview (`error`) and
 * nothing more is yielded. `dryRun: false` is an ordinary write. A `dryRun` whose value is still
 * arriving is waited for before a first candidate; candidates already yielded stand until it closes.
 *
 * A candidate's identity is its target, basis and entry count, since a closed entry never changes.
 * The owner joins short handles under `base`: an entry holding one is refused until `base` arrives,
 * and a `base` whose value is still arriving is waited for. A whole handle ignores `base`, so its
 * arrival changes no candidate already yielded.
 * `metadata` and `confirmation` (no preparation input: the save commits its own), whitespace, and
 * the call's own completion yield no new candidate.
 */
export function createApplicationWriteIntentDecoderV1(input: {
  /** The target an omitted `target` names (a program conversation's own program); default the project. */
  readonly defaultTarget?: SourceTargetV1;
}): ApplicationWriteIntentDecoderV1 {
  const omitted = input.defaultTarget ?? { kind: "project" as const };
  const assumed = new Set<string>();
  const fields: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  let ended = false;
  let error: string | null = null;
  /** What the last evaluation saw (entry count and received selectors); unchanged means nothing to do. */
  let seen = "";
  let last = "";
  const scanner = createArgumentScanner({
    allowed: APPLICATION_WRITE_FIELDS,
    key: (name) => lateSelectorName(assumed, name),
    member(name, value) {
      lateSelectorValue(assumed, omitted, name, value);
      // `dryRun: false` is an ordinary write. Anything else writes nothing: a dry run, or a shape the
      // tool refuses.
      if (name !== "dryRun") fields[name] = value;
      else if (value !== false) fail("an application_write with dryRun writes nothing to preview");
    },
  });
  const entries = (): readonly unknown[] => {
    const { stack } = scanner;
    if (stack.length >= 2 && stack[0]!.key === "operations" && stack[1]!.kind === "array")
      return stack[1]!.values;
    return Array.isArray(fields.operations) ? fields.operations : [];
  };
  const candidate = (): ApplicationWriteIntentV1 | null => {
    const operations = entries();
    if (operations.length === 0) return null;
    const root = scanner.stack[0];
    // A selector or dryRun whose value is still arriving is waited for, not assumed absent.
    if (
      root !== undefined &&
      ["target", "basis", "base", "dryRun"].some(
        (name) => root.keys.has(name) && !Object.hasOwn(root.members, name),
      )
    )
      return null;
    const state = ["target", "basis", "base"]
      .map((name) => Object.hasOwn(fields, name))
      .join("\0")
      .concat(`\0${operations.length}`);
    if (state === seen) return null;
    seen = state;
    try {
      const target = ownSourceTargetV1(Object.hasOwn(fields, "target") ? fields.target : omitted);
      const basis = Object.hasOwn(fields, "basis")
        ? ownCallerSourceTargetBasisV1(fields.basis, target)
        : undefined;
      const identity = JSON.stringify([target, basis ?? null, operations.length]);
      if (identity === last) return null;
      const base = Object.hasOwn(fields, "base") ? { base: fields.base } : {};
      const applicationWrite = ownApplicationWriteRequestV1(
        { ...base, operations },
        { routable: true },
      );
      last = identity;
      for (const selector of ["target", "basis"])
        if (!Object.hasOwn(fields, selector)) assumed.add(selector);
      return Object.freeze({
        target,
        ...(basis === undefined ? {} : { basis }),
        applicationWrite,
        key: applicationCallInputKeyV1(applicationWrite.operations),
      });
    } catch {
      return null;
    }
  };
  return Object.freeze({
    get error() {
      return error;
    },
    get binding() {
      if (error !== null) return null;
      return bindingOf(fields, omitted, scanner.complete || assumed.has("target"));
    },
    push(delta: string): ApplicationWriteIntentV1 | null {
      if (error !== null || ended) return null;
      try {
        scanner.push(delta);
        return candidate();
      } catch (cause) {
        error = cause instanceof Error ? cause.message : "invalid application_write argument JSON";
        return null;
      }
    },
    finish(): null {
      if (error !== null || ended) return null;
      ended = true;
      if (!scanner.complete) error = "truncated application_write arguments";
      return null;
    },
  });
}
