/**
 * The frozen manifest, the schedule it names and the spend guard. Pure: git facts come in as data,
 * so a test can walk every refusal without a repository.
 */

export const MANIFEST_SCHEMA = "karst-live-brief-manifest-v1";
export const SPEND_FLAG = "--confirm-model-spend";
const PLACEHOLDER = /REPLACE/u;
const MODEL = /^[^/\s]+\/\S+$/u;
const ID = /^[a-z0-9][a-z0-9-]*$/u;
/** An instruction option's id, as `prompts/variants/<id>/` names it. */
const INSTRUCTION_OPTION = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u;
const ARM_KEYS = new Set(["id", "ref", "instructionSet", "promptMarker"]);

/**
 * The instruction options an arm's chat runs, sorted: its own, else a fresh project's (`[]`, the
 * default prompt).
 */
export const armInstructionSet = (arm) => [...(arm.instructionSet ?? [])].sort();

/** A selection as plans and messages print it: its ids joined with ",", `default` for none. */
export const instructionSetLabel = (selection) =>
  selection.length === 0 ? "default" : selection.join(",");

/** Throws on a malformed manifest. A `REPLACE` placeholder is a blocker, not a malformation. */
export function parseManifest(text, knownBriefs) {
  const manifest = JSON.parse(text);
  const problems = [];
  const expect = (condition, message) => {
    if (!condition) problems.push(message);
  };
  expect(manifest.schema === MANIFEST_SCHEMA, `schema must be ${MANIFEST_SCHEMA}`);
  expect(typeof manifest.frozenAt === "string", "frozenAt must be text");
  expect(typeof manifest.question === "string", "question must be text");
  expect(typeof manifest.scoring === "string", "scoring must be text");
  expect(manifest.provider?.harness === "pi", "provider.harness must be pi");
  expect(typeof manifest.provider?.model === "string", "provider.model must be text");
  expect(typeof manifest.provider?.reasoning === "string", "provider.reasoning must be text");
  expect(
    Number.isSafeInteger(manifest.budget?.maxToolCalls) && manifest.budget.maxToolCalls > 0,
    "budget.maxToolCalls must be a positive integer",
  );
  expect(
    Number.isSafeInteger(manifest.budget?.deadlineMs) && manifest.budget.deadlineMs > 0,
    "budget.deadlineMs must be a positive integer",
  );
  expect(
    Number.isSafeInteger(manifest.repetitions) && manifest.repetitions > 0,
    "repetitions must be a positive integer",
  );
  expect(
    manifest.orderSeed === undefined ||
      (Number.isSafeInteger(manifest.orderSeed) && manifest.orderSeed >= 0),
    "orderSeed must be a non-negative integer",
  );
  expect(Array.isArray(manifest.arms) && manifest.arms.length > 0, "arms must not be empty");
  expect(Array.isArray(manifest.briefs) && manifest.briefs.length > 0, "briefs must not be empty");
  if (problems.length === 0) {
    for (const arm of manifest.arms) {
      expect(ID.test(String(arm.id)), `arm id ${JSON.stringify(arm.id)} is invalid`);
      expect(/^[^-\s]\S*$/u.test(String(arm.ref)), `arm ${arm.id} names no git ref`);
      for (const key of Object.keys(arm)) {
        expect(ARM_KEYS.has(key), `arm ${arm.id} has unknown key ${JSON.stringify(key)}`);
      }
      expect(
        arm.instructionSet === undefined ||
          (Array.isArray(arm.instructionSet) &&
            arm.instructionSet.every((id) => INSTRUCTION_OPTION.test(String(id))) &&
            new Set(arm.instructionSet).size === arm.instructionSet.length),
        `arm ${arm.id}: instructionSet ${JSON.stringify(arm.instructionSet)} is not a list of distinct instruction option ids`,
      );
      expect(
        arm.promptMarker === undefined ||
          (typeof arm.promptMarker === "string" && arm.promptMarker.trim() !== ""),
        `arm ${arm.id}: promptMarker must be non-empty text`,
      );
    }
    expect(
      new Set(manifest.arms.map((arm) => arm.id)).size === manifest.arms.length,
      "arm ids repeat",
    );
    for (const id of manifest.briefs) {
      expect(knownBriefs.includes(id), `unknown brief ${JSON.stringify(id)}`);
    }
  }
  if (problems.length > 0) throw new Error(`invalid manifest: ${problems.join("; ")}`);
  return manifest;
}

