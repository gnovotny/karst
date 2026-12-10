// @vitest-environment jsdom
// The misfit form's typed value for a multiple enum: ticking values makes the choice, in the
// option's listed order, and unticking them all withdraws it.
import { render } from "@solidjs/web";
import { flush } from "solid-js";
import { afterEach, expect, test } from "vitest";

import type { HistoryShapeMisfitChoiceV1 } from "@karst/authoring-surface/project-history-contract";

import { MisfitForm } from "../src/misfit-form";

type Choices = Readonly<Record<string, HistoryShapeMisfitChoiceV1>> | null;

const mounted: (() => void)[] = [];
afterEach(() => {
  for (const dispose of mounted.splice(0)) dispose();
  document.body.innerHTML = "";
});

test("a required multiple enum is set to the ticked values, in the listed order", () => {
  const misfit = {
    id: "not-null/Expense/tags",
    kind: "not-null" as const,
    entity: "Expense",
    field: "tags",
    rows: 3,
    options: [
      { action: "set-value" as const, input: "values" as const, values: ["home", "work"], rows: 3 },
      { action: "delete-rows" as const, rows: 3 },
    ],
  };
  const seen: Choices[] = [];
  const host = document.createElement("div");
  document.body.append(host);
  mounted.push(
    render(
      () => <MisfitForm misfits={[misfit]} onChoices={(choices) => seen.push(choices)} />,
      host,
    ),
  );
  flush();
  expect(host.textContent).toContain("Set to values you choose (3 rows)");
  host.querySelector<HTMLInputElement>("input[type='radio']")!.click();
  flush();
  // A set takes no text field, only a box per value.
  expect(host.querySelector("input[type='text']")).toBeNull();
  const boxes = [...host.querySelectorAll<HTMLInputElement>("input[type='checkbox']")];
  expect(boxes.map((box) => box.parentElement!.textContent)).toEqual(["home", "work"]);
  boxes[1]!.click();
  flush();
  boxes[0]!.click();
  flush();
  expect(seen.at(-1)).toEqual({ [misfit.id]: { action: "set-value", value: ["home", "work"] } });
  expect(boxes.map((box) => box.checked)).toEqual([true, true]);
  boxes[0]!.click();
  flush();
  boxes[1]!.click();
  flush();
  expect(seen.at(-1)).toBeNull();
});
