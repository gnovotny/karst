/**
 * `update_plan`: the product agent's plan, a Pi-local helper the Karst Pi extension registers
 * beside `load_tools` (no MCP round trip, no grant, no project effect). Every call carries a title and
 * the whole task list in `TodoWrite`'s shape, so the plan in effect is the last call's result: a reload, a fork or a
 * tree move needs nothing but the branch's own tool results. Helm reads a turn's plan from that
 * result's `details` ({@link ownPlanDetailsV1}). The project role has it; a program conversation
 * does not ({@link planToolGrantedV1}).
 */
import type { AgentPromptRoleV1 } from "./agent-prompt-fragments";
import type { AdvertisedToolSpecV1 } from "./final-authoring-surface";
import { fieldText, toolDescription } from "./prompt-fragment";

export const UPDATE_PLAN_TOOL_NAME = "update_plan";

/** The most tasks of one plan. */
export const PLAN_TASK_LIMIT = 12;
/** The most characters of a task's text and of its active text. */
export const PLAN_TEXT_MAX_CHARS = 200;
/** The most characters of a plan's title: a chat name's bound (`CHAT_TITLE_MAX`). */
export const PLAN_TITLE_MAX_CHARS = 60;

export const PLAN_TASK_STATUSES = Object.freeze(["pending", "in_progress", "completed"] as const);
export type PlanTaskStatusV1 = (typeof PLAN_TASK_STATUSES)[number];

export interface PlanTaskV1 {
  /** The task's position in the list, as a string: the key a row list uses. */
  readonly id: string;
  readonly text: string;
  /** The present-tense form shown while the task runs ("Running the tests"). */
  readonly activeText?: string;
  readonly status: PlanTaskStatusV1;
}

/** `details` of an `update_plan` result: the whole plan the call set. */
export interface PlanDetailsV1 {
  readonly revision: 2;
  /** The request's work in a few words: a finished turn card's title and a new chat's name. */
  readonly title: string;
  readonly tasks: readonly PlanTaskV1[];
}

/** Whether a conversation of `role` gets `update_plan`: the project role does, a program chat does not. */
export function planToolGrantedV1(role: AgentPromptRoleV1): boolean {
  return role === "project";
}

/** The spec the Pi extension declares: description and fields from `prompts/tools.md` and `fields.md`. */
export function updatePlanSpecV1(): AdvertisedToolSpecV1 {
  const text = Object.freeze({ type: "string", minLength: 1, maxLength: PLAN_TEXT_MAX_CHARS });
  return Object.freeze({
    name: UPDATE_PLAN_TOOL_NAME,
    description: toolDescription(UPDATE_PLAN_TOOL_NAME),
    inputSchema: Object.freeze({
      type: "object",
      additionalProperties: false,
      required: Object.freeze(["title", "todos"]),
      properties: Object.freeze({
        title: Object.freeze({
          type: "string",
          minLength: 1,
          maxLength: PLAN_TITLE_MAX_CHARS,
          description: fieldText("update-plan-title"),
        }),
        todos: Object.freeze({
          type: "array",
          minItems: 1,
          maxItems: PLAN_TASK_LIMIT,
          description: fieldText("update-plan-todos"),
          items: Object.freeze({
            type: "object",
            additionalProperties: false,
            required: Object.freeze(["content", "status"]),
            properties: Object.freeze({
              content: Object.freeze({ ...text, description: fieldText("update-plan-content") }),
              activeForm: Object.freeze({
                ...text,
                description: fieldText("update-plan-active-form"),
              }),
              status: Object.freeze({
                type: "string",
                enum: PLAN_TASK_STATUSES,
                description: fieldText("update-plan-status"),
              }),
            }),
          }),
        }),
      }),
    }),
  });
}

/**
 * The plan validated arguments set, or a refusal text for the one bound a JSON schema cannot state:
 * at most one task `in_progress`. Pi's schema validation has already held every other bound.
 */
