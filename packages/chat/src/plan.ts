// The agent's plan and its automatic continuations, read without the DOM: pure, so the activity
// model, the transcript and the service's continuation decision share one decode per message.
import {
  ownPlanDetailsV1,
  UPDATE_PLAN_TOOL_NAME,
  type PlanDetailsV1,
} from "@karst/authoring-surface/plan-tool";

import {
  HELM_CONTINUATION_CUSTOM_TYPE,
  ownHelmContinuationDetailsV1,
  type HelmContinuationDetailsV1,
} from "./protocol";
import type { HelmMessage, HelmToolCall } from "./state";
import { detailsOf } from "./tool-result";

// Reducer parts and messages are immutable, so one strict decode per object serves every reader.
const decodedPlans = new WeakMap<HelmToolCall, PlanDetailsV1 | null>();

/**
 * The plan an `update_plan` call set: its completed result's decoded `details`. Null for any other
 * call, one without a final result, a failed one (Pi's validation or the bridge refused it) and one
 * whose details fail `ownPlanDetailsV1`, so that call stays an ordinary row.
 */
export function planOfCall(part: HelmToolCall): PlanDetailsV1 | null {
  if (part.toolName !== UPDATE_PLAN_TOOL_NAME || part.status !== "completed") return null;
  let plan = decodedPlans.get(part);
  if (plan === undefined) {
    try {
      plan = ownPlanDetailsV1(detailsOf(part));
    } catch {
      plan = null;
    }
    decodedPlans.set(part, plan);
  }
  return plan;
}

/**
 * A plan call that leaves a turn's rows: one whose plan decoded, or one still pending or running,
 * whose list shows once its result lands. A failed call, or one whose result fails the decode, stays
 * an ordinary row.
 */
export function isPlanCall(part: HelmToolCall): boolean {
  return (
    part.toolName === UPDATE_PLAN_TOOL_NAME &&
    (part.status === "pending" || part.status === "running" || planOfCall(part) !== null)
  );
}

/** The last `update_plan` call among `messages` whose plan decoded, with that plan, or null. */
export function lastPlanCallOf(
  messages: readonly HelmMessage[],
): { readonly toolCallId: string; readonly plan: PlanDetailsV1 } | null {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!;
    if (message.role !== "assistant") continue;
    for (let at = message.parts.length - 1; at >= 0; at -= 1) {
      const part = message.parts[at]!;
      if (part.kind !== "tool") continue;
      const plan = planOfCall(part);
      if (plan !== null) return { toolCallId: part.toolCallId, plan };
    }
  }
  return null;
}

/** The plan in effect after `messages`: the last plan an `update_plan` call among them set, or null. */
export function lastPlanOf(messages: readonly HelmMessage[]): PlanDetailsV1 | null {
  return lastPlanCallOf(messages)?.plan ?? null;
}

/**
 * A task as a turn shows it. `active`: in progress while the turn runs; a task an ended turn left
 * in progress is `pending`, never shown as running.
 */
export type PlanItemState = "pending" | "active" | "done";

export interface PlanItem {
  /** The task's id, its list position: the key a list uses. */
  readonly id: string;
  /** The task's text, or its active text while it is active. */
  readonly label: string;
  readonly state: PlanItemState;
}

/**
 * The plan a turn shows (`ActivityTurn.plan`). It heads the turn's card but never sets the card's
 * icon or the step summary (`ActivityTurn.title`).
 */
export interface TurnPlan {
  /** `plan:<toolCallId>` of the call that set it, or `carried:<toolCallId>` for carried tasks. */
  readonly key: string;
  /** The plan's title: the request's work in a few words. */
  readonly title: string;
  readonly items: readonly PlanItem[];
  readonly done: number;
  readonly total: number;
  /** The tasks the previous turn's plan left open: this turn set no plan of its own. */
  readonly carried: boolean;
  /** The active task, while the turn runs. */
  readonly active: PlanItem | undefined;
}

