import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, test } from "vitest";

import { REGISTRY } from "../src/registry/diagnostics";

// Conformance family: every diagnostic code named by hand-authored guidance
// exists in the registry. The retired styling topic's separate claim and
// admission tables were removed with that topic; Solid fences execute in
// guidance-fences-conformance.test.ts.

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CORPUS = path.resolve(HERE, "../../../packages/authoring-surface/guidance");

function handAuthoredTopics(): { topic: string; text: string }[] {
  return fs
    .readdirSync(CORPUS)
    .filter((entry) => entry.endsWith(".md"))
    .sort()
    .map((topic) => ({ topic, text: fs.readFileSync(path.join(CORPUS, topic), "utf8") }));
}

/**
 * Every code mention, including common separator and case variations (`kst-type-error`,
 * `KST TYPE_ERROR`). Normalize to the canonical `KST_NAME` spelling before registry lookup.
 */
const codesIn = (text: string): string[] =>
  [
    ...new Set(
      (text.match(/\bKST[\s_-][A-Z0-9]+(?:[_-][A-Z0-9]+)+/gi) ?? []).map((raw) =>
        raw.toUpperCase().replace(/[\s-]/g, "_"),
      ),
    ),
  ].sort();

describe("every diagnostic code the corpus names is a code that exists", () => {
  const topics = handAuthoredTopics();

  test("the hand-authored corpus carries code claims to check", () => {
    expect(topics.length).toBeGreaterThan(0);
    expect(topics.flatMap((topic) => codesIn(topic.text)).length).toBeGreaterThan(0);
  });

  test("a variant spelling normalizes to its registry key", () => {
    expect(codesIn("kst-type-error, KST TYPE_ERROR and KST_TYPE_ERROR")).toEqual([
      "KST_TYPE_ERROR",
    ]);
  });

  test.each(topics)("$topic names only registered codes", ({ text }) => {
    const unregistered = codesIn(text).filter((code) => REGISTRY[code] === undefined);
    expect(unregistered).toEqual([]);
  });
});
