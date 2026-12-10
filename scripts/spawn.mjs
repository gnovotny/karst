#!/usr/bin/env node
import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { access, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..");
const SOURCE_CLI = join(REPO, "tools", "karst-source.mjs");
/** The curated replays (`deploy/karstbox/replays/<name>.json`) a `--replay` name selects. */
const REPLAYS = join(REPO, "deploy", "karstbox", "replays");
const USAGE =
  "usage: pnpm spawn [--source [--watch]] [--example <name> | --replay <name|path|project> [--bash-as-source] [--speed N] [--stop-on-divergence] | --from-backup <backup.zip>] [--executor=esm|interpreted] [--no-credentials] [<prompt>...]";
const NAME = /^[a-z0-9][a-z0-9-]*$/u;
const RELEASE_VERSION = /^0\.0\.0-dev\.g[0-9a-f]{40}$/u;
const FULL_COMMIT = /^[0-9a-f]{40}$/u;

function exec(command, args, options = {}) {
  return new Promise((resolveExec, rejectExec) => {
    execFile(
      command,
      args,
      {
        cwd: REPO,
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
        ...options,
      },
      (error, stdout, stderr) => {
        if (error !== null) {
          rejectExec(
            new Error(
              `${command} ${args.join(" ")} failed: ${(stderr || stdout || error.message).trim()}`,
              { cause: error },
            ),
          );
          return;
        }
        resolveExec({ stdout, stderr });
      },
    );
  });
}

function startForeground(command, args, options = {}) {
  const child = spawn(command, args, { cwd: REPO, stdio: "inherit", ...options });
  const wait = new Promise((resolveRun, rejectRun) => {
    child.once("error", rejectRun);
    child.once("exit", (code, signal) => resolveRun({ code, signal }));
  });
  return Object.freeze({ command, args: Object.freeze([...args]), wait });
}

async function runForeground(command, args, options = {}) {
  const result = await startForeground(command, args, options).wait;
  if (result.code !== 0) {
    throw new Error(
      `${command} ${args.join(" ")} exited with ${result.code ?? result.signal ?? "unknown status"}`,
    );
  }
}

function herdrResult(stdout, command) {
  let message;
  try {
    message = JSON.parse(stdout);
  } catch (error) {
    throw new Error(`herdr ${command} returned invalid JSON`, { cause: error });
  }
  if (
    message === null ||
    typeof message !== "object" ||
    message.result === null ||
    typeof message.result !== "object"
  ) {
    throw new Error(`herdr ${command} returned no result`);
  }
  return message.result;
}

async function herdrApp(args) {
  const { stdout } = await exec("herdr-app", args);
  let message;
  try {
    message = JSON.parse(stdout);
  } catch (error) {
    throw new Error(`herdr-app ${args.join(" ")} returned invalid JSON`, { cause: error });
  }
  if (message === null || typeof message !== "object") {
    throw new Error(`herdr-app ${args.join(" ")} returned no result`);
  }
  return message;
}

export function expectedReleaseVersion(head) {
  if (!FULL_COMMIT.test(head)) throw new Error(`HEAD is not a full lowercase commit: ${head}`);
  return `0.0.0-dev.g${head}`;
}

/** The installed release's `karst create --version`, or undefined when none answers a release version. */
export async function installedReleaseVersion() {
  try {
    const version = (await exec("karst", ["create", "--version"])).stdout.trim();
    return RELEASE_VERSION.test(version) ? version : undefined;
  } catch {
    return undefined;
  }
}

export function generatedProjectName(now = new Date(), suffix = randomBytes(3).toString("hex")) {
  const timestamp = now
    .toISOString()
    .replace(/[-:]/gu, "")
    .replace(/\.\d{3}Z$/u, "z")
    .toLowerCase();
  if (!/^[0-9a-f]{6}$/u.test(suffix))
    throw new Error("project suffix must be six lowercase hex digits");
  return `karst-${timestamp}-${suffix}`;
}

export function projectCreateArguments(path, example) {
  return ["create", path, ...(example === undefined ? [] : ["--example", example])];
}

/** The installed release's restore of a karstbox backup into `path` (`karst create --from-backup`). */
export function backupCreateArguments(path, archive) {
  return ["create", path, "--from-backup", archive];
}

/** Refuses when `archive` is not a file, so a mistyped path fails before a release install. */
export async function checkBackupFile(archive) {
  let found;
  try {
    found = await stat(archive);
  } catch (error) {
    throw new Error(`--from-backup: cannot read ${archive}: ${error.message}`, { cause: error });
  }
  if (!found.isFile()) throw new Error(`--from-backup: ${archive} is not a file`);
}

export async function setProjectExecutor(path, executor) {
  const configPath = join(path, "karst.config.json");
  const config = JSON.parse(await readFile(configPath, "utf8"));
  config.execution = {
    ...config.execution,
    defaultExecutor: executor === "interpreted" ? "interpreter" : "esm",
  };
  await writeFile(configPath, `${JSON.stringify(config, null, 2)}\n`);
}

/**
 * Write a starter's files and `public/` assets for the source CLI, which takes `karst` and the
 * release packages from the checkout's runtime. A starter with its own packages gets a
 * `package.json` naming only those, and they are installed in the project
 * (`installSourceProjectPackages`; `install: false` leaves that to the caller); any other starter
 * gets no manifest or package-manager file, and nothing is installed.
 */
export async function writeSourceProject(path, example, { install = true } = {}) {
  await exec(process.execPath, [
    "--import",
    "tsx",
    "--input-type=module",
    "--eval",
    `import { mkdir, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { DEFAULT_STARTER, readStarter, startersDirectory } from "./packages/catalog/src/starters.ts";
import { embeddedTemplate, exampleStarters, packageManagerPolicy, templateEntries } from "./packages/cli/src/create-templates.ts";
import { installSourceProjectPackages } from "./packages/karst/scripts/source-project-packages.mjs";
const [root, example, install] = process.argv.slice(1);
const starter = example === "" ? DEFAULT_STARTER : example;
if (!exampleStarters().includes(starter)) {
  throw new Error(\`unknown example \${JSON.stringify(starter)}; available examples: \${exampleStarters().join(", ")}\`);
}
const installOnly = new Set(["package.json", ...packageManagerPolicy("pnpm", undefined, []).map((entry) => entry.path)]);
const template = embeddedTemplate(basename(root), "0.0.0", "pnpm", "0.0.0", undefined, [], true, starter);
// The files and \`public/\` assets \`karst create\` writes, less its manifest and package-manager files.
for (const entry of templateEntries(template)) {
  if (installOnly.has(entry.path)) continue;
  await mkdir(dirname(join(root, entry.path)), { recursive: true });
  await writeFile(join(root, entry.path), entry.bytes, { flag: "wx" });
}
const { dependencies } = readStarter(starter, startersDirectory());
if (Object.keys(dependencies).length > 0) {
  const manifest = { name: basename(root), version: "0.0.0", private: true, type: "module", dependencies };
  await writeFile(join(root, "package.json"), \`\${JSON.stringify(manifest, null, 2)}\\n\`, { flag: "wx" });
  if (install === "install") await installSourceProjectPackages(root);
}`,
    path,
    example ?? "",
    install ? "install" : "no-install",
  ]).catch((error) => {
    // The failed command line carries the whole script; report the script's own reason instead.
    const reason = /^Error: (.+)$/mu.exec(error.message)?.[1];
    throw reason === undefined ? error : new Error(reason, { cause: error });
  });
}

/**
 * `--replay`'s scenario: the curated replay `<value>.json` in `replays` when `value` is a name and
 * that file exists, else the scenario file at `value` from `cwd`, or, when `value` is a project
 * folder, its finished run extracted in memory as `tools/replay/cli.mjs extract` would write it,
 * from its first chat, with `extract` the options of `checkedScenarioOf` (`warn` also gets a note
 * naming the chats that do not replay). `extract.bashAsSource` needs a project folder.
 * Checked as the replay core checks it, so a bad scenario refuses before any project exists.
 */
export async function readReplayScenario(value, cwd, replays = REPLAYS, extract = {}) {
  const curated = join(replays, `${value}.json`);
  let path = resolve(cwd, value);
  if (NAME.test(value)) {
    try {
      if ((await stat(curated)).isFile()) path = curated;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  let scenario;
  if (
    await stat(path).then(
      (found) => found.isDirectory(),
      () => false,
    )
  ) {
    const { checkedScenarioOf } = await import("../tools/replay/extract.mjs");
    const { conversationsOf, readConversation } = await import("../tools/replay/finished-run.mjs");
    // A scenario starts from revision 0, so only the project's first chat that holds a prompt
    // replays: a later one would meet a project without the earlier chats' edits and rows. A chat
    // opened and never sent is skipped.
    const [first, ...later] = conversationsOf(path).filter(
      ({ file }) => readConversation(path, file).turns.length > 0,
    );
    if (later.length > 0)
      extract.warn?.(
        `replaying the first of ${String(later.length + 1)} chats (${first.file}); a replay starts from the project's first revision, so later chats do not replay`,
      );
    try {
      scenario = await checkedScenarioOf(path, { ...extract, conversation: first?.file });
    } catch (error) {
      throw new Error(`--replay ${value}: ${error.message}`, { cause: error });
    }
  } else {
    if (extract.bashAsSource === true)
      throw new Error(
        `--replay ${value}: --bash-as-source rewrites a finished run, so it needs a project folder`,
      );
    let text;
    try {
      text = await readFile(path, "utf8");
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      throw new Error(
        `--replay ${value}: no scenario file ${path}${NAME.test(value) ? ` and no curated replay ${curated}` : ""}`,
        { cause: error },
      );
    }
    try {
      scenario = JSON.parse(text);
    } catch (error) {
      throw new Error(`--replay ${value}: ${path} is not JSON: ${error.message}`, { cause: error });
    }
  }
  const { checkScenario, unservable } =
    await import("../packages/project-service/src/replay-responses.ts");
  try {
    checkScenario(scenario);
  } catch (error) {
    throw new Error(`--replay ${value}: ${path}: ${error.message}`, { cause: error });
  }
  // A call the core cannot serve (a `$result` it cannot resolve, `fixedBytes`) refuses here too:
  // the service would refuse the replay file at its start.
  const [refused] = unservable(scenario);
  if (refused !== undefined)
    throw new Error(
      `--replay ${value}: ${path}: call ${refused.id} cannot be served: ${refused.reason}`,
    );
  return Object.freeze({ path, scenario });
}

/**
 * A replay project's replay file, written once before its first start:
 * `.karst/state/replay.json`, the scenario and its `options` (spawn's `--speed` and divergence choice;
 * the replay tool's `helm` driver passes its flags), which makes the service serve `karst-replay`. Helm opens the
 * project's first chat on it (replay mode).
 */
export async function writeReplayFiles(projectPath, scenario, options = {}) {
  const state = join(projectPath, ".karst", "state");
  await mkdir(state, { recursive: true, mode: 0o700 });
  await writeFile(
    join(state, "replay.json"),
    `${JSON.stringify({ scenario, options }, null, 2)}\n`,
    { mode: 0o600, flag: "wx" },
  );
}

export function herdrSplitArguments(paneId, path) {
  return ["pane", "split", paneId, "--direction", "right", "--cwd", path, "--no-focus"];
}

/** The Herdr app space and pane that show `terminal`, from a `herdr-app ls` listing. */
export function herdrTerminalPlace(listing, terminal) {
  for (const space of listing.spaces ?? []) {
    for (const tab of space.tabs ?? []) {
      for (const entry of tab.terminals ?? []) {
        if (entry.terminal === terminal && typeof entry.pane === "string") {
          return Object.freeze({ spaceId: space.id, paneId: entry.pane });
        }
      }
    }
  }
  throw new Error(`Herdr shows no pane for terminal ${terminal}`);
}

export function shellWord(value) {
  return `'${String(value).replaceAll("'", `'"'"'`)}'`;
}

/** The `karst` to run: the installed release, or this checkout's CLI by its path, run from source. */
export function karstCommand(source = false) {
  return source ? SOURCE_CLI : "karst";
}

/** `watch` runs the source CLI's `start --watch`: Helm and catalog edits reach the page (live-reload plan). */
export function devArguments(browserPort, watch = false) {
  return ["start", ...(watch ? ["--watch"] : []), "--port", String(browserPort)];
}

function karstShellWord(source) {
  return source ? shellWord(SOURCE_CLI) : "karst";
}

/**
 * `karst start`'s environment edits when no saved credential may reach Helm: Pi reads an empty
 * agent directory instead of `~/.pi/agent`, and every Pi provider variable set in `env` is unset.
 * `provider` is the service's Pi provider allowance (`PI_PROVIDER_ENVIRONMENT`).
 */
export function credentialFreeEnvironment(env, provider, agentDirectory) {
  const unset = Object.keys(env)
    .filter(
      (name) =>
        provider.names.includes(name) ||
        provider.prefixes.some((prefix) => name.startsWith(prefix)),
    )
    .toSorted();
  return Object.freeze({ unset, set: Object.freeze({ PI_CODING_AGENT_DIR: agentDirectory }) });
}

function environmentShellPrefix(edits) {
  if (edits === undefined) return "";
  const unset = edits.unset.flatMap((name) => ["-u", name]);
  const set = Object.entries(edits.set).map(([name, value]) => `${name}=${shellWord(value)}`);
  return `env ${[...unset, ...set].join(" ")} `;
}

export function devShellCommand(browserPort, source = false, watch = false, environment) {
  return `${environmentShellPrefix(environment)}${karstShellWord(source)} ${devArguments(browserPort, watch).join(" ")}`;
}

export function agentShellCommand(initialPrompt, source = false) {
  const karst = karstShellWord(source);
  return initialPrompt === undefined
    ? `${karst} agent`
    : `${karst} agent ${shellWord(initialPrompt)}`;
}

/** Once start listens, `send` types `command` into `target`: a Herdr pane or a Herdr app terminal. */
export async function runAgentWhenReady(
  controlSocketPath,
  target,
  command,
  send,
  timeoutMs = 300_000,
) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    let ready = false;
    try {
      ready = (await stat(controlSocketPath)).isSocket();
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    if (ready) {
      await send(target, command);
      return;
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 200));
  }
  throw new Error(`karst start did not become ready: ${controlSocketPath}`);
}

/**
 * Once the shell in Herdr app terminal `terminal` is back at its prompt (it is its own foreground
 * process), `send` types `command` into it, so the shell runs it and keeps it in its history.
 */
export async function typeWhenShellIdle(terminal, command, readTerminal, send, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const { pid, foreground } = await readTerminal(terminal);
    if (foreground?.pid === pid) {
      await send(terminal, command);
      return;
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 200));
  }
  throw new Error(`terminal ${terminal} did not return to its shell prompt`);
}

