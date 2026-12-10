/**
 * `run FILE --output NEW_DIR`: a scenario against a fresh project, with no model call leaving the
 * machine. README.md in this folder, "Run", states the drivers, the flags and the output folder.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import * as fs from "node:fs/promises";
import { hostname, loadavg } from "node:os";
import { basename, delimiter, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { installPrivateRelease } from "../private-release.mjs";

import { resultsOf } from "./bytes.mjs";
import {
  distinctChecks,
  evaluateChecks,
  exitCodeOf,
  expectEntry,
  refuseUnseen,
} from "./checks.mjs";
import { reportOf, runsTable, summaryOf } from "./report.mjs";
import {
  EXPECT_CHECKS,
  checkScenario,
  unreplayable,
} from "../../packages/project-service/src/replay-responses.ts";
import { callsOf, expectsOf, parseScenario, stepsOf } from "./scenario.mjs";

const REPOSITORY = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

/** Each driver's module, by name. The first is the default (D2). */
const DRIVERS = Object.freeze({ helm: "./drivers/helm.mjs", agent: "./drivers/agent.mjs" });
const USAGE = `usage: node tools/replay/cli.mjs run FILE --output NEW_DIR [--driver helm|agent]
  [--stream] [--chunk-bytes N] [--interval-ms N] [--speed N] [--stop-on-divergence]
  [--expect CHECK[=VALUE]]... [--until TURN.STEP] [--keep]
  [--vary ID=FILE]... [--drop ID]... [--page hidden|stall:MS@ID|cpu:RATE]...
  [--runs N] [--database KIND] [--executor esm|interpreted] [--service source|release|head] [--watch]
  [--headed] [--random-seed N|off] [--spans] [--cpu-profile]`;
const VALUE_FLAGS = [
  "--output",
  "--driver",
  "--chunk-bytes",
  "--interval-ms",
  "--speed",
  "--until",
  "--runs",
  "--database",
  "--executor",
  "--service",
  "--random-seed",
];
const REPEATED_FLAGS = ["--expect", "--vary", "--drop", "--page"];
const BARE_FLAGS = [
  "--stream",
  "--stop-on-divergence",
  "--keep",
  "--watch",
  "--headed",
  "--spans",
  "--cpu-profile",
];

/** The page's `Math.random` seed when `--random-seed` is not given (`helm` only). */
export const DEFAULT_RANDOM_SEED = 1;

/** A `--random-seed` value: an unsigned 32-bit integer, or null for `off`; or a throw. */
export function randomSeedOf(text) {
  if (text === "off") return null;
  const seed = /^\d+$/u.test(text) ? Number(text) : Number.NaN;
  if (!Number.isSafeInteger(seed) || seed > 0xffffffff)
    throw new Error(
      `--random-seed takes an integer from 0 to 4294967295 or off, not ${JSON.stringify(text)}`,
    );
  return seed;
}

/** A `--page` value: `{hidden: true}`, `{stall: {ms, id}}` or `{cpu: rate}`, or a throw. */
export function pageCondition(text) {
  if (text === "hidden") return { hidden: true };
  const stall = /^stall:(\d+)@(.+)$/u.exec(text);
  if (stall !== null && Number(stall[1]) > 0)
    return { stall: { ms: Number(stall[1]), id: stall[2] } };
  const cpu = /^cpu:(\d+(?:\.\d+)?)$/u.exec(text);
  if (cpu !== null && Number(cpu[1]) >= 1) return { cpu: Number(cpu[1]) };
  throw new Error(
    `--page takes hidden, stall:MS@ID (MS > 0) or cpu:RATE (RATE >= 1), not ${JSON.stringify(text)}`,
  );
}

