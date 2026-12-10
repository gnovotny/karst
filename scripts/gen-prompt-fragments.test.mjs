#!/usr/bin/env node
/**
 * gen-prompt-fragments self-test: the fragment format's parse and its refusals. It parses strings
 * and writes only a temporary variant directory. The live `--check` runs as its own CI step, and
 * `packages/project-service/test/agent-prompt-renders.test.ts` proves what the compiled prompts say.
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  checkGuidanceReferences,
  checkNames,
  compileInstructionSet,
  INSTRUCTION_OPTIONS_MAX,
  INSTRUCTION_SET_DESCRIPTION_MAX,
  parsePromptFile,
  promptDefaults,
  parseToolGroups,
  promptSectionOrder,
  readGuidanceTopics,
  renderPromptFragmentsModule,
  variantGuidanceTopics,
} from "./gen-prompt-fragments.mjs";
import {
  checkOptionConflicts,
  checkOptionGroups,
  INSTRUCTION_COMBINATIONS_MAX,
  optionCombinations,
  parseOptionGroups,
} from "./instruction-options.mjs";
import { proseNames, registryCodes, toolNames } from "./model-text-names.mjs";

/** The paragraphs of a file without sections. */
const parse = (markdown) => {
  const sections = parsePromptFile("f.md", markdown);
  assert.equal(sections.length, 1);
  assert.equal(sections[0].section, null);
  return sections[0].paragraphs;
};
const refuses = (markdown, pattern) =>
  assert.throws(() => parsePromptFile("f.md", markdown), pattern);

// Paragraphs join their wrapped lines; the documentation comment is stripped.
assert.deepEqual(parse("<!--\nnotes\n-->\n\n## Heading\n\nOne\ntwo.\n\nThree.\n"), [
  { when: [], text: "## Heading" },
  { when: [], text: "One two." },
  { when: [], text: "Three." },
]);

// A line that is exactly one placeholder keeps its own line: its value may span several.
assert.deepEqual(parse("Rows\nhere:\n{{heldRows}}\nafter.\n"), [
  { when: [], text: "Rows here:\n{{heldRows}}\nafter." },
]);

// A condition line opens its paragraph; commas are conjunction.
assert.deepEqual(
  parse("<!-- when: role=program, !tool:bash, tool:set_program_profile -->\nA\nb.\n"),
  [
    {
      when: [
        { role: "program" },
        { tool: "bash", present: false },
        { tool: "set_program_profile", present: true },
      ],
      text: "A b.",
    },
  ],
);

// A flag of the closed vocabulary, or its negation.
assert.deepEqual(parse("<!-- when: sourceEdit, !projectSource -->\nA.\n"), [
  {
    when: [
      { flag: "sourceEdit", present: true },
      { flag: "projectSource", present: false },
    ],
    text: "A.",
  },
]);

// Sections: each opens one fragment; a section's conditions come first in each paragraph's.
assert.deepEqual(
  parsePromptFile(
    "f.md",
    "<!-- section: one -->\n\nA.\n\n<!-- section: two-b; when: tool:bash -->\n\n<!-- when: !sourceEdit -->\nB.\n",
  ),
  [
    { section: "one", paragraphs: [{ when: [], text: "A." }] },
    {
      section: "two-b",
      paragraphs: [
        {
          when: [
            { tool: "bash", present: true },
            { flag: "sourceEdit", present: false },
          ],
          text: "B.",
        },
      ],
    },
  ],
);
// A known placeholder passes through as written; the renderer fills it.
assert.deepEqual(parse("Program {{programId}}.\n"), [{ when: [], text: "Program {{programId}}." }]);

refuses(
  "A.\n\n<!-- section: one -->\n\nB.\n",
  /f\.md:3: a sectioned file has no paragraph before/u,
);
refuses(
  "<!-- section: one -->\nA.\n",
  /f\.md:2: a section line stands alone; leave a blank line after it/u,
);
refuses(
  "<!-- section: one -->\n\nA.\n\n<!-- section: one -->\n\nB.\n",
  /section "one" is already defined/u,
);
refuses(
  "<!-- section: one -->\n\n<!-- section: two -->\n\nB.\n",
  /section "one" has no paragraphs/u,
);
refuses("<!-- section: one; when: role=helm -->\n\nA.\n", /unknown condition "role=helm"/u);
// A markdown section keeps its blocks apart, unwraps prose and list items, and copies fences.
assert.deepEqual(
  parsePromptFile(
    "f.md",
    "<!-- section: a; markdown -->\n\n## A\n\nOne\ntwo.\n\n- x\n  y\n- z\n\n```\n*** x\n  -y\n```\n\n<!-- section: b; when: tool:bash; markdown -->\n\nB.\n",
  ),
  [
    {
      section: "a",
      paragraphs: [{ when: [], text: "## A\n\nOne two.\n\n- x y\n- z\n\n```\n*** x\n  -y\n```" }],
    },
    { section: "b", paragraphs: [{ when: [{ tool: "bash", present: true }], text: "B." }] },
  ],
);
refuses("<!-- section: a; markdown -->\nA.\n", /f\.md:2: a section line stands alone/u);
refuses(
  "<!-- section: a; markdown -->\n\nA.\n\n\nB.\n",
  /f\.md:5: blocks are separated by one blank line/u,
);
refuses("<!-- section: a; markdown -->\n\nA. \n", /f\.md:3: trailing whitespace/u);
refuses(
  "<!-- section: a; markdown -->\n\nA.\n- x\n",
  /f\.md:4: a prose line .* leave a blank line before a list/u,
);
refuses(
  "<!-- section: a; markdown -->\n\n- x\nnot indented\n",
  /f\.md:4: a list line starts an item/u,
);
refuses("<!-- section: a; markdown -->\n\n```\nx\n", /f\.md:3: fence is not closed/u);
refuses(
  "<!-- section: a; markdown -->\n\n```\nx\n```\nA.\n",
  /f\.md:6: leave a blank line after a fence/u,
);
refuses(
  "<!-- section: a; markdown -->\n\n<!-- when: tool:bash -->\nA.\n",
  /comments do not occur inside a markdown section/u,
);
refuses("<!-- section: a; markdown; markdown -->\n\nA.\n", /section option markdown is repeated/u);
refuses("<!-- section: a; raw -->\n\nA.\n", /unknown section option "raw"/u);
refuses(
  "<!-- section: a; tools: bash -->\n\nA.\n",
  /f\.md:1: only tool-groups\.md sections list tools/u,
);
refuses("<!-- section: a; tools: Bash -->\n\nA.\n", /tools: member "Bash" is not a tool name/u);
refuses("Program {{name}}.\n", /f\.md:1: unknown placeholder \{\{name\}\}/u);
refuses("Program {{programId}.\n", /`\{\{` opens no placeholder/u);
// A literal `}}` closes nested braces, and a section id may name a tool.
assert.deepEqual(parsePromptFile("f.md", "<!-- section: a_b -->\n\n{x: {y}}.\n"), [
  { section: "a_b", paragraphs: [{ when: [], text: "{x: {y}}." }] },
]);

