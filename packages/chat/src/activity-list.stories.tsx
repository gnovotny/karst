import type { JSX } from "@solidjs/web";
import { createSignal, onCleanup } from "solid-js";
import type { Meta, StoryObj } from "storybook-solidjs-vite";

import { ActivityList, ReasoningBlock, TextDisclosure, ToolRow } from "./activity-list";
import { toolRowView, turnActivity, type ActivityRow, type ActivityTurn } from "./activity-model";
import { PanelHighlighterContext, type PanelHighlighter } from "./markdown";
import type { HelmMessage, HelmToolPart } from "./state";
import { carryStreamedArgs } from "./streamed-args";

// The streamed app's own stylesheet: source text the stories stream, not Helm styling, so it is a
// text fixture the UI drift lint does not read as Helm colours.
import BOARD_CSS from "./activity-list.stories.chess.css.txt?raw";

const meta = { title: "Helm/Activity panel" } satisfies Meta;

export default meta;

const hex = "0".repeat(32);
const basis = {
  kind: "project",
  snapshot: {
    revision: 3,
    accepted: { acceptedRevisionId: `apr2_b3:${hex}`, acceptedRecordId: `aprr3_b3:${hex}` },
    head: { sessionId: "session", walEpoch: "epoch", seq: 7, projectId: `npr2_b3:${hex}` },
    derivationContextId: `dc1_b3:${hex}`,
  },
};

/** `count` lines of plausible source, one of them `longest` characters wide. */
function source(count: number, longest: number): string {
  const lines = Array.from({ length: count }, (_, line) =>
    line % 6 === 0
      ? `export function step${line}(input: string): string {`
      : `  ${"  ".repeat(line % 3)}const value${line} = input.trim().slice(${line});`,
  );
  lines[Math.floor(count / 2)] =
    `    <section class="${"flex min-w-0 items-center gap-2 rounded-md border px-3 py-2 ".repeat(8)}">`.slice(
      0,
      longest,
    );
  return lines.join("\n");
}

/** The shape of a real four-file todo-app save: 7, 8, 28 and 108 lines, up to 302 columns. */
const FILES = [
  { path: "src/app-config.ts", kind: "write", source: source(7, 61) },
  { path: "src/server/todos.ts", kind: "write", source: source(8, 60) },
  { path: "src/operations.tsx", kind: "write", source: source(28, 128) },
  { path: "src/routes/index.tsx", kind: "write", source: source(108, 302) },
];

function save(files: readonly object[]): HelmToolPart {
  const value = {
    revision: 1,
    target: { kind: "project" },
    basis,
    status: "saved",
    draft: { generation: 1, dirty: false, invalidated: false },
    diagnostics: [],
    savedBasis: basis,
    paths: files.map((file) => (file as { path: string }).path),
  };
  const content = [{ type: "text", text: JSON.stringify(value) }];
  const args = { files };
  return {
    kind: "tool",
    key: "m0:0",
    toolCallId: "w1",
    toolName: "source_edit",
    status: "completed",
    args,
    argsText: JSON.stringify(args),
    result: {
      content,
      details: { mcpTool: "source_edit", result: { content, structuredContent: value } },
    },
  } as never;
}

function rowOf(part: HelmToolPart): ActivityRow {
  return {
    toolCallId: part.toolCallId,
    part,
    view: toolRowView(part, { live: false }),
    open: true,
    stream: null,
    question: false,
    input: false,
    nested: [],
  };
}

/** The activity panel's width and its one scroller. */
const Panel = (props: { readonly children: JSX.Element }): JSX.Element => (
  <div data-story-panel="" class="h-[40rem] w-[36rem] overflow-y-auto border bg-background px-3">
    {props.children}
  </div>
);

export const SeveralFiles: StoryObj = {
  render: () => (
    <Panel>
      <ToolRow row={rowOf(save(FILES))} consent={false} />
    </Panel>
  ),
};

