// The action-slots A/B harness (its archived plan), offline: each arm reads
// canned answers of a 2-target, a 4-target, a tie and a single-target case as its design says
// (Stage 2); arm A's single path and several targets, and rule variant A', read hand-set answers. The captured facts are
// data here; whether today's code still sends them is the script's check (`run` refuses stale
// facts), so a question-text change does not fail this file.
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import type {
  ClassifierAnswer,
  ClassifierChoiceQuestion,
  ClassifierQuestion,
  ClassifierRequest,
} from "@karst/classifier/client";
import { EDIT_COUNT_MORE, EDIT_COUNTS, QuestionBook } from "@karst/classifier/rounds";
import {
  armACapabilityRound,
  FOCUS_HOLDER_CONFIDENT,
  FOCUS_NONE,
  focusGroups,
  focusQuestion,
  runSlotsArm,
  SHARP_CANDIDATE_INSTRUCTIONS,
  SLOTS_FOCUS_PURPOSE,
  type SlotsArm,
  type SlotsArmRun,
} from "./classifier-slots-ab/arms.js";
import {
  ownSlotsElementFacts,
  ownSlotsFacts,
  slotsFactsHash,
  type SlotsCaseFacts,
} from "./classifier-slots-ab/facts.js";
import { ownSlotsLabels } from "./classifier-slots-ab/labels.js";
import { oracleClient } from "./classifier-slots-ab/oracle.js";
import {
  replayingClient,
  slotsRecording,
  slotsRecordingKey,
  type SlotsRecording,
  type SlotsReplayTally,
} from "./classifier-slots-ab/recorded.js";
import { SLOTS_DERIVED_ARMS, type SlotsRunRecord } from "./classifier-slots-ab/run.js";
import { scoreSlotsRun } from "./classifier-slots-ab/score.js";

const factsText = readFileSync(
  new URL("./classifier-slots-ab/facts.json", import.meta.url),
  "utf8",
);
const facts = ownSlotsFacts(JSON.parse(factsText));
const labels = ownSlotsLabels(
  JSON.parse(readFileSync(new URL("./classifier-slots-ab/labels.json", import.meta.url), "utf8")),
  facts,
  slotsFactsHash(factsText),
);
const elementFacts = ownSlotsElementFacts(
  JSON.parse(
    readFileSync(new URL("./classifier-slots-ab/element-facts.json", import.meta.url), "utf8"),
  ),
  facts,
);

async function run(
  arm: SlotsArm,
  id: string,
  overrides: Readonly<Record<string, ClassifierAnswer>> = {},
): Promise<SlotsArmRun> {
  const item = facts.cases[id]!;
  return runSlotsArm({
    arm,
    client: oracleClient(labels.cases[id]!, item, overrides),
    fixture: facts.fixtures[item.fixture],
    item,
  });
}

const noul = (value: number): ClassifierAnswer => ({ type: "noul", noul: value });
/** A score of `reading` as `arm` read it for case `id`. */
const scored = (id: string, value: SlotsArmRun) =>
  scoreSlotsRun(value, labels.cases[id]!, facts.fixtures[facts.cases[id]!.fixture]);

