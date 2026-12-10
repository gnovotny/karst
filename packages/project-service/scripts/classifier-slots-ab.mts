#!/usr/bin/env node
/**
 * The classifier action-slots A/B (its archived plan).
 *
 *   tsx packages/project-service/scripts/classifier-slots-ab.mts capture
 *   tsx packages/project-service/scripts/classifier-slots-ab.mts run (--scripted | --dry-run) [options]
 *   tsx packages/project-service/scripts/classifier-slots-ab.mts run --live --budget-tokens <n> --budget-calls <n> [--provider <id>] [--model <id>] [--project <root>] [options]
 *
 * Every command takes `--set heldout` to work on the held-out set (`test/classifier-slots-ab/heldout/`:
 * its corpus, facts and labels) instead of the main corpus, or `--set heldout2` for the second
 * held-out set (`heldout2/`, the store admin app).
 *
 * `capture` runs the real controller over both fixture projects with a scripted transport and writes
 * `test/classifier-slots-ab/facts.json` and `element-facts.json`; it fails unless arm A's requests
 * built from the facts, and arm F's setting probe, reproduce the recorded ones. `run` options:
 * `--arm A|B|B2|F|W|FW` (repeatable; default A, B and B2), `--case <id>` (repeatable), `--pilot`
 * (the five pilot cases, one repetition), `--reps <n>` (default 3), `--out <file>`. F, W and FW
 * are arm A with the focused conflict round, the sharper candidate question, or both; each F or
 * FW run is also scored without its focused round (F0, FW0). Arm A and its variants ask the
 * controller's setting follow-up after a setting yes. `--facts`, `--labels` and `--element-facts`
 * name other input files (a recorded run's own facts and labels).
 *
 * `--replay <run.json>` (with `--dry-run` or `--live`) answers each request whose bytes a recorded
 * call of the same case and repetition answered with that answer, and a request another arm's
 * live call of this run already answered with that one; only the rest is asked (live, within the
 * caps) or, in a dry run, counted. The recorded run must have answered the facts in use. Cases
 * and repetitions default to the recorded run's. `--share` alone shares the live answers across
 * arms without a recording.
 *
 * `--scripted` answers every question as the case's label says, through the real client over an
 * injected fetch. `--dry-run` runs the same answers and prints only calls and estimated input
 * tokens: for the selection, for the pilot (5 cases x 1 repetition) and for the full run (every
 * case x 3 repetitions). Neither touches the network.
 *
 * `--live` calls the classifier through Pi (default provider `openrouter`, D1). It refuses under CI,
 * without a credential, and without both caps; it stops before a call that would pass either cap.
 * Live calls need HUMAN sign-off (plan §6).
 *
 *   tsx packages/project-service/scripts/classifier-slots-ab.mts rescore --from <run.json> [--arm A|F|W|FW]... [--shell] [--answered-facts <facts.json>] [--ties-as <no|yes> | --shift <d>] [--out <file>]
 *   tsx packages/project-service/scripts/classifier-slots-ab.mts replay-focus --from <run.json>
 *
 * `rescore` runs the named arms (default A, with A') again over a recorded run's answers under
 * today's code, per repetition, with no call (`recorded.ts`); `--shell` reads every candidate and
 * element as inside the layout instances around it too (`withShellFacts`); `--ties-as no` (or
 * `yes`) reads every unsure candidate and capability answer as no (or yes), which leaves no tie for
 * a reading rule; `--shift <d>` moves every candidate and capability answer by d instead. The other
 * arms' records are scored again as recorded. It prints the summary, the summary again with saves
 * the recorded arm did not make, and its faults after the targets were chosen, judged by their
 * targets alone (their capability rounds, where recorded, come from another arm), every case where
 * A' differs from A, every reading that differs from the recorded one, and the value questions it
 * answered no for want of a recorded answer. A run recorded on other facts needs
 * `--answered-facts`, the facts file it answered (its hash checked): a request today's facts send
 * that those facts did not record is unrecorded, and the case reads as a fault.
 *
 * `replay-focus` drives each arm F run of a recorded run through the real controller with that
 * run's answers (`focus-replay.ts`): the controller's focused request must be arm F's byte for byte,
 * and settle where arm F's did. It exits non-zero on any difference.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  createClassifierClient,
  defaultClassifierModel,
  estimateClassifierTokens,
  isClassifierProvider,
  supportedClassifierModel,
  type ClassifierClient,
  type ClassifierModelEntry,
} from "@karst/classifier/client";

import { helmConfigurationPaths } from "../src/helm-configuration.js";
import { createPiModelRuntime, piModelsOver } from "../src/pi-service-operations.js";

import {
  SLOTS_ARMS,
  SLOTS_KNOWN_ARMS,
  SlotsStop,
  withShellFacts,
  type SlotsArm,
  type SlotsReading,
} from "../test/classifier-slots-ab/arms.js";
import { captureSlotsFacts } from "../test/classifier-slots-ab/capture.js";
import { SLOTS_CORPUS, SLOTS_PILOT } from "../test/classifier-slots-ab/corpus.js";
import { SLOTS_HELDOUT } from "../test/classifier-slots-ab/heldout/corpus.js";
import { SLOTS_HELDOUT2 } from "../test/classifier-slots-ab/heldout2/corpus.js";
import {
  ownSlotsElementFacts,
  ownSlotsFacts,
  slotsFactsFile,
  slotsFactsHash,
  slotsRecordedHashes,
} from "../test/classifier-slots-ab/facts.js";
import { ownSlotsLabels } from "../test/classifier-slots-ab/labels.js";
import { oracleClient } from "../test/classifier-slots-ab/oracle.js";
import {
  recordedClient,
  replayingClient,
  slotsRecording,
  slotsRecordingKey,
  type SlotsReplayTally,
  type SlotsSharedAnswers,
} from "../test/classifier-slots-ab/recorded.js";
import { replaySlotsFocus } from "../test/classifier-slots-ab/focus-replay.js";
import { replaySlotsFacts, replaySlotsSetting } from "../test/classifier-slots-ab/replay.js";
import { scoreSlotsRun } from "../test/classifier-slots-ab/score.js";
import {
  formatSlotsCost,
  formatSlotsSummary,
  runSlotsCorpus,
  SLOTS_DERIVED_ARMS,
  type SlotsClientFor,
  type SlotsRunRecord,
} from "../test/classifier-slots-ab/run.js";

const PACKAGE = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const HERE = resolve(PACKAGE, "test/classifier-slots-ab");
const RAW = resolve(PACKAGE, "../../.karst/performance-work/classifier-slots-ab");
const FULL_REPS = 3;

function usage(message: string): never {
  process.stderr.write(
    `${message}\nUsage: classifier-slots-ab.mts capture [--set heldout | --set heldout2]\n` +
      "       classifier-slots-ab.mts run (--scripted | --dry-run | --live --budget-tokens <n> --budget-calls <n> [--provider <id>] [--model <id>] [--project <root>]) [--replay <run.json> | --share] [--facts <file>] [--labels <file>] [--element-facts <file>] [--arm <A|B|B2|F|W|FW>]... [--case <id>]... [--pilot] [--reps <n>] [--out <file>]\n" +
      "       classifier-slots-ab.mts rescore --from <run.json> [--arm <A|F|W|FW>]... [--shell] [--answered-facts <facts.json>] [--ties-as <no|yes> | --shift <d>] [--out <file>]\n" +
      "       classifier-slots-ab.mts replay-focus --from <run.json>\n",
  );
  process.exit(2);
}

function parse(args: readonly string[]) {
  const values = new Map<string, string[]>();
  const flags = new Set<string>();
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    if (["--scripted", "--dry-run", "--live", "--pilot", "--shell", "--share"].includes(arg))
      flags.add(arg);
    else if (arg.startsWith("--")) {
      const value = args[index + 1];
      if (value === undefined || value.startsWith("--")) usage(`${arg} needs a value`);
      values.set(arg, [...(values.get(arg) ?? []), value]);
      index += 1;
    } else usage(`unexpected argument ${arg}`);
  }
  return {
    one: (name: string) => values.get(name)?.at(-1),
    all: (name: string) => values.get(name) ?? [],
    flags,
  };
}

const stamp = () => new Date().toISOString().replace(/[:.]/gu, "-");

async function writeRaw(name: string, value: unknown): Promise<string> {
  await mkdir(RAW, { recursive: true });
  const path = resolve(RAW, name);
  await writeFile(path, `${JSON.stringify(value, null, 1)}\n`);
  return path;
}

const positive = (text: string | undefined, name: string): number => {
  const value = Number(text);
  if (text === undefined || !Number.isSafeInteger(value) || value <= 0)
    usage(`${name} needs a positive whole number`);
  return value;
};

/** Stops before a call that would pass either cap; spends the larger of the estimate and the metered input. */
function budgeted(
  client: ClassifierClient,
  caps: { readonly tokens: number; readonly calls: number },
  spent: { tokens: number; calls: number },
): ClassifierClient {
  return {
    configuration: client.configuration,
    async ask(request) {
      const estimate = estimateClassifierTokens(
        JSON.stringify({ state: request.state, questions: request.questions }),
      );
      if (spent.calls + 1 > caps.calls || spent.tokens + estimate > caps.tokens)
        throw new SlotsStop(
          `budget: ${request.purpose} (${estimate} estimated tokens) would pass the cap (${spent.calls}/${caps.calls} calls, ${spent.tokens}/${caps.tokens} tokens spent)`,
        );
      spent.calls += 1;
      const result = await client.ask(request);
      spent.tokens += Math.max(estimate, result.usage?.inputTokens ?? 0);
      return result;
    },
  };
}

