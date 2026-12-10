/**
 * Run one catalog chain step for the generator worker and print its `catalog: PASS|FAIL <name>
 * <ms>ms` line when it exits; exits with its status. The worker's own clock waits while an
 * in-process step blocks its event loop, so a step running beside one is timed here.
 *
 * Usage: `node step-timer.mjs <name> <command> [args...]`.
 */
import { spawn } from "node:child_process";
import { performance } from "node:perf_hooks";

const [name, command, ...args] = process.argv.slice(2);
const started = performance.now();
const report = (code) => {
  console.log(
    `catalog: ${code === 0 ? "PASS" : "FAIL"} ${name} ${(performance.now() - started).toFixed(0)}ms`,
  );
  process.exitCode = code;
};
const child = spawn(command, args, { stdio: "inherit" });
child.once("error", (error) => {
  console.error(error.message);
  report(1);
});
child.once("close", (code) => report(code ?? 1));
