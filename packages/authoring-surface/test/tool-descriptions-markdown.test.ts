// Every tool description and every input field description is read from prompts/tools.md and
// prompts/fields.md. Comparing text cannot show it: a TypeScript literal equal to its section passes
// any comparison while the section goes unread, so an edit to it changes nothing. Instead each
// section's text gets a marker through the generated module, and the specs built after that must
// carry their own section's marker. Each tool group summary (prompts/tool-groups.md) gets one too,
// and load_tools' description must carry them.
import { afterAll, beforeAll, expect, test, vi } from "vitest";

import type { AdvertisedToolSpecV1 } from "../src/final-authoring-surface";

type GeneratedModule = typeof import("../src/prompt-fragments.gen");

const MARKED = ["tools", "fields"] as const;
const marker = (file: (typeof MARKED)[number], section: string) => `MARKDOWN-${file}:${section} `;
const FIELD_MARKER = /^MARKDOWN-fields:([a-z0-9-]+) /u;
const groupMarker = (group: string) => `MARKDOWN-tool-groups:${group} `;

let specs: readonly AdvertisedToolSpecV1[] = [];
let sections: Record<(typeof MARKED)[number], readonly string[]> = { tools: [], fields: [] };
let groups: GeneratedModule["TOOL_GROUPS"] = [];
let modelParameters: (inputSchema: object) => object = () => ({});

beforeAll(async () => {
  vi.resetModules();
  vi.doMock("../src/prompt-fragments.gen", async (importOriginal) => {
    const original = await importOriginal<GeneratedModule>();
    const marked = Object.fromEntries(
      Object.entries(original.PROMPT_FRAGMENTS).map(([name, paragraphs]) => {
        const [file, section] = name.split(":") as [string, string | undefined];
        const tagged = MARKED.find((candidate) => candidate === file);
        return [
          name,
          tagged === undefined || section === undefined
            ? paragraphs
            : paragraphs.map((paragraph, index) =>
                index === 0
                  ? { ...paragraph, text: `${marker(tagged, section)}${paragraph.text}` }
                  : paragraph,
              ),
        ];
      }),
    );
    const markedGroups = original.TOOL_GROUPS.map((group) => ({
      ...group,
      summary: `${groupMarker(group.id)}${group.summary}`,
    }));
    return { ...original, PROMPT_FRAGMENTS: marked, TOOL_GROUPS: markedGroups };
  });
  const { PROMPT_FRAGMENTS, TOOL_GROUPS } = await import("../src/prompt-fragments.gen");
  groups = TOOL_GROUPS;
  const core = await import("../src/agent-protocol-core");
  const { sourceTargetToolSpecsV1, ATTACHMENT_SAVE_TOOL_SPEC_V1 } =
    await import("../src/source-target-tools");
  const { loadToolsSpecV1 } = await import("../src/tool-groups");
  const { updatePlanSpecV1 } = await import("../src/plan-tool");
  const { PHOTO_TOOL_SPECS_V1 } = await import("../src/photo-tools");
  ({ modelToolParametersV1: modelParameters } = await import("../src/final-authoring-surface"));
  const loader = loadToolsSpecV1(TOOL_GROUPS.flatMap((group) => group.tools));
  if (loader === undefined) throw new Error("load_tools is offered for every grouped tool");
  specs = [
    loader,
    updatePlanSpecV1(),
    ...core.coreAuthoringToolSpecsV1(),
    core.AWAIT_PROGRAM_TOOL_SPEC,
    core.ASK_QUESTIONS_TOOL_SPEC,
    core.READ_PAGE_CONTEXT_TOOL_SPEC,
    core.APP_OBSERVE_TOOL_SPEC,
    core.APP_ACT_TOOL_SPEC,
    core.READ_SERVER_FAILURES_TOOL_SPEC,
    ATTACHMENT_SAVE_TOOL_SPEC_V1,
    ...PHOTO_TOOL_SPECS_V1,
    ...sourceTargetToolSpecsV1({
      protocols: ["bash", "patch", "source-edit"],
      resolveTarget: true,
      attachmentHooks: true,
    }),
  ];
  const named = (file: string) =>
    Object.keys(PROMPT_FRAGMENTS)
      .filter((name) => name.startsWith(`${file}:`))
      .map((name) => name.slice(file.length + 1));
  sections = { tools: named("tools"), fields: named("fields") };
  // A fresh import of the spec modules' graph: seconds, more under load.
}, 120_000);

afterAll(() => {
  vi.doUnmock("../src/prompt-fragments.gen");
  vi.resetModules();
});

/** Every description string of a schema, by path; a property named `description` is a field. */
function descriptions(node: unknown, path: string, out: [string, string][], properties = false) {
  if (Array.isArray(node)) {
    node.forEach((item, index) => descriptions(item, `${path}[${String(index)}]`, out));
    return out;
  }
  if (node === null || typeof node !== "object") return out;
  for (const [key, value] of Object.entries(node)) {
    if (!properties && key === "description" && typeof value === "string") out.push([path, value]);
    else if (properties || !["const", "enum", "default", "examples"].includes(key))
      descriptions(
        value,
        `${path}.${key}`,
        out,
        ["properties", "$defs", "patternProperties"].includes(key),
      );
  }
  return out;
}

test("every tools.md section is a tool's description, and every tool's description is its section", () => {
  expect(sections.tools.length).toBeGreaterThan(40);
  const unread = sections.tools.filter(
    (tool) =>
      !specs.some(
        (spec) => spec.name === tool && spec.description.startsWith(marker("tools", tool)),
      ),
  );
  expect(unread, "tools.md sections no tool spec reads").toEqual([]);
  const notFromMarkdown = specs
    .filter((spec) => !spec.description.startsWith(marker("tools", spec.name)))
    .map((spec) => spec.name);
  expect(notFromMarkdown, "tool specs whose description is not their tools.md section").toEqual([]);
});

test("load_tools' description carries every group summary and member, and every member is a tool", () => {
  expect(groups.length).toBeGreaterThan(0);
  const loader = specs.find((spec) => spec.name === "load_tools");
  for (const group of groups) {
    expect(loader?.description).toContain(
      `- ${group.id}: ${group.summary} Tools: ${group.tools.join(", ")}.`,
    );
    expect(group.summary.startsWith(groupMarker(group.id))).toBe(true);
  }
  const names = new Set(specs.map((spec) => spec.name));
  expect(
    groups.flatMap((group) => group.tools).filter((tool) => !names.has(tool)),
    "grouped tools no tool spec declares",
  ).toEqual([]);
});

test("every input field description is a fields.md section, and every section describes a field", () => {
  expect(sections.fields.length).toBeGreaterThan(80);
  const read = new Set<string>();
  const notFromMarkdown: string[] = [];
  for (const spec of specs) {
    for (const [path, text] of descriptions(spec.inputSchema, spec.name, [])) {
      const section = FIELD_MARKER.exec(text)?.[1];
      if (section === undefined) notFromMarkdown.push(`${path}: ${text}`);
      else read.add(section);
    }
  }
  expect(notFromMarkdown, "field descriptions not read from fields.md").toEqual([]);
  // A named shape's use is described only in the schema a model reads.
  for (const spec of specs) {
    for (const [, text] of descriptions(modelParameters(spec.inputSchema), spec.name, [])) {
      const section = FIELD_MARKER.exec(text)?.[1];
      if (section !== undefined) read.add(section);
    }
  }
  expect(
    sections.fields.filter((section) => !read.has(section)),
    "fields.md sections no input schema reads",
  ).toEqual([]);
});
