#!/usr/bin/env node
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
  access,
  chmod,
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import {
  agentShellCommand,
  backupCreateArguments,
  checkBackupFile,
  credentialFreeEnvironment,
  devArguments,
  devShellCommand,
  spawnArguments,
  expectedReleaseVersion,
  generatedProjectName,
  herdrSplitArguments,
  herdrTerminalPlace,
  initialPromptFromArguments,
  karstCommand,
  projectBrowserUrl,
  projectCreateArguments,
  projectControlSocketPath,
  readReplayScenario,
  reserveBrowserPort,
  runAgentWhenReady,
  setProjectExecutor,
  shellWord,
  startLocalProject,
  typeWhenShellIdle,
  writeReplayFiles,
  writeSourceProject,
} from "./spawn.mjs";
import { checkedScenarioOf } from "../tools/replay/extract.mjs";
import { CONVERSATION_FILE, fixtureProject } from "../tools/replay/fixture-project.mjs";

const REPO = dirname(dirname(fileURLToPath(import.meta.url)));

const HEAD = "0123456789abcdef0123456789abcdef01234567";
const VERSION = `0.0.0-dev.g${HEAD}`;
const exec = promisify(execFile);
const SOURCE_CLI = join(dirname(import.meta.dirname), "tools", "karst-source.mjs");
const SOURCE_WORD = shellWord(SOURCE_CLI);

// Exercise launcher-owned readiness against the exact service-owned address.
{
  const fixture = await mkdtemp(join(tmpdir(), "karst-launch-"));
  const compactDirectories = new Set();
  try {
    const bin = join(fixture, "bin");
    await mkdir(bin);
    await writeFile(join(bin, "karst"), '#!/bin/sh\nprintf \'%s\\n\' "$@" > "$AGENT_RESULT"\n');
    await chmod(join(bin, "karst"), 0o755);
    for (const long of [false, true]) {
      const root = join(fixture, long ? `Bob's ${"x".repeat(110)}` : "short");
      await mkdir(root);
      const socket = await projectControlSocketPath(root);
      if (long) {
        assert.equal(socket.startsWith(`${root}/`), false);
        compactDirectories.add(dirname(dirname(socket)));
      } else {
        assert.equal(socket, join(root, ".karst", "sockets", "control.sock"));
      }
      const alias = join(fixture, long ? "long-alias" : "short-alias");
      await symlink(root, alias);
      assert.equal(await projectControlSocketPath(alias), socket);
      await mkdir(dirname(socket), { recursive: true, mode: 0o700 });
      const server = createServer();
      try {
        const result = join(root, "agent-result");
        const running = runAgentWhenReady(
          socket,
          "t9",
          agentShellCommand("Build Bob's app"),
          async (target, command) => {
            assert.equal(target, "t9");
            await exec("sh", ["-c", command], {
              cwd: alias,
              env: {
                ...process.env,
                PATH: `${bin}${delimiter}${process.env.PATH}`,
                AGENT_RESULT: result,
              },
              timeout: 5_000,
            });
          },
        );
        await new Promise((resolve) => setTimeout(resolve, 250));
        await assert.rejects(readFile(result), { code: "ENOENT" });
        await new Promise((resolve, reject) => {
          server.once("error", reject);
          server.listen(socket, resolve);
        });
        await running;
        assert.equal(await readFile(result, "utf8"), "agent\nBuild Bob's app\n");
      } finally {
        await new Promise((resolve) => server.close(resolve));
      }
    }
  } finally {
    for (const directory of compactDirectories)
      await rm(directory, { recursive: true, force: true });
    await rm(fixture, { recursive: true, force: true });
  }
}

// The source command is this checkout's CLI by path, runnable from any directory without an install.
assert.equal(karstCommand(), "karst");
assert.equal(karstCommand(true), SOURCE_CLI);
await assert.rejects(exec(karstCommand(true), [], { cwd: tmpdir(), timeout: 30_000 }), (error) => {
  assert.equal(error.code, 2);
  assert.match(error.stderr, /usage: karst start/u);
  return true;
});

// A failed startup never sends the agent command.
await assert.rejects(
  runAgentWhenReady(
    "/unused/control.sock",
    "t9",
    "karst agent",
    () => assert.fail("agent launched"),
    0,
  ),
  /karst start did not become ready/u,
);