export const OneLongFile: StoryObj = {
  render: () => (
    <Panel>
      <ToolRow row={rowOf(save([FILES[3]!]))} consent={false} />
    </Panel>
  ),
};

const REASONING = Array.from(
  { length: 14 },
  (_, paragraph) =>
    `Paragraph ${paragraph + 1}: checking how the saved todo list reads its rows, which operations it calls, and whether the completed state survives a reload.`,
).join("\n\n");

export const LongTextBlocks: StoryObj = {
  render: () => (
    <Panel>
      <ReasoningBlock
        part={{ kind: "thinking", key: "m0:1", text: REASONING, redacted: false, final: true }}
        streaming={false}
      />
      <TextDisclosure
        label="Details"
        text={Array.from({ length: 60 }, (_, line) => `/ route line ${line}`).join("\n")}
      />
    </Panel>
  ),
};

// ---------------------------------------------------------------------------------------------
// Streaming writers: a scripted stream feeds each call's arguments in deltas, so a row opens,
// streams, collapses its files, folds when its arguments land, reads "Saving…", then saves; then
// the script starts again.
// ---------------------------------------------------------------------------------------------

/** The catalog's own Shiki module, as Helm's shell serves it. */
const storyHighlighter: PanelHighlighter = () =>
  import("../../catalog/src/solid/lib/shiki-highlighter");

/** Milliseconds between two deltas, about the pace of a model's tool-call arguments. */
const DELTA_MS = 40;
/** How long the landed arguments read "Saving…", and the saved row stays before the restart. */
const SAVING_MS = 1600;
const SAVED_MS = 3200;

/** A delta's size: 16 to 52 characters, varied so lines arrive split at every point. */
const deltaSize = (step: number): number => 16 + ((step * 13) % 37);

function savedResult(toolName: string, paths: readonly string[]): HelmToolPart["result"] {
  const value = {
    revision: 1,
    target: { kind: "project" },
    basis,
    status: "saved",
    draft: { generation: 1, dirty: false, invalidated: false },
    diagnostics: [],
    savedBasis: basis,
    paths,
  };
  const content = [{ type: "text", text: JSON.stringify(value) }];
  return {
    content,
    details: { mcpTool: toolName, result: { content, structuredContent: value } },
  } as never;
}

const request: HelmMessage = {
  role: "user",
  key: "story-user",
  timestamp: 0,
  parts: [{ kind: "text", key: "story-user:0", text: "Build a chess board", final: true }],
};

function turnOf(part: HelmToolPart, running: boolean): ActivityTurn {
  const reply: HelmMessage = {
    role: "assistant",
    key: "story-reply",
    timestamp: 1,
    parts: [part],
    provider: "story",
    model: "story",
    stopReason: running ? "pending" : "toolUse",
  };
  return turnActivity({
    messages: [request, reply],
    openQuestions: [],
    classifierWaiting: null,
    classifierTurn: null,
    running,
  })[0]!;
}

/**
 * A turn whose one call streams `args` as the reducer folds Pi's deltas (each part carries the
 * scan of the one before), lands them, saves `paths`, and starts again.
 */
function createScriptedTurn(
  toolName: string,
  args: NonNullable<HelmToolPart["args"]>,
  paths: readonly string[],
  deltaMs: number,
): () => ActivityTurn {
  const text = JSON.stringify(args);
  const saving = Math.round(SAVING_MS / deltaMs);
  const saved = Math.round(SAVED_MS / deltaMs);
  const start = (): HelmToolPart => ({
    kind: "tool",
    key: "story-reply:0",
    toolCallId: "story-call",
    toolName,
    status: "pending",
    argsText: "",
  });
  let part = start();
  let step = 0;
  let after = 0;
  const [turn, setTurn] = createSignal(turnOf(part, true));
  const timer = setInterval(() => {
    if (part.argsText.length < text.length) {
      step += 1;
      const argsText = text.slice(0, part.argsText.length + deltaSize(step));
      const next: HelmToolPart = { ...part, argsText };
      carryStreamedArgs(part, next, argsText.slice(part.argsText.length));
      part = next;
      setTurn(turnOf(part, true));
      return;
    }
    after += 1;
    if (after === 1) {
      part = { ...part, status: "running", args };
      setTurn(turnOf(part, true));
    } else if (after === saving) {
      part = { ...part, status: "completed", result: savedResult(toolName, paths) };
      setTurn(turnOf(part, false));
    } else if (after === saving + saved) {
      part = start();
      step = 0;
      after = 0;
      setTurn(turnOf(part, true));
    }
  }, deltaMs);
  onCleanup(() => clearInterval(timer));
  return turn;
}

