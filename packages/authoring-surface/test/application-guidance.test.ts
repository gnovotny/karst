/** The application and templates topics name current tools and valid examples, and the prompt names their sections. */
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";
import { describe, expect, test } from "vitest";
import {
  AWAIT_PROGRAM_TOOL_SPEC,
  createCoreAuthoringSurfaceDefinition,
} from "../src/agent-protocol-core.js";
import { promptFragmentContextV1, renderPromptSections } from "../src/prompt-fragment.js";
import { PROMPT_FRAGMENTS } from "../src/prompt-fragments.gen.js";
import { sourceTargetToolSpecsV1 } from "../src/source-target-tools.js";
import { GUIDANCE } from "../src/guidance.gen.js";
import { ownApplicationWriteRequestV1 } from "../src/application-projection-contract.js";
import { preCapabilityProjection, projectionFor } from "../src/serving.js";

const TOPIC = "templates";
const TOPICS = ["application", "templates"] as const;
const text = () => GUIDANCE[TOPIC]!.text;
const bothTexts = () => TOPICS.map((topic) => GUIDANCE[topic]!.text).join("\n");
const section = (heading: string) =>
  GUIDANCE.application!.sections.find((entry) => entry.heading === heading)!.text.replace(
    /\s+/gu,
    " ",
  );

describe("application and templates guidance topics", () => {
  test("serves everywhere, and withholds auth- and storage-gated passages by posture", () => {
    expect(preCapabilityProjection().topics.get(TOPIC)?.text).toBe(text());
    expect(
      projectionFor({ authEnabled: true, storageEnabled: true, authSignup: "invite" }).topics.get(
        TOPIC,
      )?.text,
    ).toBe(text());
    const authOff = projectionFor({
      authEnabled: false,
      storageEnabled: true,
      authSignup: "invite",
    }).topics.get(TOPIC)!.text;
    const closed = projectionFor(undefined).topics.get(TOPIC)!.text;
    expect(authOff).not.toBe(text());
    expect(closed).not.toBe(authOff);
  });

  test("names current tools", () => {
    const available = new Set(
      [
        AWAIT_PROGRAM_TOOL_SPEC,
        ...createCoreAuthoringSurfaceDefinition(preCapabilityProjection(), undefined, {
          attachedPrograms: true,
        }).toolSpecs,
        ...sourceTargetToolSpecsV1({ resolveTarget: true }),
      ].map((tool) => tool.name),
    );
    const named = [
      ...new Set([...bothTexts().matchAll(/`([a-z]+(?:_[a-z]+)+)/gu)].map((match) => match[1]!)),
    ];
    expect(named.length).toBeGreaterThan(0);
    expect(named.filter((tool) => !available.has(tool))).toEqual([]);
  });

  test("the prompt names every section of the topic", () => {
    // Quoted, as the prompt generator checks every name it quotes against the topic's headings.
    // prompts/outcomes.md section structure, in the project role.
    const structure = renderPromptSections(
      PROMPT_FRAGMENTS,
      ["outcomes:structure"],
      promptFragmentContextV1("project", new Set(), true),
    )[0]!.text;
    const unnamed = TOPICS.flatMap((topic) =>
      GUIDANCE[topic]!.sections.map((entry) => entry.heading),
    ).filter((heading) => !structure.includes(JSON.stringify(heading)));
    expect(unnamed).toEqual([]);
  });

  test("every JSON example is a valid input of the tool it shows", () => {
    const fences = [...bothTexts().matchAll(/^```json\n([\s\S]*?)\n```$/gmu)].map(
      (match) => JSON.parse(match[1]!) as Record<string, unknown>,
    );
    const validator = new AjvJsonSchemaValidator();
    const input = (tool: string) =>
      validator.getValidator(
        sourceTargetToolSpecsV1().find((spec) => spec.name === tool)!.inputSchema as never,
      );
    const placement = { kind: "new-module", path: "src/Dashboard.tsx" };
    // A batch with references and a merged update, a RecordList create on a program, the
    // optional-fields assembly update, and a dashboard's template and fills, which a create takes
    // with a placement. The tool owns a request without its target.
    const write = (request: Record<string, unknown>) => {
      expect(input("application_write")(request)).toMatchObject({ valid: true });
      const { target: _target, ...owned } = request;
      expect(() => ownApplicationWriteRequestV1(owned, { routable: true })).not.toThrow();
    };
    expect(fences).toHaveLength(4);
    write(fences[0]!);
    expect(() => ownApplicationWriteRequestV1(fences[0])).not.toThrow();
    expect(fences[1]!.target).toEqual({ kind: "program", programId: "projects" });
    write(fences[1]!);
    write(fences[2]!);
    expect(Object.keys(fences[3]!)).toEqual(["template", "fills"]);
    write({ operations: [{ kind: "instance.create", ...fences[3], placement }] });
    // The inline request section One-entry writes reports on.
    const inline = /`(\{\s*"operations":[^`]*\})`/u.exec(section("One-entry writes"))![1]!;
    write(JSON.parse(inline) as Record<string, unknown>);
  });
});