refuses("<!-- when: role=helm -->\nA.\n", /f\.md:1: unknown condition "role=helm"/u);
refuses("<!-- when: bash -->\nA.\n", /unknown condition "bash"/u);
refuses("<!-- when: !sourceedit -->\nA.\n", /unknown condition "!sourceedit"/u);
refuses(
  "<!-- when: role=project -->\n\nA.\n",
  /f\.md:1: condition line is not followed by a paragraph/u,
);
refuses("A.\n<!-- when: role=project -->\nB.\n", /f\.md:2: a condition line opens a paragraph/u);
refuses(
  "A <!-- note --> b.\n",
  /f\.md:1: only a `<!-- when: … -->`, `<!-- section: … -->` or `<!-- include: … -->` line/u,
);
refuses("<!--\na --> b\n-->\n\nA.\n", /f\.md:2: `-->` inside the documentation comment/u);
refuses("<!--\nnever closed\n", /documentation comment is not closed/u);
refuses("## Two\nlines\n", /a heading is one line/u);
refuses("A \n", /f\.md:1: leading or trailing whitespace/u);
// A list paragraph is one item per line, each continuation joined; each list paragraph may carry
// its own condition. A fence paragraph is copied as written.
assert.deepEqual(
  parse(
    'Lead:\n\n- a\n  b\n- c\n\n<!-- when: topic:solid -->\n- d\n\n```json\n{"x": 1}\n  - y\n```\n',
  ),
  [
    { when: [], text: "Lead:" },
    { when: [], text: "- a b\n- c" },
    { when: [{ topic: "solid", present: true }], text: "- d" },
    { when: [], text: '```json\n{"x": 1}\n  - y\n```' },
  ],
);
assert.deepEqual(
  parse("<!-- when: !topic:gaps-and-restrictions, excluded:read_history|reprint -->\nA.\n"),
  [
    {
      when: [
        { topic: "gaps-and-restrictions", present: false },
        { excluded: ["read_history", "reprint"] },
      ],
      text: "A.",
    },
  ],
);
refuses("A.\n- item\n", /f\.md:2: leave a blank line before a list/u);
refuses("- item\nA.\n", /f\.md:2: a list line starts an item/u);
refuses("```\nx\n\nA.\n", /f\.md:1: fence is not closed/u);
refuses("```\nx\n```\nA.\n", /f\.md:4: leave a blank line after a fence/u);
refuses("1. item\n", /numbered lists, quotes, tables and ~~~ fences are not supported/u);
refuses("<!-- when: excluded:Read -->\nA.\n", /unknown condition "excluded:Read"/u);
refuses("A.\r\n", /line endings must be LF/u);
refuses("A.", /file must end with a newline/u);
refuses("<!--\nonly notes\n-->\n", /fragment has no paragraphs/u);