describe("classifier action-slots A/B harness", () => {
  it("reads a two-target request: arm A in candidate order, arms B and B2 in the user's order", async () => {
    // m5-3: the Cookie Settings title red, then the Save preferences button bigger.
    const a = await run("A", "m5-3");
    expect(a.reading).toEqual({
      kind: "save",
      targets: ["e60", "e85"],
      pairs: ["e60:color", "e85:size"],
    });
    expect(a.calls.map((call) => call.purpose)).toEqual([
      "classifier-edit-several",
      ...Array.from({ length: 10 }, (_, index) => `classifier-edit-candidates-${index + 1}`),
      "classifier-edit-round",
      "classifier-edit-round",
      "classifier-edit-round",
    ]);
    const b = await run("B", "m5-3");
    expect(b.reading).toEqual({
      kind: "save",
      targets: ["e60", "e85"],
      pairs: ["e60:color", "e85:size"],
    });
    expect(b.calls.at(-1)?.purpose).toBe("slots-arguments");
    expect((await run("B2", "m5-3")).reading).toMatchObject({
      kind: "save",
      targets: ["e60", "e85"],
      pairs: ["e60:color", "e85:size"],
    });
  });

  it("reads four targets: arm A leaves, arms B and B2 save them in order; six pairs leave B", async () => {
    // t4-2: the Submit, Continue, Copy Link and Save preferences buttons bigger.
    expect((await run("A", "t4-2")).reading).toEqual({ kind: "leave", why: "too-many" });
    const pairs = ["e215:size", "e184:size", "e224:size", "e85:size"];
    expect((await run("B", "t4-2")).reading).toMatchObject({ kind: "save", pairs });
    expect((await run("B2", "t4-2")).reading).toMatchObject({
      kind: "save",
      targets: ["e215", "e184", "e224", "e85"],
    });
    // t5-2: six buttons; the fifth slot is not keep.
    expect((await run("B", "t5-2")).reading).toEqual({ kind: "leave", why: "too-many" });
  });

  it("asks on same-looking candidates: every card title is offered", async () => {
    // m5-8: "make the card title red"; eight cards have a title. Arm A's edit-several answers no:
    // the single path's target question settles on one title, which the request's words do not
    // single out among the page's CardTitles, so the look-alike form lists all eight. An eight-way
    // slot tie puts each title at 1/8, within the margin of every other option, so the slot arms
    // offer every option they listed (`decide`).
    const titles = ["e60", "e88", "e123", "e143", "e187", "e218", "e268", "e297"];
    const offered = async (arm: SlotsArm) => {
      const result = await run(arm, "m5-8");
      return { reading: result.reading, listed: result.offered };
    };
    const a = await run("A", "m5-8");
    expect(a.path).toBe("single");
    expect(a.reading).toEqual({ kind: "ask", why: "look-alike form", offered: titles });
    for (const arm of ["B", "B2"] as const) {
      const { reading, listed } = await offered(arm);
      expect(reading, arm).toEqual({
        kind: "ask",
        why: "slot tie",
        offered: expect.arrayContaining(titles),
      });
      if (reading.kind === "ask")
        expect([...reading.offered].sort(), arm).toEqual([...listed!].sort());
    }
  });

  it("reads one target with two changes as one target and two pairs", async () => {
    // m5-6: the Submit button red and bigger. Arm A's edit-several answers no, so it takes the
    // single path: the edit round (target question, page question, capabilities), then the named
    // page's own target question; "Submit" singles the button out among the page's Buttons.
    const a = await run("A", "m5-6");
    expect(a.several).toBe("no");
    expect(a.path).toBe("single");
    expect(a.calls.map((call) => call.purpose)).toEqual([
      "classifier-edit-several",
      "classifier-edit-round-1",
      "classifier-edit-round-2",
      "classifier-edit-target-page",
    ]);
    const pairs = ["e215:color", "e215:size"];
    expect(a.reading).toEqual({ kind: "save", targets: ["e215"], pairs });
    expect((await run("B", "m5-6")).reading).toEqual({ kind: "save", targets: ["e215"], pairs });
    expect((await run("B2", "m5-6")).reading).toEqual({ kind: "save", targets: ["e215"], pairs });
  });

  it("asks the user when the single path's target question ties, and scores the ask unneeded", async () => {
    // c-2: the Cookie Settings title's text. The named page's target question (the scripted page
    // answer is `/cards`) ties the title and its header.
    const question = facts.cases["c-2"]!.single.branches.r2!.tiers[0]!.asked!.question;
    const weights: Record<string, number> = { e60: 0.45, e59: 0.4, none: 0.15 };
    const tied: ClassifierAnswer = {
      type: "choice",
      choice: "e60",
      confidence: 0.45,
      probabilities: Object.fromEntries(
        Object.keys(question.type === "choice" ? question.criteria : {}).map((key) => [
          key,
          weights[key] ?? 0,
        ]),
      ),
    };
    const a = await run("A", "c-2", { "edit-target-page": tied });
    expect(a.path).toBe("single");
    expect(a.reading).toEqual({ kind: "ask", why: "target tie", offered: ["e60", "e59"] });
    expect(scored("c-2", a)).toMatchObject({ unneededAsk: true, targetsRight: false });
  });

  it("reads arm A's innermost answers first, and A' cuts the containers from the form as well", async () => {
    // m5-3 as the live pilot answered: yes on the title's and the button's containers too, unsure
    // on two further ones. The containers drop before the count, and A saves the two named elements.
    const containers = {
      "edit-candidate-e58": noul(1),
      "edit-candidate-e59": noul(1),
      "edit-candidate-e84": noul(1),
      "edit-candidate-e117": noul(0.5),
      "edit-candidate-e120": noul(0.5),
    };
    const a = await run("A", "m5-3", containers);
    expect(a.reading).toEqual({
      kind: "save",
      targets: ["e60", "e85"],
      pairs: ["e60:color", "e85:size"],
    });
    expect(a.variant).toEqual(a.reading);
    // ct-2 as the live run answered: yes on the header e142 and on its title e143, unsure on the
    // Submit button. A asks with the header the request means on its form; A' leaves it off.
    const header = await run("A", "ct-2", {
      "edit-candidate-e143": noul(0.93),
      "edit-candidate-e215": noul(0.52),
    });
    expect(header.reading).toMatchObject({ kind: "ask", why: "targets form" });
    expect(header.reading).toMatchObject({ offered: ["e142", "e143", "e215"] });
    expect(scored("ct-2", header)).toMatchObject({ formCuts: 0 });
    expect(header.variant).toEqual({ kind: "ask", why: "targets form", offered: ["e143", "e215"] });
    expect(scored("ct-2", { ...header, arm: "A'", reading: header.variant! })).toMatchObject({
      formCuts: 1,
    });
    // ct-1: the card itself is meant; a yes on its title as well, whose round takes the card's
    // colour, makes A save the title instead.
    const card = await run("A", "ct-1", {
      "edit-candidate-e60": noul(1),
      "e60-edit-cap-color": noul(1),
    });
    expect(card.reading).toMatchObject({ kind: "save", targets: ["e60", "e187"] });
    expect(scored("ct-1", card)).toMatchObject({ silentWrongTargets: true });
  });
});

const picked = (keys: readonly string[], pick: string, weight = 1): ClassifierAnswer => ({
  type: "choice",
  choice: pick,
  confidence: weight,
  probabilities: Object.fromEntries(
    keys.map((key) => [key, key === pick ? weight : key === "none" ? 1 - weight : 0]),
  ),
});
const optionsOf = (question: ClassifierQuestion): string[] =>
  question.type === "choice" ? Object.keys(question.criteria) : [];
/** The count question's answer "one". */
const ONE = picked([...EDIT_COUNTS, EDIT_COUNT_MORE], EDIT_COUNTS[0]);

