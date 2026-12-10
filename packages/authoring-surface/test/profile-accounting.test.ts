import { describe, expect, test } from "vitest";

import type {
  ProfileExclusion,
  ProfileRosterExpansion,
  ProfileRosterOrigin,
  ProfileRow,
} from "../src/profile";
import { OUT_OF_UNIVERSE, PROFILE, ROSTER_EXPANSIONS } from "../src/registry/profile";

import {
  PROFILE_ROSTERS,
  rosterAccountingProblems,
  // @ts-expect-error — the lint is a plain .mjs script; its accounting seam is imported here.
} from "../../../scripts/lint-profile-registry.mjs";

type Accounting = {
  readonly rows: readonly Pick<ProfileRow, "construct" | "rosterOrigin">[];
  readonly exclusions: readonly ProfileExclusion[];
  readonly expansions: readonly ProfileRosterExpansion[];
};

const validate = (accounting: Accounting, rosters: Readonly<Record<string, readonly string[]>>) => {
  const problems: string[] = rosterAccountingProblems(accounting, rosters);
  if (problems.length > 0) throw new Error(problems.join("\n"));
};

const LIVE_ACCOUNTING: Accounting = {
  rows: Object.values(PROFILE),
  exclusions: Object.values(OUT_OF_UNIVERSE),
  expansions: ROSTER_EXPANSIONS,
};

describe("the profile registry accounts for the exported rosters", () => {
  test("the live rows, exclusions, and declared expansions are total", () => {
    expect(() => validate(LIVE_ACCOUNTING, PROFILE_ROSTERS)).not.toThrow();
  });

  test("dropping one live exclusion leaves its roster member unclaimed", () => {
    const { entity: _entity, ...rest } = OUT_OF_UNIVERSE;
    expect(_entity, "the entity exclusion mutation anchor must exist").toBeDefined();
    expect(() =>
      validate({ ...LIVE_ACCOUNTING, exclusions: Object.values(rest) }, PROFILE_ROSTERS),
    ).toThrow(/`AUTHORED_DECLARATION_KINDS` member `entity` is unclaimed/);
  });

  test("native action/query leaves are explicitly accounted outside authored profile rows", () => {
    expect(OUT_OF_UNIVERSE["native-action-guidance"]!.rosterOrigin).toEqual([
      { roster: "ACTION_DECL_KINDS", member: "CoreActionDecl" },
      { roster: "ACTION_DECL_KINDS", member: "RouterClientActionDecl" },
      { roster: "ACTION_DECL_KINDS", member: "RouterServerActionDecl" },
    ]);
    expect(OUT_OF_UNIVERSE["native-query-guidance"]!.rosterOrigin).toEqual([
      { roster: "QUERY_DECL_KINDS", member: "RouterClientQueryDecl" },
      { roster: "QUERY_DECL_KINDS", member: "RouterServerQueryDecl" },
      { roster: "SERVER_QUERY_DECLARATION_KINDS", member: "RouterServerQueryDecl" },
    ]);
    expect(OUT_OF_UNIVERSE["native-action-guidance"]!.reason).toMatch(/Current native Solid/);
    expect(OUT_OF_UNIVERSE["native-query-guidance"]!.reason).toMatch(/Current native Router/);
  });
});

const A_A: ProfileRosterOrigin = { roster: "A", member: "a" };
const B_B: ProfileRosterOrigin = { roster: "B", member: "b" };
const FIXTURE_ROSTERS = { A: ["a", "exp"], B: ["b"] } as const;
const CONTROL: Accounting = {
  rows: [{ construct: "row-a", rosterOrigin: [A_A] }],
  exclusions: [{ construct: "excluded-b", rosterOrigin: [B_B], reason: "outside" }],
  expansions: [{ roster: "A", member: "exp", expandsTo: "B" }],
};

describe("the exactly-once proving mutation", () => {
  test("the control registry is green with every claim present once", () => {
    expect(() => validate(CONTROL, FIXTURE_ROSTERS)).not.toThrow();
  });

  test("removing one roster member's claim is red", () => {
    const missing: Accounting = {
      ...CONTROL,
      rows: [{ construct: "row-a", rosterOrigin: null }],
    };
    expect(() => validate(missing, FIXTURE_ROSTERS)).toThrow(/`A` member `a` is unclaimed/);
  });

  test("claiming one roster member twice is red", () => {
    const doubled: Accounting = {
      ...CONTROL,
      exclusions: [{ construct: "excluded-b", rosterOrigin: [B_B, A_A], reason: "outside" }],
    };
    expect(() => validate(doubled, FIXTURE_ROSTERS)).toThrow(/`A` member `a` is claimed 2 times/);
  });
});

describe("every registry claim resolves", () => {
  test("a claim naming an undeclared roster is red", () => {
    const unknownRoster: Accounting = {
      ...CONTROL,
      rows: [{ construct: "row-a", rosterOrigin: [{ roster: "MISSING", member: "a" }] }],
    };
    expect(() => validate(unknownRoster, FIXTURE_ROSTERS)).toThrow(
      /row `row-a` claims undeclared roster `MISSING`/,
    );
  });

  test("a claim naming a member absent from its roster is red", () => {
    const unknownMember: Accounting = {
      ...CONTROL,
      rows: [{ construct: "row-a", rosterOrigin: [{ roster: "A", member: "missing" }] }],
    };
    expect(() => validate(unknownMember, FIXTURE_ROSTERS)).toThrow(
      /row `row-a` claims `A` member `missing`, which is not in that roster/,
    );
  });

  test("an exclusion with no claim is red", () => {
    const claimless: Accounting = {
      ...CONTROL,
      exclusions: [{ construct: "excluded-b", rosterOrigin: [], reason: "outside" }],
    };
    expect(() => validate(claimless, FIXTURE_ROSTERS)).toThrow(
      /exclusion `excluded-b` claims no roster member/,
    );
  });
});

describe("expansions are declared, resolvable, and acyclic", () => {
  test("an expansion naming an undeclared target roster is red", () => {
    const unknownTarget: Accounting = {
      ...CONTROL,
      expansions: [{ roster: "A", member: "exp", expandsTo: "MISSING" }],
    };
    expect(() => validate(unknownTarget, FIXTURE_ROSTERS)).toThrow(
      /names undeclared target roster `MISSING`/,
    );
  });

  test("a cycle in the declared expansion graph is red", () => {
    const cycle: Accounting = {
      rows: [{ construct: "row-a", rosterOrigin: [A_A] }],
      exclusions: [],
      expansions: [
        { roster: "A", member: "exp", expandsTo: "B" },
        { roster: "B", member: "b", expandsTo: "A" },
      ],
    };
    expect(() => validate(cycle, FIXTURE_ROSTERS)).toThrow(/roster expansion cycle: A -> B -> A/);
  });

  test("an expansion to an empty target roster is red", () => {
    const emptyTarget: Accounting = {
      rows: [],
      exclusions: [],
      expansions: [{ roster: "A", member: "exp", expandsTo: "B" }],
    };
    const rosters = { A: ["exp"], B: [] } as const;

    expect(() => validate(emptyTarget, rosters)).toThrow(
      /expansion `A`\/`exp` targets empty roster `B`/,
    );
  });
});