// Tool groups: a section line lists the members, its one paragraph is the summary.
{
  const tools = new Set(["data_find", "data_count", "reprint", "bash", "load_tools"]);
  const groups = (markdown) => parseToolGroups("g.md", markdown, tools);
  const refusesGroups = (markdown, pattern) => assert.throws(() => groups(markdown), pattern);
  assert.deepEqual(
    groups(
      "<!--\nnotes\n-->\n\n<!-- section: data; tools: data_find|data_count -->\n\nRead\nrows.\n\n<!-- section: reprint; tools: reprint -->\n\nReprint.\n",
    ),
    [
      { id: "data", summary: "Read rows.", tools: ["data_find", "data_count"] },
      { id: "reprint", summary: "Reprint.", tools: ["reprint"] },
    ],
  );
  refusesGroups(
    "<!-- section: data; tools: data_find|data_fnd -->\n\nRead.\n",
    /g\.md:1: "data_fnd" is not a tool/u,
  );
  refusesGroups(
    "<!-- section: data; tools: data_find -->\n\nRead.\n\n<!-- section: more; tools: data_count|data_find -->\n\nMore.\n",
    /g\.md:5: "data_find" is already in group "data"/u,
  );
  refusesGroups(
    "<!-- section: data; tools: data_find -->\n\n<!-- section: reprint; tools: reprint -->\n\nReprint.\n",
    /g\.md:1: section "data" has no paragraphs/u,
  );
  refusesGroups(
    "<!-- section: data; tools: data_find -->\n\nRead.\n\nMore.\n",
    /g\.md:1: group "data"'s summary is one prose paragraph/u,
  );
  refusesGroups(
    "<!-- section: data; tools: data_find -->\n\n<!-- when: tool:bash -->\nRead.\n",
    /g\.md:1: group "data"'s summary is one prose paragraph without conditions/u,
  );
  refusesGroups("<!-- section: data -->\n\nRead.\n", /g\.md:1: group "data" has no members/u);
  refusesGroups("<!-- section: data; tools: -->\n\nRead.\n", /group "data" has no members/u);
  refusesGroups(
    "<!-- section: recovery; tools: recover_write -->\n\nRecover.\n",
    /g\.md:1: recover_write is declared in every conversation; it joins no group/u,
  );
  refusesGroups(
    "<!-- section: loader; tools: load_tools -->\n\nLoad.\n",
    /load_tools is declared in every conversation/u,
  );
  refusesGroups("Read.\n", /a tool group opens with a section line/u);
  // A set of tools declared together is in one group, or in none.
  const together = (markdown) =>
    parseToolGroups("g.md", markdown, new Set([...tools, "application_write", "template_read"]));
  assert.throws(
    () => together("<!-- section: templates; tools: template_read|reprint -->\n\nRead.\n"),
    /g\.md:1: group "templates" holds template_read without application_write: they are declared together/u,
  );
  assert.throws(
    () => together("<!-- section: write; tools: application_write -->\n\nWrite.\n"),
    /holds application_write without template_read/u,
  );
  assert.deepEqual(
    together("<!-- section: app; tools: application_write|template_read -->\n\nApp.\n"),
    [{ id: "app", summary: "App.", tools: ["application_write", "template_read"] }],
  );
  const module = renderPromptFragmentsModule(
    [{ name: "a", paragraphs: [{ when: [], text: "A." }] }],
    [{ id: "data", summary: "Read rows.", tools: ["data_find"] }],
  );
  assert.match(module, /export type ToolGroupId = "data";/u);
  assert.match(module, /\{ id: "data", summary: "Read rows\.", tools: \["data_find"\] \},/u);
}

// The module is the fragments in order, each paragraph's text a JSON string.
const module = renderPromptFragmentsModule([
  { name: "a-b", paragraphs: [{ when: [{ role: "project" }], text: 'Say "hi".' }] },
]);
assert.match(module, /export type PromptFragmentName = "a-b";/u);
assert.match(module, /export type PromptPlaceholderName = [^;]*"programId"/u);
assert.match(module, /\{ when: \[\{ role: "project" \}\], text: "Say \\"hi\\"\." \},/u);
assert.match(module, /export type ToolGroupId = never;/u);

// Each prompt file's sections in file order, the compiler's render order, each in its own place: a
// section added to a file joins its order where the file places it. Shared files (tools, fields)
// have none.
{
  const fragments = (markdown) =>
    parsePromptFile("core.md", markdown).map(({ section, paragraphs }) => ({
      name: `core:${section}`,
      paragraphs,
    }));
  const two = "<!-- section: a -->\n\nA.\n\n<!-- section: c -->\n\nC.\n";
  const three =
    "<!-- section: a -->\n\nA.\n\n<!-- section: b -->\n\nB.\n\n<!-- section: c -->\n\nC.\n";
  const shared = { name: "tools:bash", paragraphs: [{ when: [], text: "Run." }] };
  const places = (names) => Object.fromEntries(names.map((name) => [name, [name]]));
  assert.deepEqual(promptSectionOrder([...fragments(two), shared]), {
    core: places(["core:a", "core:c"]),
  });
  assert.deepEqual(promptSectionOrder(fragments(three)), {
    core: places(["core:a", "core:b", "core:c"]),
  });
  assert.match(
    renderPromptFragmentsModule(fragments(three)),
    /export const PROMPT_SECTION_ORDER[^\n]*\n {2}"core": \{"core:a":\["core:a"\],"core:b":\["core:b"\],"core:c":\["core:c"\]\},\n\};/u,
  );
}