/** The turn's steps as the activity panel lists them, on the rail. */
function ScriptedTurn(props: {
  readonly toolName: string;
  readonly args: NonNullable<HelmToolPart["args"]>;
  readonly paths: readonly string[];
  /** Milliseconds between two deltas; `DELTA_MS` by default. */
  readonly deltaMs?: number;
}): JSX.Element {
  const turn = createScriptedTurn(
    props.toolName,
    props.args,
    props.paths,
    props.deltaMs ?? DELTA_MS,
  );
  return (
    <PanelHighlighterContext value={storyHighlighter}>
      <Panel>
        <div class="py-3">
          <ActivityList
            entries={turn().entries}
            rail
            folded={false}
            consent={false}
            live={turn().live}
          />
        </div>
      </Panel>
    </PanelHighlighterContext>
  );
}

const BOARD_TSX = `import { createSignal, For } from "solid-js";

import { initialBoard, legalMoves, type Square } from "../chess";

const FILES = ["a", "b", "c", "d", "e", "f", "g", "h"];

/** The board: eight ranks of squares, the selected piece's moves marked. */
export default function Board() {
  const [board, setBoard] = createSignal(initialBoard());
  const [selected, setSelected] = createSignal<Square | null>(null);
  const moves = () => {
    const from = selected();
    return from === null ? [] : legalMoves(board(), from);
  };
  const label = (square: Square) =>
    \`\${FILES[square.file]}\${square.rank + 1}: \${
      square.piece ?? "empty"
    }\`;
  /* A click selects a piece, or moves the selected one
     to a marked square. */
  const pick = (square: Square) => {
    const from = selected();
    if (from !== null && moves().some((to) => to.index === square.index)) {
      setBoard((current) => current.move(from, square));
      setSelected(null);
    } else setSelected(square.piece === null ? null : square);
  };
  return (
    <main class="board-page">
      <h1>Chess</h1>
      <div class="board" role="grid" aria-label="Chess board">
        <For each={board().ranks}>
          {(rank) => (
            <div class="rank" role="row">
              <For each={rank}>
                {(square) => (
                  <button
                    type="button"
                    class={\`square \${square.light ? "light" : "dark"}\`}
                    classList={{ marked: moves().some((to) => to.index === square.index) }}
                    aria-label={label(square)}
                    onClick={() => pick(square)}
                  >
                    {square.piece}
                  </button>
                )}
              </For>
            </div>
          )}
        </For>
      </div>
      <button type="button" class="reset" onClick={() => setBoard(initialBoard())}>
        Reset
      </button>
    </main>
  );
}
`;

export const StreamingWrite: StoryObj = {
  render: () => (
    <ScriptedTurn
      toolName="source_edit"
      args={{
        metadata: { title: "Build the chess board", description: "Board, moves and reset" },
        files: [
          { kind: "write", path: "src/routes/index.tsx", source: BOARD_TSX },
          { kind: "write", path: "src/app.css", source: BOARD_CSS },
        ],
      }}
      paths={["src/routes/index.tsx", "src/app.css"]}
    />
  ),
};

