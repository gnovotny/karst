import { describe, expect, test } from "vitest";

import type { ProfileMember, ProfileRefusal, ProfileRow } from "../src/profile";
import { OUT_OF_UNIVERSE, PROFILE } from "../src/registry/profile";
import { REGISTRY } from "../src/registry/diagnostics";

import {
  profileLintProblems,
  profileRowProblems,
  refusalCodeProblems,
  witnessProblems,
  // @ts-expect-error — the lint is a plain .mjs script; its pure checks are imported here.
} from "../../../scripts/lint-profile-registry.mjs";

// Registry integrity for the `profile-contract` family. Every defect below must be RED in the lint
// rather than letting a row quietly claim less than it appears to.

const WITNESS =
  "// file: app/main.tsx\nexport function CompanyForm(props: {}) {\n  return <Button>Save</Button>;\n}\n";
const BASELINE =
  '// file: app/main.tsx\nexport function Scaffolding(props: {}) {\n  return <span id="t">x</span>;\n}\n';

const member = (overrides: Partial<ProfileMember> = {}): ProfileMember => ({
  member: "(<args>)",
  summary: "a summary",
  exercises: "<Button>Save</Button>",
  witnesses: [WITNESS],
  ...overrides,
});

const refusal = (overrides: Partial<ProfileRefusal> = {}): ProfileRefusal => ({
  code: "KST_INVALID_JSX_ATTRIBUTE_OR_CHILD",
  reason: "a reason tail",
  member: null,
  source: WITNESS,
  ...overrides,
});

/** A well-formed row; `none` authority with no refusals is self-consistent. */
const row = (overrides: Partial<ProfileRow> = {}): ProfileRow => ({
  construct: "invocation",
  rosterOrigin: [{ roster: "SERVER_OPERATION_DECLARATION_KINDS", member: "ActionDecl" }],
  owner: "the action normalizer",
  comparisonTarget: "`useAction` + `useSubmission`",
  comparisonVersion: "Solid Router 0.16",
  classification: "adapted",
  normalizationMemberAuthority: "none",
  observableObligations: "latest-only presented state",
  documentedDivergence: "no `useSubmissions` equivalent",
  behavioralFamily: "v01-server-operation-query",
  ejectMapping: "a `useAction` wrapper",
  authoredMembers: [member()],
  baseline: BASELINE,
  refusals: [],
  ...overrides,
});

const problems = (r: ProfileRow): string[] => profileRowProblems({ [r.construct]: r });
const membered = (m: Partial<ProfileMember>) =>
  problems(row({ authoredMembers: [member(m)] })).join("\n");