/** mulberry32: a small seeded generator of numbers in [0, 1). */
function seededRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * One trial per arm, brief and repetition. A block is one (repetition, brief) pair and runs each
 * arm once; each trial carries its `block` and its `position` in the block. Per brief, `orderSeed`
 * shuffles the arm order of odd repetitions and even ones run it reversed, so with two arms and
 * an even count of repetitions each arm goes first in half of each brief's blocks, by
 * construction. Without `orderSeed` every block runs the manifest's arm order (manifests frozen
 * before the seed existed). The orders are fixed before `--arm` and `--brief` narrow the schedule,
 * so a narrowed schedule keeps the order, blocks and positions of what remains.
 */
export function expandSchedule(manifest, { arms = [], briefs = [] } = {}) {
  for (const id of arms) {
    if (!manifest.arms.some((arm) => arm.id === id))
      throw new Error(`no arm ${id} in the manifest`);
  }
  for (const id of briefs) {
    if (!manifest.briefs.includes(id)) throw new Error(`no brief ${id} in the manifest`);
  }
  const random = seededRandom(manifest.orderSeed);
  const shuffled = new Map(
    manifest.briefs.map((briefId) => {
      const order = [...manifest.arms];
      for (let index = order.length - 1; index > 0; index -= 1) {
        const other = Math.floor(random() * (index + 1));
        [order[index], order[other]] = [order[other], order[index]];
      }
      return [briefId, order];
    }),
  );
  const trials = [];
  let block = 0;
  for (let repetition = 1; repetition <= manifest.repetitions; repetition += 1) {
    for (const briefId of manifest.briefs) {
      block += 1;
      const order =
        manifest.orderSeed === undefined
          ? manifest.arms
          : repetition % 2 === 1
            ? shuffled.get(briefId)
            : [...shuffled.get(briefId)].reverse();
      if (briefs.length > 0 && !briefs.includes(briefId)) continue;
      order.forEach((arm, index) => {
        if (arms.length > 0 && !arms.includes(arm.id)) return;
        const id = `${arm.id}.${briefId}.${repetition}`;
        trials.push({ id, arm, briefId, repetition, block, position: index + 1 });
      });
    }
  }
  return trials;
}

/**
 * What stops a live run, from the manifest and these git facts: `manifestTracked`,
 * `manifestDirty`, `toolDirty` (uncommitted files under `tools/live-brief/`) and `armCommits`
 * (arm id to resolved commit, or null). When arms run different instruction options, each arm with
 * any option declares a `promptMarker`: a prompt digest names a commit and options, not
 * the prompt's content, so only the marker proves which prompt a trial ran. Such arms also need an
 * `orderSeed`, or the first arm would always run first.
 */