assert.equal(expectedReleaseVersion(HEAD), VERSION);
assert.throws(() => expectedReleaseVersion("short"), /full lowercase commit/u);
assert.equal(
  generatedProjectName(new Date("2026-09-16T17:42:03.123Z"), "a1b2c3"),
  "karst-20260916t174203z-a1b2c3",
);
assert.deepEqual(projectCreateArguments("/repo/.karst/projects/generated"), [
  "create",
  "/repo/.karst/projects/generated",
]);
assert.deepEqual(projectCreateArguments("/repo/.karst/projects/generated", "ui-demo"), [
  "create",
  "/repo/.karst/projects/generated",
  "--example",
  "ui-demo",
]);
assert.deepEqual(herdrSplitArguments("w1:p1", "/repo/.karst/projects/generated"), [
  "pane",
  "split",
  "w1:p1",
  "--direction",
  "right",
  "--cwd",
  "/repo/.karst/projects/generated",
  "--no-focus",
]);
{
  const listing = {
    spaces: [
      { id: "s-other", tabs: [{ id: "tb1", terminals: [{ terminal: "t1", pane: "p1" }] }] },
      {
        id: "s-current",
        tabs: [
          { id: "tb2", terminals: [] },
          { id: "tb3", terminals: [{ terminal: "t8", pane: "p8", sub_agents: [] }] },
        ],
      },
    ],
  };
  assert.deepEqual(herdrTerminalPlace(listing, "t8"), { spaceId: "s-current", paneId: "p8" });
  assert.throws(() => herdrTerminalPlace(listing, "t9"), /Herdr shows no pane for terminal t9/u);
}
assert.equal(shellWord("/tmp/project's dir"), "'/tmp/project'\"'\"'s dir'");
assert.equal(devShellCommand(43123), "karst start --port 43123");
assert.equal(devShellCommand(43123, true), `${SOURCE_WORD} start --port 43123`);
assert.equal(devShellCommand(43123, true, true), `${SOURCE_WORD} start --watch --port 43123`);
assert.deepEqual(devArguments(43123), ["start", "--port", "43123"]);
assert.deepEqual(devArguments(43123, true), ["start", "--watch", "--port", "43123"]);
assert.equal(agentShellCommand(), "karst agent");
assert.equal(agentShellCommand(undefined, true), `${SOURCE_WORD} agent`);
assert.equal(agentShellCommand("Build it", true), `${SOURCE_WORD} agent 'Build it'`);
assert.equal(agentShellCommand("Build Bob's app"), `karst agent ${shellWord("Build Bob's app")}`);
assert.equal(initialPromptFromArguments([]), undefined);
assert.equal(initialPromptFromArguments(["Build", "a todo app"]), "Build a todo app");
assert.throws(() => initialPromptFromArguments(["--resume"]), /usage: pnpm spawn/u);
assert.throws(() => initialPromptFromArguments([" "]), /usage: pnpm spawn/u);
assert.deepEqual(spawnArguments([]), {
  source: false,
  watch: false,
  example: undefined,
  replay: undefined,
  fromBackup: undefined,
  executor: undefined,
  noCredentials: false,
  initialPrompt: undefined,
});
assert.deepEqual(spawnArguments(["--example", "ui-demo", "--source", "Build", "a todo app"]), {
  source: true,
  watch: false,
  example: "ui-demo",
  replay: undefined,
  fromBackup: undefined,
  executor: undefined,
  noCredentials: false,
  initialPrompt: "Build a todo app",
});
assert.deepEqual(spawnArguments(["--source", "--example", "ui-demo", "--watch"]), {
  source: true,
  watch: true,
  example: "ui-demo",
  replay: undefined,
  fromBackup: undefined,
  executor: undefined,
  noCredentials: false,
  initialPrompt: undefined,
});
assert.throws(() => spawnArguments(["--watch"]), /--watch needs --source/u);
for (const executor of ["esm", "interpreted"]) {
  for (const option of [[`--executor=${executor}`], ["--executor", executor]]) {
    assert.deepEqual(spawnArguments(["--source", ...option, "--example", "ui-demo", "Build it"]), {
      source: true,
      watch: false,
      example: "ui-demo",
      replay: undefined,
      fromBackup: undefined,
      executor,
      noCredentials: false,
      initialPrompt: "Build it",
    });
  }
}
for (const option of [
  ["--executor"],
  ["--executor="],
  ["--executor=native"],
  ["--executor", "--source"],
]) {
  assert.throws(() => spawnArguments(option), /usage: pnpm spawn/u);
}
assert.throws(() => spawnArguments(["--example"]), /usage: pnpm spawn/u);
assert.throws(() => spawnArguments(["--example", "--source"]), /usage: pnpm spawn/u);
// Only leading flags select the variant; later words belong to the prompt.
assert.deepEqual(spawnArguments(["Build", "--source", "--executor=interpreted"]), {
  source: false,
  watch: false,
  example: undefined,
  replay: undefined,
  fromBackup: undefined,
  executor: undefined,
  noCredentials: false,
  initialPrompt: "Build --source --executor=interpreted",
});
assert.equal(spawnArguments(["--no-credentials", "--source"]).noCredentials, true);
{
  const provider = { names: ["OPENAI_API_KEY", "AWS_PROFILE"], prefixes: ["PI_"] };
  const environment = credentialFreeEnvironment(
    { PATH: "/bin", OPENAI_API_KEY: "k", PI_CODING_AGENT_DIR: "/old", HOME: "/h" },
    provider,
    "/p/x.pi-agent",
  );
  assert.deepEqual(environment, {
    unset: ["OPENAI_API_KEY", "PI_CODING_AGENT_DIR"],
    set: { PI_CODING_AGENT_DIR: "/p/x.pi-agent" },
  });
  assert.equal(
    devShellCommand(43123, false, false, environment),
    "env -u OPENAI_API_KEY -u PI_CODING_AGENT_DIR PI_CODING_AGENT_DIR='/p/x.pi-agent' karst start --port 43123",
  );
}
assert.equal(projectBrowserUrl(43123), "http://127.0.0.1:43123/");
assert.throws(() => projectBrowserUrl(0), /invalid browser port/u);
const browserPort = await reserveBrowserPort();
assert.equal(Number.isInteger(browserPort) && browserPort > 0 && browserPort <= 65_535, true);

