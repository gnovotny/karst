// Dev tool, not a test: a real project service whose Helm runs real Pi against the scripted
// Responses provider (no paid model), for looking at one scripted turn in Chrome.
//
// Usage, from the repository root (`pnpm exec` supplies the NODE_PATH the test fixtures resolve
// native packages through):
//
//   pnpm exec tsx packages/project-service/test/helpers/helm-scenario-launch.ts <scenario> [--hold]
//
// <scenario> is one of `helmScenario`'s names in `helm-scenarios.ts`: saved, refused-then-saved,
// steer, confirmation, drafted. The script prepares the project-service runtime fixture when
// its source changed, builds the real `karst/helm` panel from this checkout, seeds the project,
// starts the service, and prints the URL, the prompt and the release command. It opens nothing.
//
// In Chrome: open the URL, open Helm, start a conversation, and send the printed prompt exactly
// (the provider refuses any other first message). The turn then runs to its final answer.
//
// - `--hold` keeps the final answer back, so the turn stays running (elapsed time, live rows,
//   reload during a run). Release it with `kill -USR2 <pid>`.
// - The steer scenario always holds its first call: send the printed steer text from the
//   composer's Steer while the turn runs, then release with `kill -USR2 <pid>`.
// - Ctrl-C (or `kill <pid>`) stops the service and deletes the project. One scenario runs per
//   launch: the provider answers one scripted turn, so start the script again to repeat it.
//
// The provider's checks (prompt, steer, tool results) print as `provider failure:` lines.

import { fileURLToPath } from "node:url";

const FIXTURE_MODULE = fileURLToPath(
  new URL("../../../karst/scripts/prepare-project-service-test-fixture.mjs", import.meta.url),
);

const [name, ...flags] = process.argv.slice(2);
const hold = flags.includes("--hold");
const scenarios = await import("./helm-scenarios.js");
if (
  name === undefined ||
  !scenarios.isHelmScenarioName(name) ||
  flags.some((flag) => flag !== "--hold")
) {
  console.error(
    `usage: pnpm exec tsx ${process.argv[1]} <${scenarios.HELM_SCENARIO_NAMES.join("|")}> [--hold]`,
  );
  process.exit(2);
}
const scenario = scenarios.helmScenario(name);

const { ensureProjectServiceTestFixture } = (await import(FIXTURE_MODULE)) as {
  ensureProjectServiceTestFixture(): Promise<void>;
};
await ensureProjectServiceTestFixture();

/** Holds waiting for SIGUSR2, oldest first. */
const pending: { readonly label: string; readonly release: () => void }[] = [];
const holdUntilSignal = (label: string) => () =>
  new Promise<void>((release) => {
    pending.push({ label, release });
    console.log(`held: ${label}. Release with: kill -USR2 ${process.pid}`);
  });
process.on("SIGUSR2", () => {
  const next = pending.shift();
  if (next === undefined) console.log("nothing is held");
  else {
    console.log(`released: ${next.label}`);
    next.release();
  }
});

console.log(`starting a project service for the ${name} scenario...`);
const harness = await scenarios.startHelmScenarioService({ helm: true });
let stopping = false;
const stop = async () => {
  if (stopping) return;
  stopping = true;
  for (const held of pending.splice(0)) held.release();
  await harness.close();
  process.exit(0);
};
process.on("SIGINT", () => void stop());
process.on("SIGTERM", () => void stop());

const server = await harness.arm(name, {
  ...(scenario.steer === undefined
    ? {}
    : { steer: holdUntilSignal("the call that takes the steer (send the steer first)") }),
  ...(hold ? { final: holdUntilSignal("the final answer") } : {}),
});

console.log(
  [
    "",
    `Helm scenario ${name} is ready.`,
    `  open:    ${harness.service.browserUrl}`,
    `  prompt:  ${scenario.prompt}`,
    ...(scenario.steer === undefined ? [] : [`  steer:   ${scenario.steer}`]),
    `  release: kill -USR2 ${process.pid}`,
    `  stop:    Ctrl-C or kill ${process.pid}`,
    "",
  ].join("\n"),
);

let reported = 0;
let failed = false;
const watch = setInterval(() => {
  for (const call of server.calls.slice(reported)) {
    const status = call.result.status ?? call.result.outcome;
    console.log(`call ${call.name}: ${typeof status === "string" ? status : "result"}`);
  }
  reported = server.calls.length;
  if (server.failure !== undefined && !failed) {
    failed = true;
    console.log(`provider failure: ${server.failure.message}`);
  }
}, 500);
watch.unref();
