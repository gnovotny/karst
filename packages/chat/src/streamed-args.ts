// What a writer's call names while its arguments still stream (`HelmToolCall.argsText`): its
// revision title and description (`metadata.title`, `metadata.description`), the paths of its
// files (`files[].path`, and an `apply_patch`'s file lines), each once its string has closed, and
// the bodies its opened row shows as they arrive: a `source_edit` file's source or replacement
// texts and an `apply_patch`'s patch, line by line, and each `application_write` operation once it
// closes. A `source_edit` sends the title within its first 50 characters and a file's path before
// that file's source, so the row can name the change long before its 12 KB arrive whole.
//
// Example: `{"metadata": {"title": "Build the board"}, "files": [{"kind": "write", "path":
// "src/routes/index.tsx", "source": "import x\nexport` reads as the title "Build the board", the
// path `src/routes/index.tsx` and an open write section whose lines are `import x`, with `export`
// typed so far.
//
// The scan reads each character once: once a part has been read, the state after each delta
// continues from the state before it (`carryStreamedArgs`, called where a delta extends a part),
// and a part without one is scanned from its whole text. A part nothing reads (any part in the
// service, which folds the same events) is never scanned. Both give the same facts (warm = cold).
// Inside a string the run up to the next `"` or `\` is taken in one step, so a long source costs
// one append per run and one push per line.

/**
 * The lines of a streaming text. `lines` is append-only and shared by successive states, each of
 * which reads only its first `count`: a carry from a state that is not the newest copies it first,
 * so an earlier state's lines never change.
 */
export interface LineLog {
  readonly lines: readonly string[];
  readonly count: number;
  /** The line being typed; "" when none. A diff line starts with its mark, as a completed one. */
  readonly open: string;
}

/**
 * `write`, `replace`, `delete`: a `source_edit` file. `add`, `update`, `delete`: an `apply_patch`
 * file line (`*** Add File:` and so on).
 */
export type StreamedSectionKind = "write" | "replace" | "delete" | "add" | "update";

/** One file of a streaming writer: a `source_edit` file or an `apply_patch` file section. */
export interface StreamedSection {
  /** Null until the file's kind is known. */
  readonly kind: StreamedSectionKind | null;
  /** Null until its path string has closed. */
  readonly path: string | null;
  /** An `apply_patch` update's `*** Move to:` path. */
  readonly moveTo: string | null;
  /**
   * While open: a write's or an Add File's code lines, or a replace's or patch update's lines, each
   * led by its mark (`-`, `+`, a space for context, `@` for a hunk line). Null once closed.
   */
  readonly log: LineLog | null;
  /** Code lines so far (write, Add File), counting the open one. */
  readonly lines: number;
  /** Completed `-` and `+` lines (replace, patch update). */
  readonly removed: number;
  readonly added: number;
}

/** The facts a streaming call's arguments gave so far. */
export interface StreamedArgs {
  readonly title: string | null;
  readonly description: string | null;
  readonly paths: readonly string[];
  /** Closed files, in order. */
  readonly sections: readonly StreamedSection[];
  /** The file streaming now. */
  readonly open: StreamedSection | null;
  /** An `application_write`'s closed operations, each parsed once its `}` arrived. */
  readonly operations: readonly unknown[];
}

/**
 * A string longer than this is no key, title, description or path the scan keeps: its characters
 * are dropped. The revision metadata schema's longest field, a description, is 4,096 characters.
 */
const KEPT_CHARS = 4096;

/** The fields whose string values the scan keeps (where they stand is checked as they close). */
const KEPT_FIELDS: ReadonlySet<string> = new Set(["title", "description", "path", "kind"]);

const ESCAPES: Readonly<Record<string, string>> = {
  '"': '"',
  "\\": "\\",
  "/": "/",
  b: "\b",
  f: "\f",
  n: "\n",
  r: "\r",
  t: "\t",
};

/** Where an open long string's characters go: a write's source, a replacement's texts, the patch. */
type Body = "source" | "old" | "new" | "patch";

/**
 * The open section as the scan carries it: its log's array may be shared with older states. A
 * patch's open line is the scan's `patchLine`, not `open`.
 */
interface OpenSection {
  readonly kind: StreamedSectionKind | null;
  readonly path: string | null;
  readonly moveTo: string | null;
  readonly lines: readonly string[];
  readonly count: number;
  readonly open: string;
  readonly removed: number;
  readonly added: number;
}