function fakeDependencies(initialVersion, herdr = true, herdrApp = true) {
  const calls = [];
  let installedVersion = initialVersion;
  return {
    calls,
    dependencies: {
      env: { HERDR_ENV: "1", HERDR_WORKSPACE_ID: "w-current", HERDR_PANE_ID: "w-current:p1" },
      async herdrAvailable() {
        calls.push(["herdr-available"]);
        return herdr;
      },
      async herdrAppAvailable() {
        calls.push(["herdr-app-available"]);
        return herdrApp;
      },
      async herdrTerminalPlace(terminal) {
        calls.push(["terminal-place", terminal]);
        return { spaceId: "s-current", paneId: "p8" };
      },
      async renameSpace(spaceId, name) {
        calls.push(["rename-space", spaceId, name]);
      },
      async splitAppPane(paneId) {
        calls.push(["split-app-right", paneId]);
        return "t9";
      },
      async findChrome() {
        calls.push(["find-chrome"]);
        return "/usr/bin/google-chrome";
      },
      async head() {
        calls.push(["head"]);
        return HEAD;
      },
      async installedReleaseVersion() {
        calls.push(["installed-version"]);
        return installedVersion;
      },
      async installRelease() {
        calls.push(["install-release"]);
        installedVersion = VERSION;
      },
      async ensureProjectsDirectory(path) {
        calls.push(["ensure-projects", path]);
      },
      async createProject(path, variant) {
        calls.push(["create-project", path, variant]);
      },
      async setProjectExecutor(path, executor) {
        calls.push(["set-executor", path, executor]);
      },
      async projectControlSocketPath(path) {
        calls.push(["control-socket", path]);
        return join(path, ".karst", "sockets", "control.sock");
      },
      async reserveBrowserPort() {
        calls.push(["reserve-port"]);
        return 43123;
      },
      async renameWorkspace(workspaceId, label) {
        calls.push(["rename-workspace", workspaceId, label]);
      },
      async splitPane(paneId, path) {
        calls.push(["split-right", paneId, path]);
        return "w-current:p2";
      },
      async runPane(paneId, command) {
        calls.push(["run-pane", paneId, command]);
      },
      async startAgentWhenReady(socket, target, command, via) {
        calls.push(["start-agent-when-ready", socket, target, command, via]);
      },
      async openChromeWhenReady(executable, url) {
        calls.push(["open-chrome-when-ready", executable, url]);
      },
      async runDev(path, command, args) {
        calls.push(["run-dev", path, command, args]);
        return 3;
      },
      async typeWhenShellIdle(terminal, command) {
        calls.push(["type-when-shell-idle", terminal, command]);
      },
      log(message) {
        calls.push(["log", message]);
      },
    },
  };
}

{
  const { calls, dependencies } = fakeDependencies(undefined);
  const result = await startLocalProject(dependencies);
  assert.equal(result.workspaceId, "w-current");
  assert.equal(result.devPaneId, "w-current:p1");
  assert.equal(result.agentPaneId, "w-current:p2");
  assert.equal(result.browserUrl, "http://127.0.0.1:43123/");
  assert.equal(calls.filter(([name]) => name === "install-release").length, 1);
  assert.equal(
    calls.some(([name]) => name === "set-executor"),
    false,
  );
  const paneCommands = calls
    .filter(([name]) => name === "run-pane")
    .map(([, pane, command]) => [pane, command]);
  assert.deepEqual(paneCommands, [
    ["w-current:p1", `cd -- ${shellWord(result.projectPath)} || exit`],
    ["w-current:p1", "karst start --port 43123"],
  ]);
  assert.deepEqual(
    calls.find(([name]) => name === "start-agent-when-ready"),
    [
      "start-agent-when-ready",
      join(result.projectPath, ".karst", "sockets", "control.sock"),
      "w-current:p2",
      "karst agent",
      "pane",
    ],
  );
  assert.deepEqual(calls.find(([name]) => name === "rename-workspace").slice(1), [
    "w-current",
    result.projectName,
  ]);
  assert.deepEqual(calls.find(([name]) => name === "split-right").slice(1), [
    "w-current:p1",
    result.projectPath,
  ]);
  assert.deepEqual(
    calls.find(([name]) => name === "open-chrome-when-ready"),
    ["open-chrome-when-ready", "/usr/bin/google-chrome", "http://127.0.0.1:43123/"],
  );
}

{
  const { calls, dependencies } = fakeDependencies(VERSION);
  await startLocalProject(dependencies, "Build a todo app");
  assert.equal(
    calls.find(([name]) => name === "start-agent-when-ready")[3],
    agentShellCommand("Build a todo app"),
  );
  assert.equal(
    calls.some(([name]) => name === "install-release"),
    false,
  );
  assert.equal(calls.filter(([name]) => name === "installed-version").length, 1);
}

// The source variant needs no release and runs both panes on the checkout's CLI; `--watch` reaches start.
{
  const { calls, dependencies } = fakeDependencies(undefined);
  const result = await startLocalProject(dependencies, undefined, {
    source: true,
    watch: true,
    example: "ui-demo",
  });
  assert.equal(
    calls.some(
      ([name]) => name === "head" || name === "installed-version" || name === "install-release",
    ),
    false,
  );
  assert.deepEqual(
    calls.find(([name]) => name === "start-agent-when-ready"),
    [
      "start-agent-when-ready",
      join(result.projectPath, ".karst", "sockets", "control.sock"),
      "w-current:p2",
      `${SOURCE_WORD} agent`,
      "pane",
    ],
  );
  assert.deepEqual(
    calls.find(([name]) => name === "create-project"),
    ["create-project", result.projectPath, { source: true, example: "ui-demo" }],
  );
  assert.deepEqual(
    calls.filter(([name]) => name === "run-pane").map(([, pane, command]) => [pane, command]),
    [
      ["w-current:p1", `cd -- ${shellWord(result.projectPath)} || exit`],
      ["w-current:p1", `${SOURCE_WORD} start --watch --port 43123`],
    ],
  );
}

// No credentials: start's pane gets an empty Pi directory and loses the provider variables; the
// agent pane keeps its own.
{
  const { calls, dependencies } = fakeDependencies(VERSION);
  dependencies.env = { ...dependencies.env, ANTHROPIC_API_KEY: "k" };
  dependencies.createAgentDirectory = async (path) => calls.push(["create-agent-dir", path]);
  dependencies.piProviderEnvironment = async () => ({
    names: ["ANTHROPIC_API_KEY"],
    prefixes: ["PI_"],
  });
  const result = await startLocalProject(dependencies, undefined, { noCredentials: true });
  const agentDirectory = `${result.projectPath}.pi-agent`;
  assert.deepEqual(
    calls.find(([name]) => name === "create-agent-dir"),
    ["create-agent-dir", agentDirectory],
  );
  assert.equal(
    calls.filter(([name]) => name === "run-pane").at(-1)[2],
    `env -u ANTHROPIC_API_KEY PI_CODING_AGENT_DIR=${shellWord(agentDirectory)} karst start --port 43123`,
  );
  assert.equal(calls.find(([name]) => name === "start-agent-when-ready")[3], "karst agent");
}

