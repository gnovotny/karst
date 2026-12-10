/**
 * Classifier evaluation case extraction from Pi session JSONL: the request without the
 * classifier context block, the basis at the turn's start, the `application_write` `instance.create`
 * entries with their calls' outcomes, and the label rules.
 */
import { describe, expect, it } from "vitest";

import {
  augmentClassifierPrompt,
  classifierContextBlock,
} from "@karst/classifier/context-selection";
import { handoffNext } from "@karst/classifier/controller";
import {
  extractClassifierEvalCases,
  type ClassifierEvalProjectReader,
} from "./classifier-eval/extract.js";

const HEAD = `mpr1_b3:${"1".repeat(32)}`;
const NEXT = `mpr1_b3:${"2".repeat(32)}`;
const TARGET = { kind: "program", programId: "demo" } as const;
const FILL = {
  kind: "instance.create",
  template: { library: "RecordList" },
  fills: { collection: { kind: "literal", value: "projects" } },
  placement: {
    kind: "jsx",
    parent: { kind: "component", path: "karst-programs/demo/Main.tsx", name: "Main" },
    placement: { kind: "last" },
  },
};

function session(entries: readonly Record<string, unknown>[]): string {
  let parent: string | null = null;
  const lines = [
    {
      type: "session",
      version: 3,
      id: "019fd14d-d3c9-777e-a3b1-dcadb5e460fb",
      timestamp: "t",
      cwd: "/p",
    },
  ];
  for (const entry of entries) {
    const id = String(entry.id);
    lines.push({
      type: "message",
      parentId: entry.parentId === undefined ? parent : entry.parentId,
      timestamp: "t",
      ...entry,
    } as never);
    parent = id;
  }
  return `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`;
}
const user = (id: string, text: string, parentId?: string | null) => ({
  id,
  ...(parentId === undefined ? {} : { parentId }),
  message: { role: "user", content: [{ type: "text", text }], timestamp: 1 },
});
const call = (
  id: string,
  calls: readonly { id: string; name: string; arguments: unknown }[],
  text = "",
) => ({
  id,
  message: {
    role: "assistant",
    content: [
      ...(text === "" ? [] : [{ type: "text", text }]),
      ...calls.map((row) => ({ type: "toolCall", ...row })),
    ],
  },
});
const result = (
  id: string,
  toolCallId: string,
  toolName: string,
  value: unknown,
  wrap = false,
) => ({
  id,
  message: {
    role: "toolResult",
    toolCallId,
    toolName,
    isError: false,
    timestamp: 1,
    content: [
      {
        type: "text",
        text: JSON.stringify(
          wrap ? { content: [{ type: "text", text: JSON.stringify(value) }] } : value,
        ),
      },
    ],
  },
});
const outcome = (status: string, head: string, diagnostics: unknown[] = []) => ({
  revision: 1,
  target: TARGET,
  basis: { kind: "program", intent: "update", head },
  status,
  diagnostics,
  draft: { generation: 1, dirty: false, invalidated: false },
});

const project: ClassifierEvalProjectReader = {
  programAt: async (head) =>
    head === HEAD
      ? [{ path: "karst-programs/demo/Main.tsx", source: "export default function Main() {}\n" }]
      : null,
  app: async () => ({
    files: [{ path: "src/schema.ts", source: "export {};\n" }],
    clientPackages: ["solid-js", "karst/catalog"],
  }),
};

