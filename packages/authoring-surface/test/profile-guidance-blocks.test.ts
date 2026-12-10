import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, test } from "vitest";

import {
  GENERATED_BLOCKS,
  HAND_WRITTEN,
  applyProfileBlocks,
  profileBlocks,
  renderProfileBlock,
} from "../../../scripts/gen-guidance.mjs";
import type { ProfileRow } from "../src/profile";
import { PROFILE } from "../src/registry/profile";
import { GUIDANCE } from "../src/guidance.gen";

// Conformance family: `profile-contract` — the guidance half.
//
// The gate half proves what the GATE admits. This half proves what GUIDANCE says about it, and it
// is the only leg that gives the profile registry a production consumer:
// without it a row could be perfectly executed and still teach the agent nothing.
//
// The surviving mechanism is a marker-delimited block for guidance that elects
// to carry profile-derived members. AI-2 retired the broad generated manuals;
// unmarked profile rows are no longer a corpus obligation. Three properties
// remain:
//
//   • placement — every marker names a members-bearing row and is unique;
//   • content  — the block's bullets ARE the row's members, in order, in the
//     source AND in the served bundle;
//   • refusal  — every marker defect is red, on a trigger that is total.
//
// Drift's END-TO-END proof (a stale block making `--check` exit 1) is in
// `scripts/gen-guidance.test.mjs` — see the note above that describe block.

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "../../..");
const SRC_DIR = path.join(REPO_ROOT, "packages", "authoring-surface", "guidance");

const topics: readonly string[] = HAND_WRITTEN;

/** The rows this half must cover: a construct with at least one authored member. */
const MEMBER_BEARING = Object.values(PROFILE)
  .filter((row) => row.authoredMembers.length > 0)
  .map((row) => row.construct)
  .sort();

function diskSource(topic: string): string {
  return fs.readFileSync(path.join(SRC_DIR, `${topic}.md`), "utf8");
}

function beginMarker(construct: string): string {
  return `<!-- profile:begin ${construct} -->`;
}

function endMarker(construct: string): string {
  return `<!-- profile:end ${construct} -->`;
}

/** The whole marker-delimited region for `construct` in `text`, markers included. */
function region(text: string, construct: string): string | null {
  const start = text.indexOf(beginMarker(construct));
  const end = text.indexOf(endMarker(construct));
  if (start === -1 || end === -1 || end < start) return null;
  return text.slice(start, end + endMarker(construct).length);
}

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

// ─── Coverage ───────────────────────────────────────────────────────────────

/** The hand-authored corpus as `applyProfileBlocks` takes it. */
function corpusOnDisk(): Record<string, string> {
  return Object.fromEntries(topics.map((topic) => [`${topic}.md`, diskSource(topic)]));
}

describe("marker placement is validated against the registry", () => {
  test("the corpus places exactly the InlineServerCallableDecl block and the generated blocks", async () => {
    // Driven through the production applier rather than a second regex over the
    // same files. The first cut of this test re-declared
    // `/^<!-- profile:begin (\S+) -->$/` here, which made the suite a second
    // authority on the marker grammar: tighten the rule in `gen-guidance.mjs` and
    // this stays green on the old spelling, or the reverse. A review found it.
    //
    // What this does NOT assert is "exactly one pair per construct". It used to
    // say so, and a reviewer disproved the claim by disabling the applier's
    // duplicate refusal in a copy: `placements` is a Map, so a second pair just
    // overwrites the entry and the key set is unchanged. That property is
    // asserted where it is observable — the served-bundle test below requires
    // each rendered block to appear exactly once — and the refusal itself is
    // covered by the duplicate cases further down. The title now claims only
    // what the body proves.
    //
    // `GENERATED_BLOCKS` (the catalog-themes list) use the same marker form but come from no
    // profile row, so they are placed alongside the profile rows.
    const { placements } = applyProfileBlocks(corpusOnDisk(), await profileBlocks());
    expect([...placements.keys()].sort()).toEqual(
      ["InlineServerCallableDecl", ...GENERATED_BLOCKS.keys()].sort(),
    );
  });

  test("the SERVED bundle carries every block, not just the sources on disk", async () => {
    // The agent reads the bundle. A block correct in `packages/authoring-surface/guidance` and absent
    // from `guidance.gen.ts` would be a registry with a consumer that never sees it.
    const blocks = await profileBlocks();
    const served = topics.map((topic) => GUIDANCE[topic]!.text).join("\n");
    const { placements } = applyProfileBlocks(corpusOnDisk(), blocks);
    for (const construct of placements.keys()) {
      const body = blocks.get(construct);
      expect(body, `${construct} has a rendered block`).toBeTruthy();
      const whole = `${beginMarker(construct)}\n${body}\n${endMarker(construct)}`;
      expect(served.split(whole)).toHaveLength(2); // present exactly once
    }
  });
});

