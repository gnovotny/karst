/** Served guidance names current tools and current execution contracts. Its executable example
 * runs against the actual installed project in history-sourced-runtime.test.ts. */
import { describe, expect, test } from "vitest";
import {
  ASK_QUESTIONS_TOOL_SPEC,
  AWAIT_PROGRAM_TOOL_SPEC,
  createCoreAuthoringSurfaceDefinition,
} from "../src/agent-protocol-core.js";
import { sourceTargetToolSpecsV1 } from "../src/source-target-tools.js";
import { GUIDANCE } from "../src/guidance.gen.js";
import { preCapabilityProjection, projectionFor } from "../src/serving.js";

const TOPIC = "programs";
const text = () => GUIDANCE[TOPIC]!.text;

describe("programs guidance topic", () => {
  test("serves request identity only with auth, and storage only with storage", () => {
    expect(preCapabilityProjection().topicNames).toContain(TOPIC);
    expect(projectionFor(undefined).topicNames).toContain(TOPIC);
    expect(preCapabilityProjection().topics.get(TOPIC)?.text).toBe(text());
    expect(projectionFor(undefined).topics.get(TOPIC)?.text).not.toContain("## Request identity");
    expect(projectionFor(undefined).topics.get(TOPIC)?.text).not.toContain("## Server storage");
    const storage = projectionFor({
      authEnabled: false,
      storageEnabled: true,
      authSignup: "invite",
    }).topics.get(TOPIC)?.text;
    expect(storage).toContain("## Server storage");
    expect(storage).not.toContain("## Request identity");
    const enabled = projectionFor({
      authEnabled: true,
      storageEnabled: true,
      authSignup: "invite",
    });
    expect(enabled.topics.get(TOPIC)?.text).toBe(text());
  });

  test("names only current standard source and lifecycle tools", () => {
    const available = new Set(
      [
        AWAIT_PROGRAM_TOOL_SPEC,
        ASK_QUESTIONS_TOOL_SPEC,
        ...createCoreAuthoringSurfaceDefinition(preCapabilityProjection(), undefined, {
          attachedPrograms: true,
        }).toolSpecs,
        ...sourceTargetToolSpecsV1({ resolveTarget: true }),
      ].map((tool) => tool.name),
    );
    const named = [
      ...new Set([...text().matchAll(/`([a-z]+(?:_[a-z]+)+)/gu)].map((match) => match[1]!)),
    ];
    expect(named.length).toBeGreaterThan(0);
    expect(named.filter((tool) => !available.has(tool))).toEqual([]);
  });
});
