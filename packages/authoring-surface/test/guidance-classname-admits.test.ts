import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, test } from "vitest";

import { normalizeGuidanceModule } from "./normalize-guidance";

// Conformance family: every static className literal taught by the served
// corpus must admit. AI-2 retires the styling manual, so an empty population is
// valid; the project attachment now owns styling guidance. Keeping the scan
// makes a later hand-authored className example executable when introduced.

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CORPUS = path.resolve(HERE, "../../../packages/authoring-surface/guidance");

function corpusClassNames(): readonly { topic: string; className: string }[] {
  const found: { topic: string; className: string }[] = [];
  const pattern = /className\s*=\s*\{?\s*(["'])(.*?)\1\s*\}?/g;
  for (const entry of fs.readdirSync(CORPUS).sort()) {
    if (!entry.endsWith(".md")) continue;
    const text = fs.readFileSync(path.join(CORPUS, entry), "utf8");
    for (const match of text.matchAll(pattern)) {
      found.push({ topic: entry, className: match[2]! });
    }
  }
  return found;
}

const moduleFor = (className: string) =>
  `// file: app/main.tsx\nexport function GuidanceExample(props: {}) {\n` +
  `  return <Stack className="${className}" />;\n}\n`;

describe("every className the corpus teaches is one the gate admits", () => {
  test("executes the complete current population", async () => {
    for (const { topic, className } of corpusClassNames()) {
      const result = await normalizeGuidanceModule(moduleFor(className));
      const refusals = result.ok ? [] : [result.diagnostic];
      expect(refusals, `${topic} teaches className="${className}", which the gate refuses`).toEqual(
        [],
      );
      expect(result.ok).toBe(true);
    }
  });
});