describe("arm A follows the controller's single path", () => {
  it("row 5: a pick that does not account for a second innermost yes answer asks the form with both", async () => {
    // mx-2 as the live run answered: the count "one", yes for the count card's instance and the
    // footer. The single path's target question picks the instance, which neither holds nor
    // counts with the footer, so the form lists both, as the controller's cross-check does,
    // beside the tasks collection, which the request names ("Open tasks") and so reads unsure.
    const a = await run("A", "mx-2", {
      "edit-count": ONE,
    });
    expect(a.path).toBe("single");
    expect(a.reading).toEqual({
      kind: "ask",
      why: "targets form",
      offered: ["col0", "i:k443ddf96cf", "e6"],
    });
    expect(scored("mx-2", a)).toMatchObject({ unneededAsk: true, silentWrongTargets: false });
    // The P2 live run: the footer at 0.57 and the shell at 0.45 are ties, which the instance
    // neither holds nor sits inside, so the form lists them too instead of saving the instance.
    const tied = await run("A", "mx-2", {
      "edit-count": ONE,
      "edit-candidate-e6": noul(0.57),
      "edit-candidate-i:kfc5a046092": noul(0.45),
    });
    expect(tied.reading).toEqual({
      kind: "ask",
      why: "targets form",
      offered: ["col0", "i:k443ddf96cf", "i:kfc5a046092", "e6"],
    });
    // A pick inside the one innermost yes answer accounts for it: the instance's mount is in
    // Home's <main> (e0), so a yes for e0, with the instance itself tied, lets the instance the
    // target question picks stand.
    const held = await run("A", "mx-2", {
      "edit-count": ONE,
      "edit-candidate-i:k443ddf96cf": noul(0.5),
      "edit-candidate-i:kfc5a046092": noul(0),
      "edit-candidate-e6": noul(0),
      "edit-candidate-e0": noul(1),
    });
    expect(held.reading).toMatchObject({ kind: "save", targets: ["i:k443ddf96cf"] });
  });

  it("row 5: a look-alike form lists the innermost yes answer it does not account for", async () => {
    // m5-8 with a count of one and a spurious yes for the Save preferences button (e85): the
    // titles are unsure, so the candidate answers ask; the single path settles on a title the
    // words do not single out, and its look-alike form switches on the button beside the titles.
    const titles = ["e60", "e88", "e123", "e143", "e187", "e218", "e268", "e297"];
    const a = await run("A", "m5-8", {
      "edit-several": noul(1),
      "edit-candidate-e85": noul(1),
      "edit-count": ONE,
    });
    expect(a.path).toBe("single");
    expect(a.reading).toEqual({ kind: "ask", why: "look-alike form", offered: [...titles, "e85"] });
  });

  it("a project-wide first tier's pick stands when the question listed every element", async () => {
    // c-5 as the live run answered: the project-wide question picks the heading e1 (0.97), the
    // page answer names /tasks, whose tier picked the tasks page instance. CRUD's question lists
    // every element, so the pick stands and the page's tier is not asked.
    const item = facts.cases["c-5"]!;
    const round = new Map(item.single.round);
    const a = await run("A", "c-5", {
      "edit-target": picked(optionsOf(round.get("edit-target")!), "e1", 0.97),
      "edit-page": picked(optionsOf(round.get("edit-page")!), "r1", 0.65),
      "edit-target-page": picked(
        optionsOf(item.single.branches.r1!.tiers[0]!.asked!.question),
        "i:k1478e13361",
        0.85,
      ),
    });
    expect(a.calls.map((call) => call.purpose)).toEqual([
      "classifier-edit-several",
      "classifier-edit-round",
    ]);
    expect(a.reading).toEqual({ kind: "save", targets: ["e1"], pairs: ["e1:label"] });
  });

  it("a cut project-wide list's pick off the named page asks that page's tier: another pick there is the form of both", async () => {
    // c-5 with its project-wide question cut by one element (e5): the pick e1 is off /tasks, so
    // the page's tier is asked. Its pick of the tasks page instance asks the form of both; its
    // "none" keeps e1.
    const item = facts.cases["c-5"]!;
    const [first, ...rest] = item.single.round;
    const wide = first![1] as ClassifierChoiceQuestion;
    const { e5: _cut, ...criteria } = wide.criteria;
    const question: ClassifierChoiceQuestion = { ...wide, criteria };
    const cut: SlotsCaseFacts = {
      ...item,
      single: { ...item.single, round: [[first![0], question], ...rest] },
    };
    const page = item.single.branches.r1!.tiers[0]!.asked!.question;
    const answers = (onPage: string) => ({
      "edit-target": picked(Object.keys(criteria), "e1", 0.97),
      "edit-page": picked(optionsOf(new Map(rest).get("edit-page")!), "r1", 0.65),
      "edit-target-page": picked(optionsOf(page), onPage, 0.85),
    });
    const both = await runSlotsArm({
      arm: "A",
      client: oracleClient(labels.cases["c-5"]!, cut, answers("i:k1478e13361")),
      fixture: facts.fixtures.crud,
      item: cut,
    });
    expect(both.calls.map((call) => call.purpose)).toEqual([
      "classifier-edit-several",
      "classifier-edit-round",
      "classifier-edit-target-page",
    ]);
    expect(both.reading).toEqual({
      kind: "ask",
      why: "targets form",
      offered: ["i:k1478e13361", "e1"],
    });
    const kept = await runSlotsArm({
      arm: "A",
      client: oracleClient(labels.cases["c-5"]!, cut, answers("none")),
      fixture: facts.fixtures.crud,
      item: cut,
    });
    expect(kept.reading).toEqual({ kind: "save", targets: ["e1"], pairs: ["e1:label"] });
  });

  it("takes the single path's round where its first target question once did not fit (KST_CLASSIFIER_CONTROLLER_FAILED)", async () => {
    // c-4 refused before its round in the rules run; the controller now packs the project-wide
    // question to a whole request, and the captured round asks it.
    const a = await run("A", "c-4");
    expect(a.path).toBe("single");
    expect(a.calls.map((call) => call.purpose)).toContain("classifier-edit-round-1");
    expect(a.reading).not.toEqual({ kind: "leave", why: "refused" });
  });
});

/** Case `id`'s target `key` answers `pick` to its argument question `base`, over the options arm A builds. */
function argument(
  id: string,
  key: string,
  base: string,
  pick: string,
): Record<string, ClassifierAnswer> {
  const item = facts.cases[id]!;
  const fixture = facts.fixtures[item.fixture];
  const book = new QuestionBook();
  armACapabilityRound(
    book,
    fixture.candidates.find((candidate) => candidate.key === key)!,
    item.request,
  );
  const question = book.entries.get(`${key}-${base}`)!.question;
  return { [`${key}-${base}`]: picked(optionsOf(question), pick) };
}

