// `update_plan`'s details (`plan-tool.ts`): what a call sets, and the exact decode Helm reads it with.
import { describe, expect, test } from "vitest";

import {
  ownPlanDetailsV1,
  planDetailsOfV1,
  PLAN_TITLE_MAX_CHARS,
  type PlanDetailsV1,
} from "../src/plan-tool";

const TODOS = [
  { content: "Add the order page", activeForm: "Adding the order page", status: "completed" },
  { content: "Link it from home", status: "in_progress" },
];

describe("update_plan details", () => {
  test("carry the call's title and its tasks, and decode back exactly", () => {
    const details = planDetailsOfV1({ title: "Order page", todos: TODOS });
    expect(details).toEqual({
      revision: 2,
      title: "Order page",
      tasks: [
        {
          id: "0",
          text: "Add the order page",
          activeText: "Adding the order page",
          status: "completed",
        },
        { id: "1", text: "Link it from home", status: "in_progress" },
      ],
    });
    expect(ownPlanDetailsV1(details)).toEqual(details);
  });

  test("the decode refuses a missing, empty or overlong title and the earlier revision", () => {
    const good = planDetailsOfV1({ title: "Order page", todos: TODOS }) as PlanDetailsV1;
    const { title: _title, ...untitled } = good;
    for (const [value, reason] of [
      [untitled, "title is missing"],
      [{ ...good, title: "" }, "title must be a string"],
      [{ ...good, title: "x".repeat(PLAN_TITLE_MAX_CHARS + 1) }, "title must be a string"],
      [{ ...good, revision: 1 }, "revision must be 2"],
    ] as const)
      expect(() => ownPlanDetailsV1(value)).toThrow(reason);
    expect(ownPlanDetailsV1({ ...good, title: "x".repeat(PLAN_TITLE_MAX_CHARS) })).toMatchObject({
      title: "x".repeat(PLAN_TITLE_MAX_CHARS),
    });
  });
});
