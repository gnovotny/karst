/**
 * `get_guidance` advertises the roster the deployment actually serves.
 * Roster is derived from `projection.topics` (the same map `serveGuidance`
 * answers from). Purposes come from each topic's `# <topic> — <purpose>`
 * opener — not a hand-kept table in this package.
 */
import { describe, expect, test } from "vitest";

import { createCoreAuthoringSurfaceDefinition } from "../src/agent-protocol-core";
import type { FeatureFlags } from "@karst/app-host/feature-flags";
import { projectionFor, serveGuidance, type ServingProjection } from "../src/serving";
import {
  serveGuidance as readGuidance,
  preCapabilityProjection as unfilteredGuidance,
} from "../src/serving";

const getGuidance = (topic: string, section?: string) =>
  readGuidance(topic, section, unfilteredGuidance());
import { GUIDANCE } from "../src/guidance.gen";

/** The `get_guidance` description as an agent reads it off the wire. */
async function advertisedGuidanceDescription(
  hostCapabilities?: FeatureFlags,
  servingProjection?: ServingProjection,
): Promise<string> {
  const projection = servingProjection ?? projectionFor(hostCapabilities);
  return (
    createCoreAuthoringSurfaceDefinition(projection).toolSpecs.find(
      (tool) => tool.name === "get_guidance",
    )?.description ?? ""
  );
}

/** The tail of a served topic's `# <topic> — <purpose>` opening line. */
function servedPurpose(projection: ServingProjection, topic: string): string {
  const first =
    projection.topics
      .get(topic)!
      .text.split("\n")
      .find((l) => l.trim().length > 0) ?? "";
  return first.slice(first.indexOf(" — ") + " — ".length).trim();
}

const STORAGE_POSTURE: FeatureFlags = {
  authEnabled: true,
  storageEnabled: true,
  authSignup: "invite",
};

describe("the `get_guidance` description advertises the served roster (contract qualification item 3)", () => {
  test("it names every topic the deployment serves — set equality, both directions", async () => {
    const description = await advertisedGuidanceDescription();
    const served = projectionFor(undefined).topicNames;

    // Counting matches is not set equality: a description missing one real topic
    // plus one invented name would satisfy a length check.
    const missing = served.filter((topic) => !description.includes(topic));
    expect(missing, "served topics absent from the advertisement").toEqual([]);
  }, 120_000);

  test("each topic is advertised with the purpose its OWN served text states", async () => {
    const description = await advertisedGuidanceDescription();
    const projection = projectionFor(undefined);

    for (const topic of projection.topicNames) {
      expect(description, `purpose advertised for "${topic}"`).toContain(
        servedPurpose(projection, topic),
      );
    }
  }, 120_000);

  /**
   * The discriminating pair. The withheld half alone is satisfied by a server
   * that advertises nothing; the served half is what makes it a roster.
   */
  test("a topic the deployment WITHHOLDS is not advertised", async () => {
    const description = await advertisedGuidanceDescription();
    expect(projectionFor(undefined).topicNames).not.toContain("storage");
    expect(description).not.toContain("storage");
  }, 120_000);

  test("…and the SAME topic IS advertised when the deployment composed the lane", async () => {
    const description = await advertisedGuidanceDescription(STORAGE_POSTURE);
    expect(projectionFor(STORAGE_POSTURE).topicNames).toContain("storage");
    expect(description).toContain("storage");
    expect(description).toContain(servedPurpose(projectionFor(STORAGE_POSTURE), "storage"));
  }, 120_000);

  /**
   * Fail closed. A topic whose text does not open in the `# <name> — <purpose>`
   * form still has to be REACHABLE — dropping it from the roster would advertise
   * a set smaller than the one served, which is the failure mode this whole
   * advertisement exists to remove. It contributes its bare name and no invented
   * purpose.
   */
  test("a topic with no `# name — purpose` heading is advertised by name only", async () => {
    const base = projectionFor(STORAGE_POSTURE);
    const headless = { ...base.topics.get("storage")!, text: "no heading here\n\nbody\n" };
    const projection: ServingProjection = {
      ...base,
      topics: new Map([...base.topics, ["storage", headless]]),
    };

    const description = await advertisedGuidanceDescription(STORAGE_POSTURE, projection);
    expect(description).toContain("storage");
    expect(description).not.toContain("no heading here");
  }, 120_000);

  test("the advertisement still meets the fluency bar", async () => {
    const description = await advertisedGuidanceDescription();
    expect(description.length).toBeGreaterThan(80);
    expect(description).toContain("topic");
    expect(description).toContain("section");
  }, 120_000);
});

