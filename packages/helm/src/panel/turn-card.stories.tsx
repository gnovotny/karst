// A turn's card as Helm's chat shows it (`@karst/chat/transcript`): the outcome icon, the plan's
// progress as the header, the step summary under it and the plan's tasks inside the card.
import type { PlanTaskStatusV1 } from "@karst/authoring-surface/plan-tool";
import type { JsonValue } from "@karst/chat/protocol";
import type {
  HelmAssistantMessage,
  HelmMessage,
  HelmPart,
  HelmToolPart,
  HelmUserMessage,
} from "@karst/chat/state";
import { Transcript } from "@karst/chat/transcript";
import { createSignal, onCleanup } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { Meta, StoryObj } from "storybook-solidjs-vite";

const meta = { title: "Helm/Turn card" } satisfies Meta;

export default meta;

type Story = StoryObj<typeof meta>;

// Close to now, so a live turn's elapsed time reads about a minute.
let clock = Date.now() - 60_000;
let calls = 0;

type PartSpec = (key: string, index: number) => HelmPart;

function user(key: string, text: string): HelmUserMessage {
  return {
    role: "user",
    key,
    timestamp: (clock += 1_000),
    parts: [{ kind: "text", key: `${key}:0`, text, final: true }],
  };
}

function assistant(
  key: string,
  parts: readonly PartSpec[],
  stopReason: HelmAssistantMessage["stopReason"] = "toolUse",
): HelmAssistantMessage {
  return {
    role: "assistant",
    key,
    timestamp: (clock += 1_000),
    parts: parts.map((spec, index) => spec(key, index)),
    provider: "story",
    model: "story",
    stopReason,
  };
}

function text(value: string): PartSpec {
  return (key, index) => ({ kind: "text", key: `${key}:${index}`, text: value, final: true });
}

function tool(toolName: string, fields: Partial<Omit<HelmToolPart, "kind" | "key">>): PartSpec {
  calls += 1;
  const call = {
    toolCallId: `call-${String(calls)}`,
    toolName,
    status: "completed" as const,
    argsText: fields.args === undefined ? "" : JSON.stringify(fields.args),
    ...fields,
  };
  return (key, index) => ({ kind: "tool", key: `${key}:${index}`, ...call });
}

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

/** An MCP tool result as the Karst Pi extension hands it to Helm. */
function mcp(toolName: string, value: { readonly [key: string]: JsonValue }): JsonValue {
  const content = [{ type: "text", text: JSON.stringify(value) }];
  return { content, details: { mcpTool: toolName, result: { content, structuredContent: value } } };
}

/** A `source_edit` with `status` ("saved", or "drafted" with a diagnostic: the gate refused it). */
function edit(path: string, status: "saved" | "drafted" = "saved"): PartSpec {
  return tool("source_edit", {
    args: {},
    result: mcp("source_edit", {
      revision: 1,
      target: { kind: "project" },
      basis,
      status,
      draft: { generation: 1, dirty: status !== "saved", invalidated: false },
      diagnostics:
        status === "saved"
          ? []
          : [{ code: "KST_PARSE_ERROR", fault: "user", message: "KST_PARSE_ERROR: problem" }],
      paths: [path],
      ...(status === "saved" ? { savedBasis: basis } : {}),
    }),
  });
}

function read(path: string, status: "completed" | "running" = "completed"): PartSpec {
  return tool("source_read", {
    status,
    args: { selections: [{ path }] },
    ...(status === "running"
      ? {}
      : {
          result: mcp("source_read", {
            revision: 1,
            outcome: "read",
            target: { kind: "project" },
            basis,
            draftBasis: basis,
            draft: { generation: 1, dirty: false, invalidated: false },
            diagnostics: [],
            nextCursor: null,
            rows: [
              {
                path,
                contentHash: "h",
                startLine: 1,
                lineCount: 1,
                totalLines: 1,
                continues: false,
                text: "x",
              },
            ],
          }),
        }),
  });
}

