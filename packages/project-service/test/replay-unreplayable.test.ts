/**
 * Which arguments a service minted per project, so a call cannot be re-sent unchanged, and how a
 * replay takes each from its own earlier results.
 */
import assert from "node:assert/strict";

import { test } from "vitest";

import { translatedArguments, translationsOf, unreplayable } from "../src/replay-responses.js";

const ROSTER = `b3:${"a1".repeat(16)}`;
const paths = (tool: string, args: unknown) => unreplayable(tool, args).map(({ path }) => path);

test("a write's base, literal operation ids, handles and confirmation are minted", () => {
  assert.deepEqual(
    paths("application_write", {
      base: `${ROSTER}:src/app.tsx`,
      operations: [
        { op: "instance.create", id: { ref: 0 }, parent: `${ROSTER}:src/app.tsx#App:s3` },
        { op: "instance.update", id: "i:k42", target: "#App:s4" },
      ],
      confirmation: { assessmentId: "as_1" },
    }),
    [
      "arguments.base",
      "arguments.operations[1].id",
      "arguments.confirmation.assessmentId",
      "arguments.operations[0].parent",
    ],
  );
  assert.deepEqual(unreplayable("application_write", { base: `${ROSTER}:src/a.ts` })[0], {
    path: "arguments.base",
    reason: "a value the service minted for its project",
  });
});

test("each tool's minted rows follow its input schema", () => {
  assert.deepEqual(
    paths("application_write", {
      operations: [
        { op: "member.move", node: "a:k9" },
        { op: "member.move", node: "decl:app#App" },
        { op: "member.move", node: { ref: 1 } },
      ],
    }),
    ["arguments.operations[0].node"],
  );
  // Only `{ref: <number>}` is an operation reference; another `ref` holds a literal.
  assert.deepEqual(paths("application_write", { operations: [{ id: { ref: "x" } }] }), [
    "arguments.operations[0].id",
  ]);
  assert.deepEqual(
    paths("set_program_attachment", { base: "b1", metadata: { milestoneId: "m" } }),
    ["arguments.base"],
  );
  assert.deepEqual(
    paths("read_programs", { query: { kind: "revision", programId: "prg_1", revisionId: "r_1" } }),
    ["arguments.query.programId", "arguments.query.revisionId"],
  );
  assert.deepEqual(
    paths("await_program", { programId: "prg_1", revisionId: "r", expectedHead: 1 }),
    ["arguments.programId"],
  );
  assert.deepEqual(
    paths("read_history", { query: { kind: "milestones", limit: 5, cursor: "{}" } }),
    ["arguments.query.cursor"],
  );
  assert.deepEqual(paths("view_revision", { target: { kind: "milestone", milestoneId: "ms_1" } }), [
    "arguments.target.milestoneId",
  ]);
  assert.deepEqual(
    paths("restore_revision", {
      operationId: "op-1",
      target: { kind: "revision", selector: { kind: "sequence", sequence: 2 } },
      metadata: { title: "back", milestoneId: "ms_1" },
      confirmation: { assessmentId: "as_1", reasons: [] },
    }),
    [
      "arguments.target.selector",
      "arguments.metadata.milestoneId",
      "arguments.confirmation.assessmentId",
    ],
  );
  assert.deepEqual(
    paths("update_history", {
      operationId: "op-2",
      operation: { kind: "edit-milestone", milestoneId: "ms_1", expectedVersion: 1, title: "t" },
    }),
    ["arguments.operation.milestoneId"],
  );
  assert.deepEqual(
    paths("update_history", {
      operationId: "op-3",
      operation: {
        kind: "annotate-revision",
        selector: { kind: "sequence", sequence: 1 },
        expectedVersion: 0,
        metadata: { milestoneId: "ms_1" },
      },
    }),
    ["arguments.operation.selector", "arguments.operation.metadata.milestoneId"],
  );
  assert.deepEqual(
    paths("update_history", { operation: { kind: "create-milestone", title: "first" } }),
    [],
  );
});

test("a reference object is not minted", () => {
  assert.deepEqual(
    paths("application_write", {
      base: { $result: "t1.s2", pointer: "/base" },
      operations: [{ op: "instance.update", id: { $text: "t1.s2", match: "(i:k\\d+)" } }],
    }),
    [],
  );
  assert.deepEqual(
    paths("source_read", { cursor: { $result: "t1.s1", pointer: "/nextCursor" } }),
    [],
  );
});

test("cursors, program ids and assembly nodes are minted; paths and declarations are not", () => {
  assert.deepEqual(paths("source_read", { selections: [{ path: "src/a.ts" }], cursor: "c1" }), [
    "arguments.cursor",
  ]);
  assert.deepEqual(paths("application_read", { node: "a:k17" }), ["arguments.node"]);
  assert.deepEqual(paths("application_read", { node: "decl:app#App" }), []);
  assert.deepEqual(paths("get_guidance", { topic: "data", target: { programId: "prg_1" } }), [
    "arguments.target.programId",
  ]);
  assert.deepEqual(paths("save_program", { programId: "prg_1", expectedHead: 3 }), [
    "arguments.programId",
    "arguments.expectedHead",
  ]);
  assert.deepEqual(
    paths("source_edit", { files: [{ kind: "write", path: "src/a.ts", source: "x" }] }),
    [],
  );
});