describe("an unknown topic steers to the served topic that uniquely teaches its name", () => {
  test("a name taught by no served topic keeps the advertised roster", () => {
    const projection = projectionFor(undefined);
    const topic = "name-that-no-served-topic-teaches";
    const served = serveGuidance(topic, undefined, projection);

    expect([...projection.topics.values()].some(({ text }) => text.includes(topic))).toBe(false);
    expect("diagnostic" in served).toBe(true);
    if (!("diagnostic" in served)) return;
    expect(served).toMatchObject({
      diagnostic: {
        code: "KST_GUIDANCE_TOPIC_NOT_FOUND",
        repair: {
          id: "choose-available-topic",
          params: { topic, available: projection.topicNames },
        },
      },
    });
    expect(served.diagnostic.repair?.params).not.toHaveProperty("taughtBy");
  });
});

/**
 * THE INVERSE DIRECTION (#593): a served topic must not point at one that is not.
 *
 * The block above pins the ADVERTISEMENT against the roster. This one pins the
 * CROSS-REFERENCES: `agent-loop` teaches *"Read the roster, do not memorize one"*
 * precisely so an agent never spends a call on a name that is not there — and the
 * corpus was then handing out such names itself. Every one is a guaranteed KST_GUIDANCE_TOPIC_NOT_FOUND
 * and a wasted round trip out of a budgeted turn.
 *
 * Measured 2026-08-05 before the repair: EIGHT occurrences of four unservable names
 * across four served topics — `crud-patterns` x3 and `scaffold` x1 in
 * `server-operations`, `diagnostics` in `storage` and `styling`, and `files` in
 * `statements`. Two causes, both invisible to any check that existed: withholding a
 * topic orphaned every reference to it, and `files` names a topic
 * that has **never existed at any commit** — wrong the day it was written.
 *
 * ## Why the population is derived and why it is not the served roster
 *
 * The names to look for come from `Object.keys(GUIDANCE)` — the whole authored corpus,
 * including topics the projection withholds. A hand-list would go stale on the next
 * mint; the served roster alone cannot work, because the whole failure mode is a name
 * that IS a topic and is NOT served.
 *
 * ## Why this runs at every posture
 *
 * A reference can resolve pre-capability and dangle at a posture that withholds its
 * target. Since the storage arm's control IS a closed-posture surface, so that
 * is a real reader, not a hypothetical one.
 *
 * ## The exemption list, and why it is not a loophole
 *
 * A name can be both a topic and a grammar keyword, and such a pair is exempted BY SITE
 * (source topic + name), never by name alone, so a genuine topic pointer from any other
 * topic still reds. Every exemption is asserted to still occur, so it cannot outlive the
 * sentence that earned it.
 *
 * THE LIST IS EMPTY, and that is the mechanism working, not a weakening. The
 * scaffold macro is not expanded on the project-native surface (no registered
 * input class names a macro). The two exemption tests below are no-ops over an
 * empty list and re-arm the moment a row is added.
 */