async function liveClient(args: ReturnType<typeof parse>): Promise<{
  readonly client: ClassifierClient;
  readonly model: string;
}> {
  if (process.env.CI) usage("--live never runs under CI");
  const provider = args.one("--provider") ?? "openrouter";
  const catalogModel = args.one("--model");
  const models = piModelsOver(
    await createPiModelRuntime(
      helmConfigurationPaths(resolve(args.one("--project") ?? "."), process.env),
    ),
  );
  let entry: ClassifierModelEntry;
  if (catalogModel === undefined) {
    if (!isClassifierProvider(provider))
      usage(`--provider ${provider} has no model in CLASSIFIER_MODELS; name one with --model`);
    entry = defaultClassifierModel(provider);
  } else {
    if ((await models.getModelOfType("classifier", provider, catalogModel)) === undefined)
      usage(`Pi's catalog has no classifier ${provider}/${catalogModel}`);
    entry = supportedClassifierModel(provider, catalogModel) ?? {
      provider,
      catalogModel,
      model: catalogModel,
      nodeEgress: true,
    };
  }
  if ((await models.checkAuth(provider)) === undefined)
    usage(`--live needs a ${provider} credential in Pi; none was found`);
  return {
    client: createClassifierClient({
      selection: () => ({ model: entry, models }),
      egressAvailable: true,
    }),
    model: `${provider}/${entry.model}`,
  };
}

