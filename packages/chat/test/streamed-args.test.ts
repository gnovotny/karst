// What a writer's streaming arguments name so far (`streamedArgs`): titles, paths, the bodies its
// row shows line by line, closed operations; and the scan carried from delta to delta
// (`carryStreamedArgs`) equal to a cold scan of the same text.
import { describe, expect, test } from "vitest";

import {
  carryStreamedArgs,
  streamedArgs,
  streamedArgsOfText,
  streamedArgsScannedChars,
  type LineLog,
  type StreamedArgs,
  type StreamedSection,
} from "../src/streamed-args";

// A `source_edit`'s arguments as a model sends them: the title first, each path before its source,
// a source holding quotes, backslashes and text that looks like the keys the scan reads.
const ARGS = JSON.stringify({
  metadata: { title: "Build the chess board", description: "Board, moves and reset" },
  files: [
    {
      kind: "write",
      path: "src/routes/index.tsx",
      source:
        'const x = { "path": "fake.ts", title: "no" };\n// \\ "quoted" é\nexport default x;\n'.repeat(
          40,
        ),
    },
    { kind: "write", path: "src/app.css", source: "body { margin: 0; }\n" },
  ],
});

/** A replace of two texts, then a delete. */
const REPLACE = JSON.stringify({
  metadata: { title: "Rename the board" },
  files: [
    {
      kind: "replace",
      path: "src/board.tsx",
      replacements: [
        { oldText: "const a = 1;\nconst b = 2;", newText: "const a = 10;\n" },
        { oldText: "x", newText: "y\nz\n\tw" },
      ],
    },
    { kind: "delete", path: "src/old.tsx" },
  ],
});

const PATCH_TEXT = [
  "*** Begin Patch",
  "*** Update File: src/a.tsx",
  "*** Move to: src/b.tsx",
  "@@ function a() {",
  " const keep = 1;",
  "-const gone = 2;",
  "+const added = 3;",
  "+const more = 4;",
  "*** End of File",
  "*** Add File: src/new.css",
  "+.square { color: red; }",
  "+/* a comment",
  "+   across lines */",
  "*** Delete File: src/c.tsx",
  "*** End Patch",
].join("\n");

const PATCH = JSON.stringify({ metadata: { title: "Patch" }, patch: PATCH_TEXT });

const OPERATIONS = JSON.stringify({
  metadata: { title: "Recipes" },
  operations: [
    { kind: "assembly.create", blueprint: "CRUD", params: { collection: "recipe", note: "{ } ]" } },
    { kind: "jsx.content.set", value: 'a "quoted" } brace' },
    { kind: "app.update", settings: { name: "Cook" } },
  ],
});

/** Facts with each log as the lines its state reads, so two states compare by what they show. */
function shown(facts: StreamedArgs): unknown {
  const section = (value: StreamedSection | null) =>
    value === null
      ? null
      : {
          ...value,
          log: value.log === null ? null : { lines: lines(value.log), open: value.log.open },
        };
  return { ...facts, sections: facts.sections.map(section), open: section(facts.open) };
}

const lines = (log: LineLog): readonly string[] => log.lines.slice(0, log.count);

/** Carries a scan across `text` in deltas cut at `cuts` (offsets), checking warm = cold at each. */
function carried(text: string, cuts: readonly number[]): { readonly argsText: string } {
  let part = { argsText: "" };
  streamedArgs(part);
  for (const [index, at] of [...cuts, text.length].entries()) {
    const from = index === 0 ? 0 : cuts[index - 1]!;
    const delta = text.slice(from, at);
    const next = { argsText: part.argsText + delta };
    carryStreamedArgs(part, next, delta);
    part = next;
    expect(shown(streamedArgs(part))).toEqual(shown(streamedArgsOfText(part.argsText)));
  }
  return part;
}

const every = (text: string, size: number): number[] =>
  Array.from({ length: Math.ceil(text.length / size) - 1 }, (_, index) => (index + 1) * size);