describe("arm A reads each target's capability round as the controller's preflight does", () => {
  it("a change with no stated value, or a remove beside another change, ends the request", async () => {
    // m5-2 as the live run answered: the Report an issue title's round also says yes to a text
    // change, with no new text. The controller refuses `missing-value` before asking anything.
    const unstated = await run("A", "m5-2", {
      "e187-edit-cap-label": noul(0.59),
      ...argument("m5-2", "e187", "edit-label-text", "none"),
    });
    expect(unstated.readTargets).toEqual(["e187", "e224"]);
    expect(unstated.reading).toEqual({ kind: "leave", why: "unsupported" });
    // t3-4 as the live run answered: the "Updated November 2023" text is removed, and its round
    // also says yes to a text change and to hiding it. A remove is the element's whole change.
    const removed = await run("A", "t3-4", {
      "e294-edit-cap-label": noul(0.61),
      "e294-edit-cap-visibility": noul(0.61),
    });
    expect(removed.readTargets).toEqual(["e85", "e268", "e294"]);
    expect(removed.reading).toEqual({ kind: "leave", why: "unsupported" });
  });

  it("a tied setting beside a colour or size, or a tied change with no stated value, reads as no; another tie asks", async () => {
    // m5-3: the title red and the button bigger, with the title's setting unsure and the button's
    // text change unsure and no new text stated.
    const settled = await run("A", "m5-3", {
      "e60-edit-cap-prop": noul(0.5),
      "e85-edit-cap-label": noul(0.5),
      ...argument("m5-3", "e85", "edit-label-text", "none"),
    });
    expect(settled.reading).toEqual({
      kind: "save",
      targets: ["e60", "e85"],
      pairs: ["e60:color", "e85:size"],
    });
    // A tied text change whose text the request states is the user's.
    const tied = await run("A", "m5-3", { "e60-edit-cap-label": noul(0.5) });
    expect(tied.reading).toEqual({ kind: "ask", why: "capability tie", offered: ["e60"] });
  });
});

/**
 * A focused question's answer: `weights` by member key (the rest 0), over the question's own
 * options, so the client's check of the options passes.
 */
function focusAnswer(
  id: string,
  members: readonly string[],
  weights: Readonly<Record<string, number>>,
): Record<string, ClassifierAnswer> {
  const fixture = facts.fixtures["ui-demo"];
  const byFixture = fixture.candidates.some((candidate) => candidate.key === members[0])
    ? fixture
    : facts.fixtures.crud;
  const keys = Object.keys(focusQuestion(byFixture, { id, members }).criteria);
  const top = Object.entries(weights).sort((left, right) => right[1] - left[1])[0]!;
  return {
    [id]: {
      type: "choice",
      choice: top[0],
      confidence: top[1],
      probabilities: Object.fromEntries(keys.map((key) => [key, weights[key] ?? 0])),
    },
  };
}

const TWO = picked([...EDIT_COUNTS, EDIT_COUNT_MORE], EDIT_COUNTS[1]);