// A source project of a starter without its own packages is its files without a manifest:
// nothing is installed for it.
{
  const fixture = await mkdtemp(join(tmpdir(), "karst-source-project-"));
  try {
    const root = join(fixture, "example");
    await writeSourceProject(root, "ui-demo");
    assert.equal(
      JSON.parse(await readFile(join(root, "karst.config.json"), "utf8")).authoring
        .nativeFilesystem,
      true,
    );
    const configPath = join(root, "karst.config.json");
    const config = JSON.parse(await readFile(configPath, "utf8"));
    config.execution = { interpreterProfile: "relaxed", previews: false };
    await writeFile(configPath, JSON.stringify(config));
    for (const executor of ["interpreted", "esm"]) {
      await setProjectExecutor(root, executor);
      assert.deepEqual(JSON.parse(await readFile(configPath, "utf8")), {
        ...config,
        execution: {
          ...config.execution,
          defaultExecutor: executor === "interpreted" ? "interpreter" : "esm",
        },
      });
    }
    assert.match(await readFile(join(root, "src/dashboard/index.tsx"), "utf8"), /export/u);
    // The default starter is a file-pages project: its configuration routes src/routes, whose
    // index page serves `/`.
    const starter = join(fixture, "default");
    await writeSourceProject(starter);
    assert.deepEqual(
      JSON.parse(await readFile(join(starter, "karst.config.json"), "utf8")).routing,
      {
        directory: "src/routes",
        pages: "files",
      },
    );
    assert.match(
      await readFile(join(starter, "src/routes/index.tsx"), "utf8"),
      /export default function Home/u,
    );
    for (const absent of ["package.json", "pnpm-workspace.yaml", "node_modules"]) {
      await assert.rejects(access(join(root, absent)), { code: "ENOENT" });
    }
    await assert.rejects(
      writeSourceProject(join(fixture, "unknown"), "no-such-example"),
      /^Error: unknown example "no-such-example"; available examples: empty, melty-karts, ui-demo$/u,
    );
    await assert.rejects(access(join(fixture, "unknown")), { code: "ENOENT" });

    // A starter with its own packages and assets: its public/ files as `karst create` writes them,
    // and a manifest naming only its packages (the install, which needs the registry, is skipped).
    const melty = join(fixture, "melty");
    await writeSourceProject(melty, "melty-karts", { install: false });
    const starterPublic = join(REPO, "packages/catalog/starters/melty-karts/public");
    const assets = (await readdir(starterPublic, { recursive: true, withFileTypes: true }))
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name).slice(starterPublic.length + 1));
    assert.ok(assets.includes("sounds/powerup_item_box.ogg"));
    for (const asset of assets) {
      assert.deepEqual(
        await readFile(join(melty, "public", asset)),
        await readFile(join(starterPublic, asset)),
        asset,
      );
    }
    const { dependencies } = JSON.parse(
      await readFile(join(REPO, "packages/catalog/starters/melty-karts/starter.json"), "utf8"),
    );
    assert.deepEqual(
      JSON.parse(await readFile(join(melty, "package.json"), "utf8")).dependencies,
      dependencies,
    );
    await assert.rejects(access(join(melty, "package-lock.json")), { code: "ENOENT" });
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
}

// Both launch variants persist the selection before any service or agent pane starts.
for (const source of [false, true]) {
  const { calls, dependencies } = fakeDependencies(VERSION);
  const result = await startLocalProject(dependencies, undefined, {
    source,
    executor: "interpreted",
  });
  const creation = calls.findIndex(([name]) => name === "create-project");
  assert.deepEqual(calls[creation + 1], ["set-executor", result.projectPath, "interpreted"]);
  assert.ok(calls.findIndex(([name]) => name === "run-pane") > creation + 1);
}

// In a Herdr app terminal, spawn exits and its shell runs start in the project (so the line is
// in the shell's history); the agent pane splits off it and runs the agent once start listens.
for (const source of [false, true]) {
  const { calls, dependencies } = fakeDependencies(VERSION);
  dependencies.env = { HC_TERMINAL_ID: "t8" };
  const result = await startLocalProject(dependencies, "Build Bob's app", {
    source,
    watch: source,
    executor: "esm",
  });
  assert.equal(result.agentTerminal, "t9");
  assert.equal(
    calls.some(([name]) => name === "run-dev"),
    false,
  );
  assert.equal(
    calls.some(([name]) => ["rename-workspace", "split-right", "run-pane"].includes(name)),
    false,
  );
  assert.deepEqual(calls.find(([name]) => name === "terminal-place").slice(1), ["t8"]);
  // The pane lookup fails before a project exists; the split follows the executor selection.
  assert.ok(
    calls.findIndex(([name]) => name === "terminal-place") <
      calls.findIndex(([name]) => name === "create-project"),
  );
  assert.ok(
    calls.findIndex(([name]) => name === "split-app-right") >
      calls.findIndex(([name]) => name === "set-executor"),
  );
  assert.deepEqual(calls.find(([name]) => name === "rename-space").slice(1), [
    "s-current",
    result.projectName,
  ]);
  assert.deepEqual(calls.find(([name]) => name === "split-app-right").slice(1), ["p8"]);
  assert.deepEqual(
    calls.find(([name]) => name === "start-agent-when-ready"),
    [
      "start-agent-when-ready",
      join(result.projectPath, ".karst", "sockets", "control.sock"),
      "t9",
      `cd -- ${shellWord(result.projectPath)} && ${agentShellCommand("Build Bob's app", source)}`,
      "terminal",
    ],
  );
  assert.deepEqual(
    calls.find(([name]) => name === "type-when-shell-idle"),
    [
      "type-when-shell-idle",
      "t8",
      `cd -- ${shellWord(result.projectPath)} && ${
        source ? `${shellWord(SOURCE_CLI)} start --watch --port 43123` : "karst start --port 43123"
      }`,
    ],
  );
  assert.deepEqual(
    calls.find(([name]) => name === "open-chrome-when-ready"),
    ["open-chrome-when-ready", "/usr/bin/google-chrome", "http://127.0.0.1:43123/"],
  );
}