/** `run`'s arguments as options, or a throw naming the first fault. */
export function runOptions(argv) {
  const values = new Map();
  const repeated = new Map(REPEATED_FLAGS.map((flag) => [flag, []]));
  const files = [];
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index];
    if (BARE_FLAGS.includes(argument)) values.set(argument, true);
    else if (VALUE_FLAGS.includes(argument) || REPEATED_FLAGS.includes(argument)) {
      if (index + 1 >= argv.length) throw new Error(`${argument} needs a value\n${USAGE}`);
      const value = argv[++index];
      if (repeated.has(argument)) repeated.get(argument).push(value);
      else values.set(argument, value);
    } else if (argument.startsWith("--")) throw new Error(`unknown flag ${argument}\n${USAGE}`);
    else files.push(argument);
  }
  if (files.length !== 1 || !values.has("--output")) throw new Error(USAGE);
  const driver = values.get("--driver") ?? Object.keys(DRIVERS)[0];
  if (!Object.hasOwn(DRIVERS, driver)) throw new Error(`--driver is helm or agent\n${USAGE}`);
  // The helm driver always streams: Pi streams every call's arguments.
  const stream = driver === "helm" || values.get("--stream") === true;
  const count = (flag, admits) => {
    if (!values.has(flag)) return undefined;
    if (!stream) throw new Error(`${flag} needs --stream with --driver agent`);
    const value = Number(values.get(flag));
    if (!admits(value)) throw new Error(`${flag} takes a ${admits.what}`);
    return value;
  };
  const positive = Object.assign((n) => Number.isSafeInteger(n) && n > 0, {
    what: "positive integer",
  });
  const duration = Object.assign((n) => Number.isFinite(n) && n >= 0, {
    what: "non-negative number",
  });
  const speedFactor = Object.assign((n) => Number.isFinite(n) && n > 0, {
    what: "positive number",
  });
  if (values.has("--speed") && values.has("--interval-ms"))
    throw new Error("--speed scales the recorded pace; --interval-ms replaces it: give one");
  const oneOf = (flag, names, fallback) => {
    const value = values.get(flag) ?? fallback;
    if (value !== undefined && !names.includes(value))
      throw new Error(`${flag} is ${names.join(" or ")}`);
    return value;
  };

  const until = values.get("--until");
  if (until !== undefined && !/^[1-9]\d*\.[1-9]\d*$/u.test(until))
    throw new Error(`--until takes TURN.STEP, such as 1.11, not ${JSON.stringify(until)}`);
  const runs = values.has("--runs") ? Number(values.get("--runs")) : 1;
  if (!positive(runs)) throw new Error("--runs takes a positive integer");
  const keep = values.get("--keep") === true;
  if (keep && runs > 1) throw new Error("--keep keeps one service: it takes no --runs");
  const service = oneOf("--service", ["source", "release", "head"], "source");
  const watch = values.get("--watch") === true;
  if (watch && service !== "source") throw new Error("--watch needs --service source");

  const expect = repeated.get("--expect").map((given) => {
    const text = String(given);
    const entry = expectEntry(text);
    const [name, value] = typeof entry === "string" ? [entry, null] : Object.entries(entry)[0];
    if (!Object.hasOwn(EXPECT_CHECKS, name))
      throw new Error(
        `--expect ${text}: the check is one of ${Object.keys(EXPECT_CHECKS).join(", ")}`,
      );
    const form = EXPECT_CHECKS[name];
    if (form === null ? value !== null : value === null || !form.test(value))
      throw new Error(
        form === null
          ? `--expect ${text}: ${String(name)} takes no value`
          : `--expect ${text}: ${String(name)} takes a value matching ${String(form)}`,
      );
    return entry;
  });
  const vary = repeated.get("--vary").map((text) => {
    const at = text.indexOf("=");
    if (at <= 0 || at === text.length - 1) throw new Error("--vary takes ID=FILE");
    return { id: text.slice(0, at), file: resolve(text.slice(at + 1)) };
  });
  const drop = repeated.get("--drop");
  const page = {};
  for (const text of repeated.get("--page")) {
    const condition = pageCondition(text);
    const [kind] = Object.keys(condition);
    if (kind in page) throw new Error(`--page ${kind} is given twice`);
    Object.assign(page, condition);
  }
  if (Object.keys(page).length > 0 && driver !== "helm")
    throw new Error("--page needs --driver helm: the agent driver opens no page");
  const headed = values.get("--headed") === true;
  if (headed && driver !== "helm")
    throw new Error("--headed needs --driver helm: the agent driver opens no page");
  if (headed && runs > 1) throw new Error("--headed keeps one window: it takes no --runs");
  if (values.has("--random-seed") && driver !== "helm")
    throw new Error("--random-seed needs --driver helm: the agent driver opens no page");
  const randomSeed = values.has("--random-seed")
    ? randomSeedOf(values.get("--random-seed"))
    : DEFAULT_RANDOM_SEED;

  return {
    file: files[0],
    output: resolve(values.get("--output")),
    driver,
    stream,
    chunkBytes: count("--chunk-bytes", positive) ?? 4,
    intervalMs: count("--interval-ms", duration),
    speed: count("--speed", speedFactor),
    stopOnDivergence: values.get("--stop-on-divergence") === true,
    expect,
    ...(until === undefined ? {} : { until }),
    keep,
    vary,
    drop,
    page,
    runs,
    ...(values.has("--database") ? { database: values.get("--database") } : {}),
    ...(values.has("--executor")
      ? { executor: oneOf("--executor", ["esm", "interpreted"], undefined) }
      : {}),
    service,
    watch,
    headed,
    ...(driver === "helm" ? { randomSeed } : {}),
    ...(values.get("--spans") === true || values.get("--cpu-profile") === true
      ? { profile: { cpu: values.get("--cpu-profile") === true } }
      : {}),
  };
}