/**
 * The facts, labels and element facts, refused when today's question builders no longer send the
 * captured requests. `--facts` and `--labels` name another facts file and its labels (a recorded
 * run's own, so a replay sends its requests byte for byte); `--element-facts` another element
 * facts file.
 */
async function slotsInputs() {
  const factsPath = args.one("--facts") ?? FACTS;
  const factsText = await readFile(factsPath, "utf8");
  const facts = ownSlotsFacts(JSON.parse(factsText));
  // Today's question builders must still send what the controller sent at capture; otherwise every
  // arm would ask questions the facts no longer describe.
  const problems = replaySlotsFacts(facts);
  if (problems.length > 0) {
    process.stderr.write(
      `${factsPath} is stale: today's code no longer rebuilds the captured requests (first: ${problems[0]}; ${problems.length} in all).\n` +
        "Recapture with `classifier-slots-ab.mts capture`, then check that labels.json still binds to the new facts hash.\n",
    );
    process.exit(1);
  }
  const hash = slotsFactsHash(factsText);
  const labels = ownSlotsLabels(
    JSON.parse(await readFile(args.one("--labels") ?? LABELS, "utf8")),
    facts,
    hash,
  );
  const elementFacts = ownSlotsElementFacts(
    JSON.parse(await readFile(args.one("--element-facts") ?? ELEMENT_FACTS, "utf8")),
    facts,
  );
  // The follow-up request after a setting yes must still be the controller's.
  const setting = await replaySlotsSetting(facts, elementFacts);
  if (setting.length > 0) {
    process.stderr.write(
      `the setting probe differs: ${setting.join("; ")}\nRecapture with \`classifier-slots-ab.mts capture\`.\n`,
    );
    process.exit(1);
  }
  return { facts, labels, hash, elementFacts };
}