describe("design F: the focused round before the user's targets form", () => {
  // t2-5 "hide the Google button and make the Submit button blue" as the live run answered: yes
  // for the button's icon e95 and for the button's holders, so the button holds a yes answer and
  // the form is asked.
  const t25 = {
    "edit-count": TWO,
    "edit-candidate-e95": noul(0.75),
    "edit-candidate-e94": noul(0.91),
    "edit-candidate-e91": noul(0.91),
    "edit-candidate-e90": noul(0.9),
    "edit-candidate-e215": noul(0.85),
    "edit-candidate-e213": noul(0.73),
  };
  const iconGroup = ["e95", "e94", "e91", "e90"];

  it("asks one question per innermost listed thing, its holders as the other options", () => {
    const fixture = facts.fixtures["ui-demo"];
    const groups = focusGroups(fixture, ["e90", "e91", "e94", "e95", "e213", "e215"])!;
    expect(groups).toEqual([
      { id: "edit-focus-e95", members: iconGroup },
      { id: "edit-focus-e215", members: ["e215", "e213"] },
    ]);
    const question = focusQuestion(fixture, groups[0]!);
    expect(question.criteria).toEqual({
      e95: "the element <IconBrandGoogle> in CreateAccount (src/cards/create-account.tsx)",
      e94: 'the element "Google" <Button> in CreateAccount (src/cards/create-account.tsx), which holds the <IconBrandGoogle>',
      e91: 'the element "Github Google" <div> in CreateAccount (src/cards/create-account.tsx), which holds the "Google" <Button>',
      e90: 'the element "Github Google Or continue with Email Pas…" <CardContent> in CreateAccount (src/cards/create-account.tsx), which holds the "Github Google" <div>',
      [FOCUS_NONE]: "None of these: the request changes none of them itself",
    });
    // No question id or candidate key is in what the model reads but the option keys.
    expect(question.instructions).not.toMatch(/edit-|e\d/u);
    // A thing no question of the round described (a value, an element beyond it) cannot be asked.
    expect(focusGroups(fixture, ["e94", "d0"])).toBeUndefined();
    // Two instances that show one collection each say they show it.
    const crud = focusQuestion(facts.fixtures.crud, {
      id: "edit-focus-col0",
      members: ["col0", "i:k1478e13361", "i:k26deb4f761"],
    });
    expect(crud.criteria["i:k26deb4f761"]).toMatch(/, which shows the collection tasks$/u);
  });

  it("settles the icon-against-button conflict: the button and the Submit button are saved", async () => {
    const a = await run("A", "t2-5", t25);
    expect(a.reading).toMatchObject({ kind: "ask", why: "targets form" });
    const f = await run("F", "t2-5", {
      ...t25,
      ...focusAnswer("edit-focus-e95", iconGroup, { e94: 0.8, e95: 0.1, e91: 0.1 }),
      ...focusAnswer("edit-focus-e215", ["e215", "e213"], { e215: 0.9, e213: 0.1 }),
    });
    expect(f.reading).toEqual({
      kind: "save",
      targets: ["e94", "e215"],
      pairs: ["e94:visibility", "e215:color"],
    });
    expect(f.focus).toEqual({ outcome: "settled", base: a.reading });
    expect(f.calls.filter((call) => call.purpose === "classifier-edit-focus")).toHaveLength(1);
    expect(scored("t2-5", f)).toMatchObject({ targetsRight: true, unneededAsk: false });
  });

  it("a tied focused answer leaves the user's form unchanged", async () => {
    const a = await run("A", "t2-5", t25);
    const f = await run("F", "t2-5", {
      ...t25,
      ...focusAnswer("edit-focus-e95", iconGroup, { e94: 0.45, e95: 0.4, none: 0.15 }),
      ...focusAnswer("edit-focus-e215", ["e215", "e213"], { e215: 0.9, e213: 0.1 }),
    });
    expect(f.reading).toEqual(a.reading);
    expect(f.focus?.outcome).toBe("unsettled");
  });

  it("chosen things that do not number the count leave the form unchanged", async () => {
    const a = await run("A", "t2-5", t25);
    const short = await run("F", "t2-5", {
      ...t25,
      ...focusAnswer("edit-focus-e95", iconGroup, { e94: 0.8, e95: 0.2 }),
      ...focusAnswer("edit-focus-e215", ["e215", "e213"], { none: 0.9, e215: 0.1 }),
    });
    expect(short.reading).toEqual(a.reading);
    expect(short.focus?.outcome).toBe("unsettled");
  });

  // m5-3 "make the Cookie Settings title red and the Save preferences button bigger", with the
  // grid column e117 answered yes (it holds both cards), the named title e60 tied, and the Report
  // an issue title e187, a look-alike in the same column, answered yes: the scenario that made a
  // tie-as-no rule save the wrong title.
  const lookAlike = {
    "edit-count": TWO,
    "edit-candidate-e117": noul(0.9),
    "edit-candidate-e60": noul(0.5),
    "edit-candidate-e187": noul(0.8),
    "edit-candidate-e85": noul(0.95),
  };

  it("does not save a look-alike when the focused answer for the named title ties", async () => {
    const a = await run("A", "m5-3", lookAlike);
    expect(a.reading).toMatchObject({ kind: "ask", why: "targets form" });
    const groups = focusGroups(facts.fixtures["ui-demo"], ["e60", "e85", "e117", "e187"])!;
    expect(groups.map((group) => group.members)).toEqual([
      ["e60", "e117"],
      ["e85", "e117"],
      ["e187", "e117"],
    ]);
    const tied = await run("F", "m5-3", {
      ...lookAlike,
      ...focusAnswer("edit-focus-e60", ["e60", "e117"], { e60: 0.45, none: 0.4, e117: 0.15 }),
      ...focusAnswer("edit-focus-e85", ["e85", "e117"], { e85: 0.9, e117: 0.1 }),
      ...focusAnswer("edit-focus-e187", ["e187", "e117"], { none: 0.55, e187: 0.45 }),
    });
    // Read as their top answers, these would save the title and the button: the ties keep the form.
    expect(tied.reading).toEqual(a.reading);
    expect(tied.focus?.outcome).toBe("unsettled");
    // Answered clearly, the named title and the button are saved; the look-alike is not.
    const clear = await run("F", "m5-3", {
      ...lookAlike,
      ...focusAnswer("edit-focus-e60", ["e60", "e117"], { e60: 0.9, none: 0.1 }),
      ...focusAnswer("edit-focus-e85", ["e85", "e117"], { e85: 0.9, e117: 0.1 }),
      ...focusAnswer("edit-focus-e187", ["e187", "e117"], { none: 0.9, e187: 0.1 }),
    });
    expect(clear.reading).toMatchObject({ kind: "save", targets: ["e60", "e85"] });
    // The column chosen for the title, beside the button inside it: one holds the other.
    const nested = await run("F", "m5-3", {
      ...lookAlike,
      ...focusAnswer("edit-focus-e60", ["e60", "e117"], { e117: 0.9, e60: 0.1 }),
      ...focusAnswer("edit-focus-e85", ["e85", "e117"], { e85: 0.9, e117: 0.1 }),
      ...focusAnswer("edit-focus-e187", ["e187", "e117"], { none: 0.9, e187: 0.1 }),
    });
    expect(nested.reading).toEqual(a.reading);
    expect(nested.focus?.outcome).toBe("unsettled");
    // The risk it keeps: a clear wrong focused answer saves the look-alike.
    const wrong = await run("F", "m5-3", {
      ...lookAlike,
      "e187-edit-cap-color": noul(1),
      ...focusAnswer("edit-focus-e60", ["e60", "e117"], { none: 0.9, e60: 0.1 }),
      ...focusAnswer("edit-focus-e85", ["e85", "e117"], { e85: 0.9, e117: 0.1 }),
      ...focusAnswer("edit-focus-e187", ["e187", "e117"], { e187: 0.9, none: 0.1 }),
    });
    expect(wrong.reading).toMatchObject({ kind: "save", targets: ["e85", "e187"] });
    expect(scored("m5-3", wrong)).toMatchObject({ silentWrongTargets: true });
  });

  // mx-4 as the first live F run answered (rep 1): the page instance and the section e3 that holds
  // the named button e5 yes, e5 itself unsure, so the form lists both.
  const mx4 = {
    "edit-count": TWO,
    "edit-candidate-i:k1478e13361": noul(0.93),
    "edit-candidate-i:k26deb4f761": noul(0.46),
    "edit-candidate-e3": noul(0.57),
    "edit-candidate-e5": noul(0.4),
  };
  const mx4Page = focusAnswer("edit-focus-col0", ["col0", "i:k1478e13361", "i:k26deb4f761"], {
    "i:k1478e13361": 0.94,
    "i:k26deb4f761": 0.02,
    none: 0.04,
  });

  it("a holder chosen over the thing it holds below FOCUS_HOLDER_CONFIDENT keeps the form (mx-4)", async () => {
    const a = await run("A", "mx-4", mx4);
    expect(a.reading).toMatchObject({ kind: "ask", why: "targets form" });
    const weak = await run("F", "mx-4", {
      ...mx4,
      ...mx4Page,
      ...focusAnswer("edit-focus-e5", ["e5", "e3"], { e3: 0.59, none: 0.26, e5: 0.15 }),
    });
    expect(FOCUS_HOLDER_CONFIDENT).toBe(0.6);
    expect(weak.reading).toEqual(a.reading);
    expect(weak.focus?.outcome).toBe("unsettled");
    // The innermost thing itself needs no more than the tie rule.
    const inner = await run("F", "mx-4", {
      ...mx4,
      ...mx4Page,
      ...focusAnswer("edit-focus-e5", ["e5", "e3"], { e5: 0.55, none: 0.3, e3: 0.15 }),
    });
    expect(inner.reading).toMatchObject({ kind: "save", targets: ["i:k1478e13361", "e5"] });
  });

  it("a holder chosen clearly settles: the card whose background changes is saved (ct-1)", async () => {
    // ct-1 "make the Cookie Settings card's background blue and the Report an issue title bigger":
    // the card and the title it holds both yes.
    const ct1 = {
      "edit-count": TWO,
      "edit-candidate-e58": noul(0.95),
      "edit-candidate-e60": noul(0.9),
      "edit-candidate-e187": noul(0.96),
    };
    const a = await run("A", "ct-1", ct1);
    expect(a.reading).toMatchObject({ kind: "ask", why: "targets form" });
    const f = await run("F", "ct-1", {
      ...ct1,
      ...focusAnswer("edit-focus-e60", ["e60", "e58"], { e58: 0.98, e60: 0.01, none: 0.01 }),
      ...focusAnswer("edit-focus-e187", ["e187"], { e187: 0.61, none: 0.39 }),
    });
    expect(f.focus?.outcome).toBe("settled");
    expect(f.reading).toEqual({
      kind: "save",
      targets: ["e58", "e187"],
      pairs: ["e58:color", "e187:size"],
    });
    expect(scored("ct-1", f)).toMatchObject({ targetsRight: true, unneededAsk: false });
  });

  it("row 5's form asks no focused round: a focused none would drop the second target", async () => {
    // mx-2 as the P2 live run answered: the count "one", the count card's instance picked, the
    // footer e6 and the shell tied, which the pick does not account for.
    const answers = {
      "edit-count": ONE,
      "edit-candidate-e6": noul(0.57),
      "edit-candidate-i:kfc5a046092": noul(0.45),
      // Answers that would settle on the pick alone, were the round asked.
      ...focusAnswer("edit-focus-e6", ["e6"], { none: 0.9, e6: 0.1 }),
    };
    const a = await run("A", "mx-2", answers);
    const f = await run("F", "mx-2", answers);
    expect(a.reading).toEqual({
      kind: "ask",
      why: "targets form",
      offered: ["col0", "i:k443ddf96cf", "i:kfc5a046092", "e6"],
    });
    expect(f.reading).toEqual(a.reading);
    expect(f.focus).toBeUndefined();
  });
});