/**
 * The scenario a control run drives, and the ids it drops: each `vary` `{id, args}` replaces that
 * call's `arguments` (its `recorded` stays, so it normally diverges); each `drop` id is left out of
 * what is sent (`servePlan`), its message's other calls kept. Throws for an unknown or repeated id,
 * arguments that are not an object, or a result the scenario check refuses.
 */
export function controlOf(scenario, { vary = [], drop = [] }) {
  const ids = new Set(callsOf(scenario).map(({ call }) => call.id));
  const named = [...vary.map(({ id }) => id), ...drop];
  for (const id of named)
    if (!ids.has(id))
      throw new Error(`--vary and --drop name calls of the scenario; ${id} is none`);
  if (new Set(named).size !== named.length)
    throw new Error("--vary and --drop name each call at most once");
  const varied = new Map(vary.map(({ id, args }) => [id, args]));
  for (const [id, args] of varied)
    if (args === null || typeof args !== "object" || Array.isArray(args))
      throw new Error(`--vary ${id}: the file must hold one JSON object, the call's arguments`);
  const copy = structuredClone(scenario);
  for (const turn of copy.turns)
    for (const message of turn.messages)
      for (const call of message.calls ?? [])
        if (varied.has(call.id)) {
          delete call.fixedBytes;
          call.arguments = varied.get(call.id);
        }
  return { scenario: checkScenario(copy), dropped: new Set(drop) };
}

/** The scenario call id `--until TURN.STEP` names, or a throw. */
export function untilId(scenario, until) {
  const [turn, step] = until.split(".").map(Number);
  const found = callsOf(scenario).find((entry) => entry.turn === turn && entry.step === step);
  if (found === undefined) throw new Error(`--until ${until}: the scenario has no call there`);
  return found.call.id;
}