/** One reading in a line of the variants table. */
function readingText(reading: SlotsReading): string {
  switch (reading.kind) {
    case "save":
      return `save ${reading.targets.join(", ")}${reading.pairsUnknown === true ? " (pairs unknown)" : ` [${reading.pairs.join("; ")}]`}`;
    case "ask":
      return `ask (${reading.why}, ${reading.offered.length} listed)`;
    case "leave":
      return `leave (${reading.why})`;
    case "fault":
      return `fault (${reading.message})`;
  }
}

const [command, ...rest] = process.argv.slice(2);
const args = parse(rest);
// `--set heldout` or `heldout2`: a held-out corpus, with its own facts and labels.
const SET = args.one("--set") ?? "main";
if (SET !== "main" && SET !== "heldout" && SET !== "heldout2") usage(`unknown set ${SET}`);
const SET_DIR = SET === "main" ? HERE : resolve(HERE, SET);
const FACTS = resolve(SET_DIR, "facts.json");
const LABELS = resolve(SET_DIR, "labels.json");
const ELEMENT_FACTS = resolve(SET_DIR, "element-facts.json");
const CORPUS =
  SET === "heldout" ? SLOTS_HELDOUT : SET === "heldout2" ? SLOTS_HELDOUT2 : SLOTS_CORPUS;
const PILOT = SET === "main" ? SLOTS_PILOT : [];

