/**
 * Pure package/CI wiring contract for the script self-test lane.
 *
 * Kept outside lint-test-gates.mjs because that executable imports the TypeScript-backed production
 * closure analyzer. The fail-closed runner bootstrap tests this function and should not pay for an
 * unrelated analyzer merely to inspect plain package/workflow data.
 */

const SCRIPT_TEST_COMMAND =
  'node scripts/run-script-tests.test.mjs; script_bootstrap_status=$?; node scripts/run-script-tests.mjs --after-bootstrap; script_runner_status=$?; [ "$script_bootstrap_status" -eq 0 ] && [ "$script_runner_status" -eq 0 ]';
const SCRIPT_TEST_CI_COMMAND = "pnpm test:scripts";
const SELF_TEST_OWNED_LIVE_GATES = new Map([
  ["node scripts/gen-guidance.mjs --check", "scripts/gen-guidance.test.mjs"],
]);

export function checkScriptTestLane({ rootPackage, workflow, scriptTests }) {
  const failures = [];
  if (scriptTests.length === 0) {
    failures.push("script self-test inventory is empty; an empty runner must not report green.");
  }
  const outOfScopeTests = scriptTests.filter(
    (file) => !/^(?:scripts\/[^/]+|(?:tools|deploy)\/.+)\.test\.mjs$/.test(file),
  );
  if (outOfScopeTests.length > 0) {
    failures.push(
      `script self-test inventory contains paths outside \`scripts/*.test.mjs\`, \`tools/**/*.test.mjs\` and \`deploy/**/*.test.mjs\`: ` +
        outOfScopeTests.join(", "),
    );
  }

  const packageCommand = rootPackage.scripts?.["test:scripts"];
  if (packageCommand === undefined) {
    failures.push(
      "root package has no `test:scripts` command, so executable checker tests are unobserved.",
    );
  } else if (packageCommand === "node scripts/run-script-tests.mjs") {
    failures.push(
      "root package `test:scripts` must bootstrap the runner self-test before trusting dynamic discovery.",
    );
  } else if (packageCommand !== SCRIPT_TEST_COMMAND) {
    failures.push(
      `root package \`test:scripts\` must use the canonical runner \`${SCRIPT_TEST_COMMAND}\`; ` +
        `found \`${packageCommand}\`.`,
    );
  }

  const checksJob = workflow.jobs?.checks ?? {};
  const checksSteps = checksJob.steps ?? [];
  const checksCommands = checksSteps.map((step) => String(step.run ?? "").trim());
  const scriptTestSet = new Set(scriptTests);
  for (const [command, owner] of SELF_TEST_OWNED_LIVE_GATES) {
    if (!scriptTestSet.has(owner)) {
      failures.push(
        `script self-test inventory must include \`${owner}\`; it owns the live \`${command}\` gate.`,
      );
    }
    if (checksCommands.includes(command)) {
      failures.push(
        `CI command \`${command}\` is already owned by \`${owner}\`; running it as a separate ` +
          "`checks` step duplicates live gate work.",
      );
    }
  }
  for (const command of checksCommands) {
    const match = /^node (scripts\/[^/\s]+\.test\.mjs)$/.exec(command);
    if (match && scriptTestSet.has(match[1])) {
      failures.push(
        `CI command \`${command}\` duplicates \`pnpm test:scripts\`, which already discovers ` +
          `\`${match[1]}\`.`,
      );
    }
  }
  const invocationCount = checksSteps.filter(
    (step) => String(step.run ?? "").trim() === SCRIPT_TEST_CI_COMMAND,
  ).length;
  if (invocationCount !== 1) {
    failures.push(
      `CI job \`checks\` must invoke \`${SCRIPT_TEST_CI_COMMAND}\` exactly once; ` +
        `found ${invocationCount}.`,
    );
  } else {
    const step = checksSteps.find(
      (candidate) => String(candidate.run ?? "").trim() === SCRIPT_TEST_CI_COMMAND,
    );
    if (step["continue-on-error"] !== undefined && step["continue-on-error"] !== false) {
      failures.push(
        `CI job \`checks\` step \`${SCRIPT_TEST_CI_COMMAND}\` must gate the job; ` +
          "`continue-on-error` must be absent or false.",
      );
    }
    // `always()` only widens when the step runs: it still runs after an earlier red step.
    if (
      step.if !== undefined &&
      !/^(?:\$\{\{\s*)?always\(\)(?:\s*\}\})?$/u.test(String(step.if).trim())
    ) {
      failures.push(
        `CI job \`checks\` step \`${SCRIPT_TEST_CI_COMMAND}\` must be unconditional; ` +
          "`if` must be absent or `always()`.",
      );
    }
    if (step["working-directory"] !== undefined) {
      failures.push(
        `CI job \`checks\` step \`${SCRIPT_TEST_CI_COMMAND}\` must run from the repository root; ` +
          "`working-directory` must be absent.",
      );
    }
  }
  if (checksJob["continue-on-error"] !== undefined && checksJob["continue-on-error"] !== false) {
    failures.push(
      "CI `checks` job must gate the workflow; job-level `continue-on-error` must be absent or false.",
    );
  }
  if (checksJob.if !== undefined) {
    failures.push("CI `checks` job must be unconditional; job-level `if` must be absent.");
  }
  if (checksJob.defaults?.run?.["working-directory"] !== undefined) {
    failures.push(
      "CI `checks` job must run commands from the repository root; job-level default `working-directory` must be absent.",
    );
  }
  if (workflow.defaults?.run?.["working-directory"] !== undefined) {
    failures.push(
      "CI workflow must run the `checks` job from the repository root; workflow-level default `working-directory` must be absent.",
    );
  }

  return failures;
}