describe("the lint refuses a row that claims more than it carries", () => {
  test("a well-formed row is clean (the vacuity guard)", () => {
    expect(problems(row())).toEqual([]);
  });

  test("an empty registry is red", () => {
    expect(profileRowProblems({})).toEqual(["the profile registry has no rows"]);
  });

  test("a row keyed under another construct's name is red", () => {
    expect(profileRowProblems({ other: row() }).join("\n")).toMatch(
      /row key "other" names construct "invocation"/,
    );
  });

  test("a member with no admitting witness is red", () => {
    expect(membered({ witnesses: [] })).toMatch(/has no admitting witness/);
  });

  test("an empty or whitespace-only witness is red — an empty module admits at normalization", () => {
    expect(membered({ witnesses: [""] })).toMatch(/witness 0 is empty/);
    expect(membered({ witnesses: ["  \n\t\n"] })).toMatch(/witness 0 is empty/);
  });

  test("a member with no `exercises` pin is red, including one made of zero-width characters", () => {
    expect(membered({ exercises: "" })).toMatch(/declares no `exercises` pin/);
    expect(membered({ exercises: "​​" })).toMatch(/declares no `exercises` pin/);
  });

  test("a member declared twice is red", () => {
    expect(problems(row({ authoredMembers: [member(), member()] })).join("\n")).toMatch(
      /declared twice/,
    );
  });

  test("a row with no authored members is red", () => {
    expect(problems(row({ authoredMembers: [] })).join("\n")).toMatch(
      /no authored members declared/,
    );
  });

  test("an empty baseline is red — an empty module admits at normalization with no statements", () => {
    expect(problems(row({ baseline: " \n" })).join("\n")).toMatch(/baseline module is empty/);
  });

  test("a blank judgment field is red", () => {
    expect(problems(row({ owner: "   " })).join("\n")).toMatch(/required field "owner" is empty/);
    expect(problems(row({ ejectMapping: "​" })).join("\n")).toMatch(
      /required field "ejectMapping" is empty/,
    );
  });

  test("a classification outside the axis is red", () => {
    expect(problems(row({ classification: "close-enough" as never })).join("\n")).toMatch(
      /classification "close-enough"/,
    );
  });

  test("a normalizationMemberAuthority outside the axis is red", () => {
    expect(problems(row({ normalizationMemberAuthority: "mostly" as never })).join("\n")).toMatch(
      /normalizationMemberAuthority "mostly"/,
    );
  });

  test('claiming "none" while witnessing a refusal contradicts itself', () => {
    expect(problems(row({ refusals: [refusal()] })).join("\n")).toMatch(
      /is "none" but the row carries 1 refusal/,
    );
  });

  test('claiming "full" while witnessing no refusal is an unproven claim', () => {
    expect(problems(row({ normalizationMemberAuthority: "full" })).join("\n")).toMatch(
      /witnesses no refusal/,
    );
    expect(problems(row({ normalizationMemberAuthority: "full", refusals: [refusal()] }))).toEqual(
      [],
    );
  });

  test("a refusal naming an undeclared member, or carrying no reason or source, is red", () => {
    const flawed = problems(
      row({
        normalizationMemberAuthority: "full",
        refusals: [refusal({ member: "ghost" }), refusal({ reason: " " }), refusal({ source: "" })],
      }),
    ).join("\n");
    expect(flawed).toMatch(/names undeclared member "ghost"/);
    expect(flawed).toMatch(/refusal pins no reason/);
    expect(flawed).toMatch(/refusal has no source module/);
  });

  test("an exclusion that is also a row, or states no reason, is red", () => {
    const found = profileRowProblems(
      { invocation: row() },
      { invocation: { construct: "invocation", rosterOrigin: [], reason: "" } },
    ).join("\n");
    expect(found).toMatch(/`invocation` is both a row and an exclusion/);
    expect(found).toMatch(/exclusion `invocation` states no reason/);
  });

  test("a refusal code the diagnostic registry does not hold is red", () => {
    const registered = new Set(["KST_INVALID_JSX_ATTRIBUTE_OR_CHILD"]);
    const refusing = {
      invocation: row({
        normalizationMemberAuthority: "full",
        refusals: [refusal({ code: "KST_TEST_UNKNOWN" })],
      }),
    };
    expect(refusalCodeProblems(refusing, registered).join("\n")).toMatch(
      /refuses with KST_TEST_UNKNOWN/,
    );
    expect(
      refusalCodeProblems(
        { invocation: row({ normalizationMemberAuthority: "full", refusals: [refusal()] }) },
        registered,
      ),
    ).toEqual([]);
  });
});

describe("`exact` is a claim the row must make, not a default it can keep", () => {
  test("`exact` beside a real divergence is red", () => {
    expect(
      problems(
        row({
          classification: "exact",
          documentedDivergence: "`createMemo` takes the previous value",
        }),
      ).join("\n"),
    ).toMatch(/requires documentedDivergence to open by declaring there is none/);
  });

  test("`exact` declaring no divergence is clean", () => {
    expect(
      problems(row({ classification: "exact", documentedDivergence: "None — Solid's exactly." })),
    ).toEqual([]);
  });

  test.each(["adapted", "strengthened", "divergent", "unsupported"] as const)(
    "`%s` is unaffected — only `exact` asserts identity",
    (classification) => {
      expect(problems(row({ classification, documentedDivergence: "a real divergence" }))).toEqual(
        [],
      );
    },
  );

  test("the live registry's `exact` census is the four native primitive rows", () => {
    const exact = Object.values(PROFILE)
      .filter((entry) => entry.classification === "exact")
      .map((entry) => entry.construct)
      .sort();
    expect(exact).toEqual(["createMemo", "effect", "onCleanup", "signal"]);
  });
});