export async function projectControlSocketPath(projectPath) {
  // Use the service's planner instead of reproducing its compact-address rules in this script.
  const { stdout } = await exec(process.execPath, [
    "--import",
    "tsx",
    "--input-type=module",
    "--eval",
    `import { realpath } from "node:fs/promises";
import { join } from "node:path";
import { projectIpcPaths } from "./packages/project-service/src/project-ipc-paths.ts";
const root = await realpath(process.argv[1]);
process.stdout.write(projectIpcPaths({ root, karstDirectory: join(root, ".karst") }).controlSocketPath);`,
    projectPath,
  ]);
  return stdout;
}

async function piProviderEnvironment() {
  const { stdout } = await exec(process.execPath, [
    "--import",
    "tsx",
    "--input-type=module",
    "--eval",
    `import { PI_PROVIDER_ENVIRONMENT } from "./packages/project-service/src/agent-provider-capabilities.ts";
process.stdout.write(JSON.stringify(PI_PROVIDER_ENVIRONMENT));`,
  ]);
  return JSON.parse(stdout);
}

export function initialPromptFromArguments(args) {
  if (args.length === 0) return undefined;
  const prompt = args.join(" ");
  if (prompt.trim() === "" || prompt.startsWith("-") || prompt.includes("\0")) {
    throw new Error(`${USAGE}; the prompt must be non-empty and not start with '-'`);
  }
  return prompt;
}