describe("streamed arguments", () => {
  test("name the title, the description and each file's path once its string closes", () => {
    expect(streamedArgsOfText(ARGS)).toMatchObject({
      title: "Build the chess board",
      description: "Board, moves and reset",
      paths: ["src/routes/index.tsx", "src/app.css"],
    });
    expect(streamedArgsOfText('{"metadata": {"title": "Build the ch')).toMatchObject({
      title: null,
      description: null,
      paths: [],
    });
    const cut = ARGS.indexOf("src/app.css");
    expect(streamedArgsOfText(ARGS.slice(0, cut + 4)).paths).toEqual(["src/routes/index.tsx"]);
  });

  test("read only the metadata's title and description and the files' paths", () => {
    const elsewhere = JSON.stringify({
      title: "root title",
      path: "root.ts",
      operations: [{ kind: "page.create", title: "A page", path: "src/p.tsx" }],
      metadata: { extra: { title: "nested" }, title: "  The title  " },
      files: [{ path: "src/a.tsx", nested: { path: "deep.ts" } }, "src/loose.ts"],
    });
    expect(streamedArgsOfText(elsewhere)).toMatchObject({
      title: "The title",
      description: null,
      paths: ["src/a.tsx"],
    });
  });

  test("decode a path's escapes", () => {
    expect(
      streamedArgsOfText('{"files": [{"path": "src/\\u00e9t\\u00e9 \\"x\\".ts"}]}').paths,
    ).toEqual(['src/été "x".ts']);
  });
});

describe("streamed bodies", () => {
  test("a write's source arrives line by line, the open line typed so far", () => {
    const cut = ARGS.indexOf("export default x;") + 6;
    const facts = streamedArgsOfText(ARGS.slice(0, cut));
    expect(facts.sections).toEqual([]);
    expect(facts.open).toMatchObject({ kind: "write", path: "src/routes/index.tsx", lines: 3 });
    expect(lines(facts.open!.log!)).toEqual([
      'const x = { "path": "fake.ts", title: "no" };',
      '// \\ "quoted" é',
    ]);
    expect(facts.open!.log!.open).toBe("export");
  });

  test("a closed write keeps its path and line count and drops its lines", () => {
    const facts = streamedArgsOfText(ARGS);
    expect(facts.open).toBeNull();
    expect(facts.sections).toEqual([
      {
        kind: "write",
        path: "src/routes/index.tsx",
        moveTo: null,
        log: null,
        lines: 120,
        removed: 0,
        added: 0,
      },
      {
        kind: "write",
        path: "src/app.css",
        moveTo: null,
        log: null,
        lines: 1,
        removed: 0,
        added: 0,
      },
    ]);
  });

  test("escapes decode: tabs, \\u pairs, a carriage return dropped, `\\u000a` ends a line", () => {
    const text =
      '{"files": [{"kind": "write", "path": "a.ts", "source": "a\\tb \\ud83d\\ude00\\r\\nc\\u000ad\\\\"}]}';
    const facts = streamedArgsOfText(text.slice(0, -4));
    expect(lines(facts.open!.log!)).toEqual(["a\tb 😀", "c"]);
    expect(facts.open!.log!.open).toBe("d\\");
    expect(streamedArgsOfText(text).sections[0]!.lines).toBe(3);
  });

  test("a replace's texts read as - and + lines, counted; a delete has none", () => {
    const cut = REPLACE.indexOf('"newText":"y');
    const open = streamedArgsOfText(REPLACE.slice(0, cut + 12));
    expect(open.open).toMatchObject({ kind: "replace", path: "src/board.tsx" });
    expect(lines(open.open!.log!)).toEqual([
      "-const a = 1;",
      "-const b = 2;",
      "+const a = 10;",
      "-x",
    ]);
    expect(open.open!.log!.open).toBe("+y");
    expect(streamedArgsOfText(REPLACE).sections).toMatchObject([
      { kind: "replace", path: "src/board.tsx", removed: 3, added: 4, log: null },
      { kind: "delete", path: "src/old.tsx", log: null, lines: 0 },
    ]);
  });

  test("a patch's file lines head sections; Begin and End are hidden; an Add File's `+` is cut", () => {
    const facts = streamedArgsOfText(PATCH);
    expect(facts.paths).toEqual(["src/a.tsx", "src/new.css", "src/c.tsx"]);
    expect(facts.open).toBeNull();
    expect(facts.sections).toMatchObject([
      { kind: "update", path: "src/a.tsx", moveTo: "src/b.tsx", removed: 1, added: 2 },
      { kind: "add", path: "src/new.css", lines: 3, added: 3 },
      { kind: "delete", path: "src/c.tsx", lines: 0 },
    ]);
    const cut = PATCH.indexOf("+   across");
    const adding = streamedArgsOfText(PATCH.slice(0, cut + 3));
    expect(adding.open).toMatchObject({ kind: "add", path: "src/new.css", lines: 3 });
    expect(lines(adding.open!.log!)).toEqual([".square { color: red; }", "/* a comment"]);
    expect(adding.open!.log!.open).toBe("  ");
    const updating = streamedArgsOfText(PATCH.slice(0, PATCH.indexOf("+const more")));
    expect(lines(updating.open!.log!)).toEqual([
      "@@ function a() {",
      " const keep = 1;",
      "-const gone = 2;",
      "+const added = 3;",
    ]);
    // A file line being typed is no line of the open section.
    const typing = streamedArgsOfText(PATCH.slice(0, PATCH.indexOf("*** Add File") + 8));
    expect(typing.open!.log!.open).toBe("");
    // CRLF lines, by escape or by `\u` code, read as LF lines.
    for (const crlf of ["\\r\\n", "\\u000d\\u000a"])
      expect(streamedArgsOfText(PATCH.replaceAll("\\n", crlf)).sections).toEqual(facts.sections);
  });

  test("each operation is parsed once its `}` arrives, braces in its strings ignored", () => {
    const cut = OPERATIONS.indexOf("brace") + 3;
    expect(streamedArgsOfText(OPERATIONS.slice(0, cut)).operations).toEqual([
      {
        kind: "assembly.create",
        blueprint: "CRUD",
        params: { collection: "recipe", note: "{ } ]" },
      },
    ]);
    expect(streamedArgsOfText(OPERATIONS).operations).toHaveLength(3);
    expect(streamedArgsOfText(OPERATIONS).title).toBe("Recipes");
  });
});

