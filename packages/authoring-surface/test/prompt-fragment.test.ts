import { expect, test } from "vitest";

import { promptFragmentContextV1, renderPromptSections } from "../src/prompt-fragment.js";
import { PROMPT_FRAGMENTS } from "../src/prompt-fragments.gen.js";

test("a tool condition refuses when its caller supplies no roster, and reads an empty one", () => {
  const { tools: _roster, ...withoutRoster } = promptFragmentContextV1("project", new Set(), true);
  expect(() => renderPromptSections(PROMPT_FRAGMENTS, ["core:tools"], withoutRoster)).toThrow(
    "prompt fragment core:tools reads the tool roster, which its caller does not supply",
  );
  const [tools] = renderPromptSections(
    PROMPT_FRAGMENTS,
    ["core:tools"],
    promptFragmentContextV1("project", new Set(), true),
  );
  expect(tools?.text).toContain("Use only your declared tools");
});

test("a section the order names and the table lacks throws", () => {
  const { "core:tools": _removed, ...table } = PROMPT_FRAGMENTS;
  expect(() =>
    renderPromptSections(
      table,
      ["core:tools"],
      promptFragmentContextV1("project", new Set(), true),
    ),
  ).toThrow("prompt section core:tools is not in the table");
});
