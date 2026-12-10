// The starter ideas the composer offers on an untouched empty starter: three distinct ideas a page.
import { describe, expect, test } from "vitest";
import { pickStarterIdeas, STARTER_IDEAS } from "../src/panel/starter-ideas";

describe("starter ideas", () => {
  test("a page picks three distinct ideas from the list", () => {
    let seed = 0.37;
    const random = () => (seed = (seed * 9301 + 0.49297) % 1);
    for (let run = 0; run < 20; run += 1) {
      const picked = pickStarterIdeas(random);
      expect(picked).toHaveLength(3);
      expect(new Set(picked.map(({ label }) => label)).size).toBe(3);
      for (const idea of picked) expect(STARTER_IDEAS).toContain(idea);
    }
  });

  test("every idea has a short label and a prompt", () => {
    for (const { label, prompt } of STARTER_IDEAS) {
      expect(label.length).toBeLessThanOrEqual(20);
      expect(prompt.length).toBeGreaterThan(40);
    }
  });
});