/**
 * Leading options select the variant; the rest is the agent's prompt. `--from-backup`'s archive is
 * resolved from `cwd`, the caller's directory (pnpm runs the script from the checkout).
 */
export function spawnArguments(args, cwd = process.env.INIT_CWD ?? process.cwd()) {
  let source = false;
  let watch = false;
  let example;
  let executor;
  let noCredentials = false;
  let replay;
  let bashAsSource = false;
  let speed;
  let stopOnDivergence = false;
  let fromBackup;
  let index = 0;
  for (; index < args.length; index += 1) {
    if (args[index] === "--source") source = true;
    else if (args[index] === "--no-credentials") noCredentials = true;
    else if (args[index] === "--watch") watch = true;
    else if (args[index] === "--example" && NAME.test(args[index + 1] ?? ""))
      example = args[++index];
    else if (args[index] === "--replay") {
      replay = args[++index];
      if (replay === undefined || replay === "" || replay.startsWith("-"))
        throw new Error(`${USAGE}; --replay needs a replay name, a scenario path or a project`);
    } else if (args[index] === "--bash-as-source") bashAsSource = true;
    else if (args[index] === "--stop-on-divergence") stopOnDivergence = true;
    else if (args[index] === "--speed") {
      speed = Number(args[++index]);
      if (!(Number.isFinite(speed) && speed > 0))
        throw new Error(`${USAGE}; --speed needs a number above 0`);
    } else if (args[index] === "--from-backup") {
      const archive = args[++index];
      if (archive === undefined || archive === "" || archive.startsWith("-"))
        throw new Error(`${USAGE}; --from-backup needs a backup archive`);
      fromBackup = resolve(cwd, archive);
    } else if (args[index].startsWith("--executor=")) {
      executor = args[index].slice("--executor=".length);
      if (executor !== "esm" && executor !== "interpreted") throw new Error(USAGE);
    } else if (args[index] === "--executor") {
      executor = args[++index];
      if (executor !== "esm" && executor !== "interpreted") throw new Error(USAGE);
    } else break;
  }
  // The watcher supervises the checkout's CLI; an installed release has nothing to rebuild.
  if (watch && !source) throw new Error(`${USAGE}; --watch needs --source`);
  const initialPrompt = initialPromptFromArguments(args.slice(index));
  // A replay's scenario names its starter and holds its prompts.
  if (replay !== undefined && example !== undefined)
    throw new Error(`${USAGE}; --replay takes no --example: the scenario names its starter`);
  if (replay !== undefined && initialPrompt !== undefined)
    throw new Error(`${USAGE}; --replay takes no prompt: the scenario holds its prompts`);
  if (bashAsSource && replay === undefined)
    throw new Error(`${USAGE}; --bash-as-source goes with --replay <project>`);
  if ((speed !== undefined || stopOnDivergence) && replay === undefined)
    throw new Error(`${USAGE}; --speed and --stop-on-divergence go with --replay`);
  if (fromBackup !== undefined) {
    if (example !== undefined || replay !== undefined)
      throw new Error(
        `${USAGE}; --from-backup takes no --example or --replay: the backup decides the starter`,
      );
    if (initialPrompt !== undefined)
      throw new Error(`${USAGE}; --from-backup takes no prompt: the backup holds its history`);
    // The restored lock records `karst` and the release packages, which a source start refuses as
    // shadowing the source runtime's own (KST_DEPENDENCY_NOT_INSTALLED `release-package`).
    if (source)
      throw new Error(
        `${USAGE}; --from-backup takes no --source: a restored project runs on its installed release`,
      );
  }
  return Object.freeze({
    source,
    watch,
    example,
    replay,
    fromBackup,
    executor,
    noCredentials,
    initialPrompt,
    ...(bashAsSource ? { bashAsSource } : {}),
    // A replay continues past a divergence, as `tools/replay` runs do, unless asked to stop.
    ...(replay === undefined
      ? {}
      : {
          replayOptions: {
            ...(speed === undefined ? {} : { speed }),
            onDivergence: stopOnDivergence ? "stop" : "continue",
          },
        }),
  });
}