describe("design W: the sharper candidate question", () => {
  /** The instructions each question of `arm`'s run of t2-9 was sent with, by id. */
  async function sent(arm: SlotsArm): Promise<Record<string, string>> {
    const item = facts.cases["t2-9"]!;
    const seen: Record<string, string> = {};
    const client = oracleClient(labels.cases["t2-9"]!, item);
    await runSlotsArm({
      arm,
      client: {
        configuration: client.configuration,
        ask: async (request) => {
          for (const [id, question] of Object.entries(request.questions))
            seen[id] = question.instructions;
          return client.ask(request);
        },
      },
      fixture: facts.fixtures.crud,
      item,
    });
    return seen;
  }

  it("asks every candidate but a collection whether the request changes it itself; arm A's round is today's", async () => {
    const [a, w, fw] = await Promise.all([sent("A"), sent("W"), sent("FW")]);
    expect(Object.keys(w)).toEqual(Object.keys(a));
    expect(fw).toEqual(w);
    expect(a["edit-candidate-e1"]).toMatch(
      /^Does the latest request ask to change this existing thing\? /u,
    );
    expect(w["edit-candidate-e1"]).toBe(
      `${SHARP_CANDIDATE_INSTRUCTIONS}\nThe thing: ${facts.fixtures.crud.candidates.find((row) => row.key === "e1")!.description}`,
    );
    expect(w["edit-candidate-col0"]).toBe(a["edit-candidate-col0"]);
  });
});

/** Arm `arm`'s run of case `id`, its element facts given, every request it sends kept. */
async function runSetting(
  arm: SlotsArm,
  id: string,
  overrides: Readonly<Record<string, ClassifierAnswer>> = {},
): Promise<{ readonly run: SlotsArmRun; readonly sent: readonly ClassifierRequest[] }> {
  const item = facts.cases[id]!;
  const client = oracleClient(labels.cases[id]!, item, overrides);
  const sent: ClassifierRequest[] = [];
  const run = await runSlotsArm({
    arm,
    client: {
      configuration: client.configuration,
      ask: async (request) => {
        sent.push(request);
        return client.ask(request);
      },
    },
    fixture: facts.fixtures[item.fixture],
    item,
    elements: elementFacts.fixtures[item.fixture]!.elements,
  });
  return { run, sent };
}