export function planDetailsOfV1(
  args: Readonly<Record<string, unknown>>,
): PlanDetailsV1 | { readonly refused: string } {
  const todos = args.todos as readonly Readonly<Record<string, unknown>>[];
  const running = todos.filter((todo) => todo.status === "in_progress").length;
  if (running > 1)
    return {
      refused: `update_plan: ${String(running)} tasks are in_progress; mark at most one task in_progress.`,
    };
  return Object.freeze({
    revision: 2,
    title: args.title as string,
    tasks: Object.freeze(
      todos.map((todo, index) =>
        Object.freeze({
          id: String(index),
          text: todo.content as string,
          ...(typeof todo.activeForm === "string" ? { activeText: todo.activeForm } : {}),
          status: todo.status as PlanTaskStatusV1,
        }),
      ),
    ),
  });
}

/** The text the model reads back: a count, since it already holds the list it sent. */
export function planResultTextV1(details: PlanDetailsV1): string {
  const done = details.tasks.filter((task) => task.status === "completed").length;
  return `Plan updated: ${String(done)} of ${String(details.tasks.length)} done.`;
}

function fail(path: string, reason: string): never {
  throw new TypeError(`${path} ${reason}`);
}

function boundedText(value: unknown, path: string, max = PLAN_TEXT_MAX_CHARS): string {
  if (typeof value !== "string" || value.length === 0 || value.length > max)
    fail(path, `must be a string of 1 to ${String(max)} characters`);
  return value;
}

function exactKeys(
  value: unknown,
  path: string,
  required: readonly string[],
  optional: readonly string[],
): Readonly<Record<string, unknown>> {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    fail(path, "must be an object");
  const record = value as Readonly<Record<string, unknown>>;
  for (const key of required) if (!Object.hasOwn(record, key)) fail(`${path}.${key}`, "is missing");
  for (const key of Object.keys(record))
    if (!required.includes(key) && !optional.includes(key)) fail(`${path}.${key}`, "is unknown");
  return record;
}

/**
 * Exact decode of an `update_plan` result's `details`: what {@link planDetailsOfV1} builds and no
 * more. A result that fails it is not a plan, and Helm keeps its call as an ordinary row.
 */
export function ownPlanDetailsV1(value: unknown): PlanDetailsV1 {
  const at = "update_plan details";
  const source = exactKeys(value, at, ["revision", "title", "tasks"], []);
  if (source.revision !== 2) fail(`${at}.revision`, "must be 2");
  const title = boundedText(source.title, `${at}.title`, PLAN_TITLE_MAX_CHARS);
  const tasks = source.tasks;
  if (!Array.isArray(tasks) || tasks.length === 0 || tasks.length > PLAN_TASK_LIMIT)
    fail(`${at}.tasks`, `must hold 1 to ${String(PLAN_TASK_LIMIT)} tasks`);
  let running = 0;
  const owned = tasks.map((task: unknown, index): PlanTaskV1 => {
    const path = `${at}.tasks[${String(index)}]`;
    const item = exactKeys(task, path, ["id", "text", "status"], ["activeText"]);
    if (item.id !== String(index)) fail(`${path}.id`, "must be its position");
    const status = item.status;
    if (!PLAN_TASK_STATUSES.includes(status as PlanTaskStatusV1))
      fail(`${path}.status`, "is not a task status");
    if (status === "in_progress") running += 1;
    return Object.freeze({
      id: item.id,
      text: boundedText(item.text, `${path}.text`),
      ...(item.activeText === undefined
        ? {}
        : { activeText: boundedText(item.activeText, `${path}.activeText`) }),
      status: status as PlanTaskStatusV1,
    });
  });
  if (running > 1) fail(`${at}.tasks`, "has more than one task in_progress");
  return Object.freeze({ revision: 2, title, tasks: Object.freeze(owned) });
}