/** Path, bytes and lines of every file under `project/src`, sorted by path. */
async function modulesOf(project) {
  const modules = [];
  const src = join(project, "src");
  if (!existsSync(src)) return modules;
  for (const entry of await fs.readdir(src, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const text = await fs.readFile(join(entry.parentPath, entry.name), "utf8");
    modules.push({
      path: relative(project, join(entry.parentPath, entry.name)),
      bytes: Buffer.byteLength(text),
      lines: text.split("\n").length - (text.endsWith("\n") ? 1 : 0),
    });
  }
  return modules.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/** The installed `karst`'s version, or a throw saying `--service release` needs one. */
function installedKarst() {
  try {
    return execFileSync("karst", ["create", "--version"], {
      encoding: "utf8",
      timeout: 30_000,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    throw new Error(
      "--service release or head needs a karst on PATH (pnpm release:local installs this checkout's); none answered `karst create --version`",
    );
  }
}

/**
 * Everything `run` settles before a start: the scenario with `--database`, `--vary` and the
 * `--expect` checks applied, the dropped ids, the `--until` and stall call ids, and the installed
 * release for `--service release`. Throws for any fault.
 */
function prepare(options, text) {
  const parsed = parseScenario(text);
  const extended = checkScenario({
    ...parsed,
    start: {
      ...parsed.start,
      ...(options.database === undefined ? {} : { database: options.database }),
    },
    ...(parsed.expect === undefined && options.expect.length === 0
      ? {}
      : { expect: [...(parsed.expect ?? []), ...options.expect] }),
  });
  const vary = options.vary.map(({ id, file }) => {
    let args;
    try {
      args = JSON.parse(readFileSync(file, "utf8"));
    } catch (error) {
      throw new Error(`--vary ${id}: ${file} is not JSON: ${String(error.message)}`);
    }
    return { id, file, args };
  });
  const { scenario, dropped } = controlOf(extended, { vary, drop: options.drop });
  const expects = distinctChecks(expectsOf(scenario));
  refuseUnseen(expects, options.driver, scenario.start.database);
  /** Why call `id` is never sent: dropped, or an argument a service minted (`unreplayable`). */
  const unsent = (id) => {
    if (dropped.has(id)) return "which --drop leaves out";
    const { call } = callsOf(scenario).find((entry) => entry.call.id === id);
    return "arguments" in call && unreplayable(call.tool, call.arguments, call.translate).length > 0
      ? "which is unreplayable and never sent"
      : undefined;
  };
  const until = options.until === undefined ? undefined : untilId(scenario, options.until);
  if (until !== undefined && unsent(until) !== undefined)
    throw new Error(`--until ${options.until} names ${until}, ${unsent(until)}`);
  const stall = options.page.stall;
  if (stall !== undefined) {
    if (!callsOf(scenario).some(({ call }) => call.id === stall.id))
      throw new Error(
        `--page stall:${String(stall.ms)}@${stall.id}: the scenario has no call ${stall.id}`,
      );
    if (unsent(stall.id) !== undefined)
      throw new Error(`--page stall names ${stall.id}, ${unsent(stall.id)}`);
  }
  return {
    scenario,
    dropped,
    expects,
    until,
    control: {
      ...(vary.length === 0 ? {} : { varied: vary.map(({ id, file }) => ({ id, file })) }),
      ...(dropped.size === 0 ? {} : { dropped: [...dropped] }),
    },
    ...(options.service === "source" ? {} : { release: installedKarst() }),
  };
}

/** One run into `output`; resolves to its report and exit code (1 for an error or a failed check). */
async function runOnce(options, prepared, text, output, number) {
  const { scenario, dropped, expects, until, control } = prepared;
  const { drive } = await import(DRIVERS[options.driver]);
  const loadBefore = loadavg();
  await fs.mkdir(output, { recursive: true });
  const driven = await drive({
    scenario,
    output,
    options: { ...options, dropped, ...(until === undefined ? {} : { untilId: until }) },
  });
  const loadAfter = loadavg();

  const git = (...args) =>
    execFileSync("git", args, { cwd: REPOSITORY, encoding: "utf8" }).trimEnd();
  const round = (averages) => averages.map((n) => Number(n.toFixed(2)));
  const { until: reached, ...driverHead } = driven.head ?? {};
  const report = reportOf(
    {
      scenario: basename(options.file, ".json"),
      scenarioDigest: `sha256:${createHash("sha256").update(text).digest("hex")}`,
      driver: options.driver,
      stream: options.stream,
      commit: git("rev-parse", "HEAD"),
      dirty: git("status", "--porcelain", "--untracked-files=no") !== "",
      host: hostname(),
      load: { before: round(loadBefore), after: round(loadAfter) },
      steps: stepsOf(scenario),
      service: options.service,
      ...(prepared.release === undefined ? {} : { release: prepared.release }),
      watch: options.watch,
      ...(options.headed ? { headed: true } : {}),
      ...(options.profile === undefined ? {} : { profile: options.profile }),
      ...(scenario.start.database === undefined ? {} : { database: scenario.start.database }),
      ...(options.executor === undefined ? {} : { executor: options.executor }),
      ...(options.runs > 1 ? { run: number, runs: options.runs } : {}),
      ...(Object.keys(control).length === 0 ? {} : { control }),
      ...driverHead,
      ...(until === undefined ? {} : { until: { id: until, reached: reached === until } }),
      ...(driven.stopped === undefined ? {} : { stopped: driven.stopped }),
      ...(driven.error === undefined ? {} : { error: driven.error }),
    },
    driven.rows,
    resultsOf(scenario, driven.measured),
  );
  report.expect = evaluateChecks(expects, report);
  const json = (value) => `${JSON.stringify(value, null, 2)}\n`;
  await fs.writeFile(join(output, "report.json"), json(report));
  await fs.writeFile(join(output, "modules.json"), json(await modulesOf(join(output, "project"))));
  if (driven.nodes !== undefined)
    await fs.writeFile(join(output, "nodes.json"), json(driven.nodes));
  const summary = summaryOf(report, options.file);
  await fs.writeFile(join(output, "summary.txt"), summary);
  process.stdout.write(`${summary}${join(output, "report.json")}\n`);
  return { report, code: exitCodeOf(report) };
}

/**
 * Runs `run` on `argv`; resolves to the exit code: 0, or 1 when a run ended early (its `error` is
 * in the report) or an `expect` check failed. A usage fault, a scenario or check a driver refuses,
 * and an existing output folder throw before anything starts. With `--runs`, a run that throws is
 * a row of the runs table with its error, and the later runs go on.
 */
export async function main(argv) {
  const options = runOptions(argv);
  const text = readFileSync(options.file, "utf8");
  // Every `karst` this run starts (create, start, the version check) is HEAD's release.
  if (options.service === "head")
    process.env.PATH = `${(await installPrivateRelease()).bin}${delimiter}${process.env.PATH ?? ""}`;
  const prepared = prepare(options, text);
  const { output } = options;
  if (existsSync(output)) throw new Error("--output names a new directory");
  const { check } = await import(DRIVERS[options.driver]);
  check?.(prepared.scenario, prepared.dropped);

  if (options.runs === 1) return (await runOnce(options, prepared, text, output, 1)).code;
  const reports = [];
  let code = 0;
  for (let number = 1; number <= options.runs; number++) {
    try {
      const run = await runOnce(
        options,
        prepared,
        text,
        join(output, `run-${String(number)}`),
        number,
      );
      reports.push(run.report);
      code = Math.max(code, run.code);
    } catch (error) {
      process.stderr.write(
        `replay: run ${String(number)} failed: ${String(error?.stack ?? error)}\n`,
      );
      reports.push({ run: number, error: String(error?.message ?? error) });
      code = Math.max(code, 1);
    }
  }
  const lines = runsTable(reports);
  await fs.writeFile(join(output, "runs.txt"), `${lines.join("\n")}\n`);
  process.stdout.write(`\n${lines.join("\n")}\n`);
  return code;
}