export function liveRunBlockers(manifest, facts) {
  const blockers = [];
  if (!MODEL.test(manifest.provider.model) || PLACEHOLDER.test(manifest.provider.model)) {
    blockers.push(`the model is not pinned: ${manifest.provider.model}`);
  }
  if (PLACEHOLDER.test(manifest.frozenAt)) blockers.push("frozenAt is a placeholder");
  if (!facts.manifestTracked) blockers.push("the manifest is not committed");
  else if (facts.manifestDirty) blockers.push("the manifest differs from its commit");
  if (facts.toolDirty) blockers.push("tools/live-brief/ has uncommitted changes");
  const differ =
    new Set(manifest.arms.map((arm) => instructionSetLabel(armInstructionSet(arm)))).size > 1;
  if (differ && manifest.orderSeed === undefined) {
    blockers.push("the arms run different instruction sets, but the manifest names no orderSeed");
  }
  for (const arm of manifest.arms) {
    if (differ && armInstructionSet(arm).length > 0 && arm.promptMarker === undefined) {
      blockers.push(
        `arm ${arm.id}: runs ${instructionSetLabel(armInstructionSet(arm))} beside other sets but declares no promptMarker`,
      );
    }
    if (facts.armCommits[arm.id] == null) {
      blockers.push(`arm ${arm.id}: ${arm.ref} does not resolve to a commit`);
    }
    if (PLACEHOLDER.test(arm.promptMarker ?? "")) {
      blockers.push(`arm ${arm.id}: promptMarker is a placeholder`);
    }
  }
  return blockers;
}

/**
 * The spend guard. A run spends only with the flag and no blockers. Without the flag it prints
 * what would run, whatever the blockers, and stops.
 */
export function decideRun({ confirmSpend, blockers }) {
  if (!confirmSpend) return { kind: "dry-run", blockers };
  return blockers.length > 0 ? { kind: "refused", blockers } : { kind: "live", blockers };
}

/**
 * The plan a dry run prints. `armFacts` (arm id to `{instructionSet, variantSha256, piVersion}`),
 * when given, adds a line per arm; `parallel` above 1 adds a line. `start` (`release` or `source`)
 * names how each trial's project starts.
 */
export function formatPlan({
  manifestPath,
  manifest,
  schedule,
  armCommits,
  armFacts,
  decision,
  parallel = 1,
  start = "release",
}) {
  const minutes = (manifest.budget.deadlineMs * schedule.length) / 60_000;
  const lines = [
    `manifest   ${manifestPath}`,
    `question   ${manifest.question}`,
    `model      ${manifest.provider.model} (${manifest.provider.reasoning})`,
    `budget     ${manifest.budget.maxToolCalls} tool calls and ${manifest.budget.deadlineMs} ms per trial`,
    `trials     ${schedule.length}, a model turn per message (the brief, each follow-up); worst case ${schedule.length * manifest.budget.maxToolCalls} tool calls, ${minutes} minutes of model time`,
    start === "source"
      ? "start      from source: a clean checkout of each arm's commit (--source)"
      : "start      a release of each arm's commit, installed privately (--source starts from source)",
    `order      ${manifest.orderSeed === undefined ? "the manifest's" : `seed ${manifest.orderSeed}`}; each line: block.position, trial, instruction set, ref -> commit`,
    ...(parallel > 1
      ? [`parallel   ${parallel} trials at once; a block's trials start together`]
      : []),
    "",
    ...schedule.map(
      (trial) =>
        `  ${`${trial.block}.${trial.position}`.padEnd(6)} ${trial.id.padEnd(40)} ${instructionSetLabel(armInstructionSet(trial.arm)).padEnd(18)} ${trial.arm.ref} -> ${armCommits[trial.arm.id] ?? "unresolved"}`,
    ),
    "",
    ...(armFacts === undefined
      ? []
      : [
          ...manifest.arms.map((arm) => {
            const facts = armFacts[arm.id];
            return `arm ${arm.id}: set ${instructionSetLabel(facts.instructionSet)}, set files sha256 ${facts.variantSha256 ?? "none"}, Pi ${facts.piVersion ?? "unknown"}${arm.promptMarker === undefined ? "" : `, marker ${JSON.stringify(arm.promptMarker)}`}`;
          }),
          "",
        ]),
  ];
  if (decision.blockers.length > 0) {
    lines.push("a live run would refuse:", ...decision.blockers.map((text) => `  - ${text}`), "");
  }
  if (decision.kind === "dry-run") {
    lines.push(`No model was called. To spend tokens on these trials, add ${SPEND_FLAG}.`);
  }
  return lines.join("\n");
}