describe("a pin may not be the member's own bare name", () => {
  test.each([
    ["bare", "onTap"],
    ["padded", "  onTap  "],
    ["double-quoted", '"onTap"'],
    ["single-quoted", "'onTap'"],
    ["backticked", "`onTap`"],
  ])("a %s bare-name pin is red", (_label, pin) => {
    expect(membered({ member: "onTap", exercises: pin })).toMatch(/pins its own bare name/);
  });

  test("a pin naming the structure the gate parsed is fine", () => {
    expect(membered({ member: "onTap", exercises: '"event":"onTap"' })).toBe("");
  });

  test("a pin that merely CONTAINS the member name is fine", () => {
    expect(membered({ member: "set(<v>)", exercises: "editing.set(true)" })).toBe("");
  });
});

describe("a member LABEL may only spell names its pin was shown to carry", () => {
  test("a label spelling a name the pin does not carry is red", () => {
    expect(membered({ member: "run(...)", exercises: "editing()" })).toMatch(
      /member "run\(\.\.\.\)" spells `run`, which its executed pin "editing\(\)" does not carry/,
    );
  });

  test.each(["run(...)", "reset()", "state.status", "createAsync", "rսn(...)"])(
    "the forged label %s cannot ride a live pin",
    (forged) => {
      expect(membered({ member: forged, exercises: "editing()" })).toMatch(
        /which its executed pin .* does not carry/,
      );
    },
  );

  test("a declared `<…>` slot claims nothing, so it needs no pin support", () => {
    expect(membered({ member: "(<args>)", exercises: "editing()" })).toBe("");
  });

  test("a placeholder does not launder the literal beside it", () => {
    expect(membered({ member: "run(<args>)", exercises: "editing()" })).toMatch(/spells `run`/);
  });

  test.each([
    "create.<run>(...)",
    "<run>(...)",
    "(() => <queryRef>(<args>))",
    "<<run>>",
    "<run />",
  ])("the undeclared slot in %s refuses", (forged) => {
    expect(membered({ member: forged, exercises: 'create("acme")' })).toMatch(
      /not one of this registry's slots/,
    );
  });

  test("the refusal for a forged name does not prescribe the placeholder bypass", () => {
    const message = membered({ member: "run(...)", exercises: "editing()" });
    expect(message).not.toMatch(/write it `<run>`/);
    expect(message).toMatch(/Wrapping `run` itself in angle brackets is not a repair/);
  });

  test("a token against a placeholder is a PREFIX, so `on<Event>` matches `onTap`", () => {
    expect(membered({ member: "on<Event>={…}", exercises: "onTap={archiveAll}" })).toBe("");
  });

  test("prefix relaxation applies to the placeholder side only", () => {
    expect(membered({ member: "<name>Tap", exercises: "onTap={archiveAll}" })).toBe("");
    expect(membered({ member: "Tap<name>", exercises: "onTap={archiveAll}" })).toMatch(
      /spells `Tap`/,
    );
  });

  test("a whole-word match is required where no placeholder is adjacent", () => {
    expect(membered({ member: "ref()", exercises: "const inputRef = 1" })).toMatch(/spells `ref`/);
    expect(membered({ member: "ref()", exercises: "const inputRef = ref()" })).toBe("");
  });

  // The rule closes "a name the pin never carried"; it does not make the label the proven member
  // form. These labels are accepted and pinned as such.
  test.each([
    ["a label drawn from the pin's own vocabulary", "editing", "editing()"],
    ["a label with no name-tokens at all", "...", "editing()"],
    ["a fragment of the pin against a placeholder", "edi<Event>", "editing()"],
  ])("KNOWN LIMIT — %s is accepted", (_label, label, exercises) => {
    expect(membered({ member: label, exercises })).toBe("");
  });
});

