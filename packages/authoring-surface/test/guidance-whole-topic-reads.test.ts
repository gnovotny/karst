// A whole-topic get_guidance read answers the topic, or its outline when the topic is over
// `WHOLE_TOPIC_LIMIT_BYTES` (`serving.ts`). The prompts tell the agent to read some topics whole,
// so each of those must stay under the limit or the read costs the agent a second call.
import { describe, expect, test } from "vitest";

import { createCoreAuthoringSurfaceDefinition } from "../src/agent-protocol-core";
import {
  composeGuidanceServing,
  generatedGuidanceProjectionAdapter,
} from "../src/guidance-serving";
import { projectionFor } from "../src/serving";

/**
 * The topics a prompt or another topic tells the agent to read whole (`read topic design`,
 * `read get_guidance topic asking-the-user`, a topic named without a section).
 */
const READ_WHOLE = [
  "asking-the-user",
  "design",
  "gaps-and-restrictions",
  "server-rendering",
  "themes",
] as const;

describe("get_guidance's whole-topic reads", () => {
  // Every capability on: the largest served text of each topic.
  const projection = projectionFor({
    authEnabled: true,
    storageEnabled: true,
    authSignup: "invite",
  });
  const read = async (composed: boolean, topic: string, section?: string): Promise<string> => {
    const surface = createCoreAuthoringSurfaceDefinition(
      projection,
      composed
        ? composeGuidanceServing([generatedGuidanceProjectionAdapter(projection)])
        : undefined,
    ).createSurface({});
    const result = (await surface.call(
      "get_guidance",
      { topic, ...(section === undefined ? {} : { section }) },
      {
        revision: 1,
        invocationId: "ati1_b3:33333333333333333333333333333333",
        transport: "mcp",
      },
    )) as { value: { text: string } };
    return result.value.text;
  };

  test.each([false, true])(
    "a long topic answers its outline in composed=%s serving",
    async (composed) => {
      for (const topic of ["templates", "server-operations", "solid", "programs"]) {
        const served = projection.topics.get(topic)!;
        const outline = await read(composed, topic);
        expect(served.text.length).toBeGreaterThan(16_384);
        expect(outline.length).toBeLessThan(4_096);
        expect(outline.startsWith(`# ${topic} `)).toBe(true);
        expect(outline).toContain("so this is its outline");
        for (const section of served.sections)
          expect(outline).toContain(`- ${section.heading}\n`.trimEnd());
        // The section it lists is served in full.
        const first = served.sections[0]!;
        expect(await read(composed, topic, first.heading)).toBe(first.text);
      }
    },
  );

  test.each([false, true])(
    "each topic the agent is told to read whole stays whole in composed=%s serving",
    async (composed) => {
      for (const topic of READ_WHOLE) {
        const served = projection.topics.get(topic)!;
        expect(new TextEncoder().encode(served.text).length, topic).toBeLessThanOrEqual(16_384);
        expect(await read(composed, topic), `${topic} reads whole`).toBe(served.text);
      }
    },
  );
});