export function projectBrowserUrl(browserPort) {
  if (!Number.isInteger(browserPort) || browserPort < 1 || browserPort > 65_535) {
    throw new Error(`invalid browser port: ${browserPort}`);
  }
  return `http://127.0.0.1:${browserPort}/`;
}

async function findExecutable(names, pathValue = process.env.PATH ?? "") {
  for (const directory of pathValue.split(delimiter)) {
    if (directory === "") continue;
    for (const name of names) {
      const candidate = join(directory, name);
      try {
        await access(candidate, constants.X_OK);
        return candidate;
      } catch {
        // Keep searching PATH.
      }
    }
  }
  throw new Error(`required executable not found in PATH: ${names.join(" or ")}`);
}

export async function reserveBrowserPort() {
  const server = createServer();
  try {
    await new Promise((resolveListen, rejectListen) => {
      server.once("error", rejectListen);
      server.listen(0, "127.0.0.1", resolveListen);
    });
    const address = server.address();
    if (address === null || typeof address === "string") {
      throw new Error("failed to reserve a loopback browser port");
    }
    return address.port;
  } finally {
    if (server.listening) {
      await new Promise((resolveClose) => server.close(() => resolveClose()));
    }
  }
}

async function openChrome(executable, url) {
  await new Promise((resolveOpen, rejectOpen) => {
    const child = spawn(executable, [url], { detached: true, stdio: "ignore" });
    child.once("error", rejectOpen);
    child.once("spawn", () => {
      child.unref();
      resolveOpen();
    });
  });
}

