import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, test } from "vitest";
import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";

import {
  serveGuidance as readGuidance,
  preCapabilityProjection as unfilteredGuidance,
} from "../src/serving";

const getGuidance = (topic: string, section?: string) =>
  readGuidance(topic, section, unfilteredGuidance());
import { projectionFor } from "../src/serving";
import { GUIDANCE, GUIDANCE_VERSION } from "../src/guidance.gen";

// Conformance family: version-matched guidance bundle v0 + freshness gate
// Authored under `packages/authoring-surface/guidance/*`, assembled
// into `packages/authoring-surface/src/guidance.gen.ts` by `scripts/gen-guidance.mjs`.
// `--check` exits 0 iff the committed bundle matches a fresh generation;
// version is blake3 of sorted `packages/authoring-surface/guidance/*` sources.

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "../../..");
/** The guidance topics. */
const TOPICS = [
  "application",
  "asking-the-user",
  "attached-programs",
  "auth",
  "data",
  "design",
  "gaps-and-restrictions",
  "programs",
  "revisions",
  "server-operations",
  "server-rendering",
  "solid",
  "storage",
  "templates",
  "themes",
].sort();

function runGen(...args: string[]): { status: number; stdout: string; stderr: string } {
  try {
    const stdout = execFileSync("node", ["scripts/gen-guidance.mjs", ...args], {
      cwd: REPO_ROOT,
      encoding: "utf8",
    });
    return { status: 0, stdout, stderr: "" };
  } catch (e: unknown) {
    const err = e as { status?: number; stdout?: string; stderr?: string };
    return { status: err.status ?? 1, stdout: err.stdout ?? "", stderr: err.stderr ?? "" };
  }
}

describe("guidance bundle — freshness gate (#21a cmp discipline)", () => {
  test("`gen-guidance.mjs --check` exits 0 when guidance.gen.ts is fresh", () => {
    const r = runGen("--check");
    expect(r.status).toBe(0);
  });
});

describe("guidance bundle — version is blake3 over sorted sources", () => {
  test("GUIDANCE_VERSION is a blake3 digest and matches a fresh generation", () => {
    expect(GUIDANCE_VERSION).toMatch(new RegExp(`^b3:[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}$`));
    const fresh = runGen("--print-version");
    expect(fresh.status).toBe(0);
    expect(fresh.stdout.trim()).toBe(GUIDANCE_VERSION);
  });
});

describe("guidance bundle — the guidance topics", () => {
  test("the bundle carries exactly the guidance topics", () => {
    expect(Object.keys(GUIDANCE).sort()).toEqual(TOPICS);
  });

  test("an unknown topic misses with KST_GUIDANCE_TOPIC_NOT_FOUND listing every SERVED topic", () => {
    const r = getGuidance("stdlib");
    if (!("diagnostic" in r)) throw new Error("expected diagnostic");
    expect(r.diagnostic.code).toBe("KST_GUIDANCE_TOPIC_NOT_FOUND");
    expect(r.diagnostic.repair!.id).toBe("choose-available-topic");
    const available = r.diagnostic.repair!.params?.["available"] as string[];
    expect([...available].sort()).toEqual(TOPICS);
  });

  test.each(["agent-loop", "language", "diagnostics", "crud-patterns", "scaffold", "seeding"])(
    "%s is absent from the corpus and retrieval",
    (topic) => {
      expect(Object.hasOwn(GUIDANCE, topic)).toBe(false);
      expect(getGuidance(topic)).toMatchObject({
        diagnostic: { code: "KST_GUIDANCE_TOPIC_NOT_FOUND" },
      });
    },
  );

  test("the served date-input example roundtrips calendar dates in positive and negative timezones", () => {
    const served = getGuidance("data", "collection schema and durable operations");
    if ("diagnostic" in served) throw new Error("expected collection guidance");
    const example = /```js\n([\s\S]*?)\n```/.exec(served.text)?.[1];
    if (example === undefined) throw new Error("missing date-input example");
    for (const timezone of ["Europe/Zurich", "America/New_York"]) {
      const script = `
        const results = ["2026-10-20", "2026-03-29", ""].map(value => {
          ${example}
          return { inputValue, instant: dueDate?.toISOString() ?? null };
        });
        process.stdout.write(JSON.stringify({ timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, results }));
      `;
      const result = JSON.parse(
        execFileSync(process.execPath, ["-e", script], {
          encoding: "utf8",
          env: { ...process.env, TZ: timezone },
        }),
      );
      expect(result).toEqual({
        timezone,
        results: [
          { inputValue: "2026-10-20", instant: "2026-10-20T00:00:00.000Z" },
          { inputValue: "2026-03-29", instant: "2026-03-29T00:00:00.000Z" },
          { inputValue: "", instant: null },
        ],
      });
    }
  });

  test("global gaps and restrictions are served independent of posture", () => {
    const topic = GUIDANCE["gaps-and-restrictions"];
    expect(projectionFor(undefined).topics.get("gaps-and-restrictions")?.text).toBe(topic.text);
  });
});