// The start line is typed only once the terminal's shell is its own foreground process again.
{
  const states = [
    { pid: 10, foreground: { pid: 11 } },
    { pid: 10, foreground: { pid: 11 } },
    { pid: 10, foreground: { pid: 10 } },
  ];
  const sent = [];
  await typeWhenShellIdle(
    "t8",
    "cd -- '/p' && karst start --port 1",
    async (terminal) => {
      assert.equal(terminal, "t8");
      return states.shift();
    },
    async (terminal, command) => {
      assert.equal(states.length, 0);
      sent.push([terminal, command]);
    },
  );
  assert.deepEqual(sent, [["t8", "cd -- '/p' && karst start --port 1"]]);
  await assert.rejects(
    typeWhenShellIdle(
      "t8",
      "x",
      async () => ({ pid: 10, foreground: { pid: 11 } }),
      async () => assert.fail("typed while the shell was busy"),
      300,
    ),
    /did not return to its shell prompt/u,
  );
}

// Herdr run inside a Herdr app terminal sets both; its pane runs spawn, so Herdr's layout wins.
{
  const { calls, dependencies } = fakeDependencies(VERSION);
  dependencies.env = { ...dependencies.env, HC_TERMINAL_ID: "t8" };
  const result = await startLocalProject(dependencies);
  assert.equal(result.agentPaneId, "w-current:p2");
  assert.equal(
    calls.some(([name]) =>
      ["herdr-app-available", "terminal-place", "rename-space", "split-app-right"].includes(name),
    ),
    false,
  );
}

// A Herdr app terminal Herdr shows no pane for is reported before a project is created.
{
  const { calls, dependencies } = fakeDependencies(VERSION);
  dependencies.env = { HC_TERMINAL_ID: "t8" };
  dependencies.herdrTerminalPlace = async () => {
    throw new Error("Herdr shows no pane for terminal t8");
  };
  await assert.rejects(startLocalProject(dependencies), /no pane for terminal t8/u);
  assert.equal(
    calls.some(([name]) => name === "create-project"),
    false,
  );
}

// Without the `herdr` or `herdr-app` command, or outside a Herdr pane and a Herdr app terminal,
// start runs in this terminal: no pane is opened, and the agent command is printed for another
// terminal.
for (const [herdr, herdrApp, env, source] of [
  [
    false,
    true,
    { HERDR_ENV: "1", HERDR_WORKSPACE_ID: "w-current", HERDR_PANE_ID: "w-current:p1" },
    false,
  ],
  [true, false, { HC_TERMINAL_ID: "t8" }, false],
  [true, true, {}, true],
]) {
  const { calls, dependencies } = fakeDependencies(VERSION, herdr, herdrApp);
  dependencies.env = env;
  const result = await startLocalProject(dependencies, "Build Bob's app", {
    source,
    watch: source,
  });
  assert.equal(
    calls.filter(([name]) => name === "herdr-available").length,
    env.HERDR_ENV === "1" ? 1 : 0,
  );
  assert.equal(
    calls.filter(([name]) => name === "herdr-app-available").length,
    env.HC_TERMINAL_ID === undefined ? 0 : 1,
  );
  assert.equal(
    calls.some(([name]) =>
      [
        "rename-workspace",
        "split-right",
        "run-pane",
        "terminal-place",
        "rename-space",
        "split-app-right",
        "start-agent-when-ready",
      ].includes(name),
    ),
    false,
  );
  assert.deepEqual(
    calls.find(([name]) => name === "run-dev"),
    [
      "run-dev",
      result.projectPath,
      source ? SOURCE_CLI : "karst",
      source ? ["start", "--watch", "--port", "43123"] : ["start", "--port", "43123"],
    ],
  );
  assert.equal(result.devExitCode, 3);
  assert.deepEqual(
    calls.find(([name]) => name === "open-chrome-when-ready"),
    ["open-chrome-when-ready", "/usr/bin/google-chrome", "http://127.0.0.1:43123/"],
  );
  assert.ok(
    calls.some(
      ([name, message]) =>
        name === "log" &&
        message.endsWith(
          `cd -- ${shellWord(result.projectPath)} && ${agentShellCommand("Build Bob's app", source)}`,
        ),
    ),
  );
}

{
  const { dependencies } = fakeDependencies(VERSION);
  dependencies.env = { HERDR_ENV: "1" };
  await assert.rejects(startLocalProject(dependencies), /workspace and pane IDs/u);
}