describe("warm = cold", () => {
  const texts = [ARGS, REPLACE, PATCH, OPERATIONS];

  test("a scan carried at delta sizes 1, 7 and 64 equals a cold scan of each prefix", () => {
    for (const text of texts)
      for (const size of [1, 7, 64]) {
        const part = carried(text, every(text, size));
        expect(shown(streamedArgs(part))).toEqual(shown(streamedArgsOfText(text)));
      }
  });

  test("a delta that ends inside an escape continues it", () => {
    const text = REPLACE.replace("x", "\\u00e9\\\\").replace("y", '\\"q\\"');
    for (let at = 0; at < text.length; at += 1) {
      if (text[at] !== "\\") continue;
      for (const inside of [1, 2, 3, 4]) carried(text, [at + inside]);
    }
  });

  test("a carry from an older part leaves the facts of both parts unchanged", () => {
    const start = ARGS.indexOf('"source"') + 40;
    const older = { argsText: ARGS.slice(0, start) };
    streamedArgs(older);
    const olderFacts = shown(streamedArgs(older));
    // The newer part pushes lines into the shared array.
    const newerDelta = ARGS.slice(start, start + 300);
    const newer = { argsText: older.argsText + newerDelta };
    carryStreamedArgs(older, newer, newerDelta);
    const newerFacts = shown(streamedArgs(newer));
    // A fork from the older part pushes lines of its own.
    const forkDelta = "fork one\\nfork two\\nthree";
    const fork = { argsText: older.argsText + forkDelta };
    carryStreamedArgs(older, fork, forkDelta);
    expect(shown(streamedArgs(fork))).toEqual(shown(streamedArgsOfText(fork.argsText)));
    expect(shown(streamedArgs(older))).toEqual(olderFacts);
    expect(shown(streamedArgs(newer))).toEqual(newerFacts);
    expect(streamedArgs(fork).open!.log!.lines).not.toBe(streamedArgs(newer).open!.log!.lines);
  });

  test("a part nothing read is not scanned; once read, each delta is read once", () => {
    const unread = { argsText: ARGS.slice(0, 100) };
    const start = streamedArgsScannedChars();
    carryStreamedArgs(unread, { argsText: ARGS.slice(0, 120) }, ARGS.slice(100, 120));
    expect(streamedArgsScannedChars()).toBe(start);

    let part = { argsText: ARGS.slice(0, 100) };
    streamedArgs(part);
    const read = streamedArgsScannedChars();
    for (let at = 100; at < ARGS.length; at += 50) {
      const delta = ARGS.slice(at, at + 50);
      const next = { argsText: part.argsText + delta };
      carryStreamedArgs(part, next, delta);
      part = next;
      streamedArgs(part);
    }
    expect(streamedArgsScannedChars() - read).toBe(ARGS.length - 100);
  });

  test("a part the scan never saw is scanned from its whole text; one state, one facts object", () => {
    const part = { argsText: ARGS };
    expect(shown(streamedArgs(part))).toEqual(shown(streamedArgsOfText(ARGS)));
    expect(streamedArgs(part)).toBe(streamedArgs(part));
  });
});
