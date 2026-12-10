// @vitest-environment jsdom
// A controlled tab list passes on only the changes a person made (`tab-intent.ts`): Kobalte's own
// fallback to its first tab, reported while no event of the person's is dispatched, is dropped.
import { expect, test } from "vitest";

import { createTabIntent } from "../src/panel/tab-intent";

test("a change during a press, key or focus in the list passes; one outside any is dropped", async () => {
  const intent = createTabIntent();
  const list = document.createElement("div");
  const trigger = document.createElement("button");
  list.append(trigger);
  document.body.append(list);
  intent.ref(list);
  const changes: string[] = [];
  const onChange = intent.onChange((value) => changes.push(value));

  // Kobalte's fallback as a tab appears: no event of the person's.
  onChange("oauth");
  expect(changes).toEqual([]);

  // The trigger's own listener selects while the event reaches it.
  for (const [type, value] of [
    ["pointerdown", "replays"],
    ["click", "api-key"],
    ["keydown", "karst"],
  ] as const) {
    trigger.addEventListener(type, () => onChange(value), { once: true });
    trigger.dispatchEvent(new Event(type, { bubbles: true }));
  }
  // `focus` does not bubble; the list's capture listener still hears it first.
  trigger.addEventListener("focus", () => onChange("oauth"), { once: true });
  trigger.focus();
  // Solid reports a selection in a microtask after the handler: still the person's.
  await Promise.resolve();
  onChange("replays");
  expect(changes).toEqual(["replays", "api-key", "karst", "oauth", "replays"]);

  // After the event's task, a fallback is dropped again.
  await new Promise((resolve) => setTimeout(resolve, 0));
  onChange("chat");
  expect(changes).toEqual(["replays", "api-key", "karst", "oauth", "replays"]);
  list.remove();
});