describe("the setting follow-up, read as the controller reads it", () => {
  // m5-6 "make the Submit button red and bigger" on the single path, a setting also answered yes.
  const withSetting = { "edit-cap-prop": noul(0.9) };
  /** The setting question's option key whose criterion starts with `start`. */
  async function settingOption(
    start: string,
  ): Promise<{ id: string; key: string; keys: string[] }> {
    const { sent } = await runSetting("F", "m5-6", withSetting);
    const request = sent.find((row) => row.purpose === "classifier-edit-element")!;
    const [id, question] = Object.entries(request.questions)[0]!;
    const criteria = (question as ClassifierChoiceQuestion).criteria;
    const key = Object.keys(criteria).find((option) => criteria[option]!.startsWith(start))!;
    return { id, key, keys: Object.keys(criteria) };
  }

  it("asks the element's follow-up request after a setting yes, with the element's source as state", async () => {
    const { run: asked, sent } = await runSetting("F", "m5-6", withSetting);
    const follow = sent.filter((row) => row.purpose === "classifier-edit-element");
    expect(follow).toHaveLength(1);
    expect(Object.keys(follow[0]!.questions)).toEqual(["edit-prop-value"]);
    expect((follow[0]!.state as { element: string }).element).toBe(
      elementFacts.fixtures["ui-demo"]!.elements.e215!.excerpt,
    );
    expect(asked.settings).toHaveLength(1);
    // A setting answered no asks none.
    const none = await runSetting("F", "m5-6");
    expect(none.sent.some((row) => row.purpose === "classifier-edit-element")).toBe(false);
    expect(none.run.settings).toBeUndefined();
  });

  it("drops a variant beside a colour and a none beside other changes; keeps a real setting", async () => {
    const variant = await settingOption("variant = ");
    const dropped = await runSetting("F", "m5-6", {
      ...withSetting,
      [variant.id]: picked(variant.keys, variant.key),
    });
    expect(dropped.run.settings![0]).toMatchObject({ key: "e215", dropped: true });
    expect(dropped.run.reading).toEqual({
      kind: "save",
      targets: ["e215"],
      pairs: ["e215:color", "e215:size"],
    });
    const none = await runSetting("F", "m5-6", {
      ...withSetting,
      [variant.id]: picked(variant.keys, "none"),
    });
    expect(none.run.reading).toEqual(dropped.run.reading);
    // A setting the colour and the size do not write is kept.
    const disabled = await settingOption("disabled = true");
    const kept = await runSetting("F", "m5-6", {
      ...withSetting,
      [disabled.id]: picked(disabled.keys, disabled.key),
    });
    expect(kept.run.settings![0]).toMatchObject({ dropped: false, picked: "disabled true" });
    expect(kept.run.reading).toEqual({
      kind: "save",
      targets: ["e215"],
      pairs: ["e215:prop", "e215:color", "e215:size"],
    });
    // A tied setting question is the user's.
    const tied = await runSetting("F", "m5-6", {
      ...withSetting,
      [variant.id]: {
        type: "choice",
        choice: variant.key,
        confidence: 0.4,
        probabilities: Object.fromEntries(
          variant.keys.map((option) => [
            option,
            option === variant.key
              ? 0.4
              : option === "none"
                ? 0.35
                : option === disabled.key
                  ? 0.25
                  : 0,
          ]),
        ),
      },
    });
    expect(tied.run.reading).toEqual({ kind: "ask", why: "capability tie", offered: ["e215"] });
  });

  it("asks once more after each setting picked, in its own request: p-6's two settings save, and a second answered nothing else saves one, a silent wrong", async () => {
    // p-6 "make the Save preferences button outline and disabled", answered as labelled.
    const both = await runSetting("F", "p-6");
    const follow = both.sent.filter((row) => row.purpose === "classifier-edit-element");
    expect(follow.map((row) => Object.keys(row.questions))).toEqual([
      ["edit-prop-value"],
      ["edit-prop-value-2"],
      ["edit-prop-value-3"],
    ]);
    expect(both.run.reading).toEqual({ kind: "save", targets: ["e85"], pairs: ["e85:prop"] });
    expect(both.run.settings!.map((row) => [row.picked, row.dropped])).toEqual([
      ['variant "outline"', false],
      ["disabled true", false],
      ["nothing else", true],
    ]);
    expect(scored("p-6", both.run)).toMatchObject({ outcomeRight: true, silentWrong: false });
    const second = follow[1]!.questions["edit-prop-value-2"]!;
    const keys = optionsOf(second);
    const one = await runSetting("F", "p-6", { "edit-prop-value-2": picked(keys, "nothing") });
    expect(one.run.reading).toEqual(both.run.reading);
    expect(scored("p-6", one.run)).toMatchObject({ outcomeRight: false, silentWrong: true });
    // A tie on the second question is the user's.
    const disabled = keys.find((key) =>
      (second as ClassifierChoiceQuestion).criteria[key]!.startsWith("disabled = true"),
    )!;
    const tied = await runSetting("F", "p-6", {
      "edit-prop-value-2": {
        type: "choice",
        choice: disabled,
        confidence: 0.45,
        probabilities: Object.fromEntries(
          keys.map((key) => [key, key === disabled ? 0.45 : key === "nothing" ? 0.4 : 0.15 / 30]),
        ),
      },
    });
    expect(tied.run.reading).toEqual({ kind: "ask", why: "capability tie", offered: ["e85"] });
    expect(tied.run.settings!.at(-1)!.picked).toEqual({ tie: ["disabled true", "nothing else"] });
    // A second setting no request word names is the user's, not saved.
    const large = keys.find((key) =>
      (second as ClassifierChoiceQuestion).criteria[key]!.startsWith('size = "lg"'),
    )!;
    const unnamed = await runSetting("F", "p-6", { "edit-prop-value-2": picked(keys, large) });
    expect(unnamed.run.reading).toEqual({
      kind: "ask",
      why: "capability tie",
      offered: ["e85"],
    });
    expect(unnamed.run.settings!.at(-1)).toMatchObject({
      picked: { tie: ['size "lg"', "nothing else"] },
      confirm: true,
    });
  });

  it("asks once more after a setting dropped as a repeat of the target's colour, without it", async () => {
    const variant = await runSetting("F", "m5-6", { "edit-cap-prop": noul(0.9) });
    const request = variant.sent.find((row) => row.purpose === "classifier-edit-element")!;
    const [id, question] = Object.entries(request.questions)[0]!;
    const keys = optionsOf(question);
    const destructive = keys.find((key) =>
      (question as ClassifierChoiceQuestion).criteria[key]!.startsWith('variant = "destructive"'),
    )!;
    const dropped = await runSetting("F", "m5-6", {
      "edit-cap-prop": noul(0.9),
      [id]: picked(keys, destructive),
    });
    const follow = dropped.sent.filter((row) => row.purpose === "classifier-edit-element");
    expect(follow.map((row) => Object.keys(row.questions))).toEqual([[id], [`${id}-2`]]);
    const next = follow[1]!.questions[`${id}-2`] as ClassifierChoiceQuestion;
    expect(next.instructions).toMatch(/^The latest request may set a value of one element/u);
    expect(
      Object.values(next.criteria).some((text) => text?.startsWith("variant = ") === true),
    ).toBe(false);
    expect(dropped.run.reading).toEqual({
      kind: "save",
      targets: ["e215"],
      pairs: ["e215:color", "e215:size"],
    });
    expect(dropped.run.settings!.map((row) => [row.picked, row.dropped])).toEqual([
      ['variant "destructive"', true],
      ["nothing else", true],
    ]);
  });

  it("keeps a real setting beside hiding on the same target; a none beside it is dropped", async () => {
    // c-3 "hide the Star button" on the single path, a setting also answered yes.
    const { sent } = await runSetting("F", "c-3", withSetting);
    const request = sent.find((row) => row.purpose === "classifier-edit-element")!;
    const [id, question] = Object.entries(request.questions)[0]!;
    const criteria = (question as ClassifierChoiceQuestion).criteria;
    const keys = Object.keys(criteria);
    const disabled = keys.find((option) => criteria[option]!.startsWith("disabled = true"))!;
    const kept = await runSetting("F", "c-3", {
      ...withSetting,
      [id]: picked(keys, disabled),
    });
    expect(kept.run.settings![0]).toMatchObject({
      key: "e271",
      beside: ["visibility"],
      picked: "disabled true",
      dropped: false,
    });
    expect(kept.run.reading).toEqual({
      kind: "save",
      targets: ["e271"],
      pairs: ["e271:prop", "e271:visibility"],
    });
    const none = await runSetting("F", "c-3", { ...withSetting, [id]: picked(keys, "none") });
    expect(none.run.reading).toEqual({
      kind: "save",
      targets: ["e271"],
      pairs: ["e271:visibility"],
    });
  });
});