const PLAN_TITLE = "Employee assignment and contact filter";
const TASKS = [
  "Add employee assignment to properties",
  "Add an employee filter to contacts",
  "Check both pages in the browser",
];

/** A completed `update_plan` call that set `statuses`, as the extension returns it. */
function plan(...statuses: PlanTaskStatusV1[]): PartSpec {
  const tasks = statuses.map((status, index) => ({
    id: String(index),
    text: TASKS[index]!,
    ...(index === 1 ? { activeText: "Adding an employee filter to contacts" } : {}),
    status,
  }));
  return tool("update_plan", {
    args: {
      title: PLAN_TITLE,
      todos: tasks.map((task) => ({ content: task.text, status: task.status })),
    },
    result: {
      content: [{ type: "text", text: "Plan updated." }],
      details: { revision: 2, title: PLAN_TITLE, tasks },
    },
  });
}

/** Helm's log column: the transcript at Helm's width, on Helm's surface. */
function Log(props: {
  readonly messages: () => readonly HelmMessage[];
  readonly running?: () => boolean;
}): JSX.Element {
  return (
    <div
      data-helm=""
      class="flex flex-col gap-3 bg-sidebar px-3 py-2 font-sans text-sidebar-foreground"
      style={{ width: "440px" }}
    >
      <Transcript messages={props.messages()} running={props.running?.() ?? false} />
    </div>
  );
}

/** A turn that runs, then ends after `ms`, so its tasks stay open as a just-finished turn's do. */
function Ending(props: {
  readonly live: readonly HelmMessage[];
  readonly ended: readonly HelmMessage[];
}): JSX.Element {
  const [done, setDone] = createSignal(false, { ownedWrite: true });
  const timer = setTimeout(() => setDone(true), 50);
  onCleanup(() => clearTimeout(timer));
  return <Log messages={() => (done() ? props.ended : props.live)} running={() => !done()} />;
}

/** The plan is set, nothing done: 0/3, the first task in the header while it runs. */
export const Pending: Story = {
  render: () => (
    <Log
      messages={() => [
        user("u1", "Assign employees to properties and filter contacts by employee."),
        assistant("a1", [plan("pending", "pending", "pending")]),
      ]}
      running={() => true}
    />
  ),
};

/** A live turn on task 2: the header names the active task; the running read is the subline. */
export const Active: Story = {
  render: () => (
    <Log
      messages={() => [
        user("u1", "Assign employees to properties and filter contacts by employee."),
        assistant("a1", [plan("in_progress", "pending", "pending")]),
        assistant("a2", [edit("src/routes/properties/[id].tsx"), edit("src/routes/index.tsx")]),
        assistant("a3", [plan("completed", "in_progress", "pending")]),
        assistant("a4", [read("src/routes/contacts.tsx", "running")]),
      ]}
      running={() => true}
    />
  ),
};

const finished: readonly HelmMessage[] = [
  user("u1", "Assign employees to properties and filter contacts by employee."),
  assistant("a1", [plan("in_progress", "pending", "pending")]),
  assistant("a2", [edit("src/routes/properties/[id].tsx"), edit("src/routes/index.tsx")]),
  assistant("a3", [plan("completed", "in_progress", "pending"), read("src/routes/contacts.tsx")]),
  assistant("a4", [edit("src/routes/contacts.tsx")]),
  assistant("a5", [plan("completed", "completed", "completed")]),
  assistant("a6", [text("Properties now take an employee, and contacts filter by one.")], "stop"),
];

/** The turn just ended with every task done: the tasks stay open, the icon is the turn's. */
export const Done: Story = {
  render: () => <Ending live={finished.slice(0, -1)} ended={finished} />,
};

/** A finished turn opened later: the tasks start folded; the header is the plan's title and 3/3. */
export const Collapsed: Story = {
  render: () => <Log messages={() => finished} />,
};