async function waitForBrowserThenOpen(executable, url) {
  const deadline = Date.now() + 300_000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(1_000) });
      await response.body?.cancel();
      await openChrome(executable, url);
      return;
    } catch {
      await new Promise((resolveWait) => setTimeout(resolveWait, 200));
    }
  }
  throw new Error(`project URL did not become ready within 300 seconds: ${url}`);
}

async function launchBrowserWaiter(executable, url) {
  await new Promise((resolveLaunch, rejectLaunch) => {
    const child = spawn(
      process.execPath,
      [fileURLToPath(import.meta.url), "--open-browser-when-ready", executable, url],
      { detached: true, stdio: "ignore" },
    );
    child.once("error", rejectLaunch);
    child.once("spawn", () => {
      child.unref();
      resolveLaunch();
    });
  });
}

async function commandAvailable(command) {
  try {
    await exec(command, ["--version"]);
    return true;
  } catch (error) {
    // Only a missing command selects another layout; a broken Herdr is reported.
    if (error.cause?.code === "ENOENT") return false;
    throw error;
  }
}

function defaultDependencies() {
  return {
    env: process.env,
    async head() {
      return (await exec("git", ["rev-parse", "HEAD"])).stdout.trim();
    },
    installedReleaseVersion,
    async installRelease() {
      await runForeground("pnpm", ["release:local"]);
    },
    async ensureProjectsDirectory(path) {
      await mkdir(path, { recursive: true });
    },
    async createAgentDirectory(path) {
      await mkdir(path, { recursive: true });
    },
    piProviderEnvironment,
    async createProject(path, { source, example }) {
      if (source) await writeSourceProject(path, example);
      else await runForeground("karst", projectCreateArguments(path, example));
    },
    checkBackupFile,
    async restoreBackup(path, archive) {
      // A refusal prints its diagnostic here and removes the directory the restore made.
      await runForeground("karst", backupCreateArguments(path, archive));
    },
    async readReplay(value, { bashAsSource = false } = {}) {
      // pnpm runs the script from the checkout; a relative path is the caller's.
      return readReplayScenario(value, process.env.INIT_CWD ?? process.cwd(), REPLAYS, {
        warn: (line) => process.stderr.write(`replay: ${line}\n`),
        bashAsSource,
      });
    },
    async createReplayProject(path, start, { source }) {
      const { writeProject } = await import("../tools/replay/project.mjs");
      await writeProject(path, start, { service: source ? "source" : "release" });
    },
    writeReplayFiles,
    setProjectExecutor,
    projectControlSocketPath,
    async findChrome() {
      return findExecutable(["google-chrome", "google-chrome-stable"]);
    },
    async herdrAvailable() {
      return commandAvailable("herdr");
    },
    async renameWorkspace(workspaceId, label) {
      await exec("herdr", ["workspace", "rename", workspaceId, label]);
    },
    async splitPane(paneId, path) {
      const result = herdrResult(
        (await exec("herdr", herdrSplitArguments(paneId, path))).stdout,
        "pane split",
      );
      const createdPaneId = result.pane?.pane_id;
      if (typeof createdPaneId !== "string") {
        throw new Error("herdr pane split returned no pane ID");
      }
      return createdPaneId;
    },
    async runPane(paneId, command) {
      await exec("herdr", ["pane", "run", paneId, command]);
    },
    async herdrAppAvailable() {
      return commandAvailable("herdr-app");
    },
    async herdrTerminalPlace(terminal) {
      return herdrTerminalPlace(await herdrApp(["ls"]), terminal);
    },
    async renameSpace(spaceId, name) {
      await herdrApp(["do", "space.rename", "--id", spaceId, "--name", name]);
    },
    async splitAppPane(paneId) {
      const result = await herdrApp(["do", "pane.split", "--direction", "right", "--pane", paneId]);
      if (typeof result.terminal !== "string") {
        throw new Error(`herdr-app pane.split returned no terminal: ${JSON.stringify(result)}`);
      }
      return result.terminal;
    },
    async sendToTerminal(terminal, command) {
      await exec("hc", ["send", terminal, command]);
    },
    async readTerminal(terminal) {
      const { stdout } = await exec("hc", ["get", terminal, "--json"]);
      return JSON.parse(stdout);
    },
    async typeWhenShellIdle(terminal, command) {
      await new Promise((resolveLaunch, rejectLaunch) => {
        const child = spawn(
          process.execPath,
          [fileURLToPath(import.meta.url), "--type-when-shell-idle", terminal, command],
          { detached: true, stdio: ["ignore", "ignore", "inherit"] },
        );
        child.once("error", rejectLaunch);
        child.once("spawn", () => {
          child.unref();
          resolveLaunch();
        });
      });
    },
    // `via` is "pane" for a Herdr pane, "terminal" for a Herdr app terminal.
    async startAgentWhenReady(controlSocketPath, target, command, via) {
      await new Promise((resolveLaunch, rejectLaunch) => {
        const child = spawn(
          process.execPath,
          [
            fileURLToPath(import.meta.url),
            "--agent-when-ready",
            controlSocketPath,
            target,
            command,
            via,
          ],
          { detached: true, stdio: ["ignore", "ignore", "inherit"] },
        );
        child.once("error", rejectLaunch);
        child.once("spawn", () => {
          child.unref();
          resolveLaunch();
        });
      });
    },
    async openChromeWhenReady(executable, url) {
      await launchBrowserWaiter(executable, url);
    },
    async runDev(projectPath, command, args, environment) {
      const env =
        environment === undefined
          ? process.env
          : {
              ...Object.fromEntries(
                Object.entries(process.env).filter(([name]) => !environment.unset.includes(name)),
              ),
              ...environment.set,
            };
      const child = spawn(command, args, { cwd: projectPath, stdio: "inherit", env });
      // Ctrl-C reaches both processes: wait for start's own shutdown instead of exiting first.
      process.on("SIGINT", () => {});
      process.on("SIGTERM", () => child.kill("SIGTERM"));
      const { code } = await new Promise((resolveRun, rejectRun) => {
        child.once("error", rejectRun);
        child.once("exit", (exitCode, signal) => resolveRun({ code: exitCode, signal }));
      });
      return code ?? 1;
    },
    reserveBrowserPort,
    log(message) {
      process.stdout.write(`${message}\n`);
    },
  };
}