/** The scanner between two characters. */
interface Scan {
  readonly inString: boolean;
  /** After a backslash in a string. */
  readonly escape: boolean;
  /** The hex digits of a `\u` escape read so far; null outside one. */
  readonly hex: string | null;
  /** The open string's characters while short enough to keep; null past `KEPT_CHARS`. */
  readonly text: string | null;
  /** The open string is a body: its characters go there. */
  readonly body: Body | null;
  /** The last string closed where a key may stand; null after anything else. */
  readonly key: string | null;
  /** The key whose value comes next (after its colon); null when none does. */
  readonly value: string | null;
  /** The open containers, each by the key it is the value of (null: the root or an array item). */
  readonly stack: readonly (string | null)[];
  readonly title: string | null;
  readonly description: string | null;
  readonly paths: readonly string[];
  readonly sections: readonly StreamedSection[];
  readonly section: OpenSection | null;
  /** The patch line being typed, as written. */
  readonly patchLine: string;
  readonly operations: readonly unknown[];
  /** The offset of the open operation's `{`; -1 outside one. */
  readonly operationStart: number;
}

const START: Scan = {
  inString: false,
  escape: false,
  hex: null,
  text: null,
  body: null,
  key: null,
  value: null,
  stack: [],
  title: null,
  description: null,
  paths: [],
  sections: [],
  section: null,
  patchLine: "",
  operations: [],
  operationStart: -1,
};

const NEW_SECTION: OpenSection = {
  kind: null,
  path: null,
  moveTo: null,
  lines: [],
  count: 0,
  open: "",
  removed: 0,
  added: 0,
};

const SECTION_KINDS: ReadonlySet<string> = new Set(["write", "replace", "delete"]);

const PATCH_FILE = /^\*\*\* (Add|Update|Delete) File: (.+)$/u;
const PATCH_KINDS: Readonly<Record<string, StreamedSectionKind>> = {
  Add: "add",
  Update: "update",
  Delete: "delete",
};
const MOVE_TO = "*** Move to: ";