test("an app action's snapshot is minted; a path the call translates is not reported", () => {
  const act = { snapshotId: "page_1", steps: [{ kind: "click", t: 3 }] };
  assert.deepEqual(paths("app_act", act), ["arguments.snapshotId"]);
  assert.deepEqual(
    unreplayable("app_act", act, [{ path: "arguments.snapshotId", from: "o", at: "/x" }]),
    [],
  );
});

test("a minted value is translated from the latest earlier result whose JSON holds it", () => {
  const write = {
    base: `${ROSTER}:src/app.tsx`,
    operations: [
      { op: "instance.update", id: "i:k42" },
      { op: "instance.update", id: "i:k99" },
    ],
    confirmation: { assessmentId: 7 },
  };
  const earlier = [
    { id: "t1.s1", text: JSON.stringify({ entries: [{ instance: { id: "i:k42" } }] }) },
    { id: "t1.s2", text: `{"sites":["${ROSTER}:src/app.tsx:s0"]}\nelements ${ROSTER}:src/x.tsx` },
    {
      id: "t1.s3",
      text: JSON.stringify({ diagnostics: [{ repair: { params: { id: "i:k42" } } }] }),
    },
    // Not JSON on its first line: nothing in it is found.
    { id: "t1.s4", text: "i:k99" },
  ];
  assert.deepEqual(translationsOf("application_write", write, earlier), {
    translate: [
      { path: "arguments.base", from: "t1.s2", at: "/sites/0" },
      { path: "arguments.operations[0].id", from: "t1.s3", at: "/diagnostics/0/repair/params/id" },
    ],
    // No earlier result returned i:k99, and a number is not looked up.
    missed: ["arguments.operations[1].id", "arguments.confirmation.assessmentId"],
  });
  // A pointer escapes `/` and `~` in a key.
  assert.deepEqual(
    translationsOf("app_act", { snapshotId: "page_1" }, [
      { id: "o", text: '{"a/b~c":{"snapshotId":"page_1"}}' },
    ]).translate,
    [{ path: "arguments.snapshotId", from: "o", at: "/a~1b~0c/snapshotId" }],
  );
});

test("a translated argument takes the replay's own value, or keeps the recorded one", () => {
  const OTHER = `b3:${"b2".repeat(16)}`;
  const args = {
    snapshotId: "page_1",
    parent: `${ROSTER}:src/app.tsx#App:s3`,
    steps: [{ kind: "click", t: 2 }],
  };
  const translate = [
    { path: "arguments.snapshotId", from: "o", at: "/page/snapshotId" },
    { path: "arguments.parent", from: "r", at: "/sites/0" },
  ];
  const texts = new Map([
    ["o", '{"page":{"snapshotId":"page_9"}}'],
    ["r", `{"sites":["${OTHER}:src/app.tsx:s0"]}`],
  ]);
  const { arguments: sent, untranslated } = translatedArguments(args, translate, texts);
  assert.deepEqual(sent, { ...args, snapshotId: "page_9", parent: `${OTHER}:src/app.tsx#App:s3` });
  assert.deepEqual(untranslated, []);
  // The recording is left as it was.
  assert.equal(args.snapshotId, "page_1");
  // A result that is not there, or lacks the path, leaves the recorded value.
  const missing = translatedArguments(args, translate, new Map([["o", '{"outcome":"refused"}']]));
  assert.deepEqual(missing.arguments, args);
  assert.deepEqual(missing.untranslated, ["arguments.snapshotId", "arguments.parent"]);
});

test("every roster id of one text is translated; a text with two distinct ones is not", () => {
  const OTHER = `b3:${"b2".repeat(16)}`;
  const THIRD = `b3:${"c3".repeat(16)}`;
  const twice = `${ROSTER}:src/a.tsx#A:s1 ${ROSTER}:src/b.tsx#B:s2`;
  const mixed = `${ROSTER}:src/a.tsx#A:s1 ${THIRD}:src/b.tsx#B:s2`;
  const earlier = [
    { id: "r", text: `{"sites":["${ROSTER}:src/a.tsx:s0","${THIRD}:src/b.tsx:s0"]}` },
  ];
  // Each would need its own source: extract leaves the call unreplayable, and warns.
  assert.deepEqual(translationsOf("application_read", { site: mixed }, earlier), {
    translate: [],
    missed: ["arguments.site"],
  });
  const [entry] = translationsOf("application_read", { site: twice }, earlier).translate;
  assert.deepEqual(entry, { path: "arguments.site", from: "r", at: "/sites/0" });
  const texts = new Map([["r", `{"sites":["${OTHER}:src/a.tsx:s0"]}`]]);
  assert.deepEqual(translatedArguments({ site: twice }, [entry!], texts), {
    arguments: { site: `${OTHER}:src/a.tsx#A:s1 ${OTHER}:src/b.tsx#B:s2` },
    untranslated: [],
  });
  assert.deepEqual(translatedArguments({ site: mixed }, [entry!], texts), {
    arguments: { site: mixed },
    untranslated: ["arguments.site"],
  });
});