export async function startLocalProject(
  dependencies = defaultDependencies(),
  initialPrompt,
  {
    source = false,
    watch = false,
    example,
    replay,
    bashAsSource = false,
    replayOptions = {},
    fromBackup,
    executor,
    noCredentials = false,
  } = {},
) {
  // A replay is checked before anything else runs, and it starts no agent: Helm's replay chat
  // plays it.
  const replayed =
    replay === undefined ? undefined : await dependencies.readReplay(replay, { bashAsSource });
  // The release's restore checks the whole archive; a missing one refuses before any install.
  if (fromBackup !== undefined) await dependencies.checkBackupFile(fromBackup);
  // Panes need a Herdr pane (`HERDR_ENV`) and the `herdr` command, or a Herdr app terminal
  // (`HC_TERMINAL_ID`) and the `herdr-app` command; without either, one terminal runs start. Herdr
  // run inside a Herdr app terminal sets both, and its pane is the one running spawn.
  const panes = dependencies.env.HERDR_ENV === "1" && (await dependencies.herdrAvailable());
  const workspaceId = dependencies.env.HERDR_WORKSPACE_ID;
  const devPaneId = dependencies.env.HERDR_PANE_ID;
  if (
    panes &&
    (typeof workspaceId !== "string" ||
      workspaceId === "" ||
      typeof devPaneId !== "string" ||
      devPaneId === "")
  ) {
    throw new Error("Herdr did not provide the current workspace and pane IDs");
  }
  const terminal = dependencies.env.HC_TERMINAL_ID;
  const app =
    !panes &&
    typeof terminal === "string" &&
    terminal !== "" &&
    (await dependencies.herdrAppAvailable()) &&
    (await dependencies.herdrTerminalPlace(terminal));

  const chrome = await dependencies.findChrome();
  if (source) {
    // No release: start and agent run the checkout's CLI, which prepares its own runtime cache.
    dependencies.log(`Using Karst source from ${REPO}.`);
  } else {
    const head = await dependencies.head();
    const expectedVersion = expectedReleaseVersion(head);
    const installedVersion = await dependencies.installedReleaseVersion();
    if (installedVersion !== expectedVersion) {
      dependencies.log(
        `Installing Karst ${expectedVersion}; current release is ${installedVersion ?? "unavailable"}.`,
      );
      await dependencies.installRelease();
      const verifiedVersion = await dependencies.installedReleaseVersion();
      if (verifiedVersion !== expectedVersion) {
        throw new Error(
          `installed Karst release ${verifiedVersion ?? "unavailable"} does not match ${expectedVersion}`,
        );
      }
    } else {
      dependencies.log(`Using Karst ${expectedVersion}.`);
    }
  }

  const projects = join(REPO, ".karst", "projects");
  await dependencies.ensureProjectsDirectory(projects);
  const projectName = generatedProjectName();
  const projectPath = join(projects, projectName);
  if (fromBackup !== undefined) await dependencies.restoreBackup(projectPath, fromBackup);
  else if (replayed === undefined)
    await dependencies.createProject(projectPath, { source, example });
  else {
    await dependencies.createReplayProject(projectPath, replayed.scenario.start, { source });
    await dependencies.writeReplayFiles(projectPath, replayed.scenario, replayOptions);
  }
  if (executor !== undefined) await dependencies.setProjectExecutor(projectPath, executor);
  // Only the agent waits on the control socket.
  const controlSocketPath =
    replayed === undefined ? await dependencies.projectControlSocketPath(projectPath) : undefined;
  dependencies.log(`Created ${projectPath}.`);
  // Only start loses the credentials: the agent pane is the outer builder, not Helm's provider.
  let environment;
  if (noCredentials) {
    const agentDirectory = `${projectPath}.pi-agent`;
    await dependencies.createAgentDirectory(agentDirectory);
    environment = credentialFreeEnvironment(
      dependencies.env,
      await dependencies.piProviderEnvironment(),
      agentDirectory,
    );
    dependencies.log(
      `No credentials: Helm's Pi directory is ${agentDirectory}` +
        (environment.unset.length === 0 ? "." : `; unset ${environment.unset.join(", ")}.`),
    );
  }

  const browserPort = await dependencies.reserveBrowserPort();
  const browserUrl = projectBrowserUrl(browserPort);
  const replayNote =
    replayed === undefined
      ? undefined
      : `Replay ${replayed.path}: Helm opens its chat; Send plays each recorded prompt.`;
  if (panes) {
    await dependencies.renameWorkspace(workspaceId, projectName);
    let agentPaneId;
    if (replayed === undefined) {
      agentPaneId = await dependencies.splitPane(devPaneId, projectPath);
      await dependencies.startAgentWhenReady(
        controlSocketPath,
        agentPaneId,
        agentShellCommand(initialPrompt, source),
        "pane",
      );
    }
    await dependencies.openChromeWhenReady(chrome, browserUrl);

    dependencies.log(`Herdr workspace ${workspaceId}: ${projectName}`);
    dependencies.log(`Browser: ${browserUrl}`);
    if (replayNote !== undefined) dependencies.log(replayNote);
    dependencies.log(`Starting karst start from ${projectPath}.`);
    // Herdr queues these for the caller's shell after spawn exits. Keep the launch itself
    // as a direct command; a failed directory change must never run start in the old directory.
    await dependencies.runPane(devPaneId, `cd -- ${shellWord(projectPath)} || exit`);
    await dependencies.runPane(devPaneId, devShellCommand(browserPort, source, watch, environment));
    return Object.freeze({
      projectName,
      projectPath,
      workspaceId,
      devPaneId,
      agentPaneId,
      browserUrl,
    });
  }
  const startCommand = `cd -- ${shellWord(projectPath)} && ${devShellCommand(browserPort, source, watch, environment)}`;
  if (app) {
    await dependencies.renameSpace(app.spaceId, projectName);
    let agentTerminal;
    if (replayed === undefined) {
      // The split's shell starts in this terminal's folder; the agent runs once start listens.
      agentTerminal = await dependencies.splitAppPane(app.paneId);
      await dependencies.startAgentWhenReady(
        controlSocketPath,
        agentTerminal,
        `cd -- ${shellWord(projectPath)} && ${agentShellCommand(initialPrompt, source)}`,
        "terminal",
      );
    }
    await dependencies.openChromeWhenReady(chrome, browserUrl);
    dependencies.log(`Herdr space ${app.spaceId}: ${projectName}`);
    dependencies.log(`Browser: ${browserUrl}`);
    if (replayNote !== undefined) dependencies.log(replayNote);
    dependencies.log(`Starting karst start from ${projectPath}.`);
    // The Herdr app queues no input for this shell, so a helper types start into it once
    // spawn exits: the shell runs start in the project and keeps the line in its history.
    await dependencies.typeWhenShellIdle(terminal, startCommand);
    return Object.freeze({ projectName, projectPath, browserUrl, agentTerminal });
  }
  await dependencies.openChromeWhenReady(chrome, browserUrl);
  dependencies.log(`Browser: ${browserUrl}`);
  dependencies.log(
    replayNote ??
      `No Herdr pane, so no agent pane. To start the agent, run from another terminal: cd -- ${shellWord(projectPath)} && ${agentShellCommand(initialPrompt, source)}`,
  );
  dependencies.log(`Starting karst start; to restart it, run: ${startCommand}`);
  const devExitCode = await dependencies.runDev(
    projectPath,
    karstCommand(source),
    devArguments(browserPort, watch),
    environment,
  );
  return Object.freeze({ projectName, projectPath, browserUrl, devExitCode });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const run =
    process.argv[2] === "--open-browser-when-ready"
      ? waitForBrowserThenOpen(process.argv[3], process.argv[4])
      : process.argv[2] === "--agent-when-ready"
        ? runAgentWhenReady(
            process.argv[3],
            process.argv[4],
            process.argv[5],
            process.argv[6] === "pane"
              ? defaultDependencies().runPane
              : defaultDependencies().sendToTerminal,
          )
        : process.argv[2] === "--type-when-shell-idle"
          ? typeWhenShellIdle(
              process.argv[3],
              process.argv[4],
              defaultDependencies().readTerminal,
              defaultDependencies().sendToTerminal,
            )
          : Promise.resolve().then(async () => {
              const { initialPrompt, ...variant } = spawnArguments(process.argv.slice(2));
              const result = await startLocalProject(defaultDependencies(), initialPrompt, variant);
              if (result.devExitCode !== undefined) process.exitCode = result.devExitCode;
            });
  run.catch((error) => {
    process.stderr.write(`spawn: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
