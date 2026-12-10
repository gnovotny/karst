/** `extract --bash-as-source`: which bash writes become `source_edit` calls, and their arguments. */
import assert from "node:assert/strict";
import test from "node:test";

import { bashWritesAsSource, replacementsOf, sourceEditOf } from "./bash-as-source.mjs";

/** `before` with each replacement applied once, as `source_edit` mode `original` applies them. */
const applied = (before, replacements) => {
  for (const { oldText } of replacements)
    assert.equal(
      before.split(oldText).length,
      2,
      `oldText ${JSON.stringify(oldText)} is not unique`,
    );
  let text = before;
  for (const { oldText, newText } of [...replacements].sort(
    (x, y) => before.indexOf(y.oldText) - before.indexOf(x.oldText),
  ))
    text = text.replace(oldText, () => newText);
  return text;
};

void test("replacementsOf gives unique, separate replacements that rebuild the new text", () => {
  const before = "a\n  }\nb\nc\nd\ne\n  }\nf\n";
  for (const after of [
    "A\n  }\nb\nc\nd\ne\n  }\nF\n", // two distant changes
    "a\n  }\nb\nc\nd\ne\n  };\nf\n", // a changed line that occurs twice before the change
    "a\n  }\nb\nc\nnew\nd\ne\n  }\nf\n", // an insertion
    "a\n  }\nb\nc\nd\ne\n  }\n", // a removed last line
  ]) {
    const replacements = replacementsOf(before, after);
    assert.ok(replacements !== undefined, JSON.stringify(after));
    assert.equal(applied(before, replacements), after);
  }
  assert.equal(replacementsOf(before, "A\n  }\nb\nc\nd\ne\n  }\nF\n").length, 2);
  assert.equal(replacementsOf(before, before), undefined);
});

void test("sourceEditOf keeps a call within source_edit's 128 replacements by writing the largest files whole", () => {
  // Every other line changed: one replacement per changed line.
  const file = (lines) => Array.from({ length: lines }, (_, i) => `line ${String(i)}\n`).join("");
  const edited = (text) =>
    text
      .split("\n")
      .map((line, i) => (i % 2 === 0 && line !== "" ? `${line} changed` : line))
      .join("\n");
  const before = { "src/a.ts": file(200), "src/b.ts": file(100), "src/c.ts": file(20) };
  const writes = Object.entries(before).map(([path, text]) => ({
    kind: "write",
    path,
    source: edited(text),
  }));
  const args = sourceEditOf(writes, before);
  const count = args.files.reduce(
    (n, f) => n + (f.kind === "replace" ? f.replacements.length : 0),
    0,
  );
  assert.ok(count <= 128, `replacements ${String(count)}`);
  assert.deepEqual(
    args.files.map((f) => [f.path, f.kind]),
    [
      ["src/a.ts", "write"],
      ["src/b.ts", "replace"],
      ["src/c.ts", "replace"],
    ],
  );
  assert.equal(args.files[0].source, writes[0].source);
});

const BEFORE = "export const a = 1;\nexport const b = 2;\n";
const SCRIPT_NEW = "mkdir -p src/lib\ncat > src/lib/c.ts <<'EOF'\nexport const c = 3;\nEOF\n";
const SCRIPT_SED = "sed -i 's|b = 2|b = 20|' src/a.ts\n";
const bashResult = (status, paths, at, codes = []) => ({
  at,
  isError: false,
  recorded: { status: "ran", codes: [] },
  structured: {
    outcome: "ran",
    rows: [
      {
        exitCode: 0,
        edit: { status, paths, diagnostics: codes.map((code) => ({ code })), revision: 1 },
      },
    ],
  },
});
/** A scenario of two bash writes (a new file, drafted; a sed edit, saved) and the run's calls. */
function run(saved) {
  const calls = [
    { id: "t1.s1", tool: "bash", arguments: { script: SCRIPT_NEW } },
    { id: "t1.s2", tool: "bash", arguments: { script: SCRIPT_SED } },
  ];
  const rawOf = new Map([
    ["t1.s1", { ...calls[0], result: bashResult("drafted", ["src/lib/c.ts"], 100, ["KST_X"]) }],
    ["t1.s2", { ...calls[1], result: bashResult("saved", ["src/a.ts"], 300) }],
  ]);
  const revisions = [
    { sequence: 0, origin: "opening", acceptedAt: 0, files: { "src/a.ts": BEFORE } },
    { sequence: 1, origin: "agent", acceptedAt: 200, files: saved },
  ];
  const scenario = {
    turns: [{ prompt: "p", messages: [{ calls: [calls[0]] }, { calls: [calls[1]] }] }],
  };
  const warnings = [];
  return bashWritesAsSource(scenario, rawOf, {
    revisions,
    answerOf: () => undefined,
    warn: (line) => warnings.push(line),
  }).then((result) => ({ ...result, warnings }));
}

void test("bash writes a later save confirms become source_edit calls with the edit's outcome", async () => {
  const { scenario, converted, warnings } = await run({
    "src/a.ts": BEFORE.replace("b = 2", "b = 20"),
    "src/lib/c.ts": "export const c = 3;\n",
  });
  assert.deepEqual(warnings, []);
  assert.deepEqual(converted, ["t1.s1", "t1.s2"]);
  const [first, second] = scenario.turns[0].messages.map((message) => message.calls[0]);
  assert.deepEqual(first, {
    id: "t1.s1",
    tool: "source_edit",
    arguments: {
      files: [{ kind: "write", path: "src/lib/c.ts", source: "export const c = 3;\n" }],
    },
    recorded: { status: "refused", codes: ["KST_X"] },
  });
  assert.deepEqual(second, {
    id: "t1.s2",
    tool: "source_edit",
    arguments: {
      mode: "original",
      files: [
        {
          kind: "replace",
          path: "src/a.ts",
          replacements: [{ oldText: "export const b = 2;\n", newText: "export const b = 20;\n" }],
        },
      ],
    },
    recorded: { status: "saved", codes: [] },
  });
});

void test("bash writes stay bash when the saved revision differs from the simulated draft", async () => {
  const { scenario, converted, warnings } = await run({
    "src/a.ts": BEFORE.replace("b = 2", "b = 20"),
    "src/lib/c.ts": "export const c = 4;\n",
  });
  assert.deepEqual(converted, []);
  assert.deepEqual(
    scenario.turns[0].messages.map((message) => message.calls[0].tool),
    ["bash", "bash"],
  );
  assert.deepEqual(warnings, [
    "t1.s1 bash stays bash: the simulated draft differs from accepted revision 1",
    "t1.s2 bash stays bash: the simulated draft differs from accepted revision 1",
  ]);
});

void test("a bash write that reads a mount the rerun lacks stays bash", async () => {
  const call = {
    id: "t1.s1",
    tool: "bash",
    arguments: { script: "jq -r .name /app/application.json > src/a.ts\n" },
  };
  const warnings = [];
  const { converted } = await bashWritesAsSource(
    { turns: [{ prompt: "p", messages: [{ calls: [call] }] }] },
    new Map([["t1.s1", { ...call, result: bashResult("saved", ["src/a.ts"], 300) }]]),
    {
      revisions: [
        { sequence: 0, origin: "opening", acceptedAt: 0, files: { "src/a.ts": BEFORE } },
        { sequence: 1, origin: "agent", acceptedAt: 200, files: { "src/a.ts": "" } },
      ],
      answerOf: () => undefined,
      warn: (line) => warnings.push(line),
    },
  );
  assert.deepEqual(converted, []);
  assert.match(warnings[0], /t1\.s1 bash reads \/app/);
});