// An instruction set (variant) replaces, removes or inserts whole sections of the prompt files.
{
  const defaults = promptDefaults(
    [
      {
        fileName: "core.md",
        markdown: [
          "<!-- section: identity -->",
          "",
          "<!-- when: role=project -->",
          "You are the agent.",
          "",
          "<!-- section: completion -->",
          "",
          "<!-- when: sourceTarget -->",
          'Check, then read topic revisions section "History".',
          "",
          "<!-- section: list -->",
          "",
          "<!-- when: topic:revisions -->",
          "- One.",
          "",
        ].join("\n"),
      },
      {
        fileName: "project.md",
        markdown: "<!-- section: styling; when: client -->\n\nStyle {{stylesheets}}.\n",
      },
      {
        fileName: "protocols.md",
        markdown: "<!-- section: bash; markdown -->\n\n## bash\n\nRun.\n",
      },
      {
        fileName: "conversation.md",
        markdown: [
          "<!-- section: unavailable-tools; when: exclusions -->",
          "",
          "Not available:",
          "",
          "<!-- when: excluded:read_history -->",
          "- history",
          "",
          "<!-- when: excluded:bash -->",
          "- scripts",
          "",
          "<!-- section: application-instructions -->",
          "",
          "{{instructions}}",
          "",
        ].join("\n"),
      },
      { fileName: "tools.md", markdown: "<!-- section: read_history -->\n\nRead.\n" },
    ],
    new Map([["revisions", ["History"]]]),
    { tools: new Set(["read_history", "bash"]), codes: new Set(["KST_TEST_A"]) },
  );
  assert.deepEqual(defaults.order, {
    core: {
      "core:identity": ["core:identity"],
      "core:completion": ["core:completion"],
      "core:list": ["core:list"],
    },
    conversation: {
      "conversation:unavailable-tools": ["conversation:unavailable-tools"],
      "conversation:application-instructions": ["conversation:application-instructions"],
    },
    project: { "project:styling": ["project:styling"] },
    protocols: { "protocols:bash": ["protocols:bash"] },
  });
  const variant = (...sections) =>
    ["<!--", "Stricter completion.", "Hypothesis: it helps.", "-->", "", ...sections].join("\n");
  const compile = (markdown) => compileInstructionSet("strict", markdown, defaults, "v.md");
  const refusesVariant = (markdown, pattern) => assert.throws(() => compile(markdown), pattern);

  // Replace (options repeated exactly), remove (an empty body), insert after and before an anchor.
  const set = compile(
    variant(
      "<!-- section: core:completion -->",
      "",
      "<!-- when: sourceTarget -->",
      "Check each field; read_history if unsure. KST_TEST_A.",
      "",
      "<!-- section: project:styling; when: client -->",
      "",
      "<!-- section: core:per-field; after: core:completion -->",
      "",
      "<!-- when: !sourceTarget -->",
      'For example, read topic revisions section "History".',
      "",
      "<!-- section: core:first; before: core:identity -->",
      "",
      "<!-- when: role=program -->",
      "Program first.",
      "",
    ),
  );
  assert.equal(set.description, "Stricter completion.");
  assert.deepEqual(set.fragments["core:completion"], [
    {
      when: [{ flag: "sourceTarget", present: true }],
      text: "Check each field; read_history if unsure. KST_TEST_A.",
    },
  ]);
  assert.equal(set.fragments["project:styling"], undefined);
  assert.deepEqual(set.fragments["core:identity"], defaults.fragments[0].paragraphs);
  assert.deepEqual(set.fragments["tools:read_history"], [{ when: [], text: "Read." }]);
  // An insert keeps its anchor's place; a removed section leaves its place empty.
  assert.deepEqual(set.sectionOrder, {
    core: {
      "core:identity": ["core:first", "core:identity"],
      "core:completion": ["core:completion", "core:per-field"],
      "core:list": ["core:list"],
    },
    conversation: {
      "conversation:unavailable-tools": ["conversation:unavailable-tools"],
      "conversation:application-instructions": ["conversation:application-instructions"],
    },
    project: { "project:styling": [] },
    protocols: { "protocols:bash": ["protocols:bash"] },
  });
  assert.deepEqual(set.removed, ["project:styling"]);
  assert.deepEqual(Object.keys(set.changed), ["core:completion", "core:per-field", "core:first"]);
  // A replaced markdown section restates `; markdown` and keeps its blocks.
  assert.deepEqual(
    compile(variant("<!-- section: protocols:bash; markdown -->", "", "## bash", "", "Run it.", ""))
      .fragments["protocols:bash"],
    [{ when: [], text: "## bash\n\nRun it." }],
  );
  // The module emits each option's changes once and composes every combination from them.
  const module = renderPromptFragmentsModule(
    defaults.fragments,
    [],
    new Map([["strict", set]]),
    [],
    [[], ["strict"]],
  );
  assert.match(
    module,
    / {2}"default": \{ selection: \[\], fragments: PROMPT_FRAGMENTS, sectionOrder: PROMPT_SECTION_ORDER \},\n {2}"strict": composeOptions\(\["strict"\]\),\n\};/u,
  );
  assert.match(module, / {4}removed: \["project:styling"\],/u);
  assert.match(
    module,
    / {4}inserted: \{"after:core:completion":"core:per-field","before:core:identity":"core:first"\},/u,
  );
  assert.match(module, /\{"id":"strict","description":"Stricter completion\."\}/u);
  assert.doesNotMatch(renderPromptFragmentsModule(defaults.fragments), /composeOptions/u);

  // A variant's prompt names the sections of its own guidance: a section only the variant's
  // guidance has passes for it and refuses against the default's.
  const naming = variant(
    "<!-- section: core:list -->",
    "",
    '- Read topic revisions section "Fixture".',
    "",
  );
  refusesVariant(naming, /v\.md:8: topic revisions has no section "Fixture"/u);
  const own = new Map([...defaults.topics, ["revisions", ["History", "Fixture"]]]);
  assert.ok(compileInstructionSet("strict", naming, defaults, "v.md", own).changed["core:list"]);
  // An include line names a section of the variant's guidance the same way.
  const including = variant(
    "<!-- section: core:list -->",
    "",
    "<!-- when: topic:revisions -->",
    '<!-- include: revisions "Fixture" -->',
    "",
  );
  refusesVariant(including, /v\.md:9: topic revisions has no section "Fixture"/u);
  assert.deepEqual(
    compileInstructionSet("strict", including, defaults, "v.md", own).changed["core:list"],
    [
      {
        when: [{ topic: "revisions", present: true }],
        text: "",
        include: { topic: "revisions", section: "Fixture" },
      },
    ],
  );
  // Its headings are the default topic's with its guidance changes applied.
  const directory = mkdtempSync(join(tmpdir(), "gen-prompt-fragments-variant-"));
  try {
    mkdirSync(join(directory, "guidance"));
    writeFileSync(
      join(directory, "guidance", "revisions.md"),
      "## History\n\n## Fixture\n<!-- after: Confirmations -->\n\nText.\n",
    );
    const served = variantGuidanceTopics([directory], readGuidanceTopics());
    assert.deepEqual(served.get("revisions"), [
      "Confirmations",
      "Fixture",
      ...readGuidanceTopics().get("revisions").slice(2),
    ]);
    assert.deepEqual(served.get("solid"), readGuidanceTopics().get("solid"));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }

  // Refusals name the variant file and line.
  refusesVariant("<!-- section: core:completion -->\n\nA.\n", /v\.md:1: a variant opens with a/u);
  refusesVariant(
    variant("Stray.", "", "<!-- section: core:list -->", "", "- Two.", ""),
    /v\.md:6: a variant has nothing but section changes/u,
  );
  assert.throws(
    () => compileInstructionSet("default", variant(""), defaults, "v.md"),
    /instruction set id "default" is not a kebab-case variant name/u,
  );
  // The description is bounded as Helm's readers of the registry bound it.
  const described = (description) =>
    ["<!--", description, "-->", "", "<!-- section: project:styling; when: client -->", ""].join(
      "\n",
    ) + "\n";
  assert.equal(
    compile(described("d".repeat(INSTRUCTION_SET_DESCRIPTION_MAX))).description.length,
    INSTRUCTION_SET_DESCRIPTION_MAX,
  );
  refusesVariant(
    described("d".repeat(INSTRUCTION_SET_DESCRIPTION_MAX + 1)),
    /v\.md:2: a variant's description is at most 1024 characters/u,
  );
  // So is the number of options.
  const many = (count) =>
    new Map(Array.from({ length: count }, (_, at) => [`v-${String(at)}`, set]));
  assert.doesNotThrow(() => renderPromptFragmentsModule([], [], many(INSTRUCTION_OPTIONS_MAX)));
  assert.throws(
    () => renderPromptFragmentsModule([], [], many(INSTRUCTION_OPTIONS_MAX + 1)),
    /at most 32 instruction options; found 33/u,
  );

  // A group line, alone after the opening comment, names the option's group.
  const grouped = compile(
    variant("<!-- group: approach -->", "", "<!-- section: project:styling; when: client -->", ""),
  );
  assert.equal(grouped.group, "approach");
  assert.equal(grouped.groupLine, 6);
  assert.deepEqual(grouped.removed, ["project:styling"]);
  assert.equal(set.group, undefined);
  refusesVariant(
    variant("<!-- group: Approach -->", "", "<!-- section: project:styling; when: client -->", ""),
    /v\.md:6: a group line is `<!-- group: <id> -->`/u,
  );
  refusesVariant(
    variant("<!-- group: approach -->", "<!-- section: project:styling; when: client -->", ""),
    /v\.md:7: a group line stands alone/u,
  );
  refusesVariant(
    variant("<!-- section: project:styling; when: client -->", "", "<!-- group: approach -->", ""),
    /only a `<!-- when: … -->`|a sectioned file has no paragraph/u,
  );

  // Conflicts: two options that combine refuse to change one section, naming both files.
  const named = (file, markdown) => ({
    ...compileInstructionSet("o", markdown, defaults, file),
    id: file.slice(0, -".md".length),
    file,
  });
  const replacing = (file, group) =>
    named(
      file,
      variant(
        ...(group === undefined ? [] : [`<!-- group: ${group} -->`, ""]),
        "<!-- section: core:completion -->",
        "",
        "Done.",
        "",
      ),
    );
  assert.throws(
    () => checkOptionConflicts([replacing("a.md"), replacing("b.md")]),
    /b\.md:6: section core:completion is changed by both b\.md and a\.md:6/u,
  );
  // One group never combines, so its options may change one section.
  assert.doesNotThrow(() =>
    checkOptionConflicts([replacing("a.md", "approach"), replacing("b.md", "approach")]),
  );
  assert.throws(
    () => checkOptionConflicts([replacing("a.md", "approach"), replacing("b.md", "other")]),
    /section core:completion is changed by both/u,
  );
  const inserting = (file, side, anchor) =>
    named(file, variant(`<!-- section: core:${file[0]}-new; ${side}: ${anchor} -->`, "", "A.", ""));
  assert.throws(
    () =>
      checkOptionConflicts([
        inserting("a.md", "after", "core:list"),
        inserting("b.md", "after", "core:list"),
      ]),
    /b\.md:6: section core:list is inserted after by both b\.md and a\.md:6/u,
  );
  assert.doesNotThrow(() =>
    checkOptionConflicts([
      inserting("a.md", "before", "core:list"),
      inserting("b.md", "after", "core:list"),
      replacing("c.md"),
    ]),
  );
  // An insert beside a section another option removes.
  const removing = named("r.md", variant("<!-- section: core:list -->", ""));
  assert.throws(
    () => checkOptionConflicts([inserting("a.md", "after", "core:list"), removing]),
    /a\.md:6: section core:list has a section inserted beside it here and is removed by r\.md:6/u,
  );

  // groups.md: each group's title and its empty choice.
  const groupsFile = [
    "<!--",
    "Groups.",
    "-->",
    "",
    "## approach",
    "",
    "title: Approach",
    "none: Balanced",
    "none-description: Uses templates where they fit.",
    "",
  ].join("\n");
  const groups = parseOptionGroups("groups.md", groupsFile);
  assert.deepEqual(groups, [
    {
      id: "approach",
      title: "Approach",
      none: { title: "Balanced", description: "Uses templates where they fit." },
      line: 5,
    },
  ]);
  assert.throws(
    () => parseOptionGroups("groups.md", groupsFile.replace("none: Balanced\n", "")),
    /groups\.md:8: group approach lists, after a blank line, `title: <text>`/u,
  );
  assert.throws(
    () => parseOptionGroups("groups.md", `${groupsFile}\n## approach\n`),
    /groups\.md:11: group approach is declared twice/u,
  );
  const option = (id, group) => ({
    id,
    file: `${id}.md`,
    ...(group === undefined ? {} : { group, groupLine: 6 }),
  });
  checkOptionGroups([option("coder", "approach"), option("probing")], groups, "groups.md");
  assert.throws(
    () => checkOptionGroups([option("coder", "style")], groups, "groups.md"),
    /coder\.md:6: group style is not declared in groups\.md/u,
  );
  assert.throws(
    () => checkOptionGroups([option("probing")], groups, "groups.md"),
    /groups\.md:5: group approach has no option/u,
  );

  // Every valid combination, its ids sorted: at most one per group, any subset of the rest.
  assert.deepEqual(
    optionCombinations([
      option("probing"),
      option("coder", "approach"),
      option("prepared"),
      option("assembler", "approach"),
    ]).map((selection) => selection.join("+")),
    [
      "",
      "assembler",
      "assembler+prepared",
      "assembler+prepared+probing",
      "assembler+probing",
      "coder",
      "coder+prepared",
      "coder+prepared+probing",
      "coder+probing",
      "prepared",
      "prepared+probing",
      "probing",
    ],
  );
  const ungrouped = (count) => Array.from({ length: count }, (_, at) => option(`o${String(at)}`));
  assert.equal(optionCombinations(ungrouped(8)).length, INSTRUCTION_COMBINATIONS_MAX);
  assert.throws(
    () => optionCombinations(ungrouped(9)),
    /make 512 combinations; at most 256 are composed/u,
  );
  // Replace or remove: a section of a prompt file, its options repeated exactly.
  refusesVariant(
    variant("<!-- section: tools:read_history -->", "", "Read it.", ""),
    /v\.md:6: tools\.md is not a prompt file/u,
  );
  refusesVariant(
    variant("<!-- section: core:missing -->", "", "A.", ""),
    /v\.md:6: core:missing is not a section of core\.md/u,
  );
  refusesVariant(
    variant("<!-- section: project:styling -->", "", "Style.", ""),
    /repeats project:styling's options exactly: "; when: client"/u,
  );
  refusesVariant(
    variant("<!-- section: core:list; when: client -->", "", "- Two.", ""),
    /repeats core:list's options exactly: ""/u,
  );
  // Required sections: a protocol's rules are replaced, never removed.
  refusesVariant(
    variant("<!-- section: protocols:bash; markdown -->", ""),
    /protocols:bash cannot be removed/u,
  );
  // The application's instructions and the excluded-tool descriptions are replaced, never removed,
  // and a replacement keeps the default's placeholders and excluded tools.
  refusesVariant(
    variant("<!-- section: conversation:application-instructions -->", ""),
    /v\.md:6: conversation:application-instructions cannot be removed: an application chat's instructions/u,
  );
  refusesVariant(
    variant("<!-- section: conversation:unavailable-tools; when: exclusions -->", ""),
    /conversation:unavailable-tools cannot be removed: it describes every tool/u,
  );
  refusesVariant(
    variant("<!-- section: conversation:application-instructions -->", "", "Be brief.", ""),
    /v\.md:6: conversation:application-instructions must keep \{\{instructions\}\}/u,
  );
  refusesVariant(
    variant(
      "<!-- section: conversation:unavailable-tools; when: exclusions -->",
      "",
      "Missing here:",
      "",
      "<!-- when: excluded:read_history -->",
      "- history",
      "",
    ),
    /conversation:unavailable-tools must keep an excluded:bash item/u,
  );
  assert.deepEqual(
    compile(
      variant(
        "<!-- section: conversation:application-instructions -->",
        "",
        "## Chat",
        "",
        "{{instructions}}",
        "",
      ),
    ).fragments["conversation:application-instructions"],
    [
      { when: [], text: "## Chat" },
      { when: [], text: "{{instructions}}" },
    ],
  );
  // Insert: an anchor of the same file, a new id, one insert per anchor and side, a body.
  refusesVariant(
    variant("<!-- section: core:new; after: project:styling -->", "", "A.", ""),
    /anchor project:styling is not in core\.md/u,
  );
  refusesVariant(
    variant("<!-- section: core:new; after: core:nope -->", "", "A.", ""),
    /anchor core:nope is not a section of core\.md/u,
  );
  refusesVariant(
    variant("<!-- section: core:list; after: core:identity -->", "", "- A.", ""),
    /core:list is a section of core\.md; an insert takes a new id/u,
  );
  refusesVariant(
    variant(
      "<!-- section: core:a; after: core:identity -->",
      "",
      "A.",
      "",
      "<!-- section: core:b; after: core:identity -->",
      "",
      "B.",
      "",
    ),
    /v\.md:10: core:identity already has a section inserted after it/u,
  );
  refusesVariant(
    variant("<!-- section: core:new; before: core:list; after: core:list -->", "", "A.", ""),
    /one anchor/u,
  );
  refusesVariant(
    variant("<!-- section: core:new; after: core:list -->", ""),
    /inserted section core:new has no body/u,
  );
  // A section line inside a body names its file, so no body holds a second section.
  refusesVariant(
    variant(
      "<!-- section: core:completion -->",
      "",
      "A.",
      "",
      "<!-- section: list -->",
      "",
      "- B.",
      "",
    ),
    /v\.md:10: a variant's section line names its target as <file>:<section>/u,
  );
  refusesVariant(
    variant(
      "<!-- section: protocols:bash; markdown -->",
      "",
      "## bash",
      "",
      "<!-- section: other; markdown -->",
      "",
      "## other",
      "",
    ),
    /v\.md:10: a variant's section line names its target as <file>:<section>/u,
  );
  // Once: each section changes at most once.
  refusesVariant(
    variant(
      "<!-- section: core:list -->",
      "",
      "- A.",
      "",
      "<!-- section: core:list -->",
      "",
      "- B.",
      "",
    ),
    /v\.md:10: section core:list is changed more than once/u,
  );
  // Names: tools, diagnostic codes and guidance sections, as in the default files.
  refusesVariant(
    variant("<!-- section: core:list -->", "", "- Use read_histories.", ""),
    /v\.md:8: "read_histories" is not a tool/u,
  );
  refusesVariant(
    variant("<!-- section: core:list -->", "", "- KST_TEST_NOPE.", ""),
    /KST_TEST_NOPE is not a registered diagnostic/u,
  );
  refusesVariant(
    variant("<!-- section: core:list -->", "", '- Read topic revisions section "Nope".', ""),
    /topic revisions has no section "Nope"/u,
  );
  // Vocabulary: only the flags, placeholders and condition kinds the target (an insert's anchor) uses.
  refusesVariant(
    variant("<!-- section: core:completion -->", "", "<!-- when: client -->", "A.", ""),
    /core:completion uses the flag client, which the section it replaces does not; its render supplies only sourceTarget/u,
  );
  refusesVariant(
    variant("<!-- section: core:completion -->", "", "A {{programId}}.", ""),
    /uses the placeholder programId/u,
  );
  refusesVariant(
    variant("<!-- section: core:completion -->", "", "<!-- when: tool:bash -->", "A.", ""),
    /uses the condition kind tool/u,
  );
  refusesVariant(
    variant(
      "<!-- section: core:new; after: core:identity -->",
      "",
      "<!-- when: sourceTarget -->",
      "A.",
      "",
    ),
    /core:new uses the condition kind flag, which its anchor does not/u,
  );
  // The section body follows the prompt format.
  refusesVariant(
    variant("<!-- section: core:list -->", "", "<!-- when: role=project -->", ""),
    /condition line is not followed by a paragraph/u,
  );
}