export const StreamingReplace: StoryObj = {
  render: () => (
    <ScriptedTurn
      toolName="source_edit"
      args={{
        metadata: { title: "Mark the last move" },
        files: [
          {
            kind: "replace",
            path: "src/routes/index.tsx",
            replacements: [
              {
                oldText: "  const [selected, setSelected] = createSignal<Square | null>(null);\n",
                newText:
                  "  const [selected, setSelected] = createSignal<Square | null>(null);\n  const [last, setLast] = createSignal<readonly [Square, Square] | null>(null);\n",
              },
              {
                oldText:
                  "      setBoard((current) => current.move(from, square));\n      setSelected(null);",
                newText:
                  "      setBoard((current) => current.move(from, square));\n      setLast([from, square]);\n      setSelected(null);",
              },
              {
                oldText: "classList={{ marked: moves().some((to) => to.index === square.index) }}",
                newText:
                  "classList={{\n  marked: moves().some((to) => to.index === square.index),\n  last: last()?.some((end) => end.index === square.index) === true,\n}}",
              },
            ],
          },
          {
            kind: "replace",
            path: "src/app.css",
            replacements: [
              {
                oldText: ".square.marked {",
                newText: ".square.last { background: var(--last-move); }\n.square.marked {",
              },
            ],
          },
          { kind: "delete", path: "src/routes/old-board.tsx" },
        ],
      }}
      paths={["src/routes/index.tsx", "src/app.css", "src/routes/old-board.tsx"]}
    />
  ),
};

const PATCH = [
  "*** Begin Patch",
  "*** Update File: src/routes/index.tsx",
  "*** Move to: src/routes/board.tsx",
  "@@ export default function Board() {",
  "   const [board, setBoard] = createSignal(initialBoard());",
  "   const [selected, setSelected] = createSignal<Square | null>(null);",
  '+  const [turn, setTurn] = createSignal<"white" | "black">("white");',
  "@@ const pick = (square: Square) => {",
  "     if (from !== null && moves().some((to) => to.index === square.index)) {",
  "       setBoard((current) => current.move(from, square));",
  "-      setSelected(null);",
  "+      setSelected(null);",
  '+      setTurn((side) => (side === "white" ? "black" : "white"));',
  "*** Add File: src/components/turn-banner.tsx",
  '+import type { JSX } from "solid-js";',
  "+",
  "+/** Whose move it is, over the board. */",
  '+export function TurnBanner(props: { readonly side: "white" | "black" }): JSX.Element {',
  '+  const text = () => `${props.side === "white" ? "White" : "Black"} to move`;',
  "+  return (",
  '+    <p class="turn-banner" data-side={props.side}>',
  "+      {text()}",
  "+    </p>",
  "+  );",
  "+}",
  "*** Delete File: src/routes/old-board.tsx",
  "*** End Patch",
].join("\n");

export const StreamingPatch: StoryObj = {
  render: () => (
    <ScriptedTurn
      toolName="apply_patch"
      args={{ metadata: { title: "Show whose move it is" }, patch: PATCH }}
      paths={["src/routes/board.tsx", "src/components/turn-banner.tsx", "src/routes/old-board.tsx"]}
    />
  ),
};

export const StreamingApplicationWrite: StoryObj = {
  render: () => (
    <ScriptedTurn
      toolName="application_write"
      // Short operations: slower deltas, so each sentence and merge can be watched.
      deltaMs={160}
      args={{
        operations: [
          {
            kind: "assembly.create",
            blueprint: "CRUD",
            params: { collection: "recipe", fields: ["title", "minutes", "notes"] },
          },
          { kind: "collection.field.add", collection: "recipe", fields: [{ name: "servings" }] },
          { kind: "jsx.content.set", file: "src/routes/index.tsx", path: [0, 1], value: "Recipes" },
          { kind: "jsx.property.set", file: "src/routes/index.tsx", path: [0, 2], name: "class" },
          { kind: "jsx.remove", file: "src/routes/index.tsx", path: [0, 3] },
          { kind: "page.reorder", order: ["/", "/recipes"] },
          { kind: "page.reorder", order: ["/recipes", "/"] },
          { kind: "app.update", name: "Cookbook" },
        ],
      }}
      paths={[]}
    />
  ),
};