describe("witness execution", () => {
  type Outcome = { admitted: true } | { admitted: false; code: string; message: string };
  const REFUSED = "// file: app/main.tsx\nrefused\n";
  /** Admits every source but `REFUSED`, which refuses KST_INVALID_JSX_ATTRIBUTE_OR_CHILD with a candidate locator. */
  const derive = async (source: string): Promise<Outcome> =>
    source === REFUSED
      ? {
          admitted: false,
          code: "KST_INVALID_JSX_ATTRIBUTE_OR_CHILD",
          message:
            "KST_INVALID_JSX_ATTRIBUTE_OR_CHILD: the value is a reason tail (candidate app/main.tsx:2:1)",
        }
      : { admitted: true };
  const executed = (r: ProfileRow) => witnessProblems({ [r.construct]: r }, derive);

  test("an admitting witness and a refusal with its code and reason tail are clean", async () => {
    expect(await executed(row({ refusals: [refusal({ source: REFUSED })] }))).toEqual([]);
  });

  test("a member witness or baseline that refuses is red", async () => {
    expect(await executed(row({ authoredMembers: [member({ witnesses: [REFUSED] })] }))).toEqual([
      'invocation: member "(<args>)" witness 0 must admit but refuses KST_INVALID_JSX_ATTRIBUTE_OR_CHILD: "the value is a reason tail"',
    ]);
    expect(await executed(row({ baseline: REFUSED }))).toEqual([
      'invocation: baseline must admit but refuses KST_INVALID_JSX_ATTRIBUTE_OR_CHILD: "the value is a reason tail"',
    ]);
  });

  test("a refusal source that admits, or refuses with another code or reason, is red", async () => {
    expect(await executed(row({ refusals: [refusal()] }))).toEqual([
      'invocation: refusal 0 pins KST_INVALID_JSX_ATTRIBUTE_OR_CHILD "a reason tail" but its source admits',
    ]);
    expect(
      await executed(
        row({ refusals: [refusal({ source: REFUSED, code: "KST_UNRESOLVED_IDENTIFIER" })] }),
      ),
    ).toHaveLength(1);
    expect(
      await executed(row({ refusals: [refusal({ source: REFUSED, reason: "the value is" })] })),
    ).toHaveLength(1);
  });
});

describe("the live registry", () => {
  test("passes the whole lint, refusal codes and roster accounting included", async () => {
    const { problems: found } = await profileLintProblems();
    expect(found).toEqual([]);
  });

  test("every refusal names a served registry code", () => {
    for (const entry of Object.values(PROFILE)) {
      for (const r of entry.refusals)
        expect(Object.hasOwn(REGISTRY, r.code), `${entry.construct} ${r.code}`).toBe(true);
    }
    expect(Object.keys(OUT_OF_UNIVERSE).length).toBeGreaterThan(0);
  });

  // The catalog cutover retired Stack/Text/Input; the live registry may not revive them.
  test("every live admit and baseline module uses only Button plus intrinsic hosts", () => {
    const DELETED_HOST = /\b(?:Stack|Text|Input|Card)\b/;
    for (const entry of Object.values(PROFILE)) {
      expect(entry.baseline, `${entry.construct} baseline`).not.toMatch(DELETED_HOST);
      for (const m of entry.authoredMembers) {
        for (const [index, witness] of m.witnesses.entries()) {
          expect(witness, `${entry.construct} ${m.member} witness ${index}`).not.toMatch(
            DELETED_HOST,
          );
        }
      }
    }
  });

  test("the Show KST_INVALID_JSX_ATTRIBUTE_OR_CHILD binder fixture uses local rows", () => {
    const binder = PROFILE.Show?.refusals.find((r) =>
      r.reason.includes("platform read slot when cannot call a template/prop binding"),
    );
    expect(binder, "no Show KST_INVALID_JSX_ATTRIBUTE_OR_CHILD binder refusal").toBeDefined();
    expect(binder!.source).toContain('const rows = createMemo(() => [{ name: "Acme" }])');
    expect(binder!.source).not.toContain('from "karst/db"');
  });

  test("InlineServerCallableDecl judgment fields name the admitted collection boundary", () => {
    const entry = PROFILE.InlineServerCallableDecl;
    expect(entry, "no InlineServerCallableDecl row").toBeDefined();
    for (const field of [
      "observableObligations",
      "documentedDivergence",
      "ejectMapping",
    ] as const) {
      expect(entry![field], `InlineServerCallableDecl.${field}`).toContain("collection");
      expect(entry![field], `InlineServerCallableDecl.${field}`).not.toMatch(/`DB`|imported-DB/);
    }
  });
});