if (command === "capture") {
  const started = Date.now();
  const { facts, elementFacts, raw } = await captureSlotsFacts(CORPUS, (id) =>
    process.stderr.write(`captured ${id}\n`),
  );
  // One line per pooled string reference.
  const text = `${JSON.stringify(slotsFactsFile(facts), null, 1).replace(/\{\n *"\$": (\d+)\n *\}/gu, '{ "$": $1 }')}\n`;
  // Replayed from the file as written, so the pooled form is checked too.
  const written = ownSlotsFacts(JSON.parse(text));
  const problems = [
    ...replaySlotsFacts(written),
    ...(await replaySlotsSetting(written, elementFacts)),
  ];
  await writeFile(FACTS, text);
  await writeFile(ELEMENT_FACTS, `${JSON.stringify(elementFacts, null, 1)}\n`);
  const rawPath = await writeRaw(`capture-${stamp()}.json`, raw);
  process.stdout.write(
    `${Object.keys(facts.cases).length} cases captured in ${Date.now() - started} ms; facts ${slotsFactsHash(text)}\nraw requests: ${rawPath}\n`,
  );
  if (problems.length > 0) {
    process.stderr.write(`replay differs:\n${problems.join("\n")}\n`);
    process.exit(1);
  }
  process.stdout.write("replay: every recorded request reproduced byte for byte\n");
} else if (command === "run") {
  const modes = ["--scripted", "--dry-run", "--live"].filter((flag) => args.flags.has(flag));
  if (modes.length !== 1) usage("run needs exactly one of --scripted, --dry-run or --live");
  const mode = modes[0]!.slice(2);
  const { facts, labels, hash, elementFacts } = await slotsInputs();
  const arms = args.all("--arm") as SlotsArm[];
  for (const arm of arms) if (!SLOTS_KNOWN_ARMS.includes(arm)) usage(`unknown arm ${arm}`);
  // Replay mode: the recorded run's answers for every request it sent byte for byte.
  const replayFrom = args.one("--replay");
  let replay:
    | {
        readonly recording: Awaited<ReturnType<typeof slotsRecording>>["recording"];
        readonly cases: readonly string[];
        readonly reps: number;
      }
    | undefined;
  if (replayFrom !== undefined) {
    if (mode === "scripted") usage("--replay takes --dry-run or --live");
    const recorded = JSON.parse(await readFile(replayFrom, "utf8")) as {
      readonly facts: string;
      readonly records: readonly SlotsRunRecord[];
    };
    if (recorded.facts !== hash)
      usage(
        `${replayFrom} answered facts ${recorded.facts}, not ${hash}: name those facts and their labels with --facts and --labels`,
      );
    const { recording, problems } = await slotsRecording({
      records: recorded.records,
      derived: SLOTS_DERIVED_ARMS,
      facts,
      elementFacts,
    });
    if (problems.length > 0) {
      process.stderr.write(`the recording does not replay:\n${problems.join("\n")}\n`);
      process.exit(1);
    }
    replay = {
      recording,
      cases: [...new Set(recorded.records.map((record) => record.case))],
      reps: Math.max(...recorded.records.map((record) => record.rep)),
    };
  }
  // `--share` (implied by `--replay`): arms of one case and repetition share a live answer to the
  // same request bytes.
  const sharing = replay !== undefined || args.flags.has("--share");
  if (sharing && mode === "scripted") usage("--share takes --dry-run or --live");
  const pilot = args.flags.has("--pilot");
  const named = args.all("--case");
  const cases =
    named.length > 0 ? named : pilot ? PILOT : (replay?.cases ?? CORPUS.map((row) => row.id));
  for (const id of cases) if (facts.cases[id] === undefined) usage(`unknown case ${id}`);
  const reps =
    args.one("--reps") === undefined
      ? pilot
        ? 1
        : (replay?.reps ?? FULL_REPS)
      : positive(args.one("--reps"), "--reps");
  let clientFor: SlotsClientFor;
  let model = "scripted oracle";
  const spent = { tokens: 0, calls: 0 };
  if (mode === "live") {
    const caps = {
      tokens: positive(args.one("--budget-tokens"), "--budget-tokens"),
      calls: positive(args.one("--budget-calls"), "--budget-calls"),
    };
    const live = await liveClient(args);
    model = live.model;
    const client = budgeted(live.client, caps, spent);
    clientFor = () => client;
  } else if (sharing) {
    // A replay's or a shared run's dry run: the label's answers for each request neither the
    // recording nor another arm answered, counted as the live run would spend them.
    const unbounded = { tokens: Number.MAX_SAFE_INTEGER, calls: Number.MAX_SAFE_INTEGER };
    clientFor = ({ item, label }) => budgeted(oracleClient(label, item), unbounded, spent);
  } else clientFor = ({ item, label }) => oracleClient(label, item);
  const tally: SlotsReplayTally = { recorded: 0, shared: 0, live: 0 };
  if (sharing) {
    const shared: SlotsSharedAnswers = new Map();
    const live = clientFor;
    clientFor = (input) => {
      const key = slotsRecordingKey(input.case, input.rep);
      return replayingClient({
        recorded: replay?.recording.get(key),
        shared,
        key,
        live: live(input),
        tally,
      });
    };
  }
  const selection = { cases, arms: arms.length === 0 ? SLOTS_ARMS : arms };
  const records: SlotsRunRecord[] = [];
  let stopped: string | undefined;
  try {
    // The oracle's answers repeat: a dry run runs each case once and counts the repetitions. A
    // replay's recording differs per repetition, and a shared run counts its spending itself.
    await runSlotsCorpus({
      corpus: CORPUS,
      facts,
      labels,
      elementFacts,
      ...selection,
      reps: mode === "dry-run" && !sharing ? 1 : reps,
      clientFor,
      into: records,
      onRun: (record) =>
        process.stderr.write(
          `${record.case} ${record.arm} rep ${record.rep}: ${record.run.reading.kind} (${record.score.calls} calls)\n`,
        ),
    });
  } catch (error) {
    if (!(error instanceof SlotsStop)) throw error;
    stopped = error.message;
  }
  const report = {
    mode,
    model,
    commit: process.env.KARST_COMMIT ?? null,
    facts: hash,
    selection: { ...selection, reps },
    spent,
    ...(sharing ? { replay: { from: replayFrom ?? null, tally } } : {}),
    ...(stopped === undefined ? {} : { stopped }),
    records,
  };
  const out = args.one("--out");
  const path =
    out === undefined
      ? await writeRaw(`${mode}-${stamp()}.json`, report)
      : (await writeFile(out, `${JSON.stringify(report, null, 1)}\n`), out);
  if (sharing)
    process.stdout.write(
      `${formatSlotsSummary(records)}\n\n${replayFrom === undefined ? "Shared run" : `Replay of ${replayFrom}`}: ${tally.recorded} requests recorded, ${tally.shared} answered by another arm's live call, ` +
        `${tally.live} ${mode === "live" ? "live" : "unrecorded (the dry run's estimate)"}: ${spent.calls} calls, ${spent.tokens} estimated tokens\n`,
    );
  else if (mode === "dry-run") {
    const times = (rows: readonly SlotsRunRecord[], count: number) =>
      rows.flatMap((row) => Array.from({ length: count }, () => row));
    const pilotRows = records.filter((record) => PILOT.includes(record.case));
    process.stdout.write(
      `Selection (${cases.length} cases x ${reps} repetitions)\n\n${formatSlotsCost(times(records, reps))}\n\n` +
        (pilotRows.length === 0
          ? ""
          : `Pilot (${PILOT.length} cases x 1 repetition)\n\n${formatSlotsCost(pilotRows)}\n\n`) +
        `Full run (${cases.length} cases x ${FULL_REPS} repetitions)\n\n${formatSlotsCost(times(records, FULL_REPS))}\n`,
    );
  } else process.stdout.write(`${formatSlotsSummary(records)}\n`);
  process.stdout.write(`\nreport: ${path}\n`);
  if (stopped !== undefined) {
    process.stderr.write(`${stopped}\n`);
    process.exit(1);
  }
} else if (command === "rescore") {
  const from = args.one("--from") ?? usage("rescore needs --from <run.json>");
  const { facts, labels, hash } = await slotsInputs();
  const recorded = JSON.parse(await readFile(from, "utf8")) as {
    readonly facts: string;
    readonly records: readonly SlotsRunRecord[];
  };
  // A run on other facts: the requests today's facts record that its facts did not, per case.
  let changedOf = (_id: string): ReadonlySet<string> => new Set();
  if (recorded.facts !== hash) {
    const answeredPath =
      args.one("--answered-facts") ??
      usage(
        `${from} answered facts ${recorded.facts}, not ${hash}; name those facts with --answered-facts`,
      );
    const answeredText = await readFile(answeredPath, "utf8");
    if (slotsFactsHash(answeredText) !== recorded.facts)
      usage(`${answeredPath} is not the facts ${recorded.facts}`);
    const then = slotsRecordedHashes(JSON.parse(answeredText));
    const now = slotsRecordedHashes(JSON.parse(await readFile(FACTS, "utf8")));
    changedOf = (id) =>
      new Set([...(now.get(id) ?? [])].filter((sha) => then.get(id)?.has(sha) !== true));
  }
  // Each replayed arm answers from its own calls of the same case and repetition first; arm A
  // then from arms B2's and B's, which send its capability rounds byte for byte. A', F0 and FW0
  // records repeat their arm's calls.
  const asked = recorded.records.filter((record) => !SLOTS_DERIVED_ARMS.has(record.arm));
  const replay = (args.all("--arm").length === 0 ? ["A"] : args.all("--arm")) as SlotsArm[];
  for (const arm of replay)
    if (!["A", "F", "W", "FW"].includes(arm))
      usage(`rescore replays arms A, F, W and FW, not ${arm}`);
  const fallback: Readonly<Record<string, readonly string[]>> = {
    A: ["A", "B2", "B"],
    F: ["F"],
    W: ["W"],
    FW: ["FW"],
  };
  const callsOf = (id: string, arm: string, rep: number) =>
    fallback[arm]!.flatMap((from) =>
      asked
        .filter((record) => record.case === id && record.arm === from)
        .sort((left, right) => Number(right.rep === rep) - Number(left.rep === rep))
        .flatMap((record) => record.run.calls),
    );
  const cases = [...new Set(asked.map((record) => record.case))];
  const reps = Math.max(...asked.map((record) => record.rep));
  const ties = args.one("--ties-as");
  if (ties !== undefined && ties !== "no" && ties !== "yes") usage("--ties-as takes no or yes");
  const shiftText = args.one("--shift");
  const shift = shiftText === undefined ? undefined : Number(shiftText);
  if (shift !== undefined && (!Number.isFinite(shift) || ties !== undefined))
    usage("--shift takes a number, and not beside --ties-as");
  // The shell variant: candidates and elements also inside the layout instances around them.
  const read = args.flags.has("--shell")
    ? {
        ...facts,
        fixtures: Object.fromEntries(
          Object.entries(facts.fixtures).map(([name, fixture]) => [name, withShellFacts(fixture)]),
        ) as typeof facts.fixtures,
      }
    : facts;
  /** The arm whose calls a scored record's run made: a derived arm's source. */
  const source = (arm: string) =>
    arm === "A'" ? "A" : arm === "F0" ? "F" : arm === "FW0" ? "FW" : arm;
  const assumed = new Map<string, string[]>();
  const replayed = (
    await runSlotsCorpus({
      corpus: CORPUS,
      facts: read,
      labels,
      cases,
      arms: replay,
      reps,
      clientFor: ({ case: id, arm, rep }) => {
        const list: string[] = [];
        assumed.set(`${id} ${arm} rep ${rep}`, list);
        return recordedClient(callsOf(id, arm, rep), list, ties ?? shift, changedOf(id));
      },
    })
  ).filter((record) =>
    asked.some(
      (row) => row.case === record.case && row.rep === record.rep && row.arm === source(record.arm),
    ),
  );
  const others = asked
    .filter((record) => !replay.includes(record.arm as SlotsArm))
    .map((record) => ({
      ...record,
      score: scoreSlotsRun(
        record.run,
        labels.cases[record.case]!,
        read.fixtures[facts.cases[record.case]!.fixture],
      ),
    }));
  const records = [...replayed, ...others];
  const recordedOf = (id: string, arm: string, rep: number) =>
    asked.find((record) => record.case === id && record.arm === arm && record.rep === rep)?.run
      .reading;
  // Unsettled: a save of targets the recorded arm did not save keeps its pairs unknown, and so
  // does a fault after its targets were chosen (their rounds unrecorded). A leave or an ask that a
  // recorded round decided stands.
  const unsettled = records.map((record) => {
    const targets = record.run.readTargets;
    const was = recordedOf(record.case, record.arm, record.rep);
    if (
      !replay.includes(record.arm as SlotsArm) ||
      targets === undefined ||
      (record.run.reading.kind !== "save" && record.run.reading.kind !== "fault") ||
      (was?.kind === "save" && JSON.stringify(was.targets) === JSON.stringify(targets))
    )
      return record;
    const run = {
      ...record.run,
      reading: { kind: "save" as const, targets, pairs: [], pairsUnknown: true as const },
    };
    const label = labels.cases[record.case]!;
    return {
      ...record,
      run,
      score: scoreSlotsRun(run, label, read.fixtures[facts.cases[record.case]!.fixture]),
    };
  });
  const reading = (id: string, arm: string, rep: number) =>
    replayed.find((record) => record.case === id && record.arm === arm && record.rep === rep)?.run
      .reading;
  const lines = ["| Case | Rep | A | A' | Label |", "|---|---|---|---|---|"];
  const before: string[] = [];
  for (const arm of replay)
    for (let rep = 1; rep <= reps; rep += 1)
      for (const id of cases) {
        const was = recordedOf(id, arm, rep);
        const now = reading(id, arm, rep);
        if (was !== undefined && now !== undefined && JSON.stringify(was) !== JSON.stringify(now))
          before.push(
            `${id} ${arm} rep ${rep}: recorded ${readingText(was)}, now ${readingText(now)}`,
          );
        if (arm !== "A" || now === undefined) continue;
        const [a, one] = [now, reading(id, "A'", rep)!].map(readingText);
        if (a === one) continue;
        const label = labels.cases[id]!;
        lines.push(
          `| ${id} | ${rep} | ${a} | ${one} | ${label.changes.map((change) => `${change.keys.join("/")}:${change.actions.join(",")}`).join("; ")}${label.unsupported === true ? " (unsupported)" : ""} |`,
        );
      }
  const values = [...assumed].flatMap(([id, list]) =>
    [...new Set(list)].map((entry) => `${id}: ${entry}`),
  );
  const changes = cases.flatMap((id) => {
    const count = changedOf(id).size;
    return count === 0 ? [] : [`${id} ${count}`];
  });
  const out = args.one("--out") ?? resolve(RAW, `rescore-${stamp()}.json`);
  await mkdir(dirname(out), { recursive: true });
  await writeFile(
    out,
    `${JSON.stringify({ mode: "rescore", from, facts: hash, shell: args.flags.has("--shell"), assumedValueNo: values, records }, null, 1)}\n`,
  );
  process.stdout.write(
    `${formatSlotsSummary(records)}\n\nUnsettled\n\n${formatSlotsSummary(unsettled)}\n\nWhere A' differs from A\n\n${lines.join("\n")}\n\n` +
      `Readings that differ from the recorded ones: ${before.length === 0 ? "none" : `\n${before.join("\n")}`}\n` +
      `Value questions answered no, unrecorded: ${values.length === 0 ? "none" : `\n${values.join("\n")}`}\n` +
      `Recorded requests changed since the run's facts: ${changes.length === 0 ? "none" : changes.join(", ")}\n` +
      `\nreport: ${out}\n`,
  );
} else if (command === "replay-focus") {
  const from = args.one("--from") ?? usage("replay-focus needs --from <run.json>");
  const { facts } = await slotsInputs();
  const recorded = JSON.parse(await readFile(from, "utf8")) as {
    readonly records: readonly SlotsRunRecord[];
  };
  const requests = new Map(CORPUS.map((row) => [row.id, row.request]));
  const replays = await replaySlotsFocus(facts, recorded.records, (id) => requests.get(id)!);
  const count = (outcome: string) => replays.filter((row) => row.recorded === outcome).length;
  const differ = replays.filter((row) => row.problems.length > 0);
  process.stdout.write(
    `${replays.length} arm F runs replayed through the controller: ${count("settled")} settled, ${count("unsettled")} unsettled, ` +
      `${count("unfit")} unfit, ${count("none")} with no focused round; ${replays.filter((row) => row.same === true).length} focused requests byte for byte\n` +
      (differ.length === 0
        ? "every run agrees with arm F\n"
        : differ.map((row) => `${row.case} rep ${row.rep}: ${row.problems.join("; ")}`).join("\n") +
          "\n"),
  );
  if (differ.length > 0) process.exit(1);
} else usage(`unknown command ${command ?? "(none)"}`);