// ─── Content ────────────────────────────────────────────────────────────────

describe("a block's members ARE the row's members", () => {
  test.each(MEMBER_BEARING)("%s's block bullets round-trip to its row", (construct) => {
    const row = PROFILE[construct]!;
    const block = renderProfileBlock(row);
    const bullets = [...block.matchAll(/^- `(.+?)` — (.+)$/gm)];
    expect(bullets.map((m) => m[1])).toEqual(row.authoredMembers.map((m) => m.member));
    expect(bullets.map((m) => m[2])).toEqual(row.authoredMembers.map((m) => m.summary));
    expect(block).toContain(`\`${construct}\``);
  });

  test("each committed block is freshly rendered", async () => {
    const { placements } = applyProfileBlocks(corpusOnDisk(), await profileBlocks());
    const served = topics.map((topic) => GUIDANCE[topic]!.text).join("\n");
    for (const construct of placements.keys()) {
      const row = PROFILE[construct];
      const body = row ? renderProfileBlock(row) : GENERATED_BLOCKS.get(construct);
      expect(body, `${construct} is a profile row or a generated block`).toBeDefined();
      const committed = region(served, construct);
      expect(committed, `${construct} is marked in the served bundle`).not.toBeNull();
      expect(committed).toBe(`${beginMarker(construct)}\n${body}\n${endMarker(construct)}`);
    }
  });
});

// ─── Drift is wired into `--check`, not merely implemented ──────────────────

describe("`gen-guidance.mjs --check` reads the hand-authored blocks", () => {
  test("the committed corpus is fresh", () => {
    const r = runGen("--check");
    expect(r.status, r.stderr).toBe(0);
  });

  // The WIRING proof — that `main()` actually consumes the applier, which no
  // pure test can show — lives in `scripts/gen-guidance.test.mjs`, not here. It
  // has to mutate the real corpus, and this suite runs in a parallel worker
  // alongside `guidance-bundle.test.ts` and the harness's `guidance-freeze` /
  // `guidance-served-bundle`, all of which read that same corpus. A few hundred
  // milliseconds of mutation inside a parallel run is an intermittent red
  // belonging to no diff. The script self-test lane is serial, and CI's
  // `checks` job gates on it.
});

// ─── Every marker defect refuses ────────────────────────────────────────────
//
// The trigger is TOTAL by construction: any line carrying `<!--` or `-->` must
// BE a well-formed marker. A rule that recognized only well-formed markers would
// be silently blind to every near-miss spelling of one, which is the defect this
// leg spent three waves removing from a different guard.

const BLOCKS = new Map<string, string>([["signal", "generated body"]]);

function apply(files: Record<string, string>, blocks = BLOCKS): Record<string, string> {
  return applyProfileBlocks(files, blocks).files;
}

const marked = (body: string): string =>
  `# t\n\n<!-- profile:begin signal -->\n${body}\n<!-- profile:end signal -->\n`;