/** Where a string or a run of one stops: its closing quote or an escape. */
const STRING_STOP = /["\\]/gu;

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

const inFile = (stack: readonly (string | null)[]): boolean =>
  stack.length === 3 && stack[0] === null && stack[1] === "files" && stack[2] === null;

const inReplacement = (stack: readonly (string | null)[]): boolean =>
  stack.length === 5 &&
  stack[0] === null &&
  stack[1] === "files" &&
  stack[2] === null &&
  stack[3] === "replacements" &&
  stack[4] === null;

/** A text's mark in a section's lines: `-` for an old text, `+` for a new one, none for a source. */
const markOf = (body: Body): string => (body === "old" ? "-" : body === "new" ? "+" : "");

/**
 * Reads characters on from a state. It copies the state once, changes the copy as it reads and
 * hands it out as the next state; the state it started from is never changed.
 */
class Scanner {
  readonly s: Mutable<Scan>;
  section: Mutable<OpenSection> | null;

  constructor(scan: Scan) {
    this.s = { ...scan };
    this.section = scan.section === null ? null : { ...scan.section };
  }

  /** Reads `text` from `from` on: the characters after the state's own. */
  read(text: string, from: number): Scan {
    const s = this.s;
    let i = from;
    while (i < text.length) {
      if (s.inString) i = this.inString(text, i);
      else {
        this.structural(text, i);
        i += 1;
      }
    }
    s.section = this.section;
    return s;
  }

  /** Reads string characters from `i`; returns the offset after them. */
  private inString(text: string, i: number): number {
    const s = this.s;
    if (s.hex !== null) {
      const hex = s.hex + text[i];
      if (hex.length < 4) s.hex = hex;
      else {
        s.hex = null;
        const code = Number.parseInt(hex, 16);
        if (Number.isNaN(code)) this.drop();
        else if (s.body !== null && (code === 10 || code === 13)) {
          if (code === 10) this.lineEnd();
        } else this.add(String.fromCharCode(code));
      }
      return i + 1;
    }
    if (s.escape) {
      s.escape = false;
      const char = text[i]!;
      if (char === "u") s.hex = "";
      else if (char === "n" && s.body !== null) this.lineEnd();
      else if (char === "r" && s.body !== null) {
        // A body's lines end at `\n`; a carriage return before it is dropped.
      } else {
        const unescaped = ESCAPES[char];
        if (unescaped === undefined) this.drop();
        else this.add(unescaped);
      }
      return i + 1;
    }
    STRING_STOP.lastIndex = i;
    const stop = STRING_STOP.exec(text);
    const end = stop === null ? text.length : stop.index;
    if (end > i) this.add(text.slice(i, end));
    if (stop === null) return end;
    if (stop[0] === "\\") s.escape = true;
    else this.closeString();
    return end + 1;
  }

  /** Characters of the open string. */
  private add(run: string): void {
    const s = this.s;
    if (s.body === "patch") s.patchLine += run;
    else if (s.body !== null) {
      if (this.section !== null) this.section.open += run;
    } else if (s.text !== null)
      s.text = s.text.length + run.length > KEPT_CHARS ? null : s.text + run;
  }

  /** An escape that decodes to nothing: a kept string is no longer kept. */
  private drop(): void {
    if (this.s.body === null) this.s.text = null;
  }

  /** A `\n` in a body: its line is complete. */
  private lineEnd(): void {
    const s = this.s;
    if (s.body === "patch") {
      this.patchLine(s.patchLine);
      s.patchLine = "";
    } else if (this.section !== null) {
      this.push(this.section.open);
      this.section.open = markOf(s.body!);
    }
  }

  /** A completed line of the open section. */
  private push(line: string): void {
    const section = this.section!;
    // Another state read on from the one this continues: the array is no longer this state's own.
    const lines =
      section.lines.length === section.count
        ? (section.lines as string[])
        : section.lines.slice(0, section.count);
    lines.push(line);
    section.lines = lines;
    section.count += 1;
    if (section.kind === "replace" || section.kind === "update") {
      if (line.startsWith("-")) section.removed += 1;
      else if (line.startsWith("+")) section.added += 1;
    }
  }

  private closeString(): void {
    const s = this.s;
    s.inString = false;
    const body = s.body;
    if (body !== null) {
      s.body = null;
      s.key = null;
      s.value = null;
      if (body === "patch") {
        if (s.patchLine !== "") this.patchLine(s.patchLine);
        s.patchLine = "";
        this.closeSection();
      } else if (this.section !== null) {
        if (this.section.open.length > markOf(body).length) this.push(this.section.open);
        this.section.open = "";
      }
      return;
    }
    const text = s.text;
    s.text = null;
    if (s.value === null) {
      s.key = text;
      return;
    }
    const value = s.value;
    s.key = null;
    s.value = null;
    if (text === null) return;
    const [root, inside] = s.stack;
    const metadata = s.stack.length === 2 && root === null && inside === "metadata";
    const words = text.trim() === "" ? null : text.trim();
    if (metadata && value === "title" && s.title === null) s.title = words;
    else if (metadata && value === "description" && s.description === null) s.description = words;
    else if (inFile(s.stack) && this.section !== null) {
      if (value === "path" && text !== "") {
        s.paths = [...s.paths, text];
        this.section.path ??= text;
      } else if (value === "kind" && SECTION_KINDS.has(text))
        this.section.kind ??= text as StreamedSectionKind;
    }
  }

  /** A completed patch line, as written (a body's carriage returns are already dropped). */
  private patchLine(line: string): void {
    if (line.startsWith("*** ")) {
      const file = PATCH_FILE.exec(line.trimEnd());
      if (file !== null) {
        this.closeSection();
        const path = file[2]!.trim();
        this.s.paths = [...this.s.paths, path];
        this.section = { ...NEW_SECTION, lines: [], kind: PATCH_KINDS[file[1]!]!, path };
      } else if (line.startsWith(MOVE_TO)) {
        if (this.section !== null) this.section.moveTo = line.slice(MOVE_TO.length).trim();
      } else if (line.trimEnd() === "*** End Patch") this.closeSection();
      // `*** Begin Patch` and `*** End of File` show nothing.
      return;
    }
    const section = this.section;
    if (section === null) return;
    if (section.kind === "add") {
      this.push(line.startsWith("+") ? line.slice(1) : line);
      section.added += 1;
    } else if (section.kind === "update") this.push(line);
  }

  private closeSection(): void {
    const section = this.section;
    if (section === null) return;
    this.s.sections = [...this.s.sections, closedSection(section)];
    this.section = null;
  }

  /** A character outside strings. */
  private structural(text: string, i: number): void {
    const s = this.s;
    const char = text[i]!;
    switch (char) {
      case '"': {
        s.inString = true;
        const value = s.value;
        const body: Body | null =
          value === "source" && inFile(s.stack)
            ? "source"
            : (value === "oldText" || value === "newText") && inReplacement(s.stack)
              ? value === "oldText"
                ? "old"
                : "new"
              : value === "patch" && s.stack.length === 1 && s.stack[0] === null
                ? "patch"
                : null;
        s.body = body;
        if (body === null) {
          // A key's or a kept field's string is read; any other value's only skipped.
          s.text = value === null || KEPT_FIELDS.has(value) ? "" : null;
          return;
        }
        s.text = null;
        if (body === "patch") s.patchLine = "";
        else if (this.section !== null) {
          this.section.kind ??= body === "source" ? "write" : "replace";
          this.section.open = markOf(body);
        }
        return;
      }
      case ":":
        s.value = s.key;
        s.key = null;
        return;
      case "{":
      case "[":
        if (char === "{" && s.stack.length === 2 && s.stack[0] === null) {
          if (s.stack[1] === "files") this.section = { ...NEW_SECTION, lines: [] };
          else if (s.stack[1] === "operations") s.operationStart = i;
        }
        s.stack = [...s.stack, s.value];
        s.value = null;
        s.key = null;
        return;
      case "}":
      case "]":
        if (char === "}" && s.stack.length === 3 && s.stack[0] === null && s.stack[2] === null) {
          if (s.stack[1] === "files") this.closeSection();
          else if (s.stack[1] === "operations" && s.operationStart >= 0) {
            s.operations = [...s.operations, parsed(text, s.operationStart, i + 1)];
            s.operationStart = -1;
          }
        }
        s.stack = s.stack.slice(0, -1);
        s.value = null;
        s.key = null;
        return;
      case " ":
      case "\n":
      case "\r":
      case "\t":
        return;
      default:
        // A comma, or a number, `true`, `false` or `null`: no string value follows.
        s.value = null;
        s.key = null;
    }
  }
}

/** An operation's text as JSON; its text as written when it does not parse. */
function parsed(text: string, start: number, end: number): unknown {
  try {
    return JSON.parse(text.slice(start, end)) as unknown;
  } catch {
    return text.slice(start, end);
  }
}

function closedSection(section: OpenSection): StreamedSection {
  return {
    kind: section.kind,
    path: section.path,
    moveTo: section.moveTo,
    log: null,
    lines: section.count + (section.open === "" ? 0 : 1),
    removed: section.removed,
    added: section.added,
  };
}

/**
 * The open section as a fact: a patch's open line is the patch line being typed, without an Add
 * File's `+`; a file line still being typed (`*** Add Fi`) is no line of the section.
 */
function openSection(scan: Scan): StreamedSection | null {
  const section = scan.section;
  if (section === null) return null;
  let open = section.open;
  if (section.kind === "add" || section.kind === "update") {
    const line = scan.patchLine;
    open = line.startsWith("*")
      ? ""
      : section.kind === "add" && line.startsWith("+")
        ? line.slice(1)
        : line;
  }
  return {
    kind: section.kind,
    path: section.path,
    moveTo: section.moveTo,
    log: { lines: section.lines, count: section.count, open },
    lines: section.count + (open === "" ? 0 : 1),
    removed: section.removed,
    added: section.added,
  };
}

let scannedChars = 0;

/** The characters the scan has read in this process: a test reads it to see a scan carried. */
export function streamedArgsScannedChars(): number {
  return scannedChars;
}

/** `scan` read on through `text` from `from`, the offset its own characters end at. */
function scanned(scan: Scan, text: string, from: number): Scan {
  scannedChars += text.length - from;
  return new Scanner(scan).read(text, from);
}

/**
 * The scan carried in step with a part's text: each part whose `argsText` a delta extended holds
 * the state after its last character, so the next delta reads only its own characters.
 */
const scans = new WeakMap<object, Scan>();

/** Each state's facts, made once on their first read. */
const facts = new WeakMap<Scan, StreamedArgs>();

function scanOf(part: { readonly argsText: string }): Scan {
  const known = scans.get(part);
  if (known !== undefined) return known;
  const scan = scanned(START, part.argsText, 0);
  scans.set(part, scan);
  return scan;
}

function factsOf(scan: Scan): StreamedArgs {
  const known = facts.get(scan);
  if (known !== undefined) return known;
  const made: StreamedArgs = {
    title: scan.title,
    description: scan.description,
    paths: scan.paths,
    sections: scan.sections,
    open: openSection(scan),
    operations: scan.operations,
  };
  facts.set(scan, made);
  return made;
}

/**
 * Carries the scan from `before` to `after`, whose `argsText` is `before`'s followed by `delta`
 * (the reducer's `toolcall_delta`), when `before` was scanned; else `after` waits for a read.
 */
export function carryStreamedArgs(
  before: { readonly argsText: string },
  after: { readonly argsText: string },
  delta: string,
): void {
  const scan = scans.get(before);
  if (scan !== undefined)
    scans.set(after, scanned(scan, after.argsText, after.argsText.length - delta.length));
}

/**
 * What a call's streamed arguments named so far (`argsText`), whatever their state. The same state
 * gives the same object.
 */
export function streamedArgs(part: { readonly argsText: string }): StreamedArgs {
  return factsOf(scanOf(part));
}

/** The same facts from a whole text, read cold: what `carryStreamedArgs` must equal. */
export function streamedArgsOfText(text: string): StreamedArgs {
  return factsOf(scanned(START, text, 0));
}