type TaskStatus = PlanDetailsV1["tasks"][number]["status"];

/**
 * How each task status shows under a reading of the plan, `null` meaning the task is left out:
 * `live` while the turn that set it runs, `ended` once it has ended (a task left in progress is
 * never shown as running), `carried` in a later turn that set none (finished tasks drop, and an
 * unfinished one waits until this turn takes it up).
 */
const STATE_BY_READING: Readonly<
  Record<"live" | "ended" | "carried", Readonly<Record<TaskStatus, PlanItemState | null>>>
> = {
  live: { pending: "pending", in_progress: "active", completed: "done" },
  ended: { pending: "pending", in_progress: "pending", completed: "done" },
  carried: { pending: "pending", in_progress: "pending", completed: null },
};

/** One pass over the tasks: the rows the reading keeps, with the tallies the card heads them with. */
function readPlan(
  key: string,
  plan: PlanDetailsV1,
  reading: keyof typeof STATE_BY_READING,
): TurnPlan {
  const table = STATE_BY_READING[reading];
  const items: PlanItem[] = [];
  let done = 0;
  let active: PlanItem | undefined;
  for (const task of plan.tasks) {
    const state = table[task.status];
    if (state === null) continue;
    // An active task reads as what it is doing now, when it says.
    const item: PlanItem = {
      id: task.id,
      state,
      label: (state === "active" && task.activeText) || task.text,
    };
    items.push(item);
    if (state === "done") done += 1;
    active ??= state === "active" ? item : undefined;
  }
  return {
    key,
    title: plan.title,
    items,
    done,
    total: items.length,
    carried: reading === "carried",
    active,
  };
}

/** The plan a turn set itself, as it shows while the turn runs (`live`) or after it ended. */
export function turnPlanOf(toolCallId: string, plan: PlanDetailsV1, live: boolean): TurnPlan {
  return readPlan(`plan:${toolCallId}`, plan, live ? "live" : "ended");
}

/**
 * The open tasks of the previous turn's plan, carried into a turn that set none. Null when no task
 * is open.
 */
export function carriedPlanOf(toolCallId: string, plan: PlanDetailsV1): TurnPlan | null {
  const carried = readPlan(`carried:${toolCallId}`, plan, "carried");
  return carried.total === 0 ? null : carried;
}

/**
 * The header of a turn card that shows a plan: the active task while one runs, "Carried over" for
 * carried tasks, else the plan's title.
 */
export function planHeading(plan: TurnPlan): string {
  if (plan.active !== undefined) return plan.active.label;
  if (plan.carried) return "Carried over";
  return plan.title;
}

const decodedContinuations = new WeakMap<HelmMessage, HelmContinuationDetailsV1 | null>();

/** The details a `karst-continuation` custom message carries, or undefined when absent or malformed. */
export function continuationDetails(message: HelmMessage): HelmContinuationDetailsV1 | undefined {
  if (
    message.role !== "custom" ||
    message.customType !== HELM_CONTINUATION_CUSTOM_TYPE ||
    message.details === undefined
  )
    return undefined;
  let details = decodedContinuations.get(message);
  if (details === undefined) {
    try {
      details = ownHelmContinuationDetailsV1(message.details);
    } catch {
      details = null;
    }
    decodedContinuations.set(message, details);
  }
  return details ?? undefined;
}

const CONTINUATION_REASONS: Readonly<Record<HelmContinuationDetailsV1["kind"], string>> = {
  plan: "The plan still had open tasks.",
  "next-step": "The agent stopped before the next step it named.",
  "home-page": "/ still showed the starter page.",
  unfinished: "The agent said the request was not finished.",
  "stopped-call": "Karst stopped a garbled tool call.",
};

/** The transcript's line for a continuation record, from its details alone (never its model text). */
export function continuationRow(details: HelmContinuationDetailsV1): string {
  const reason = CONTINUATION_REASONS[details.kind];
  return `Automatic continuation, ${String(details.count)} of ${String(details.limit)}. ${reason}`;
}