// `--replay` takes a name or a path and combines with the source and credential options; the
// scenario names the starter and holds the prompts, so `--example` and a prompt refuse.
assert.deepEqual(
  spawnArguments(["--replay", "tools/replay/scenarios/x.json", "--source", "--no-credentials"]),
  {
    source: true,
    watch: false,
    example: undefined,
    replay: "tools/replay/scenarios/x.json",
    fromBackup: undefined,
    executor: undefined,
    noCredentials: true,
    initialPrompt: undefined,
    replayOptions: { onDivergence: "continue" },
  },
);
assert.equal(spawnArguments(["--source", "--watch", "--replay", "demo"]).replay, "demo");
for (const option of [["--replay"], ["--replay", "--source"], ["--replay", ""]]) {
  assert.throws(
    () => spawnArguments(option),
    /--replay needs a replay name, a scenario path or a project/u,
  );
}
for (const option of [
  ["--replay", "demo", "--example", "ui-demo"],
  ["--example", "ui-demo", "--replay", "demo"],
]) {
  assert.throws(() => spawnArguments(option), /--replay takes no --example/u);
}
assert.throws(
  () => spawnArguments(["--replay", "demo", "--source", "Build", "it"]),
  /--replay takes no prompt/u,
);
// `--bash-as-source` rewrites a project's finished run, so it goes with `--replay`.
assert.equal(spawnArguments(["--replay", "demo", "--bash-as-source"]).bashAsSource, true);
assert.equal(spawnArguments(["--replay", "demo"]).bashAsSource, undefined);
assert.throws(() => spawnArguments(["--bash-as-source"]), /--bash-as-source goes with --replay/u);
// A replay continues past a divergence unless `--stop-on-divergence`, as `tools/replay` runs do;
// `--speed` and the divergence choice become the replay file's options.
assert.deepEqual(
  spawnArguments(["--replay", "demo", "--speed", "4", "--stop-on-divergence"]).replayOptions,
  { speed: 4, onDivergence: "stop" },
);
assert.deepEqual(spawnArguments(["--replay", "demo"]).replayOptions, { onDivergence: "continue" });
assert.equal(spawnArguments(["Build", "it"]).replayOptions, undefined);
for (const option of [
  ["--replay", "demo", "--speed", "0"],
  ["--replay", "demo", "--speed", "x"],
])
  assert.throws(() => spawnArguments(option), /--speed needs a number above 0/u);
assert.throws(
  () => spawnArguments(["--speed", "4"]),
  /--speed and --stop-on-divergence go with --replay/u,
);