describe("no served topic points at a topic that is not served (#593)", () => {
  /** Every authored topic name, withheld ones included — the corpus is the enumerator. */
  const CORPUS_TOPICS = Object.keys(GUIDANCE);

  /** `sourceTopic -> name` pairs that are references to a construct, not to a topic. */
  const KEYWORD_EXEMPTIONS: ReadonlyArray<{ source: string; name: string; why: string }> = [];

  const OPEN = { authEnabled: true, storageEnabled: true, authSignup: "invite" } as FeatureFlags;

  /** The surfaces a reader can actually be served from. */
  function surfaces(): Array<{ label: string; roster: string[]; text: (t: string) => string }> {
    const viaProjection = (label: string, config: FeatureFlags | undefined) => {
      const projection = projectionFor(config);
      return {
        label,
        roster: [...projection.topicNames],
        text: (t: string) => {
          const served = serveGuidance(t, undefined, projection);
          return "diagnostic" in served ? "" : served.text;
        },
      };
    };
    const miss = getGuidance("__all-topics__");
    const preRoster =
      "diagnostic" in miss
        ? ((miss.diagnostic.repair?.params?.["available"] as string[]) ?? [])
        : [];
    return [
      {
        label: "pre-capability",
        roster: preRoster,
        text: (t: string) => {
          const served = getGuidance(t);
          return "diagnostic" in served ? "" : served.text;
        },
      },
      viaProjection("closed posture (storage arm C)", undefined),
      viaProjection("open posture (storage arm U)", OPEN),
    ];
  }

  /** Unresolvable references on one surface, as `source -> name` with a count. */
  function danglingOn(surface: {
    roster: string[];
    text: (t: string) => string;
  }): Array<{ source: string; name: string; count: number }> {
    const served = new Set(surface.roster);
    const found: Array<{ source: string; name: string; count: number }> = [];
    for (const source of surface.roster) {
      const body = surface.text(source);
      for (const name of CORPUS_TOPICS) {
        if (served.has(name)) continue;
        const count = [...body.matchAll(new RegExp(`\`${name}\``, "g"))].length;
        if (count === 0) continue;
        if (KEYWORD_EXEMPTIONS.some((e) => e.source === source && e.name === name)) continue;
        found.push({ source, name, count });
      }
    }
    return found;
  }

  test("the enumerator and the surfaces are non-empty before anything is asserted absent", () => {
    // Without this the assertions below hold by searching nothing for nothing.
    expect(CORPUS_TOPICS.length).toBeGreaterThan(1);
    const [pre, closed, open] = surfaces();
    expect(pre!.roster.length).toBeGreaterThan(1);
    expect(pre!.text(pre!.roster[0]!).length).toBeGreaterThan(0);
    expect(closed!.roster).toEqual([
      "application",
      "asking-the-user",
      "attached-programs",
      "data",
      "design",
      "gaps-and-restrictions",
      "programs",
      "revisions",
      "server-operations",
      "server-rendering",
      "solid",
      "templates",
      "themes",
    ]);
    expect(closed!.text("gaps-and-restrictions").length).toBeGreaterThan(0);
    expect(closed!.text("server-operations").length).toBeGreaterThan(0);
    expect(closed!.text("solid").length).toBeGreaterThan(0);
    expect(open!.roster.length).toBeGreaterThan(0);
    expect(open!.text(open!.roster[0]!).length).toBeGreaterThan(0);
    // The withheld set must be non-empty too, or there is nothing that COULD dangle.
    const preRoster = new Set(surfaces()[1]!.roster);
    expect(CORPUS_TOPICS.filter((t) => !preRoster.has(t)).length).toBeGreaterThan(0);
  });

  test("the detector finds a planted reference — it is not vacuous", () => {
    // The assertions below are absence claims. This proves the thing making them
    // can actually see a violation, using the same function they call.
    const withheld = CORPUS_TOPICS.find((t) => !new Set(surfaces()[1]!.roster).has(t))!;
    const planted = danglingOn({
      roster: ["agent-loop"],
      text: () => `prose that points at the \`${withheld}\` topic`,
    });
    expect(planted).toEqual([{ source: "agent-loop", name: withheld, count: 1 }]);
  });

  test("nothing dangles on the pre-capability surface", () => {
    expect(danglingOn(surfaces()[0]!)).toEqual([]);
  });

  test("nothing dangles at either legal deployment posture", () => {
    for (const surface of surfaces().slice(1)) {
      expect(
        danglingOn(surface),
        `${surface.label}: a served topic references a topic this posture withholds — ` +
          "the reader spends a call to be told it does not exist",
      ).toEqual([]);
    }
  });

  test("every keyword exemption still occurs — it cannot outlive its sentence", () => {
    const pre = surfaces()[0]!;
    for (const exemption of KEYWORD_EXEMPTIONS) {
      expect(pre.roster, `exemption source ${exemption.source} is not served`).toContain(
        exemption.source,
      );
      expect(
        pre.text(exemption.source).includes(`\`${exemption.name}\``),
        `the ${exemption.source} -> ${exemption.name} exemption no longer occurs; delete it`,
      ).toBe(true);
    }
  });

  test("an exemption covers the construct spelling only, never a topic pointer", () => {
    // `scaffold` is exempt in `statements` as a grammar keyword. If that topic ever
    // says "see the `scaffold` topic", the exemption would hide a real dangling
    // pointer — so the pointer spelling is refused independently of the exemption.
    const pre = surfaces()[0]!;
    for (const exemption of KEYWORD_EXEMPTIONS) {
      const body = pre.text(exemption.source);
      for (const spelling of [
        new RegExp(`the \`${exemption.name}\` topic`),
        new RegExp(`see (the )?\`${exemption.name}\``),
      ]) {
        expect(
          spelling.test(body),
          `${exemption.source} points at \`${exemption.name}\` AS A TOPIC; the keyword ` +
            "exemption must not cover that",
        ).toBe(false);
      }
    }
  });
});
