// load_tools offers only what the grant holds: a group with no granted member is absent from its
// enum and description, and a partially granted group lists only its granted members.
import { expect, test } from "vitest";

import { promptFragmentContextV1 } from "../src/prompt-fragment";
import { LOAD_TOOLS_TOOL_NAME, TOOL_GROUPS, loadToolsSpecV1 } from "../src/tool-groups";

const ALL_GROUPED = TOOL_GROUPS.flatMap((group) => group.tools);
const members = (id: string) => TOOL_GROUPS.find((group) => group.id === id)?.tools ?? [];

interface LoaderSchema {
  readonly properties: {
    readonly groups: { readonly items: { readonly enum: readonly string[] } };
  };
}
const groupEnum = (granted: readonly string[]) =>
  (loadToolsSpecV1(granted)?.inputSchema as LoaderSchema | undefined)?.properties.groups.items.enum;

test("a full grant offers every group, in file order, with every member", () => {
  const spec = loadToolsSpecV1(["bash", ...ALL_GROUPED]);
  expect(groupEnum(ALL_GROUPED)).toEqual(TOOL_GROUPS.map((group) => group.id));
  for (const group of TOOL_GROUPS)
    expect(spec?.description).toContain(
      `- ${group.id}: ${group.summary} Tools: ${group.tools.join(", ")}.`,
    );
});

test("a grant without the data tools omits the data group", () => {
  const data = members("data");
  expect(data.length).toBeGreaterThan(0);
  const granted = ALL_GROUPED.filter((tool) => !data.includes(tool));
  const spec = loadToolsSpecV1(granted);
  expect(groupEnum(granted)).toEqual(
    TOOL_GROUPS.filter((group) => group.id !== "data").map((group) => group.id),
  );
  expect(spec?.description).not.toMatch(/^- data:/mu);
  for (const tool of data) expect(spec?.description).not.toContain(tool);
});

test("a partially granted group lists only its granted members", () => {
  const [kept, ...dropped] = members("history");
  expect(dropped.length).toBeGreaterThan(0);
  const spec = loadToolsSpecV1([kept!]);
  expect(groupEnum([kept!])).toEqual(["history"]);
  const line = spec?.description.split("\n").find((text) => text.startsWith("- history:"));
  expect(line).toMatch(new RegExp(`Tools: ${kept!}\\.$`, "u"));
  for (const tool of dropped) expect(spec?.description).not.toContain(tool);
});

test("a grant with no grouped tool has nothing to load", () => {
  expect(loadToolsSpecV1(["bash", "source_read"])).toBeUndefined();
});

test("a prompt's tool: conditions see load_tools exactly when a grouped tool is granted", () => {
  const tools = (granted: readonly string[]) =>
    promptFragmentContextV1("project", new Set(granted), false).tools!;
  expect(tools(["bash", "data_find"]).has(LOAD_TOOLS_TOOL_NAME)).toBe(true);
  expect(tools(["bash", "source_read"]).has(LOAD_TOOLS_TOOL_NAME)).toBe(false);
});