describe("Classifier evaluation case extraction", () => {
  const text = session([
    user(
      "u1",
      augmentClassifierPrompt(
        "archived projects with an archive button",
        classifierContextBlock([
          { key: "c1", kind: "guidance", title: "x", location: "y", excerpt: "" },
        ]),
      ),
    ),
    call(
      "a1",
      [
        { id: "t1", name: "source_edit", arguments: { target: TARGET } },
        {
          id: "t2",
          name: "application_write",
          arguments: { target: TARGET, operations: [FILL] },
        },
      ],
      "Building it.",
    ),
    result("r1", "t1", "source_edit", outcome("saved", HEAD), true),
    result("r2", "t2", "application_write", outcome("saved", NEXT)),
    call("a2", [], "Done."),
    {
      id: "j1",
      type: "custom_message",
      customType: "karst-classifier",
      content: "Classifier turn",
      display: true,
      details: {},
    },
    // A handoff packet the controller sent to Pi: not the user's words.
    user(
      "h1",
      handoffNext({
        original: "a burndown chart",
        interpretations: [],
        reason: "uncovered",
        target: TARGET,
        basis: null,
        draft: null,
        wrote: false,
      }).prompt,
    ),
    call("a6", [
      {
        id: "t6",
        name: "application_write",
        arguments: { target: TARGET, operations: [FILL] },
      },
    ]),
    result("r6", "t6", "application_write", outcome("saved", NEXT)),
    user("u2", "now a tasks table"),
    call("a3", [
      {
        id: "t3",
        name: "application_write",
        arguments: {
          target: TARGET,
          operations: [{ ...FILL, fills: { collection: { kind: "literal", value: "tasks" } } }],
        },
      },
    ]),
    result(
      "r3",
      "t3",
      "application_write",
      outcome("refused", NEXT, [{ code: "KST_REQUIRED_TEMPLATE_SLOT_UNFILLED" }]),
    ),
    user("u5", "a tasks list"),
    call("a7", [
      {
        id: "t7",
        name: "application_write",
        arguments: {
          target: TARGET,
          operations: [{ ...FILL, fills: { collection: { kind: "literal", value: "tasks" } } }],
        },
      },
    ]),
    result("r7", "t7", "application_write", outcome("saved", HEAD)),
    // An abandoned branch from the root: not on the current leaf's path.
    user("u3", "a projects board", null),
    call("a5", [
      {
        id: "t5",
        name: "application_write",
        arguments: { target: TARGET, operations: [FILL] },
      },
    ]),
    result("r5", "t5", "application_write", outcome("saved", HEAD)),
    user("u4", "a cards view", "r7"),
    call("a4", [{ id: "t4", name: "template_search", arguments: {} }]),
    // A routed write on a dirty draft reads `drafted`; one call holds two creates and an update.
    user("u6", "two lists and a rename"),
    call("a8", [
      {
        id: "t8",
        name: "application_write",
        arguments: {
          operations: [
            FILL,
            { ...FILL, fills: { collection: { kind: "literal", value: "tasks" } } },
            { kind: "instance.update", id: "inst_1", changes: { fills: {} } },
          ],
        },
      },
    ]),
    result("r8", "t8", "application_write", outcome("drafted", NEXT)),
  ]);
  const ID = "019fd14d-d3c9-777e-a3b1-dcadb5e460fb";

  it("extracts one case per application_write instance.create turn on the current branch", async () => {
    const { corpus, skipped } = await extractClassifierEvalCases(
      [{ name: "s.jsonl", text }],
      project,
    );
    expect(skipped).toEqual([
      {
        session: "s.jsonl",
        entryId: "h1",
        reason: "a classifier handoff packet, not a user request",
      },
    ]);
    expect(corpus.cases.map((row) => row.id)).toEqual([
      `${ID}-u1`,
      `${ID}-u2`,
      `${ID}-u5`,
      `${ID}-u6`,
    ]);
    const [first, second, third, fourth] = corpus.cases;
    // The user's words (context block removed). Another source mutation in the turn: unlabelled.
    expect(first).toMatchObject({
      category: "extracted",
      request: "archived projects with an archive button",
      route: "classifier-only",
      mode: "chat",
      conversation: [],
      basis: `demo@${HEAD}`,
      acceptable: [],
      source: {
        kind: "pi-session",
        session: "s.jsonl",
        entryId: "u1",
        otherMutations: ["source_edit"],
        label: null,
        unlabelled: "other source mutations in the turn: source_edit",
        notes: [],
        calls: [
          {
            template: FILL.template,
            fills: FILL.fills,
            placement: FILL.placement,
            status: "saved",
            diagnostics: [],
          },
        ],
      },
    });
    // A refused fill is provenance, not a label. The handoff packet and the classifier record are not conversation.
    expect(second).toMatchObject({
      request: "now a tasks table",
      acceptable: [],
      basis: `demo@${NEXT}`,
      conversation: [
        { role: "user", text: "archived projects with an archive button" },
        { role: "assistant", text: "Building it." },
        { role: "assistant", text: "Done." },
      ],
      source: {
        calls: [{ status: "refused", diagnostics: ["KST_REQUIRED_TEMPLATE_SLOT_UNFILLED"] }],
        otherMutations: [],
        label: null,
        unlabelled: "application_write instance.create did not save on a clean draft (refused)",
        notes: ["1 earlier classifier record(s) left out of the conversation"],
      },
    });
    // Only instance.create entries, saved: Pi's fills become the (unreviewed) label.
    expect(third).toMatchObject({
      request: "a tasks list",
      basis: `demo@${HEAD}`,
      source: { label: "pi-fill", otherMutations: [] },
      acceptable: [
        {
          kind: "build",
          fills: [
            { template: FILL.template, fills: { collection: { kind: "literal", value: "tasks" } } },
          ],
        },
      ],
    });
    expect(third!.source).not.toHaveProperty("unlabelled");
    // A drafted result is not a clean-draft save, and the update is another source mutation; each create is a call.
    expect(fourth).toMatchObject({
      request: "two lists and a rename",
      basis: `demo@${NEXT}`,
      acceptable: [],
      source: {
        label: null,
        otherMutations: ["application_write instance.update"],
        calls: [
          { fills: FILL.fills, status: "drafted" },
          { fills: { collection: { kind: "literal", value: "tasks" } }, status: "drafted" },
        ],
      },
    });
    // The basis is the head the turn started from; a head missing from the store is not rebuildable.
    expect(corpus.bases[`demo@${HEAD}`]).toMatchObject({
      programId: "demo",
      app: [{ path: "src/schema.ts" }],
      program: [{ path: "karst-programs/demo/Main.tsx" }],
      provenance: { head: HEAD },
    });
    expect(corpus.bases[`demo@${NEXT}`]).toMatchObject({
      app: null,
      program: null,
      provenance: {
        notes: expect.arrayContaining([`revision ${NEXT} is not in the project's program store`]),
      },
    });
  });

  it("marks every basis unavailable without a project", async () => {
    const { corpus } = await extractClassifierEvalCases([{ name: "s.jsonl", text }]);
    expect(Object.values(corpus.bases).every((basis) => basis.app === null)).toBe(true);
  });

  it("reports a turn whose fill arguments are malformed instead of keeping it", async () => {
    const bad = session([
      user("u1", "a table"),
      call("a1", [
        {
          id: "t1",
          name: "application_write",
          arguments: {
            target: TARGET,
            operations: [{ kind: "instance.create", template: 7, fills: {} }],
          },
        },
      ]),
      result("r1", "t1", "application_write", outcome("refused", HEAD)),
    ]);
    const { corpus, skipped } = await extractClassifierEvalCases(
      [{ name: "bad.jsonl", text: bad }],
      project,
    );
    expect(corpus.cases).toEqual([]);
    expect(skipped).toEqual([
      { session: "bad.jsonl", entryId: "u1", reason: expect.stringContaining("template") },
    ]);
  });
});