// Guidance section references: quoted names, owned by the latest topic, matched exactly or by prefix.
{
  const topics = new Map([
    ["programs", ["Asking the user", "Imports"]],
    ["solid", ["Signals & memos", "Async and data"]],
    ["application", ["Batches", "Collections"]],
  ]);
  const check = (markdown) => checkGuidanceReferences("f.md", markdown, topics);
  const refusesReference = (markdown, pattern) => assert.throws(() => check(markdown), pattern);
  assert.equal(check('Read topic programs section "Asking the user" first.\n'), 1);
  assert.equal(check('Read topic solid section "Async" for data.\n'), 1, "a heading's prefix");
  assert.equal(
    check('topic application, by section: "Batches" (refs, merging), "Collections".\n'),
    2,
  );
  assert.equal(
    check('Topic solid sections:\n\n- State: sections "Signals & memos" and "Async"\n'),
    2,
    "a list item belongs to its lead's topic",
  );
  assert.equal(check("<!--\nsee section Imports\n-->\n\nRead the section for the work.\n"), 0);
  refusesReference(
    'Read topic programs section "Imports" and\nsection "Exports".\n',
    /f\.md:2: topic programs has no section "Exports"/u,
  );
  refusesReference(
    "Read topic programs section Imports first.\n",
    /f\.md:1: a guidance section name goes in double quotes/u,
  );
  refusesReference('Read section "Imports" first.\n', /names no topic/u);
  refusesReference(
    'topic programs, by section: "Imports",\n"Asking the user", "Exports".\n',
    /f\.md:2: topic programs has no section "Exports"/u,
  );
  refusesReference(
    '<!-- section: a -->\n\nTopic solid sections:\n\n<!-- section: b -->\n\n- sections "Async"\n',
    /names no topic/u,
  );
}

