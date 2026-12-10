// Stage 1's done check: arm A's candidate questions, and the probe's capability round, built from
// the facts alone reproduce the requests the controller sent, byte for byte (by their hashes). The
// single path's requests are rebuilt from their captured questions (its target questions are the
// controller's own closures), and its capability questions must be what today's builders make.
import { CLASSIFIER_CONFIGURATION, type ClassifierQuestion } from "@karst/classifier/client";
import { ELEMENT_EDIT_CAPABILITIES } from "@karst/classifier/element-edits";
import { EDIT_ONE_TARGET, editCapabilityQuestion, QuestionBook } from "@karst/classifier/rounds";
import { buildClassifierSpanPool } from "@karst/classifier/spans";
import {
  armACandidateRequests,
  armACapabilityRound,
  editStateOf,
  packWith,
  runSlotsArm,
} from "./arms.js";
import { captureClient, ELEMENT_PURPOSE, settingProbeYes, VALUE_MEMBER } from "./capture.js";
import { SLOTS_SCOPE } from "./corpus.js";
import {
  slotsRequestHash,
  type SlotsCaseFacts,
  type SlotsElementFactsFile,
  type SlotsFacts,
  type SlotsFixtureFacts,
  type SlotsRecordedRequest,
} from "./facts.js";
import type { SlotsFixtureId } from "./project.js";

type Built = { purpose: string; state: unknown; questions: Record<string, unknown> };

/** Requests of `questions` packed as the controller packs them, under `purpose`. */
function packed(
  purpose: string,
  state: unknown,
  questions: readonly (readonly [string, ClassifierQuestion])[],
): Built[] | string {
  const result = packWith(CLASSIFIER_CONFIGURATION, state, questions);
  if ("unfit" in result) return `${purpose} does not fit`;
  const byId = new Map(questions);
  return result.chunks.map((chunk, index) => ({
    purpose: result.chunks.length === 1 ? purpose : `${purpose}-${index + 1}`,
    state: result.state,
    questions: Object.fromEntries(chunk.map((id) => [id, byId.get(id)!])),
  }));
}

/** The single path's requests rebuilt from the facts, and today's capability questions checked against the captured round. */
function replaySingle(id: string, fixture: SlotsFixtureFacts, item: SlotsCaseFacts): string[] {
  // A turn that refuses before its edit round sent nothing to rebuild.
  if (item.single.round.length === 0) return [];
  const editState = editStateOf(fixture, item);
  const problems: string[] = [];
  const round = packed("classifier-edit-round", editState, item.single.round);
  if (typeof round === "string") problems.push(`${id} single: ${round}`);
  else problems.push(...compare(`${id} single`, round, item.single.requests));
  for (const [page, branch] of Object.entries(item.single.branches))
    for (const tier of branch.tiers) {
      if (tier.asked === undefined) continue;
      const built = packed(`classifier-${tier.id}`, editState, [[tier.id, tier.asked.question]]);
      if (typeof built === "string") problems.push(`${id} single ${page}: ${built}`);
      else
        problems.push(...compare(`${id} single ${page} ${tier.id}`, built, [tier.asked.request]));
    }
  const book = new QuestionBook();
  const spans = buildClassifierSpanPool(item.request);
  const captured = new Map(item.single.round);
  for (const capability of ELEMENT_EDIT_CAPABILITIES)
    for (const question of [
      editCapabilityQuestion(book, capability, EDIT_ONE_TARGET),
      ...capability.ask(book, spans, EDIT_ONE_TARGET).ids,
    ])
      if (
        JSON.stringify(book.entries.get(question)!.question) !==
        JSON.stringify(captured.get(question))
      )
        problems.push(`${id} single: today's ${question} differs from the captured one`);
  return problems;
}