/** The person stopped the turn on task 2: the stop icon, the task never shown as running. */
export const Stopped: Story = {
  render: () => (
    <Ending
      live={finished.slice(0, 4)}
      ended={[...finished.slice(0, 4), assistant("a9", [], "aborted")]}
    />
  ),
};

/** Every task ticked, but a save the gate refused: the warning icon, whatever the plan says. */
export const TickedButRefused: Story = {
  name: "Ticked but refused",
  render: () => (
    <Log
      messages={() => [
        user("u1", "Assign employees to properties."),
        assistant("a1", [plan("in_progress")]),
        assistant("a2", [edit("src/routes/properties/[id].tsx", "drafted")]),
        assistant("a3", [plan("completed")]),
        assistant("a4", [text("Done.")], "stop"),
      ]}
    />
  ),
};

/** A turn that set no plan: the open tasks the previous turn's plan left, under "Carried over". */
export const CarriedOver: Story = {
  render: () => (
    <Log
      messages={() => [
        user("u1", "Assign employees to properties and filter contacts by employee."),
        assistant("a1", [
          plan("completed", "in_progress", "pending"),
          edit("src/routes/index.tsx"),
        ]),
        assistant("a2", [text("Which contacts page should filter first?")], "stop"),
        user("u2", "The main one."),
        assistant("a3", [read("src/routes/contacts.tsx")]),
        assistant("a4", [text("The main contacts page is src/routes/contacts.tsx.")], "stop"),
      ]}
    />
  ),
};

/** A turn with no plan: the card as before, the step summary as its title. */
export const NoPlan: Story = {
  render: () => (
    <Log
      messages={() => [
        user("u1", "Rename the contacts heading."),
        assistant("a1", [read("src/routes/contacts.tsx")]),
        assistant("a2", [edit("src/routes/contacts.tsx")]),
        assistant("a3", [text("The heading now reads Contacts.")], "stop"),
      ]}
    />
  ),
};

const DROPPED = "Connection error.: EIO: i/o error (Error: Hyper: channel closed)";
const OVERLOADED = '529 {"type":"error","error":{"type":"overloaded_error"}}';

/** A failed model request; `attempt` when Pi scheduled a retry after it. */
function failed(key: string, errorMessage: string, attempt?: number): HelmAssistantMessage {
  return {
    ...assistant(key, [], "error"),
    errorMessage,
    ...(attempt === undefined ? {} : { retry: { attempt, maxAttempts: 3, delayMs: 2000 } }),
  };
}

/** The connection dropped and Pi waits to retry: a neutral line, nothing red. */
export const Retrying: Story = {
  render: () => (
    <Log
      messages={() => [
        user("u1", "Rename the contacts heading."),
        assistant("a1", [read("src/routes/contacts.tsx")]),
        failed("a2", DROPPED, 1),
      ]}
      running={() => true}
    />
  ),
};

/** Pi's retry worked: one muted line in the turn, which reads done. */
export const Retried: Story = {
  render: () => (
    <Log
      messages={() => [
        user("u1", "Rename the contacts heading."),
        assistant("a1", [read("src/routes/contacts.tsx")]),
        failed("a2", DROPPED, 1),
        assistant("a3", [edit("src/routes/contacts.tsx")]),
        assistant("a4", [text("The heading now reads Contacts.")], "stop"),
      ]}
    />
  ),
};

/** Every retry failed: one red line after all attempts, Pi's text under Details. */
export const FailedAfterRetries: Story = {
  name: "Failed after retries",
  render: () => (
    <Log
      messages={() => [
        user("u1", "Rename the contacts heading."),
        failed("a1", OVERLOADED, 1),
        failed("a2", OVERLOADED, 2),
        failed("a3", OVERLOADED, 3),
        failed("a4", OVERLOADED),
      ]}
    />
  ),
};