describe("a marker the generator cannot read refuses at the line", () => {
  test("a well-formed corpus applies", () => {
    expect(apply({ "t.md": marked("stale") })["t.md"]).toBe(marked("generated body"));
  });

  test("applying twice is idempotent", () => {
    const once = apply({ "t.md": marked("stale") });
    expect(apply(once)["t.md"]).toBe(once["t.md"]);
  });

  test("a hand-edited block body is HEALED, not refused", () => {
    // The region is generator-owned and its body is discarded, so nothing in
    // there can hide a stale member list. Refusing on it would leave `write`
    // unable to repair the one thing it owns — the failure mode where the fix
    // for a bad state is "edit it back by hand first".
    const vandalised = marked("<!-- not a marker -->\n```tsx\nconst x = 1;\n```");
    expect(apply({ "t.md": vandalised })["t.md"]).toBe(marked("generated body"));
  });

  // Each case is pinned to the REASON its refusal states, not to `/gen-guidance/`.
  // Every message this applier throws begins with that prefix, so the loose
  // pattern was satisfied by any throw at all: a refactor that made near-misses
  // fail as, say, a coverage error would have left every case here green while
  // the guard they exist for was gone. The family's own standing rule — a reject
  // that fires for the wrong reason looks like proof while proving nothing —
  // applies to this suite as much as to the witnesses it was written for.
  test.each([
    [
      "a comment that is not a marker at all",
      "# t\n\n<!-- TODO: rewrite this -->\n",
      /t\.md:3: an HTML comment that is not a profile marker/,
    ],
    [
      "a marker with no spaces",
      "# t\n\n<!--profile:begin signal-->\n<!-- profile:end signal -->\n",
      /t\.md:3: an HTML comment that is not a profile marker/,
    ],
    [
      "a marker with trailing whitespace",
      "# t\n\n<!-- profile:begin signal --> \n<!-- profile:end signal -->\n",
      /t\.md:3: an HTML comment that is not a profile marker/,
    ],
    [
      "a marker with leading indentation",
      "# t\n\n  <!-- profile:begin signal -->\n<!-- profile:end signal -->\n",
      /t\.md:3: an HTML comment that is not a profile marker/,
    ],
    ["a stray comment close", "# t\n\nnot a marker -->\n", /t\.md:3: an HTML comment that is not/],
    [
      "a marker inside a fenced example",
      "# t\n\n```tsx\n<!-- profile:begin signal -->\n<!-- profile:end signal -->\n```\n",
      /t\.md:4: a profile marker inside a fenced block/,
    ],
  ])("%s refuses for its own reason", (_name, source, reason) => {
    expect(() => apply({ "t.md": source })).toThrow(reason);
  });

  test("a marker naming no row refuses", () => {
    const src =
      "# t\n\n<!-- profile:begin nosuchconstruct -->\n<!-- profile:end nosuchconstruct -->\n";
    expect(() => apply({ "t.md": src, "u.md": marked("x") })).toThrow(
      /`nosuchconstruct` names no profile row with authored members/,
    );
  });

  test("an unclosed marker refuses", () => {
    expect(() => apply({ "t.md": "# t\n\n<!-- profile:begin signal -->\nbody\n" })).toThrow(
      /`signal` is never closed/,
    );
  });

  test("a close with no open refuses", () => {
    expect(() => apply({ "t.md": "# t\n\n<!-- profile:end signal -->\n" })).toThrow(
      /`signal` closes a block that never opened/,
    );
  });

  test("a mismatched close refuses", () => {
    const src = "# t\n\n<!-- profile:begin signal -->\nbody\n<!-- profile:end createMemo -->\n";
    expect(() => apply({ "t.md": src })).toThrow(/`createMemo` closes the open `signal` block/);
  });

  test("a nested open refuses", () => {
    const src =
      "# t\n\n<!-- profile:begin signal -->\n<!-- profile:begin createMemo -->\n<!-- profile:end createMemo -->\n<!-- profile:end signal -->\n";
    expect(() => apply({ "t.md": src })).toThrow(
      /`createMemo` opens inside the still-open `signal` block/,
    );
  });

  test("two pairs for one construct in one topic refuse", () => {
    expect(() => apply({ "t.md": marked("a") + marked("b") })).toThrow(
      /`signal` is already marked at t\.md:3 — one block per construct/,
    );
  });

  test("two pairs for one construct across two topics refuse", () => {
    expect(() => apply({ "t.md": marked("a"), "u.md": marked("b") })).toThrow(
      /`signal` is already marked at t\.md:3 — one block per construct/,
    );
  });

  test("a members-bearing row with no marker is outside the manual contract", () => {
    const blocks = new Map([
      ["signal", "generated body"],
      ["createMemo", "another body"],
    ]);
    expect(apply({ "t.md": marked("x") }, blocks)["t.md"]).toBe(marked("generated body"));
  });

  test("no blocks at all refuses — the coverage check would be vacuous", () => {
    // Both directions of coverage are loops over `blocks`, so an empty map makes
    // the whole check pass while checking nothing. `profileBlocks()` guards its
    // own return; this guards the function whose result is checked.
    expect(() => apply({ "t.md": "# t\n" }, new Map())).toThrow(
      /applyProfileBlocks was given no blocks/,
    );
  });
});

// ─── What the block claims about the gate follows the row ───────────────────

describe("the completeness sentence follows `normalizationMemberAuthority`", () => {
  test("each authority renders its own wording", () => {
    const rendered = ["full", "partial", "none"].map((authority) =>
      renderProfileBlock({
        ...PROFILE["InlineServerCallableDecl"]!,
        normalizationMemberAuthority: authority,
      } as unknown as ProfileRow),
    );
    expect(new Set(rendered).size).toBe(3);
  });

  test("an authority the block has no wording for refuses", () => {
    const row = {
      ...PROFILE["InlineServerCallableDecl"]!,
      normalizationMemberAuthority: "mostly",
    } as unknown as ProfileRow;
    expect(() => renderProfileBlock(row)).toThrow(/has no block wording/);
  });
});