// A name selects the curated replay when that file exists; anything else is a path from the cwd.
// The scenario is checked as the replay core checks it before any project exists.
{
  const fixture = await mkdtemp(join(tmpdir(), "karst-replay-scenario-"));
  try {
    const replays = join(fixture, "replays");
    const cwd = join(fixture, "cwd");
    await mkdir(replays);
    await mkdir(join(cwd, "sub"), { recursive: true });
    const scenario = (prompt) => ({
      start: { starter: "empty" },
      turns: [{ prompt, messages: [{ text: "done" }] }],
    });
    await writeFile(join(replays, "demo.json"), JSON.stringify(scenario("curated")));
    await writeFile(join(cwd, "demo"), JSON.stringify(scenario("cwd file")));
    await writeFile(join(cwd, "other"), JSON.stringify(scenario("named path")));
    await writeFile(join(cwd, "sub", "x.json"), JSON.stringify(scenario("relative")));
    const read = (value) => readReplayScenario(value, cwd, replays);
    assert.deepEqual(await read("demo"), {
      path: join(replays, "demo.json"),
      scenario: scenario("curated"),
    });
    await assert.rejects(
      readReplayScenario("demo", cwd, replays, { bashAsSource: true }),
      /--bash-as-source rewrites a finished run, so it needs a project folder/u,
    );
    assert.equal((await read("other")).scenario.turns[0].prompt, "named path");
    assert.equal((await read("sub/x.json")).path, join(cwd, "sub", "x.json"));
    assert.equal((await read(join(cwd, "sub", "x.json"))).scenario.turns[0].prompt, "relative");
    await assert.rejects(
      read("missing"),
      new RegExp(
        `^Error: --replay missing: no scenario file ${join(cwd, "missing")} and no curated replay ${join(replays, "missing.json")}$`,
        "u",
      ),
    );
    await assert.rejects(read("sub/none.json"), /no scenario file .*none\.json$/u);
    await writeFile(join(cwd, "bad.json"), "{");
    await assert.rejects(read("bad.json"), /bad\.json is not JSON/u);
    await writeFile(join(cwd, "empty.json"), JSON.stringify({ start: { starter: "empty" } }));
    await assert.rejects(read("empty.json"), /empty\.json: scenario: turns must be/u);
    // A scenario the core cannot serve refuses up front, as the service would at its start.
    const unservable = (call) => ({
      start: { starter: "empty" },
      turns: [
        {
          prompt: "p",
          messages: [
            { calls: [{ id: "t1.s0", tool: "get_guidance", arguments: { topic: "data" } }] },
            { calls: [call] },
          ],
        },
      ],
    });
    await writeFile(
      join(cwd, "fixed.json"),
      JSON.stringify(unservable({ id: "t1.s1", tool: "update_plan", fixedBytes: 26 })),
    );
    await assert.rejects(
      read("fixed.json"),
      /fixed\.json: call t1\.s1 cannot be served: a fixedBytes call$/u,
    );
    await writeFile(
      join(cwd, "result.json"),
      JSON.stringify(
        unservable({
          id: "t1.s1",
          tool: "source_read",
          arguments: { path: { $result: "t1.s0", pointer: "/x" } },
        }),
      ),
    );
    await assert.rejects(
      read("result.json"),
      /result\.json: call t1\.s1 cannot be served: a \$result reference at /u,
    );
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
}

// The replay file holds the scenario with no options, written once, private to the user; no launch
// preference is written (Helm opens the replay chat itself).
{
  const fixture = await mkdtemp(join(tmpdir(), "karst-replay-files-"));
  try {
    const scenario = { start: { starter: "empty" }, turns: [{ prompt: "p", messages: [] }] };
    await writeReplayFiles(fixture, scenario);
    const state = join(fixture, ".karst", "state");
    assert.deepEqual(JSON.parse(await readFile(join(state, "replay.json"), "utf8")), {
      scenario,
      options: {},
    });
    await assert.rejects(stat(join(state, "agent-provider.json")), { code: "ENOENT" });
    assert.equal((await stat(join(state, "replay.json"))).mode & 0o777, 0o600);
    assert.equal((await stat(state)).mode & 0o777, 0o700);
    await assert.rejects(writeReplayFiles(fixture, scenario), { code: "EEXIST" });
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
}

// A project folder replays its finished run, extracted in memory as `extract` would write it.
// Only its first chat with a prompt replays, with a note naming how many such chats it holds.
{
  const project = fixtureProject();
  const cwd = await mkdtemp(join(tmpdir(), "karst-replay-project-"));
  try {
    const warnings = [];
    const extract = {
      firstFiles: async () => ({ "src/app.tsx": "export default function App() {}\n" }),
      warn: (line) => warnings.push(line),
    };
    const read = (value) => readReplayScenario(value, cwd, cwd, extract);
    const expected = await checkedScenarioOf(project, extract);
    assert.equal(expected.turns.length, 2);
    warnings.length = 0;
    assert.deepEqual(await read(project), { path: project, scenario: expected });
    assert.deepEqual(
      warnings.filter((line) => line.startsWith("replaying")),
      [],
    );
    const conversations = join(project, ".karst", "state", "conversations");
    // A chat opened and never sent, before the first one, is skipped and not counted; a later chat
    // with a prompt is counted.
    const session = (id) => `${JSON.stringify({ type: "session", version: 3, id })}\n`;
    await writeFile(
      join(conversations, "2025-12-31T10-00-00-000Z_00000000-2222-4333-8444-555555555555.jsonl"),
      session("00000000-2222-4333-8444-555555555555"),
    );
    await copyFile(
      join(conversations, CONVERSATION_FILE),
      join(conversations, "2026-01-02T10-00-00-000Z_99999999-2222-4333-8444-555555555555.jsonl"),
    );
    warnings.length = 0;
    assert.deepEqual((await read(project)).scenario, expected);
    assert.deepEqual(
      warnings.filter((line) => line.startsWith("replaying")),
      [
        `replaying the first of 2 chats (${CONVERSATION_FILE}); a replay starts from the project's first revision, so later chats do not replay`,
      ],
    );
  } finally {
    await rm(project, { recursive: true, force: true });
    await rm(cwd, { recursive: true, force: true });
  }
}

// A replay checks its scenario first, creates the project from the scenario's start, writes the
// replay files before start runs, and starts no agent pane in any layout. The release check stays.
for (const [env, source] of [
  [{ HERDR_ENV: "1", HERDR_WORKSPACE_ID: "w-current", HERDR_PANE_ID: "w-current:p1" }, false],
  [{ HC_TERMINAL_ID: "t8" }, true],
  [{}, true],
  [{}, false],
]) {
  const { calls, dependencies } = fakeDependencies(undefined);
  dependencies.env = env;
  const scenario = {
    start: { starter: "empty" },
    turns: [{ prompt: "add a task tracker", messages: [] }],
  };
  dependencies.readReplay = async (value) => {
    calls.push(["read-replay", value]);
    return { path: "/repo/scenario.json", scenario };
  };
  dependencies.createReplayProject = async (path, start, variant) => {
    calls.push(["create-replay-project", path, start, variant]);
  };
  dependencies.writeReplayFiles = async (path, written, options) => {
    calls.push(["write-replay-files", path, written, options]);
  };
  const result = await startLocalProject(dependencies, undefined, {
    source,
    replay: "scenario.json",
    executor: "esm",
    replayOptions: { speed: 4, onDivergence: "continue" },
  });
  const names = calls.map(([name]) => name);
  assert.deepEqual(calls[0], ["read-replay", "scenario.json"]);
  assert.deepEqual(calls[names.indexOf("create-replay-project")], [
    "create-replay-project",
    result.projectPath,
    scenario.start,
    { source },
  ]);
  assert.deepEqual(calls[names.indexOf("create-replay-project") + 1], [
    "write-replay-files",
    result.projectPath,
    scenario,
    { speed: 4, onDivergence: "continue" },
  ]);
  assert.deepEqual(calls[names.indexOf("write-replay-files") + 1], [
    "set-executor",
    result.projectPath,
    "esm",
  ]);
  for (const absent of [
    "create-project",
    "control-socket",
    "split-right",
    "split-app-right",
    "start-agent-when-ready",
  ])
    assert.equal(names.includes(absent), false, absent);
  assert.equal(names.includes("install-release"), !source);
  assert.equal(names.includes("head"), !source);
  // Start still runs in this layout's place, after the replay files exist.
  const start = names.findIndex((name) =>
    ["run-pane", "type-when-shell-idle", "run-dev"].includes(name),
  );
  assert.ok(start > names.indexOf("write-replay-files"));
  assert.ok(
    calls.some(
      ([name, message]) =>
        name === "log" &&
        message ===
          `Replay /repo/scenario.json: Helm opens its chat; Send plays each recorded prompt.`,
    ),
  );
  assert.deepEqual(
    calls.find(([name]) => name === "open-chrome-when-ready"),
    ["open-chrome-when-ready", "/usr/bin/google-chrome", "http://127.0.0.1:43123/"],
  );
}

// A refused scenario stops spawn before anything else runs.
{
  const { calls, dependencies } = fakeDependencies(VERSION);
  dependencies.readReplay = async () => {
    throw new Error("--replay x: scenario: turns must be a non-empty list");
  };
  await assert.rejects(startLocalProject(dependencies, undefined, { replay: "x" }), /turns must/u);
  assert.deepEqual(calls, []);
}

// `--from-backup` resolves its archive from the caller's directory and combines with the
// executor and credential options; the backup decides the starter and holds the history, and a
// restored project runs on its installed release, so `--example`, `--replay`, a prompt and
// `--source` refuse.
assert.deepEqual(
  spawnArguments(["--from-backup", "dl/b.zip", "--no-credentials", "--executor=esm"], "/caller"),
  {
    source: false,
    watch: false,
    example: undefined,
    replay: undefined,
    fromBackup: "/caller/dl/b.zip",
    executor: "esm",
    noCredentials: true,
    initialPrompt: undefined,
  },
);
assert.equal(spawnArguments(["--from-backup", "/abs/b.zip"], "/caller").fromBackup, "/abs/b.zip");
for (const option of [["--from-backup"], ["--from-backup", "--source"], ["--from-backup", ""]]) {
  assert.throws(() => spawnArguments(option), /--from-backup needs a backup archive$/u);
}
for (const option of [
  ["--from-backup", "b.zip", "--example", "ui-demo"],
  ["--example", "ui-demo", "--from-backup", "b.zip"],
  ["--from-backup", "b.zip", "--replay", "demo"],
]) {
  assert.throws(
    () => spawnArguments(option),
    /--from-backup takes no --example or --replay: the backup decides the starter$/u,
  );
}
assert.throws(
  () => spawnArguments(["--from-backup", "b.zip", "Build", "it"]),
  /--from-backup takes no prompt: the backup holds its history$/u,
);
assert.throws(
  () => spawnArguments(["--source", "--from-backup", "b.zip"]),
  /--from-backup takes no --source: a restored project runs on its installed release$/u,
);
assert.deepEqual(backupCreateArguments("/repo/.karst/projects/generated", "/caller/b.zip"), [
  "create",
  "/repo/.karst/projects/generated",
  "--from-backup",
  "/caller/b.zip",
]);

// The archive must be a file; the release's restore checks its contents.
{
  const fixture = await mkdtemp(join(tmpdir(), "karst-backup-file-"));
  try {
    await writeFile(join(fixture, "b.zip"), "PK");
    await checkBackupFile(join(fixture, "b.zip"));
    await assert.rejects(
      checkBackupFile(join(fixture, "missing.zip")),
      new RegExp(`^Error: --from-backup: cannot read ${join(fixture, "missing.zip")}: ENOENT`, "u"),
    );
    await assert.rejects(
      checkBackupFile(fixture),
      new RegExp(`^Error: --from-backup: ${fixture} is not a file$`, "u"),
    );
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
}

// A backup is checked first, restored by the installed release into the generated project, given
// its executor, and started like any project, with an agent pane where the layout has one.
for (const env of [
  { HERDR_ENV: "1", HERDR_WORKSPACE_ID: "w-current", HERDR_PANE_ID: "w-current:p1" },
  { HC_TERMINAL_ID: "t8" },
  {},
]) {
  const { calls, dependencies } = fakeDependencies(undefined);
  dependencies.env = env;
  dependencies.checkBackupFile = async (archive) => calls.push(["check-backup", archive]);
  dependencies.restoreBackup = async (path, archive) =>
    calls.push(["restore-backup", path, archive]);
  const result = await startLocalProject(dependencies, undefined, {
    fromBackup: "/caller/b.zip",
    executor: "esm",
  });
  const names = calls.map(([name]) => name);
  assert.deepEqual(calls[0], ["check-backup", "/caller/b.zip"]);
  assert.ok(names.indexOf("install-release") < names.indexOf("restore-backup"));
  assert.deepEqual(calls[names.indexOf("restore-backup")], [
    "restore-backup",
    result.projectPath,
    "/caller/b.zip",
  ]);
  assert.deepEqual(calls[names.indexOf("restore-backup") + 1], [
    "set-executor",
    result.projectPath,
    "esm",
  ]);
  assert.equal(names.includes("create-project"), false);
  assert.equal(names.includes("control-socket"), true);
  if (env.HERDR_ENV === "1" || env.HC_TERMINAL_ID !== undefined) {
    assert.equal(
      calls.find(([name]) => name === "start-agent-when-ready")[3].endsWith("karst agent"),
      true,
    );
  }
  const start = names.findIndex((name) =>
    ["run-pane", "type-when-shell-idle", "run-dev"].includes(name),
  );
  assert.ok(start > names.indexOf("set-executor"));
  assert.deepEqual(
    calls.find(([name]) => name === "open-chrome-when-ready"),
    ["open-chrome-when-ready", "/usr/bin/google-chrome", "http://127.0.0.1:43123/"],
  );
}

// A missing archive stops spawn before anything else runs; a refused restore stops it before
// any start, with the restore's error.
{
  const { calls, dependencies } = fakeDependencies(VERSION);
  dependencies.checkBackupFile = async () => {
    throw new Error("--from-backup: cannot read /caller/b.zip: ENOENT");
  };
  await assert.rejects(
    startLocalProject(dependencies, undefined, { fromBackup: "/caller/b.zip" }),
    /cannot read \/caller\/b\.zip/u,
  );
  assert.deepEqual(calls, []);
}
{
  const { calls, dependencies } = fakeDependencies(VERSION);
  dependencies.checkBackupFile = async () => {};
  dependencies.restoreBackup = async (path) => {
    calls.push(["restore-backup", path]);
    throw new Error(`karst create ${path} --from-backup /caller/b.zip exited with 1`);
  };
  await assert.rejects(
    startLocalProject(dependencies, undefined, { fromBackup: "/caller/b.zip" }),
    /--from-backup \/caller\/b\.zip exited with 1$/u,
  );
  const names = calls.map(([name]) => name);
  assert.equal(names.at(-1), "restore-backup");
  for (const absent of ["reserve-port", "open-chrome-when-ready", "run-pane", "run-dev"])
    assert.equal(names.includes(absent), false, absent);
}

console.log(
  "spawn tests: release selection, workspace layout, replay start, backup restore, and browser launch passed.",
);