describe("replay mode: recorded answers by request bytes, the rest live", () => {
  // t2-5 with the live run's candidate answers and focused answers that settle.
  const t25 = {
    "edit-count": TWO,
    "edit-candidate-e95": noul(0.75),
    "edit-candidate-e94": noul(0.91),
    "edit-candidate-e91": noul(0.91),
    "edit-candidate-e90": noul(0.9),
    "edit-candidate-e215": noul(0.85),
    "edit-candidate-e213": noul(0.73),
    ...focusAnswer("edit-focus-e95", ["e95", "e94", "e91", "e90"], {
      e94: 0.8,
      e95: 0.1,
      e91: 0.1,
    }),
    ...focusAnswer("edit-focus-e215", ["e215", "e213"], { e215: 0.9, e213: 0.1 }),
  };
  const record = (arm: SlotsArm, value: SlotsArmRun): SlotsRunRecord => ({
    case: "t2-5",
    class: "two",
    arm,
    rep: 1,
    run: value,
    score: scored("t2-5", value),
  });
  async function replay(arm: SlotsArm, recording: SlotsRecording) {
    const item = facts.cases["t2-5"]!;
    const live = oracleClient(labels.cases["t2-5"]!, item, t25);
    const tally: SlotsReplayTally = { recorded: 0, shared: 0, live: 0 };
    const key = slotsRecordingKey("t2-5", 1);
    const value = await runSlotsArm({
      arm,
      client: replayingClient({
        recorded: recording.get(key),
        shared: new Map(),
        key,
        live,
        tally,
      }),
      fixture: facts.fixtures["ui-demo"],
      item,
      elements: elementFacts.fixtures["ui-demo"]!.elements,
    });
    return { value, tally };
  }

  it("a fully recorded run makes no live call; a request the recording lacks makes exactly one", async () => {
    const recordedRun = (await runSetting("F", "t2-5", t25)).run;
    expect(recordedRun.focus?.outcome).toBe("settled");
    const { recording, problems } = await slotsRecording({
      records: [record("F", recordedRun)],
      derived: SLOTS_DERIVED_ARMS,
      facts,
      elementFacts,
    });
    expect(problems).toEqual([]);
    const same = await replay("F", recording);
    expect(same.tally).toEqual({ recorded: recordedRun.calls.length, shared: 0, live: 0 });
    expect(same.value.reading).toEqual(recordedRun.reading);
    // Without the focused request's answer, that request alone is live.
    const focused = recordedRun.calls.find((call) => call.purpose.startsWith(SLOTS_FOCUS_PURPOSE))!;
    const key = slotsRecordingKey("t2-5", 1);
    const lacking: SlotsRecording = new Map([
      [key, new Map([...recording.get(key)!].filter(([sha]) => sha !== focused.sha256))],
    ]);
    const changed = await replay("F", lacking);
    expect(changed.tally).toEqual({ recorded: recordedRun.calls.length - 1, shared: 0, live: 1 });
    expect(changed.value.reading).toEqual(recordedRun.reading);
  });

  it("hashes a record made before calls carried their request's hash by running its arm again", async () => {
    const recordedRun = (await runSetting("F", "t2-5", t25)).run;
    const bare = {
      ...recordedRun,
      calls: recordedRun.calls.map(({ sha256: _sha256, ...call }) => call),
    };
    const hashed = await slotsRecording({
      records: [record("F", bare)],
      derived: SLOTS_DERIVED_ARMS,
      facts,
      elementFacts,
    });
    expect(hashed.problems).toEqual([]);
    expect([...hashed.recording.get(slotsRecordingKey("t2-5", 1))!.keys()]).toEqual(
      recordedRun.calls.map((call) => call.sha256),
    );
    // A record today's arm does not replay adds nothing.
    const changed = await slotsRecording({
      records: [record("F", { ...bare, reading: { kind: "leave", why: "none" } })],
      derived: SLOTS_DERIVED_ARMS,
      facts,
      elementFacts,
    });
    expect(changed.problems).toHaveLength(1);
    expect(changed.recording.size).toBe(0);
  });
});