// Tool and diagnostic names: a snake_case word or tool condition is a tools.md section; a code is a
// registry row.
{
  const codes = registryCodes(
    [
      "export const DIAGNOSTICS = {",
      "  // Gate: parse / type",
      "  KST_TEST_A: {",
      '    fault: "user",',
      '    meaning: "Refused; KST_TEST_IN_MEANING is not a row.",',
      "    repairId: null,",
      "  },",
      '  KST_TEST_B: { fault: "user", meaning: "One line.", repairId: null },',
      "} as const;",
    ].join("\n"),
  );
  assert.deepEqual([...codes], ["KST_TEST_A", "KST_TEST_B"]);
  const tools = toolNames(
    "<!-- section: read_history -->\n\nRead.\n\n<!-- section: bash -->\n\nRun.\n",
  );
  assert.deepEqual([...tools], ["read_history", "bash"]);
  const check = (markdown) => checkNames("f.md", markdown, { tools, codes });
  check("Call read_history, or bash; KST_TEST_A refuses. allow_custom and not_in are fields.\n");
  check(
    "<!--\nold_tool and KST_TEST_UNKNOWN are history.\n-->\n\n<!-- when: tool:bash, excluded:read_history -->\nA.\n",
  );
  check("Paths like /tmp/a_b.txt and {{bash_limit}} are not names.\n");
  assert.throws(() => check("Use\nread_histories.\n"), /f\.md:2: "read_histories" is not a tool/u);
  assert.throws(
    () => check("<!-- when: !tool:source_edit -->\nA.\n"),
    /"source_edit" is not a tool/u,
  );
  assert.throws(
    () => check("<!-- when: excluded:bash|attach_program -->\nA.\n"),
    /"attach_program"/u,
  );
  assert.throws(
    () => check("It refuses KST_TEST_UNKNOWN.\n"),
    /KST_TEST_UNKNOWN is not a registered diagnostic/u,
  );
  // A name ends the identifier it appears in: a longer name is another code.
  assert.throws(() => check("It refuses KST_TEST_A_B.\n"), /KST_TEST_A_B is not a registered/u);
  // A code span is code unless it is exactly one name.
  assert.deepEqual(proseNames("Call `read_history`, not `{ created_at: 1 }`, then bash_run."), [
    "bash_run",
    "read_history",
  ]);
}

