/**
 * The scenario file of a replay: what `extract` writes, what a person writes by hand, and what
 * `run` reads. README.md in this folder states the format; `checkScenario`, in the replay core
 * (`packages/project-service/src/replay-responses.ts`), checks it.
 */
import { withRetiredCodes } from "../../packages/chat/src/replay.ts";
import { checkScenario } from "../../packages/project-service/src/replay-responses.ts";

const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

/** The id `extract` gives the call at 1-based `turn` and `step`, its place among the turn's calls. */
export const callId = (turn, step) => `t${String(turn)}.s${String(step)}`;

/** The scenario in `text`, or a throw naming its first fault. */
export const parseScenario = (text) => checkScenario(JSON.parse(text));

/** The checks of `expect`, each as `{check, value}`; `value` is null for a bare name. */
export const expectsOf = (scenario) =>
  (scenario.expect ?? []).map((entry) =>
    isRecord(entry)
      ? { check: Object.keys(entry)[0], value: Object.values(entry)[0] }
      : { check: entry, value: null },
  );

/**
 * Every call in order, each with its place: `turn` and `step` (1-based; the step counts the turn's
 * calls, so `turn.step` is the address `--until` takes), and `message`, the 1-based position of
 * its assistant message among the scenario's messages. A message is one model step.
 */
export function callsOf(scenario) {
  const calls = [];
  let message = 0;
  scenario.turns.forEach((turn, turnIndex) => {
    let step = 0;
    for (const entry of turn.messages) {
      message += 1;
      for (const call of entry.calls ?? []) {
        step += 1;
        calls.push({ turn: turnIndex + 1, step, message, call });
      }
    }
  });
  return calls;
}

/** How many model steps the scenario has: its assistant messages. */
export const stepsOf = (scenario) =>
  scenario.turns.reduce((sum, turn) => sum + turn.messages.length, 0);

let registry;
/**
 * `scenario` as a run compares it: each call's `recorded` with the codes today's Karst no longer
 * defines marked `retired` (`withRetiredCodes`), as the service marks its replay view for Helm.
 * For comparison only: a scenario file never holds `retired`, so the run writes `scenario`.
 */
export async function comparedScenario(scenario) {
  registry ??= import("tsx/esm/api").then(({ tsImport }) =>
    tsImport("../../packages/authoring-surface/src/final-authoring-surface.ts", import.meta.url),
  );
  const { registeredDiagnosticGuide } = await registry;
  const registered = (code) => registeredDiagnosticGuide(code) !== undefined;
  return {
    ...scenario,
    turns: scenario.turns.map((turn) => ({
      ...turn,
      messages: turn.messages.map((message) =>
        message.calls === undefined
          ? message
          : {
              ...message,
              calls: message.calls.map((call) =>
                call.recorded === undefined
                  ? call
                  : { ...call, recorded: withRetiredCodes(call.recorded, registered) },
              ),
            },
      ),
    })),
  };
}