function compare(
  where: string,
  built: readonly Built[],
  recorded: readonly SlotsRecordedRequest[],
): string[] {
  if (built.length !== recorded.length)
    return [`${where}: ${built.length} requests built, ${recorded.length} recorded`];
  return built.flatMap((request, index) =>
    slotsRequestHash(request as never) === recorded[index]!.sha256
      ? []
      : [`${where}: request ${index + 1} (${request.purpose}) differs from the recorded one`],
  );
}

/**
 * The setting probe replayed: arm F over the probe case, answered as the capture answered the
 * controller (`captureClient` with `settingProbeYes`: the two targets yes, a count of two, hiding
 * yes for the other and a setting yes for the probe's target), must send the controller's
 * follow-up requests byte for byte. Empty when it does.
 */
export async function replaySlotsSetting(
  facts: SlotsFacts,
  elementFacts: SlotsElementFactsFile,
): Promise<string[]> {
  const problems: string[] = [];
  for (const [name, fixture] of Object.entries(elementFacts.fixtures)) {
    const probe = fixture?.probe;
    if (probe === undefined) continue;
    const probed = facts.fixtures[name as SlotsFixtureId];
    const item = facts.cases[probe.case];
    if (item === undefined || probed === undefined) {
      problems.push(`${name}: the setting probe's case ${probe.case} is not in the facts`);
      continue;
    }
    const { client, requests } = captureClient(
      SLOTS_SCOPE[name as SlotsFixtureId],
      settingProbeYes(probed.probe.targets, probe.target),
      "two",
    );
    const run = await runSlotsArm({
      arm: "F",
      client,
      fixture: probed,
      item,
      elements: fixture!.elements,
    });
    // The setting question is answered "none", which ends the request as the controller's does.
    if (run.reading.kind !== "leave" || run.reading.why !== "unsupported")
      problems.push(`${name}: the setting probe reads ${JSON.stringify(run.reading)}`);
    const built = requests.filter((request) => request.purpose === ELEMENT_PURPOSE);
    problems.push(...compare(`${name} setting probe`, built as Built[], probe.requests));
  }
  return problems;
}

/** The differences between the facts' recorded requests and the ones arm A builds; empty when they agree. */
export function replaySlotsFacts(facts: SlotsFacts): string[] {
  const problems: string[] = [];
  for (const [id, item] of Object.entries(facts.cases)) {
    const fixture = facts.fixtures[item.fixture];
    problems.push(...compare(id, armACandidateRequests(fixture, item), item.requests));
    problems.push(...replaySingle(id, fixture, item));
  }
  for (const [name, fixture] of Object.entries(facts.fixtures)) {
    const item = facts.cases[fixture.probe.case]!;
    const editState = editStateOf(fixture, item);
    const built: { purpose: string; state: unknown; questions: Record<string, unknown> }[] = [];
    if (fixture.value !== undefined)
      built.push({
        purpose: "classifier-edit-round",
        state: editState,
        questions: { [VALUE_MEMBER]: fixture.value },
      });
    const book = new QuestionBook();
    for (const key of fixture.probe.targets) {
      const candidate = fixture.candidates.find((row) => row.key === key)!;
      const round = armACapabilityRound(book, candidate, item.request);
      const ids = round.flatMap((row) => [row.member, ...row.ids]);
      const packed = packWith(
        CLASSIFIER_CONFIGURATION,
        editState,
        ids.map((question) => [question, book.entries.get(question)!.question] as const),
      );
      if ("unfit" in packed) {
        problems.push(`${name}: the probe round of ${key} does not fit`);
        continue;
      }
      for (const [index, chunk] of packed.chunks.entries())
        built.push({
          purpose:
            packed.chunks.length === 1
              ? "classifier-edit-round"
              : `classifier-edit-round-${index + 1}`,
          state: packed.state,
          questions: Object.fromEntries(
            chunk.map((question) => [question, book.entries.get(question)!.question]),
          ),
        });
    }
    problems.push(...compare(`${name} probe`, built, fixture.probe.requests));
  }
  return problems;
}