// The include line: a paragraph of its own, under its topic's condition, naming a served section.
{
  assert.deepEqual(
    parse(
      '<!-- when: role=project, topic:solid -->\n<!-- include: solid "Effects" -->\n\nAfter.\n',
    ),
    [
      {
        when: [{ role: "project" }, { topic: "solid", present: true }],
        text: "",
        include: { topic: "solid", section: "Effects" },
      },
      { when: [], text: "After." },
    ],
  );
  assert.deepEqual(
    parsePromptFile(
      "f.md",
      "<!-- section: a; when: topic:design -->\n\n<!-- include: design -->\n",
    )[0].paragraphs,
    [{ when: [{ topic: "design", present: true }], text: "", include: { topic: "design" } }],
    "a topic alone includes every section; the section line's condition counts",
  );
  refuses(
    "<!-- include: solid -->\n",
    /f\.md:1: an include of topic solid holds the condition topic:solid/u,
  );
  refuses(
    "<!-- when: !topic:solid -->\n<!-- include: solid -->\n",
    /an include of topic solid holds the condition topic:solid/u,
  );
  refuses(
    "<!-- when: topic:solid -->\n<!-- include: solid -->\nMore.\n",
    /f\.md:3: an include line is a paragraph of its own; leave a blank line after it/u,
  );
  refuses(
    "<!-- when: topic:solid -->\nLead.\n<!-- include: solid -->\n",
    /f\.md:3: an include line is a paragraph of its own; leave a blank line before it/u,
  );
  refuses("<!-- include: solid Effects -->\n", /only a `<!-- when: … -->`/u);
  assert.match(
    renderPromptFragmentsModule([
      { name: "f", paragraphs: parse("<!-- when: topic:design -->\n<!-- include: design -->\n") },
    ]),
    /\{ when: \[\{ topic: "design", present: true \}\], text: "", include: \{"topic":"design"\} \},/u,
  );

  const topics = new Map([
    ["catalog", ["directory"]],
    ["solid", ["Effects", "Async and data"]],
  ]);
  const check = (line) =>
    checkGuidanceReferences("f.md", `<!-- when: topic:solid -->\n${line}\n`, topics);
  assert.equal(check('<!-- include: solid "Effects" -->'), 1);
  assert.equal(check("<!-- include: solid -->"), 1);
  assert.throws(
    () => check('<!-- include: solid "Async" -->'),
    /f\.md:2: topic solid has no section "Async"/u,
    "an include names a heading exactly",
  );
  assert.throws(
    () => check("<!-- include: design -->"),
    /f\.md:2: design is not a guidance topic/u,
  );
  assert.throws(
    () => check('<!-- include: catalog "directory" -->'),
    /topic catalog is composed from runtime knowledge; it cannot be included/u,
  );
}

process.stdout.write(
  "gen-prompt-fragments tests: fragment parse, sections, placeholders, tool groups, references, includes, names and refusals\n",
);
